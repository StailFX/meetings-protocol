"""Long recording -> timed segments: decode, VAD, windows, recognise, stitch."""

import os
import time
from pathlib import Path

from .audio import MAX_DURATION_MS, RATE, AudioError, decode_to_pcm, probe_duration_ms
from .vad import speech_regions
from .windows import build_segments, merge_words, plan_windows

SECOND_PASS_PAD_MS = 500


class Cancelled(Exception):
    pass


def disputed(window, words):
    """A window worth a second listen: speech heard but nothing or too much read."""
    seconds = (window.end - window.start) / 1000
    if seconds < 1.5:
        return False
    rate = len(words) / seconds
    return not words or rate > 6.0


def plausibility(window, words):
    seconds = max((window.end - window.start) / 1000, 0.001)
    return -abs(len(words) / seconds - 2.5) if words else float("-inf")


def transcribe(
    path,
    engine,
    workdir,
    *,
    progress=lambda stage, percent: None,
    cancelled=lambda: False,
    second_pass=None,
):
    """Return {model, durationMs, segments, stats}; raise AudioError/Cancelled/ModelError."""
    if second_pass is None:
        second_pass = os.environ.get("ASR_SECOND_PASS", "0") == "1"
    started = time.monotonic()
    progress("decoding", 1)
    duration_ms = probe_duration_ms(path)
    if duration_ms > MAX_DURATION_MS:
        raise AudioError("too_long", "Запись длиннее 3 часов. Разделите её на части.")
    pcm = decode_to_pcm(path, Path(workdir) / "source.pcm")
    try:
        if cancelled():
            raise Cancelled()
        progress("vad", 5)
        windows = plan_windows(speech_regions(pcm))
        if not windows:
            raise AudioError("no_speech", "В записи не найдено речи. Проверьте, что выбран нужный файл и микрофон был включён.")
        total = sum(window.end - window.start for window in windows)
        done = 0
        results = []
        rechecked = 0
        for window in windows:
            if cancelled():
                raise Cancelled()
            chunk = pcm[window.start * RATE // 1000:window.end * RATE // 1000].tobytes()
            words = engine.recognize(chunk, window.start)
            if second_pass and disputed(window, words):
                rechecked += 1
                progress("second-pass", 10 + 89 * done // total)
                retry = engine.recognize(chunk, window.start, pad_ms=SECOND_PASS_PAD_MS)
                if plausibility(window, retry) > plausibility(window, words):
                    words = retry
            results.append((window, words))
            done += window.end - window.start
            progress("recognizing", 10 + 89 * done // total)
        segments = build_segments(merge_words(results))
        if not segments:
            raise AudioError("no_speech", "Речь в записи не распознана. Проверьте громкость и язык записи.")
        return {
            "model": engine.name,
            "durationMs": duration_ms,
            "segments": segments,
            "stats": {
                "windows": len(windows),
                "secondPass": rechecked,
                "speechMs": total,
                "elapsedMs": round((time.monotonic() - started) * 1000),
            },
        }
    finally:
        del pcm
