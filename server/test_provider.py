import json
import os
import unittest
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
    def run_graph(self, completion=RESULT, status=200, token_status=200, timeout=False):
        calls = []

        def send(request):
            calls.append(request)
            if request.url.path.endswith("oauth"):
                return httpx.Response(token_status, json={"access_token": "temporary"})
            if timeout:
                raise httpx.ReadTimeout("timeout", request=request)
            if isinstance(completion, dict):
                content = json.dumps(completion, ensure_ascii=False)
            else:
                content = completion
            return httpx.Response(
                status,
                json={
                    "choices": [
                        {"message": {"content": content}, "finish_reason": "stop"}
                    ]
                },
            )

        client = httpx.Client(transport=httpx.MockTransport(send))
        with (
            patch.object(provider, "_client", return_value=client),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-key"}, clear=True),
        ):
            result = provider.analyze(
                SEGMENTS, "2026-12-09", "Europe/Moscow", ["Анна", "Олег"]
            )
        return result, calls

    def test_graph(self):
        result, calls = self.run_graph()
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0].headers["Authorization"], "Basic test-key")
        self.assertEqual(calls[1].headers["Authorization"], "Bearer temporary")
        self.assertEqual(
            result["actions"],
            [
                {
                    "title": "Прислать смету",
                    "assignee": "Анна",
                    "dueDate": "2026-12-11",
                    "segmentId": "s1",
                }
            ],
        )

    def test_errors_are_safe(self):
        for status in (400, 401, 403, 429, 500):
            with (
                self.subTest(status=status),
                self.assertRaisesRegex(provider.ProviderError, str(status)),
            ):
                self.run_graph(status=status)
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

    def test_calendar(self):
        from datetime import date

        for expression, expected in (
            ("15 декабря 2026 года", "2026-12-15"),
            ("завтра", "2026-12-10"),
            ("31 февраля", None),
            ("когда-нибудь", None),
        ):
            self.assertEqual(
                provider.resolve_date(expression, date(2026, 12, 9)), expected
            )
