"""Optional WhisperX alignment and anonymous speaker turns."""

import logging
import math
import time

logger = logging.getLogger(__name__)


def _interval(word):
    start, end = word.get("start"), word.get("end")
    if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
        return None
    if not math.isfinite(start) or not math.isfinite(end) or not 0 <= start < end:
        return None
    return float(start), float(end)


def speaker_turns(original, aligned):
    """Partition only complete, safely attributable segments. Never discard recognized text."""
    if len(original) != len(aligned):
        return original
    labels = {}
    output = []
    for source, segment in zip(original, aligned):
        words = segment.get("words") or []
        if not words or any(not isinstance(w.get("word"), str) for w in words):
            output.append(source)
            continue
        if " ".join(w["word"].strip() for w in words).split() != source["text"].split():
            output.append(source)
            continue
        bounds = [_interval(w) for w in words]
        if any(item is None for item in bounds) or any(
            previous[0] > following[0] for previous, following in zip(bounds, bounds[1:])
        ):
            output.append(source)
            continue
        turns = []
        for word, (start, end) in zip(words, bounds):
            speaker = word.get("speaker")
            label = labels.setdefault(speaker, f"Спикер {len(labels) + 1}") if isinstance(speaker, str) and speaker else None
            text = word["word"].strip()
            if not text:
                continue
            if turns and turns[-1]["speaker"] == label:
                turns[-1]["end_time"] = max(turns[-1]["end_time"], end)
                turns[-1]["text"] += " " + text
            else:
                turns.append({"start_time": start, "end_time": end, "text": text, "speaker": label})
        output.extend(turns if any(t["speaker"] for t in turns) else [source])
    return output


def speech_overlaps(turns):
    """Return contiguous spans with at least two distinct active speakers."""
    events = {}
    for start, end, speaker in turns:
        if not math.isfinite(start) or not math.isfinite(end) or not 0 <= start < end:
            continue
        events.setdefault(start, []).append((speaker, 1))
        events.setdefault(end, []).append((speaker, -1))
    active = {}
    overlap_start = None
    result = []
    for timecode, changes in sorted(events.items()):
        for speaker, delta in changes:
            active[speaker] = active.get(speaker, 0) + delta
            if active[speaker] == 0:
                del active[speaker]
        if len(active) >= 2 and overlap_start is None:
            overlap_start = timecode
        elif len(active) < 2 and overlap_start is not None:
            if timecode - overlap_start >= 0.25:
                result.append({"start_time": overlap_start, "end_time": timecode})
            overlap_start = None
    return result


def align_segments(whisperx, source, aligner, metadata, audio):
    """Keep the association when WhisperX splits an ASR segment into sentences."""
    return {
        "segments": [
            {
                **segment,
                "words": [
                    word
                    for sentence in whisperx.align(
                        [segment], aligner, metadata, audio, "cpu", return_char_alignments=False
                    )["segments"]
                    for word in sentence.get("words", [])
                ],
            }
            for segment in source
        ]
    }


class SpeakerPipeline:
    def __init__(self, token, offline=False):
        self.token = token
        self.offline = offline
        self.status = "idle" if token or offline else "missing_token"
        self._diarize = None
        self._alignment = None
        self._retry_after = 0.0

    def apply(self, path, segments, language):
        if not segments or not (self.token or self.offline) or time.monotonic() < self._retry_after:
            return segments, []
        overlaps = []
        try:
            import whisperx
            from whisperx.diarize import DiarizationPipeline

            # The upstream alignment warnings may include verbatim meeting text.
            logging.getLogger("whisperx.alignment").setLevel(logging.ERROR)
            if self._diarize is None:
                self._diarize = DiarizationPipeline(token=self.token or None, device="cpu")
            audio = whisperx.load_audio(path)
            diarized = self._diarize(audio)
            overlaps = speech_overlaps(diarized[["start", "end", "speaker"]].itertuples(index=False, name=None))
            if self._alignment is None or self._alignment[0] != language:
                self._alignment = (
                    language,
                    *whisperx.load_align_model(language_code=language, device="cpu", model_cache_only=self.offline),
                )
            _, aligner, metadata = self._alignment
            source = [
                {"start": seg["start_time"], "end": seg["end_time"], "text": seg["text"]}
                for seg in segments
            ]
            aligned = align_segments(whisperx, source, aligner, metadata, audio)
            result = whisperx.assign_word_speakers(diarized, aligned, fill_nearest=False)
            self.status = "ready"
            return speaker_turns(segments, result["segments"]), overlaps
        except Exception as exc:
            self.status = "unavailable"
            self._retry_after = time.monotonic() + 60
            # Do not log request content, URLs or the credentials used for model access.
            logger.warning("WhisperX unavailable (%s); keeping original transcript", type(exc).__name__)
            return segments, overlaps
