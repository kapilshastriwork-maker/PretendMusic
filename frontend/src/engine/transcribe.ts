import {
  parsePerformance,
  type Instrument,
  type ParsedPerformance,
  type Performance,
  type PerformanceNote,
} from '../lib/performance'
import { groupNotes, preFilterAudioNotes } from './steps'

const DEFAULT_API_URL = 'http://localhost:8000'
const UNEXPECTED_RESPONSE = 'The transcription service returned an unexpected response.'

/** Minimum number of notes a performance needs before it can be loaded. */
export const MIN_NOTES = 4

class AudioTranscriptionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AudioTranscriptionError'
  }
}

interface TranscriptionPayload {
  instrument: Instrument
  duration: number
  notes: PerformanceNote[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_URL
  const base = typeof configured === 'string' && configured.trim() ? configured.trim() : DEFAULT_API_URL
  return base.replace(/\/+$/, '')
}

function parsePayload(payload: unknown): TranscriptionPayload {
  if (!isRecord(payload)) {
    throw new AudioTranscriptionError(UNEXPECTED_RESPONSE)
  }

  const { instrument, duration, notes: rawNotes } = payload
  if (instrument !== 'piano' && instrument !== 'guitar') {
    throw new AudioTranscriptionError(UNEXPECTED_RESPONSE)
  }
  if (!isFiniteNumber(duration) || duration < 0 || !Array.isArray(rawNotes)) {
    throw new AudioTranscriptionError(UNEXPECTED_RESPONSE)
  }

  const notes: PerformanceNote[] = rawNotes.map((entry: unknown) => {
    if (!isRecord(entry)) {
      throw new AudioTranscriptionError(UNEXPECTED_RESPONSE)
    }

    const { id, time, duration: noteDuration, midi, velocity, hand } = entry
    if (
      !isFiniteNumber(id) ||
      !Number.isInteger(id) ||
      id < 1 ||
      !isFiniteNumber(time) ||
      time < 0 ||
      !isFiniteNumber(noteDuration) ||
      noteDuration <= 0 ||
      !isFiniteNumber(midi) ||
      !Number.isInteger(midi) ||
      !isFiniteNumber(velocity) ||
      velocity < 0 ||
      velocity > 1 ||
      (hand !== 'left' && hand !== 'right')
    ) {
      throw new AudioTranscriptionError(UNEXPECTED_RESPONSE)
    }

    return {
      id,
      time,
      duration: noteDuration,
      midi,
      velocity,
      hand,
    }
  })

  return { instrument, duration, notes }
}

function friendlyHttpError(status: number): AudioTranscriptionError {
  switch (status) {
    case 400:
      return new AudioTranscriptionError(
        "We couldn't read that audio file. Try another MP3, WAV, or M4A file.",
      )
    case 404:
      return new AudioTranscriptionError(
        'The transcription service was not found. Check that VITE_API_URL points to the backend.',
      )
    case 413:
      return new AudioTranscriptionError(
        'That audio file is too large. The limit is 20 MB and 5 minutes.',
      )
    case 415:
      return new AudioTranscriptionError(
        "That audio format isn't supported. Choose an MP3, WAV, or M4A file.",
      )
    case 422:
      return new AudioTranscriptionError(
        'The transcription request was invalid. Check the instrument and try again.',
      )
    default:
      if (status >= 500) {
        return new AudioTranscriptionError(
          'The transcription service ran into a problem. Please try again in a moment.',
        )
      }
      return new AudioTranscriptionError(
        'The transcription service returned an error. Please try again.',
      )
  }
}

/**
 * Send an audio file to POST {VITE_API_URL}/transcribe, validate the returned
 * Performance notes, apply the audio-only pre-filter (short notes, ghost
 * notes, same-pitch starts within 100 ms), group the remaining notes into
 * steps, and return a performance ready for the player.
 */
export async function transcribeAudio(
  file: File,
  instrument: Instrument,
  signal?: AbortSignal,
): Promise<ParsedPerformance> {
  const formData = new FormData()
  formData.append('file', file, file.name)
  formData.append('instrument', instrument)

  let response: Response
  try {
    response = await fetch(`${getApiBaseUrl()}/transcribe`, {
      method: 'POST',
      body: formData,
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new AudioTranscriptionError(
      'Could not reach the transcription service. Make sure the backend is running and try again.',
    )
  }

  if (!response.ok) {
    throw friendlyHttpError(response.status)
  }

  let payload: unknown
  try {
    payload = await response.json()
  } catch (error) {
    if (signal?.aborted) throw error
    throw new AudioTranscriptionError(UNEXPECTED_RESPONSE)
  }

  const parsed = parsePayload(payload)
  const notes = preFilterAudioNotes(parsed.notes)
  if (notes.length < MIN_NOTES) {
    const count = notes.length
    throw new AudioTranscriptionError(
      `We only detected ${count} ${count === 1 ? 'note' : 'notes'} in "${file.name}". Try a clearer or longer recording with at least ${MIN_NOTES} notes.`,
    )
  }

  const performance: Performance = {
    title: file.name,
    instrument: parsed.instrument,
    duration: parsed.duration,
    notes,
    steps: groupNotes(notes),
  }

  const result = parsePerformance(JSON.stringify(performance))
  if (!result.ok) {
    throw new AudioTranscriptionError(
      'The transcription service returned notes that could not be loaded into the player.',
    )
  }

  return result.performance
}
