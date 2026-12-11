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
