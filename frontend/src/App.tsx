import { useEffect, useId, useMemo, useRef, useState } from 'react'
import * as Tone from 'tone'
import { Upload } from './components/Upload'
import samplePerformanceJson from './data/sample.json?raw'
import { PianoPlayer } from './engine/player'
import { loadPiano } from './engine/sampler'
import {
  DEFAULT_GAP_MS,
  DEFAULT_MAX_SPAN_MS,
  mapStepPositionByTime,
  regroupPerformance,
} from './engine/steps'
import { MIN_NOTES, transcribeAudio } from './engine/transcribe'
import {
  parsePerformance,
  type Instrument,
  type ParsedPerformance,
} from './lib/performance'
import './App.css'

const MIDI_FILE_NAME = /\.(mid|midi)$/i
const AUDIO_FILE_NAME = /\.(mp3|wav|m4a)$/i
const CHORD_GROUPING_MIN_MS = 20
const CHORD_GROUPING_MAX_MS = 200

type Phase = 'idle' | 'loading' | 'ready' | 'error'

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Please try again.'
}

function logStepStats(performance: ParsedPerformance) {
  const stepCount = performance.steps.length
  const noteCount = performance.steps.reduce((total, step) => total + step.notes.length, 0)
  const averageNotesPerStep = stepCount === 0 ? 0 : noteCount / stepCount
  const title = performance.title?.trim() || 'Untitled performance'
  console.log(
    `[Pretend] Loaded "${title}": ${stepCount} steps, ${averageNotesPerStep.toFixed(2)} average notes per step`,
  )
}

interface LibraryControlsProps {
  onFile: (file: File) => void
  onLoadSample: () => void
  instrument: Instrument
  onInstrumentChange: (instrument: Instrument) => void
  isUploading: boolean
  uploadingFileName: string | null
  error: string | null
  chordGroupingMs: number
  onChordGroupingChange: (gapMs: number) => void
}

function LibraryControls({
  onFile,
  onLoadSample,
  instrument,
  onInstrumentChange,
  isUploading,
  uploadingFileName,
  error,
  chordGroupingMs,
  onChordGroupingChange,
}: LibraryControlsProps) {
  const groupingId = useId()

  return (
    <div className="library">
      <div className="library-header">
        <span className="section-label">MIDI or audio</span>
        <button
          type="button"
          className="secondary-button secondary-button--small"
          onClick={(event) => {
            event.currentTarget.blur()
            onLoadSample()
          }}
        >
          Load sample
        </button>
      </div>

      <div className="grouping-control">
        <div className="grouping-header">
          <label htmlFor={groupingId} className="section-label">
            Chord grouping
          </label>
          <span className="grouping-value">{chordGroupingMs} ms</span>
        </div>
        <input
          id={groupingId}
          className="grouping-slider"
          type="range"
          min={CHORD_GROUPING_MIN_MS}
          max={CHORD_GROUPING_MAX_MS}
          step={1}
          value={chordGroupingMs}
          aria-valuetext={`${chordGroupingMs} milliseconds`}
          onChange={(event) => onChordGroupingChange(Number(event.target.value))}
          onKeyDown={(event) => event.stopPropagation()}
        />
      </div>

      <Upload
        onFile={onFile}
        instrument={instrument}
        onInstrumentChange={onInstrumentChange}
        isLoading={isUploading}
        loadingFileName={uploadingFileName}
        error={error}
      />
    </div>
  )
}

function PianoApp({ samplePerformance }: { samplePerformance: ParsedPerformance }) {
  const [performance, setPerformance] = useState(samplePerformance)
  const [phase, setPhase] = useState<Phase>('idle')
  const [startError, setStartError] = useState<string | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [instrument, setInstrument] = useState<Instrument>('piano')
  const [isUploading, setIsUploading] = useState(false)
  const [uploadingFileName, setUploadingFileName] = useState<string | null>(null)
  const [chordGroupingMs, setChordGroupingMs] = useState(DEFAULT_GAP_MS)
  const [currentStep, setCurrentStep] = useState(0)

  const phaseRef = useRef<Phase>('idle')
  const performanceRef = useRef(samplePerformance)
  const playerRef = useRef<PianoPlayer | null>(null)
  const samplerRef = useRef<Tone.Sampler | null>(null)
  const activeRef = useRef(true)
  const uploadRequestRef = useRef(0)
  const uploadAbortRef = useRef<AbortController | null>(null)
  const currentStepRef = useRef(0)
  const chordGroupingMsRef = useRef(DEFAULT_GAP_MS)
  const initialStatsLoggedRef = useRef(false)

  useEffect(() => {
    activeRef.current = true
    return () => {
      activeRef.current = false
      uploadAbortRef.current?.abort()
      uploadAbortRef.current = null
      playerRef.current?.dispose()
      playerRef.current = null
      samplerRef.current?.dispose()
      samplerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (initialStatsLoggedRef.current) return
    initialStatsLoggedRef.current = true
    logStepStats(samplePerformance)
  }, [samplePerformance])

  const updatePhase = (nextPhase: Phase) => {
    phaseRef.current = nextPhase
    setPhase(nextPhase)
  }

  const attachPlayer = (
    nextPerformance: ParsedPerformance,
    sampler: Tone.Sampler,
    initialStep = 0,
  ) => {
    playerRef.current?.dispose()
    const player = new PianoPlayer(
      nextPerformance,
      sampler,
      (step) => {
        if (activeRef.current) {
          currentStepRef.current = step
          setCurrentStep(step)
        }
      },
      initialStep,
    )
    playerRef.current = player
    player.start()
  }

  const selectPerformance = (nextPerformance: ParsedPerformance) => {
    const grouped = regroupPerformance(
      nextPerformance,
      chordGroupingMsRef.current,
      DEFAULT_MAX_SPAN_MS,
    )
    logStepStats(grouped)
    performanceRef.current = grouped
    setPerformance(grouped)
    currentStepRef.current = 0
    setCurrentStep(0)

    const sampler = samplerRef.current
    if (phaseRef.current === 'ready' && sampler) {
      // Replace the active player immediately, releasing notes from the old
      // performance and starting the new one at step 0.
      attachPlayer(grouped, sampler)
    }
  }

  const handleStart = async () => {
    if (phaseRef.current === 'loading' || phaseRef.current === 'ready') return

    setStartError(null)
    updatePhase('loading')

    let sampler: Tone.Sampler | null = null

    try {
      // Unlock the AudioContext inside the click gesture before loading samples.
      await Tone.start()
      sampler = await loadPiano()

      if (!activeRef.current) {
        sampler.dispose()
        return
      }

      samplerRef.current = sampler
      currentStepRef.current = 0
      setCurrentStep(0)
      attachPlayer(performanceRef.current, sampler)
      updatePhase('ready')
    } catch (startFailure) {
      playerRef.current?.dispose()
      playerRef.current = null
      samplerRef.current?.dispose()
      samplerRef.current = null

      if (!activeRef.current) return
      setStartError(`Could not start the piano. ${errorMessage(startFailure)}`)
      updatePhase('error')
    }
  }

  const handleRestart = () => {
    playerRef.current?.restart()
  }

  const handleChordGroupingChange = (nextGapMs: number) => {
    setChordGroupingMs(nextGapMs)
    chordGroupingMsRef.current = nextGapMs

    const current = performanceRef.current
    const playedSteps = currentStepRef.current
    const regrouped = regroupPerformance(current, nextGapMs, DEFAULT_MAX_SPAN_MS)
    // Keep the playback position by onset time rather than step index.
    const nextStep = mapStepPositionByTime(current.steps, regrouped.steps, playedSteps)

    performanceRef.current = regrouped
    setPerformance(regrouped)
    currentStepRef.current = nextStep
    setCurrentStep(nextStep)

    const sampler = samplerRef.current
    if (phaseRef.current === 'ready' && sampler) {
      attachPlayer(regrouped, sampler, nextStep)
    }
  }

  const handleMidiFile = async (file: File, requestId: number) => {
    try {
      const buffer = await file.arrayBuffer()
      if (requestId !== uploadRequestRef.current) return

      // Load the MIDI parser only when a MIDI file is actually uploaded.
      const { parseMidiFile } = await import('./engine/midiImport')
      if (requestId !== uploadRequestRef.current) return

      const imported = parseMidiFile(buffer, file.name)
      if (imported.notes.length < MIN_NOTES) {
        const noteCount = imported.notes.length
        setUploadError(
          `"${file.name}" has only ${noteCount} ${noteCount === 1 ? 'note' : 'notes'}. A MIDI file needs at least ${MIN_NOTES} notes.`,
        )
        return
      }

      const parsed = parsePerformance(JSON.stringify(imported))
      if (!parsed.ok) {
        setUploadError(
          `"${file.name}" could not be imported: ${parsed.errors[0] ?? 'invalid performance data.'}`,
        )
        return
      }

      selectPerformance(parsed.performance)
    } catch (importError) {
      if (requestId !== uploadRequestRef.current) return
      setUploadError(`Could not read "${file.name}" as a MIDI file. ${errorMessage(importError)}`)
    }
  }

  const handleFile = async (file: File) => {
    const requestId = ++uploadRequestRef.current
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
    setUploadError(null)
    setIsUploading(false)
    setUploadingFileName(null)

    if (MIDI_FILE_NAME.test(file.name)) {
      await handleMidiFile(file, requestId)
      return
    }

    if (!AUDIO_FILE_NAME.test(file.name)) {
      setUploadError(
        `"${file.name}" is not a supported file. Choose a .mid, .midi, .mp3, .wav, or .m4a file.`,
      )
      return
    }

    const controller = new AbortController()
    uploadAbortRef.current = controller
    setIsUploading(true)
    setUploadingFileName(file.name)

    try {
      const nextPerformance = await transcribeAudio(file, instrument, controller.signal)
      if (!activeRef.current || requestId !== uploadRequestRef.current) return
      selectPerformance(nextPerformance)
    } catch (uploadFailure) {
      if (!activeRef.current || requestId !== uploadRequestRef.current || controller.signal.aborted) {
        return
      }
      setUploadError(
        uploadFailure instanceof Error && uploadFailure.message
          ? uploadFailure.message
          : 'Could not transcribe that audio file. Please try again.',
      )
    } finally {
      if (requestId === uploadRequestRef.current) {
        uploadAbortRef.current = null
        if (activeRef.current) {
          setIsUploading(false)
          setUploadingFileName(null)
        }
      }
    }
  }

  const handleLoadSample = () => {
    uploadRequestRef.current += 1
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
    setIsUploading(false)
    setUploadingFileName(null)
    setUploadError(null)
    selectPerformance(samplePerformance)
  }

  const title = performance.title?.trim() || 'Untitled performance'
  const totalSteps = performance.steps.length
  const progressPercent = totalSteps === 0 ? 0 : (currentStep / totalSteps) * 100
  const isComplete = totalSteps > 0 && currentStep >= totalSteps
  const libraryControls = (
    <LibraryControls
      onFile={(file) => {
        void handleFile(file)
      }}
      onLoadSample={handleLoadSample}
      instrument={instrument}
      onInstrumentChange={setInstrument}
      isUploading={isUploading}
      uploadingFileName={uploadingFileName}
      error={uploadError}
      chordGroupingMs={chordGroupingMs}
      onChordGroupingChange={handleChordGroupingChange}
    />
  )

  if (phase !== 'ready') {
    const isLoading = phase === 'loading'

    return (
      <main className="app-shell">
        <section className="panel" aria-labelledby="start-title">
          <p className="eyebrow">Pretend · Phase 1</p>
          <h1 id="start-title">{title}</h1>
          <p className="start-copy">
            Unlock audio and load the Salamander piano, then play the melody one keypress at a
            time.
          </p>
          <button
            type="button"
            className="primary-button"
            disabled={isLoading}
            onClick={(event) => {
              event.currentTarget.blur()
              void handleStart()
            }}
          >
            {isLoading ? 'Loading piano…' : phase === 'error' ? 'Try again' : 'Start'}
          </button>
          {isLoading && (
            <p className="loading-status" role="status">
              Loading Salamander piano samples…
            </p>
          )}
          {startError && (
            <p className="error-message" role="alert">
              {startError}
            </p>
          )}
          {libraryControls}
        </section>
      </main>
    )
  }

  return (
    <main className="app-shell">
      <section className="panel" aria-labelledby="performance-title">
        <p className="eyebrow">Pretend · Phase 1</p>
        <h1 id="performance-title">{title}</h1>
        <p className="prompt">Press any key to play</p>

        <div className="step-row">
          <span className="step-label">Current step</span>
          <span className="step-count" aria-live="polite" aria-atomic="true">
            {currentStep} / {totalSteps}
          </span>
        </div>

        <div
          className="progress-track"
          role="progressbar"
          aria-label="Performance progress"
          aria-valuemin={0}
          aria-valuemax={Math.max(totalSteps, 1)}
          aria-valuenow={currentStep}
          aria-valuetext={`${currentStep} of ${totalSteps} steps played`}
        >
          <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
        </div>

        <div className="player-footer">
          <span className="status-text" role="status">
            {isComplete
              ? 'Complete — press Restart to play again.'
              : 'Hold a key to sustain; release to let its notes fade.'}
          </span>
          <button
            type="button"
            className="secondary-button"
            onClick={(event) => {
              event.currentTarget.blur()
              handleRestart()
            }}
          >
            Restart
          </button>
        </div>

        {libraryControls}
      </section>
    </main>
  )
}

function ErrorPanel({ title, messages }: { title: string; messages: string[] }) {
  return (
    <main className="app-shell">
      <section className="panel" role="alert">
        <p className="eyebrow">Pretend · Phase 1</p>
        <h1>{title}</h1>
        <ul className="error-list">
          {messages.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      </section>
    </main>
  )
}

function App() {
  const result = useMemo(() => parsePerformance(samplePerformanceJson), [])

  if (!result.ok) {
    return <ErrorPanel title="This performance could not be loaded" messages={result.errors} />
  }

  if (result.performance.instrument !== 'piano') {
    return (
      <ErrorPanel
        title="Unsupported instrument"
        messages={[
          `This player uses the Salamander piano sampler, so it only supports "piano" performances. Received "${result.performance.instrument}".`,
        ]}
      />
    )
  }

  return <PianoApp samplePerformance={result.performance} />
}

export default App
