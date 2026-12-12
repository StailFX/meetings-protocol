"""Real GigaAM v4 RNN-T on a synthetic Russian phrase. Skipped without local weights."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

from asr_service.engine import missing_weights

WEIGHTS = Path(os.environ.get("ASR_WEIGHTS_DIR", "~/.cache/gigaam")).expanduser()


def _skip_reason():
    missing = missing_weights(WEIGHTS)
    if missing:
        return f"GigaAM v4 weights not found in {WEIGHTS} (missing {', '.join(missing)}); set ASR_WEIGHTS_DIR"
    try:
        import gigaam  # noqa: F401
        import torch  # noqa: F401
    except ImportError as error:
        return f"gigaam/torch not installed: {error}"
    if not shutil.which("ffmpeg"):
        return "ffmpeg not in PATH"
    return None


REASON = _skip_reason()
pytestmark = [pytest.mark.gigaam, pytest.mark.skipif(REASON is not None, reason=REASON or "")]


def test_real_gigaam_long_file_timestamps(tmp_path):
    from asr_service.engine import GigaamEngine
    from asr_service.pipeline import transcribe

    phrase = tmp_path / "phrase.wav"
    if shutil.which("say"):
        subprocess.run(
            ["say", "-v", "Milena", "--data-format=LEI16@16000", "--file-format=WAVE",
             "-o", str(phrase), "Олег проверит договор завтра."],
            check=True,
        )
    else:
        pytest.skip("macOS `say` is needed to synthesise Russian speech")
    # 5 s of silence, the phrase, 3 s of silence: words must keep source time.
    source = tmp_path / "meeting.wav"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-t", "5", "-i", "anullsrc=r=16000:cl=mono",
         "-i", str(phrase), "-f", "lavfi", "-t", "3", "-i", "anullsrc=r=16000:cl=mono",
         "-filter_complex", "[0][1][2]concat=n=3:v=0:a=1", "-ar", "16000", "-ac", "1", str(source)],
        check=True,
    )
    result = transcribe(source, GigaamEngine(WEIGHTS), tmp_path, second_pass=False)
    text = " ".join(s["text"] for s in result["segments"]).lower()
    assert "договор" in text and "олег" in text
    words = [w for s in result["segments"] for w in s["words"]]
    assert words[0]["startMs"] >= 4_700
    assert words[-1]["endMs"] <= result["durationMs"] - 2_500
