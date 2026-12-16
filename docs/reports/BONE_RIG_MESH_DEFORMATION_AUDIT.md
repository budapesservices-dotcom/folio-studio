# Bone Rig Mesh Deformation — Architecture Audit

**Audit baseline:** main at 85d6fe0088b0e974a4c92424a955c84ee316c203  
**Date:** 2026-12-15  
**Status:** Audit and implementation plan only. No runtime mesh-skinning capability is claimed by this document.

## Executive finding

FOLIO has a mature 2D hierarchical FK foundation and a unified pose pipeline, but it does **not** currently implement vertex-weighted bone deformation.

The current Bone Rig contract has one binding kind: rigid. A rigid binding associates one bone with one DesignNode and produces an object-level transform. There is no canonical per-vertex influence list, bind-pose inverse matrix per vertex influence, skinned path evaluator, triangle mesh topology, UV mesh, or skin deformation output channel.

The correct next step is not to add a UI toggle or broaden BoneBindingKind prematurely. Mesh deformation requires a geometry data contract and an explicit geometry stage in the Unified Motion Pipeline.

## Evidence from the current implementation

| Area | Current evidence | Consequence |
|---|---|---|
| AST contract | src/core/document/types/rig.ts: BoneBindingKind = rigid; BoneBinding requires boneId, targetNodeId, rest-space offsets and optional bind dimensions. | Existing binding is one-bone-to-one-node, not per-vertex. |
| Validation | src/core/document/validation/rig.ts: VALID_BONE_BINDING_KINDS contains only rigid; every binding is validated as a target node transform. | Skinned data cannot be persisted through the current binding schema. |
| Prepared rig | src/engines/rig/preparedRig.ts: active flags are anchor, rigid, stretch and squash/stretch; binding preparation resolves one bone index per binding. | No per-point influence tables or inverse-bind data are prepared. |
| Native FK | src/engines/rig/fkEvaluator.ts: evaluateRigFk produces bone world matrices and writes x/y/width/height/rotation into MotionPoseMap for rigid bindings. | It moves whole nodes; it does not deform their local geometry. |
| Unified pose contract | src/engines/animation/runtimeContracts.ts: AnimatedNodePose contains transform/style channels and pathMorphGeometry, but no explicit skinned geometry channel. | Geometry deformation has no first-class runtime output contract. |
| Pose composition | src/engines/animation/preparedClip.ts: pathMorphGeometry is selected as a discrete geometry payload during layer composition; numeric channels have explicit weighted composition. | A skinned geometry channel needs deliberate conflict/blend semantics; it must not be treated as an ordinary scalar. |
| Document application | src/engines/animation/evaluator/poseApplication.ts: Morph geometry is applied non-destructively with applyMorphGeometryToDesignNode; the existing node hierarchy then applies transforms. | There is already a suitable non-destructive geometry-application boundary to extend. |
| Vector source | src/core/document/types/vector.ts and types/nodes.ts: PathNode has stable point IDs, Bezier handles, point types and compound subpaths. | This is a practical first geometry target for path-anchor skinning. |
| Web runtime | src/engines/animation/boneRigCodegen.ts: generated runtime compiles bones and rigid bindings, then writes DOM node transforms. | Browser exports need a separate compiled skin payload and a matching geometry evaluator. |

## Important boundary: vector path first, triangle mesh later

FOLIO's PathNode already stores vector anchors and incoming/outgoing Bezier handles. The first deformation milestone should use those canonical path points and preserve their topology. This gives character-like vector path bending without introducing triangle rasterization or an image-texture renderer prematurely.

This is **vector-path skinning**, not yet a general textured triangle mesh. A true mesh phase for image fills and arbitrary triangulated surfaces needs vertices, triangle indices, UV coordinates, texture sampling/rendering and export support. It should be a later capability with its own acceptance criteria.

## Recommended architecture

### 1. Preserve the rigid contract

Do not change existing BoneBinding semantics. Existing authoring, validation, component cleanup, FK, codegen and exports assume one rigid binding maps to a node transform.

Introduce a separate skin-binding contract in a planned schema migration, rather than making the existing rigid type ambiguous. A skin binding should identify:
- one target PathNode;
- stable point identity for the main path and every subpath;
- one or more { boneId, weight } influences per point;
- a captured bind pose/topology identity, so point reordering or a changed contour cannot silently corrupt weights.

The final AST shape must be settled against real PathNode editing commands before implementing the schema. In particular, subpaths currently have no persistent IDs, so stable point addressing across subpath reorder/delete needs an explicit decision.

### 2. Define one canonical 2D skinning transform

Use the existing rig coordinate convention from src/engines/rig/affine2d.ts:
- +X right, +Y down;
- clockwise degrees;
- column-vector affine matrices;
- T * R * S transform order.

For each influence, derive a deformation matrix from the animated bone world matrix and the inverse bind-world matrix:

D_i(t) = M_i(t) * inverse(M_i(bind))

For each rest-space anchor point p, evaluate linear blend skinning:

p'(t) = sum(weight_i * D_i(t) * p)

Weights must be finite, non-negative and normalized to a total of 1. Missing bones, singular bind matrices, invalid weights, duplicate point references and topology mismatches must produce structured diagnostics and a safe fallback.

Bezier handles are tangent vectors attached to their anchor. Apply the weighted linear part of the same deformation matrices to each handle; do not apply affine translation to handle vectors.

### 3. Add a geometry result to Unified Motion Pipeline

The current stages are:
1. clip sample (timeline, Morph, rig FK);
2. pose blend;
3. hierarchy apply;
4. render adapter.

Add a deliberate skin-deformation substage after the final bone pose/FK composition and before geometry reaches the render adapters. The output should be transient evaluated path geometry, never a mutation of the canonical .flop PathNode.

The output should use the same point/handle shape consumed by PathNode and Morph. Keep the existing pathMorphGeometry contract backward compatible; either introduce a general pathGeometry channel with an adapter for legacy Morph payloads or establish an explicitly versioned shared geometry contract.

Do not linearly blend arbitrary geometry objects in composeMotionPoseLayers. In the first skinning milestone, define one authoritative skinning owner per target path and issue a diagnostic for conflicting skin bindings. Later multi-rig geometry blending can be designed explicitly.

### 4. Define Morph + Rig ordering

The target order should be deterministic:
- sample timeline and State Machine bone tracks;
- resolve/blend the final pose inputs per rig;
- evaluate bone world matrices;
- evaluate Morph geometry for the current sample;
- deform the compatible evaluated path geometry using the rig's skin weights;
- apply hierarchy transforms once;
- render through Canvas, Live Preview and export adapters.

Morph and skinning may share a path only when point identity and topology are compatible. On mismatch, preserve the Morph result and emit a diagnostic; never guess a point correspondence or silently reorder anchors.

### 5. Prepare once, evaluate with typed arrays

Follow the current prepared-rig approach:
- prepare point-to-influence ranges and bone evaluation indices once;
- cache inverse bind matrices and validated normalized weights;
- use flat typed arrays for per-frame coordinates and influence evaluation;
- invalidate prepared data through immutable AST identity/topology stamps;
- avoid allocating nested objects inside the per-frame vertex loop.

The Phase 2A benchmark is a Node.js container benchmark of FK and rigid binding only. It reports 1,000-bone FK around 1.29–1.38 ms/frame and full FK plus 500 rigid bindings around 2.32–2.91 ms/frame in that runner. Those numbers do not predict skinning cost, browser rendering cost or the target low-spec laptop. A skin benchmark must vary both bone count and point/influence count.

## Implementation phases and acceptance gates

### Phase M0 — AST and authoring contract
- Decide stable identity for main-path and subpath anchors.
- Add a separate path skin-binding type without changing rigid binding behavior.
- Define schema migration/defaulting and validation diagnostics.
- Ensure node delete, point delete, path split, path merge, component master sync, undo and redo clean or preserve weights correctly.

**Acceptance:** old .flop documents round-trip identically; invalid skin references are rejected or safely diagnosed; no existing rigid-binding regression.

### Phase M1 — Native deformation kernel
- Add bind-pose capture and inverse-bind matrix preparation.
- Implement deterministic 2D linear blend skinning for anchors and Bezier handles.
- Add zero-allocation prepared buffers and structured diagnostics.

**Acceptance:** identity at bind pose; expected translation/rotation/scale; normalized multi-bone weights; stable handles; deterministic output; immutable source geometry; invalid input fallback.

### Phase M2 — Unified Motion integration
- Add an explicit transient geometry pose channel.
- Connect Morph -> skinning -> hierarchy application.
- Define conflict behavior, reduced-motion behavior and cache invalidation.

**Acceptance:** timeline + Morph + Bone Rig + State Machine combinations are deterministic; no canonical AST mutation; nested components remain instance-isolated.

### Phase M3 — Runtime and export parity
- Implement the same kernel in the native evaluator and zero-eval browser codegen.
- Add Canvas and real Chromium tests.
- Add Live Preview, standalone HTML5 and React TSX parity tests.
- Add raster video/GIF/PNG sequence parity after browser rendering is stable.

**Acceptance:** the same sample geometry matches within a defined numeric tolerance across all supported runtime targets. Animated SVG must remain explicitly marked unsupported until a real adapter exists.

### Phase M4 — True triangle mesh and textured assets
- Define vertices, triangles, UVs, texture references and mesh editing.
- Add render adapters for vector/bitmap mesh drawing.
- Measure memory, CPU and browser rendering cost.

**Acceptance:** independent of the earlier PathNode skinning feature; no claim of Rive-style textured mesh before this phase passes.

## Regression matrix required before production claims

| Scenario | Required assertion |
|---|---|
| Bind pose | Skin output equals original path geometry. |
| Single bone | Translation and rotation move all influenced anchors predictably. |
| Two-bone seam | Normalized weights create continuous deformation without a vertex jump. |
| Bezier handle | Handle vector follows its anchor deformation without receiving translation. |
| Compound path | All subpaths preserve their own closed/open state and point order. |
| Morph + skin | Compatible Morph output is skinned; incompatible topology safely falls back with a diagnostic. |
| State Machine | Cross-faded bone poses produce one final deformation, not double application. |
| Component instances | Weights and evaluated geometry are isolated per instance path. |
| Undo / redo | Editing or deleting anchors does not leave stale influences. |
| Export | Native, Live Preview, HTML5 and React output the same geometry. |
| Performance | Benchmark reports both bones and total influences/points, plus browser frame cost. |

## Scope correction for current export claims

The existing BONE_ANIMATION_EXPORT_CAPABILITIES matrix covers current Bone Rig FK transforms, not mesh deformation:
- Live Preview, HTML/CSS, React TSX and video/GIF/PNG sequence are marked full for existing FK.
- Animated SVG SMIL is marked unsupported.
- Motion JSON is partial because it serializes bone tracks without the complete rig runtime.

These statuses must not be reused as evidence that future skinning is exported. Each adapter needs new deformation tests and explicit capability reporting.

## Decision

Proceed with **Phase M0 (data/authoring contract) and M1 (native vector-path deformation kernel)** as a separate staged effort. Do not start by adding a UI control, mutating PathNode base points, overloading rigid bindings or attempting triangle/UV meshes in the same change. This keeps the existing FK and Motion pipeline stable while establishing a verifiable route toward character deformation.

---

## Addendum — implementation status correction (2026-12-16)

The original audit above describes the repository before Path Skin Binding was implemented. It is retained as a historical baseline, but its statement that FOLIO has no canonical path-skin schema or native vector deformation is now **stale**.

### Completed since that baseline

- **M0 — AST/authoring contract:** `RigDefinition.pathSkinBindings` now stores stable PathNode point IDs, topology signatures and normalized per-point bone influences, independently of rigid `BoneBinding`.
- **M1 — native vector-path kernel:** `preparePathSkinning()` builds validated CSR influence tables, prepared bone indices and inverse-bind matrices. The native evaluator deforms anchors and Bezier handles into transient evaluated geometry without mutating the canonical `.flop` source.
- **M2 — native Motion integration:** page and Component Instance evaluation apply FK, Morph-compatible path deformation and State Machine bone masks in the native document pipeline. Existing browser Canvas tests cover large vector paths (including 24,576 anchors).
- **M3 — browser/export adapter, initial implementation:** browser codegen now compiles Path Skin Binding payloads, exposes FK world matrices, emits a CSP-safe path-deformation adapter, and marks main/trim SVG geometry in HTML and React output. Standalone Bone Rig and State Machine codegen are wired to the adapter. Compatible sampled Morph paths are passed through topology validation before deformation.

### M3 targeted acceptance status — CI gates green, full parity still open

The targeted browser/export acceptance gates are now green on `main` (commit `78fa79a`, 2026-12-16): strict type-check, lint, the full test suite (including 21 browser test files / 63 browser tests), native Path Skinning and snapping benchmarks, and the production build all passed. The corresponding GitHub Pages deploy completed successfully. This verifies the covered fixtures; it does **not** establish complete parity across every export target, path topology, or hardware class.

Known boundaries that still need explicit acceptance tests:
- Arrowhead polygons are not yet part of the Path Skin adapter; arrowed PathNodes are skipped rather than partially deformed.
- Morph cross-fade now has a real sampled-geometry deformation fixture in standalone browser export. Broader layered Morph and multi-export parity coverage is still required. A topology mismatch must never be overwritten by a bind-pose path.
- The current browser adapter allocates temporary anchor objects and reads SVG screen CTMs during evaluation. It still needs browser frame-time and memory telemetry before low-spec performance claims.
- Live Preview, standalone HTML5, React TSX, State Machine and media/raster capture each need real rendered-geometry comparisons against the native evaluator.

### Updated decision

Keep the staged path: finish and verify **M3 vector-path runtime parity** first. Do not conflate this with a general textured triangle mesh. **M4** remains a separate future project for triangle topology, UV coordinates, bitmap deformation and texture rendering. Until M3 acceptance is green, describe this as *initial browser/export integration*, not full Rive-equivalent mesh deformation.
### Verification update — browser evidence (2026-12-16)

The targeted Chromium browser suite passed **21 files / 63 tests** in the verified CI run. In addition to the basic standalone FK output, the coverage includes:
- Weighted two-bone PathNode deformation in standalone HTML, including a Morph-compatible `M/C/Z` geometry parser path.
- Two page State Machine bone layers composed before a single Path Skin pass; the standalone Bone Rig driver is absent when State Machines own the rig.
- Two independently scoped Component Instance State Machines, where Instance A deforms its own path while Instance B remains at its original geometry.
- The real Studio export flow for HTML/CSS, React `useFolioBoneRig.ts`, and the Live Preview iframe.

These passes verify those specific fixtures; they do not prove full cross-export or all-shape parity.

### Performance evidence and remaining geometry boundaries

A Chromium Canvas scale run rendered 48 weighted PathNodes / 24,576 anchors across eight samples. The latest verified measurement was **39.563 ms average** and **63.100 ms p95** for evaluate-and-render on the CI runner (Headless Chromium 158). This remains below 60 fps at p95 and is not evidence of real-time performance on low-spec hardware.

A separate native evaluator benchmark (20 samples, Node v24.22.3 on Linux x64 / AMD EPYC 9V45, 4 cores) measured:

| Scenario | Paths | Anchors | Avg ms/frame | P95 ms | Estimated FPS* |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small | 8 | 512 | 0.172 | 0.223 | 5,818 |
| Medium | 24 | 6,144 | 1.382 | 1.962 | 723 |
| Large | 48 | 24,576 | 5.840 | 8.706 | 171 |

*Estimated FPS is the reciprocal of native full-document evaluation time, **not** a browser/rendered frame-rate guarantee. These measurements isolate native evaluator cost from SVG DOM rendering and should not be translated directly into end-user FPS claims.

The standalone path-skin browser test dispatches a real `folio-scroll-progress` sample into the Shape Morph runtime before the Bone Rig runtime deforms the sampled path; that integration fixture now passes in the same CI run.

Still not accepted:
- Expand layered Morph and cross-fade parity across Live Preview, standalone HTML and React output. The current passing fixture is a targeted proof, not an exhaustive combination matrix.
- Arrowhead polygons remain outside the skin-binding payload.
- Media/raster fills and all HTML/React export combinations need rendered pixel/geometry parity fixtures.
- Browser p95 is currently 63.1 ms at 24,576 anchors, and peak-memory telemetry is not yet collected. Low-spec hardware benchmarking is still required before any broad real-time performance claim.