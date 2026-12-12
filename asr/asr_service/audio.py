"""Decode any supported container to mono 16 kHz PCM16 on disk and read it lazily.

A three-hour recording is ~345 MB as PCM16, so samples stay in a memory-mapped
file instead of RAM; VAD and windows read slices of it.
"""

import json
import subprocess
from pathlib import Path

import numpy as np

RATE = 16000
MAX_DURATION_MS = 3 * 60 * 60 * 1000


class AudioError(Exception):
    """User-facing audio problem with a stable code for the protocol API."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def probe_duration_ms(path):
    """Return the container duration via ffprobe, or raise AudioError(unreadable)."""
    try:
        completed = subprocess.run(
            [
                "ffprobe", "-v", "error", "-show_entries", "format=duration",
                "-of", "json", str(path),
            ],
            capture_output=True, check=True, timeout=60,
        )
        duration = float(json.loads(completed.stdout)["format"]["duration"])
    except (subprocess.SubprocessError, OSError, KeyError, ValueError, TypeError):
        raise AudioError("unreadable", "Не удалось прочитать аудиофайл. Возможно, он повреждён.") from None
    if not duration > 0:
        raise AudioError("unreadable", "Аудиофайл пустой.")
    return round(duration * 1000)


def decode_to_pcm(path, target):
    """Convert to raw s16le mono 16 kHz in `target`; return a read-only memmap."""
    target = Path(target)
    try:
        subprocess.run(
            [
                "ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(path),
                "-vn", "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-acodec", "pcm_s16le",
                str(target),
            ],
            capture_output=True, check=True, timeout=3600,
        )
    except (subprocess.SubprocessError, OSError):
        raise AudioError("unreadable", "Не удалось декодировать аудиофайл.") from None
    return open_pcm(target)


def open_pcm(path):
    size = Path(path).stat().st_size
    if size < 2:
        raise AudioError("unreadable", "Аудиофайл пустой.")
    return np.memmap(path, dtype="<i2", mode="r", shape=(size // 2,))


def to_float(pcm):
    """PCM16 slice to float32 in [-1, 1), as GigaAM's ffmpeg loader produces."""
    return np.asarray(pcm, dtype=np.float32) / 32768.0
