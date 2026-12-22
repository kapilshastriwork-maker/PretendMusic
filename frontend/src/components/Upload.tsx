import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react'
import type { Instrument } from '../lib/performance'

interface UploadProps {
  onFile: (file: File) => void
  instrument: Instrument
  onInstrumentChange: (instrument: Instrument) => void
  isLoading: boolean
  loadingFileName: string | null
  error: string | null
}

const INSTRUMENT_OPTIONS: ReadonlyArray<{ value: Instrument; label: string }> = [
  { value: 'piano', label: 'Piano' },
  { value: 'guitar', label: 'Guitar' },
]

/**
 * Upload dropzone for MIDI and audio files with a hidden file picker, an
 * instrument selector for audio transcription, a loading state, and an error
 * message. Parsing and transcription are handled by the parent via `onFile`.
 */
export function Upload({
  onFile,
  instrument,
  onInstrumentChange,
  isLoading,
  loadingFileName,
  error,
}: UploadProps) {
  const [isDragging, setIsDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const instrumentLabelId = useId()
  const radioGroupName = useId()

  const submitFile = (file: File | undefined) => {
    if (file) onFile(file)
  }

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    submitFile(event.target.files?.[0])
    // Reset so choosing the same file again still fires a change event.
    event.target.value = ''
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!isDragging) setIsDragging(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragging(false)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(false)
    submitFile(event.dataTransfer.files[0])
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      // Keep Space/Enter from also playing a step via the window key listener.
      event.stopPropagation()
      inputRef.current?.click()
    }
  }

  const dropzoneClassName = [
    'upload-dropzone',
    isDragging ? 'upload-dropzone--active' : '',
    isLoading ? 'upload-dropzone--loading' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="upload">
      <div
        className="instrument-picker"
        role="radiogroup"
        aria-labelledby={instrumentLabelId}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <span id={instrumentLabelId} className="instrument-label">
          Audio instrument
        </span>
        <div className="instrument-options">
          {INSTRUMENT_OPTIONS.map((option) => (
            <label key={option.value} className="instrument-option">
              <input
                type="radio"
                name={radioGroupName}
                value={option.value}
                checked={instrument === option.value}
                disabled={isLoading}
                onChange={() => onInstrumentChange(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </div>

      <div
        className={dropzoneClassName}
        role="button"
        tabIndex={0}
        aria-label="Upload a MIDI or audio file"
        aria-busy={isLoading}
        onClick={() => inputRef.current?.click()}
        onKeyDown={handleKeyDown}
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={inputRef}
          className="upload-input"
          type="file"
          accept=".mid,.midi,.mp3,.wav,.m4a"
          tabIndex={-1}
          onClick={(event) => event.stopPropagation()}
          onChange={handleInputChange}
        />

        {isLoading ? (
          <div className="upload-loading" role="status">
            <span className="upload-spinner" aria-hidden="true" />
            <span className="upload-title">
              Transcribing {loadingFileName ? `"${loadingFileName}"` : 'audio'}…
            </span>
            <span className="upload-hint">This can take a few moments.</span>
          </div>
        ) : (
          <>
            <span className="upload-title">Drop a MIDI or audio file here</span>
            <span className="upload-hint">or click to choose .mid, .midi, .mp3, .wav, or .m4a</span>
          </>
        )}
      </div>

      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
