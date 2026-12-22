# AGENTS.md

## Project

`frontend/` contains a Vite + React + TypeScript app that turns a JSON piano performance into a key-driven instrument. Each keydown advances the performance by one step; each keyup releases the notes started by that key. Audio is provided by Tone.js using the Salamander piano sampler.

`backend/` contains a FastAPI service that transcribes uploaded audio into cleaned Performance JSON notes using ffmpeg and Basic Pitch.

## Performance JSON schema

```json
{
  "title": "string (optional)",
  "instrument": "piano" | "guitar",
  "duration": "number (seconds)",
  "notes": [
    {
      "id": "number",
      "time": "number (sec)",
      "duration": "number (sec)",
      "midi": "number (21-108 piano, 40-88 guitar)",
      "velocity": "number (0-1)",
      "hand": "left" | "right"
    }
  ],
  "steps": [
    {
      "index": "number",
      "time": "number",
      "noteIds": ["number"]
    }
  ]
}
```

Field rules:

- `title` is optional and must be a string when present.
- `instrument` is `"piano"` or `"guitar"`.
- `duration` is the performance length in seconds.
- Each note has a unique `id`, an onset `time` in seconds, a positive `duration` in seconds, a `midi` pitch within `21-108` for piano or `40-88` for guitar, a `velocity` within `0-1`, and a `hand` of `"left"` or `"right"`.
- Each step has a unique `index`, a `time` in seconds, and a non-empty `noteIds` array referencing notes by `id`.

## Playback rules

- Each step plays on one keydown (ignore `e.repeat` and modifier keys). A step is one note or a chord, and all its notes play together.
- On keyup, release the notes that key started.
- Use TypeScript strict mode.
- Hardcode a short sample performance (e.g., a simple 8-bar melody) in `frontend/src/data/sample.json`.

## Backend transcription API contract

`POST /transcribe` accepts `multipart/form-data` with:

- `file`: an `.mp3`, `.wav`, or `.m4a` audio file.
- `instrument`: `"piano"` or `"guitar"`.

A successful `200 OK` response returns Performance JSON with notes only (the frontend builds the steps):

```json
{
  "instrument": "piano",
  "duration": "number (decoded audio seconds)",
  "notes": [
    {
      "id": "number (1-based, sequential)",
      "time": "number (seconds)",
      "duration": "number (seconds)",
      "midi": "number (21-108 piano, 40-88 guitar)",
      "velocity": "number (0-1)",
      "hand": "left" | "right"
    }
  ]
}
```

Rules:

- The backend converts the upload to WAV with ffmpeg, runs `basic_pitch.inference.predict`, and cleans the detections before returning them.
- Cleanup (`backend/app/cleanup.py`): drop notes under 80 ms, merge overlapping notes of the same pitch, cap each chord at 6 notes (keeping the loudest), filter to the instrument's MIDI range, and set `hand = "left"` for MIDI `< 60`, otherwise `"right"`.
- `notes` are sorted by `(time, midi, duration)` and IDs start at 1.
- Uploads are limited to 20 MB and 5 minutes of decoded audio; violations return `413`.
- Unsupported formats return `415`; empty or undecodable uploads return `400`; validation failures return `422`; ffmpeg/Basic Pitch failures return `500`.
- Temporary input and WAV files must be cleaned up on every request, including failures.
- CORS must allow `http://localhost:5173`.

## Commands

Frontend, from `frontend/`:

```sh
npm install
npm run dev
npm run build
npm run lint
```

Backend, from `backend/` (use Python 3.11):

```sh
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8000
pytest
```
{
  "version": 2,
  "instrument": "piano",
  "bpm": 104,
  "beatsPerBar": 4,
  "beats": [0.52, 1.10, 1.67],
  "notes": [
    { "id": 0, "beat": 3.0833, "durBeats": 0.5, "midi": 64, "velocity": 0.7, "hand": "right" }
  ]
}