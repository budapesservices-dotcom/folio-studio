/**
 * Canonical entrypoint for Folio Native Command payload and envelope validation.
 * Domain-specific validators live under `./validation/*` for clean AI navigation and modularity.
 */

export {
  NATIVE_COMMAND_RUNTIME_LIMITS,
  isDocumentAddress,
  isNativeNodeRef,
  isRecord,
  isRuntimeCommandDataWithinLimits,
  type ValidationOutcome,
} from './validation/runtime';

export { validateNativeCommandEnvelope } from './validation/envelope';

export {
  validateEmptyCommandPayload,
  validateLayerClippingMaskPayload,
  validateLayerGroupPayload,
  validateLayerMoveManyPayload,
  validateLayerMovePayload,
  validateLayerUngroupPayload,
  validateNodeCreatePayload,
  validateNodeDeletePayload,
  validateNodeEditPayload,
  validateNodeRenamePayload,
  validateNodeReplaceManyPayload,
  validateNodeReplacePayload,
  validateNodeSetCanvasStatePayload,
  validateNodeSetPropertiesPayload,
  validateNodeSplitPayload,
  validateNodeTransformPayload,
  validateNodeUpdateManyPayload,
  validateSelectionSelectSimilarPayload,
  validateSelectionSetPayload,
} from './validation/nodesAndLayers';

export {
  MAX_DOCUMENT_DIMENSION,
  MIN_DOCUMENT_DIMENSION,
  validateAppCreatePayload,
  validateAppRenamePayload,
  validateAppSetActivePayload,
  validateComponentCreatePayload,
  validateComponentDeletePayload,
  validateComponentRenamePayload,
  validateComponentSetScopePayload,
  validateComponentSyncDocumentPayload,
  validateComponentUpdateContractPayload,
  validateDocumentSetBackgroundPayload,
  validateDocumentSetSizePayload,
  validatePageCreatePayload,
  validatePageSetActivePayload,
  validateProjectRenamePayload,
  validateProjectReplacePayload,
} from './validation/projectAndComponents';

export {
  validateAnimationCreateClipPayload,
  validateAnimationDeleteClipPayload,
  validateAnimationUpdateClipPayload,
  validateAnimationUpdateCustomEasingsPayload,
  validateAssetUpsertPayload,
  validateCodeUpdateModulesPayload,
  validateLogicCreateGraphPayload,
  validateLogicDeleteGraphPayload,
  validateLogicUpdateGraphPayload,
  validateRigCreatePayload,
  validateRigDeletePayload,
  validateRigUpdatePayload,
  validateStateMachineCreatePayload,
  validateStateMachineDeletePayload,
  validateStateMachineUpdatePayload,
  validateTokensUpdatePayload,
  validatePrototypeScopeUpdatePayload,
} from './validation/systemsAndAssets';
export * from './validation/prototypeScope';
