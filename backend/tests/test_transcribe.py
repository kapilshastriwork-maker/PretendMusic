from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app import main as main_module
from app.cleanup import RawNote
from app.config import Settings
from app.transcription import TranscriptionFailedError


def _post_audio(
    client: TestClient,
    audio: bytes,
    *,
    filename: str = "sample.wav",
    content_type: str = "audio/wav",
    instrument: str = "piano",
):
    return client.post(
        "/transcribe",
        files={"file": (filename, audio, content_type)},
        data={"instrument": instrument},
    )


def test_health(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_default_limits_and_cors() -> None:
    settings = Settings()
    assert settings.max_upload_bytes == 20 * 1024 * 1024
    assert settings.max_duration_seconds == 300.0
    assert settings.cors_origins == ("http://localhost:5173",)


def test_transcribe_contract_with_stubbed_predictor(
    client: TestClient, sample_wav_bytes: bytes, monkeypatch
) -> None:
    seen_paths: list[Path] = []

    def fake_basic_pitch(wav_path: Path) -> list[RawNote]:
        seen_paths.append(wav_path)
        # ffmpeg must have produced the WAV inside the per-request temp dir.
        assert wav_path.exists()
        assert wav_path.name == "audio.wav"
        return [
            RawNote(time=0.0, duration=0.5, midi=60, velocity=0.8),
            RawNote(time=0.0, duration=0.5, midi=48, velocity=0.5),
            RawNote(time=0.0, duration=0.05, midi=64, velocity=0.9),  # <80 ms: cleaned out
        ]

    monkeypatch.setattr(main_module, "run_basic_pitch", fake_basic_pitch)

    response = _post_audio(client, sample_wav_bytes)

    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"instrument", "duration", "notes"}
    assert body == {
        "instrument": "piano",
        "duration": 1.2,
        "notes": [
            {"id": 1, "time": 0.0, "duration": 0.5, "midi": 48, "velocity": 0.5, "hand": "left"},
            {"id": 2, "time": 0.0, "duration": 0.5, "midi": 60, "velocity": 0.8, "hand": "right"},
        ],
    }
    assert len(seen_paths) == 1
    # The per-request temporary directory is removed after the response.
    assert not seen_paths[0].exists()
    assert not seen_paths[0].parent.exists()


def test_transcribe_real_basic_pitch_on_sample_wav(
    client: TestClient, sample_wav_bytes: bytes
) -> None:
    response = _post_audio(client, sample_wav_bytes, instrument="piano")

    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"instrument", "duration", "notes"}
    assert body["instrument"] == "piano"
    assert 1.1 <= body["duration"] <= 1.3

    notes = body["notes"]
    assert isinstance(notes, list)
    assert notes, "Basic Pitch should detect at least one note in the piano sample"

    for index, note in enumerate(notes, start=1):
        assert set(note) == {"id", "time", "duration", "midi", "velocity", "hand"}
        assert note["id"] == index
        assert isinstance(note["time"], (int, float))
        assert isinstance(note["duration"], (int, float))
        assert isinstance(note["midi"], int)
        assert isinstance(note["velocity"], (int, float))
        assert 0.0 <= note["time"]
        assert note["duration"] >= 0.08
        assert 21 <= note["midi"] <= 108
        assert 0.0 <= note["velocity"] <= 1.0
        assert note["hand"] == ("left" if note["midi"] < 60 else "right")

    # The fixture is a C4 piano note; C4 (MIDI 60) must be among the detections.
    assert any(note["midi"] == 60 for note in notes)
    assert notes == sorted(notes, key=lambda n: (n["time"], n["midi"], n["duration"]))


def test_invalid_instrument_is_rejected(client: TestClient, sample_wav_bytes: bytes) -> None:
    response = _post_audio(client, sample_wav_bytes, instrument="drums")
    assert response.status_code == 422


def test_missing_instrument_is_rejected(client: TestClient, sample_wav_bytes: bytes) -> None:
    response = client.post(
        "/transcribe", files={"file": ("sample.wav", sample_wav_bytes, "audio/wav")}
    )
    assert response.status_code == 422


def test_unsupported_audio_format_is_rejected(
    client: TestClient, sample_wav_bytes: bytes, monkeypatch
) -> None:
    def fail_if_called(_: Path) -> list[RawNote]:
        raise AssertionError("Basic Pitch should not run for unsupported formats")

    monkeypatch.setattr(main_module, "run_basic_pitch", fail_if_called)

    response = _post_audio(client, sample_wav_bytes, filename="sample.ogg", content_type="audio/ogg")

    assert response.status_code == 415
    assert "mp3" in response.json()["detail"].lower()
    assert "m4a" in response.json()["detail"].lower()


def test_audio_extension_is_case_insensitive(
    client: TestClient, sample_wav_bytes: bytes, monkeypatch
) -> None:
    monkeypatch.setattr(
        main_module,
        "run_basic_pitch",
        lambda _: [RawNote(time=0.0, duration=0.5, midi=60, velocity=0.8)],
    )

    response = _post_audio(client, sample_wav_bytes, filename="SAMPLE.WAV")

    assert response.status_code == 200, response.text
    assert response.json()["notes"][0]["midi"] == 60


def test_oversized_upload_is_rejected(
    make_client, sample_wav_bytes: bytes, monkeypatch
) -> None:
    def fail_if_called(_: Path) -> list[RawNote]:
        raise AssertionError("Basic Pitch should not run for oversized uploads")

    monkeypatch.setattr(main_module, "run_basic_pitch", fail_if_called)
    client = make_client(max_upload_bytes=1024)

    response = _post_audio(client, sample_wav_bytes)

    assert response.status_code == 413
    assert "too large" in response.json()["detail"].lower()


def test_audio_longer_than_duration_limit_is_rejected(
    make_client, sample_wav_bytes: bytes, monkeypatch
) -> None:
    def fail_if_called(_: Path) -> list[RawNote]:
        raise AssertionError("Basic Pitch should not run for audio over the duration limit")

    monkeypatch.setattr(main_module, "run_basic_pitch", fail_if_called)
    client = make_client(max_duration_seconds=0.5)

    response = _post_audio(client, sample_wav_bytes)

    assert response.status_code == 413
    assert "maximum duration" in response.json()["detail"].lower()


def test_empty_upload_is_rejected(client: TestClient) -> None:
    response = _post_audio(client, b"")
    assert response.status_code == 400
    assert "empty" in response.json()["detail"].lower()


def test_undecodable_upload_is_rejected(client: TestClient) -> None:
    response = _post_audio(client, b"this is not an audio file", filename="broken.wav")
    assert response.status_code == 400
    assert "decoded as audio" in response.json()["detail"].lower()


def test_temp_files_are_cleaned_up_on_inference_failure(
    client: TestClient, sample_wav_bytes: bytes, monkeypatch
) -> None:
    seen_paths: list[Path] = []

    def failing_basic_pitch(wav_path: Path) -> list[RawNote]:
        seen_paths.append(wav_path)
        assert wav_path.exists()
        raise TranscriptionFailedError("simulated failure")

    monkeypatch.setattr(main_module, "run_basic_pitch", failing_basic_pitch)

    response = _post_audio(client, sample_wav_bytes)

    assert response.status_code == 500
    assert response.json()["detail"] == "Transcription failed."
    assert len(seen_paths) == 1
    assert not seen_paths[0].exists()
    assert not seen_paths[0].parent.exists()


def test_cors_allows_vite_dev_server(client: TestClient) -> None:
    response = client.options(
        "/transcribe",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "POST" in response.headers["access-control-allow-methods"]

    disallowed = client.options(
        "/transcribe",
        headers={
            "Origin": "http://evil.example",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert disallowed.status_code == 400
    assert "access-control-allow-origin" not in disallowed.headers
