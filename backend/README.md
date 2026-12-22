# Pretend Transcription Backend

FastAPI service that accepts an `.mp3`, `.wav`, or `.m4a` upload and an instrument (`piano`/`guitar`), converts the audio to WAV with `ffmpeg`, runs [Basic Pitch](https://github.com/spotify/basic-pitch) (`basic_pitch.inference.predict`), cleans the detected notes, and returns Performance JSON with notes only. The frontend builds the steps.

## Requirements

- **Python 3.11** (Basic Pitch 0.4.0 depends on TensorFlow 2.14/2.15, which does not support newer Python versions).
- **ffmpeg** — either on `PATH`, set via `FFMPEG_BINARY`, or supplied automatically by the `imageio-ffmpeg` Python dependency.
- Internet access on the first install to download Python packages.

The requirements files pin `numpy<2` and `setuptools<81` because Basic Pitch's TensorFlow 2.14/2.15 and `resampy` dependencies need them.

## Setup and run

From `backend/`:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8000
```

On macOS/Linux, activate with `source .venv/bin/activate`.

The API listens on <http://127.0.0.1:8000> by default; interactive docs are at <http://127.0.0.1:8000/docs>.

## API contract

### `POST /transcribe`

`multipart/form-data` fields:

| Field | Type | Description |
| --- | --- | --- |
| `file` | file | Audio file with an `.mp3`, `.wav`, or `.m4a` extension. |
| `instrument` | string | `"piano"` or `"guitar"`. |

Successful response (`200 OK`):

```json
{
  "instrument": "piano",
  "duration": 1.2,
  "notes": [
    {
      "id": 1,
      "time": 0.011609977324263039,
      "duration": 1.161,
      "midi": 60,
      "velocity": 0.7132717370986938,
      "hand": "right"
    }
  ]
}
```

- `duration` is the decoded audio duration in seconds.
- `notes` are cleaned Basic Pitch detections sorted by `(time, midi, duration)` with sequential 1-based `id` values.
- `time` and `duration` are seconds; `midi` is the MIDI note number (middle C = 60); `velocity` is the Basic Pitch amplitude in `0–1`.
- `hand` is `"left"` for MIDI `< 60`, otherwise `"right"`.
- No `steps` (or `title`) field is returned; the frontend groups notes into steps.

Example:

```sh
curl -X POST http://127.0.0.1:8000/transcribe \
  -F "file=@tests/fixtures/sample.wav;type=audio/wav" \
  -F "instrument=piano"
```

### Errors

| Status | When |
| --- | --- |
| `400` | The upload is empty, cannot be decoded as audio, or ffmpeg times out. |
| `413` | The upload exceeds the 20 MB file limit or the 5 minute duration limit. |
| `415` | The upload is not an `.mp3`, `.wav`, or `.m4a` file. |
| `422` | `instrument` is missing/invalid, `file` is missing, or the request is malformed. |
| `500` | ffmpeg or Basic Pitch is unavailable, or transcription fails. |

### Other endpoints

- `GET /health` returns `{"status": "ok"}`.

## Note cleanup

`app/cleanup.py` runs the following pipeline on raw Basic Pitch detections:

1. **Drop short notes** — notes shorter than 80 ms are removed (exactly 80 ms is kept).
2. **Merge same-pitch overlaps** — overlapping notes of the same MIDI pitch become one note spanning the earliest onset to the latest offset, keeping the highest velocity. Touching notes and different pitches stay separate.
3. **Filter instrument range** — piano keeps MIDI `21–108`; guitar keeps `40–88`. This happens before the chord cap so out-of-range detections cannot consume chord slots.
4. **Cap chords at 6 notes** — notes whose onsets fall within 50 ms of the chord's first onset are one chord (matching the frontend step rule); only the six loudest notes are kept (ties keep lower MIDI notes).
5. **Split hands at MIDI 60** — MIDI `< 60` is `"left"`; MIDI `>= 60` is `"right"`.

## Limits and configuration

Defaults can be overridden with environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `MAX_UPLOAD_BYTES` | `20971520` (20 MB) | Maximum accepted upload size. Enforced while streaming the upload to disk. |
| `MAX_AUDIO_DURATION_SECONDS` | `300` (5 minutes) | Maximum decoded audio duration. |
| `FFMPEG_TIMEOUT_SECONDS` | `60` | Timeout for a single ffmpeg conversion. |
| `FFMPEG_BINARY` | unset | Explicit path to an ffmpeg executable. If unset, `ffmpeg` on `PATH` is used, then the `imageio-ffmpeg` bundled binary. |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated allowed browser origins. |

## Processing and cleanup

For each request the service:

1. Validates the `.mp3`, `.wav`, or `.m4a` extension.
2. Streams the upload into a fresh `TemporaryDirectory`, stopping with `413` if it exceeds 20 MB.
3. Runs ffmpeg to convert the file to mono, 22.05 kHz, 16-bit PCM WAV. The conversion is capped at `MAX_AUDIO_DURATION_SECONDS + 1` seconds so oversized audio is rejected quickly; the resulting WAV duration is then checked against the 5 minute limit.
4. Runs `basic_pitch.inference.predict` on the WAV in a worker thread and maps each `(start, end, pitch, amplitude, pitch_bend)` event to a raw note.
5. Runs `cleanup_notes`, assigns sequential IDs, and returns the Performance JSON notes.
6. Removes the temporary input and WAV files, whether the request succeeds or fails.

## Tests

```sh
pytest
```

The suite covers:

- `tests/test_cleanup.py` — every cleanup stage and the full pipeline: short-note dropping, same-pitch overlap merging, chord capping, instrument ranges, hand splitting, and ordering.
- A real end-to-end transcription of `tests/fixtures/sample.wav` (a short C4 piano sample) through ffmpeg and Basic Pitch.
- Contract checks with a stubbed predictor, format/size/duration/empty/undecodable validation, temporary-file cleanup, and CORS for `http://localhost:5173`.

The first real Basic Pitch test can take 15–60 seconds while TensorFlow loads the model.
