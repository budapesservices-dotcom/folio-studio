# FOLIO Character Runtime Architecture Decision

**Decision ID:** FOLIO-ADR-CHAR-001  
**Version:** 1.14  
**Date:** 2026-12-21  
**Status:** Accepted — core runtime integration landed in main; product acceptance remains staged  
**Scope:** Character Controller, physics, input mapping, root motion, facial animation, secondary motion, State Machine integration, component instances, preview, and export

> This ADR reconciles draft PRs #25, #26, and #27 into one canonical runtime architecture. Core engine capabilities have since been selectively integrated into `main`; remaining product acceptance gaps are tracked separately. Engine integration does not mean Character Runtime is 10/10 or fully production-accepted.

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

The canonical physics engine now includes the previously identified selective extensions as well as the established controller behavior:

- Sensor AABBs with deterministic overlap state and enter/exit events. `DesignNode.physicsColliderSensor` is an optional, validated authoring flag; the canonical collector and HTML/React runtime exports preserve sensor identity without turning it into a solid collider. Generated runtimes dispatch bubbling `folio:physics-sensor-enter` and `folio:physics-sensor-exit` events from the page or component-instance scope, with `{ machineId, instanceId, scopeKey, sensorIds }` in `event.detail`.
- Crouch hitbox resizing that preserves the foot anchor and prevents standing when a solid ceiling blocks the expanded body.
- External root-motion displacement passed into collision resolution, with requested/applied/blocked deltas reported separately from normal velocity.
- Existing fixed-step, one-way platforms, coyote time, jump buffering, dash/cooldown, wall slide/jump, variable-height jump, drop-through, slopes/custom terrain, step-up/down, surface response, and moving-platform carry.

Canonical owners remain `src/engines/physics/characterPhysics.ts` and `src/engines/physics/characterPhysicsKernel.ts`. Focused evidence is in `tests/characterPhysics.test.ts`, `tests/characterPhysicsWorld.test.ts`, and `tests/characterPhysicsRuntimeCodegen.test.ts`, including sensor lifecycle, crouch clearance, root-motion blocking, and runtime/codegen contracts.

**Do not port PR #27's duplicate `src/engines/animation/characterPhysics.ts` implementation.** It uses an obsolete swept-AABB model and a competing physics boundary. Preserve and extend the existing canonical engine instead.

### 3.2 Input — canonical input mapping

The configurable input model is implemented in `src/core/document/types/stateMachineInput.ts`, its validation boundary, `src/engines/animation/inputMapping.ts`, and `src/app/workspace/characterInputAdapter.ts`. `StateMachineInputInspector` provides authoring for keyboard/gamepad bindings, device selection, deadzones, inversion, direction, and parameter mapping.

The browser adapter emits plain snapshots and owns device listeners; engine/core code remains device-agnostic. Missing or disabled input configuration does not activate keyboard/gamepad polling for existing projects. Coverage includes `tests/characterInputMapping.test.ts`, `tests/characterInputAdapter.test.ts`, and `tests/stateMachineInputEditorModel.test.ts`.

### 3.3 Character Runtime — canonical orchestration

The canonical orchestrator is now `src/engines/animation/characterRuntime.ts`, with root-motion extraction in `rootMotionSampling.ts`. It samples active clips, 1D/2D Blend Spaces and transition blends, feeds collision-resolved root-motion deltas into the physics facade, maps configured input and physics signals to State Machine parameters/triggers, and performs one authoritative State Machine evaluation.

Transient runtime state is scoped by machine and stable `instancePath`; mismatched or sibling instance state is not reused. Root translation is consumed once so it is not applied again in the final skeletal pose. Coverage includes `tests/characterRootMotionSampling.test.ts` and `tests/characterRuntimePlayback.test.ts` (blend/transition sampling, blocked root motion, and instance isolation).

### 3.4 Facial animation — canonical skeletal pose layer

The semantic skeletal facial runtime is implemented in `src/engines/animation/facialAnimation.ts` and the State Machine evaluator bridge. It supports weighted expressions, independent blink channels, eye gaze, jaw/mouth movement, and supplied phoneme/viseme values. Per-rig preview inputs remain transient until explicitly recorded into animation tracks. Facial pose composition is integrated before secondary motion and final constraints.

Authored facial speech timing is persisted as optional per-rig `AnimationClip.facialPhonemeTracks` intervals. The native phoneme timeline editor supports ARPAbet-style symbols, token timing, overlap, and bounded co-articulation. The State Machine evaluator samples those tracks through the same viseme/facial pose layer used by live preview.

State Machine HTML5 and React export compile phoneme intervals into additive bone tracks at build time. The generated runtime consumes ordinary compiled bone tracks; it does not introduce a second phoneme engine or require editor state. Additive facial deltas compose with authored bone tracks before the single FK pass.

The editor's visual phoneme lane displays clip-proportional intervals, overlap-aware lanes, and the active playhead. Authored blocks can be moved as a unit or resized independently from either edge. Move operations preserve interval duration; edge resizing preserves the opposite edge. The default time snap is 10 ms, with Alt temporarily disabling snap for precision. All operations clamp to the clip duration and keep a positive interval.

Pointer movement previews directly in the lane and does not write project state. A completed gesture commits once through the existing clip-update callback and Native Command client; pointer cancellation restores the original interval without an undo entry. The drag session is tied to the track element so it survives editor re-renders during live playback. This is authoring UI only: no new .flop field, evaluator, phoneme runtime, or export pipeline was introduced. Unit coverage lives in tests/phonemeTimelineInteraction.test.ts; Component browser coverage in tests/stateMachinePhase2e.browser.test.mjs exercises drag, save/reload, playback, and instance isolation.

This is skeletal pose generation from manually supplied phoneme timing. It is **not** audio recognition, speech transcription, automatic phoneme generation, or automatic audio alignment.

### 3.5 Secondary motion — one live kernel and deterministic baking

The live secondary-motion path uses one deterministic, bounded spring kernel: `src/engines/rig/secondaryMotionKernel.ts`, wrapped by `src/engines/animation/secondaryMotion.ts`. State is transient and scoped per rig/runtime instance. The State Machine evaluator composes facial poses, advances secondary motion, then applies IK/Follow/Aim constraints before the canonical FK result.

Static clip export uses `src/engines/animation/secondaryMotionBaker.ts` to bake the same spring kernel into ordinary bone keyframes, with loop warm-up and a hard frame-count limit. Focused coverage includes `tests/animationSecondaryMotionRuntime.test.ts` and `tests/secondaryMotionBaker.test.ts`. Do not introduce another solver or a competing persisted spring configuration.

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
- Authored facial phoneme intervals are sampled at compile time into additive bone keyframes for the State Machine HTML5 and React payloads. Export consumes the same compiled rig runtime; phoneme authoring metadata is not a browser-side runtime dependency.
- HTML5, SVG/SMIL, React, and video exports must not require an active editor spring runtime.
- Runtime physics/input export parity is a separate gate: exporting an interactive character must not imply that arbitrary browser Gamepad input or an un-authored collision world can be reproduced in a static asset.

## 7. Staged reconciliation and integration gates

No bulk merge of PR #25, #26, or #27 is permitted. Their useful capabilities have been selectively ported and validated on the canonical `main` architecture.

| Stage | Integration | Status and evidence |
|---|---|---|
| A | Freeze the three draft branch SHAs and retain them as research references | **Complete.** Original draft branches remain available as research history; do not rewrite or bulk-merge them. |
| B | Reconcile rig schema and State Machine input schema | **Complete.** Canonical `RigBone.secondaryMotion` and optional `AnimationStateMachine.input` contracts have validation and safe defaults. |
| C | Extend the canonical physics facade/kernel | **Complete.** Sensor lifecycle and authoring/export events, crouch clearance/foot anchoring, and requested/applied/blocked root-motion deltas are present alongside the established controller. See physics and codegen tests cited above. |
| D | Input mapping and browser adapter | **Complete.** Device-neutral sampling, remapping/deadzones, edge-trigger actions, listener cleanup, and inspector authoring are integrated and tested. |
| E | Character Runtime orchestration | **Complete.** Clip/Blend 1D/2D/transition root-motion sampling, physics mapping, one State Machine evaluation, and instance scope are integrated and tested. |
| F | Facial and secondary-motion layers | **Core authoring/runtime path complete.** Per-rig facial channels, a single bounded spring kernel, evaluator ordering, State Machine recording, manual phoneme timeline authoring with visual move/edge-resize editing, co-articulation preview, and additive HTML5/React bone-track export are integrated. Timeline gestures commit once through Native Commands and survive live re-renders. Audio recognition, automatic phoneme generation/alignment, and advanced facial curve automation remain out of scope. |
| G | Secondary-motion baker | **Complete.** The canonical solver can be baked into clip bone tracks with warm-up and frame guards. |
| H | Product acceptance and advanced authoring/export | **In progress.** Browser telemetry now exercises two scaled Component Character Runtime instances in Chromium and records host OS/architecture, CPU model, logical CPU count, total/free RAM, browser metadata, p50/p95/p99/max step cost, p50/p95/p99/max `requestAnimationFrame` interval, frame-budget misses for measured work and rAF cadence (rAF uses a 17.5 ms tolerance for nominal 60 Hz scheduling and 34 ms for a severe miss), optional heap before/after/delta telemetry, and forced DOM-layout reads. The browser probe scales component actors across 1, 2, 4, 8, and 16 instances in separate Chromium sessions. The CI default uses 4× CPU throttling; `FOLIO_BROWSER_CPU_THROTTLE=1` selects native-speed execution for measurements on a target device (supported profiles: 1×, 2×, and 4×). A focused command is available as `npm run benchmark:character-runtime-browser`. Each sample yields to `requestAnimationFrame` before the next sample, so the measurement captures individual browser frame scheduling intervals rather than a single synthetic batch task. Long Task observation begins after a fixed warm-up window and excludes buffered page-load entries so initialization spikes are not mislabeled as measured-frame stalls. This is an integration stress proxy, not GPU/render-throughput measurement or low-spec hardware acceptance. **Standalone HTML5 export and compiled React TSX output have browser E2E coverage in Chromium for the scenarios explicitly tested below.** The HTML5 Character Physics export is served as a standalone HTML artifact and verifies two Component instances grounding on a shared platform, independently responding to their mapped right-input keys, moving independently, and releasing held input. The compiled React TSX Character Physics and Component State Machine scenarios are mounted through the repository's Preact compatibility harness (`@preact/preset-vite`): the tests verify the same two-instance physics input isolation and, separately, per-instance State Machine parameter changes, Off/On transitions, and visible opacity isolation. This proves the compiled TSX output works through the Preact compatibility path; it is **not** acceptance under the official `react`/`react-dom` consumer runtime. These checks close initial interactive-export gates only for the verified scenarios; they do not establish complete world/export parity. Broader visual E2E across component configurations and world interactions, native React DOM consumer acceptance, advanced mesh/cloth/chain simulation, and measurements on representative low-spec hardware remain open; solid and sensor collider authoring plus scoped sensor enter/exit events are integrated. |

A stage is not complete because it type-checks. It must pass focused unit tests, browser tests where user interaction is involved, export parity tests where serialization is involved, and benchmarks for the affected workload.

## 8. Draft PR disposition

- **PR #25:** retain as a research reference for alternative physics, facial, and spring algorithms. Only verified gaps should be selectively ported; its competing physics kernel and persisted spring schema are not canonical.
- **PR #26:** retain as a reference for deterministic spring baking and controller ideas. The canonical baker and physics engine now own those responsibilities.
- **PR #27:** its core input, browser adapter, Character Runtime orchestration, root-motion sampling, and pose-stage integration have been superseded by canonical implementations on `main`. The old branch must **not** be merged wholesale: it diverges substantially from current `main`, includes obsolete schema/API shapes, and its historical CI head failed TypeScript checks in `StateMachineInspector.tsx`. The immutable source-node index cache is already integrated on `main` in `src/engines/rig/pathSkinningRuntime.ts`. It uses a `WeakMap` keyed by the `sourceDocument.nodes` array identity, while evaluated-node indexes remain frame-local; playback can therefore reuse the source lookup when consecutive frames share the same source AST array. The existing Path Skinning benchmark measures full document evaluation and does not isolate the cache's before/after contribution, so no quantified FPS gain is claimed. Low-spec hardware acceptance remains an open product gate.

After the selective ports and validation are complete, the three original draft PRs should be closed as superseded. Their branches and commit histories remain useful research references; they are not merge candidates.

## 9. Explicit non-goals and maturity honesty

This ADR does not declare Character Runtime 10/10. Remaining work is product acceptance rather than a second engine implementation: advanced collider/world authoring workflows beyond the current solid/sensor volume controls; advanced rotating rigid-body interactions beyond current moving-platform carry; broader visual E2E and interactive-world export coverage beyond the verified two-instance Character Physics and Component State Machine scenarios; execution of compiled React TSX exports under the official `react`/`react-dom` consumer runtime; automatic audio-to-phoneme recognition/alignment and advanced facial curve automation (manual phoneme timeline authoring and static State Machine export are implemented); advanced mesh/cloth/chain simulation; and measured low-spec hardware acceptance.

Core physics, input, root-motion, facial pose, secondary-motion, and static-bake paths are integrated, but those facts do not establish that every editor workflow, export target, or low-spec device is production-ready. The new Chromium performance probe measures each fixed-delta runtime step plus forced DOM layout under a 4× CPU throttle; its p50/p95/p99/max and frame-budget counts are useful for CI trend comparisons. rAF intervals describe browser frame scheduling, not a guarantee that a frame was physically presented to the display; the 17.5 ms threshold deliberately avoids classifying normal 16.7 ms 60 Hz scheduling as a dropped frame. Long Task and heap telemetry are scoped to the post-warm-up measurement interval, but heap deltas remain observational and are not proof of a leak. These measurements must not be presented as laptop FPS, actual rendered frame cadence, GPU throughput, or a substitute for testing on representative low-spec hardware. For a local device check, install Chromium/Chrome/Edge and set `CHROMIUM_BIN` to its executable when auto-discovery is unavailable; run `npm run benchmark:character-runtime-browser` once with `FOLIO_BROWSER_CPU_THROTTLE=1` (native device speed) and once with `FOLIO_BROWSER_CPU_THROTTLE=4` (stress profile), then retain the emitted `[FOLIO_BROWSER_RUNTIME_PERF]` JSON together with the browser version and hardware metadata.

No Rust/WASM or GPU migration is authorized by Character Runtime integration. TypeScript remains the production reference and fallback. Any future native/GPU work stays behind the separate measured-adoption gates in `FOLIO_MULTI_LANGUAGE_ENGINE_ARCHITECTURE.md`.
