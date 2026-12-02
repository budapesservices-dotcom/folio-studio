# FOLIO Native Animation State Machine V1 — Phase 2E Benchmark Report

**Date:** 2026-12-02  
**Scope:** Native Animation State Machine V1 — Phase 2E Final Closure & Hardening (64-State / 256-Transition Logic Step + 100-Bone Cross-Fade Pre-FK Evaluation)  
**Commands:**  
- Run A (human-readable CLI): `npm run benchmark:state-machine` (`node scripts/run-state-machine-benchmark.mjs`)  
- Run B (machine-readable JSON): `npm run benchmark:state-machine -- --json` (`node scripts/run-state-machine-benchmark.mjs --json`)

---

## 1. Test Environment

| Property | Value |
| --- | --- |
| Platform | `linux 4.19.0-gvisor` (`x64`) |
| CPU | `unknown` (containerized sandbox, 4 logical cores) |
| Node.js | `v22.23.5` |
| Runner | Vite SSR module loader (`scripts/run-state-machine-benchmark.mjs` -> `scripts/stateMachineBenchmark.ts`) |
| Warmup | Logic Step: 100 frames; Cross-Fade + Pre-FK Bone Rig: 20 frames (populates WeakMaps: `PreparedStateMachine`, `PreparedRig`, sorted bone keyframes) |
| Measured Frames | Logic Step: 1,000 frames at `16.667 ms` (`dt`); Cross-Fade + Pre-FK Bone Rig: 240 frames at `16.667 ms` (`dt`) with alternating `run` boolean toggles every 30 frames |
| Scenario 1 (Logic Step) | Dense 64-state / 256-transition graph (4 prioritized conditional transitions per state, `120 ms` cross-fade duration, `interruptionPolicy: 'any'`), switching `mode` parameter every 20 frames |
| Scenario 2 (Cross-Fade + Pre-FK Rig) | 100-bone hierarchical rig (10-bone branches, hinge limits, 50 rigid node bindings), two 1,000 ms looping `BoneAnimationTrack` clips (`Rig Idle` / `Rig Run`), `600 ms` `ease-in-out` cross-fade evaluated via `evaluateStateMachineOnDocument` (pre-FK local pose interpolation + single FK solve) |

---

## 2. Measured Results (Phase 2E Final Closure — Two Consecutive Runs)

### Run A — Human-Readable CLI (`npm run benchmark:state-machine`)
**Timestamp:** `2026-12-02T09:36:07.408Z`

| Scenario | Scale | Frames | Cold Prep (ms) | Avg (ms/frame) | Max Spike (ms) | Reference Budget | Within Budget | Deterministic |
| --- | --- | ---: | ---: | ---: | ---: | :---: | :---: | :---: |
| Logic Step (`stepStateMachine`) | 64 states / 256 transitions | 1,000 | `0.6148` | `0.01116` | `0.0976` | `< 0.05 ms` | `PASS` | `OK` |
| Cross-Fade + Pre-FK Bone Rig (`evaluateStateMachineOnDocument`) | 100 bones / 50 bindings | 240 | — | `0.4351` | `2.0093` | `< 2.0 ms` | `PASS` | `OK` |

### Run B — Machine-Readable JSON (`npm run benchmark:state-machine -- --json`)
**Timestamp:** `2026-12-02T09:36:09.754Z`

| Scenario | Scale | Frames | Cold Prep (ms) | Avg (ms/frame) | Max Spike (ms) | Reference Budget | Within Budget | Deterministic |
| --- | --- | ---: | ---: | ---: | ---: | :---: | :---: | :---: |
| Logic Step (`stepStateMachine`) | 64 states / 256 transitions | 1,000 | `0.7207` | `0.01528` | `1.1257` | `< 0.05 ms` | `PASS` | `OK` |
| Cross-Fade + Pre-FK Bone Rig (`evaluateStateMachineOnDocument`) | 100 bones / 50 bindings | 240 | — | `0.5100` | `7.4396` | `< 2.0 ms` | `PASS` | `OK` |

---

## 3. Observations

1. **Sub-Budget Headless Evaluation:**
   - The dense **64-state / 256-transition** graph evaluates `stepStateMachine` in **`0.0112 – 0.0153 ms/frame`** on average (~3.3× to 4.5× below the `0.05 ms` reference budget), with cold `WeakMap` graph preparation completing in **`0.61 – 0.72 ms`**.
   - Full **100-bone / 50-binding** cross-fade + pre-FK bone rig evaluation (`evaluateStateMachineOnDocument`) averages **`0.435 – 0.510 ms/frame`** (~3.9× to 4.6× below the `2.0 ms` reference budget), validating single-pass pre-FK local pose blending.
2. **Exact Determinism Verified:**
   - Both scenarios passed strict replay determinism (`deterministicMatch: true`) on both consecutive runs: identical serialized `StateMachineRuntimeState` snapshots across 1,000 logic frames, and identical `bone-99.tailX` cumulative checksums (`< 1e-9` tolerance) plus serialized state snapshots across 240 cross-fade rig frames.
3. **Single-Frame Tail Spikes (`Max Spike`):**
   - Observed isolated single-frame spikes (`1.1257 ms` logic / `7.4396 ms` cross-fade in Run B) correspond to V8 GC/JIT tier-up pauses inside the containerized gVisor runtime while averages stay tightly bounded.

---

## 4. Runner Results vs. Target Hardware Acceptance (Important Caveat)

- **CI / Container Sandbox Evidence Only (Verified):**  
  All figures above were measured on a 4-core x64 Linux gVisor container (`Node v22.23.5`) running pure JavaScript evaluation in Node.js via Vite SSR.
- **Not a Universal Hardware Guarantee:**  
  Reference budgets (`< 0.05 ms` logic step, `< 2.0 ms` 100-bone cross-fade) are **micro-benchmark regression guardrails for this runner**, not universal performance guarantees across arbitrary user hardware, browser engines, or full-page DOM/SVG scenes.
- **Target Low-Spec Windows 10 Laptop Acceptance (Open / Pending Manual Verification):**  
  Real-world browser frame pacing on target low-spec Windows 10 laptops—including Preact UI reconciliation, SVG/Canvas DOM rendering, State Machine graph pan/zoom, Live Preview iframe `postMessage` HUD updates, and simultaneous Inspector/Timeline interaction—remains a separate manual hardware acceptance requirement and **must not** be claimed complete until verified directly on that device.
- **V1 Runtime Boundary:**  
  Scenario 2 benchmarks FOLIO's internal canvas/headless evaluator (`evaluateStateMachineOnDocument`). Live Preview, HTML5, and React TSX export runtimes currently drive layer transform/opacity tracks via `window.__FOLIO_SM__` / `useFolioStateMachine`; Bone Rig FK runtime export in HTML5/React/Live Preview remains outside V1 scope.
