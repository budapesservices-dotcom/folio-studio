/**
 * Public barrel for Node Logic workspace graph helpers.
 *
 * Pure, UI-framework-independent helpers live in focused submodules under
 * `src/app/workspace/nodeLogic/`:
 * - `geometry.ts`    — node/port dimensions, wire/frame geometry, marquee & fit-view math
 * - `connections.ts` — port compatibility, snap matching, connection CRUD/repatching
 * - `mutations.ts`   — node/frame/variable/network CRUD and legacy node migration
 * - `summaries.ts`   — human-readable node summary formatting
 * - `presets.ts`     — ready-to-run LogicGraph presets
 * - `autoArrange.ts` — deterministic topological layout with Smart Frame reflow
 * - `ownership.ts`   — page/component owner scoping, breadcrumbs & starter builders
 */

export {
  LOGIC_NODE_WIDTH,
  LOGIC_NODE_HEADER_HEIGHT,
  LOGIC_NODE_SUBTITLE_HEIGHT,
  LOGIC_SOURCE_PICKER_HEIGHT,
  LOGIC_PORT_ROW_HEIGHT,
  LOGIC_NODE_BODY_PAD_Y,
  type SourceLogicNodeType,
  isSourceLogicNodeType,
  getUsedSourceReferenceIds,
  type LogicPoint,
  type LogicViewportTransform,
  type LogicMarqueeRect,
  createLogicId,
  touchLogicGraph,
  getLogicNodePorts,
  getLogicNodeCategory,
  getLogicNodeSubheaderHeight,
  getLogicNodeHeight,
  getLogicPortLocalPosition,
  getLogicPortWorldPosition,
  buildLogicWirePath,
  getLogicWireMidpoint,
  getLogicPortDataType,
  getBakedFrameNodeHeight,
  getBakedFramePortWorldPosition,
  resolveLogicPortWorldPosition,
  normalizeLogicMarqueeRect,
  getLogicNodeIdsInMarquee,
  computeFitViewTransform,
  LOGIC_CATALOG_LIST,
} from './nodeLogic/geometry';

export {
  type LogicConnectionCheckResult,
  type SnapLogicPortMatch,
  canConnectLogicPorts,
  findSnapLogicPort,
  addConnectionToGraph,
  removeConnectionFromGraph,
  repatchConnectionInGraph,
} from './nodeLogic/connections';

export {
  computeNextNodePosition,
  addNodeToGraph,
  moveNodeInGraph,
  moveNodesInGraph,
  updateNodeDataInGraph,
  removeNodesFromGraph,
  removeNodeFromGraph,
  createFrameInGraph,
  updateFrameInGraph,
  moveFrameWithChildrenInGraph,
  syncNodeFrameMembershipAfterDrag,
  removeFrameFromGraph,
  getDefaultInitialValueForType,
  addVariableToGraph,
  updateVariableInGraph,
  removeVariableFromGraph,
  updateNetworkSettingsInGraph,
  migrateLegacyNodeInGraph,
} from './nodeLogic/mutations';

export { getLogicNodeSummary } from './nodeLogic/summaries';

export {
  type LogicPresetId,
  type LogicPresetMeta,
  LOGIC_PRESETS,
  createLogicPresetGraph,
} from './nodeLogic/presets';

export {
  type CharacterControllerPresetBundle,
  createCharacterControllerPresetBundle,
} from './nodeLogic/characterControllerPreset';

export { autoArrangeLogicGraph } from './nodeLogic/autoArrange';

export {
  type NodeLogicOwnerContext,
  resolveOwnerScopedLogicGraphs,
  resolveActiveLogicGraphForOwner,
  deriveOwnerContextFromLogicGraph,
  formatNodeLogicOwnerBreadcrumb,
  createOwnerScopedEmptyLogicGraph,
  createComponentVariantToggleStarterGraph,
} from './nodeLogic/ownership';

export {
  createStarterMainPageLogicGraph,
  createInteractiveStarterProject,
} from './starterProject';
