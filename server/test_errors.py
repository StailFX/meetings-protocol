"""Error contract for API clients: JSON {detail, code}, CORS, no user data leaks."""

import logging
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from server.app import create_app
from server.provider import ProviderError

ORIGIN = "https://ift-1.brojs.ru"
SECRET = "Секретная реплика про бюджет 4815162342"
RUN = {
    "requestId": "start",
    "transcript": SECRET,
    "participants": ["Анна"],
    "timeZone": "Europe/Moscow",
    "meetingDate": "2026-12-11",
    "mode": "manual",
}


class ErrorContractTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "errors.sqlite3"

    def app(self, **env):
        settings = {
            "REPLICA_AUTH": "",
            "REPLICA_LEGACY_SESSION": "",
            "REPLICA_CORS_ORIGINS": ORIGIN,
            "REPLICA_MAX_LIVE_RUNS_PER_HOUR": "",
            **env,
        }
        with patch.dict(os.environ, settings):
            return create_app(self.path)

    def client(self, app):
        client = TestClient(app, base_url="https://localhost", raise_server_exceptions=False)
        token = client.get("/api/session").json().get("sessionToken")
        if token:
            client.headers["X-Replica-Session"] = token
        client.headers["Origin"] = ORIGIN
        return client

    def assert_error(self, response, status, code):
        self.assertEqual(response.status_code, status, response.text)
        self.assertTrue(response.headers["content-type"].startswith("application/json"))
        body = response.json()
        self.assertEqual(body["code"], code)
        self.assertIsInstance(body["detail"], str)
        self.assertNotIn(SECRET, response.text)
        self.assertNotIn("Traceback", response.text)
        self.assertEqual(response.headers.get("access-control-allow-origin"), ORIGIN)
        return body

    def test_unhandled_exception_is_json_with_cors_and_no_user_data_in_logs(self):
        client = self.client(self.app())
        failure = RuntimeError(f"database is locked while saving {SECRET}")
        with (
            patch("server.store.Store.start", side_effect=failure),
            self.assertLogs("replica.api", level="ERROR") as logs,
        ):
            response = client.post("/api/runs", json=RUN)
        body = self.assert_error(response, 500, "internal")
        self.assertEqual(body["requestId"], response.headers["x-request-id"])
        output = "\n".join(logs.output)
        self.assertIn("RuntimeError", output)
        self.assertNotIn(SECRET, output)
        self.assertNotIn("database is locked", output)

    def test_http_errors_are_russian_json(self):
        client = self.client(self.app())
        self.assertEqual(self.assert_error(client.get("/api/nope"), 404, "not_found")["detail"], "Не найдено.")
        self.assert_error(client.delete("/api/tasks"), 405, "method_not_allowed")
        bad_host = TestClient(self.app(), base_url="https://evil.example")
        response = bad_host.get("/api/health")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["code"], "invalid_host")

    def test_validation_lists_fields_without_echoing_input(self):
        client = self.client(self.app())
        response = client.post("/api/runs", json=dict(RUN, meetingDate="11.12.2026", mode="auto"))
        body = self.assert_error(response, 422, "validation")
        self.assertEqual(body["fields"]["meetingDate"], "Требуется календарная дата ГГГГ-ММ-ДД.")
        self.assertEqual(body["fields"]["mode"], "Недопустимое значение.")
        broken = client.post(
            "/api/runs", content="{" + SECRET, headers={"Content-Type": "application/json"}
        )
        self.assert_error(broken, 422, "validation")

    def test_flow_errors_carry_default_codes(self):
        client = self.client(self.app())
        self.assert_error(client.get("/api/runs/missing"), 404, "not_found")
        run = client.post("/api/runs", json=RUN).json()
        stale = client.post(f"/api/runs/{run['runId']}/answer", json={
            "requestId": "a", "expectedRevision": 7, "actionId": run["actions"][0]["id"],
            "title": "T", "assignee": None, "dueDate": None})
        self.assert_error(stale, 409, "conflict")
        self.assert_error(
            client.post("/api/runs", content="x", headers={"Content-Type": "text/plain"}),
            415, "unsupported_media_type",
        )
        anonymous = TestClient(self.app(), base_url="https://localhost")
        self.assert_error(anonymous.get("/api/tasks", headers={"Origin": ORIGIN}), 401, "unauthenticated")

    def test_team_mode_auth_errors(self):
        app = self.app(REPLICA_AUTH="1")
        client = TestClient(app, base_url="https://localhost", headers={"Origin": ORIGIN})
        self.assert_error(client.get("/api/auth/me"), 401, "unauthenticated")
        owner = client.post("/api/auth/register", json={
            "email": "o@example.com", "password": "long enough pass", "name": "О", "teamName": "Т"})
        invite = client.post(
            "/api/team/invites", json={"role": "viewer"},
            headers={"X-Replica-Session": owner.json()["sessionToken"]},
        ).json()
        viewer = client.post(f"/api/invites/{invite['token']}/accept", json={
            "email": "v@example.com", "password": "long enough pass", "name": "В"}).json()
        self.assert_error(
            client.post("/api/runs", json=RUN, headers={"X-Replica-Session": viewer["sessionToken"]}),
            403, "forbidden",
        )
        for _ in range(5):
            client.post("/api/auth/login", json={"email": "o@example.com", "password": "wrong-password"})
        limited = client.post("/api/auth/login", json={"email": "o@example.com", "password": "x" * 12})
        body = self.assert_error(limited, 429, "rate_limited")
        self.assertEqual(limited.headers["retry-after"], str(body["retryAfter"]))
        self.assertIn("Retry-After", limited.headers["access-control-expose-headers"])

    def test_provider_errors_map_to_public_codes(self):
        cases = {
            "provider_timeout": 504,
            "provider_quota": 429,
            "provider_auth": 503,
            "provider_bad_output": 503,
            "provider_unavailable": 503,
        }
        client = self.client(self.app())
        for index, (code, status) in enumerate(cases.items()):
            failure = ProviderError("GigaChat: HTTP 429 (генерация).", code)
            with (
                self.subTest(code=code),
                patch("server.provider.analyze", side_effect=failure),
                self.assertLogs("replica.api", level="WARNING") as logs,
            ):
                response = client.post("/api/runs", json=dict(RUN, mode="live", requestId=f"live-{index}"))
                body = self.assert_error(response, status, code)
                self.assertNotIn("HTTP", body["detail"])
                self.assertNotIn("GigaChat: ", body["detail"])
                if status == 429:
                    self.assertEqual(response.headers["retry-after"], "60")
                self.assertNotIn(SECRET, "\n".join(logs.output))

    def test_live_quota_is_per_team_refunded_on_provider_failure(self):
        app = self.app(REPLICA_MAX_LIVE_RUNS_PER_HOUR="1")
        client = self.client(app)
        failure = ProviderError("GigaChat: истекло время ожидания (генерация).", "provider_timeout")
        with patch("server.provider.analyze", side_effect=failure):
            self.assertEqual(
                client.post("/api/runs", json=dict(RUN, mode="live", requestId="l1")).status_code, 504
            )
        analysis = {"decisions": [], "openQuestions": [], "actions": []}
        with patch("server.provider.analyze", return_value=analysis):
            ok = client.post("/api/runs", json=dict(RUN, mode="live", requestId="l2"))
            self.assertEqual(ok.status_code, 200, ok.text)
            limited = client.post("/api/runs", json=dict(RUN, mode="live", requestId="l3"))
            body = self.assert_error(limited, 429, "live_quota_exceeded")
            self.assertGreater(body["retryAfter"], 0)
            self.assertEqual(limited.headers["retry-after"], str(body["retryAfter"]))
            # Another workspace has its own hourly quota.
            other = self.client(app)
            self.assertEqual(
                other.post("/api/runs", json=dict(RUN, mode="live", requestId="l4")).status_code, 200
            )


if __name__ == "__main__":
    logging.basicConfig()
    unittest.main()
