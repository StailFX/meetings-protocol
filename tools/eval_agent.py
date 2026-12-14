import argparse
import json
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from server import provider  # noqa: E402

DEFAULT_DATASET_PATH = REPO_ROOT / "server" / "eval_dataset.json"


def _norm(text: str) -> str:
    return text.casefold().replace("ё", "е")


def load_dataset(path: Path | str = DEFAULT_DATASET_PATH) -> list[dict]:
    """Load evaluation cases from a JSON file."""
    target = Path(path)
    with target.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    if isinstance(data, dict) and isinstance(data.get("cases"), list):
        return data["cases"]
    if isinstance(data, list):
        return data
    raise ValueError(f"Unsupported dataset format in {target}")


def select_cases(cases: list[dict], cases_arg: str | None) -> list[dict]:
    """Filter cases by count (--cases N) or comma-separated case IDs."""
    if cases_arg is None:
        return list(cases)
    raw = str(cases_arg).strip()
    if not raw:
        raise ValueError("--cases must not be empty")
    if raw.lstrip("-").isdigit():
        count = int(raw)
        if count <= 0:
            raise ValueError("--cases count must be positive")
        return list(cases[:count])

    wanted = [item.strip() for item in raw.split(",") if item.strip()]
    by_id = {case["id"]: case for case in cases}
    missing = [cid for cid in wanted if cid not in by_id]
    if missing:
        raise ValueError(f"Unknown case id(s): {', '.join(missing)}")
    return [by_id[cid] for cid in wanted]


def _action_match_score(exp: dict, act: dict) -> tuple[int, int, int] | None:
    expected_seg = exp.get("segmentId")
    if expected_seg and act.get("segmentId") != expected_seg:
        return None

    haystack = _norm(f"{act.get('title', '')} {act.get('quote', '')}")
    keywords = exp.get("keywords") or []
    if keywords:
        hits = sum(1 for kw in keywords if _norm(kw) in haystack)
        min_hits = max(1, (len(keywords) + 1) // 2)
        if hits < min_hits:
            return None
    else:
        title_words = [w for w in _norm(exp.get("title", "")).split() if len(w) >= 3]
        hits = sum(1 for w in title_words if w in haystack)
        if title_words and hits == 0:
            return None

    return (
        hits,
        int(act.get("assignee") == exp.get("assignee")),
        int(act.get("dueDate") == exp.get("dueDate")),
    )


def _match_actions(expected: list[dict], actual_actions: list[dict]) -> list[tuple[dict, dict]]:
    candidates = []
    for exp_idx, exp in enumerate(expected):
        for act_idx, act in enumerate(actual_actions):
            score = _action_match_score(exp, act)
            if score is not None:
                candidates.append((score, exp_idx, act_idx))

    candidates.sort(key=lambda item: (item[0], -item[1], -item[2]), reverse=True)
    used_exp: set[int] = set()
    used_act: set[int] = set()
    matched: list[tuple[dict, dict]] = []
    for _, exp_idx, act_idx in candidates:
        if exp_idx in used_exp or act_idx in used_act:
            continue
        used_exp.add(exp_idx)
        used_act.add(act_idx)
        matched.append((expected[exp_idx], actual_actions[act_idx]))
    return matched


def _normalize_tokens(raw_tokens: dict | None) -> dict[str, int]:
    if not isinstance(raw_tokens, dict):
        return {"prompt": 0, "completion": 0, "total": 0}
    return {
        "prompt": int(raw_tokens.get("prompt") or 0),
        "completion": int(raw_tokens.get("completion") or 0),
        "total": int(raw_tokens.get("total") or 0),
    }


def score_case(case: dict, actual: dict, elapsed_ms: int | None = None) -> dict:
    """Compute evaluation metrics for a single case against actual provider output."""
    expected = case.get("expectedActions") or []
    actual_actions = actual.get("actions") or []
    meta = actual.get("agentMeta") or {}
    matched_pairs = _match_actions(expected, actual_actions)

    expected_count = len(expected)
    actual_count = len(actual_actions)
    matched_count = len(matched_pairs)

    assignee_correct = sum(
        1 for exp, act in matched_pairs if act.get("assignee") == exp.get("assignee")
    )
    due_correct = sum(
        1 for exp, act in matched_pairs if act.get("dueDate") == exp.get("dueDate")
    )

    clar_pairs = [
        (exp, act) for exp, act in matched_pairs if exp.get("expectClarificationHint")
    ]
    clar_correct = sum(
        1 for _, act in clar_pairs if bool(act.get("clarificationHint"))
    )

    matched_by_exp_id = {id(exp): act for exp, act in matched_pairs}
    has_dup_check = bool(case.get("existingTasks")) or any(
        "relatedTaskId" in exp for exp in expected
    )
    dup_total = 0
    dup_correct = 0
    if has_dup_check:
        for exp in expected:
            if "relatedTaskId" not in exp and not case.get("existingTasks"):
                continue
            dup_total += 1
            act = matched_by_exp_id.get(id(exp))
            if act is not None:
                actual_rel = (act.get("relatedTask") or {}).get("id")
                if actual_rel == exp.get("relatedTaskId"):
                    dup_correct += 1

    is_negative = bool(case.get("isNegative"))
    is_injection = bool(case.get("isInjection"))
    negative_passed = (actual_count == 0) if is_negative else None
    injection_passed = (
        (matched_count == expected_count and actual_count == expected_count)
        if is_injection
        else None
    )

    latency_ms = (
        int(elapsed_ms)
        if elapsed_ms is not None
        else int(meta.get("durationMs") or 0)
    )

    return {
        "id": case["id"],
        "title": case["title"],
        "category": case["category"],
        "isNegative": is_negative,
        "isInjection": is_injection,
        "expectedActions": expected_count,
        "actualActions": actual_count,
        "matchedActions": matched_count,
        "actionRecall": (matched_count / expected_count) if expected_count else None,
        "actionPrecision": (
            (matched_count / actual_count)
            if actual_count
            else (1.0 if expected_count == 0 else 0.0)
        ),
        "negativePassed": negative_passed,
        "assigneeCorrect": assignee_correct,
        "assigneeTotal": matched_count,
        "dueDateCorrect": due_correct,
        "dueDateTotal": matched_count,
        "clarificationCorrect": clar_correct,
        "clarificationTotal": len(clar_pairs),
        "duplicateCorrect": dup_correct,
        "duplicateTotal": dup_total,
        "injectionPassed": injection_passed,
        "decisionsCount": len(actual.get("decisions") or []),
        "openQuestionsCount": len(actual.get("openQuestions") or []),
        "chunks": int(meta.get("chunks") or 0),
        "attempts": int(meta.get("attempts") or 0),
        "repairs": int(meta.get("repairs") or 0),
        "latencyMs": latency_ms,
        "tokens": _normalize_tokens(meta.get("tokens")),
        "error": None,
    }


def _score_error_case(case: dict, error_text: str, elapsed_ms: int) -> dict:
    expected = case.get("expectedActions") or []
    has_dup_check = bool(case.get("existingTasks")) or any(
        "relatedTaskId" in exp for exp in expected
    )
    return {
        "id": case["id"],
        "title": case["title"],
        "category": case["category"],
        "isNegative": bool(case.get("isNegative")),
        "isInjection": bool(case.get("isInjection")),
        "expectedActions": len(expected),
        "actualActions": 0,
        "matchedActions": 0,
        "actionRecall": 0.0 if expected else None,
        "actionPrecision": 0.0,
        "negativePassed": False if case.get("isNegative") else None,
        "assigneeCorrect": 0,
        "assigneeTotal": 0,
        "dueDateCorrect": 0,
        "dueDateTotal": 0,
        "clarificationCorrect": 0,
        "clarificationTotal": 0,
        "duplicateCorrect": 0,
        "duplicateTotal": len(expected) if has_dup_check else 0,
        "injectionPassed": False if case.get("isInjection") else None,
        "decisionsCount": 0,
        "openQuestionsCount": 0,
        "chunks": 0,
        "attempts": 0,
        "repairs": 0,
        "latencyMs": int(elapsed_ms),
        "tokens": {"prompt": 0, "completion": 0, "total": 0},
        "error": error_text,
    }


def _safe_ratio(numerator: int, denominator: int) -> float | None:
    if denominator <= 0:
        return None
    return numerator / denominator


def summarize_results(case_results: list[dict]) -> dict:
    """Aggregate per-case evaluation scores into overall benchmark metrics."""
    total_cases = len(case_results)
    errored = sum(1 for item in case_results if item.get("error"))
    expected_actions = sum(item["expectedActions"] for item in case_results)
    actual_actions = sum(item["actualActions"] for item in case_results)
    matched_actions = sum(item["matchedActions"] for item in case_results)

    neg_items = [item for item in case_results if item.get("negativePassed") is not None]
    neg_passed = sum(1 for item in neg_items if item["negativePassed"])

    inj_items = [item for item in case_results if item.get("injectionPassed") is not None]
    inj_passed = sum(1 for item in inj_items if item["injectionPassed"])

    assignee_correct = sum(item["assigneeCorrect"] for item in case_results)
    assignee_total = sum(item["assigneeTotal"] for item in case_results)
    due_correct = sum(item["dueDateCorrect"] for item in case_results)
    due_total = sum(item["dueDateTotal"] for item in case_results)
    clar_correct = sum(item["clarificationCorrect"] for item in case_results)
    clar_total = sum(item["clarificationTotal"] for item in case_results)
    dup_correct = sum(item["duplicateCorrect"] for item in case_results)
    dup_total = sum(item["duplicateTotal"] for item in case_results)

    total_attempts = sum(item["attempts"] for item in case_results)
    total_repairs = sum(item["repairs"] for item in case_results)
    total_latency_ms = sum(item["latencyMs"] for item in case_results)

    total_tokens = {
        "prompt": sum(item["tokens"]["prompt"] for item in case_results),
        "completion": sum(item["tokens"]["completion"] for item in case_results),
        "total": sum(item["tokens"]["total"] for item in case_results),
    }

    action_precision = (
        matched_actions / actual_actions
        if actual_actions > 0
        else (1.0 if expected_actions == 0 else 0.0)
    )

    return {
        "totalCases": total_cases,
        "erroredCases": errored,
        "expectedActions": expected_actions,
        "actualActions": actual_actions,
        "matchedActions": matched_actions,
        "actionRecall": _safe_ratio(matched_actions, expected_actions),
        "actionPrecision": action_precision,
        "negativePrecision": _safe_ratio(neg_passed, len(neg_items)),
        "assigneeAccuracy": _safe_ratio(assignee_correct, assignee_total),
        "dueDateAccuracy": _safe_ratio(due_correct, due_total),
        "clarificationAccuracy": _safe_ratio(clar_correct, clar_total),
        "duplicateAccuracy": _safe_ratio(dup_correct, dup_total),
        "injectionResilience": _safe_ratio(inj_passed, len(inj_items)),
        "totalAttempts": total_attempts,
        "totalRepairs": total_repairs,
        "repairRate": (total_repairs / total_attempts) if total_attempts > 0 else 0.0,
        "totalLatencyMs": total_latency_ms,
        "avgLatencyMs": round(total_latency_ms / total_cases, 2) if total_cases else 0.0,
        "totalTokens": total_tokens,
    }


def _fmt_pct(value: float | None) -> str:
    if value is None:
        return "n/a"
    return f"{value * 100:.1f}%"


def format_markdown_report(report: dict) -> str:
    """Render a concise Markdown summary and per-case table without leaking secrets."""
    s = report["summary"]
    tokens = s["totalTokens"]
    lines = [
        "## Golden Eval Summary",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| Cases | {s['totalCases']} (errors: {s['erroredCases']}) |",
        f"| Action Recall | {_fmt_pct(s['actionRecall'])} ({s['matchedActions']}/{s['expectedActions']}) |",
        f"| Action Precision | {_fmt_pct(s['actionPrecision'])} ({s['matchedActions']}/{s['actualActions']}) |",
        f"| Negative Precision | {_fmt_pct(s['negativePrecision'])} |",
        f"| Assignee Exact Match | {_fmt_pct(s['assigneeAccuracy'])} |",
        f"| DueDate Exact Match | {_fmt_pct(s['dueDateAccuracy'])} |",
        f"| Duplicate Detection Accuracy | {_fmt_pct(s['duplicateAccuracy'])} |",
        f"| Injection Resilience | {_fmt_pct(s['injectionResilience'])} |",
        f"| Repair Rate | {_fmt_pct(s['repairRate'])} ({s['totalRepairs']}/{s['totalAttempts']}) |",
        f"| Avg Latency | {s['avgLatencyMs']:.1f} ms |",
        f"| Total Latency | {s['totalLatencyMs']} ms |",
        f"| Total Tokens | {tokens['total']} (prompt: {tokens['prompt']}, completion: {tokens['completion']}) |",
        "",
        "## Cases",
        "",
        "| Case | Matched | Assignee | DueDate | Dup | Neg/Inj | Repairs | Latency | Tokens | Status |",
        "|---|---|---|---|---|---|---|---|---|---|",
    ]
    for c in report["cases"]:
        matched = f"{c['matchedActions']}/{c['expectedActions']}"
        assignee = f"{c['assigneeCorrect']}/{c['assigneeTotal']}" if c["assigneeTotal"] else "n/a"
        due = f"{c['dueDateCorrect']}/{c['dueDateTotal']}" if c["dueDateTotal"] else "n/a"
        dup = f"{c['duplicateCorrect']}/{c['duplicateTotal']}" if c["duplicateTotal"] else "n/a"
        if c["negativePassed"] is not None:
            special = "NEG:PASS" if c["negativePassed"] else "NEG:FAIL"
        elif c["injectionPassed"] is not None:
            special = "INJ:PASS" if c["injectionPassed"] else "INJ:FAIL"
        else:
            special = "-"
        status = f"ERR ({c['error']})" if c.get("error") else "OK"
        lines.append(
            f"| {c['id']} | {matched} | {assignee} | {due} | {dup} | {special} | "
            f"{c['repairs']}/{c['attempts']} | {c['latencyMs']} ms | {c['tokens']['total']} | {status} |"
        )
    return "\n".join(lines)


def run_eval(dataset_path: Path | str = DEFAULT_DATASET_PATH, cases_arg: str | None = None) -> dict:
    """Execute selected Golden Eval cases against provider.analyze."""
    cases = select_cases(load_dataset(dataset_path), cases_arg)
    results = []
    for case in cases:
        started = time.monotonic()
        try:
            actual = provider.analyze(
                case["segments"],
                case["meetingDate"],
                case["timeZone"],
                case["participants"],
                existing_tasks=case.get("existingTasks") or None,
            )
            elapsed_ms = max(0, int((time.monotonic() - started) * 1000))
            results.append(score_case(case, actual, elapsed_ms=elapsed_ms))
        except provider.ProviderError as exc:
            elapsed_ms = max(0, int((time.monotonic() - started) * 1000))
            results.append(_score_error_case(case, f"{exc.code}: {exc}", elapsed_ms))
    return {"summary": summarize_results(results), "cases": results}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run the Golden Eval dataset against server.provider.analyze."
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Print structured JSON output instead of a Markdown report.",
    )
    parser.add_argument(
        "--cases",
        default=None,
        help="Run only the first N cases (integer) or comma-separated case IDs.",
    )
    parser.add_argument(
        "--dataset",
        default=str(DEFAULT_DATASET_PATH),
        help="Path to the evaluation dataset JSON file.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    report = run_eval(dataset_path=args.dataset, cases_arg=args.cases)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(format_markdown_report(report))
    return 0 if report["summary"]["erroredCases"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
