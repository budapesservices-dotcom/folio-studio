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
  evaluateComponentDocumentAtTime,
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
  type GroupedAnimationLayer,
  type MotionPresetDefinition,
} from './evaluator';

export {
  buildLivePreviewAnimationPayload,
  buildLivePreviewMorphScript,
  collectPageInitialMorphSnapshots,
  collectPageMorphNodeIds,
  collectPageTrimNodeIds,
  compilePageAnimationsCss,
  getClipCssClassName,
  type LivePreviewAnimationClipDescriptor,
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
  buildSvgPathMorphSmil,
  documentHasAnyAnimations,
  getEffectivePageAnimationDurationMs,
  type NodeSvgAnimationBundle,
  type SvgMorphTrackSmilResult,
} from './svgExport';

export type {
  BoneBehaviorCapabilities,
  MotionBlendMode,
  MotionClipOwnerContext,
  MotionClipScope,
  MotionEvaluationContext,
  MotionEvaluationResult,
  MotionEvaluationStage,
  MotionPoseLayer,
  MotionPoseMap,
  MotionRenderingAdapter,
  MotionSourceKind,
  ResolvedMotionClip,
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
  type PreparedAnimationClip,
  type PreparedMorphSegment,
  type PreparedTrack,
} from './preparedClip';

export {
  buildScopedComponentClipId,
  clipHasPlayableData,
  collectScopedComponentAnimationsFromNodes,
  resolveAnimationClipInContext,
  resolveComponentMasterMotionClips,
  resolvePageMotionClipIndex,
  rewriteComponentClipIdForInstance,
  slugifyMotionId,
  type ClipResolutionOutcome,
  type ClipResolutionRequest,
  type ComponentMasterMotionClipIndex,
  type PageMotionClipIndex,
  type ScopedComponentInstanceAnimationsResult,
} from './clipResolver';

export {
  createMotionRuntimeClock,
  prefersReducedMotion,
  type MotionClockHost,
  type MotionRuntimeClock,
  type MotionRuntimeClockOptions,
} from './runtimeClock';



