# Pretend — Phase 1

A Vite + React + TypeScript app that turns key presses into a piano performance. The default sample is an 8-bar arrangement of “Twinkle, Twinkle, Little Star” with left-hand chords, played one step per keydown on a Salamander piano loaded with Tone.js.

You can replace the performance by uploading:

- a MIDI file (`.mid` / `.midi`), parsed in the browser, or
- an audio file (`.mp3` / `.wav` / `.m4a`), transcribed by the FastAPI backend in `../backend/` using Basic Pitch.

## Run

```sh
npm install
npm run dev
```

Open the URL printed by Vite (normally <http://localhost:5173>). The Salamander samples are fetched from Tone.js’s public CDN, so the first load needs internet access.

### Backend URL for audio uploads

Audio uploads POST to `${VITE_API_URL}/transcribe`. Copy `.env.example` to `.env.local` and adjust the URL if needed:

```sh
VITE_API_URL=http://localhost:8000
```

If `VITE_API_URL` is not set, it defaults to `http://localhost:8000`. Restart the Vite dev server after changing `.env.local`. Start the backend as described in `../backend/README.md` (it allows CORS from `http://localhost:5173`).

## How to test

### Playback

1. Open the app and click **Start**. The button shows a loading state while the AudioContext unlocks and the Salamander piano samples load.
2. After loading, you should see the title, **Press any key to play**, `0 / 28`, a progress bar, a **Restart** button, and the upload controls.
3. Press and release keys one at a time. Each fresh keydown plays the next step and advances the step counter and progress bar. Hold a key to sustain its notes; release it to let them fade.
4. While holding one key, press another: both steps should sound. Releasing the first key should not cut off a pitch still held by the second.
5. Auto-repeat (`e.repeat`), Ctrl/Alt/Meta/Shift keydowns, and modified shortcuts should not advance the performance.
6. Play through step `28 / 28`; further keydowns should not advance. Click **Restart** to release any sounding notes and return to `0 / 28`.
7. Before pressing Start, keys should not advance the performance.

### MIDI upload

1. Drag a `.mid` or `.midi` file onto the dropzone, or click the dropzone and choose a file.
2. Before Start, the title changes to the file name and Start will load that performance. With the player active, the title becomes the file name, the step counter resets to `0 / N`, the progress bar resets, and any held notes from the old performance are released.
3. Upload a MIDI file with fewer than 4 notes: an error appears and the current performance stays loaded.

### Audio upload

1. Make sure the backend is running at `VITE_API_URL` (default `http://localhost:8000`).
2. Choose **Piano** or **Guitar** in the **Audio instrument** selector. This value is sent as the `instrument` form field for audio files; MIDI uploads ignore it.
3. Drag an `.mp3`, `.wav`, or `.m4a` file onto the dropzone, or click the dropzone and choose one.
4. While the request runs, the dropzone shows a **Transcribing “file”…** loading state and the instrument selector is disabled.
5. On success, the returned notes are grouped into steps, the title becomes the audio file name, the counter resets to `0 / N`, and the performance can be played with key presses.
6. Error cases show a friendly message while keeping the current performance:
   - backend unreachable or returning `5xx`,
   - file too large or longer than 5 minutes (`413`),
   - unsupported format (`415`),
   - undecodable audio (`400`),
   - fewer than 4 detected notes (for example, `../backend/tests/fixtures/sample.wav` produces only 2 notes).
7. Click **Load sample** at any time to cancel a pending upload, restore “Twinkle, Twinkle, Little Star”, and reset to step 0.

### Chord grouping and console stats

- The **Chord grouping** slider runs from **20–200 ms** (default **70 ms**) and regroups the current performance live without re-uploading. It applies to MIDI, audio, and the Twinkle sample; new loads use the slider’s current value.
- Grouping uses two rules: a note starts a new step when the gap from the previous onset is greater than the slider value **or** when the span from the step’s first onset exceeds 160 ms.
- The current step position is preserved by **onset time**, not by index: after regrouping, the counter is the number of new steps starting at or before the last played step’s onset.
- Audio-transcribed performances are pre-filtered before grouping: notes shorter than 60 ms are dropped, ghost notes (velocity below 0.15 alongside a same-time note above 0.4) are dropped, and same-pitch notes starting within 100 ms of each other are merged. MIDI uploads skip this pre-filter.
- After each load (initial sample, MIDI, audio, Load sample), the console logs the step count and average notes per step, e.g. `[Pretend] Loaded "Twinkle, Twinkle, Little Star": 28 steps, 1.96 average notes per step`.
- To test regrouping live: load a performance with notes close together (for example a MIDI with notes 0, 50, 500, 560, 1000, and 1100 ms), play a couple of steps, then move the slider between 20, 70, and 200 ms. The step count should change while the current position stays anchored to the same onset time, and the next keypress should play from the regrouped step.

### Unit tests

```sh
npm test
```

The Vitest suite covers the two-rule step grouping (jittered chords, 120 ms arpeggios, 10-note 40 ms runs, gap/span parameters, overlapping notes), the audio pre-filter (short notes, ghost notes, same-pitch merging, and confirming MIDI uploads are not pre-filtered), live regrouping and time-based position mapping, MIDI parsing, and the audio transcription client.

## Scripts

```sh
npm run dev      # start the Vite dev server
npm test         # run Vitest unit tests
npm run build    # strict TypeScript check + production build
npm run preview  # preview the production build
npm run lint     # run oxlint
```

## Structure

- `src/data/sample.json` — default 8-bar Twinkle performance following the schema in `../AGENTS.md`.
- `src/lib/performance.ts` — parses and validates Performance JSON, converts MIDI numbers to Tone pitch names, and resolves step note IDs.
- `src/engine/sampler.ts` — exports `loadPiano()`, which loads the Salamander piano `Tone.Sampler`.
- `src/engine/player.ts` — `PianoPlayer`: window keydown/keyup handling, step playback, per-key note release, and restart.
- `src/engine/midiImport.ts` — parses a Standard MIDI File into Performance JSON: merges all non-drum tracks (channel 10 is ignored), assigns `hand = "left"` for MIDI < 60 and `"right"` otherwise, and builds steps.
- `src/engine/steps.ts` — `groupNotes(notes, gapMs = 70, maxSpanMs = 160)`: starts a new step when the previous-onset gap exceeds `gapMs` or the step span exceeds `maxSpanMs`. Also contains the audio-only `preFilterAudioNotes`, `regroupPerformance`, and `mapStepPositionByTime`.
- `src/engine/transcribe.ts` — POSTs audio to `${VITE_API_URL}/transcribe`, validates the returned Performance notes, applies the audio pre-filter, groups the notes into steps, and maps backend failures to friendly errors.
- `src/components/Upload.tsx` — drag-and-drop dropzone and file picker for `.mid`, `.midi`, `.mp3`, `.wav`, and `.m4a`, with the audio instrument selector, loading state, and error message.
- `src/App.tsx` — Start/loading screen, player view, MIDI/audio upload orchestration, Chord grouping slider with time-preserving live regrouping, Load sample, Restart, and load statistics logging.
- `.env.example` — example `VITE_API_URL` setting.
