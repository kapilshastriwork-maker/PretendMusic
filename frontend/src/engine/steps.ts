import type {
  ParsedPerformance,
  PerformanceNote,
  PerformanceStep,
  PlayableStep,
} from '../lib/performance'

export const DEFAULT_GAP_MS = 70
export const DEFAULT_MAX_SPAN_MS = 160

const MIN_AUDIO_NOTE_DURATION_SECONDS = 0.06
const GHOST_NOTE_VELOCITY = 0.15
const GHOST_LOUD_NOTE_VELOCITY = 0.4
const SAME_PITCH_MERGE_WINDOW_SECONDS = 0.1
const SAME_TIME_EPSILON_SECONDS = 1e-6
const FLOAT_EPSILON_MS = 1e-9

export interface StepNote {
  id: number
  time: number
}

/**
 * Group notes into performance steps using two rules.
 *
 * Notes are sorted by onset (then id). A note starts a new step when either:
 * - the gap from the previous note's onset is greater than `gapMs`, or
 * - the span from the current step's first onset exceeds `maxSpanMs`.
 *
 * Otherwise it joins the current step. Only onsets matter, so overlapping
 * sustained notes with later onsets can still start a new step.
 */
export function groupNotes(
  notes: readonly StepNote[],
  gapMs: number = DEFAULT_GAP_MS,
  maxSpanMs: number = DEFAULT_MAX_SPAN_MS,
): PerformanceStep[] {
  const sorted = [...notes].sort((a, b) => a.time - b.time || a.id - b.id)
  const steps: PerformanceStep[] = []

  let stepStartTime = 0
  let previousTime = 0

  for (const note of sorted) {
    const current = steps[steps.length - 1]
    const gap = (note.time - previousTime) * 1000
    const span = (note.time - stepStartTime) * 1000
    const startsNewStep =
      !current || gap > gapMs + FLOAT_EPSILON_MS || span > maxSpanMs + FLOAT_EPSILON_MS

    if (startsNewStep) {
      steps.push({
        index: steps.length,
        time: note.time,
        noteIds: [note.id],
      })
      stepStartTime = note.time
    } else {
      current.noteIds.push(note.id)
    }

    previousTime = note.time
  }

  return steps
}

/** Backwards-compatible alias for `groupNotes`. */
export const groupNotesIntoSteps = groupNotes

/**
 * Pre-filter raw notes from audio transcription before grouping.
 *
 * 1. Drop notes shorter than 60 ms.
 * 2. Drop ghost notes: velocity below 0.15 when another note at the same time
 *    has velocity above 0.4.
 * 3. Merge same-pitch notes that start within 100 ms of the first note in the
 *    merge (the merged note spans the earliest onset to the latest end and
 *    keeps the highest velocity).
 *
 * MIDI imports do not use this filter.
 */
export function preFilterAudioNotes(notes: readonly PerformanceNote[]): PerformanceNote[] {
  const longEnough = notes.filter((note) => note.duration >= MIN_AUDIO_NOTE_DURATION_SECONDS)

  const withoutGhosts = longEnough.filter((note) => {
    if (note.velocity >= GHOST_NOTE_VELOCITY) return true
    const hasLoudNoteAtSameTime = longEnough.some(
      (other) =>
        Math.abs(other.time - note.time) <= SAME_TIME_EPSILON_SECONDS &&
        other.velocity > GHOST_LOUD_NOTE_VELOCITY,
    )
    return !hasLoudNoteAtSameTime
  })

  const ordered = [...withoutGhosts].sort(
    (a, b) => a.midi - b.midi || a.time - b.time || a.id - b.id,
  )
  const merged: PerformanceNote[] = []

  for (const note of ordered) {
    const previous = merged[merged.length - 1]
    if (
      previous &&
      previous.midi === note.midi &&
      note.time - previous.time <= SAME_PITCH_MERGE_WINDOW_SECONDS + SAME_TIME_EPSILON_SECONDS
    ) {
      const mergedEnd = Math.max(
        previous.time + previous.duration,
        note.time + note.duration,
      )
      merged[merged.length - 1] = {
        ...previous,
        duration: mergedEnd - previous.time,
        velocity: Math.max(previous.velocity, note.velocity),
      }
    } else {
      merged.push(note)
    }
  }

  return merged.sort(
    (a, b) => a.time - b.time || a.midi - b.midi || a.duration - b.duration || a.id - b.id,
  )
}

/**
 * Map a played-step count from an old grouping to a new grouping by onset
 * time, not by index. The new count is the number of new steps whose onset is
 * at or before the last played step's onset.
 */
export function mapStepPositionByTime(
  previousSteps: readonly { time: number }[],
  nextSteps: readonly { time: number }[],
  playedSteps: number,
): number {
  if (playedSteps <= 0) return 0
  const positionTime = previousSteps[playedSteps - 1]?.time
  if (positionTime === undefined) return Math.min(playedSteps, nextSteps.length)
  const mapped = nextSteps.filter((step) => step.time <= positionTime + 1e-9).length
  return Math.min(mapped, nextSteps.length)
}

/**
 * Regroup an already-loaded playable performance using new grouping settings,
 * leaving its notes, title, instrument, and duration unchanged.
 */
export function regroupPerformance(
  performance: ParsedPerformance,
  gapMs: number = DEFAULT_GAP_MS,
  maxSpanMs: number = DEFAULT_MAX_SPAN_MS,
): ParsedPerformance {
  const grouped = groupNotes(performance.notes, gapMs, maxSpanMs)
  const notesById = new Map(performance.notes.map((note) => [note.id, note]))

  const steps: PlayableStep[] = grouped.map((step) => ({
    index: step.index,
    time: step.time,
    notes: step.noteIds.map((id) => {
      const note = notesById.get(id)
      if (!note) {
        throw new Error(`Note ${id} is missing while regrouping steps.`)
      }
      return note
    }),
  }))

  return { ...performance, steps }
}
