import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PerformanceNote } from '../lib/performance'
import { transcribeAudio } from './transcribe'

const audioFile = new File([new Uint8Array([1, 2, 3, 4])], 'melody.wav', { type: 'audio/wav' })

const fourNotes: PerformanceNote[] = [
  { id: 1, time: 0, duration: 0.5, midi: 48, velocity: 0.5, hand: 'left' },
  { id: 2, time: 0, duration: 0.5, midi: 60, velocity: 0.8, hand: 'right' },
  { id: 3, time: 0, duration: 0.5, midi: 64, velocity: 0.7, hand: 'right' },
  { id: 4, time: 0.5, duration: 0.5, midi: 67, velocity: 0.9, hand: 'right' },
]

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function stubFetch() {
  const fetchMock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('transcribeAudio', () => {
  it('POSTs the audio file and instrument to VITE_API_URL and builds steps', async () => {
    vi.stubEnv('VITE_API_URL', 'http://api.test:9000/')
    const fetchMock = stubFetch()
    fetchMock.mockResolvedValue(
      jsonResponse({ instrument: 'guitar', duration: 1.2, notes: fourNotes }),
    )

    const performance = await transcribeAudio(audioFile, 'guitar')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://api.test:9000/transcribe')
    expect(init?.method).toBe('POST')
    expect(init?.body).toBeInstanceOf(FormData)

    const form = init?.body as FormData
    expect(form.get('instrument')).toBe('guitar')
    const sentFile = form.get('file')
    expect(sentFile).toBeInstanceOf(File)
    expect((sentFile as File).name).toBe('melody.wav')

    expect(performance.title).toBe('melody.wav')
    expect(performance.instrument).toBe('guitar')
    expect(performance.duration).toBe(1.2)
    expect(performance.steps).toHaveLength(2)
    expect(performance.steps[0]?.notes.map((note) => note.pitch)).toEqual(['C3', 'C4', 'E4'])
    expect(performance.steps[1]?.notes.map((note) => note.pitch)).toEqual(['G4'])
  })

  it('defaults the backend URL to http://localhost:8000 when VITE_API_URL is unset', async () => {
    vi.stubEnv('VITE_API_URL', '')
    const fetchMock = stubFetch()
    fetchMock.mockResolvedValue(
      jsonResponse({ instrument: 'piano', duration: 1.2, notes: fourNotes }),
    )

    await transcribeAudio(audioFile, 'piano')

    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://localhost:8000/transcribe')
  })

  it('rejects responses with fewer than 4 notes using a friendly message', async () => {
    stubFetch().mockResolvedValue(
      jsonResponse({ instrument: 'piano', duration: 1, notes: fourNotes.slice(0, 3) }),
    )

    await expect(transcribeAudio(audioFile, 'piano')).rejects.toThrow(
      /only detected 3 notes.*at least 4 notes/i,
    )
  })

  it('applies the audio pre-filter before grouping transcribed notes', async () => {
    stubFetch().mockResolvedValue(
      jsonResponse({
        instrument: 'piano',
        duration: 1.2,
        notes: [
          { id: 1, time: 0, duration: 0.5, midi: 48, velocity: 0.1, hand: 'left' }, // ghost
          { id: 2, time: 0, duration: 0.4, midi: 60, velocity: 0.8, hand: 'right' },
          { id: 3, time: 0.035, duration: 0.5, midi: 64, velocity: 0.7, hand: 'right' },
          { id: 4, time: 0.06, duration: 0.5, midi: 67, velocity: 0.75, hand: 'right' },
          { id: 5, time: 0.5, duration: 0.03, midi: 72, velocity: 0.9, hand: 'right' }, // short
          { id: 6, time: 0.08, duration: 0.4, midi: 60, velocity: 0.85, hand: 'right' }, // merges into 2
          { id: 7, time: 0.5, duration: 0.5, midi: 69, velocity: 0.7, hand: 'right' },
          { id: 8, time: 0.55, duration: 0.5, midi: 72, velocity: 0.8, hand: 'right' },
        ],
      }),
    )

    const performance = await transcribeAudio(audioFile, 'piano')

    expect(performance.notes.map((note) => note.id)).toEqual([2, 3, 4, 7, 8])
    expect(performance.notes[0]?.duration).toBeCloseTo(0.48, 10)
    expect(performance.notes[0]?.velocity).toBe(0.85)
    expect(performance.steps).toHaveLength(2)
    expect(performance.steps[0]?.notes.map((note) => note.pitch)).toEqual(['C4', 'E4', 'G4'])
    expect(performance.steps[1]?.notes.map((note) => note.pitch)).toEqual(['A4', 'C5'])
  })

  it('counts notes after pre-filtering for the too-few-notes check', async () => {
    stubFetch().mockResolvedValue(
      jsonResponse({
        instrument: 'piano',
        duration: 1,
        notes: [
          { id: 1, time: 0, duration: 0.5, midi: 48, velocity: 0.1, hand: 'left' }, // ghost
          { id: 2, time: 0, duration: 0.5, midi: 60, velocity: 0.8, hand: 'right' },
          { id: 3, time: 0.5, duration: 0.03, midi: 64, velocity: 0.7, hand: 'right' }, // short
          { id: 4, time: 0.6, duration: 0.5, midi: 67, velocity: 0.75, hand: 'right' },
          { id: 5, time: 1.2, duration: 0.5, midi: 72, velocity: 0.9, hand: 'right' },
        ],
      }),
    )

    await expect(transcribeAudio(audioFile, 'piano')).rejects.toThrow(
      /only detected 3 notes.*at least 4 notes/i,
    )
  })

  it.each([
    [400, /couldn't read that audio file/i],
    [404, /VITE_API_URL/i],
    [413, /too large.*20 MB and 5 minutes/i],
    [415, /format isn't supported/i],
    [422, /request was invalid/i],
    [500, /ran into a problem/i],
    [503, /ran into a problem/i],
  ])('maps HTTP %s to a friendly error', async (status, message) => {
    stubFetch().mockResolvedValue(jsonResponse({ detail: 'backend detail' }, status))

    await expect(transcribeAudio(audioFile, 'piano')).rejects.toThrow(message)
  })

  it('shows a friendly error when the backend cannot be reached', async () => {
    stubFetch().mockRejectedValue(new TypeError('Failed to fetch'))

    await expect(transcribeAudio(audioFile, 'piano')).rejects.toThrow(
      /could not reach the transcription service/i,
    )
  })

  it('rejects malformed backend responses with a friendly error', async () => {
    stubFetch().mockResolvedValue(
      jsonResponse({
        instrument: 'piano',
        duration: 1,
        notes: [{ id: 1, time: 0, duration: 0.5, midi: 60, velocity: 0.8 }],
      }),
    )

    await expect(transcribeAudio(audioFile, 'piano')).rejects.toThrow(/unexpected response/i)
  })

  it('rejects non-JSON backend responses with a friendly error', async () => {
    stubFetch().mockResolvedValue(new Response('<html>bad gateway</html>', { status: 200 }))

    await expect(transcribeAudio(audioFile, 'piano')).rejects.toThrow(/unexpected response/i)
  })
})
