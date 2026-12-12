"""Energy VAD over PCM16 with an adaptive noise floor.

It only needs to find pauses for cutting windows; the recogniser decides what
was said. A model VAD can replace `speech_regions` without touching windows.
"""

import numpy as np

from .audio import RATE

FRAME_MS = 30
FRAME = RATE * FRAME_MS // 1000
CHUNK_FRAMES = 2000  # one minute of frames per read keeps RAM flat for long files


def frame_levels(pcm):
    """dBFS of each 30 ms frame, computed chunk by chunk from a memmap."""
    count = len(pcm) // FRAME
    levels = np.empty(count, dtype=np.float32)
    for first in range(0, count, CHUNK_FRAMES):
        last = min(count, first + CHUNK_FRAMES)
        block = np.asarray(pcm[first * FRAME:last * FRAME], dtype=np.float32) / 32768.0
        rms = np.sqrt(np.mean(block.reshape(-1, FRAME) ** 2, axis=1))
        levels[first:last] = 20 * np.log10(rms + 1e-9)
    return levels


def speech_regions(
    pcm,
    *,
    floor_db=-55.0,
    margin_db=12.0,
    min_speech_ms=250,
    min_silence_ms=300,
    pad_ms=200,
):
    """Return [(start_ms, end_ms)] of speech, padded and clamped to the file."""
    levels = frame_levels(pcm)
    if not len(levels):
        return []
    noise, loud = (float(x) for x in np.percentile(levels, [10, 90]))
    # Capped by the loud frames so a recording without pauses is still speech.
    threshold = max(floor_db, min(noise + margin_db, loud - 10.0))
    active = levels > threshold
    runs = []
    start = None
    for index, voiced in enumerate(active):
        if voiced and start is None:
            start = index
        elif not voiced and start is not None:
            runs.append([start * FRAME_MS, index * FRAME_MS])
            start = None
    if start is not None:
        runs.append([start * FRAME_MS, len(active) * FRAME_MS])

    merged = []
    for run in runs:
        if merged and run[0] - merged[-1][1] < min_silence_ms:
            merged[-1][1] = run[1]
        else:
            merged.append(run)
    total_ms = len(pcm) * 1000 // RATE
    regions = []
    for begin, end in merged:
        if end - begin < min_speech_ms:
            continue
        begin, end = max(0, begin - pad_ms), min(total_ms, end + pad_ms)
        if regions and begin <= regions[-1][1]:
            regions[-1] = (regions[-1][0], end)
        else:
            regions.append((begin, end))
    return regions
