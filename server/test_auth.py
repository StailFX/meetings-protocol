"""Accounts, teams, roles and the legacy anonymous mode (v1.3.0, W2)."""

import json
import os
import tempfile
import time
import unittest
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from server import auth
from server.app import create_app
from server.store import Store

TEAM_ENV = {"REPLICA_AUTH": "1", "REPLICA_LEGACY_SESSION": "", "REPLICA_CORS_ORIGINS": "", "REPLICA_CLAIM_TEAM": ""}
PASSWORD = "Correct-Horse1!"
TEST_DSN = os.environ.get("REPLICA_TEST_POSTGRES_DSN")


class AuthCase(unittest.TestCase):
    """SQLite by default; the PostgreSQL subclass swaps make_store/make_app."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "auth.sqlite3"

    def make_app(self, **env):
        with patch.dict(os.environ, {**TEAM_ENV, **env}):
            return create_app(self.path)

    def make_store(self):
        return Store(self.path)

    def client(self, app, **options):
        return TestClient(app, base_url="http://localhost", **options)

    def sql(self, app, statement, params=()):
        store = app.state.auth.store
        with closing(store.connect()) as db:
            cursor = store.execute(db, statement, params)
            rows = cursor.fetchall() if cursor.description else None
            if hasattr(db, "commit"):
                db.commit()
            return rows

    def register(self, app, email="owner@example.com", name="Ольга", team="Лес"):
        client = self.client(app)
        response = client.post(
            "/api/auth/register",
            json={"email": email, "password": PASSWORD, "name": name, "teamName": team},
        )
        self.assertEqual(response.status_code, 200, response.text)
        return client, response.json()

    def invite(self, app, owner, role, email=None, name=None):
        made = owner.post("/api/team/invites", json={"role": role, "email": email})
        self.assertEqual(made.status_code, 200, made.text)
        token = made.json()["token"]
        client = self.client(app)
        accepted = client.post(
            f"/api/invites/{token}/accept",
            json={"email": email or f"{role}@example.com", "password": PASSWORD,
                  "name": name or role.title()},
        )
        self.assertEqual(accepted.status_code, 200, accepted.text)
        return client, accepted.json()

    # ---- registration, login, sessions --------------------------------
    def test_demo_assignee_can_accept_own_task(self):
        app = self.make_app()
        client, data = self.register(app, name="Анна")
        self.assertEqual(client.post("/api/demo/seed", json={}).status_code, 200)
        tasks = client.get("/api/tasks").json()["tasks"]
        task = next(t for t in tasks if t["assignee"] == "Анна" and t["assignmentState"] == "pending")
        self.assertEqual(task.get("assigneeUserId"), data["user"]["id"])
        response = client.post("/api/tasks/" + task["id"], json={
            "expectedRevision": task["revision"], "requestId": "accept-demo",
            "patch": {"assignmentState": "accepted"},
        })
        self.assertEqual(response.status_code, 200, response.text)

    def test_register_login_me_and_cookie(self):
        app = self.make_app()
        client, body = self.register(app, email="Owner@Example.com ")
        self.assertEqual(body["role"], "owner")
        self.assertEqual(body["user"]["email"], "owner@example.com")
        self.assertEqual(
            body["permissions"],
            ["read", "protocol:write", "task:own", "task:any", "question:answer", "team:manage"],
        )
        self.assertRegex(body["sessionToken"], r"^[0-9a-f]{64}$")
        cookie = client.cookies.get(auth.AUTH_COOKIE)
        self.assertEqual(cookie, body["sessionToken"])
        me = client.get("/api/auth/me").json()
        self.assertEqual((me["team"]["name"], me["role"]), ("Лес", "owner"))

        # Header-only clients (BroJS without third-party cookies).
        bare = self.client(app)
        header = {"X-Replica-Session": body["sessionToken"]}
        self.assertEqual(bare.get("/api/auth/me", headers=header).status_code, 200)

        # Only digests are stored.
        stored = self.sql(app, "SELECT token_hash FROM auth_sessions")
        self.assertNotIn(body["sessionToken"], json.dumps(stored))
        hashes = self.sql(app, "SELECT password_hash FROM users")
        self.assertTrue(hashes[0][0].startswith("scrypt$16384$8$1$"))
        self.assertNotIn(PASSWORD, hashes[0][0])

        login = self.client(app).post(
            "/api/auth/login", json={"email": "OWNER@example.com", "password": PASSWORD}
        )
        self.assertEqual(login.status_code, 200, login.text)
        self.assertEqual(login.json()["team"]["id"], body["team"]["id"])

        out = client.post("/api/auth/logout", json={})
        self.assertEqual(out.status_code, 200)
        self.assertEqual(bare.get("/api/auth/me", headers=header).status_code, 401)

    def test_cookie_attributes_follow_cors(self):
        app = self.make_app()
        response = self.client(app).post(
            "/api/auth/register",
            json={"email": "a@example.com", "password": PASSWORD, "name": "А", "teamName": "Т"},
        )
        cookie = response.headers["set-cookie"].lower()
        self.assertIn("httponly", cookie)
        self.assertIn("samesite=strict", cookie)
        cors = self.make_app(REPLICA_CORS_ORIGINS="https://ift-1.brojs.ru")
        response = TestClient(cors, base_url="https://localhost").post(
            "/api/auth/register",
            json={"email": "b@example.com", "password": PASSWORD, "name": "Б", "teamName": "Т"},
            headers={"Origin": "https://ift-1.brojs.ru"},
        )
        cookie = response.headers["set-cookie"].lower()
        self.assertIn("samesite=none", cookie)
        self.assertIn("secure", cookie)
        self.assertIn("httponly", cookie)

    def test_register_validation_and_duplicates(self):
        app = self.make_app()
        self.register(app)
        client = self.client(app)
        duplicate = client.post(
            "/api/auth/register",
            json={"email": "OWNER@example.com", "password": PASSWORD, "name": "X", "teamName": "Y"},
        )
        self.assertEqual((duplicate.status_code, duplicate.json()["code"]), (409, "email_taken"))
        weak = client.post(
            "/api/auth/register",
            json={"email": "new@example.com", "password": "short", "name": "X", "teamName": "Y"},
        )
        self.assertEqual((weak.status_code, weak.json()["code"]), (422, "weak_password"))
        self.assertIn("password", weak.json()["fields"])
        bad = client.post(
            "/api/auth/register",
            json={"email": "nope", "password": PASSWORD, "name": "X", "teamName": "Y"},
        )
        self.assertEqual(bad.status_code, 422)
        self.assertIn("email", bad.json()["fields"])

    def test_unauthenticated_and_expired_sessions(self):
        app = self.make_app()
        anonymous = self.client(app)
        for path in ("/api/auth/me", "/api/tasks", "/api/runs", "/api/team/members"):
            response = anonymous.get(path)
            self.assertEqual(response.status_code, 401, path)
            self.assertEqual(response.json()["code"], "unauthenticated")
        session = anonymous.get("/api/session").json()
        self.assertEqual(session, {"ok": True, "mode": "team", "authenticated": False})
        self.assertNotIn(auth.LEGACY_COOKIE, anonymous.cookies)
        legacy_token = "a" * 64
        self.assertEqual(
            anonymous.get("/api/tasks", headers={"X-Replica-Session": legacy_token}).status_code, 401
        )
        client, _ = self.register(app)
        self.sql(app, "UPDATE auth_sessions SET expires_at=?", (time.time() - 1,))
        self.assertEqual(client.get("/api/auth/me").status_code, 401)

    def test_same_error_for_unknown_email_and_wrong_password(self):
        app = self.make_app()
        self.register(app)
        client = self.client(app)
        wrong = client.post("/api/auth/login", json={"email": "owner@example.com", "password": "x" * 12})
        unknown = client.post("/api/auth/login", json={"email": "ghost@example.com", "password": "x" * 12})
        self.assertEqual(wrong.status_code, 401)
        self.assertEqual(wrong.json(), unknown.json())
        self.assertEqual(wrong.json()["code"], "bad_credentials")

    def test_login_rate_limit_per_email_and_ip(self):
        app = self.make_app()
        self.register(app)
        client = self.client(app)
        for _ in range(auth.LOGIN_LIMIT):
            response = client.post(
                "/api/auth/login", json={"email": "owner@example.com", "password": "wrong-password"}
            )
            self.assertEqual(response.status_code, 401)
        blocked = client.post("/api/auth/login", json={"email": "owner@example.com", "password": PASSWORD})
        self.assertEqual(blocked.status_code, 429)
        self.assertEqual(blocked.json()["code"], "rate_limited")
        self.assertEqual(blocked.headers["retry-after"], str(auth.LOGIN_WINDOW))
        self.assertEqual(blocked.json()["retryAfter"], auth.LOGIN_WINDOW)
        # Another account from the same IP is unaffected.
        self.register(app, email="other@example.com")
        other = client.post("/api/auth/login", json={"email": "other@example.com", "password": PASSWORD})
        self.assertEqual(other.status_code, 200)
        # The window slides: old failures stop counting.
        self.sql(app, "UPDATE login_failures SET at=?", (time.time() - auth.LOGIN_WINDOW - 1,))
        ok = client.post("/api/auth/login", json={"email": "owner@example.com", "password": PASSWORD})
        self.assertEqual(ok.status_code, 200, ok.text)
        # Success clears the counter.
        self.assertEqual(self.sql(app, "SELECT COUNT(*) FROM login_failures")[0][0], 0)

    # ---- invites -----------------------------------------------------
    def test_invite_lifecycle(self):
        app = self.make_app()
        owner, me = self.register(app)
        made = owner.post("/api/team/invites", json={"role": "member"}).json()
        self.assertEqual(made["inviteUrl"], f"/invite/{made['token']}")
        self.assertNotIn(
            made["token"], json.dumps(self.sql(app, "SELECT token_hash FROM invites"))
        )
        guest = self.client(app)
        body = {"email": "m@example.com", "password": PASSWORD, "name": "Мария"}
        first = guest.post(f"/api/invites/{made['token']}/accept", json=body)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual((first.json()["role"], first.json()["team"]["id"]), ("member", me["team"]["id"]))
        again = self.client(app).post(
            f"/api/invites/{made['token']}/accept",
            json={"email": "z@example.com", "password": PASSWORD, "name": "Зоя"},
        )
        self.assertEqual((again.status_code, again.json()["code"]), (409, "invite_used"))

        bogus = self.client(app).post(f"/api/invites/{'0' * 64}/accept", json=body)
        self.assertEqual((bogus.status_code, bogus.json()["code"]), (404, "invite_invalid"))
        malformed = self.client(app).post("/api/invites/not-a-token/accept", json=body)
        self.assertEqual(malformed.status_code, 404)

        expired = owner.post("/api/team/invites", json={"role": "viewer"}).json()
        self.sql(
            app, "UPDATE invites SET expires_at=? WHERE token_hash=?",
            (time.time() - 1, auth.digest(expired["token"])),
        )
        late = self.client(app).post(
            f"/api/invites/{expired['token']}/accept",
            json={"email": "late@example.com", "password": PASSWORD, "name": "Поздний"},
        )
        self.assertEqual((late.status_code, late.json()["code"]), (410, "invite_expired"))

        pinned = owner.post("/api/team/invites", json={"role": "lead", "email": "Lead@Example.com"}).json()
        mismatch = self.client(app).post(
            f"/api/invites/{pinned['token']}/accept",
            json={"email": "else@example.com", "password": PASSWORD, "name": "Другой"},
        )
        self.assertEqual((mismatch.status_code, mismatch.json()["code"]), (403, "invite_email_mismatch"))

        # An existing account joins another team by password; a wrong password is 401.
        _, other = self.register(app, email="boss@example.com", team="Другая")
        cross = self.client(app).post(
            "/api/team/invites", json={"role": "viewer"},
            headers={"X-Replica-Session": other["sessionToken"]},
        ).json()
        wrong = self.client(app).post(
            f"/api/invites/{cross['token']}/accept",
            json={"email": "m@example.com", "password": "not-the-password"},
        )
        self.assertEqual(wrong.status_code, 401)
        joined = self.client(app).post(
            f"/api/invites/{cross['token']}/accept",
            json={"email": "m@example.com", "password": PASSWORD},
        )
        self.assertEqual(joined.status_code, 200, joined.text)
        self.assertEqual((joined.json()["role"], joined.json()["user"]["name"]), ("viewer", "Мария"))
        # Picking the team at login.
        login = self.client(app).post(
            "/api/auth/login",
            json={"email": "m@example.com", "password": PASSWORD, "teamId": other["team"]["id"]},
        )
        self.assertEqual(login.json()["role"], "viewer")
        foreign = self.client(app).post(
            "/api/auth/login",
            json={"email": "m@example.com", "password": PASSWORD, "teamId": "team:nope"},
        )
        self.assertEqual(foreign.status_code, 403)

    def test_last_owner_and_member_removal(self):
        app = self.make_app()
        owner, me = self.register(app)
        self_id = me["user"]["id"]
        demote = owner.patch(f"/api/team/members/{self_id}", json={"role": "lead"})
        self.assertEqual((demote.status_code, demote.json()["code"]), (409, "last_owner"))
        delete = owner.delete(f"/api/team/members/{self_id}")
        self.assertEqual((delete.status_code, delete.json()["code"]), (409, "last_owner"))
        lead, lead_me = self.invite(app, owner, "lead")
        promoted = owner.patch(f"/api/team/members/{lead_me['user']['id']}", json={"role": "owner"})
        self.assertEqual(promoted.status_code, 200, promoted.text)
        self.assertEqual(owner.patch(f"/api/team/members/{self_id}", json={"role": "viewer"}).status_code, 200)
        self.assertEqual(owner.get("/api/auth/me").json()["role"], "viewer")
        member, member_me = self.invite(app, lead, "member")
        self.assertEqual(lead.delete(f"/api/team/members/{member_me['user']['id']}").status_code, 200)
        self.assertEqual(member.get("/api/tasks").status_code, 401)
        missing = lead.patch("/api/team/members/nobody", json={"role": "member"})
        self.assertEqual(missing.status_code, 404)
        invalid = lead.patch(f"/api/team/members/{self_id}", json={"role": "admin"})
        self.assertEqual(invalid.status_code, 422)

    # ---- permission matrix -------------------------------------------
    def team(self):
        app = self.make_app()
        owner, owner_me = self.register(app, name="Ольга")
        lead, lead_me = self.invite(app, owner, "lead", name="Лев")
        member, member_me = self.invite(app, owner, "member", name="Мария")
        viewer, viewer_me = self.invite(app, owner, "viewer", name="Вера")
        clients = {"owner": owner, "lead": lead, "member": member, "viewer": viewer}
        ids = {r: m["user"]["id"] for r, m in
               (("owner", owner_me), ("lead", lead_me), ("member", member_me), ("viewer", viewer_me))}
        return app, clients, ids

    def published_task(self, lead, assignee="Мария", request="t", assignee_user=None):
        run = lead.post("/api/runs", json={
            "requestId": request + "-start", "transcript": "Подготовить смету.",
            "participants": ["Мария", "Лев", "Ольга", "Гость", "Вера"], "timeZone": "Europe/Moscow",
            "meetingDate": "2026-12-11", "mode": "manual",
        })
        self.assertEqual(run.status_code, 200, run.text)
        run = run.json()
        answer = {
            "requestId": request + "-answer", "expectedRevision": 1,
            "actionId": run["actions"][0]["id"], "title": "Подготовить смету",
            "assignee": assignee, "dueDate": "2026-12-15",
        }
        if assignee_user:
            answer["assigneeUserId"] = assignee_user
        answered = lead.post(f"/api/runs/{run['runId']}/answer", json=answer)
        self.assertEqual(answered.status_code, 200, answered.text)
        published = lead.post(f"/api/runs/{run['runId']}/publish", json={
            "requestId": request + "-publish", "expectedRevision": 2,
            "proposalIds": [run["actions"][0]["id"]],
        })
        self.assertEqual(published.status_code, 200, published.text)
        task_id = published.json()["taskIds"][0]
        return lead.get(f"/api/tasks/{task_id}").json()

    def test_role_matrix_for_protocol_routes(self):
        app, clients, _ = self.team()
        reads = ["/api/tasks", "/api/runs", "/api/meetings", "/api/questions", "/api/agendas",
                 "/api/auth/me", "/api/team/members"]
        run_body = {
            "transcript": "Обновить макет.", "participants": ["Лев"], "timeZone": "Europe/Moscow",
            "meetingDate": "2026-12-11", "mode": "manual",
        }
        agenda = {"expectedRevision": 0, "title": "Планёрка", "date": "2026-12-12",
                  "budgetMinutes": "30", "items": []}
        from server.test_imports import import_body

        meeting = import_body()
        expected_write = {"owner": 200, "lead": 200, "member": 403, "viewer": 403}
        for role, client in clients.items():
            for path in reads:
                with self.subTest(role=role, path=path):
                    self.assertEqual(client.get(path).status_code, 200)
            with self.subTest(role=role, action="start run"):
                response = client.post("/api/runs", json=dict(run_body, requestId="run-" + role))
                self.assertEqual(response.status_code, expected_write[role], response.text)
            with self.subTest(role=role, action="agenda"):
                response = client.post("/api/agendas", json=dict(agenda, requestId="a-" + role, id="ag-" + role))
                self.assertEqual(response.status_code, expected_write[role], response.text)
            with self.subTest(role=role, action="seed"):
                self.assertEqual(client.post("/api/demo/seed", json={}).status_code, expected_write[role])
            with self.subTest(role=role, action="import"):
                response = client.post("/api/meetings", json=dict(meeting, requestId="m-" + role))
                self.assertEqual(response.status_code, expected_write[role], response.text)
            with self.subTest(role=role, action="invite"):
                response = client.post("/api/team/invites", json={"role": "viewer"})
                self.assertEqual(response.status_code, 200 if role == "owner" else 403)
            with self.subTest(role=role, action="members"):
                emails = ["email" in m for m in client.get("/api/team/members").json()["members"]]
                self.assertTrue(all(emails) if role == "owner" else not any(emails))
        # Answer/publish on a lead's run are writer-only as well.
        run = clients["lead"].post("/api/runs", json=dict(run_body, requestId="shared")).json()
        for role in ("member", "viewer"):
            answer = clients[role].post(f"/api/runs/{run['runId']}/answer", json={
                "requestId": "x-" + role, "expectedRevision": 1, "actionId": run["actions"][0]["id"],
                "title": "T", "assignee": "Лев", "dueDate": "2026-12-15"})
            self.assertEqual(answer.status_code, 403)
            publish = clients[role].post(f"/api/runs/{run['runId']}/publish", json={
                "requestId": "p-" + role, "expectedRevision": 1, "proposalIds": [run["actions"][0]["id"]]})
            self.assertEqual(publish.status_code, 403)
        for role in ("owner", "lead", "member", "viewer"):
            target = "someone"
            self.assertEqual(
                clients[role].delete(f"/api/team/members/{target}").status_code,
                404 if role == "owner" else 403,
            )

    def test_task_ownership_rules(self):
        app, clients, ids = self.team()
        task = self.published_task(clients["lead"])
        self.assertEqual(task["assigneeUserId"], ids["member"])
        url = f"/api/tasks/{task['id']}"

        def update(role, patch_body, revision, request):
            return clients[role].post(url, json={
                "requestId": request, "expectedRevision": revision, "patch": patch_body})

        accept = {"assignmentState": "accepted"}
        for role in ("owner", "lead"):
            denied = update(role, accept, 1, "acc-" + role)
            self.assertEqual((denied.status_code, denied.json()["code"]), (403, "forbidden"))
        self.assertEqual(update("viewer", accept, 1, "acc-viewer").status_code, 403)
        # The actor field cannot impersonate the assignee in team mode.
        spoof = clients["lead"].post(url, json={
            "requestId": "spoof", "expectedRevision": 1, "actor": "Мария", "patch": accept})
        self.assertEqual(spoof.status_code, 403)
        accepted = update("member", accept, 1, "acc-member")
        self.assertEqual(accepted.status_code, 200, accepted.text)
        moved = update("member", {"status": "in_progress"}, 2, "st-member")
        self.assertEqual(moved.status_code, 200, moved.text)
        by_lead = update("lead", {"status": "done"}, 3, "st-lead")
        self.assertEqual(by_lead.status_code, 200, by_lead.text)

        # Someone else's task: a member cannot touch it; only managers reassign.
        other = self.published_task(clients["owner"], assignee="Лев", request="o")
        self.assertEqual(other["assigneeUserId"], ids["lead"])
        other_url = f"/api/tasks/{other['id']}"
        denied = clients["member"].post(other_url, json={
            "requestId": "m-other", "expectedRevision": 1, "patch": {"status": "in_progress"}})
        self.assertEqual(denied.status_code, 403)
        steal = clients["member"].post(other_url, json={
            "requestId": "m-steal", "expectedRevision": 1, "patch": {"assigneeUserId": ids["member"]}})
        self.assertEqual(steal.status_code, 403)
        reassigned = clients["owner"].post(other_url, json={
            "requestId": "o-reassign", "expectedRevision": 1, "patch": {"assigneeUserId": ids["member"]}})
        self.assertEqual(reassigned.status_code, 200, reassigned.text)
        self.assertEqual(
            (reassigned.json()["assignee"], reassigned.json()["assignmentState"]), ("Мария", "pending")
        )
        unknown = clients["owner"].post(other_url, json={
            "requestId": "o-unknown", "expectedRevision": 2, "patch": {"assigneeUserId": "ghost"}})
        self.assertEqual(unknown.status_code, 422)
        self.assertEqual(clients["member"].post(other_url, json={
            "requestId": "m-acc", "expectedRevision": 2, "patch": accept}).status_code, 200)

        # Explicit assigneeUserId wins over name matching and must be a team member.
        explicit = self.published_task(
            clients["lead"], assignee="Гость", request="e", assignee_user=ids["owner"]
        )
        self.assertEqual(explicit["assigneeUserId"], ids["owner"])
        self.assertEqual(explicit["assignee"], "Ольга")
        # A name with no matching account stays unbound: only managers can act on it.
        unbound = self.published_task(clients["lead"], assignee="Гость", request="u")
        self.assertNotIn("assigneeUserId", unbound)
        orphan = clients["member"].post(f"/api/tasks/{unbound['id']}", json={
            "requestId": "m-orphan", "expectedRevision": 1, "patch": {"assignmentState": "accepted"}})
        self.assertEqual(orphan.status_code, 403)

        # Questions: contributors answer, viewers cannot.
        clients["owner"].post("/api/demo/seed", json={})
        questions = clients["owner"].get("/api/questions").json()["questions"]
        question_id = questions[0]["id"]
        revision = questions[0]["revision"]
        viewer = clients["viewer"].post(f"/api/questions/{question_id}", json={
            "requestId": "qv", "expectedRevision": revision, "status": "closed"})
        self.assertEqual(viewer.status_code, 403)
        member = clients["member"].post(f"/api/questions/{question_id}", json={
            "requestId": "qm", "expectedRevision": revision, "status": "closed"})
        self.assertEqual(member.status_code, 200, member.text)

    def test_viewer_cannot_receive_an_assignment(self):
        _, clients, ids = self.team()
        lead = clients["lead"]
        task = self.published_task(lead, assignee="Вера")
        self.assertNotIn("assigneeUserId", task)
        response = lead.post(f"/api/tasks/{task['id']}", json={
            "requestId": "viewer-reassign", "expectedRevision": 1,
            "patch": {"assigneeUserId": ids["viewer"]}})
        self.assertEqual(response.status_code, 422)
        run = lead.post("/api/runs", json={
            "requestId": "r", "transcript": "Смета.", "participants": ["Вера"],
            "timeZone": "Europe/Moscow", "meetingDate": "2026-12-11", "mode": "manual"}).json()
        response = lead.post(f"/api/runs/{run['runId']}/answer", json={
            "requestId": "a", "expectedRevision": 1, "actionId": run["actions"][0]["id"],
            "title": "Смета", "assignee": "Вера", "dueDate": "2026-12-15",
            "assigneeUserId": ids["viewer"]})
        self.assertEqual(response.status_code, 422)

    def test_unknown_assignee_user_rejected_at_answer(self):
        app, clients, _ = self.team()
        run = clients["lead"].post("/api/runs", json={
            "requestId": "r", "transcript": "Смета.", "participants": ["Мария"],
            "timeZone": "Europe/Moscow", "meetingDate": "2026-12-11", "mode": "manual"}).json()
        response = clients["lead"].post(f"/api/runs/{run['runId']}/answer", json={
            "requestId": "a", "expectedRevision": 1, "actionId": run["actions"][0]["id"],
            "title": "Смета", "assignee": "Мария", "dueDate": "2026-12-15",
            "assigneeUserId": "ghost"})
        self.assertEqual(response.status_code, 422)
        self.assertIn("assigneeUserId", response.json()["fields"])

    def test_teams_are_isolated(self):
        from server.test_imports import import_body

        app = self.make_app()
        first, _ = self.register(app)
        second, _ = self.register(app, email="rival@example.com", team="Чужие")

        # Create tasks, runs, meetings, sources, questions, agendas, and digest in team 1
        task = self.published_task(first, assignee="Лев")
        meeting = first.post("/api/meetings", json=dict(import_body(), requestId="iso-m1")).json()
        question = first.post(
            "/api/questions",
            json={"requestId": "iso-q1", "meetingId": meeting["id"], "text": "Секретный вопрос?"},
        ).json()
        agenda = first.post(
            "/api/agendas",
            json={
                "requestId": "iso-ag1",
                "expectedRevision": 0,
                "id": "iso-agenda-1",
                "title": "Секретная повестка",
                "date": "2026-12-20",
                "budgetMinutes": "30",
                "items": [],
            },
        ).json()
        self.assertEqual(
            first.post("/api/followup/digest", json={"asOfDate": "2026-12-14", "mode": "manual"}).status_code,
            200,
        )

        # Team 2 sees zero data and 404/None across every domain endpoint
        self.assertEqual(second.get("/api/tasks").json()["tasks"], [])
        self.assertEqual(second.get(f"/api/tasks/{task['id']}").status_code, 404)
        self.assertEqual(second.get("/api/runs").json()["meetings"], [])
        self.assertEqual(second.get(f"/api/runs/{task['runId']}").status_code, 404)
        self.assertEqual(second.get("/api/meetings").json()["meetings"], [])
        self.assertEqual(second.get(f"/api/meetings/{meeting['id']}").status_code, 404)
        self.assertEqual(second.get(f"/api/sources/{meeting['id']}").status_code, 404)
        self.assertEqual(second.get(f"/api/sources/{task['meetingId']}").status_code, 404)
        self.assertEqual(second.get("/api/sources/search?q=смету").json()["results"], [])
        self.assertEqual(second.get("/api/questions").json()["questions"], [])
        self.assertEqual(
            second.post(
                f"/api/questions/{question['id']}",
                json={"requestId": "iso-q-upd", "expectedRevision": 1, "status": "closed"},
            ).status_code,
            404,
        )
        self.assertEqual(second.get("/api/agendas").json()["agendas"], [])
        self.assertEqual(second.get(f"/api/agendas/{agenda['id']}").status_code, 404)
        self.assertIsNone(second.get("/api/followup/digest/latest").json()["digest"])
        second_digest = second.post(
            "/api/followup/digest", json={"asOfDate": "2026-12-14", "mode": "manual"}
        ).json()
        self.assertEqual(second_digest["risks"], [])
        self.assertEqual(second_digest["highlights"], [])
        self.assertEqual(second_digest["nextSteps"], [])

    def test_origin_checked_for_unsafe_methods(self):
        app = self.make_app(REPLICA_CORS_ORIGINS="https://ift-1.brojs.ru")
        client = TestClient(app, base_url="https://localhost")
        response = client.post(
            "/api/auth/register",
            json={"email": "o@example.com", "password": PASSWORD, "name": "О", "teamName": "Т"},
        )
        token = response.json()["sessionToken"]
        user_id = response.json()["user"]["id"]
        headers = {"Origin": "https://evil.example", "X-Replica-Session": token}
        for method, path, body in (
            ("POST", "/api/team/invites", {"role": "viewer"}),
            ("PATCH", f"/api/team/members/{user_id}", {"role": "lead"}),
            ("DELETE", f"/api/team/members/{user_id}", None),
            ("POST", "/api/auth/logout", {}),
        ):
            with self.subTest(method=method, path=path):
                result = client.request(method, path, json=body, headers=headers)
                self.assertEqual((result.status_code, result.json()["code"]), (403, "bad_origin"))
        allowed = client.post(
            "/api/team/invites", json={"role": "viewer"},
            headers={"Origin": "https://ift-1.brojs.ru", "X-Replica-Session": token},
        )
        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(allowed.headers["access-control-allow-origin"], "https://ift-1.brojs.ru")
        preflight = client.options(
            f"/api/team/members/{user_id}", headers={"Origin": "https://ift-1.brojs.ru"}
        )
        self.assertIn("PATCH", preflight.headers["access-control-allow-methods"])
        plain = client.patch(
            f"/api/team/members/{user_id}", content="role=lead",
            headers={"X-Replica-Session": token, "Content-Type": "text/plain"},
        )
        self.assertEqual(plain.status_code, 415)

    # ---- migration and legacy mode -----------------------------------
    def seed_legacy_rows(self):
        store = self.make_store()
        anonymous = "b" * 64
        with closing(store.connect()) as db:
            for owner, task in (("team:default", "t-shared"), (anonymous, "t-anon")):
                data = json.dumps({"id": task, "title": task, "assignee": "Анна",
                                   "assignmentState": "pending", "status": "todo"})
                store.execute(db, "INSERT INTO tasks(id,owner,data) VALUES(?,?,?)", (task, owner, data))
            if hasattr(db, "commit"):
                db.commit()
        return anonymous

    def test_legacy_owners_become_teams_without_rewriting_rows(self):
        anonymous = self.seed_legacy_rows()
        self.make_store()  # restart: idempotent backfill
        app = self.make_app(REPLICA_CLAIM_TEAM="team:default")
        teams = dict(self.sql(app, "SELECT id,name FROM teams"))
        self.assertEqual(teams["team:default"], "Общая команда")
        self.assertIn(anonymous, teams)
        owners = sorted(r[0] for r in self.sql(app, "SELECT owner FROM tasks"))
        self.assertEqual(owners, sorted(["team:default", anonymous]))

        owner, me = self.register(app, team="Лес")
        self.assertEqual(me["team"]["id"], "team:default")
        tasks = owner.get("/api/tasks").json()["tasks"]
        self.assertEqual([t["id"] for t in tasks], ["t-shared"])
        # The claim works once; the next owner gets a fresh team.
        _, second = self.register(app, email="next@example.com")
        self.assertNotEqual(second["team"]["id"], "team:default")
        self.assertTrue(second["team"]["id"].startswith("team:"))

    def test_auth_is_off_without_flag(self):
        app = self.make_app(REPLICA_AUTH="")
        client = self.client(app)
        self.assertRegex(client.get("/api/session").json()["sessionToken"], r"^[0-9a-f]{64}$")
        self.assertEqual(client.get("/api/auth/me").json()["mode"], "legacy")
        self.assertEqual(client.get("/api/tasks").status_code, 200)

    def test_legacy_session_mode_keeps_anonymous_flow(self):
        # REPLICA_LEGACY_SESSION=1 wins over REPLICA_AUTH=1 (instant rollback).
        app = self.make_app(REPLICA_LEGACY_SESSION="1")
        client = self.client(app)
        session = client.get("/api/session").json()
        self.assertRegex(session["sessionToken"], r"^[0-9a-f]{64}$")
        me = client.get("/api/auth/me").json()
        self.assertEqual((me["mode"], me["role"], me["user"]), ("legacy", "owner", None))
        disabled = client.post("/api/auth/login", json={"email": "a@example.com", "password": PASSWORD})
        self.assertEqual((disabled.status_code, disabled.json()["code"]), (404, "auth_disabled"))
        run = client.post("/api/runs", json={
            "requestId": "s", "transcript": "Смета.", "participants": ["Анна"],
            "timeZone": "Europe/Moscow", "meetingDate": "2026-12-11", "mode": "manual"})
        self.assertEqual(run.status_code, 200, run.text)
        self.assertEqual(self.client(app).get("/api/tasks").status_code, 401)

    # ---- step 1: multi-team, invites CRUD, profile/password/reset, reassignment ----
    def test_multi_team_switch_and_create(self):
        app = self.make_app()
        client, first = self.register(app, name="Ольга", team="Команда А")
        self.assertEqual(
            first["teams"],
            [{"id": first["team"]["id"], "name": "Команда А", "role": "owner"}],
        )
        task_a = self.published_task(client, assignee="Ольга", request="mt-a")
        self.assertEqual(len(client.get("/api/tasks").json()["tasks"]), 1)

        old_token = first["sessionToken"]
        created = client.post("/api/teams", json={"name": "Команда Б"})
        self.assertEqual(created.status_code, 200, created.text)
        second = created.json()
        self.assertEqual((second["team"]["name"], second["role"]), ("Команда Б", "owner"))
        self.assertNotEqual(second["team"]["id"], first["team"]["id"])
        self.assertNotEqual(second["sessionToken"], old_token)
        self.assertEqual(len(second["teams"]), 2)
        # Old token was revoked on team creation / switch.
        self.assertEqual(
            self.client(app).get("/api/auth/me", headers={"X-Replica-Session": old_token}).status_code,
            401,
        )
        # New team is isolated from Команда А tasks.
        self.assertEqual(client.get("/api/tasks").json()["tasks"], [])

        teams_resp = client.get("/api/auth/teams")
        self.assertEqual(teams_resp.status_code, 200, teams_resp.text)
        self.assertEqual(teams_resp.json()["activeTeamId"], second["team"]["id"])
        self.assertEqual([t["name"] for t in teams_resp.json()["teams"]], ["Команда А", "Команда Б"])

        # Switch back to Команда А.
        second_token = second["sessionToken"]
        switched = client.post("/api/auth/switch-team", json={"teamId": first["team"]["id"]})
        self.assertEqual(switched.status_code, 200, switched.text)
        self.assertEqual(switched.json()["team"]["id"], first["team"]["id"])
        self.assertEqual(
            self.client(app).get("/api/auth/me", headers={"X-Replica-Session": second_token}).status_code,
            401,
        )
        self.assertEqual([t["id"] for t in client.get("/api/tasks").json()["tasks"]], [task_a["id"]])

        # Switching to a team the user does not belong to is rejected.
        denied = client.post("/api/auth/switch-team", json={"teamId": "team:foreign"})
        self.assertEqual((denied.status_code, denied.json()["code"]), (403, "no_team"))

    def test_invites_list_revoke_and_reissue(self):
        app, clients, _ = self.team()
        owner = clients["owner"]
        for role in ("lead", "member", "viewer"):
            self.assertEqual(clients[role].get("/api/team/invites").status_code, 403)

        made = owner.post("/api/team/invites", json={"role": "member", "email": "fresh@example.com"}).json()
        self.assertIn("id", made)
        self.assertEqual(made["status"], "active")

        listed = owner.get("/api/team/invites")
        self.assertEqual(listed.status_code, 200, listed.text)
        invites = listed.json()["invites"]
        self.assertTrue(any(inv["id"] == made["id"] and inv["status"] == "active" for inv in invites))
        self.assertNotIn("token", json.dumps(invites))
        self.assertNotIn("token_hash", json.dumps(invites))

        # Reissue revokes the old invite and issues a fresh working token.
        reissued = owner.post(f"/api/team/invites/{made['id']}/reissue", json={})
        self.assertEqual(reissued.status_code, 200, reissued.text)
        reissued_body = reissued.json()
        self.assertNotEqual(reissued_body["token"], made["token"])
        self.assertEqual(reissued_body["email"], "fresh@example.com")
        self.assertEqual(reissued_body["role"], "member")

        old_accept = self.client(app).post(
            f"/api/invites/{made['token']}/accept",
            json={"email": "fresh@example.com", "password": PASSWORD, "name": "Фреш"},
        )
        self.assertEqual((old_accept.status_code, old_accept.json()["code"]), (410, "invite_revoked"))

        # Revoke the reissued invite directly.
        revoked = owner.delete(f"/api/team/invites/{reissued_body['id']}")
        self.assertEqual(revoked.status_code, 200, revoked.text)
        revoked_row = next(i for i in revoked.json()["invites"] if i["id"] == reissued_body["id"])
        self.assertEqual(revoked_row["status"], "revoked")
        self.assertEqual(
            self.client(app).post(
                f"/api/invites/{reissued_body['token']}/accept",
                json={"email": "fresh@example.com", "password": PASSWORD, "name": "Фреш"},
            ).status_code,
            410,
        )

        # Used invite cannot be revoked or reissued.
        used_inv = next(i for i in revoked.json()["invites"] if i["status"] == "used")
        self.assertEqual(owner.delete(f"/api/team/invites/{used_inv['id']}").status_code, 409)
        self.assertEqual(owner.post(f"/api/team/invites/{used_inv['id']}/reissue", json={}).status_code, 409)
        self.assertEqual(owner.delete("/api/team/invites/missing").status_code, 404)

    def test_profile_name_sync_team_rename_and_password_change(self):
        app, clients, ids = self.team()
        owner = clients["owner"]
        member = clients["member"]
        task = self.published_task(clients["lead"], assignee="Мария", request="sync-name")
        self.assertEqual(task["assignee"], "Мария")

        # Update member display name -> syncs to published tasks.
        prof = member.patch("/api/auth/profile", json={"name": "Мария Иванова"})
        self.assertEqual(prof.status_code, 200, prof.text)
        self.assertEqual(prof.json()["user"]["name"], "Мария Иванова")
        self.assertEqual(prof.json()["syncedTasks"], 1)
        self.assertEqual(owner.get(f"/api/tasks/{task['id']}").json()["assignee"], "Мария Иванова")
        self.assertEqual(member.get("/api/auth/me").json()["user"]["name"], "Мария Иванова")

        # Rename team: owner-only.
        for role in ("lead", "member", "viewer"):
            self.assertEqual(clients[role].patch("/api/team", json={"name": "Хак"}).status_code, 403)
        renamed = owner.patch("/api/team", json={"name": "Лес Плюс"})
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertEqual(renamed.json()["team"]["name"], "Лес Плюс")
        self.assertEqual(member.get("/api/auth/me").json()["team"]["name"], "Лес Плюс")

        # Change password: wrong current password fails, weak new password fails, valid change revokes other sessions.
        second_session = self.client(app).post(
            "/api/auth/login", json={"email": "member@example.com", "password": PASSWORD}
        ).json()["sessionToken"]
        self.assertEqual(
            member.post("/api/auth/password", json={"currentPassword": "wrong", "newPassword": "New-Strong1!"}).status_code,
            401,
        )
        self.assertEqual(
            member.post("/api/auth/password", json={"currentPassword": PASSWORD, "newPassword": "short"}).status_code,
            422,
        )
        changed = member.post(
            "/api/auth/password",
            json={"currentPassword": PASSWORD, "newPassword": "Brand-New123!"},
        )
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(
            self.client(app).get("/api/auth/me", headers={"X-Replica-Session": second_session}).status_code,
            401,
        )
        self.assertEqual(member.get("/api/auth/me").status_code, 200)
        self.assertEqual(
            self.client(app).post("/api/auth/login", json={"email": "member@example.com", "password": PASSWORD}).status_code,
            401,
        )
        self.assertEqual(
            self.client(app).post(
                "/api/auth/login",
                json={"email": "member@example.com", "password": "Brand-New123!"},
            ).status_code,
            200,
        )

    def test_owner_password_reset_link(self):
        app, clients, ids = self.team()
        owner = clients["owner"]
        member = clients["member"]

        for role in ("lead", "member", "viewer"):
            self.assertEqual(
                clients[role].post(f"/api/team/members/{ids['member']}/password-reset", json={}).status_code,
                403,
            )

        # Promote lead to second owner; owner cannot reset another owner's password.
        self.assertEqual(owner.patch(f"/api/team/members/{ids['lead']}", json={"role": "owner"}).status_code, 200)
        self.assertEqual(
            owner.post(f"/api/team/members/{ids['lead']}/password-reset", json={}).status_code,
            403,
        )

        denied = owner.post(f"/api/team/members/{ids['member']}/password-reset", json={})
        self.assertEqual(denied.status_code, 403)
        self.assertNotIn("token", denied.json())

        issued = owner.post(f"/api/team/members/{ids['owner']}/password-reset", json={})
        self.assertEqual(issued.status_code, 200, issued.text)
        reset_data = issued.json()
        token = reset_data["token"]
        self.assertEqual(reset_data["resetUrl"], f"/reset-password/{token}")
        self.assertNotIn(token, json.dumps(self.sql(app, "SELECT token_hash FROM password_resets")))

        # Email mismatch and weak password are rejected.
        wrong_email = self.client(app).post(
            f"/api/auth/reset-password/{token}",
            json={"email": "other@example.com", "password": "Brand-New123!"},
        )
        self.assertEqual((wrong_email.status_code, wrong_email.json()["code"]), (403, "reset_email_mismatch"))
        weak = self.client(app).post(
            f"/api/auth/reset-password/{token}",
            json={"email": "owner@example.com", "password": "tiny"},
        )
        self.assertEqual(weak.status_code, 422)

        # Valid reset revokes old sessions and logs in cleanly.
        fresh = self.client(app)
        done = fresh.post(
            f"/api/auth/reset-password/{token}",
            json={"email": "owner@example.com", "password": "Reset-Strong1!"},
        )
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(done.json()["user"]["id"], ids["owner"])
        self.assertEqual(owner.get("/api/auth/me").status_code, 401)
        self.assertEqual(fresh.get("/api/auth/me").status_code, 200)
        # Single-use link rejects reuse.
        reuse = self.client(app).post(
            f"/api/auth/reset-password/{token}",
            json={"email": "owner@example.com", "password": "Another-Strong1!"},
        )
        self.assertEqual((reuse.status_code, reuse.json()["code"]), (409, "reset_used"))

        # Expired link rejected with 410.
        second = fresh.post(f"/api/team/members/{ids['owner']}/password-reset", json={}).json()
        self.sql(app, "UPDATE password_resets SET expires_at=?", (time.time() - 1,))
        expired = self.client(app).post(
            f"/api/auth/reset-password/{second['token']}",
            json={"email": "owner@example.com", "password": "Another-Strong1!"},
        )
        self.assertEqual((expired.status_code, expired.json()["code"]), (410, "reset_expired"))

        self.assertEqual(member.get("/api/auth/me").status_code, 200)

    def test_password_change_invalidates_reset_link(self):
        app, clients, ids = self.team()
        owner = clients["owner"]
        token = owner.post(f"/api/team/members/{ids['owner']}/password-reset", json={}).json()["token"]
        changed = owner.post("/api/auth/password", json={"currentPassword": PASSWORD, "newPassword": "Owner-New123!"})
        self.assertEqual(changed.status_code, 200)
        result = self.client(app).post(f"/api/auth/reset-password/{token}", json={
            "email": "owner@example.com", "password": "Other-Strong1!"})
        self.assertEqual(result.status_code, 409)

    def test_member_open_task_counts_and_removal_reassignment(self):
        app, clients, ids = self.team()
        owner = clients["owner"]
        lead = clients["lead"]
        member = clients["member"]

        open_task = self.published_task(lead, assignee="Мария", request="reassign-open")
        archived_task = self.published_task(lead, assignee="Мария", request="reassign-archived")
        done_task = self.published_task(lead, assignee="Мария", request="reassign-done")
        # Archive archived_task so it is skipped by openTaskCount and reassignment
        self.assertEqual(
            lead.post(
                f"/api/tasks/{archived_task['id']}",
                json={"requestId": "arch-m", "expectedRevision": 1, "patch": {"archived": True}},
            ).status_code,
            200,
        )
        # Mark done_task as accepted -> in_progress -> done so only open_task counts.
        self.assertEqual(
            member.post(
                f"/api/tasks/{done_task['id']}",
                json={"requestId": "d1", "expectedRevision": 1, "patch": {"assignmentState": "accepted"}},
            ).status_code,
            200,
        )
        self.assertEqual(
            member.post(
                f"/api/tasks/{done_task['id']}",
                json={"requestId": "d2", "expectedRevision": 2, "patch": {"status": "in_progress"}},
            ).status_code,
            200,
        )
        self.assertEqual(
            lead.post(
                f"/api/tasks/{done_task['id']}",
                json={"requestId": "d3", "expectedRevision": 3, "patch": {"status": "done"}},
            ).status_code,
            200,
        )

        members = owner.get("/api/team/members").json()["members"]
        maria = next(m for m in members if m["id"] == ids["member"])
        self.assertEqual(maria["openTaskCount"], 1)

        # Invalid reassignment targets are rejected cleanly.
        self.assertEqual(
            owner.delete(f"/api/team/members/{ids['member']}?reassignToUserId={ids['member']}").status_code,
            422,
        )
        self.assertEqual(
            owner.delete(f"/api/team/members/{ids['member']}?reassignToUserId={ids['viewer']}").status_code,
            422,
        )
        self.assertEqual(
            owner.delete(f"/api/team/members/{ids['member']}?reassignToUserId=ghost").status_code,
            404,
        )

        removed = owner.delete(f"/api/team/members/{ids['member']}?reassignToUserId={ids['lead']}")
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertEqual(removed.json()["reassignedTasks"], 1)

        updated_open = owner.get(f"/api/tasks/{open_task['id']}").json()
        self.assertEqual(updated_open["assigneeUserId"], ids["lead"])
        self.assertEqual(updated_open["assignee"], "Лев")
        self.assertEqual(updated_open["assignmentState"], "pending")
        self.assertEqual(updated_open["revision"], 2)
        self.assertEqual(updated_open["activity"][-1]["type"], "reassigned")
        self.assertEqual(updated_open["activity"][-1]["detail"], "Лев")

        untouched_archived = owner.get(f"/api/tasks/{archived_task['id']}").json()
        self.assertEqual(untouched_archived["assigneeUserId"], ids["member"])
        self.assertTrue(untouched_archived["archived"])

        untouched_done = owner.get(f"/api/tasks/{done_task['id']}").json()
        self.assertEqual(untouched_done["assigneeUserId"], ids["member"])
        self.assertEqual(untouched_done["status"], "done")

    def test_legacy_invites_table_upgrades_idempotently(self):
        app = self.make_app()
        owner, _ = self.register(app)
        made = owner.post("/api/team/invites", json={"role": "viewer"}).json()
        # Simulate pre-upgrade invite rows that had NULL id before expand migration.
        self.sql(app, "UPDATE invites SET id=NULL WHERE token_hash=?", (auth.digest(made["token"]),))
        self.make_store()  # re-runs setup_schema idempotently
        listed = owner.get("/api/team/invites").json()["invites"]
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["id"], auth.digest(made["token"])[:16])
        self.assertEqual(listed[0]["status"], "active")

    def test_team_plan_billing_switch_and_free_monthly_live_run_limit(self):
        from unittest.mock import patch

        _, clients, _ = self.team()
        owner = clients["owner"]
        lead = clients["lead"]

        # Default plan is team (0/30)
        me = owner.get("/api/auth/me").json()
        self.assertEqual(me["team"]["plan"], "team")
        self.assertEqual(me["team"]["monthlyRunsUsed"], 0)
        self.assertEqual(me["team"]["monthlyRunsLimit"], 30)

        # Non-owner cannot switch plan
        self.assertEqual(lead.patch("/api/team/plan", json={"plan": "free"}).status_code, 403)

        # Owner switches to free (0/3)
        switched = owner.patch("/api/team/plan", json={"plan": "free"})
        self.assertEqual(switched.status_code, 200, switched.text)
        self.assertEqual(switched.json()["team"]["plan"], "free")
        self.assertEqual(switched.json()["team"]["monthlyRunsLimit"], 3)

        # 3 live runs succeed, 4th fails with 402 plan_limit_exceeded
        fake_analysis = {"actions": [], "decisions": [], "openQuestions": []}
        with patch("server.provider.analyze", return_value=fake_analysis):
            for idx in range(3):
                r = owner.post(
                    "/api/runs",
                    json={
                        "requestId": f"plan-live-{idx}",
                        "transcript": f"Анна: Тест {idx}.",
                        "participants": ["Анна"],
                        "mode": "live",
                        "meetingDate": "2026-12-18",
                        "timeZone": "Europe/Moscow",
                    },
                )
                self.assertEqual(r.status_code, 200, r.text)
            # Idempotent replay of run #2 must NOT fail with 402
            replay = owner.post(
                "/api/runs",
                json={
                    "requestId": "plan-live-2",
                    "transcript": "Анна: Тест 2.",
                    "participants": ["Анна"],
                    "mode": "live",
                    "meetingDate": "2026-12-18",
                    "timeZone": "Europe/Moscow",
                },
            )
            self.assertEqual(replay.status_code, 200, replay.text)
            blocked = owner.post(
                "/api/runs",
                json={
                    "requestId": "plan-live-4",
                    "transcript": "Анна: Четвёртый разбор.",
                    "participants": ["Анна"],
                    "mode": "live",
                    "meetingDate": "2026-12-18",
                    "timeZone": "Europe/Moscow",
                },
            )
            self.assertEqual(blocked.status_code, 402, blocked.text)
            self.assertEqual(blocked.json()["code"], "plan_limit_exceeded")

        # Switching back to team lifts the limit cleanly (3/30)
        upgraded = owner.patch("/api/team/plan", json={"plan": "team"}).json()
        self.assertEqual(upgraded["team"]["monthlyRunsUsed"], 3)
        self.assertEqual(upgraded["team"]["monthlyRunsLimit"], 30)

    def test_monthly_live_claim_is_atomic_and_refundable(self):
        app = self.make_app()
        owner, body = self.register(app)
        team_id = body["team"]["id"]
        self.assertEqual(owner.patch("/api/team/plan", json={"plan": "free"}).status_code, 200)
        service = app.state.auth

        def claim(_):
            try:
                return ("ok", service.claim_live_run(team_id))
            except auth.FlowError as exc:
                return (exc.code, None)

        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(claim, range(5)))
        claimed = [slot for status, slot in results if status == "ok"]
        blocked = [status for status, _ in results if status == "plan_limit_exceeded"]
        self.assertEqual(len(claimed), 3)
        self.assertEqual(len(blocked), 2)
        self.assertEqual(service.team_billing(team_id)["monthlyRunsUsed"], 3)

        service.refund_live_run(team_id, claimed[0])
        self.assertEqual(service.team_billing(team_id)["monthlyRunsUsed"], 2)
        replacement = service.claim_live_run(team_id)
        self.assertTrue(replacement)
        self.assertEqual(service.team_billing(team_id)["monthlyRunsUsed"], 3)

        # Idempotent reserve_live_run reuses an existing reservation without burning a second slot
        self.assertEqual(service.reserve_live_run(team_id, replacement), replacement)
        self.assertEqual(service.team_billing(team_id)["monthlyRunsUsed"], 3)
        service.release_live_run(team_id, replacement)
        self.assertEqual(service.team_billing(team_id)["monthlyRunsUsed"], 2)

    def test_concurrent_live_runs_at_free_limit_and_failure_refund(self):
        from threading import Barrier
        from server.provider import ProviderError

        app = self.make_app()
        owner, body = self.register(app)
        team_id = body["team"]["id"]
        token = body["sessionToken"]
        self.assertEqual(owner.patch("/api/team/plan", json={"plan": "free"}).status_code, 200)

        fake_analysis = {"actions": [], "decisions": [], "openQuestions": []}
        base_payload = {
            "participants": ["Анна"],
            "mode": "live",
            "meetingDate": "2026-12-18",
            "timeZone": "Europe/Moscow",
        }

        # Seed 2/3 monthly usage via normal POST /api/runs
        with patch("server.provider.analyze", return_value=fake_analysis):
            for idx in range(2):
                resp = owner.post(
                    "/api/runs",
                    json={**base_payload, "requestId": f"seed-free-{idx}", "transcript": f"Анна: Тест {idx}."},
                )
                self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(app.state.auth.team_billing(team_id)["monthlyRunsUsed"], 2)

        # Failed provider run must refund its reserved slot so usage stays 2/3
        with patch("server.provider.analyze", side_effect=ProviderError("down", "provider_unavailable")):
            failed = owner.post(
                "/api/runs",
                json={**base_payload, "requestId": "fail-provider", "transcript": "Анна: Ошибка модели."},
            )
            self.assertEqual(failed.status_code, 503, failed.text)
        self.assertEqual(app.state.auth.team_billing(team_id)["monthlyRunsUsed"], 2)

        # Post-build commit / lease failure must ALSO refund its reserved slot so usage stays 2/3
        def expire_lease_and_analyze(*_args, **_kwargs):
            self.sql(app, "UPDATE receipts SET lease='stolen' WHERE owner=?", (team_id,))
            return fake_analysis

        with patch("server.provider.analyze", side_effect=expire_lease_and_analyze):
            lease_lost = owner.post(
                "/api/runs",
                json={**base_payload, "requestId": "fail-lease", "transcript": "Анна: Истёкший lease."},
            )
            self.assertEqual(lease_lost.status_code, 409, lease_lost.text)
        self.assertEqual(app.state.auth.team_billing(team_id)["monthlyRunsUsed"], 2)

        # Two concurrent POST /api/runs at 2/3: exactly one succeeds (200) and one gets 402 plan_limit_exceeded
        start_gate = Barrier(2)

        def concurrent_post(idx: int):
            client = self.client(app)
            start_gate.wait(timeout=5)
            return client.post(
                "/api/runs",
                headers={"X-Replica-Session": token},
                json={**base_payload, "requestId": f"race-live-{idx}", "transcript": f"Анна: Гонка {idx}."},
            )

        with patch("server.provider.analyze", return_value=fake_analysis):
            with ThreadPoolExecutor(max_workers=2) as pool:
                responses = list(pool.map(concurrent_post, (1, 2)))

        statuses = sorted(r.status_code for r in responses)
        self.assertEqual(statuses, [200, 402], [(r.status_code, r.text) for r in responses])
        rejected = next(r for r in responses if r.status_code == 402)
        self.assertEqual(rejected.json()["code"], "plan_limit_exceeded")
        self.assertEqual(app.state.auth.team_billing(team_id)["monthlyRunsUsed"], 3)

    def test_password_strength_rules_and_legacy_login_compatibility(self):
        app = self.make_app()
        client = self.client(app)
        weak_cases = [
            ("Short1!a", "не короче 10"),
            ("alllower123!", "заглавную букву"),
            ("ALLUPPER123!", "строчную букву"),
            ("NoDigitsHere!", "цифру"),
            ("NoSpecial123", "спецсимвол"),
            ("SpaceOnly 123", "спецсимвол"),
        ]
        for pwd, expected_part in weak_cases:
            with self.subTest(password=pwd):
                resp = client.post(
                    "/api/auth/register",
                    json={"email": "check@example.com", "password": pwd, "name": "Тест", "teamName": "Команда"},
                )
                self.assertEqual(resp.status_code, 422, resp.text)
                self.assertEqual(resp.json()["code"], "weak_password")
                self.assertIn(expected_part, resp.json()["fields"]["password"])

        # Cyrillic strong password is accepted.
        cyr = client.post(
            "/api/auth/register",
            json={"email": "cyr@example.com", "password": "Пароль2026!", "name": "Иван", "teamName": "Лес"},
        )
        self.assertEqual(cyr.status_code, 200, cyr.text)

        # Existing account with a legacy password hash can still log in and upgrade its password.
        legacy_hash = auth.hash_password("oldweakpass")
        self.sql(
            app,
            "UPDATE users SET password_hash=? WHERE email=?",
            (legacy_hash, "cyr@example.com"),
        )
        legacy_login = self.client(app).post(
            "/api/auth/login",
            json={"email": "cyr@example.com", "password": "oldweakpass"},
        )
        self.assertEqual(legacy_login.status_code, 200, legacy_login.text)
        upgraded = legacy_login.json()["sessionToken"]
        self.assertEqual(
            self.client(app).post(
                "/api/auth/password",
                headers={"X-Replica-Session": upgraded},
                json={"currentPassword": "oldweakpass", "newPassword": "NoSymbol1234"},
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client(app).post(
                "/api/auth/password",
                headers={"X-Replica-Session": upgraded},
                json={"currentPassword": "oldweakpass", "newPassword": "Upgraded_2026!"},
            ).status_code,
            200,
        )

    def test_change_password_rate_limit_and_logout_deletes_legacy_cookie(self):
        app = self.make_app()
        client, _ = self.register(app)
        for _ in range(auth.LOGIN_LIMIT):
            resp = client.post(
                "/api/auth/password",
                json={"currentPassword": "wrong-password", "newPassword": "Brand-New123!"},
            )
            self.assertEqual(resp.status_code, 401)
        blocked = client.post(
            "/api/auth/password",
            json={"currentPassword": PASSWORD, "newPassword": "Brand-New123!"},
        )
        self.assertEqual(blocked.status_code, 429)
        self.assertEqual(blocked.json()["code"], "rate_limited")
        self.assertEqual(blocked.headers["retry-after"], str(auth.LOGIN_WINDOW))

        # After window slides, valid password change succeeds and clears attempts
        self.sql(app, "UPDATE login_failures SET at=?", (time.time() - auth.LOGIN_WINDOW - 1,))
        ok = client.post(
            "/api/auth/password",
            json={"currentPassword": PASSWORD, "newPassword": "Brand-New123!"},
        )
        self.assertEqual(ok.status_code, 200, ok.text)
        self.assertEqual(self.sql(app, "SELECT COUNT(*) FROM login_failures")[0][0], 0)

        # Logout deletes both AUTH_COOKIE and LEGACY_COOKIE
        logout = client.post("/api/auth/logout", json={})
        self.assertEqual(logout.status_code, 200)
        set_cookies = "\n".join(logout.headers.get_list("set-cookie"))
        self.assertIn(f"{auth.AUTH_COOKIE}=", set_cookies)
        self.assertIn(f"{auth.LEGACY_COOKIE}=", set_cookies)

    def test_team_billing_endpoint_and_cross_team_mutation_isolation(self):
        app = self.make_app()
        owner_a, body_a = self.register(app, email="owner-a@example.com", team="Team A")
        owner_b, _ = self.register(app, email="owner-b@example.com", team="Team B")

        # Invite member & viewer into Team A
        invite_viewer = owner_a.post(
            "/api/team/invites", json={"email": "viewer-a@example.com", "role": "viewer"}
        )
        self.assertEqual(invite_viewer.status_code, 200, invite_viewer.text)
        viewer_token = invite_viewer.json()["token"]
        viewer_a = self.client(app)
        self.assertEqual(
            viewer_a.post(
                f"/api/invites/{viewer_token}/accept",
                json={"email": "viewer-a@example.com", "name": "Наблюдатель", "password": PASSWORD},
            ).status_code,
            200,
        )

        # GET /api/team/billing returns current team billing and is readable by team members
        billing_owner = owner_a.get("/api/team/billing")
        self.assertEqual(billing_owner.status_code, 200, billing_owner.text)
        self.assertEqual(billing_owner.json()["plan"], "team")
        self.assertEqual(billing_owner.json()["monthlyRunsLimit"], 30)
        self.assertEqual(viewer_a.get("/api/team/billing").status_code, 200)
        self.assertEqual(self.client(app).get("/api/team/billing").status_code, 401)

        # Create meeting, task, and agenda in Team A
        from server.test_imports import import_body

        meeting_res = owner_a.post(
            "/api/meetings",
            json={**import_body(), "requestId": "m-iso-1", "title": "Планирование A"},
        )
        self.assertEqual(meeting_res.status_code, 200, meeting_res.text)
        meeting_id = meeting_res.json()["id"]

        task_res = owner_a.post(
            "/api/tasks",
            json={"requestId": "t-iso-1", "title": "Смета A", "meetingId": meeting_id},
        )
        self.assertEqual(task_res.status_code, 200, task_res.text)
        task_id = task_res.json()["id"]

        agenda_res = owner_a.post(
            "/api/agendas",
            json={
                "requestId": "ag-iso-req-1",
                "expectedRevision": 0,
                "id": "ag-iso-1",
                "title": "Повестка A",
                "date": "2026-12-20",
                "budgetMinutes": "30",
                "items": [{"id": "i1", "title": "Бюджет", "lead": "Анна", "minutes": "10"}],
            },
        )
        self.assertEqual(agenda_res.status_code, 200, agenda_res.text)
        agenda_id = "ag-iso-1"

        # RBAC: viewer in Team A cannot mutate meetings, tasks, questions, or agendas
        self.assertEqual(
            viewer_a.patch(f"/api/meetings/{meeting_id}", json={"title": "Взлом"}).status_code,
            403,
        )
        self.assertEqual(viewer_a.delete(f"/api/meetings/{meeting_id}").status_code, 403)
        self.assertEqual(
            viewer_a.post("/api/tasks", json={"requestId": "t-v", "title": "Нет прав"}).status_code,
            403,
        )
        self.assertEqual(
            viewer_a.post("/api/questions", json={"meetingId": meeting_id, "text": "Вопрос?"}).status_code,
            403,
        )
        self.assertEqual(viewer_a.delete(f"/api/agendas/{agenda_id}").status_code, 403)

        # Cross-team isolation: Team B owner cannot mutate Team A resources or members
        self.assertEqual(
            owner_b.patch(f"/api/meetings/{meeting_id}", json={"title": "Чужая"}).status_code,
            404,
        )
        self.assertEqual(owner_b.delete(f"/api/meetings/{meeting_id}").status_code, 404)
        self.assertEqual(
            owner_b.post(
                f"/api/tasks/{task_id}",
                json={"expectedRevision": 1, "requestId": "x-team", "patch": {"status": "done"}},
            ).status_code,
            404,
        )
        self.assertEqual(owner_b.delete(f"/api/agendas/{agenda_id}").status_code, 404)
        self.assertEqual(
            owner_b.delete(f"/api/team/members/{body_a['user']['id']}").status_code,
            404,
        )

    def test_runs_stream_enforces_free_limit_and_refunds_on_provider_error(self):
        from server.provider import ProviderError

        app = self.make_app()
        owner, body = self.register(app, email="stream-free@example.com")
        team_id = body["team"]["id"]
        self.assertEqual(owner.patch("/api/team/plan", json={"plan": "free"}).status_code, 200)

        fake_analysis = {"actions": [], "decisions": [], "openQuestions": []}
        base_payload = {
            "participants": ["Анна"],
            "mode": "live",
            "meetingDate": "2026-12-18",
            "timeZone": "Europe/Moscow",
        }
        with patch("server.provider.analyze", return_value=fake_analysis):
            for idx in range(2):
                resp = owner.post(
                    "/api/runs",
                    json={**base_payload, "requestId": f"s-seed-{idx}", "transcript": f"Анна: Событие {idx}."},
                )
                self.assertEqual(resp.status_code, 200, resp.text)

        # Failed SSE stream must refund reserved monthly slot (stays 2/3)
        with patch("server.provider.analyze", side_effect=ProviderError("down", "provider_unavailable")):
            failed_stream = owner.post(
                "/api/runs/stream",
                json={**base_payload, "requestId": "s-fail-1", "transcript": "Анна: Падение стрима."},
            )
            self.assertEqual(failed_stream.status_code, 200)
            self.assertIn("event: error", failed_stream.text)
        self.assertEqual(owner.get("/api/team/billing").json()["monthlyRunsUsed"], 2)

        # 3rd run succeeds, 4th via /api/runs/stream is rejected with 402 plan_limit_exceeded
        with patch("server.provider.analyze", return_value=fake_analysis):
            third = owner.post(
                "/api/runs",
                json={**base_payload, "requestId": "s-seed-2", "transcript": "Анна: Третий разбор."},
            )
            self.assertEqual(third.status_code, 200, third.text)
            fourth = owner.post(
                "/api/runs/stream",
                json={**base_payload, "requestId": "s-over-limit", "transcript": "Анна: Четвёртый разбор."},
            )
            self.assertEqual(fourth.status_code, 200, fourth.text)
            self.assertIn("event: error", fourth.text)
            self.assertIn('"status": 402', fourth.text)
            self.assertIn('"code": "plan_limit_exceeded"', fourth.text)
        self.assertEqual(app.state.auth.team_billing(team_id)["monthlyRunsUsed"], 3)


@unittest.skipUnless(TEST_DSN, "set REPLICA_TEST_POSTGRES_DSN to run PostgreSQL tests")
class PostgresAuthCase(AuthCase):
    def setUp(self):
        import psycopg
        from psycopg import sql
        from psycopg.conninfo import conninfo_to_dict, make_conninfo

        name = f"auth_test_{uuid4().hex}"
        with psycopg.connect(TEST_DSN, autocommit=True) as db:
            db.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(name)))

        def drop():
            with psycopg.connect(TEST_DSN, autocommit=True) as db:
                db.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(name)))

        self.addCleanup(drop)
        options = conninfo_to_dict(TEST_DSN).get("options", "")
        self.dsn = make_conninfo(TEST_DSN, options=f"{options} -c search_path={name}".strip())

    def make_app(self, **env):
        with patch.dict(os.environ, {**TEAM_ENV, **env, "REPLICA_DATABASE_URL": self.dsn}):
            return create_app()

    def make_store(self):
        from server.pg_store import PostgresStore

        return PostgresStore(self.dsn)


if __name__ == "__main__":
    unittest.main()
