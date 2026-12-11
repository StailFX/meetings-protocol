"""Integration tests against a real PostgreSQL server in disposable schemas."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier, Event
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from server.app import build_run, create_app
from server.store import FlowError

TEST_DSN = os.environ.get("REPLICA_TEST_POSTGRES_DSN")
MEETING = {
    "transcript": "Подготовить макет приглашения.\nСобрать отзывы.",
    "participants": ["Анна", "Олег"],
    "timeZone": "Europe/Moscow",
    "meetingDate": "2026-12-11",
    "mode": "manual",
}


@unittest.skipUnless(TEST_DSN, "set REPLICA_TEST_POSTGRES_DSN to run PostgreSQL tests")
class PostgresTests(unittest.TestCase):
    def setUp(self):
        import psycopg
        from psycopg import sql
        from psycopg.conninfo import conninfo_to_dict, make_conninfo

        from server.pg_store import PostgresStore

        name = f"f2_test_{uuid4().hex}"
        schema = sql.Identifier(name)
        with psycopg.connect(TEST_DSN, autocommit=True) as db:
            db.execute(sql.SQL("CREATE SCHEMA {}").format(schema))

        def drop_schema():
            with psycopg.connect(TEST_DSN, autocommit=True) as db:
                db.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(schema))

        self.addCleanup(drop_schema)
        options = conninfo_to_dict(TEST_DSN).get("options", "")
        self.dsn = make_conninfo(
            TEST_DSN, options=f"{options} -c search_path={name}".strip()
        )
        self.store = PostgresStore(self.dsn)

    def start(self):
        def build():
            run = build_run(MEETING)
            run["openQuestions"] = [
                {"id": "question", "text": "Кто согласует макет?", "segmentId": "s1"}
            ]
            return run

        return self.store.start("team", {"requestId": "start"}, build)

    @staticmethod
    def answer(run):
        return {
            "requestId": "answer",
            "expectedRevision": 1,
            "actionId": run["actions"][0]["id"],
            "title": "Подготовить макет",
            "assignee": "Анна",
            "dueDate": "2026-12-15",
        }

    @staticmethod
    def publication(run):
        return {
            "requestId": "publish",
            "expectedRevision": 2,
            "proposalIds": [run["actions"][0]["id"]],
        }

    def checkpoint(self, run_id):
        import psycopg
        from langgraph.checkpoint.postgres import PostgresSaver
        from psycopg.rows import dict_row

        config = {"configurable": {"thread_id": run_id}}
        with psycopg.connect(self.dsn, autocommit=True, row_factory=dict_row) as db:
            return PostgresSaver(db).get_tuple(config)

    def test_resume_in_new_process_then_publish_to_board(self):
        run = self.start()
        run_id = run["runId"]
        answer = self.answer(run)
        before = self.checkpoint(run_id)
        code = (
            "import json, os, sys\n"
            "from server.pg_store import PostgresStore\n"
            "store = PostgresStore(os.environ['REPLICA_TEST_POSTGRES_DSN'])\n"
            "print(json.dumps(store.change('team', sys.argv[1], json.loads(sys.argv[2]))))"
        )
        result = subprocess.run(
            [sys.executable, "-c", code, run_id, json.dumps(answer)],
            capture_output=True,
            text=True,
            check=True,
            timeout=15,
            env={**os.environ, "REPLICA_TEST_POSTGRES_DSN": self.dsn},
        )
        self.assertEqual(
            self.store.change("team", run_id, answer), json.loads(result.stdout)
        )
        after = self.checkpoint(run_id)
        self.assertNotEqual(before.config, after.config)
        self.assertEqual(after.checkpoint["channel_values"]["revision"], 2)

        publish = self.publication(run)
        result = self.store.change("team", run_id, publish, publish=True)
        self.assertEqual(
            self.store.change("team", run_id, publish, publish=True), result
        )
        self.assertIsNone(self.store.get("team", run_id)["actions"][1]["taskId"])
        [card] = self.store.list_items("team", "tasks")
        self.assertEqual([card["id"]], result["taskIds"])
        self.assertEqual(card["quote"], MEETING["transcript"].splitlines()[0])
        self.assertEqual(
            self.store.list_items("team", "questions"),
            [dict(run["openQuestions"][0], status="open", revision=1, meetingTitle=run["meetingTitle"])],
        )
        self.assertEqual(self.store.list_items("outsider", "tasks"), [])
        with self.assertRaises(FlowError) as error:
            self.store.get("outsider", run_id)
        self.assertEqual(error.exception.status, 404)

    def test_concurrent_start_builds_only_once(self):
        entered, release = Event(), Event()
        body = {"requestId": "slow-start"}

        def slow_build():
            entered.set()
            if not release.wait(10):
                raise TimeoutError("test timed out waiting for retry")
            return build_run(MEETING)

        def unexpected_builder():
            self.fail("replayed start called the builder")

        with ThreadPoolExecutor(1) as pool:
            first = pool.submit(self.store.start, "team", body, slow_build)
            try:
                self.assertTrue(entered.wait(5))
                with self.assertRaises(FlowError) as error:
                    self.store.start("team", body, unexpected_builder)
                self.assertEqual(error.exception.status, 425)
            finally:
                release.set()
            initial = first.result(timeout=10)
        self.assertEqual(self.store.start("team", body, unexpected_builder), initial)

    def race_publish(self, identical):
        run = self.start()
        run_id = run["runId"]
        self.store.change("team", run_id, self.answer(run))
        publish = self.publication(run)
        barrier = Barrier(2)

        def request(index):
            body = (
                publish if identical or index == 0 else dict(publish, requestId="other")
            )
            barrier.wait(timeout=5)
            try:
                return self.store.change("team", run_id, body, publish=True)
            except FlowError as error:
                return error.status

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(request, range(2)))
        self.assertEqual(len(self.store.list_items("team", "tasks")), 1)
        self.assertEqual(self.store.get("team", run_id)["revision"], 3)
        return results

    def test_concurrent_same_publish_returns_one_receipt(self):
        first, second = self.race_publish(identical=True)
        self.assertIsInstance(first, dict)
        self.assertEqual(first, second)

    def test_concurrent_distinct_publish_rejects_stale_revision(self):
        results = self.race_publish(identical=False)
        self.assertEqual(sum(isinstance(result, dict) for result in results), 1)
        self.assertIn(409, results)

    def test_receipt_failure_rolls_back_domain_and_checkpoint(self):
        import psycopg

        run = self.start()
        run_id = run["runId"]
        edited = self.store.change("team", run_id, self.answer(run))
        before = self.checkpoint(run_id)
        with psycopg.connect(self.dsn, autocommit=True) as db:
            db.execute(
                "ALTER TABLE receipts ADD CONSTRAINT reject_publish CHECK (key <> 'publish')"
            )

        publish = self.publication(run)
        with self.assertRaises(psycopg.errors.CheckViolation):
            self.store.change("team", run_id, publish, publish=True)
        self.assertEqual(self.checkpoint(run_id), before)
        self.assertEqual(self.store.get("team", run_id), edited)
        self.assertEqual(self.store.list_items("team", "tasks"), [])
        self.assertEqual(self.store.list_items("team", "questions"), [])
        with psycopg.connect(self.dsn, autocommit=True) as db:
            self.assertEqual(
                db.execute("SELECT COUNT(*) FROM publications").fetchone()[0], 0
            )
            db.execute("ALTER TABLE receipts DROP CONSTRAINT reject_publish")

        result = self.store.change("team", run_id, publish, publish=True)
        self.assertEqual(len(result["taskIds"]), 1)

    def test_http_selects_postgres_but_explicit_sqlite_path_overrides(self):
        settings = {"REPLICA_DATABASE_URL": self.dsn}
        with (
            patch.dict(os.environ, settings),
            tempfile.TemporaryDirectory() as directory,
        ):
            postgres = TestClient(create_app(), base_url="http://localhost")
            sqlite = TestClient(
                create_app(Path(directory) / "flow.sqlite3"),
                base_url="http://localhost",
            )
            postgres.get("/api/session")
            sqlite.cookies.update(postgres.cookies)
            body = {**MEETING, "requestId": "start\x00continued"}
            started = postgres.post("/api/runs", json=body)
            self.assertEqual(started.status_code, 200, started.text)
            url = "/api/runs/" + started.json()["runId"]
            restarted = TestClient(create_app(), base_url="http://localhost")
            restarted.cookies.update(postgres.cookies)
            self.assertEqual(restarted.get(url).json(), started.json())
            self.assertEqual(restarted.post("/api/runs", json=body).json(), started.json())
            self.assertEqual(sqlite.get(url).status_code, 404)

    def test_explicit_empty_postgres_config_rejects_sqlite_fallback(self):
        with (
            patch.dict(os.environ, {"REPLICA_DATABASE_URL": ""}),
            self.assertRaisesRegex(ValueError, "REPLICA_DATABASE_URL"),
        ):
            create_app()
