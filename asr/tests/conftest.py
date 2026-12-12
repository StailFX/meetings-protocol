import shutil
import subprocess
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

RATE = 16000


def pytest_configure(config):
    config.addinivalue_line(
        "markers",
        "gigaam: needs real GigaAM v4 RNN-T weights (ASR_WEIGHTS_DIR) and the gigaam package",
    )


def tone(seconds, freq=220.0, level=0.3):
    t = np.arange(int(seconds * RATE)) / RATE
    return (level * np.sin(2 * np.pi * freq * t) * 32767).astype("<i2")


def silence(seconds):
    return np.zeros(int(seconds * RATE), dtype="<i2")


def write_wav(path, samples):
    with wave.open(str(path), "wb") as stream:
        stream.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        stream.writeframes(np.asarray(samples, dtype="<i2").tobytes())
    return Path(path)


class FakeEngine:
    """Returns one word per second of non-silent audio, timed in source ms."""

    name = "fake"

    def __init__(self, fail_on_call=None):
        self.calls = []
        self.fail_on_call = fail_on_call

    def recognize(self, pcm, start_ms, *, pad_ms=250):
        self.calls.append((start_ms, len(pcm) // 2, pad_ms))
        if self.fail_on_call is not None and len(self.calls) == self.fail_on_call:
            raise RuntimeError("model crashed")
        samples = np.frombuffer(pcm, dtype="<i2")
        words = []
        for second in range(len(samples) // RATE):
            block = samples[second * RATE:(second + 1) * RATE]
            if np.abs(block).max() > 1000:
                begin = start_ms + second * 1000 + 100
                words.append({"w": f"w{begin // 1000}", "startMs": begin, "endMs": begin + 600, "conf": None})
        return words


@pytest.fixture
def ffmpeg():
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("ffmpeg/ffprobe not in PATH")
    return True


@pytest.fixture
def make_wav(tmp_path):
    def build(name, *parts):
        return write_wav(tmp_path / name, np.concatenate(parts))

    return build


@pytest.fixture
def fake_engine():
    return FakeEngine()


def word(text, start, end):
    return SimpleNamespace(text=text, start=start, end=end)
