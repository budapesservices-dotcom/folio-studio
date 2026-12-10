# FOLIO Native Bone & Rig Engine — Phase 2A Benchmark Report

**Date:** 2026-12-01  
**Scope:** Native Bone & Rig Engine Foundation — Phase 2A Closure & Hardening (2D Hierarchical FK Kernel + Rigid Node Binding + `MotionPoseLayer` Output)  
**Commands:**  
- Run A (human-readable CLI): `npm run benchmark:rig` (`node scripts/run-rig-benchmark.mjs`)  
- Run B (machine-readable JSON): `npm run benchmark:rig -- --json` (`node scripts/run-rig-benchmark.mjs --json`)

---

## 1. Test Environment

| Property | Value |
| --- | --- |
| Platform | `linux 4.19.0-gvisor` (`x64`) |
| CPU | `unknown` (containerized sandbox, 4 logical cores) |
| Node.js | `v22.23.5` |
| Runner | Vite SSR module loader (`scripts/run-rig-benchmark.mjs` -> `scripts/rigBenchmark.ts`) |
| Warmup | 20 frames per scenario (both `evaluatePreparedRigFkIntoBuffer` and `evaluateRigFk`) |
| Measured Frames | FK Kernel: 240 frames (20, 100 bones), 120 frames (500, 1,000 bones); Full+Bind: 120 frames (20, 100 bones), 60 frames (500, 1,000 bones) |
| Scenario Mix | Branching bone hierarchies (root + 12-bone branches at `attachRatio: 0.5`), mixed `hinge` / `slider` / `fixed` / `free` joints, `rigid` / `stretch` / `squashStretch` capabilities, 1 rigid node binding per 2 bones (`bindingCount = boneCount / 2`), seeded trigonometric per-frame `RigPoseMap` |

---

## 2. Measured Results (Phase 2A Closure — Two Consecutive Runs)

### Run A — Human-Readable CLI (`npm run benchmark:rig`)
**Timestamp:** `2026-12-01T03:25:58.467Z`

| Bones | Bindings | Cold Prep (ms) | FK Kernel Avg (ms/f) | FK Kernel FPS | Full+Bind Avg (ms/f) | Full+Bind FPS | Heap Δ (KB) | Deterministic |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 20 | 10 | `0.499` | `0.1350` | `7,409` | `0.2095` | `4,773` | `-6,468.0` | `OK` |
| 100 | 50 | `2.203` | `0.1920` | `5,207` | `0.7318` | `1,367` | `+511.9` | `OK` |
| 500 | 250 | `2.701` | `0.5426` | `1,843` | `0.8895` | `1,124` | `+1,230.3` | `OK` |
| 1,000 | 500 | `8.929` | `1.3776` | `726` | `2.3155` | `432` | `+2,452.8` | `OK` |

### Run B — Machine-Readable JSON (`npm run benchmark:rig -- --json`)
**Timestamp:** `2026-12-01T03:26:42.179Z`

| Bones | Bindings | Frames (Kernel / Full) | Cold Prep (ms) | FK Kernel Avg (ms/f) | FK Kernel FPS | Full+Bind Avg (ms/f) | Full+Bind FPS | Heap Δ (KB) | Checksum | Deterministic |
| ---: | ---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 20 | 10 | 240 / 120 | `2.3773` | `0.1961` | `5,098` | `0.5811` | `1,721` | `-6,674.3` | `284625.8007` | `OK` |
| 100 | 50 | 240 / 120 | `1.0817` | `0.1474` | `6,785` | `1.1510` | `869` | `+511.9` | `313339.8535` | `OK` |
| 500 | 250 | 120 / 60 | `3.9034` | `0.6877` | `1,454` | `1.6025` | `624` | `+1,230.3` | `86783.3871` | `OK` |
| 1,000 | 500 | 120 / 60 | `15.3952` | `1.2922` | `774` | `2.9141` | `343` | `+2,452.8` | `39600.8435` | `OK` |

---

## 3. Observations

1. **Linear Scaling & Sub-Frame Budget:**
   - The flat typed-array FK kernel (`evaluatePreparedRigFkIntoBuffer` with `Float64Array` scratch buffers) evaluates **1,000 bones** in `1.29 – 1.38 ms/frame` (`726 – 774 FPS`) in this runner.
   - Full evaluation including structured `RigEvaluationResult`, 500 rigid `BoneBinding` transforms, and `MotionPoseLayer` generation (`evaluateRigFk`) completes **1,000 bones + 500 bindings** in `2.32 – 2.91 ms/frame` (`343 – 432 FPS`), well inside a 16.67 ms (60 FPS) JS budget.
   - Typical character rigs (**20 – 100 bones**) complete Full+Bind evaluation in `0.21 – 1.15 ms/frame` (`869 – 4,773 FPS`).
2. **Determinism Verified:**
   - Every scenario (`20`, `100`, `500`, `1,000` bones) passed exact checksum verification across repeated runs (`deterministicMatch: true`, `< 1e-6` tolerance).
3. **Heap Behavior:**
   - Negative `Heap Δ` on the first scenario (20 bones) reflects V8 garbage collection of Vite SSR startup allocations occurring during the first measurement window.
   - Scenarios 100 / 500 / 1,000 show repeatable, bounded heap growth (`511.9 KB`, `1,230.3 KB`, `2,452.8 KB`) across consecutive runs, with zero unbounded growth inside the flat typed-array FK kernel loop.

---

## 4. Runner Results vs. Target Hardware Acceptance (Important Distinction)

- **CI / Container Sandbox Evidence Only (Verified):**  
  All numbers in this report were measured on a 4-core x64 Linux gVisor container (`Node v22.23.5`) running pure JavaScript evaluation in Node.js.
- **Target Low-Spec Windows 10 Laptop Acceptance (Open / Not Yet Verified):**  
  These figures **do not** constitute acceptance on the target low-spec Windows 10 laptop hardware. Real-world browser performance on target low-spec Windows 10 devices—including Preact reconciliation, SVG/DOM layout, style recalculation, software/integrated-GPU compositing, and simultaneous Canvas + Timeline interaction—remains a separate manual hardware verification task and **must not** be claimed complete until tested directly on that device.
- **Pure Engine Evaluation ≠ Browser Canvas FPS:**  
  `scripts/rigBenchmark.ts` benchmarks `buildPreparedRig`, `evaluatePreparedRigFkIntoBuffer`, and `evaluateRigFk` only. It excludes browser SVG/DOM rendering, Component Instance tree expansion, CSS filters/masks, and UI inspector updates.
- **Export Adapters Scope Boundary:**  
  Phase 2A connects Native Rig FK to internal runtime/preview/canvas evaluation (`evaluateDocumentWithRigsAtTime`, `evaluateComponentInstanceWithRigsAtTime`, `useMotionPlayback`, `useWorkspaceMotionBridge`, and Canvas `artwork.tsx`). CSS `@keyframes`, SVG SMIL, and Video export adapters do **not** yet export Rig animations (roadmap).
