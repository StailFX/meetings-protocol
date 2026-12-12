"""GigaAM v4 RNN-T adapter for one window.

The clipping rules follow tools/asr/gigaam_clip.py (feat/gigaam-short-clips):
silence padding on both sides, words entirely inside padding are dropped,
words crossing the edge are clamped to the window.
"""

import math
import os
import tempfile
import wave
from pathlib import Path

from .audio import RATE

MODEL = "v4_rnnt"
SAMPLE_WIDTH = 2
DEFAULT_PAD_MS = 250
REQUIRED_FILES = (f"{MODEL}.ckpt", f"{MODEL}_raw_tokenizer.model", f"{MODEL}_e2e_tokenizer.model")


class ModelError(Exception):
    """The recogniser failed; the job may be retried."""


def missing_weights(weights_dir):
    weights_dir = Path(weights_dir).expanduser()
    return [name for name in REQUIRED_FILES if not (weights_dir / name).is_file()]


class GigaamEngine:
    name = MODEL

    def __init__(self, weights_dir, threads=None):
        weights_dir = Path(weights_dir).expanduser().resolve()
        missing = missing_weights(weights_dir)
        if missing:
            raise ModelError(f"Нет файлов модели в {weights_dir}: {', '.join(missing)}")
        import gigaam
        import torch

        torch.set_num_threads(int(threads or os.environ.get("ASR_THREADS", "2")))
        self.model = gigaam.load_model(
            str(weights_dir / f"{MODEL}.ckpt"), device="cpu", fp16_encoder=False
        )

    def transcribe_file(self, path):
        reading = self.model.transcribe(str(path), word_timestamps=True)["e2e"]
        return reading.text.strip(), list(reading.words or [])

    def recognize(self, pcm, start_ms, *, pad_ms=DEFAULT_PAD_MS):
        """Recognise PCM16 bytes that begin at `start_ms` of the source file."""
        try:
            return clip_words(self.transcribe_file, pcm, start_ms, pad_ms=pad_ms)
        except ModelError:
            raise
        except Exception as error:
            raise ModelError(str(error) or type(error).__name__) from error


def clip_words(transcribe_file, pcm, start_ms, *, pad_ms=DEFAULT_PAD_MS):
    """Pad, run `transcribe_file(path) -> (text, words)`, map words to source ms."""
    pad_frames = RATE * pad_ms // 1000
    frames = len(pcm) // SAMPLE_WIDTH
    padding = bytes(SAMPLE_WIDTH * pad_frames)
    with tempfile.TemporaryDirectory(prefix="asr-window-") as directory:
        path = Path(directory) / "window.wav"
        with wave.open(str(path), "wb") as stream:
            stream.setparams((1, SAMPLE_WIDTH, RATE, 0, "NONE", "not compressed"))
            stream.writeframes(padding + bytes(pcm) + padding)
        text, model_words = transcribe_file(path)
    if text and not model_words:
        raise ModelError("Модель вернула текст без таймкодов слов.")

    speech_start = pad_frames / RATE
    speech_end = (pad_frames + frames) / RATE
    # GigaAM multiplies a rounded frame duration to get the final frame's end.
    max_timestamp = math.nextafter((2 * pad_frames + frames) / RATE, math.inf)
    end_ms = start_ms + frames * 1000 // RATE

    def source_ms(seconds):
        return min(end_ms, max(start_ms, start_ms + round((seconds - speech_start) * 1000)))

    words = []
    for token in model_words:
        if not 0 <= token.start <= token.end <= max_timestamp:
            raise ModelError("Таймкод слова вне окна.")
        if token.end <= speech_start or token.start >= speech_end:
            continue
        word = token.text.strip()
        if not word:
            continue
        words.append({
            "w": word,
            "startMs": source_ms(token.start),
            "endMs": source_ms(token.end),
            "conf": getattr(token, "confidence", None),
        })
    return words
