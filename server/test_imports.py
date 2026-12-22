"""The import, protocol and evidence endpoints must agree on immutable IDs."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path
import json
import os
from uuid import uuid4
from unittest.mock import patch
import tempfile
import unittest

from fastapi.testclient import TestClient
from server import imported_meetings as imports
from server.app import create_app


def import_body():
    text = "Анна: сверю макет."
    return dict(
        requestId="save",
        title="Проверка",
        meetingDate="2026-12-11",
        timeZone="Europe/Moscow",
        participants=["Анна"],
        transcript={
            "sourceKind": "text",
            "schemaVersion": 1,
            "normalizerVersion": 1,
            "timingOrigin": None,
            "original": text,
            "words": [],
            "segments": [
                {
                    "id": "s1",
                    "ordinal": 0,
                    "sourceStart": 0,
                    "sourceEnd": len(text),
                    "rawText": text,
                    "speakerId": "Анна",
                    "startMs": None,
                    "endMs": None,
                }
            ],
        },
    )


class Imports(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.app = create_app(Path(directory.name) / "test.sqlite")
        self.client = self.session()

    def session(self):
        client = TestClient(self.app, base_url="http://localhost")
        client.get("/api/session")
        return client

    def save(self, body):
        response = self.client.post("/api/meetings", json=body)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_import_update_replay_publish_and_private_source(self):
        body = import_body()
        with ThreadPoolExecutor(2) as pool:
            saved, replay = pool.map(self.save, [body, body])
        self.assertEqual(saved, replay)
        mid, rid = saved["id"], saved["sourceRevisionId"]
        segment = rid + ":s1"
        source_url = f"/api/sources/{mid}/segments/{segment}"
        self.assertEqual(
            self.client.get(source_url).json()["segments"][0]["id"], segment
        )
        self.assertIsNone(self.client.get(source_url).json()["meeting"]["runId"])
        updated = self.save(
            dict(
                body, requestId="edit", meetingId=mid, expectedRevision=1, title="Новая"
            )
        )
        self.assertEqual(updated["revision"], 2)
        self.assertEqual(self.save(body), saved)
        self.assertEqual(
            self.client.post(
                "/api/meetings", json=dict(body, title="Иная")
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.post(
                "/api/meetings",
                json=dict(body, requestId="stale", meetingId=mid, expectedRevision=1),
            ).status_code,
            409,
        )
        summaries = self.client.get("/api/meetings").json()["meetings"]
        self.assertEqual(
            [(m["title"], m["segmentCount"]) for m in summaries], [("Новая", 1)]
        )
        self.assertNotIn("transcript", summaries[0])
        self.assertEqual(
            self.client.get(f"/api/meetings/{mid}?sourceRevisionId={rid}").json(), saved
        )
        start = dict(
            requestId="run",
            mode="manual",
            transcript="Подменённый текст",
            participants=["Борис"],
            timeZone="UTC",
            meetingTitle="Иная",
            meetingDate="2026-01-01",
            meetingId=mid,
            sourceRevisionId=rid,
        )
        run_response = self.client.post("/api/runs", json=start)
        self.assertEqual(run_response.status_code, 200, run_response.text)
        run = run_response.json()
        self.assertEqual(
            (
                run["meetingId"],
                run["sourceRevisionId"],
                run["participants"],
                run["meetingTitle"],
            ),
            (mid, rid, ["Анна"], "Проверка"),
        )
        summary = self.client.get("/api/runs").json()["meetings"][0]
        self.assertEqual((summary["runId"], summary["sourceRevisionId"]), (run["runId"], rid))
        action = run["actions"][0]
        self.assertEqual(action["segmentId"], segment)
        self.assertEqual(action["quote"], body["transcript"]["original"])
        path = "/api/runs/" + run["runId"]
        edited = self.client.post(
            path + "/answer",
            json=dict(
                requestId="ans",
                expectedRevision=1,
                actionId=action["id"],
                assignee="Анна",
                title="Сверить",
                dueDate="2026-12-15",
            ),
        )
        self.assertEqual(edited.status_code, 200, edited.text)
        published = self.client.post(
            path + "/publish",
            json=dict(requestId="pub", expectedRevision=2, proposalIds=[action["id"]]),
        )
        self.assertEqual(published.status_code, 200, published.text)
        src = self.client.get(source_url).json()
        self.assertEqual(
            src["linkedTasks"][0]["source"], {"meetingId": mid, "segmentId": segment}
        )
        self.assertEqual(src["meeting"]["title"], "Проверка")
        other = self.session()
        for path in [source_url, f"/api/meetings/{mid}"]:
            self.assertEqual(other.get(path).status_code, 404)
        self.assertEqual(other.post("/api/runs", json=start).status_code, 404)
        self.assertEqual(other.get("/api/meetings").json()["meetings"], [])

    def test_utf16_offsets_and_invalid_ranges(self):
        body = import_body()
        transcript = body["transcript"]
        transcript["original"] = "🌿 " + transcript["original"]
        segment = transcript["segments"][0]
        segment.update(sourceStart=3, sourceEnd=3 + segment["sourceEnd"])
        self.save(body)
        bad = deepcopy(body)
        bad["transcript"]["segments"][0]["sourceStart"] = 2
        self.assertEqual(self.client.post("/api/meetings", json=bad).status_code, 422)

    def test_glossa_source_keeps_word_ranges_and_ms(self):
        body = import_body()
        words = [
            {"word": "Смета", "start": 0.125, "end": 0.42},
            {"word": "готова.", "start": 0.426, "end": 1.2},
        ]
        source = body["transcript"]
        source.update(
            sourceKind="glossa-json",
            original=json.dumps({"words": words}, ensure_ascii=False),
            timingOrigin="unknown",
            words=[
                dict(raw="Смета", startMs=125, endMs=420, confidence=None),
                dict(raw="готова.", startMs=426, endMs=1200, confidence=None),
            ],
            segments=[
                dict(
                    id="s1",
                    ordinal=0,
                    rawText="Смета готова.",
                    firstWord=0,
                    endWordExclusive=2,
                    speakerId=None,
                    startMs=125,
                    endMs=1200,
                )
            ],
        )
        saved = self.save(body)
        seg = saved["transcript"]["segments"][0]
        self.assertEqual(saved["transcript"]["words"], source["words"])
        evidence = self.client.get(
            f"/api/sources/{saved['id']}/segments/{seg['id']}"
        ).json()
        self.assertEqual(
            (evidence["segments"][0]["startMs"], evidence["segments"][0]["endMs"]),
            (125, 1200),
        )
        other = self.save(dict(body, requestId="two"))
        self.assertEqual(
            self.client.get(
                f"/api/sources/{other['id']}/segments/{seg['id']}"
            ).status_code,
            404,
        )
        source["words"][0]["endMs"] = 2
        self.assertEqual(self.client.post("/api/meetings", json=body).status_code, 422)

    def test_metadata_patch_archive_delete_and_latest_run_link(self):
        saved = self.save(dict(import_body(), agendaId="ag-1"))
        mid, rid = saved["id"], saved["sourceRevisionId"]
        self.assertEqual(saved["agendaId"], "ag-1")

        # Edit metadata without creating a new sourceRevisionId.
        patched = self.client.patch(
            f"/api/meetings/{mid}",
            json={
                "title": "Обновлённое название",
                "meetingDate": "2026-12-18",
                "participants": ["Анна", "Олег"],
            },
        )
        self.assertEqual(patched.status_code, 200, patched.text)
        body = patched.json()
        self.assertEqual(body["sourceRevisionId"], rid)
        self.assertEqual(body["revision"], 1)
        self.assertEqual(body["title"], "Обновлённое название")
        self.assertEqual(body["meetingDate"], "2026-12-18")
        self.assertEqual(body["participants"], ["Анна", "Олег"])

        # Archive & unarchive.
        archived = self.client.patch(f"/api/meetings/{mid}", json={"archived": True})
        self.assertEqual(archived.status_code, 200, archived.text)
        self.assertTrue(archived.json()["archived"])
        listed = self.client.get("/api/meetings").json()["meetings"]
        self.assertTrue(listed[0]["archived"])
        unarchived = self.client.patch(f"/api/meetings/{mid}", json={"archived": False})
        self.assertEqual(unarchived.status_code, 200)
        self.assertFalse(unarchived.json().get("archived", False))

        # Start a protocol run and verify latestRun persists on GET /api/meetings and GET /api/meetings/{id}.
        run = self.client.post(
            "/api/runs",
            json=dict(
                requestId="run-link",
                mode="manual",
                transcript="Анна: сверю макет.",
                participants=["Анна", "Олег"],
                timeZone="Europe/Moscow",
                meetingTitle="Обновлённое название",
                meetingDate="2026-12-18",
                meetingId=mid,
                sourceRevisionId=rid,
            ),
        ).json()
        listing = self.client.get("/api/meetings").json()["meetings"][0]
        self.assertEqual(listing["latestRun"]["runId"], run["runId"])
        self.assertEqual(listing["latestRun"]["publishedCount"], 0)
        self.assertEqual(listing["latestRun"]["actionCount"], 1)
        detail = self.client.get(f"/api/meetings/{mid}").json()
        self.assertEqual(detail["latestRun"]["runId"], run["runId"])

        # Publish a task -> DELETE meeting must be blocked with 409 meeting_has_tasks.
        action_id = run["actions"][0]["id"]
        self.assertEqual(
            self.client.post(
                f"/api/runs/{run['runId']}/answer",
                json={
                    "requestId": "ans-1",
                    "expectedRevision": 1,
                    "actionId": action_id,
                    "title": "Сверить макет",
                    "assignee": "Анна",
                    "dueDate": "2026-12-23",
                },
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                f"/api/runs/{run['runId']}/publish",
                json={"requestId": "pub-1", "expectedRevision": 2, "proposalIds": [action_id]},
            ).status_code,
            200,
        )
        blocked = self.client.delete(f"/api/meetings/{mid}")
        self.assertEqual((blocked.status_code, blocked.json()["code"]), (409, "meeting_has_tasks"))

        # A draft meeting without published tasks can be deleted cleanly.
        draft = self.save(dict(import_body(), requestId="draft-del", title="Черновик"))
        deleted = self.client.delete(f"/api/meetings/{draft['id']}")
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertTrue(deleted.json()["deleted"])
        self.assertEqual(self.client.get(f"/api/meetings/{draft['id']}").status_code, 404)

    def test_question_preserves_source_meeting(self):
        mid = self.save(import_body())["id"]
        question = self.client.post("/api/questions", json={
            "requestId": "source-q", "meetingId": mid, "text": "Кто сверит макет?",
            "segmentId": "s1", "quote": "Анна: сверю макет.",
        })
        self.assertEqual(question.status_code, 200, question.text)
        blocked = self.client.delete(f"/api/meetings/{mid}")
        self.assertEqual((blocked.status_code, blocked.json().get("code")), (409, "meeting_has_questions"))
        self.assertEqual(self.client.get(f"/api/meetings/{mid}").status_code, 200)

    def test_seed_demo_populates_imported_meetings_idempotently(self):
        self.assertEqual(self.client.post("/api/demo/seed", json={}).status_code, 200)
        self.assertEqual(self.client.post("/api/demo/seed", json={}).status_code, 200)

        listed = self.client.get("/api/meetings")
        self.assertEqual(listed.status_code, 200, listed.text)
        meetings = listed.json()["meetings"]
        self.assertEqual(len(meetings), 3)
        by_id = {m["id"]: m for m in meetings}
        self.assertEqual(
            {mid: (m["title"], m["meetingDate"], m["segmentCount"]) for mid, m in by_id.items()},
            {
                "m1": ("Планёрка по смете", "2026-12-09", 3),
                "m2": ("Согласование договора", "2026-12-08", 2),
                "m3": ("Подготовка запуска", "2026-12-10", 3),
            },
        )
        for m in meetings:
            self.assertNotIn("transcript", m)

        m1_resp = self.client.get("/api/meetings/m1")
        self.assertEqual(m1_resp.status_code, 200, m1_resp.text)
        m1 = m1_resp.json()
        self.assertEqual(m1["title"], "Планёрка по смете")
        self.assertEqual(m1["participants"], ["Анна", "Олег"])
        self.assertEqual(m1["meetingDate"], "2026-12-09")
        self.assertEqual(len(m1["transcript"]["segments"]), 3)
        self.assertEqual(
            [s["id"] for s in m1["transcript"]["segments"]], ["t1-s", "m1-s2", "q1-s"]
        )
        imports.Transcript.model_validate(m1["transcript"])
        self.assertEqual(
            self.client.get(
                f"/api/meetings/m1?sourceRevisionId={m1['sourceRevisionId']}"
            ).json(),
            m1,
        )

        source = self.client.get("/api/sources/m1/segments/t1-s")
        self.assertEqual(source.status_code, 200, source.text)
        self.assertEqual(source.json()["meeting"]["runId"], "demo-run-m1")
        self.assertEqual(len(source.json()["linkedTasks"]), 1)

        # A second isolated session can also seed demo meetings without PK conflicts.
        other = self.session()
        self.assertEqual(other.post("/api/demo/seed", json={}).status_code, 200)
        other_meetings = other.get("/api/meetings").json()["meetings"]
        self.assertEqual(len(other_meetings), 3)
        self.assertEqual(
            {m["title"] for m in other_meetings},
            {"Планёрка по смете", "Согласование договора", "Подготовка запуска"},
        )

    def test_import_deduplicates_participants_and_matches_speakers_case_insensitively(self):
        body = import_body()
        body["requestId"] = "case-import"
        body["participants"] = ["Анна", "АННА", "Олег"]
        body["transcript"]["segments"][0]["speakerId"] = "анна"
        saved = self.save(body)
        self.assertEqual(saved["participants"], ["Анна", "Олег"])
        self.assertEqual(saved["transcript"]["segments"][0]["speakerId"], "Анна")

    def test_pick_latest_run_is_deterministic_regardless_of_candidate_order(self):
        older = {
            "runId": "run-a",
            "phase": "review",
            "actionCount": 1,
            "publishedCount": 0,
            "sourceRevisionId": "rev-1",
            "createdAt": "2026-12-10T10:00:00Z",
            "meetingDate": "2026-12-10",
            "revision": 1,
        }
        newer = {
            "runId": "run-b",
            "phase": "published",
            "actionCount": 1,
            "publishedCount": 1,
            "sourceRevisionId": "rev-1",
            "createdAt": "2026-12-11T10:00:00Z",
            "meetingDate": "2026-12-11",
            "revision": 2,
        }
        self.assertEqual(imports._pick_latest_run([older, newer], "rev-1")["runId"], "run-b")
        self.assertEqual(imports._pick_latest_run([newer, older], "rev-1")["runId"], "run-b")


@unittest.skipUnless(
    os.environ.get("REPLICA_TEST_POSTGRES_DSN"), "set REPLICA_TEST_POSTGRES_DSN"
)
class PostgresImports(Imports):
    def setUp(self):
        import psycopg
        from psycopg import sql
        from psycopg.conninfo import make_conninfo

        dsn = os.environ["REPLICA_TEST_POSTGRES_DSN"]
        schema = sql.Identifier("import_test_" + uuid4().hex)
        admin = psycopg.connect(dsn, autocommit=True)
        self.addCleanup(admin.close)
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(schema))
        self.addCleanup(admin.execute, sql.SQL("DROP SCHEMA {} CASCADE").format(schema))
        self.dsn = make_conninfo(dsn, options="-csearch_path=" + schema.as_string(admin))
        with patch.dict(os.environ, {"REPLICA_DATABASE_URL": self.dsn}):
            self.app = create_app()
        self.client = self.session()

    def test_schema_rollback_and_reapply(self):
        import psycopg
        from server.pg_store import PostgresStore

        down = Path(__file__).with_name("imports_down.sql").read_text()
        with psycopg.connect(self.dsn, autocommit=True) as db:
            db.execute(down)
            self.assertIsNone(db.execute("SELECT to_regclass('imported_revisions')").fetchone()[0])
        PostgresStore(self.dsn)
        saved = self.save(import_body())
        with psycopg.connect(self.dsn, autocommit=True) as db:
            with self.assertRaises(psycopg.errors.RaiseException):
                db.execute(down)
        self.assertEqual(self.client.get("/api/meetings/" + saved["id"]).json(), saved)
