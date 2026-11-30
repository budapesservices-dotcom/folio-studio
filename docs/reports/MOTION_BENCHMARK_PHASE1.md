# FOLIO Motion System — Phase 1 Benchmark Report

**Date:** 2026-11-30  
**Scope:** Unified Motion Runtime Foundation + Phase 1 Closeout (Multi-Clip Consistency, Runtime Parity & Performance Evidence)  
**Command:** `npm run benchmark:motion` (`node scripts/run-motion-benchmark.mjs`)

---

## 1. Test Environment

| Property | Value |
| --- | --- |
| Platform | `linux 4.19.0-gvisor` (`x64`) |
| CPU | `unknown` (containerized sandbox, 4 logical cores) |
| Node.js | `v22.23.5` |
| Runner | Vite SSR module loader (`scripts/run-motion-benchmark.mjs` -> `scripts/motionBenchmark.ts`) |
| Warmup | 5 frames per clip scenario, 3 frames per component scenario |

---

## 2. Measured Results (Phase 1 Closeout — Two Consecutive Runs)

### Run A (Human-readable CLI: `npm run benchmark:motion`)

| Scenario | Nodes | Tracks | Frames | Eval/f (ms) | Apply/f (ms) | Full/f (ms) | Checksum |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small (20 nodes, 4 kf) | 20 | 20 | 180 | 0.101 | 0.118 | 0.161 | `398589.89` |
| Medium (120 nodes, 12 kf) | 120 | 88 | 180 | 0.172 | 0.347 | 0.220 | `1890659.52` |
| Large (500 nodes, 24 kf) | 500 | 254 | 180 | 0.195 | 0.772 | 0.967 | `6134768.07` |
| Morph + MotionPath (30 shapes) | 30 | 30 (+15 paths) | 120 | 0.836 | 0.122 | 0.805 | `205026.26` |
| Component Instances (20x, 1 clip) | 60 | 60 | 120 | 0.206 | — | 0.206 | `30084.98` |
| Component Multi-Clip (20x, 2 clips) | 60 | 120 | 120 | 0.351 | — | 0.351 | `168385.61` |

### Run B (Machine-readable JSON: `npm run benchmark:motion -- --json`)

| Scenario | Nodes | Tracks | Frames | Eval/f (ms) | Apply/f (ms) | Full/f (ms) | Checksum |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small (20 nodes, 4 kf) | 20 | 20 | 180 | 0.102 | 0.078 | 0.155 | `398589.89` |
| Medium (120 nodes, 12 kf) | 120 | 88 | 180 | 0.172 | 0.380 | 0.236 | `1890659.52` |
| Large (500 nodes, 24 kf) | 500 | 254 | 180 | 0.220 | 0.821 | 0.963 | `6134768.07` |
| Morph + MotionPath (30 shapes) | 30 | 30 (+15 paths) | 120 | 1.057 | 0.209 | 0.892 | `205026.26` |
| Component Instances (20x, 1 clip) | 60 | 60 | 120 | 0.229 | — | 0.229 | `30084.98` |
| Component Multi-Clip (20x, 2 clips) | 60 | 120 | 120 | 0.485 | — | 0.485 | `168385.61` |

---

## 3. Baseline Comparison (Transparent Notes)

The active workspace in this container does not include a `.git` repository, so `git checkout` of commit `7e274d9e6abdc62b1bfe76dcd8f4303dda4e4acf` could not be re-executed after the fact. However, an unmodified pre-Phase-1 baseline run was captured on this same machine (`Node v22.23.5`, `linux 4.19.0-gvisor`, 4 cores) prior to introducing `preparedClip.ts` and `transformHierarchy.ts`.

All 4 shared scenarios produce **bit-for-bit identical numerical checksums** between the pre-Phase-1 baseline and Phase 1 Closeout:

| Scenario | Pre-Phase-1 Full/f (ms) | Phase 1 Closeout Full/f (ms) | Speedup (Full/f) | Pre-Phase-1 Eval/f (ms) | Phase 1 Closeout Eval/f (ms) | Checksum Match |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Small (20 nodes, 4 kf) | `0.111 – 0.193` | `0.155 – 0.161` | ~1.0× (within noise) | `0.111 – 0.118` | `0.101 – 0.102` | Exact (`398589.89`) |
| Medium (120 nodes, 12 kf) | `0.365 – 0.395` | `0.220 – 0.236` | ~1.6× faster | `0.197 – 0.217` | `0.172` | Exact (`1890659.52`) |
| Large (500 nodes, 24 kf) | `1.666 – 1.689` | `0.963 – 0.967` | ~1.7× faster | `0.607 – 0.666` | `0.195 – 0.220` | Exact (`6134768.07`) |
| Component Instances (20x, 1 clip) | `0.266 – 0.289` | `0.206 – 0.229` | ~1.2× faster | `0.266 – 0.289` | `0.206 – 0.229` | Exact (`30084.98`) |

**Non-comparable / newly added scenarios:**
- **Morph + MotionPath (30 shapes):** Pre-Phase-1 baseline (`0.445 – 0.500 ms/f`, checksum `151320.00`) evaluated 30 morph tracks without active `motionPaths` bindings; the Phase 1 fixture exercises 30 morph tracks **plus** 15 active constant-speed Bezier `motionPaths` simultaneously (`0.805 – 0.892 ms/f`, checksum `205026.26`). They are therefore **not directly comparable**.
- **Component Multi-Clip (20x, 2 clips = 120 tracks):** Newly added in Phase 1 Closeout (`0.351 – 0.485 ms/f`, checksum `168385.61`) to benchmark multi-clip `evaluateComponentDocumentAtTime` + `composeMotionPoseLayers` overhead directly.

---

## 4. Known Limitations & Honest Boundaries

1. **Node Evaluation Cost ≠ Actual Browser Canvas FPS:**  
   All numbers above measure pure JavaScript pose evaluation (`evaluateClipAtTime`, `evaluateComponentDocumentAtTime`) and non-destructive AST pose application (`applyAnimatedPosesToDocument`) inside Node.js. They **do not** include Preact virtual-DOM reconciliation, SVG/DOM layout, style recalculation, GPU rasterization, filters, masks, or browser compositing. Real browser FPS on a 500-node SVG scene will be significantly lower than pure Node evaluation throughput.
2. **Containerized Sandbox Variance:**  
   Execution inside a 4-core gVisor container introduces scheduling jitter (observable in Run A vs Run B on `Morph + MotionPath` and `Component Multi-Clip`). Treat these figures as relative architectural evidence rather than hardware-calibrated production SLAs.
3. **CSS `@property` Multi-Clip Transform Composition (Implemented in Phase 1 Final Parity):**  
   Single-transform-clip nodes keep direct `transform:` `@keyframes` (compositor-thread fast path, zero extra CSS). When 2+ clips animate transform channels on the same node, `compilePageAnimationsCss` emits typed `@property` custom properties (`--folio-tx`, `--folio-ty`, `--folio-rot`, `--folio-sx`, `--folio-sy`, all `inherits: false`) with zero extra DOM wrappers so `x`, `y`, `rotation`, `scale`, and Motion Path compose simultaneously in canonical FOLIO TRS order (`translate -> rotate -> scale`) with deterministic last-clip-wins on conflicting channels. Two honest constraints remain: (a) browsers without CSS `@property` support (pre-2024 Firefox < 128 or legacy WebViews) will not interpolate custom properties smoothly; (b) multi-transform-clip nodes incur main-thread custom-property style updates per frame in Chromium rather than pure off-main-thread compositor transforms (single-transform-clip nodes remain unaffected).
4. **Immutable AST Cache Contract:**  
   `WeakMap` caches in `preparedClip.ts`, `transformHierarchy.ts`, and `clipResolver.ts` rely on FOLIO's Native Command Engine producing new immutable array/object references on edits, undo, and redo. Boundary stamps (`length`, first/last element references) provide a cheap extra sanity guard for array-level shifts, but do **not** detect unsupported direct in-place mutation of middle array elements.
