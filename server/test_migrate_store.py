import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo

from server.app import build_run
from server.store import Store


@unittest.skipUnless(
    os.environ.get("REPLICA_TEST_POSTGRES_DSN"), "set REPLICA_TEST_POSTGRES_DSN"
)
class MigrationTests(unittest.TestCase):
    def setUp(self):
        from server.migrate_store import migrate

        self.migrate = migrate
        self.dsn = self.new_schema()
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "source.sqlite"
        self.rollback = Path(temp.name) / "rollback.sqlite"
        self.store = Store(self.path)

    def new_schema(self):
        dsn = os.environ["REPLICA_TEST_POSTGRES_DSN"]
        schema = "migration_test_" + uuid4().hex
        admin = psycopg.connect(dsn, autocommit=True)
        self.addCleanup(admin.close)
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        self.addCleanup(
            admin.execute,
            sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)),
        )
        return make_conninfo(dsn, options=f"-csearch_path={schema}")

    def test_roundtrip_replay_and_resume(self):
        from server.pg_store import PostgresStore

        owner = "manager"
        body = {"requestId": "start\x00continued"}
        run = build_run(
            {
                "transcript": "Подготовить макет.\nСобрать отзывы.",
                "participants": ["Анна"],
                "timeZone": "Europe/Moscow",
                "meetingDate": "2026-12-11",
                "mode": "manual",
            }
        )
        run["openQuestions"] = [
            {"id": "q2", "text": "Когда?"},
            {"id": "q1", "text": "Кто?"},
        ]
        self.store.start(owner, body, lambda: run)
        rid = run["runId"]
        first, second = [a["id"] for a in run["actions"]]
        answer = {
            "requestId": "answer",
            "expectedRevision": 1,
            "actionId": first,
            "title": "Подготовить макет.",
            "assignee": "Анна",
            "dueDate": "2026-12-15",
        }
        self.store.change(owner, rid, answer)
        publish = {
            "requestId": "publish\x00continued",
            "expectedRevision": 2,
            "proposalIds": [first],
        }
        original = self.store.change(owner, rid, publish, publish=True)

        self.migrate("to-postgres", self.path, self.dsn)
        pg = PostgresStore(self.dsn)
        self.assertEqual(original, pg.change(owner, rid, publish, publish=True))
        self.assertEqual(
            self.store.list_items(owner, "questions"), pg.list_items(owner, "questions")
        )
        self.assertEqual(pg.list_items("unrelated-user", "tasks"), [])
        edited = pg.change(
            owner,
            rid,
            dict(answer, actionId=second, requestId="edit2", expectedRevision=3),
        )
        self.assertEqual(edited["revision"], 4)
        self.assertEqual(self.store.get(owner, rid)["revision"], 3)
        self.migrate("to-sqlite", self.rollback, self.dsn)
        back = Store(self.rollback)
        self.assertEqual(back.get(owner, rid), edited)
        self.assertEqual(original, back.change(owner, rid, publish, publish=True))
        final = back.change(
            owner,
            rid,
            dict(publish, proposalIds=[second], requestId="pub2", expectedRevision=4),
            publish=True,
        )
        self.assertEqual(
            [t["id"] for t in back.list_items(owner, "tasks")],
            original["taskIds"] + final["taskIds"],
        )
        with self.assertRaisesRegex(ValueError, "empty"):
            self.migrate("to-postgres", self.rollback, self.dsn)
        self.assertEqual(pg.get(owner, rid)["revision"], 4)
        self.assertEqual(
            pg.list_items(owner, "tasks"), self.store.list_items(owner, "tasks")
        )

        restored_dsn = self.new_schema()
        self.migrate("to-postgres", self.rollback, restored_dsn)
        restored = PostgresStore(restored_dsn)
        self.assertEqual(restored.get(owner, rid), final["run"])
        self.assertEqual(
            restored.list_items(owner, "tasks"), back.list_items(owner, "tasks")
        )

    def test_late_failure_leaves_empty_target(self):
        with closing(self.store.connect()) as db:
            db.execute("INSERT INTO runs VALUES ('r', 'owner', '{}')")
            db.execute("INSERT INTO publications VALUES ('p', 'r', 'owner', '{}')")
        self.migrate("to-postgres", self.path, self.dsn)
        target = Store(self.rollback)
        with closing(target.connect()) as db:
            db.execute(
                "CREATE TRIGGER broken BEFORE INSERT ON publications BEGIN SELECT RAISE(ABORT, 'fail on last table'); END;"
            )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "fail on last table"):
            self.migrate("to-sqlite", self.rollback, self.dsn)
        with closing(target.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM runs").fetchone()[0], 0)
            db.execute("DROP TRIGGER broken")
        self.migrate("to-sqlite", self.rollback, self.dsn)
        with closing(target.connect()) as db:
            self.assertEqual(
                db.execute("SELECT id FROM publications").fetchone()[0], "p"
            )
