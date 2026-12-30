# Prototype Dock & Map — Execution Notes

- **Branch:** `feat/prototype-dock-map-adr-execution-20261230`
- **Base:** `main` at `0c92afa635d9d9b27baaa6e84d728f34098afb5b`
- **Status:** Draft implementation; not merged.
- **Reference ADR:** `docs/decisions/FOLIO_PROTOTYPE_DOCK_AND_MAP_ARCHITECTURE.md`

## Verified baseline before implementation

PR #56 (`fix/prototype-workspace-render-gate`) was merged into `main`, but the required green-CI gate was not met in the first audit of this branch.

- Verification run `52774213963`, job `163346476729`: TypeScript, lint, isolated React DOM runtime, Curvature unit/.flop/export regression, selected Chromium Canvas regressions, production build, and bundle audit passed. The full `Run tests` step failed.
- Deploy run `52774213726`, job `163346608362`: full suite failed; Cloudflare Pages deployment check passed.
- The seven reported browser failures included six toolbar interactions intercepted by the global Inspector heading and one independent Transform V2.3 child component rendered-height ratio failure (`0.26897596` vs expected `0.25`).

The branch fixes Inspector header hit-testing by making non-control header chrome pointer-transparent while keeping header buttons interactive. The separate Transform ratio issue is not silently treated as resolved; it remains a baseline verification item pending a fresh run.

## Implementation in this branch

### Stage 1 — Model and command path

- Added `PrototypeStateDef.parentStateId` and `PrototypeScopeAST.schemaVersion: 1 | 2`; global `.flop` `formatVersion` remains unchanged.
- v2 validator requires a present `parentStateId` on every state, valid same-scope parent reference, root initial state, and acyclic parent graph.
- Added pure tree helpers for v1 normalization, breadcrumb derivation, subtree enumeration, reparent guard, and deterministic tree layout.
- Reducer normalizes v1 scopes on the first mutation; file-open normalization is in-memory only.
- Added `state.reparent` and `state.delete-branch`; default Delete promotes direct children, clears related transition actions and state references, repairs initial state, and blocks 0-state results.
- Interactive Dock branch creation uses one `executeTransaction([state.create, transition.create])`; empty-child creation creates no transition.
- Context menu exposes Delete State, Delete Branch with count confirmation, Move to Root, and Move to parent.
- Map “Rapikan Peta” emits the `graph.position` mutations together in one transaction. Parent relationships and transitions are separate from map positions.

### Stage 2 — UI memory and snapshot cache

- Replaced `dockPathStateIds[]` with `activeBranchParentId`; breadcrumb is derived from `parentStateId`.
- Local UI memory uses a v2 storage key and migrates the previous breadcrumb value by selecting its last valid entry.
- Added SVG snapshot LRU limits: at most 32 entries and 2,500,000 bytes across the thumbnail and artboard data URLs.
- Kept stale snapshots for states that still exist while a new capture is pending.

### Stage 3 — Dock presentation, partial

- Applied the frosted-glass outer Dock surface, 24px blur / 165% saturation, border and top rim, 230ms easing, reduced-motion rule.
- Added five-card width calculation and a fading horizontal scroll surface; vertical wheel movement scrolls the Dock horizontally.
- Raised context-menu stacking above the Dock; removed blur from child menus.
- Existing resting Dock rendering remains a separate reduced subtree.
- Remaining items: verify hover lift is not clipped at the Dock edge; complete branch hover preview bridge and delayed close; audit keyboard focus restoration, Shift+F10, arrow navigation, Escape two-stage behavior, all touch paths, and Interact Mode pointer-lock on the Resting Pill.

### Stage 4 — Map, partial

- The existing graph is still lazy loaded and unmounted when closed.
- Added explicit “Rapikan Peta” action using organization-tree layout and one transaction.
- Remaining items: explicit Edit-versus-select affordance, edge-default 22% opacity and trigger-color highlight, scrim/overlay polish, viewport culling for large maps, and search/filter/isolate controls for >20 states.

### Stage 5 — Not started

- No performance benchmark has been claimed for 1–5, 10–20, 50, or 100 states.
- No new HTML/React export parity claim is made.

## Tests added or updated

- `tests/prototypeScopeTree.test.ts`: v1 normalization, ambiguous/cyclic ancestry, derived path/subtree, reparent cycle guard, v2 validator, and tree-based map layout.
- `tests/prototypeScopeCommands.test.ts`: delete promotion, initial-state promotion, 0-state guard, reparent isolation, and graph-position/transition invariance.
- `tests/prototypeEditorMemory.test.ts`: single-anchor UI memory and legacy key/value migration.
- `tests/prototypeDockSnapshot.test.ts`: count and byte LRU budget eviction.

These are authored tests, not a statement that they have passed. CI results will be added after the branch workflow completes.
