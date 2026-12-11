# Canvas Snapping Performance Validation

This benchmark measures the actual Translation, Resize, and Affine Resize snap solvers, not just spatial-index construction.

## Run on the target laptop

From the FOLIO repository root:

```bash
npm ci
npm run benchmark:snapping
```

The command exercises all three solvers at 1,500, 5,000, and 10,000 scene objects, with 30 pointer-move iterations per solver and scene size. It prints `[TranslationSnappingBenchmark]` and `[ResizeSnappingBenchmark]` JSON reports for each scene size.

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


## Capture a repeatable low-spec hardware baseline

Run this on the actual target machine after dependencies have been installed. Do not use a CI runner's timing as a substitute for the device baseline.

PowerShell (Windows):

```powershell
New-Item -ItemType Directory -Force reports\hardware | Out-Null
$run = Get-Date -Format "yyyyMMdd-HHmmss"
npm run benchmark:snapping 2>&1 | Tee-Object -FilePath "reports\hardware\canvas-snapping-$run.log"
```

Run the command three times with the same power mode and background-app conditions. Keep all three logs. Record the CPU model, logical processor count, RAM, Windows version, Node version, npm version, power mode, and whether the laptop was connected to power. Use the median `averagePointerMs` separately for Translation, standard Resize, and Affine Resize at 1.5k / 5k / 10k objects.

The benchmark intentionally gates correctness and bounded candidate counts rather than a universal millisecond ceiling. A timing baseline is device-specific; compare future runs against the same machine and conditions. Commit a hardware report only when it is useful as a project baseline and does not contain unrelated personal machine information.
