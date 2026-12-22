from __future__ import annotations

import logging
import shutil
import subprocess
import wave
from pathlib import Path

from fastapi import UploadFile

from .cleanup import RawNote
from .config import Settings

logger = logging.getLogger(__name__)

TARGET_SAMPLE_RATE = 22050
UPLOAD_CHUNK_SIZE = 1024 * 1024
# Convert at most limit + 1s so oversized files are rejected quickly without
# decoding their full length. Anything over the real limit is detected from
# the resulting WAV's duration.
DURATION_CAP_TOLERANCE_SECONDS = 1.0
ALLOWED_AUDIO_SUFFIXES = frozenset({".mp3", ".wav", ".m4a"})


class TranscriptionError(Exception):
    """Base class for errors raised while preparing or transcribing audio."""


class UnsupportedAudioFormatError(TranscriptionError):
    """The upload is not an mp3, wav, or m4a file."""


class EmptyUploadError(TranscriptionError):
    """The uploaded file contained no bytes."""


class FileTooLargeError(TranscriptionError):
    """The uploaded file exceeds the configured byte limit."""

    def __init__(self, limit_bytes: int) -> None:
        if limit_bytes >= 1024 * 1024:
            limit_label = f"{limit_bytes / (1024 * 1024):g} MB"
        elif limit_bytes >= 1024:
            limit_label = f"{limit_bytes / 1024:g} KB"
        else:
            limit_label = f"{limit_bytes} bytes"
        super().__init__(f"File is too large. The maximum upload size is {limit_label}.")
        self.limit_bytes = limit_bytes


class AudioTooLongError(TranscriptionError):
    """The decoded audio exceeds the configured duration limit."""

    def __init__(self, limit_seconds: float) -> None:
        super().__init__(
            f"Audio exceeds the maximum duration of {limit_seconds:g} seconds."
        )
        self.limit_seconds = limit_seconds


class InvalidAudioError(TranscriptionError):
    """The upload could not be decoded as audio."""


class FfmpegUnavailableError(TranscriptionError):
    """No usable ffmpeg executable could be found."""


class TranscriptionFailedError(TranscriptionError):
    """Basic Pitch failed to process the converted WAV file."""


def validate_audio_suffix(filename: str | None) -> str:
    """Return the lowercase extension if it is mp3, wav, or m4a."""
    suffix = Path(filename or "").suffix.lower()
    if suffix not in ALLOWED_AUDIO_SUFFIXES:
        raise UnsupportedAudioFormatError(
            "Unsupported audio format. Upload an .mp3, .wav, or .m4a file."
        )
    return suffix


async def save_upload(upload: UploadFile, destination: Path, max_bytes: int) -> int:
    """Stream an upload to disk, enforcing the byte limit as chunks arrive."""
    if upload.size is not None and upload.size > max_bytes:
        raise FileTooLargeError(max_bytes)

    total_bytes = 0
    with destination.open("wb") as target:
        while True:
            chunk = await upload.read(UPLOAD_CHUNK_SIZE)
            if not chunk:
                break
            total_bytes += len(chunk)
            if total_bytes > max_bytes:
                raise FileTooLargeError(max_bytes)
            target.write(chunk)

    if total_bytes == 0:
        raise EmptyUploadError("Uploaded file is empty.")
    return total_bytes


def resolve_ffmpeg_binary(settings: Settings) -> str:
    """Find ffmpeg via FFMPEG_BINARY, PATH, or the bundled imageio-ffmpeg binary."""
    if settings.ffmpeg_binary:
        configured = settings.ffmpeg_binary
        if Path(configured).is_file() or shutil.which(configured):
            return configured
        raise FfmpegUnavailableError(
            f"FFMPEG_BINARY points to a missing executable: {configured}"
        )

    found = shutil.which("ffmpeg")
    if found:
        return found

    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:  # pragma: no cover - depends on the host setup
        raise FfmpegUnavailableError(
            "ffmpeg is not installed and imageio-ffmpeg could not provide a binary."
        ) from exc


def read_wav_duration(wav_path: Path) -> float:
    """Read the duration of a PCM WAV file in seconds."""
    try:
        with wave.open(str(wav_path), "rb") as wav_file:
            frame_rate = wav_file.getframerate()
            frame_count = wav_file.getnframes()
    except (wave.Error, EOFError, OSError) as exc:
        raise InvalidAudioError("The uploaded file could not be converted to WAV.") from exc

    if frame_rate <= 0 or frame_count <= 0:
        raise InvalidAudioError("The uploaded file did not contain playable audio.")
    return frame_count / float(frame_rate)


def convert_to_wav(input_path: Path, output_path: Path, settings: Settings) -> float:
    """Decode an upload with ffmpeg to mono 22.05 kHz 16-bit PCM WAV.

    Returns the converted WAV's duration in seconds. Raises AudioTooLongError
    when the decoded audio is longer than the configured limit.
    """
    ffmpeg = resolve_ffmpeg_binary(settings)
    duration_cap = settings.max_duration_seconds + DURATION_CAP_TOLERANCE_SECONDS
    command = [
        ffmpeg,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(input_path),
        "-map",
        "0:a:0",
        "-t",
        f"{duration_cap:.3f}",
        "-vn",
        "-sn",
        "-dn",
        "-map_metadata",
        "-1",
        "-ac",
        "1",
        "-ar",
        str(TARGET_SAMPLE_RATE),
        "-c:a",
        "pcm_s16le",
        str(output_path),
    ]

    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=settings.ffmpeg_timeout_seconds,
            check=False,
        )
    except FileNotFoundError as exc:
        raise FfmpegUnavailableError("The configured ffmpeg executable was not found.") from exc
    except subprocess.TimeoutExpired as exc:
        raise InvalidAudioError("Audio conversion timed out.") from exc
    except OSError as exc:
        raise FfmpegUnavailableError("ffmpeg could not be started.") from exc

    if result.returncode != 0:
        stderr = (result.stderr or "").strip()
        logger.warning("ffmpeg failed with exit code %s: %s", result.returncode, stderr[-1000:])
        raise InvalidAudioError("The uploaded file could not be decoded as audio.")

    if not output_path.is_file() or output_path.stat().st_size == 0:
        raise InvalidAudioError("The uploaded file did not contain playable audio.")

    duration = read_wav_duration(output_path)
    if duration > settings.max_duration_seconds + 1e-6:
        raise AudioTooLongError(settings.max_duration_seconds)
    return duration


def run_basic_pitch(wav_path: Path) -> list[RawNote]:
    """Run basic_pitch.inference.predict and convert its events to raw notes."""
    try:
        from basic_pitch.inference import predict
    except Exception as exc:
        logger.exception("Basic Pitch could not be imported.")
        raise TranscriptionFailedError("Basic Pitch is not available on the server.") from exc

    try:
        _model_output, _midi_data, note_events = predict(str(wav_path))
    except Exception as exc:
        logger.exception("Basic Pitch inference failed.")
        raise TranscriptionFailedError("Basic Pitch could not transcribe the audio.") from exc

    notes: list[RawNote] = []
    for event in note_events:
        start_time, end_time, pitch, amplitude = event[:4]
        start = max(0.0, float(start_time))
        end = max(start, float(end_time))
        midi = min(127, max(0, int(round(float(pitch)))))
        velocity = min(1.0, max(0.0, float(amplitude)))
        notes.append(
            RawNote(
                time=start,
                duration=end - start,
                midi=midi,
                velocity=velocity,
            )
        )

    return notes
