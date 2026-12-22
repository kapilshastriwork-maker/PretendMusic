from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from .schemas import INSTRUMENT_RANGES, Hand, Instrument

MIN_NOTE_DURATION_SECONDS = 0.08
CHORD_ONSET_WINDOW_SECONDS = 0.05
MAX_CHORD_NOTES = 6
HAND_SPLIT_MIDI = 60

_FLOAT_EPSILON = 1e-9


@dataclass(frozen=True, slots=True)
class RawNote:
    """A note event before cleanup (e.g. one Basic Pitch detection)."""

    time: float
    duration: float
    midi: int
    velocity: float


@dataclass(frozen=True, slots=True)
class CleanNote:
    """A cleaned note with its hand assignment."""

    time: float
    duration: float
    midi: int
    velocity: float
    hand: Hand


def _sort_notes(notes: Iterable[RawNote]) -> list[RawNote]:
    return sorted(notes, key=lambda note: (note.time, note.midi, note.duration))


def _coerce_instrument(instrument: Instrument | str) -> Instrument:
    return instrument if isinstance(instrument, Instrument) else Instrument(instrument)


def drop_short_notes(
    notes: Iterable[RawNote],
    min_duration: float = MIN_NOTE_DURATION_SECONDS,
) -> list[RawNote]:
    """Drop notes shorter than 80 ms (notes exactly 80 ms long are kept)."""
    return [note for note in notes if note.duration >= min_duration]


def merge_same_pitch_overlaps(notes: Iterable[RawNote]) -> list[RawNote]:
    """Merge overlapping notes of the same MIDI pitch.

    The merged note spans from the earliest onset to the latest offset and
    keeps the highest velocity. Notes that merely touch end-to-start are not
    overlapping and stay separate. Notes of different pitches never merge.
    """
    ordered = sorted(notes, key=lambda note: (note.midi, note.time, -note.duration))
    merged: list[RawNote] = []

    for note in ordered:
        previous = merged[-1] if merged else None
        if previous is not None and previous.midi == note.midi:
            previous_end = previous.time + previous.duration
            if note.time < previous_end:
                merged_end = max(previous_end, note.time + note.duration)
                merged[-1] = RawNote(
                    time=previous.time,
                    duration=merged_end - previous.time,
                    midi=previous.midi,
                    velocity=max(previous.velocity, note.velocity),
                )
                continue
        merged.append(note)

    return _sort_notes(merged)


def filter_by_instrument(
    notes: Iterable[RawNote],
    instrument: Instrument | str,
) -> list[RawNote]:
    """Keep only notes in the instrument's MIDI range.

    Piano is MIDI 21-108 (A0-C8); guitar is MIDI 40-88 (E2-E6).
    """
    inst = _coerce_instrument(instrument)
    low, high = INSTRUMENT_RANGES[inst]
    return [note for note in notes if low <= note.midi <= high]


def cap_chords(
    notes: Iterable[RawNote],
    max_notes: int = MAX_CHORD_NOTES,
    window_seconds: float = CHORD_ONSET_WINDOW_SECONDS,
) -> list[RawNote]:
    """Limit each chord to its loudest `max_notes` notes.

    Notes belong to the same chord when their onsets are within the window of
    the chord's first onset (the same 50 ms rule the frontend uses for steps).
    Ties in velocity keep the lower MIDI notes.
    """
    if max_notes < 1:
        raise ValueError("max_notes must be at least 1.")
    if window_seconds < 0:
        raise ValueError("window_seconds must not be negative.")

    ordered = _sort_notes(notes)
    groups: list[list[RawNote]] = []

    for note in ordered:
        if groups and note.time - groups[-1][0].time <= window_seconds + _FLOAT_EPSILON:
            groups[-1].append(note)
        else:
            groups.append([note])

    kept: list[RawNote] = []
    for group in groups:
        if len(group) > max_notes:
            loudest_first = sorted(
                group,
                key=lambda note: (-note.velocity, note.midi, note.time, note.duration),
            )
            group = loudest_first[:max_notes]
        kept.extend(group)

    return _sort_notes(kept)


def split_hands(
    notes: Iterable[RawNote],
    split_midi: int = HAND_SPLIT_MIDI,
) -> list[CleanNote]:
    """Assign left hand to MIDI < 60 and right hand to MIDI >= 60."""
    return [
        CleanNote(
            time=note.time,
            duration=note.duration,
            midi=note.midi,
            velocity=note.velocity,
            hand="left" if note.midi < split_midi else "right",
        )
        for note in notes
    ]


def cleanup_notes(
    notes: Iterable[RawNote],
    instrument: Instrument | str,
) -> list[CleanNote]:
    """Apply the full cleanup pipeline and return notes sorted by onset.

    Order: drop short notes, merge same-pitch overlaps, filter to the
    instrument range, cap chords at six notes, then split hands at MIDI 60.
    Filtering before the chord cap prevents out-of-range detections from
    taking chord slots away from valid notes.
    """
    cleaned = drop_short_notes(notes)
    cleaned = merge_same_pitch_overlaps(cleaned)
    cleaned = filter_by_instrument(cleaned, instrument)
    cleaned = cap_chords(cleaned)
    return split_hands(_sort_notes(cleaned))
