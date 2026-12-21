import type { DesignNode, FolioDocument } from '../types';
import { isNodeVisualTransformFieldsValid, isReferenceOrigin } from '../../transform';
import { isOverrideFieldCompatibleWithNodeType } from '../components';
import { isCssLengthUnit, isSafeHtmlClassName, isSafeHtmlId } from '../cssUnits';
import { isBlendMode, isFillPaint, isVisualEffect } from '../styling';
import {
  isBorderSidesConfig,
  isCornerRadiiConfig,
  isNodeCssFilters,
  isNodeLayoutChildConfig,
  isNodeLayoutConfig,
  isNodeStateOverrides,
  isNodeSurface3D,
  isNodeTokenBindings,
  isNodeTransitionConfig,
  isResponsiveOverrides,
} from './layoutAndStyle';
import {
  BORDER_LINE_STYLES,
  IMAGE_FIT_VALUES,
  SEMANTIC_HTML_TAGS,
  TEXT_ALIGN_VALUES,
  TEXT_WRAP_VALUES,
  TRIM_PATH_MODES,
  deeplyFrozenObjects,
  isFiniteNumber,
  isRecord,
  isString,
  isValidPhysicsColliderTerrain,
  validatedFrozenDocuments,
  validatedFrozenNodes,
} from './primitives';
import { isRigList, validateDocumentPathSkinBindings } from './rig';
import { isValidCharacterPhysicsKeyBindingsOverride } from './stateMachineCharacterPhysics';

const TEXT_VERTICAL_ALIGN_VALUES = new Set(['top', 'middle', 'bottom']);
const TEXT_TRANSFORM_VALUES = new Set(['none', 'uppercase', 'lowercase', 'capitalize']);
const TEXT_DECORATION_VALUES = new Set(['none', 'underline', 'line-through']);
const STROKE_ALIGN_VALUES = new Set(['inside', 'center', 'outside']);
const CLIP_MASK_MODE_VALUES = new Set(['inside', 'outside']);
const DRAW_MODE_VALUES = new Set(['normal', 'inside', 'outside']);
const CURSOR_TYPES = new Set(['default', 'pointer', 'grab', 'text', 'not-allowed']);
const AUTO_NONE_VALUES = new Set(['auto', 'none']);
const LINK_TARGET_VALUES = new Set(['_self', '_blank']);
const FONT_SIZE_UNITS = new Set(['px', 'rem', 'em']);
const LETTER_SPACING_UNITS = new Set(['px', 'em']);
const LINE_HEIGHT_UNITS = new Set(['', 'px', '%']);
const DOCUMENT_HEIGHT_MODES = new Set(['fixed', 'auto']);

/** Maximum permitted nesting depth for imported project AST data and node hierarchies. */
export const MAX_AST_DEPTH = 128;

/**
 * Iteratively checks JSON-like project data so hostile nesting is rejected without
 * relying on the JavaScript call stack. Re-visiting an object at a deeper path also
 * detects cycles and deeply nested shared references.
 */
export function isAstDepthWithinLimit(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  const deepestDepthByObject = new WeakMap<object, number>();

  while (pending.length > 0) {
    const current = pending.pop()!;
    if (current.depth > MAX_AST_DEPTH) return false;
    if (current.value === null || typeof current.value !== 'object') continue;

    const currentObject = current.value as object;
    const previouslyVisitedDepth = deepestDepthByObject.get(currentObject);
    if (previouslyVisitedDepth !== undefined && previouslyVisitedDepth >= current.depth) continue;
    deepestDepthByObject.set(currentObject, current.depth);

    try {
      for (const child of Object.values(currentObject)) {
        pending.push({ value: child, depth: current.depth + 1 });
      }
    } catch {
      return false;
    }
  }

  return true;
}

function isComponentVariantOverride(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (value.fill === undefined || isString(value.fill)) &&
    (value.stroke === undefined || isString(value.stroke)) &&
    (value.text === undefined || isString(value.text)) &&
    (value.visible === undefined || typeof value.visible === 'boolean')
  );
}

export function isComponentVariantsList(
  value: unknown,
  validNodes?: ReadonlySet<string> | ReadonlyMap<string, DesignNode>,
): boolean {
  if (!Array.isArray(value)) return false;
  const axisIds = new Set<string>();
  for (const axis of value) {
    if (
      !isRecord(axis) ||
      !isString(axis.id) || !axis.id.trim() ||
      !isString(axis.name) || !axis.name.trim() ||
      !isString(axis.defaultOptionId) || !axis.defaultOptionId.trim() ||
      !Array.isArray(axis.options) || axis.options.length === 0
    ) {
      return false;
    }
    if (axisIds.has(axis.id)) return false;
    axisIds.add(axis.id);

    const optionIds = new Set<string>();
    for (const option of axis.options) {
      if (
        !isRecord(option) ||
        !isString(option.id) || !option.id.trim() ||
        !isString(option.label) || !option.label.trim() ||
        !isRecord(option.overrides)
      ) {
        return false;
      }
      if (optionIds.has(option.id)) return false;
      optionIds.add(option.id);

      for (const [nodeId, patch] of Object.entries(option.overrides)) {
        if (!isString(nodeId) || !nodeId.trim() || !isComponentVariantOverride(patch)) return false;
        if (validNodes) {
          if (validNodes instanceof Map) {
            const targetNode = validNodes.get(nodeId);
            if (!targetNode) return false;
            const typedPatch = patch as Record<string, unknown>;
            if (typedPatch.text !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'text')) return false;
            if (typedPatch.fill !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'fill')) return false;
            if (typedPatch.stroke !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'stroke')) return false;
          } else if (!validNodes.has(nodeId)) {
            return false;
          }
        }
      }
    }
    if (!optionIds.has(axis.defaultOptionId)) return false;
  }
  return true;
}

export function isComponentSlotsList(
  value: unknown,
  validNodes?: ReadonlySet<string> | ReadonlyMap<string, DesignNode>,
): boolean {
  if (!Array.isArray(value)) return false;
  const slotIds = new Set<string>();
  for (const slot of value) {
    if (
      !isRecord(slot) ||
      !isString(slot.id) || !slot.id.trim() ||
      !isString(slot.name) || !slot.name.trim() ||
      !isString(slot.targetNodeId) || !slot.targetNodeId.trim() ||
      (slot.description !== undefined && !isString(slot.description)) ||
      (slot.defaultText !== undefined && !isString(slot.defaultText))
    ) {
      return false;
    }
    if (slotIds.has(slot.id)) return false;
    slotIds.add(slot.id);
    if (validNodes) {
      if (validNodes instanceof Map) {
        const targetNode = validNodes.get(slot.targetNodeId);
        if (!targetNode) return false;
        if (slot.defaultText !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'text')) {
          return false;
        }
      } else if (!validNodes.has(slot.targetNodeId)) {
        return false;
      }
    }
  }
  return true;
}
function isCommonNode(value: Record<string, unknown>): boolean {
  return (
    isString(value.id) && value.id.length > 0 &&
    isString(value.name) &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    isFiniteNumber(value.width) && value.width >= 0 &&
    isFiniteNumber(value.height) && value.height >= 0 &&
    isFiniteNumber(value.rotation) &&
    isFiniteNumber(value.opacity) && value.opacity >= 0 && value.opacity <= 1 &&
    typeof value.visible === 'boolean' &&
    typeof value.locked === 'boolean' &&
    (value.layerColor === undefined || isString(value.layerColor)) &&
    (value.onCanvas === undefined || typeof value.onCanvas === 'boolean') && (value.physicsCollider === undefined || typeof value.physicsCollider === 'boolean') && (value.physicsColliderSensor === undefined || typeof value.physicsColliderSensor === 'boolean') && (value.physicsColliderSensor !== true || value.physicsCollider === true) && (value.physicsColliderSensor !== true || (value.physicsColliderOneWay !== true && value.physicsColliderMoving !== true && value.physicsColliderSlope === undefined && value.physicsColliderTerrain === undefined && value.physicsColliderTerrainMode === undefined && value.physicsColliderMaterial === undefined)) && (value.physicsColliderOneWay === undefined || typeof value.physicsColliderOneWay === 'boolean') && (value.physicsColliderMoving === undefined || typeof value.physicsColliderMoving === 'boolean') && (value.physicsColliderSlope === undefined || value.physicsColliderSlope === 'rising-right' || value.physicsColliderSlope === 'rising-left') && (value.physicsColliderOneWay !== true || value.physicsCollider === true) && (value.physicsColliderMoving !== true || value.physicsCollider === true) && (value.physicsColliderSlope === undefined || value.physicsCollider === true) && (value.physicsColliderTerrain === undefined || isValidPhysicsColliderTerrain(value.physicsColliderTerrain)) && (value.physicsColliderTerrain === undefined || (value.physicsCollider === true && value.physicsColliderSlope === undefined)) && (value.physicsColliderMaterial === undefined || value.physicsColliderMaterial === 'default' || value.physicsColliderMaterial === 'ice' || value.physicsColliderMaterial === 'mud' || value.physicsColliderMaterial === 'rubber') && (value.physicsColliderMaterial === undefined || value.physicsCollider === true) && (value.physicsColliderTerrainMode === undefined || value.physicsColliderTerrainMode === 'linear' || value.physicsColliderTerrainMode === 'smooth') && (value.physicsColliderTerrainMode === undefined || (value.physicsColliderTerrain !== undefined && value.physicsCollider === true && value.physicsColliderSlope === undefined)) &&
    (value.parentId === undefined || value.parentId === null || (isString(value.parentId) && value.parentId.length > 0)) &&
    (value.clipMaskBaseId === undefined || (isString(value.clipMaskBaseId) && value.clipMaskBaseId.length > 0)) &&
    (value.clipMaskMode === undefined || CLIP_MASK_MODE_VALUES.has(String(value.clipMaskMode))) &&
    (value.drawMode === undefined || DRAW_MODE_VALUES.has(String(value.drawMode))) &&
    (value.semanticTag === undefined || SEMANTIC_HTML_TAGS.has(String(value.semanticTag))) &&
    (value.ariaLabel === undefined || isString(value.ariaLabel)) &&
    (value.href === undefined || isString(value.href)) &&
    (value.linkTarget === undefined || LINK_TARGET_VALUES.has(String(value.linkTarget))) &&
    (value.htmlId === undefined || (isString(value.htmlId) && isSafeHtmlId(value.htmlId))) &&
    (value.className === undefined || (isString(value.className) && isSafeHtmlClassName(value.className))) &&
    (value.layout === undefined || isNodeLayoutConfig(value.layout)) &&
    (value.layoutChild === undefined || isNodeLayoutChildConfig(value.layoutChild)) &&
    (value.responsive === undefined || isResponsiveOverrides(value.responsive)) &&
    (value.tokenBindings === undefined || isNodeTokenBindings(value.tokenBindings)) &&
    (value.blendMode === undefined || isBlendMode(value.blendMode)) &&
    (value.effects === undefined || (Array.isArray(value.effects) && value.effects.length <= 16 && value.effects.every(isVisualEffect))) &&
    (value.cssFilters === undefined || isNodeCssFilters(value.cssFilters)) &&
    (value.cursor === undefined || CURSOR_TYPES.has(String(value.cursor))) &&
    (value.pointerEvents === undefined || AUTO_NONE_VALUES.has(String(value.pointerEvents))) &&
    (value.userSelect === undefined || AUTO_NONE_VALUES.has(String(value.userSelect))) &&
    (value.transition === undefined || isNodeTransitionConfig(value.transition)) &&
    (value.stateOverrides === undefined || isNodeStateOverrides(value.stateOverrides)) &&
    (value.surface3d === undefined || isNodeSurface3D(value.surface3d)) &&
    (value.aspectRatioLocked === undefined || typeof value.aspectRatioLocked === 'boolean') &&
    (value.excludeFromAutoHeight === undefined || typeof value.excludeFromAutoHeight === 'boolean') &&
    (value.transformOrigin === undefined || isReferenceOrigin(value.transformOrigin)) &&
    isNodeVisualTransformFieldsValid(value)
  );
}

function isValidTrimFields(value: Record<string, unknown>): boolean {
  return (
    (value.trimStart === undefined || (isFiniteNumber(value.trimStart) && value.trimStart >= 0 && value.trimStart <= 100)) &&
    (value.trimEnd === undefined || (isFiniteNumber(value.trimEnd) && value.trimEnd >= 0 && value.trimEnd <= 100)) &&
    (value.trimOffset === undefined || (isFiniteNumber(value.trimOffset) && value.trimOffset >= -1000 && value.trimOffset <= 1000)) &&
    (value.trimMode === undefined || TRIM_PATH_MODES.has(String(value.trimMode)))
  );
}

function isShapeStyle(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isString(value.fill) &&
    isString(value.stroke) &&
    isFiniteNumber(value.strokeWidth) && value.strokeWidth >= 0 &&
    (value.strokeWidthUnit === undefined || isCssLengthUnit(value.strokeWidthUnit)) &&
    (value.strokeStyle === undefined || BORDER_LINE_STYLES.has(String(value.strokeStyle))) &&
    (value.strokeDasharray === undefined || isString(value.strokeDasharray)) &&
    (value.strokeAlign === undefined || STROKE_ALIGN_VALUES.has(String(value.strokeAlign))) &&
    (value.borderSides === undefined || isBorderSidesConfig(value.borderSides)) &&
    (value.radius === undefined || (isFiniteNumber(value.radius) && value.radius >= 0)) &&
    (value.radiusUnit === undefined || isCssLengthUnit(value.radiusUnit)) &&
    (value.cornerRadii === undefined || isCornerRadiiConfig(value.cornerRadii)) &&
    (value.fills === undefined || (Array.isArray(value.fills) && value.fills.length <= 16 && value.fills.every(isFillPaint))) &&
    isValidTrimFields(value)
  );
}

function isVectorHandle(value: unknown): boolean {
  return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

export function isVectorAnchorPoint(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) && value.id.length > 0 &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    (value.handleIn === undefined || isVectorHandle(value.handleIn)) &&
    (value.handleOut === undefined || isVectorHandle(value.handleOut)) &&
    (value.pointType === 'corner' || value.pointType === 'smooth' || value.pointType === 'symmetric') &&
    (value.cornerRadius === undefined || (isFiniteNumber(value.cornerRadius) && value.cornerRadius >= 0 && value.cornerRadius <= 2000))
  );
}

function isVectorSubpath(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.closed === 'boolean' &&
    Array.isArray(value.points) &&
    value.points.length > 0 &&
    value.points.every(isVectorAnchorPoint)
  );
}

function isPathStyle(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isString(value.fill) &&
    isString(value.stroke) &&
    isFiniteNumber(value.strokeWidth) && value.strokeWidth >= 0 &&
    (value.strokeLinecap === undefined || ['butt', 'round', 'square'].includes(String(value.strokeLinecap))) &&
    (value.strokeLinejoin === undefined || ['miter', 'round', 'bevel'].includes(String(value.strokeLinejoin))) &&
    (value.strokeDasharray === undefined || isString(value.strokeDasharray)) &&
    (value.strokeAlign === undefined || STROKE_ALIGN_VALUES.has(String(value.strokeAlign))) &&
    (value.fillRule === undefined || value.fillRule === 'nonzero' || value.fillRule === 'evenodd') &&
    (value.arrowStart === undefined || typeof value.arrowStart === 'boolean') &&
    (value.arrowEnd === undefined || typeof value.arrowEnd === 'boolean') &&
    (value.fills === undefined || (Array.isArray(value.fills) && value.fills.length <= 16 && value.fills.every(isFillPaint))) &&
    isValidTrimFields(value)
  );
}

export function isDesignNode(value: unknown): value is DesignNode {
  if (!isRecord(value) || !isCommonNode(value)) return false;

  if (value.type === 'group') return true;

  if (value.type === 'frame') {
    return (
      isShapeStyle(value.style) &&
      (value.clipContent === undefined || typeof value.clipContent === 'boolean') &&
      (value.isSection === undefined || typeof value.isSection === 'boolean')
    );
  }

  if (value.type === 'rect' || value.type === 'ellipse') {
    return (
      isShapeStyle(value.style) &&
      (value.isContainer === undefined || typeof value.isContainer === 'boolean') &&
      (value.clipContent === undefined || typeof value.clipContent === 'boolean')
    );
  }

  if (value.type === 'path') {
    const validShapeMeta =
      value.shapeMeta === undefined ||
      (isRecord(value.shapeMeta) &&
        (value.shapeMeta.kind === 'triangle' ||
          (value.shapeMeta.kind === 'polygon' &&
            isFiniteNumber(value.shapeMeta.sides) &&
            value.shapeMeta.sides >= 3 &&
            value.shapeMeta.sides <= 32) ||
          (value.shapeMeta.kind === 'star' &&
            isFiniteNumber(value.shapeMeta.spikes) &&
            value.shapeMeta.spikes >= 3 &&
            value.shapeMeta.spikes <= 32 &&
            isFiniteNumber(value.shapeMeta.innerRatio) &&
            value.shapeMeta.innerRatio >= 0.1 &&
            value.shapeMeta.innerRatio <= 0.95)));
    return (
      Array.isArray(value.points) &&
      value.points.length > 0 &&
      value.points.every(isVectorAnchorPoint) &&
      typeof value.closed === 'boolean' &&
      isPathStyle(value.style) &&
      (value.pathKind === undefined ||
        ['pen', 'curvature', 'pencil', 'line', 'arrow', 'triangle', 'polygon', 'star', 'boolean', 'outline'].includes(String(value.pathKind))) &&
      (value.subpaths === undefined || (Array.isArray(value.subpaths) && value.subpaths.every(isVectorSubpath))) &&
      (value.isContainer === undefined || typeof value.isContainer === 'boolean') &&
      (value.clipContent === undefined || typeof value.clipContent === 'boolean') &&
      validShapeMeta
    );
  }

  if (value.type === 'text') {
    if (!isString(value.text) || !isRecord(value.style)) return false;
    const style = value.style;
    return (
      isString(style.fill) &&
      isFiniteNumber(style.fontSize) && style.fontSize > 0 &&
      (style.fontSizeUnit === undefined || FONT_SIZE_UNITS.has(String(style.fontSizeUnit))) &&
      isString(style.fontFamily) &&
      isFiniteNumber(style.fontWeight) &&
      isFiniteNumber(style.letterSpacing) &&
      (style.letterSpacingUnit === undefined || LETTER_SPACING_UNITS.has(String(style.letterSpacingUnit))) &&
      isFiniteNumber(style.lineHeight) && style.lineHeight > 0 &&
      (style.lineHeightUnit === undefined || LINE_HEIGHT_UNITS.has(String(style.lineHeightUnit))) &&
      (style.textAlign === undefined || TEXT_ALIGN_VALUES.has(String(style.textAlign))) &&
      (style.verticalAlign === undefined || TEXT_VERTICAL_ALIGN_VALUES.has(String(style.verticalAlign))) &&
      (style.textWrap === undefined || TEXT_WRAP_VALUES.has(String(style.textWrap))) &&
      (style.textTransform === undefined || TEXT_TRANSFORM_VALUES.has(String(style.textTransform))) &&
      (style.textDecoration === undefined || TEXT_DECORATION_VALUES.has(String(style.textDecoration)))
    );
  }

  if (value.type === 'image') {
    if (
      !isString(value.assetId) || !value.assetId.trim() ||
      (value.alt !== undefined && !isString(value.alt)) ||
      (value.naturalWidth !== undefined && (!isFiniteNumber(value.naturalWidth) || value.naturalWidth <= 0)) ||
      (value.naturalHeight !== undefined && (!isFiniteNumber(value.naturalHeight) || value.naturalHeight <= 0)) ||
      !isRecord(value.style)
    ) {
      return false;
    }
    const style = value.style;
    return (
      IMAGE_FIT_VALUES.has(String(style.fit)) &&
      (style.objectPositionX === undefined || (isFiniteNumber(style.objectPositionX) && style.objectPositionX >= 0 && style.objectPositionX <= 100)) &&
      (style.objectPositionY === undefined || (isFiniteNumber(style.objectPositionY) && style.objectPositionY >= 0 && style.objectPositionY <= 100)) &&
      (style.radius === undefined || (isFiniteNumber(style.radius) && style.radius >= 0)) &&
      (style.radiusUnit === undefined || isCssLengthUnit(style.radiusUnit)) &&
      (style.cornerRadii === undefined || isCornerRadiiConfig(style.cornerRadii)) &&
      (style.stroke === undefined || isString(style.stroke)) &&
      (style.strokeWidth === undefined || (isFiniteNumber(style.strokeWidth) && style.strokeWidth >= 0)) &&
      (style.strokeWidthUnit === undefined || isCssLengthUnit(style.strokeWidthUnit)) &&
      (style.strokeStyle === undefined || BORDER_LINE_STYLES.has(String(style.strokeStyle))) &&
      (style.borderSides === undefined || isBorderSidesConfig(style.borderSides))
    );
  }
  if (value.type === 'component-instance') {
    if (!isString(value.componentId) || !value.componentId || !isRecord(value.overrides) ||
        !isFiniteNumber(value.width) || value.width <= 0 ||
        !isFiniteNumber(value.height) || value.height <= 0) return false;
    const validOverrides = Object.values(value.overrides).every((override) =>
      isRecord(override) &&
      (override.fill === undefined || isString(override.fill)) &&
      (override.stroke === undefined || isString(override.stroke)) &&
      (override.text === undefined || isString(override.text)) &&
      (override.visible === undefined || typeof override.visible === 'boolean'),
    );
    if (!validOverrides) return false;
    if (value.variantSelection !== undefined) {
      if (!isRecord(value.variantSelection)) return false;
      const validSelection = Object.entries(value.variantSelection).every(([axisId, optionId]) =>
        isString(axisId) && axisId.length > 0 && isString(optionId) && optionId.length > 0,
      );
      if (!validSelection) return false;
    }
    if (value.characterPhysicsKeyBindings !== undefined && !isValidCharacterPhysicsKeyBindingsOverride(value.characterPhysicsKeyBindings)) return false;
    if (value.slotAssignments !== undefined) {
      if (!isRecord(value.slotAssignments)) return false;
      const validSlots = Object.entries(value.slotAssignments).every(([slotId, assignment]) =>
        isString(slotId) && slotId.length > 0 &&
        isRecord(assignment) &&
        (assignment.text === undefined || isString(assignment.text)) &&
        (assignment.fill === undefined || isString(assignment.fill)) &&
        (assignment.visible === undefined || typeof assignment.visible === 'boolean'),
      );
      if (!validSlots) return false;
    }
    return true;
  }

  return false;
}
export function isValidatedDesignNode(value: unknown): value is DesignNode {
  if (value !== null && typeof value === 'object' && deeplyFrozenObjects.has(value as object) && validatedFrozenNodes.has(value as object)) {
    return true;
  }
  if (!isDesignNode(value)) return false;
  if (value !== null && typeof value === 'object' && deeplyFrozenObjects.has(value as object)) {
    validatedFrozenNodes.add(value as object);
  }
  return true;
}

function isValidLayerHierarchy(nodes: readonly DesignNode[]): boolean {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    let parentId = node.parentId ?? undefined;
    let depth = 1;
    const visited = new Set<string>([node.id]);
    while (parentId) {
      if (visited.has(parentId) || !nodeById.has(parentId)) return false;
      depth += 1;
      if (depth > MAX_AST_DEPTH) return false;
      visited.add(parentId);
      parentId = nodeById.get(parentId)?.parentId ?? undefined;
    }
    if (node.clipMaskBaseId !== undefined) {
      if (node.clipMaskBaseId === node.id || !nodeById.has(node.clipMaskBaseId)) return false;
    }
  }
  return true;
}

export function isDocument(value: unknown): value is FolioDocument {
  if (value !== null && typeof value === 'object' && deeplyFrozenObjects.has(value as object) && validatedFrozenDocuments.has(value as object)) {
    return true;
  }
  if (!isRecord(value)) return false;
  if (
    !isString(value.id) || value.id.length === 0 ||
    !isString(value.name) ||
    !isFiniteNumber(value.width) || value.width <= 0 ||
    !isFiniteNumber(value.height) || value.height <= 0 ||
    (value.heightMode !== undefined && !DOCUMENT_HEIGHT_MODES.has(String(value.heightMode))) ||
    (value.minHeight !== undefined && (!isFiniteNumber(value.minHeight) || value.minHeight <= 0)) ||
    !isString(value.background) ||
    !Array.isArray(value.nodes)
  ) return false;

  for (let i = 0; i < value.nodes.length; i += 1) {
    if (!isValidatedDesignNode(value.nodes[i])) return false;
  }

  const nodes = value.nodes as DesignNode[];
  const ids = new Set<string>();
  for (let i = 0; i < nodes.length; i += 1) {
    const id = nodes[i].id;
    if (ids.has(id)) return false;
    ids.add(id);
  }
  if (!isValidLayerHierarchy(nodes)) return false;
  if (value.rigs !== undefined && (!isRigList(value.rigs) || !validateDocumentPathSkinBindings(value.rigs, nodes))) return false;
  if (deeplyFrozenObjects.has(value as object)) {
    validatedFrozenDocuments.add(value as object);
  }
  return true;
}
