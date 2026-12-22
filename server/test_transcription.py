"""Transcription queue and API with a fake ASR service (no model, no ffmpeg)."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from server import app as app_module
from server import transcription
from server.app import create_app
from server.transcription import AsrRejected, AsrUnavailable, sniff_format

WAV = b"RIFF\x24\x00\x00\x00WAVEfmt " + b"\x00" * 100


def asr_result():
    words = [
        {"w": "Олег", "startMs": 5_000, "endMs": 5_300, "conf": None},
        {"w": "проверит", "startMs": 5_400, "endMs": 5_900, "conf": None},
        {"w": "договор.", "startMs": 6_000, "endMs": 6_500, "conf": None},
        {"w": "Хорошо.", "startMs": 9_000, "endMs": 9_400, "conf": None},
    ]
    return {
        "model": "v4_rnnt",
        "durationMs": 10_000,
        "segments": [
            {"id": "a1", "startMs": 5_000, "endMs": 6_500, "text": "Олег проверит договор.", "speaker": None, "words": words[:3]},
            {"id": "a2", "startMs": 9_000, "endMs": 9_400, "text": "Хорошо.", "speaker": None, "words": words[3:]},
        ],
        "stats": {"windows": 1, "secondPass": 0, "speechMs": 5_000, "elapsedMs": 900},
    }


class FakeAsr:
    def __init__(self):
        self.down = False
        self.reject = None
        self.duration = 10_000
        self.remote = {}
        self.submitted = []
        self.cancelled = []

    def _check(self):
        if self.down:
            raise AsrUnavailable("down")

    def probe(self, file):
        self._check()
        if self.reject:
            raise AsrRejected(self.reject, "")
        return self.duration

    def submit(self, job_id, file):
        self._check()
        self.submitted.append((job_id, file))
        self.remote[job_id] = {"status": "queued", "progress": 0, "stage": "queue"}

    def status(self, job_id):
        self._check()
        return self.remote.get(job_id)

    def cancel(self, job_id):
        self._check()
        self.cancelled.append(job_id)
        self.remote.pop(job_id, None)


class TranscriptionApi(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.audio = self.root / "audio"
        self.asr = FakeAsr()
        env = patch.dict(os.environ, {
            "REPLICA_ASR_URL": "http://asr.internal:8000",
            "REPLICA_ASR_DISPATCHER": "0",
            "REPLICA_AUDIO_DIR": str(self.audio),
        })
        env.start()
        self.addCleanup(env.stop)
        self.app, self.service = self.make_app()
        self.client = self.session()

    def test_list_transcription_jobs_shows_active_and_done_excludes_imported(self):
        uploaded = self.client.post(
            "/api/transcriptions",
            files={"file": ("standup.wav", WAV, "audio/wav")},
        )
        self.assertEqual(uploaded.status_code, 202, uploaded.text)
        job_id = uploaded.json()["jobId"]

        listed = self.client.get("/api/transcriptions")
        self.assertEqual(listed.status_code, 200, listed.text)
        jobs = listed.json()["jobs"]
        self.assertEqual(len(jobs), 1)
        self.assertEqual((jobs[0]["jobId"], jobs[0]["status"], jobs[0]["fileName"]), (job_id, "queued", "standup.wav"))

        # Another session cannot see this owner's transcription drafts.
        other = self.session()
        self.assertEqual(other.get("/api/transcriptions").json()["jobs"], [])

        # Complete and import -> disappears from active draft list.
        self.service.tick()
        self.asr.remote[job_id] = {"status": "done", "progress": 100, "result": asr_result()}
        self.service.tick()
        done_jobs = self.client.get("/api/transcriptions").json()["jobs"]
        self.assertEqual((done_jobs[0]["status"], done_jobs[0]["segmentCount"]), ("done", 2))

        imported = self.client.post(
            f"/api/transcriptions/{job_id}/import",
            json={
                "title": "Стендап",
                "meetingDate": "2026-12-18",
                "timeZone": "Europe/Moscow",
                "participants": ["Олег"],
            },
        )
        self.assertEqual(imported.status_code, 200, imported.text)
        self.assertEqual(self.client.get("/api/transcriptions").json()["jobs"], [])

    def make_app(self):
        captured = {}
        original = transcription.build_router

        def build(store, owner):
            router = original(store, owner)
            captured["service"] = router.service
            return router

        with patch.object(transcription, "AsrClient", lambda url: self.asr), patch.object(
            app_module.transcription, "build_router", build
        ):
            app = create_app(self.database())
        return app, captured["service"]

    def database(self):
        return self.root / "flow.sqlite"

    def session(self, app=None):
        client = TestClient(app or self.app, base_url="http://localhost")
        client.get("/api/session")
        return client

    def upload(self, data=WAV, name="встреча.wav", client=None, **kwargs):
        return (client or self.client).post(
            "/api/transcriptions", files={"file": (name, data, "audio/wav")}, **kwargs
        )

    def finish(self, job_id, result=None):
        self.service.tick()
        self.asr.remote[job_id] = {"status": "done", "progress": 100, "stage": "done", "result": result or asr_result()}
        self.service.tick()

    def import_body(self, **changes):
        body = {
            "title": "Планёрка",
            "meetingDate": "2026-12-12",
            "timeZone": "Europe/Moscow",
            "participants": ["Анна", "Олег"],
            "speakerMap": {"a1": "Анна", "a2": "Олег"},
        }
        body.update(changes)
        return body

    # -- upload validation -------------------------------------------------
    def test_upload_queues_job_and_stores_audio_by_signature(self):
        response = self.upload(name="запись.mp3")  # extension lies, bytes are WAV
        self.assertEqual(response.status_code, 202, response.text)
        body = response.json()
        self.assertEqual((body["status"], body["progress"], body["stage"], body["queuePosition"]), ("queued", 0, "queue", 1))
        self.assertEqual(body["durationMs"], 10_000)
        self.assertEqual(body["fileName"], "запись.mp3")
        self.assertEqual([p.name for p in self.audio.iterdir()], [body["jobId"] + ".wav"])

    def test_signatures(self):
        cases = {
            "wav": WAV,
            "mp3": b"ID3\x04" + b"\x00" * 60,
            "flac": b"fLaC" + b"\x00" * 60,
            "ogg": b"OggS" + b"\x00" * 60,
            "opus": b"OggS" + b"\x00" * 24 + b"OpusHead" + b"\x00" * 32,
            "webm": b"\x1a\x45\xdf\xa3" + b"\x00" * 60,
            "m4a": b"\x00\x00\x00\x20ftypM4A " + b"\x00" * 52,
        }
        for expected, head in cases.items():
            self.assertEqual(sniff_format(head), expected)
        self.assertEqual(sniff_format(b"\xff\xfb\x90\x64" + b"\x00" * 60), "mp3")
        self.assertIsNone(sniff_format(b"%PDF-1.7" + b"\x00" * 60))
        self.assertIsNone(sniff_format(b"\xff\xe0" + b"\x00" * 62))  # JPEG-like frame sync, reserved layer

    def test_rejects_unknown_format_415(self):
        response = self.upload(data=b"<html>not audio</html>" * 10, name="x.mp3")
        self.assertEqual(response.status_code, 415)
        self.assertEqual(response.json()["code"], "unsupported_format")
        self.assertIn("WAV, MP3", response.json()["detail"])
        self.assertEqual(list(self.audio.iterdir()), [])

    def test_bad_request_400(self):
        no_file = self.client.post("/api/transcriptions", files={"other": ("a.wav", WAV)})
        self.assertEqual(no_file.status_code, 400)
        self.assertEqual(no_file.json()["detail"], "Добавьте аудиофайл в поле file.")
        raw = self.client.post("/api/transcriptions", content=WAV, headers={"content-type": "audio/wav"})
        self.assertEqual(raw.status_code, 400)

    def test_json_rule_still_applies_elsewhere(self):
        response = self.client.post("/api/meetings", content=WAV, headers={"content-type": "audio/wav"})
        self.assertEqual(response.status_code, 415)

    def test_too_large_413_streamed_and_declared(self):
        with patch.object(transcription, "MAX_BYTES", 1024):
            response = self.upload(data=WAV + b"\x00" * 4096)
        self.assertEqual(response.status_code, 413)
        self.assertIn("100 МБ", response.json()["detail"])
        self.assertEqual(list(self.audio.iterdir()), [])
        declared = self.client.post(
            "/api/transcriptions", content=b"x",
            headers={"content-type": "multipart/form-data; boundary=b", "content-length": str(200 * 1024 * 1024)},
        )
        self.assertEqual(declared.status_code, 413)

    def test_empty_and_unreadable_and_long_422(self):
        self.assertEqual(self.upload(data=b"").status_code, 422)
        self.asr.reject = "unreadable"
        response = self.upload()
        self.assertEqual((response.status_code, response.json()["code"]), (422, "unreadable"))
        self.asr.reject = "too_long"
        response = self.upload()
        self.assertEqual((response.status_code, response.json()["code"]), (422, "too_long"))
        self.assertIn("3 часов", response.json()["detail"])
        self.asr.reject = None
        self.asr.duration = 3 * 3600 * 1000 + 1
        self.assertEqual(self.upload().status_code, 422)
        self.assertEqual(list(self.audio.iterdir()), [])

    def test_asr_down_503_with_retry(self):
        self.asr.down = True
        response = self.upload()
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.headers["retry-after"], "30")
        self.assertEqual(response.json()["code"], "asr_unavailable")
        self.assertEqual(list(self.audio.iterdir()), [])

    def test_not_configured_503(self):
        with patch.dict(os.environ, {"REPLICA_ASR_URL": ""}):
            app = create_app(self.root / "other.sqlite")
        response = self.upload(client=self.session(app))
        self.assertEqual(response.status_code, 503)
        self.assertIn("не настроено", response.json()["detail"])

    def test_requires_session_and_owner_isolation(self):
        anonymous = TestClient(self.app, base_url="http://localhost")
        self.assertEqual(anonymous.post("/api/transcriptions", files={"file": ("a.wav", WAV)}).status_code, 401)
        job_id = self.upload().json()["jobId"]
        other = self.session()
        self.assertEqual(other.get(f"/api/transcriptions/{job_id}").status_code, 404)
        self.assertEqual(other.delete(f"/api/transcriptions/{job_id}").status_code, 404)

    def test_cross_site_upload_is_refused(self):
        response = self.upload(headers={"origin": "https://evil.example"})
        self.assertEqual(response.status_code, 403)

    def test_quota_429(self):
        for _ in range(3):
            self.assertEqual(self.upload().status_code, 202)
        self.assertEqual(self.upload().status_code, 429)

    # -- queue -------------------------------------------------------------
    def test_lifecycle_progress_done_import_and_protocol_run(self):
        job_id = self.upload().json()["jobId"]
        self.service.tick()
        self.assertEqual(self.asr.submitted, [(job_id, job_id + ".wav")])
        self.asr.remote[job_id] = {"status": "processing", "progress": 42, "stage": "recognizing"}
        self.service.tick()
        body = self.client.get(f"/api/transcriptions/{job_id}").json()
        self.assertEqual((body["status"], body["progress"], body["stage"]), ("processing", 42, "recognizing"))
        self.assertNotIn("result", body)

        self.assertEqual(self.client.post(f"/api/transcriptions/{job_id}/import", json=self.import_body()).status_code, 409)
        self.finish(job_id)
        body = self.client.get(f"/api/transcriptions/{job_id}").json()
        self.assertEqual((body["status"], body["progress"]), ("done", 100))
        self.assertEqual(body["result"]["segments"][0]["words"][0]["w"], "Олег")
        self.assertTrue(body["audioAvailable"])

        imported = self.client.post(f"/api/transcriptions/{job_id}/import", json=self.import_body())
        self.assertEqual(imported.status_code, 200, imported.text)
        ids = imported.json()
        self.assertEqual(ids["revision"], 1)
        self.assertEqual(list(self.audio.iterdir()), [], "audio is deleted after import")
        replay = self.client.post(f"/api/transcriptions/{job_id}/import", json=self.import_body())
        self.assertEqual(replay.json(), ids)

        meeting = self.client.get(f"/api/meetings/{ids['meetingId']}").json()
        transcript = meeting["transcript"]
        self.assertEqual((transcript["sourceKind"], transcript["timingOrigin"]), ("asr-json", "audio-start"))
        self.assertEqual([s["speakerId"] for s in transcript["segments"]], ["Анна", "Олег"])
        self.assertEqual([(s["startMs"], s["endMs"]) for s in transcript["segments"]], [(5_000, 6_500), (9_000, 9_400)])
        self.assertEqual(transcript["segments"][0]["rawText"], "Олег проверит договор.")
        done = self.client.get(f"/api/transcriptions/{job_id}").json()
        self.assertEqual(done["import"]["meetingId"], ids["meetingId"])
        self.assertFalse(done["audioAvailable"])

        run = self.client.post("/api/runs", json={
            "requestId": "run-asr", "mode": "manual", "transcript": "заменится", "participants": ["Анна"],
            "timeZone": "UTC", "meetingDate": "2026-12-12", "meetingId": ids["meetingId"],
            "sourceRevisionId": ids["sourceRevisionId"],
        })
        self.assertEqual(run.status_code, 200, run.text)
        self.assertEqual(run.json()["meetingTitle"], "Планёрка")

    def test_edit_preserves_segment_timing_and_unedited_words(self):
        job = self.upload().json()["jobId"]
        self.finish(job)
        url = f"/api/transcriptions/{job}/import"
        for invalid in ({"a1": " "}, {"unknown": "Текст"}):
            self.assertEqual(self.client.post(url, json=self.import_body(textMap=invalid)).status_code, 422)
        edited = "Олег проверит смету."
        result = self.client.post(url, json=self.import_body(textMap={"a1": edited}))
        self.assertEqual(result.status_code, 200, result.text)
        transcript = self.client.get(f"/api/meetings/{result.json()['meetingId']}").json()["transcript"]
        self.assertEqual(transcript["segments"][0]["rawText"], edited)
        self.assertEqual(transcript["words"][0], dict(raw=edited, startMs=5000, endMs=6500, confidence=None))
        self.assertEqual(transcript["words"][1]["raw"], "Хорошо.")
        self.assertEqual(transcript["segments"][1]["firstWord"], 1)

    def test_import_validation(self):
        job_id = self.upload().json()["jobId"]
        self.finish(job_id)
        url = f"/api/transcriptions/{job_id}/import"
        unknown = self.client.post(url, json=self.import_body(speakerMap={"zz": "Анна"}))
        self.assertEqual((unknown.status_code, unknown.json()["code"]), (422, "speaker_map"))
        stranger = self.client.post(url, json=self.import_body(speakerMap={"a1": "Борис"}))
        self.assertEqual(stranger.status_code, 422)
        self.assertIn("участников", stranger.json()["detail"])
        bad_zone = self.client.post(url, json=self.import_body(timeZone="Mars/Base"))
        self.assertEqual(bad_zone.status_code, 422)
        unassigned = self.client.post(url, json=self.import_body(speakerMap={}))
        self.assertEqual(unassigned.status_code, 200, unassigned.text)

    def test_one_job_at_a_time_and_queue_position(self):
        first = self.upload().json()["jobId"]
        second = self.upload().json()["jobId"]
        self.assertEqual(self.client.get(f"/api/transcriptions/{second}").json()["queuePosition"], 2)
        self.service.tick()
        self.service.tick()
        self.assertEqual([j for j, _ in self.asr.submitted], [first])
        self.assertEqual(self.client.get(f"/api/transcriptions/{second}").json()["queuePosition"], 1)
        self.finish(first)
        self.service.tick()
        self.assertEqual([j for j, _ in self.asr.submitted], [first, second])

    def test_asr_failures_map_to_user_errors(self):
        job_id = self.upload().json()["jobId"]
        self.service.tick()
        self.asr.remote[job_id] = {"status": "failed", "error": {"code": "no_speech", "message": "В записи не найдено речи."}}
        self.service.tick()
        body = self.client.get(f"/api/transcriptions/{job_id}").json()
        self.assertEqual(body["status"], "failed")
        self.assertEqual(body["error"], {"code": "no_speech", "message": "В записи не найдено речи.", "retryable": False})
        self.assertEqual(list(self.audio.iterdir()), [])

    def test_model_failure_retries_then_fails_retryable(self):
        job_id = self.upload().json()["jobId"]
        for attempt in range(3):
            self.service.tick()
            self.assertEqual(len(self.asr.submitted), attempt + 1)
            self.asr.remote[job_id] = {"status": "failed", "error": {"code": "model_failed", "message": "x"}}
            self.service.tick()
        body = self.client.get(f"/api/transcriptions/{job_id}").json()
        self.assertEqual(body["status"], "failed")
        self.assertEqual(body["error"]["code"], "model_failed")
        self.assertTrue(body["error"]["retryable"])

    def test_asr_unreachable_keeps_job_queued(self):
        job_id = self.upload().json()["jobId"]
        self.asr.down = True
        self.service.tick()
        self.assertEqual(self.client.get(f"/api/transcriptions/{job_id}").json()["status"], "queued")
        self.asr.down = False
        self.service.tick()
        self.assertEqual(self.client.get(f"/api/transcriptions/{job_id}").json()["status"], "processing")

    def test_cancel(self):
        job_id = self.upload().json()["jobId"]
        self.service.tick()
        response = self.client.delete(f"/api/transcriptions/{job_id}")
        self.assertEqual(response.status_code, 204)
        self.assertEqual(self.asr.cancelled, [job_id])
        self.assertEqual(self.client.get(f"/api/transcriptions/{job_id}").status_code, 404)
        self.assertEqual(list(self.audio.iterdir()), [])
        self.service.tick()  # a stale remote state must not resurrect the job
        self.assertEqual(self.client.get(f"/api/transcriptions/{job_id}").status_code, 404)

    def test_queue_survives_api_restart(self):
        running = self.upload().json()["jobId"]
        waiting = self.upload().json()["jobId"]
        self.service.tick()
        self.asr.remote[running] = {"status": "processing", "progress": 30, "stage": "recognizing"}
        self.service.tick()

        app, service = self.make_app()  # same database and audio volume
        client = self.session(app)
        client.cookies.update(self.client.cookies)
        self.assertEqual(client.get(f"/api/transcriptions/{running}").json()["progress"], 30)
        self.assertEqual(client.get(f"/api/transcriptions/{waiting}").json()["status"], "queued")

        self.asr.remote.clear()  # asr restarted too and forgot the job
        service.tick()
        service.tick()
        self.assertEqual([j for j, _ in self.asr.submitted], [running, running])
        self.asr.remote[running] = {"status": "done", "result": asr_result()}
        service.tick()
        service.tick()
        self.assertEqual(client.get(f"/api/transcriptions/{running}").json()["status"], "done")
        self.assertEqual(self.asr.submitted[-1][0], waiting)

    def test_audio_expires_after_24_hours(self):
        stale = self.upload().json()["jobId"]
        done = self.upload().json()["jobId"]
        self.service.tick()  # `stale` goes to asr first
        self.asr.remote[stale] = {"status": "processing", "progress": 5, "stage": "recognizing"}
        later = self.service.clock() + 24 * 3600 + 1
        with patch.object(self.service, "clock", lambda: later):
            self.service.tick()
        body = self.client.get(f"/api/transcriptions/{stale}").json()
        self.assertEqual((body["status"], body["error"]["code"]), ("failed", "expired"))
        self.assertIn(stale, self.asr.cancelled)
        self.assertEqual(self.client.get(f"/api/transcriptions/{done}").json()["error"]["code"], "expired")
        self.assertEqual(list(self.audio.iterdir()), [])

    def test_cors_preflight_allows_delete(self):
        with patch.dict(os.environ, {"REPLICA_CORS_ORIGINS": "https://brojs.example"}):
            app, _ = self.make_app()
        response = TestClient(app, base_url="http://localhost").options(
            "/api/transcriptions/x", headers={"origin": "https://brojs.example", "access-control-request-method": "DELETE"}
        )
        self.assertIn("DELETE", response.headers["access-control-allow-methods"])

    def test_build_transcript_handles_empty_words_segment_with_and_without_edit(self):
        empty_words_result = {
            "model": "v4_rnnt",
            "durationMs": 5_000,
            "segments": [
                {"id": "a1", "startMs": 1_000, "endMs": 2_500, "text": "Исходная реплика.", "speaker": None, "words": []},
            ],
        }
        edited = transcription.build_transcript(empty_words_result, {"a1": "Анна"}, {"a1": "Исправленная реплика."})
        self.assertEqual(edited["segments"][0]["rawText"], "Исправленная реплика.")
        self.assertEqual((edited["segments"][0]["startMs"], edited["segments"][0]["endMs"]), (1_000, 2_500))
        self.assertEqual(len(edited["words"]), 1)

        unedited = transcription.build_transcript(empty_words_result, {"a1": "Анна"})
        self.assertEqual(unedited["segments"][0]["rawText"], "Исходная реплика.")
        self.assertEqual((unedited["segments"][0]["startMs"], unedited["segments"][0]["endMs"]), (1_000, 2_500))

    def test_concurrent_uploads_enforce_quota_without_toctou_bypass(self):
        import concurrent.futures
        import threading

        count_lock = threading.Lock()
        in_probe = 0
        all_three_in_probe = threading.Event()
        release = threading.Event()
        original_probe = self.asr.probe

        def blocking_probe(file):
            nonlocal in_probe
            with count_lock:
                in_probe += 1
                if in_probe == 3:
                    all_three_in_probe.set()
            if not release.wait(timeout=5.0):
                raise TimeoutError("probe release timeout")
            return original_probe(file)

        cookie_copy = dict(self.client.cookies)

        def do_upload():
            c = TestClient(self.app, base_url="http://localhost")
            c.cookies.update(cookie_copy)
            return c.post("/api/transcriptions", files={"file": ("clip.wav", WAV, "audio/wav")})

        with patch.object(self.asr, "probe", side_effect=blocking_probe):
            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                in_flight = [pool.submit(do_upload) for _ in range(3)]
                try:
                    self.assertTrue(all_three_in_probe.wait(timeout=5.0))
                    # While 3 uploads are still in probe (not yet inserted in DB), a 4th MUST be rejected with 429
                    fourth = do_upload()
                    self.assertEqual(fourth.status_code, 429, fourth.text)
                    self.assertEqual(fourth.json()["code"], "too_many_jobs")
                finally:
                    release.set()
                statuses = [f.result(timeout=5.0).status_code for f in in_flight]
        self.assertEqual(statuses, [202, 202, 202])
        self.assertEqual(self.service._inflight_uploads, {})


TEST_DSN = os.environ.get("REPLICA_TEST_POSTGRES_DSN")


@unittest.skipUnless(TEST_DSN, "set REPLICA_TEST_POSTGRES_DSN to run PostgreSQL tests")
class TranscriptionApiPostgres(TranscriptionApi):
    """The same queue on PostgreSQL: create_app(None) with REPLICA_DATABASE_URL."""

    def setUp(self):
        import psycopg
        from psycopg import sql
        from psycopg.conninfo import conninfo_to_dict, make_conninfo

        name = f"asr_test_{uuid4().hex}"
        with psycopg.connect(TEST_DSN, autocommit=True) as db:
            db.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(name)))

        def drop():
            with psycopg.connect(TEST_DSN, autocommit=True) as db:
                db.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(name)))

        self.addCleanup(drop)
        options = conninfo_to_dict(TEST_DSN).get("options", "")
        env = patch.dict(os.environ, {
            "REPLICA_DATABASE_URL": make_conninfo(TEST_DSN, options=f"{options} -c search_path={name}".strip()),
        })
        env.start()
        self.addCleanup(env.stop)
        super().setUp()

    def database(self):
        return None

    def test_not_configured_503(self):
        with patch.dict(os.environ, {"REPLICA_ASR_URL": ""}):
            app = create_app(None)
        response = self.upload(client=self.session(app))
        self.assertEqual(response.status_code, 503)


if __name__ == "__main__":
    unittest.main()
