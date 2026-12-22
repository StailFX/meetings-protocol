"""Loopback HTTP boundary for the single-browser meeting protocol pilot."""

import asyncio
import hashlib
import json
import logging
import os
import re
import secrets
import threading
import time
import uuid
from datetime import date
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import Depends, FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import assistants, auth, transcription
from . import imported_meetings as imports
from .auth import CONTRIBUTORS, WRITERS, Member, current_member, require_role
from .store import FlowError, Store, dedupe_people, match_person, phase, uid

log = logging.getLogger("replica.api")


Text = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=3000)
]
Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)
]
COOKIE = "replica_f2_session"
SSE_HEARTBEAT_SECONDS = 15.0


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
    assigneeUserId: Name | None = None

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


class RunActionCreate(Revision):
    title: Text
    assignee: Name | None = None
    assigneeUserId: Name | None = None
    dueDate: str | None = None
    segmentId: Annotated[str, StringConstraints(strip_whitespace=True, max_length=150)] | None = None
    quote: Annotated[str, StringConstraints(strip_whitespace=True, max_length=3000)] | None = None

    @field_validator("dueDate")
    @classmethod
    def validate_date(cls, value):
        return iso_date(value) if value is not None else None


class RunActionDismiss(Revision):
    dismissed: bool = True


class RunNoteCreate(Revision):
    text: Text
    segmentId: Annotated[str, StringConstraints(strip_whitespace=True, max_length=150)] | None = None


class RunNoteUpdate(Revision):
    text: Text
    segmentId: Annotated[str, StringConstraints(strip_whitespace=True, max_length=150)] | None = None


class ExternalRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: Annotated[str, StringConstraints(strip_whitespace=True, max_length=60)] | None = None
    key: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] | None = None
    url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = None

    @field_validator("url")
    @classmethod
    def validate_url(cls, value):
        if value is None or value == "":
            return None
        parsed = urlparse(value)
        if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
            raise ValueError("URL должен начинаться с http:// или https://.")
        return value


class TaskCreate(Command):
    actor: Name | None = None
    title: Text
    assignee: Name | None = None
    assigneeUserId: Name | None = None
    dueDate: str | None = None
    notes: Annotated[str, StringConstraints(strip_whitespace=True, max_length=3000)] | None = None
    meetingId: Name | None = None
    meetingTitle: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] | None = None
    segmentId: Annotated[str, StringConstraints(strip_whitespace=True, max_length=150)] | None = None
    quote: Annotated[str, StringConstraints(strip_whitespace=True, max_length=3000)] | None = None
    externalRef: ExternalRef | None = None

    @field_validator("dueDate")
    @classmethod
    def validate_due_date(cls, value):
        return iso_date(value) if value is not None else None


class TaskPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assignmentState: Literal["accepted", "rejected"] | None = None
    rejectionReason: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = None
    status: Literal["todo", "in_progress", "done"] | None = None
    assigneeUserId: Name | None = None
    title: Text | None = None
    dueDate: str | None = None
    notes: Annotated[str, StringConstraints(strip_whitespace=True, max_length=3000)] | None = None
    archived: bool | None = None
    externalRef: ExternalRef | None = None

    @field_validator("dueDate")
    @classmethod
    def validate_due_date(cls, value):
        return iso_date(value) if value is not None else None


class TaskUpdate(Revision):
    # Team mode derives the actor from the session; legacy mode still needs it.
    actor: Name | None = None
    patch: TaskPatch


class QuestionCreate(Command):
    meetingId: Name
    meetingTitle: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] | None = None
    segmentId: Annotated[str, StringConstraints(strip_whitespace=True, max_length=150)] | None = None
    quote: Annotated[str, StringConstraints(strip_whitespace=True, max_length=3000)] | None = None
    text: Text


class QuestionUpdate(Revision):
    status: Literal["open", "closed"]
    answer: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] | None = None


class AgendaPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    archived: bool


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
    archived: bool | None = None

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


class DigestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    meetingId: Name | None = None
    asOfDate: str
    mode: Literal["live", "manual"] = "live"

    @field_validator("meetingId", mode="before")
    @classmethod
    def normalize_meeting_id(cls, value):
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("asOfDate")
    @classmethod
    def validate_as_of_date(cls, value):
        return iso_date(value)


class AgendaSuggestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    budgetMinutes: int = Field(strict=True, ge=5, le=480)
    date: str
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""
    mode: Literal["live", "manual"] = "live"
    excludeRefs: list[AgendaRef] = Field(default_factory=list, max_length=200)

    @field_validator("date")
    @classmethod
    def validate_suggest_date(cls, value):
        return iso_date(value)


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


def build_run(body, imported=None, existing_tasks=None, on_progress=None):
    if imported is not None:
        body = dict(body, **{k: imported[k] for k in ("participants", "timeZone", "meetingDate")},
                    meetingTitle=imported["title"], transcript="\n".join(s["rawText"] for s in imported["transcript"]["segments"]))
        if not body["participants"] or len(body["transcript"]) > 60000:
            raise FlowError(422, "Для протокола нужны участники и не более 60 000 символов.")
    lines = [line.strip() for line in body["transcript"].splitlines() if line.strip()]
    if not lines or len(lines) > 500 or any(len(line) > 3000 for line in lines):
        raise FlowError(422, "Укажите от 1 до 500 реплик, до 3000 символов в каждой.")
    people = dedupe_people(body["participants"])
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
                    "speaker": match_person(speaker, people) if delimiter else None,
                }
            )
    if body["mode"] == "live":
        from .provider import analyze, ProviderError

        try:
            kwargs = {}
            if existing_tasks:
                kwargs["existing_tasks"] = existing_tasks
            if on_progress is not None:
                kwargs["on_progress"] = on_progress
            analysis = analyze(
                segments,
                body["meetingDate"],
                body["timeZone"],
                people,
                **kwargs,
            )
        except ProviderError as exc:
            raise provider_failure(exc) from None
    else:
        if on_progress is not None:
            on_progress({"stage": "manual"})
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
    decisions = [
        {**d, "id": d.get("id") or uid()}
        for d in analysis["decisions"]
    ]
    run = {
        "runId": run_id,
        "meetingId": meeting_id,
        "meetingTitle": meeting_title,
        "sourceRevisionId": source_id,
        "meetingDate": body["meetingDate"],
        "timeZone": body["timeZone"],
        "participants": people,
        "segments": segments,
        "actions": actions,
        "decisions": decisions,
        "openQuestions": questions,
        "revision": 1,
        "stepVersion": 1,
        "phase": phase(actions),
        "mode": body["mode"],
    }
    if isinstance(analysis.get("agentMeta"), dict):
        run["agentMeta"] = analysis["agentMeta"]
    return run


PROVIDER_ERRORS = {
    "provider_timeout": (504, "GigaChat не ответил вовремя — попробуйте ещё раз или выберите ручной разбор."),
    "provider_quota": (429, "Лимит GigaChat исчерпан. Повторите позже или выберите ручной разбор."),
    "provider_auth": (503, "GigaChat сейчас недоступен. Повторите позже или выберите ручной разбор."),
    "provider_bad_output": (503, "Модель вернула некорректный результат — повторите или разберите вручную."),
    "provider_unavailable": (503, "GigaChat сейчас недоступен. Повторите или выберите ручной разбор."),
}
STATUS_CODES = {
    400: "bad_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found",
    405: "method_not_allowed", 409: "conflict", 410: "gone", 413: "too_large",
    415: "unsupported_media_type", 422: "validation", 425: "in_progress",
    429: "rate_limited", 500: "internal", 503: "unavailable", 504: "timeout",
}
FIELD_TEXTS = {
    "missing": "Заполните поле.",
    "string_too_short": "Заполните поле.",
    "too_short": "Добавьте хотя бы одно значение.",
    "string_too_long": "Слишком длинное значение.",
    "too_long": "Слишком много значений.",
    "literal_error": "Недопустимое значение.",
    "extra_forbidden": "Лишнее поле.",
    "json_invalid": "Некорректный JSON.",
}


def provider_failure(exc):
    code = getattr(exc, "code", None) or "provider_unavailable"
    status, text = PROVIDER_ERRORS.get(code, PROVIDER_ERRORS["provider_unavailable"])
    # Technical details (stage, HTTP status) go to the log only.
    log.warning("provider_error code=%s detail=%s", code, str(exc)[:200])
    headers = {"Retry-After": "60"} if status == 429 else None
    return FlowError(status, text, code=code, headers=headers)


def flow_error_payload(exc):
    payload = {
        "detail": str(exc),
        "code": exc.code or STATUS_CODES.get(exc.status, "error"),
    }
    headers = dict(exc.headers or {})
    if "Retry-After" in headers:
        payload["retryAfter"] = int(headers["Retry-After"])
    if getattr(exc, "fields", None):
        payload["fields"] = exc.fields
    return payload, headers


def sse_frame(event_name, data):
    return f"event: {event_name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def validation_fields(errors):
    fields = {}
    for error in errors:
        loc = [part for part in error.get("loc", ()) if isinstance(part, str) and part != "body"]
        key = ".".join(loc) or "body"
        kind = error.get("type", "")
        if kind == "value_error":
            # Our validators raise Russian messages; pydantic prefixes them.
            text = str(error.get("msg", "")).removeprefix("Value error, ")
        else:
            text = FIELD_TEXTS.get(kind, "Проверьте значение.")
        fields.setdefault(key, text)
    return fields


class JsonTrustedHost(TrustedHostMiddleware):
    """TrustedHostMiddleware that answers a bad Host with the JSON error shape."""

    def __init__(self, app, **options):
        async def reached(scope, receive, send):
            scope["replica.host_ok"] = True
            await app(scope, receive, send)

        super().__init__(reached, **options)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await super().__call__(scope, receive, send)
        rejected = False

        async def guarded(message):
            nonlocal rejected
            if message["type"] == "http.response.start" and not scope.get("replica.host_ok"):
                rejected = True
                response = JSONResponse(
                    {"detail": "Недопустимый адрес сервиса.", "code": "invalid_host"},
                    status_code=400,
                )
                await response(scope, receive, send)
                return
            if not rejected:
                await send(message)

        await super().__call__(scope, receive, guarded)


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


def _positive_limit(name, default=0):
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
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
    live_run_times = {}
    live_run_lock = threading.Lock()
    live_slot_seq = 0
    max_assistant_runs_per_hour = _positive_limit(
        "REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR", default=30
    )
    assistant_run_times = {}
    assistant_run_lock = threading.Lock()
    assistant_slot_seq = 0

    def check_live_quota(team):
        """Reserve one live run for the team; returns a slot to refund on failure."""
        nonlocal live_slot_seq
        if max_live_runs_per_hour <= 0:
            return None
        now = time.monotonic()
        cutoff = now - 3600.0
        with live_run_lock:
            entries = [item for item in live_run_times.get(team, []) if item[0] > cutoff]
            if len(entries) >= max_live_runs_per_hour:
                live_run_times[team] = entries
                retry = max(1, int(entries[0][0] - cutoff) + 1)
                raise FlowError(
                    429,
                    "Превышен часовой лимит разборов GigaChat. Повторите позже или используйте ручной разбор.",
                    code="live_quota_exceeded",
                    headers={"Retry-After": str(retry)},
                )
            live_slot_seq += 1
            slot = (now, live_slot_seq)
            entries.append(slot)
            live_run_times[team] = entries
        return slot

    def refund_live_quota(team, slot):
        if slot is None:
            return
        with live_run_lock:
            entries = live_run_times.get(team, [])
            if slot in entries:
                entries.remove(slot)

    def check_assistant_quota(team):
        """Reserve one assistant run slot; returns (slot, exhausted)."""
        nonlocal assistant_slot_seq
        if max_assistant_runs_per_hour <= 0:
            return None, False
        now = time.monotonic()
        cutoff = now - 3600.0
        with assistant_run_lock:
            entries = [
                item for item in assistant_run_times.get(team, []) if item[0] > cutoff
            ]
            if len(entries) >= max_assistant_runs_per_hour:
                assistant_run_times[team] = entries
                return None, True
            assistant_slot_seq += 1
            slot = (now, assistant_slot_seq)
            entries.append(slot)
            assistant_run_times[team] = entries
            return slot, False

    def refund_assistant_quota(team, slot):
        if slot is None:
            return
        with assistant_run_lock:
            entries = assistant_run_times.get(team, [])
            if slot in entries:
                entries.remove(slot)

    def run_with_assistant_quota(team, mode, quota_reason, invoke):
        if mode != "live":
            return invoke(fallback_reason=None)
        slot, exhausted = check_assistant_quota(team)
        if exhausted:
            return invoke(fallback_reason=quota_reason)
        try:
            result = invoke(fallback_reason=None)
        except Exception:
            refund_assistant_quota(team, slot)
            raise
        if (
            result.get("mode") != "live"
            or result.get("agentMeta", {}).get("attempts", 0) == 0
        ):
            refund_assistant_quota(team, slot)
        return result

    def meeting_titles(user):
        titles = {}
        for run in store.list_runs(user):
            mid = run.get("meetingId")
            if mid and mid not in titles:
                titles[mid] = (
                    run.get("meetingTitle")
                    or f"Встреча {run.get('meetingDate', '')}".strip()
                )
        for meeting in imports.list_meetings(store, user):
            mid = meeting.get("id")
            if mid and meeting.get("title"):
                titles[mid] = meeting["title"]
        return titles

    def flag(name):
        return os.environ.get(name, "").strip().lower() in ("1", "true", "yes")

    # Accounts and roles are opt-in (REPLICA_AUTH=1). REPLICA_LEGACY_SESSION=1
    # forces the anonymous sandbox even then: an instant rollback switch.
    legacy_session = not flag("REPLICA_AUTH") or flag("REPLICA_LEGACY_SESSION")
    secure_cookies = os.environ.get("REPLICA_SECURE_COOKIES", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )
    app = FastAPI(docs_url=None, redoc_url=None)
    app.state.auth = auth.Auth(
        store,
        legacy=legacy_session,
        # Cross-site (BroJS) cookies need SameSite=None, which browsers only accept with Secure.
        secure_cookie=secure_cookies or bool(cors_origins),
        samesite="none" if cors_origins else "strict",
        legacy_owner=owner,
    )
    app.add_middleware(JsonTrustedHost, allowed_hosts=allowed_hosts)

    def add_cors_headers(request, response):
        origin = request.headers.get("origin")
        if origin in cors_origins:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Credentials"] = "true"
            response.headers["Access-Control-Expose-Headers"] = "Retry-After, X-Request-Id"
            existing_vary = [
                item.strip()
                for item in response.headers.get("Vary", "").split(",")
                if item.strip()
            ]
            if "Origin" not in existing_vary:
                existing_vary.append("Origin")
            response.headers["Vary"] = ", ".join(existing_vary)
        return response

    def internal_error_payload(request, exc):
        request_id = getattr(request.state, "request_id", None) or uuid.uuid4().hex
        # Only the type and route: messages may carry SQL parameters or user text.
        log.error(
            "internal_error type=%s method=%s path=%s request_id=%s",
            type(exc).__name__,
            request.method,
            request.url.path,
            request_id,
        )
        return {
            "detail": "Внутренняя ошибка сервиса. Повторите позже.",
            "code": "internal",
            "requestId": request_id,
        }

    def internal_error(request, exc):
        payload = internal_error_payload(request, exc)
        request_id = payload["requestId"]
        response = JSONResponse(
            payload,
            status_code=500,
            headers={"Cache-Control": "no-store", "X-Request-Id": request_id},
        )
        return add_cors_headers(request, response)

    @app.middleware("http")
    async def local_pilot(request, call_next):
        origin = request.headers.get("origin")
        supplied = request.headers.get("x-request-id", "")
        request.state.request_id = (
            supplied if re.fullmatch(r"[A-Za-z0-9-]{8,64}", supplied) else uuid.uuid4().hex
        )

        if request.method == "OPTIONS" and request.url.path.startswith("/api/"):
            if origin not in cors_origins:
                return JSONResponse(
                    {"detail": "Недопустимый источник запроса.", "code": "bad_origin"},
                    status_code=403,
                )
            response = Response(status_code=204)
            response.headers.update(
                {
                    "Access-Control-Allow-Origin": origin,
                    "Access-Control-Allow-Credentials": "true",
                    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
                    "Access-Control-Allow-Headers": "Content-Type, X-Replica-Session, X-Request-Id",
                    "Access-Control-Max-Age": "600",
                    "Vary": "Origin",
                }
            )
            return response
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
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
                    return add_cors_headers(request, JSONResponse(
                        {"detail": "Недопустимый источник запроса.", "code": "bad_origin"},
                        status_code=403,
                    ))
            if (
                request.method != "DELETE"
                and request.url.path != "/api/transcriptions"
                and request.headers.get("content-type", "").split(";")[0].strip().lower()
                != "application/json"
            ):
                return add_cors_headers(request, JSONResponse(
                    {"detail": "Ожидается JSON.", "code": "unsupported_media_type"},
                    status_code=415,
                ))
        try:
            response = await call_next(request)
        except Exception as exc:  # noqa: BLE001 - last-resort JSON with CORS
            return internal_error(request, exc)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Request-Id"] = request.state.request_id
        return add_cors_headers(request, response)

    @app.exception_handler(FlowError)
    async def flow_error(request, exc):
        payload, headers = flow_error_payload(exc)
        return JSONResponse(payload, status_code=exc.status, headers=headers or None)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        return JSONResponse(
            {
                "detail": "Проверьте поля запроса, формат даты и часовой пояс.",
                "code": "validation",
                "fields": validation_fields(exc.errors()),
            },
            status_code=422,
        )

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request, exc):
        texts = {
            404: "Не найдено.",
            405: "Метод не поддерживается.",
        }
        return JSONResponse(
            {
                "detail": texts.get(exc.status_code, "Запрос не выполнен."),
                "code": STATUS_CODES.get(exc.status_code, "error"),
            },
            status_code=exc.status_code,
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(Exception)
    async def unhandled(request, exc):
        # Backstop for errors outside the middleware (it handles the rest).
        return internal_error(request, exc)

    app.include_router(auth.router)

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.get("/api/session")
    def session(request: Request, response: Response):
        if not legacy_session:
            # Team mode: no anonymous workspaces. Clients sign in via /api/auth/*.
            authenticated = any(
                app.state.auth.resolve(token) for token in auth.request_tokens(request)
            )
            return {"ok": True, "mode": "team", "authenticated": authenticated}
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
            secure=app.state.auth.secure_cookie,
            samesite=app.state.auth.samesite,
            path="/api",
            max_age=2592000,
        )
        return {"ok": True, "sessionToken": token}

    readers = Depends(current_member)
    writers = Depends(require_role(*WRITERS))
    contributors = Depends(require_role(*CONTRIBUTORS))

    def audio_owner(member: Member = writers):
        return member.owner

    app.include_router(transcription.build_router(store, audio_owner))

    def eligible_assignees(member: Member):
        if member.legacy:
            return None
        return [m for m in app.state.auth.members(member.team_id) if m["role"] in CONTRIBUTORS]

    @app.post("/api/meetings")
    def save_meeting(command: imports.MeetingImport, member: Member = writers):
        return imports.save_meeting(store, member.owner, command)

    @app.get("/api/meetings")
    def list_meetings(member: Member = readers):
        return {"meetings": imports.list_meetings(store, member.owner)}

    @app.get("/api/meetings/{meeting_id}")
    def get_meeting(meeting_id: str, sourceRevisionId: str | None = None, member: Member = readers):
        return imports.get_meeting(store, member.owner, meeting_id, sourceRevisionId)

    @app.patch("/api/meetings/{meeting_id}")
    def patch_meeting(meeting_id: str, patch: imports.MeetingMetadataPatch, member: Member = writers):
        return imports.update_meeting_metadata(store, member.owner, meeting_id, patch)

    @app.delete("/api/meetings/{meeting_id}")
    def delete_meeting(meeting_id: str, member: Member = writers):
        return imports.delete_meeting(store, member.owner, meeting_id)

    @app.get("/api/runs")
    def list_runs(member: Member = readers):
        runs = store.list_runs(member.owner)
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
                "actionCount": len([a for a in r.get("actions", []) if not a.get("dismissed")]),
                "publishedCount": len([a for a in r.get("actions", []) if a.get("taskId") and not a.get("dismissed")]),
                "questionCount": len(r.get("openQuestions", [])),
            }
            for r in runs
        ]
        return {"meetings": meetings}

    def guarded_build(team, mode, build):
        slot = check_live_quota(team) if mode == "live" else None
        try:
            return build()
        except Exception:
            # A failed build, rejected plan check, or transient error must not burn the team's hourly quota.
            refund_live_quota(team, slot)
            raise

    def prepare_run_start(user, command: Start, on_progress=None, team_member=None):
        if (command.meetingId is None) != (command.sourceRevisionId is None):
            raise FlowError(422, "Укажите встречу и редакцию.")
        if command.meetingId:
            body = command.model_dump()
            saved = imports.get_meeting(store, user, command.meetingId, command.sourceRevisionId)
        else:
            # Deployed clients can retry receipt keys created before source references existed.
            body = command.model_dump(exclude={"meetingId", "sourceRevisionId"})
            saved = None

        enforce_plan = bool(team_member and not team_member.legacy and command.mode == "live")

        def execute_start():
            reserved_run_id = None

            def run_builder():
                nonlocal reserved_run_id
                if enforce_plan:
                    reserved_run_id = app.state.auth.reserve_live_run(
                        team_member.team_id, uid()
                    )
                kwargs = {}
                if command.mode == "live":
                    kwargs["existing_tasks"] = [
                        t for t in store.list_items(user, "tasks") if t.get("status") != "done" and not t.get("archived")
                    ]
                if on_progress is not None:
                    kwargs["on_progress"] = on_progress
                return (
                    build_run(body, saved, **kwargs)
                    if saved is not None
                    else build_run(body, **kwargs)
                )

            try:
                return store.start(
                    user,
                    body,
                    lambda: guarded_build(user, command.mode, run_builder),
                )
            except Exception:
                if enforce_plan and reserved_run_id is not None:
                    app.state.auth.release_live_run(team_member.team_id, reserved_run_id)
                raise

        return execute_start

    @app.post("/api/runs")
    def start(command: Start, member: Member = writers):
        return prepare_run_start(member.owner, command, team_member=member)()

    @app.post("/api/runs/stream")
    async def start_stream(request: Request, command: Start, member: Member = writers):
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue = asyncio.Queue()
        closed = False

        def emit(kind, payload):
            if closed:
                return
            try:
                loop.call_soon_threadsafe(queue.put_nowait, (kind, payload))
            except RuntimeError:
                pass

        run_start = prepare_run_start(
            member.owner, command, on_progress=lambda event: emit("progress", dict(event)), team_member=member
        )

        def run_in_worker():
            try:
                run = run_start()
            except FlowError as exc:
                payload, _ = flow_error_payload(exc)
                payload["status"] = exc.status
                emit("error", payload)
            except Exception as exc:  # noqa: BLE001 - safe SSE error without user data
                payload = internal_error_payload(request, exc)
                payload["status"] = 500
                emit("error", payload)
            else:
                emit("complete", run)

        async def event_generator():
            nonlocal closed
            worker = loop.run_in_executor(None, run_in_worker)
            try:
                while True:
                    try:
                        kind, payload = await asyncio.wait_for(
                            queue.get(), timeout=SSE_HEARTBEAT_SECONDS
                        )
                    except (asyncio.TimeoutError, TimeoutError):
                        yield ": ping\n\n"
                        continue
                    yield sse_frame(kind, payload)
                    if kind in ("complete", "error"):
                        break
                await worker
            finally:
                closed = True

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-store",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/runs/{run_id}")
    def status(run_id: str, member: Member = readers):
        return store.get(member.owner, run_id)

    @app.post("/api/runs/{run_id}/answer")
    def answer(run_id: str, command: Answer, member: Member = writers):
        body = command.model_dump()
        # Older clients never send it; keep their receipt fingerprints stable.
        if body.get("assigneeUserId") is None or member.legacy:
            body.pop("assigneeUserId", None)
        else:
            if body["assignee"] is None or not any(
                m["id"] == body["assigneeUserId"] for m in eligible_assignees(member)
            ):
                raise FlowError(
                    422, "Выберите исполнителя из участников команды.",
                    code="validation", fields={"assigneeUserId": "Участник не найден в команде."},
                )
        return store.change(member.owner, run_id, body)

    @app.post("/api/runs/{run_id}/publish")
    def publish(run_id: str, command: Publish, member: Member = writers):
        return store.change(
            member.owner, run_id, command.model_dump(), publish=True,
            members=eligible_assignees(member),
        )

    @app.post("/api/runs/{run_id}/actions")
    def add_run_action(run_id: str, command: RunActionCreate, member: Member = writers):
        body = command.model_dump()
        members = eligible_assignees(member)
        if body.get("assigneeUserId") is None or member.legacy:
            body.pop("assigneeUserId", None)
        elif body["assignee"] is None or not any(
            m["id"] == body["assigneeUserId"] for m in members
        ):
            raise FlowError(
                422, "Выберите исполнителя из участников команды.",
                code="validation", fields={"assigneeUserId": "Участник не найден в команде."},
            )
        return store.add_action(member.owner, run_id, body, members=members)

    @app.post("/api/runs/{run_id}/actions/{action_id}/dismiss")
    def dismiss_run_action(run_id: str, action_id: str, command: RunActionDismiss, member: Member = writers):
        return store.dismiss_action(member.owner, run_id, action_id, command.model_dump())

    @app.post("/api/runs/{run_id}/decisions")
    def add_run_decision(run_id: str, command: RunNoteCreate, member: Member = writers):
        return store.add_decision(member.owner, run_id, command.model_dump())

    @app.patch("/api/runs/{run_id}/decisions/{decision_id}")
    def update_run_decision(run_id: str, decision_id: str, command: RunNoteUpdate, member: Member = writers):
        return store.update_decision(member.owner, run_id, decision_id, command.model_dump())

    @app.delete("/api/runs/{run_id}/decisions/{decision_id}")
    def delete_run_decision(
        run_id: str,
        decision_id: str,
        expectedRevision: int,
        requestId: str,
        member: Member = writers,
    ):
        if expectedRevision < 0 or not requestId.strip():
            raise FlowError(422, "Укажите ревизию и идентификатор запроса.")
        return store.delete_decision(
            member.owner,
            run_id,
            decision_id,
            {"expectedRevision": expectedRevision, "requestId": requestId.strip()},
        )

    @app.post("/api/runs/{run_id}/questions")
    def add_run_question(run_id: str, command: RunNoteCreate, member: Member = writers):
        return store.add_run_question(member.owner, run_id, command.model_dump())

    @app.patch("/api/runs/{run_id}/questions/{question_id}")
    def update_run_question(run_id: str, question_id: str, command: RunNoteUpdate, member: Member = writers):
        return store.update_run_question(member.owner, run_id, question_id, command.model_dump())

    @app.delete("/api/runs/{run_id}/questions/{question_id}")
    def delete_run_question(
        run_id: str,
        question_id: str,
        expectedRevision: int,
        requestId: str,
        member: Member = writers,
    ):
        if expectedRevision < 0 or not requestId.strip():
            raise FlowError(422, "Укажите ревизию и идентификатор запроса.")
        return store.delete_run_question(
            member.owner,
            run_id,
            question_id,
            {"expectedRevision": expectedRevision, "requestId": requestId.strip()},
        )

    @app.get("/api/sources/search")
    def search_sources(q: str = "", limit: int = 40, member: Member = readers):
        bounded = max(1, min(limit, 100))
        return {
            "query": q.strip(),
            "results": store.search_sources(member.owner, q, limit=bounded),
        }

    @app.get("/api/sources/{meeting_id}")
    def meeting_source(meeting_id: str, member: Member = readers):
        return store.get_source(member.owner, meeting_id)

    @app.get("/api/sources/{meeting_id}/segments/{segment_id}")
    def segment_source(meeting_id: str, segment_id: str, member: Member = readers):
        return store.get_source(member.owner, meeting_id, segment_id)

    @app.get("/api/tasks")
    def tasks(member: Member = readers):
        return {"tasks": store.list_items(member.owner, "tasks")}

    @app.post("/api/tasks")
    def create_task(command: TaskCreate, member: Member = contributors):
        body = command.model_dump(exclude_none=True)
        if member.legacy:
            body.pop("assigneeUserId", None)
            return store.create_task(member.owner, body)
        return store.create_task(
            member.owner, body, member=member, members=eligible_assignees(member)
        )

    @app.get("/api/tasks/{task_id}")
    def get_task(task_id: str, member: Member = readers):
        return store.get_task(member.owner, task_id)

    @app.post("/api/tasks/{task_id}")
    def update_task(task_id: str, command: TaskUpdate, member: Member = contributors):
        patch_data = command.patch.model_dump(exclude_unset=True)
        if patch_data.get("assigneeUserId") is None:
            patch_data.pop("assigneeUserId", None)
        body = {
            "requestId": command.requestId,
            "expectedRevision": command.expectedRevision,
            "actor": command.actor,
            "patch": patch_data,
        }
        if member.legacy:
            return store.update_task(member.owner, task_id, body)
        return store.update_task(
            member.owner, task_id, body, member=member, members=eligible_assignees(member)
        )

    @app.get("/api/questions")
    def questions(member: Member = readers):
        return {"questions": store.list_items(member.owner, "questions")}

    @app.post("/api/questions")
    def create_question(command: QuestionCreate, member: Member = contributors):
        return store.create_question(member.owner, command.model_dump(exclude_none=True))

    @app.post("/api/questions/{question_id}")
    def update_question(question_id: str, command: QuestionUpdate, member: Member = contributors):
        payload = command.model_dump(exclude_unset=True)
        return store.update_question(
            member.owner, question_id, payload, actor_name=getattr(member, "name", None)
        )

    @app.get("/api/followup/digest/latest")
    def latest_followup_digest(
        meetingId: str | None = None,
        asOfDate: str | None = None,
        member: Member = readers,
    ):
        scope = (meetingId or "").strip() or "all"
        expected_date = None
        if asOfDate is not None and asOfDate.strip():
            try:
                expected_date = iso_date(asOfDate.strip())
            except ValueError as exc:
                raise FlowError(
                    422,
                    "Проверьте поля запроса, формат даты и часовой пояс.",
                    code="validation",
                    fields={"asOfDate": str(exc)},
                ) from None
        digest = store.get_latest_digest(member.owner, scope)
        if expected_date is not None:
            if not digest or digest.get("asOfDate") != expected_date:
                raise FlowError(
                    404, "Сводка на указанную дату не найдена.", code="not_found"
                )
        return {"digest": digest}

    @app.post("/api/followup/digest")
    def followup_digest(command: DigestRequest, member: Member = readers):
        if member.role == "viewer" and command.mode == "live":
            raise FlowError(
                403, "Недостаточно прав для запуска ИИ-сводки.", code="forbidden"
            )
        tasks_list = [t for t in store.list_items(member.owner, "tasks") if not t.get("archived")]
        questions_list = store.list_items(member.owner, "questions")
        titles = meeting_titles(member.owner)
        digest = run_with_assistant_quota(
            member.owner,
            command.mode,
            "Превышен часовой лимит ИИ-помощника — сводка собрана по данным команды.",
            lambda fallback_reason: assistants.generate_digest(
                tasks_list,
                questions_list,
                titles,
                meeting_id=command.meetingId,
                as_of_date=command.asOfDate,
                mode=command.mode,
                fallback_reason=fallback_reason,
            ),
        )
        if member.role == "viewer":
            return digest
        scope = command.meetingId or "all"
        return store.save_digest(member.owner, scope, digest)

    @app.get("/api/agendas")
    def list_agendas(member: Member = readers):
        return {"agendas": store.list_items(member.owner, "agendas")}

    @app.post("/api/agendas/suggest")
    def suggest_agenda_endpoint(command: AgendaSuggestRequest, member: Member = writers):
        tasks_list = [t for t in store.list_items(member.owner, "tasks") if not t.get("archived")]
        questions_list = store.list_items(member.owner, "questions")
        titles = meeting_titles(member.owner)
        exclude_refs = [ref.model_dump() for ref in command.excludeRefs]
        return run_with_assistant_quota(
            member.owner,
            command.mode,
            "Превышен часовой лимит ИИ-помощника — черновик повестки собран по приоритетам команды.",
            lambda fallback_reason: assistants.suggest_agenda(
                tasks_list,
                questions_list,
                titles,
                budget_minutes=command.budgetMinutes,
                meeting_date=command.date,
                title=command.title,
                mode=command.mode,
                exclude_refs=exclude_refs,
                fallback_reason=fallback_reason,
            ),
        )

    @app.get("/api/agendas/{agenda_id}")
    def get_agenda(agenda_id: str, member: Member = readers):
        return store.get_agenda(member.owner, agenda_id)

    @app.post("/api/agendas")
    def save_agenda(command: AgendaSave, member: Member = writers):
        return store.save_agenda(member.owner, command.model_dump(exclude_none=True))

    @app.patch("/api/agendas/{agenda_id}")
    def patch_agenda(agenda_id: str, command: AgendaPatch, member: Member = writers):
        return store.patch_agenda(member.owner, agenda_id, command.archived)

    @app.delete("/api/agendas/{agenda_id}")
    def delete_agenda(agenda_id: str, member: Member = writers):
        return store.delete_agenda(member.owner, agenda_id)

    @app.post("/api/demo/seed")
    def seed_demo(member: Member = writers):
        return store.seed_demo(member.owner, eligible_assignees(member))

    return app
