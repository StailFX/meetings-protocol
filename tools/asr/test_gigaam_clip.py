import io
import json
import struct
import sys
import tempfile
import unittest
import wave
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import gigaam_clip


RATE = 16000


def word(text, start, end):
    return SimpleNamespace(text=text, start=start, end=end)


class GigaamClipTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.wav = Path(work.name) / "meeting.wav"
        self.weights = Path(work.name) / "weights"
        self.engine = Mock()
        self.engine.transcribe.return_value = {
            "e2e": SimpleNamespace(text="К пятнице.", words=[word("К пятнице.", 0.3, 0.4)])
        }
        self.write_wav(b"\x01\x00" * RATE * 2)

    def write_wav(self, pcm, *, channels=1, sample_width=2, rate=RATE):
        with wave.open(str(self.wav), "wb") as stream:
            stream.setparams((channels, sample_width, rate, 0, "NONE", "not compressed"))
            stream.writeframes(pcm)

    def run_cli(self, start=0.5, end=1.5, *, model_failure=None):
        stdout, stderr = io.StringIO(), io.StringIO()
        with (
            patch.object(gigaam_clip, "load_model", return_value=self.engine,
                         side_effect=model_failure) as load_model,
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            status = gigaam_clip.main([
                str(self.wav), "--start", str(start), "--end", str(end),
                "--weights-dir", str(self.weights),
            ])
        return status, stdout.getvalue(), stderr.getvalue(), load_model

    def test_reads_only_selected_frames_and_adds_exact_silence(self):
        content = struct.pack("<4h", 8, -32768, 32767, 9)
        self.write_wav(content)
        clip = content[2:6]
        padding = bytes(4000 * 2)
        self.engine.transcribe.return_value = {"e2e": SimpleNamespace(text="", words=[])}

        def inspect_audio(path, *, word_timestamps):
            self.assertTrue(word_timestamps)
            self.assertNotEqual(Path(path), self.wav)
            with wave.open(path, "rb") as stream:
                self.assertEqual(stream.getparams()[:4], (1, 2, RATE, 8002))
                self.assertEqual(stream.readframes(8002), padding + clip + padding)
            return self.engine.transcribe.return_value

        self.engine.transcribe.side_effect = inspect_audio
        code, stdout, stderr, _ = self.run_cli(1.1 / RATE, 3.2 / RATE)
        self.assertEqual((code, stderr), (0, ""))
        result = json.loads(stdout)
        self.assertEqual((result["start"], result["end"]), (1 / RATE, 3 / RATE))
        self.assertFalse(Path(self.engine.transcribe.call_args.args[0]).exists())

    def test_filters_padding_and_maps_clipped_words_to_source_time(self):
        self.engine.transcribe.return_value = {
            "raw": SimpleNamespace(text="wrong head", words=[]),
            "e2e": SimpleNamespace(text="Лишнее К пятнице. Лишнее", words=[
                word("Лишнее", 0.0, 0.25),
                word("К", 0.125, 0.375),
                word("пятнице.", 1.0, 1.375),
                word("Лишнее", 1.25, 1.5),
            ]),
        }
        code, stdout, stderr, _ = self.run_cli()
        self.assertEqual((code, stderr), (0, ""))
        self.assertEqual(json.loads(stdout), {
            "status": "ok",
            "model": "v4_rnnt",
            "start": 0.5,
            "end": 1.5,
            "text": "К пятнице.",
            "words": [
                {"word": "К", "start": 0.5, "end": 0.625},
                {"word": "пятнице.", "start": 1.25, "end": 1.5},
            ],
        })

    def test_preserves_e2e_text_when_all_words_belong_to_clip(self):
        self.engine.transcribe.return_value["e2e"] = SimpleNamespace(
            text="Да, Антон.", words=[word("Да", 0.3, 0.4), word("Антон", 0.4, 0.5)]
        )
        code, stdout, stderr, _ = self.run_cli()
        self.assertEqual((code, stderr), (0, ""))
        self.assertEqual(json.loads(stdout)["text"], "Да, Антон.")

    def test_rounding_at_end_of_clip_cannot_invert_word_span(self):
        start, end = 306231923 / RATE, 306432013 / RATE
        pcm = bytes(2 * (306432013 - 306231923))
        self.engine.transcribe.return_value["e2e"].words = [
            word("Слово", 12.755624999999997, 12.8)
        ]
        report = gigaam_clip.transcribe_clip(self.engine, pcm, start, end)
        self.assertEqual(report["words"], [{"word": "Слово", "start": end, "end": end}])

    def test_empty_recognition_is_successful(self):
        for result in (
            SimpleNamespace(text="", words=[]),
            SimpleNamespace(text="Шум", words=[word("Шум", 1.25, 1.49)]),
        ):
            with self.subTest(result=result):
                self.engine.transcribe.return_value["e2e"] = result
                code, stdout, stderr, _ = self.run_cli()
                self.assertEqual((code, stderr), (0, ""))
                report = json.loads(stdout)
                self.assertEqual((report["status"], report["text"], report["words"]),
                                 ("empty", "", []))

    def test_invalid_source_window_is_rejected_before_loading_model(self):
        for start, end in (
            (float("nan"), 1), (0, float("inf")), (-0.1, 1), (1, 0),
            (1, 1), (0, 2.01), (0, 0.25 / RATE),
        ):
            with self.subTest(start=start, end=end):
                code, stdout, stderr, load = self.run_cli(start, end)
                self.assertEqual((code, stdout), (2, ""))
                self.assertIn("Invalid WAV or interval", stderr)
                load.assert_not_called()

    def test_model_limit_counts_padding_and_selected_frames(self):
        self.write_wav(bytes(RATE * 2 * 31))
        self.assertEqual(self.run_cli(1, 30.5)[0], 0)
        code, stdout, stderr, load = self.run_cli(1, 30.5 + 1 / RATE)
        self.assertEqual((code, stdout), (2, ""))
        self.assertIn("29.5", stderr)
        load.assert_not_called()

    def test_wrong_format_and_malformed_wavs_are_input_errors(self):
        for options in ({"channels": 2}, {"sample_width": 1}, {"rate": 8000}):
            with self.subTest(options=options):
                self.write_wav(bytes(RATE * 4), **options)
                code, stdout, stderr, load = self.run_cli(0, 0.5)
                self.assertEqual((code, stdout), (2, ""))
                self.assertIn("PCM16 WAV", stderr)
                load.assert_not_called()
        valid = self.wav.read_bytes()
        for content in (b"not a wav", b"RIFF", valid[:46]):
            with self.subTest(size=len(content)):
                self.wav.write_bytes(content)
                code, stdout, stderr, load = self.run_cli(0, 0.5)
                self.assertEqual((code, stdout), (2, ""))
                self.assertIn("Invalid WAV or interval", stderr)
                load.assert_not_called()

    def test_model_errors_are_distinct_from_input_errors(self):
        code, stdout, stderr, _ = self.run_cli(model_failure=RuntimeError("broken weights"))
        self.assertEqual((code, stdout), (1, ""))
        self.assertIn("GigaAM failed: broken weights", stderr)
        self.engine.transcribe.assert_not_called()

    def test_invalid_model_timings_fail_without_json(self):
        for start, end in (
            (0, float("nan")), (float("-inf"), 0.4), (0, float("inf")),
            (-0.001, 0.1), (0.5, 0.4), (1.45, 1.51),
        ):
            with self.subTest(start=start, end=end):
                self.engine.transcribe.return_value["e2e"].words = [word("Слово", start, end)]
                code, stdout, stderr, _ = self.run_cli()
                self.assertEqual((code, stdout), (1, ""))
                self.assertIn("GigaAM failed:", stderr)

    def test_model_text_without_word_times_is_an_error(self):
        self.engine.transcribe.return_value["e2e"].words = None
        code, stdout, stderr, _ = self.run_cli()
        self.assertEqual((code, stdout), (1, ""))
        self.assertIn("without word timestamps", stderr)

    def test_load_model_requires_both_tokenizers_and_uses_local_checkpoint_path(self):
        self.weights.mkdir()
        checkpoint = self.weights / "v4_rnnt.ckpt"
        checkpoint.touch()
        for head in ("raw", "e2e"):
            with self.subTest(head=head):
                with self.assertRaisesRegex(FileNotFoundError, f"v4_rnnt_{head}_tokenizer.model"):
                    gigaam_clip.load_model(self.weights)
                (self.weights / f"v4_rnnt_{head}_tokenizer.model").touch()
        torch = Mock()
        gigaam = Mock()
        with patch.dict(sys.modules, {"torch": torch, "gigaam": gigaam}):
            self.assertIs(gigaam_clip.load_model(self.weights), gigaam.load_model.return_value)
        gigaam.load_model.assert_called_once_with(
            str(checkpoint.resolve()), device="cpu", fp16_encoder=False
        )


if __name__ == "__main__":
    unittest.main()
