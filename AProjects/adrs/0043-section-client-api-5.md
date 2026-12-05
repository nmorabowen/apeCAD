# ADR 0043 — Section client API 5: an embeddable drawing engine with events, host keys and themes

**Status:** Proposed (prototype), 2026-12-04. Written on branch `proto/api5` for apeSection's
prototype (its `docs/proto/arch/TARGET.md`, owner rulings of 2026-12-04: "apeCAD owns the
drawing interaction; apeSection only calls its client"). The owner accepts or rejects it when
the branch lands; until then nothing here is in force on `main`. This record covers the first
two API 5 features, `engine` and `theme`; `selection`, `grips`, `modify`, `osnap` and
`annotations` follow as errata to it.

Builds on [ADR 0026](0026-section-transport-and-client.md) (the client and its transport, and
Errata 3: log transactions and transport v2), [ADR 0023](0023-module-boundaries.md) (the
600-line budget), [ADR 0031](0031-ape-design-system.md) §1.1 (colour roles, no raw hex) and
[ADR 0038](0038-visual-and-contrast-gates.md) (contrast and CVD gates).

## Context

Client API 4 (`static/section/apecad-section.js::create`) has methods and one callback
(`onChange`). A host that draws its own frame (apeSection's command line, status bar and tool
strip; apeSteel next) could only drive it by observing the client's hidden prompt and readout
with `MutationObserver`s, typing into its hidden command input with synthetic `Enter` and
`Escape` key events, and reading tool state from prompt text with regular expressions; it
mirrored the view transform by repeating `canvas2d.js::createViewport`'s math on the same
canvas events; and it could not darken the canvas, whose colours were `PALETTE`'s literals.
`create()` itself was 591 lines, nine short of the budget.

## Decision

1. **`create()` is split into modules** (each under 600 lines): `emitter.js` (events),
   `embed-options.js` (the new options), `session.js` (commands, the prompt payload, the view),
   `gestures.js` (what a point does in each tool, moved unchanged), `section-theme.js` (roles),
   and `dom-kit.js::fillPanels` and `drafting.js::cursorPoint` (moved unchanged).
2. **API 5 is additive behind `API_FEATURES`**, a frozen list (`["engine", "theme"]` here) a host
   checks before it calls a feature. `API_VERSION` stays 4 until the last feature lands. With no
   new option the client is API 4's: its suites pass unmodified, and a transport v1 request is
   sent and answered byte for byte as before.
3. **Feature `engine`.**
   - `create` options: `chrome {toolbar, sidebar, prompt, commandLine, statusRow}` (all five off:
     the root is `apecad-section-bare` and the canvas fills the host's box); `keys: "host"` (no
     key listener, no `tabIndex`, no button takes the focus; the host routes keys); `lengthUnit`
     (`mm`, `cm`, `m`, `in`: prompts, the readout and bare typed numbers; a typed unit still
     wins; storage stays mm); `drafting {gridStepMm, gridOn, gridSnap, ortho}`; `confirm({code,
     title, message, danger})` resolving a boolean, asked before Explode (`EXPLODE_TEMPLATE`).
   - Methods: `on(event, fn)` returning `off` (an unknown event is refused by name);
     `commands()` (`{name, title, options}`); `command(name)` (false when unknown); `input(text |
     {point: [x_mm, y_mm]} | {option})`; `finish()`; `cancel()`; `getView()`, `setView({scale,
     panX, panY})`, `fitView()`; `getDrafting()`, `setDrafting(patch)`; `getParam(key)` (a tool param by name, e.g.
     `thickness_mm` after a typed `t`); `applyOps(ops, {label})`.
   - Events: `prompt {command, title, text, step, expects (none, pick, point, point-or-distance or
     length), options [{key, label}], inProgress,
     points, pointsMm, canFinish}`; `command {name, title, phase: start|end, ended: finished|cancelled}`;
     `cursor {world, snap {mode, id}}` (`world: null` off the canvas); `view {scale, panX, panY,
     width, height}`; `drafting` (the drafting object); `message {level: info|error, text,
     code}`; `transaction {kind: apply|undo|redo, label, ops, created_ids, revision}`;
     `contextmenu {x, y, world, hit}` for a right-click with nothing in progress. With
     `keys: "host"` a right-click whose default the host prevented is the host's alone.
   - **One user action is one transaction.** `applyOps` sends one `{transport_version: 2,
     action: "apply", ops, label}` to a transport that says `transportVersion: 2` (ADR 0026
     Errata 3), and a tool's commit goes the same way, labelled with the tool's name. A transport
     that does not say so gets the ops one by one, as API 4 (`transaction: false` in the reply).
     `httpTransport(url, {transportVersion: 2})` opts in; `httpTransport(url)` stays v1.
4. **Feature `theme`.** Every `PALETTE` key is the role `--apecad-<kebab key>` and every overlay
   role `--<role>` is `--apecad-<role>` (`THEME_ROLES`). The client reads them off its root at
   `create` and at `setTheme(null)`; `create({theme})` and `setTheme(tokens)` set roles by name
   over the page's (an unknown role is refused). A role the page does not define falls back to
   `PALETTE` / `OVERLAY_TOKENS`, so with none the pixels are API 4's. `canvas2d.js` ships the
   dark tables `PALETTE_DARK` and `OVERLAY_TOKENS_DARK` (the carbon canvas of ADR 0031 §1.4),
   `DARK_THEME` exports them as roles, and `section.css` sets them under
   `[data-apecad-theme="dark"]`. Every ink role passes ADR 0038 on both canvases
   (`tests/js/section-theme.test.mjs`): 2.2:1 for strokes, 4.5:1 for text, 0.055 OKLab for the
   semantic pairs under normal, protan and deutan vision.

## Alternatives rejected

- **Events only, the host keeps its overlay** (a point-resolver or paint hook): two snap engines
  and two hit tests, the fork ADR 0026 rejected; apeSteel would rebuild it all.
- **A new `API_VERSION` per feature**: a host that needs one feature would be refused by a
  version check meant for another. One feature list, one final bump.
- **Dark colours read from the host only**: every host would copy the same values and none would
  be held to ADR 0038; apeCAD ships and gates them.

## Consequences

- A host never reads the client's DOM, never sends it synthetic input and never parses its text.
- `apeSection` drops its hidden-DOM bridge, its prompt regexes and its typed-unit converter;
  the view mirror becomes a copy of the `view` event.
- The `prompt` text and `message` text are the person's words; hosts must not parse them.
- Tests: `tests/js/section-api5.test.mjs` (engine), `tests/js/section-theme.test.mjs` (theme);
  every API 4 suite unmodified.

## Errata 1 — feature `osnap` (Proposed (prototype), 2026-12-04)

apeSection's prototype re-did the drafting aids over the client: it stopped real mouse moves,
sent synthetic ones at the point it had resolved, typed each click to the client as `x,y`,
forced the client's grid snap and ortho off, and re-derived the hoop bend to seat bars
(`aids/geom.ts::hoopSeats`), so section geometry was placed in apeSection, against ADR 0026's
single snap engine. Its owner ruled that apeCAD owns the drawing interaction (TARGET.md, D-rulings
of 2026-12-04). Its snap cases were ported to `tests/js/section-osnap-geom.test.mjs` before the
code moved; they are the oracle.

1. **`API_FEATURES` gains `osnap`**: `["engine", "theme", "osnap"]`.
2. **One resolver for every tool** (`osnap.js`, pure; `osnap-session.js`, the client's state):
   the running modes endpoint, midpoint, center, quadrant, intersection, perpendicular and
   nearest; the section's bar centre and cover guide; the hoop corner seat (in the bend, along
   the outward bisector, `c + u·(r − rn)`) and hoop leg seat (`Ø/2 + hoop Ø/2` inside the leg's
   centreline) of a bar being placed tangent inside a hoop. Order: an override, the running
   snap, object snap tracking, polar, the grid, ortho. Draw, bar, bar row, hoop, crosstie,
   cover, edge bars and wall legs all take their points from it. A click whose override found
   nothing is refused (`OSNAP_NOT_FOUND`); a bar on a hoop corner seat already holding its
   corner bar is refused (`BAR_OCCUPIED`).
3. **Drafting keys**: `drafting` / `setDrafting` take `osnap {on, modes}`, `polar {on,
   incrementDeg}` (0 < increment ≤ 90) and `otrack` (boolean), refused by name otherwise. The
   first of them a host sets switches the resolver on; before that the client snaps as API 4,
   byte for byte. Ortho on turns polar off and polar on turns ortho off (AutoCAD's rule); both on
   in one patch is refused. `getDrafting` and the `drafting` event carry the three keys once on.
   With `keys: "client"`, F3, F10 and F11 toggle them.
4. **Overrides**: `input("END" | "MID" | "CEN" | "QUA" | "INT" | "PER" | "NEA" | "BAR" | "CVG" |
   "HCO" | "HLE")` (or the mode's label) sets a one-shot override for the next point; `NON`
   clears it; `osnapOverride(text)` does the same for a host's own command and answers `{ok,
   override}`. `OSNAP_MODES` exports `{mode, label, key}` in AutoCAD's order: hosts show
   `label`, never `mode`.
5. **Tracking**: polar from the previous point, and object snap tracking from points acquired by
   hovering a snap ~0.45 s (again: released; seven at most; cleared when the command ends). A
   bare typed length goes along the polar ray from the previous point, or along a tracking ray
   from its acquired point.
6. **Events**: with the resolver on, `cursor` is `{world, snap {mode, ids} | null, tracking
   {guides [{from, angleDeg}], polar {angleDeg, distanceMm} | null, acquired [{point, mode}]} |
   null, override, tip}`; `tip` is the tooltip the client draws. `ids` are the entities the snap
   came from. Off, the API 4/5 `{world, snap {mode, id}}` stays.
7. **Drawn by the client** (`osnap-paint.js`): AutoCAD's marker of each mode, the dotted guides,
   a cross on each acquired point and the tooltip, in the canvas roles (`snap`, `ghost`, `bg`,
   `axis`, `concreteEdge`), so `theme` applies.
8. **`getPoint({from, barDiameterMm})`** (AutoLISP's `getpoint`): a host's own command asks
   for one point; the next click resolves it with the same snaps, polar and tracking (the hoop
   seats with `barDiameterMm`) to `{point, raw, snap, typed}`, a typed point (`input(text)`,
   `input({point})`) to the same, and `cancel()` to `null`. The client applies nothing for it.
9. **`setConstructionLines([{through, angle}])`**, interim: a host's construction lines are
   snapped to (intersection, nearest, perpendicular, tracking). It goes when construction lines
   become document entities (feature `annotations`).

Not done: no point-resolver or paint hook for hosts (rejected above). Tests:
`tests/js/section-osnap-geom.test.mjs` (the ported oracle), `tests/js/section-osnap.test.mjs`
(the client); the API 5 suite's feature list and its `osnap: true` refusal follow this erratum.

## Errata 2 — features `selection`, `grips` and `modify` (Proposed (prototype), 2026-12-04)

apeSection's prototype picked, boxed, cycled, drew grips and ran Move, Copy, Rotate, Mirror and
Erase over the client in its own canvas layer (`selection.ts`, `selectionLayer.ts`,
`modify.ts`), hit-testing section geometry the client already held. Its owner ruled that apeCAD
owns the drawing interaction (TARGET.md, wave 4). Its cases were ported first to
`tests/js/section-selection.test.mjs`, verbatim; they are the oracle of `selection.js`.

1. **`API_FEATURES` gains `selection`, `grips` and `modify`**, in that order; `EVENTS` gains
   `selection`. They are on with `create(..., {selection: true})` only (anything but a boolean is
   refused by name); without it the client is API 4's, byte for byte, and `selection` never fires.
2. **Picking, AutoCAD's way** (`selection.js`, pure; `select-session.js`): a click takes the one
   object under the cursor on its own (bar > crosstie > hoop > spiral > cover guide > wall leg >
   face where marks overlap); Shift+click adds or removes; a drag left to right is a window
   (wholly inside; solid, role `selected`), right to left a crossing (touching; dashed, the new
   role `crossing`, `--apecad-crossing`); Shift+Space (`cycle()`) moves through the candidates
   under the cursor and the `cursor` event carries `pick {index, count, id, kind, label, text}`,
   `text` the "1 of N · Bar Ø20 · Shift+Space: next" chip the client draws. A template is taken
   whole only on purpose: a double-click on a part, or `setSelection([templateId])`; a
   double-click on the concrete takes the whole section (`whole: true`).
3. **The `selection` event** `{ids, items [{id, kind, label, template_id}], whole, cause}`, cause
   `user` (a person picked) or `edit` (an edit removed or exploded what was selected).
   `getSelection()`, `setSelection(ids | {whole: true})` and `selectBy({all} | {kind} |
   {similar})` answer the same payload (cause `host`, plus `missing` ids) and never emit, so a
   host that mirrors the selection never loops. Ctrl+A is `selectBy({all})` for a person.
4. **Grips** on bar centres, face corners, hoop corners (and leg midpoints, a diamond) and
   crosstie ends. A press takes the grip into the `stretch` command (its `command` start event):
   a drag places it where the button is let go, a click keeps it for the next click or a typed
   `@dx,dy`; snaps, ortho and tracking run from the grip. Bars and corners move by `Translate`;
   hoop and crosstie grips re-route the tie by `SetTieBars` through the bar they land on, and off
   every bar nothing changes ("A hoop corner must sit on a bar: nothing changed."). A right-click
   on a hoop corner grip names it in the `contextmenu` payload's `grip`; `removeVertex(grip)`
   removes that corner.
5. **Modify commands** `move`, `copy`, `rotate`, `mirror`, `erase`, `array` (in `commands()`
   with the feature): noun-verb on the selection, else "Select objects" then Enter; AutoCAD-style
   prompts ("Move: Base point", "Second point … [Exit]", "Number of items <3>"), typed angles and
   counts; a rubber band of the objects where they would go. Each edit is ONE transaction. A
   template moved whole moves by its `center_mm` (`EditSectionTemplate`) and stays a template;
   any other edit of a template or its part asks `confirm({code: "EXPLODE_TEMPLATE"})` once and
   explodes it first in the same transaction (a copy of a part does not break it).
6. **Erase** (and Delete): `Delete{entity_ids, keep_parts: true}`, the picked objects and only
   them. What else goes (the hoop a deleted bar was a corner of) is named first in
   `confirm({code: "DELETE_DEPENDENTS"})`; without a `confirm` the client refuses by name and
   deletes nothing.
7. **Hoops and crossties by points**: with the feature and transport v2, a hoop or crosstie
   pick off every bar is a seat; the commit places a bar of the current bar size at each seat
   and the tie through them in ONE transaction, referring to the new bars as `{"$created": k}`
   (k the index of an earlier op of the same `apply`; `catalog.apply_all` resolves it on a trial
   copy and the log keeps plain ids), and says so ("Hoop Ø12 placed with 4 corner bars Ø20").
   A hoop closes with `c` too. HP with three or more bars selected and CT with two place at once.

Not done: construction lines and dimensions (the host's aids) are not click-selectable until
feature `annotations`. Tests: `tests/js/section-selection.test.mjs` (the ported oracle),
`tests/js/section-select.test.mjs` (the client), `tests/test_created_refs.py` (the references).

## Errata 3 — feature `annotations` (Proposed (prototype), 2026-12-04)

The client side of [ADR 0044](0044-annotations-as-document-entities.md).

1. **`API_FEATURES` gains `annotations`.** `API_VERSION` and `CLIENT_API_VERSION` become 5. The
   scene's `construction_lines` and `dimensions` make up the Construction layer: construction
   lines dash-dot across the canvas (role `legAxis`), dimensions with extension lines, arrows
   and their value in the client's `lengthUnit` (role `originGlyph`).
2. **Commands** (with `modify`, in `commands()`): `xline` (a point and through points, or
   Hor/Ver/Ang/Offset), `offset` (a distance or Through, a construction line or a face edge, the
   side), `dist`, `measuregeom` (Distance/Radius/Area), `dimlinear`, `dimaligned`, `dimradius`,
   `dimdiameter`. Points come from the same resolver (snaps, polar, tracking, typed). A
   dimension end snapped to a bar centre or a point is anchored to it. Each line or dimension
   placed is ONE transaction; Distance and Measure only report.
3. **Picked, moved and erased by the same selection** (kinds `xline` and `dimension`), and
   **osnap targets**: endpoints and intersections of construction lines and of dimension
   segments.
4. **`setLayers({construction: bool})` and `getLayers()`** show or hide the layer, as view state.
   A hidden layer is neither drawn, snapped to nor picked.
5. **Removed: `setConstructionLines`.** It was added in Errata 1 for apeSection's own aids and
   is replaced by the document's construction lines. Its only consumer, apeSection's prototype,
   moves in the same wave. API 4 consumers never had it.

Tests: `tests/js/section-annotate.test.mjs`, `tests/js/section-osnap.test.mjs` (the snapped
construction-line case now reads the scene).

## Errata 4 — seats at the bar's size, one-shape commands, a free dimension location (Proposed (prototype), 2026-12-04)

Fixes from the API 5 engineer drive (apeSection `desktop/tools/engineer-drive.mjs`). Additive:
without `selection: true` and an `osnap` drafting key nothing changes, and API 4 is untouched.

1. **A bar's seat on a cover guide is at the bar's own size.** While a bar is being placed (Bar,
   Bar row, a hoop or crosstie by points), the guide's bar-centre ring is the one for that bar:
   the guide's own ring when the sizes match, else its cover ring moved inward by
   `tie + bar / 2` with mitred corners (`osnap.js::insetRing`, the rule `SetCover` uses; the tie
   is the hoop's for a hoop or crosstie, else the guide's). Snap geometry only: the guide and
   the document are unchanged. Before, Ø20 bars drawn hoop-first on a guide set for Ø16 sat
   58 mm in, leaving 38 mm of cover.
2. **A guide's corner is sticky for a seat pick.** For the same tools a cover guide's corner
   captures the cursor from twice the aperture, ahead of a point on its edges, and a hoop's corner seat goes
   ahead of every other point in the aperture (so "a bar is already here" still holds at an
   occupied corner). A ring for another bar size is a cover snap only, never endpoints. Before, a click about 6 mm from a corner took the nearest point on the
   edge and skewed the hoop. While a bar of another size than the guide's is placed, the guide's
   own bar-centre ring offers no point at all (no endpoint, no cover point), and the seat ring's
   corner ranks ahead of any endpoint: before, a click on the Ø16 guide's corner while Ø20 corner
   bars were placed by points took that corner as "Endpoint" and the hoop sat 2 mm into the cover.
3. **Rectangle and Circle end after one shape** with feature `modify`, as AutoCAD's RECTANG and
   CIRCLE do (`command` event `phase: "end"`, `ended: "finished"`). Without the feature the
   tool stays armed, as in API 4.
4. **A dimension's location is a free point.** At "Dimension line location" no perpendicular,
   polar, tracking ray or ortho is taken from the extension line origins; object snaps and the
   grid still apply. Before, hovering a construction line pulled the location onto the
   perpendicular foot from the second origin.

Tests: `tests/js/section-seats.test.mjs`.

## Errata 5 — the length unit changes in place; ft (Proposed (prototype), 2026-12-04)

From apeSection's polish round. Additive: `create` without `lengthUnit` and API 4 are unchanged.

1. **`setLengthUnit(unit)`** and **`getLengthUnit()`**. The unit a person reads and types
   (prompts, the readout, the grid step, dimension text, typed input) changes without
   recreating the client: the scene, the view, the selection and a command in progress stay.
   The document and every op stay in mm. An unknown unit is refused by name and the unit in
   force is kept. Before, a host whose display unit changed had to dispose and recreate the
   client.
2. **`ft`** (304.8 mm) joins mm, cm, m and in, for `lengthUnit`, `setLengthUnit` and a unit
   typed after a number (`2 ft`).

Tests: `tests/js/section-length-unit.test.mjs`.

## Errata 6 — a bar's steel and a circular tie are editable (Proposed (prototype), 2026-12-04)

From apeSection's polish round (Properties edits every part through `section_apply`). Additive:
an op that was accepted before does exactly what it did; only ids that were refused are now
taken.

1. **`SetMaterial` names a bar's steel.** A bar id sets `bars[].material`, as a face id sets a
   face's material. Before, a bar's steel could only be named when the bar was added.
2. **`SetTransverse` sizes and spaces a circular tie.** A spiral's or circular hoop's
   `designation` (its diameter follows, ADR 0024 P12) and its pitch, given as `spacing_mm`.
   Hooks, and the crosstie hook detail, are refused on a circular tie by name.

Tests: `tests/test_section_edit_steel.py`.

## Errata 7 — features `pickfilter` and `query` (Proposed (prototype), 2026-12-05)

From apeSection's selection design (`docs/proto/select/TARGET.md` §2.1, wave S1): a structural
engineer filters what a click may take, selects by property and selects similar objects, and
the host must not walk the scene to do it (apeSection ADR-0001, TARGET D3). Additive: with the
filter at All and no new form called, every API 5 answer and event is what it was (the only
test changed is the frozen `API_FEATURES` list). Both features are on with `selection: true`.

1. **`API_FEATURES` gains `pickfilter` and `query`**, in that order. `API_VERSION` stays 5.
2. **The pick filter** (`select-filter.js`, pure). A host names classes, never layers:
   `bar` (bar), `hoop` (hoop), `crosstie` (crosstie), `circular` (circular-tie), `face`
   (concrete, steel), `opening` (void), `leg`, `cover`, `xline`, `dimension`.
   `setPickFilter(classes | null) -> {classes, all}` (every class is All, stored as null; an
   unknown class is refused by name; `[]` takes nothing) and `getPickFilter()`. It is view state:
   it changes no selection and no document, sends nothing, emits nothing and moves no snap.
   Honoured by a click, the hover and its `pick` chip, Shift+Space, a double-click (with a filter
   it takes the template's or section's parts that pass, one by one, never the template or
   `whole`), a window, a crossing, a modify command's picks, Ctrl+A and `selectBy` `{all}`,
   `{similar}`, `{invert}`. Not by `setSelection`, `{kind}`, `{where}`, `{related}`,
   `{previous}`, grips or the object snap. With a filter set, the `selection` payload carries
   `filtered`, how many objects the filter left out of that pick, and a person's pick that the
   filter emptied is emitted even when the selection did not change (so a host can say "Nothing
   picked: the pick filter is Bars only"). At All the payload has no `filtered` key.
3. **`selectBy` forms** (`select-query.js`, pure). Every form takes `mode` `replace` (default),
   `add` (union) or `remove` (difference) and answers the payload plus `found`, how many objects
   the form found; none emits.
   - `{similar: true, match?}`: the kind always matches; `match` lists `size`, `material`,
     `layer`, `template`, `spacing`, `hooks`, `role` (a property a kind lacks is skipped).
     Without `match`, the answer as before (bars by size, templates by kind, other kinds whole).
   - `{invert: true}`: everything the filter lets through but the selection (a selected template
     stands for its parts).
   - `{previous: true}`: the set the last change replaced or cleared (one level).
   - `{related: "held" | "holding" | "template"}`: the bars the selected hoops, crossties and
     circular ties hold; the ties that hold the selected bars; every drawn part of the selected
     objects' templates.
   - `{where: {kinds?, all: [{prop, op, value}]}}`, ops `= != < <= > >= in between`, lengths in
     mm, every row must hold. Properties: bar `size`, `material` (null = the section's default
     bar steel), `role` (`corner`: in a hoop's `bar_ids`; `intermediate`: inside a hoop or a
     circular tie, not a corner; `web`: in neither, inside a wall leg; `free`), `tied` (a hoop
     corner, a crosstie end, or inside a circular tie), `template`, `x_mm`, `y_mm`, `inside` (a
     face id); hoop and crosstie `size`, `spacing_mm`, `hooks`, `template`; circular `size`,
     `spacing_mm` (its pitch), `template`; face `role` (`outline` or `opening`), `material`,
     `template`; leg and cover `template`; template `template`; all drawn kinds `layer`. A
     property a kind lacks excludes that kind. Without `kinds`, every drawn kind but templates.
4. **`query(where) -> {ids, count, by_kind}`**: read-only, the same objects as
   `selectBy({where})`. **`queryFields(kind) -> [{prop, type, values: [{value, count}]}]`**,
   type `text`, `bool`, `length` (mm) or `face` (a face id): a Quick select dialog's choices.
5. **`pickAt(clientX, clientY, {kinds?, show?}) -> {id, kind} | null`**: the object a drop at a
   client point lands on, by the filter or, when given, by `kinds` instead; `show: true` paints
   it as the hover; `pickAt(null)` clears that hover. No event, no request.

Not done here: the `contextmenu` payload's `hit` is still the unfiltered `hitTestSection` (the
click it selects first honours the filter); colour by material (`tint`, wave S3).
Tests: `tests/js/section-pickfilter.test.mjs`, `tests/js/section-query.test.mjs`, on
`tests/fixtures/section_select/scene.json`, which `tests/test_select_scene_fixture.py` keeps equal
to what apeCAD's `scene_payload` says (`python tests/_select_scene.py` writes it).

## Errata 8 — feature `tint` and the material ops (Proposed (prototype), 2026-12-05)

For apeSection's one-step material assignment (its `docs/proto/select/TARGET.md` §2.1, §2.2,
wave S3). Additive: `API_VERSION` stays 5, API 4 consumers and transport v1 are unchanged, and
with no tint set the pixels are API 5's.

1. **`API_FEATURES` appends `tint`**, on with `create`'s `selection: true`. `setTint({groups:
   [{names, unnamed?, swatch}]} | null) -> {counts, unmatched}` and `getTint() -> {groups,
   counts, unmatched} | null` (`tint-feature.js`, painted by `tint-paint.js`). apeCAD knows
   names only, never materials: the host groups the drawn material names (by what each is bound
   to) and gives each group a swatch 0 to 7. A concrete or steel face and a bar take their
   group's swatch; `unnamed: true` takes the bars that name no steel (the section's default);
   ties, guides, voids and annotations are never tinted. `counts[i]` is how many drawn objects
   group i takes, `unmatched` how many faces and bars none takes. A name in two groups, two
   `unnamed` groups, a swatch outside 0..7 or any other key is refused by name. The tint is view
   state: no request, no event, no revision, the selection and snap candidates unchanged. A
   shown results overlay suspends it (the tint comes back when the overlay goes).
2. **Eight canvas roles `tint0..7`** (`--apecad-tint0..7`), on paper and dark (`canvas2d.js`,
   `section.css`). Each passes ADR 0038's 2.2:1 stroke contrast on its canvas; every two are
   0.055 OKLab apart for normal vision, and each and the next (the order a host hands them out)
   for protan and deutan vision. All eight are not CVD-distinct pairwise: a legend names each
   group, so colour is never the only cue.
3. **`ClearBarMaterial{entity_ids}`** (`ops/material_ops.py`, `draft/materials.py`): bars back
   to the default bar steel (`material` null), so a reset bar's draft equals a never-named
   twin's. Anything but a bar is refused, nothing changed. A template's bar is refused by the
   template lock as any other edit of a child. `SetMaterial` keeps its schema.
4. **`SetTemplateMaterial{template_id, param, material}`**, `param` one of `material`,
   `bar_material`, `steel_material`: the template's params with that one set (null removes it;
   a required one is then refused by the template's own expansion, as is a param the template
   does not take), expanded again, and the new names written into its face and bar children in
   place. The template, its children and every id survive, so a law aimed at its core or cover
   keeps its target; the drawing equals a template added with that param from the start. The
   handler keeps the lock's rule itself (only the template's own children change, and only their
   material), so `dispatch.apply_op` does not run the op-agnostic lock check on this op.

Tests: `tests/js/section-tint.test.mjs`, `tests/test_section_material_ops.py`; the hostile-op
fuzz of `tests/test_section_template_lock.py` compares a template's children with their material
names left out after `SetTemplateMaterial`, on purpose.
