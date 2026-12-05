"""Structural guards (ADR 0023): no god files, one handler per op, imports point down."""

from __future__ import annotations

import ast
import dataclasses
import re
from pathlib import Path
from typing import get_args

from apeCAD.catalog import CATALOG
from apeCAD.catalog.schema import validate
from apeCAD.document import _NO_PRODUCT  # pyright: ignore[reportPrivateUsage]
from apeCAD.draft.dispatch import HANDLERS
from apeCAD.ops import Op, op_from_dict

SRC = Path(__file__).resolve().parents[1] / "src" / "apeCAD"

# Every source file stays at or under this many lines. Split by responsibility before it.
MAX_LINES = 600

# Files that predate the budget. A ceiling may only go down: when a file shrinks, lower its
# number here in the same PR; when it is under MAX_LINES, delete its row. Never raise one.
LEGACY_CEILINGS: dict[str, int] = {}

# Inside apeCAD.draft a module may import only modules of a strictly lower rank.
DRAFT_RANK: dict[str, int] = {
    "state": 0,
    "topology": 1,
    "invariants": 2,
    "create": 2,
    "templates": 2,  # section templates (ADR 0040): handlers, materialiser and lock
    "annotate": 2,  # construction lines and dimensions (ADR 0044)
    "edit": 3,
    "transform": 3,
    "meta": 3,
    "section": 3,
    "rebar": 3,
    "materials": 3,  # the material ops (ADR 0043 Errata 8): they use templates
    "dispatch": 4,
}

_SOURCE_SUFFIXES = {".py", ".js", ".html", ".css"}


def _line_count(path: Path) -> int:
    return len(path.read_text(encoding="utf-8").splitlines())


def _source_files() -> list[Path]:
    return sorted(
        path
        for path in SRC.rglob("*")
        if path.suffix in _SOURCE_SUFFIXES
        and "__pycache__" not in path.parts
        and "vendor" not in path.parts
    )


def _apecad_imports(path: Path) -> set[str]:
    """Dotted apeCAD module names a Python file imports, expanding `from pkg import mod`."""
    found: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names if alias.name.startswith("apeCAD"))
        elif isinstance(node, ast.ImportFrom) and (node.module or "").startswith("apeCAD"):
            module = node.module or ""
            found.add(module)
            found.update(f"{module}.{alias.name}" for alias in node.names)
    return found


def test_source_files_stay_under_the_line_budget() -> None:
    over: list[str] = []
    for path in _source_files():
        rel = path.relative_to(SRC).as_posix()
        lines = _line_count(path)
        ceiling = LEGACY_CEILINGS.get(rel, MAX_LINES)
        if lines > ceiling:
            over.append(f"{rel}: {lines} lines > {ceiling}; split it by responsibility")
    assert not over, "\n".join(over)


def test_legacy_ceilings_ratchet_down() -> None:
    stale: list[str] = []
    for rel, ceiling in LEGACY_CEILINGS.items():
        path = SRC / rel
        if not path.is_file():
            stale.append(f"{rel}: gone; delete its row")
            continue
        lines = _line_count(path)
        if lines <= MAX_LINES:
            stale.append(f"{rel}: {lines} lines is within MAX_LINES; delete its row")
        elif lines < ceiling:
            stale.append(f"{rel}: shrank to {lines}; lower its ceiling from {ceiling}")
    assert not stale, "\n".join(stale)


def test_every_op_has_exactly_one_handler() -> None:
    op_types = set(get_args(Op))
    assert set(HANDLERS) == op_types


def _codec_text() -> str:
    """The op codecs: ops/codec.py and the family codecs it delegates to (ops/*_codec.py)."""
    paths = [SRC / "ops" / "codec.py", *sorted((SRC / "ops").glob("*_codec.py"))]
    return "\n".join(path.read_text(encoding="utf-8") for path in paths)


def test_every_op_has_a_codec_entry() -> None:
    codec = _codec_text()
    missing = [
        op_type.__name__
        for op_type in get_args(Op)
        if f'"op": "{op_type.__name__}"' not in codec
        or f'kind == "{op_type.__name__}"' not in codec
    ]
    assert not missing, f"ops without a to_dict and a parse branch: {missing}"


def test_catalog_handlers_and_codec_name_the_same_ops() -> None:
    """ADR 0028: an op is sendable by agents exactly when it can be applied and serialized."""
    codec = _codec_text()
    to_dict = set(re.findall(r'"op": "(\w+)"', codec))
    parse = set(re.findall(r'kind == "(\w+)"', codec))
    handlers = {op_type.__name__ for op_type in HANDLERS}
    assert set(CATALOG) == handlers, "catalog keys differ from draft.dispatch.HANDLERS"
    assert to_dict == handlers, "op_to_dict branches differ from HANDLERS"
    assert parse == handlers, "_parse_op branches differ from HANDLERS"
    for name, spec in CATALOG.items():
        assert spec.name == name == spec.op_type.__name__


def test_every_catalog_field_has_a_description() -> None:
    for spec in CATALOG.values():
        names = [field.name for field in dataclasses.fields(spec.op_type)]
        assert list(spec.fields) == names, spec.name
        assert all(text.strip() for text in spec.fields.values()), spec.name
        properties = spec.params["properties"]
        assert isinstance(properties, dict)
        assert set(properties) <= set(names), spec.name


def test_every_catalog_example_validates_and_decodes() -> None:
    for spec in CATALOG.values():
        validate(spec.params, spec.example, spec.name)
        decoded = op_from_dict({"op": spec.name, **spec.example})
        assert type(decoded) is spec.op_type, spec.name


def test_catalog_produces_matches_what_apply_returns() -> None:
    for spec in CATALOG.values():
        returns_entity = spec.op_type not in _NO_PRODUCT
        assert returns_entity == (spec.produces == "entity"), spec.name


def test_draft_imports_point_down() -> None:
    violations: list[str] = []
    for name, rank in DRAFT_RANK.items():
        for imported in _apecad_imports(SRC / "draft" / f"{name}.py"):
            if imported.startswith("apeCAD.document") or imported.startswith(
                "apeCAD.scratchpad"
            ):
                violations.append(f"draft.{name} imports {imported}")
            parts = imported.split(".")
            if len(parts) == 3 and parts[1] == "draft" and parts[2] in DRAFT_RANK:
                if DRAFT_RANK[parts[2]] >= rank:
                    violations.append(f"draft.{name} imports same-or-higher draft.{parts[2]}")
    assert not violations, "\n".join(violations)


def test_draft_rank_covers_every_module() -> None:
    modules = {path.stem for path in (SRC / "draft").glob("*.py") if path.stem != "__init__"}
    assert modules == set(DRAFT_RANK)


# apeCAD.section is pure geometry and vocabulary beside draft/ (ADR 0024 decision 7): it sits
# below the handlers, so it may import only these.
SECTION_MAY_IMPORT = ("apeCAD.section", "apeCAD.geometry", "apeCAD.entities", "apeCAD.errors")


def test_section_imports_only_geometry_entities_and_errors() -> None:
    violations = [
        f"{path.relative_to(SRC).as_posix()} imports {imported}"
        for path in sorted((SRC / "section").glob("*.py"))
        for imported in sorted(_apecad_imports(path))
        if imported != "apeCAD"  # `from apeCAD import x` also yields the bare package
        and not any(
            imported == allowed or imported.startswith(f"{allowed}.")
            for allowed in SECTION_MAY_IMPORT
        )
    ]
    assert not violations, "\n".join(violations)


# apeCAD.section.templates expands parameters to a Plan (ADR 0040, stage C3-S1). A Plan names
# no entity and allocates no id, so the templates sit below draft/ beside section/layout.py
# and may import only these: not apeCAD.entities, draft/, ops/ or the document.
TEMPLATES_MAY_IMPORT = ("apeCAD.section", "apeCAD.geometry", "apeCAD.errors")


def test_section_templates_import_only_section_geometry_and_errors() -> None:
    paths = sorted((SRC / "section" / "templates").glob("*.py"))
    assert paths, "apeCAD/section/templates/ holds no modules"
    violations = [
        f"{path.relative_to(SRC).as_posix()} imports {imported}"
        for path in paths
        for imported in sorted(_apecad_imports(path))
        if imported != "apeCAD"
        and not any(
            imported == allowed or imported.startswith(f"{allowed}.")
            for allowed in TEMPLATES_MAY_IMPORT
        )
    ]
    assert not violations, "\n".join(violations)


def test_section_draft_sits_above_the_document() -> None:
    """`apeCAD.section_draft` wraps `Document` for the section-draft (ADR 0025), so nothing the
    document is built from may import it: not `document.py`, `draft/`, `section/` or `ops/`."""
    below = [SRC / "document.py", *(SRC / "draft").glob("*.py"), *(SRC / "section").glob("*.py")]
    below += [*(SRC / "ops").glob("*.py")]
    offenders = sorted(
        path.relative_to(SRC).as_posix()
        for path in below
        if any(name.startswith("apeCAD.section_draft") for name in _apecad_imports(path))
    )
    assert not offenders, f"these sit below apeCAD.section_draft: {offenders}"


def test_dxf_import_sits_above_the_document() -> None:
    """`apeCAD.dxf_import` replays its seed through `section_draft` (ADR 0042), so nothing the
    document, the section draft or the renderer is built from may import it."""
    below = [SRC / "document.py", SRC / "section_draft.py", *(SRC / "draft").glob("*.py")]
    below += [*SRC.glob("section/**/*.py"), *(SRC / "ops").glob("*.py")]
    below += [*(SRC / "render").glob("*.py")]
    offenders = sorted(
        path.relative_to(SRC).as_posix()
        for path in below
        if any(name.startswith("apeCAD.dxf_import") for name in _apecad_imports(path))
    )
    assert not offenders, f"these sit below apeCAD.dxf_import: {offenders}"


def test_only_the_dxf_reader_and_writer_name_ezdxf() -> None:
    """ezdxf is the `dxf` extra's: `render/dxf.py` writes with it and `dxf_import.py` reads
    with it (ADR 0034, 0042). The pure core `section/dxf_seed.py` never names it."""
    allowed = {"render/dxf.py", "dxf_import.py"}
    naming = sorted(
        path.relative_to(SRC).as_posix()
        for path in SRC.rglob("*.py")
        if "ezdxf" in path.read_text(encoding="utf-8")
    )
    assert set(naming) <= allowed, f"only {sorted(allowed)} may name ezdxf: {naming}"


def test_core_never_imports_the_scratchpad() -> None:
    offenders = [
        path.relative_to(SRC).as_posix()
        for path in SRC.rglob("*.py")
        if "scratchpad" not in path.relative_to(SRC).parts
        and path.name != "__main__.py"  # `python -m apeCAD` launches the scratchpad
        and any(name.startswith("apeCAD.scratchpad") for name in _apecad_imports(path))
    ]
    assert not offenders, f"the document layer must not depend on the web client: {offenders}"
