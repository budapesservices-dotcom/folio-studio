# FOLIO Scroll Experience Engine — Phase 1

## Goal

Add a durable, browser-independent scroll-driver contract without creating a second animation timeline. Scroll scenes are authored as existing `AnimationClip` records with an optional `scrollTrigger` configuration. Existing tracks, keyframes, easing, and clip duration remain the source of animation behavior.

## Data contract

- `axis`: vertical or horizontal; runtime supplies matching scroll offset and viewport/content dimensions.
- `triggerNodeId`: optional. Omitted means the full page content; present means the runtime must supply trigger bounds in scroll-content coordinates.
- `start` and `end`: align a trigger edge (start/center/end) to a viewport edge (start/center/end), with optional pixel offsets.
- Enabled scroll clips are excluded from ambient autoplay and ordinary time-driven CSS/SMIL output.

## Runtime contract

`evaluateScrollTrigger` maps geometry to a deterministic snapshot: absolute start/end offsets, unclamped/clamped progress, active/before/after state, and clip-local timeline time. It supports vertical and horizontal containers and safely reports disabled, missing-trigger, invalid-geometry, and zero-length-range states.

`evaluateScrollDrivenClipAtScroll` feeds clip-local time into the existing keyframe/easing evaluator. It performs no DOM reads, does not start timers, and owns no mutable scroll state.

## Not implemented in Phase 1

Live browser measurements/listeners, visual authoring UI, pinning and release spacing, horizontal scene layout translation, snap points, scrub smoothing, touch handling, and HTML/React production runtime. These will be wired against this contract and covered by browser parity tests in later phases.
