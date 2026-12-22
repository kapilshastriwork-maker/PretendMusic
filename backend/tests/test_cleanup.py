from __future__ import annotations

import pytest

from app.cleanup import (
    CHORD_ONSET_WINDOW_SECONDS,
    HAND_SPLIT_MIDI,
    MAX_CHORD_NOTES,
    MIN_NOTE_DURATION_SECONDS,
    CleanNote,
    RawNote,
    cap_chords,
    cleanup_notes,
    drop_short_notes,
    filter_by_instrument,
    merge_same_pitch_overlaps,
    split_hands,
)
from app.schemas import Instrument


def raw(midi: int, time: float, duration: float, velocity: float = 0.8) -> RawNote:
    return RawNote(time=time, duration=duration, midi=midi, velocity=velocity)


def test_cleanup_constants() -> None:
    assert MIN_NOTE_DURATION_SECONDS == 0.08
    assert MAX_CHORD_NOTES == 6
    assert HAND_SPLIT_MIDI == 60
    assert CHORD_ONSET_WINDOW_SECONDS == 0.05


def test_drop_short_notes_uses_80ms_boundary() -> None:
    notes = [
        raw(60, 0.0, 0.079),  # dropped
        raw(62, 0.1, 0.08),  # exactly 80 ms: kept
        raw(64, 0.2, 0.081),  # kept
        raw(65, 0.3, 0.0),  # dropped
    ]

    assert drop_short_notes(notes) == [raw(62, 0.1, 0.08), raw(64, 0.2, 0.081)]


def test_merge_same_pitch_overlaps_merges_chains_and_keeps_highest_velocity() -> None:
    notes = [
        raw(60, 0.0, 1.0, 0.5),
        raw(60, 0.5, 1.0, 0.8),  # overlaps the first note
        raw(60, 1.2, 0.3, 0.6),  # overlaps the already-merged interval
        raw(60, 2.0, 0.5, 0.4),  # gap after 1.5: separate note
        raw(64, 0.25, 1.0, 0.9),  # different pitch: untouched
    ]

    assert merge_same_pitch_overlaps(notes) == [
        raw(60, 0.0, 1.5, 0.8),
        raw(64, 0.25, 1.0, 0.9),
        raw(60, 2.0, 0.5, 0.4),
    ]


def test_merge_same_pitch_overlaps_does_not_merge_touching_notes() -> None:
    notes = [raw(60, 0.0, 1.0, 0.6), raw(60, 1.0, 1.0, 0.7)]

    assert merge_same_pitch_overlaps(notes) == notes


def test_cap_chords_keeps_the_loudest_six_notes() -> None:
    velocities = [0.1, 0.9, 0.2, 0.8, 0.3, 0.7, 0.6, 0.4]
    notes = [raw(60 + index, 0.0, 0.5, velocity) for index, velocity in enumerate(velocities)]

    kept = cap_chords(notes)

    # MIDI 60 (0.1) and 62 (0.2) are the two quietest notes in the 8-note chord.
    assert [note.midi for note in kept] == [61, 63, 64, 65, 66, 67]
    assert [note.velocity for note in kept] == [0.9, 0.8, 0.3, 0.7, 0.6, 0.4]


def test_cap_chords_groups_onsets_within_50ms_of_the_first_onset() -> None:
    onset_offsets = [0.0, 0.01, 0.02, 0.03, 0.04, 0.045, 0.05]
    notes = [
        raw(60 + index, offset, 0.4, 0.9 - index * 0.1)
        for index, offset in enumerate(onset_offsets)
    ]
    # 0.051 is 51 ms after 0.0, so it is a separate chord even though it is
    # only 1 ms after the previous note.
    notes.append(raw(67, 0.051, 0.4, 0.2))

    kept = cap_chords(notes)

    # The first chord has 7 notes (0.05 is inclusive), so its quietest note
    # (MIDI 66, velocity 0.3) is dropped. The late MIDI 67 stays as its own chord.
    assert [note.midi for note in kept] == [60, 61, 62, 63, 64, 65, 67]


def test_cap_chords_caps_each_chord_independently() -> None:
    notes = [
        raw(60 + index, 0.0, 0.4, 0.9 - index * 0.1) for index in range(7)
    ] + [raw(72 + index, 1.0, 0.4, 0.9 - index * 0.1) for index in range(7)]

    kept = cap_chords(notes)

    assert [note.midi for note in kept] == [60, 61, 62, 63, 64, 65, 72, 73, 74, 75, 76, 77]


def test_filter_by_instrument_ranges() -> None:
    piano_notes = [
        raw(20, 0.0, 1.0),
        raw(21, 0.0, 1.0),
        raw(108, 0.0, 1.0),
        raw(109, 0.0, 1.0),
    ]
    guitar_notes = [
        raw(39, 0.0, 1.0),
        raw(40, 0.0, 1.0),
        raw(88, 0.0, 1.0),
        raw(89, 0.0, 1.0),
    ]

    assert [note.midi for note in filter_by_instrument(piano_notes, Instrument.piano)] == [21, 108]
    assert [note.midi for note in filter_by_instrument(piano_notes, "piano")] == [21, 108]
    assert [note.midi for note in filter_by_instrument(guitar_notes, Instrument.guitar)] == [40, 88]
    assert [note.midi for note in filter_by_instrument(guitar_notes, "guitar")] == [40, 88]


def test_split_hands_at_midi_60() -> None:
    notes = [raw(59, 0.0, 1.0), raw(60, 0.0, 1.0), raw(61, 0.0, 1.0), raw(21, 0.0, 1.0), raw(108, 0.0, 1.0)]

    result = split_hands(notes)

    assert all(isinstance(note, CleanNote) for note in result)
    assert [(note.midi, note.hand) for note in result] == [
        (59, "left"),
        (60, "right"),
        (61, "right"),
        (21, "left"),
        (108, "right"),
    ]


def test_cleanup_notes_full_pipeline() -> None:
    notes = [
        raw(64, 0.0, 0.05, 0.9),  # too short: dropped
        raw(110, 0.0, 1.0, 0.99),  # out of piano range: filtered before chord cap
        raw(48, 0.0, 0.5, 0.95),  # left-hand chord tone
        raw(60, 0.0, 0.5, 0.9),
        raw(61, 0.0, 0.5, 0.8),
        raw(62, 0.0, 0.5, 0.7),
        raw(63, 0.0, 0.5, 0.6),
        raw(64, 0.0, 0.5, 0.5),
        raw(65, 0.0, 0.5, 0.4),  # dropped by the 6-note chord cap
        raw(66, 0.0, 0.5, 0.3),  # dropped by the 6-note chord cap
        raw(67, 0.2, 0.4, 0.5),  # overlaps the next MIDI 67 note
        raw(67, 0.4, 0.5, 0.8),
        raw(60, 1.0, 0.079, 0.9),  # too short: dropped
        raw(59, 1.0, 0.3, 0.6),  # left hand (below middle C)
        raw(60, 1.0, 0.3, 0.7),  # right hand (middle C)
    ]
    original_length = len(notes)

    cleaned = cleanup_notes(notes, Instrument.piano)

    assert len(cleaned) == 9
    assert len(notes) == original_length  # input list was not mutated

    # Chord at 0.0: out-of-range 110 is filtered before the cap, so the six
    # loudest valid notes remain and 65/66 are dropped. MIDI 48 is left hand.
    assert [(note.midi, note.hand) for note in cleaned[:6]] == [
        (48, "left"),
        (60, "right"),
        (61, "right"),
        (62, "right"),
        (63, "right"),
        (64, "right"),
    ]
    assert [note.time for note in cleaned[:6]] == [0.0] * 6

    # The two overlapping MIDI 67 notes merge into 0.2-0.9 with max velocity.
    merged = cleaned[6]
    assert merged.midi == 67
    assert merged.hand == "right"
    assert merged.time == pytest.approx(0.2)
    assert merged.duration == pytest.approx(0.7)
    assert merged.velocity == 0.8

    # Final notes at 1.0 are split at MIDI 60.
    assert [(note.midi, note.hand) for note in cleaned[7:]] == [(59, "left"), (60, "right")]
    assert cleaned[7].duration == 0.3
    assert cleaned[8].duration == 0.3

    # Output is sorted by (time, midi, duration).
    assert [(note.time, note.midi) for note in cleaned] == sorted(
        (note.time, note.midi) for note in cleaned
    )


def test_cleanup_notes_applies_guitar_range() -> None:
    notes = [raw(39, 0.0, 1.0), raw(40, 0.0, 1.0), raw(60, 0.0, 1.0), raw(88, 0.0, 1.0), raw(89, 0.0, 1.0)]

    cleaned = cleanup_notes(notes, "guitar")

    assert [note.midi for note in cleaned] == [40, 60, 88]
    assert [note.hand for note in cleaned] == ["left", "right", "right"]


def test_cap_chords_rejects_invalid_limits() -> None:
    with pytest.raises(ValueError):
        cap_chords([], max_notes=0)
    with pytest.raises(ValueError):
        cap_chords([], window_seconds=-0.01)
