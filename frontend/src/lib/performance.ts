export type Instrument = 'piano' | 'guitar'
export type Hand = 'left' | 'right'

export interface PerformanceNote {
  id: number
  time: number
  duration: number
  midi: number
  velocity: number
  hand: Hand
}

export interface PerformanceStep {
  index: number
  time: number
  noteIds: number[]
}

export interface Performance {
  title?: string
  instrument: Instrument
  duration: number
  notes: PerformanceNote[]
  steps: PerformanceStep[]
}

export interface PlayableNote extends PerformanceNote {
  /** Scientific pitch notation understood by Tone.js, e.g. "C4". */
  pitch: string
}

export interface PlayableStep {
  index: number
  time: number
  notes: PlayableNote[]
}

export interface ParsedPerformance {
  title?: string
  instrument: Instrument
  duration: number
  notes: PlayableNote[]
  steps: PlayableStep[]
}

export type ParseResult =
  | { ok: true; performance: ParsedPerformance }
  | { ok: false; errors: string[] }

const MIDI_RANGES: Record<Instrument, { min: number; max: number }> = {
  piano: { min: 21, max: 108 },
  guitar: { min: 40, max: 88 },
}

const PITCH_CLASSES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const

const EPSILON = 1e-9

/** Convert a MIDI note number to scientific pitch notation (middle C = C4 = 60). */
function midiToPitch(midi: number): string {
  const pitchClass = PITCH_CLASSES[((midi % 12) + 12) % 12]
  const octave = Math.floor(midi / 12) - 1
  return `${pitchClass}${octave}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

/**
 * Parse and validate a performance from raw JSON text.
 *
 * Validation covers the documented schema plus referential integrity between
 * steps and notes. All problems are collected so the caller can show them at
 * once instead of failing on the first bad field.
 */
export function parsePerformance(rawJson: string): ParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(rawJson)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown JSON error'
    return { ok: false, errors: [`Invalid JSON: ${message}`] }
  }

  if (!isRecord(raw)) {
    return { ok: false, errors: ['Performance must be a JSON object.'] }
  }

  const errors: string[] = []

  let title: string | undefined
  if (raw.title !== undefined) {
    if (typeof raw.title === 'string') {
      title = raw.title
    } else {
      errors.push('title must be a string when present.')
    }
  }

  let instrument: Instrument | undefined
  if (raw.instrument === 'piano' || raw.instrument === 'guitar') {
    instrument = raw.instrument
  } else {
    errors.push('instrument must be "piano" or "guitar".')
  }

  let duration: number | undefined
  if (isFiniteNumber(raw.duration) && raw.duration > 0) {
    duration = raw.duration
  } else {
    errors.push('duration must be a positive finite number.')
  }

  if (!Array.isArray(raw.notes)) {
    errors.push('notes must be an array.')
  }
  if (!Array.isArray(raw.steps)) {
    errors.push('steps must be an array.')
  }
  if (!Array.isArray(raw.notes) || !Array.isArray(raw.steps)) {
    return { ok: false, errors }
  }

  const midiRange = instrument ? MIDI_RANGES[instrument] : undefined

  // --- Notes -------------------------------------------------------------
  const declaredNoteIds = new Set<number>()
  const validNotes: PerformanceNote[] = []

  raw.notes.forEach((entry: unknown, position: number) => {
    const path = `notes[${position}]`
    if (!isRecord(entry)) {
      errors.push(`${path} must be an object.`)
      return
    }

    let valid = true
    let id: number | undefined

    if (!isNonNegativeInteger(entry.id)) {
      errors.push(`${path}.id must be a non-negative integer.`)
      valid = false
    } else {
      id = entry.id
      if (declaredNoteIds.has(id)) {
        errors.push(`${path}.id ${id} is duplicated.`)
        valid = false
      } else {
        declaredNoteIds.add(id)
      }
    }

    let time: number | undefined
    if (isFiniteNumber(entry.time) && entry.time >= 0) {
      time = entry.time
    } else {
      errors.push(`${path}.time must be a non-negative finite number.`)
      valid = false
    }

    let noteDuration: number | undefined
    if (isFiniteNumber(entry.duration) && entry.duration > 0) {
      noteDuration = entry.duration
    } else {
      errors.push(`${path}.duration must be a positive finite number.`)
      valid = false
    }

    if (
      time !== undefined &&
      noteDuration !== undefined &&
      duration !== undefined &&
      time + noteDuration > duration + EPSILON
    ) {
      errors.push(`${path} must end within the performance duration (${duration}s).`)
      valid = false
    }

    let midi: number | undefined
    if (!isInteger(entry.midi)) {
      errors.push(`${path}.midi must be an integer.`)
      valid = false
    } else {
      midi = entry.midi
      if (midiRange && (midi < midiRange.min || midi > midiRange.max)) {
        errors.push(
          `${path}.midi must be between ${midiRange.min} and ${midiRange.max} for ${instrument}.`,
        )
        valid = false
      }
    }

    let velocity: number | undefined
    if (isFiniteNumber(entry.velocity) && entry.velocity >= 0 && entry.velocity <= 1) {
      velocity = entry.velocity
    } else {
      errors.push(`${path}.velocity must be a finite number between 0 and 1.`)
      valid = false
    }

    let hand: Hand | undefined
    if (entry.hand === 'left' || entry.hand === 'right') {
      hand = entry.hand
    } else {
      errors.push(`${path}.hand must be "left" or "right".`)
      valid = false
    }

    if (
      valid &&
      id !== undefined &&
      time !== undefined &&
      noteDuration !== undefined &&
      midi !== undefined &&
      velocity !== undefined &&
      hand !== undefined
    ) {
      validNotes.push({ id, time, duration: noteDuration, midi, velocity, hand })
    }
  })

  // --- Steps -------------------------------------------------------------
  const seenStepIndexes = new Set<number>()
  const validSteps: PerformanceStep[] = []

  raw.steps.forEach((entry: unknown, position: number) => {
    const path = `steps[${position}]`
    if (!isRecord(entry)) {
      errors.push(`${path} must be an object.`)
      return
    }

    let valid = true
    let index: number | undefined

    if (!isNonNegativeInteger(entry.index)) {
      errors.push(`${path}.index must be a non-negative integer.`)
      valid = false
    } else {
      index = entry.index
      if (seenStepIndexes.has(index)) {
        errors.push(`${path}.index ${index} is duplicated.`)
        valid = false
      } else {
        seenStepIndexes.add(index)
      }
    }

    let time: number | undefined
    if (isFiniteNumber(entry.time) && entry.time >= 0) {
      time = entry.time
      if (duration !== undefined && time > duration + EPSILON) {
        errors.push(`${path}.time must not exceed the performance duration (${duration}s).`)
        valid = false
      }
    } else {
      errors.push(`${path}.time must be a non-negative finite number.`)
      valid = false
    }

    let noteIds: number[] | undefined
    if (!Array.isArray(entry.noteIds)) {
      errors.push(`${path}.noteIds must be an array of note ids.`)
      valid = false
    } else if (entry.noteIds.length === 0) {
      errors.push(`${path}.noteIds must contain at least one note id.`)
      valid = false
    } else {
      const ids: number[] = []
      const seenInStep = new Set<number>()
      entry.noteIds.forEach((value: unknown, notePosition: number) => {
        const notePath = `${path}.noteIds[${notePosition}]`
        if (!isInteger(value)) {
          errors.push(`${notePath} must be an integer note id.`)
          valid = false
          return
        }
        if (seenInStep.has(value)) {
          errors.push(`${notePath} references note ${value} more than once.`)
          valid = false
          return
        }
        seenInStep.add(value)
        if (!declaredNoteIds.has(value)) {
          errors.push(`${notePath} references unknown note id ${value}.`)
          valid = false
          return
        }
        ids.push(value)
      })
      noteIds = ids
    }

    if (valid && index !== undefined && time !== undefined && noteIds !== undefined) {
      validSteps.push({ index, time, noteIds })
    }
  })

  if (errors.length > 0 || instrument === undefined || duration === undefined) {
    return {
      ok: false,
      errors: errors.length > 0 ? errors : ['Performance data is invalid.'],
    }
  }

  // --- Resolve notes and steps into playable form ------------------------
  const playableNotes: PlayableNote[] = validNotes.map((note) => ({
    ...note,
    pitch: midiToPitch(note.midi),
  }))
  const playableById = new Map<number, PlayableNote>(
    playableNotes.map((note) => [note.id, note]),
  )

  const resolvedSteps: PlayableStep[] = validSteps.map((step) => ({
    index: step.index,
    time: step.time,
    notes: step.noteIds.map((id) => {
      const note = playableById.get(id)
      if (!note) {
        // Unreachable: every referenced id was validated above.
        throw new Error(`Note ${id} is missing after validation.`)
      }
      return note
    }),
  }))

  return {
    ok: true,
    performance: {
      ...(title !== undefined ? { title } : {}),
      instrument,
      duration,
      notes: playableNotes,
      steps: resolvedSteps,
    },
  }
}
