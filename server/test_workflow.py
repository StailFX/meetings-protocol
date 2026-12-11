import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from server.app import build_run
from server.store import Store, FlowError


class DurableReviewTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "flow.sqlite3"
        self.store = Store(self.path)
        self.run = self.store.start(
            "team",
            {"requestId": "start"},
            lambda: build_run(
                {
                    "transcript": "Подготовить макет.",
                    "participants": ["Анна"],
                    "timeZone": "Europe/Moscow",
                    "meetingDate": "2026-12-11",
                    "mode": "manual",
                }
            ),
        )
        self.rid = self.run["runId"]
        self.aid = self.run["actions"][0]["id"]
        self.body = {
            "requestId": "answer",
            "expectedRevision": 1,
            "actionId": self.aid,
            "title": "Макет",
            "assignee": "Анна",
            "dueDate": "2026-12-14",
        }

    def snapshot(self):
        from langgraph.checkpoint.sqlite import SqliteSaver
        from server.workflow import review_graph

        with closing(sqlite3.connect(self.path, check_same_thread=False)) as db:
            return review_graph(SqliteSaver(db), None).get_state(
                {"configurable": {"thread_id": self.rid}}
            )

    def test_resume_in_new_process_then_publish_to_completion(self):
        before = self.snapshot()
        self.assertTrue(before.interrupts)
        self.assertEqual(before.interrupts[0].value["phase"], "awaiting_clarification")
        code = (
            "import sys,json; from server.store import Store; "
            "print(json.dumps(Store(sys.argv[1]).change('team',sys.argv[2],json.loads(sys.argv[3]))))"
        )
        result = subprocess.run(
            [
                sys.executable,
                "-c",
                code,
                str(self.path),
                self.rid,
                json.dumps(self.body),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(
            json.loads(result.stdout), self.store.change("team", self.rid, self.body)
        )
        after = self.snapshot()
        self.assertNotEqual(before.config, after.config)
        self.assertEqual(after.interrupts[0].value["phase"], "review")
        self.assertEqual(after.values["revision"], 2)
        with self.assertRaises(FlowError):
            self.store.change("team", self.rid, dict(self.body, requestId="stale"))
        self.assertEqual(after.config, self.snapshot().config)
        publish = {
            "expectedRevision": 2,
            "requestId": "publish",
            "proposalIds": [self.aid],
        }
        first = self.store.change("team", self.rid, publish, publish=True)
        self.assertEqual(
            first, self.store.change("team", self.rid, publish, publish=True)
        )
        self.assertFalse(self.snapshot().interrupts)
        self.assertEqual(self.snapshot().values["phase"], "published")

    def test_receipt_failure_rolls_back_graph_and_publication(self):
        self.store.change("team", self.rid, self.body)
        before = self.snapshot().config
        with closing(self.store.connect()) as db:
            db.execute(
                "CREATE TRIGGER reject_receipt BEFORE INSERT ON receipts "
                "WHEN NEW.key='publish' BEGIN SELECT RAISE(ABORT,'receipt failure'); END"
            )
        body = {
            "expectedRevision": 2,
            "requestId": "publish",
            "proposalIds": [self.aid],
        }
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.change("team", self.rid, body, publish=True)
        self.assertEqual(self.snapshot().config, before)
        self.assertEqual(self.store.list_items("team", "tasks"), [])
        self.assertEqual(self.store.get("team", self.rid)["revision"], 2)
        with closing(self.store.connect()) as db:
            db.execute("DROP TRIGGER reject_receipt")
        self.assertEqual(
            len(self.store.change("team", self.rid, body, publish=True)["taskIds"]), 1
        )

    def test_resume_legacy_run(self):
        with closing(self.store.connect()) as db:
            for table in ("writes", "checkpoints"):
                db.execute(f"DELETE FROM {table} WHERE thread_id=?", (self.rid,))
        self.assertFalse(self.snapshot().values)
        self.assertEqual(self.store.change("team", self.rid, self.body)["revision"], 2)
        self.assertEqual(self.snapshot().values["revision"], 2)
