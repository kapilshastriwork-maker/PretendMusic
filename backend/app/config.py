from __future__ import annotations

import os
from dataclasses import dataclass

DEFAULT_CORS_ORIGINS = ("http://localhost:5173",)
DEFAULT_MAX_UPLOAD_BYTES = 20 * 1024 * 1024  # 20 MB
DEFAULT_MAX_DURATION_SECONDS = 300.0  # 5 minutes
DEFAULT_FFMPEG_TIMEOUT_SECONDS = 60.0


def _env_positive_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer.") from exc
    if value <= 0:
        raise ValueError(f"{name} must be greater than zero.")
    return value


def _env_positive_float(name: str, default: float) -> float:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a number.") from exc
    if not value > 0:
        raise ValueError(f"{name} must be greater than zero.")
    return value


def _env_cors_origins() -> tuple[str, ...]:
    raw = os.getenv("CORS_ORIGINS")
    if raw is None:
        return DEFAULT_CORS_ORIGINS
    origins = tuple(origin.strip() for origin in raw.split(",") if origin.strip())
    if not origins:
        raise ValueError("CORS_ORIGINS must contain at least one origin.")
    return origins


@dataclass(frozen=True, slots=True)
class Settings:
    """Runtime limits and server configuration.

    Defaults can be overridden through environment variables; see README.md.
    """

    max_upload_bytes: int = DEFAULT_MAX_UPLOAD_BYTES
    max_duration_seconds: float = DEFAULT_MAX_DURATION_SECONDS
    ffmpeg_timeout_seconds: float = DEFAULT_FFMPEG_TIMEOUT_SECONDS
    ffmpeg_binary: str | None = None
    cors_origins: tuple[str, ...] = DEFAULT_CORS_ORIGINS

    def __post_init__(self) -> None:
        if self.max_upload_bytes <= 0:
            raise ValueError("max_upload_bytes must be greater than zero.")
        if self.max_duration_seconds <= 0:
            raise ValueError("max_duration_seconds must be greater than zero.")
        if self.ffmpeg_timeout_seconds <= 0:
            raise ValueError("ffmpeg_timeout_seconds must be greater than zero.")

    @classmethod
    def from_env(cls) -> Settings:
        return cls(
            max_upload_bytes=_env_positive_int("MAX_UPLOAD_BYTES", DEFAULT_MAX_UPLOAD_BYTES),
            max_duration_seconds=_env_positive_float(
                "MAX_AUDIO_DURATION_SECONDS", DEFAULT_MAX_DURATION_SECONDS
            ),
            ffmpeg_timeout_seconds=_env_positive_float(
                "FFMPEG_TIMEOUT_SECONDS", DEFAULT_FFMPEG_TIMEOUT_SECONDS
            ),
            ffmpeg_binary=os.getenv("FFMPEG_BINARY") or None,
            cors_origins=_env_cors_origins(),
        )


def get_settings() -> Settings:
    return Settings.from_env()
