# FOLIO Native Animation State Machine Specification v1

- **Document ID:** `FOLIO-SM-001`
- **Phase:** Phase 2E.1 (Headless Core), Phase 2E.2 (Visual State Machine Studio UI), Phase 2E.3 (Live Preview/HTML5/React TSX Runtime, Node Logic Bridge, Page SM Dock & Interactive Live Preview Tester HUD), and Phase 2E.4 (Page State Machine Raster Export)
- **Status:** **Implemented in the current codebase** — Headless and visual State Machine authoring, Page and Component scopes, Node Logic bridge, Live Preview / HTML5 / React TSX runtime, 1D Blend States, normalized 2D Blend Spaces, per-state Override/Additive pose composition, weighted State Machine layers, Bone Rig FK playback and pre-FK bone cross-fades. Page-scoped State Machines can also be raster-exported to MP4/MOV/WebM/GIF/PNG Sequence using saved Boolean/Number parameter defaults. **This is not a claim of complete animation/export parity:** interactive Trigger/event-script input, Component-scoped State Machine raster export, hierarchical state graphs, mesh skinning, secondary spring physics, pure-CSS/SMIL State Machine execution, and low-spec real-browser performance sign-off remain explicit boundaries below.
- **Applies To:** Unified Project Model (`.flop` v2), Unified Motion Runtime, Native Rig Engine, Native Command Engine, Delta History Engine, and Studio Diagnostics
- **Authoritative Context:**
  - `docs/FOLIO_MANIFESTO.md`
  - `docs/FOLIO_VISION.md`
  - `docs/FOLIO_MISSION.md`
  - `docs/FOLIO_PRODUCT_GOALS.md`
  - `docs/FOLIO_ARCHITECTURE_BLUEPRINT.md`
  - `docs/ARCHITECTURE.md`
  - `docs/ACCEPTANCE_TESTS.md`
  - `docs/specs/NATIVE_AST_V1.md`
  - `docs/specs/NATIVE_COMMANDS_V1.md`

---

## 1. Purpose & Architectural Principles

The **FOLIO Native Animation State Machine** provides a deterministic, lightweight orchestration layer that controls transitions between existing `AnimationClip`s (visual tracks, motion paths, and `boneTracks`) driven by typed parameters (`boolean`, `number`, `trigger`) and clip exit-time rules, feeding directly into FOLIO's existing Unified Motion Runtime and Native Rig FK evaluator.

### Non-Negotiable Invariants

1. **Native Engine First:** FOLIO owns the canonical state machine schema, IDs, validation, Native Commands, prepared runtime structures, and deterministic evaluation semantics. No external runtime or proprietary state-machine file format is project truth.
2. **Single Animation Source of Truth (Zero Duplication):** A State Machine **orchestrates** existing `AnimationClip`s (`tracks`, `motionPaths`, `boneTracks`) and `RigDefinition`s (`FolioDocument.rigs`). It MUST NOT define a second keyframe system, duplicate clip timelines, or copy bone rest poses.
3. **Non-Destructive Evaluation:** Evaluating, stepping, transitioning, interrupting, or resetting a State Machine MUST NEVER mutate canonical `FolioDocument.nodes`, `RigDefinition.bones[].restPose`, `RigDefinition.rootAnchor`, or `AnimationClip` data. Stopping or resetting returns cleanly to canonical Rest Pose.
4. **Strict `.flop` v2 Backward Compatibility:** All new schema fields are optional (`stateMachines?: AnimationStateMachine[]`) on `.flop` `formatVersion: 2`. Existing `.flop` v1 (via migration) and `.flop` v2 files load, validate, animate, and export with zero regressions and zero format version bump.
5. **Scope & Instance Isolation:** Page State Machines and Component Master State Machines are strictly scoped to their owning document's clips and rigs. Multiple `ComponentInstanceNode`s on a page run completely isolated per-instance runtime state keyed by `instancePath`.
6. **Deterministic & Fault-Isolated:** Identical `(machine, clips, rigs, initialState, dtMs sequence, parameter inputs)` MUST produce bit-for-bit identical states, events, and evaluated poses across platforms. Invalid states, deleted clips, or broken rigs MUST recover deterministically without crashing or hanging the Studio.
7. **Truthful Capability Reporting:** Export and runtime targets that do not execute State Machines in V1 MUST be reported honestly as `unsupported` or `partial` in parity matrices—never silently faked or overclaimed.

---

## 2. Live Codebase Audit Summary (Baseline Before Phase 2E.1)

The following table is a **historical baseline snapshot** conducted before Phase 2E.1, not a description of the current implementation. For current runtime/export capability, use Sections 11–13. In particular, the old bone-track sorting note below has since been superseded by the cached sorted-keyframe + binary-search implementation in `src/engines/animation/boneAnimation.ts` (Section 12.1):

| Area | Audited Files | Verified Baseline Reality | Key Integration Seam / Audit Finding |
| :--- | :--- | :--- | :--- |
| **1. `AnimationClip` & `boneTracks`** | `src/core/document/types.ts`, `src/core/document/boneAnimationModel.ts`, `src/engines/animation/boneAnimation.ts` | Page clips live in `FolioProjectV2.animations?: AnimationClip[]` (`pageId: FolioPage.id`). Component Master clips live in `ComponentDefinition.animations?: AnimationClip[]` (`pageId: 'component-master'`). `durationMs` is integer ms in `[100, 60000]`. `BoneAnimationTrack` binds `(rigId, boneId)` with integer-ms `BonePose` keyframes (`rotationDeg`, `translateX`, `translateY`, `slide`, `stretch`, `squashStrength`). | `boneAnimationModel.ts` already enforces zero-engine cascade cleanup (`cleanupBoneTracksForDeletedRig`, `cleanupBoneTracksForUpdatedRig`, `cleanupBoneTracksForDocumentRigs`) and deterministic legacy recovery (`recoverLegacyBoneTracksOnRawClips`). **Historical performance note (superseded):** the pre-Phase-2E baseline sorted and linearly scanned on every sample. The current evaluator caches sorted keyframes per immutable track with a `WeakMap` and uses binary-search segment lookup; see Section 12.1. |
| **2. `RigDefinition` & IK** | `src/engines/rig/preparedRig.ts`, `src/engines/rig/fkEvaluator.ts`, `src/engines/rig/ikSolver.ts`, `src/app/workspace/useRigEditorController.ts` | Rigs live on `FolioDocument.rigs?: RigDefinition[]` (`schemaVersion: 1`, `bindings[].kind === 'rigid'`). `getPreparedRig(rig)` caches cycle-safe topological traversal via `WeakMap`. `evaluateDocumentRigsFk` emits non-destructive `rig-fk` layers (`priority: 200`). Phase 2D/2D.1 Constrained CCD IK (`solveRigIk`, `solvePreparedRigIk`, `MAX_SAFE_IK_COORD = 1_000_000`) is an authoring/posing solver producing transient `RigPoseMap` recorded into `boneTracks`. | IK is authoring-time only (no runtime IK tracks). `PreparedRig` fault isolation (`valid: false`, `diagnostics`) cleanly skips corrupted rigs without aborting sibling rigs or visual tracks. |
| **3. Evaluator & Runtime Playback** | `src/engines/animation/runtimeContracts.ts`, `src/engines/animation/preparedClip.ts`, `src/engines/animation/evaluator.ts`, `src/engines/animation/clipResolver.ts`, `src/engines/animation/runtimeClock.ts`, `src/app/workspace/useMotionPlayback.ts`, `src/app/workspace/useAnimatedComponentsClock.ts` | `MotionSourceKind` **already reserves `'state-machine'`** with `MOTION_SOURCE_DEFAULT_PRIORITY['state-machine'] = 500`. `composeMotionPoseLayers` supports weighted `'override'` / `'additive'` blending. Single-pass rig+clip evaluation runs via `evaluateDocumentWithRigsAtTime` and `evaluateComponentInstanceWithRigsAtTime`. `createMotionRuntimeClock` clamps `deltaMs <= 100ms`, pauses on `visibilityState === 'hidden'`, and supports injectable headless `MotionClockHost`. | **Critical blending constraint:** Blending post-FK world `AnimatedNodePose` causes rigid bone shrinkage/detachment. State Machine cross-fading MUST interpolate bone `BonePose` in local joint space **before** `evaluateDocumentRigsFk`. |
| **4. Component Master & Page Rig Isolation** | `src/app/componentCanvasSync.ts`, `src/engines/canvas/artwork.tsx`, `src/app/projectExport.ts` | Component Canvas runs in a separate `CanonicalEditorStore` (`project.metadata.id === 'folio-component-canvas'`), cloning `master.document` + `master.animations` (rewriting `pageId`) and syncing back via CAS (`component.sync-document`). Canvas renders instances via `evaluateCanvasComponentInstanceNodes` + `InstanceRigPoseMap` keyed by `instancePath`. | **Current implementation:** Component Canvas synchronizes the master `document`, `animations`, and `stateMachines` through the guarded `component.sync-document` path; `createProjectExportSnapshot` overlays the active Component Canvas buffer (including animations and State Machines) into the export snapshot. This is no longer a pending Phase 2E task. |
| **5. Native Command Engine & Delta History** | `src/core/commands/types.ts`, `src/core/commands/validation.ts`, `src/app/nativeCommandRegistry.ts`, `src/app/nativeCommandExecutor.ts`, `src/app/editorReducer.ts`, `src/engines/history/deltaHistory.ts`, `src/app/mainCanvasCommandClient.ts` | Registry currently contains **52 commands** (`14` Phase 2 + `38` Extended) across **23 `NativePermission`s**. `animation.*` commands target `'project'` with permission `'animation.update'`; `rig.*` commands target `'document'` with permission `'rig.update'` (`allowComponentDocument: true`). `deltaHistory.ts` tracks top-level project fields (`animationsChanged`, etc.) and full updated components (`ComponentDeltaEntry`). | Adding `stateMachines` requires explicit tracking in `ProjectDelta` (`deltaHistory.ts`, including `mergeCoalescedProjectDelta` fast-path guard), `computeProjectChangeDraft` (`nativeCommandExecutor.ts`), and atomic clip-deletion unbinding in `editorReducer.ts` (`delete-animation-clip`). *(Documentation note: `docs/ARCHITECTURE.md` mentions 44/45 commands in older sections; actual live registry count is 52.)* |
| **6. `.flop` v2 Validation, Migration & Persistence** | `src/core/document/validation.ts`, `src/core/document/migrations.ts`, `src/core/persistence/projectFile.ts`, `src/core/persistence/flopArchive.ts`, `src/core/persistence/indexedDb.ts` | `validateProject` + `validateProjectIncremental` use `deeplyFrozenObjects` + `WeakMap` memoization (`validatedFrozenAnimationsContext`, etc.) and `validateClipBoneTracksReferences`. Both JSON `.flop` and ZIP `.flop` archives run `sanitizeProjectNetworkSecrets` -> `requireValidProject` on save and `parseProjectJsonSafe` -> `migrateProjectToV2` on load. `indexedDb.ts` runs `migrateProjectToV2WithReport` and persists recovered projects. | `validateProjectIncremental`'s single-page fast path checks reference identity for every top-level `FolioProject` field—adding `stateMachines` MUST add `candidateInput.stateMachines === previousValidProject.stateMachines` to that guard and add a frozen context `WeakMap`. |
| **7. Runtime / Export Parity & Diagnostics** | `src/engines/prototype/parity.ts`, `src/engines/prototype/runtime.ts`, `src/engines/animation/codegen.ts`, `src/engines/animation/videoExport.ts`, `src/engines/diagnostics/studioProfiler.ts` | `RUNTIME_FEATURE_PARITY_MATRIX` (`parity.ts`) explicitly tracks `'motion.bone-animation'` (`headless: 'full'`, `livePreview: 'unsupported'`, `reactCodegen: 'unsupported'`). `BONE_ANIMATION_EXPORT_CAPABILITIES` (`videoExport.ts`) audits all 6 export targets truthfully. `studioProfiler.ts` surfaces `boneAnimationRecovery` and orphan animation/bone track checks in `ProjectHealthSnapshot`. | Establishes the exact precedent for reporting `'motion.state-machine'` parity truthfully across headless, Live Preview, HTML/CSS, React TSX, Animated SVG, Motion JSON, and Video/GIF/PNG Sequence, and surfacing state machine diagnostics in `studioProfiler.ts`. |

---



> **Current capability reference (2026-12-13):** The live runtime support matrix is maintained in `src/engines/prototype/parity.ts` (`motion.state-machine` and `motion.bone-animation`). Bone export support is separately audited in `src/engines/animation/videoExport.ts` (`BONE_ANIMATION_EXPORT_CAPABILITIES`). These are the implementation references; the original pre-2E audit in Section 2 is historical.

## 3. Scope, Ownership & Isolation Model

### 3.1 Storage Ownership

State Machines mirror `AnimationClip` ownership in the Unified Project Model:

| Scope | Persisted Location | `pageId` Field Value | Referenced Clips | Referenced Rigs |
| :--- | :--- | :--- | :--- | :--- |
| **Page Scope** | `FolioProjectV2.stateMachines?: AnimationStateMachine[]` | Owning `FolioPage.id` | `project.animations` where `clip.pageId === machine.pageId` | `page.document.rigs` (indirectly via `clip.boneTracks`) |
| **Component Master Scope** | `ComponentDefinition.stateMachines?: AnimationStateMachine[]` | `'component-master'` | `component.animations` | `component.document.rigs` (indirectly via `clip.boneTracks`) |
| **Component Canvas Buffer** | `bufferProject.stateMachines?: AnimationStateMachine[]` | `bufferProject.pages[0].id` (normalized to `'component-master'` on sync) | `bufferProject.animations` | `bufferProject.pages[0].document.rigs` |

### 3.2 Scope Isolation Rules

1. **No Cross-Scope Clip References:**
   - A Page State Machine MUST ONLY reference `AnimationClip.id`s belonging to the **same `pageId`**. It cannot reference another page's clip or a Component Master's internal clip.
   - A Component Master State Machine MUST ONLY reference `AnimationClip.id`s belonging to that **same `ComponentDefinition.animations`**. It cannot reference page clips or another component's clips.
2. **Single Enabled Machine Per Scope (V1 Invariant):**
   - A page or component master MAY store multiple `AnimationStateMachine` definitions (up to `16` per scope) for authoring drafts or presets, but **at most ONE (`<= 1`) State Machine may have `enabled: true`** within a given page or within a given Component Master.
   - Rationale: Prevents conflicting concurrent machines from racing over the same AST nodes and rigs without introducing V2 layered/masked blending complexity.
3. **Precedence Over Raw `clip.autoplay`:**
   - If a Page or Component Master has an **enabled** `AnimationStateMachine` (`enabled === true`) and State Machine runtime evaluation is active for that scope, the State Machine is the **sole playback orchestrator** for that scope. Raw `clip.autoplay` flags on clips in that scope are suppressed so nodes and rigs are never double-driven.
   - If a Page or Component Master has **no enabled** `AnimationStateMachine`, existing `clip.autoplay` and `resolveComponentClipsPlaybackPolicy` behavior MUST remain **100% unchanged**.
4. **Per-Instance Component Runtime Isolation:**
   - Every `ComponentInstanceNode` placed on a page (including nested instances up to `MAX_COMPONENT_ANIM_DEPTH = 8`) instantiates its own independent runtime `StateMachineRuntimeState`, keyed by `instancePath` (e.g., `"inst-card-1"`, `"inst-hero__inst-badge"`), mirroring `InstanceRigPoseMap` (`src/engines/canvas/artwork.tsx`) and `evaluateComponentInstanceWithRigsAtTime`.
   - Setting a parameter, firing a trigger, transitioning, or resetting Instance A MUST NEVER affect Instance B, the parent page's State Machine, or the Component Master definition.

---

## 4. Canonical `.flop` v2 Data Contract

All types defined in this section are pure serializable JSON data contracts intended for `src/core/document/types.ts` (and pure core helpers in `src/core/document/stateMachineModel.ts` in Phase 2E.1).

### 4.1 Reserved Pseudo-State Identifiers

```ts
export const STATE_MACHINE_ANY_STATE_ID = '__any__' as const;
export const STATE_MACHINE_EXIT_STATE_ID = '__exit__' as const;
export const STATE_MACHINE_SCHEMA_VERSION = 1 as const;
```

No authored `AnimationStateNode.id` may equal `'__any__'`, `'__exit__'`, or `'__entry__'`.

### 4.2 Parameter Definitions (`Boolean`, `Number`, `Trigger`)

```ts
export type StateMachineParameterType = 'boolean' | 'number' | 'trigger';

export interface StateMachineBooleanParameter {
  readonly id: string;
  readonly name: string;
  readonly type: 'boolean';
  readonly defaultValue: boolean;
}

export interface StateMachineNumberParameter {
  readonly id: string;
  readonly name: string;
  readonly type: 'number';
  readonly defaultValue: number; // finite number; clamped to [min, max] if bounds provided
  readonly min?: number;         // optional finite lower bound
  readonly max?: number;         // optional finite upper bound (min <= max)
}

export interface StateMachineTriggerParameter {
  readonly id: string;
  readonly name: string;
  readonly type: 'trigger';
}

export type StateMachineParameter =
  | StateMachineBooleanParameter
  | StateMachineNumberParameter
  | StateMachineTriggerParameter;
```

### 4.3 State Definitions

```ts
export type StateLoopOverride = 'inherit' | 'loop' | 'once';

export interface AnimationStateNode {
  readonly id: string;
  readonly name: string;
  /**
   * References an AnimationClip.id in the same owner scope, or `null` for an
   * explicit Rest Pose state (or safe unbinding after referenced clip deletion).
   */
  readonly clipId: string | null;
  /** Playback speed multiplier in [0.1, 4.0]. Default: 1.0 (forward-only in V1). */
  readonly speed?: number;
  /**
   * Controls whether the clip loops while this state is active:
   * - `'inherit'` (default): uses `clip.loop`
   * - `'loop'`: forces looping regardless of `clip.loop`
   * - `'once'`: plays once and clamps at `clip.durationMs`
   */
  readonly loopOverride?: StateLoopOverride;
  /** Optional editor layout metadata (ignored by evaluator; preserved in .flop). */
  readonly position?: { readonly x: number; readonly y: number };
}
```

### 4.4 Conditions & Transitions

```ts
export type StateBooleanConditionOp = 'equals' | 'not-equals';
export type StateNumberConditionOp = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq';
export type StateTriggerConditionOp = 'fired';

export interface StateBooleanCondition {
  readonly parameterId: string;
  readonly op: StateBooleanConditionOp;
  readonly value: boolean;
}

export interface StateNumberCondition {
  readonly parameterId: string;
  readonly op: StateNumberConditionOp;
  readonly value: number; // finite number
}

export interface StateTriggerCondition {
  readonly parameterId: string;
  readonly op: StateTriggerConditionOp;
}

export type StateTransitionCondition =
  | StateBooleanCondition
  | StateNumberCondition
  | StateTriggerCondition;

export type TransitionBlendEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

export type StateTransitionInterruptionPolicy =
  | 'none'
  | 'source-only'
  | 'destination-only'
  | 'any';

export interface StateTransition {
  readonly id: string;
  /** Existing state ID in this machine, or `'__any__'` for Any-State wildcard. */
  readonly fromStateId: string;
  /** Existing state ID in this machine, or `'__exit__'` for Machine Exit. */
  readonly toStateId: string;
  /**
   * Integer priority in [-1000, 1000]. Default: 0.
   * Higher integer value wins when multiple transitions are eligible in the same tick.
   */
  readonly priority: number;
  /**
   * Logical AND list of parameter conditions (0..16).
   * - Empty `conditions` is ONLY valid when `hasExitTime === true` AND `fromStateId !== '__any__'`.
   */
  readonly conditions: readonly StateTransitionCondition[];
  /** When true, transition is eligible only once clip progress reaches `exitTimeNormalized`. */
  readonly hasExitTime: boolean;
  /**
   * Normalized clip progress in [0, 1] when `hasExitTime === true` (default: 1.0).
   * Ignored when `hasExitTime === false`.
   */
  readonly exitTimeNormalized?: number;
  /**
   * Transition cross-fade duration in integer milliseconds [0, 10000].
   * `0` = instant deterministic cut; `> 0` = pre-FK + visual cross-fade.
   */
  readonly durationMs: number;
  /** Blend curve applied to normalized transition progress. Default: `'ease-in-out'`. */
  readonly easing?: TransitionBlendEasing;
  /** Controls whether this transition may be interrupted while in-flight (`durationMs > 0`). */
  readonly interruptionPolicy: TransitionInterruptionPolicy;
  /**
   * When false (default), `'__any__'` and self-targeted transitions do not fire
   * when `toStateId === currentStateId`.
   */
  readonly canTransitionToSelf?: boolean;
}
```

### 4.5 Machine Root Schema

```ts
export type StateMachineExitBehavior = 'hold-last-pose' | 'reset-to-rest' | 'restart-entry';

export interface AnimationStateMachine {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly name: string;
  /** Owning `FolioPage.id` for page machines, or `'component-master'` for components. */
  readonly pageId: string;
  /** At most one machine per page or per component master may have `enabled: true` in V1. */
  readonly enabled: boolean;
  /** Must reference an existing `states[].id` in this machine. */
  readonly defaultStateId: string;
  /** Behavior when a transition enters `'__exit__'`. Default: `'hold-last-pose'`. */
  readonly exitBehavior?: StateMachineExitBehavior;
  readonly parameters: readonly StateMachineParameter[];
  readonly states: readonly AnimationStateNode[];
  readonly transitions: readonly StateTransition[];
  readonly createdAt: string;
  readonly updatedAt: string;
}
```

### 4.6 Host Project Extensions (`.flop` v2)

```ts
// Added as OPTIONAL properties in src/core/document/types.ts (Phase 2E.1):
export interface FolioProjectV2 {
  // ...existing fields untouched...
  stateMachines?: AnimationStateMachine[];
}

export interface ComponentDefinition {
  // ...existing fields untouched...
  stateMachines?: AnimationStateMachine[];
}
```

---

## 5. Parameter Semantics

### 5.1 Boolean Parameters
- Initialized from `param.defaultValue` on machine creation and `reset()`.
- Updated via `setBoolean(paramId, value)`: ignores non-boolean input with a structured diagnostic (`invalid-parameter-value`).
- Conditions:
  - `'equals'`: `current === condition.value`
  - `'not-equals'`: `current !== condition.value`

### 5.2 Number Parameters
- Initialized from `param.defaultValue` (clamped to `[min, max]` if declared).
- Updated via `setNumber(paramId, value)`:
  - Rejects `NaN`, `Infinity`, `-Infinity`, or non-number values (retains previous valid value and emits diagnostic `invalid-parameter-value`).
  - Clamps finite input to `[param.min, param.max]` when bounds are specified.
- Conditions (with floating-point tolerance `STATE_MACHINE_NUMBER_EPSILON = 1e-6` for equality checks):
  - `'gt'`: `current > condition.value`
  - `'gte'`: `current >= condition.value`
  - `'lt'`: `current < condition.value`
  - `'lte'`: `current <= condition.value`
  - `'eq'`: `Math.abs(current - condition.value) <= 1e-6`
  - `'neq'`: `Math.abs(current - condition.value) > 1e-6`

### 5.3 Trigger Parameters (Single-Tick Pulse Semantics)
- Triggers represent discrete edge events (e.g., `"Jump"`, `"Submit"`, `"Hit"`), NOT persistent state.
- Initialized to `fired = false`.
- `fireTrigger(paramId)` marks the trigger pending (`fired = true`) for the current/upcoming `step()`.
- **Consume-on-Transition:** When a transition whose `conditions` include `{ parameterId: T, op: 'fired' }` is selected and executed, trigger `T` is immediately cleared (`fired = false`) so it cannot trigger a second transition in a zero-time hop chain within the same tick.
- **End-of-Tick Auto-Clear:** Any pending trigger that was **not** consumed by a transition during `step()` is deterministically cleared (`fired = false`) at the end of that `step()`.
  - *Rationale:* Prevents stale triggers fired seconds earlier (e.g. during an uninterruptible transition or before `exitTime`) from unexpectedly firing later. Authors who want latched/queued behavior MUST use a `Boolean` parameter.
- `clearTrigger(paramId)` is provided for explicit pre-step cancellation.

---

## 6. Entry / Exit Behavior, Exit Time, Priority & Interruption Policy

### 6.1 Entry Behavior
- When a runtime instance is initialized (`createStateMachineRuntimeState`) or explicitly reset (`resetStateMachineRuntime`):
  1. All parameters are initialized to their declared defaults (`triggers` = `false`).
  2. The machine enters `phase = 'active'` and resolves `defaultStateId` (with deterministic invalid-state recovery per Section 8 if missing).
  3. `stateTimeMs` is initialized to `0`, `completedLoops = 0`, `activeTransition = null`.
  4. Lifecycle events `machine-enter` and `state-enter(defaultStateId)` are emitted.
  5. Initial `t = 0` pose of `defaultStateId` is immediately available before the first non-zero `dtMs` tick.

### 6.2 Per-State Enter / Exit Semantics
- **On Entering State `S`:**
  - `S`'s local clip clock starts deterministically at `0 ms` (never resumes stale time from an earlier visit).
  - `completedLoops` resets to `0`.
  - `state-enter` event is emitted with `{ stateId: S.id, clipId: S.clipId, tickTimeMs }`.
- **On Exiting State `S`:**
  - For an instant cut (`durationMs === 0`), `state-exit(S)` fires immediately before `state-enter(Next)`.
  - For a blended transition (`durationMs > 0`), `state-enter(Next)` fires when the blend starts (so `Next` begins advancing), and `state-exit(S)` fires when the blend completes (`transition-complete`) or is interrupted (`transition-interrupt`).

### 6.3 Machine Exit Behavior (`toStateId === '__exit__'`)
When a transition targets `'__exit__'`:
- **`'hold-last-pose'` (default):** Machine transitions to `phase = 'exited'`, freezes the final evaluated pose (`frozenExitVisualPose`, `frozenExitRigPoses`), stops advancing clip clocks, and emits `machine-exit`. Calling `reset()` re-enters `defaultStateId`.
- **`'reset-to-rest'`:** Machine transitions to `phase = 'exited'`, emits neutral Rest Pose (`{}` visual overrides, `{}` rig poses), stops advancing clip clocks, and emits `machine-exit`.
- **`'restart-entry'`:** Emits `machine-exit`, immediately re-enters `defaultStateId` at `stateTimeMs = 0` (counting as 1 hop toward `MAX_TRANSITIONS_PER_TICK` so a zero-delay `default -> __exit__` cycle cannot loop infinitely), preserves current non-trigger parameter values, and emits `machine-enter` + `state-enter(defaultStateId)`.

### 6.4 Exit Time Rules (`hasExitTime` & `exitTimeNormalized`)
Let `D = clip.durationMs` (for valid clip) and `effectiveLoop = resolveEffectiveLoop(state, clip)` (`state.loopOverride === 'loop' ? true : state.loopOverride === 'once' ? false : clip.loop`). Let `exitNorm = clamp01(transition.exitTimeNormalized ?? 1.0)`.

1. **Rest Pose State (`clipId === null` or missing clip):** Effective duration is `0 ms`; `hasExitTime` is immediately satisfied (`normalizedProgress = 1.0`).
2. **Non-Looping State (`effectiveLoop === false`):**
   - `normalizedProgress = clamp01(stateTimeMs / D)`.
   - Exit time is satisfied iff `normalizedProgress >= exitNorm` (remains satisfied once reached, e.g., when held at the final frame).
3. **Looping State (`effectiveLoop === true`):**
   - Let `prevTimeMs` be the state clock before advancing by `scaledDtMs = dtMs * speed`, and `curTimeMs = prevTimeMs + scaledDtMs`.
   - Let `prevCycle = Math.floor(prevTimeMs / D)`, `curCycle = Math.floor(curTimeMs / D)`.
   - Let `prevNorm = (prevTimeMs % D) / D`, `curNorm = (curTimeMs % D) / D`.
   - Exit time is satisfied during this tick iff:
     - `exitNorm === 0` and `(prevTimeMs === 0 || curCycle > prevCycle)`, OR
     - `exitNorm === 1` and `curCycle > prevCycle`, OR
     - `curCycle > prevCycle` (at least one full cycle boundary was crossed: crossed if `prevNorm < exitNorm || curNorm >= exitNorm || (curCycle - prevCycle) >= 2`), OR
     - `curCycle === prevCycle && prevNorm < exitNorm && curNorm >= exitNorm`.
   - *Guarantee:* Large frame deltas (up to the `100 ms` clock clamp) or `exitTimeNormalized = 1.0` on a looping clip NEVER miss an exit-time boundary.

### 6.5 Transition Priority & Deterministic Tie-Breaking
When multiple outgoing transitions are simultaneously eligible during a tick, the evaluator selects **exactly one winner** using the following strict total order (pre-sorted in `PreparedStateMachine`):

1. **`priority` descending** (higher integer wins; e.g., `10` beats `0`, `0` beats `-5`).
2. **Explicit source before Any-State** (`fromStateId !== '__any__'` beats `fromStateId === '__any__'` at equal priority).
3. **Declaration order ascending** (earlier index in `machine.transitions[]` wins).
4. **Lexicographical `transition.id` ascending** (guaranteed unique tie-breaker).

### 6.6 Interruption Policy (`durationMs > 0`)
While a transition `T_active` (`A -> B`, `durationMs > 0`) is in flight (`0 <= elapsedMs < durationMs`):

| `T_active.interruptionPolicy` | Eligible Interrupting Candidate Set | Required Priority Guard | Behavior on Interrupt |
| :--- | :--- | :--- | :--- |
| **`'none'`** *(default)* | None (transition is atomic until completion) | N/A | Candidate transitions wait until `T_active` completes (unconsumed triggers still clear at end of tick). |
| **`'source-only'`** | Outgoing from `A` + `'__any__'` (excluding `toStateId === B` unless `canTransitionToSelf`) | Any eligible candidate (resolved by Section 6.5 total order) | Captures single frozen snapshot at current `alpha`; emits `transition-interrupted`; starts `Snapshot -> C`. |
| **`'destination-only'`** | Outgoing from `B` + `'__any__'` (excluding `toStateId === B` unless `canTransitionToSelf`) | Any eligible candidate (resolved by Section 6.5 total order) | Captures single frozen snapshot at current `alpha`; emits `transition-interrupted`; starts `Snapshot -> C`. |
| **`'any'`** | Outgoing from `A` + outgoing from `B` + `'__any__'` (excluding `toStateId === B` unless `canTransitionToSelf`) | Any eligible candidate (resolved by Section 6.5 total order) | Captures single frozen snapshot at current `alpha`; emits `transition-interrupted`; starts `Snapshot -> C`. |

**Single-Snapshot Anti-Cascade Guarantee:** Interrupting an in-flight transition ALWAYS freezes the current blended pose (`fromVisualPose`, `fromRigPoses`) into a flat snapshot and blends `Snapshot -> C`. Nested blend trees (`A -> B -> C -> D`) are **strictly forbidden in V1**, capping clip evaluations at **<= 2 per machine per frame** regardless of rapid user input.

---

## 7. Deterministic Evaluation Pipeline & Rig Blending Contract

### 7.1 Pure Step Function Signature

```ts
export interface StateMachineStepInputs {
  readonly setBooleans?: ReadonlyArray<{ readonly parameterId: string; readonly value: boolean }>;
  readonly setNumbers?: ReadonlyArray<{ readonly parameterId: string; readonly value: number }>;
  readonly fireTriggers?: readonly string[];
  readonly clearTriggers?: readonly string[];
}

export interface StateMachineStepResult {
  readonly state: StateMachineRuntimeState;
  readonly sample: StateMachinePoseSample;
  readonly events: readonly StateMachineRuntimeEvent[];
  readonly diagnostics: readonly StateMachineDiagnostic[];
}
```

### 7.2 Fixed Per-Tick Execution Order

Every call to `stepStateMachine(prepared, runtimeState, rawDtMs, inputs, context)` executes these exact steps in order:

1. **Input Sanitization:**
   - If `!Number.isFinite(rawDtMs) || rawDtMs < 0`, clamp `dtMs = 0` and emit diagnostic `invalid-delta-time`.
   - Apply `setBooleans`, `setNumbers`, `fireTriggers`, and `clearTriggers` deterministically in array order onto a fresh parameter snapshot (rejecting unknown IDs or invalid types/NaN with diagnostics).
2. **State Validity Guard:**
   - Verify `runtimeState.currentStateId` still exists in `prepared` (handles live edits / Undo). If missing, run Section 8 recovery immediately.
3. **Exited Phase Short-Circuit:**
   - If `phase === 'exited'`, clear all triggers and return frozen pose (`'hold-last-pose'`) or empty Rest Pose (`'reset-to-rest'`).
4. **Clock Advancement:**
   - If `activeTransition !== null`:
     - Advance `elapsedMs += dtMs` and target `toStateTimeMs += dtMs * toSpeed` (and `fromStateTimeMs += dtMs * fromSpeed` if not frozen-snapshot).
     - If `elapsedMs >= activeTransition.durationMs`: finalize arrival at `toStateId` (`stateTimeMs = toStateTimeMs`, `activeTransition = null`), emit `transition-complete` and `state-exit(fromStateId)`.
   - Else (steady state):
     - Record `prevTimeMs = stateTimeMs`, advance `stateTimeMs += dtMs * stateSpeed`.
5. **Bounded Transition Resolution Loop (`hop = 0; hop < MAX_TRANSITIONS_PER_TICK; hop += 1` where `MAX_TRANSITIONS_PER_TICK = 4`):**
   - Select highest-ranked eligible transition per Sections 6.4–6.6.
   - If none eligible, break.
   - Consume any triggers referenced in the winning transition's conditions.
   - If `toStateId === '__exit__'`: execute Section 6.3 (`'restart-entry'` continues loop; `'hold-last-pose'` / `'reset-to-rest'` breaks).
   - Else if `durationMs === 0`: emit `state-exit`, `transition-start`, `state-enter`, `transition-complete`; switch `currentStateId = toStateId`, `stateTimeMs = 0`; continue loop (if `hop === MAX_TRANSITIONS_PER_TICK - 1` and another zero-time transition is still eligible, emit `transition-hop-limit-reached` diagnostic and break).
   - Else (`durationMs > 0`): start `activeTransition` (capturing snapshot if interrupting), emit `transition-interrupt` (if applicable), `transition-start`, `state-enter(toStateId)`; break loop.
6. **End-of-Tick Trigger Cleanup:**
   - Clear all unconsumed triggers (`fired = false`).
7. **Unified Motion + Pre-FK Rig Pose Evaluation:**
   - Produce `StateMachinePoseSample` using Section 7.3.

### 7.3 Unified Motion Runtime & Pre-FK Bone Blending Contract

To prevent creating a second animation engine AND prevent rigid bone distortion during cross-fades, `evaluateStateMachineOnDocument` plugs directly into existing FOLIO evaluators (`src/engines/animation/evaluator.ts`, `src/engines/animation/boneAnimation.ts`, `src/engines/rig/fkEvaluator.ts`):

1. **Steady State (`activeTransition === null`):**
   - Resolve `clip = clipsById.get(activeState.clipId)`.
   - If `clip` is null/missing: return unmodified `document` (Rest Pose) with zero allocations.
   - Sample `sampleTimeMs = resolveClipSampleTimeMs(clip, stateTimeMs)` (respecting `effectiveLoop`).
   - Delegate directly to `evaluateDocumentWithRigsAtTime(document, [clip], sampleTimeMs, externalRigPoses)` (or `evaluateComponentInstanceWithRigsAtTime` for component instances).
2. **Active Cross-Fade Transition (`activeTransition !== null`, `0 < alpha < 1`):**
   - Compute eased blend weight `w = evaluateTransitionEasing(activeTransition.easing, clamp01(elapsedMs / durationMs))`.
   - **Step A — Visual Tracks (`clip.tracks`, `clip.motionPaths`):**
     - Obtain `fromVisualPoses: MotionPoseMap` (from frozen snapshot or `evaluateClipAtTime(fromClip, fromSampleTimeMs, document)`) and `toVisualPoses: MotionPoseMap` (`evaluateClipAtTime(toClip, toSampleTimeMs, document)`).
     - Compose two `MotionPoseLayer`s through `composeMotionPoseLayers([fromLayer(weight=1), toLayer(weight=w)], baseNodesById)`:
       - Numeric channels (`x, y, width, height, rotation, scale, opacity, radius, strokeWidth, filters, shadow, trim, motionPath`): smooth interpolation `(1 - w) * from + w * to`.
       - Discrete channels (`fill`, `stroke`, `pathMorph`, `trimMode`): snap at `w >= 0.5` (matches existing `composeMotionPoseLayers` contract in `src/engines/animation/preparedClip.ts`).
   - **Step B — Bone Tracks (`clip.boneTracks`) — Pre-FK Joint-Space Interpolation:**
     - Obtain `fromRigPoses: DocumentRigPoseInput` (from frozen snapshot or `evaluateClipBoneTracksAtTime(fromClip, fromSampleTimeMs)`) and `toRigPoses: DocumentRigPoseInput` (`evaluateClipBoneTracksAtTime(toClip, toSampleTimeMs)`).
     - For the union of all `(rigId, boneId)` present in `fromRigPoses` and `toRigPoses`, interpolate local joint channels using existing `interpolateBonePose(fromPose ?? NEUTRAL_BONE_POSE, toPose ?? NEUTRAL_BONE_POSE, w)` (`src/engines/animation/boneAnimation.ts`).
     - Merge any authoring-time `externalRigPoses` on top (if present) and invoke `evaluateDocumentRigsFk(document, blendedRigPoses)` **once**.
   - **Step C — Final Single-Pass Composition:**
     - Compose blended visual layer (`priority: 100`) + single `rig-fk` layer (`priority: 200`) via `composeMotionPoseLayers`, tagged with `sourceKind: 'state-machine'` metadata, and apply non-destructively via `applyAnimatedPosesToDocument`.
   - **Why Pre-FK Matters:** Rigid bone bindings maintain exact bone lengths, parent-child hierarchy attachment, and joint angle/slider/stretch limits throughout the entire cross-fade transition with zero limb collapse.

---

## 8. Invalid State, Dangling Reference & Fault-Isolation Recovery

State Machine execution MUST NEVER throw unhandled exceptions or leave a document in a corrupted state. Every fault mode has a deterministic recovery contract:

| Failure Mode | Trigger Cause | Deterministic Recovery Behavior | Diagnostic Code |
| :--- | :--- | :--- | :--- |
| **Missing `defaultStateId`** | Corrupt `.flop` import or legacy draft | Resolve to `states[0].id` (if `states.length > 0`); if `states` is empty, enter `'fault-rest-pose'` emitting Rest Pose. | `SM_INVALID_DEFAULT_STATE` |
| **Missing active `currentStateId`** | Live edit / Undo removed the active state | Reset runtime immediately to resolved `defaultStateId` at `stateTimeMs = 0`, `activeTransition = null`, emit `recovery` event. | `SM_MISSING_ACTIVE_STATE` |
| **Deleted or missing `clipId`** | Referenced `AnimationClip` deleted or missing in scope | State remains valid & traversable (exit-time = immediate `1.0`, triggers/conditions still work); emits clean Rest Pose (`{}` overrides, `{}` rig poses). | `SM_MISSING_CLIP` *(only if `clipId !== null`)* |
| **Empty clip (0 tracks & 0 boneTracks)** | Author created stub clip | Advance `stateTimeMs` normally across `clip.durationMs` so `hasExitTime` works predictably; emit neutral Rest Pose. | *(None — valid stub)* |
| **Dangling `toStateId` on transition** | Corrupt payload or partial edit | Ignore transition during `prepareStateMachine` (never eligible); preserve all other valid transitions. | `SM_DANGLING_TRANSITION_TARGET` |
| **Dangling `parameterId` or type/op mismatch** | Corrupt payload or parameter deleted | Ignore affected transition during `prepareStateMachine` (fail-closed, never matches silently). | `SM_INVALID_CONDITION` |
| **Infinite zero-duration transition loop** | e.g., `A -> B -> A` with `durationMs: 0` & always-true conditions | Halt hop loop deterministically after `MAX_TRANSITIONS_PER_TICK = 4`; remain on the 4th state for the current tick. | `SM_HOP_LIMIT_REACHED` |
| **Broken / cyclic `RigDefinition`** | Corrupt rig in `document.rigs` | Delegated to `getPreparedRig` fault isolation (`valid: false` rig skipped); sibling rigs and visual tracks continue uninterrupted. | Existing `PreparedRig.diagnostics` |
| **Invalid `dtMs` or `NaN` parameter** | Hostile caller / clock glitch | Clamp `dtMs` to `0`; reject `NaN`/`Infinity` number update and preserve previous valid parameter value. | `SM_INVALID_RUNTIME_INPUT` |

**Diagnostics Surfacing:** Migration/import recovery reports follow the exact pattern of `BoneAnimationRecoveryReport` (`src/core/document/boneAnimationModel.ts` + `src/core/document/migrations.ts`) and surface in `analyzeProjectHealth` (`src/engines/diagnostics/studioProfiler.ts`).

---

## 9. Persistence, Validation, Migration & Cascade Cleanup

### 9.1 `.flop` v2 Persistence & Backward Compatibility
- Persisted as optional `stateMachines?: AnimationStateMachine[]` on `FolioProjectV2` and `ComponentDefinition`.
- When empty (`length === 0`), the field is omitted (`delete project.stateMachines` / `delete component.stateMachines`), keeping clean `.flop` files identical to pre-2E files.
- Compatible with both `.flop` JSON (`src/core/persistence/projectFile.ts`), `.flop` ZIP archive (`src/core/persistence/flopArchive.ts`), and IndexedDB (`src/core/persistence/indexedDb.ts`) with zero container version changes.
- **Component Canvas Export Overlay:** Implemented in `src/app/projectExport.ts` alongside Component Canvas sync. The export snapshot overlays the active buffer's `document`, `animations`, and `stateMachines`, normalizing master machine ownership to `pageId: 'component-master'`.

### 9.2 Strict Schema & Referential Validation (`src/core/document/validation.ts`)
`validateProject` and `validateProjectIncremental` MUST enforce:

1. **Bounds & Resource Guardrails (compatible with `NATIVE_COMMAND_RUNTIME_LIMITS`):**
   - Max `64` state machines per project; max `16` per page or per component master.
   - Max `64` parameters, `64` states, `256` transitions per machine; max `16` conditions per transition.
   - String lengths: `id` `1..128` trimmed, `name` `1..128` trimmed (`1..64` for parameter names).
   - `schemaVersion === 1`, valid ISO `createdAt`/`updatedAt`.
   - `speed` finite in `[0.1, 4.0]`; `priority` safe integer in `[-1000, 1000]`; `durationMs` safe integer in `[0, 10000]`; `exitTimeNormalized` finite in `[0, 1]`.
2. **Uniqueness:**
   - Unique `machine.id` within scope.
   - Unique `parameter.id` and unique `parameter.name` within each machine.
   - Unique `state.id` within each machine; no state may use reserved IDs (`'__any__'`, `'__exit__'`, `'__entry__'`).
   - Unique `transition.id` within each machine.
3. **Referential & Structural Integrity:**
   - `states.length >= 1` and `defaultStateId` exists in `states`.
   - Every `machine.pageId` on `FolioProjectV2.stateMachines` exists in `project.pages`; every `machine.pageId` on `ComponentDefinition.stateMachines` equals `'component-master'`.
   - Every non-null `state.clipId` references an `AnimationClip.id` in the **same owner scope** (`page` clips matching `machine.pageId`, or `component.animations`).
   - Every `transition.fromStateId` is either `'__any__'` or an existing `state.id`.
   - Every `transition.toStateId` is either `'__exit__'` or an existing `state.id`.
   - Every `condition.parameterId` exists in `machine.parameters` and its `op`/`value` strictly matches the parameter's `type` (`boolean`, `number`, or `trigger`).
   - **Static Infinite-Loop Guard:** Reject transitions where `fromStateId === '__any__'` AND `conditions.length === 0`, and reject transitions where `fromStateId !== '__any__'` AND `conditions.length === 0` AND `hasExitTime === false`.
   - **Single Active Machine Guard:** At most one machine per `pageId` (and at most one per `ComponentDefinition`) may have `enabled: true`.
4. **Incremental Validation Parity:**
   - Add `validatedFrozenStateMachinesContext = new WeakMap<object, { pages: unknown; animations: unknown }>()` in `src/core/document/validation.ts`.
   - Add `candidateInput.stateMachines === previousValidProject.stateMachines` to the fast-path guard in `validateProjectIncremental`.

### 9.3 Migration & Recovery (`src/core/document/migrations.ts`)
- Existing `.flop` v1 and v2 projects without `stateMachines` pass migration untouched (`stateMachines` remains `undefined`).
- If a `.flop` file contains recoverable legacy/dangling state machine entries (e.g., a state referencing a clip removed by an external editor, or duplicate parameter precision drift), `migrateProjectToV2WithReport` may normalize/unbind deterministically and record a structured `StateMachineRecoveryReport` without silently dropping valid states or clips. Malformed structural payloads (invalid types, prototype pollution keys) continue to fail closed.

### 9.4 Atomic Cross-Studio Cascade Cleanup (`src/app/editorReducer.ts`)
1. **`delete-animation-clip` (`animation.delete-clip`):** Atomically sets `clipId: null` on any `AnimationStateNode` in the same scope referencing `action.clipId` within the **same `ProjectDelta`**. Undo restores both the clip AND the exact `clipId` binding.
2. **`sync-component-document` (`component.sync-document`):**
   - Accepts optional `stateMachines?: AnimationStateMachine[]` on `ComponentSyncDocumentPayload` and `EditorAction`.
   - Normalizes `pageId: 'component-master'` on all synced machines.
   - Unbinds any `clipId` not present in the synced `nextAnimations` (`clipId: null`).
   - Stabilizes `updatedAt` timestamps on structurally unchanged machines to avoid spurious dirty flags / CAS churn.
3. **`delete-component` (`component.delete`):** Removes the component master along with its `ComponentDefinition.stateMachines`. Detached page instances unpack visual layers and clips via `detachComponentInstanceWithAnimations`, and do **not** unpack component state machines onto the page in V1 (avoiding conflicts with the page's single-enabled-machine invariant).

---

## 10. Native Command Engine & Undo/Redo Contract

All State Machine mutations MUST execute exclusively through the Native Command Engine (`src/core/commands/*`, `src/app/nativeCommandRegistry.ts`, `src/app/nativeCommandExecutor.ts`)—zero direct store writes, zero reducer bypasses.

### 10.1 Command Specifications (3 New Extended Commands: 52 → 55 Total)

| Command Type | Version | Allowed Target | Required Permission | Payload | Coalesce / History |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`state-machine.create`** | `1` | `'project'` | `'animation.update'` | `{ stateMachine: AnimationStateMachine }` | Atomic `ProjectDelta` |
| **`state-machine.update`** | `1` | `'project'` | `'animation.update'` | `{ stateMachine: AnimationStateMachine; coalesceKey?: string }` | Supports `coalesceKey` for continuous graph drag / property edits |
| **`state-machine.delete`** | `1` | `'project'` | `'animation.update'` | `{ stateMachineId: string }` | Atomic `ProjectDelta` |

- **Permission Rationale:** Reusing `'animation.update'` matches `animation.create-clip`, `animation.update-clip`, `animation.delete-clip`, and `animation.update-custom-easings`, keeping `WORKSPACE_USER_CAPABILITIES` consistent without fragmenting animation permissions.
- **Component Scope Execution:** Just like `animation.*` commands, Component Master State Machines are authored via `state-machine.*` commands against the Component Canvas buffer store (`project.metadata.id === 'folio-component-canvas'`) and committed atomically to the canonical project via `component.sync-document` (with CAS guard `expectedUpdatedAt` + `expectedMasterDocument` and `component.update` permission).

### 10.2 Executor Preconditions & Change Events (`src/app/nativeCommandExecutor.ts`)
- `state-machine.create`: Rejects `PRECONDITION_FAILED` if `stateMachine.id` already exists; `TARGET_NOT_FOUND` if `stateMachine.pageId` does not exist in `project.pages`; `PRECONDITION_FAILED` if `stateMachine.enabled === true` and another machine on the same `pageId` already has `enabled === true`.
- `state-machine.update`: Rejects `TARGET_NOT_FOUND` if `stateMachine.id` does not exist or `pageId` does not exist; `PRECONDITION_FAILED` if enabling conflicts with another enabled machine on the same `pageId`.
- `state-machine.delete`: Rejects `TARGET_NOT_FOUND` if `stateMachineId` does not exist.
- `computeProjectChangeDraft`:
  - Sets `projectMetadataChanged = true` when `project.stateMachines` changes.
  - Sets `component.metadataChanged = true` when `component.stateMachines` changes.
- `getPayloadNodeRefs` and `getLockCheckedNodeIds`: Return `[]` for all 3 commands (exhaustive `switch` maintained).

### 10.3 Delta History & Undo/Redo (`src/engines/history/deltaHistory.ts`)
- Extend `ProjectDelta` with:
  ```ts
  readonly stateMachinesChanged?: boolean;
  readonly stateMachinesBefore?: readonly AnimationStateMachine[];
  readonly stateMachinesAfter?: readonly AnimationStateMachine[];
  ```
- Update `isProjectDeltaEmpty`, `computeProjectDelta`, `applyProjectDelta`, and the fast-path guard in `mergeCoalescedProjectDelta` (`!previousDelta.stateMachinesChanged && currentProject.stateMachines === nextProject.stateMachines`).
- Component Master `stateMachines` changes are automatically captured in `ComponentDeltaEntry` (`beforeComponent` / `afterComponent`).
- Guarantee: `Create -> Update -> Delete Clip -> Undo -> Undo -> Redo` reproduces exact canonical equality with zero orphaned clip references or stale revision numbers.

---

## 11. Runtime Lifecycle, Clock, Node Logic Bridge & Export Parity

### 11.1 Runtime Lifecycle & Clock Integration
1. **Clock Source:** Driven by `createMotionRuntimeClock` (`src/engines/animation/runtimeClock.ts`), inheriting `deltaMs <= 100ms` clamp, `document.visibilityState === 'hidden'` auto-pause, `prefers-reduced-motion` suspension, and deterministic `dispose()` cleanup.
2. **Reduced Motion (`prefers-reduced-motion: reduce`):** When reduced motion is active, the State Machine does not run continuous `requestAnimationFrame` transitions; it evaluates `defaultStateId` statically at `t = 0` (or instantaneous cut on explicit state changes).
3. **Authoring vs Playback Mode Separation:**
   - When the user is actively scrubbing a clip in Motion Timeline, authoring keyframes, or posing bones/IK in Rig Editor, the State Machine clock is paused/bypassed so the author sees and edits raw clip keyframes directly.
   - Switching active page, entering/leaving Component Canvas, opening/closing Animation Workspace, or replacing the project synchronously resets and disposes transient State Machine runtime instances in `useLayoutEffect` (matching `useMotionPlayback.ts`).
4. **Node Logic Integration Boundary:**
   - Per `docs/FOLIO_ARCHITECTURE_BLUEPRINT.md`, Node Logic is the authoring workspace for events, conditions, variables, and interactive triggers.
   - Phase 2E.1 established the pure runtime parameter APIs (`setBoolean`, `setNumber`, `fireTrigger`, `reset`) with zero Node Logic schema breakage.
   - Phase 2E.3 wired Node Logic `action.media-animation` (`targetKind: 'state-machine'`) across `catalog.ts`, `validator.ts`, `runtime.ts`, `codegen.ts`, and `actionFields.tsx`, targeting Page and per-instance Component State Machines (`set-param`, `fire-trigger`, `reset`, Boolean toggle, and Scoped Data Pipeline values) in Headless, Live Preview, HTML5, and React TSX without expanding the 31-node catalog.

### 11.2 Truthful Runtime & Export Capability Matrix (V1)

Following the precedent set by `'motion.bone-animation'` in `src/engines/prototype/parity.ts` and `BONE_ANIMATION_EXPORT_CAPABILITIES` in `src/engines/animation/videoExport.ts`, V1 capability parity MUST be declared honestly:

| Target Pipeline | V1 Support Level | Planned / Actual Execution Path | Explicit V1 Truth / Limitation |
| :--- | :--- | :--- | :--- |
| **Headless State Machine Engine (Phase 2E.1)** | **Full** *(Verified)* | `prepareStateMachine` + `stepStateMachine` + `evaluateDocumentWithRigsAtTime` / `evaluateComponentInstanceWithRigsAtTime` | Pure, deterministic headless evaluation with visual tracks, motion paths, pre-FK bone cross-fading, and component instance isolation. |
| **Studio Canvas & Component Instance Runtime (Phases 2E.2–2E.3)** | **Full** *(Verified)* | `StateMachinePanel` + `StateMachineGraphCanvas` + `StateMachineInspector` + `useStateMachinePlayback` (both Component Animation Workspace and Main Canvas Page Rig dock) | 3-pane visual authoring, live Play/Stop/Reset, keyboard shortcuts (`Delete`/`Space`/`Escape`), Auto Layout, and non-destructive Studio Canvas evaluation. |
| **Node Logic ↔ State Machine Bridge (Phase 2E.3)** | **Full** *(Verified)* | `action.media-animation` (`targetKind: 'state-machine'`) across `catalog.ts`, `validator.ts`, `runtime.ts`, `codegen.ts`, `actionFields.tsx` | Supports Page and Component Instance State Machines (`set-param`, `fire-trigger`, `reset`, Boolean toggle, Scoped Data Pipeline values) in Headless, Live Preview, and React TSX. |
| **Live Preview & Standalone HTML5 Export (Phase 2E.3)** | **Full** *(runtime parity matrix)* | `buildLivePreviewStateMachineScript` (`window.__FOLIO_SM__`) + `buildLivePreviewBoneRigScript` + `LivePreviewPane` Interactive HUD | Zero-`eval`, CSP-safe runtime with Boolean/Number/Trigger parameters, 1D/2D blend, Override/Additive pose composition, eased cross-fades, per-instance isolation, Node Logic dispatch, and Bone Rig FK / pre-FK bone cross-fades. Plain CSS/SMIL is a separate, narrower target. |
| **React TSX Codegen (Phase 2E.3)** | **Full** *(runtime parity matrix)* | `compileReactProjectFiles` emits `src/motion/useFolioStateMachine.ts` + `useFolioStateMachine(FOLIO_STATE_MACHINES)` and the Bone Rig FK hook | Strict-TS runtime hooks support Page and Component Instance State Machines, Node Logic dispatch, Bone Rig FK playback, and pre-FK bone cross-fades. |
| **MP4 / MOV / WebM / GIF / PNG Sequence Export** | **Partial — Page State Machine** *(CI-verified)* | `createStateMachineRasterExportSession` + `renderStateMachineFrameToCanvas` + `exportMotionAnimation` | Page-scoped State Machines run through the native `evaluateStateMachineOnDocument` evaluator for each sequential raster frame. Uses saved Boolean/Number parameter defaults and deterministic clip/transition timing; supports loop rollover reset. The Motion Export modal offers this target for raster formats only. Trigger/event-script injection and Component-scoped State Machines are not included. Ordinary Animation Clip raster export remains supported. |
| **Motion JSON Export** | **No State Machine runtime in V1** *(clip-level partial export)* | `buildMotionClipJson` | Individual clip data/keyframes can be serialized, but the output does not bundle State Machine evaluation, transitions, parameter handling, or a runtime player. Bone-track JSON is raw keyframe data only (no baked rig runtime). |
| **Static CSS `@keyframes` / Animated SVG SMIL** | **Unsupported in V1** | `compilePageAnimationsCss` / `svgExport.ts` | Pure CSS/SMIL without JS cannot evaluate dynamic parameters or triggers; HTML5 export uses the bundled JS runtime instead. |

---

## 12. Performance Budget & Low-Spec Hardware Guardrails

### 12.1 Architecture for Zero-Allocation Hot Path
1. **`WeakMap<AnimationStateMachine, PreparedStateMachine>`:**
   - Compiles an immutable `AnimationStateMachine` once into flat indexed structures:
     - `states: readonly PreparedState[]` + `stateIndexById: ReadonlyMap<string, number>`
     - `parameters: readonly PreparedParameter[]` + `paramIndexById: ReadonlyMap<string, number>`
     - `outgoingByStateIndex: readonly (readonly PreparedTransition[])[]` — pre-filtered and pre-sorted by `(priority DESC, isExplicitSource DESC, declarationIndex ASC, id ASC)`
     - `anyStateTransitions: readonly PreparedTransition[]` — pre-sorted by the same total order
     - `diagnostics: readonly StateMachineDiagnostic[]`
   - Zero sorting, zero schema scanning, and zero `JSON.stringify` during `stepStateMachine`.
2. **Complexity Guarantees:**
   - Steady-state tick: **O(K)** where `K` = outgoing transitions of current state + Any-State transitions (typically `<= 10`).
   - Clip evaluation: **<= 1 clip** in steady state, **<= 2 clips** during cross-fade (guaranteed by single-snapshot interruption policy).
   - Rig FK evaluation: **<= 1 FK pass per rig per frame** even during cross-fade (because bone poses blend pre-FK).
3. **Bone Track Caching (Implemented in Phase 2E.1):**
   - `evaluateBoneTrackAtTime` (`src/engines/animation/boneAnimation.ts`) uses `sortedBoneKeyframesCache = new WeakMap<BoneAnimationTrack, CachedSortedBoneKeyframes>()` with binary-search segment lookup, eliminating per-frame sorting during bone-heavy State Machine cross-fades while preserving all Phase 2D.1 behavior.

### 12.2 Target Budgets (Aligned with Phase 1 & Phase 2A Baselines)

Reference baselines from `docs/reports/MOTION_BENCHMARK_PHASE1.md` and `docs/reports/RIG_BENCHMARK_PHASE2A.md` (Linux gVisor 4-core Node v22.23.5):
- Motion clip eval: 20 nodes `0.10–0.16 ms/f`, 120 nodes `0.17–0.24 ms/f`, 20 component instances `0.21–0.49 ms/f`.
- Rig FK eval: 20 bones `0.14–0.58 ms/f`, 100 bones `0.15–1.15 ms/f`.

| Metric | Target Budget (V1) | Notes |
| :--- | :--- | :--- |
| **State Machine logic step (single machine, 16 states, 32 transitions)** | **`< 0.05 ms/frame`** | Pure transition/condition/clock evaluation excluding clip/FK. |
| **20 active Component Instance State Machines (logic step total)** | **`< 0.50 ms/frame`** | Per-instance isolated state stepping. |
| **Combined SM cross-fade + Clip + Rig FK (100 bones, 120 nodes)** | **`< 2.00 ms/frame`** | Leaves `>= 14.5 ms` of the `16.67 ms` (60 FPS) budget for DOM/SVG/Canvas rendering on low-spec hardware. |
| **Zero-time transition loop guard** | **`MAX_TRANSITIONS_PER_TICK = 4`** | Hard ceiling prevents main-thread freeze on cyclic graphs. |

> **Verification Caveat:** Node.js micro-benchmarks are deterministic regression guards only and MUST NOT be reported as proof of 60 FPS real-browser performance on low-spec Windows 10 laptops (manual browser profiling remains required before final milestone sign-off).

---

## 13. Strict V1 Boundaries & Non-Goals

The following capabilities remain **explicitly OUT OF SCOPE for State Machine V1** (Phases 2E.0–2E.3) and are **not** implemented or claimed:

1. **Mesh Skinning / Vertex Deformation** (bindings remain `kind: 'rigid'` only).
2. **Elastic Spring / Secondary Physics Simulation** (`spring-physics` priority `400` remains reserved).
3. **Arbitrary nested Blend Tree graphs** (V1 has a single authored 1D Blend State and a normalized inverse-distance 2D Blend Space, not a general recursive graph of blend nodes).
4. **Sub-State Machines, Hierarchical States, Parallel Regions, and nested state-graph composition** (V1 uses a flat graph per machine; this does not negate the implemented per-state Override/Additive pose modes or weighted layer composition).
5. **Keyframed IK target/constraint tracks authored on the Motion Timeline** (the rig poser and supported State Machine constraints do not create a second keyframe-track format for runtime IK targets).
6. **Negative / Reverse Playback Speeds (`speed < 0`)** (V1 supports forward `speed in [0.1, 4.0]` only).
7. **Arbitrary Scripted Expressions or Side-Effect Actions Inside States** (states emit structured lifecycle events only; complex interaction logic belongs in Node Logic).
8. **Interactive Trigger/Event-Script and Component-Scoped State Machine Raster Export** (Page-scoped State Machine raster export is supported for MP4/MOV/WebM/GIF/PNG Sequence using saved Boolean/Number defaults; scripted Trigger inputs and Component-scoped machine orchestration are not included. Pure CSS `@keyframes` and Animated SVG SMIL without JS still cannot evaluate dynamic State Machine parameters/triggers).
9. **Native CSS / Animated SVG SMIL Bone Rig FK** (Bone Rig FK is supported in Live Preview, standalone HTML5/HTML+CSS with the bundled JavaScript runtime, React TSX, and raster video/GIF/PNG export; plain CSS `@keyframes` and Animated SVG SMIL do not emit the bone-rig runtime).

---

## 14. Historical Phased Implementation Record (Phases 2E.1–2E.4 — Completed)

> **Historical Note:** This section preserves the phased implementation record rather than pending work. Phases 2E.1–2E.3 are covered by the existing acceptance/benchmark evidence; Phase 2E.4 is verified by the dedicated raster export regressions and the successful CI workflows for its implementation commits.

1. **Phase 2E.1 — Headless Core, `.flop` v2 Persistence, Native Commands & Evaluator (Completed & Verified):**
   - **Core Schema & Pure Model (`src/core/document/`):** Added optional `stateMachines?: AnimationStateMachine[]` to `FolioProjectV2` and `ComponentDefinition` (`src/core/document/types.ts`) and created `src/core/document/stateMachineModel.ts` (zero engine imports) with canonical limits, normalization, `unbindDeletedClipFromStateMachines`, `cleanupStateMachinesForClips`, and deterministic legacy recovery.
   - **Validation & Migration (`src/core/document/validation.ts`, `migrations.ts`, `studioProfiler.ts`):** Added `isAnimationStateMachine`, `isAnimationStateMachineList`, `validateStateMachineReferences`, `validatedFrozenStateMachinesContext`, `validateProjectIncremental` fast-path guard, non-destructive `migrateProjectToV2WithReport` recovery, and Scene Profiler health reporting.
   - **Native Commands, Reducer, Component Sync & Delta History:** Added `state-machine.create`, `state-machine.update`, and `state-machine.delete` (bringing `ALL_NATIVE_COMMAND_REGISTRY` to **55** commands across **23** permissions), atomic `delete-animation-clip` unbinding, Component Canvas sync (`componentCanvasSync.ts`, `component.sync-document`, `projectExport.ts`), and `ProjectDelta` tracking (`deltaHistory.ts`).
   - **Prepared State Machine & Evaluator (`src/engines/animation/stateMachine.ts`, `stateMachineEvaluator.ts`):** Implemented `WeakMap`-cached `PreparedStateMachine`, deterministic `stepStateMachine` (Boolean/Number/Trigger, exit time, priority tie-breaking, interruption policies with single-snapshot anti-cascade, Entry/Exit, hop limit, invalid-state recovery), pre-FK bone cross-fading, and per-instance isolation (`tests/stateMachinePhase2e1.test.ts` + `npm run benchmark:state-machine`).
2. **Phase 2E.2 — Visual State Machine Studio UI & Live Studio Playback (Completed & Verified):**
   - Built 3-pane visual editor (`StateMachinePanel.tsx`, `StateMachineGraphCanvas.tsx`, `StateMachineInspector.tsx`, `stateMachineEditorModel.ts`, `useStateMachinePlayback.ts`) embedded as the 3rd tab (`Motion | Bones | State Machine`) in Component Animation Workspace with Dark + Light theme styling and unit tests (`tests/stateMachineEditorModel.test.ts`).
3. **Phase 2E.3 — Full-Stack Runtime, Node Logic Bridge, Main Canvas Page SM Dock & Interactive Live Preview HUD (Completed & Verified):**
   - Added zero-`eval`, CSP-safe Live Preview / Standalone HTML5 runtime (`window.__FOLIO_SM__`) and React TSX hook (`src/motion/useFolioStateMachine.ts`, `useFolioStateMachine(FOLIO_STATE_MACHINES)`) in `stateMachineCodegen.ts`, `htmlCssCompiler.ts`, and `reactCompiler.ts`, updating `RUNTIME_FEATURE_PARITY_MATRIX` (`motion.state-machine`: `full` across Headless, Live Preview, and React TSX for visual tracks).
   - Wired Node Logic `action.media-animation` (`targetKind: 'state-machine'`) across `catalog.ts`, `validator.ts`, `runtime.ts`, `codegen.ts`, `actionFields.tsx`, and `NodeLogicWorkspace.tsx`.
   - Added Main Canvas Page Rig dock (`Bones | State Machine`), panel keyboard shortcuts (`Delete`/`Backspace`, `Space`, `Escape`), `Auto Layout`, and Live Preview **State Machine Live Controls** HUD (`LivePreviewPane.tsx` via `folio:sm-snapshots` / `folio:sm-dispatch`), verified by `tests/stateMachinePhase2e3.test.ts` and permanent Chromium E2E suite `tests/stateMachinePhase2e.browser.test.mjs`.
4. **Phase 2E.4 — Page State Machine Raster Export (Completed & CI-Verified):**
   - Added an explicit **Animation Clip / Page State Machine** target to `MotionExportModal.tsx`. When a Page State Machine is selected, only MP4, MOV, WebM, GIF, and PNG Sequence are enabled; unsupported vector/runtime-less targets remain disabled.
   - Added a sequential `StateMachineRasterExportSession` in `videoExport.ts`. `renderStateMachineFrameToCanvas` delegates each frame to the native `evaluateStateMachineOnDocument` evaluator, carries runtime state between frames, and resets to the machine default when the frame timeline rolls back for a new loop pass.
   - Raster encoder paths (including H.264/MediaRecorder/MJPEG and lossless fallbacks) share the same session. PNG Sequence manifests identify the export target, State Machine ID/name, and the Boolean/Number parameter defaults used.
   - Regression coverage verifies Exit-Time transition rendering, loop rollover reset, and the public `exportMotionAnimation` PNG ZIP path. Current scope is Page machines with saved parameter defaults; Trigger/event-script input and Component-scoped State Machine raster export remain out of scope.
