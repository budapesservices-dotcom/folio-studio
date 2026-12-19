# FOLIO Character Runtime Architecture Decision

**Decision ID:** FOLIO-ADR-CHAR-001  
**Version:** 1.1  
**Date:** 2026-12-19  
**Status:** Accepted — amended after audit of the existing main physics engine; integration is staged  
**Scope:** Character Controller, physics, input mapping, root motion, facial animation, secondary motion, State Machine integration, component instances, preview, and export

> This ADR reconciles draft PRs #25, #26, and #27. It establishes one architecture and a staged porting plan. It does not claim that every capability described here has already been integrated or is production-complete.

## 1. Decision

FOLIO will use **PR #27 as the Character Runtime orchestration spine**, **PR #25 as a source of missing physics, facial, and spring capabilities to port selectively**, and **PR #26 as a source for deterministic secondary-motion baking for export**. PR #26's dash logic is reference-only because the current `main` physics engine already implements dash, cooldown, wall-jump, slopes, moving-platform support, and related controller behavior.

None of the three draft branches is to be merged wholesale. They have diverged from each other and from the current `main`, and they modify overlapping document schemas, evaluators, inspectors, and runtime modules. Their useful changes will be ported by capability into the canonical architecture below, with validation after every stage.

The guiding rule is:

**One canonical runtime model, one owner per responsibility, one final rig evaluation path, and no competing persisted spring schemas.**

## 2. Canonical module boundaries

| Responsibility | Canonical owner | Boundary |
|---|---|---|
| Persisted document contracts and validation | `src/core/document/types/` and `src/core/document/validation/` | Typed optional configuration only; no browser APIs or transient simulation state |
| Character collision and movement | `src/engines/physics/characterPhysics.ts` + `src/engines/physics/characterPhysicsKernel.ts` | Existing canonical fixed-step engine and serializable CSP-safe kernel; normalized intent/colliders in, physics state/contacts/signals out. Extend this engine rather than create a second character-physics subsystem |
| Input mapping | `src/engines/animation/inputMapping.ts` | Keyboard/gamepad-independent snapshots, bindings, deadzones, remapping, and State Machine parameter mapping |
| Character orchestration | `src/engines/animation/characterRuntime.ts` | Owns the order of input, root-motion extraction, physics, parameter/trigger mapping, and one State Machine evaluation |
| Facial pose layer | `src/engines/animation/facialAnimation.ts` | Semantic rig-role mapping and weighted expression/blink/jaw/viseme poses |
| Secondary-motion runtime wrapper | `src/engines/animation/secondaryMotion.ts` | Per-rig/per-instance state management and bounded stepping |
| Serializable low-level physics kernel | `src/engines/physics/characterPhysicsKernel.ts` | One dependency-free physics implementation shared by live and CSP-safe generated runtimes |
| Serializable low-level spring kernel | `src/engines/rig/secondaryMotionKernel.ts` | One deterministic spring kernel shared by live and CSP-safe generated runtimes |
| Rig FK, IK, constraints, path skinning | `src/engines/rig/` | Owns bone-space solving and final rig evaluation; does not own character input or world collision |
| Browser device polling | `src/app/workspace/characterInputAdapter.ts` (or a later platform adapter) | Window, document, keyboard, visibility, and Gamepad API boundary; emits plain snapshots only |
| Spring export baking | `src/engines/animation/secondaryMotionBaker.ts` | Converts stateful spring output into ordinary animation keyframes for existing export paths |

`src/core` remains framework-independent. The engine never reads `window`, `document`, `navigator`, DOM events, or physical devices. The browser adapter never mutates the project or bypasses the Native Command boundary.

## 3. Reconciled implementation choices

### 3.1 Physics — preserve the existing main engine; port only verified gaps

A repository audit found that `main` already has a substantial canonical Character Physics engine:

- Public typed facade: `src/engines/physics/characterPhysics.ts`.
- Plain-JavaScript, dependency-free serializable kernel: `src/engines/physics/characterPhysicsKernel.ts`.
- Public engine exports: `src/engines/physics/index.ts`.
- CSP-safe browser/export paths can serialize the same kernel rather than maintaining a second implementation.

The current engine already implements bounded fixed-step simulation, solid and one-way platforms, coyote time, jump buffering, dash/cooldown, wall slide and wall jump, variable-height jumps, drop-through, slopes and custom terrain, step-up/down, ice/mud/rubber surface response, moving-platform carry, stable contacts, and locomotion signals. Its unit suite already exercises these contracts.

Therefore **do not create or port a second `src/engines/animation/characterPhysics.ts` engine** and do not replace the current 829-line kernel wholesale with PR #25's smaller swept-AABB implementation. PR #25's physics code is a source of algorithms and tests for missing capabilities only.

The first selective extensions to evaluate and integrate into the existing engine are:

- Sensor volumes with deterministic enter/stay/exit overlap state and events.
- Crouch body-height changes that preserve the foot anchor and refuse to stand when a ceiling blocks the expanded body.
- An explicit external root-motion displacement input, collision-resolved separately from velocity, with applied and blocked displacement reported. This must preserve the current physical velocity and prevent the same root displacement from being applied to the skeletal pose twice.

Each extension must update the typed facade and the serializable kernel together, retaining identical live and CSP-safe behavior. Add focused tests before wiring these capabilities into Character Runtime. Reuse existing one-way, coyote, jump-buffer, dash, wall, slope, moving-platform, and fixed-step behavior; do not port duplicate versions from the drafts.

Physics remains a pure engine operation. Collider authoring UI, rotating rigid bodies, and advanced soft-body simulation remain separate product gaps.

### 3.2 Input — PR #27 model

Adopt the configurable binding model from PR #27:

- Multiple keyboard and gamepad bindings may feed normalized actions.
- Analog axes use validated deadzones, inversion, direction, and optional device selection.
- Actions map to stable State Machine parameter IDs and triggers.
- The browser adapter samples devices and emits plain snapshots; it does not become an engine dependency.

The optional State Machine input configuration is disabled when absent. Existing projects must not begin listening to keyboard/gamepad input merely because they are opened in a newer FOLIO version.

### 3.3 Character Runtime — PR #27 orchestration

Use PR #27's `characterRuntime.ts` as the orchestration reference because it samples root motion from active clip tracks, 1D/2D blend states, and active transitions, then maps controller output to State Machine parameters and triggers.

Adapt that orchestrator to the existing `src/engines/physics/characterPhysics.ts` facade and its CSP-safe kernel, extended only with the missing capabilities accepted above. The runtime must support both page characters and component instances. Component simulation state must be isolated by stable instance path; sibling instances may never share physics or spring buffers.

Root motion must be consumed exactly once. Physics reports the collision-resolved displacement, and the final skeletal pose must not apply the same root translation a second time. Tests must cover root-motion clipping, transition blending, and deterministic replay.

### 3.4 Facial animation — PR #25 algorithm, PR #27 integration point

Use the richer weighted facial-channel model from PR #25: expression channels, independent blink channels, jaw/mouth motion, and phoneme-to-viseme sampling over supplied timing. Keep the State Machine integration point and per-rig input boundary used by PR #27.

This is skeletal pose generation from supplied phoneme/viseme data. It is **not** audio recognition, speech transcription, or automatic phoneme generation.

### 3.5 Secondary motion — one spring kernel, PR #25 dynamics, PR #27 ordering, PR #26 baking

The live implementation must have one bounded deterministic spring-damper algorithm, not separate physics in the editor, State Machine preview, component preview, and export.

Use the bounded integration and state-isolation lessons from PR #25. Keep the PR #27 evaluation ordering and instance-scoped state. Use the PR #26 baker to generate ordinary bone-track keyframes for static/export paths.

The current CSP-safe `src/engines/rig/secondaryMotionKernel.ts` remains the serialization boundary. Its behavior may be upgraded, but the live runtime and generated runtime must not fork into separate spring algorithms.

## 4. Canonical persisted schema and compatibility

### 4.1 Rig spring configuration

Keep `RigBone.capabilities.elasticSpring` as the capability switch and keep the existing optional `RigBone.secondaryMotion` object as the canonical per-bone tuning location.

The following alternative shapes proposed in the drafts are **not** additional canonical persisted schemas:

- `capabilities.elasticSpringSettings` (PR #25 proposal)
- `RigBone.spring` (alternate PR #26 shape)
- `capabilities.spring` (PR #27 shape)

New tuning fields required by the upgraded solver must be added to the existing `BoneSecondaryMotionConfig` as optional, validated fields. Existing fields — `stiffness`, `damping`, `inertiaSeconds`, `linearInertiaSeconds`, and `maxAngleDeg` — remain readable and preserve their established meaning. Do not silently reinterpret or discard old values. Any normalization must be deterministic and covered by migration/round-trip tests.

### 4.2 State Machine input configuration

Adopt the optional `AnimationStateMachine.input` configuration from PR #27, with strict validation and safe defaults. Missing input configuration means disabled input and preserves existing playback behavior.

### 4.3 Runtime state is not project state

Physics bodies, velocity, contact sets, input snapshots, fixed-step accumulators, spring velocity buffers, and per-instance simulation state are transient derived data. They are not serialized into `.flop` as the canonical project state.

These additions are optional and backward-compatible. No project-format version bump is approved by this ADR. Any later breaking schema change requires its own versioned migration decision.

## 5. Authoritative evaluation order

A character frame follows this single ordered pipeline:

1. Browser adapter reads a keyboard/gamepad snapshot; tests and non-browser callers may supply the same plain snapshot directly.
2. Input mapping resolves normalized actions and edge-triggered inputs.
3. Character Runtime samples blended root motion from the active clip/state, including 1D/2D blend weights and active cross-fade weights.
4. The fixed-step physics kernel advances collision-resolved movement and reports events plus applied/blocked root motion.
5. Physics values and events are mapped to validated State Machine parameters and triggers.
6. The State Machine is stepped once for the frame.
7. Visual and bone poses are blended in joint space.
8. Facial pose channels are composed.
9. Secondary motion advances from its own bounded fixed-step accumulator and composes into the bone pose.
10. IK/Follow/Aim constraints run after spring motion so authored constraints remain authoritative.
11. The canonical Rig FK evaluation runs once for the resulting pose.
12. Motion layers are composed, Path Skinning is applied, and the result is rendered.

Physics and secondary motion may each keep a fixed-step accumulator, but both receive the same frame delta source and are advanced once per authoritative character frame. There must not be duplicate State Machine clocks, duplicate Character Controllers, or a second FK pass for the same character result.

The existing single-clip fast path must remain available when no facial, spring, rig-constraint, or other stateful feature requires the full path.

## 6. Preview, component instances, and export

- Page and component previews use the same engine semantics.
- Every component instance has isolated physics and secondary-motion state keyed by stable instance identity/path.
- State Machine evaluation, live preview, and browser preview must use the same pose ordering and collision-resolved root-motion semantics.
- Static clip export bakes spring output into ordinary bone keyframes using bounded sample cadence, loop warm-up, and a hard frame-count limit.
- HTML5, SVG/SMIL, React, and video exports must not require an active editor spring runtime.
- Runtime physics/input export parity is a separate gate: exporting an interactive character must not imply that arbitrary browser Gamepad input or an un-authored collision world can be reproduced in a static asset.

## 7. Staged reconciliation and integration gates

No bulk merge of PR #25, #26, or #27 is permitted. Port and validate in this order:

| Stage | Integration | Required evidence before continuing |
|---|---|---|
| A | Freeze the three draft branch SHAs and retain them as research references | Diff inventory; no merge or rebase that rewrites user history |
| B | Reconcile rig schema and State Machine input schema | Existing `.flop` fixtures, validation tests, round-trip preservation, safe defaults |
| C | Extend the existing `src/engines/physics` facade and CSP-safe kernel with the missing PR #25 capabilities (sensors, crouch hitbox/clearance, explicit root-motion displacement); retain current dash and controller behavior | Fixed-step determinism, sensor enter/exit, crouch foot-anchor and ceiling cases, root-motion blocking, browser/codegen parity, replay equality; existing one-way/coyote/jump-buffer/dash/slope/moving-platform tests remain green |
| D | Port PR #27 input mapping and browser adapter | Keyboard/gamepad remapping, focus/visibility cleanup, device disconnect, edge triggers, no device access from engine/core |
| E | Port PR #27 Character Runtime orchestration | Root extraction from clip/1D/2D/cross-fade, parameter/trigger mapping, single State Machine step, page/component isolation |
| F | Integrate facial and secondary-motion layers | One spring kernel, bounded state, constraints-after-springs ordering, one final FK pass, deterministic replay |
| G | Port PR #26 secondary-motion baker | Loop warm-up, frame limits, source immutability, generated export parity, CSP-safe runtime parity |
| H | Close product gaps | Authoring UI, collider authoring, component instance E2E, preview/export parity, low-spec browser profiling |

A stage is not complete because it type-checks. It must pass focused unit tests, browser tests where user interaction is involved, export parity tests where serialization is involved, and benchmarks for the affected workload.

## 8. Draft PR disposition

- **PR #25:** reference implementation for selective physics extensions missing from current `main` (sensor overlaps, crouch hitbox clearance, explicit collision-resolved root-motion deltas), bounded spring dynamics, weighted facial channels, and phoneme/viseme sampling. Its duplicate full physics kernel is not to be adopted.
- **PR #26:** reference for dash/cooldown behavior, supplementary schema validation, and deterministic secondary-motion baking for export.
- **PR #27:** reference for configurable input bindings, browser input adapter, Character Runtime orchestration, root-motion sampling from blended states/transitions, and State Machine pose-stage integration.

All three remain drafts until their useful changes have been ported and verified on current `main`. After the staged implementation supersedes their branches, they should be closed as superseded rather than merged wholesale.

## 9. Explicit non-goals and maturity honesty

This ADR does not declare Character Runtime 10/10. Remaining work includes collider/world authoring UI, advanced rotating/moving rigid-body interactions beyond existing moving-platform carry, selective physics extensions described above, component-instance runtime E2E, full input-to-State-Machine wiring, facial timeline authoring, advanced mesh/cloth/chain simulation, export parity for interactive worlds, and real low-spec device acceptance.

No Rust/WASM or GPU migration is authorized by Character Runtime integration. TypeScript remains the production reference and fallback. Any future native/GPU work stays behind the separate measured-adoption gates in `FOLIO_MULTI_LANGUAGE_ENGINE_ARCHITECTURE.md`.
