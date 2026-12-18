export { buildHorizontalSceneTransitionClip, type HorizontalSceneTransitionResult } from './scrollSceneTransitions';

export {
  evaluateScrollDrivenClipAtScroll,
  evaluateScrollPinAtScroll,
  evaluateScrollTrigger,
  resolveScrollTriggerRange,
  type ScrollDrivenClipSample,
  type ScrollPinSnapshot,
  type ScrollPinStatus,
  type ScrollProgressSnapshot,
  type ScrollTriggerBounds,
  type ScrollTriggerGeometry,
  type ScrollTriggerStatus,
} from './scroll';

export {
  ANIMATION_EASINGS,
  ANIMATION_EASING_LABELS,
  EASING_CATEGORY_META,
  EASING_PRESET_CATALOG,
  areEasingsEqual,
  easingToCubicBezier,
  evaluateEasing,
  evaluateMultiPointCurve,
  formatEasingLabel,
  getEasingPresetDefinition,
  isCubicBezierEasing,
  isMultiPointEasing,
  normalizeMultiPointStops,
  sampleEasingCurve,
  solveCubicBezier,
  toCssTimingFunction,
  type EasingPresetCategory,
  type EasingPresetDescriptor,
} from './easing';

export {
  ANIMATABLE_PROPERTIES,
  ANIMATABLE_PROPERTY_META,
  MODERN_EFFECT_ANIMATABLE_PROPERTIES,
  MOTION_PATH_POSITION_PROPERTIES,
  MOTION_PRESETS,
  addTrackToClip,
  applyAnimatedPosesToDocument,
  applyAutoKeyFromNodeChange,
  applyMorphPresetInClip,
  applyStaggeredMotionPathInClip,
  applyStaggeredTrimPathInClip,
  buildPresetClipForPage,
  canConvertXYTracksToMotionPath,
  captureNodeKeyframeSnapshot,
  createAnimationClip,
  createMotionPathFromXYTracks,
  createStarterHeroEntranceClip,
  deleteKeyframeFromClip,
  deleteLayerKeyframesAtTimeInClip,
  enableTrimPathInClip,
  evaluateClipAtTime,
  evaluateClipsAtTime,
  evaluateComponentDocumentAtTime,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateComponentPosesAtTime,
  evaluateDocumentClipsAtTime,
  evaluateDocumentWithRigsAtTime,
  evaluateTrackAtTime,
  getAnimatablePropertiesForNode,
  getCoreAnimatablePropertiesForNode,
  getDefaultNodePropertyValue,
  groupClipTracksByNode,
  hasActiveMotionPathForNode,
  hasKeyframeAtTime,
  interpolateColor,
  interpolateHexColor,
  isPropertyLockedByMotionPath,
  moveLayerKeyframesInClip,
  removeLayerTracksFromClip,
  removeMotionPathFromClip,
  removeTrackFromClip,
  setNodeTrimModeInClip,
  setSingleChannelKeyframeInClip,
  sortKeyframes,
  togglePropertyKeyframeInClip,
  updateClipSettings,
  updateKeyframeInClip,
  updateLayerKeyframesEasingInClip,
  upsertKeyframeInClip,
  upsertMotionPathInClip,
  type AnimatedNodePose,
  type ComponentInstanceRigEvaluationResult,
  type EvaluateClipsOptions,
  type EvaluateComponentInstanceWithRigsOptions,
  type EvaluateComponentMotionOptions,
  type EvaluateDocumentWithRigsOptions,
  type GroupedAnimationLayer,
  type MotionPresetDefinition,
  type UnifiedMotionRigEvaluationResult,
} from './evaluator';

export {
  buildLivePreviewAnimationPayload,
  buildLivePreviewMorphScript,
  buildLivePreviewScrollScript,
  collectPageInitialMorphSnapshots,
  collectPageMorphNodeIds,
  collectPageTrimNodeIds,
  compilePageAnimationsCss,
  getClipCssClassName,
  type LivePreviewAnimationClipDescriptor,
  type LivePreviewScrollClipDescriptor,
} from './codegen';

export {
  extractMorphSequenceFromComponent,
  inspectComponentMorphSource,
  type ComponentMorphImportResult,
  type ComponentMorphInspection,
  type ComponentMorphSourceKind,
  type ImportedMorphKeyframe,
} from './componentMorphImport';

export {
  buildNodeSvgSmilAnimations,
  buildNodeSvgSmilAnimationsForClips,
  buildSvgBonePathSmilByNode,
  buildSvgPathMorphSmil,
  documentHasAnyAnimations,
  getEffectivePageAnimationDurationMs,
  type NodeSvgAnimationBundle,
  type SvgBonePathSmilResult,
  type SvgMorphTrackSmilResult,
} from './svgExport';

export {
  MOTION_SOURCE_DEFAULT_PRIORITY,
  type BoneBehaviorCapabilities,
  type MotionBlendMode,
  type MotionClipOwnerContext,
  type MotionClipScope,
  type MotionEvaluationContext,
  type MotionEvaluationResult,
  type MotionEvaluationStage,
  type MotionPoseCoordinateSpace,
  type MotionPoseLayer,
  type MotionPoseMap,
  type MotionRenderingAdapter,
  type MotionSourceKind,
  type ResolvedMotionClip,
} from './runtimeContracts';

export {
  collectAffectedNodeIndices,
  getPreparedTransformHierarchy,
  type PreparedTransformHierarchy,
} from './transformHierarchy';

export {
  composeMotionPoseLayers,
  findKeyframeSegmentIndex,
  getPreparedAnimationClip,
  getPreparedTrack,
  type ComposeMotionPoseLayersOptions,
  type PreparedAnimationClip,
  type PreparedMorphSegment,
  type PreparedTrack,
} from './preparedClip';

export {
  buildScopedComponentClipId,
  clipHasPlayableData,
  collectScopedComponentAnimationsFromNodes,
  resolveAnimationClipInContext,
  resolveClipSampleTimeMs,
  resolveComponentClipsPlaybackPolicy,
  resolveComponentMasterMotionClips,
  resolvePageMotionClipIndex,
  rewriteComponentClipIdForInstance,
  slugifyMotionId,
  type ClipResolutionOutcome,
  type ClipResolutionRequest,
  type ComponentClipPlaybackPolicyOptions,
  type ComponentMasterMotionClipIndex,
  type PageMotionClipIndex,
  type ResolvedComponentClipPlayback,
  type ScopedComponentInstanceAnimationsResult,
} from './clipResolver';

export {
  createMotionRuntimeClock,
  prefersReducedMotion,
  type MotionClockHost,
  type MotionRuntimeClock,
  type MotionRuntimeClockOptions,
} from './runtimeClock';

export {
  BONE_KEYFRAME_TIME_PRECISION_MS,
  clampBoneTracksToDuration,
  cleanupBoneTracksForDeletedRig,
  cleanupBoneTracksForDocumentRigs,
  cleanupBoneTracksForUpdatedRig,
  clipHasBoneKeyframes,
  deleteBoneKeyframeFromClip,
  evaluateBoneTrackAtTime,
  evaluateClipBonePosesAtTime,
  evaluateClipsBonePosesAtTime,
  interpolateBonePose,
  mergeDocumentRigPoses,
  moveBoneKeyframeInClip,
  normalizeBoneKeyframeTimeMs,
  normalizeBoneTrackKeyframes,
  pasteBoneKeyframesInClip,
  recordRigPoseSnapshotInClip,
  removeBoneTrackFromClip,
  sanitizeBonePose,
  sortBoneKeyframes,
  updateBoneKeyframeInClip,
  upsertBoneKeyframeInClip,
  type BoneKeyframeCollisionPolicy,
  type BoneTrackCleanupOptions,
  type EvaluateBoneClipsOptions,
  type NormalizeBoneKeyframesOptions,
} from './boneAnimation';

export {
  BONE_ANIMATION_EXPORT_CAPABILITIES,
  exportScopeContainsBoneAnimation,
  resolveBoneAnimationExportWarning,
  type BoneAnimationExportCapabilityEntry,
  type BoneAnimationExportCheckFormat,
  type BoneAnimationExportScopeResult,
  type BoneAnimationExportSupportLevel,
  type BoneAnimationExportWarning,
} from './videoExport';

export {
  STATE_MACHINE_SNAPSHOT_SOURCE_ID,
  createStateMachineRuntimeState,
  fireStateMachineTrigger,
  getPreparedStateMachine,
  resetStateMachineRuntime,
  resolveStateEffectiveLoop,
  setStateMachineParameter,
  stepStateMachine,
  type ActiveStateTransition,
  type PreparedStateMachine,
  type StateMachineFrozenPoseSnapshot,
  type StateMachineInterruptedBlendDescriptor,
  type StateMachineRecoveryWarning,
  type StateMachineRecoveryWarningCode,
  type StateMachineRuntimeState,
  type StateMachineStepEvent,
  type StateMachineStepInputs,
  type StateMachineStepResult,
} from './stateMachine';

export {
  blendDocumentRigPoses,
  blendVisualMotionPoses,
  evaluateStateMachineOnComponentInstance,
  evaluateStateMachineOnDocument,
  type EvaluateStateMachineDocumentOptions,
  type StateMachineComponentInstanceEvaluationResult,
  type StateMachineDocumentEvaluationResult,
} from './stateMachineEvaluator';

export {
  STATE_MACHINE_DOM_TRACK_PROPERTIES,
  buildLivePreviewStateMachineScript,
  buildReactStateMachineHookSource,
  compilePageStateMachinesPayload,
  type CompiledStateMachineBaseNode,
  type CompiledStateMachineClip,
  type CompiledStateMachineKeyframe,
  type CompiledStateMachinePayload,
  type CompiledStateMachineTrack,
  type CompiledStateMachineTrackDiagnostic,
  type LivePreviewStateMachineSnapshot,
} from './stateMachineCodegen';

export {
  buildLivePreviewBoneRigScript,
  buildReactBoneRigHookSource,
  compileBoneTrackToRuntime,
  compileDocumentBoneRigs,
  compilePageBoneRigsPayload,
  emitBoneRigFkKernelLines,
  encodeBoneEasingSpec,
  type CompiledBoneClip,
  type CompiledBoneEasingSpec,
  type CompiledBoneRig,
  type CompiledBoneRigBaseNode,
  type CompiledBoneRigBinding,
  type CompiledBoneRigBone,
  type CompiledBoneRigScopePayload,
  type CompiledBoneTrack,
  type CompiledBoneTrackKeyframe,
} from './boneRigCodegen';

export {
  autoBindCharacterClips,
  type CharacterClipBinding,
  type CharacterClipBindingAmbiguity,
  type CharacterClipBindingReport,
  type CharacterClipBindingResult,
} from './characterClipBinding';

export {
  CHARACTER_INPUT_ACTIONS,
  DEFAULT_CHARACTER_INPUT_MAPPING,
  applyGamepadDeadzone,
  resolveCharacterInput,
  type CharacterGamepadMapping,
  type CharacterGamepadSnapshot,
  type CharacterInputAction,
  type CharacterInputMapping,
  type CharacterInputSnapshot,
  type CharacterResolvedInput,
} from './characterInput';

export {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  createCharacterPhysicsState,
  deriveCharacterAnimationParameters,
  stepCharacterPhysics,
  type CharacterAabbCollider,
  type CharacterPhysicsConfig,
  type CharacterPhysicsEvents,
  type CharacterPhysicsInput,
  type CharacterPhysicsResult,
  type CharacterPhysicsState,
  type CharacterRootMotionDelta,
} from './characterPhysics';

export {
  applyCharacterControllerOutputToStateMachine,
  stepCharacterControllerRuntime,
  type CharacterControllerRuntimeResult,
  type CharacterStateMachineBridgeResult,
} from './characterControllerRuntime';

export {
  FACIAL_EXPRESSION_NAMES,
  VISEME_IDS,
  evaluateFacialAnimation,
  sampleVisemesFromPhonemes,
  type FacialAnimationInput,
  type FacialAnimationResult,
  type FacialChannels,
  type FacialExpressionName,
  type PhonemeToken,
  type VisemeId,
} from './facialAnimation';

export {
  createBrowserCharacterInputDeviceBridge,
  type CharacterInputDeviceBridge,
} from './characterInputBrowser';

export {
  createBrowserCharacterControllerRuntime,
  type BrowserCharacterControllerOptions,
  type BrowserCharacterControllerRuntime,
  type BrowserCharacterControllerSnapshot,
} from './characterControllerBrowserRuntime';

export {
  evaluateFacialAnimationForRigs,
  type FacialAnimationInputsByRigId,
} from './evaluator/facialAnimationRuntime';
