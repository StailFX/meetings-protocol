"""Transactional checkpoints and publication receipts for the local team session."""

import hashlib
import json
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from .workflow import TransactionSaver, drive_review, review_state, setup_checkpoints


class FlowError(Exception):
    def __init__(self, status, message, code=None):
        super().__init__(message)
        self.status = status
        self.code = code


def uid():
    return str(uuid4())


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


class Store:
    execute = staticmethod(sqlite3.Connection.execute)
    saver = TransactionSaver
    list_order = "rowid"

    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with closing(self.connect()) as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS receipts(owner TEXT, key TEXT, fingerprint TEXT NOT NULL,
                    result TEXT, lease TEXT, expires REAL, PRIMARY KEY(owner,key));
                CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, owner TEXT NOT NULL,
                    run_id TEXT, proposal_id TEXT, data TEXT NOT NULL, UNIQUE(run_id,proposal_id));
                CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY, owner TEXT NOT NULL,
                    data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS publications(id TEXT PRIMARY KEY, run_id TEXT NOT NULL,
                    owner TEXT NOT NULL, snapshot TEXT NOT NULL);
            """)
            setup_checkpoints(db)

    def connect(self):
        return sqlite3.connect(
            self.path, isolation_level=None, timeout=10, check_same_thread=False
        )

    @contextmanager
    def transaction(self, owner):
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    @staticmethod
    def request_key(value):
        return value

    def receipt(self, db, owner, body, operation):
        fingerprint = hashlib.sha256(encode([operation, body]).encode()).hexdigest()
        row = self.execute(
            db,
            "SELECT fingerprint,result FROM receipts WHERE owner=? AND key=?",
            (owner, self.request_key(body["requestId"])),
        ).fetchone()
        if row and row[0] != fingerprint:
            raise FlowError(
                409, "Идентификатор запроса уже использован для другого изменения."
            )
        return fingerprint, json.loads(row[1]) if row and row[1] else None

    def start(self, owner, body, build):
        key = self.request_key(body["requestId"])
        lease = uid()
        with self.transaction(owner) as db:
            fingerprint, previous = self.receipt(db, owner, body, "start")
            if previous:
                return self.read_run(db, owner, previous["runId"])
            now = time.time()
            row = self.execute(
                db, "SELECT expires FROM receipts WHERE owner=? AND key=?", (owner, key)
            ).fetchone()
            if row and row[0] > now:
                raise FlowError(425, "Этот разбор уже выполняется.")
            self.execute(
                db,
                "INSERT INTO receipts(owner,key,fingerprint,result,lease,expires) VALUES(?,?,?,NULL,?,?) "
                "ON CONFLICT(owner,key) DO UPDATE SET lease=excluded.lease, expires=excluded.expires",
                (owner, key, fingerprint, lease, now + 180),
            )
        try:
            run = build()
            with self.transaction(owner) as db:
                updated = self.execute(
                    db,
                    "UPDATE receipts SET result=?,lease=NULL,expires=NULL "
                    "WHERE owner=? AND key=? AND lease=?",
                    (encode({"runId": run["runId"]}), owner, key, lease),
                )
                if not updated.rowcount:
                    raise FlowError(409, "Разбор продолжен другим запросом.")
                drive_review(self.saver(db), run)
                self.execute(
                    db,
                    "INSERT INTO runs VALUES(?,?,?)",
                    (run["runId"], owner, encode(run)),
                )
            return run
        except Exception:
            with self.transaction(owner) as db:
                self.execute(
                    db,
                    "DELETE FROM receipts WHERE owner=? AND key=? AND lease=?",
                    (owner, key, lease),
                )
            raise

    def read_run(self, db, owner, run_id):
        row = self.execute(
            db, "SELECT data FROM runs WHERE owner=? AND id=?", (owner, run_id)
        ).fetchone()
        if not row:
            raise FlowError(404, "Протокол не найден.")
        return json.loads(row[0])

    def get(self, owner, run_id):
        with closing(self.connect()) as db:
            return self.read_run(db, owner, run_id)

    def change(self, owner, run_id, body, publish=False):
        with self.transaction(owner) as db:
            run = self.read_run(db, owner, run_id)
            operation = ("publish:" if publish else "answer:") + run_id
            fingerprint, previous = self.receipt(db, owner, body, operation)
            if previous is not None:
                return previous
            if run["revision"] != body["expectedRevision"]:
                raise FlowError(409, "Черновик изменился. Откройте актуальную версию.")
            if run["phase"] == "published":
                raise FlowError(409, "Все поручения уже опубликованы.")

            saver = self.saver(db)

            def apply_command(command):
                payload = command["body"]
                if command["publish"]:
                    # LangGraph may checkpoint on its executor thread while
                    # this node runs. A saver pipeline needs exclusive access
                    # to our shared transaction for its entire batch.
                    with saver.lock:
                        self.publish(db, owner, run, payload["proposalIds"])
                else:
                    self.edit(run, payload)
                run["revision"] += 1
                run["stepVersion"] = run["revision"]
                run["phase"] = phase(run["actions"])
                return review_state(run)

            drive_review(saver, run, {"publish": publish, "body": body}, apply_command)
            result = run
            if publish:
                ids = {action["id"]: action["taskId"] for action in run["actions"]}
                result = {"taskIds": [ids[i] for i in body["proposalIds"]], "run": run}
            self.execute(db, "UPDATE runs SET data=? WHERE id=?", (encode(run), run_id))
            self.execute(
                db,
                "INSERT INTO receipts VALUES(?,?,?,?,NULL,NULL)",
                (owner, self.request_key(body["requestId"]), fingerprint, encode(result)),
            )
            return result

    @staticmethod
    def edit(run, body):
        action = next((a for a in run["actions"] if a["id"] == body["actionId"]), None)
        if not action:
            raise FlowError(404, "Поручение не найдено.")
        if action["taskId"]:
            raise FlowError(409, "Поручение уже опубликовано.")
        if body["assignee"] is not None and body["assignee"] not in run["participants"]:
            raise FlowError(422, "Выберите исполнителя из участников встречи.")
        for field in ("title", "assignee", "dueDate"):
            if body[field] != action[field]:
                action["origins"][field] = "manual"
                action[field] = body[field]

    def publish(self, db, owner, run, ids):
        actions = {a["id"]: a for a in run["actions"]}
        if any(i not in actions for i in ids):
            raise FlowError(422, "Неизвестное поручение.")
        selected = [actions[i] for i in ids]
        if any(
            not all(a[f] for f in ("title", "assignee", "dueDate")) for a in selected
        ):
            raise FlowError(
                422, "У выбранного поручения не заполнены обязательные поля."
            )
        if any(a["taskId"] for a in selected):
            raise FlowError(409, "Часть выбранных поручений уже опубликована.")
        for a in selected:
            a["taskId"] = uid()
            task = {
                **{k: run[k] for k in ("meetingId", "sourceRevisionId", "runId")},
                **{
                    k: a[k]
                    for k in (
                        "title",
                        "assignee",
                        "dueDate",
                        "segmentId",
                        "quote",
                        "origins",
                    )
                },
                "id": a["taskId"],
                "proposalId": a["id"],
                "assignmentState": "pending",
                "status": "todo",
            }
            self.execute(
                db,
                "INSERT INTO tasks(id,owner,run_id,proposal_id,data) VALUES(?,?,?,?,?)",
                (task["id"], owner, run["runId"], a["id"], encode(task)),
            )
        for q in run["openQuestions"]:
            self.execute(
                db,
                "INSERT INTO questions(id,owner,data) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",
                (q["id"], owner, encode(q)),
            )
        snapshot = {
            **run,
            "revision": run["revision"] + 1,
            "stepVersion": run["revision"] + 1,
            "phase": phase(run["actions"]),
            "publishedProposalIds": ids,
        }
        self.execute(
            db,
            "INSERT INTO publications VALUES(?,?,?,?)",
            (uid(), run["runId"], owner, encode(snapshot)),
        )
        return [a["taskId"] for a in selected]

    def list_items(self, owner, table):
        sql = {
            "tasks": f"SELECT data FROM tasks WHERE owner=? ORDER BY {self.list_order}",
            "questions": f"SELECT data FROM questions WHERE owner=? ORDER BY {self.list_order}",
        }[table]
        with closing(self.connect()) as db:
            return [json.loads(row[0]) for row in self.execute(db, sql, (owner,))]


def phase(actions):
    drafts = [a for a in actions if not a["taskId"]]
    if actions and not drafts:
        return "published"
    if any(not all(a[k] for k in ("title", "assignee", "dueDate")) for a in drafts):
        return "awaiting_clarification"
    return "review"
