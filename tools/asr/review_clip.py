"""Compare two local Faster Whisper readings of the same Russian meeting excerpt."""
import argparse
import json
import math
import re
import sys
import wave
from pathlib import Path

import numpy as np


RATE = 16000
MAX_SECONDS = 30


def read_clip(path, start, end):
    with wave.open(str(path), "rb") as stream:
        if (stream.getnchannels(), stream.getsampwidth(), stream.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected a mono 16 kHz PCM16 WAV file")
        duration = stream.getnframes() / RATE
        if not (0 <= start < end <= duration):
            raise ValueError(f"Select up to {MAX_SECONDS} seconds inside the recording ({duration:.5f}s)")
        first, last = round(start * RATE), round(end * RATE)
        if first >= last:
            raise ValueError("The interval contains no audio samples")
        if last - first > MAX_SECONDS * RATE:
            raise ValueError(f"Select up to {MAX_SECONDS} seconds of audio")
        stream.setpos(first)
        data = stream.readframes(last - first)
        if len(data) != 2 * (last - first):
            raise ValueError("Incomplete WAV data")
    return np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768, first / RATE, last / RATE


def transcribe_clip(engine, samples, offset, beam):
    segments, _ = engine.transcribe(samples, language="ru", beam_size=beam,
                                    word_timestamps=True, vad_filter=True)
    words = []
    for segment in segments:
        if not segment.words and getattr(segment, "text", "").strip():
            raise ValueError("Speech returned without word timestamps")
        for token in segment.words or []:
            text = token.word.strip()
            if not text:
                continue
            if not (0 <= token.start <= token.end <= len(samples) / RATE + 0.02):
                raise ValueError("Word timestamp outside the excerpt")
            if not math.isfinite(token.probability) or not 0 <= token.probability <= 1:
                raise ValueError("Invalid word confidence")
            words.append(dict(word=text, start=round(offset + min(token.start, len(samples)/RATE), 6),
                              end=round(offset + min(token.end, len(samples)/RATE), 6),
                              confidence=float(token.probability)))
    return {"text": " ".join(w["word"] for w in words), "words": words}


def compare(first, second):
    # Ignore casing, spaces and terminal sentence punctuation in this lexical comparison.
    def normalized(text):
        return re.sub(r"\s+", " ", text.casefold().strip()).rstrip(".!?…").strip()

    a, b = normalized(first), normalized(second)
    if not a or not b:
        return "insufficient"
    return "same_words" if a == b else "different"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wav", type=Path)
    parser.add_argument("--start", type=float, required=True)
    parser.add_argument("--end", type=float, required=True)
    parser.add_argument("--baseline-model", type=Path, required=True)
    parser.add_argument("--review-model", type=Path, required=True)
    args = parser.parse_args()
    samples, start, end = read_clip(args.wav, args.start, args.end)
    paths = [path.resolve(strict=True) for path in (args.baseline_model, args.review_model)]
    if paths[0] == paths[1] or not all(path.is_dir() for path in paths):
        raise ValueError("Provide two distinct local model directories")
    for path in paths:
        if not (path / "tokenizer.json").is_file():
            raise ValueError(f"Missing local tokenizer.json in {path}")
    from faster_whisper import WhisperModel

    readings = {}
    for role, path, beam in zip(("baseline", "review"), paths, (1, 5)):
        engine = WhisperModel(str(path), device="cpu", compute_type="int8",
                              cpu_threads=2, local_files_only=True)
        readings[role] = {**transcribe_clip(engine, samples, start, beam),
                          "modelDirectory": path.name, "beamSize": beam}
        del engine
    result = {"start": start, "end": end, **readings,
              "comparison": compare(readings["baseline"]["text"], readings["review"]["text"])}
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, EOFError, wave.Error) as error:
        sys.exit(f"ASR review failed: {error}")
