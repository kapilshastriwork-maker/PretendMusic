import { Midi } from '@tonejs/midi'
import { describe, expect, it } from 'vitest'
import { parsePerformance } from '../lib/performance'
import { parseMidiFile } from './midiImport'

function buildMidi(): Midi {
  const midi = new Midi()
  midi.header.setTempo(120)

  const rightHand = midi.addTrack()
  rightHand.channel = 0
  rightHand.addNote({ midi: 60, time: 0, duration: 0.5, velocity: 0.8 })
  rightHand.addNote({ midi: 64, time: 0, duration: 0.5, velocity: 0.7 })
  rightHand.addNote({ midi: 67, time: 0.01, duration: 0.5, velocity: 0.6 })
  rightHand.addNote({ midi: 72, time: 0.5, duration: 0.5, velocity: 0.9 })

  const leftHand = midi.addTrack()
  leftHand.channel = 1
  leftHand.addNote({ midi: 48, time: 0, duration: 1, velocity: 0.5 })
  leftHand.addNote({ midi: 59, time: 0.25, duration: 0.25, velocity: 0.4 })

  // Channel 10 in one-based numbering (zero-based 9) is percussion and must be ignored.
  const drums = midi.addTrack()
  drums.channel = 9
  drums.addNote({ midi: 36, time: 0, duration: 0.1, velocity: 1 })
  drums.addNote({ midi: 38, time: 0.25, duration: 0.1, velocity: 1 })

  return midi
}

describe('parseMidiFile', () => {
  it('merges tracks, ignores drum channel 10, assigns hands, and builds steps', () => {
    const bytes = Uint8Array.from(buildMidi().toArray())

    const performance = parseMidiFile(bytes, 'my-song.mid')

    expect(performance.title).toBe('my-song.mid')
    expect(performance.instrument).toBe('piano')
    expect(performance.notes).toHaveLength(6)
    expect(performance.notes.map((note) => note.midi)).toEqual([48, 60, 64, 67, 59, 72])
    expect(performance.notes.map((note) => note.id)).toEqual([1, 2, 3, 4, 5, 6])
    expect(performance.notes.map((note) => note.hand)).toEqual([
      'left',
      'right',
      'right',
      'right',
      'left',
      'right',
    ])

    expect(performance.notes[0]?.time).toBeCloseTo(0, 3)
    expect(performance.notes[0]?.duration).toBeCloseTo(1, 3)
    expect(performance.notes[0]?.velocity).toBeCloseTo(0.5, 2)
    expect(performance.notes[5]?.time).toBeCloseTo(0.5, 3)

    expect(performance.steps).toEqual([
      { index: 0, time: 0, noteIds: [1, 2, 3, 4] },
      { index: 1, time: performance.notes[4]?.time, noteIds: [5] },
      { index: 2, time: performance.notes[5]?.time, noteIds: [6] },
    ])
    expect(performance.steps[0]?.noteIds).toHaveLength(4)

    // The result satisfies the Performance JSON schema from AGENTS.md.
    const parsed = parsePerformance(JSON.stringify(performance))
    expect(parsed.ok).toBe(true)
  })

  it('does not apply the audio pre-filter to MIDI uploads', () => {
    const midi = new Midi()
    midi.header.setTempo(120)
    const track = midi.addTrack()
    track.channel = 0
    track.addNote({ midi: 60, time: 0, duration: 0.4, velocity: 0.8 })
    track.addNote({ midi: 64, time: 0, duration: 0.4, velocity: 0.1 }) // ghost-like, kept for MIDI
    track.addNote({ midi: 67, time: 0.2, duration: 0.03, velocity: 0.8 }) // short, kept for MIDI
    track.addNote({ midi: 72, time: 0.5, duration: 0.4, velocity: 0.8 })
    track.addNote({ midi: 72, time: 0.56, duration: 0.4, velocity: 0.9 }) // same pitch within 100 ms

    const performance = parseMidiFile(Uint8Array.from(midi.toArray()))

    expect(performance.notes).toHaveLength(5)
    expect(performance.notes.map((note) => note.midi)).toEqual([60, 64, 67, 72, 72])
    expect(performance.notes[2]?.duration).toBeCloseTo(0.03, 3)
    expect(performance.steps.map((step) => step.noteIds.length)).toEqual([2, 1, 2])
  })

  it('rejects data that is not a valid MIDI file', () => {
    expect(() => parseMidiFile(Uint8Array.from([0, 1, 2, 3]))).toThrow()
  })
})
