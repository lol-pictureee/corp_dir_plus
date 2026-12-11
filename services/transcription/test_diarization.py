import unittest
from unittest.mock import Mock

from diarization import SpeakerPipeline, align_segments, speaker_turns, speech_overlaps


def segment(text, start=0, end=5):
    return {"start_time": start, "end_time": end, "text": text, "speaker": None}


def word(text, start, end, speaker=None):
    return {"word": text, "start": start, "end": end, "speaker": speaker}


class SpeakerTurnsTest(unittest.TestCase):
    def test_alignment_preserves_source_when_whisperx_splits_sentences(self):
        whisperx = Mock()
        whisperx.align.side_effect = [
            {"segments": [
                {"words": [word("Начинаем.", 0.1, 0.6)]},
                {"words": [word("Слушаю.", 0.8, 1.4)]},
            ]},
            {"segments": [{"words": [word("Готово.", 2.0, 2.5)]}]},
        ]
        source = [
            {"start": 0, "end": 1.5, "text": "Начинаем. Слушаю."},
            {"start": 2, "end": 3, "text": "Готово."},
        ]
        out = align_segments(whisperx, source, Mock(), {}, Mock())["segments"]
        self.assertEqual([[w["word"] for w in s["words"]] for s in out],
                         [["Начинаем.", "Слушаю."], ["Готово."]])
        self.assertEqual([s["text"] for s in out], [s["text"] for s in source])

    def test_splits_turns_without_assigning_unidentified_words(self):
        original = [segment("Мария, нужен макет. Срок четверг.")]
        aligned = [{"words": [
            word("Мария,", 0.1, 0.4, "SPEAKER_17"),
            word("нужен", 0.4, 0.8, "SPEAKER_17"),
            word("макет.", 0.8, 1.2, "SPEAKER_17"),
            word("Срок", 1.4, 1.7),
            word("четверг.", 1.7, 2.3, "SPEAKER_09"),
        ]}]
        result = speaker_turns(original, aligned)
        self.assertEqual([turn["speaker"] for turn in result], ["Спикер 1", None, "Спикер 2"])
        self.assertEqual(" ".join(turn["text"] for turn in result), original[0]["text"])
        self.assertEqual([(t["start_time"], t["end_time"]) for t in result],
                         [(0.1, 1.2), (1.4, 1.7), (1.7, 2.3)])

    def test_incomplete_or_unusable_alignment_keeps_original(self):
        original = [segment("Два слова.")]
        for words in (
            [word("Два", 0.1, 0.3, "SPEAKER_00")],
            [word("Два", 0.1, 0.3, "SPEAKER_00"), {"word": "слова."}],
            [word("Два", 0.5, 0.7, "SPEAKER_00"), word("слова.", 0.1, 0.3, "SPEAKER_01")],
        ):
            with self.subTest(words=words):
                self.assertEqual(speaker_turns(original, [{"words": words}]), original)

    def test_no_model_token_does_not_change_transcript(self):
        source = [segment("Текст не потерян.")]
        pipeline = SpeakerPipeline("")
        self.assertEqual(pipeline.status, "missing_token")
        segments, overlaps = pipeline.apply("/not-opened.wav", source, "ru")
        self.assertIs(segments, source)
        self.assertEqual(overlaps, [])

    def test_overlap_requires_distinct_speakers_and_merges_continuous_spans(self):
        turns = [(0, 3, "a"), (1, 2, "a"), (2, 4, "b"), (3, 5, "c"), (4.8, 4.9, "a")]
        self.assertEqual(speech_overlaps(turns), [{"start_time": 2, "end_time": 4}])
        self.assertEqual(speech_overlaps([(0, 1, "a"), (1, 2, "b")]), [])

    def test_explicit_offline_mode_allows_cached_models_without_token(self):
        pipeline = SpeakerPipeline("", offline=True)
        self.assertEqual(pipeline.status, "idle")


if __name__ == "__main__":
    unittest.main()
