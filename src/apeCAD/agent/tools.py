"""Tool bodies over one `Session`, each returning the spec §2 envelope (spec §4).

These are what the scratchpad's HTTP routes call, and what `LocalTools` (local mode, one
session per document id) wraps. Arguments are untyped JSON and are checked here. A failure
never raises: it comes back as `{ok: false, error: {code, message}, revision}`.
"""

from __future__ import annotations

import base64
import binascii
from pathlib import Path
from typing import Any

from apeCAD import catalog
from apeCAD.agent.args import (
    as_bool,
    as_int,
    as_list,
    as_number,
    as_object,
    as_str,
    invalid,
    only_keys,
    opt_int,
    opt_int_list,
    opt_str,
)
from apeCAD.agent.describe import inspect_payload
from apeCAD.agent.errors import Envelope, ToolError, guarded
from apeCAD.agent.query import query_entities as _query_entities
from apeCAD.agent.session import Session
from apeCAD.catalog import Applied
from apeCAD.dxf_import import import_dxf as _import_dxf
from apeCAD.errors import INVALID_ARGUMENT, IO_ERROR, DocumentError
from apeCAD.ops import SCHEMA_ID
from apeCAD.render.api import PngResult, RenderResult, render_png, render_svg
from apeCAD.render.dxf import export_dxf as _export_dxf
from apeCAD.render.scene import closure, entity_map
from apeCAD.render.section import NOT_DRAWN, not_drawn, not_drawn_reason
from apeCAD.section.dxf_options import (
    MAX_BYTES,
    DxfArgumentError,
    DxfTooLargeError,
    layer_map,
    require_chord,
    require_units,
)
from apeCAD.section_draft import section_draft

RENDER_DEFAULTS: dict[str, object] = {
    "view": None,
    "width": 800,
    "height": 600,
    "margin": 0.05,
    "ids": None,
    "highlight": None,
    "labels": True,
    "show_ids": False,
    "annotate": True,
    "window": None,
    "format": "svg",
    "save_to": None,
    "overlay": None,
    "annotations": "all",
    "length_unit": "mm",
}


def list_ops(name: object = None) -> Envelope:
    """The catalog (§4 `list_ops`) and the section templates (ADR 0040 decision 6). Needs no
    document, so the envelope has no revision. `name` selects an op, not a template."""

    def body() -> Envelope:
        selected = opt_str("name", name)
        return {
            "ok": True,
            "schema": SCHEMA_ID,
            "ops": catalog.list_ops(selected),
            "templates": catalog.list_templates(),
        }

    return guarded(lambda: None, body)


def _ok(session: Session, fields: dict[str, object]) -> Envelope:
    return {"ok": True, "revision": session.revision, **fields}


def _applied(applied: Applied, revision: int) -> dict[str, object]:
    return {"revision": revision, **applied.to_dict()}


def apply_op(
    session: Session, op: object, params: object = None, expect_revision: object = None
) -> Envelope:
    """Apply one catalog op: `{ok, revision, created_id, added, removed, op}`."""

    def body() -> Envelope:
        name = as_str("op", op)
        values = {} if params is None else as_object("params", params)
        expect = opt_int("expect_revision", expect_revision)
        applied = session.apply(name, values, expect_revision=expect)
        return {"ok": True, **_applied(applied, session.revision)}

    return guarded(lambda: session.revision, body)


def apply_ops(session: Session, ops: object, expect_revision: object = None) -> Envelope:
    """All-or-nothing batch: `{ok, revision, results}`; one revision for the whole batch."""

    def body() -> Envelope:
        items = as_list("ops", ops)
        if not items:
            raise invalid("ops must hold at least one {op, params} item")
        expect = opt_int("expect_revision", expect_revision)
        requests: list[tuple[str, dict[str, object]]] = []
        for index, item in enumerate(items):
            try:
                requests.append(catalog.split_request(as_object(f"ops[{index}]", item)))
            except (ToolError, DocumentError) as exc:
                raise ToolError(exc.code, f"op {index}: {exc}", index=index) from exc
        results = session.apply_batch(requests, expect_revision=expect)
        revision = session.revision
        return _ok(session, {"results": [_applied(applied, revision) for applied in results]})

    return guarded(lambda: session.revision, body)


def undo(session: Session, expect_revision: object = None) -> Envelope:
    """Undo one op: `{ok, revision, ops}`. Nothing to undo is `REFUSED`."""

    def body() -> Envelope:
        session.undo(expect_revision=opt_int("expect_revision", expect_revision))
        return _ok(session, {"ops": len(session.document.ops())})

    return guarded(lambda: session.revision, body)


def redo(session: Session, expect_revision: object = None) -> Envelope:
    """Redo one op: `{ok, revision, ops}`. Nothing to redo is `REFUSED`."""

    def body() -> Envelope:
        session.redo(expect_revision=opt_int("expect_revision", expect_revision))
        return _ok(session, {"ops": len(session.document.ops())})

    return guarded(lambda: session.revision, body)


def inspect(session: Session) -> Envelope:
    return guarded(lambda: session.revision, lambda: _ok(session, inspect_payload(session)))


def query_entities(session: Session, **filters: object) -> Envelope:
    """`{ok, revision, items, next_cursor, total}`; `filters` are the §4 parameters."""
    allowed = {"kind", "tag", "label", "ids", "window", "detail", "limit", "cursor"}

    def body() -> Envelope:
        only_keys("query_entities", filters, allowed)
        return _ok(session, _query_entities(session, **filters))

    return guarded(lambda: session.revision, body)


def get_document(session: Session) -> Envelope:
    """`{ok, revision, document}`, the document exactly as `Document.to_dict()`."""
    return guarded(
        lambda: session.revision,
        lambda: _ok(session, {"document": session.document.to_dict()}),
    )


def get_section_draft(session: Session, version: object = None) -> Envelope:
    """`{ok, revision, draft}`: the `apeCAD.section-draft` of the document (ADR 0025, 0039).

    Read-only. `version` is 1 (the default, also for None) or 2; any other value is
    `INVALID_ARGUMENT`, and a document v1 cannot say is `REFUSED` for version 1 (ADR 0039
    Errata 1). `draft.warnings` is the section lint; it is advisory and never an error.
    """
    return guarded(
        lambda: session.revision,
        lambda: _ok(session, {"draft": section_draft(session.document, version=version)}),
    )


def render(session: Session, *, root: Path | None = None, **params: object) -> Envelope:
    """SVG or PNG of the draft: the envelope plus `svg` or base64 `png` (S3/S7 moves it into
    the MCP content block).

    `save_to` resolves under `root`. `format: "png"` uses `render_png` (`apeCAD[png]`);
    without the extra it fails `UNAVAILABLE` and never falls back to SVG. `overlay` is an
    `apeCAD.section-overlay` v1 or v2 object (ADR 0041 decision 3, Errata E1), drawn and never
    stored; the envelope then carries its `overlay_revision` (`null` for an unstamped v2) and
    `overlay_section_sha256` (`null` for v1) beside `revision`, and neither key without an
    overlay. When an entity in the
    drawing draws nothing (a kind with no drawing yet, or one whose geometry does not
    resolve), the envelope carries `warnings: [{code: "not-drawn", ids, message}]` naming
    each one and its kind; otherwise it has no `warnings`. Templates (their children draw)
    and bar points (their bar draws) are never named.
    """

    def body() -> Envelope:
        only_keys("render", params, set(RENDER_DEFAULTS))
        values = {**RENDER_DEFAULTS, **params}
        fmt = as_str("format", values["format"])
        if fmt not in ("svg", "png"):
            raise ToolError(INVALID_ARGUMENT, f"format must be svg or png, got {fmt!r}")
        kwargs: dict[str, Any] = {
            "view": opt_str("view", values["view"]),
            "width": as_int("width", values["width"]),
            "height": as_int("height", values["height"]),
            "margin": as_number("margin", values["margin"]),
            "ids": opt_int_list("ids", values["ids"]),
            "highlight": opt_int_list("highlight", values["highlight"]),
            "labels": as_bool("labels", values["labels"]),
            "show_ids": as_bool("show_ids", values["show_ids"]),
            "annotate": as_bool("annotate", values["annotate"]),
            "window": _render_window(values["window"]),
            "save_to": opt_str("save_to", values["save_to"]),
            "root": root,
            "overlay": values["overlay"],  # validated by render/overlay.py, named on refusal
            "annotations": as_str("annotations", values["annotations"]),  # ADR 0044
            "length_unit": as_str("length_unit", values["length_unit"]),
        }
        if fmt == "png":
            png_result = render_png(session.document, **kwargs)
            fields: dict[str, object] = {
                "view": png_result.view,
                "width": png_result.width,
                "height": png_result.height,
                "scale_px_per_mm": png_result.scale_px_per_mm,
                "extents_mm": png_result.extents_mm,
                "entities": png_result.entities,
                "png": base64.b64encode(png_result.png).decode("ascii"),
            }
            if png_result.path is not None:
                fields["path"] = png_result.path
            _echo_overlay(fields, png_result)
            return _ok(session, _with_not_drawn(session, kwargs["ids"], fields))
        result = render_svg(session.document, **kwargs)
        fields = {
            "view": result.view,
            "width": result.width,
            "height": result.height,
            "scale_px_per_mm": result.scale_px_per_mm,
            "extents_mm": result.extents_mm,
            "entities": result.entities,
            "svg": result.svg,
        }
        if result.path is not None:
            fields["path"] = result.path
        _echo_overlay(fields, result)
        return _ok(session, _with_not_drawn(session, kwargs["ids"], fields))

    return guarded(lambda: session.revision, body)


def _echo_overlay(fields: dict[str, object], result: RenderResult | PngResult) -> None:
    """Spec section-overlay-v2 "Echo": both keys absent with no overlay, both present once one
    is drawn. A null revision stays `None` (JSON `null`), never dropped; the hex is as given."""
    if result.overlay_drawn:
        fields["overlay_revision"] = result.overlay_revision
        fields["overlay_section_sha256"] = result.overlay_section_sha256


def _with_not_drawn(
    session: Session, ids: list[int] | None, fields: dict[str, object]
) -> dict[str, object]:
    """Add the `not-drawn` warning when something in the drawn set draws nothing (#39).

    `ids` was already checked by the renderer; the drawn set is its closure, as there.
    """
    document = session.document
    entities = entity_map(document)
    draw_ids = set(entities) if ids is None else closure(ids, document.brep().children)
    skipped = not_drawn(entities, draw_ids)
    if not skipped:
        return fields
    named: list[str] = []
    for i in skipped:
        reason = not_drawn_reason(entities, i)
        kind = f"{type(entities[i]).__name__} {i}"
        named.append(kind if reason is None else f"{kind}: {reason}")
    message = (
        f"{len(skipped)} entities {skipped} draw nothing ({'; '.join(named)}); "
        "the rest of the drawing is drawn"
    )
    return {**fields, "warnings": [{"code": NOT_DRAWN, "ids": skipped, "message": message}]}


apecad_render = render


EXPORT_DXF_DEFAULTS: dict[str, object] = {
    "view": "top",
    "ids": None,
    "annotate": True,
    "save_to": None,
}


def export_dxf(session: Session, *, root: Path | None = None, **params: object) -> Envelope:
    """DXF of the draft (ADR 0034): the envelope plus `dxf`, or `path` with `save_to`.

    Needs the `dxf` extra; without it `UNAVAILABLE`, never another format.
    """

    def body() -> Envelope:
        only_keys("export_dxf", params, set(EXPORT_DXF_DEFAULTS))
        values = {**EXPORT_DXF_DEFAULTS, **params}
        result = _export_dxf(
            session.document,
            view=opt_str("view", values["view"]),
            ids=opt_int_list("ids", values["ids"]),
            annotate=as_bool("annotate", values["annotate"]),
            save_to=opt_str("save_to", values["save_to"]),
            root=root,
        )
        fields: dict[str, object] = {
            "view": result.view,
            "entities": result.entities,
            "layers": list(result.layers),
            "scale": result.scale,
            "dxf": result.dxf,
        }
        if result.path is not None:
            fields["path"] = result.path
        return _ok(session, fields)

    return guarded(lambda: session.revision, body)


IMPORT_DXF_KEYS = frozenset({"data", "path", "layers", "units", "arc_chord_mm"})

MAX_BASE64_CHARS = 4 * -(-MAX_BYTES // 3)
"""The length of the base64 of `MAX_BYTES` bytes, the longest `data` that can be read.

Length alone cannot be the bound: with `MAX_BYTES % 3 == 2`, `MAX_BYTES` bytes (one `=` of
padding) and `MAX_BYTES + 1` bytes (none) both take this many characters. `_base64_dxf`
therefore bounds the decoded size, `len // 4 * 3` less the padding, before decoding."""


def import_dxf(
    root: Path | None = None, confine: bool = False, /, **params: object
) -> Envelope:
    """DXF to an `apeCAD.section-seed` v2 and a report (ADR 0042): `{ok, seed, report}`.

    Exactly one of `data` (the file's bytes, base64) and `path` (read as `open_document`
    reads: relative to `root`, else the cwd). With `confine` (attach mode), `path` must resolve,
    links and junctions followed, to a file under `root`, as `render`'s `save_to` must; it is
    refused by name before the file is touched. `layers`, `units` and `arc_chord_mm` are
    `dxf_import.import_dxf`'s. It needs no document and touches none, so the envelope has no
    revision; the host replays the seed (the transport's `seed` action). The arguments and
    the 8 MiB byte cap are checked before a byte is read or decoded. A refusal is
    `dxf <reason>: ...` under its ADR 0042 code; without the `dxf` extra, `UNAVAILABLE`.

    `root` and `confine` are positional-only, so a `root` or `confine` key an agent sends
    stays in `params` and is refused as an extra key; it can never widen the path rule.
    """

    def body() -> Envelope:
        only_keys("import_dxf", params, set(IMPORT_DXF_KEYS))
        data, path = params.get("data"), params.get("path")
        if (data is None) == (path is None):
            raise invalid("import_dxf takes exactly one of data (the file, base64) and path")
        layers, units = params.get("layers"), params.get("units")
        chord = params.get("arc_chord_mm")
        layer_map(layers)  # every argument is named before any byte is read, as import_dxf does
        require_units(units)
        require_chord(chord)
        if data is not None:
            if not isinstance(data, str):
                kind = type(data).__name__
                raise DxfArgumentError("data", f"must be the file's bytes in base64, got {kind}")
            raw = _base64_dxf(data)
        else:
            base = (Path.cwd() if root is None else root).resolve()
            target = resolve_path(base, "path", path)
            if confine and (target == base or not target.is_relative_to(base)):
                raise invalid(f"path {path!r} must resolve to a file under the root {base}")
            raw = _read_dxf(target)
        result = _import_dxf(raw, layers=layers, units=units, arc_chord_mm=chord)
        return {"ok": True, "seed": result.seed, "report": result.report}

    return guarded(lambda: None, body)


def resolve_path(base: Path, name: str, value: object) -> Path:
    """A path argument: relative paths resolve against `base` (the root, else the cwd)."""
    text = as_str(name, value)
    if not text.strip():
        raise invalid(f"{name} must not be empty")
    return (base / Path(text).expanduser()).resolve()


def _too_large(size: int) -> DxfTooLargeError:
    """`dxf_import.import_dxf`'s own byte-cap refusal, word for word, for a file of `size`
    bytes or base64 `data` that decodes to `size` bytes."""
    return DxfTooLargeError("too-large", f"{size} bytes; the import reads at most {MAX_BYTES}")


def base64_size(text: str) -> int:
    """The bytes base64 `text` decodes to when it is valid (`validate=True`: no whitespace,
    padded to a multiple of 4), counted without decoding it."""
    padding = min(len(text) - len(text.rstrip("=")), 2)
    return len(text) // 4 * 3 - padding


def _base64_dxf(text: str) -> bytes:
    size = base64_size(text)
    if size > MAX_BYTES:  # counted before decoding; the same words as a file that size
        raise _too_large(size)
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise DxfArgumentError("data", f"must be the file's bytes in base64: {exc}") from exc


def _read_dxf(target: Path) -> bytes:
    """The file's bytes; its size is checked before it is opened, and no more than the cap
    plus one byte is ever read (a file that grew is still refused, by `import_dxf`)."""
    try:
        size = target.stat().st_size
    except OSError as exc:
        raise ToolError(IO_ERROR, f"cannot read {target}: {exc}") from exc
    if size > MAX_BYTES:
        raise _too_large(size)
    try:
        with target.open("rb") as handle:
            return handle.read(MAX_BYTES + 1)
    except OSError as exc:
        raise ToolError(IO_ERROR, f"cannot read {target}: {exc}") from exc


def _render_window(value: object) -> tuple[list[float], list[float]] | None:
    if value is None:
        return None
    spec = as_object("window", value)
    only_keys("window", spec, {"min", "max"})
    if "min" not in spec or "max" not in spec:
        raise invalid("window needs min and max, each [x, y, z] in mm")
    low = [as_number("window.min", v) for v in as_list("window.min", spec["min"])]
    high = [as_number("window.max", v) for v in as_list("window.max", spec["max"])]
    return low, high
