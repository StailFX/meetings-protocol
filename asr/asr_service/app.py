"""Internal HTTP worker. Only the protocol API talks to it, inside the compose network.

Jobs live in memory and run one at a time (CPU-bound, RAM-bound). The protocol
API owns the durable queue: if this process restarts, GET returns 404 and the
API resubmits the job.
"""

import os
import tempfile
import threading
from collections import OrderedDict, deque
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from .audio import MAX_DURATION_MS, AudioError, probe_duration_ms
from .engine import GigaamEngine, ModelError
from .pipeline import Cancelled, transcribe

KEEP_FINISHED = 50


class JobRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    jobId: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9-]+$")
    file: str = Field(min_length=1, max_length=200)


class ProbeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    file: str = Field(min_length=1, max_length=200)


def error(status, code, message):
    return JSONResponse({"code": code, "detail": message}, status_code=status)


class Worker:
    def __init__(self, audio_dir, engine_factory, workdir=None):
        self.audio_dir = Path(audio_dir).resolve()
        self.engine_factory = engine_factory
        self.workdir = workdir
        self.engine = None
        self.engine_error = None
        self.jobs = OrderedDict()
        self.queue = deque()
        self.lock = threading.Lock()
        self.wake = threading.Condition(self.lock)
        self.thread = None
        self.load_lock = threading.Lock()

    def resolve(self, name):
        path = (self.audio_dir / name).resolve()
        if path.parent != self.audio_dir or not path.is_file():
            raise FileNotFoundError(name)
        return path

    def load(self):
        with self.load_lock:
            return self._load()

    def _load(self):
        if self.engine is None:
            try:
                self.engine = self.engine_factory()
                self.engine_error = None
            except Exception as failure:  # reported via /health and failed jobs
                self.engine_error = str(failure) or type(failure).__name__
                raise ModelError(self.engine_error) from failure
        return self.engine

    def start(self):
        if self.thread is None:
            self.thread = threading.Thread(target=self.run, name="asr-worker", daemon=True)
            self.thread.start()

    def submit(self, job_id, path):
        with self.wake:
            job = self.jobs.get(job_id)
            if job is not None and job["status"] in ("queued", "processing", "done"):
                return job
            job = {"status": "queued", "progress": 0, "stage": "queue", "path": path, "cancel": False}
            self.jobs[job_id] = job
            self.queue.append(job_id)
            self.wake.notify()
        self.start()
        return job

    def cancel(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None:
                return False
            job["cancel"] = True
            if job["status"] == "queued":
                self.queue.remove(job_id)
                del self.jobs[job_id]
            return True

    def view(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None:
                return None
            return {k: v for k, v in job.items() if k in ("status", "progress", "stage", "error", "result")}

    def _trim(self):
        finished = [k for k, v in self.jobs.items() if v["status"] in ("done", "failed")]
        for key in finished[:-KEEP_FINISHED]:
            del self.jobs[key]

    def run(self):
        while True:
            with self.wake:
                while not self.queue:
                    self.wake.wait()
                job_id = self.queue.popleft()
                job = self.jobs.get(job_id)
                if job is None:
                    continue
                job.update(status="processing", stage="loading-model", progress=0)
            self.process(job)

    def process(self, job):
        def progress(stage, percent):
            with self.lock:
                job["stage"], job["progress"] = stage, max(0, min(99, int(percent)))

        try:
            engine = self.load()
            with tempfile.TemporaryDirectory(prefix="asr-job-", dir=self.workdir) as workdir:
                result = transcribe(
                    job["path"], engine, workdir, progress=progress, cancelled=lambda: job["cancel"]
                )
            outcome = {"status": "done", "progress": 100, "stage": "done", "result": result}
        except Cancelled:
            outcome = {"status": "failed", "stage": "cancelled", "error": {"code": "cancelled", "message": "Задание отменено."}}
        except AudioError as failure:
            outcome = {"status": "failed", "stage": "failed", "error": {"code": failure.code, "message": str(failure)}}
        except Exception as failure:  # model crash, OOM in torch, missing weights
            outcome = {
                "status": "failed", "stage": "failed",
                "error": {"code": "model_failed", "message": "Сбой модели распознавания.", "detail": str(failure)[:300]},
            }
        with self.lock:
            job.update(outcome)
            self._trim()


def create_app(worker=None):
    if worker is None:
        weights = os.environ.get("ASR_WEIGHTS_DIR", "/models")
        worker = Worker(
            os.environ.get("ASR_AUDIO_DIR", "/data/audio"),
            lambda: GigaamEngine(weights),
            os.environ.get("ASR_WORK_DIR") or None,
        )
        if os.environ.get("ASR_PRELOAD", "1") == "1":
            threading.Thread(target=lambda: _preload(worker), daemon=True).start()
    app = FastAPI(docs_url=None, redoc_url=None)
    app.state.worker = worker

    @app.get("/health")
    def health():
        body = {"ok": worker.engine_error is None, "modelLoaded": worker.engine is not None}
        if worker.engine_error:
            body["error"] = worker.engine_error
            return JSONResponse(body, status_code=503)
        return body

    @app.post("/v1/probe")
    def probe(command: ProbeRequest):
        try:
            duration = probe_duration_ms(worker.resolve(command.file))
        except FileNotFoundError:
            return error(404, "not_found", "Файл не найден.")
        except AudioError as failure:
            return error(422, failure.code, str(failure))
        if duration > MAX_DURATION_MS:
            return error(422, "too_long", "Запись длиннее 3 часов. Разделите её на части.")
        return {"durationMs": duration}

    @app.post("/v1/jobs", status_code=202)
    def submit(command: JobRequest):
        try:
            path = worker.resolve(command.file)
        except FileNotFoundError:
            return error(404, "not_found", "Файл не найден.")
        job = worker.submit(command.jobId, path)
        return {"jobId": command.jobId, "status": job["status"]}

    @app.get("/v1/jobs/{job_id}")
    def status(job_id: str):
        view = worker.view(job_id)
        if view is None:
            return error(404, "not_found", "Задание не найдено.")
        return view

    @app.delete("/v1/jobs/{job_id}", status_code=204)
    def cancel(job_id: str):
        worker.cancel(job_id)

    return app


def _preload(worker):
    try:
        worker.load()
    except ModelError:
        pass
