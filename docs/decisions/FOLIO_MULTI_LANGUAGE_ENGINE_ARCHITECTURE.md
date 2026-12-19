# FOLIO Multi-Language Engine Architecture Decision

**Decision ID:** FOLIO-ADR-ML-001  
**Version:** 1.0  
**Date:** 2026-12-19  
**Status:** Agreed architectural direction; implementation is benchmark-gated  
**Scope:** FOLIO editor, native project model, layout, geometry, motion, character physics, rendering, persistence, and future collaboration

> This document records the product-owner decision and target architecture. It does not claim that proposed languages, solvers, or engines are already implemented. The current implementation record remains [Architecture](../ARCHITECTURE.md); the target system blueprint remains [FOLIO Architecture Blueprint](../FOLIO_ARCHITECTURE_BLUEPRINT.md).

## 1. Decision summary

FOLIO will use **one canonical project model, one versioned engine-data contract, and multiple specialized compute/reasoning engines**. It will not become a collection of languages competing to own the same work.

The governing decisions are:

1. TypeScript remains the browser application, UI, DOM/CSS, renderer orchestration, project coordination, and fallback layer.
2. The versioned .flop JSON AST remains the canonical and portable source of project truth. A typed runtime IR is derived from it; it never becomes a competing project file format.
3. Rust compiled to WebAssembly is the preferred candidate for measured CPU-intensive numerical kernels. It is not a mandate to rewrite the current TypeScript engines.
4. WGSL/WebGPU is an optional accelerator for sufficiently large data-parallel workloads. It must never be required for correctness or basic editing.
5. Layout and structural reasoning use specialized approaches: a linear constraint solver where appropriate, Prolog/CLP-style inference for candidate structures, and Z3/SMT for bounded symbolic/discrete decisions where it demonstrates value. These systems must not be duplicated without evidence.
6. Character physics, IK, rendering, and spatial queries retain domain-specific algorithms; they are not forced into one universal optimizer.
7. Lean 4 and K Framework are development-time specification/verification tools, not editor runtime dependencies.
8. Python and selected numeric languages are research and test tools. SQLite is an optional persistence/indexing technology, not a replacement for .flop or the current IndexedDB adapter.
9. Every migration is benchmark-first, parity-tested, feature-gated, reversible, and evaluated on target low-spec hardware.
10. The engineering moat is the integrated system, its behavior corpus, deterministic contracts, export fidelity, and accumulated edge-case handling—not an allegedly uncopyable equation.

## 2. Non-negotiable foundations

### 2.1 Canonical project truth

- .flop remains the versioned project source of truth.
- The current .flop v2 JSON format remains supported. Any future format/container change requires a separate versioned migration decision.
- Runtime IR, solver state, GPU buffers, caches, spatial indexes, and physics state are derived state. They must be rebuildable from project data plus explicitly serialized runtime/session state where required.
- IndexedDB remains the current browser persistence adapter. SQLite may be evaluated for a demonstrated query/indexing workload, but it must not silently replace the existing adapter or move project truth away from .flop.
- Stable project/node/component/asset identities must survive all engine boundaries.

### 2.2 Native boundaries

- Keep src/core framework-independent.
- User-visible mutations return through typed FOLIO contracts and the Native Command Engine. A solver or native module must not directly mutate UI state or bypass command validation/history.
- Every external engine has a versioned input/output contract, typed diagnostics, explicit ownership, cancellation behavior, and a fallback policy.
- No engine may silently discard unknown project fields or custom code.
- Proposed engines remain absent from production until their acceptance gates pass.

### 2.3 One graph, many specialist solvers

The Unified Constraint Graph is the coordination and dependency model. It is **not** one solver and does not require every constraint to be solved in one mathematical system.

It records relationships and invalidation across structure, layout, geometry, temporal motion, physics, assets, interaction, and export. Specialist solvers consume bounded views of this graph and return validated results.

## 3. Language and technology decisions

| Technology | Decision | Concrete FOLIO responsibility | Deployment class |
|---|---|---|---|
| TypeScript | Required foundation | UI, DOM/CSS, event orchestration, project APIs, command coordination, renderer adapters, fallback/reference implementations | Production runtime |
| Rust + WebAssembly | Preferred native compute candidate | Measured geometry, path/mesh deformation, spatial kernels, IK, physics, and other CPU-bound numeric work | Optional, lazy-loaded runtime module after benchmarks |
| WGSL + WebGPU | Approved optional accelerator | Large image/video filters, particles, mesh/vertex batches, and other data-parallel kernels | Optional runtime capability |
| Cassowary/Kiwi-class linear solver | Approved specialist candidate | Incremental linear equalities/inequalities and UI layout constraints | Runtime only if existing TS layout baseline is insufficient |
| Prolog / CLP | Approved reasoning prototype | Infer candidate groupings, layout patterns, hierarchy, and symbolic relationships from freeform arrangements | Isolated Worker/prototype first |
| Z3 / SMT-LIB / Optimize | Approved bounded solver candidate | Discrete structure choices, satisfiability, finite/symbolic constraints, and lexicographic objective selection | Lazy Worker or offline service; never on every pointer/frame tick |
| Lean 4 | Approved verification tool | Prove selected mathematical invariants and properties of critical pure kernels | Development/CI only |
| K Framework | Approved semantics tool | Specify and test command, AST, and state-machine transition semantics | Development/CI only |
| Python | Approved research tool | Benchmark analysis, corpus generation, differential tests, fuzzing, image comparisons, ML experiments | Development/CI only |
| Julia | Optional research tool | Numeric prototyping and independent algorithm comparison | Research only |
| Futhark | Optional narrow research tool | Explore array-parallel kernels before deciding whether Rust or WGSL is better | Research only |
| BQN/APL | Optional algorithm notebook | Explore array transformations and compact reference formulations | Research only |
| SQLite/SQL | Conditional support technology | Search/index/history/asset metadata only when a measured workload justifies it | Optional persistence adapter; not canonical project truth |
| Erlang/Elixir | Future conditional technology | Dedicated collaboration/synchronization or resilient job services if product scale requires it | Separate backend/service |
| Mercury | Not selected for runtime | May be compared against Prolog in an isolated reasoning prototype if static modes/determinism solve a measured problem | Research only |
| Racket | Not selected for runtime | Possible DSL/macro experiment only if a concrete authoring-language requirement appears | Research only |
| Ada/SPARK | Not selected initially | Reconsider only if a safety-critical subsystem needs proof support not adequately served by Lean and tests | Research only |
| OCaml/Haskell | Not selected | No distinct current FOLIO workload justifies another production language | Do not add |
| Zig | Not selected | Overlaps with Rust low-level responsibilities without a demonstrated advantage | Do not add |
| Chapel | Not selected | HPC-scale parallel workloads do not currently justify it | Do not add |
| Lua | Not selected | TypeScript/Node Logic already cover current extension and behavior needs | Do not add unless a concrete embedded scripting/plugin requirement emerges |
| COBOL | Rejected for current product | No relevant browser creative-engine workload | Do not add |

**Important:** “Approved” means approved to prototype or evaluate in the stated role, not approved for immediate inclusion in the shipped bundle. Prolog and Z3 must prove distinct value; do not ship both merely because both are available. Start with a TypeScript heuristic baseline, compare a Prolog/CLP inference prototype for candidate generation, and compare Z3 for bounded consistency/selection. Keep whichever passes correctness, latency, bundle, memory, and maintainability gates.

## 4. Unified Constraint Graph and state model

Represent the project/runtime dependency model as:

    G = (V, E_s, E_d, E_t, E_p, E_a, E_x)

Where:

- V: stable project entities and typed properties.
- E_s: structural relationships, parent/child, grouping, component and hierarchy links.
- E_d: data and layout dependencies.
- E_t: temporal dependencies, animation clips, state transitions, and timelines.
- E_p: physics relationships, joints, colliders, springs, and support contacts.
- E_a: asset dependencies and derived media data.
- E_x: rendering, code-generation, preview, and export dependencies.

A runtime entity may be modeled as:

    S_i = (z_i, x_i, q_i, v_i, m_i)

- z_i: discrete structural choice or mode.
- x_i: continuous geometry and transform values.
- q_i: animation/state-machine state.
- v_i: velocity and other dynamic state.
- m_i: semantic metadata, ownership, capabilities, and constraints.

The graph must distinguish persisted project facts from ephemeral simulation/cache state. Dirty propagation follows declared dependency edges and solver-specific dependencies; it must not blindly recompute every node in a connected project graph.

## 5. ACFE — Adaptive Constraint-Fidelity Engine

**ACFE** is the name for the proposed FOLIO orchestration strategy. It is a composition of established methods and FOLIO-specific integration policies, not a claim that the formulas below are a novel proven solver.

### 5.1 Discrete reasoning before continuous solving

Let z represent discrete choices such as layout kind, grouping, parent selection, grid membership, or solver mode.

    z* ∈ argmin_z F_discrete(z; G)
         subject to H_k(z) = true for required structural rules

Use Prolog/CLP to infer and rank plausible candidate structures where relational search is valuable. Use Z3/SMT when symbolic constraints, satisfiability, or bounded discrete optimization are required. The result must include provenance, confidence/ambiguity, and an explicit “no safe inference” outcome.

Do not ask Z3 to be a universal nonlinear geometry or real-time physics engine. Handle timeout, unknown, and unsat as explicit outcomes; retain the user's freeform structure when inference is ambiguous.

### 5.2 Continuous layout and geometry

For a selected structure z, solve a bounded local problem:

    minimize over Δx:
      1/2 || W^(1/2) (J Δx + r) ||^2
      + λ/2 || D Δx ||^2

    subject to:
      A Δx = -c(x)
      G Δx ≤ -h(x)

Where:

- x contains positions, sizes, transforms, and other continuous values.
- r is the current residual vector.
- J is the Jacobian of residuals.
- W weights soft preferences.
- D regularizes/damps unstable or underdetermined updates.
- λ is the damping parameter.
- A and c encode active equality constraints.
- G and h encode active inequality constraints.

Use linear incremental solvers (Cassowary/Kiwi-class) for linear layout relationships. Use sparse damped Gauss–Newton/Levenberg–Marquardt or SQP only for nonlinear geometry problems where profiling and problem structure justify them. Use suitable sparse linear algebra in Rust if/when a Rust kernel is proven beneficial.

Do not treat all visual preferences as hard constraints. FOLIO is a creative editor: overlap, clipping, off-frame placement, and freeform arrangements may be intentional.

Hard constraints are limited to true invariants and explicit user-authored requirements, for example:
- IDs and references are valid and stable.
- Required values are finite and valid for their declared types.
- Required parent/component relationships are consistent.
- Locked values are not changed by an automatic solver.
- Explicitly pinned or user-authored constraints are respected.

Containment, no-overlap, alignment, spacing, aspect ratio, and clipping are conditional rules or soft preferences according to object semantics and user intent. For example, rectangle non-overlap is a disjunction:

    x_i + w_i ≤ x_j
    OR x_j + w_j ≤ x_i
    OR y_i + h_i ≤ y_j
    OR y_j + h_j ≤ y_i

It is only enforced when the selected layout policy actually requires non-overlap; it must not be imposed globally on a freeform canvas.

Use lexicographic priorities or explicit constraint tiers for non-negotiable priorities rather than fragile, arbitrarily huge scalar weights.

### 5.3 Dirty-island incremental solving

For a mutation set M_t, derive the bounded work region using declared dependencies:

    I_t = DependencyClosure(M_t, E_d, E_s, E_t, E_p, E_a, E_x)

The closure must be domain-aware and stop at valid dependency boundaries. Cache keys include relevant input versions, solver version/configuration, and dependency fingerprints. A result is invalidated when any dependency that affects it changes.

A small local edit should not trigger a full-project solve. The system must also avoid stale-cache reuse and cycles of mutual invalidation.

### 5.4 Adaptive fidelity and compute scheduling

For each candidate task j, estimate marginal perceptual benefit per resource cost:

    B_j =
      (ExpectedPerceptualErrorReduction_j
       × InteractionUrgency_j
       × Sensitivity_j
       × Confidence_j)
      /
      (PredictedCPUCost_j
       + PredictedGPUCost_j
       + TransferCost_j
       + MemoryPressureCost_j
       + ε)

Select tasks under the current frame/device budget:

    maximize Σ B_j
    subject to Σ ResourceCost_j ≤ AvailableBudget

Inputs are normalized/calibrated from observed behavior; they are not arbitrary magic constants. The scheduler accounts for visibility, screen-space importance, active pointer/keyboard interaction, residual error, sensitivity, confidence, predicted compute/transfer cost, memory pressure, and device capability.

**Safety rule:** fidelity may be reduced for non-critical visual refinement, background simulations, and previews. It may not be reduced by violating hard invariants, losing committed user input, corrupting project state, or allowing unsafe collision/state transitions. A lower-quality preview must be clearly separated from committed/final output where relevant.

### 5.5 Separate temporal and physical solvers

Do not fold all simulation into the static geometry optimizer.

- IK: evaluate CCD and FABRIK for interactive chains; use the smallest solver meeting rig requirements.
- Character and secondary physics: use fixed-step simulation with bounded substeps. Evaluate XPBD for distance, spring, cloth, hair, and related constraints.
- Collision: broad-phase through an appropriate spatial hash, BVH, or R-tree; choose based on update/query profile.
- Moving colliders and support contacts must have explicit identity, velocity sampling, and time semantics.
- Rendering interpolation is distinct from authoritative simulation state.

Use deterministic step ordering and explicit handling for large delta times, pause/resume, tab throttling, and dropped frames.

## 6. Solver selection — no universal solver

| Problem shape | Preferred candidate | Do not use it for |
|---|---|---|
| Linear incremental UI constraints | Cassowary/Kiwi-class | General nonlinear physics |
| Discrete structure or symbolic consistency | Prolog/CLP, Z3/SMT after comparison | Every pointer move or continuous geometry |
| Nonlinear continuous geometry | Damped Gauss–Newton/LM or SQP on sparse active islands | Discrete grouping and state-machine branching |
| Boolean/integer layout choices | SMT/CP-SAT/MIP when bounded and justified | Ordinary freeform drag updates |
| IK chains | CCD/FABRIK initially; compare higher-order methods if needed | Cloth/particle simulation |
| Character/secondary motion | XPBD/PBD-style constraints plus suitable integration | Static layout |
| Collision queries | Spatial hash/BVH/R-tree selected by measured workload | Solving layout objectives |
| Data-parallel media/particles/mesh | WGSL/WebGPU if transfer+dispatch cost pays off | Small serial dependency chains or DOM updates |

A hybrid problem may pass data between solvers, but each hand-off must define which engine owns the authoritative result and how conflicts are reconciled.

## 7. Runtime pipeline and ABI rules

    .flop v2 JSON AST
        ↓ validate / migrate / resolve stable IDs
    Typed Unified Runtime IR
        ↓ dependency graph + dirty island + task plan
    Reasoning Worker (optional) ── discrete candidate/constraints
    Linear Layout Solver ───────── linear constraints
    Rust/WASM Worker ───────────── numerical geometry/IK/physics
    WGSL/WebGPU ────────────────── selected parallel kernels
        ↓ typed result + diagnostics + version checks
    Native Command / commit boundary
        ↓
    TypeScript renderer, preview, export and UI

Rules:

1. The typed IR is derived from .flop and has an explicit schema/version. It is not another canonical project store.
2. Use stable IDs, typed flat buffers, explicit units, coordinate-space identifiers, and ownership metadata.
3. Avoid per-node JSON serialization or thousands of JS↔WASM/GPU calls per frame. Batch work and keep long-lived numeric buffers in the owning engine where possible.
4. Use explicit handles and memory ownership. Define buffer lifetime, growth, alignment, bounds, and cancellation behavior.
5. Workers own expensive/off-main-thread work. The main thread remains responsive and applies only results whose project revision and dependency versions are still current.
6. GPU buffers should remain resident across related operations when that improves performance; do not round-trip large buffers without need.
7. Engine errors must identify engine/version, task, input revision, affected entity/constraint, and whether fallback was used.
8. Feature detection and capability selection happen at runtime. No GPU or solver availability may be assumed.
9. All optional engines can be disabled independently; basic editing and file opening must still work.
10. External engine results pass validation and the existing mutation/command boundary before becoming canonical project state.

### 7.1 Native Engine Contract v1 — implemented contract primitives

The repository defines a versioned negotiation surface in src/core/kernels/nativeEngineContract.ts:

- Engine descriptors advertise supported contract and derived-IR schema versions, named capabilities, transports, memory ownership modes, and explicit request/response/buffer/concurrency limits.
- Capability negotiation selects a mutually supported transport and ownership mode, or returns typed incompatibility reasons. Required capabilities and required transport/ownership modes never silently fall back.
- NativeEngineIrEnvelope identifies its source as .flop JSON v2, carries a project revision, and makes coordinate space, length, angle, and time units explicit. It is derived runtime data, not a second persisted project format.
- Buffer descriptors record byte offset/length, alignment, element type, ownership, and lifetime. The validator checks safe integer ranges, power-of-two alignment, allowlisted element types, ownership/lifetime tags, element alignment/length, allocation limits, and backing-buffer bounds before an adapter accesses memory.
- Engine descriptors and requirements are treated as untrusted runtime data even though the application API is typed. Duplicate/unknown enum values, malformed version lists, invalid limits, and malformed nested shapes return typed `INVALID_DESCRIPTOR` / `INVALID_REQUIREMENT` issues instead of throwing while inspecting a manifest.
- Compute Worker v1 remains a structured-clone message protocol. It does not transfer or detach caller buffers. Future transferable/shared/WASM-linear-memory ownership modes must be negotiated explicitly rather than assumed.
- Spatial-index sync is stateful inside both the Worker and the TypeScript fallback. If a sync is aborted or becomes stale, dependent queries wait for outstanding Worker work where applicable and restore the last accepted snapshot (or an empty index when none exists) before querying. Concurrent Worker repair requests share one repair operation; `tests/computeKernelProtocol.test.ts` asserts that simultaneous dependent queries produce one repair snapshot. If Worker recovery occurs after an unaccepted sync may have mutated its index, the TypeScript fallback is marked dirty and rebuilt from the last accepted snapshot before dependent queries. Abort cancels result delivery, not synchronous work already executing.
- Worker fallback, cancellation, stale-result rejection, and protocol-error counters are exposed through compute runtime status.

These are implemented contract and validation primitives, not a claim that Rust, WebGPU, a complete universal IR, or every advertised capability is already active. The existing TypeScript kernels remain the correctness fallback. Native engine activation requires separate adapter implementation, parity tests, memory/latency benchmarks, and low-spec device acceptance.
## 8. Determinism, numerical correctness, and fallback

- Keep a trusted TypeScript/reference path for newly ported kernels until parity and maintenance costs justify retirement.
- Use canonical iteration order, explicit floating-point policy, fixed simulation steps where applicable, seeded randomness for procedural behavior, and versioned solver settings.
- Test numerical invariants and error bounds, not only screenshot similarity.
- CPU results are the reference for authoritative deterministic calculations unless a later per-domain decision explicitly establishes another authority.
- GPU results may be accepted within a documented tolerance for preview/accelerated workloads. Do not promise bit-for-bit parity across different GPUs/drivers.
- Compare exports and browser runtime against the same semantic project inputs.
- If Rust/WASM is unavailable, fall back to the TypeScript implementation.
- If WebGPU is unavailable or not beneficial, fall back to Rust CPU or TypeScript.
- If a reasoning engine is unavailable, times out, returns unknown, or is ambiguous, preserve the user's current structure and use conservative TypeScript heuristics.
- If a solver result is stale, malformed, infeasible, or fails validation, reject it rather than partially committing it.

## 9. Low-spec device policy

FOLIO must remain usable on low-spec Windows laptops, integrated GPUs, and mobile browsers.

- Start with capability detection and short, representative benchmarks; do not infer that GPU is faster from its presence.
- Keep the common edit path lean. Load optional solvers lazily and only when a feature needs them.
- Bound worker count, memory growth, substeps, solver iterations, and background task concurrency.
- Adapt preview resolution, simulation rate, and background fidelity without changing canonical project semantics.
- Avoid shipping research runtimes such as Pyodide, Julia, Lean, K, or multiple logic engines in the default editor bundle.
- Measure cold-start cost, module size, peak memory, and interaction latency in addition to kernel throughput.

## 10. Moat and defensibility

FOLIO must not claim that an equation, programming language, or publicly known solver is impossible to copy. The defensible advantage is the accumulated integration:

1. A unified graph connecting visual design, DOM semantics, responsive layout, components, motion, character physics, assets, and export.
2. A large, versioned corpus of real edge cases and expected results.
3. Incremental solving, useful inference, and perceptual scheduling calibrated against actual interactions and device budgets.
4. Consistent semantics across editor, preview, runtime, and generated output.
5. Cross-engine differential tests, deterministic CPU reference behavior, documented GPU tolerances, and reliable fallbacks.
6. Excellent creative UX: automatic assistance that preserves freeform control and user intent.
7. Years of validated behavior, bug fixes, and compatibility with existing .flop projects.

## 11. Benchmark and correctness gates

### 11.1 Baseline that must be kept visible

The latest verified main checkpoint for this decision is:

- Commit: 2943d56dfc893f992b1e2861e7a2093afe6ebffe
- CI verification run: 50451192268 — completed successfully.
- Deploy run: 50451192257 — completed successfully.
- Type-check and lint: passed.
- Unit suite: 215 files passed, 2,096 tests passed.
- Chromium browser suite: 26 files passed, 78 tests passed.
- Native path-skinning and canvas-snapping benchmark jobs: passed.
- Production bundle: built successfully.

The previously recorded Character Physics browser regression is closed at this checkpoint. The passing `tests/characterPhysicsRuntime.browser.test.mjs` coverage verifies authored-collider landing, independent controller state, locomotion and jump behavior, and moving-platform carry: the grounded hero moves with the translated platform while retaining stable vertical placement and collider identity.

The spatial Worker recovery suite also verifies that two concurrent dependent queries share one accepted-snapshot repair rather than issuing duplicate repairs. This confirms the regression contract on the CI runner; it does **not** substitute for target-device performance measurements on low-spec hardware.

The earlier `f96ad2a` checkpoint below is retained only as historical context and is superseded by this green main checkpoint.

Previously recorded shared-runner metrics for 48 paths / 24,576 anchors:

| Metric | Average | p95 |
|---|---:|---:|
| Path skinning evaluation | 10.803 ms | 20.2 ms |
| SVG rendering | 38.147 ms | 48.1 ms |
| Total | 48.950 ms | 60.1 ms |

These are shared CI runner measurements, not target Celeron measurements. The SVG rendering portion is a separate bottleneck and will not automatically improve by porting path skinning to Rust.

### 11.2 Required benchmark matrix

Measure at least:

- Target Windows 10/Celeron/8 GB laptop, integrated GPU, and representative modern desktop/mobile browsers.
- p50, p95, and p99 frame/interaction latency.
- Kernel time and end-to-end time, including serialization, dispatch, transfer, synchronization, and rendering.
- Cold start, lazy-load delay, Wasm/shader compilation, binary/chunk size, and cache-warm behavior.
- Peak memory, steady-state memory, buffer growth, worker count, and tab-background behavior.
- Solver residual/error, iteration count, convergence rate, infeasible/unknown rate, and deterministic replay.
- Browser/runtime/export parity and fallback correctness.
- Representative small, medium, and pathological projects, not only one synthetic best case.

Benchmarks must be reproducible, versioned, and accompanied by input fixtures and hardware/browser metadata.

### 11.3 Adoption gates

A candidate engine is accepted only when all relevant gates pass:

1. Correctness: differential, property-based, golden-corpus, and regression tests pass.
2. Performance: meaningful end-to-end improvement beyond measurement noise on its target workload; a kernel-only win that worsens interaction latency does not qualify.
3. Resource: cold start, bundle size, memory, and device behavior remain inside explicitly recorded budgets.
4. Parity: results match the reference within declared numerical tolerances; project and export semantics remain intact.
5. Reliability: timeout, cancellation, stale result, unavailable device, and malformed input all fail safely.
6. Maintainability: one clear owner, documented ABI, tests, version policy, and rollback path exist.

For an initial performance pilot, use a predeclared target improvement (for example, at least 15% p95 end-to-end gain on the workload being optimized) or a comparably meaningful memory/startup improvement. Adjust the threshold only before measuring, not after seeing results.

## 12. Implementation roadmap

### Phase 0 — Restore a trustworthy baseline

**Completed on 2026-12-19** at main commit `2943d56dfc893f992b1e2861e7a2093afe6ebffe`.

- CI verification run `50451192268` and deploy run `50451192257` both completed successfully.
- Type-check, lint, 2,096 unit tests, 78 Chromium browser tests, both benchmark jobs, and production build passed.
- The Character Physics browser regression is covered again, including moving-platform carry of a grounded character.
- The spatial Worker recovery tests verify cancellation/stale-result repair and concurrent repair deduplication.
- Keep the TypeScript implementation as the correctness fallback. This green CI checkpoint does not establish Celeron-class device performance; target-hardware measurements remain required before any engine migration.

### Phase 1 — Benchmark and contracts

- Create repeatable target-device benchmarks for path skinning, SVG rendering, layout, snapping/spatial queries, IK, character physics, secondary motion, and representative combined scenes.
- Record cold/warm latency, p95/p99, memory, and device metadata.
- Define the typed runtime IR, engine ABI versioning, buffer ownership, diagnostics, cancellation, and fallback contracts.
- Preserve current TypeScript engines as reference implementations.

#### Character Physics kernel telemetry

The `benchmark:physics` script measures the TypeScript kernel as a whole-scene frame workload at 1, 4, 16, and 32 characters, paired with 8, 32, 96, and 192 colliders. It records cold-frame latency, average and p50/p95/p99/max frame latency, simulated steps, grounded ratio, dropped simulation time, heap delta, CPU/OS/RAM metadata, finite-state checks, and deterministic replay.

GitHub Actions measurements are comparative CI telemetry, not evidence of acceptance on Celeron-class hardware. Run the same commands on the target Windows device and retain their JSON output before low-spec or migration decisions. The Character Physics kernel benchmark isolates collision/simulation cost. The integrated Character Physics + Rig + Secondary Motion benchmark composes the same TypeScript kernels in runtime order: physics state produces a root-anchor offset, the rig's spring kernel evaluates secondary motion from that moved root, and prepared FK evaluates the resulting bone poses. This second benchmark is still an in-process kernel pipeline; it excludes DOM collider sampling, real browser input dispatch, generated State Machine orchestration, layout, path-skinning/rendering, and export.

### Phase 2 — Mature the existing TypeScript engines (blocking migration gate)

**This phase is now an explicit prerequisite for every production language migration.** The editor must first reach a stable, mature state using its current TypeScript implementation. A green build alone is not sufficient.

- Mature and stabilize the existing product domains: native project-file compatibility and persistence, Native Command/History, Canvas and structured layout, Node Logic, components, animation and State Machines, rigs/IK, character and secondary physics, scrolling, rendering, Live Preview, and all export paths.
- Keep one authoritative TypeScript implementation for each domain, with deterministic contracts and regression coverage across editor, preview, browser runtime, and export.
- Close all known P0/P1 correctness and data-loss defects. Record remaining P2/P3 limitations honestly rather than hiding them behind feature-complete claims.
- Require the full verification and deployment workflows to pass: type-check, lint, unit tests, Chromium/browser tests, benchmarks, production build, and deployment. Do not call a checkpoint mature while a required job is skipped or failing.
- Complete compatibility fixtures for existing project files, Undo/Redo, component instances, nested scopes, and generated-output parity.
- Measure and accept real interaction, startup, memory, and sustained-runtime behavior on the target low-spec Windows/Celeron/8 GB class, not only on shared CI hardware.
- Preserve the TypeScript engines as trusted reference/fallback implementations and keep optional compute engines independently disableable.
- No Rust, Prolog/CLP, Z3/SMT, or WGSL/WebGPU production migration begins until this gate is explicitly reviewed and closed.

**Exit gate:** the existing product and TypeScript engines are stable across the supported workflows, their known limitations are documented, full CI/deployment is green, and low-spec acceptance evidence exists. Feature maturity means dependable behavior and compatibility, not an arbitrary 100% feature checklist.

#### Verified CI checkpoint — 2026-12-19

At main commit [`ee9b545`](https://github.com/budapesservices-dotcom/folio-studio/commit/ee9b545508d1f8d48a7a0b68ecb58f940a1fea7d), both required GitHub Actions workflows completed successfully:

- [Verification run 50462701776](https://github.com/budapesservices-dotcom/folio-studio/actions/runs/50462701776): type-check, lint, 215 unit-test files, 26 Chromium browser-test files, both benchmark jobs, and production build passed.
- [Build/deploy run 50462701866](https://github.com/budapesservices-dotcom/folio-studio/actions/runs/50462701866): type-check, the full test suite, both benchmark jobs, production bundle, artifact upload, and GitHub Pages deployment passed.
- Character Physics browser regressions verified the sampled one-way collider and actual grounded support identity, the drop-through timer/collider, and two scaled Component Instances independently grounding on their expected collider.

This checkpoint proves that the checked-in regression suite and deployment path are green; it does **not** close the Phase 2 maturity gate. It is not evidence of low-spec Celeron acceptance, full subsystem completeness, or zero remaining physics edge cases. Keep expanding deterministic lifecycle, compatibility, and cross-runtime coverage, and record target-device measurements separately.

### Phase 3 — One measured Rust pilot

- Select one proven hot kernel; path skinning is a candidate, not a predetermined winner.
- Implement behind a feature flag with a TypeScript fallback.
- Avoid per-frame object serialization; batch typed buffers.
- Compare correctness, end-to-end p95, cold start, memory, and low-end behavior.
- Roll back if adoption gates fail.

### Phase 4 — Structural reasoning prototype

- Build a representative freeform-to-structured layout corpus, including ambiguous cases and intentional overlap/freeform examples.
- Establish the current TypeScript heuristic baseline.
- Compare Prolog/CLP candidate inference and Z3 bounded selection as separate prototypes.
- Adopt at most the engine(s) that deliver distinct, tested value. Keep inference off the pointer-move/frame hot path.
- Never rewrite the user's layout when confidence is insufficient.

### Phase 5 — GPU pilot

- Choose one large, data-parallel workload such as image filtering, particle updates, or mesh deformation.
- Compare CPU and GPU end-to-end costs, including upload/download, dispatch, compilation, and synchronization.
- Keep WGSL optional with tested CPU fallback and documented numerical tolerances.
- Do not move DOM/layout orchestration to GPU.

### Phase 6 — Specialized engine maturity

- Evaluate XPBD and fixed-step stability for character/secondary motion.
- Evaluate spatial index choices with dynamic update/query benchmarks.
- Build CPU/GPU parity and deterministic replay suites.
- Optimize rendering independently; do not assume numerical-kernel ports solve SVG/DOM bottlenecks.

### Phase 7 — Formal verification and future services

- Use Lean for selected invariants and K for state/command semantics where proof/test value exceeds maintenance cost.
- Consider SQLite only after query/index/history measurements justify it over IndexedDB.
- Consider Erlang/Elixir only when a concrete collaboration/backend workload exists.

## 13. Rollback and change control

- Every optional engine is feature-gated and independently disableable.
- Keep a known-good reference implementation until adoption is proven.
- Version every ABI and solver configuration that affects serialized or reproducible behavior.
- Reject stale worker results by project revision and dependency versions.
- Preserve .flop compatibility and provide migration only through explicit versioned steps.
- A performance regression, parity failure, unacceptable startup/memory cost, or low-spec usability regression blocks rollout.
- A new language is not admitted to production without one named problem, a benchmark, an owner, a fallback, and a maintenance plan.

## 14. Explicitly deferred or rejected work

- No wholesale rewrite of the editor in Rust or any other language.
- No replacement of .flop with SQLite or another database.
- No always-on Z3/Prolog solve during interactive frames.
- No mandatory WebGPU requirement.
- No default-bundle Python, Pyodide, Julia, Lean, K, BQN, or Futhark runtimes.
- No simultaneous adoption of overlapping languages merely to maximize language count.
- No claim of mathematically uncopyable algorithms or guaranteed orders-of-magnitude GPU speedups.
- No Rust/WASM migration before the baseline regression and benchmark gates are closed.

## 15. Decision review triggers

Revisit this decision only when evidence changes materially, such as:

- A new bottleneck cannot be handled efficiently by the selected engines.
- Target browsers or WebGPU/WASM capabilities change materially.
- A new workload (for example, full video compositing, 3D scenes, or multiplayer collaboration) justifies a new specialist engine.
- A selected engine fails its performance, correctness, compatibility, or maintenance gates.
- The canonical .flop model or typed runtime IR changes through an explicitly reviewed versioned architecture decision.

---

## Reference links

These are implementation references, not endorsements to embed every project:

- [WebAssembly — MDN](https://developer.mozilla.org/en-US/docs/WebAssembly)
- [WebGPU API — MDN](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API)
- [WebGPU specification — W3C](https://www.w3.org/TR/webgpu/)
- [Rust and WebAssembly book](https://rustwasm.github.io/docs/book/)
- [Z3 theorem prover](https://github.com/Z3Prover/z3)
- [Cassowary incremental linear constraint solving](https://constraints.cs.washington.edu/solvers/cassowary-tr.html)
- [Lean 4 documentation](https://lean-lang.org/documentation/)
- [K Framework documentation](https://kframework.org/k-distribution/)
