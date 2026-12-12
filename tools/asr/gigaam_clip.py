"""Transcribe a short Russian WAV excerpt with local GigaAM v4 RNN-T weights."""

import argparse
import json
import math
import struct
import sys
import tempfile
import wave
from pathlib import Path


MODEL = "v4_rnnt"
RATE = 16000
SAMPLE_WIDTH = 2
PADDING_FRAMES = RATE // 4
MAX_CLIP_FRAMES = 30 * RATE - 2 * PADDING_FRAMES


def read_clip(path, start, end):
    with wave.open(str(path), "rb") as stream:
        if (stream.getnchannels(), stream.getsampwidth(), stream.getframerate()) != (
            1, SAMPLE_WIDTH, RATE
        ):
            raise ValueError("Expected a mono 16 kHz PCM16 WAV file")
        duration = stream.getnframes() / RATE
        if not (0 <= start < end <= duration):
            raise ValueError(f"Select a finite interval inside the recording ({duration:.6f}s)")
        first, last = round(start * RATE), round(end * RATE)
        frame_count = last - first
        if not frame_count:
            raise ValueError("The interval contains no audio samples")
        if frame_count > MAX_CLIP_FRAMES:
            raise ValueError("Select up to 29.5 seconds of audio before padding")
        stream.setpos(first)
        pcm = stream.readframes(frame_count)
        if len(pcm) != SAMPLE_WIDTH * frame_count:
            raise ValueError("Incomplete WAV data")
    return pcm, first / RATE, last / RATE


def load_model(weights_dir):
    weights_dir = weights_dir.expanduser().resolve()
    checkpoint = weights_dir / f"{MODEL}.ckpt"
    for path in (
        checkpoint,
        weights_dir / f"{MODEL}_raw_tokenizer.model",
        weights_dir / f"{MODEL}_e2e_tokenizer.model",
    ):
        if not path.is_file():
            raise FileNotFoundError(f"Missing local model file: {path}")

    import gigaam
    import torch

    torch.set_num_threads(2)
    return gigaam.load_model(str(checkpoint), device="cpu", fp16_encoder=False)


def transcribe_clip(engine, pcm, start, end):
    padding = bytes(SAMPLE_WIDTH * PADDING_FRAMES)
    with tempfile.TemporaryDirectory(prefix="gigaam-clip-") as directory:
        path = str(Path(directory) / "clip.wav")
        with wave.open(path, "wb") as stream:
            stream.setparams((1, SAMPLE_WIDTH, RATE, 0, "NONE", "not compressed"))
            stream.writeframes(padding + pcm + padding)
        reading = engine.transcribe(path, word_timestamps=True)["e2e"]

    text = reading.text.strip()
    model_words = reading.words or []
    if text and not model_words:
        raise ValueError("Speech returned without word timestamps")

    pcm_frames = len(pcm) // SAMPLE_WIDTH
    speech_start = PADDING_FRAMES / RATE
    speech_end = (PADDING_FRAMES + pcm_frames) / RATE
    duration = (2 * PADDING_FRAMES + pcm_frames) / RATE
    # GigaAM multiplies a rounded frame duration to get the final frame's end.
    max_timestamp = math.nextafter(duration, math.inf)

    def source_time(timestamp):
        return min(end, max(start, start + (timestamp - speech_start)))

    words = []
    for token in model_words:
        if not (0 <= token.start <= token.end <= max_timestamp):
            raise ValueError("Invalid word timestamp outside the padded clip")
        if token.end <= speech_start or token.start >= speech_end:
            continue
        words.append({
            "word": token.text,
            "start": source_time(token.start),
            "end": source_time(token.end),
        })
    if len(words) != len(model_words):
        text = " ".join(word["word"] for word in words)
    return {
        "status": "ok" if words else "empty",
        "model": MODEL,
        "start": start,
        "end": end,
        "text": text,
        "words": words,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wav", type=Path, help="source mono PCM16 WAV at 16 kHz")
    parser.add_argument("--start", type=float, required=True, help="start in source seconds")
    parser.add_argument("--end", type=float, required=True, help="end in source seconds")
    parser.add_argument("--weights-dir", type=Path, required=True, help="local v4_rnnt files")
    args = parser.parse_args(argv)
    try:
        pcm, start, end = read_clip(args.wav, args.start, args.end)
    except (ValueError, OSError, EOFError, struct.error, wave.Error) as error:
        print(f"Invalid WAV or interval: {error or type(error).__name__}", file=sys.stderr)
        return 2

    try:
        result = transcribe_clip(load_model(args.weights_dir), pcm, start, end)
        report = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)
    except Exception as error:
        print(f"GigaAM failed: {error or type(error).__name__}", file=sys.stderr)
        return 1
    print(report)
    return 0


if __name__ == "__main__":
    sys.exit(main())
