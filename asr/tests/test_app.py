import time

import pytest
from fastapi.testclient import TestClient

from asr_service.app import Worker, create_app

from conftest import FakeEngine, silence, tone


def wait_for(client, job_id, statuses=("done", "failed"), timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        body = client.get(f"/v1/jobs/{job_id}").json()
        if body.get("status") in statuses:
            return body
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} did not finish: {body}")


@pytest.fixture
def audio_dir(tmp_path):
    directory = tmp_path / "audio"
    directory.mkdir()
    return directory


def client_for(audio_dir, factory):
    return TestClient(create_app(Worker(audio_dir, factory)))


def test_job_lifecycle(ffmpeg, audio_dir, make_wav):
    make_wav("audio/j1.wav", silence(1), tone(3), silence(1))
    client = client_for(audio_dir, FakeEngine)
    assert client.post("/v1/probe", json={"file": "j1.wav"}).json() == {"durationMs": 5000}
    assert client.post("/v1/jobs", json={"jobId": "j1", "file": "j1.wav"}).status_code == 202
    body = wait_for(client, "j1")
    assert body["status"] == "done" and body["progress"] == 100
    assert body["result"]["segments"][0]["speaker"] is None
    assert client.get("/health").json() == {"ok": True, "modelLoaded": True}


def test_paths_are_confined_to_audio_dir(audio_dir, tmp_path):
    (tmp_path / "secret.wav").write_bytes(b"x")
    client = client_for(audio_dir, FakeEngine)
    for name in ("../secret.wav", "/etc/passwd", "missing.wav"):
        assert client.post("/v1/jobs", json={"jobId": "x", "file": name}).status_code == 404
        assert client.post("/v1/probe", json={"file": name}).status_code == 404


def test_probe_reports_unreadable(ffmpeg, audio_dir):
    (audio_dir / "bad.wav").write_bytes(b"RIFF\x00\x00\x00\x00WAVEjunk")
    response = client_for(audio_dir, FakeEngine).post("/v1/probe", json={"file": "bad.wav"})
    assert response.status_code == 422 and response.json()["code"] == "unreadable"


def test_model_load_failure_fails_job_and_health(ffmpeg, audio_dir, make_wav):
    make_wav("audio/j.wav", tone(2))

    def broken():
        raise RuntimeError("no weights")

    client = client_for(audio_dir, broken)
    client.post("/v1/jobs", json={"jobId": "j", "file": "j.wav"})
    body = wait_for(client, "j")
    assert body["status"] == "failed" and body["error"]["code"] == "model_failed"
    assert client.get("/health").status_code == 503


def test_model_crash_mid_job(ffmpeg, audio_dir, make_wav):
    make_wav("audio/c.wav", tone(2))
    client = client_for(audio_dir, lambda: FakeEngine(fail_on_call=1))
    client.post("/v1/jobs", json={"jobId": "c", "file": "c.wav"})
    body = wait_for(client, "c")
    assert body["error"]["code"] == "model_failed"
    assert body["error"]["message"] == "Сбой модели распознавания."


def test_silence_job_fails_with_no_speech(ffmpeg, audio_dir, make_wav):
    make_wav("audio/q.wav", silence(3))
    client = client_for(audio_dir, FakeEngine)
    client.post("/v1/jobs", json={"jobId": "q", "file": "q.wav"})
    assert wait_for(client, "q")["error"]["code"] == "no_speech"


def test_cancel_running_job(ffmpeg, audio_dir, make_wav):
    make_wav("audio/long.wav", tone(120))

    class Slow(FakeEngine):
        def recognize(self, pcm, start_ms, *, pad_ms=250):
            time.sleep(0.2)
            return super().recognize(pcm, start_ms, pad_ms=pad_ms)

    client = client_for(audio_dir, Slow)
    client.post("/v1/jobs", json={"jobId": "l", "file": "long.wav"})
    wait_for(client, "l", statuses=("processing",))
    assert client.delete("/v1/jobs/l").status_code == 204
    body = wait_for(client, "l")
    assert body["error"]["code"] == "cancelled"


def test_unknown_job_is_404(audio_dir):
    assert client_for(audio_dir, FakeEngine).get("/v1/jobs/nope").status_code == 404
