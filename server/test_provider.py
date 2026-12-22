import asyncio
import json
import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import httpx
from server import provider

SEGMENTS = [{"id": "s1", "text": "Анна: Я пришлю смету к пятнице."}]
ACTION = {
    "title": "Прислать смету",
    "assignee": "Анна",
    "deadlineText": "к пятнице",
    "segmentId": "s1",
    "quote": "Я пришлю смету к пятнице",
}
RESULT = {"actions": [ACTION], "decisions": [], "openQuestions": []}


class ProviderTests(unittest.TestCase):
    def setUp(self):
        if hasattr(provider, "clear_token_cache"):
            provider.clear_token_cache()

    def run_graph(
        self,
        completion=RESULT,
        status=200,
        token_status=200,
        timeout=False,
        segments=SEGMENTS,
        existing_tasks=None,
    ):
        calls = []
        completions = list(completion) if isinstance(completion, list) else None
        statuses = list(status) if isinstance(status, list) else None

        def send(request):
            calls.append(request)
            if request.url.path.endswith("oauth"):
                return httpx.Response(
                    token_status,
                    json={"access_token": f"temporary-{len(calls)}", "expires_at": 9_999_999_999_000},
                )
            if timeout:
                raise httpx.ReadTimeout("timeout", request=request)
            cur_status = statuses.pop(0) if statuses else status
            cur_completion = completions.pop(0) if completions else completion
            if isinstance(cur_completion, dict):
                content = json.dumps(cur_completion, ensure_ascii=False)
            else:
                content = cur_completion
            return httpx.Response(
                cur_status,
                json={
                    "choices": [
                        {"message": {"content": content}, "finish_reason": "stop"}
                    ]
                },
            )

        client = httpx.Client(transport=httpx.MockTransport(send))
        with (
            patch.object(provider, "_client", return_value=client),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-key"}, clear=True),
        ):
            kwargs = {"existing_tasks": existing_tasks} if existing_tasks is not None else {}
            result = provider.analyze(
                segments, "2026-12-09", "Europe/Moscow", ["Анна", "Олег"], **kwargs
            )
        return result, calls

    def test_graph(self):
        result, calls = self.run_graph()
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0].headers["Authorization"], "Basic test-key")
        self.assertTrue(calls[1].headers["Authorization"].startswith("Bearer temporary-"))
        self.assertEqual(
            result["actions"],
            [
                {
                    "title": "Прислать смету",
                    "assignee": "Анна",
                    "dueDate": "2026-12-11",
                    "quote": ACTION["quote"],
                    "segmentId": "s1",
                }
            ],
        )
        self.assertEqual(result["agentMeta"]["chunks"], 1)
        self.assertEqual(result["agentMeta"]["attempts"], 1)
        self.assertEqual(result["agentMeta"]["repairs"], 0)
        self.assertNotIn("tokens", result["agentMeta"])

    def test_errors_are_safe(self):
        for status in (400, 401, 403, 429, 500):
            with (
                self.subTest(status=status),
                self.assertRaisesRegex(provider.ProviderError, str(status)),
            ):
                self.run_graph(status=status)
        provider.clear_token_cache()
        with self.assertRaisesRegex(provider.ProviderError, "401"):
            self.run_graph(token_status=401)
        with self.assertRaisesRegex(provider.ProviderError, "время"):
            self.run_graph(timeout=True)

    def test_unknown_output(self):
        for value in (
            "not json",
            {},
            dict(RESULT, actions=[dict(ACTION, segmentId="other")]),
            dict(RESULT, actions=[dict(ACTION, quote="другой текст")]),
        ):
            with self.subTest(value=value), self.assertRaises(provider.ProviderError):
                self.run_graph(completion=value)

    def test_field_without_evidence_stays_unknown(self):
        result, _ = self.run_graph(
            completion=dict(
                RESULT, actions=[dict(ACTION, assignee="Олег", deadlineText="завтра")]
            )
        )
        self.assertIsNone(result["actions"][0]["assignee"])
        self.assertIsNone(result["actions"][0]["dueDate"])

    def test_separate_proposals_in_one_segment(self):
        quote = "Олег подготовит макет завтра"
        text = f"Анна: Я пришлю смету к пятнице. {quote}."
        second = dict(ACTION, quote=quote, deadlineText="к пятнице")
        action = self.run_graph(
            dict(RESULT, actions=[second]), segments=[{"id": "s1", "text": text}]
        )[0]["actions"][0]
        self.assertIsNone(action["assignee"])
        self.assertIsNone(action["dueDate"])
        self.assertEqual(action["quote"], quote)

    def test_whole_words_only(self):
        for quote, person, phrase in [
            ("Аннабель сдаст послезавтра", "Анна", "завтра"),
            ("Олегов отчёт готов 15 декабря", "Олег", "5 декабря"),
        ]:
            with self.subTest(quote=quote):
                a = dict(ACTION, quote=quote, assignee=person, deadlineText=phrase)
                result = self.run_graph(
                    dict(RESULT, actions=[a]), segments=[{"id": "s1", "text": quote}]
                )[0]
                self.assertIsNone(result["actions"][0]["assignee"])
                self.assertIsNone(result["actions"][0]["dueDate"])

    def test_note_evidence_is_preserved(self):
        source = {"id": "s1", "text": "Решили печатать завтра. Где печатаем?"}
        note = {
            "segmentId": "s1",
            "text": "Печать завтра",
            "quote": "Решили печатать завтра",
        }
        question = {
            "segmentId": "s1",
            "text": "Где печатаем?",
            "quote": "Где печатаем?",
        }
        result = self.run_graph(
            {"actions": [], "decisions": [note], "openQuestions": [question]},
            segments=[source],
        )[0]
        self.assertEqual(result["decisions"], [note])
        self.assertEqual(result["openQuestions"], [question])

    def test_label_is_not_an_assignee_without_self_commitment(self):
        a = dict(ACTION, quote="Анна: Олег отправит смету")
        result = self.run_graph(
            dict(RESULT, actions=[a]), segments=[{"id": "s1", "text": a["quote"]}]
        )[0]
        self.assertIsNone(result["actions"][0]["assignee"])

    def test_calendar(self):
        from datetime import date

        for expression, expected in (
            ("15 декабря 2026 года", "2026-12-15"),
            ("завтра", "2026-12-10"),
            ("к концу дня", "2026-12-09"),
            ("до конца дня", "2026-12-09"),
            ("через 2 дня", "2026-12-11"),
            ("через неделю", "2026-12-16"),
            ("через 2 недели", "2026-12-23"),
            ("в следующую пятницу", "2026-12-18"),
            ("до конца недели", "2026-12-11"),
            ("до 15.12", "2026-12-15"),
            ("до 01.12", None),
            ("до 15-го", "2026-12-15"),
            ("31 февраля", None),
            ("когда-нибудь", None),
        ):
            with self.subTest(expression=expression):
                self.assertEqual(
                    provider.resolve_date(expression, date(2026, 12, 9)), expected
                )
        # Weekend "до конца недели" is ambiguous and returns None.
        self.assertIsNone(provider.resolve_date("до конца недели", date(2026, 12, 12)))

    def test_calendar_real_date_russian_weekdays_and_year_rollover(self):
        from datetime import date

        # Friday 2026-12-18 -> nearest Wednesday is 2026-12-23.
        friday = date(2026, 12, 18)
        for expression, expected in (
            ("к среде", "2026-12-23"),
            ("до среды", "2026-12-23"),
            ("в среду", "2026-12-23"),
            ("среда", "2026-12-23"),
            ("в ближайшую среду", "2026-12-23"),
            ("до среды 18:00", "2026-12-23"),
            ("в среду утром", "2026-12-23"),
            ("к вечеру среды", "2026-12-23"),
            ("до пятницы", "2026-12-18"),
            ("в следующую пятницу", "2026-12-25"),
            ("до понедельника", "2026-12-21"),
            ("к 5 января", "2027-01-05"),
            ("до 10.01", "2027-01-10"),
        ):
            with self.subTest(expression=expression):
                self.assertEqual(provider.resolve_date(expression, friday), expected)
        messages, _ = provider._build_chunk_messages(
            [{"id": "s1", "text": "Анна: смету к среде"}],
            "2026-12-18",
            "Europe/Moscow",
            ["Анна"],
        )
        payload = json.loads(messages[1]["content"])
        self.assertEqual(payload["meeting_weekday"], "пятница")

    def test_oauth_token_cache_and_401_refresh(self):
        calls = []

        def send(request):
            calls.append(request)
            if request.url.path.endswith("oauth"):
                return httpx.Response(
                    200,
                    json={"access_token": f"tok-{len(calls)}", "expires_at": 9_999_999_999_000},
                )
            # Fail once with 401 on the 2nd completion to verify refresh
            if len([c for c in calls if "chat/completions" in str(c.url)]) == 2:
                return httpx.Response(401, json={"error": "expired"})
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": json.dumps(RESULT, ensure_ascii=False)}, "finish_reason": "stop"}]},
            )

        with (
            patch.object(provider, "_client", side_effect=lambda: httpx.Client(transport=httpx.MockTransport(send))),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "cache-key"}, clear=True),
        ):
            # 1st call: oauth + completion = 2 HTTP calls
            provider.analyze(SEGMENTS, "2026-12-09", "Europe/Moscow", ["Анна", "Олег"])
            self.assertEqual(len([c for c in calls if "oauth" in str(c.url)]), 1)
            # 2nd call: uses cached token -> gets 401 -> refreshes oauth -> retries completion -> succeeds!
            res2 = provider.analyze(SEGMENTS, "2026-12-09", "Europe/Moscow", ["Анна", "Олег"])
            self.assertEqual(len(res2["actions"]), 1)
            self.assertEqual(len([c for c in calls if "oauth" in str(c.url)]), 2)
            # 3rd call: reuses refreshed cached token (no extra oauth!)
            provider.analyze(SEGMENTS, "2026-12-09", "Europe/Moscow", ["Анна", "Олег"])
            self.assertEqual(len([c for c in calls if "oauth" in str(c.url)]), 2)

    def test_self_correction_repair_loop(self):
        bad_first = dict(RESULT, actions=[dict(ACTION, quote="несуществующая цитата")])
        result, calls = self.run_graph(completion=[bad_first, RESULT])
        # 1 oauth + 2 chat/completions (initial + 1 repair)
        comp_calls = [c for c in calls if "chat/completions" in str(c.url)]
        self.assertEqual(len(comp_calls), 2)
        second_payload = json.loads(comp_calls[1].content.decode("utf-8"))
        # Multi-turn repair message includes assistant response and validation error feedback
        self.assertEqual(len(second_payload["messages"]), 4)
        self.assertEqual(second_payload["messages"][2]["role"], "assistant")
        self.assertIn("цитат", second_payload["messages"][3]["content"].lower())
        # User payload never leaks raw/result GraphState keys
        first_user = json.loads(json.loads(comp_calls[0].content.decode("utf-8"))["messages"][1]["content"])
        self.assertNotIn("raw", first_user)
        self.assertNotIn("result", first_user)
        self.assertEqual(result["agentMeta"]["attempts"], 2)
        self.assertEqual(result["agentMeta"]["repairs"], 1)
        self.assertEqual(len(result["actions"]), 1)

    def test_case_tolerant_exact_quote_anchoring(self):
        lowered = dict(ACTION, quote="я пришлю смету к пятнице")
        result, _ = self.run_graph(completion=dict(RESULT, actions=[lowered]))
        # Recovers exact verbatim casing from source segment
        self.assertEqual(result["actions"][0]["quote"], "Я пришлю смету к пятнице")

    def test_russian_inflected_assignees_and_first_person_commitments(self):
        cases = [
            ("Передадим смету Анне к пятнице", "Анна", "Анна"),
            ("Поручим Олегу проверить договор завтра", "Олег", "Олег"),
            ("Анна: Давай я посмотрю договор завтра", "Анна", "Анна"),
            ("Олег: Беру на себя публикацию релиза завтра", "Олег", "Олег"),
            ("Анна: Я завтра выложу билд", "Анна", "Анна"),
        ]
        for text, proposed, expected in cases:
            with self.subTest(text=text):
                act = dict(ACTION, assignee=proposed, deadlineText="завтра" if "завтра" in text else "к пятнице", quote=text)
                res, _ = self.run_graph(completion=dict(RESULT, actions=[act]), segments=[{"id": "s1", "text": text}])
                self.assertEqual(res["actions"][0]["assignee"], expected)

    def test_clarification_hints_explained(self):
        ambiguous = dict(ACTION, assignee=None, deadlineText="как можно скорее", quote="Я пришлю смету как можно скорее")
        res, _ = self.run_graph(
            completion=dict(RESULT, actions=[ambiguous]),
            segments=[{"id": "s1", "text": "Анна: Я пришлю смету как можно скорее."}],
        )
        act = res["actions"][0]
        self.assertIsNone(act["dueDate"])
        self.assertIn("как можно скорее", act.get("clarificationHint", ""))

    def test_related_open_task_detection(self):
        open_tasks = [
            {"id": "t-open", "title": "Отправить клиенту обновлённую смету", "status": "in_progress", "assignee": "Анна", "dueDate": "2026-12-11"},
            {"id": "t-done", "title": "Прислать смету клиенту", "status": "done", "assignee": "Анна", "dueDate": "2026-12-08"},
            {"id": "t-other", "title": "Купить кофе для офиса", "status": "todo", "assignee": "Олег", "dueDate": "2026-12-15"},
        ]
        act = dict(ACTION, title="Отправить обновлённую смету клиенту")
        res, _ = self.run_graph(completion=dict(RESULT, actions=[act]), existing_tasks=open_tasks)
        related = res["actions"][0].get("relatedTask")
        self.assertIsNotNone(related)
        self.assertEqual(related["id"], "t-open")
        self.assertEqual(res["agentMeta"]["relatedMatches"], 1)

    def test_api_live_run_passes_open_tasks_and_clears_hint_after_answer(self):
        import tempfile
        from pathlib import Path
        from fastapi.testclient import TestClient
        from server.app import create_app

        with tempfile.TemporaryDirectory() as directory:
            db_path = Path(directory) / "agent.sqlite3"
            with patch.dict(
                os.environ,
                {"REPLICA_AUTH": "", "REPLICA_LEGACY_SESSION": "", "GIGACHAT_CREDENTIALS": "api-key"},
            ):
                app = create_app(db_path)
                client = TestClient(app, base_url="https://localhost")
                token = client.get("/api/session").json()["sessionToken"]
                client.headers["X-Replica-Session"] = token

                # 1. Create and publish an existing open task on the board
                manual = client.post(
                    "/api/runs",
                    json={
                        "requestId": "seed-1",
                        "transcript": "Анна: Отправить клиенту обновлённую смету",
                        "participants": ["Анна", "Олег"],
                        "timeZone": "Europe/Moscow",
                        "meetingDate": "2026-12-09",
                        "mode": "manual",
                    },
                ).json()
                act_id = manual["actions"][0]["id"]
                answered = client.post(
                    f"/api/runs/{manual['runId']}/answer",
                    json={
                        "requestId": "seed-2",
                        "expectedRevision": 1,
                        "actionId": act_id,
                        "title": "Отправить клиенту обновлённую смету",
                        "assignee": "Анна",
                        "dueDate": "2026-12-11",
                    },
                ).json()
                published = client.post(
                    f"/api/runs/{manual['runId']}/publish",
                    json={
                        "requestId": "seed-3",
                        "expectedRevision": answered["revision"],
                        "proposalIds": [act_id],
                    },
                ).json()
                open_task_id = published["taskIds"][0]

                # 2. Run live GigaChat analysis over a new meeting with duplicate + ambiguous deadline
                live_completion = {
                    "actions": [
                        {
                            "title": "Отправить обновлённую смету клиенту",
                            "assignee": "Анна",
                            "deadlineText": "к пятнице",
                            "segmentId": "s1",
                            "quote": "Анне отправить смету к пятнице",
                        },
                        {
                            "title": "Проверить договор",
                            "assignee": None,
                            "deadlineText": "как можно скорее",
                            "segmentId": "s2",
                            "quote": "Проверить договор как можно скорее",
                        },
                    ],
                    "decisions": [],
                    "openQuestions": [],
                }

                def send(request):
                    if request.url.path.endswith("oauth"):
                        return httpx.Response(
                            200,
                            json={"access_token": "live-tok", "expires_at": 9_999_999_999_000},
                        )
                    return httpx.Response(
                        200,
                        json={
                            "choices": [
                                {
                                    "message": {"content": json.dumps(live_completion, ensure_ascii=False)},
                                    "finish_reason": "stop",
                                }
                            ]
                        },
                    )

                with patch.object(
                    provider,
                    "_client",
                    side_effect=lambda: httpx.Client(transport=httpx.MockTransport(send)),
                ):
                    live_run = client.post(
                        "/api/runs",
                        json={
                            "requestId": "live-1",
                            "transcript": "Анне отправить смету к пятнице.\nПроверить договор как можно скорее.",
                            "participants": ["Анна", "Олег"],
                            "timeZone": "Europe/Moscow",
                            "meetingDate": "2026-12-09",
                            "mode": "live",
                        },
                    ).json()

                self.assertEqual(live_run["agentMeta"]["chunks"], 1)
                self.assertEqual(live_run["agentMeta"]["relatedMatches"], 1)
                first_act, second_act = live_run["actions"]
                self.assertEqual(first_act["assignee"], "Анна")
                self.assertEqual(first_act["dueDate"], "2026-12-11")
                self.assertEqual(first_act["relatedTask"]["id"], open_task_id)
                self.assertNotIn("clarificationHint", first_act)
                self.assertIn("как можно скорее", second_act["clarificationHint"])

                # 3. Answering the second action clears clarificationHint
                resolved = client.post(
                    f"/api/runs/{live_run['runId']}/answer",
                    json={
                        "requestId": "live-2",
                        "expectedRevision": live_run["revision"],
                        "actionId": second_act["id"],
                        "title": "Проверить договор",
                        "assignee": "Олег",
                        "dueDate": "2026-12-12",
                    },
                ).json()
                self.assertNotIn("clarificationHint", resolved["actions"][1])

    def test_tier_aware_concurrency_defaults_and_override(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(provider.gigachat_max_concurrency(), 1)
        with patch.dict(os.environ, {"GIGACHAT_SCOPE": "GIGACHAT_API_PERS"}, clear=True):
            self.assertEqual(provider.gigachat_max_concurrency(), 1)
        with patch.dict(os.environ, {"GIGACHAT_SCOPE": "GIGACHAT_API_B2B"}, clear=True):
            self.assertEqual(provider.gigachat_max_concurrency(), 3)
        with patch.dict(os.environ, {"GIGACHAT_SCOPE": "GIGACHAT_API_CORP"}, clear=True):
            self.assertEqual(provider.gigachat_max_concurrency(), 3)
        with patch.dict(
            os.environ,
            {"GIGACHAT_SCOPE": "GIGACHAT_API_PERS", "GIGACHAT_MAX_CONCURRENCY": "4"},
            clear=True,
        ):
            self.assertEqual(provider.gigachat_max_concurrency(), 4)
        with patch.dict(
            os.environ,
            {"GIGACHAT_SCOPE": "GIGACHAT_API_B2B", "GIGACHAT_MAX_CONCURRENCY": "0"},
            clear=True,
        ):
            self.assertEqual(provider.gigachat_max_concurrency(), 3)
        with patch.dict(
            os.environ,
            {"GIGACHAT_SCOPE": "GIGACHAT_API_PERS", "GIGACHAT_MAX_CONCURRENCY": "invalid"},
            clear=True,
        ):
            self.assertEqual(provider.gigachat_max_concurrency(), 1)

    def test_429_transient_retry_and_token_usage_aggregation(self):
        comp_calls = 0

        def send(request):
            nonlocal comp_calls
            if request.url.path.endswith("oauth"):
                return httpx.Response(
                    200,
                    json={"access_token": "tok-429", "expires_at": 9_999_999_999_000},
                )
            comp_calls += 1
            if comp_calls == 1:
                return httpx.Response(429, json={"error": "rate_limit"})
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {"content": json.dumps(RESULT, ensure_ascii=False)},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {
                        "prompt_tokens": 120,
                        "completion_tokens": 45,
                        "total_tokens": 165,
                    },
                },
            )

        client = httpx.Client(transport=httpx.MockTransport(send))
        with (
            patch.object(provider, "_client", return_value=client),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-key"}, clear=True),
        ):
            res = provider.analyze(
                SEGMENTS, "2026-12-09", "Europe/Moscow", ["Анна", "Олег"]
            )
        self.assertEqual(comp_calls, 2)
        self.assertEqual(len(res["actions"]), 1)
        self.assertEqual(
            res["agentMeta"]["tokens"],
            {"prompt": 120, "completion": 45, "total": 165},
        )

        # Two consecutive 429s must still fail with provider_quota
        fail_client = httpx.Client(
            transport=httpx.MockTransport(
                lambda req: httpx.Response(
                    200,
                    json={"access_token": "tok-fail", "expires_at": 9_999_999_999_000},
                )
                if req.url.path.endswith("oauth")
                else httpx.Response(429, json={"error": "rate_limit"})
            )
        )
        with (
            patch.object(provider, "_client", return_value=fail_client),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-key"}, clear=True),
            self.assertRaises(provider.ProviderError) as ctx,
        ):
            provider.analyze(
                SEGMENTS, "2026-12-09", "Europe/Moscow", ["Анна", "Олег"]
            )
        self.assertEqual(ctx.exception.code, "provider_quota")

    def test_parallel_chunks_order_dedupe_and_progress_events(self):
        many = [
            {"id": f"s{i}", "text": f"Анна: Я проверю пункт {i} завтра."}
            for i in range(1, 76)
        ]
        c1 = {
            "actions": [
                {
                    "title": "Проверить пункт 1",
                    "assignee": "Анна",
                    "deadlineText": "завтра",
                    "segmentId": "s1",
                    "quote": "Я проверю пункт 1 завтра",
                },
                {
                    "title": "Проверить пункт 60",
                    "assignee": "Анна",
                    "deadlineText": "завтра",
                    "segmentId": "s60",
                    "quote": "Я проверю пункт 60 завтра",
                },
            ],
            "decisions": [],
            "openQuestions": [],
        }
        c2 = {
            "actions": [
                {
                    "title": "Проверить пункт 60",
                    "assignee": "Анна",
                    "deadlineText": "завтра",
                    "segmentId": "s60",
                    "quote": "Я проверю пункт 60 завтра",
                },
                {
                    "title": "Проверить пункт 75",
                    "assignee": "Анна",
                    "deadlineText": "завтра",
                    "segmentId": "s75",
                    "quote": "Я проверю пункт 75 завтра",
                },
            ],
            "decisions": [],
            "openQuestions": [],
        }

        lock = threading.Lock()
        in_flight = 0
        max_in_flight = 0
        both_started = threading.Barrier(2, timeout=2.0)
        chunk2_done = threading.Event()

        def send(request):
            nonlocal in_flight, max_in_flight
            if request.url.path.endswith("oauth"):
                return httpx.Response(
                    200,
                    json={"access_token": "tok-par", "expires_at": 9_999_999_999_000},
                )
            body = json.loads(request.content.decode("utf-8"))
            user_text = body["messages"][1]["content"]
            is_chunk_1 = '"id": "s1"' in user_text

            with lock:
                in_flight += 1
                max_in_flight = max(max_in_flight, in_flight)
            try:
                both_started.wait()
                if is_chunk_1:
                    self.assertTrue(chunk2_done.wait(timeout=2.0))
                payload = c1 if is_chunk_1 else c2
                usage = (
                    {"prompt_tokens": 200, "completion_tokens": 50, "total_tokens": 250}
                    if is_chunk_1
                    else {
                        "prompt_tokens": 100,
                        "completion_tokens": 30,
                        "total_tokens": 130,
                    }
                )
                return httpx.Response(
                    200,
                    json={
                        "choices": [
                            {
                                "message": {
                                    "content": json.dumps(payload, ensure_ascii=False)
                                },
                                "finish_reason": "stop",
                            }
                        ],
                        "usage": usage,
                    },
                )
            finally:
                with lock:
                    in_flight -= 1

        events = []

        def on_progress(event):
            events.append(event)
            if event.get("stage") == "chunk_done" and event.get("chunk") == 2:
                chunk2_done.set()

        client = httpx.Client(transport=httpx.MockTransport(send))
        with (
            patch.object(provider, "_client", return_value=client),
            patch.dict(
                os.environ,
                {
                    "GIGACHAT_CREDENTIALS": "test-key",
                    "GIGACHAT_MAX_CONCURRENCY": "3",
                },
                clear=True,
            ),
        ):
            res = provider.analyze(
                many,
                "2026-12-09",
                "Europe/Moscow",
                ["Анна", "Олег"],
                on_progress=on_progress,
            )

        self.assertGreaterEqual(max_in_flight, 2)
        self.assertEqual([a["segmentId"] for a in res["actions"]], ["s1", "s60", "s75"])
        self.assertEqual(res["agentMeta"]["chunks"], 2)
        self.assertEqual(res["agentMeta"]["attempts"], 2)
        self.assertEqual(
            res["agentMeta"]["tokens"],
            {"prompt": 300, "completion": 80, "total": 380},
        )
        self.assertEqual(events[0], {"stage": "plan", "chunks": 2})
        self.assertEqual(events[-1], {"stage": "finalize", "chunks": 2})
        starts = [e for e in events if e["stage"] == "chunk_start"]
        self.assertEqual(
            sorted(starts, key=lambda e: e["chunk"]),
            [
                {"stage": "chunk_start", "chunk": 1, "total": 2},
                {"stage": "chunk_start", "chunk": 2, "total": 2},
            ],
        )
        dones = [e for e in events if e["stage"] == "chunk_done"]
        self.assertEqual(len(dones), 2)
        self.assertEqual([d["completed"] for d in dones], [1, 2])
        self.assertEqual(dones[0]["chunk"], 2)
        self.assertEqual(dones[1]["chunk"], 1)

    def test_shared_gigachat_slot_serializes_pers_tier_and_emits_repair_progress(self):
        lock = threading.Lock()
        in_flight = 0
        max_in_flight = 0
        first_entered = threading.Event()
        release_first = threading.Event()
        second_attempting = threading.Event()
        second_entered = threading.Event()

        def first_worker():
            nonlocal in_flight, max_in_flight
            with provider.gigachat_slot():
                with lock:
                    in_flight += 1
                    max_in_flight = max(max_in_flight, in_flight)
                first_entered.set()
                self.assertTrue(release_first.wait(timeout=2.0))
                with lock:
                    in_flight -= 1

        def second_worker():
            nonlocal in_flight, max_in_flight
            self.assertTrue(first_entered.wait(timeout=2.0))
            second_attempting.set()
            with provider.gigachat_slot():
                second_entered.set()
                with lock:
                    in_flight += 1
                    max_in_flight = max(max_in_flight, in_flight)
                with lock:
                    in_flight -= 1

        with patch.dict(
            os.environ,
            {"GIGACHAT_SCOPE": "GIGACHAT_API_PERS"},
            clear=True,
        ):
            with ThreadPoolExecutor(max_workers=2) as pool:
                f1 = pool.submit(first_worker)
                f2 = pool.submit(second_worker)
                try:
                    self.assertTrue(first_entered.wait(timeout=2.0))
                    self.assertTrue(second_attempting.wait(timeout=2.0))
                    self.assertFalse(second_entered.wait(timeout=0.02))
                finally:
                    release_first.set()
                f1.result(timeout=2.0)
                f2.result(timeout=2.0)
        self.assertTrue(second_entered.is_set())
        self.assertEqual(max_in_flight, 1)

        # Also verify chunk_repair progress event and token sum across repair attempts
        bad_first = dict(RESULT, actions=[dict(ACTION, quote="несуществующая цитата")])
        responses = [
            (
                bad_first,
                {"prompt_tokens": 50, "completion_tokens": 20, "total_tokens": 70},
            ),
            (
                RESULT,
                {"prompt_tokens": 70, "completion_tokens": 25, "total_tokens": 95},
            ),
        ]

        def send_repair(request):
            if request.url.path.endswith("oauth"):
                return httpx.Response(
                    200,
                    json={"access_token": "tok-rep", "expires_at": 9_999_999_999_000},
                )
            payload, usage = responses.pop(0)
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": json.dumps(payload, ensure_ascii=False)
                            },
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": usage,
                },
            )

        events = []
        client = httpx.Client(transport=httpx.MockTransport(send_repair))
        with (
            patch.object(provider, "_client", return_value=client),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-key"}, clear=True),
        ):
            res = provider.analyze(
                SEGMENTS,
                "2026-12-09",
                "Europe/Moscow",
                ["Анна", "Олег"],
                on_progress=events.append,
            )

        self.assertEqual(
            events,
            [
                {"stage": "plan", "chunks": 1},
                {"stage": "chunk_start", "chunk": 1, "total": 1},
                {"stage": "chunk_repair", "chunk": 1, "total": 1},
                {"stage": "chunk_done", "chunk": 1, "total": 1, "completed": 1},
                {"stage": "finalize", "chunks": 1},
            ],
        )
        self.assertEqual(
            res["agentMeta"]["tokens"],
            {"prompt": 120, "completion": 45, "total": 165},
        )

    def test_malformed_or_missing_usage_omits_agent_meta_tokens(self):
        for bad_response in (
            {},
            {"usage": None},
            {"usage": "invalid"},
            {"usage": {}},
            {"usage": {"prompt_tokens": True, "completion_tokens": "45", "total_tokens": 12.5}},
            {"usage": {"prompt_tokens": -1, "completion_tokens": False}},
        ):
            with self.subTest(bad_response=bad_response):
                self.assertIsNone(provider._extract_usage(bad_response))

        def send_bad_usage(request):
            if request.url.path.endswith("oauth"):
                return httpx.Response(
                    200,
                    json={"access_token": "tok-bad-usage", "expires_at": 9_999_999_999_000},
                )
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": json.dumps(RESULT, ensure_ascii=False)
                            },
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {
                        "prompt_tokens": True,
                        "completion_tokens": "45",
                        "total_tokens": 12.5,
                    },
                },
            )

        client = httpx.Client(transport=httpx.MockTransport(send_bad_usage))
        with (
            patch.object(provider, "_client", return_value=client),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-key"}, clear=True),
        ):
            res = provider.analyze(
                SEGMENTS, "2026-12-09", "Europe/Moscow", ["Анна", "Олег"]
            )
        self.assertNotIn("tokens", res["agentMeta"])

    def test_ambiguous_alternative_quote_needs_repair(self):
        chunk = [
            {"id": "s1", "text": "Начинаем."},
            {"id": "s2", "text": "Анна: Я пришлю смету."},
            {"id": "s3", "text": "Пётр: Я пришлю смету."},
        ]
        sources = {s["id"]: s for s in chunk}
        self.assertIsNone(provider._resolve_anchor("s1", "Я пришлю смету", sources, chunk)[2])

    def test_malformed_empty_analysis_needs_repair(self):
        for invalid in ({"tasks": [{"title": "Смета"}], "decisions": []}, {"actions": None}):
            with self.subTest(payload=invalid):
                result, _ = self.run_graph(completion=[invalid, RESULT])
                self.assertEqual(result["agentMeta"]["repairs"], 1)
                self.assertTrue(result["actions"])

    def test_resilient_json_extraction_schema_normalization_and_typography_quotes(self):
        segments = [
            {"id": "rev-abc:s1", "text": "Анна: Всё, я пришлю смету — к пятнице."},
            {"id": "rev-abc:s2", "text": "Олег: Решили перенести релиз. Кто проверит макет?"},
        ]
        # GigaChat prose around fenced JSON + trailing comma + extra keys + empty string assignee/deadline
        # + omitted openQuestions + shortened segmentId ("s1" instead of "rev-abc:s1")
        # + off-by-one segmentId ("rev-abc:s1" for quote living in "rev-abc:s2")
        # + guillemets/ё->е/dash normalization in quote.
        messy_response = (
            "Вот черновик протокола по встрече:\n"
            "```json\n"
            "{\n"
            '  "summary": "Лишнее поле от модели",\n'
            '  "actions": [\n'
            "    {\n"
            '      "title": "Прислать смету",\n'
            '      "assignee": "Анна",\n'
            '      "deadlineText": "к пятнице",\n'
            '      "segmentId": "s1",\n'
            '      "quote": "«Все, я пришлю смету - к пятнице.»",\n'
            '      "confidence": 0.95,\n'
            "    },\n"
            "    {\n"
            '      "title": "Проверить макет",\n'
            '      "assignee": "",\n'
            '      "deadlineText": "не указан",\n'
            '      "segmentId": "rev-abc:s1",\n'
            '      "quote": "Кто проверит макет?",\n'
            "    },\n"
            "  ],\n"
            '  "decisions": [\n'
            "    {\n"
            '      "decision": "Перенести релиз",\n'
            '      "segmentId": "s2",\n'
            '      "quote": "Решили перенести релиз",\n'
            "    }\n"
            "  ]\n"
            "}\n"
            "```\n"
            "Надеюсь, это поможет!"
        )
        res, calls = self.run_graph(completion=messy_response, segments=segments)
        comp_calls = [c for c in calls if "chat/completions" in str(c.url)]
        self.assertEqual(len(comp_calls), 1)
        self.assertEqual(res["agentMeta"]["repairs"], 0)
        self.assertEqual(len(res["actions"]), 2)
        first, second = res["actions"]
        self.assertEqual(first["segmentId"], "rev-abc:s1")
        # Recovers exact verbatim text from segment (with ё and em-dash)
        self.assertEqual(first["quote"], "Всё, я пришлю смету — к пятнице")
        self.assertEqual(first["assignee"], "Анна")
        self.assertEqual(first["dueDate"], "2026-12-11")
        # Re-anchored from rev-abc:s1 to rev-abc:s2 where the quote lives
        self.assertEqual(second["segmentId"], "rev-abc:s2")
        self.assertIsNone(second["assignee"])
        self.assertIsNone(second["dueDate"])
        self.assertEqual(len(res["decisions"]), 1)
        self.assertEqual(res["decisions"][0]["segmentId"], "rev-abc:s2")
        self.assertEqual(res["decisions"][0]["text"], "Перенести релиз")
        self.assertEqual(res["openQuestions"], [])

    def test_partial_unanchored_item_dropped_after_repair_keeps_valid_items(self):
        # Attempt 1 & 2 both contain 1 valid verbatim action + 1 hallucinated decision.
        # After repair still leaves 1 bad item, valid items are preserved and hallucinated one is dropped.
        mixed = {
            "actions": [ACTION],
            "decisions": [
                {
                    "text": "Выдуманное решение",
                    "segmentId": "s1",
                    "quote": "этого вообще не было на встрече",
                }
            ],
            "openQuestions": [],
        }
        res, calls = self.run_graph(completion=[mixed, mixed])
        comp_calls = [c for c in calls if "chat/completions" in str(c.url)]
        self.assertEqual(len(comp_calls), 2)
        self.assertEqual(res["agentMeta"]["repairs"], 1)
        self.assertEqual(len(res["actions"]), 1)
        self.assertEqual(res["actions"][0]["title"], "Прислать смету")
        self.assertEqual(res["decisions"], [])

        # When ZERO items are anchored after repair, ProviderError is still raised.
        all_bad = {
            "actions": [dict(ACTION, quote="выдуманная цитата")],
            "decisions": [],
            "openQuestions": [],
        }
        with self.assertRaises(provider.ProviderError):
            self.run_graph(completion=[all_bad, all_bad])

    def test_supported_assignee_matches_participants_case_insensitively(self):
        item = provider.ProposedAction(
            title="Подготовить смету",
            assignee="АННА",
            deadlineText=None,
            segmentId="s1",
            quote="АННА подготовит смету",
        )
        source = {"id": "s1", "text": "Олег: АННА подготовит смету", "speaker": "Олег"}
        self.assertEqual(
            provider._supported_assignee(item, item.quote, source, ["Анна", "Олег"]),
            "Анна",
        )
        hint = provider._build_clarification_hint(
            item, "Нужно подготовить смету", None, None, ["Анна", "Олег"]
        )
        self.assertIn("явного назначения на Анна", hint)
        self.assertNotIn("отсутствует в списке участников", hint)


def _parse_sse_frames(body_text):
    frames = []
    comments = []
    event_name = None
    data_lines = []
    for raw_line in body_text.splitlines():
        if raw_line == "":
            if event_name is not None or data_lines:
                payload = "\n".join(data_lines)
                frames.append(
                    (event_name or "message", json.loads(payload) if payload else None)
                )
                event_name = None
                data_lines = []
            continue
        if raw_line.startswith(":"):
            comments.append(raw_line)
            continue
        field, _, value = raw_line.partition(":")
        value = value.removeprefix(" ")
        if field == "event":
            event_name = value
        elif field == "data":
            data_lines.append(value)
    if event_name is not None or data_lines:
        payload = "\n".join(data_lines)
        frames.append((event_name or "message", json.loads(payload) if payload else None))
    return frames, comments


class RunsStreamTests(unittest.TestCase):
    ORIGIN = "https://ift-1.brojs.ru"
    SECRET = "Секретная строка транскрипта 918273645"

    def setUp(self):
        if hasattr(provider, "clear_token_cache"):
            provider.clear_token_cache()

    def _make_client(self, **env_overrides):
        import tempfile
        from pathlib import Path
        from fastapi.testclient import TestClient
        from server.app import create_app

        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        db_path = Path(directory.name) / "stream.sqlite3"
        env = {
            "REPLICA_AUTH": "",
            "REPLICA_LEGACY_SESSION": "",
            "REPLICA_CORS_ORIGINS": self.ORIGIN,
            "REPLICA_MAX_LIVE_RUNS_PER_HOUR": "",
            "GIGACHAT_CREDENTIALS": "api-key",
            **env_overrides,
        }
        with patch.dict(os.environ, env):
            app = create_app(db_path)
        client = TestClient(app, base_url="https://localhost", raise_server_exceptions=False)
        token = client.get("/api/session").json()["sessionToken"]
        client.headers["X-Replica-Session"] = token
        client.headers["Origin"] = self.ORIGIN
        return client

    def test_runs_stream_emits_progress_and_complete_with_sse_headers(self):
        client = self._make_client()
        comp_calls = 0

        def send(request):
            nonlocal comp_calls
            if request.url.path.endswith("oauth"):
                return httpx.Response(
                    200,
                    json={"access_token": "sse-tok", "expires_at": 9_999_999_999_000},
                )
            comp_calls += 1
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {"content": json.dumps(RESULT, ensure_ascii=False)},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {
                        "prompt_tokens": 80,
                        "completion_tokens": 30,
                        "total_tokens": 110,
                    },
                },
            )

        payload = {
            "requestId": "stream-live-1",
            "transcript": "Анна: Я пришлю смету к пятнице.",
            "participants": ["Анна", "Олег"],
            "timeZone": "Europe/Moscow",
            "meetingDate": "2026-12-09",
            "mode": "live",
        }
        with (
            patch.object(
                provider,
                "_client",
                side_effect=lambda: httpx.Client(transport=httpx.MockTransport(send)),
            ),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "api-key"}),
        ):
            resp = client.post("/api/runs/stream", json=payload)
            self.assertEqual(resp.status_code, 200, resp.text)
            self.assertTrue(resp.headers["content-type"].startswith("text/event-stream"))
            self.assertEqual(resp.headers.get("x-accel-buffering"), "no")
            self.assertEqual(resp.headers.get("cache-control"), "no-store")
            self.assertEqual(resp.headers.get("access-control-allow-origin"), self.ORIGIN)

            frames, _ = _parse_sse_frames(resp.text)
            progress_stages = [data["stage"] for name, data in frames if name == "progress"]
            self.assertEqual(
                progress_stages, ["plan", "chunk_start", "chunk_done", "finalize"]
            )
            self.assertEqual(frames[-1][0], "complete")
            run_data = frames[-1][1]
            self.assertEqual(
                run_data["agentMeta"]["tokens"],
                {"prompt": 80, "completion": 30, "total": 110},
            )
            fetched = client.get(f"/api/runs/{run_data['runId']}")
            self.assertEqual(fetched.status_code, 200)
            self.assertEqual(run_data, fetched.json())
            self.assertEqual(comp_calls, 1)

            # Idempotent replay with same requestId returns complete without re-calling GigaChat
            replay = client.post("/api/runs/stream", json=payload)
            self.assertEqual(replay.status_code, 200, replay.text)
            replay_frames, _ = _parse_sse_frames(replay.text)
            self.assertEqual(replay_frames[-1][0], "complete")
            self.assertEqual(replay_frames[-1][1], run_data)
            self.assertEqual(comp_calls, 1)

    def test_runs_stream_emits_safe_error_frame_and_refunds_quota_on_provider_failure(self):
        client = self._make_client(REPLICA_MAX_LIVE_RUNS_PER_HOUR="1")
        failure = provider.ProviderError(
            f"GigaChat timeout while analyzing {self.SECRET}", "provider_timeout"
        )
        base_req = {
            "transcript": self.SECRET,
            "participants": ["Анна", "Олег"],
            "timeZone": "Europe/Moscow",
            "meetingDate": "2026-12-09",
            "mode": "live",
        }
        with (
            patch("server.provider.analyze", side_effect=failure),
            self.assertLogs("replica.api", level="WARNING"),
        ):
            resp = client.post(
                "/api/runs/stream",
                json=dict(base_req, requestId="stream-fail-1"),
            )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertTrue(resp.headers["content-type"].startswith("text/event-stream"))
        self.assertEqual(resp.headers.get("access-control-allow-origin"), self.ORIGIN)
        self.assertNotIn(self.SECRET, resp.text)
        self.assertNotIn("Traceback", resp.text)

        frames, _ = _parse_sse_frames(resp.text)
        self.assertEqual(frames[-1][0], "error")
        err = frames[-1][1]
        self.assertEqual(err["status"], 504)
        self.assertEqual(err["code"], "provider_timeout")
        self.assertIsInstance(err["detail"], str)

        # Quota slot was refunded on provider_timeout, so the next live request succeeds
        def fake_analyze(segments, meeting_date, time_zone, participants, **kwargs):
            cb = kwargs.get("on_progress")
            if cb:
                cb({"stage": "plan", "chunks": 1})
                cb({"stage": "finalize", "chunks": 1})
            return {"actions": [], "decisions": [], "openQuestions": []}

        with patch("server.provider.analyze", side_effect=fake_analyze):
            ok = client.post(
                "/api/runs/stream",
                json=dict(base_req, requestId="stream-ok-2"),
            )
            self.assertEqual(ok.status_code, 200, ok.text)
            ok_frames, _ = _parse_sse_frames(ok.text)
            self.assertEqual(ok_frames[-1][0], "complete")
            self.assertEqual(
                [d["stage"] for n, d in ok_frames if n == "progress"],
                ["plan", "finalize"],
            )

            # A second live run within the hour hits live_quota_exceeded inside the stream
            limited = client.post(
                "/api/runs/stream",
                json=dict(base_req, requestId="stream-quota-3"),
            )
            self.assertEqual(limited.status_code, 200, limited.text)
            lim_frames, _ = _parse_sse_frames(limited.text)
            self.assertEqual(lim_frames[-1][0], "error")
            self.assertEqual(lim_frames[-1][1]["status"], 429)
            self.assertEqual(lim_frames[-1][1]["code"], "live_quota_exceeded")
            self.assertGreater(lim_frames[-1][1]["retryAfter"], 0)

    def test_runs_stream_supports_imported_meeting_id_and_source_revision(self):
        client = self._make_client()
        text = "Анна: сверю макет."
        saved_resp = client.post(
            "/api/meetings",
            json={
                "requestId": "imp-stream-1",
                "title": "Совещание по макету",
                "meetingDate": "2026-12-11",
                "timeZone": "Europe/Moscow",
                "participants": ["Анна"],
                "transcript": {
                    "sourceKind": "text",
                    "schemaVersion": 1,
                    "normalizerVersion": 1,
                    "timingOrigin": None,
                    "original": text,
                    "words": [],
                    "segments": [
                        {
                            "id": "s1",
                            "ordinal": 0,
                            "sourceStart": 0,
                            "sourceEnd": len(text),
                            "rawText": text,
                            "speakerId": "Анна",
                            "startMs": None,
                            "endMs": None,
                        }
                    ],
                },
            },
        )
        self.assertEqual(saved_resp.status_code, 200, saved_resp.text)
        saved = saved_resp.json()
        mid, rid = saved["id"], saved["sourceRevisionId"]

        resp = client.post(
            "/api/runs/stream",
            json={
                "requestId": "imp-run-1",
                "meetingId": mid,
                "sourceRevisionId": rid,
                "transcript": "Игнорируемый черновик",
                "participants": ["Борис"],
                "timeZone": "UTC",
                "meetingTitle": "Другое название",
                "meetingDate": "2026-01-01",
                "mode": "manual",
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        frames, _ = _parse_sse_frames(resp.text)
        self.assertEqual(
            [data for name, data in frames if name == "progress"],
            [{"stage": "manual"}],
        )
        self.assertEqual(frames[-1][0], "complete")
        run = frames[-1][1]
        self.assertEqual(run["meetingId"], mid)
        self.assertEqual(run["sourceRevisionId"], rid)
        self.assertEqual(run["meetingTitle"], "Совещание по макету")
        self.assertEqual(run["participants"], ["Анна"])
        self.assertEqual(run["actions"][0]["segmentId"], f"{rid}:s1")
        self.assertEqual(run["actions"][0]["quote"], text)

    def test_runs_stream_heartbeat_prestream_validation_and_safe_internal_error(self):
        import server.app as app_mod

        client = self._make_client()

        # Pre-stream errors return standard JSON with CORS headers before opening SSE
        mismatch = client.post(
            "/api/runs/stream",
            json={
                "requestId": "bad-ref-1",
                "meetingId": "m-only",
                "transcript": "Анна: тест.",
                "participants": ["Анна"],
                "timeZone": "Europe/Moscow",
                "meetingDate": "2026-12-09",
                "mode": "manual",
            },
        )
        self.assertEqual(mismatch.status_code, 422)
        self.assertTrue(mismatch.headers["content-type"].startswith("application/json"))
        self.assertEqual(mismatch.headers.get("access-control-allow-origin"), self.ORIGIN)

        missing = client.post(
            "/api/runs/stream",
            json={
                "requestId": "bad-ref-2",
                "meetingId": "no-such-meeting",
                "sourceRevisionId": "no-such-rev",
                "transcript": "Анна: тест.",
                "participants": ["Анна"],
                "timeZone": "Europe/Moscow",
                "meetingDate": "2026-12-09",
                "mode": "manual",
            },
        )
        self.assertEqual(missing.status_code, 404)
        self.assertTrue(missing.headers["content-type"].startswith("application/json"))

        # Heartbeat `: ping\n\n` emitted when worker pauses longer than heartbeat interval
        heartbeat_emitted = threading.Event()
        real_wait_for = asyncio.wait_for
        timed_out_once = False

        async def trigger_one_heartbeat(awaitable, timeout):
            nonlocal timed_out_once
            if not timed_out_once:
                timed_out_once = True
                awaitable.close()
                heartbeat_emitted.set()
                raise asyncio.TimeoutError()
            return await real_wait_for(awaitable, timeout)

        def gated_analyze(segments, meeting_date, time_zone, participants, **kwargs):
            self.assertTrue(heartbeat_emitted.wait(timeout=5.0))
            return {"actions": [], "decisions": [], "openQuestions": []}

        with (
            patch.object(app_mod.asyncio, "wait_for", side_effect=trigger_one_heartbeat),
            patch("server.provider.analyze", side_effect=gated_analyze),
        ):
            hb_resp = client.post(
                "/api/runs/stream",
                json={
                    "requestId": "hb-1",
                    "transcript": "Анна: проверка.",
                    "participants": ["Анна"],
                    "timeZone": "Europe/Moscow",
                    "meetingDate": "2026-12-09",
                    "mode": "live",
                },
            )
        self.assertEqual(hb_resp.status_code, 200)
        hb_frames, comments = _parse_sse_frames(hb_resp.text)
        self.assertIn(": ping", comments)
        self.assertEqual(hb_frames[-1][0], "complete")

        # Unexpected exception inside stream logs safely without user text and emits 500 error frame
        boom = RuntimeError(f"database error with {self.SECRET}")
        with (
            patch("server.store.Store.start", side_effect=boom),
            self.assertLogs("replica.api", level="ERROR") as logs,
        ):
            err_resp = client.post(
                "/api/runs/stream",
                json={
                    "requestId": "boom-1",
                    "transcript": self.SECRET,
                    "participants": ["Анна"],
                    "timeZone": "Europe/Moscow",
                    "meetingDate": "2026-12-09",
                    "mode": "manual",
                },
            )
        self.assertEqual(err_resp.status_code, 200)
        err_frames, _ = _parse_sse_frames(err_resp.text)
        self.assertEqual(err_frames[-1][0], "error")
        err_payload = err_frames[-1][1]
        self.assertEqual(err_payload["status"], 500)
        self.assertEqual(err_payload["code"], "internal")
        self.assertEqual(err_payload["requestId"], err_resp.headers["x-request-id"])
        self.assertNotIn(self.SECRET, err_resp.text)
        self.assertNotIn("Traceback", err_resp.text)
        log_output = "\n".join(logs.output)
        self.assertIn("RuntimeError", log_output)
        self.assertNotIn(self.SECRET, log_output)
        self.assertNotIn("database error", log_output)

    def test_runs_stream_cors_content_type_auth_and_conflict(self):
        import tempfile
        from pathlib import Path
        import yaml
        from fastapi.testclient import TestClient
        from server.app import create_app

        # Verify compose.yaml exposes required agent env vars cleanly
        compose_path = Path(__file__).resolve().parents[1] / "deploy" / "compose.yaml"
        compose = yaml.safe_load(compose_path.read_text(encoding="utf-8"))
        api_env = compose["services"]["api"]["environment"]
        for var in (
            "GIGACHAT_SCOPE",
            "GIGACHAT_MODEL",
            "GIGACHAT_MAX_CONCURRENCY",
            "REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR",
        ):
            self.assertIn(var, api_env)

        client = self._make_client()

        # Preflight OPTIONS /api/runs/stream
        preflight = client.options("/api/runs/stream", headers={"Origin": self.ORIGIN})
        self.assertEqual(preflight.status_code, 204)
        self.assertEqual(preflight.headers.get("access-control-allow-origin"), self.ORIGIN)

        # Bad Origin -> 403 JSON
        bad_origin = client.post(
            "/api/runs/stream",
            json={
                "requestId": "bad-orig",
                "transcript": "Анна: тест.",
                "participants": ["Анна"],
                "timeZone": "Europe/Moscow",
                "meetingDate": "2026-12-09",
                "mode": "manual",
            },
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(bad_origin.status_code, 403)
        self.assertEqual(bad_origin.json()["code"], "bad_origin")

        # Bad Content-Type -> 415 JSON
        bad_ct = client.post(
            "/api/runs/stream",
            content="raw",
            headers={"Content-Type": "text/plain"},
        )
        self.assertEqual(bad_ct.status_code, 415)
        self.assertEqual(bad_ct.json()["code"], "unsupported_media_type")

        # Unauthenticated -> 401 JSON
        anon = TestClient(client.app, base_url="https://localhost")
        unauth = anon.post(
            "/api/runs/stream",
            json={
                "requestId": "no-auth",
                "transcript": "Анна: тест.",
                "participants": ["Анна"],
                "timeZone": "Europe/Moscow",
                "meetingDate": "2026-12-09",
                "mode": "manual",
            },
            headers={"Origin": self.ORIGIN},
        )
        self.assertEqual(unauth.status_code, 401)
        self.assertEqual(unauth.json()["code"], "unauthenticated")

        # Reusing requestId with a different payload emits 409 conflict SSE error frame
        first_req = {
            "requestId": "conflict-1",
            "transcript": "Анна: первый текст.",
            "participants": ["Анна"],
            "timeZone": "Europe/Moscow",
            "meetingDate": "2026-12-09",
            "mode": "manual",
        }
        self.assertEqual(client.post("/api/runs/stream", json=first_req).status_code, 200)
        conflict = client.post(
            "/api/runs/stream",
            json=dict(first_req, transcript="Анна: другой текст."),
        )
        self.assertEqual(conflict.status_code, 200)
        conflict_frames, _ = _parse_sse_frames(conflict.text)
        self.assertEqual(conflict_frames[-1][0], "error")
        self.assertEqual(conflict_frames[-1][1]["status"], 409)
        self.assertEqual(conflict_frames[-1][1]["code"], "conflict")

        # Team mode: viewer gets 403 forbidden before stream opens
        with tempfile.TemporaryDirectory() as directory:
            db_path = Path(directory) / "auth-stream.sqlite3"
            with patch.dict(
                os.environ,
                {
                    "REPLICA_AUTH": "1",
                    "REPLICA_LEGACY_SESSION": "",
                    "REPLICA_CORS_ORIGINS": self.ORIGIN,
                },
            ):
                team_app = create_app(db_path)
            team_client = TestClient(
                team_app, base_url="https://localhost", headers={"Origin": self.ORIGIN}
            )
            owner = team_client.post(
                "/api/auth/register",
                json={
                    "email": "owner@example.com",
                    "password": "Long-Enough1!",
                    "name": "Ольга",
                    "teamName": "Команда",
                },
            ).json()
            invite = team_client.post(
                "/api/team/invites",
                json={"role": "viewer"},
                headers={"X-Replica-Session": owner["sessionToken"]},
            ).json()
            viewer = team_client.post(
                f"/api/invites/{invite['token']}/accept",
                json={
                    "email": "viewer@example.com",
                    "password": "Long-Enough1!",
                    "name": "Виктор",
                },
            ).json()
            forbidden = team_client.post(
                "/api/runs/stream",
                json=dict(first_req, requestId="viewer-stream"),
                headers={"X-Replica-Session": viewer["sessionToken"]},
            )
            self.assertEqual(forbidden.status_code, 403)
            self.assertEqual(forbidden.json()["code"], "forbidden")
