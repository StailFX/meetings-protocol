from unittest.mock import patch

import numpy as np
import pytest

from asr_service import pipeline
from asr_service.audio import AudioError, open_pcm
from asr_service.engine import ModelError, clip_words
from asr_service.pipeline import Cancelled, transcribe
from asr_service.vad import speech_regions
from asr_service.windows import Window, build_segments, merge_words, plan_windows

from conftest import FakeEngine, silence, tone, word


def pcm_of(*parts):
    return np.concatenate(parts)


# -- VAD -------------------------------------------------------------------

def test_vad_finds_bursts_and_pads_them():
    regions = speech_regions(pcm_of(silence(1), tone(2), silence(2), tone(1), silence(1)))
    assert len(regions) == 2
    (a0, a1), (b0, b1) = regions
    assert 750 <= a0 <= 820 and 3180 <= a1 <= 3220
    assert 4750 <= b0 <= 4820 and 6180 <= b1 <= 6220


def test_vad_merges_short_gaps_and_drops_clicks():
    regions = speech_regions(pcm_of(silence(1), tone(1), silence(0.1), tone(1), silence(1), tone(0.06), silence(1)))
    assert len(regions) == 1


def test_vad_silence_has_no_regions():
    assert speech_regions(silence(5)) == []
    assert speech_regions(np.zeros(0, dtype="<i2")) == []


# -- windows ---------------------------------------------------------------

def test_plan_joins_close_regions_within_limit():
    windows = plan_windows([(0, 5000), (6000, 12000), (13000, 24000), (25000, 30000)])
    assert windows == [Window(0, 24000), Window(25000, 30000)]


def test_plan_does_not_join_across_long_silence():
    assert plan_windows([(0, 2000), (10000, 12000)]) == [Window(0, 2000), Window(10000, 12000)]


def test_plan_splits_long_speech_with_overlap():
    windows = plan_windows([(0, 60_000)], max_ms=25_000, overlap_ms=1_000)
    assert windows == [Window(0, 25_000), Window(24_000, 49_000), Window(48_000, 60_000)]
    assert all(w.end - w.start <= 25_000 for w in windows)


def test_plan_rejects_bad_overlap():
    with pytest.raises(ValueError):
        plan_windows([(0, 1000)], max_ms=1000, overlap_ms=1000)


def w(text, start, end):
    return {"w": text, "startMs": start, "endMs": end, "conf": None}


def test_merge_cuts_overlap_in_the_middle_and_dedupes():
    first = (Window(0, 25_000), [w("раз", 100, 500), w("два", 24_100, 24_400), w("три", 24_600, 24_900)])
    second = (Window(24_000, 40_000), [w("два", 24_150, 24_450), w("три", 24_600, 24_900), w("четыре", 30_000, 30_500)])
    merged = merge_words([first, second])
    assert [x["w"] for x in merged] == ["раз", "два", "три", "четыре"]
    # "два" (mid 24 250 < cut 24 500) comes from the first window, "три" from the second.
    assert merged[1]["startMs"] == 24_100
    assert merged[2]["startMs"] == 24_600


def test_merge_keeps_repeated_word_when_times_differ():
    merged = merge_words([(Window(0, 5000), [w("да", 100, 300), w("да", 400, 600)])])
    assert [x["w"] for x in merged] == ["да", "да"]


def test_segments_split_on_pause_and_length():
    words = [w("a", 0, 300), w("b", 400, 700), w("c", 2000, 2300)] + [
        w(f"x{i}", 3200 + i * 1000, 3700 + i * 1000) for i in range(30)
    ]
    segments = build_segments(words, pause_ms=800, max_ms=25_000)
    assert [s["text"] for s in segments][:2] == ["a b", "c"]
    assert all(s["endMs"] - s["startMs"] <= 25_000 for s in segments)
    assert [s["id"] for s in segments] == [f"a{i}" for i in range(1, len(segments) + 1)]
    assert all(s["speaker"] is None for s in segments)
    assert sum(len(s["words"]) for s in segments) == len(words)


# -- engine clipping -------------------------------------------------------

def test_clip_words_maps_padded_time_to_source():
    pcm = bytes(2 * 16000 * 2)  # 2 s

    def model(path):
        return "x", [word("тишина", 0.0, 0.2), word("привет", 0.3, 0.9), word("край", 2.1, 2.4)]

    words = clip_words(model, pcm, 10_000, pad_ms=250)
    assert [x["w"] for x in words] == ["привет", "край"]
    assert words[0]["startMs"] == 10_050 and words[0]["endMs"] == 10_650
    assert words[1]["endMs"] == 12_000  # clamped to window end


def test_clip_words_rejects_text_without_words_and_bad_times():
    pcm = bytes(2 * 16000)
    with pytest.raises(ModelError):
        clip_words(lambda path: ("текст", []), pcm, 0)
    with pytest.raises(ModelError):
        clip_words(lambda path: ("т", [word("т", 0.1, 9.0)]), pcm, 0)


# -- full pipeline (ffmpeg + fake model) -----------------------------------

def test_pipeline_long_speech_timestamps_relative_to_file(ffmpeg, make_wav, tmp_path):
    source = make_wav("meeting.wav", silence(2), tone(60), silence(3), tone(4), silence(1))
    engine = FakeEngine()
    stages = []
    result = transcribe(source, engine, tmp_path, progress=lambda s, p: stages.append((s, p)), second_pass=False)
    assert result["durationMs"] == 70_000
    assert result["stats"]["windows"] == 4
    # every window ≤ 25 s, overlaps only inside the continuous minute
    lengths = [count / 16 for _, count, _ in engine.calls]
    assert max(lengths) <= 25_000
    words = [x for s in result["segments"] for x in s["words"]]
    starts = [x["startMs"] for x in words]
    assert starts == sorted(starts)
    assert len({x["w"] for x in words}) == len(words), "overlap words must not repeat"
    assert words[0]["startMs"] >= 1_800
    assert words[-1]["endMs"] <= 70_000
    assert stages[0][0] == "decoding" and stages[-1] == ("recognizing", 99)
    assert [p for _, p in stages] == sorted(p for _, p in stages)


def test_pipeline_accepts_compressed_input(ffmpeg, make_wav, tmp_path):
    import subprocess

    wav = make_wav("m.wav", silence(1), tone(3), silence(1))
    ogg = tmp_path / "m.ogg"
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(wav), "-c:a", "libopus", str(ogg)], check=True)
    result = transcribe(ogg, FakeEngine(), tmp_path, second_pass=False)
    assert result["segments"] and 4_900 <= result["durationMs"] <= 5_100


def test_pipeline_silence_is_no_speech(ffmpeg, make_wav, tmp_path):
    source = make_wav("quiet.wav", silence(5))
    with pytest.raises(AudioError) as caught:
        transcribe(source, FakeEngine(), tmp_path)
    assert caught.value.code == "no_speech"


def test_pipeline_unreadable_file(ffmpeg, tmp_path):
    bad = tmp_path / "bad.mp3"
    bad.write_bytes(b"ID3" + b"\x00" * 100)
    with pytest.raises(AudioError) as caught:
        transcribe(bad, FakeEngine(), tmp_path)
    assert caught.value.code == "unreadable"


def test_pipeline_too_long(ffmpeg, make_wav, tmp_path):
    source = make_wav("x.wav", tone(1))
    with patch.object(pipeline, "probe_duration_ms", return_value=3 * 3600 * 1000 + 1):
        with pytest.raises(AudioError) as caught:
            transcribe(source, FakeEngine(), tmp_path)
    assert caught.value.code == "too_long"


def test_pipeline_cancel_between_windows(ffmpeg, make_wav, tmp_path):
    source = make_wav("long.wav", tone(60))
    engine = FakeEngine()
    with pytest.raises(Cancelled):
        transcribe(source, engine, tmp_path, cancelled=lambda: len(engine.calls) >= 1, second_pass=False)
    assert len(engine.calls) == 1


def test_second_pass_retries_empty_window(ffmpeg, make_wav, tmp_path):
    class DeafFirst(FakeEngine):
        def recognize(self, pcm, start_ms, *, pad_ms=250):
            words = super().recognize(pcm, start_ms, pad_ms=pad_ms)
            return [] if pad_ms == 250 else words

    source = make_wav("s.wav", silence(1), tone(4), silence(1))
    engine = DeafFirst()
    result = transcribe(source, engine, tmp_path, second_pass=True)
    assert result["stats"]["secondPass"] == 1
    assert [pad for _, _, pad in engine.calls] == [250, 500]
    assert result["segments"]


def test_memmap_reader_rejects_empty(tmp_path):
    empty = tmp_path / "e.pcm"
    empty.write_bytes(b"")
    with pytest.raises(AudioError):
        open_pcm(empty)
