# Resize Snapping Performance Validation

This benchmark measures the actual TypeScript Resize and Affine Resize snap solvers, not just spatial-index construction.

## Run on the target laptop

From the FOLIO repository root:

```bash
npm ci
npm run benchmark:snapping
```

The command exercises both solvers at 1,500, 5,000, and 10,000 scene objects, with 30 pointer-move iterations per solver and scene size. It prints one `[ResizeSnappingBenchmark]` JSON report for each size.

Each report includes:
- scene size and scene/index construction time;
- average whole solver call time per pointer move;
- average spatial query and snap calculation time;
- average and maximum candidate count;
- maximum visible guide count.

The benchmark asserts that both solvers use the spatial index, inspect fewer than 100 candidates per move, and still produce the intended Frame-local Grid gap guide. It deliberately does not fail on a fixed millisecond threshold: CPU scheduling, power mode, thermals, and background applications make such thresholds unreliable across laptops.

## How to collect a useful low-spec result

1. Close other heavy applications and connect the laptop to power.
2. Run the command three times after dependencies have been installed.
3. Keep all three JSON reports and record the CPU model, RAM, Node version, and whether the laptop is in balanced or performance power mode.
4. Compare the median `averagePointerMs` at each scene size. Watch for a sudden jump between 5,000 and 10,000 objects, not just the absolute number.

GitHub Actions runs the same benchmark as a regression/telemetry check, but its hosted runner is not a substitute for the target laptop. A real low-spec hardware result must be collected on that device.
