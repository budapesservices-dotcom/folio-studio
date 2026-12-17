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


## Phase 2 — Root Frame/Section Pin

The optional `scrollTrigger.pin` block adds a root-Frame pin target to the same Motion clip.

- The target must be a root-level `Frame` / `Section` on the owning page or component master.
- Pinning is vertical-only and requires an element trigger so page-height compensation cannot change a full-page trigger's range.
- During the configured start/end scroll range, the runtime temporarily fixes the Frame at the configured viewport top offset.
- On release, the runtime restores its original inline style and advances its top coordinate by the pin distance. Optional release spacing increases page minimum height by that same distance.
- Scrolling backwards restores the original top coordinate before the start boundary and re-enters the pin range deterministically.
- The implementation does not move the AST hierarchy or rewrite child coordinates. Existing Motion transforms, keyframes and Morph remain on their normal runtime paths.

Nested Frames, transformed ancestors, horizontally pinned scenes and multi-scene orchestration remain intentionally unsupported in this phase. The authoring UI restricts pin targets to root Frames/Sections rather than applying fixed positioning to arbitrary nested nodes.

## Phase 3 — Dynamic Geometry Reliability

The browser scroll driver refreshes cached trigger and scene measurements when relevant layout inputs change.

- A shared `ResizeObserver` watches each scroll trigger, preceding layout siblings and ancestors, pin targets while they remain in normal layout, scene rails, and scene children. Full-page triggers watch page roots and their direct content roots.
- A page-subtree `MutationObserver` catches inserted/removed content and geometry-relevant class, visibility, width, and height changes. It ignores the runtime's own temporary element-pin portal mutations.
- Captured resource load/error events, font readiness/loading completion, window resize, orientation changes, and visual viewport resize request fresh measurements.
- Measurement work is coalesced into one animation frame. Pin states are restored before geometry is sampled and reapplied from the new range.
- Resize observation avoids page wrappers whose own dimensions are changed by pin release spacing, and avoids parent-chain observation for individually portaled pin targets to prevent observer feedback loops.
- The scroll animation remains bound to the same native `AnimationClip`; no second timeline or per-frame DOM measurement loop is introduced.

Chromium regression coverage verifies that inserting content before a pinned section changes its trigger range, and that resizing the section while pinned updates progress without losing the pin state. Arbitrary nested scroll containers remain outside this phase: the browser driver still listens to the document page scroller.
 
## Phase 4 — Pin Geometry Observer Feedback Closure

Section pinning changes the pinned shell from normal/absolute layout to position: fixed and fixes its viewport dimensions. The shell itself must not be used as its own resize signal: the runtime's pin operation can change its observed border box, and a resulting measurement pass temporarily restores the original shell before pinning it again.

- The shared ResizeObserver ignores active section-pin shell entries.
- Section-pin shells are excluded from direct resize observation; their direct content children remain observed so intrinsic content changes still request a geometry refresh.
- A different trigger node remains observed normally.
- Element-scope pinning retains its existing portal behavior and does not add the pin target itself to the geometry observer.
- Scroll measurement remains coalesced through the existing animation-frame scheduler and continues to use the same AnimationClip progress driver.

The Chromium scroll regressions cover section pinning, reverse scrolling, dynamic content inserted before a trigger, trigger resizing while pinned, horizontal scene dwell/travel, and independent element pinning. This phase specifically prevents a pin shell's own fixed-position dimensions from recursively requesting another measurement.

## Phase 5 — Nested Frame Scroll Containers

The optional `scrollContainerNodeId` binds a scroll-driven clip to a visible Frame rather than the document scroller.

- The selected Frame must have Layout Overflow set to `scroll` / `auto` or the matching axis (`scroll-y` / `scroll-x`); its native `scrollTop` / `scrollLeft`, client viewport, and scrollable content dimensions drive the clip.
- Trigger geometry is converted into the selected container's content coordinate space, including its client border and rendered scale.
- The runtime subscribes directly to the nested element's passive `scroll` event; document scrolling remains independent.
- The selected container is included in the shared geometry `ResizeObserver`, and listener registrations are refreshed when page geometry is remeasured.
- Validation requires the scroll container to be a visible Frame and any explicit trigger to be a descendant of that Frame.
- Nested-container pinning and horizontal scene-rail orchestration are deliberately rejected until their release-spacing and viewport-coordinate contracts are implemented for arbitrary scrollers. The authoring UI disables those combinations instead of silently producing incorrect geometry.
- The nested scroller uses the same `AnimationClip`, keyframes, easing evaluator, and scroll progress event path. It does not create a parallel timeline or intercept native wheel/touch input.

Chromium regression coverage verifies that a nested Frame scrubs its clip while the document remains stationary.
