"""The Construction layer of a plan render (ADR 0044): construction lines and dimensions.

`construction_svg` is one `<g class="construction">` group, drawn last on the `top` view: the
construction lines (dash-dot, clipped to the image) when `annotations` is "all", and the
dimensions (extension lines, the dimension line with its arrows, the value in `length_unit`)
when it is "all" or "dimensions". Nothing when the document holds none, so a render without
annotations is byte for byte what it was. It never moves the fit.
"""

from __future__ import annotations

import math
from collections.abc import Mapping

from apeCAD.annotations import construction_item, dimension_item
from apeCAD.entities import ConstructionLine, Dimension, Entity, EntityId
from apeCAD.render.style import BLUE, DARK_GREY
from apeCAD.render.svg import FONT, Viewport, num
from apeCAD.render.views import View

ANNOTATION_MODES = ("all", "dimensions", "none")
LENGTH_UNITS = {"mm": 1.0, "cm": 10.0, "m": 1000.0, "in": 25.4}
ARROW_PX = 7.0
GAP_PX = 2.0
OVERSHOOT_PX = 3.0
P = tuple[float, float]


def length_text(mm: float, unit: str) -> str:
    """`400 mm`, `40 cm`, `0.4 m`, `15.75 in`: at most 2 decimals, trailing zeros dropped."""
    value = mm / LENGTH_UNITS[unit]
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return f"{'0' if text == '-0' else text} {unit}"


def construction_svg(
    entities: Mapping[EntityId, Entity],
    view: View,
    viewport: Viewport,
    annotations: str = "all",
    length_unit: str = "mm",
) -> str:
    if view.name != "top" or annotations == "none":
        return ""
    ordered = [entities[i] for i in sorted(entities)]
    lines = [e for e in ordered if isinstance(e, ConstructionLine)] if annotations == "all" else []
    dims = [e for e in ordered if isinstance(e, Dimension)]
    if not lines and not dims:
        return ""
    out = ['<g class="construction" data-layer="Construction" fill="none" stroke-width="1">']
    for line in lines:
        seg = _clipped(viewport, construction_item(line))
        if seg is not None:
            (x1, y1), (x2, y2) = seg
            out.append(
                f'<line data-id="{line.entity_id}" x1="{num(x1)}" y1="{num(y1)}" x2="{num(x2)}" '
                f'y2="{num(y2)}" stroke="{DARK_GREY}" stroke-dasharray="10 4 2 4"/>'
            )
    for dim in dims:
        out.append(_dimension(viewport, dimension_item(entities, dim), length_unit, dim.entity_id))
    out.append("</g>")
    return "".join(out)


def _xy(value: object) -> P:
    if isinstance(value, list | tuple) and len(value) == 2:  # pyright: ignore[reportUnknownArgumentType]
        x, y = value  # pyright: ignore[reportUnknownVariableType]
        return (float(x), float(y))  # pyright: ignore[reportUnknownArgumentType]
    return (0.0, 0.0)


def _clipped(viewport: Viewport, item: Mapping[str, object]) -> tuple[P, P] | None:
    (u0, v0), (u1, v1) = viewport.extents_mm()
    through = _xy(item["through_mm"])
    a = math.radians(float(item["angle_deg"]))  # pyright: ignore[reportArgumentType]
    d = (math.cos(a), math.sin(a))
    reach = math.hypot(u1 - u0, v1 - v0) + math.hypot(
        through[0] - (u0 + u1) / 2, through[1] - (v0 + v1) / 2
    )
    p = (through[0] - d[0] * reach, through[1] - d[1] * reach)
    q = (through[0] + d[0] * reach, through[1] + d[1] * reach)
    return viewport.to_px(p), viewport.to_px(q)


def _arrow(tip: P, toward: P) -> str:
    dx, dy = toward[0] - tip[0], toward[1] - tip[1]
    n = math.hypot(dx, dy) or 1.0
    ux, uy = dx / n, dy / n
    bx, by = tip[0] + ux * ARROW_PX, tip[1] + uy * ARROW_PX
    w = ARROW_PX * 0.3
    pts = [tip, (bx - uy * w, by + ux * w), (bx + uy * w, by - ux * w)]
    points = " ".join(f"{num(x)},{num(y)}" for x, y in pts)
    return f'<polygon points="{points}" fill="{BLUE}" stroke="none"/>'


def _seg(p: P, q: P) -> str:
    return f'<line x1="{num(p[0])}" y1="{num(p[1])}" x2="{num(q[0])}" y2="{num(q[1])}"/>'


def _ext(foot: P, end: P) -> str:
    """An extension line from near the measured point past the dimension line (pixels)."""
    dx, dy = end[0] - foot[0], end[1] - foot[1]
    n = math.hypot(dx, dy)
    if n <= GAP_PX:
        return ""
    ux, uy = dx / n, dy / n
    return _seg(
        (foot[0] + ux * GAP_PX, foot[1] + uy * GAP_PX),
        (end[0] + ux * OVERSHOOT_PX, end[1] + uy * OVERSHOOT_PX),
    )


def _text(at: P, text: str, angle_deg: float = 0.0) -> str:
    turn = angle_deg if -90.0 < angle_deg <= 90.0 else angle_deg - 180.0
    rotate = (
        f' transform="rotate({num(turn)} {num(at[0])} {num(at[1])})"' if abs(turn) > 1e-6 else ""
    )
    return (
        f'<text x="{num(at[0])}" y="{num(at[1] - 3.0)}" {FONT} fill="{BLUE}" stroke="none" '
        f'text-anchor="middle"{rotate}>{text}</text>'
    )


def _dimension(
    viewport: Viewport, item: Mapping[str, object], unit: str, entity_id: EntityId
) -> str:
    a, b, at = _xy(item["a_mm"]), _xy(item["b_mm"]), _xy(item["at_mm"])
    kind = str(item["kind"])
    value = float(item["value_mm"])  # pyright: ignore[reportArgumentType]
    px = viewport.to_px
    body: list[str] = []
    if kind in ("radius", "diameter"):
        far = (2 * a[0] - b[0], 2 * a[1] - b[1]) if kind == "diameter" else a
        body += [_seg(px(far), px(b)), _seg(px(b), px(at)), _arrow(px(b), px(far))]
        if kind == "diameter":
            body.append(_arrow(px(far), px(b)))
        word = "Ø" if kind == "diameter" else "R"
        body.append(_text(px(at), f"{word} {length_text(value, unit)}"))
    else:
        if kind == "linear" and item.get("axis") == "y":
            p, q = (at[0], a[1]), (at[0], b[1])
        elif kind == "linear":
            p, q = (a[0], at[1]), (b[0], at[1])
        else:
            ux, uy = b[0] - a[0], b[1] - a[1]
            n = math.hypot(ux, uy) or 1.0
            nx, ny = -uy / n, ux / n
            s = (at[0] - a[0]) * nx + (at[1] - a[1]) * ny
            p, q = (a[0] + nx * s, a[1] + ny * s), (b[0] + nx * s, b[1] + ny * s)
        pp, qq = px(p), px(q)
        body += [_ext(px(a), pp), _ext(px(b), qq), _seg(pp, qq), _arrow(pp, qq), _arrow(qq, pp)]
        mid = ((pp[0] + qq[0]) / 2, (pp[1] + qq[1]) / 2)
        body.append(
            _text(
                mid,
                length_text(value, unit),
                math.degrees(math.atan2(qq[1] - pp[1], qq[0] - pp[0])),
            )
        )
    return f'<g data-id="{entity_id}" data-kind="dimension" stroke="{BLUE}">{"".join(body)}</g>'
