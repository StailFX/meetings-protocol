"""Loopback HTTP boundary for the single-browser meeting protocol pilot."""

import hashlib
import os
import re
import secrets
import threading
import time
from datetime import date
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import Depends, FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import imported_meetings as imports
from . import transcription
from .store import FlowError, Store, phase, uid


Text = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=3000)
]
Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)
]
COOKIE = "replica_f2_session"


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid")
    requestId: Name


class Start(Command):
    meetingId: Name | None = None
    sourceRevisionId: Name | None = None
    transcript: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60000)
    ]
    meetingDate: str
    timeZone: Name
    participants: list[Name] = Field(min_length=1, max_length=100)
    mode: Literal["live", "manual"]
    meetingTitle: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] | None = None

    @field_validator("meetingDate")
    @classmethod
    def validate_date(cls, value):
        return iso_date(value)

    @field_validator("timeZone")
    @classmethod
    def validate_zone(cls, value):
        try:
            ZoneInfo(value)
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError("Неизвестный часовой пояс.") from None
        return value


class Revision(Command):
    expectedRevision: int = Field(strict=True, ge=0)


class Answer(Revision):
    actionId: Name
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=3000)]
    assignee: Name | None
    dueDate: str | None

    @field_validator("dueDate")
    @classmethod
    def validate_date(cls, value):
        return iso_date(value) if value is not None else None


class Publish(Revision):
    proposalIds: list[Name] = Field(min_length=1, max_length=500)

    @field_validator("proposalIds")
    @classmethod
    def distinct_ids(cls, values):
        if len(set(values)) != len(values):
            raise ValueError("Поручение указано дважды.")
        return values


class TaskPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assignmentState: Literal["accepted", "rejected"] | None = None
    status: Literal["todo", "in_progress", "done"] | None = None


class TaskUpdate(Revision):
    actor: Name
    patch: TaskPatch


class QuestionUpdate(Revision):
    status: Literal["open", "closed"]


class AgendaRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["question", "task"]
    id: Name
    meetingId: Name


class AgendaItemInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Name
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    lead: Annotated[str, StringConstraints(strip_whitespace=True, max_length=150)] = ""
    minutes: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=10)]
    ref: AgendaRef | None = None

    @field_validator("minutes")
    @classmethod
    def positive_minutes(cls, value):
        if not re.fullmatch(r"[1-9]\d*", value) or int(value) > 10000:
            raise ValueError("Длительность должна быть целым числом больше нуля.")
        return value


class AgendaSave(Revision):
    id: Name
    teamId: Name = "demo"
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    date: str
    budgetMinutes: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=10)]
    items: list[AgendaItemInput] = Field(max_length=100)

    @field_validator("date")
    @classmethod
    def validate_agenda_date(cls, value):
        return iso_date(value)

    @field_validator("budgetMinutes")
    @classmethod
    def positive_budget(cls, value):
        if not re.fullmatch(r"[1-9]\d*", value) or int(value) > 10000:
            raise ValueError("Бюджет времени должен быть положительным числом.")
        return value

    @field_validator("items")
    @classmethod
    def unique_refs(cls, items):
        seen = set()
        for item in items:
            if item.ref:
                key = (item.ref.kind, item.ref.meetingId, item.ref.id)
                if key in seen:
                    raise ValueError("Один и тот же источник нельзя добавить в повестку дважды.")
                seen.add(key)
        return items


def iso_date(value):
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Требуется календарная дата ГГГГ-ММ-ДД.")
    return date.fromisoformat(value).isoformat()


def owner(request: Request):
    token = request.cookies.get(COOKIE, "")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", token):
        token = request.headers.get("x-replica-session", "")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", token):
        raise FlowError(401, "Откройте сеанс редактора.")
    token = token.lower()
    if os.environ.get("REPLICA_SHARED_WORKSPACE", "").strip().lower() in (
        "1",
        "true",
        "yes",
    ):
        return "team:default"
    return hashlib.sha256(token.encode()).hexdigest()


def build_run(body, imported=None):
    if imported is not None:
        body = dict(body, **{k: imported[k] for k in ("participants", "timeZone", "meetingDate")},
                    meetingTitle=imported["title"], transcript="\n".join(s["rawText"] for s in imported["transcript"]["segments"]))
        if not body["participants"] or len(body["transcript"]) > 60000:
            raise FlowError(422, "Для протокола нужны участники и не более 60 000 символов.")
    lines = [line.strip() for line in body["transcript"].splitlines() if line.strip()]
    if not lines or len(lines) > 500 or any(len(line) > 3000 for line in lines):
        raise FlowError(422, "Укажите от 1 до 500 реплик, до 3000 символов в каждой.")
    people = list(dict.fromkeys(body["participants"]))
    if imported is not None:
        segments = imports.source_segments(imported)
        if len(segments) > 500 or any(len(s["text"]) > 3000 for s in segments):
            raise FlowError(422, "Для протокола допустимы до 500 реплик, до 3000 символов в каждой.")
    else:
        segments = []
        for index, line in enumerate(lines, 1):
            speaker, delimiter, _ = line.partition(":")
            segments.append(
                {
                    "id": f"s{index}",
                    "text": line,
                    "speaker": speaker if delimiter and speaker in people else None,
                }
            )
    if body["mode"] == "live":
        from .provider import analyze, ProviderError

        try:
            analysis = analyze(segments, body["meetingDate"], body["timeZone"], people)
        except ProviderError as exc:
            raise FlowError(503, str(exc), code="provider_failed") from None
    else:
        analysis = {
            "decisions": [],
            "openQuestions": [],
            "actions": [
                {
                    "title": s["text"],
                    "assignee": None,
                    "dueDate": None,
                    "segmentId": s["id"],
                }
                for s in segments
            ],
        }
    quotes = {s["id"]: s["text"] for s in segments}
    actions = [
        {
            **a,
            "id": uid(),
            "taskId": None,
            "quote": a.get("quote", quotes[a["segmentId"]]),
            "origins": {key: "source" for key in ("title", "assignee", "dueDate")},
        }
        for a in analysis["actions"]
    ]
    run_id = uid()
    meeting_id = imported["id"] if imported else uid()
    source_id = imported["sourceRevisionId"] if imported else uid()
    meeting_title = (body.get("meetingTitle") or "").strip() or (
        f"Встреча {'.'.join(reversed(body['meetingDate'].split('-')))}"
    )
    questions = [
        {
            **q,
            "id": uid(),
            "status": "open",
            "revision": 1,
            "meetingId": meeting_id,
            "meetingTitle": meeting_title,
            "runId": run_id,
            "sourceRevisionId": source_id,
            "quote": q.get("quote", quotes[q["segmentId"]]),
            "source": {"meetingId": meeting_id, "segmentId": q["segmentId"]},
        }
        for q in analysis["openQuestions"]
    ]
    return {
        "runId": run_id,
        "meetingId": meeting_id,
        "meetingTitle": meeting_title,
        "sourceRevisionId": source_id,
        "meetingDate": body["meetingDate"],
        "timeZone": body["timeZone"],
        "participants": people,
        "segments": segments,
        "actions": actions,
        "decisions": analysis["decisions"],
        "openQuestions": questions,
        "revision": 1,
        "stepVersion": 1,
        "phase": phase(actions),
        "mode": body["mode"],
    }


def _allowed_hosts():
    hosts = ["localhost", "127.0.0.1", "[::1]"]
    extra = []
    raw = os.environ.get("REPLICA_ALLOWED_HOSTS", "")
    for item in raw.split(","):
        host = item.strip().lower()
        if not host:
            continue
        if "*" in host or not re.fullmatch(r"[a-z0-9.-]+", host):
            raise ValueError(f"Invalid REPLICA_ALLOWED_HOSTS entry: {host!r}")
        if host not in hosts and host not in extra:
            extra.append(host)
    return hosts + extra, set(extra)


def _cors_origins():
    raw = os.environ.get("REPLICA_CORS_ORIGINS", "")
    if not raw.strip():
        return set()
    origins = set()
    for entry in raw.split(","):
        origin = entry.strip()
        if not origin or "*" in origin:
            raise ValueError(f"Invalid REPLICA_CORS_ORIGINS entry: {origin!r}")
        parsed = urlparse(origin)
        try:
            port = parsed.port
        except ValueError:
            raise ValueError(f"Invalid REPLICA_CORS_ORIGINS entry: {origin!r}") from None
        host = (parsed.hostname or "").lower()
        labels = host.split(".") if host else []
        valid_host = bool(
            labels
            and all(
                1 <= len(label) <= 63
                and re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", label)
                for label in labels
            )
        )
        valid = bool(
            parsed.username is None
            and parsed.password is None
            and not parsed.path
            and not parsed.params
            and not parsed.query
            and not parsed.fragment
            and valid_host
            and origin == f"{parsed.scheme}://{parsed.netloc}"
        )
        if valid and parsed.scheme == "https":
            valid = port is None and parsed.netloc == host
        elif valid and parsed.scheme == "http":
            valid = (
                host in ("localhost", "127.0.0.1")
                and port is not None
                and 1 <= port <= 65535
                and parsed.netloc == f"{host}:{port}"
            )
        else:
            valid = False
        if not valid:
            raise ValueError(f"Invalid REPLICA_CORS_ORIGINS entry: {origin!r}")
        origins.add(origin)
    return origins


def _positive_limit(name):
    raw = os.environ.get(name, "").strip()
    if not raw:
        return 0
    try:
        limit = int(raw)
    except ValueError:
        raise ValueError(f"{name} must be a non-negative integer") from None
    if limit < 0:
        raise ValueError(f"{name} must be a non-negative integer")
    return limit


def create_app(path=None):
    dsn = os.environ.get("REPLICA_DATABASE_URL")
    if path is None and dsn is not None:
        from .pg_store import PostgresStore

        if not dsn.strip():
            raise ValueError("REPLICA_DATABASE_URL is empty")
        store = PostgresStore(dsn)
    else:
        store = Store(
            path
            or os.environ.get("REPLICA_DB")
            or Path.home() / ".local/share/replica-f2/flow.sqlite3"
        )
    allowed_hosts, external_hosts = _allowed_hosts()
    cors_origins = _cors_origins()
    max_live_runs_per_hour = _positive_limit("REPLICA_MAX_LIVE_RUNS_PER_HOUR")
    live_run_times = []
    live_run_lock = threading.Lock()

    def check_live_quota():
        if max_live_runs_per_hour <= 0:
            return
        now = time.monotonic()
        cutoff = now - 3600.0
        with live_run_lock:
            live_run_times[:] = [ts for ts in live_run_times if ts > cutoff]
            if len(live_run_times) >= max_live_runs_per_hour:
                raise FlowError(
                    429,
                    "Превышен часовой лимит разборов GigaChat. Повторите позже или используйте ручной разбор.",
                    code="live_quota_exceeded",
                )
            live_run_times.append(now)
    secure_cookies = os.environ.get("REPLICA_SECURE_COOKIES", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )
    app = FastAPI(docs_url=None, redoc_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts)

    @app.middleware("http")
    async def local_pilot(request, call_next):
        origin = request.headers.get("origin")

        def add_cors_headers(response):
            if origin in cors_origins:
                response.headers["Access-Control-Allow-Origin"] = origin
                response.headers["Access-Control-Allow-Credentials"] = "true"
                existing_vary = [
                    item.strip()
                    for item in response.headers.get("Vary", "").split(",")
                    if item.strip()
                ]
                if "Origin" not in existing_vary:
                    existing_vary.append("Origin")
                response.headers["Vary"] = ", ".join(existing_vary)
            return response

        if request.method == "OPTIONS" and request.url.path.startswith("/api/"):
            if origin not in cors_origins:
                return JSONResponse(
                    {"detail": "Недопустимый источник запроса."}, status_code=403
                )
            response = Response(status_code=204)
            response.headers.update(
                {
                    "Access-Control-Allow-Origin": origin,
                    "Access-Control-Allow-Credentials": "true",
                    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS"
                    if request.url.path.startswith("/api/transcriptions/")
                    else "GET, POST, OPTIONS",
                    "Access-Control-Allow-Headers": "Content-Type, X-Replica-Session",
                    "Access-Control-Max-Age": "600",
                    "Vary": "Origin",
                }
            )
            return response
        if request.method == "POST":
            if origin:
                parsed = urlparse(origin)
                host = (parsed.hostname or "").lower()
                is_loopback = host in ("127.0.0.1", "localhost", "::1")
                is_allowed_external = (
                    parsed.scheme == "https"
                    and parsed.port is None
                    and host in external_hosts
                )
                if not (is_loopback or is_allowed_external or origin in cors_origins):
                    return add_cors_headers(JSONResponse(
                        {"detail": "Недопустимый источник запроса."}, status_code=403
                    ))
            if request.headers.get("content-type", "").split(";")[0] != "application/json" and not (
                request.url.path == "/api/transcriptions"  # multipart upload, see transcription.py
            ):
                return add_cors_headers(JSONResponse({"detail": "Ожидается JSON."}, status_code=415))
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return add_cors_headers(response)

    @app.exception_handler(FlowError)
    async def flow_error(request, exc):
        payload = {"detail": str(exc)}
        if exc.code:
            payload["code"] = exc.code
        return JSONResponse(payload, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        return JSONResponse(
            {"detail": "Проверьте поля запроса, формат даты и часовой пояс."},
            status_code=422,
        )

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.get("/api/session")
    def session(request: Request, response: Response):
        cookie_token = request.cookies.get(COOKIE, "")
        header_token = request.headers.get("x-replica-session", "")
        token = cookie_token if re.fullmatch(r"[0-9a-fA-F]{64}", cookie_token) else header_token
        if not re.fullmatch(r"[0-9a-fA-F]{64}", token):
            token = secrets.token_hex(32)
        else:
            token = token.lower()
        response.set_cookie(
            COOKIE,
            token,
            httponly=True,
            secure=secure_cookies,
            samesite="none" if (secure_cookies and cors_origins) else "strict",
            path="/api",
            max_age=2592000,
        )
        return {"ok": True, "sessionToken": token}

    @app.post("/api/meetings")
    def save_meeting(command: imports.MeetingImport, user=Depends(owner)):
        return imports.save_meeting(store, user, command)

    @app.get("/api/meetings")
    def list_meetings(user=Depends(owner)):
        return {"meetings": imports.list_meetings(store, user)}

    @app.get("/api/meetings/{meeting_id}")
    def get_meeting(meeting_id: str, sourceRevisionId: str | None = None, user=Depends(owner)):
        return imports.get_meeting(store, user, meeting_id, sourceRevisionId)

    @app.get("/api/runs")
    def list_runs(user=Depends(owner)):
        runs = store.list_runs(user)
        meetings = [
            {
                "id": r["meetingId"],
                "runId": r["runId"],
                "sourceRevisionId": r.get("sourceRevisionId"),
                "title": r.get("meetingTitle") or f"Встреча {r['meetingDate']}",
                "meetingDate": r["meetingDate"],
                "timeZone": r["timeZone"],
                "participants": r.get("participants", []),
                "mode": r.get("mode", "manual"),
                "phase": r.get("phase", "review"),
                "segmentCount": len(r.get("segments", [])),
                "actionCount": len(r.get("actions", [])),
                "publishedCount": len([a for a in r.get("actions", []) if a.get("taskId")]),
                "questionCount": len(r.get("openQuestions", [])),
            }
            for r in runs
        ]
        return {"meetings": meetings}

    @app.post("/api/runs")
    def start(command: Start, user=Depends(owner)):
        if (command.meetingId is None) != (command.sourceRevisionId is None):
            raise FlowError(422, "Укажите встречу и редакцию.")
        if command.meetingId:
            body = command.model_dump()
            saved = imports.get_meeting(store, user, command.meetingId, command.sourceRevisionId)
            def build_imported():
                if command.mode == "live":
                    check_live_quota()
                return build_run(body, saved)

            return store.start(user, body, build_imported)
        # Deployed clients can retry receipt keys created before source references existed.
        body = command.model_dump(exclude={"meetingId", "sourceRevisionId"})
        def build_new():
            if command.mode == "live":
                check_live_quota()
            return build_run(body)

        return store.start(user, body, build_new)

    @app.get("/api/runs/{run_id}")
    def status(run_id: str, user=Depends(owner)):
        return store.get(user, run_id)

    @app.post("/api/runs/{run_id}/answer")
    def answer(run_id: str, command: Answer, user=Depends(owner)):
        return store.change(user, run_id, command.model_dump())

    @app.post("/api/runs/{run_id}/publish")
    def publish(run_id: str, command: Publish, user=Depends(owner)):
        return store.change(user, run_id, command.model_dump(), publish=True)

    @app.get("/api/sources/{meeting_id}")
    def meeting_source(meeting_id: str, user=Depends(owner)):
        return store.get_source(user, meeting_id)

    @app.get("/api/sources/{meeting_id}/segments/{segment_id}")
    def segment_source(meeting_id: str, segment_id: str, user=Depends(owner)):
        return store.get_source(user, meeting_id, segment_id)

    @app.get("/api/tasks")
    def tasks(user=Depends(owner)):
        return {"tasks": store.list_items(user, "tasks")}

    @app.get("/api/tasks/{task_id}")
    def get_task(task_id: str, user=Depends(owner)):
        return store.get_task(user, task_id)

    @app.post("/api/tasks/{task_id}")
    def update_task(task_id: str, command: TaskUpdate, user=Depends(owner)):
        return store.update_task(user, task_id, command.model_dump())

    @app.get("/api/questions")
    def questions(user=Depends(owner)):
        return {"questions": store.list_items(user, "questions")}

    @app.post("/api/questions/{question_id}")
    def update_question(question_id: str, command: QuestionUpdate, user=Depends(owner)):
        return store.update_question(user, question_id, command.model_dump())

    @app.get("/api/agendas")
    def list_agendas(user=Depends(owner)):
        return {"agendas": store.list_items(user, "agendas")}

    @app.get("/api/agendas/{agenda_id}")
    def get_agenda(agenda_id: str, user=Depends(owner)):
        return store.get_agenda(user, agenda_id)

    @app.post("/api/agendas")
    def save_agenda(command: AgendaSave, user=Depends(owner)):
        return store.save_agenda(user, command.model_dump())

    app.include_router(transcription.build_router(store, owner))

    @app.post("/api/demo/seed")
    def seed_demo(user=Depends(owner)):
        return store.seed_demo(user)

    return app
