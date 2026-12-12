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
    """CREATE TABLE IF NOT EXISTS auth_sessions(
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
        team_id TEXT NOT NULL REFERENCES teams(id), expires_at DOUBLE PRECISION NOT NULL,
        created_at DOUBLE PRECISION NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id, team_id)",
    """CREATE TABLE IF NOT EXISTS login_failures(
        key TEXT NOT NULL, at DOUBLE PRECISION NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS login_failures_key ON login_failures(key, at)",
]
LEGACY_TABLES = ("runs", "tasks", "questions", "agendas", "publications", "imported_revisions")


def setup_schema(store, db):
    """Idempotent expand-only schema plus legacy owner -> team backfill."""
    for statement in SCHEMA:
        db.execute(statement)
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
        rows = self.read(
            "SELECT u.id,u.name,u.email,m.role,m.created_at FROM memberships m "
            "JOIN users u ON u.id=m.user_id WHERE m.team_id=? ORDER BY m.created_at, u.id",
            (team_id,),
        )
        return [
            {"id": r[0], "name": r[1], "email": r[2], "role": r[3], "joinedAt": iso(r[4])}
            for r in rows
        ]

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

    def session_payload(self, member, token=None):
        payload = me_payload(member)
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


def me_payload(member):
    if member.legacy:
        return {
            "mode": "legacy",
            "user": None,
            "team": {"id": member.team_id, "name": "Песочница"},
            "role": member.role,
            "permissions": PERMISSIONS[member.role],
        }
    return {
        "mode": "team",
        "user": {"id": member.user_id, "email": member.email, "name": member.name},
        "team": {"id": member.team_id, "name": member.team_name},
        "role": member.role,
        "permissions": PERMISSIONS[member.role],
    }


def check_password(password):
    if len(password) < MIN_PASSWORD:
        raise FlowError(
            422, "Пароль должен быть не короче 10 символов.", code="weak_password",
            fields={"password": "Не короче 10 символов."},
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
    return {"ok": True}


@router.get("/api/auth/me")
def me(member: Member = Depends(current_member)):
    return me_payload(member)


@router.get("/api/team/members")
def list_members(member: Member = Depends(current_member), auth: Auth = Depends(team_auth)):
    members = auth.members(member.team_id)
    if member.role != "owner":
        for item in members:
            item.pop("email")
    return {"members": members}


@router.post("/api/team/invites")
def create_invite(
    body: InviteCreate,
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    token = secrets.token_hex(32)
    now = time.time()
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        auth.store.execute(
            db,
            "INSERT INTO invites(token_hash,team_id,role,email,expires_at,used_at,created_by,created_at) "
            "VALUES(?,?,?,?,?,NULL,?,?)",
            (digest(token), member.team_id, body.role, body.email, now + INVITE_TTL, member.user_id, now),
        )
    base = auth.invite_base or "/invite/"
    return {
        "inviteUrl": f"{base.rstrip('/')}/{token}" if auth.invite_base else f"/invite/{token}",
        "token": token,
        "role": body.role,
        "email": body.email,
        "expiresAt": iso(now + INVITE_TTL),
    }


def load_invite(store, db, token_hash):
    row = store.execute(
        db, "SELECT team_id,role,email,expires_at,used_at FROM invites WHERE token_hash=?",
        (token_hash,),
    ).fetchone()
    if not row:
        raise FlowError(404, "Приглашение не найдено.", code="invite_invalid")
    if row[4] is not None:
        raise FlowError(409, "Приглашение уже использовано.", code="invite_used")
    if row[3] <= time.time():
        raise FlowError(410, "Срок действия приглашения истёк.", code="invite_expired")
    return row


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
            db, "UPDATE invites SET used_at=? WHERE token_hash=? AND used_at IS NULL", (now, token_hash)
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
    member: Member = Depends(require_role("owner")),
    auth: Auth = Depends(team_auth),
):
    with auth.store.transaction("auth:team:" + member.team_id) as db:
        role = target_role(auth.store, db, member.team_id, user_id)
        if role == "owner" and owners_left(auth.store, db, member.team_id) <= 1:
            raise FlowError(409, "В команде должен остаться хотя бы один владелец.", code="last_owner")
        auth.store.execute(
            db, "DELETE FROM memberships WHERE team_id=? AND user_id=?", (member.team_id, user_id)
        )
        auth.store.execute(
            db, "DELETE FROM auth_sessions WHERE team_id=? AND user_id=?", (member.team_id, user_id)
        )
    return {"members": auth.members(member.team_id)}
