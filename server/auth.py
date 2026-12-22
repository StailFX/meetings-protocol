"""Email/password accounts, teams and roles for the protocol API.

Passwords use ``hashlib.scrypt``; session and invite tokens are random
``secrets.token_hex(32)`` values stored only as SHA-256 digests. Team data keeps
living in the domain tables' ``owner`` column: a team's id *is* that owner key,
so legacy owners (``team:default`` and anonymous session hashes) become teams
without rewriting any domain row.
"""

import hashlib
import hmac
import os
import re
import secrets
import time
import unicodedata
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator

from .store import FlowError, uid

AUTH_COOKIE = "replica_session"
LEGACY_COOKIE = "replica_f2_session"
TOKEN_RE = re.compile(r"[0-9a-fA-F]{64}")
SESSION_TTL = 30 * 24 * 3600
INVITE_TTL = 7 * 24 * 3600
RESET_TTL = 60 * 60
LOGIN_WINDOW = 15 * 60
LOGIN_LIMIT = 5
MIN_PASSWORD = 10
SCRYPT = {"n": 2**14, "r": 8, "p": 1}
ROLES = ("owner", "lead", "member", "viewer")
WRITERS = ("owner", "lead")
CONTRIBUTORS = ("owner", "lead", "member")
PERMISSIONS = {
    "owner": ["read", "protocol:write", "task:own", "task:any", "question:answer", "team:manage"],
    "lead": ["read", "protocol:write", "task:own", "task:any", "question:answer"],
    "member": ["read", "task:own", "question:answer"],
    "viewer": ["read"],
}
BAD_CREDENTIALS = "Неверный email или пароль."

SCHEMA = [
    """CREATE TABLE IF NOT EXISTS users(
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
        name TEXT NOT NULL, created_at DOUBLE PRECISION NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS teams(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at DOUBLE PRECISION NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS memberships(
        team_id TEXT NOT NULL REFERENCES teams(id), user_id TEXT NOT NULL REFERENCES users(id),
        role TEXT NOT NULL CHECK (role IN ('owner','lead','member','viewer')),
        created_at DOUBLE PRECISION NOT NULL, PRIMARY KEY (team_id, user_id))""",
    "CREATE INDEX IF NOT EXISTS memberships_user ON memberships(user_id)",
    """CREATE TABLE IF NOT EXISTS invites(
        token_hash TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id),
        role TEXT NOT NULL CHECK (role IN ('owner','lead','member','viewer')),
        email TEXT, expires_at DOUBLE PRECISION NOT NULL, used_at DOUBLE PRECISION,
        created_by TEXT NOT NULL, created_at DOUBLE PRECISION NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS invites_team ON invites(team_id)",
    """CREATE TABLE IF NOT EXISTS password_resets(
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users(id),
        team_id TEXT NOT NULL REFERENCES teams(id),
        created_by TEXT NOT NULL, expires_at DOUBLE PRECISION NOT NULL,
        used_at DOUBLE PRECISION, created_at DOUBLE PRECISION NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id)",
    """CREATE TABLE IF NOT EXISTS auth_sessions(
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
        team_id TEXT NOT NULL REFERENCES teams(id), expires_at DOUBLE PRECISION NOT NULL,
        created_at DOUBLE PRECISION NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id, team_id)",
    """CREATE TABLE IF NOT EXISTS login_failures(
        key TEXT NOT NULL, at DOUBLE PRECISION NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS login_failures_key ON login_failures(key, at)",
    """CREATE TABLE IF NOT EXISTS ai_usage(
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, month TEXT NOT NULL,
        kind TEXT NOT NULL, created_at DOUBLE PRECISION NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS ai_usage_owner_month ON ai_usage(owner, month, kind)",
    """CREATE TABLE IF NOT EXISTS saved_digests(
        owner TEXT NOT NULL, scope TEXT NOT NULL, data TEXT NOT NULL,
        updated_at DOUBLE PRECISION NOT NULL, PRIMARY KEY (owner, scope))""",
]
PLAN_LIMITS = {"free": 3, "team": 30}
LEGACY_TABLES = ("runs", "tasks", "questions", "agendas", "publications", "imported_revisions")


def _ensure_column(db, table, column, definition):
    if hasattr(db, "executescript"):
        cols = {row[1] for row in db.execute(f"PRAGMA table_info({table})").fetchall()}
        if column not in cols:
            db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    else:
        db.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column} {definition}")


def setup_schema(store, db):
    """Idempotent expand-only schema plus legacy owner -> team backfill."""
    for statement in SCHEMA:
        db.execute(statement)
    _ensure_column(db, "invites", "id", "TEXT")
    _ensure_column(db, "invites", "revoked_at", "DOUBLE PRECISION")
    _ensure_column(db, "teams", "plan", "TEXT NOT NULL DEFAULT 'team'")
    db.execute("UPDATE invites SET id=substr(token_hash, 1, 16) WHERE id IS NULL")
    db.execute("CREATE INDEX IF NOT EXISTS invites_id ON invites(team_id, id)")
    migrate_legacy_owners(store, db)


def migrate_legacy_owners(store, db):
    owners = set()
    for table in LEGACY_TABLES:
        owners.update(row[0] for row in db.execute(f"SELECT DISTINCT owner FROM {table}"))
    now = time.time()
    for owner in sorted(owners):
        name = "Общая команда" if owner == "team:default" else f"Сессия {owner[:8]}"
        store.execute(
            db,
            "INSERT INTO teams(id,name,created_at) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",
            (owner, name, now),
        )


def digest(token):
    return hashlib.sha256(token.lower().encode()).hexdigest()


def hash_password(password):
    salt = secrets.token_bytes(16)
    key = hashlib.scrypt(password.encode(), salt=salt, dklen=64, **SCRYPT)
    return f"scrypt${SCRYPT['n']}${SCRYPT['r']}${SCRYPT['p']}${salt.hex()}${key.hex()}"


def verify_password(password, stored):
    try:
        scheme, n, r, p, salt, key = stored.split("$")
        if scheme != "scrypt":
            return False
        actual = hashlib.scrypt(
            password.encode(), salt=bytes.fromhex(salt), n=int(n), r=int(r), p=int(p),
            dklen=len(key) // 2,
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual.hex(), key)


_DUMMY_HASH = None


def dummy_hash():
    # Unknown emails still pay one scrypt so timing does not reveal accounts.
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password(secrets.token_hex(16))
    return _DUMMY_HASH


def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat().replace("+00:00", "Z")


Email = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=254)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
Password = Annotated[str, StringConstraints(max_length=256)]
Role = Literal["owner", "lead", "member", "viewer"]


def normalize_email(value):
    value = value.lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
        raise ValueError("Укажите email.")
    return value


class EmailBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Email
    password: Password

    @field_validator("email")
    @classmethod
    def check_email(cls, value):
        return normalize_email(value)


class Register(EmailBody):
    name: Name
    teamName: Name


class Login(EmailBody):
    teamId: Name | None = None


class Accept(EmailBody):
    name: Name | None = None


class InviteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Role
    email: Email | None = None

    @field_validator("email")
    @classmethod
    def check_email(cls, value):
        return normalize_email(value) if value is not None else None


class RoleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Role


class SwitchTeam(BaseModel):
    model_config = ConfigDict(extra="forbid")
    teamId: Name


class TeamCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name


class TeamRename(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name


class TeamPlanUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan: Literal["free", "team"]


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name


class PasswordChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    currentPassword: Password
    newPassword: Password


class PasswordResetConfirm(EmailBody):
    pass


@dataclass(frozen=True)
class Member:
    team_id: str
    role: str
    user_id: str | None = None
    email: str | None = None
    name: str | None = None
    team_name: str | None = None
    legacy: bool = False

    @property
    def owner(self):
        return self.team_id


class Auth:
    def __init__(self, store, legacy, secure_cookie, samesite, legacy_owner):
        self.store = store
        self.legacy = legacy
        self.secure_cookie = secure_cookie
        self.samesite = samesite
        self.legacy_owner = legacy_owner
        self.invite_base = os.environ.get("REPLICA_INVITE_BASE_URL", "").strip()
        self.claim_team = os.environ.get("REPLICA_CLAIM_TEAM", "").strip()
        self.trust_proxy = os.environ.get("REPLICA_TRUST_PROXY", "").strip().lower() in (
            "1", "true", "yes",
        )

    # ---- reads -------------------------------------------------------
    def read(self, sql, params=()):
        with closing(self.store.connect()) as db:
            return self.store.execute(db, sql, params).fetchall()

    def resolve(self, token):
        rows = self.read(
            "SELECT u.id,u.email,u.name,t.id,t.name,m.role FROM auth_sessions s "
            "JOIN users u ON u.id=s.user_id JOIN teams t ON t.id=s.team_id "
            "JOIN memberships m ON m.team_id=s.team_id AND m.user_id=s.user_id "
            "WHERE s.token_hash=? AND s.expires_at>?",
            (digest(token), time.time()),
        )
        if not rows:
            return None
        user_id, email, name, team_id, team_name, role = rows[0]
        return Member(team_id, role, user_id, email, name, team_name)

    def members(self, team_id):
        with closing(self.store.connect()) as db:
            rows = self.store.execute(
                db,
                "SELECT u.id,u.name,u.email,m.role,m.created_at FROM memberships m "
                "JOIN users u ON u.id=m.user_id WHERE m.team_id=? ORDER BY m.created_at, u.id",
                (team_id,),
            ).fetchall()
            items = [
                {"id": r[0], "name": r[1], "email": r[2], "role": r[3], "joinedAt": iso(r[4])}
                for r in rows
            ]
            counts = self.store.open_task_counts(db, team_id, items)
        for item in items:
            item["openTaskCount"] = counts.get(item["id"], 0)
        return items

    def user_teams(self, user_id):
        rows = self.read(
            "SELECT t.id,t.name,m.role FROM memberships m JOIN teams t ON t.id=m.team_id "
            "WHERE m.user_id=? ORDER BY m.created_at, t.id",
            (user_id,),
        )
        return [{"id": r[0], "name": r[1], "role": r[2]} for r in rows]

    def invites(self, team_id):
        now = time.time()
        rows = self.read(
            "SELECT i.id,i.role,i.email,i.expires_at,i.used_at,i.revoked_at,i.created_at,u.name "
            "FROM invites i LEFT JOIN users u ON u.id=i.created_by "
            "WHERE i.team_id=? ORDER BY i.created_at DESC, i.id DESC",
            (team_id,),
        )
        items = []
        for inv_id, role, email, expires_at, used_at, revoked_at, created_at, creator_name in rows:
            if used_at is not None:
                status = "used"
            elif revoked_at is not None:
                status = "revoked"
            elif expires_at <= now:
                status = "expired"
            else:
                status = "active"
            items.append(
                {
                    "id": inv_id,
                    "role": role,
                    "email": email,
                    "status": status,
                    "createdAt": iso(created_at),
                    "expiresAt": iso(expires_at),
                    "usedAt": iso(used_at) if used_at is not None else None,
                    "revokedAt": iso(revoked_at) if revoked_at is not None else None,
                    "createdByName": creator_name,
                }
            )
        return items

    def invite_url(self, token):
        return f"{self.invite_base.rstrip('/')}/{token}" if self.invite_base else f"/invite/{token}"

    def reset_url(self, token):
        if self.invite_base:
            base = re.sub(r"/invite/?$", "", self.invite_base.rstrip("/"))
            return f"{base}/reset-password/{token}"
        return f"/reset-password/{token}"

    def revoke_request_sessions(self, db, request):
        for token in request_tokens(request):
            self.store.execute(db, "DELETE FROM auth_sessions WHERE token_hash=?", (digest(token),))

    def client_ip(self, request):
        if self.trust_proxy and request.headers.get("x-real-ip"):
            return request.headers["x-real-ip"].strip()
        return request.client.host if request.client else ""

    # ---- rate limit --------------------------------------------------
    def claim_attempt(self, email, ip):
        """Count an attempt before checking the password; success clears it."""
        key = hashlib.sha256(f"{email}|{ip}".encode()).hexdigest()
        now = time.time()
        with self.store.transaction("auth:login:" + key) as db:
            self.store.execute(db, "DELETE FROM login_failures WHERE at<=?", (now - LOGIN_WINDOW,))
            count = self.store.execute(
                db, "SELECT COUNT(*) FROM login_failures WHERE key=? AND at>?",
                (key, now - LOGIN_WINDOW),
            ).fetchone()[0]
            if count >= LOGIN_LIMIT:
                raise FlowError(
                    429, "Слишком много попыток входа. Повторите через 15 минут.",
                    code="rate_limited", headers={"Retry-After": str(LOGIN_WINDOW)},
                )
            self.store.execute(db, "INSERT INTO login_failures(key,at) VALUES(?,?)", (key, now))
        return key

    def clear_attempts(self, key):
        with self.store.transaction("auth:login:" + key) as db:
            self.store.execute(db, "DELETE FROM login_failures WHERE key=?", (key,))

    def check_credentials(self, request, email, password):
        """Returns the user row or raises the same 401 for any mismatch."""
        key = self.claim_attempt(email, self.client_ip(request))
        rows = self.read("SELECT id,email,name,password_hash FROM users WHERE email=?", (email,))
        if not rows:
            verify_password(password, dummy_hash())
            raise FlowError(401, BAD_CREDENTIALS, code="bad_credentials")
        if not verify_password(password, rows[0][3]):
            raise FlowError(401, BAD_CREDENTIALS, code="bad_credentials")
        self.clear_attempts(key)
        return rows[0]

    # ---- sessions ----------------------------------------------------
    def open_session(self, db, user_id, team_id):
        token = secrets.token_hex(32)
        now = time.time()
        self.store.execute(db, "DELETE FROM auth_sessions WHERE expires_at<=?", (now,))
        self.store.execute(
            db,
            "INSERT INTO auth_sessions(token_hash,user_id,team_id,expires_at,created_at) "
            "VALUES(?,?,?,?,?)",
            (digest(token), user_id, team_id, now + SESSION_TTL, now),
        )
        return token

    def set_cookie(self, response, token):
        response.set_cookie(
            AUTH_COOKIE, token, httponly=True, secure=self.secure_cookie,
            samesite=self.samesite, path="/api", max_age=SESSION_TTL,
        )

    def current_month(self):
        return datetime.now(timezone.utc).strftime("%Y-%m")

    def team_billing(self, team_id):
        rows = self.read("SELECT plan FROM teams WHERE id=?", (team_id,))
        plan = rows[0][0] if rows and rows[0][0] in PLAN_LIMITS else "team"
        month = self.current_month()
        count_rows = self.read(
            "SELECT COUNT(*) FROM ai_usage WHERE owner=? AND month=? AND kind='live_run'",
            (team_id, month),
        )
        used = int(count_rows[0][0]) if count_rows else 0
        return {
            "plan": plan,
            "monthlyRunsUsed": used,
            "monthlyRunsLimit": PLAN_LIMITS[plan],
        }

    def check_plan_limit(self, team_id):
        billing = self.team_billing(team_id)
        if billing["monthlyRunsUsed"] >= billing["monthlyRunsLimit"]:
            raise FlowError(
                402,
                "Месячный лимит авторазборов исчерпан. Переключите тариф в разделе «Команда» или используйте разбор по репликам.",
                code="plan_limit_exceeded",
            )

    def reserve_live_run(self, owner, run_id, month=None):
        """Atomically check the team's plan and reserve one monthly live run for run_id (idempotent)."""
        now = time.time()
        month = month or self.current_month()
        raw_id = str(run_id)
        scoped_id = raw_id if raw_id.startswith(f"{owner}:") else f"{owner}:{raw_id}"
        with self.store.transaction("auth:usage:" + owner) as db:
            existing = self.store.execute(
                db,
                "SELECT id FROM ai_usage WHERE owner=? AND kind='live_run' AND id IN (?,?)",
                (owner, raw_id, scoped_id),
            ).fetchone()
            if existing:
                return existing[0]
            plan_row = self.store.execute(
                db, "SELECT plan FROM teams WHERE id=?", (owner,)
            ).fetchone()
            plan = plan_row[0] if plan_row and plan_row[0] in PLAN_LIMITS else "team"
            count_row = self.store.execute(
                db,
                "SELECT COUNT(*) FROM ai_usage WHERE owner=? AND month=? AND kind='live_run'",
                (owner, month),
            ).fetchone()
            if int(count_row[0] if count_row else 0) >= PLAN_LIMITS[plan]:
                raise FlowError(
                    402,
                    "Месячный лимит авторазборов исчерпан. Переключите тариф в разделе «Команда» или используйте разбор по репликам.",
                    code="plan_limit_exceeded",
                )
            self.store.execute(
                db,
                "INSERT INTO ai_usage(id,owner,month,kind,created_at) VALUES(?,?,?,?,?)",
                (scoped_id, owner, month, "live_run", now),
            )
        return scoped_id

    def release_live_run(self, owner, run_id):
        """Release a reservation when run creation fails before commit."""
        if not run_id:
            return
        raw_id = str(run_id)
        scoped_id = raw_id if raw_id.startswith(f"{owner}:") else f"{owner}:{raw_id}"
        with self.store.transaction("auth:usage:" + owner) as db:
            self.store.execute(
                db,
                "DELETE FROM ai_usage WHERE owner=? AND kind='live_run' AND id IN (?,?)",
                (owner, raw_id, scoped_id),
            )

    def claim_live_run(self, team_id):
        """Atomically check the team's plan and reserve one monthly live run."""
        return self.reserve_live_run(team_id, uid())

    def refund_live_run(self, team_id, usage_id):
        """Release a reservation when building the run fails before completion."""
        self.release_live_run(team_id, usage_id)

    def record_live_run(self, team_id, run_id=None):
        """Backward-compatible alias for callers outside the request flow."""
        return self.reserve_live_run(team_id, run_id or uid())

    def session_payload(self, member, token=None):
        teams = self.user_teams(member.user_id) if (not member.legacy and member.user_id) else None
        billing = self.team_billing(member.team_id) if not member.legacy else None
        payload = me_payload(member, teams=teams, billing=billing)
        if token is not None:
            payload["sessionToken"] = token
        return payload


def request_tokens(request):
    tokens = []
    for value in (request.cookies.get(AUTH_COOKIE, ""), request.headers.get("x-replica-session", "")):
        if TOKEN_RE.fullmatch(value) and value.lower() not in tokens:
            tokens.append(value.lower())
    return tokens


def current_member(request: Request) -> Member:
    auth: Auth = request.app.state.auth
    if auth.legacy:
        return Member(auth.legacy_owner(request), "owner", legacy=True)
    for token in request_tokens(request):
        member = auth.resolve(token)
        if member:
            return member
    raise FlowError(401, "Войдите в Реплику.", code="unauthenticated")


def require_role(*roles):
    def dependency(member: Member = Depends(current_member)) -> Member:
        if member.role not in roles:
            raise FlowError(403, "Недостаточно прав для этого действия.", code="forbidden")
        return member

    return dependency


def team_auth(request: Request) -> Auth:
    auth: Auth = request.app.state.auth
    if auth.legacy:
        raise FlowError(404, "Вход отключён в режиме песочницы.", code="auth_disabled")
    return auth


def me_payload(member, teams=None, billing=None):
    if member.legacy:
        return {
            "mode": "legacy",
            "user": None,
            "team": {"id": member.team_id, "name": "Песочница"},
            "role": member.role,
            "permissions": PERMISSIONS[member.role],
        }
    team_info = {"id": member.team_id, "name": member.team_name}
    if billing:
        team_info.update(billing)
    payload = {
        "mode": "team",
        "user": {"id": member.user_id, "email": member.email, "name": member.name},
        "team": team_info,
        "role": member.role,
        "permissions": PERMISSIONS[member.role],
    }
    if teams is not None:
        payload["teams"] = teams
    return payload


def password_missing_rules(password: str) -> list[str]:
    missing: list[str] = []
    if len(password) < MIN_PASSWORD:
        missing.append(f"не короче {MIN_PASSWORD} символов")
    if not any(ch.isupper() for ch in password):
        missing.append("заглавную букву")
    if not any(ch.islower() for ch in password):
        missing.append("строчную букву")
    if not any(ch.isdecimal() for ch in password):
        missing.append("цифру")
    if not any(unicodedata.category(ch)[0] in ("P", "S") for ch in password):
        missing.append("спецсимвол")
    return missing


def check_password(password: str):
    missing = password_missing_rules(password)
    if missing:
        length = len(password) < MIN_PASSWORD
        detail = f"Пароль должен быть не короче {MIN_PASSWORD} символов." if length else ""
        required = missing[1:] if length else missing
        if required:
            detail += (" " if length else "") + "Добавьте " + ", ".join(required) + "."
        raise FlowError(
            422,
            detail,
            code="weak_password",
            fields={"password": detail},
        )


router = APIRouter()


@router.post("/api/auth/register")
def register(body: Register, response: Response, auth: Auth = Depends(team_auth)):
    check_password(body.password)
    password_hash = hash_password(body.password)
    now = time.time()
    with auth.store.transaction("auth:accounts") as db:
        ex = auth.store.execute
        if ex(db, "SELECT 1 FROM users WHERE email=?", (body.email,)).fetchone():
            raise FlowError(409, "Этот email уже зарегистрирован. Войдите.", code="email_taken")
        team_id = None
        if auth.claim_team:
            free = ex(
                db,
                "SELECT t.id FROM teams t WHERE t.id=? AND NOT EXISTS "
                "(SELECT 1 FROM memberships m WHERE m.team_id=t.id)",
                (auth.claim_team,),
            ).fetchone()
            if free:
                team_id = free[0]
                ex(db, "UPDATE teams SET name=? WHERE id=?", (body.teamName, team_id))
        if team_id is None:
            team_id = "team:" + uid()
            ex(db, "INSERT INTO teams(id,name,created_at) VALUES(?,?,?)", (team_id, body.teamName, now))
        user_id = uid()
        ex(
            db,
            "INSERT INTO users(id,email,password_hash,name,created_at) VALUES(?,?,?,?,?)",
            (user_id, body.email, password_hash, body.name, now),
        )
        ex(
            db,
            "INSERT INTO memberships(team_id,user_id,role,created_at) VALUES(?,?,?,?)",
            (team_id, user_id, "owner", now),
        )
        token = auth.open_session(db, user_id, team_id)
    auth.set_cookie(response, token)
    member = Member(team_id, "owner", user_id, body.email, body.name, body.teamName)
    return auth.session_payload(member, token)


@router.post("/api/auth/login")
def login(body: Login, request: Request, response: Response, auth: Auth = Depends(team_auth)):
    user_id, email, name, _ = auth.check_credentials(request, body.email, body.password)
    rows = auth.read(
        "SELECT t.id,t.name,m.role FROM memberships m JOIN teams t ON t.id=m.team_id "
        "WHERE m.user_id=? ORDER BY m.created_at, t.id",
        (user_id,),
    )
    if body.teamId is not None:
        rows = [r for r in rows if r[0] == body.teamId]
    if not rows:
        raise FlowError(403, "Вы не состоите в этой команде.", code="no_team")
    team_id, team_name, role = rows[0]
    with auth.store.transaction("auth:session:" + user_id) as db:
        token = auth.open_session(db, user_id, team_id)
    auth.set_cookie(response, token)
    return auth.session_payload(Member(team_id, role, user_id, email, name, team_name), token)


@router.post("/api/auth/logout")
def logout(request: Request, response: Response, auth: Auth = Depends(team_auth)):
    tokens = request_tokens(request)
    if tokens:
        with auth.store.transaction("auth:logout") as db:
            for token in tokens:
                auth.store.execute(db, "DELETE FROM auth_sessions WHERE token_hash=?", (digest(token),))
    response.delete_cookie(
        AUTH_COOKIE, path="/api", httponly=True, secure=auth.secure_cookie, samesite=auth.samesite
    )
    response.delete_cookie(
        LEGACY_COOKIE, path="/api", httponly=True, secure=auth.secure_cookie, samesite=auth.samesite
    )
    return {"ok": True}


@router.get("/api/auth/me")
def me(request: Request, member: Member = Depends(current_member)):
    auth: Auth = request.app.state.auth
    return auth.session_payload(member)


@router.get("/api/auth/teams")
def list_user_teams(
    member: Member = Depends(current_member),
    auth: Auth = Depends(team_auth),
):
    return {"teams": auth.user_teams(member.user_id), "activeTeamId": member.team_id}


@router.post("/api/auth/switch-team")
def switch_team(
    body: SwitchTeam,
    request: Request,
    response: Response,
    member: Member = Depends(current_member),
    auth: Auth = Depends(team_auth),
):
    rows = auth.read(
        "SELECT t.id,t.name,m.role FROM memberships m JOIN teams t ON t.id=m.team_id "
        "WHERE m.user_id=? AND m.team_id=?",
        (member.user_id, body.teamId),
    )
    if not rows:
        raise FlowError(403, "Вы не состоите в этой команде.", code="no_team")
    team_id, team_name, role = rows[0]
    with auth.store.transaction("auth:session:" + member.user_id) as db:
        auth.revoke_request_sessions(db, request)
        token = auth.open_session(db, member.user_id, team_id)
    auth.set_cookie(response, token)
    next_member = Member(team_id, role, member.user_id, member.email, member.name, team_name)
    return auth.session_payload(next_member, token)


@router.post("/api/teams")
def create_team(
    body: TeamCreate,
    request: Request,
    response: Response,
    member: Member = Depends(current_member),
    auth: Auth = Depends(team_auth),
):
    now = time.time()
    team_id = "team:" + uid()
    with auth.store.transaction("auth:accounts") as db:
        ex = auth.store.execute
        ex(db, "INSERT INTO teams(id,name,created_at) VALUES(?,?,?)", (team_id, body.name, now))
        ex(
            db,
            "INSERT INTO memberships(team_id,user_id,role,created_at) VALUES(?,?,?,?)",
            (team_id, member.user_id, "owner", now),
        )
        auth.revoke_request_sessions(db, request)
        token = auth.open_session(db, member.user_id, team_id)
    auth.set_cookie(response, token)
    next_member = Member(team_id, "owner", member.user_id, member.email, member.name, body.name)
    return auth.session_payload(next_member, token)


@router.patch("/api/team")
def rename_team(
    body: TeamRename,
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        auth.store.execute(db, "UPDATE teams SET name=? WHERE id=?", (body.name, member.team_id))
    updated = Member(member.team_id, member.role, member.user_id, member.email, member.name, body.name)
    return auth.session_payload(updated)


@router.patch("/api/auth/profile")
def update_profile(
    body: ProfileUpdate,
    member: Member = Depends(current_member),
    auth: Auth = Depends(team_auth),
):
    team_ids = [t["id"] for t in auth.user_teams(member.user_id)]
    with auth.store.transaction("auth:profile:" + member.user_id) as db:
        auth.store.execute(db, "UPDATE users SET name=? WHERE id=?", (body.name, member.user_id))
        synced_tasks = auth.store.sync_user_name(db, member.user_id, body.name, team_ids)
    updated = Member(member.team_id, member.role, member.user_id, member.email, body.name, member.team_name)
    payload = auth.session_payload(updated)
    payload["syncedTasks"] = synced_tasks
    return payload


@router.post("/api/auth/password")
def change_password(
    body: PasswordChange,
    request: Request,
    response: Response,
    member: Member = Depends(current_member),
    auth: Auth = Depends(team_auth),
):
    attempt_key = auth.claim_attempt(f"password:{member.user_id}", auth.client_ip(request))
    rows = auth.read("SELECT password_hash FROM users WHERE id=?", (member.user_id,))
    if not rows or not verify_password(body.currentPassword, rows[0][0]):
        raise FlowError(401, "Неверный текущий пароль.", code="bad_credentials")
    auth.clear_attempts(attempt_key)
    check_password(body.newPassword)
    password_hash = hash_password(body.newPassword)
    with auth.store.transaction("auth:session:" + member.user_id) as db:
        ex = auth.store.execute
        ex(db, "UPDATE password_resets SET used_at=? WHERE user_id=? AND used_at IS NULL",
           (time.time(), member.user_id))
        ex(db, "UPDATE users SET password_hash=? WHERE id=?", (password_hash, member.user_id))
        ex(db, "DELETE FROM auth_sessions WHERE user_id=?", (member.user_id,))
        token = auth.open_session(db, member.user_id, member.team_id)
    auth.set_cookie(response, token)
    return auth.session_payload(member, token)


def load_password_reset(store, db, token_hash):
    row = store.execute(
        db,
        "SELECT r.id,r.user_id,r.team_id,r.expires_at,r.used_at,u.email,u.name "
        "FROM password_resets r JOIN users u ON u.id=r.user_id WHERE r.token_hash=? AND r.created_by=r.user_id",
        (token_hash,),
    ).fetchone()
    if not row:
        raise FlowError(404, "Ссылка для сброса пароля не найдена.", code="reset_invalid")
    if row[4] is not None:
        raise FlowError(409, "Ссылка для сброса пароля уже использована.", code="reset_used")
    if row[3] <= time.time():
        raise FlowError(410, "Срок действия ссылки для сброса пароля истёк.", code="reset_expired")
    return row


@router.post("/api/team/members/{user_id}/password-reset")
def create_password_reset(
    user_id: str,
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    token = secrets.token_hex(32)
    reset_id = uid()
    now = time.time()
    expires_at = now + RESET_TTL
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        ex = auth.store.execute
        if user_id != member.user_id:
            raise FlowError(403, "Можно запросить ссылку только для себя.", code="forbidden")
        target_role(auth.store, db, member.team_id, user_id)
        user_row = ex(db, "SELECT email,name FROM users WHERE id=?", (user_id,)).fetchone()
        if not user_row:
            raise FlowError(404, "Участник не найден.", code="member_not_found")
        target_email, target_name = user_row
        ex(
            db,
            "UPDATE password_resets SET used_at=? WHERE user_id=? AND used_at IS NULL",
            (now, user_id),
        )
        ex(
            db,
            "INSERT INTO password_resets(id,token_hash,user_id,team_id,created_by,expires_at,used_at,created_at) "
            "VALUES(?,?,?,?,?,?,NULL,?)",
            (reset_id, digest(token), user_id, member.team_id, member.user_id, expires_at, now),
        )
    return {
        "id": reset_id,
        "resetUrl": auth.reset_url(token),
        "token": token,
        "email": target_email,
        "userName": target_name,
        "expiresAt": iso(expires_at),
    }


@router.post("/api/auth/reset-password/{token}")
def confirm_password_reset(
    token: str,
    body: PasswordResetConfirm,
    request: Request,
    response: Response,
    auth: Auth = Depends(team_auth),
):
    if not TOKEN_RE.fullmatch(token):
        raise FlowError(404, "Ссылка для сброса пароля не найдена.", code="reset_invalid")
    attempt_key = auth.claim_attempt(body.email, auth.client_ip(request))
    token_hash = digest(token)
    with closing(auth.store.connect()) as db:
        _, _, _, _, _, target_email, _ = load_password_reset(auth.store, db, token_hash)
    if target_email != body.email:
        raise FlowError(403, "Ссылка для сброса выписана на другой email.", code="reset_email_mismatch")
    check_password(body.password)
    password_hash = hash_password(body.password)
    now = time.time()
    with auth.store.transaction("auth:accounts") as db:
        ex = auth.store.execute
        _, user_id, team_id, _, _, email, name = load_password_reset(auth.store, db, token_hash)
        used = ex(
            db,
            "UPDATE password_resets SET used_at=? WHERE token_hash=? AND used_at IS NULL",
            (now, token_hash),
        )
        if used.rowcount != 1:
            raise FlowError(409, "Ссылка для сброса пароля уже использована.", code="reset_used")
        ex(db, "UPDATE password_resets SET used_at=? WHERE user_id=? AND used_at IS NULL", (now, user_id))
        ex(db, "UPDATE users SET password_hash=? WHERE id=?", (password_hash, user_id))
        ex(db, "DELETE FROM auth_sessions WHERE user_id=?", (user_id,))
        memberships = ex(
            db,
            "SELECT t.id,t.name,m.role FROM memberships m JOIN teams t ON t.id=m.team_id "
            "WHERE m.user_id=? ORDER BY m.created_at, t.id",
            (user_id,),
        ).fetchall()
        chosen = next((r for r in memberships if r[0] == team_id), None)
        if not chosen:
            raise FlowError(403, "Вы не состоите ни в одной команде.", code="no_team")
        chosen_team_id, chosen_team_name, chosen_role = chosen
        session = auth.open_session(db, user_id, chosen_team_id)
    auth.clear_attempts(attempt_key)
    auth.set_cookie(response, session)
    return auth.session_payload(
        Member(chosen_team_id, chosen_role, user_id, email, name, chosen_team_name),
        session,
    )


@router.get("/api/team/members")
def list_members(member: Member = Depends(current_member), auth: Auth = Depends(team_auth)):
    members = auth.members(member.team_id)
    if member.role != "owner":
        for item in members:
            item.pop("email")
    return {"members": members}


@router.get("/api/team/invites")
def list_invites(
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    return {"invites": auth.invites(member.team_id)}


@router.post("/api/team/invites")
def create_invite(
    body: InviteCreate,
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    token = secrets.token_hex(32)
    invite_id = uid()
    now = time.time()
    expires_at = now + INVITE_TTL
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        auth.store.execute(
            db,
            "INSERT INTO invites(id,token_hash,team_id,role,email,expires_at,used_at,revoked_at,created_by,created_at) "
            "VALUES(?,?,?,?,?,?,NULL,NULL,?,?)",
            (invite_id, digest(token), member.team_id, body.role, body.email, expires_at, member.user_id, now),
        )
    return {
        "id": invite_id,
        "inviteUrl": auth.invite_url(token),
        "token": token,
        "role": body.role,
        "email": body.email,
        "status": "active",
        "createdAt": iso(now),
        "expiresAt": iso(expires_at),
    }


@router.delete("/api/team/invites/{invite_id}")
def revoke_invite(
    invite_id: str,
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    now = time.time()
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        ex = auth.store.execute
        row = ex(
            db,
            "SELECT used_at,revoked_at FROM invites WHERE team_id=? AND id=?",
            (member.team_id, invite_id),
        ).fetchone()
        if not row:
            raise FlowError(404, "Приглашение не найдено.", code="invite_not_found")
        if row[0] is not None:
            raise FlowError(409, "Использованное приглашение нельзя отозвать.", code="invite_used")
        if row[1] is None:
            ex(
                db,
                "UPDATE invites SET revoked_at=? WHERE team_id=? AND id=? AND used_at IS NULL",
                (now, member.team_id, invite_id),
            )
    return {"invites": auth.invites(member.team_id)}


@router.post("/api/team/invites/{invite_id}/reissue")
def reissue_invite(
    invite_id: str,
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    token = secrets.token_hex(32)
    new_id = uid()
    now = time.time()
    expires_at = now + INVITE_TTL
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        ex = auth.store.execute
        row = ex(
            db,
            "SELECT role,email,used_at,revoked_at FROM invites WHERE team_id=? AND id=?",
            (member.team_id, invite_id),
        ).fetchone()
        if not row:
            raise FlowError(404, "Приглашение не найдено.", code="invite_not_found")
        role, email, used_at, revoked_at = row
        if used_at is not None:
            raise FlowError(409, "Приглашение уже использовано.", code="invite_used")
        if revoked_at is None:
            ex(
                db,
                "UPDATE invites SET revoked_at=? WHERE team_id=? AND id=? AND used_at IS NULL",
                (now, member.team_id, invite_id),
            )
        ex(
            db,
            "INSERT INTO invites(id,token_hash,team_id,role,email,expires_at,used_at,revoked_at,created_by,created_at) "
            "VALUES(?,?,?,?,?,?,NULL,NULL,?,?)",
            (new_id, digest(token), member.team_id, role, email, expires_at, member.user_id, now),
        )
    return {
        "id": new_id,
        "inviteUrl": auth.invite_url(token),
        "token": token,
        "role": role,
        "email": email,
        "status": "active",
        "createdAt": iso(now),
        "expiresAt": iso(expires_at),
        "invites": auth.invites(member.team_id),
    }


def load_invite(store, db, token_hash):
    row = store.execute(
        db, "SELECT team_id,role,email,expires_at,used_at,revoked_at FROM invites WHERE token_hash=?",
        (token_hash,),
    ).fetchone()
    if not row:
        raise FlowError(404, "Приглашение не найдено.", code="invite_invalid")
    if row[4] is not None:
        raise FlowError(409, "Приглашение уже использовано.", code="invite_used")
    if row[5] is not None:
        raise FlowError(410, "Приглашение отозвано.", code="invite_revoked")
    if row[3] <= time.time():
        raise FlowError(410, "Срок действия приглашения истёк.", code="invite_expired")
    return row[:5]


@router.post("/api/invites/{token}/accept")
def accept_invite(
    token: str, body: Accept, request: Request, response: Response,
    auth: Auth = Depends(team_auth),
):
    if not TOKEN_RE.fullmatch(token):
        raise FlowError(404, "Приглашение не найдено.", code="invite_invalid")
    token_hash = digest(token)
    with closing(auth.store.connect()) as db:
        _, _, invite_email, _, _ = load_invite(auth.store, db, token_hash)
    if invite_email and invite_email != body.email:
        raise FlowError(403, "Приглашение выписано на другой email.", code="invite_email_mismatch")
    existing = auth.read("SELECT id FROM users WHERE email=?", (body.email,))
    if existing:
        user_id, email, name, _ = auth.check_credentials(request, body.email, body.password)
        password_hash = None
    else:
        if body.name is None:
            raise FlowError(
                422, "Укажите имя.", code="name_required", fields={"name": "Заполните поле."}
            )
        check_password(body.password)
        password_hash = hash_password(body.password)
        user_id, email, name = uid(), body.email, body.name
    now = time.time()
    with auth.store.transaction("auth:accounts") as db:
        ex = auth.store.execute
        team_id, role, _, _, _ = load_invite(auth.store, db, token_hash)
        if password_hash is not None:
            if ex(db, "SELECT 1 FROM users WHERE email=?", (email,)).fetchone():
                raise FlowError(409, "Этот email уже зарегистрирован. Войдите.", code="email_taken")
            ex(
                db,
                "INSERT INTO users(id,email,password_hash,name,created_at) VALUES(?,?,?,?,?)",
                (user_id, email, password_hash, name, now),
            )
        elif ex(
            db, "SELECT 1 FROM memberships WHERE team_id=? AND user_id=?", (team_id, user_id)
        ).fetchone():
            raise FlowError(409, "Вы уже состоите в этой команде.", code="already_member")
        used = ex(
            db, "UPDATE invites SET used_at=? WHERE token_hash=? AND used_at IS NULL AND revoked_at IS NULL", (now, token_hash)
        )
        if used.rowcount != 1:
            raise FlowError(409, "Приглашение уже использовано.", code="invite_used")
        ex(
            db,
            "INSERT INTO memberships(team_id,user_id,role,created_at) VALUES(?,?,?,?)",
            (team_id, user_id, role, now),
        )
        team_name = ex(db, "SELECT name FROM teams WHERE id=?", (team_id,)).fetchone()[0]
        session = auth.open_session(db, user_id, team_id)
    auth.set_cookie(response, session)
    return auth.session_payload(Member(team_id, role, user_id, email, name, team_name), session)


def owners_left(store, db, team_id):
    return store.execute(
        db, "SELECT COUNT(*) FROM memberships WHERE team_id=? AND role='owner'", (team_id,)
    ).fetchone()[0]


def target_role(store, db, team_id, user_id):
    row = store.execute(
        db, "SELECT role FROM memberships WHERE team_id=? AND user_id=?", (team_id, user_id)
    ).fetchone()
    if not row:
        raise FlowError(404, "Участник не найден.", code="member_not_found")
    return row[0]


@router.patch("/api/team/members/{user_id}")
def change_role(
    user_id: str, body: RoleUpdate,
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        role = target_role(auth.store, db, member.team_id, user_id)
        if role == "owner" and body.role != "owner" and owners_left(auth.store, db, member.team_id) <= 1:
            raise FlowError(409, "В команде должен остаться хотя бы один владелец.", code="last_owner")
        auth.store.execute(
            db, "UPDATE memberships SET role=? WHERE team_id=? AND user_id=?",
            (body.role, member.team_id, user_id),
        )
    return {"members": auth.members(member.team_id)}


@router.delete("/api/team/members/{user_id}")
def remove_member(
    user_id: str,
    reassignToUserId: str | None = None,
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    reassigned_tasks = 0
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        ex = auth.store.execute
        role = target_role(auth.store, db, member.team_id, user_id)
        if role == "owner" and owners_left(auth.store, db, member.team_id) <= 1:
            raise FlowError(409, "В команде должен остаться хотя бы один владелец.", code="last_owner")
        if reassignToUserId is not None:
            if reassignToUserId == user_id:
                raise FlowError(
                    422,
                    "Выберите другого участника для переназначения поручений.",
                    code="invalid_reassignment",
                )
            dest_role = target_role(auth.store, db, member.team_id, reassignToUserId)
            if dest_role not in CONTRIBUTORS:
                raise FlowError(
                    422,
                    "Наблюдателю нельзя назначить поручение.",
                    code="invalid_reassignment",
                )
            from_row = ex(db, "SELECT name FROM users WHERE id=?", (user_id,)).fetchone()
            dest_row = ex(db, "SELECT name FROM users WHERE id=?", (reassignToUserId,)).fetchone()
            if from_row and dest_row:
                reassigned_tasks = auth.store.reassign_member_open_tasks(
                    db,
                    member.team_id,
                    {"id": user_id, "name": from_row[0]},
                    {"id": reassignToUserId, "name": dest_row[0]},
                    actor_name=member.name or "Владелец команды",
                )
        ex(db, "DELETE FROM memberships WHERE team_id=? AND user_id=?", (member.team_id, user_id))
        ex(db, "DELETE FROM auth_sessions WHERE team_id=? AND user_id=?", (member.team_id, user_id))
    return {"members": auth.members(member.team_id), "reassignedTasks": reassigned_tasks}


@router.get("/api/team/billing")
def get_team_billing(
    member: Member = Depends(current_member),
    auth: Auth = Depends(team_auth),
):
    return auth.team_billing(member.team_id)


@router.patch("/api/team/plan")
def update_team_plan(
    body: TeamPlanUpdate,
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        auth.store.execute(
            db, "UPDATE teams SET plan=? WHERE id=?", (body.plan, member.team_id)
        )
    return auth.session_payload(member)
