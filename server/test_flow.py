import concurrent.futures
import threading
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from server.app import create_app


class FlowTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "flow.db"
        self.client = TestClient(create_app(self.path), base_url="http://localhost")
        self.client.get("/api/session")
        self.input = dict(
            requestId="start",
            transcript="Кира подготовит смету.\nОбновить макет.",
            participants=["Кира"],
            mode="manual",
            meetingDate="2026-12-11",
            timeZone="Europe/Moscow",
        )
        self.run = self.client.post("/api/runs", json=self.input).json()
        self.url = "/api/runs/" + self.run["runId"]
        self.answer = dict(
            actionId=self.run["actions"][0]["id"],
            requestId="answer",
            expectedRevision=1,
            title="Подготовить смету",
            assignee="Кира",
            dueDate="2026-12-15",
        )

    def test_reload_publish_receipt_and_isolation(self):
        self.assertEqual(
            self.run, self.client.post("/api/runs", json=self.input).json()
        )
        edited = self.client.post(self.url + "/answer", json=self.answer)
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()["revision"], 2)
        restarted = TestClient(create_app(self.path), base_url="http://localhost")
        restarted.cookies.update(self.client.cookies)
        self.assertEqual(restarted.get(self.url).json(), edited.json())
        self.assertEqual(
            restarted.post(self.url + "/answer", json=self.answer).json(), edited.json()
        )
        publish = dict(
            requestId="publish",
            expectedRevision=2,
            proposalIds=[self.answer["actionId"]],
        )
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            responses = list(
                pool.map(
                    lambda _: restarted.post(self.url + "/publish", json=publish),
                    range(2),
                )
            )
        self.assertEqual([x.status_code for x in responses], [200, 200])
        self.assertEqual(responses[0].json(), responses[1].json())
        tasks = restarted.get("/api/tasks").json()["tasks"]
        self.assertEqual(len(tasks), 1)
        self.assertEqual(tasks[0]["quote"], self.input["transcript"].splitlines()[0])
        self.assertEqual(tasks[0]["assignmentState"], "pending")
        self.assertIsNone(restarted.get(self.url).json()["actions"][1]["taskId"])
        outsider = TestClient(create_app(self.path), base_url="http://localhost")
        outsider.get("/api/session")
        self.assertEqual(outsider.get(self.url).status_code, 404)
        self.assertEqual(outsider.get("/api/tasks").json()["tasks"], [])

    def test_stale_partial_and_invalid(self):
        self.assertEqual(
            self.client.post(
                self.url + "/answer", json=dict(self.answer, expectedRevision=0)
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.post(
                self.url + "/answer", json=dict(self.answer, assignee="Чужой")
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                self.url + "/answer", json=dict(self.answer, dueDate="2026-02-31")
            ).status_code,
            422,
        )
        missing = dict(
            requestId="multi",
            expectedRevision=1,
            proposalIds=[a["id"] for a in self.run["actions"]],
        )
        self.assertEqual(
            self.client.post(self.url + "/publish", json=missing).status_code, 422
        )
        self.assertEqual(self.client.get("/api/tasks").json()["tasks"], [])
        edit = self.client.post(
            self.url + "/answer", json=dict(self.answer, dueDate=None)
        )
        self.assertEqual(edit.status_code, 200)
        self.assertEqual(edit.json()["actions"][0]["origins"]["assignee"], "manual")
        self.assertEqual(
            self.client.post(self.url + "/answer", json=self.answer).status_code, 409
        )

    def test_in_progress_start_can_be_replayed_after_acknowledgement(self):
        from unittest.mock import patch
        from server.app import build_run

        entered, release = threading.Event(), threading.Event()
        command = dict(self.input, requestId="slow-start")

        def delayed(body):
            entered.set()
            if not release.wait(5):
                raise TimeoutError("test timed out waiting for release")
            return build_run(body)

        with (
            patch("server.app.build_run", side_effect=delayed),
            concurrent.futures.ThreadPoolExecutor(1) as pool,
        ):
            first = pool.submit(self.client.post, "/api/runs", json=command)
            try:
                self.assertTrue(entered.wait(5))
                retry = self.client.post("/api/runs", json=command)
                self.assertEqual(retry.status_code, 425)
            finally:
                release.set()
            initial = first.result()
        self.assertEqual(initial.status_code, 200)
        self.assertEqual(
            self.client.post("/api/runs", json=command).json(), initial.json()
        )

    def test_external_https_host_origin_and_secure_cookie(self):
        from unittest.mock import patch

        with patch.dict(
            "os.environ",
            {
                "REPLICA_ALLOWED_HOSTS": "replica.readmepls.ru",
                "REPLICA_SECURE_COOKIES": "1",
            },
            clear=False,
        ):
            client = TestClient(
                create_app(self.path), base_url="https://replica.readmepls.ru"
            )
            sess = client.get("/api/session")
            self.assertEqual(sess.status_code, 200)
            self.assertIn("Secure", sess.headers.get("set-cookie", ""))

            bad_scheme = client.post(
                "/api/runs",
                json=dict(self.input, requestId="bad-scheme"),
                headers={"Origin": "http://replica.readmepls.ru"},
            )
            self.assertEqual(bad_scheme.status_code, 403)

            bad_origin = client.post(
                "/api/runs",
                json=dict(self.input, requestId="bad-origin"),
                headers={"Origin": "https://evil.example"},
            )
            self.assertEqual(bad_origin.status_code, 403)

            ok = client.post(
                "/api/runs",
                json=dict(self.input, requestId="https-ok"),
                headers={"Origin": "https://replica.readmepls.ru"},
            )
            self.assertEqual(ok.status_code, 200, ok.text)

            bad_host = TestClient(create_app(self.path), base_url="https://evil.example")
            self.assertEqual(bad_host.get("/api/health").status_code, 400)

        with patch.dict("os.environ", {"REPLICA_ALLOWED_HOSTS": "*"}, clear=False):
            with self.assertRaises(ValueError):
                create_app(self.path)

    def test_unified_workspace_tasks_questions_sources_agendas_and_seed(self):
        from unittest.mock import patch

        # Seed demo data idempotently and verify meetings/sources/tasks/questions/agendas
        seed1 = self.client.post("/api/demo/seed", json={})
        self.assertEqual(seed1.status_code, 200)
        seed2 = self.client.post("/api/demo/seed", json={})
        self.assertEqual(seed2.status_code, 200)

        meetings = self.client.get("/api/runs").json()["meetings"]
        self.assertGreaterEqual(len(meetings), 4)

        source = self.client.get("/api/sources/m1/segments/t1-s")
        self.assertEqual(source.status_code, 200)
        self.assertEqual(source.json()["segmentId"], "t1-s")
        self.assertEqual(len(source.json()["linkedTasks"]), 1)
        self.assertEqual(self.client.get("/api/sources/m1/segments/missing").status_code, 404)

        # Wrong actor cannot accept t1 (assigned to Анна)
        wrong_actor = self.client.post(
            "/api/tasks/t1",
            json={
                "requestId": "acc-wrong",
                "expectedRevision": 1,
                "actor": "Олег",
                "patch": {"assignmentState": "accepted"},
            },
        )
        self.assertEqual(wrong_actor.status_code, 403)

        # Right actor accepts t1; replay returns identical response; stale revision returns 409
        accept_body = {
            "requestId": "acc-anna",
            "expectedRevision": 1,
            "actor": "Анна",
            "patch": {"assignmentState": "accepted"},
        }
        accepted = self.client.post("/api/tasks/t1", json=accept_body)
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.assertEqual(accepted.json()["assignmentState"], "accepted")
        self.assertEqual(accepted.json()["revision"], 2)
        self.assertEqual(
            self.client.post("/api/tasks/t1", json=accept_body).json(), accepted.json()
        )
        self.assertEqual(
            self.client.post(
                "/api/tasks/t1",
                json={
                    "requestId": "acc-stale",
                    "expectedRevision": 1,
                    "actor": "Анна",
                    "patch": {"status": "in_progress"},
                },
            ).status_code,
            409,
        )

        # Transition todo -> in_progress -> done
        started = self.client.post(
            "/api/tasks/t1",
            json={
                "requestId": "start-t1",
                "expectedRevision": 2,
                "actor": "Анна",
                "patch": {"status": "in_progress"},
            },
        )
        self.assertEqual(started.status_code, 200)
        self.assertEqual(started.json()["status"], "in_progress")

        # Close and reopen question q1
        closed_q = self.client.post(
            "/api/questions/q1",
            json={"requestId": "close-q1", "expectedRevision": 1, "status": "closed"},
        )
        self.assertEqual(closed_q.status_code, 200)
        self.assertEqual(closed_q.json()["status"], "closed")
        self.assertEqual(closed_q.json()["revision"], 2)

        # Save new agenda and detect conflict
        saved_agenda = self.client.post(
            "/api/agendas",
            json={
                "requestId": "ag-1",
                "expectedRevision": 0,
                "id": "ag-test",
                "title": "Новая планёрка",
                "date": "2026-12-15",
                "budgetMinutes": "25",
                "items": [
                    {
                        "id": "it-1",
                        "title": "Обсудить смету",
                        "lead": "Анна",
                        "minutes": "10",
                        "ref": {"kind": "task", "id": "t1", "meetingId": "m1"},
                    }
                ],
            },
        )
        self.assertEqual(saved_agenda.status_code, 200, saved_agenda.text)
        self.assertEqual(saved_agenda.json()["revision"], 1)
        self.assertEqual(
            self.client.post(
                "/api/agendas",
                json={
                    "requestId": "ag-stale",
                    "expectedRevision": 0,
                    "id": "ag-test",
                    "title": "Конфликт",
                    "date": "2026-12-15",
                    "budgetMinutes": "25",
                    "items": [],
                },
            ).status_code,
            409,
        )

        # Shared workspace lets two different browser cookies see the same tasks
        with patch.dict("os.environ", {"REPLICA_SHARED_WORKSPACE": "1"}, clear=False):
            app = create_app(self.path)
            c1 = TestClient(app, base_url="http://localhost")
            c2 = TestClient(app, base_url="http://localhost")
            c1.get("/api/session")
            c2.get("/api/session")
            c1.post("/api/demo/seed", json={})
            self.assertEqual(len(c2.get("/api/tasks").json()["tasks"]), 5)

    def test_assignee_can_reopen_completed_task(self):
        self.assertEqual(self.client.post("/api/demo/seed", json={}).status_code, 200)

        def move(request_id, revision, status, actor="Олег"):
            return self.client.post(
                "/api/tasks/t5",
                json={
                    "requestId": request_id,
                    "expectedRevision": revision,
                    "actor": actor,
                    "patch": {"status": status},
                },
            )

        self.assertEqual(move("reopen-wrong", 1, "in_progress", "Анна").status_code, 403)
        self.assertEqual(move("reopen-todo", 1, "todo").status_code, 409)
        reopened = move("reopen-t5", 1, "in_progress")
        self.assertEqual(reopened.status_code, 200, reopened.text)
        self.assertEqual(reopened.json()["status"], "in_progress")
        self.assertEqual(reopened.json()["revision"], 2)
        self.assertEqual(move("reopen-t5", 1, "in_progress").json(), reopened.json())
        finished = move("finish-t5", 2, "done")
        self.assertEqual(finished.status_code, 200, finished.text)
        self.assertEqual(finished.json()["status"], "done")
        self.assertEqual(finished.json()["revision"], 3)

    def test_cors_preflight_headers_samesite_and_header_session_auth(self):
        from unittest.mock import patch

        for bad in (
            "*",
            "https://ift-1.brojs.ru:443",
            "https://ift-1.brojs.ru/app",
            "https://ift-1.brojs.ru:",
            "https://bad..host.ru",
            "http://ift-1.brojs.ru:8080",
            "http://localhost",
            "https://*.brojs.ru",
        ):
            with patch.dict("os.environ", {"REPLICA_CORS_ORIGINS": bad}, clear=False):
                with self.assertRaises(ValueError, msg=f"expected ValueError for {bad!r}"):
                    create_app(self.path)

        env = {
            "REPLICA_ALLOWED_HOSTS": "replica.readmepls.ru",
            "REPLICA_SECURE_COOKIES": "1",
            "REPLICA_CORS_ORIGINS": "https://ift-1.brojs.ru,http://localhost:5174",
        }
        with patch.dict("os.environ", env, clear=False):
            app = create_app(self.path)
            client = TestClient(app, base_url="https://replica.readmepls.ru")
            origin = "https://ift-1.brojs.ru"

            # Disallowed and missing Origin on OPTIONS preflight -> 403 JSON
            bad_opt = client.options("/api/runs", headers={"Origin": "https://evil.example"})
            self.assertEqual(bad_opt.status_code, 403)
            self.assertNotIn("access-control-allow-origin", bad_opt.headers)
            missing_opt = client.options("/api/runs")
            self.assertEqual(missing_opt.status_code, 403)

            # Allowed Origin on OPTIONS preflight -> 204 with exact headers
            preflight = client.options("/api/runs", headers={"Origin": origin})
            self.assertEqual(preflight.status_code, 204)
            self.assertEqual(preflight.headers.get("access-control-allow-origin"), origin)
            self.assertEqual(preflight.headers.get("access-control-allow-credentials"), "true")
            self.assertEqual(preflight.headers.get("access-control-allow-methods"), "GET, POST, PATCH, DELETE, OPTIONS")
            self.assertEqual(
                preflight.headers.get("access-control-allow-headers"),
                "Content-Type, X-Replica-Session, X-Request-Id",
            )
            self.assertEqual(preflight.headers.get("access-control-max-age"), "600")
            self.assertEqual(preflight.headers.get("vary"), "Origin")

            # Unauthenticated GET returns 401 WITH CORS headers (not duplicated)
            unauth = client.get("/api/runs", headers={"Origin": origin})
            self.assertEqual(unauth.status_code, 401)
            self.assertEqual(unauth.headers.get_list("access-control-allow-origin"), [origin])
            self.assertEqual(unauth.headers.get_list("access-control-allow-credentials"), ["true"])
            self.assertEqual(unauth.headers.get_list("vary"), ["Origin"])

            # GET /api/session mints token and sets SameSite=None; Secure cookie
            sess = client.get("/api/session", headers={"Origin": origin})
            self.assertEqual(sess.status_code, 200)
            body = sess.json()
            self.assertTrue(body["ok"])
            token = body["sessionToken"]
            self.assertRegex(token, r"^[0-9a-f]{64}$")
            cookie_header = sess.headers.get("set-cookie", "")
            self.assertIn("Secure", cookie_header)
            self.assertIn("SameSite=none", cookie_header.lower().replace("samesite=", "SameSite="))
            self.assertEqual(sess.headers.get_list("access-control-allow-origin"), [origin])

            # Cookie-less client authenticates via X-Replica-Session header across POST and GET
            header_client = TestClient(app, base_url="https://replica.readmepls.ru")
            header_client.cookies.clear()
            created = header_client.post(
                "/api/runs",
                json=dict(self.input, requestId="cors-header-run"),
                headers={"Origin": origin, "X-Replica-Session": token},
            )
            self.assertEqual(created.status_code, 200, created.text)
            self.assertEqual(created.headers.get_list("access-control-allow-origin"), [origin])
            self.assertEqual(created.headers.get_list("access-control-allow-credentials"), ["true"])
            run_id = created.json()["runId"]

            header_client.cookies.clear()
            fetched = header_client.get(
                f"/api/runs/{run_id}",
                headers={"Origin": origin, "X-Replica-Session": token},
            )
            self.assertEqual(fetched.status_code, 200, fetched.text)
            self.assertEqual(fetched.json()["runId"], run_id)
            self.assertEqual(fetched.headers.get_list("access-control-allow-origin"), [origin])

            # GET /api/session preserves valid X-Replica-Session token without cookies
            header_client.cookies.clear()
            reused = header_client.get(
                "/api/session",
                headers={"Origin": origin, "X-Replica-Session": token},
            )
            self.assertEqual(reused.status_code, 200)
            self.assertEqual(reused.json()["sessionToken"], token)

    def test_live_run_hourly_quota_guard(self):
        from unittest.mock import patch

        fake_analysis = {
            "decisions": [],
            "openQuestions": [],
            "actions": [
                {
                    "title": "Проверить смету",
                    "assignee": "Кира",
                    "dueDate": "2026-12-15",
                    "segmentId": "s1",
                }
            ],
        }
        env = {
            "REPLICA_MAX_LIVE_RUNS_PER_HOUR": "2",
            "REPLICA_CORS_ORIGINS": "https://ift-1.brojs.ru",
        }
        with (
            patch.dict("os.environ", env, clear=False),
            patch("server.provider.analyze", return_value=fake_analysis),
        ):
            client = TestClient(create_app(self.path), base_url="https://localhost")
            sess = client.get("/api/session")
            self.assertEqual(sess.status_code, 200)
            cookie_hdr = sess.headers.get("set-cookie", "").lower()
            self.assertIn("secure", cookie_hdr)
            self.assertIn("samesite=none", cookie_hdr)
            live1 = dict(self.input, mode="live", requestId="live-1")
            live2 = dict(self.input, mode="live", requestId="live-2")
            live3 = dict(self.input, mode="live", requestId="live-3")

            r1 = client.post("/api/runs", json=live1)
            self.assertEqual(r1.status_code, 200, r1.text)
            r2 = client.post("/api/runs", json=live2)
            self.assertEqual(r2.status_code, 200, r2.text)

            # Idempotent replay of an earlier live run does not consume quota
            replay1 = client.post("/api/runs", json=live1)
            self.assertEqual(replay1.status_code, 200)
            self.assertEqual(replay1.json()["runId"], r1.json()["runId"])

            # Third distinct live run within the hour hits 429 with CORS headers
            r3 = client.post(
                "/api/runs",
                json=live3,
                headers={"Origin": "https://ift-1.brojs.ru"},
            )
            self.assertEqual(r3.status_code, 429)
            self.assertEqual(r3.json().get("code"), "live_quota_exceeded")
            self.assertEqual(
                r3.headers.get("access-control-allow-origin"), "https://ift-1.brojs.ru"
            )

            # Manual mode remains available after live quota is exhausted
            manual = client.post(
                "/api/runs", json=dict(self.input, mode="manual", requestId="manual-ok")
            )
            self.assertEqual(manual.status_code, 200, manual.text)

    def test_person_names_are_case_insensitive_across_run_edit_and_task_updates(self):
        run_resp = self.client.post(
            "/api/runs",
            json={
                "requestId": "case-run",
                "transcript": "АННА: Отправлю смету завтра.",
                "participants": ["Анна", "АННА", "Олег"],
                "mode": "manual",
                "meetingDate": "2026-12-15",
                "timeZone": "Europe/Moscow",
            },
        )
        self.assertEqual(run_resp.status_code, 200, run_resp.text)
        run = run_resp.json()
        self.assertEqual(run["participants"], ["Анна", "Олег"])
        self.assertEqual(run["segments"][0]["speaker"], "Анна")

        action_id = run["actions"][0]["id"]
        edited = self.client.post(
            f"/api/runs/{run['runId']}/answer",
            json={
                "requestId": "case-answer",
                "expectedRevision": 1,
                "actionId": action_id,
                "title": "Отправить смету",
                "assignee": "АННА",
                "dueDate": "2026-12-17",
            },
        )
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()["actions"][0]["assignee"], "Анна")

        caps_run = self.client.post(
            "/api/runs",
            json={
                "requestId": "caps-run",
                "transcript": "АННА: Подготовить отчёт.",
                "participants": ["АННА"],
                "mode": "manual",
                "meetingDate": "2026-12-15",
                "timeZone": "Europe/Moscow",
            },
        ).json()
        caps_action = caps_run["actions"][0]["id"]
        self.assertEqual(
            self.client.post(
                f"/api/runs/{caps_run['runId']}/answer",
                json={
                    "requestId": "caps-answer",
                    "expectedRevision": 1,
                    "actionId": caps_action,
                    "title": "Подготовить отчёт",
                    "assignee": "АННА",
                    "dueDate": "2026-12-17",
                },
            ).status_code,
            200,
        )
        published = self.client.post(
            f"/api/runs/{caps_run['runId']}/publish",
            json={
                "requestId": "caps-publish",
                "expectedRevision": 2,
                "proposalIds": [caps_action],
            },
        ).json()
        task_id = published["taskIds"][0]

        accepted = self.client.post(
            f"/api/tasks/{task_id}",
            json={
                "requestId": "caps-accept",
                "expectedRevision": 1,
                "actor": "Анна",
                "patch": {"assignmentState": "accepted"},
            },
        )
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.assertEqual(accepted.json()["assignmentState"], "accepted")

    def test_manual_action_dismiss_restore_and_reopen_after_publish(self):
        # Dismiss second AI proposal so only first remains active
        second_id = self.run["actions"][1]["id"]
        dismissed = self.client.post(
            f"{self.url}/actions/{second_id}/dismiss",
            json={"requestId": "dismiss-2", "expectedRevision": 1, "dismissed": True},
        )
        self.assertEqual(dismissed.status_code, 200, dismissed.text)
        self.assertTrue(dismissed.json()["actions"][1]["dismissed"])
        self.assertEqual(dismissed.json()["revision"], 2)

        # Idempotent replay returns exact same state
        self.assertEqual(
            self.client.post(
                f"{self.url}/actions/{second_id}/dismiss",
                json={"requestId": "dismiss-2", "expectedRevision": 1, "dismissed": True},
            ).json(),
            dismissed.json(),
        )

        # Dismissed action cannot be edited or published
        self.assertEqual(
            self.client.post(
                self.url + "/answer",
                json=dict(self.answer, actionId=second_id, requestId="edit-dismissed", expectedRevision=2),
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.post(
                self.url + "/publish",
                json={"requestId": "pub-dismissed", "expectedRevision": 2, "proposalIds": [second_id]},
            ).status_code,
            422,
        )

        # Add manual action without transcript segment
        added = self.client.post(
            f"{self.url}/actions",
            json={
                "requestId": "add-manual",
                "expectedRevision": 2,
                "title": "Проверить договор с юристами",
                "assignee": "Кира",
                "dueDate": "2026-12-20",
            },
        )
        self.assertEqual(added.status_code, 200, added.text)
        manual_action = added.json()["actions"][-1]
        self.assertEqual(manual_action["segmentId"], "")
        self.assertEqual(manual_action["quote"], "")
        self.assertEqual(manual_action["origins"]["title"], "manual")

        # Save first action & publish both active actions -> phase becomes published
        rev = added.json()["revision"]
        saved = self.client.post(
            self.url + "/answer",
            json=dict(self.answer, requestId="save-1", expectedRevision=rev),
        )
        self.assertEqual(saved.status_code, 200, saved.text)
        pub = self.client.post(
            self.url + "/publish",
            json={
                "requestId": "pub-both",
                "expectedRevision": saved.json()["revision"],
                "proposalIds": [self.run["actions"][0]["id"], manual_action["id"]],
            },
        )
        self.assertEqual(pub.status_code, 200, pub.text)
        self.assertEqual(pub.json()["run"]["phase"], "published")

        # GET /api/runs excludes dismissed action from actionCount
        listed = [m for m in self.client.get("/api/runs").json()["meetings"] if m["runId"] == self.run["runId"]][0]
        self.assertEqual(listed["actionCount"], 2)
        self.assertEqual(listed["publishedCount"], 2)

        # Restore dismissed action EVEN AFTER published -> reopens checkpoint cleanly so it can be edited & published!
        restored = self.client.post(
            f"{self.url}/actions/{second_id}/dismiss",
            json={
                "requestId": "restore-2",
                "expectedRevision": pub.json()["run"]["revision"],
                "dismissed": False,
            },
        )
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertNotIn("dismissed", restored.json()["actions"][1])
        self.assertEqual(restored.json()["phase"], "awaiting_clarification")

        edited2 = self.client.post(
            self.url + "/answer",
            json={
                "requestId": "edit-restored",
                "expectedRevision": restored.json()["revision"],
                "actionId": second_id,
                "title": "Обновить макет баннера",
                "assignee": "Кира",
                "dueDate": "2026-12-22",
            },
        )
        self.assertEqual(edited2.status_code, 200, edited2.text)
        pub2 = self.client.post(
            self.url + "/publish",
            json={
                "requestId": "pub-restored",
                "expectedRevision": edited2.json()["revision"],
                "proposalIds": [second_id],
            },
        )
        self.assertEqual(pub2.status_code, 200, pub2.text)
        self.assertEqual(pub2.json()["run"]["phase"], "published")
        self.assertEqual(len(self.client.get("/api/tasks").json()["tasks"]), 3)

    def test_decisions_and_questions_crud_sync_with_followup(self):
        # Add, edit, delete decision
        d_add = self.client.post(
            f"{self.url}/decisions",
            json={"requestId": "d1", "expectedRevision": 1, "text": "Запускаем в пятницу", "segmentId": "s1"},
        )
        self.assertEqual(d_add.status_code, 200, d_add.text)
        dec_id = d_add.json()["decisions"][0]["id"]
        d_edit = self.client.patch(
            f"{self.url}/decisions/{dec_id}",
            json={"requestId": "d2", "expectedRevision": d_add.json()["revision"], "text": "Запускаем в понедельник"},
        )
        self.assertEqual(d_edit.status_code, 200, d_edit.text)
        self.assertEqual(d_edit.json()["decisions"][0]["text"], "Запускаем в понедельник")
        d_del = self.client.delete(
            f"{self.url}/decisions/{dec_id}",
            params={"expectedRevision": d_edit.json()["revision"], "requestId": "d3"},
        )
        self.assertEqual(d_del.status_code, 200, d_del.text)
        self.assertEqual(d_del.json()["decisions"], [])

        # Add two questions, delete noise before publish, edit remaining
        q1_res = self.client.post(
            f"{self.url}/questions",
            json={"requestId": "q1", "expectedRevision": d_del.json()["revision"], "text": "Какой бюджет?", "segmentId": "s1"},
        )
        self.assertEqual(q1_res.status_code, 200, q1_res.text)
        q1_id = q1_res.json()["openQuestions"][0]["id"]
        q2_res = self.client.post(
            f"{self.url}/questions",
            json={"requestId": "q2", "expectedRevision": q1_res.json()["revision"], "text": "Шум от AI"},
        )
        q2_id = q2_res.json()["openQuestions"][1]["id"]
        q2_del = self.client.delete(
            f"{self.url}/questions/{q2_id}",
            params={"expectedRevision": q2_res.json()["revision"], "requestId": "q3"},
        )
        self.assertEqual(q2_del.status_code, 200, q2_del.text)
        self.assertEqual(len(q2_del.json()["openQuestions"]), 1)

        # Publish one action -> only q1 enters /api/questions
        saved = self.client.post(
            self.url + "/answer",
            json=dict(self.answer, requestId="a-q", expectedRevision=q2_del.json()["revision"]),
        )
        pub = self.client.post(
            self.url + "/publish",
            json={"requestId": "p-q", "expectedRevision": saved.json()["revision"], "proposalIds": [self.answer["actionId"]]},
        )
        self.assertEqual(pub.status_code, 200, pub.text)
        questions = self.client.get("/api/questions").json()["questions"]
        self.assertEqual([q["id"] for q in questions], [q1_id])
        self.assertEqual(questions[0]["text"], "Какой бюджет?")

        # Post-publish edit and delete sync with /api/questions
        q1_upd = self.client.patch(
            f"{self.url}/questions/{q1_id}",
            json={"requestId": "q4", "expectedRevision": pub.json()["run"]["revision"], "text": "Уточнить финальный бюджет"},
        )
        self.assertEqual(q1_upd.status_code, 200, q1_upd.text)
        self.assertEqual(
            self.client.get("/api/questions").json()["questions"][0]["text"],
            "Уточнить финальный бюджет",
        )
        q3_add = self.client.post(
            f"{self.url}/questions",
            json={"requestId": "q5", "expectedRevision": q1_upd.json()["revision"], "text": "Новый вопрос после публикации"},
        )
        self.assertEqual(q3_add.status_code, 200, q3_add.text)
        self.assertEqual(len(self.client.get("/api/questions").json()["questions"]), 2)
        q1_rm = self.client.delete(
            f"{self.url}/questions/{q1_id}",
            params={"expectedRevision": q3_add.json()["revision"], "requestId": "q6"},
        )
        self.assertEqual(q1_rm.status_code, 200, q1_rm.text)
        self.assertEqual(len(self.client.get("/api/questions").json()["questions"]), 1)

    def test_manual_task_create_edit_reject_reason_back_to_todo_archive_and_activity(self):
        # Create manual task assigned to another person -> pending
        created = self.client.post(
            "/api/tasks",
            json={
                "requestId": "manual-t1",
                "actor": "Олег",
                "title": "Сверить тарифы с контрагентом",
                "assignee": "Анна",
                "dueDate": "2026-12-23",
                "notes": "Уточнить скидку за год",
                "externalRef": {"provider": "linear", "key": "REP-42", "url": "https://linear.app/rep/issue/REP-42"},
            },
        )
        self.assertEqual(created.status_code, 200, created.text)
        task = created.json()
        self.assertEqual(task["assignmentState"], "pending")
        self.assertEqual(task["meetingId"], "manual")
        self.assertEqual(task["notes"], "Уточнить скидку за год")
        self.assertEqual(task["externalRef"]["key"], "REP-42")
        self.assertEqual(task["activity"][0]["type"], "created")
        # Idempotent replay
        self.assertEqual(
            self.client.post(
                "/api/tasks",
                json={
                    "requestId": "manual-t1",
                    "actor": "Олег",
                    "title": "Сверить тарифы с контрагентом",
                    "assignee": "Анна",
                    "dueDate": "2026-12-23",
                    "notes": "Уточнить скидку за год",
                    "externalRef": {"provider": "linear", "key": "REP-42", "url": "https://linear.app/rep/issue/REP-42"},
                },
            ).json(),
            task,
        )

        # Reject with reason on a second task
        t2 = self.client.post(
            "/api/tasks",
            json={"requestId": "manual-t2", "actor": "Олег", "title": "Лишняя задача", "assignee": "Анна"},
        ).json()
        rej = self.client.post(
            f"/api/tasks/{t2['id']}",
            json={
                "requestId": "rej-t2",
                "expectedRevision": 1,
                "actor": "Анна",
                "patch": {"assignmentState": "rejected", "rejectionReason": "Этим занимается юридический отдел"},
            },
        )
        self.assertEqual(rej.status_code, 200, rej.text)
        self.assertEqual(rej.json()["rejectionReason"], "Этим занимается юридический отдел")
        self.assertEqual(rej.json()["activity"][-1]["type"], "rejected")

        # Accept first task -> todo -> in_progress -> todo -> done
        acc = self.client.post(
            f"/api/tasks/{task['id']}",
            json={"requestId": "acc-1", "expectedRevision": 1, "actor": "Анна", "patch": {"assignmentState": "accepted"}},
        )
        self.assertEqual(acc.status_code, 200, acc.text)
        in_prog = self.client.post(
            f"/api/tasks/{task['id']}",
            json={"requestId": "st-1", "expectedRevision": 2, "actor": "Анна", "patch": {"status": "in_progress"}},
        )
        self.assertEqual(in_prog.status_code, 200, in_prog.text)
        back_todo = self.client.post(
            f"/api/tasks/{task['id']}",
            json={"requestId": "st-2", "expectedRevision": 3, "actor": "Анна", "patch": {"status": "todo"}},
        )
        self.assertEqual(back_todo.status_code, 200, back_todo.text)
        self.assertEqual(back_todo.json()["status"], "todo")

        # Edit title, clear dueDate, update notes, and archive
        edited = self.client.post(
            f"/api/tasks/{task['id']}",
            json={
                "requestId": "edit-1",
                "expectedRevision": 4,
                "actor": "Анна",
                "patch": {"title": "Сверить тарифы (обновлено)", "dueDate": None, "notes": "Готово к подписи"},
            },
        )
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()["title"], "Сверить тарифы (обновлено)")
        self.assertIsNone(edited.json()["dueDate"])
        self.assertEqual(edited.json()["notes"], "Готово к подписи")

        archived = self.client.post(
            f"/api/tasks/{task['id']}",
            json={"requestId": "arch-1", "expectedRevision": 5, "actor": "Анна", "patch": {"archived": True}},
        )
        self.assertEqual(archived.status_code, 200, archived.text)
        self.assertTrue(archived.json()["archived"])
        types = [entry["type"] for entry in archived.json()["activity"]]
        self.assertEqual(types, ["created", "accepted", "status", "status", "edited", "archived"])

    def test_sources_search_linked_decisions_segment_links_and_create_question(self):
        # Add a decision to the run so linkedDecisions & segmentLinks cover all 3 entity types
        dec = self.client.post(
            f"{self.url}/decisions",
            json={"requestId": "src-dec", "expectedRevision": 1, "text": "Выбрали подрядчика А", "segmentId": "s1"},
        )
        self.assertEqual(dec.status_code, 200, dec.text)
        # Create a question directly from segment s1
        q_res = self.client.post(
            "/api/questions",
            json={
                "requestId": "src-q1",
                "meetingId": self.run["meetingId"],
                "meetingTitle": self.run["meetingTitle"],
                "segmentId": "s1",
                "quote": self.run["segments"][0]["text"],
                "text": "Нужен ли запасной подрядчик?",
            },
        )
        self.assertEqual(q_res.status_code, 200, q_res.text)
        self.assertEqual(q_res.json()["status"], "open")
        self.assertEqual(q_res.json()["source"]["segmentId"], "s1")

        # Create a manual task from segment s2
        t_res = self.client.post(
            "/api/tasks",
            json={
                "requestId": "src-t2",
                "actor": "Кира",
                "title": "Обновить макет баннера",
                "assignee": "Кира",
                "meetingId": self.run["meetingId"],
                "meetingTitle": self.run["meetingTitle"],
                "segmentId": "s2",
                "quote": self.run["segments"][1]["text"],
            },
        )
        self.assertEqual(t_res.status_code, 200, t_res.text)

        # GET /api/sources/{meetingId} includes linkedDecisions and segmentLinks
        src = self.client.get(f"/api/sources/{self.run['meetingId']}")
        self.assertEqual(src.status_code, 200, src.text)
        payload = src.json()
        self.assertEqual(len(payload["linkedDecisions"]), 1)
        self.assertEqual(payload["linkedDecisions"][0]["text"], "Выбрали подрядчика А")
        self.assertEqual(payload["segmentLinks"]["s1"], {"tasks": 0, "questions": 1, "decisions": 1})
        self.assertEqual(payload["segmentLinks"]["s2"], {"tasks": 1, "questions": 0, "decisions": 0})

        # Cross-meeting search finds matching segment
        found = self.client.get("/api/sources/search", params={"q": "смету"})
        self.assertEqual(found.status_code, 200, found.text)
        results = found.json()["results"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["meetingId"], self.run["meetingId"])
        self.assertEqual(results[0]["segmentId"], "s1")

        # Empty search returns []
        self.assertEqual(self.client.get("/api/sources/search", params={"q": "   "}).json()["results"], [])

    def test_question_close_answer_saved_digest_and_agenda_archive_delete(self):
        # Create and close question with answer
        q = self.client.post(
            "/api/questions",
            json={
                "requestId": "ans-q1",
                "meetingId": self.run["meetingId"],
                "text": "На какую дату переносим запуск?",
            },
        ).json()
        closed = self.client.post(
            f"/api/questions/{q['id']}",
            json={
                "requestId": "ans-q1-close",
                "expectedRevision": 1,
                "status": "closed",
                "answer": "Перенесли на 25 декабря по согласованию с клиентом",
            },
        )
        self.assertEqual(closed.status_code, 200, closed.text)
        self.assertEqual(closed.json()["status"], "closed")
        self.assertEqual(closed.json()["answer"], "Перенесли на 25 декабря по согласованию с клиентом")
        self.assertTrue(closed.json().get("closedAt"))

        # Digest save & latest restore
        self.assertIsNone(self.client.get("/api/followup/digest/latest").json()["digest"])
        generated = self.client.post(
            "/api/followup/digest",
            json={"asOfDate": "2026-12-18", "mode": "manual"},
        )
        self.assertEqual(generated.status_code, 200, generated.text)
        self.assertTrue(generated.json().get("savedAt"))
        restored = self.client.get("/api/followup/digest/latest").json()["digest"]
        self.assertEqual(restored["headline"], generated.json()["headline"])
        self.assertEqual(restored["savedAt"], generated.json()["savedAt"])

        # Agenda archive and delete
        ag = self.client.post(
            "/api/agendas",
            json={
                "requestId": "ag-save-1",
                "expectedRevision": 0,
                "id": "ag-del-1",
                "title": "Еженедельный синк",
                "date": "2026-12-23",
                "budgetMinutes": "30",
                "items": [{"id": "i1", "title": "Статус сметы", "lead": "Кира", "minutes": "10"}],
            },
        )
        self.assertEqual(ag.status_code, 200, ag.text)
        arch = self.client.patch("/api/agendas/ag-del-1", json={"archived": True})
        self.assertEqual(arch.status_code, 200, arch.text)
        self.assertTrue(arch.json()["archived"])
        deleted = self.client.delete("/api/agendas/ag-del-1")
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(self.client.get("/api/agendas/ag-del-1").status_code, 404)

    def test_external_ref_url_validation_case_insensitive_json_and_task_agenda_invariants(self):
        # Content-Type matching is case- and whitespace-insensitive
        mixed_ct = self.client.post(
            "/api/tasks",
            content=(
                '{"requestId":"ct-1","actor":"Кира","title":"Проверить заголовок",'
                '"assignee":"Кира","externalRef":{"provider":"linear","key":"L-1","url":"https://linear.app/t/1"}}'
            ),
            headers={"Content-Type": " Application/JSON ; charset=utf-8"},
        )
        self.assertEqual(mixed_ct.status_code, 200, mixed_ct.text)
        task = mixed_ct.json()

        # Unsafe ExternalRef.url schemes rejected on create and update
        for bad_url in ("javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "ftp://example.com/x"):
            bad_create = self.client.post(
                "/api/tasks",
                json={
                    "requestId": f"bad-url-{bad_url[:4]}",
                    "actor": "Кира",
                    "title": "Плохая ссылка",
                    "externalRef": {"url": bad_url},
                },
            )
            self.assertEqual(bad_create.status_code, 422, bad_create.text)
            bad_update = self.client.post(
                f"/api/tasks/{task['id']}",
                json={
                    "requestId": f"bad-upd-{bad_url[:4]}",
                    "expectedRevision": task["revision"],
                    "actor": "Кира",
                    "patch": {"externalRef": {"url": bad_url}},
                },
            )
            self.assertEqual(bad_update.status_code, 422, bad_update.text)

        # No-op null patches must NOT bump revision
        for idx, noop_patch in enumerate(({"title": None}, {"archived": None}, {"dueDate": None}, {"notes": None})):
            noop = self.client.post(
                f"/api/tasks/{task['id']}",
                json={
                    "requestId": f"noop-{idx}",
                    "expectedRevision": task["revision"],
                    "actor": "Кира",
                    "patch": noop_patch,
                },
            )
            self.assertEqual(noop.status_code, 422, noop.text)
        self.assertEqual(self.client.get(f"/api/tasks/{task['id']}").json()["revision"], 1)

        # Archived task blocks status transitions until restored
        archived = self.client.post(
            f"/api/tasks/{task['id']}",
            json={"requestId": "arch-inv", "expectedRevision": 1, "actor": "Кира", "patch": {"archived": True}},
        )
        self.assertEqual(archived.status_code, 200, archived.text)
        blocked_status = self.client.post(
            f"/api/tasks/{task['id']}",
            json={
                "requestId": "arch-status",
                "expectedRevision": 2,
                "actor": "Кира",
                "patch": {"status": "in_progress"},
            },
        )
        self.assertEqual(blocked_status.status_code, 409, blocked_status.text)

        # save_agenda ignores client-supplied teamId and stores owner
        agenda = self.client.post(
            "/api/agendas",
            json={
                "requestId": "ag-owner",
                "expectedRevision": 0,
                "id": "ag-spoof",
                "teamId": "team:spoofed",
                "title": "Проверка владельца",
                "date": "2026-12-23",
                "budgetMinutes": "15",
                "items": [],
            },
        )
        self.assertEqual(agenda.status_code, 200, agenda.text)
        self.assertNotEqual(agenda.json()["teamId"], "team:spoofed")
        self.assertEqual(len(agenda.json()["teamId"]), 64)

    def test_get_source_segment_links_and_linked_lists_use_source_segment_id_fallback(self):
        import json as _json
        from contextlib import closing
        from server.store import Store

        store = Store(self.path)
        with closing(store.connect()) as db:
            owner_key = db.execute("SELECT owner FROM runs WHERE id=?", (self.run["runId"],)).fetchone()[0]
            mid = self.run["meetingId"]
            db.execute(
                "INSERT INTO tasks(id,owner,run_id,proposal_id,data) VALUES(?,?,?,?,?)",
                (
                    "t-src-only",
                    owner_key,
                    None,
                    None,
                    _json.dumps(
                        {
                            "id": "t-src-only",
                            "meetingId": mid,
                            "title": "Из source",
                            "assignee": "Кира",
                            "status": "todo",
                            "assignmentState": "accepted",
                            "segmentId": "",
                            "source": {"meetingId": mid, "segmentId": "s1"},
                        },
                        ensure_ascii=False,
                    ),
                ),
            )
            db.execute(
                "INSERT INTO questions(id,owner,data) VALUES(?,?,?)",
                (
                    "q-src-only",
                    owner_key,
                    _json.dumps(
                        {
                            "id": "q-src-only",
                            "meetingId": mid,
                            "text": "Вопрос из source",
                            "status": "open",
                            "segmentId": "",
                            "source": {"meetingId": mid, "segmentId": "s1"},
                        },
                        ensure_ascii=False,
                    ),
                ),
            )
        src = self.client.get(f"/api/sources/{self.run['meetingId']}/segments/s1")
        self.assertEqual(src.status_code, 200, src.text)
        body = src.json()
        self.assertEqual(body["segmentLinks"]["s1"]["tasks"], 1)
        self.assertEqual(body["segmentLinks"]["s1"]["questions"], 1)
        self.assertEqual([t["id"] for t in body["linkedTasks"]], ["t-src-only"])
        self.assertEqual([q["id"] for q in body["linkedQuestions"]], ["q-src-only"])
