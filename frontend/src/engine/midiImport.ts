import { Midi } from '@tonejs/midi'
import type { Hand, Performance, PerformanceNote } from '../lib/performance'
import { groupNotes } from './steps'

/** MIDI channel 10 in one-based numbering; @tonejs/midi stores channels 0-15. */
const DRUM_CHANNEL = 9
const PIANO_MIDI_MIN = 21
const PIANO_MIDI_MAX = 108
const MIDDLE_C_MIDI = 60

interface RawMidiNote {
  time: number
  duration: number
  midi: number
  velocity: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Parse a Standard MIDI File into the Performance JSON shape from AGENTS.md.
 *
 * Every non-drum track is merged (drum channel 10 is ignored), notes outside
 * the piano range (MIDI 21-108) and zero-length notes are skipped, and the
 * remaining notes are sorted by onset before IDs and steps are assigned.
 * Notes below middle C (MIDI 60) are left-hand; the rest are right-hand.
 */
export function parseMidiFile(data: ArrayBuffer | Uint8Array, title?: string): Performance {
  const midi = new Midi(data)
  const collected: RawMidiNote[] = []

  for (const track of midi.tracks) {
    if (track.channel === DRUM_CHANNEL) continue

    for (const note of track.notes) {
      const midiNumber = Math.round(note.midi)
      if (midiNumber < PIANO_MIDI_MIN || midiNumber > PIANO_MIDI_MAX) continue
      if (!Number.isFinite(note.time) || !Number.isFinite(note.duration)) continue
      if (note.duration <= 0) continue

      collected.push({
        time: Math.max(0, note.time),
        duration: note.duration,
        midi: midiNumber,
        velocity: clamp(note.velocity, 0, 1),
      })
    }
  }

  collected.sort((a, b) => a.time - b.time || a.midi - b.midi || a.duration - b.duration)

  const notes: PerformanceNote[] = collected.map((note, index) => {
    const hand: Hand = note.midi < MIDDLE_C_MIDI ? 'left' : 'right'
    return {
      id: index + 1,
      time: note.time,
      duration: note.duration,
      midi: note.midi,
      velocity: note.velocity,
      hand,
    }
  })

  const steps = groupNotes(notes)
  const lastNoteEnd = notes.reduce((end, note) => Math.max(end, note.time + note.duration), 0)
  const duration = Math.max(midi.duration, lastNoteEnd)
  const passedTitle = title?.trim()
  const midiTitle = midi.name.trim()

  return {
    title: passedTitle || midiTitle || 'Untitled performance',
    instrument: 'piano',
    duration,
    notes,
    steps,
  }
}
