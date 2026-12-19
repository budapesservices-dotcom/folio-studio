# FOLIO Multi-Language Engine Architecture Decision

**Decision ID:** FOLIO-ADR-ML-001  
**Version:** 1.1  
**Date:** 2026-12-19  
**Status:** Final product-owner decision; mandatory three-tier policy  
**Scope:** FOLIO editor, native project model, layout, geometry, motion, character physics, rendering, persistence, and future collaboration

> This decision supersedes earlier language/deployment suggestions in this document. It establishes FOLIO's official **Polyglot in Thought, Minimal in Runtime** policy. It records architectural policy, not a claim that every approved technology or proposed algorithm is already implemented. The current implementation record remains [Architecture](../ARCHITECTURE.md); the target system blueprint remains [FOLIO Architecture Blueprint](../FOLIO_ARCHITECTURE_BLUEPRINT.md).


## 1. Executive decision

FOLIO will learn from specialized programming languages and formal methods without shipping their interpreters, solver runtimes, proof systems, or research dependencies to users.

The binding decisions are:

1. **Single Production Dependency:** Preact remains the only direct production npm dependency of the main application. Any exception requires a separate explicit architecture decision.
2. **TypeScript is the production control plane:** it owns application/UI, DOM/CSS, project coordination, events, rendering/codegen orchestration, Native Command integration, reference behavior, and mandatory fallback.
3. **Rust/WASM is conditional Tier 1:** a first-party, lazy-loaded optional compute module only for a measured CPU-bound bottleneck that passes every adoption gate.
4. **WGSL/WebGPU is conditional Tier 1:** an optional accelerator only for sufficiently large, isolated data-parallel workloads. It is never required for correctness, basic editing, or opening a project.
5. **Z3/SMT, Lean 4, and K Framework are Tier 2 only:** developer-machine and CI/offline verification. They contribute proofs, checks, fixtures, and evidence, but **zero bytes** to the user production bundle.
6. **Prolog/CLP, BQN/APL, Futhark, Mercury, and Julia are Tier 3 only:** isolated algorithmic research. Their runtimes, interpreters, solvers, and dependencies are forbidden in production.
7. **Adopt knowledge, not research runtimes:** useful Tier 3 paradigms are translated into small native TypeScript or Rust implementations, or into WGSL only after its separate Tier 1 gate.
8. **.flop remains the only canonical project truth.** Runtime IR, typed buffers, solver results, proofs, caches, indexes, and simulation state are derived artifacts, not competing project stores.
9. **Phase 2 maturity blocks all production language migration.** No Rust/WASM or WGSL production pilot begins until real end-to-end browser projects are stable and the maturity gate is formally closed.
10. **Protect v1.0 scope.** Focus on core web design, structured layout, components, prototype/interaction, DOM animation, Node Logic, preview, and export. Do not expand secondary product categories before real-user validation.

The objective is not to maximize language count. It is to make FOLIO powerful internally while keeping the downloaded application lean, dependable, and maintainable.

## 2. Why multi-runtime production is rejected: Boundary Tax

Shipping many language runtimes would damage FOLIO's own advantages.

- **Download and memory tax:** interpreters, solver runtimes, support libraries, and initialization data increase download size, startup, cache use, and memory pressure on low-spec devices.
- **Serialization and boundary tax:** moving thousands of object-shaped coordinates or state records between JavaScript, WASM, workers, and GPU every frame can cost more than the calculation. A 60 FPS frame has about 16.67 ms total budget; repeated cross-runtime marshaling can consume a meaningful part of it.
- **Maintenance/debugging tax:** extra runtime boundaries add ABI, ownership, cancellation, scheduling, diagnostics, build, source-map, and platform-specific failure modes.

Evaluate the **whole path**, not just isolated kernel speed:

    TotalCost =
      Download + Initialization + Serialization + Dispatch
      + Compute + Transfer + Synchronization
      + MemoryPressure + Rendering

A faster kernel is not an improvement if end-to-end interaction becomes slower, heavier, or less reliable.

Runtime policy:
- Keep Preact as the only direct production npm dependency.
- Never dynamically download, instantiate, or invoke Tier 2/3 tools from the shipped application.
- Rust/WASM and WGSL may only be first-party optional Tier 1 artifacts, lazy-loaded, capability-detected, independently disableable, size-budgeted, and protected by TypeScript fallback.
- Basic editing and project opening must continue if WASM or WebGPU is unavailable or an optional module fails.

## 2.1 Canonical project truth

- Versioned .flop JSON AST remains the sole canonical project source of truth; .flop v2 remains supported.
- Any future project-format change requires a separate versioned migration decision.
- Runtime IR is derived from .flop, never a second persisted project store.
- Rust memory, GPU buffers, worker snapshots, caches, spatial indexes, simulation state, and verification artifacts are derived data.
- IndexedDB remains the current local persistence adapter. No database migration is part of this polyglot decision.
- Stable project/page/node/component/instance/rig/clip/asset identities survive engine boundaries and exports.

## 2.2 Command and domain boundaries

- src/core remains framework-independent.
- Studio tools emit validated operations through the documented tool boundary.
- All durable user-visible mutations pass through Native Command Engine, validation, revision checks, and history semantics.
- A solver or optional compute module cannot mutate UI or canonical project state directly.
- Accept external compute results only when project revision and dependency versions are current and the typed result validates.
- Unknown project fields and supported custom code must not be silently discarded.
- Keep one authoritative TypeScript implementation per domain. Rust/WGSL can replace only bounded compute operations behind explicit adapters.

## 2.3 One graph, specialist algorithms

The Unified Constraint Graph is the coordination and dependency model, not one universal solver. It records relationships and invalidation across structure, layout, geometry, temporal motion, physics, assets, interaction, and export. Native domain algorithms consume bounded views and return validated results.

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


## 3. Official three-tier technology policy

This is the authoritative allowlist. Any conflicting roadmap, diagram, or earlier statement is superseded.

| Tier | Technology | Production user bundle | Official role |
|---|---|---|---|
| **Tier 1 — Production Runtime** | **TypeScript** | Included | Main application, UI, DOM/CSS, orchestration, canonical behavior, reference implementation, required fallback. |
| **Tier 1 — Production Runtime** | **Rust compiled to WebAssembly** | Optional, lazy-loaded first-party module | Only measured CPU-heavy kernels that pass low-spec, parity, memory, startup, and end-to-end gates. |
| **Tier 1 — Production Runtime** | **WGSL / WebGPU** | Optional shader/compute capability | Isolated large data-parallel graphics, mesh, particle, or media kernels with measured end-to-end benefit. |
| **Tier 2 — Offline & CI Verification** | **Z3 / SMT** | **0 KB — forbidden** | Bounded symbolic checks, satisfiability, conflict detection, and offline test-fixture generation. |
| **Tier 2 — Offline & CI Verification** | **Lean 4** | **0 KB — forbidden** | Proofs of selected invariants and properties of critical pure algorithms/contracts. |
| **Tier 2 — Offline & CI Verification** | **K Framework** | **0 KB — forbidden** | Specifications and conformance checks for AST, Native Commands, and state-transition semantics. |
| **Tier 3 — Algorithmic Research Lab** | **Prolog / CLP** | **0 KB — forbidden** | Research relational matching, rules, and candidate inference; translate useful ideas into native TS/Rust. |
| **Tier 3 — Algorithmic Research Lab** | **BQN / APL** | **0 KB — forbidden** | Research array-oriented algorithms; translate useful ideas into typed-array/SoA implementations. |
| **Tier 3 — Algorithmic Research Lab** | **Futhark** | **0 KB — forbidden** | Research data-parallel algorithms and double-buffering; translate into TS/Rust or approved WGSL. |
| **Tier 3 — Algorithmic Research Lab** | **Mercury** | **0 KB — forbidden** | Research deterministic, typed relational techniques; no production runtime role. |
| **Tier 3 — Algorithmic Research Lab** | **Julia** | **0 KB — forbidden** | Offline numerical experiments and independent algorithm comparison; no production runtime role. |

### 3.1 Tier 1 — production rules

**TypeScript owns behavior and authority.**

- TypeScript owns project state, DOM/CSS, browser events, editor interactions, renderer/compiler orchestration, preview, and export.
- Every migrated compute kernel retains a trusted TypeScript reference and fallback.
- Rust/WASM may own bounded numerical work, never project truth, UI state, or command history.
- WGSL may own bounded parallel compute, never DOM layout or application orchestration.
- GPU output must be validated against declared CPU/reference semantics and tolerances. Do not promise bit-for-bit parity across devices.
- Rust/WGSL do not justify rewriting the editor or moving ordinary UI orchestration away from TypeScript.

Rust admission requires a measured CPU bottleneck and an end-to-end gain on the target low-spec device. WGSL admission requires a sufficiently large data-parallel workload and accounting for shader compilation, dispatch, transfers, synchronization, GPU memory, device loss, and fallback. Small serial tasks and ordinary DOM operations stay on the TypeScript/CPU path.

### 3.2 Tier 2 — offline and CI rules

Tier 2 executes only on developer machines or CI.

- Z3/SMT checks bounded conflicts, satisfiability, and discrete test fixtures. It is verification evidence or a test oracle, not a production decision service.
- Lean proves selected pure invariants or numeric contracts when proof effort is justified.
- K Framework specifies command, AST, and state-transition semantics and supports conformance tests.
- Results may be committed as versioned specifications, proof records, or ordinary regression fixtures.
- The app must not call a Tier 2 executable, server, worker, WASM artifact, or hosted solver.
- CI/release checks must prevent Tier 2 tools and artifacts from leaking into production dependencies or output.

Tier 2 improves the product's trustworthiness without making users download verification machinery.

### 3.3 Tier 3 — research-only rules

Tier 3 is an isolated laboratory, not a production architecture layer.

- Research code stays outside production src/, production dependency manifests, and production build entry points.
- A prototype is not automatically an approved feature or runtime.
- Deliverables are algorithm notes, benchmark reports, reference fixtures, pseudocode, and correctness/complexity evidence.
- Useful findings must be independently implemented in maintainable TypeScript or Rust before adoption. WGSL requires its own Tier 1 gate.
- No Tier 3 interpreter, compiler, solver, or runtime may be required by the browser app.
- Do not research a language without a concrete, measurable v1.0 problem.

### 3.4 Translate paradigms, not runtimes

**Prolog / CLP → native rule and relational matching**

Adopt explicit facts, relations, predicates, constraints, candidate generation, deterministic ranking, explainable evidence, confidence/ambiguity, and an explicit "no safe inference" outcome. Implement these patterns as a lightweight, bounded native rule/matching engine in TypeScript first. Consider Rust only if a measured compute bottleneck justifies it. Candidate v1.0 use is limited to existing core needs such as Freeform-to-Structured Layout assistance, component/structure validation, and Rig Intelligence. Do not build a Prolog interpreter or a new autonomous-layout product.

**BQN / APL → array-oriented native compute**

Adopt Structure of Arrays where the access pattern benefits from it, typed buffers such as Float32Array/Float64Array, predictable contiguous memory, batched transforms/interpolation/blending/morph/spatial operations, and reduced object churn. This extends the existing flat typed-array spatial-index direction. It does not justify converting every domain object into arrays or sacrificing readable domain boundaries.

**Futhark → data-parallel and double-buffered algorithms**

Adopt separated input/output buffers where they prevent read/write hazards, deterministic stage ordering, batches of independent particles/vertices/anchors, predictable memory access, minimal synchronization, and a CPU reference path. Implement in TypeScript or Rust first. Translate to WGSL only for a large workload that passes the Tier 1 gate. Never ship Futhark or its runtime.

**Tier 2 methods → stronger tests and contracts**

Z3-generated bounded cases become regression fixtures; Lean proofs support selected pure invariants; K specifications clarify command and state-transition semantics. All production outcomes still pass through TypeScript contracts, validation, and Native Command boundaries.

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

ACFE remains the name for FOLIO's proposed orchestration strategy. It is not a claim of a novel mathematical solver and is not permission to embed reasoning runtimes.

Production ACFE is implemented in TypeScript, with optional Rust/WGSL compute only after the corresponding gates.

### 5.1 Discrete candidates before continuous refinement

Let z represent discrete choices such as layout kind, grouping, parent assignment, grid membership, or solver mode.

    z* ∈ argmin_z F_discrete(z; G)
         subject to H_k(z) = true for required structural rules

Production v1.0 uses bounded, explainable TypeScript rules and candidate ranking. Prolog/CLP may inspire relational formulations in Tier 3; Z3 may verify bounded fixtures in Tier 2. Neither runtime is called by the shipped application.

Automated suggestions must expose provenance/confidence or a clear ambiguity result. If confidence is insufficient, preserve the user's freeform structure.

### 5.2 Continuous layout and geometry

A bounded local refinement may be modeled as:

    minimize over Δx:
      1/2 || W^(1/2) (J Δx + r) ||^2
      + λ/2 || D Δx ||^2

    subject to:
      A Δx = -c(x)
      G Δx ≤ -h(x)

This is a model for selecting native algorithms, not a mandate to add a third-party solver runtime. Use the simplest maintainable TypeScript implementation meeting product needs. Rust is considered only for a measured numerical bottleneck after Phase 2.

FOLIO is a creative editor: overlap, clipping, off-frame placement, and freeform arrangements can be intentional. Do not globally impose no-overlap, containment, alignment, spacing, or aspect-ratio constraints when the user's context does not require them.

Hard constraints are true invariants and explicit user requirements: valid/stable IDs and references, finite typed values, consistent required hierarchy, respected locks, and explicit pins/user-authored constraints. Use explicit priority tiers for non-negotiable requirements instead of fragile huge scalar weights.

### 5.3 Dirty-island incremental work

For mutation set M_t, derive bounded work from declared dependencies:

    I_t = DependencyClosure(M_t, E_d, E_s, E_t, E_p, E_a, E_x)

A local edit must not trigger a full-project solve. Cache keys include relevant input revisions, algorithm/configuration versions, and dependency fingerprints. Stale cache results are never committed.

### 5.4 Adaptive fidelity and scheduling

Estimate perceptual value per resource cost:

    B_j =
      (ExpectedErrorReduction_j × InteractionUrgency_j
       × Sensitivity_j × Confidence_j)
      /
      (CPUCost_j + GPUCost_j + TransferCost_j
       + MemoryPressureCost_j + ε)

Schedule within the available device/frame budget using calibrated measurements, not invented constants. Fidelity may be reduced for non-critical previews or background refinement, never by losing committed input, violating invariants, corrupting project data, or allowing unsafe state/collision transitions.

### 5.5 Domain-specific temporal/physics engines

- IK uses the smallest deterministic chain solver meeting rig requirements.
- Character and secondary physics use fixed-step simulation and bounded substeps.
- Collision broad phase uses the existing spatial-index abstraction and measured data structures.
- Moving colliders/support contacts have explicit identity and time semantics.
- Rendering interpolation is separate from authoritative simulation state.
- Research experiments do not expand v1.0 scope by themselves.


## 6. Native algorithm selection — no universal solver

Choose and implement the smallest suitable domain algorithm in TypeScript first. No third-party solver runtime is implied by these algorithm categories.

| Problem | Native approach to evaluate | Boundary |
|---|---|---|
| Linear/incremental layout relationships | Existing deterministic layout engine; bounded incremental constraints | Keep user-authored freeform intent; no global no-overlap rule. |
| Discrete structure candidates | Explainable TypeScript rule/relational matching | Prolog ideas may inform design; no Prolog runtime. Z3 may verify offline fixtures only. |
| Nonlinear geometry refinement | Bounded native numerical method on dirty islands | Rust only after measured Tier 1 gate. |
| IK chains | CCD/FABRIK or the smallest tested chain solver | No general-purpose solver runtime. |
| Character/secondary motion | Fixed-step PBD/XPBD-style methods where justified | Keep authoritative TS reference; Rust/WGSL separately gated. |
| Collision queries | Spatial hash, BVH, or R-tree chosen by workload | Use existing spatial-index abstraction and benchmark. |
| Large parallel data | Batched arrays and double-buffering | WGSL only after end-to-end Tier 1 approval. |

Hybrid computations must define data ownership, units, revision semantics, validation, and which result is authoritative. Do not put a reasoning solver or research-language interpreter on the pointer-move or frame hot path.


## 7. Production runtime pipeline and ABI rules

The only permitted production flow is:

    .flop v2 JSON AST
        ↓ validate / migrate / resolve stable IDs in TypeScript
    Typed derived Runtime IR + dependency versions
        ↓
    TypeScript orchestration and domain engines
        ├── TypeScript compute/reference path
        ├── optional Rust/WASM bounded kernel
        └── optional WGSL/WebGPU bounded parallel kernel
        ↓ typed result + revision check + diagnostics + validation
    Native Command / commit boundary
        ↓
    TypeScript renderer, DOM/CSS, preview, and export

**Tier 2 and Tier 3 do not appear in this runtime graph.** Their separate flow is:

    Developer source + fixtures
        ├── Tier 2: Z3 / Lean / K → CI verification evidence
        └── Tier 3: Prolog / CLP / BQN / APL / Futhark / Mercury / Julia
                         → research notes and candidate algorithms
                                      ↓
                          native TS/Rust implementation after review

The existing versioned Native Engine Contract in src/core/kernels/nativeEngineContract.ts remains the required boundary for optional Tier 1 adapters.

Every optional adapter must define:
- Contract/ABI and derived-IR schema versions.
- Capabilities and explicit unavailable/unsupported results.
- Stable IDs, coordinate spaces, units, numeric types, and project revision.
- Buffer ownership, lifetime, alignment, bounds, and allocation limits.
- Bounded request sizes, workers, iterations, and cancellation behavior.
- Typed diagnostics and observable fallback status.
- Stale-result rejection and rollback behavior.
- TypeScript reference/fallback parity tests.

**Frame-path rule:** never make thousands of small cross-language calls per frame. Batch homogeneous data, keep reusable buffers resident when safe, and avoid per-frame JSON serialization. If a kernel cannot obey this rule, keep it in TypeScript unless measured evidence proves otherwise.


## 8. Determinism, fallback, and correctness

- TypeScript remains the trusted reference and mandatory fallback for every migrated kernel.
- Use canonical iteration order, explicit numeric policies, fixed simulation steps where appropriate, deterministic fixtures, and versioned algorithm settings.
- Test invariants and bounded numeric error, not screenshot similarity alone.
- Rust/WASM load failure, timeout, cancellation, unsupported capability, or parity failure safely returns to TypeScript.
- WebGPU unavailability, shader failure, device loss, timeout, or lack of benefit safely returns to TypeScript or an accepted Rust CPU path.
- GPU preview may use documented tolerances; never promise cross-device bit-for-bit parity.
- Ambiguous/failed inference preserves the user's structure; stale, malformed, infeasible, or unvalidated results are rejected.
- No Tier 2/3 tool is called by production code, directly or through a hosted service.


## 9. Low-spec and bundle policy

FOLIO must remain usable on low-spec Windows laptops, integrated GPUs, and mobile browsers.

- Keep Preact as the only direct production npm dependency.
- Keep the common edit path lean; optional Tier 1 Rust/WASM or WGSL assets load only when explicitly needed and approved.
- Never ship Tier 2/3 runtimes, interpreters, solvers, or research dependencies.
- Bound worker count, memory growth, substeps, iterations, and background concurrency.
- Measure cold start, downloaded bytes, memory, interaction latency, and sustained behavior—not kernel throughput alone.
- Basic editing and opening .flop projects never require Rust/WASM or WebGPU.
- Adapt preview quality or background work only where doing so preserves committed project semantics and user input.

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


## 12. Official roadmap: strict three-tier separation

### Phase 0 — Restore a trustworthy baseline

Recorded as completed at the latest green checkpoint in Section 11. Keep it reproducible; a later regression reopens the relevant work.

### Phase 1 — Benchmark and contract foundation

Continue reproducible target-device measurement and complete versioned compute contracts.

- Benchmark path skinning, SVG rendering, layout, snapping/spatial queries, IK, character physics, secondary motion, and representative combined scenes.
- Record cold/warm latency, p50/p95/p99, memory, device metadata, and end-to-end cost.
- Finalize typed Runtime IR, ABI versioning, units, coordinate spaces, buffer ownership, diagnostics, cancellation, and TypeScript fallback contracts.
- Preserve one authoritative TypeScript implementation per domain.
- Do not activate a new production language in this phase.

### Phase 2 — Mature and validate the existing TypeScript product

**This is the active blocking phase.** Finish and validate the product before production compute migration.

- Stabilize .flop, persistence, Native Command/History, Canvas, structured layout, Components, Prototype, Node Logic, Animation/State Machines, in-scope rigs/IK, scrolling, rendering, Live Preview, and exports.
- Verify integrated browser projects, not only isolated engine tests.
- Close P0/P1 correctness, data-loss, compatibility, and security defects; document remaining limitations honestly.
- Require type-check, lint, unit tests, Chromium/browser tests, benchmarks, production build, and deployment to pass at the reviewed checkpoint.
- Complete compatibility fixtures for existing .flop files, migrations, Undo/Redo, component instances, nested scopes, and generated-output parity.
- Retain real interaction, startup, memory, and sustained-runtime acceptance evidence on the target low-spec Windows/Celeron/8 GB class.
- Keep TypeScript as the reference path. Do not expand into deferred product categories in Section 8.

**Phase 2 exit gate:** representative real projects work reliably end-to-end in supported browsers; P0/P1 issues are closed; compatibility and export semantics are verified; required CI/deployment is green; and target low-spec acceptance evidence exists. A green CI run alone is insufficient.

### Phase 3 — Tier 1 production compute pilots

Begins only after formal Phase 2 exit review.

**3A. Rust/WASM**
- Select one measured CPU-bound kernel; path skinning is a candidate, not a predetermined winner.
- Implement one first-party optional module behind a feature flag and lazy-load boundary.
- Use batched typed buffers; do not serialize object graphs per frame.
- Compare correctness, end-to-end p95/p99, cold start, download bytes, memory, and target-device behavior.
- Keep TypeScript fallback mandatory. Roll back if any gate fails.

**3B. WGSL/WebGPU**
- Select one sufficiently large independent data-parallel workload only after measuring CPU and Rust alternatives.
- Include shader compilation, dispatch, transfer, synchronization, GPU memory, and device-loss costs.
- Keep optional with tested TypeScript/Rust CPU fallback.
- Never move DOM/layout orchestration or small serial tasks to GPU.

Rust and WGSL are separate pilots; passing one does not approve the other.

### Phase 4 — Tier 2 offline and CI verification

Use Z3/SMT, Lean, and K Framework only on developer/CI infrastructure.

- Z3/SMT: bounded conflict checks, structural satisfiability, and difficult fixture generation.
- Lean: selected proofs for critical pure invariants and numeric contracts.
- K Framework: specifications and conformance tests for Native Command/AST/state-transition semantics.
- Store useful outputs as versioned specifications, proof records, or ordinary test fixtures.
- Add CI/release checks preventing Tier 2 tools/artifacts from entering production dependencies or bundles.

Tier 2 adds no service, worker, WASM module, or solver dependency to the user application.

### Phase 5 — Tier 3 algorithmic research lab

Run isolated experiments only when a Phase 2 core problem has a concrete, measurable research question.

- Prolog/CLP: rule/relational matching and safe candidate inference.
- BQN/APL: array-oriented formulations and data-layout experiments.
- Futhark: data-parallel algorithms, buffer strategies, and double-buffering.
- Mercury: deterministic typed relational techniques with a distinct research benefit.
- Julia: numerical prototyping and independent comparison.

No Tier 3 runtime enters production dependencies. Each experiment produces a short decision record: problem, baseline, hypothesis, correctness evidence, complexity, benchmark, memory/transfer costs, and recommendation. Stop experiments that do not improve a real v1.0 workload.

### Phase 6 — Native algorithm adoption and cross-tier parity

Translate only accepted research findings into maintainable native implementations:

- TypeScript first when it meets performance and maintainability needs.
- Rust only for an approved, measured Tier 1 numerical kernel.
- WGSL only for an approved, measured Tier 1 parallel workload.
- Use Tier 2 evidence to strengthen regression and conformance suites.
- Maintain deterministic TypeScript reference behavior and verify cross-implementation parity.
- Never retain a Tier 3 interpreter/compiler merely because a prototype used it.

The outcome is native FOLIO capability, not a multi-language runtime collection.

### Phase 7 — v1.0 release hardening and policy review

- Validate complete real projects across supported browsers and target low-spec devices.
- Re-run compatibility, project integrity, Undo/Redo, interaction, accessibility, browser runtime, export, fallback, and bundle-budget suites.
- Confirm only approved Tier 1 artifacts ship and Tier 2/3 remain absent from the user bundle.
- Review diagnostics, performance telemetry, known limitations, incidents, and rollback readiness.
- Do not add 3D, full video editing, broad VFX, full facial/lip-sync, or unrelated services as a condition of v1.0.
- Any new product category or technology tier requires a separate product-owner decision and architecture review.


## 13. Rollback, security, and change control

- Every optional Tier 1 engine is feature-gated, independently disableable, and has a TypeScript fallback.
- No untrusted engine descriptor, buffer, shader input, research result, or solver output may bypass validation.
- Reject stale results by project revision and dependency versions.
- Preserve .flop compatibility through explicit versioned migrations only.
- Parity failure, malformed output, unacceptable startup/memory cost, bundle regression, or low-spec usability regression blocks rollout.
- New production dependencies require a separate decision with a named problem, bundle/memory budget, threat review, benchmark, owner, and rollback plan.
- Tier 2/3 outputs are never promoted as runtimes. Useful ideas must first be translated into an approved Tier 1 implementation and pass ordinary production gates.
- Revisit the policy only when evidence or product scope changes materially, not merely to accommodate an experimental tool.


## 14. Non-goals and rejected interpretations

This decision rejects:

- Rewriting the whole editor in Rust.
- Shipping Prolog/CLP, Z3, Lean, K, BQN/APL, Futhark, Mercury, or Julia runtimes.
- Calling research/verification solvers from the shipped app, directly or through a hosted service.
- Adding a general-purpose multi-language or plugin runtime to increase language count.
- Replacing .flop with a database or other canonical project store.
- Requiring WebGPU or Rust/WASM for basic editing/project opening.
- Calling kernel-only speedup a win when end-to-end interaction is slower.
- Expanding v1.0 into full 3D, video editing, broad VFX, or full facial/lip-sync before the core is validated.
- Claiming public languages, equations, solvers, or algorithms are inherently impossible to copy.

The defensible advantage is FOLIO's accumulated integration: unified project semantics, native engine boundaries, real-world edge-case corpus, deterministic behavior, browser/export parity, strong fallbacks, and a creative workflow that preserves user intent.


## 15. Decision review triggers

Review this policy only when material evidence or product scope changes, for example:

- A measured v1.0 bottleneck cannot be addressed adequately by the approved Tier 1 engines.
- Target browser capabilities change materially.
- A real-user workload shows that the current architecture has a concrete limitation.
- An optional Tier 1 engine fails correctness, performance, compatibility, low-spec, or maintenance gates.
- The canonical .flop model or typed Runtime IR changes through a separately reviewed, versioned architecture decision.

A new language or research tool does not change its tier by itself. Any change to the three-tier allowlist requires explicit product-owner approval and a versioned ADR.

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
