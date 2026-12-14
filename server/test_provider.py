import json
import os
import threading
import time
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

    def test_windowed_chunking_and_overlap_deduplication(self):
        many = [{"id": f"s{i}", "text": f"Анна: Я проверю пункт {i} завтра."} for i in range(1, 76)]
        c1 = {
            "actions": [
                {"title": "Проверить пункт 1", "assignee": "Анна", "deadlineText": "завтра", "segmentId": "s1", "quote": "Я проверю пункт 1 завтра"},
                {"title": "Проверить пункт 60", "assignee": "Анна", "deadlineText": "завтра", "segmentId": "s60", "quote": "Я проверю пункт 60 завтра"},
            ],
            "decisions": [],
            "openQuestions": [],
        }
        c2 = {
            "actions": [
                # Duplicate from overlap window (s60 appears in both chunk 1 and chunk 2)
                {"title": "Проверить пункт 60", "assignee": "Анна", "deadlineText": "завтра", "segmentId": "s60", "quote": "Я проверю пункт 60 завтра"},
                {"title": "Проверить пункт 75", "assignee": "Анна", "deadlineText": "завтра", "segmentId": "s75", "quote": "Я проверю пункт 75 завтра"},
            ],
            "decisions": [],
            "openQuestions": [],
        }
        res, calls = self.run_graph(completion=[c1, c2], segments=many)
        comp_calls = [c for c in calls if "chat/completions" in str(c.url)]
        self.assertEqual(len(comp_calls), 2)
        self.assertEqual(res["agentMeta"]["chunks"], 2)
        self.assertEqual([a["segmentId"] for a in res["actions"]], ["s1", "s60", "s75"])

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
        self.assertIsInstance(provider._RETRY_429_DELAY, tuple)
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
                    time.sleep(0.05)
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
                on_progress=events.append,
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

        def enter_slot():
            nonlocal in_flight, max_in_flight
            with provider.gigachat_slot():
                with lock:
                    in_flight += 1
                    max_in_flight = max(max_in_flight, in_flight)
                time.sleep(0.03)
                with lock:
                    in_flight -= 1

        with patch.dict(
            os.environ,
            {"GIGACHAT_SCOPE": "GIGACHAT_API_PERS"},
            clear=True,
        ):
            with ThreadPoolExecutor(max_workers=2) as pool:
                f1 = pool.submit(enter_slot)
                f2 = pool.submit(enter_slot)
                f1.result()
                f2.result()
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
