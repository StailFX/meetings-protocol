"""Audio upload -> ASR worker -> meeting import (Transcript Core revision).

The queue lives in the protocol database next to meetings, so jobs survive an
API restart. Audio sits in a volume shared read-only with the `asr` service and
is removed after import or after 24 hours. One job runs at a time.
"""

import json
import logging
import os
import re
import threading
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from python_multipart import MultipartParser
from python_multipart.multipart import parse_options_header
from starlette.concurrency import run_in_threadpool

from . import imported_meetings as imports
from .store import FlowError, encode, uid

log = logging.getLogger("replica.transcription")

MAX_BYTES = 100 * 1024 * 1024
MAX_DURATION_MS = 3 * 60 * 60 * 1000
AUDIO_TTL_SECONDS = 24 * 60 * 60
MAX_ACTIVE_PER_OWNER = 3
MAX_ATTEMPTS = 3
RETRY_AFTER_SECONDS = 30
ACTIVE = ("queued", "processing")

SCHEMA = """
CREATE TABLE IF NOT EXISTS transcription_jobs(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, status TEXT NOT NULL,
    created DOUBLE PRECISION NOT NULL, data TEXT NOT NULL
)
"""

Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]


class TranscriptionImport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=200)
    meetingDate: str
    timeZone: Short
    participants: list[Short] = Field(max_length=100)
    speakerMap: dict[str, Short | None] = Field(default_factory=dict, max_length=20_000)
    textMap: dict[str, Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20_000)]] = Field(default_factory=dict, max_length=20_000)


def sniff_format(head):
    """Container by magic bytes; the extension and Content-Type are ignored."""
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "wav"
    if head[:4] == b"fLaC":
        return "flac"
    if head[:4] == b"OggS":
        return "opus" if b"OpusHead" in head[:64] else "ogg"
    if head[:4] == b"\x1a\x45\xdf\xa3":
        return "webm"
    if head[4:8] == b"ftyp":
        return "m4a"
    if head[:3] == b"ID3":
        return "mp3"
    if len(head) >= 2 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0 and head[1] & 0x06:
        return "mp3"
    return None


class AsrUnavailable(Exception):
    pass


class AsrRejected(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class AsrClient:
    """HTTP client of the internal `asr` service (see asr/asr_service/app.py)."""

    def __init__(self, base_url, timeout=15.0):
        self.http = httpx.Client(base_url=base_url, timeout=timeout)

    def _call(self, method, path, **kwargs):
        try:
            response = self.http.request(method, path, **kwargs)
        except httpx.HTTPError as error:
            raise AsrUnavailable(str(error)) from error
        if response.status_code >= 500:
            raise AsrUnavailable(f"asr {response.status_code}")
        return response

    def probe(self, file):
        response = self._call("POST", "/v1/probe", json={"file": file})
        if response.status_code == 422:
            body = response.json()
            raise AsrRejected(body.get("code", "unreadable"), body.get("detail", ""))
        if response.status_code != 200:
            raise AsrUnavailable(f"probe {response.status_code}")
        return response.json()["durationMs"]

    def submit(self, job_id, file):
        response = self._call("POST", "/v1/jobs", json={"jobId": job_id, "file": file})
        if response.status_code != 202:
            raise AsrUnavailable(f"submit {response.status_code}")

    def status(self, job_id):
        response = self._call("GET", f"/v1/jobs/{job_id}")
        if response.status_code == 404:
            return None
        return response.json()

    def cancel(self, job_id):
        self._call("DELETE", f"/v1/jobs/{job_id}")


def unavailable(message="Сервис распознавания временно недоступен. Повторите через минуту."):
    return JSONResponse(
        {"detail": message, "code": "asr_unavailable"},
        status_code=503,
        headers={"Retry-After": str(RETRY_AFTER_SECONDS)},
    )


def now_iso(moment=None):
    return datetime.fromtimestamp(moment or time.time(), timezone.utc).isoformat()


class TranscriptionService:
    def __init__(self, store, audio_dir, asr, clock=time.time):
        self.store = store
        self.audio_dir = Path(audio_dir)
        self.asr = asr
        self.clock = clock
        self.lock = threading.Lock()
        self._inflight_uploads: dict[str, int] = {}
        with closing(store.connect()) as db:
            store.execute(db, SCHEMA, ())

    # -- persistence -------------------------------------------------------
    def _rows(self, where, params):
        with closing(self.store.connect()) as db:
            rows = self.store.execute(
                db, f"SELECT id, owner, status, created, data FROM transcription_jobs WHERE {where} ORDER BY created", params
            ).fetchall()
        return [dict(json.loads(r[4]), id=r[0], owner=r[1], status=r[2], created=r[3]) for r in rows]

    def _get(self, owner, job_id):
        rows = self._rows("id=? AND owner=?", (job_id, owner))
        if not rows:
            raise FlowError(404, "Задание распознавания не найдено.", code="not_found")
        return rows[0]

    def _save(self, job, expect_status=None):
        data = {k: v for k, v in job.items() if k not in ("id", "owner", "status", "created")}
        data["updatedAt"] = now_iso(self.clock())
        query = "UPDATE transcription_jobs SET status=?, data=? WHERE id=? AND owner=?"
        params = (job["status"], encode(data), job["id"], job["owner"])
        if expect_status:
            query += " AND status=?"
            params += (expect_status,)
        with closing(self.store.connect()) as db:
            # Both stores open autocommit connections (SQLite isolation_level=None).
            changed = self.store.execute(db, query, params).rowcount
        return changed == 1

    def _delete_audio(self, job):
        if job.get("file"):
            try:
                (self.audio_dir / job["file"]).unlink(missing_ok=True)
            except OSError:
                log.warning("cannot delete audio %s", job["file"])
            job["file"] = None
            job["audioDeleted"] = True

    # -- API operations ----------------------------------------------------
    def check_quota(self, owner):
        with self.lock:
            active = self._rows("owner=? AND status IN ('queued','processing')", (owner,))
            inflight = self._inflight_uploads.get(owner, 0)
            if len(active) + inflight >= MAX_ACTIVE_PER_OWNER:
                raise FlowError(429, "Уже идут 3 распознавания. Дождитесь их завершения или отмените одно.", code="too_many_jobs")

    def reserve_upload_slot(self, owner):
        with self.lock:
            active = self._rows("owner=? AND status IN ('queued','processing')", (owner,))
            inflight = self._inflight_uploads.get(owner, 0)
            if len(active) + inflight >= MAX_ACTIVE_PER_OWNER:
                raise FlowError(429, "Уже идут 3 распознавания. Дождитесь их завершения или отмените одно.", code="too_many_jobs")
            self._inflight_uploads[owner] = inflight + 1

    def release_upload_slot(self, owner):
        with self.lock:
            remaining = self._inflight_uploads.get(owner, 0) - 1
            if remaining <= 0:
                self._inflight_uploads.pop(owner, None)
            else:
                self._inflight_uploads[owner] = remaining

    def create(self, owner, job_id, file, file_name, size, audio_format, duration_ms, *, slot_reserved=False):
        with self.lock:
            active = self._rows("owner=? AND status IN ('queued','processing')", (owner,))
            inflight_other = max(0, self._inflight_uploads.get(owner, 0) - (1 if slot_reserved else 0))
            if len(active) + inflight_other >= MAX_ACTIVE_PER_OWNER:
                raise FlowError(429, "Уже идут 3 распознавания. Дождитесь их завершения или отмените одно.", code="too_many_jobs")
            moment = self.clock()
            data = {
                "progress": 0, "stage": "queue", "file": file, "fileName": file_name,
                "sizeBytes": size, "format": audio_format, "durationMs": duration_ms,
                "attempts": 0, "createdAt": now_iso(moment), "updatedAt": now_iso(moment),
            }
            with closing(self.store.connect()) as db:
                self.store.execute(
                    db, "INSERT INTO transcription_jobs VALUES (?,?,?,?,?)",
                    (job_id, owner, "queued", moment, encode(data)),
                )
                ahead = self.store.execute(
                    db, "SELECT COUNT(*) FROM transcription_jobs WHERE status='queued' AND created<?",
                    (moment,),
                ).fetchone()
                queue_position = 1 + int(ahead[0] if ahead else 0)
            if slot_reserved:
                remaining = self._inflight_uploads.get(owner, 0) - 1
                if remaining <= 0:
                    self._inflight_uploads.pop(owner, None)
                else:
                    self._inflight_uploads[owner] = remaining
        return {
            "jobId": job_id,
            "status": "queued",
            "progress": data["progress"],
            "stage": data["stage"],
            "fileName": data["fileName"],
            "durationMs": data["durationMs"],
            "createdAt": data["createdAt"],
            "updatedAt": data["updatedAt"],
            "queuePosition": queue_position,
        }

    def view(self, job):
        body = {
            "jobId": job["id"],
            "status": job["status"],
            "progress": job.get("progress", 0),
            "stage": job.get("stage", "queue"),
            "fileName": job.get("fileName"),
            "durationMs": job.get("durationMs"),
            "createdAt": job.get("createdAt"),
            "updatedAt": job.get("updatedAt"),
        }
        if job["status"] == "queued":
            body["queuePosition"] = 1 + sum(
                1 for other in self._rows("status='queued' AND created<?", (job["created"],))
            )
        if job.get("error"):
            body["error"] = job["error"]
        if job["status"] == "done":
            body["result"] = job["result"]
            body["audioAvailable"] = bool(job.get("file"))
            body["import"] = job.get("import")
        return body

    def get(self, owner, job_id):
        return self.view(self._get(owner, job_id))

    def list_jobs(self, owner):
        rows = self._rows("owner=?", (owner,))
        items = []
        for job in reversed(rows):
            if job.get("import"):
                continue
            item = {
                "jobId": job["id"],
                "status": job["status"],
                "progress": job.get("progress", 0),
                "stage": job.get("stage", "queue"),
                "fileName": job.get("fileName"),
                "durationMs": job.get("durationMs"),
                "createdAt": job.get("createdAt"),
                "updatedAt": job.get("updatedAt"),
            }
            if job["status"] == "done" and isinstance(job.get("result"), dict):
                item["segmentCount"] = len(job["result"].get("segments", []))
            if job.get("error"):
                item["error"] = job["error"]
            items.append(item)
        return items

    def delete(self, owner, job_id):
        with self.lock:
            job = self._get(owner, job_id)
            if job["status"] == "processing" and self.asr is not None:
                try:
                    self.asr.cancel(job["id"])
                except AsrUnavailable:
                    pass
            self._delete_audio(job)
            with closing(self.store.connect()) as db:
                self.store.execute(db, "DELETE FROM transcription_jobs WHERE id=? AND owner=?", (job_id, owner))

    def import_meeting(self, owner, job_id, command):
        job = self._get(owner, job_id)
        if job["status"] != "done":
            raise FlowError(409, "Расшифровка ещё не готова.", code="not_ready")
        segments = job["result"]["segments"]
        known = {segment["id"] for segment in segments}
        unknown = sorted(set(command.speakerMap) - known)
        if unknown:
            raise FlowError(422, f"Неизвестные реплики в назначении говорящих: {', '.join(unknown[:5])}.", code="speaker_map")
        if command.textMap.keys() - known:
            raise FlowError(422, "Неизвестная реплика в исправлениях текста.", code="text_map")
        transcript = build_transcript(job["result"], command.speakerMap, command.textMap)
        try:
            cmd = imports.MeetingImport.model_validate({
                "requestId": f"transcription:{job_id}",
                "title": command.title,
                "meetingDate": command.meetingDate,
                "timeZone": command.timeZone,
                "participants": command.participants,
                "transcript": transcript,
            })
        except ValidationError as error:
            first = error.errors()[0]
            message = str(first.get("ctx", {}).get("error") or first.get("msg", "")).removeprefix("Value error, ")
            raise FlowError(422, f"Не удалось сохранить встречу: {message}", code="invalid_import") from None
        saved = imports.save_meeting(self.store, owner, cmd)
        job["import"] = {"meetingId": saved["id"], "sourceRevisionId": saved["sourceRevisionId"], "revision": saved["revision"]}
        self._delete_audio(job)
        self._save(job)
        return dict(job["import"])

    # -- dispatcher ----------------------------------------------------------
    def tick(self):
        """One dispatcher step; safe to call repeatedly and after a restart."""
        with self.lock:
            self._expire()
            processing = self._rows("status='processing'", ())
            for job in processing:
                self._poll(job)
            if not self._rows("status='processing'", ()):
                self._dispatch()

    def _expire(self):
        cutoff = self.clock() - AUDIO_TTL_SECONDS
        for job in self._rows("created<?", (cutoff,)):
            if not job.get("file"):
                continue
            if job["status"] in ACTIVE:
                if job["status"] == "processing":
                    try:
                        self.asr.cancel(job["id"])
                    except AsrUnavailable:
                        pass
                job.update(status="failed", stage="failed", error={
                    "code": "expired", "message": "Распознавание не завершилось за 24 часа. Загрузите файл ещё раз.", "retryable": False,
                })
            self._delete_audio(job)
            self._save(job)

    def _fail(self, job, code, message, retryable=False):
        job.update(status="failed", stage="failed", error={"code": code, "message": message, "retryable": retryable})
        self._delete_audio(job)
        self._save(job)

    def _poll(self, job):
        try:
            remote = self.asr.status(job["id"])
        except AsrUnavailable:
            return  # keep state; next tick retries
        if remote is None:  # the asr process restarted and lost its memory
            if job.get("attempts", 0) >= MAX_ATTEMPTS:
                self._fail(job, "model_failed", "Сбой модели распознавания. Попробуйте позже.", retryable=True)
            else:
                job.update(status="queued", stage="queue", progress=0)
                self._save(job)
            return
        if remote["status"] in ("queued", "processing"):
            job.update(progress=min(99, int(remote.get("progress", 0))), stage=remote.get("stage", "processing"))
            self._save(job)
        elif remote["status"] == "done":
            job.update(status="done", stage="done", progress=100, result=remote["result"])
            job.pop("error", None)
            self._save(job)
        else:
            error = remote.get("error") or {}
            code = error.get("code", "model_failed")
            if code == "model_failed" and job.get("attempts", 0) < MAX_ATTEMPTS:
                job.update(status="queued", stage="queue", progress=0)
                self._save(job)
                return
            messages = {
                "no_speech": error.get("message") or "В записи не найдено речи.",
                "too_long": "Запись длиннее 3 часов. Разделите её на части.",
                "unreadable": "Не удалось декодировать аудиофайл. Возможно, он повреждён.",
                "cancelled": "Задание отменено.",
            }
            self._fail(job, code, messages.get(code, "Сбой модели распознавания. Попробуйте позже."), retryable=code == "model_failed")

    def _dispatch(self):
        for job in self._rows("status='queued'", ()):
            job.update(status="processing", stage="starting", attempts=job.get("attempts", 0) + 1)
            if not self._save(job, expect_status="queued"):
                continue  # another API process claimed it
            try:
                self.asr.submit(job["id"], job["file"])
            except AsrUnavailable:
                job.update(status="queued", stage="queue", attempts=job["attempts"] - 1)
                self._save(job)
            return

    def run_forever(self, interval=1.0):
        while True:
            try:
                self.tick()
            except Exception:  # never let the dispatcher die silently
                log.exception("transcription dispatcher tick failed")
            time.sleep(interval)


def build_transcript(result, speaker_map, text_map=None):
    """ASR result -> Transcript Core `asr-json` payload checked like Glossa words."""
    words, segments = [], []
    for ordinal, segment in enumerate(result["segments"]):
        first = len(words)
        original_words = segment.get("words") or []
        replacement = (text_map or {}).get(segment["id"])
        if replacement is not None and replacement != segment.get("text"):
            # Only the segment boundaries remain reliable after a manual edit.
            start_ms = original_words[0]["startMs"] if original_words else int(segment.get("startMs") or 0)
            end_ms = max(w["endMs"] for w in original_words) if original_words else int(segment.get("endMs") or start_ms)
            if end_ms < start_ms:
                end_ms = start_ms
            words.append({"w": replacement, "startMs": start_ms, "endMs": end_ms, "conf": None})
        elif original_words:
            words.extend(original_words)
        else:
            fallback_text = (segment.get("text") or "").strip(imports.JS_SPACE)
            if not fallback_text:
                raise FlowError(422, "Реплика не содержит текста для импорта.", code="invalid_import")
            start_ms = int(segment.get("startMs") or 0)
            end_ms = int(segment.get("endMs") or start_ms)
            if end_ms < start_ms:
                end_ms = start_ms
            words.append({"w": fallback_text, "startMs": start_ms, "endMs": end_ms, "conf": None})
        group = words[first:]
        segments.append({
            "id": segment["id"],
            "ordinal": ordinal,
            "rawText": " ".join(word["w"].strip(imports.JS_SPACE) for word in group),
            "speakerId": speaker_map.get(segment["id"]),
            "startMs": group[0]["startMs"],
            "endMs": max(word["endMs"] for word in group),
            "firstWord": first,
            "endWordExclusive": len(words),
        })
    original = json.dumps(
        {
            "format": "replica-asr",
            "model": result.get("model"),
            "durationMs": result.get("durationMs"),
            "words": [
                {"word": w["w"], "start": w["startMs"] / 1000, "end": w["endMs"] / 1000, "confidence": w.get("conf")}
                for w in words
            ],
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return {
        "schemaVersion": 1,
        "normalizerVersion": 1,
        "sourceKind": "asr-json",
        "timingOrigin": "audio-start",
        "original": original,
        "words": [
            {"raw": w["w"], "startMs": w["startMs"], "endMs": w["endMs"], "confidence": w.get("conf")}
            for w in words
        ],
        "segments": segments,
    }


async def receive_upload(request, audio_dir, job_id):
    """Stream the multipart `file` part to disk, enforcing size and signature."""
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_BYTES + 64 * 1024:
        raise FlowError(413, "Файл больше 100 МБ. Сожмите запись или разделите её на части.", code="too_large")
    content_type, params = parse_options_header(request.headers.get("content-type", ""))
    boundary = params.get(b"boundary")
    if content_type != b"multipart/form-data" or not boundary:
        raise FlowError(400, "Отправьте файл формой multipart/form-data в поле file.", code="bad_request")

    target = audio_dir / f"{job_id}.upload"
    state = {"name": None, "headers": {}, "field": b"", "value": b"", "is_file": False, "found": False,
             "size": 0, "head": b"", "format": None, "error": None, "stream": None}

    def on_header_field(data, start, end):
        state["field"] += data[start:end]

    def on_header_value(data, start, end):
        state["value"] += data[start:end]

    def on_header_end():
        state["headers"][state["field"].lower()] = state["value"]
        state["field"] = state["value"] = b""

    def on_headers_finished():
        _, disposition = parse_options_header(state["headers"].get(b"content-disposition", b""))
        state["is_file"] = disposition.get(b"name") == b"file" and not state["found"]
        if state["is_file"]:
            state["found"] = True
            raw = disposition.get(b"filename", b"audio").decode("utf-8", "replace")
            state["name"] = re.sub(r"[\x00-\x1f/\\]", "_", raw)[-200:] or "audio"
            state["stream"] = open(target, "wb")

    def on_part_data(data, start, end):
        if not state["is_file"] or state["error"]:
            return
        chunk = data[start:end]
        state["size"] += len(chunk)
        if state["size"] > MAX_BYTES:
            state["error"] = FlowError(413, "Файл больше 100 МБ. Сожмите запись или разделите её на части.", code="too_large")
            return
        if state["format"] is None and len(state["head"]) < 64:
            state["head"] += chunk[: 64 - len(state["head"])]
            if len(state["head"]) >= 64:
                state["format"] = sniff_format(state["head"])
                if state["format"] is None:
                    state["error"] = unsupported()
                    return
        state["stream"].write(chunk)

    def on_part_end():
        state["is_file"] = False
        state["headers"] = {}

    parser = MultipartParser(boundary, {
        "on_header_field": on_header_field, "on_header_value": on_header_value,
        "on_header_end": on_header_end, "on_headers_finished": on_headers_finished,
        "on_part_data": on_part_data, "on_part_end": on_part_end,
    })
    try:
        async for chunk in request.stream():
            parser.write(chunk)
            if state["error"]:
                break
        if not state["error"]:
            parser.finalize()
    except Exception as error:  # malformed multipart
        if not state["error"]:
            state["error"] = FlowError(400, "Не удалось прочитать загрузку. Повторите отправку файла.", code="bad_request")
            log.info("multipart error: %s", error)
    finally:
        if state["stream"]:
            state["stream"].close()
    if not state["error"] and not state["found"]:
        state["error"] = FlowError(400, "Добавьте аудиофайл в поле file.", code="bad_request")
    if not state["error"] and state["format"] is None:
        state["format"] = sniff_format(state["head"])
        if state["size"] == 0:
            state["error"] = FlowError(422, "Файл пустой.", code="empty")
        elif state["format"] is None:
            state["error"] = unsupported()
    if state["error"]:
        target.unlink(missing_ok=True)
        raise state["error"]
    return target, state["name"], state["size"], state["format"]


def unsupported():
    return FlowError(
        415,
        "Формат не поддерживается. Загрузите WAV, MP3, M4A, OGG, WebM, Opus или FLAC.",
        code="unsupported_format",
    )


def build_router(store, owner, *, asr=None, audio_dir=None, start_dispatcher=None):
    """Routes for /api/transcriptions. `owner` is the auth dependency from app.py."""
    base_url = os.environ.get("REPLICA_ASR_URL", "").strip()
    if asr is None and base_url:
        asr = AsrClient(base_url)
    audio_dir = Path(audio_dir or os.environ.get("REPLICA_AUDIO_DIR") or Path.home() / ".local/share/replica-f2/audio")
    audio_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    service = TranscriptionService(store, audio_dir, asr)
    if start_dispatcher is None:
        start_dispatcher = bool(base_url) and os.environ.get("REPLICA_ASR_DISPATCHER", "1") != "0"
    if start_dispatcher and asr is not None:
        threading.Thread(target=service.run_forever, name="transcription-dispatcher", daemon=True).start()

    router = APIRouter(prefix="/api/transcriptions")
    router.service = service

    @router.post("", status_code=202)
    async def upload(request: Request, user=Depends(owner)):
        if asr is None:
            return unavailable("Распознавание аудио не настроено на сервере.")
        await run_in_threadpool(service.reserve_upload_slot, user)
        slot_held = True
        try:
            job_id = uid()
            path, name, size, audio_format = await receive_upload(request, audio_dir, job_id)
            file = f"{job_id}.{audio_format}"
            final = audio_dir / file
            path.rename(final)
            try:
                duration = await run_in_threadpool(asr.probe, file)
            except AsrUnavailable:
                final.unlink(missing_ok=True)
                return unavailable()
            except AsrRejected as rejected:
                final.unlink(missing_ok=True)
                if rejected.code == "too_long":
                    raise FlowError(422, "Запись длиннее 3 часов. Разделите её на части.", code="too_long")
                raise FlowError(422, "Не удалось прочитать аудиофайл. Возможно, он повреждён.", code="unreadable")
            if duration > MAX_DURATION_MS:
                final.unlink(missing_ok=True)
                raise FlowError(422, "Запись длиннее 3 часов. Разделите её на части.", code="too_long")
            try:
                created = await run_in_threadpool(
                    service.create, user, job_id, file, name, size, audio_format, duration, slot_reserved=True
                )
                slot_held = False
                return created
            except Exception:
                final.unlink(missing_ok=True)
                raise
        finally:
            if slot_held:
                await run_in_threadpool(service.release_upload_slot, user)

    @router.get("")
    @router.get("/jobs")
    def list_all(user=Depends(owner)):
        return {"jobs": service.list_jobs(user)}

    @router.get("/{job_id}")
    def status(job_id: str, user=Depends(owner)):
        return service.get(user, job_id)

    @router.delete("/{job_id}", status_code=204)
    def cancel(job_id: str, user=Depends(owner)):
        service.delete(user, job_id)
        return Response(status_code=204)

    @router.post("/{job_id}/import")
    def import_job(job_id: str, command: TranscriptionImport, user=Depends(owner)):
        return service.import_meeting(user, job_id, command)

    return router
