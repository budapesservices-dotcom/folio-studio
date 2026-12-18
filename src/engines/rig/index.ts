export {
  DEG_TO_RAD,
  IDENTITY_AFFINE,
  RAD_TO_DEG,
  RIG_COORDINATE_CONVENTION,
  applyAffineToPoint,
  cleanZero,
  composeTrsAffine,
  invertAffine,
  multiplyAffine,
  normalizeAngleDeg,
  roundRigNum,
  sanitizeFinite,
  type Affine2DMatrix,
  type Point2D,
} from './affine2d';

export {
  CAP_ANCHOR,
  CAP_RIGID,
  CAP_ROADMAP_SEGMENTED,
  PHASE2B_ACTIVE_SECONDARY_MOTION_CAPABILITIES,
  CAP_ROADMAP_SPRING,
  CAP_SQUASH_STRETCH,
  CAP_STRETCH,
  DEFAULT_MAX_STRETCH,
  DEFAULT_MIN_STRETCH,
  JOINT_FIXED,
  JOINT_FREE,
  JOINT_HINGE,
  JOINT_SLIDER,
  PHASE2A_ACTIVE_BONE_CAPABILITIES,
  PHASE2A_ROADMAP_BONE_CAPABILITIES,
  buildPreparedRig,
  decodeCapabilityFlags,
  getPreparedRig,
  validateRigHierarchy,
  type PreparedRig,
  type RigDiagnostic,
  type RigDiagnosticCode,
  type RigDiagnosticSeverity,
} from './preparedRig';

export {
  createRigFkScratchBuffer,
  createRigidBoneBinding,
  evaluateComponentInstanceRigsFk,
  evaluateDocumentRigsFk,
  evaluatePreparedRigFkIntoBuffer,
  evaluateRigFk,
  scopeBoneId,
  scopeNodeId,
  scopeRigId,
  type ClampedBoneLocalPose,
  type DocumentRigsEvaluationResult,
  type EvaluatedBoneState,
  type RigEvaluationOptions,
  type RigEvaluationResult,
  type RigFkScratchBuffer,
} from './fkEvaluator';

export {
  DEFAULT_BONE_LENGTH_PX,
  MIN_BONE_LENGTH_PX,
  addBoneToHierarchy,
  addBoneToRigFromDrag,
  bindNodeToBone,
  buildBoneHierarchyRows,
  buildDefaultJointConfig,
  canReparentBone,
  computeLiveBonePoseFromDrag,
  createRigFromDrag,
  deleteBoneSafely,
  findMissingBoundNodeIds,
  generateRigId,
  getBoneDeletionImpact,
  getBoneDescendantIds,
  getParentRestAttachmentFrame,
  hasNonRestPose,
  reparentBonePreserveRestPose,
  sanitizeActiveBoneCapabilities,
  unbindAllNodesFromBone,
  unbindNodeFromRig,
  updateBoneFromEndpointDrag,
  updateBoneFromHeadDrag,
  updateBoneFromRotationDrag,
  updateBoneProperties,
  updateRigRootAnchor,
  type BindNodeResult,
  type BoneDeletionImpact,
  type BoneHierarchyTreeRow,
  type BonePoseDragMode,
  type BonePropertiesPatch,
  type ReparentBoneResult,
  type SafeDeleteBoneResult,
} from './rigAuthoring';

export {
  DEFAULT_IK_DAMPING,
  DEFAULT_IK_MAX_ITERATIONS,
  DEFAULT_IK_TOLERANCE_PX,
  MAX_SAFE_IK_COORD,
  solvePreparedRigIk,
  solveRigIk,
  type RigIkDiagnostic,
  type RigIkDiagnosticCode,
  type RigIkSolveOptions,
  type RigIkSolveResult,
  type RigIkStatus,
} from './ikSolver';


export {
  bindPathPointsToRig,
  normalizePathSkinInfluences,
  unbindPathFromRig,
  type BindPathToRigResult,
} from './pathSkinAuthoring';

export {
  createPathSkinTopology,
  MAX_PATH_SKIN_INFLUENCES,
  PATH_SKIN_TOPOLOGY_SIGNATURE_PREFIX,
  reconcileRigPathSkinBindings,
  removeBonesFromPathSkinBindings,
  validateRigPathSkinBindingsAgainstNodes,
  type PathSkinBindingIssue,
  type PathSkinBindingValidationResult,
  type PathSkinReconciliationResult,
  type PathSkinTopology,
} from '../../core/document/pathSkinning';

export {
  applyRigPathSkinningToDocument,
  type DocumentPathSkinningResult,
} from './pathSkinningRuntime';

export {
  applyPathSkinningBufferToNode,
  createPathSkinningScratchBuffer,
  deformPathNodeWithRigSkin,
  evaluatePreparedPathSkinningIntoBuffer,
  preparePathSkinning,
  type PathSkinDeformationResult,
  type PathSkinningFrameResult,
  type PathSkinningNodeTransform,
  type PathSkinningIssue,
  type PathSkinningIssueCode,
  type PathSkinningPreparationResult,
  type PathSkinningScratchBuffer,
  type PreparedPathSkinning,
  type PreparedPathSubpathTopology,
} from './pathSkinningKernel';

export {
  CHARACTER_BONE_ROLE_ORDER,
  inferCharacterRigRoles,
  resolvePreferredCharacterAimBone,
  type CharacterBoneRole,
  type CharacterBoneRoleAmbiguity,
  type CharacterBoneRoleMatch,
  type CharacterRigInference,
} from './characterRigIntelligence';

export {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  createCharacterPhysicsState,
  stepCharacterPhysics,
  type CharacterPhysicsCollider,
  type CharacterPhysicsConfig,
  type CharacterPhysicsContacts,
  type CharacterPhysicsInput,
  type CharacterPhysicsState,
  type CharacterPhysicsStepResult,
  type CharacterPhysicsVector,
} from './characterPhysics';

export {
  DEFAULT_SECONDARY_MOTION_CONFIG,
  stepRigSecondaryMotion,
  type SecondaryMotionBoneConfig,
  type SecondaryMotionBoneState,
  type SecondaryMotionOptions,
  type SecondaryMotionResult,
  type SecondaryMotionRuntimeState,
} from './secondaryMotion';

export {
  createCharacterFacialPose,
  type CharacterFacialControls,
  type CharacterFacialExpression,
  type CharacterFacialPoseResult,
  type CharacterFacialTuning,
  type CharacterViseme,
} from './facialAnimation';

export {
  DEFAULT_CHARACTER_INPUT_MAPPING,
  mergeCharacterInputFrames,
  readCharacterGamepadInput,
  readCharacterKeyboardInput,
  toCharacterControllerInput,
  type CharacterGamepadBindings,
  type CharacterInputButtonAction,
  type CharacterInputFrame,
  type CharacterInputMapping,
  type CharacterKeyboardBindings,
  type GamepadButtonSnapshot,
  type GamepadSnapshot,
} from './characterInput';

export {
  composeAdditiveRigPoseMaps,
  createNativeCharacterRuntimeState,
  mergeRigPoseMaps,
  stepNativeCharacterRuntime,
  type NativeCharacterFrameInput,
  type NativeCharacterRuntimeOptions,
  type NativeCharacterRuntimeResult,
  type NativeCharacterRuntimeState,
} from './nativeCharacterRuntime';
