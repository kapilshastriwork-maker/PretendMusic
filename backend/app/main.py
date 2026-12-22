from __future__ import annotations

import logging
import tempfile
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool

from .cleanup import cleanup_notes
from .config import Settings, get_settings
from .schemas import Instrument, PerformanceNote, PerformanceResponse
from .transcription import (
    AudioTooLongError,
    EmptyUploadError,
    FfmpegUnavailableError,
    FileTooLargeError,
    InvalidAudioError,
    TranscriptionFailedError,
    UnsupportedAudioFormatError,
    convert_to_wav,
    run_basic_pitch,
    save_upload,
    validate_audio_suffix,
)

logger = logging.getLogger(__name__)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI app.

    Passing explicit Settings is useful for tests that need smaller limits.
    """
    app_settings = settings or get_settings()

    app = FastAPI(
        title="Pretend Transcription API",
        version="0.2.0",
        description=(
            "Accepts an mp3, wav, or m4a upload and instrument, converts it to WAV with "
            "ffmpeg, runs Basic Pitch, cleans the detected notes, and returns Performance "
            "JSON notes (the frontend builds the steps)."
        ),
    )
    app.state.settings = app_settings

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(app_settings.cors_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
    )

    @app.get("/health", tags=["health"])
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.post(
        "/transcribe",
        response_model=PerformanceResponse,
        tags=["transcription"],
        summary="Transcribe an audio file into cleaned performance notes",
        responses={
            400: {"description": "The upload is empty or could not be decoded as audio."},
            413: {"description": "The upload exceeds the 20 MB or 5 minute limit."},
            415: {"description": "The upload is not an mp3, wav, or m4a file."},
            500: {"description": "ffmpeg or Basic Pitch failed on the server."},
        },
    )
    async def transcribe(
        file: Annotated[UploadFile, File(description="Audio file to transcribe (.mp3, .wav, or .m4a).")],
        instrument: Annotated[
            Instrument,
            Form(description="Target instrument: piano or guitar."),
        ],
    ) -> PerformanceResponse:
        with tempfile.TemporaryDirectory(prefix="transcribe-") as temp_dir:
            temp_path = Path(temp_dir)
            wav_path = temp_path / "audio.wav"

            try:
                suffix = validate_audio_suffix(file.filename)
                input_path = temp_path / f"input{suffix}"

                await save_upload(file, input_path, app_settings.max_upload_bytes)
                duration = await run_in_threadpool(
                    convert_to_wav, input_path, wav_path, app_settings
                )
                raw_notes = await run_in_threadpool(run_basic_pitch, wav_path)
                cleaned_notes = await run_in_threadpool(cleanup_notes, raw_notes, instrument)
            except (FileTooLargeError, AudioTooLongError) as exc:
                raise HTTPException(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    detail=str(exc),
                ) from exc
            except UnsupportedAudioFormatError as exc:
                raise HTTPException(
                    status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                    detail=str(exc),
                ) from exc
            except (EmptyUploadError, InvalidAudioError) as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=str(exc),
                ) from exc
            except FfmpegUnavailableError as exc:
                logger.error("ffmpeg is unavailable: %s", exc)
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Audio conversion is not available on the server.",
                ) from exc
            except TranscriptionFailedError as exc:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Transcription failed.",
                ) from exc
            finally:
                # TemporaryDirectory removes both the input copy and the WAV,
                # even when validation or inference fails.
                await file.close()

        notes = [
            PerformanceNote(
                id=index,
                time=note.time,
                duration=note.duration,
                midi=note.midi,
                velocity=note.velocity,
                hand=note.hand,
            )
            for index, note in enumerate(cleaned_notes, start=1)
        ]

        return PerformanceResponse(
            instrument=instrument,
            duration=round(duration, 3),
            notes=notes,
        )

    return app


app = create_app()
