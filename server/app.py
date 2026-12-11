"""Loopback HTTP boundary for the single-browser meeting protocol pilot."""

import hashlib
import os
import re
import secrets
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
    transcript: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60000)
    ]
    meetingDate: str
    timeZone: Name
    participants: list[Name] = Field(min_length=1, max_length=100)
    mode: Literal["live", "manual"]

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


def iso_date(value):
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Требуется календарная дата ГГГГ-ММ-ДД.")
    return date.fromisoformat(value).isoformat()


def owner(request: Request):
    token = request.cookies.get(COOKIE, "")
    if not re.fullmatch(r"[0-9a-f]{64}", token):
        raise FlowError(401, "Откройте сеанс редактора.")
    return hashlib.sha256(token.encode()).hexdigest()


def build_run(body):
    lines = [line.strip() for line in body["transcript"].splitlines() if line.strip()]
    if not lines or len(lines) > 500 or any(len(line) > 3000 for line in lines):
        raise FlowError(422, "Укажите от 1 до 500 реплик, до 3000 символов в каждой.")
    people = list(dict.fromkeys(body["participants"]))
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
    run_id, meeting_id, source_id = uid(), uid(), uid()
    questions = [
        {
            **q,
            "id": uid(),
            "status": "open",
            "meetingId": meeting_id,
            "runId": run_id,
            "sourceRevisionId": source_id,
            "quote": q.get("quote", quotes[q["segmentId"]]),
        }
        for q in analysis["openQuestions"]
    ]
    return {
        "runId": run_id,
        "meetingId": meeting_id,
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
    secure_cookies = os.environ.get("REPLICA_SECURE_COOKIES", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )
    app = FastAPI(docs_url=None, redoc_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts)

    @app.middleware("http")
    async def local_pilot(request, call_next):
        if request.method == "POST":
            origin = request.headers.get("origin")
            if origin:
                parsed = urlparse(origin)
                host = (parsed.hostname or "").lower()
                is_loopback = host in ("127.0.0.1", "localhost", "::1")
                is_allowed_external = (
                    parsed.scheme == "https"
                    and parsed.port is None
                    and host in external_hosts
                )
                if not (is_loopback or is_allowed_external):
                    return JSONResponse(
                        {"detail": "Недопустимый источник запроса."}, status_code=403
                    )
            if (
                request.headers.get("content-type", "").split(";")[0]
                != "application/json"
            ):
                return JSONResponse({"detail": "Ожидается JSON."}, status_code=415)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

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
        if not re.fullmatch(r"[0-9a-f]{64}", request.cookies.get(COOKIE, "")):
            response.set_cookie(
                COOKIE,
                secrets.token_hex(32),
                httponly=True,
                secure=secure_cookies,
                samesite="strict",
                path="/api",
                max_age=2592000,
            )
        return {"ok": True}

    @app.post("/api/runs")
    def start(command: Start, user=Depends(owner)):
        body = command.model_dump()
        return store.start(user, body, lambda: build_run(body))

    @app.get("/api/runs/{run_id}")
    def status(run_id: str, user=Depends(owner)):
        return store.get(user, run_id)

    @app.post("/api/runs/{run_id}/answer")
    def answer(run_id: str, command: Answer, user=Depends(owner)):
        return store.change(user, run_id, command.model_dump())

    @app.post("/api/runs/{run_id}/publish")
    def publish(run_id: str, command: Publish, user=Depends(owner)):
        return store.change(user, run_id, command.model_dump(), publish=True)

    @app.get("/api/tasks")
    def tasks(user=Depends(owner)):
        return {"tasks": store.list_items(user, "tasks")}

    @app.get("/api/questions")
    def questions(user=Depends(owner)):
        return {"questions": store.list_items(user, "questions")}

    return app
