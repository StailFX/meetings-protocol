"""Plan recognition windows over speech regions and stitch their words back.

All times are integer milliseconds from the start of the source file.
"""

import re
from dataclasses import dataclass

MAX_WINDOW_MS = 25_000
OVERLAP_MS = 1_000
MAX_JOIN_GAP_MS = 2_000


@dataclass(frozen=True)
class Window:
    start: int
    end: int


def plan_windows(regions, *, max_ms=MAX_WINDOW_MS, overlap_ms=OVERLAP_MS, join_gap_ms=MAX_JOIN_GAP_MS):
    """Pack nearby regions into windows of at most `max_ms`.

    A region longer than `max_ms` (speech without a usable pause) is split into
    windows that overlap by `overlap_ms`, so a word on a cut is heard whole by
    at least one of them; `merge_words` resolves the duplicate.
    """
    if not 0 <= overlap_ms < max_ms:
        raise ValueError("overlap must be shorter than a window")
    windows = []
    current = None
    for start, end in regions:
        if current and start - current[1] <= join_gap_ms and end - current[0] <= max_ms:
            current[1] = end
            continue
        if current:
            windows.append(Window(*current))
        cursor = start
        while end - cursor > max_ms:
            windows.append(Window(cursor, cursor + max_ms))
            cursor += max_ms - overlap_ms
        current = [cursor, end]
    if current:
        windows.append(Window(*current))
    return windows


def _norm(text):
    return re.sub(r"[^\w]", "", text.lower())


def merge_words(results):
    """Join per-window words into one timeline.

    `results` is [(Window, [word])] in window order, each word a dict with
    w/startMs/endMs/conf in source time. In an overlap, the cut is its middle:
    the earlier window keeps words whose midpoint is before it, the later one
    keeps the rest. A word repeated across the cut with overlapping times is
    kept once.
    """
    merged = []
    for index, (window, words) in enumerate(results):
        low = float("-inf")
        high = float("inf")
        if index and results[index - 1][0].end > window.start:
            low = (window.start + results[index - 1][0].end) / 2
        if index + 1 < len(results) and results[index + 1][0].start < window.end:
            high = (results[index + 1][0].start + window.end) / 2
        for word in words:
            middle = (word["startMs"] + word["endMs"]) / 2
            if not low <= middle < high:
                continue
            if (
                merged
                and _norm(merged[-1]["w"]) == _norm(word["w"])
                and word["startMs"] < merged[-1]["endMs"]
            ):
                continue
            merged.append(dict(word))
    merged.sort(key=lambda word: (word["startMs"], word["endMs"]))
    return merged


def build_segments(words, *, pause_ms=800, max_ms=MAX_WINDOW_MS):
    """Group words into utterances at pauses; speakers are assigned in the UI."""
    segments = []
    current = []
    for word in words:
        if current and (
            word["startMs"] - current[-1]["endMs"] >= pause_ms
            or word["endMs"] - current[0]["startMs"] > max_ms
        ):
            segments.append(current)
            current = []
        current.append(word)
    if current:
        segments.append(current)
    return [
        {
            "id": f"a{number}",
            "startMs": group[0]["startMs"],
            "endMs": max(word["endMs"] for word in group),
            "text": " ".join(word["w"] for word in group),
            "speaker": None,
            "words": group,
        }
        for number, group in enumerate(segments, 1)
    ]
