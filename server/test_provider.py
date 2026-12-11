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
    def run_graph(
        self,
        completion=RESULT,
        status=200,
        token_status=200,
        timeout=False,
        segments=SEGMENTS,
    ):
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
                segments, "2026-12-09", "Europe/Moscow", ["Анна", "Олег"]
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
                    "quote": ACTION["quote"],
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
            ("31 февраля", None),
            ("когда-нибудь", None),
        ):
            self.assertEqual(
                provider.resolve_date(expression, date(2026, 12, 9)), expected
            )
