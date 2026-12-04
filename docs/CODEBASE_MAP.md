# Folio Studio — Codebase Map

Fast navigation guide for engineers and AI sessions. Start here instead of scanning the repository.

## 1. Architecture Boundaries

| Layer | Directory | Responsibility | Framework Coupling |
| --- | --- | --- | --- |
| Core Model & AST | `src/core/document/` | Unified Project Model (`.flop` v2), AST types, factory, validation, vector/path math, tokens, components | **Zero** (framework-independent) |
| Native Commands | `src/core/commands/` | Typed command contracts and payload validation | **Zero** |
| Tool Operation Contract | `src/core/tools/` | Versioned tool-to-engine operation envelopes | **Zero** |
| Persistence | `src/core/persistence/` | `.flop` archive I/O, IndexedDB, asset deduplication, portability | Browser storage only |
| Compute Kernels | `src/core/kernels/` | Spatial index, WASM geometry/spatial kernels, compute worker bridge | Worker/WASM |
| Templates | `src/core/templates/` | Template package extraction, validation, and application | **Zero** |
| Canvas Engine | `src/engines/canvas/` | Viewport rendering, hit-testing, snapping, GPU layer, 40 studio tools | Preact + SVG/WebGL |
| Animation & State Machine | `src/engines/animation/` | Keyframe evaluator, easing, clip resolver, state machine, SVG/GIF/video export | Mostly pure TS |
| Bone & Rig Engine | `src/engines/rig/` | 2D affine math, FK evaluator, IK solver, rig authoring | **Zero** |
| Node Logic Engine | `src/engines/prototype/` | Graph catalog, validator, runtime evaluator, live preview & React logic codegen | Mostly pure TS |
| Codegen Engine | `src/engines/codegen/` | HTML/CSS & React compilers, mapped sync, a11y audit, zip bundle export | **Zero** |
| Layout & History | `src/engines/layout/`, `src/engines/history/` | Auto-Layout solver, delta undo/redo history | **Zero** |
| App Shell & Store | `src/app/` | Canonical store, reducer, native command executor, window manager, file lifecycle | Preact |
| Workspace UI | `src/app/workspace/` | Inspector, Layers, Motion Timeline, Rig/Bone, Node Logic, State Machine, Code Studio, Toolbar | Preact |
| Styles | `src/styles/` | `global/` shell & component stylesheets + `theme/` visual polish stylesheets | CSS |
| Edge Proxy | `src/server/`, `functions/api/` | SSRF-hardened HTTP proxy handler (dev Vite middleware + Cloudflare Pages Function) | Node / Workers |

## 2. Domain Type Map (`src/core/document/types/`)

`src/core/document/types.ts` is a barrel re-export. Read only the domain file you need:

- `types/project.ts` — `FOLIO_FORMAT`, `FolioProjectV2`, `FolioPage`, `FolioApplication`, `AssetReference`, `CodeModuleRecord`
- `types/nodes.ts` — `NodeBase`, `DesignNode` union (`group`, `frame`, `rect`, `ellipse`, `path`, `text`, `image`, `component-instance`), `FolioDocument`
- `types/layout.ts` — `SemanticHtmlTag`, `BreakpointId`, `NodeLayoutConfig`, `NodeLayoutChildConfig`, `ResponsiveNodeOverride`
- `types/styling.ts` — `ShapeStyle`, `PathStyle`, `ImageStyle`, `FillPaint`, `VisualEffect`, `BlendMode`, `NodeStateOverride`, typography enums
- `types/vector.ts` — `VectorAnchorPoint`, `VectorSubpath`, `VectorPathKind`, `VectorShapeMeta`
- `types/componentsAndTokens.ts` — `ComponentDefinition`, variants, slots, `DesignTokenCollection`
- `types/logic.ts` — `LogicGraph`, `LogicNode`, `LogicConnection`, `LogicVariableDefinition`, `LogicFrame*`
- `types/animation.ts` — `AnimationClip`, `AnimationTrack`, `AnimationKeyframe`, `AnimationEasing`, `MotionPathBinding`, `BoneAnimationTrack`
- `types/rig.ts` — `RigDefinition`, `RigBone`, `BoneJointConfig`, `BonePose`, `BoneBinding`
- `types/stateMachine.ts` — `AnimationStateMachine`, `AnimationStateNode`, `StateTransition`, `StateMachineParameter`, `STATE_MACHINE_*` constants

## 2b. Domain Validation Map (`src/core/document/validation/`)

`src/core/document/validation.ts` orchestrates `validateProject` / `validateProjectIncremental` and re-exports all domain validators:

- `validation/primitives.ts` — `freezeImmutableGraph`, frozen-graph memoization WeakSets, shared primitive guards
- `validation/layoutAndStyle.ts` — layout, borders, interactive states, responsive overrides, Design Tokens
- `validation/nodesAndDocument.ts` — `DesignNode`, vector anchors/subpaths, component variants/slots, layer hierarchy, `FolioDocument`
- `validation/rig.ts` — `RigDefinition`, bone hierarchy, joint limits, bindings
- `validation/logic.ts` — `LogicGraph`, variables, network settings, Smart Logic Frames & presets
- `validation/assetsAndCode.ts` — MIME allowlist, SVG XSS/URI sanitization, `CodeModuleRecord`
- `validation/animation.ts` — easings, `AnimationClip`, tracks, Motion Paths, bone tracks
- `validation/stateMachine.ts` — `AnimationStateMachine`, transition/condition rules, scope references
- `validation/crossChecks.ts` — component DAG acyclicity, instance override & token cross-checks

## 2c. Command Validation Map (`src/core/commands/validation/`)

`src/core/commands/validation.ts` is a barrel re-export. Read only the command domain file you need:

- `validation/runtime.ts` — `NATIVE_COMMAND_RUNTIME_LIMITS`, safe `cloneRuntimeData` budgets, primitive & node-ref guards
- `validation/envelope.ts` — `validateNativeCommandEnvelope`, command source/target/precondition checks
- `validation/nodeSchema.ts` — command-boundary guards for `DesignNode`, `FolioDocument`, `FolioPage`, `FolioApplication`, `ComponentDefinition`
- `validation/nodesAndLayers.ts` — node CRUD/transform/edit, layer move/group/mask, selection & empty history payloads
- `validation/projectAndComponents.ts` — project, page, application, document size/background, component lifecycle & contract payloads
- `validation/systemsAndAssets.ts` — design tokens, code modules, Node Logic, animations, state machines, rigs, and asset upsert payloads

## 2d. Animation Evaluator Map (`src/engines/animation/evaluator/`)

`src/engines/animation/evaluator.ts` is a barrel re-export. Read only the motion domain file you need:

- `evaluator/math.ts` — shared ID generation, clamping, rounding, and hex channel helpers
- `evaluator/properties.ts` — `ANIMATABLE_PROPERTIES`, `ANIMATABLE_PROPERTY_META`, default node value extraction
- `evaluator/interpolation.ts` — `interpolateColor`, `sortKeyframes`, `evaluateTrackAtTime`, `evaluateClipAtTime`, Motion Path lock checks
- `evaluator/poseApplication.ts` — `applyAnimatedPosesToDocument` (non-destructive transform, style, morph, effects & CSS filter overlay)
- `evaluator/clipCrud.ts` — clip creation, duration/settings clamping, track & keyframe CRUD
- `evaluator/keyframeCapture.ts` — snapshot capture, property diamond toggle, morph presets, Auto-Key diff capture
- `evaluator/layerOperations.ts` — `groupClipTracksByNode`, bulk layer keyframe move/delete/remove/easing
- `evaluator/motionPathAuthoring.ts` — Motion Path bindings, X/Y track upgrade, staggered multi-object motion paths
- `evaluator/trimPathAuthoring.ts` — Trim Path presets (`draw-in`, `draw-out`, `traveling-dash`), staggered trim reveals, trim modes
- `evaluator/presets.ts` — `MOTION_PRESETS`, `buildPresetClipForPage`, `createStarterHeroEntranceClip`
- `evaluator/runtimeEvaluation.ts` — multi-clip, component-instance, and unified rig+motion (`evaluateDocumentWithRigsAtTime`) evaluation

## 2e. Node Logic Graph Helpers Map (`src/app/workspace/nodeLogic/`)

`src/app/workspace/nodeLogicGraphHelpers.ts` is a barrel re-export. Read only the Node Logic helper file you need (all zero-DOM, framework-independent):

- `nodeLogic/geometry.ts` — node/port dimension constants, source node reference helpers, port/wire/frame geometry, marquee selection, fit-view transform, `LOGIC_CATALOG_LIST`
- `nodeLogic/connections.ts` — port compatibility checks (`canConnectLogicPorts`), snap-port matching, connection add/remove/repatch mutations
- `nodeLogic/mutations.ts` — node CRUD/movement, Smart Logic Frame CRUD/membership sync, variable CRUD, network settings, legacy node migration
- `nodeLogic/summaries.ts` — concise human-readable `getLogicNodeSummary` formatting for canvas cards
- `nodeLogic/presets.ts` — `LOGIC_PRESETS` catalog and `createLogicPresetGraph` builders (`click-counter`, `toggle-visibility`, `theme-switcher`, `api-fetch-list`)
- `nodeLogic/autoArrange.ts` — deterministic topological `autoArrangeLogicGraph` layout with Smart Frame bounding-box reflow
- `nodeLogic/ownership.ts` — page/component owner-scoped graph resolution, breadcrumbs, empty owner graph & component variant toggle starter builders

## 2f. Path Morph Engine Map (`src/core/document/pathMorph/`)

`src/core/document/pathMorph.ts` is a barrel re-export. Read only the morph domain file you need (all framework-independent):

- `pathMorph/types.ts` — public types, `MAX_MORPH_*` constants, `MORPH_SHAPE_PRESETS`, anchor encode/decode helpers
- `pathMorph/contourMath.ts` — signed area, cubic Bezier arc length, de Casteljau subdivision/resampling, cyclic shift alignment, `Float64Array` buffer packing
- `pathMorph/validation.ts` — `checkNodeMorphSupport`, `checkMorphPairCompatibility`, snapshot parse/serialize/option patching
- `pathMorph/presetsAndExtraction.ts` — built-in shape preset builders (`createMorphPresetSnapshot`) and non-destructive `extractMorphSnapshotFromNode`
- `pathMorph/prepareAndCache.ts` — single/multi-contour preparation (`prepareMorphPair`) and bounded LRU cache (`getMorphCacheStats`, `clearMorphPairCache`)
- `pathMorph/evaluation.ts` — zero-parse buffer lerp (`evaluatePreparedMorphPairToAnchors`, `evaluatePreparedMorphPairToGeometry`), `interpolatePathMorph`, non-destructive node projection

## 2g. Tool Operation Contract Map (`src/core/tools/operationContract/`)

`src/core/tools/operationContract.ts` is a barrel re-export. Read only the contract file you need (all framework-independent):

- `operationContract/types.ts` — `TOOL_OPERATION_PROTOCOL`, tool ID lists (`DESIGN_CANVAS_TOOL_IDS`, `ANIMATION_CANVAS_TOOL_IDS`, `CANVAS_TOOL_IDS`), `CanvasToolOptions`, payload/envelope types, `TOOL_OPERATION_LIMITS`
- `operationContract/primitives.ts` — strict key allowlists, enum sets, prototype-hardened `isPlainRecord`/`isDenseArray` and ID-array guards
- `operationContract/styleValidation.ts` — vector handle, anchor, corner radii, and shape/path/text/image style validators
- `operationContract/nodeValidation.ts` — `validateDesignNodePayload` and duplicate-checked `validateNodeArray`
- `operationContract/factory.ts` — `createToolOperation`, category classifiers, `extractToolOperationsFromTransition`
- `operationContract/envelopeValidation.ts` — `validateToolOperationPayload`, `validateToolOperationEnvelope`, `isToolOperation`

## 3. Domain Entry Points & Targeted Tests

Run targeted tests first (`npx vitest run <file>`) before running the full suite.

| Domain | Primary Entry Points | Targeted Tests |
| --- | --- | --- |
| Document, AST & `.flop` | `src/core/document/factory.ts`, `validation.ts`, `migrations.ts`, `src/core/persistence/flopArchive.ts` | `tests/document.test.ts`, `tests/ast.test.ts`, `tests/projectFile.test.ts`, `tests/flopAssetPortability.test.ts`, `tests/documentTypesModularization.test.ts`, `tests/documentValidationModularization.test.ts` |
| Native Commands & Store | `src/core/commands/validation.ts`, `src/app/nativeCommandExecutor.ts`, `src/app/editorStore.ts`, `src/app/mainCanvasCommandClient.ts` | `tests/nativeCommandCore.test.ts`, `tests/nativeCommandPhase2.test.ts`, `tests/commandValidationModularization.test.ts`, `tests/p03SubsystemBoundaries.test.ts` |
| Canvas, Tools & Snapping | `src/engines/canvas/Canvas.tsx`, `geometryEngine.ts`, `snappingEngine.ts`, `tools/studioRegistry.ts`, `src/core/tools/operationContract.ts` | `tests/canvas.test.ts`, `tests/canvas-tools.test.ts`, `tests/unifiedSnappingEngine.test.tsx`, `tests/vectorTools.test.ts`, `tests/toolOperationContractModularization.test.ts` |
| Components & Tokens | `src/core/document/components.ts`, `tokens.ts`, `src/app/componentCanvasSync.ts` | `tests/componentOverrides.test.ts`, `tests/componentCanvasSync.test.ts`, `tests/designTokensAndComponentContract.test.ts` |
| Motion & Path Studio | `src/engines/animation/evaluator.ts`, `codegen.ts`, `src/core/document/pathStudio.ts`, `pathMorph.ts` | `tests/motionEngine.test.ts`, `tests/motionRuntimeFoundation.test.ts`, `tests/animationEvaluatorModularization.test.ts`, `tests/pathStudio.test.ts`, `tests/shapeMorphEngine.test.ts`, `tests/pathMorphModularization.test.ts` |
| Bone & Rig (FK / IK) | `src/engines/rig/fkEvaluator.ts`, `ikSolver.ts`, `rigAuthoring.ts`, `src/engines/animation/boneAnimation.ts` | `tests/boneRigFoundation.test.ts`, `tests/boneEditorPhase2b.test.tsx`, `tests/boneAnimationTimelinePhase2c.test.tsx`, `tests/boneIkPhase2d.test.tsx` |
| State Machine | `src/core/document/stateMachineModel.ts`, `src/engines/animation/stateMachineEvaluator.ts`, `stateMachineCodegen.ts` | `tests/stateMachinePhase2e1.test.ts`, `tests/stateMachineEditorModel.test.ts`, `tests/stateMachinePhase2e3.test.ts` |
| Node Logic | `src/engines/prototype/runtime.ts`, `validator.ts`, `livePreviewCodegen.ts`, `reactLogicCodegen.ts`, `src/app/workspace/nodeLogicGraphHelpers.ts` | `tests/nodeLogicEngine.test.ts`, `tests/nodeLogicFrames.test.ts`, `tests/nodeLogicPhase2Parity.test.ts`, `tests/nodeLogicGraphHelpersModularization.test.ts` |
| Codegen & Export | `src/engines/codegen/htmlCssCompiler.ts`, `reactCompiler.ts`, `mappedSync.ts`, `projectBundle.ts` | `tests/codeEngineAndMapping.test.ts`, `tests/reactExportReliabilityAudit.test.ts`, `tests/projectExport.test.ts` |
| Workspace Shell & Inspector | `src/app/App.tsx`, `src/app/InspectorPanel.tsx`, `src/app/workspace/LayersPanel.tsx` | `tests/workspaceModules.test.ts`, `tests/inspectorModularization.test.tsx`, `tests/contextualInspector.test.tsx` |

## 4. Verification Commands

- Typecheck: `npm run check`
- Lint + Typecheck: `npm run lint`
- Unit tests (fast): `npx vitest run <test-file>`
- All unit tests: `npm run test:unit`
- Production build: `npm run build`
- Browser tests (when UI/canvas/runtime visuals change): `npm run test:browser`

## 5. Relevant Specs by Task Type

Read specialized docs only when your task touches that contract:

- **AST / Document / Migration**: `docs/specs/NATIVE_AST_V1.md`, `docs/specs/NATIVE_AST_COMPATIBILITY_MIGRATION.md`, `docs/specs/NATIVE_AST_COMPATIBILITY_API.md`
- **Commands**: `docs/specs/NATIVE_COMMANDS_V1.md`
- **Workspace / Panels / Toolbars**: `docs/specs/WORKSPACE_ARCHITECTURE_V1.md`
- **State Machines**: `docs/specs/STATE_MACHINE_V1.md`
- **Templates**: `docs/specs/TEMPLATE_PACKAGE_V1.md`
- **Product Direction / Major Architecture**: `docs/FOLIO_ARCHITECTURE_BLUEPRINT.md`, `docs/FOLIO_PRODUCT_GOALS.md`, `docs/FOLIO_MANIFESTO.md`
