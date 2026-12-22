from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "sample.wav"


@pytest.fixture(scope="session")
def sample_wav_bytes() -> bytes:
    return FIXTURE_PATH.read_bytes()


@pytest.fixture
def client() -> TestClient:
    with TestClient(create_app()) as test_client:
        yield test_client


@pytest.fixture
def make_client():
    """Create a TestClient with custom Settings, e.g. smaller limits."""

    def _make_client(**overrides) -> TestClient:
        return TestClient(create_app(Settings(**overrides)))

    return _make_client
