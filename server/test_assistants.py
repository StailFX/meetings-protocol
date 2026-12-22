"""TDD tests for Follow-up Digest and Agenda Copilot LangGraph agents and endpoints."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from server import provider
from server.app import create_app


PASSWORD = "Correct-Horse1!"
ORIGIN = "https://ift-1.brojs.ru"

SAMPLE_TITLES = {
    "m1": "Планёрка по смете",
    "m2": "Согласование договора",
    "m3": "Подготовка запуска",
}

SAMPLE_TASKS = [
    {
        "id": "t-rejected",
        "meetingId": "m1",
        "meetingTitle": "Планёрка по смете",
        "title": "Пересобрать смету для клиента",
        "assignee": "Анна",
        "dueDate": "2026-12-16",
        "status": "todo",
        "assignmentState": "rejected",
    },
    {
        "id": "t-overdue",
        "meetingId": "m2",
        "meetingTitle": "Согласование договора",
        "title": "Проверить договор с юристами",
        "assignee": "Олег",
        "dueDate": "2026-12-10",
        "status": "in_progress",
        "assignmentState": "accepted",
    },
    {
        "id": "t-pending",
        "meetingId": "m1",
        "meetingTitle": "Планёрка по смете",
        "title": "Подтвердить макет приглашения",
        "assignee": "Анна",
        "dueDate": "2026-12-15",
        "status": "todo",
        "assignmentState": "pending",
    },
    {
        "id": "t-upcoming",
        "meetingId": "m3",
        "meetingTitle": "Подготовка запуска",
        "title": "Согласовать релиз с партнёрами",
        "assignee": "Олег",
        "dueDate": "2026-12-18",
        "status": "todo",
        "assignmentState": "accepted",
    },
    {
        "id": "t-later",
        "meetingId": "m3",
        "meetingTitle": "Подготовка запуска",
        "title": "Подготовить итоги года",
        "assignee": "Анна",
        "dueDate": "2026-12-28",
        "status": "todo",
        "assignmentState": "accepted",
    },
    {
        "id": "t-done",
        "meetingId": "m2",
        "meetingTitle": "Согласование договора",
        "title": "Отправить приложение клиенту",
        "assignee": "Олег",
        "dueDate": "2026-12-09",
        "status": "done",
        "assignmentState": "accepted",
    },
]

SAMPLE_QUESTIONS = [
    {
        "id": "q-open",
        "meetingId": "m1",
        "meetingTitle": "Планёрка по смете",
        "text": "Какой язык нужен для второй версии?",
        "status": "open",
    },
    {
        "id": "q-closed",
        "meetingId": "m3",
        "meetingTitle": "Подготовка запуска",
        "text": "Утверждён ли логотип?",
        "status": "closed",
    },
]


def _mock_gigachat_transport(responses):
    calls = []
    queue = list(responses)

    def send(request):
        calls.append(request)
        if request.url.path.endswith("oauth"):
            return httpx.Response(
                200,
                json={
                    "access_token": f"tok-{len(calls)}",
                    "expires_at": 9_999_999_999_000,
                },
            )
        item = queue.pop(0)
        if isinstance(item, Exception):
            raise item
        status = 200
        body = item
        usage = None
        if isinstance(item, tuple):
            status, body = item[:2]
            usage = item[2] if len(item) > 2 else None
        if isinstance(body, dict):
            content = json.dumps(body, ensure_ascii=False)
        else:
            content = body
        payload = {
            "choices": [
                {"message": {"content": content}, "finish_reason": "stop"}
            ]
        }
        if usage is not None:
            payload["usage"] = usage
        return httpx.Response(status, json=payload)

    return calls, lambda: httpx.Client(transport=httpx.MockTransport(send))


class AssistantsAgentTests(unittest.TestCase):
    def setUp(self):
        provider.clear_token_cache()

    def test_digest_live_verifies_refs_and_repairs_hallucinated_id(self):
        from server import assistants

        bad_turn = {
            "headline": "Есть просрочки и открытые вопросы на 14.12.2026.",
            "highlights": [
                {
                    "text": "Открыт вопрос по языку второй версии.",
                    "ref": {"kind": "question", "id": "q-open", "meetingId": "m1"},
                }
            ],
            "risks": [
                {
                    "text": "Выдуманная задача горит.",
                    "ref": {"kind": "task", "id": "t-fake-999", "meetingId": "m1"},
                }
            ],
            "nextSteps": [
                {
                    "text": "Согласовать релиз.",
                    "ref": {"kind": "task", "id": "t-upcoming", "meetingId": "m3"},
                }
            ],
        }
        repaired_turn = {
            "headline": "Есть 1 просрочка, 1 отклонённое поручение и 1 открытый вопрос.",
            "highlights": [
                {
                    "text": "Открыт вопрос: какой язык нужен для второй версии.",
                    "ref": {"kind": "question", "id": "q-open", "meetingId": "m1"},
                }
            ],
            "risks": [
                {
                    "text": "Просрочена проверка договора с юристами.",
                    "ref": {"kind": "task", "id": "t-overdue", "meetingId": "m2"},
                }
            ],
            "nextSteps": [
                {
                    "text": "Подтвердить макет приглашения.",
                    "ref": {"kind": "task", "id": "t-pending", "meetingId": "m1"},
                }
            ],
        }
        calls, client_factory = _mock_gigachat_transport(
            [
                (200, bad_turn, {"prompt_tokens": 110, "completion_tokens": 60, "total_tokens": 170}),
                (200, repaired_turn, {"prompt_tokens": 180, "completion_tokens": 70, "total_tokens": 250}),
            ]
        )
        with (
            patch.object(provider, "_client", side_effect=client_factory),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=True),
        ):
            res = assistants.generate_digest(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                meeting_id=None,
                as_of_date="2026-12-14",
                mode="live",
            )

        comp_calls = [c for c in calls if "chat/completions" in str(c.url)]
        self.assertEqual(len(comp_calls), 2)
        second_payload = json.loads(comp_calls[1].content.decode("utf-8"))
        self.assertEqual(len(second_payload["messages"]), 4)
        self.assertEqual(second_payload["messages"][2]["role"], "assistant")
        self.assertIn("t-fake-999", second_payload["messages"][3]["content"])

        self.assertEqual(res["mode"], "live")
        self.assertNotIn("fallbackReason", res)
        self.assertEqual(res["asOfDate"], "2026-12-14")
        self.assertTrue(res["scopeTitle"])
        self.assertEqual(res["agentMeta"]["attempts"], 2)
        self.assertEqual(res["agentMeta"]["repairs"], 1)
        self.assertEqual(
            res["agentMeta"]["tokens"],
            {"prompt": 290, "completion": 130, "total": 420},
        )
        self.assertEqual(
            res["risks"][0]["ref"],
            {"kind": "task", "id": "t-overdue", "meetingId": "m2"},
        )
        self.assertIn(res["headline"], res["shareText"])
        self.assertIn("Просрочена проверка договора с юристами.", res["shareText"])

        # Persistent hallucination across both turns must degrade to deterministic fallback.
        provider.clear_token_cache()
        done_ref_turn = dict(
            bad_turn,
            risks=[
                {
                    "text": "Закрытая задача.",
                    "ref": {"kind": "task", "id": "t-done", "meetingId": "m2"},
                }
            ],
        )
        calls2, client_factory2 = _mock_gigachat_transport([done_ref_turn, done_ref_turn])
        with (
            patch.object(provider, "_client", side_effect=client_factory2),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=True),
        ):
            fb = assistants.generate_digest(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                meeting_id=None,
                as_of_date="2026-12-14",
                mode="live",
            )
        self.assertEqual(fb["mode"], "fallback")
        self.assertTrue(fb.get("fallbackReason"))
        all_refs = [
            b["ref"]
            for sec in ("highlights", "risks", "nextSteps")
            for b in fb[sec]
            if b["ref"] is not None
        ]
        self.assertTrue(all(r["id"] not in ("t-done", "q-closed", "t-fake-999") for r in all_refs))

        # Out-of-scope meetingId hallucination when meeting_id="m1" is specified must be rejected
        provider.clear_token_cache()
        wrong_scope_turn = dict(
            bad_turn,
            risks=[
                {
                    "text": "Задача из другой встречи.",
                    "ref": {"kind": "task", "id": "t-overdue", "meetingId": "m2"},
                }
            ],
        )
        _, client_factory3 = _mock_gigachat_transport([wrong_scope_turn, wrong_scope_turn])
        with (
            patch.object(provider, "_client", side_effect=client_factory3),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=True),
        ):
            scoped_fb = assistants.generate_digest(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                meeting_id="m1",
                as_of_date="2026-12-14",
                mode="live",
            )
        self.assertEqual(scoped_fb["mode"], "fallback")
        self.assertEqual(scoped_fb["scopeTitle"], "Планёрка по смете")
        for sec in ("highlights", "risks", "nextSteps"):
            for b in scoped_fb[sec]:
                if b["ref"] is not None:
                    self.assertEqual(b["ref"]["meetingId"], "m1")

    def test_digest_manual_and_fallback_on_provider_error_never_fail(self):
        from server import assistants

        with patch.object(provider, "call_gigachat", side_effect=AssertionError("must not call LLM")):
            manual = assistants.generate_digest(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                meeting_id=None,
                as_of_date="2026-12-14",
                mode="manual",
            )
        self.assertEqual(manual["mode"], "manual")
        self.assertNotIn("fallbackReason", manual)
        self.assertEqual(manual["agentMeta"]["attempts"], 0)
        self.assertEqual(manual["agentMeta"]["repairs"], 0)
        self.assertNotIn("tokens", manual["agentMeta"])
        self.assertNotIn("model", manual["agentMeta"])
        self.assertIn(manual["headline"], manual["shareText"])

        # Grouping semantics match followup.ts: overdue=1, unconfirmed=2, upcoming=1, openQuestions=1
        risk_ids = [b["ref"]["id"] for b in manual["risks"] if b["ref"]]
        next_ids = [b["ref"]["id"] for b in manual["nextSteps"] if b["ref"]]
        high_ids = [b["ref"]["id"] for b in manual["highlights"] if b["ref"]]
        self.assertEqual(set(risk_ids), {"t-overdue", "t-rejected"})
        self.assertEqual(set(next_ids), {"t-pending", "t-upcoming"})
        self.assertEqual(high_ids, ["q-open"])
        self.assertNotIn("t-done", risk_ids + next_ids + high_ids)
        self.assertNotIn("q-closed", risk_ids + next_ids + high_ids)
        self.assertNotIn("t-later", risk_ids + next_ids + high_ids)

        # Provider 503 and timeout degrade cleanly to mode="fallback" without leaking data to logs
        secret_tasks = [
            dict(SAMPLE_TASKS[0], title="Секретный бюджет 998877"),
            *SAMPLE_TASKS[1:],
        ]
        for err_resp in [(503, {"error": "down"}), httpx.ReadTimeout("timeout")]:
            provider.clear_token_cache()
            _, client_factory = _mock_gigachat_transport([err_resp])
            with (
                patch.object(provider, "_client", side_effect=client_factory),
                patch.object(provider, "_RETRY_429_DELAY", 0),
                patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred-secret"}, clear=True),
                self.assertLogs("replica.assistants", level="WARNING") as logs,
            ):
                fb = assistants.generate_digest(
                    secret_tasks,
                    SAMPLE_QUESTIONS,
                    SAMPLE_TITLES,
                    meeting_id="m1",
                    as_of_date="2026-12-14",
                    mode="live",
                )
            self.assertEqual(fb["mode"], "fallback")
            self.assertEqual(fb["scopeTitle"], "Планёрка по смете")
            self.assertTrue(fb.get("fallbackReason"))
            self.assertNotIn("GigaChat", fb["fallbackReason"])
            self.assertNotIn("503", fb["fallbackReason"])
            self.assertTrue(fb["shareText"])
            log_text = "\n".join(logs.output)
            self.assertNotIn("998877", log_text)
            self.assertNotIn("test-cred-secret", log_text)
            for sec in ("highlights", "risks", "nextSteps"):
                for bullet in fb[sec]:
                    if bullet["ref"] is not None:
                        self.assertEqual(bullet["ref"]["meetingId"], "m1")

        # Missing GIGACHAT_CREDENTIALS also degrades cleanly
        with patch.dict(os.environ, {}, clear=True):
            fb_nocred = assistants.generate_digest(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                meeting_id=None,
                as_of_date="2026-12-14",
                mode="live",
            )
        self.assertEqual(fb_nocred["mode"], "fallback")
        self.assertTrue(fb_nocred.get("fallbackReason"))

    def test_agenda_suggest_respects_budget_excludes_refs_and_normalizes_minutes(self):
        from server import assistants

        # Turn 1 returns invalid excluded ref + done ref; turn 2 returns valid refs that overshoot tight 10-min budget
        bad_agenda = {
            "title": "Синхронизация команды",
            "items": [
                {
                    "title": "Исключённая задача",
                    "lead": "Анна",
                    "minutes": 5,
                    "ref": {"kind": "task", "id": "t-rejected", "meetingId": "m1"},
                    "reason": "Уже в повестке",
                },
                {
                    "title": "Закрытая задача",
                    "lead": "Олег",
                    "minutes": 5,
                    "ref": {"kind": "task", "id": "t-done", "meetingId": "m2"},
                    "reason": "Готово",
                },
            ],
        }
        overshoot_agenda = {
            "title": "Синхронизация по рискам",
            "items": [
                {
                    "title": "Проверить договор",
                    "lead": "Олег",
                    "minutes": 6,
                    "ref": {"kind": "task", "id": "t-overdue", "meetingId": "m2"},
                    "reason": "Срок уже прошёл",
                },
                {
                    "title": "Язык второй версии",
                    "lead": "",
                    "minutes": 5,
                    "ref": {"kind": "question", "id": "q-open", "meetingId": "m1"},
                    "reason": "Открытый вопрос",
                },
                {
                    "title": "Дубликат вопроса",
                    "lead": "",
                    "minutes": 4,
                    "ref": {"kind": "question", "id": "q-open", "meetingId": "m1"},
                    "reason": "Повтор",
                },
                {
                    "title": "Макет приглашения",
                    "lead": "Анна",
                    "minutes": 4,
                    "ref": {"kind": "task", "id": "t-pending", "meetingId": "m1"},
                    "reason": "Ждёт подтверждения",
                },
            ],
        }
        _, client_factory = _mock_gigachat_transport(
            [
                (200, bad_agenda, {"prompt_tokens": 90, "completion_tokens": 50, "total_tokens": 140}),
                (200, overshoot_agenda, {"prompt_tokens": 140, "completion_tokens": 80, "total_tokens": 220}),
            ]
        )
        with (
            patch.object(provider, "_client", side_effect=client_factory),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=True),
        ):
            res = assistants.suggest_agenda(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                budget_minutes=10,
                meeting_date="2026-12-14",
                title="",
                mode="live",
                exclude_refs=[{"kind": "task", "id": "t-rejected", "meetingId": "m1"}],
            )

        self.assertEqual(res["mode"], "live")
        self.assertEqual(res["agentMeta"]["repairs"], 1)
        self.assertEqual(
            res["agentMeta"]["tokens"],
            {"prompt": 230, "completion": 130, "total": 360},
        )
        self.assertTrue(res["items"])
        self.assertLessEqual(sum(it["minutes"] for it in res["items"]), 10)
        self.assertTrue(all(isinstance(it["minutes"], int) and it["minutes"] >= 2 for it in res["items"]))
        refs = [
            (it["ref"]["kind"], it["ref"]["id"], it["ref"]["meetingId"])
            for it in res["items"]
            if it["ref"] is not None
        ]
        self.assertEqual(len(refs), len(set(refs)))
        ref_ids = {r[1] for r in refs}
        self.assertNotIn("t-rejected", ref_ids)
        self.assertNotIn("t-done", ref_ids)
        self.assertNotIn("q-closed", ref_ids)

        # Deterministic manual ordering: rejected > overdue > open questions > pending > upcoming
        manual = assistants.suggest_agenda(
            SAMPLE_TASKS,
            SAMPLE_QUESTIONS,
            SAMPLE_TITLES,
            budget_minutes=30,
            meeting_date="2026-12-14",
            title="",
            mode="manual",
            exclude_refs=None,
        )
        self.assertEqual(manual["mode"], "manual")
        self.assertLessEqual(sum(it["minutes"] for it in manual["items"]), 30)
        self.assertTrue(all(it["minutes"] >= 2 for it in manual["items"]))
        manual_ids = [it["ref"]["id"] for it in manual["items"] if it["ref"]]
        self.assertEqual(
            manual_ids[:5],
            ["t-rejected", "t-overdue", "q-open", "t-pending", "t-upcoming"],
        )
        self.assertNotIn("t-done", manual_ids)
        self.assertNotIn("q-closed", manual_ids)

        # Tight 5-minute budget with overshooting LLM normalizes safely (minutes >= 2, sum <= 5)
        provider.clear_token_cache()
        tight_overshoot = {
            "title": "Быстрая сверка",
            "items": [
                {
                    "title": "Тема 1",
                    "lead": "Олег",
                    "minutes": 4,
                    "ref": {"kind": "task", "id": "t-overdue", "meetingId": "m2"},
                    "reason": "Просрочено",
                },
                {
                    "title": "Тема 2",
                    "lead": "Анна",
                    "minutes": 4,
                    "ref": {"kind": "task", "id": "t-rejected", "meetingId": "m1"},
                    "reason": "Отклонено",
                },
                {
                    "title": "Тема 3",
                    "lead": "",
                    "minutes": 4,
                    "ref": {"kind": "question", "id": "q-open", "meetingId": "m1"},
                    "reason": "Вопрос",
                },
            ],
        }
        _, tight_factory = _mock_gigachat_transport([tight_overshoot])
        with (
            patch.object(provider, "_client", side_effect=tight_factory),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=True),
        ):
            tight_res = assistants.suggest_agenda(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                budget_minutes=5,
                meeting_date="2026-12-14",
                mode="live",
            )
        self.assertEqual(tight_res["mode"], "live")
        self.assertGreaterEqual(len(tight_res["items"]), 1)
        self.assertLessEqual(sum(it["minutes"] for it in tight_res["items"]), 5)
        self.assertTrue(all(isinstance(it["minutes"], int) and it["minutes"] >= 2 for it in tight_res["items"]))

        # Persistent invalid ref across both agenda turns falls back deterministically
        provider.clear_token_cache()
        _, bad_factory2 = _mock_gigachat_transport([bad_agenda, bad_agenda])
        with (
            patch.object(provider, "_client", side_effect=bad_factory2),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=True),
        ):
            fb_agenda = assistants.suggest_agenda(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                budget_minutes=20,
                meeting_date="2026-12-14",
                mode="live",
                exclude_refs=[{"kind": "task", "id": "t-rejected", "meetingId": "m1"}],
            )
        self.assertEqual(fb_agenda["mode"], "fallback")
        self.assertTrue(fb_agenda.get("fallbackReason"))
        fb_ids = {it["ref"]["id"] for it in fb_agenda["items"] if it["ref"]}
        self.assertNotIn("t-rejected", fb_ids)
        self.assertNotIn("t-done", fb_ids)

        # Empty open sources returns clean starter topics fitting tight budget with ref=None
        empty = assistants.suggest_agenda(
            [t for t in SAMPLE_TASKS if t["status"] == "done"],
            [q for q in SAMPLE_QUESTIONS if q["status"] == "closed"],
            SAMPLE_TITLES,
            budget_minutes=5,
            meeting_date="2026-12-14",
            title="Короткий синк",
            mode="manual",
        )
        self.assertEqual(empty["title"], "Короткий синк")
        self.assertGreaterEqual(len(empty["items"]), 1)
        self.assertLessEqual(sum(it["minutes"] for it in empty["items"]), 5)
        self.assertTrue(all(it["minutes"] >= 2 and it["ref"] is None for it in empty["items"]))

    def test_agenda_null_lead_normalizes_without_repair(self):
        from server import assistants

        null_lead_agenda = {
            "title": "Обсуждение открытого вопроса",
            "items": [
                {
                    "title": "Какой язык нужен для второй версии?",
                    "lead": None,
                    "minutes": 10,
                    "ref": {"kind": "question", "id": "q-open", "meetingId": "m1"},
                    "reason": "Открытый вопрос без зафиксированного решения.",
                }
            ],
        }
        calls, client_factory = _mock_gigachat_transport([null_lead_agenda])
        with (
            patch.object(provider, "_client", side_effect=client_factory),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=True),
        ):
            res = assistants.suggest_agenda(
                [],
                [SAMPLE_QUESTIONS[0]],
                SAMPLE_TITLES,
                budget_minutes=15,
                meeting_date="2026-12-14",
                mode="live",
            )

        comp_calls = [c for c in calls if "chat/completions" in str(c.url)]
        self.assertEqual(len(comp_calls), 1)
        sent_user_payload = json.loads(
            json.loads(comp_calls[0].content.decode("utf-8"))["messages"][1]["content"]
        )
        self.assertEqual(sent_user_payload["sources"][0]["lead"], "")
        self.assertEqual(res["mode"], "live")
        self.assertEqual(res["agentMeta"]["attempts"], 1)
        self.assertEqual(res["agentMeta"]["repairs"], 0)
        self.assertEqual(res["items"][0]["lead"], "")
        self.assertIsInstance(res["items"][0]["lead"], str)

    def test_assistants_share_oauth_cache_with_provider(self):
        from server import assistants

        calls = []

        def send(request):
            calls.append(request)
            if request.url.path.endswith("oauth"):
                return httpx.Response(
                    200,
                    json={"access_token": "shared-tok", "expires_at": 9_999_999_999_000},
                )
            url = str(request.url)
            body = json.loads(request.content.decode("utf-8"))
            user_msg = body["messages"][1]["content"]
            if "segments" in user_msg:
                content = json.dumps({"actions": [], "decisions": [], "openQuestions": []})
            elif "as_of_date" in user_msg:
                content = json.dumps(
                    {
                        "headline": "Сводка готова.",
                        "highlights": [],
                        "risks": [],
                        "nextSteps": [],
                    },
                    ensure_ascii=False,
                )
            else:
                content = json.dumps(
                    {
                        "title": "Повестка",
                        "items": [
                            {
                                "title": "Проверка договора",
                                "lead": "Олег",
                                "minutes": 5,
                                "ref": {"kind": "task", "id": "t-overdue", "meetingId": "m2"},
                                "reason": "Просрочено",
                            }
                        ],
                    },
                    ensure_ascii=False,
                )
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": content}, "finish_reason": "stop"}]},
            )

        with (
            patch.object(
                provider,
                "_client",
                side_effect=lambda: httpx.Client(transport=httpx.MockTransport(send)),
            ),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "shared-key"}, clear=True),
        ):
            provider.analyze(
                [{"id": "s1", "text": "Анна: обсудили план."}],
                "2026-12-14",
                "Europe/Moscow",
                ["Анна"],
            )
            assistants.generate_digest(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                meeting_id=None,
                as_of_date="2026-12-14",
                mode="live",
            )
            assistants.suggest_agenda(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                budget_minutes=15,
                meeting_date="2026-12-14",
                mode="live",
            )

        oauth_calls = [c for c in calls if c.url.path.endswith("oauth")]
        comp_calls = [c for c in calls if "chat/completions" in str(c.url)]
        self.assertEqual(len(oauth_calls), 1)
        self.assertEqual(len(comp_calls), 3)

        # Transient 429 retry works via shared provider.call_gigachat
        digest_ok = {
            "headline": "Сводка после 429.",
            "highlights": [],
            "risks": [],
            "nextSteps": [],
        }
        calls_429, factory_429 = _mock_gigachat_transport([(429, {"error": "rate"}), digest_ok])
        with (
            patch.object(provider, "_client", side_effect=factory_429),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "shared-key"}, clear=True),
        ):
            retried = assistants.generate_digest(
                SAMPLE_TASKS,
                SAMPLE_QUESTIONS,
                SAMPLE_TITLES,
                meeting_id=None,
                as_of_date="2026-12-14",
                mode="live",
            )
        self.assertEqual(retried["mode"], "live")
        self.assertEqual(len([c for c in calls_429 if "chat/completions" in str(c.url)]), 2)


class AssistantsApiTests(unittest.TestCase):
    def setUp(self):
        provider.clear_token_cache()
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "assistants.sqlite3"

    def make_team_app(self, **env):
        settings = {
            "REPLICA_AUTH": "1",
            "REPLICA_LEGACY_SESSION": "",
            "REPLICA_CORS_ORIGINS": ORIGIN,
            **env,
        }
        with patch.dict(os.environ, settings, clear=False):
            return create_app(self.path)

    def register_and_invite(self, app):
        reg_client = TestClient(app, base_url="https://localhost", headers={"Origin": ORIGIN})
        owner = reg_client.post(
            "/api/auth/register",
            json={
                "email": "owner@example.com",
                "password": PASSWORD,
                "name": "Анна",
                "teamName": "Команда",
            },
        ).json()
        invite_viewer = reg_client.post(
            "/api/team/invites",
            json={"role": "viewer", "email": "viewer@example.com"},
            headers={"X-Replica-Session": owner["sessionToken"]},
        ).json()
        viewer_client = TestClient(app, base_url="https://localhost", headers={"Origin": ORIGIN})
        viewer = viewer_client.post(
            f"/api/invites/{invite_viewer['token']}/accept",
            json={"email": "viewer@example.com", "password": PASSWORD, "name": "Виктор"},
        ).json()
        client = TestClient(app, base_url="https://localhost", headers={"Origin": ORIGIN})
        self.assertEqual(
            client.post(
                "/api/demo/seed",
                json={},
                headers={"X-Replica-Session": owner["sessionToken"]},
            ).status_code,
            200,
        )
        client.cookies.clear()
        return client, owner["sessionToken"], viewer["sessionToken"]

    def test_api_endpoints_permissions_and_assistant_quota_fallback(self):
        app = self.make_team_app(
            REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR="1",
            REPLICA_MAX_LIVE_RUNS_PER_HOUR="1",
        )
        client, owner_tok, viewer_tok = self.register_and_invite(app)

        # Unauthenticated rejected
        anon = TestClient(app, base_url="https://localhost", headers={"Origin": ORIGIN})
        self.assertEqual(
            anon.post("/api/followup/digest", json={"asOfDate": "2026-12-14", "mode": "manual"}).status_code,
            401,
        )
        self.assertEqual(
            anon.post(
                "/api/agendas/suggest",
                json={"budgetMinutes": 30, "date": "2026-12-14", "mode": "manual"},
            ).status_code,
            401,
        )

        # Viewer CAN call manual digest (200), CANNOT call live digest (403), and CANNOT call agenda suggest (403)
        viewer_digest = client.post(
            "/api/followup/digest",
            json={"asOfDate": "2026-12-14", "mode": "manual"},
            headers={"X-Replica-Session": viewer_tok},
        )
        self.assertEqual(viewer_digest.status_code, 200, viewer_digest.text)
        self.assertEqual(viewer_digest.json()["mode"], "manual")
        self.assertEqual(viewer_digest.headers.get("access-control-allow-origin"), ORIGIN)
        self.assertNotIn("savedAt", viewer_digest.json())

        viewer_live = client.post(
            "/api/followup/digest",
            json={"asOfDate": "2026-12-14", "mode": "live"},
            headers={"X-Replica-Session": viewer_tok},
        )
        self.assertEqual(viewer_live.status_code, 403)
        self.assertEqual(viewer_live.json()["code"], "forbidden")

        viewer_agenda = client.post(
            "/api/agendas/suggest",
            json={"budgetMinutes": 30, "date": "2026-12-14", "mode": "manual"},
            headers={"X-Replica-Session": viewer_tok},
        )
        self.assertEqual(viewer_agenda.status_code, 403)
        self.assertEqual(viewer_agenda.json()["code"], "forbidden")

        # Provider failure refunds assistant quota slot while returning HTTP 200 mode="fallback"
        _, fail_factory = _mock_gigachat_transport([(503, {"error": "down"})])
        with (
            patch.object(provider, "_client", side_effect=fail_factory),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=False),
        ):
            failed_live = client.post(
                "/api/followup/digest",
                json={"asOfDate": "2026-12-14", "mode": "live"},
                headers={"X-Replica-Session": owner_tok},
            )
        self.assertEqual(failed_live.status_code, 200, failed_live.text)
        self.assertEqual(failed_live.json()["mode"], "fallback")
        self.assertTrue(failed_live.json().get("fallbackReason"))

        # Slot was refunded, so 1st succeeding live call returns mode == "live"
        digest_ok = {
            "headline": "Сводка на 14.12.2026.",
            "highlights": [
                {
                    "text": "Вопрос по языку второй версии.",
                    "ref": {"kind": "question", "id": "q1", "meetingId": "m1"},
                }
            ],
            "risks": [
                {
                    "text": "Договор просрочен.",
                    "ref": {"kind": "task", "id": "t2", "meetingId": "m2"},
                }
            ],
            "nextSteps": [],
        }
        _, ok_factory = _mock_gigachat_transport([digest_ok])
        with (
            patch.object(provider, "_client", side_effect=ok_factory),
            patch.object(provider, "_RETRY_429_DELAY", 0),
            patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=False),
        ):
            live_1 = client.post(
                "/api/followup/digest",
                json={"asOfDate": "2026-12-14", "mode": "live"},
                headers={"X-Replica-Session": owner_tok},
            )
        self.assertEqual(live_1.status_code, 200, live_1.text)
        self.assertEqual(live_1.json()["mode"], "live")

        # 2nd live assistant call in the same team hits quota -> HTTP 200 fallback (NO 429, 0 LLM calls)
        with patch.object(provider, "call_gigachat", side_effect=AssertionError("quota must block LLM")):
            live_2 = client.post(
                "/api/agendas/suggest",
                json={"budgetMinutes": 30, "date": "2026-12-15", "mode": "live"},
                headers={"X-Replica-Session": owner_tok},
            )
        self.assertEqual(live_2.status_code, 200, live_2.text)
        self.assertEqual(live_2.json()["mode"], "fallback")
        self.assertTrue(live_2.json().get("fallbackReason"))
        self.assertTrue(live_2.json()["items"])

        # Assistant quota is decoupled from REPLICA_MAX_LIVE_RUNS_PER_HOUR: live protocol run STILL works
        with patch(
            "server.provider.analyze",
            return_value={"actions": [], "decisions": [], "openQuestions": []},
        ):
            run_resp = client.post(
                "/api/runs",
                json={
                    "requestId": "proto-still-allowed",
                    "transcript": "Анна: обсудили план.",
                    "participants": ["Анна"],
                    "meetingDate": "2026-12-14",
                    "timeZone": "Europe/Moscow",
                    "mode": "live",
                },
                headers={"X-Replica-Session": owner_tok},
            )
        self.assertEqual(run_resp.status_code, 200, run_resp.text)

    def test_unlimited_and_default_assistant_quota_and_validation(self):
        # Explicit "0" disables cap
        app_unlimited = self.make_team_app(REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR="0")
        client, owner_tok, _ = self.register_and_invite(app_unlimited)
        agenda_ok = {
            "title": "Рабочая встреча",
            "items": [
                {
                    "title": "Проверить договор",
                    "lead": "Олег",
                    "minutes": 10,
                    "ref": {"kind": "task", "id": "t2", "meetingId": "m2"},
                    "reason": "Просрочено",
                }
            ],
        }
        for idx in range(2):
            provider.clear_token_cache()
            _, ok_factory = _mock_gigachat_transport([agenda_ok])
            with (
                patch.object(provider, "_client", side_effect=ok_factory),
                patch.object(provider, "_RETRY_429_DELAY", 0),
                patch.dict(os.environ, {"GIGACHAT_CREDENTIALS": "test-cred"}, clear=False),
            ):
                resp = client.post(
                    "/api/agendas/suggest",
                    json={"budgetMinutes": 30, "date": "2026-12-15", "mode": "live"},
                    headers={"X-Replica-Session": owner_tok},
                )
            self.assertEqual(resp.status_code, 200, f"call {idx}: {resp.text}")
            self.assertEqual(resp.json()["mode"], "live")

        # Validation checks
        bad_digest = client.post(
            "/api/followup/digest",
            json={"asOfDate": "14.12.2026", "mode": "live"},
            headers={"X-Replica-Session": owner_tok},
        )
        self.assertEqual(bad_digest.status_code, 422)
        self.assertIn("asOfDate", bad_digest.json()["fields"])

        bad_agenda = client.post(
            "/api/agendas/suggest",
            json={"budgetMinutes": 4, "date": "2026-12-15", "mode": "manual"},
            headers={"X-Replica-Session": owner_tok},
        )
        self.assertEqual(bad_agenda.status_code, 422)
        self.assertIn("budgetMinutes", bad_agenda.json()["fields"])

        # Default quota when unset is 30
        with patch.dict(os.environ, {}, clear=True):
            from server.app import _positive_limit

            self.assertEqual(_positive_limit("REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR", default=30), 30)
            with patch.dict(os.environ, {"REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR": "0"}):
                self.assertEqual(_positive_limit("REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR", default=30), 0)
            with patch.dict(os.environ, {"REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR": ""}):
                self.assertEqual(_positive_limit("REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR", default=30), 30)

        # Lead can call both, member can call digest only, legacy session can call both
        reg_client = TestClient(app_unlimited, base_url="https://localhost", headers={"Origin": ORIGIN})
        for role in ("lead", "member"):
            inv = reg_client.post(
                "/api/team/invites",
                json={"role": role, "email": f"{role}@example.com"},
                headers={"X-Replica-Session": owner_tok},
            ).json()
            acc = TestClient(app_unlimited, base_url="https://localhost", headers={"Origin": ORIGIN}).post(
                f"/api/invites/{inv['token']}/accept",
                json={"email": f"{role}@example.com", "password": PASSWORD, "name": role.title()},
            ).json()
            tok = acc["sessionToken"]
            self.assertEqual(
                client.post(
                    "/api/followup/digest",
                    json={"asOfDate": "2026-12-14", "mode": "manual"},
                    headers={"X-Replica-Session": tok},
                ).status_code,
                200,
            )
            ag_resp = client.post(
                "/api/agendas/suggest",
                json={"budgetMinutes": 20, "date": "2026-12-15", "mode": "manual"},
                headers={"X-Replica-Session": tok},
            )
            self.assertEqual(ag_resp.status_code, 200 if role == "lead" else 403)

        # Legacy session mode works for both endpoints
        with patch.dict(
            os.environ,
            {"REPLICA_AUTH": "", "REPLICA_LEGACY_SESSION": "", "REPLICA_CORS_ORIGINS": ORIGIN},
            clear=False,
        ):
            legacy_app = create_app(self.path.with_name("legacy.sqlite3"))
        legacy_client = TestClient(legacy_app, base_url="https://localhost", headers={"Origin": ORIGIN})
        tok = legacy_client.get("/api/session").json()["sessionToken"]
        headers = {"X-Replica-Session": tok}
        self.assertEqual(
            legacy_client.post(
                "/api/followup/digest",
                json={"asOfDate": "2026-12-14", "mode": "manual"},
                headers=headers,
            ).status_code,
            200,
        )
        self.assertEqual(
            legacy_client.post(
                "/api/agendas/suggest",
                json={"budgetMinutes": 20, "date": "2026-12-15", "mode": "manual"},
                headers=headers,
            ).status_code,
            200,
        )

    def test_viewer_digest_isolation_as_of_date_filter_and_archived_tasks_excluded_from_suggest(self):
        from server import assistants

        app = self.make_team_app()
        client, owner_tok, viewer_tok = self.register_and_invite(app)
        owner_headers = {"X-Replica-Session": owner_tok}
        viewer_headers = {"X-Replica-Session": viewer_tok}

        # Before any digest is saved, asOfDate filter returns 404 while omitted returns None
        self.assertIsNone(client.get("/api/followup/digest/latest", headers=owner_headers).json()["digest"])
        self.assertEqual(
            client.get("/api/followup/digest/latest?asOfDate=2026-12-14", headers=owner_headers).status_code,
            404,
        )
        self.assertEqual(
            client.get("/api/followup/digest/latest?asOfDate=bad-date", headers=owner_headers).status_code,
            422,
        )

        # Owner saves a digest for 2026-12-14
        saved = client.post(
            "/api/followup/digest",
            json={"asOfDate": "2026-12-14", "mode": "manual"},
            headers=owner_headers,
        )
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertTrue(saved.json().get("savedAt"))

        # Viewer live digest is forbidden (0 LLM calls) and viewer manual digest does NOT overwrite saved_digests
        with patch.object(provider, "call_gigachat", side_effect=AssertionError("viewer must not invoke LLM")):
            denied = client.post(
                "/api/followup/digest",
                json={"asOfDate": "2026-12-20", "mode": "live"},
                headers=viewer_headers,
            )
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(denied.json()["code"], "forbidden")

        viewer_manual = client.post(
            "/api/followup/digest",
            json={"asOfDate": "2026-12-20", "mode": "manual"},
            headers=viewer_headers,
        )
        self.assertEqual(viewer_manual.status_code, 200, viewer_manual.text)
        self.assertEqual(viewer_manual.json()["asOfDate"], "2026-12-20")
        self.assertNotIn("savedAt", viewer_manual.json())

        # Latest saved digest is still owner's 2026-12-14 digest; mismatched asOfDate returns 404
        latest_match = client.get("/api/followup/digest/latest?asOfDate=2026-12-14", headers=viewer_headers)
        self.assertEqual(latest_match.status_code, 200, latest_match.text)
        self.assertEqual(latest_match.json()["digest"]["asOfDate"], "2026-12-14")
        self.assertEqual(
            client.get("/api/followup/digest/latest?asOfDate=2026-12-20", headers=owner_headers).status_code,
            404,
        )

        # Archive overdue task t2 -> must be excluded from POST /api/agendas/suggest and assistants.suggest_agenda
        tasks = client.get("/api/tasks", headers=owner_headers).json()["tasks"]
        t2 = next(t for t in tasks if t["id"].endswith("t2"))
        arch = client.post(
            f"/api/tasks/{t2['id']}",
            json={"requestId": "arch-t2", "expectedRevision": t2["revision"], "patch": {"archived": True}},
            headers=owner_headers,
        )
        self.assertEqual(arch.status_code, 200, arch.text)
        suggested = client.post(
            "/api/agendas/suggest",
            json={"budgetMinutes": 60, "date": "2026-12-14", "mode": "manual"},
            headers=owner_headers,
        )
        self.assertEqual(suggested.status_code, 200, suggested.text)
        suggested_task_ids = {
            it["ref"]["id"] for it in suggested.json()["items"] if it.get("ref") and it["ref"]["kind"] == "task"
        }
        self.assertNotIn(t2["id"], suggested_task_ids)

        # Direct call to assistants.suggest_agenda also filters out archived=True tasks
        direct = assistants.suggest_agenda(
            [dict(SAMPLE_TASKS[1], archived=True)],
            [],
            SAMPLE_TITLES,
            budget_minutes=20,
            meeting_date="2026-12-14",
            mode="manual",
        )
        self.assertFalse(any(it.get("ref") for it in direct["items"]))


if __name__ == "__main__":
    unittest.main()
