"""Transactional checkpoints and publication receipts for the local team session."""

import hashlib
import json
import sqlite3
import time
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from . import imported_meetings as imports
from .workflow import TransactionSaver, drive_review, review_state, setup_checkpoints


class FlowError(Exception):
    def __init__(self, status, message, code=None, headers=None, fields=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.headers = headers
        self.fields = fields


def uid():
    return str(uuid4())


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def person_key(name):
    return name.strip().casefold() if isinstance(name, str) else ""


def same_person(left, right):
    key = person_key(left)
    return bool(key) and key == person_key(right)


def dedupe_people(names):
    seen = set()
    result = []
    for raw in names:
        trimmed = raw.strip()
        key = trimmed.casefold()
        if trimmed and key not in seen:
            seen.add(key)
            result.append(trimmed)
    return result


def match_person(name, people):
    key = person_key(name)
    if not key:
        return None
    for candidate in people:
        if person_key(candidate) == key:
            return candidate
    return None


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
                CREATE TABLE IF NOT EXISTS agendas(id TEXT PRIMARY KEY, owner TEXT NOT NULL,
                    data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS publications(id TEXT PRIMARY KEY, run_id TEXT NOT NULL,
                    owner TEXT NOT NULL, snapshot TEXT NOT NULL);
            """)
            db.execute(imports.SCHEMA)
            setup_checkpoints(db)
            from .auth import setup_schema

            with db:
                db.execute("BEGIN IMMEDIATE")
                setup_schema(self, db)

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

    def change(self, owner, run_id, body, publish=False, members=None):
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
                        self.publish(db, owner, run, payload["proposalIds"], members)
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
            self.execute(
                db,
                "UPDATE runs SET data=? WHERE id=? AND owner=?",
                (encode(run), run_id, owner),
            )
            self.execute(
                db,
                "INSERT INTO receipts VALUES(?,?,?,?,NULL,NULL)",
                (owner, self.request_key(body["requestId"]), fingerprint, encode(result)),
            )
            return result

    def mutate_run(self, owner, run_id, body, operation_name, mutator):
        """Apply an idempotent, revision-checked structural edit to a protocol run."""
        with self.transaction(owner) as db:
            run = self.read_run(db, owner, run_id)
            operation = f"{operation_name}:{run_id}"
            fingerprint, previous = self.receipt(db, owner, body, operation)
            if previous is not None:
                return previous
            if run["revision"] != body["expectedRevision"]:
                raise FlowError(409, "Черновик изменился. Откройте актуальную версию.")

            saver = self.saver(db)
            was_published = run.get("phase") == "published"

            if not was_published:
                def apply_command(command):
                    with saver.lock:
                        mutator(db, run, command["body"])
                    run["revision"] += 1
                    run["stepVersion"] = run["revision"]
                    run["phase"] = phase(run["actions"])
                    return review_state(run)

                drive_review(saver, run, {"body": body}, apply_command)
            else:
                mutator(db, run, body)
                run["revision"] += 1
                run["stepVersion"] = run["revision"]
                run["phase"] = phase(run["actions"])
                # Re-sync durable LangGraph checkpoint cleanly after reopening or amending a published run.
                saver.delete_thread(run_id)
                drive_review(saver, run)

            self.execute(
                db,
                "UPDATE runs SET data=? WHERE id=? AND owner=?",
                (encode(run), run_id, owner),
            )
            self.execute(
                db,
                "INSERT INTO receipts VALUES(?,?,?,?,NULL,NULL)",
                (owner, self.request_key(body["requestId"]), fingerprint, encode(run)),
            )
            return run

    def add_action(self, owner, run_id, body, members=None):
        def _mutate(db, run, payload):
            assignee = payload.get("assignee")
            assignee_user_id = payload.get("assigneeUserId")
            if assignee is not None:
                matched = match_person(assignee, run["participants"])
                if matched is None:
                    # Allow assigning to a valid team member even if not originally listed as speaker.
                    if assignee_user_id and members:
                        team_member = next((m for m in members if m["id"] == assignee_user_id), None)
                        if team_member:
                            matched = team_member["name"]
                            run["participants"] = dedupe_people([*run["participants"], matched])
                    if matched is None:
                        raise FlowError(422, "Выберите исполнителя из участников встречи.")
                assignee = matched
            seg_id = (payload.get("segmentId") or "").strip()
            quote = (payload.get("quote") or "").strip()
            if seg_id:
                seg = next((s for s in run.get("segments", []) if s["id"] == seg_id), None)
                if not seg:
                    raise FlowError(422, "Реплика не найдена в расшифровке.")
                if not quote:
                    quote = seg["text"]
            action = {
                "id": uid(),
                "title": payload["title"],
                "assignee": assignee,
                "dueDate": payload.get("dueDate"),
                "segmentId": seg_id,
                "quote": quote,
                "taskId": None,
                "origins": {"title": "manual", "assignee": "manual", "dueDate": "manual"},
            }
            if assignee_user_id and assignee is not None:
                action["assigneeUserId"] = assignee_user_id
            run["actions"].append(action)

        return self.mutate_run(owner, run_id, body, "add_action", _mutate)

    def dismiss_action(self, owner, run_id, action_id, body):
        def _mutate(db, run, payload):
            action = next((a for a in run["actions"] if a["id"] == action_id), None)
            if not action:
                raise FlowError(404, "Поручение не найдено.")
            if action.get("taskId"):
                raise FlowError(409, "Опубликованное поручение нельзя отклонить в протоколе.")
            if payload.get("dismissed", True):
                action["dismissed"] = True
            else:
                action.pop("dismissed", None)

        return self.mutate_run(owner, run_id, body, f"dismiss_action:{action_id}", _mutate)

    def add_decision(self, owner, run_id, body):
        def _mutate(db, run, payload):
            seg_id = (payload.get("segmentId") or "").strip()
            if seg_id and not any(s["id"] == seg_id for s in run.get("segments", [])):
                raise FlowError(422, "Реплика не найдена в расшифровке.")
            run.setdefault("decisions", []).append(
                {"id": uid(), "text": payload["text"], "segmentId": seg_id}
            )

        return self.mutate_run(owner, run_id, body, "add_decision", _mutate)

    def update_decision(self, owner, run_id, decision_id, body):
        def _mutate(db, run, payload):
            decisions = run.setdefault("decisions", [])
            target = None
            for idx, item in enumerate(decisions):
                if item.get("id") == decision_id or (not item.get("id") and f"d-{idx}" == decision_id):
                    target = item
                    break
            if target is None:
                raise FlowError(404, "Решение не найдено.")
            if not target.get("id"):
                target["id"] = uid()
            target["text"] = payload["text"]
            if "segmentId" in payload and payload["segmentId"] is not None:
                seg_id = payload["segmentId"].strip()
                if seg_id and not any(s["id"] == seg_id for s in run.get("segments", [])):
                    raise FlowError(422, "Реплика не найдена в расшифровке.")
                target["segmentId"] = seg_id

        return self.mutate_run(owner, run_id, body, f"update_decision:{decision_id}", _mutate)

    def delete_decision(self, owner, run_id, decision_id, body):
        def _mutate(db, run, payload):
            decisions = run.setdefault("decisions", [])
            keep = []
            removed = False
            for idx, item in enumerate(decisions):
                if not removed and (
                    item.get("id") == decision_id or (not item.get("id") and f"d-{idx}" == decision_id)
                ):
                    removed = True
                    continue
                keep.append(item)
            if not removed:
                raise FlowError(404, "Решение не найдено.")
            run["decisions"] = keep

        return self.mutate_run(owner, run_id, body, f"delete_decision:{decision_id}", _mutate)

    def add_run_question(self, owner, run_id, body):
        def _mutate(db, run, payload):
            seg_id = (payload.get("segmentId") or "").strip()
            quote = ""
            if seg_id:
                seg = next((s for s in run.get("segments", []) if s["id"] == seg_id), None)
                if not seg:
                    raise FlowError(422, "Реплика не найдена в расшифровке.")
                quote = seg["text"]
            meeting_title = run.get("meetingTitle") or f"Встреча {run['meetingDate']}"
            question = {
                "id": uid(),
                "text": payload["text"],
                "segmentId": seg_id,
                "quote": quote,
                "status": "open",
                "revision": 1,
                "meetingId": run["meetingId"],
                "meetingTitle": meeting_title,
                "runId": run["runId"],
                "sourceRevisionId": run["sourceRevisionId"],
            }
            if seg_id:
                question["source"] = {"meetingId": run["meetingId"], "segmentId": seg_id}
            run.setdefault("openQuestions", []).append(question)
            # If the run already has published tasks, sync the new question straight into Followup.
            if any(a.get("taskId") for a in run.get("actions", [])):
                normalized = _normalize_question(question, run)
                self.execute(
                    db,
                    "INSERT INTO questions(id,owner,data) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",
                    (normalized["id"], owner, encode(normalized)),
                )

        return self.mutate_run(owner, run_id, body, "add_question", _mutate)

    def update_run_question(self, owner, run_id, question_id, body):
        def _mutate(db, run, payload):
            questions = run.setdefault("openQuestions", [])
            target = next((q for q in questions if q.get("id") == question_id), None)
            if target is None:
                raise FlowError(404, "Открытый вопрос не найден.")
            target["text"] = payload["text"]
            if "segmentId" in payload and payload["segmentId"] is not None:
                seg_id = payload["segmentId"].strip()
                if seg_id:
                    seg = next((s for s in run.get("segments", []) if s["id"] == seg_id), None)
                    if not seg:
                        raise FlowError(422, "Реплика не найдена в расшифровке.")
                    target["segmentId"] = seg_id
                    target["quote"] = seg["text"]
                    target["source"] = {"meetingId": run["meetingId"], "segmentId": seg_id}
                else:
                    target["segmentId"] = ""
                    target["quote"] = ""
                    target.pop("source", None)
            row = self.execute(
                db, "SELECT data FROM questions WHERE owner=? AND id=?", (owner, question_id)
            ).fetchone()
            if row:
                stored = json.loads(row[0])
                stored["text"] = target["text"]
                stored["segmentId"] = target.get("segmentId", "")
                stored["quote"] = target.get("quote", "")
                if target.get("source"):
                    stored["source"] = target["source"]
                else:
                    stored.pop("source", None)
                self.execute(
                    db,
                    "UPDATE questions SET data=? WHERE owner=? AND id=?",
                    (encode(stored), owner, question_id),
                )

        return self.mutate_run(owner, run_id, body, f"update_question:{question_id}", _mutate)

    def delete_run_question(self, owner, run_id, question_id, body):
        def _mutate(db, run, payload):
            questions = run.setdefault("openQuestions", [])
            remaining = [q for q in questions if q.get("id") != question_id]
            if len(remaining) == len(questions):
                raise FlowError(404, "Открытый вопрос не найден.")
            run["openQuestions"] = remaining
            self.execute(
                db, "DELETE FROM questions WHERE owner=? AND id=?", (owner, question_id)
            )

        return self.mutate_run(owner, run_id, body, f"delete_question:{question_id}", _mutate)

    @staticmethod
    def edit(run, body):
        action = next((a for a in run["actions"] if a["id"] == body["actionId"]), None)
        if not action:
            raise FlowError(404, "Поручение не найдено.")
        if action["taskId"]:
            raise FlowError(409, "Поручение уже опубликовано.")
        if action.get("dismissed"):
            raise FlowError(409, "Сначала верните отклонённое поручение в протокол.")
        assignee = body["assignee"]
        if assignee is not None:
            assignee = match_person(assignee, run["participants"])
            if assignee is None:
                raise FlowError(422, "Выберите исполнителя из участников встречи.")
        if body.get("assigneeUserId") and assignee is not None:
            action["assigneeUserId"] = body["assigneeUserId"]
        elif not same_person(assignee, action["assignee"]) or assignee is None:
            action.pop("assigneeUserId", None)
        updates = {"title": body["title"], "assignee": assignee, "dueDate": body["dueDate"]}
        for field in ("title", "assignee", "dueDate"):
            if updates[field] != action[field]:
                action["origins"][field] = "manual"
                action[field] = updates[field]
        if action["assignee"] and action["dueDate"]:
            action.pop("clarificationHint", None)

    def publish(self, db, owner, run, ids, members=None):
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
        if any(a.get("dismissed") for a in selected):
            raise FlowError(422, "Нельзя опубликовать отклонённое поручение.")
        for a in selected:
            a["taskId"] = uid()
            meeting_title = run.get("meetingTitle") or f"Встреча {run['meetingDate']}"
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
                "meetingTitle": meeting_title,
                "proposedBy": "Редактор протокола",
                "assignmentState": "pending",
                "status": "todo",
                "revision": 1,
                "activity": [
                    {
                        "at": _now_iso(),
                        "actor": "Редактор протокола",
                        "type": "published",
                        "detail": a["title"],
                    }
                ],
                **({"source": {"meetingId": run["meetingId"], "segmentId": a["segmentId"]}} if a.get("segmentId") else {}),
            }
            assignee_user = _assignee_user(a, members)
            if assignee_user:
                task["assigneeUserId"] = assignee_user
                # Preserve the spoken name in the protocol, display the account on the board.
                task["assignee"] = next(m["name"] for m in members if m["id"] == assignee_user)
            self.execute(
                db,
                "INSERT INTO tasks(id,owner,run_id,proposal_id,data) VALUES(?,?,?,?,?)",
                (task["id"], owner, run["runId"], a["id"], encode(task)),
            )
        for q in run["openQuestions"]:
            question = _normalize_question(q, run)
            self.execute(
                db,
                "INSERT INTO questions(id,owner,data) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",
                (question["id"], owner, encode(question)),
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
            "agendas": f"SELECT data FROM agendas WHERE owner=? ORDER BY {self.list_order}",
        }[table]
        with closing(self.connect()) as db:
            rows = [json.loads(row[0]) for row in self.execute(db, sql, (owner,))]
        if table == "tasks":
            return [_normalize_task(t) for t in rows]
        if table == "questions":
            return [_normalize_question(q) for q in rows]
        return sorted(rows, key=lambda a: a.get("date", ""), reverse=True)

    def list_runs(self, owner):
        with closing(self.connect()) as db:
            rows = [
                json.loads(row[0])
                for row in self.execute(
                    db, "SELECT data FROM runs WHERE owner=?", (owner,)
                )
            ]
        return sorted(
            rows,
            key=lambda r: (r.get("meetingDate", ""), r.get("runId", "")),
            reverse=True,
        )

    def get_source(self, owner, meeting_id, segment_id=None):
        with closing(self.connect()) as db:
            runs = [
                json.loads(row[0])
                for row in self.execute(
                    db, "SELECT data FROM runs WHERE owner=?", (owner,)
                )
            ]
            revision_id = segment_id.partition(":")[0] if segment_id and ":" in segment_id else None
            saved = imports.find_revision(self, db, owner, meeting_id, revision_id)
            if saved:
                same_revision = next(
                    (
                        r
                        for r in runs
                        if r["meetingId"] == meeting_id
                        and (
                            r.get("sourceRevisionId") == saved["sourceRevisionId"]
                            or (
                                saved["sourceRevisionId"] == f"{meeting_id}-r1"
                                and r.get("sourceRevisionId") == "r1"
                            )
                        )
                    ),
                    {},
                )
                run = dict(saved, meetingId=meeting_id, meetingTitle=saved["title"],
                           runId=same_revision.get("runId"), mode=same_revision.get("mode"),
                           segments=imports.source_segments(saved))
            else:
                run = next((r for r in runs if r.get("meetingId") == meeting_id or
                            r.get("runId") == meeting_id), None)
            if not run:
                raise FlowError(404, "Встреча не найдена.")
            segments = run.get("segments", [])
            if segment_id is not None and not any(
                s.get("id") == segment_id for s in segments
            ):
                raise FlowError(404, "Реплика не найдена в этой встрече.")
            mid = run["meetingId"]
            meeting_decisions = []
            source_run = next(
                (r for r in runs if r.get("runId") == run.get("runId")),
                None,
            ) or next((r for r in runs if r.get("meetingId") == mid), None)
            if source_run:
                for idx, d in enumerate(source_run.get("decisions") or []):
                    meeting_decisions.append(
                        {
                            "id": d.get("id") or f"d-{idx}",
                            "text": d.get("text", ""),
                            "segmentId": d.get("segmentId", ""),
                        }
                    )
            tasks = [
                _normalize_task(json.loads(row[0]))
                for row in self.execute(
                    db,
                    f"SELECT data FROM tasks WHERE owner=? ORDER BY {self.list_order}",
                    (owner,),
                )
            ]
            questions = [
                _normalize_question(json.loads(row[0]))
                for row in self.execute(
                    db,
                    f"SELECT data FROM questions WHERE owner=? ORDER BY {self.list_order}",
                    (owner,),
                )
            ]
        meeting_tasks = [t for t in tasks if t.get("meetingId") == mid and not t.get("archived")]
        meeting_questions = [q for q in questions if q.get("meetingId") == mid]
        segment_links = {}
        for t in meeting_tasks:
            sid = t.get("segmentId") or (t.get("source") or {}).get("segmentId")
            if sid:
                entry = segment_links.setdefault(sid, {"tasks": 0, "questions": 0, "decisions": 0})
                entry["tasks"] += 1
        for q in meeting_questions:
            sid = q.get("segmentId") or (q.get("source") or {}).get("segmentId")
            if sid:
                entry = segment_links.setdefault(sid, {"tasks": 0, "questions": 0, "decisions": 0})
                entry["questions"] += 1
        for d in meeting_decisions:
            sid = d.get("segmentId")
            if sid:
                entry = segment_links.setdefault(sid, {"tasks": 0, "questions": 0, "decisions": 0})
                entry["decisions"] += 1
        linked_tasks = [
            t
            for t in meeting_tasks
            if segment_id is None
            or (t.get("segmentId") or (t.get("source") or {}).get("segmentId")) == segment_id
        ]
        linked_questions = [
            q
            for q in meeting_questions
            if segment_id is None
            or (q.get("segmentId") or (q.get("source") or {}).get("segmentId")) == segment_id
        ]
        linked_decisions = [
            d
            for d in meeting_decisions
            if segment_id is None or d.get("segmentId") == segment_id
        ]
        return {
            "meeting": {
                "id": mid,
                "runId": run["runId"],
                "title": run.get("meetingTitle") or f"Встреча {run['meetingDate']}",
                "meetingDate": run["meetingDate"],
                "timeZone": run["timeZone"],
                "sourceRevisionId": run.get("sourceRevisionId"),
                "participants": run.get("participants", []),
                "mode": run.get("mode", "manual"),
            },
            "segmentId": segment_id,
            "segments": segments,
            "linkedTasks": linked_tasks,
            "linkedQuestions": linked_questions,
            "linkedDecisions": linked_decisions,
            "segmentLinks": segment_links,
        }

    def search_sources(self, owner, query, limit=40):
        needle = (query or "").strip().casefold()
        if not needle:
            return []
        with closing(self.connect()) as db:
            runs = [
                json.loads(row[0])
                for row in self.execute(
                    db, "SELECT data FROM runs WHERE owner=?", (owner,)
                )
            ]
            imported_list = imports.list_meetings(self, owner)
            imported_by_id = {}
            for summary in imported_list:
                if summary.get("archived"):
                    continue
                rev = imports.find_revision(self, db, owner, summary["id"], None)
                if rev:
                    imported_by_id[summary["id"]] = rev

        sources = []
        seen_meetings = set()
        for mid, saved in imported_by_id.items():
            seen_meetings.add(mid)
            sources.append(
                {
                    "meetingId": mid,
                    "meetingTitle": saved.get("title") or f"Встреча {saved.get('meetingDate', '')}",
                    "meetingDate": saved.get("meetingDate", ""),
                    "segments": imports.source_segments(saved),
                }
            )
        for run in runs:
            mid = run.get("meetingId")
            if not mid or mid in seen_meetings:
                continue
            seen_meetings.add(mid)
            sources.append(
                {
                    "meetingId": mid,
                    "meetingTitle": run.get("meetingTitle") or f"Встреча {run.get('meetingDate', '')}",
                    "meetingDate": run.get("meetingDate", ""),
                    "segments": run.get("segments", []),
                }
            )
        sources.sort(key=lambda s: s.get("meetingDate", ""), reverse=True)
        results = []
        for src in sources:
            for seg in src["segments"]:
                text = seg.get("text") or ""
                speaker = seg.get("speaker") or ""
                if needle in text.casefold() or needle in speaker.casefold():
                    item = {
                        "meetingId": src["meetingId"],
                        "meetingTitle": src["meetingTitle"],
                        "meetingDate": src["meetingDate"],
                        "segmentId": seg["id"],
                        "speaker": speaker or None,
                        "text": text,
                    }
                    if seg.get("startMs") is not None:
                        item["startMs"] = seg["startMs"]
                    if seg.get("endMs") is not None:
                        item["endMs"] = seg["endMs"]
                    results.append(item)
                    if len(results) >= limit:
                        return results
        return results

    def create_question(self, owner, body):
        with self.transaction(owner) as db:
            fingerprint, previous = self.receipt(db, owner, body, "question:create")
            if previous is not None:
                return previous
            meeting_id = (body.get("meetingId") or "").strip() or "manual"
            meeting_title = (body.get("meetingTitle") or "").strip() or (
                "Встреча" if meeting_id == "manual" else f"Встреча {meeting_id[:8]}"
            )
            segment_id = (body.get("segmentId") or "").strip()
            quote = (body.get("quote") or "").strip()
            question = {
                "id": uid(),
                "meetingId": meeting_id,
                "meetingTitle": meeting_title,
                "text": body["text"],
                "segmentId": segment_id,
                "quote": quote,
                "status": "open",
                "revision": 1,
            }
            if meeting_id != "manual" and segment_id:
                question["source"] = {"meetingId": meeting_id, "segmentId": segment_id}
            normalized = _normalize_question(question)
            self.execute(
                db,
                "INSERT INTO questions(id,owner,data) VALUES(?,?,?)",
                (normalized["id"], owner, encode(normalized)),
            )
            self.execute(
                db,
                "INSERT INTO receipts VALUES(?,?,?,?,NULL,NULL)",
                (owner, self.request_key(body["requestId"]), fingerprint, encode(normalized)),
            )
            return normalized

    def get_task(self, owner, task_id):
        with closing(self.connect()) as db:
            row = self.execute(
                db, "SELECT data FROM tasks WHERE owner=? AND id=?", (owner, task_id)
            ).fetchone()
            if not row:
                raise FlowError(404, "Поручение не найдено.")
            return _normalize_task(json.loads(row[0]))

    def create_task(self, owner, body, member=None, members=None):
        with self.transaction(owner) as db:
            fingerprint, previous = self.receipt(db, owner, body, "task:create")
            if previous is not None:
                return previous
            assignee = body.get("assignee")
            assignee_user_id = body.get("assigneeUserId")
            if member is not None:
                if assignee_user_id:
                    target = next((m for m in (members or []) if m["id"] == assignee_user_id), None)
                    if target is None:
                        raise FlowError(422, "Выберите исполнителя из участников команды.")
                    assignee = target["name"]
                elif assignee:
                    same = [m for m in (members or []) if same_person(m["name"], assignee)]
                    if len(same) == 1:
                        assignee_user_id = same[0]["id"]
                        assignee = same[0]["name"]
            creator_name = (
                member.name
                if member is not None and getattr(member, "name", None)
                else (body.get("actor") or "Команда")
            )
            if assignee_user_id and (member is None or assignee_user_id != member.user_id):
                assignment_state = "pending"
            elif assignee and member is None and not same_person(assignee, creator_name):
                assignment_state = "pending"
            else:
                assignment_state = "accepted"
            meeting_id = (body.get("meetingId") or "").strip() or "manual"
            meeting_title = (body.get("meetingTitle") or "").strip()
            if not meeting_title:
                meeting_title = "Ручное поручение" if meeting_id == "manual" else f"Встреча {meeting_id[:8]}"
            segment_id = (body.get("segmentId") or "").strip()
            quote = (body.get("quote") or "").strip()
            task = {
                "id": uid(),
                "meetingId": meeting_id,
                "meetingTitle": meeting_title,
                "title": body["title"],
                "assignee": assignee,
                "dueDate": body.get("dueDate"),
                "quote": quote,
                "segmentId": segment_id,
                "proposedBy": creator_name,
                "assignmentState": assignment_state,
                "status": "todo",
                "revision": 1,
                "archived": False,
                "origins": {"title": "manual", "assignee": "manual", "dueDate": "manual"},
                "activity": [
                    {
                        "at": _now_iso(),
                        "actor": creator_name,
                        "type": "created",
                        "detail": body["title"],
                    }
                ],
            }
            if assignee_user_id:
                task["assigneeUserId"] = assignee_user_id
            if body.get("notes"):
                task["notes"] = body["notes"]
            if body.get("externalRef"):
                task["externalRef"] = body["externalRef"]
            if meeting_id != "manual" and segment_id:
                task["source"] = {"meetingId": meeting_id, "segmentId": segment_id}
            normalized = _normalize_task(task)
            self.execute(
                db,
                "INSERT INTO tasks(id,owner,run_id,proposal_id,data) VALUES(?,?,?,?,?)",
                (normalized["id"], owner, None, None, encode(normalized)),
            )
            self.execute(
                db,
                "INSERT INTO receipts VALUES(?,?,?,?,NULL,NULL)",
                (owner, self.request_key(body["requestId"]), fingerprint, encode(normalized)),
            )
            return normalized

    def update_task(self, owner, task_id, body, member=None, members=None):
        with self.transaction(owner) as db:
            operation = "task:" + task_id
            fingerprint, previous = self.receipt(db, owner, body, operation)
            if previous is not None:
                return previous
            row = self.execute(
                db, "SELECT data FROM tasks WHERE owner=? AND id=?", (owner, task_id)
            ).fetchone()
            if not row:
                raise FlowError(404, "Поручение не найдено.")
            task = _normalize_task(json.loads(row[0]))
            if task["revision"] != body["expectedRevision"]:
                raise FlowError(
                    409,
                    "Поручение уже изменилось. Проверьте его состояние и повторите действие.",
                )
            patch = body["patch"]
            next_state = patch.get("assignmentState")
            next_status = patch.get("status")
            next_user = patch.get("assigneeUserId")
            has_content_edit = any(
                k in patch for k in ("title", "dueDate", "notes", "archived", "externalRef")
            )
            if member is None:
                actor = body.get("actor")
                if not same_person(task.get("assignee"), actor) or next_user is not None:
                    raise FlowError(
                        403, "Только назначенный исполнитель может изменить поручение."
                    )
                actor_name = actor or "Участник"
            else:
                _authorize_task(task, patch, member)
                actor_name = getattr(member, "name", None) or "Участник"

            changed = False
            if next_user is not None:
                target = next((m for m in members or [] if m["id"] == next_user), None)
                if target is None:
                    raise FlowError(422, "Выберите исполнителя из участников команды.")
                task["assignee"] = target["name"]
                task["assigneeUserId"] = target["id"]
                task["assignmentState"] = "pending"
                task.pop("rejectionReason", None)
                _append_activity(task, actor_name, "reassigned", target["name"])
                changed = True
            elif next_state is not None:
                if task.get("assignmentState") != "pending":
                    raise FlowError(409, "Поручение больше не ожидает ответа.")
                task["assignmentState"] = next_state
                if next_state == "rejected":
                    reason = (patch.get("rejectionReason") or "").strip()
                    if reason:
                        task["rejectionReason"] = reason
                    else:
                        task.pop("rejectionReason", None)
                    _append_activity(task, actor_name, "rejected", reason or None)
                else:
                    task.pop("rejectionReason", None)
                    _append_activity(task, actor_name, "accepted")
                changed = True
            elif next_status is not None:
                if task.get("archived") and patch.get("archived") is not False:
                    raise FlowError(
                        409,
                        "Архивное поручение нельзя переводить в другой статус. Сначала верните его из архива.",
                    )
                allowed_next = {
                    "todo": {"in_progress", "done"},
                    "in_progress": {"todo", "done"},
                    "done": {"in_progress"},
                }
                if (
                    task.get("assignmentState") in ("pending", "rejected")
                    or next_status not in allowed_next.get(task.get("status"), set())
                ):
                    raise FlowError(
                        409, "Этот переход недоступен для текущего статуса поручения."
                    )
                task["status"] = next_status
                _append_activity(task, actor_name, "status", next_status)
                changed = True

            if has_content_edit:
                details = []
                content_changed = False
                if "title" in patch and patch["title"] is not None:
                    if patch["title"] != task.get("title"):
                        task["title"] = patch["title"]
                        details.append("формулировка")
                        content_changed = True
                if "dueDate" in patch:
                    if patch["dueDate"] != task.get("dueDate"):
                        task["dueDate"] = patch["dueDate"]
                        details.append(f"срок {patch['dueDate'] or 'снят'}")
                        content_changed = True
                if "notes" in patch:
                    val = (patch["notes"] or "").strip()
                    prev_notes = task.get("notes") or ""
                    if val != prev_notes:
                        if val:
                            task["notes"] = val
                        else:
                            task.pop("notes", None)
                        details.append("заметка")
                        content_changed = True
                if "externalRef" in patch:
                    prev_ref = task.get("externalRef")
                    next_ref = patch["externalRef"] or None
                    if next_ref != prev_ref:
                        if next_ref:
                            task["externalRef"] = next_ref
                        else:
                            task.pop("externalRef", None)
                        details.append("внешняя ссылка")
                        content_changed = True
                if "archived" in patch and patch["archived"] is not None:
                    next_archived = bool(patch["archived"])
                    if next_archived != bool(task.get("archived", False)):
                        task["archived"] = next_archived
                        _append_activity(
                            task,
                            actor_name,
                            "archived" if task["archived"] else "restored",
                        )
                        content_changed = True
                if details:
                    _append_activity(task, actor_name, "edited", ", ".join(details))
                if content_changed:
                    changed = True

            if not changed:
                raise FlowError(422, "Укажите изменение состояния, статуса или полей поручения.")
            task["revision"] += 1
            self.execute(
                db,
                "UPDATE tasks SET data=? WHERE owner=? AND id=?",
                (encode(task), owner, task_id),
            )
            self.execute(
                db,
                "INSERT INTO receipts VALUES(?,?,?,?,NULL,NULL)",
                (owner, self.request_key(body["requestId"]), fingerprint, encode(task)),
            )
            return task

    def open_task_counts(self, db, owner, members):
        counts = {m["id"]: 0 for m in members}
        if not members:
            return counts
        by_name = {}
        for m in members:
            key = person_key(m["name"])
            if not key:
                continue
            by_name.setdefault(key, []).append(m["id"])
        unique_by_name = {k: ids[0] for k, ids in by_name.items() if len(ids) == 1}
        rows = self.execute(db, "SELECT data FROM tasks WHERE owner=?", (owner,)).fetchall()
        for (raw,) in rows:
            task = _normalize_task(json.loads(raw))
            if task.get("status") == "done" or task.get("archived"):
                continue
            assignee_uid = task.get("assigneeUserId")
            if assignee_uid and assignee_uid in counts:
                counts[assignee_uid] += 1
            elif not assignee_uid:
                matched = unique_by_name.get(person_key(task.get("assignee")))
                if matched:
                    counts[matched] += 1
        return counts

    def sync_user_name(self, db, user_id, new_name, team_ids):
        synced_tasks = 0
        for team_id in team_ids:
            rows = self.execute(
                db, "SELECT id, data FROM tasks WHERE owner=?", (team_id,)
            ).fetchall()
            for task_id, raw in rows:
                task = json.loads(raw)
                if task.get("assigneeUserId") == user_id and task.get("assignee") != new_name:
                    task["assignee"] = new_name
                    self.execute(
                        db,
                        "UPDATE tasks SET data=? WHERE owner=? AND id=?",
                        (encode(task), team_id, task_id),
                    )
                    synced_tasks += 1
            run_rows = self.execute(
                db, "SELECT id, data FROM runs WHERE owner=?", (team_id,)
            ).fetchall()
            for run_id, raw in run_rows:
                run = json.loads(raw)
                changed = False
                for action in run.get("actions", []):
                    if action.get("assigneeUserId") == user_id and action.get("assignee") != new_name:
                        action["assignee"] = new_name
                        changed = True
                if changed:
                    self.execute(
                        db,
                        "UPDATE runs SET data=? WHERE owner=? AND id=?",
                        (encode(run), team_id, run_id),
                    )
        return synced_tasks

    def reassign_member_open_tasks(self, db, owner, from_user, to_user, actor_name="Владелец команды"):
        reassigned = 0
        rows = self.execute(
            db, "SELECT id, data FROM tasks WHERE owner=?", (owner,)
        ).fetchall()
        for task_id, raw in rows:
            task = _normalize_task(json.loads(raw))
            if task.get("status") == "done" or task.get("archived"):
                continue
            assignee_uid = task.get("assigneeUserId")
            belongs = (
                assignee_uid == from_user["id"]
                or (not assignee_uid and same_person(task.get("assignee"), from_user["name"]))
            )
            if not belongs:
                continue
            task["assigneeUserId"] = to_user["id"]
            task["assignee"] = to_user["name"]
            task["assignmentState"] = "pending"
            task.pop("rejectionReason", None)
            _append_activity(task, actor_name, "reassigned", to_user["name"])
            task["revision"] += 1
            self.execute(
                db,
                "UPDATE tasks SET data=? WHERE owner=? AND id=?",
                (encode(task), owner, task_id),
            )
            reassigned += 1
        return reassigned

    def update_question(self, owner, question_id, body, actor_name=None):
        with self.transaction(owner) as db:
            operation = "question:" + question_id
            fingerprint, previous = self.receipt(db, owner, body, operation)
            if previous is not None:
                return previous
            row = self.execute(
                db,
                "SELECT data FROM questions WHERE owner=? AND id=?",
                (owner, question_id),
            ).fetchone()
            if not row:
                raise FlowError(404, "Вопрос не найден.")
            question = _normalize_question(json.loads(row[0]))
            if question["revision"] != body["expectedRevision"]:
                raise FlowError(
                    409, "Вопрос уже изменился. Обновите страницу и повторите действие."
                )
            question["status"] = body["status"]
            if body["status"] == "closed":
                ans = (body.get("answer") or "").strip()
                if ans:
                    question["answer"] = ans
                else:
                    question.pop("answer", None)
                question["closedAt"] = _now_iso()
                if actor_name:
                    question["closedBy"] = actor_name
            else:
                question.pop("closedAt", None)
                question.pop("closedBy", None)
                if "answer" in body and not (body.get("answer") or "").strip():
                    question.pop("answer", None)
            question["revision"] += 1
            self.execute(
                db,
                "UPDATE questions SET data=? WHERE owner=? AND id=?",
                (encode(question), owner, question_id),
            )
            self.execute(
                db,
                "INSERT INTO receipts VALUES(?,?,?,?,NULL,NULL)",
                (
                    owner,
                    self.request_key(body["requestId"]),
                    fingerprint,
                    encode(question),
                ),
            )
            return question

    def save_digest(self, owner, scope, digest):
        saved = dict(digest, savedAt=_now_iso())
        now = time.time()
        with self.transaction(owner) as db:
            self.execute(
                db,
                "INSERT INTO saved_digests(owner,scope,data,updated_at) VALUES(?,?,?,?) "
                "ON CONFLICT(owner,scope) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at",
                (owner, scope, encode(saved), now),
            )
        return saved

    def get_latest_digest(self, owner, scope):
        with closing(self.connect()) as db:
            row = self.execute(
                db,
                "SELECT data FROM saved_digests WHERE owner=? AND scope=?",
                (owner, scope),
            ).fetchone()
            return json.loads(row[0]) if row else None

    def get_agenda(self, owner, agenda_id):
        with closing(self.connect()) as db:
            row = self.execute(
                db,
                "SELECT data FROM agendas WHERE owner=? AND id=?",
                (owner, agenda_id),
            ).fetchone()
            if not row:
                raise FlowError(404, "Повестка не найдена.")
            return json.loads(row[0])

    def save_agenda(self, owner, body):
        agenda_id = body["id"]
        with self.transaction(owner) as db:
            operation = "agenda:" + agenda_id
            fingerprint, previous = self.receipt(db, owner, body, operation)
            if previous is not None:
                return previous
            row = self.execute(
                db,
                "SELECT data FROM agendas WHERE owner=? AND id=?",
                (owner, agenda_id),
            ).fetchone()
            stored = json.loads(row[0]) if row else None
            current_rev = stored.get("revision", 0) if stored else 0
            if current_rev != body["expectedRevision"]:
                raise FlowError(
                    409,
                    "В другой вкладке уже сохранена более новая версия. Твои правки остаются на экране.",
                )
            saved = {
                "id": agenda_id,
                "teamId": owner,
                "title": body["title"],
                "date": body["date"],
                "budgetMinutes": body["budgetMinutes"],
                "items": body["items"],
                "archived": bool(body.get("archived", stored.get("archived", False) if stored else False)),
                "revision": current_rev + 1,
            }
            if stored:
                self.execute(
                    db,
                    "UPDATE agendas SET data=? WHERE owner=? AND id=?",
                    (encode(saved), owner, agenda_id),
                )
            else:
                self.execute(
                    db,
                    "INSERT INTO agendas(id,owner,data) VALUES(?,?,?)",
                    (agenda_id, owner, encode(saved)),
                )
            self.execute(
                db,
                "INSERT INTO receipts VALUES(?,?,?,?,NULL,NULL)",
                (
                    owner,
                    self.request_key(body["requestId"]),
                    fingerprint,
                    encode(saved),
                ),
            )
            return saved

    def patch_agenda(self, owner, agenda_id, archived):
        with self.transaction(owner) as db:
            row = self.execute(
                db,
                "SELECT data FROM agendas WHERE owner=? AND id=?",
                (owner, agenda_id),
            ).fetchone()
            if not row:
                raise FlowError(404, "Повестка не найдена.")
            agenda = json.loads(row[0])
            agenda["archived"] = bool(archived)
            agenda["revision"] = agenda.get("revision", 0) + 1
            self.execute(
                db,
                "UPDATE agendas SET data=? WHERE owner=? AND id=?",
                (encode(agenda), owner, agenda_id),
            )
            return agenda

    def delete_agenda(self, owner, agenda_id):
        with self.transaction(owner) as db:
            row = self.execute(
                db,
                "SELECT 1 FROM agendas WHERE owner=? AND id=?",
                (owner, agenda_id),
            ).fetchone()
            if not row:
                raise FlowError(404, "Повестка не найдена.")
            self.execute(
                db, "DELETE FROM agendas WHERE owner=? AND id=?", (owner, agenda_id)
            )
        return {"deleted": True, "id": agenda_id}

    def seed_demo(self, owner, members=None):
        """Idempotently load canonical TZ meetings, tasks, questions, and sample agenda."""
        demo_runs = [
            {
                "runId": "demo-run-m1",
                "meetingId": "m1",
                "meetingTitle": "Планёрка по смете",
                "sourceRevisionId": "m1-r1",
                "meetingDate": "2026-12-09",
                "timeZone": "Europe/Moscow",
                "participants": ["Анна", "Олег"],
                "segments": [
                    {
                        "id": "t1-s",
                        "text": "Анна: Я отправлю клиенту обновлённую смету к пятнице.",
                        "speaker": "Анна",
                    },
                    {
                        "id": "m1-s2",
                        "text": "Олег: Ещё нужно подготовить макет приглашения, исполнителя и срок уточним позже.",
                        "speaker": "Олег",
                    },
                    {
                        "id": "q1-s",
                        "text": "Олег: Клиент ещё не подтвердил, какой язык нужен для второй версии?",
                        "speaker": "Олег",
                    },
                ],
                "actions": [
                    {
                        "id": "demo-a1",
                        "title": "Отправить смету",
                        "assignee": "Анна",
                        "dueDate": "2026-12-11",
                        "segmentId": "t1-s",
                        "quote": "Я отправлю клиенту обновлённую смету к пятнице.",
                        "taskId": "t1",
                        "origins": {
                            "title": "source",
                            "assignee": "source",
                            "dueDate": "source",
                        },
                    },
                    {
                        "id": "demo-a2",
                        "title": "Подготовить макет приглашения",
                        "assignee": None,
                        "dueDate": None,
                        "segmentId": "m1-s2",
                        "quote": "нужно подготовить макет приглашения",
                        "taskId": None,
                        "origins": {
                            "title": "source",
                            "assignee": "source",
                            "dueDate": "source",
                        },
                    },
                ],
                "decisions": [
                    {
                        "text": "Утвердили базовый состав сметы",
                        "segmentId": "t1-s",
                        "quote": "Я отправлю клиенту обновлённую смету к пятнице.",
                    }
                ],
                "openQuestions": [
                    {
                        "id": "q1",
                        "text": "Какой язык нужен для второй версии?",
                        "status": "open",
                        "meetingId": "m1",
                        "meetingTitle": "Планёрка по смете",
                        "runId": "demo-run-m1",
                        "sourceRevisionId": "m1-r1",
                        "segmentId": "q1-s",
                        "quote": "какой язык нужен для второй версии?",
                        "revision": 1,
                        "source": {"meetingId": "m1", "segmentId": "q1-s"},
                    }
                ],
                "revision": 2,
                "stepVersion": 2,
                "phase": "awaiting_clarification",
                "mode": "manual",
            },
            {
                "runId": "demo-run-m2",
                "meetingId": "m2",
                "meetingTitle": "Согласование договора",
                "sourceRevisionId": "m2-r1",
                "meetingDate": "2026-12-08",
                "timeZone": "Europe/Moscow",
                "participants": ["Анна", "Олег"],
                "segments": [
                    {
                        "id": "t2-s",
                        "text": "Олег: Я проверю договор до 10 декабря и передам правки юристам.",
                        "speaker": "Олег",
                    },
                    {
                        "id": "t5-s",
                        "text": "Олег: Приложение отправлю сегодня же.",
                        "speaker": "Олег",
                    },
                ],
                "actions": [
                    {
                        "id": "demo-a3",
                        "title": "Проверить договор",
                        "assignee": "Олег",
                        "dueDate": "2026-12-10",
                        "segmentId": "t2-s",
                        "quote": "Я проверю договор до 10 декабря",
                        "taskId": "t2",
                        "origins": {
                            "title": "source",
                            "assignee": "source",
                            "dueDate": "source",
                        },
                    },
                    {
                        "id": "demo-a4",
                        "title": "Отправить приложение",
                        "assignee": "Олег",
                        "dueDate": "2026-12-09",
                        "segmentId": "t5-s",
                        "quote": "Приложение отправлю сегодня же.",
                        "taskId": "t5",
                        "origins": {
                            "title": "source",
                            "assignee": "source",
                            "dueDate": "source",
                        },
                    },
                ],
                "decisions": [],
                "openQuestions": [],
                "revision": 2,
                "stepVersion": 2,
                "phase": "published",
                "mode": "manual",
            },
            {
                "runId": "demo-run-m3",
                "meetingId": "m3",
                "meetingTitle": "Подготовка запуска",
                "sourceRevisionId": "m3-r1",
                "meetingDate": "2026-12-10",
                "timeZone": "Europe/Moscow",
                "participants": ["Анна", "Олег"],
                "segments": [
                    {
                        "id": "t3-s",
                        "text": "Анна: Согласую запуск с партнёрами к 17 декабря.",
                        "speaker": "Анна",
                    },
                    {
                        "id": "t4-s",
                        "text": "Олег: Обновлю план работ к 18 декабря.",
                        "speaker": "Олег",
                    },
                    {
                        "id": "q2-s",
                        "text": "Анна: Утверждён ли логотип для главной страницы?",
                        "speaker": "Анна",
                    },
                ],
                "actions": [
                    {
                        "id": "demo-a5",
                        "title": "Согласовать запуск",
                        "assignee": "Анна",
                        "dueDate": "2026-12-17",
                        "segmentId": "t3-s",
                        "quote": "Согласую запуск с партнёрами к 17 декабря.",
                        "taskId": "t3",
                        "origins": {
                            "title": "source",
                            "assignee": "source",
                            "dueDate": "source",
                        },
                    },
                    {
                        "id": "demo-a6",
                        "title": "Обновить план",
                        "assignee": "Олег",
                        "dueDate": "2026-12-18",
                        "segmentId": "t4-s",
                        "quote": "Обновлю план работ к 18 декабря.",
                        "taskId": "t4",
                        "origins": {
                            "title": "source",
                            "assignee": "source",
                            "dueDate": "source",
                        },
                    },
                ],
                "decisions": [],
                "openQuestions": [
                    {
                        "id": "q2",
                        "text": "Утверждён ли логотип?",
                        "status": "closed",
                        "meetingId": "m3",
                        "meetingTitle": "Подготовка запуска",
                        "runId": "demo-run-m3",
                        "sourceRevisionId": "m3-r1",
                        "segmentId": "q2-s",
                        "quote": "Утверждён ли логотип для главной страницы?",
                        "revision": 1,
                        "source": {"meetingId": "m3", "segmentId": "q2-s"},
                    }
                ],
                "revision": 2,
                "stepVersion": 2,
                "phase": "published",
                "mode": "manual",
            },
        ]
        demo_tasks = [
            {
                "id": "t1",
                "meetingId": "m1",
                "meetingTitle": "Планёрка по смете",
                "runId": "demo-run-m1",
                "sourceRevisionId": "m1-r1",
                "proposalId": "demo-a1",
                "title": "Отправить смету",
                "assignee": "Анна",
                "proposedBy": "Редактор протокола",
                "dueDate": "2026-12-11",
                "segmentId": "t1-s",
                "quote": "Я отправлю клиенту обновлённую смету к пятнице.",
                "status": "todo",
                "assignmentState": "pending",
                "revision": 1,
                "source": {"meetingId": "m1", "segmentId": "t1-s"},
            },
            {
                "id": "t2",
                "meetingId": "m2",
                "meetingTitle": "Согласование договора",
                "runId": "demo-run-m2",
                "sourceRevisionId": "m2-r1",
                "proposalId": "demo-a3",
                "title": "Проверить договор",
                "assignee": "Олег",
                "proposedBy": "Редактор протокола",
                "dueDate": "2026-12-10",
                "segmentId": "t2-s",
                "quote": "Я проверю договор до 10 декабря",
                "status": "in_progress",
                "assignmentState": "accepted",
                "revision": 1,
                "source": {"meetingId": "m2", "segmentId": "t2-s"},
            },
            {
                "id": "t3",
                "meetingId": "m3",
                "meetingTitle": "Подготовка запуска",
                "runId": "demo-run-m3",
                "sourceRevisionId": "m3-r1",
                "proposalId": "demo-a5",
                "title": "Согласовать запуск",
                "assignee": "Анна",
                "proposedBy": "Редактор протокола",
                "dueDate": "2026-12-17",
                "segmentId": "t3-s",
                "quote": "Согласую запуск с партнёрами к 17 декабря.",
                "status": "todo",
                "assignmentState": "accepted",
                "revision": 1,
                "source": {"meetingId": "m3", "segmentId": "t3-s"},
            },
            {
                "id": "t4",
                "meetingId": "m3",
                "meetingTitle": "Подготовка запуска",
                "runId": "demo-run-m3",
                "sourceRevisionId": "m3-r1",
                "proposalId": "demo-a6",
                "title": "Обновить план",
                "assignee": "Олег",
                "proposedBy": "Редактор протокола",
                "dueDate": "2026-12-18",
                "segmentId": "t4-s",
                "quote": "Обновлю план работ к 18 декабря.",
                "status": "todo",
                "assignmentState": "accepted",
                "revision": 1,
                "source": {"meetingId": "m3", "segmentId": "t4-s"},
            },
            {
                "id": "t5",
                "meetingId": "m2",
                "meetingTitle": "Согласование договора",
                "runId": "demo-run-m2",
                "sourceRevisionId": "m2-r1",
                "proposalId": "demo-a4",
                "title": "Отправить приложение",
                "assignee": "Олег",
                "proposedBy": "Редактор протокола",
                "dueDate": "2026-12-09",
                "segmentId": "t5-s",
                "quote": "Приложение отправлю сегодня же.",
                "status": "done",
                "assignmentState": "accepted",
                "revision": 1,
                "source": {"meetingId": "m2", "segmentId": "t5-s"},
            },
        ]
        demo_questions = [
            demo_runs[0]["openQuestions"][0],
            demo_runs[2]["openQuestions"][0],
        ]
        demo_agenda = {
            "id": "demo-agenda",
            "teamId": "demo",
            "revision": 1,
            "title": "Планёрка с клиентом",
            "date": "2026-12-14",
            "budgetMinutes": "20",
            "items": [
                {
                    "id": "i1",
                    "title": "Согласовать язык второй версии",
                    "lead": "Анна",
                    "minutes": "8",
                    "ref": {"kind": "question", "id": "q1", "meetingId": "m1"},
                },
                {
                    "id": "i2",
                    "title": "Решить, кто проверит договор",
                    "lead": "Олег",
                    "minutes": "7",
                    "ref": {"kind": "task", "id": "t2", "meetingId": "m2"},
                },
                {
                    "id": "i3",
                    "title": "Назначить дату следующего показа",
                    "lead": "",
                    "minutes": "5",
                    "ref": None,
                },
            ],
        }
        with self.transaction(owner) as db:
            conflict = self.execute(
                db,
                "SELECT owner FROM runs WHERE id=?",
                ("demo-run-m1",),
            ).fetchone()
            pfx = ""
            if conflict and conflict[0] != owner:
                # Team identifiers share the same "team:" prefix.
                prefix = hashlib.sha256(owner.encode()).hexdigest()[:16] if members is not None else owner[:8]
                pfx = f"{prefix}-"
            if pfx:
                for r in demo_runs:
                    r["runId"] = pfx + r["runId"]
                    r["meetingId"] = pfx + r["meetingId"]
                    r["sourceRevisionId"] = pfx + r["sourceRevisionId"]
                    for a in r["actions"]:
                        a["id"] = pfx + a["id"]
                        if a["taskId"]:
                            a["taskId"] = pfx + a["taskId"]
                    for q in r["openQuestions"]:
                        q["id"] = pfx + q["id"]
                        q["meetingId"] = pfx + q["meetingId"]
                        q["runId"] = pfx + q["runId"]
                        q["sourceRevisionId"] = pfx + q["sourceRevisionId"]
                        q["source"]["meetingId"] = pfx + q["source"]["meetingId"]
                for t in demo_tasks:
                    t["id"] = pfx + t["id"]
                    t["meetingId"] = pfx + t["meetingId"]
                    t["runId"] = pfx + t["runId"]
                    t["sourceRevisionId"] = pfx + t["sourceRevisionId"]
                    t["proposalId"] = pfx + t["proposalId"]
                    t["source"]["meetingId"] = pfx + t["source"]["meetingId"]
                demo_agenda["id"] = pfx + demo_agenda["id"]
                for it in demo_agenda["items"]:
                    if it["ref"]:
                        it["ref"]["id"] = pfx + it["ref"]["id"]
                        it["ref"]["meetingId"] = pfx + it["ref"]["meetingId"]
            for r in demo_runs:
                self.execute(
                    db,
                    "INSERT INTO runs(id,owner,data) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",
                    (r["runId"], owner, encode(r)),
                )
                timestamp = f"{r['meetingDate']}T09:00:00+00:00"
                original = "\n".join(seg["text"] for seg in r["segments"])
                offset = 0
                transcript_segments = []
                for ordinal, seg in enumerate(r["segments"]):
                    raw_text = seg["text"]
                    utf16_len = len(raw_text.encode("utf-16-le")) // 2
                    transcript_segments.append(
                        {
                            "id": seg["id"],
                            "ordinal": ordinal,
                            "rawText": raw_text,
                            "speakerId": seg.get("speaker"),
                            "speakerLabel": seg.get("speaker"),
                            "startMs": None,
                            "endMs": None,
                            "sourceStart": offset,
                            "sourceEnd": offset + utf16_len,
                        }
                    )
                    offset += utf16_len + 1
                summary = {
                    "id": r["meetingId"],
                    "sourceRevisionId": r["sourceRevisionId"],
                    "title": r["meetingTitle"],
                    "meetingDate": r["meetingDate"],
                    "timeZone": r["timeZone"],
                    "participants": r["participants"],
                    "createdAt": timestamp,
                    "updatedAt": timestamp,
                    "revision": 1,
                }
                saved = dict(
                    summary,
                    transcript={
                        "schemaVersion": 1,
                        "normalizerVersion": 1,
                        "sourceKind": "text",
                        "timingOrigin": None,
                        "original": original,
                        "words": [],
                        "segments": transcript_segments,
                    },
                )
                summary["segmentCount"] = len(transcript_segments)
                self.execute(
                    db,
                    "INSERT INTO imported_revisions(id,owner,meeting_id,revision,summary,data) "
                    "VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING",
                    (
                        r["sourceRevisionId"],
                        owner,
                        r["meetingId"],
                        1,
                        encode(summary),
                        encode(saved),
                    ),
                )
            for t in demo_tasks:
                assignee = _assignee_user(t, members)
                if assignee:
                    t["assigneeUserId"] = assignee
                self.execute(
                    db,
                    "INSERT INTO tasks(id,owner,run_id,proposal_id,data) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING",
                    (t["id"], owner, t["runId"], t["proposalId"], encode(t)),
                )
            for q in demo_questions:
                self.execute(
                    db,
                    "INSERT INTO questions(id,owner,data) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",
                    (q["id"], owner, encode(q)),
                )
            self.execute(
                db,
                "INSERT INTO agendas(id,owner,data) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",
                (demo_agenda["id"], owner, encode(demo_agenda)),
            )
        return {"ok": True}


def _assignee_user(action, members):
    """Bind a published task to a team member: explicit pick or a unique name."""
    if members is None:
        return None
    ids = {m["id"] for m in members}
    if action.get("assigneeUserId"):
        # A removed or demoted explicit pick must not silently switch to a namesake.
        return action["assigneeUserId"] if action["assigneeUserId"] in ids else None
    same = [m["id"] for m in members if same_person(m["name"], action.get("assignee"))]
    return same[0] if len(same) == 1 else None


def _now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _append_activity(task, actor, kind, detail=None):
    entries = list(task.get("activity") or [])
    entry = {"at": _now_iso(), "actor": actor, "type": kind}
    if detail:
        entry["detail"] = detail
    entries.append(entry)
    task["activity"] = entries[-50:]


def _authorize_task(task, patch, member):
    is_self = bool(member.user_id) and task.get("assigneeUserId") == member.user_id
    manager = member.role in ("owner", "lead")
    if patch.get("assignmentState") is not None and not is_self:
        raise FlowError(
            403, "Принять или отклонить поручение может только назначенный исполнитель.",
            code="forbidden",
        )
    if patch.get("assigneeUserId") is not None and not manager:
        raise FlowError(403, "Переназначать поручения может владелец или ведущий.", code="forbidden")
    if patch.get("status") is not None and not (is_self or manager):
        raise FlowError(403, "Менять статус можно только у своего поручения.", code="forbidden")
    if any(k in patch for k in ("title", "dueDate", "notes", "archived", "externalRef")) and not (is_self or manager):
        raise FlowError(403, "Редактировать поручение может исполнитель, ведущий или владелец.", code="forbidden")


def _normalize_task(task):
    normalized = dict(task)
    normalized.setdefault("revision", 1)
    normalized.setdefault("proposedBy", "Редактор протокола")
    if not normalized.get("meetingTitle"):
        normalized["meetingTitle"] = f"Встреча {normalized.get('meetingId', '')[:8]}"
    if not normalized.get("source") and normalized.get("meetingId") and normalized.get("segmentId"):
        normalized["source"] = {
            "meetingId": normalized["meetingId"],
            "segmentId": normalized["segmentId"],
        }
    return normalized


def _normalize_question(question, run=None):
    normalized = dict(question)
    normalized.setdefault("revision", 1)
    normalized.setdefault("status", "open")
    if run and not normalized.get("meetingTitle"):
        normalized["meetingTitle"] = run.get("meetingTitle") or f"Встреча {run['meetingDate']}"
    if not normalized.get("source") and normalized.get("meetingId") and normalized.get("segmentId"):
        normalized["source"] = {
            "meetingId": normalized["meetingId"],
            "segmentId": normalized["segmentId"],
        }
    return normalized


def phase(actions):
    active = [a for a in actions if not a.get("dismissed")]
    drafts = [a for a in active if not a["taskId"]]
    if active and not drafts:
        return "published"
    if any(not all(a[k] for k in ("title", "assignee", "dueDate")) for a in drafts):
        return "awaiting_clarification"
    return "review"
