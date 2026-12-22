import { describe, expect, it } from 'vitest'
import {
  parsePerformance,
  type Performance,
  type PerformanceNote,
} from '../lib/performance'
import {
  DEFAULT_GAP_MS,
  DEFAULT_MAX_SPAN_MS,
  groupNotes,
  groupNotesIntoSteps,
  mapStepPositionByTime,
  preFilterAudioNotes,
  regroupPerformance,
  type StepNote,
} from './steps'

interface SustainedNote extends StepNote {
  duration: number
}

const note = (id: number, time: number): StepNote => ({ id, time })
const sustained = (id: number, time: number, duration: number): SustainedNote => ({
  id,
  time,
  duration,
})

function audioNote(
  id: number,
  time: number,
  duration: number,
  midi: number,
  velocity: number,
): PerformanceNote {
  return { id, time, duration, midi, velocity, hand: midi < 60 ? 'left' : 'right' }
}

describe('groupNotes', () => {
  it('uses 70 ms gap and 160 ms max span defaults', () => {
    expect(DEFAULT_GAP_MS).toBe(70)
    expect(DEFAULT_MAX_SPAN_MS).toBe(160)
    expect(groupNotesIntoSteps).toBe(groupNotes)
  })

  it('returns no steps for an empty performance', () => {
    expect(groupNotes([])).toEqual([])
  })

  it('puts single notes in separate steps sorted by onset', () => {
    const input = [note(3, 1), note(1, 0), note(2, 0.5)]

    expect(groupNotes(input)).toEqual([
      { index: 0, time: 0, noteIds: [1] },
      { index: 1, time: 0.5, noteIds: [2] },
      { index: 2, time: 1, noteIds: [3] },
    ])
    // The caller's array is not mutated.
    expect(input.map((item) => item.id)).toEqual([3, 1, 2])
  })

  it('keeps a chord with onsets jittered by 0, 35, and 60 ms in one step', () => {
    const steps = groupNotes([note(3, 1.06), note(1, 1.0), note(2, 1.035)])

    expect(steps).toEqual([{ index: 0, time: 1.0, noteIds: [1, 2, 3] }])
  })

  it('splits a fast arpeggio at 120 ms spacing into separate steps', () => {
    const steps = groupNotes([
      note(1, 0),
      note(2, 0.12),
      note(3, 0.24),
      note(4, 0.36),
    ])

    expect(steps).toEqual([
      { index: 0, time: 0, noteIds: [1] },
      { index: 1, time: 0.12, noteIds: [2] },
      { index: 2, time: 0.24, noteIds: [3] },
      { index: 3, time: 0.36, noteIds: [4] },
    ])
  })

  it('does not collapse a 10-note run at 40 ms spacing into one step (maxSpanMs)', () => {
    const notes = Array.from({ length: 10 }, (_, index) => note(index + 1, index * 0.04))

    const steps = groupNotes(notes)

    expect(steps).toHaveLength(2)
    expect(steps[0]).toEqual({ index: 0, time: 0, noteIds: [1, 2, 3, 4, 5] })
    expect(steps[1]?.index).toBe(1)
    expect(steps[1]?.time).toBeCloseTo(0.2, 10)
    expect(steps[1]?.noteIds).toEqual([6, 7, 8, 9, 10])
  })

  it('starts a new step only when the gap exceeds gapMs or the span exceeds maxSpanMs', () => {
    // Gaps are exactly 70 ms (not greater), but 210 ms from the step start
    // exceeds the 160 ms span limit on the fourth note.
    const notes = [note(1, 0), note(2, 0.07), note(3, 0.14), note(4, 0.21)]

    expect(groupNotes(notes)).toEqual([
      { index: 0, time: 0, noteIds: [1, 2, 3] },
      { index: 1, time: 0.21, noteIds: [4] },
    ])
    // 71 ms is greater than the 70 ms gap, so it starts a new step.
    expect(groupNotes([note(1, 0), note(2, 0.071)])).toHaveLength(2)
  })

  it('accepts gapMs and maxSpanMs as parameters', () => {
    const notes = [note(1, 0), note(2, 0.1), note(3, 0.2)]

    expect(groupNotes(notes)).toHaveLength(3)

    // A larger gap window keeps 0 and 0.1 together; 0.2 is 200 ms from the
    // step start, so maxSpanMs still starts a new step.
    expect(groupNotes(notes, 150, 160)).toEqual([
      { index: 0, time: 0, noteIds: [1, 2] },
      { index: 1, time: 0.2, noteIds: [3] },
    ])

    // A tighter max span splits 0.08 from a step starting at 0.
    expect(groupNotes([note(1, 0), note(2, 0.04), note(3, 0.08)], 70, 50)).toEqual([
      { index: 0, time: 0, noteIds: [1, 2] },
      { index: 1, time: 0.08, noteIds: [3] },
    ])
  })

  it('keeps overlapping sustained notes with later onsets in separate steps', () => {
    const notes: SustainedNote[] = [
      sustained(1, 0, 2.0), // sounds 0.0-2.0
      sustained(2, 0.03, 0.5), // chord tone with note 1; sounds 0.03-0.53
      sustained(3, 0.6, 1.2), // overlaps note 1, but starts 570 ms later
      sustained(4, 1.2, 0.4), // overlaps note 3, but starts 600 ms later
    ]

    expect(groupNotes(notes)).toEqual([
      { index: 0, time: 0, noteIds: [1, 2] },
      { index: 1, time: 0.6, noteIds: [3] },
      { index: 2, time: 1.2, noteIds: [4] },
    ])
  })
})

describe('preFilterAudioNotes', () => {
  it('drops notes shorter than 60 ms', () => {
    const notes = [
      audioNote(1, 0, 0.059, 60, 0.8),
      audioNote(2, 0.2, 0.06, 62, 0.8),
      audioNote(3, 0.4, 0.061, 64, 0.8),
    ]

    expect(preFilterAudioNotes(notes).map((item) => item.id)).toEqual([2, 3])
  })

  it('drops ghost notes below 0.15 velocity when a note at the same time is above 0.4', () => {
    const notes = [
      audioNote(1, 0, 0.5, 60, 0.14), // ghost: loud note 2 starts at the same time
      audioNote(2, 0, 0.5, 67, 0.41),
      audioNote(3, 0.5, 0.5, 62, 0.14), // quiet alone: kept
      audioNote(4, 1.0, 0.5, 64, 0.15), // 0.15 is not below the ghost threshold
      audioNote(5, 1.0, 0.5, 65, 0.8),
      audioNote(6, 1.5, 0.5, 67, 0.1), // 0.4 is not above the loud threshold
      audioNote(7, 1.5, 0.5, 69, 0.4),
      audioNote(8, 2.0, 0.5, 60, 0.1), // loud note is at a different time
      audioNote(9, 2.02, 0.5, 72, 0.9),
    ]

    expect(preFilterAudioNotes(notes).map((item) => item.id)).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('merges same-pitch notes that start within 100 ms of each other', () => {
    const notes = [
      audioNote(1, 0, 0.2, 60, 0.5),
      audioNote(2, 0.08, 0.2, 60, 0.8),
      audioNote(3, 0.16, 0.1, 60, 0.9), // 160 ms after the merged note's start
      audioNote(4, 0.02, 0.3, 64, 0.7), // different pitch
      audioNote(5, 0.5, 0.1, 60, 0.6),
    ]
    const snapshot = notes.map((item) => ({ ...item }))

    const filtered = preFilterAudioNotes(notes)

    expect(filtered.map((item) => item.id)).toEqual([1, 4, 3, 5])
    const merged = filtered[0]
    expect(merged?.midi).toBe(60)
    expect(merged?.time).toBe(0)
    expect(merged?.duration).toBeCloseTo(0.28, 10)
    expect(merged?.velocity).toBe(0.8)
    expect(merged?.hand).toBe('right')
    expect(notes).toEqual(snapshot) // input was not mutated
  })

  it('merges same-pitch notes starting exactly 100 ms apart', () => {
    const filtered = preFilterAudioNotes([
      audioNote(1, 0.3, 0.2, 67, 0.5),
      audioNote(2, 0.4, 0.2, 67, 0.7),
    ])

    expect(filtered).toHaveLength(1)
    expect(filtered[0]?.duration).toBeCloseTo(0.3, 10)
    expect(filtered[0]?.velocity).toBe(0.7)
  })

  it('feeds cleaned audio notes into chord grouping', () => {
    const notes = [
      audioNote(1, 1.0, 0.5, 60, 0.14), // ghost removed
      audioNote(2, 1.0, 0.5, 64, 0.8),
      audioNote(3, 1.035, 0.5, 67, 0.7),
      audioNote(4, 1.06, 0.5, 72, 0.9),
      audioNote(5, 1.05, 0.04, 76, 0.9), // short note removed
    ]

    const filtered = preFilterAudioNotes(notes)
    const steps = groupNotes(filtered)

    expect(filtered.map((item) => item.id)).toEqual([2, 3, 4])
    expect(steps).toEqual([{ index: 0, time: 1.0, noteIds: [2, 3, 4] }])
  })
})

describe('regroupPerformance', () => {
  it('regroups existing notes without changing the notes or original performance', () => {
    const notes = [
      audioNote(1, 0, 0.5, 60, 0.8),
      audioNote(2, 0.05, 0.5, 64, 0.8),
      audioNote(3, 0.5, 0.5, 67, 0.8),
      audioNote(4, 0.56, 0.5, 72, 0.8),
    ]
    const raw: Performance = {
      title: 'Test',
      instrument: 'piano',
      duration: 1.1,
      notes,
      steps: groupNotes(notes),
    }
    const parsed = parsePerformance(JSON.stringify(raw))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const original = parsed.performance
    expect(original.steps).toHaveLength(2)

    const regrouped = regroupPerformance(original, 20, 160)

    expect(regrouped.steps.map((step) => step.time)).toEqual([0, 0.05, 0.5, 0.56])
    expect(regrouped.steps.map((step) => step.notes.map((item) => item.pitch))).toEqual([
      ['C4'],
      ['E4'],
      ['G4'],
      ['C5'],
    ])
    expect(regrouped.notes).toBe(original.notes)
    expect(regrouped.title).toBe('Test')
    expect(original.steps).toHaveLength(2)
  })
})

describe('mapStepPositionByTime', () => {
  const previous = [{ time: 0 }, { time: 0.5 }, { time: 1.0 }, { time: 1.1 }]
  const moreSteps = [
    { time: 0 },
    { time: 0.05 },
    { time: 0.5 },
    { time: 0.56 },
    { time: 1.0 },
    { time: 1.1 },
  ]
  const fewerSteps = [{ time: 0 }, { time: 0.5 }, { time: 1.0 }]

  it('keeps zero before playback and maps positions by onset time', () => {
    expect(mapStepPositionByTime(previous, moreSteps, 0)).toBe(0)
    expect(mapStepPositionByTime(previous, moreSteps, 1)).toBe(1) // at 0.0 s
    expect(mapStepPositionByTime(previous, moreSteps, 2)).toBe(3) // at 0.5 s
    expect(mapStepPositionByTime(previous, fewerSteps, 2)).toBe(2) // at 0.5 s
  })

  it('stays complete when the new grouping has more or fewer steps', () => {
    expect(mapStepPositionByTime(previous, fewerSteps, 4)).toBe(3)
    expect(mapStepPositionByTime(previous, moreSteps, 4)).toBe(6)
  })
})
