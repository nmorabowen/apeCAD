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
