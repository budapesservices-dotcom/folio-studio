# FOLIO CI Test Orchestration

- Status: Accepted
- Date: 2026-12-31
- Scope: GitHub Actions verification and performance validation

## Decision

FOLIO keeps strict functional and visual regression coverage while reducing duplicated and serial execution. CI may change where and when a test runs; it must not weaken what the test asserts or silently remove a test from the required suite.

## Required pull-request gates

The `FOLIO verification` workflow keeps a stable final job named `verify`. That job succeeds only when every required gate succeeds.

1. **Static quality and dependency audit**
   - `npm run lint` performs the TypeScript check and source-policy lint in one pass.
   - `npm audit --omit=dev --audit-level=high` remains required.
2. **Complete unit suite**
   - `npm run test:unit` runs the complete non-browser, non-performance suite once.
   - The curated Curvature/.flop/export subset is not run a second time because those tests are already included in the complete unit suite.
3. **Complete Chromium browser suite**
   - `npm run test:browser` remains the full browser test selection.
   - Vitest file sharding divides the complete file set across two independent runners. Both shards are required by the final `verify` job.
   - `--fileParallelism=false` remains enabled inside each shard to preserve the existing browser harness isolation.
   - The Curvature browser subset is not run separately because it is already included in the complete browser suite.
4. **Production build and bundle integrity**
   - `npx vite build` runs after the shared TypeScript check has passed; this avoids running the build script's second TypeScript pass.
   - `npm run verify:production-bundle` remains mandatory.
   - Historical raw/gzip chunk comparison runs for source, asset, package, and build-configuration changes. Test-only and documentation-only changes do not pay the baseline-build cost.

## Performance validation

Performance work is separate from the required functional suite so unrelated UI, documentation, and test-only changes do not pay for unrelated benchmark runs.

- The Preact animation render-budget browser test is already part of the complete `*.browser.test.mjs` suite. It must not be invoked a second time through `benchmark:preact-render`.
- The three `*.perf.test.ts` files run through `npm run test:perf`. This includes the snapping performance tests; the narrower `benchmark:snapping` command must not execute those same test files again.
- Native path-skinning, Character Physics, and Character Physics + Rig + Secondary Motion benchmarks run when their related source, test, or benchmark files change.
- Shared Canvas, Animation, or Core runtime changes conservatively select all performance scopes.
- The complete performance set runs nightly and on manual dispatch.
- If the changed-file detector cannot safely determine a scope, it selects all benchmarks rather than skipping them.

## Non-negotiable test-quality rules

- No test file is removed from the complete unit or browser suite to improve CI time.
- No assertion, geometry tolerance, viewport expectation, retry count, or performance threshold is relaxed to obtain a green run.
- No automatic retry converts a failing product test into a passing gate.
- Browser tests remain isolated and deterministic; fixture, viewport, device-pixel ratio, fonts, and runtime setup must be controlled where the test depends on them.
- A failed assertion remains a blocker until classified and resolved as a product defect, a test defect, or an environment failure.
- Sharding changes execution distribution only. The union of all required shards must cover the complete test-file selection.

## Expected result

The functional suite and production checks run concurrently. Duplicate test invocations and redundant TypeScript passes are removed. Expensive performance telemetry is selected by affected system and still receives a complete nightly/manual run. Quality standards remain unchanged.
