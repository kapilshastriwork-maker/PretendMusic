from __future__ import annotations

from enum import Enum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class Instrument(str, Enum):
    piano = "piano"
    guitar = "guitar"


Hand = Literal["left", "right"]

INSTRUMENT_RANGES: dict[Instrument, tuple[int, int]] = {
    Instrument.piano: (21, 108),
    Instrument.guitar: (40, 88),
}


class PerformanceNote(BaseModel):
    """A cleaned note in the Performance JSON schema from AGENTS.md."""

    model_config = ConfigDict(extra="forbid")

    id: int = Field(ge=1, description="Unique 1-based note id.")
    time: float = Field(ge=0, description="Note onset in seconds.")
    duration: float = Field(gt=0, description="Note duration in seconds.")
    midi: int = Field(ge=0, le=127, description="MIDI note number (middle C = 60).")
    velocity: float = Field(ge=0, le=1, description="Note velocity, normalized to 0-1.")
    hand: Hand = Field(description='"left" for MIDI below 60, otherwise "right".')


class PerformanceResponse(BaseModel):
    """Performance JSON with notes only; the frontend builds the steps."""

    instrument: Instrument
    duration: float = Field(ge=0, description="Duration of the decoded audio in seconds.")
    notes: list[PerformanceNote]
