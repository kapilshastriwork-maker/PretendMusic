import * as Tone from 'tone'
import type { ParsedPerformance } from '../lib/performance'

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Meta', 'Shift'])

function isIgnoredKeyDown(event: KeyboardEvent): boolean {
  return (
    event.repeat ||
    event.ctrlKey ||
    event.altKey ||
    event.metaKey ||
    event.shiftKey ||
    MODIFIER_KEYS.has(event.key)
  )
}

function getKeyIdentity(event: KeyboardEvent): string {
  // Physical key identity keeps keydown and keyup paired even when layouts
  // or synthetic events differ in `key`. Fall back to `key` when `code` is empty.
  return event.code || event.key
}

type StepChangeHandler = (currentStep: number) => void

/**
 * Turns key presses into performance steps.
 *
 * Every fresh keydown plays the next step (all notes in the step start at one
 * timestamp with their own velocities). Keyup releases the pitches that key
 * started, reference-counted so another held key keeps sharing a pitch alive.
 */
export class PianoPlayer {
  private readonly performance: ParsedPerformance
  private readonly sampler: Tone.Sampler
  private readonly onStepChange: StepChangeHandler
  private stepIndex = 0
  private active = false
  /** Key identity -> unique pitches started by that key and not yet released. */
  private readonly heldKeys = new Map<string, string[]>()
  /** Pitch -> number of held keys that own a sounding instance of that pitch. */
  private readonly pitchOwners = new Map<string, number>()

  constructor(
    performance: ParsedPerformance,
    sampler: Tone.Sampler,
    onStepChange: StepChangeHandler,
    initialStep = 0,
  ) {
    this.performance = performance
    this.sampler = sampler
    this.onStepChange = onStepChange
    this.stepIndex = Math.min(Math.max(initialStep, 0), performance.steps.length)
  }

  /** Attach window listeners. Safe to call more than once. */
  start(): void {
    if (this.active) return
    this.active = true
    window.addEventListener('keydown', this.handleKeyDown)
    window.addEventListener('keyup', this.handleKeyUp)
    window.addEventListener('blur', this.handleBlur)
  }

  /** Release everything currently sounding and go back to the first step. */
  restart(): void {
    this.releaseAllHeld()
    this.stepIndex = 0
    this.onStepChange(0)
  }

  /** Detach listeners and release any held notes. */
  dispose(): void {
    if (this.active) {
      window.removeEventListener('keydown', this.handleKeyDown)
      window.removeEventListener('keyup', this.handleKeyUp)
      window.removeEventListener('blur', this.handleBlur)
      this.active = false
    }
    this.releaseAllHeld()
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (isIgnoredKeyDown(event)) return

    const key = getKeyIdentity(event)
    if (this.heldKeys.has(key)) return

    const step = this.performance.steps[this.stepIndex]
    if (!step) return

    event.preventDefault()

    // One timestamp for the whole step so a chord starts together while each
    // note keeps its original velocity.
    const time = Tone.now()
    const pitches: string[] = []
    const seenPitches = new Set<string>()

    for (const note of step.notes) {
      this.sampler.triggerAttack(note.pitch, time, note.velocity)
      if (!seenPitches.has(note.pitch)) {
        seenPitches.add(note.pitch)
        pitches.push(note.pitch)
      }
    }

    this.heldKeys.set(key, pitches)
    for (const pitch of pitches) {
      this.pitchOwners.set(pitch, (this.pitchOwners.get(pitch) ?? 0) + 1)
    }

    this.stepIndex += 1
    this.onStepChange(this.stepIndex)
  }

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    const key = getKeyIdentity(event)
    const pitches = this.heldKeys.get(key)
    if (!pitches) return

    this.heldKeys.delete(key)

    const pitchesToRelease: string[] = []
    for (const pitch of pitches) {
      const remainingOwners = (this.pitchOwners.get(pitch) ?? 1) - 1
      if (remainingOwners <= 0) {
        this.pitchOwners.delete(pitch)
        pitchesToRelease.push(pitch)
      } else {
        this.pitchOwners.set(pitch, remainingOwners)
      }
    }

    if (pitchesToRelease.length > 0) {
      this.sampler.triggerRelease(pitchesToRelease, Tone.now())
    }
  }

  private readonly handleBlur = (): void => {
    this.releaseAllHeld()
  }

  private releaseAllHeld(): void {
    if (this.heldKeys.size === 0 && this.pitchOwners.size === 0) return
    this.heldKeys.clear()
    this.pitchOwners.clear()
    this.sampler.releaseAll(Tone.now())
  }
}
