/**
 * Canonical entrypoint for Folio Motion & Animation Evaluation and Authoring.
 * Domain submodules live under `./evaluator/*` for bounded size and clear AI navigation.
 */

export type { AnimatedNodePose } from './runtimeContracts';

export {
  ANIMATABLE_PROPERTIES,
  ANIMATABLE_PROPERTY_META,
  MODERN_EFFECT_ANIMATABLE_PROPERTIES,
  MOTION_PATH_POSITION_PROPERTIES,
  getAnimatablePropertiesForNode,
  getCoreAnimatablePropertiesForNode,
  getDefaultNodePropertyValue,
} from './evaluator/properties';

export {
  evaluateClipAtTime,
  evaluateTrackAtTime,
  hasActiveMotionPathForNode,
  interpolateColor,
  interpolateHexColor,
  isPropertyLockedByMotionPath,
  sortKeyframes,
} from './evaluator/interpolation';

export {
  applyAnimatedPosesToDocument,
  isMotionEvaluatedNodes,
  markMotionEvaluatedNodes,
} from './evaluator/poseApplication';

export {
  addTrackToClip,
  createAnimationClip,
  deleteKeyframeFromClip,
  removeTrackFromClip,
  updateClipSettings,
  updateKeyframeInClip,
  upsertKeyframeInClip,
} from './evaluator/clipCrud';

export {
  applyAutoKeyFromNodeChange,
  applyMorphPresetInClip,
  captureNodeKeyframeSnapshot,
  hasKeyframeAtTime,
  setSingleChannelKeyframeInClip,
  togglePropertyKeyframeInClip,
} from './evaluator/keyframeCapture';

export {
  deleteLayerKeyframesAtTimeInClip,
  groupClipTracksByNode,
  moveLayerKeyframesInClip,
  removeLayerTracksFromClip,
  updateLayerKeyframesEasingInClip,
  type GroupedAnimationLayer,
} from './evaluator/layerOperations';

export {
  applyStaggeredMotionPathInClip,
  canConvertXYTracksToMotionPath,
  createMotionPathFromXYTracks,
  removeMotionPathFromClip,
  upsertMotionPathInClip,
} from './evaluator/motionPathAuthoring';

export {
  applyStaggeredTrimPathInClip,
  enableTrimPathInClip,
  setNodeTrimModeInClip,
} from './evaluator/trimPathAuthoring';

export {
  MOTION_PRESETS,
  buildPresetClipForPage,
  createStarterHeroEntranceClip,
  type MotionPresetDefinition,
} from './evaluator/presets';

export {
  evaluateClipsAtTime,
  evaluateComponentDocumentAtTime,
  evaluateComponentPosesAtTime,
  evaluateDocumentClipsAtTime,
  evaluateDocumentWithRigsAtTime,
  type EvaluateClipsOptions,
  type EvaluateComponentMotionOptions,
  type EvaluateDocumentWithRigsOptions,
  type UnifiedMotionRigEvaluationResult,
} from './evaluator/runtimeEvaluation';

export {
  evaluateComponentInstanceWithRigsAtTime,
  type ComponentInstanceRigEvaluationResult,
  type EvaluateComponentInstanceWithRigsOptions,
} from './evaluator/componentInstanceRuntimeEvaluation';

export {
  evaluateFacialAnimationForRigs,
  type FacialAnimationInputsByRigId,
} from './evaluator/facialAnimationRuntime';
