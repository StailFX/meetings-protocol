import sys
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

try:
    from review_clip import compare, main, read_clip, transcribe_clip
except ImportError:
    from .review_clip import compare, main, read_clip, transcribe_clip


class ReviewClipTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "meeting.wav"
        with wave.open(str(self.path), "wb") as stream:
            stream.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            stream.writeframes(bytes(32000))

    def test_reads_requested_frames(self):
        samples, start, end = read_clip(self.path, 0.25, 0.75)
        self.assertEqual((len(samples), start, end), (8000, 0.25, 0.75))

    def test_rejects_bad_intervals(self):
        for start, end in [(0.8, 0.3), (-1, 0.1), (0, 1.01), (0, float("nan")), (0, 0.000001)]:
            with self.subTest(start=start, end=end), self.assertRaises(ValueError):
                read_clip(self.path, start, end)

    def test_maximum_window_at_fractional_offset(self):
        with wave.open(str(self.path), "wb") as stream:
            stream.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            stream.writeframes(bytes(40 * 16000 * 2))
        samples, first, last = read_clip(self.path, 8.2, 38.2)
        self.assertEqual((len(samples), first, last), (480000, 8.2, 38.2))
        with self.assertRaises(ValueError):
            read_clip(self.path, 8.2, 38.2 + 1 / 16000)

    def test_both_tokenizers_are_checked_before_model_initialization(self):
        dirs = [self.path.parent / role for role in ("baseline", "review")]
        for directory in dirs:
            directory.mkdir()
            (directory / "model.bin").touch()
        args = ["review_clip", str(self.path), "--start", "0", "--end", "1",
                "--baseline-model", str(dirs[0]), "--review-model", str(dirs[1])]
        for missing in dirs:
            with self.subTest(directory=missing):
                for directory in dirs:
                    (directory / "tokenizer.json").touch()
                (missing / "tokenizer.json").unlink()
                engine = Mock(side_effect=AssertionError("Model initialized before preflight"))
                with patch.dict(sys.modules, {"faster_whisper": SimpleNamespace(WhisperModel=engine)}), patch.object(sys, "argv", args):
                    with self.assertRaisesRegex(ValueError, "tokenizer.json"):
                        main()
                engine.assert_not_called()

    def test_absolute_word_times(self):
        samples, start, _ = read_clip(self.path, 0.25, 0.75)
        word = SimpleNamespace(word=" завтра", start=0.1, end=0.4, probability=0.8)
        engine = Mock()
        engine.transcribe.return_value = ([SimpleNamespace(words=[word])], None)
        result = transcribe_clip(engine, samples, start, 5)
        self.assertEqual(result["words"][0], dict(word="завтра", start=0.35, end=0.65, confidence=0.8))

    def test_comparison_preserves_meaningful_changes(self):
        self.assertEqual(compare("Олег проверит договор за автора", "Олег проверит договор завтра"), "different")
        self.assertEqual(compare("Олег отправит", "Олег не отправит"), "different")
        self.assertEqual(compare("Олег проверит.", "олег проверит"), "same_words")
        for a,b in [("", ""), ("смета", ""), ("", "смета")]:
            self.assertEqual(compare(a,b), "insufficient")

    def test_model_error_propagates(self):
        engine = Mock()
        engine.transcribe.side_effect = RuntimeError("model failed")
        with self.assertRaises(RuntimeError):
            transcribe_clip(engine, [], 0, 1)


if __name__ == "__main__":
    unittest.main()
