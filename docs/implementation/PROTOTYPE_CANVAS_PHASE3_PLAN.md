# Prototype Canvas Fase 3 — Implementation Plan

**Status:** Draft / implementation in progress  
**Base:** `main` at `f9d8701af5a499fa6c7320826e65f69beafcf81a` (post-PR #46 merge)  
**Branch:** `feat/prototype-phase3-advanced-interactions`  
**Scope:** Follow Active Target, Global Mouse Tracking, Parent Scope Inheritance, and lazy Rig / Facial / State Machine integration.

## Architectural audit

- `PrototypeScopeAST` currently contains only schema/scope identity, initial state, states, and transitions. Fase 3 requires typed fields and closed-schema validator updates.
- Transition `sourceNodeId` identifies the interaction source, not the active visual target. The state model needs an explicit stable `activeTargetNodeId`; the scope-level `followActiveTarget.indicatorNodeId` must remain optional so pill-less navigation needs no synthetic wrapper.
- A component definition scope (`component:<id>`) is shared by all instances. Runtime scope identity must additionally include the instance path; parent inheritance must resolve the immediate runtime parent and never share mutable state between siblings.
- `animationFrameBridge` offers imperative publish/subscribe. The existing rig evaluator registry is for component artwork and is not a complete Prototype animation binding API.
- State Machine, Facial and character runtime modules are already dynamically imported in `useStateMachinePlayback.ts`; that Preact hook must not be reused for pointer-frequency updates. A dedicated non-hook Prototype adapter is required.
- Project-level validation currently lacks the complete resource catalogs needed to validate state-machine parameter, rig, and clip references. The global validator must receive the relevant project resources.
- Existing generic `prototype.scope.update` command and delta-history snapshots provide a path for atomic persistence and Undo/Redo; mutations and reducer validation still need explicit Fase 3 coverage.

## Staged implementation

### A — Canonical AST, mutations, validation
- Add optional typed Fase 3 fields without breaking legacy schema-v1 scopes.
- Add state active-target metadata and typed mouse / inheritance / animation bindings.
- Validate finite ranges, stable node IDs, state and resource references, and inheritance cycles.
- Extend Native Command mutations and verify Undo/Redo and `.flop` round-trip.

### B — Follow Active Target
- Resolve active target from stable `nodeId`, with an optional indicator node and safe fallback.
- Track target geometry changes from state updates, DOM mutation, and resize.
- Apply interpolated transforms directly through the animation-frame bridge; do not create wrappers for pill-less groups.

### C — Global Mouse Tracking
- Publish normalized numeric channels, deadzone and separate enter/exit hysteresis bands.
- Add smoothing, idle decay, live reduced-motion handling, and full listener/RAF cleanup.
- Keep pointermove entirely outside Preact state and Delta History.

### D — Parent Scope Inheritance
- Resolve explicit parent-context subscriptions with an instance-path runtime key.
- Define deterministic local-vs-inherited precedence.
- Validate cycles and guard runtime propagation with the logic execution step ceiling.

### E — Lazy Rig / Facial / State Machine bridge
- Add a non-hook adapter for numeric machine parameters/triggers, rig pose/IK targets, and facial inputs.
- Warm-preload only when bindings exist and the Prototype Render Gate is open in Interact Mode.
- Preserve the canonical evaluation order: Root Motion → Physics → State Machine → Facial → Secondary Motion → IK → FK.
- Keep optional animation/rig modules out of static entry chunks.

### F — Integration and verification
- Preserve lossless `customLogicPatch` dual projection and X-Ray round-trip.
- Add focused unit tests and `tests/prototypeCanvasPhase3.browser.test.mjs`.
- Require Chromium browser count above the PR #46 baseline of 108.
- Run unit/browser tests, type-check, lint, five independent benchmarks, production build, Bundle Audit, and static-import audit.

## Hard gates

- No direct commits to `main`; this branch is based on the verified post-PR #46 merge SHA above.
- Keep the PR Draft until every required gate is green and explicitly approved.
- Preserve Preact as the only direct production dependency.
- Do not increase `chunkSizeWarningLimit`.
- Monitor PR #46 baseline: `index` 237.7 KB gzip and Initial JS static module graph 730.7 KB gzip.
- Hide / Edit Mode Render Gate must stop listeners, observers, and animation loops.
- Fase 4 is explicitly out of scope: no full export parity suite, no `folio-integrity.json`, and no full low-spec throttling harness.
