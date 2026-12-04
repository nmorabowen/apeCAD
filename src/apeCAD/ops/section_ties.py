"""Tie ops and fields (ADR 0029 Errata 1, ADR 0024 Errata, both Proposed (prototype)).

- `SetTieBars{tie_id, bar_ids}` re-routes a hoop or a crosstie through other bars and keeps
  its id, so whatever is keyed by the tie (a host's confined-core law) keeps its target. A hoop
  is stored as the strict CCW hull of its bars again, as `AddHoop` stores it; a crosstie takes
  exactly two distinct bars, end A then end B. The bars it lets go of stay in the draft.
- The crosstie hook fields (ACI 318-25 §25.3, §25.7.1): `hook_90_end` ("A" or "B": which end
  carries the 90° hook of a "135-90" crosstie; None is "B", as before), `bend_diameter_mm`
  (the inside bend diameter; None is Table 25.3.2's, 4 db up to Ø16 and 6 db above),
  `extension_135_mm` (None is max(6 db, 75 mm)) and `extension_90_mm` (None is 6 db). They
  are carried by `AddCrosstie` and changed by `SetTransverse`; a None is the code default, so
  a log written before them reads as it did. `crosstie_hooks` resolves them for drawing.

Split from `ops/section.py` so that file stays under the ADR 0023 line budget.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TypedDict

from apeCAD.entities import EntityId
from apeCAD.errors import DocumentError
from apeCAD.geometry import require_finite
from apeCAD.ops.values import as_float, as_str

HOOK_ENDS = ("A", "B")
HOOK_FIELDS = ("hook_90_end", "bend_diameter_mm", "extension_135_mm", "extension_90_mm")
"""The optional crosstie hook fields, in codec order."""

MIN_EXTENSION_135_MM = 75.0
SMALL_TIE_MAX_DB_MM = 16.0
"""Table 25.3.2: ties up to Ø16 (No. 3 to No. 5) bend at 4 db inside, larger ones at 6 db."""


def require_hook_end(value: str | None) -> str | None:
    if value is not None and value not in HOOK_ENDS:
        raise DocumentError(f"hook_90_end must be one of {HOOK_ENDS} or null, got {value!r}")
    return value


def require_optional_length(name: str, value: float | None) -> float | None:
    if value is not None and not require_finite(name, value) > 0.0:
        raise DocumentError(f"{name} must be positive or null, got {value!r}")
    return value


def require_hook_fields(
    hook_90_end: str | None,
    bend_diameter_mm: float | None,
    extension_135_mm: float | None,
    extension_90_mm: float | None,
) -> None:
    require_hook_end(hook_90_end)
    require_optional_length("bend_diameter_mm", bend_diameter_mm)
    require_optional_length("extension_135_mm", extension_135_mm)
    require_optional_length("extension_90_mm", extension_90_mm)


def hook_fields_json(op: object) -> dict[str, object]:
    """The hook fields an op or crosstie sets, by name; absent when None (additive)."""
    out: dict[str, object] = {}
    for name in HOOK_FIELDS:
        value = getattr(op, name, None)
        if value is not None:
            out[name] = value
    return out


class HookFields(TypedDict):
    hook_90_end: str | None
    bend_diameter_mm: float | None
    extension_135_mm: float | None
    extension_90_mm: float | None


def parse_hook_fields(payload: dict[str, object]) -> HookFields:
    """The hook fields of an op payload, each None when absent or null."""

    def length(name: str) -> float | None:
        value = payload.get(name)
        return None if value is None else as_float(name, value)

    end = payload.get("hook_90_end")
    return HookFields(
        hook_90_end=None if end is None else as_str("hook_90_end", end),
        bend_diameter_mm=length("bend_diameter_mm"),
        extension_135_mm=length("extension_135_mm"),
        extension_90_mm=length("extension_90_mm"),
    )


def default_bend_diameter_mm(db_mm: float) -> float:
    """Table 25.3.2's minimum inside bend diameter of a tie of diameter `db_mm`."""
    return (4.0 if db_mm <= SMALL_TIE_MAX_DB_MM + 1e-9 else 6.0) * db_mm


@dataclass(frozen=True, slots=True)
class CrosstieHooks:
    """A crosstie's hooks resolved for drawing: the angle and tail at each end, the bend."""

    angle_a_deg: float
    angle_b_deg: float
    extension_a_mm: float
    extension_b_mm: float
    bend_diameter_mm: float
    hook_90_end: str | None  # None for a "135-135" crosstie


def crosstie_hooks(
    hooks: str,
    db_mm: float,
    hook_90_end: str | None = None,
    bend_diameter_mm: float | None = None,
    extension_135_mm: float | None = None,
    extension_90_mm: float | None = None,
) -> CrosstieHooks:
    """The code defaults where a field is None (ACI 318-25 §25.3.2, §25.3.4, §25.7.1.6)."""
    ext135 = extension_135_mm
    if ext135 is None:
        ext135 = max(6.0 * db_mm, MIN_EXTENSION_135_MM)
    ext90 = 6.0 * db_mm if extension_90_mm is None else extension_90_mm
    end90 = None if hooks != "135-90" else (hook_90_end or "B")
    return CrosstieHooks(
        angle_a_deg=90.0 if end90 == "A" else 135.0,
        angle_b_deg=90.0 if end90 == "B" else 135.0,
        extension_a_mm=ext90 if end90 == "A" else ext135,
        extension_b_mm=ext90 if end90 == "B" else ext135,
        bend_diameter_mm=default_bend_diameter_mm(db_mm)
        if bend_diameter_mm is None
        else bend_diameter_mm,
        hook_90_end=end90,
    )


@dataclass(frozen=True, slots=True)
class SetTieBars:
    """Re-route a hoop (3 or more bars) or a crosstie (2 bars, A then B); the id is kept."""

    tie_id: EntityId
    bar_ids: tuple[EntityId, ...]

    def __post_init__(self) -> None:
        if len(self.bar_ids) < 2:
            raise DocumentError(f"SetTieBars needs at least 2 bars, got {list(self.bar_ids)}")
        if len(set(self.bar_ids)) != len(self.bar_ids):
            raise DocumentError(f"SetTieBars names a bar twice: {list(self.bar_ids)}")
