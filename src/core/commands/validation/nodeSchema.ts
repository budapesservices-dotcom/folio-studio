import type {
  ComponentDefinition,
  DesignNode,
  FolioApplication,
  FolioDocument,
  FolioPage,
} from '../../document/types';
import {
  isCssLengthUnit,
  isSafeHtmlClassName,
  isSafeHtmlId,
} from '../../document/cssUnits';
import { isBlendMode, isFillPaint, isVisualEffect } from '../../document/styling';
import {
  SEMANTIC_HTML_TAGS,
  isAnimationClip,
  isAnimationStateMachineList,
  isBorderSidesConfig,
  isComponentSlotsList,
  isComponentVariantsList,
  isCornerRadiiConfig,
  isNodeCssFilters,
  isNodeLayoutChildConfig,
  isNodeLayoutConfig,
  isNodeStateOverrides,
  isNodeSurface3D,
  isNodeTokenBindings,
  isNodeTransitionConfig,
  isResponsiveOverrides,
  isRigList,
} from '../../document/validation';
import { STATE_MACHINE_LIMITS } from '../../document/stateMachineModel';
import { isValidPhysicsColliderTerrain } from '../../document/validation/primitives';
import { isNodeVisualTransformFieldsValid, isReferenceOrigin } from '../../transform';
import {
  hasOnlyKeys,
  isFiniteNumber,
  isIsoTimestamp,
  isNonEmptyString,
  isRecord,
} from './runtime';

const COMMON_NODE_KEYS = [
  'id', 'name', 'type', 'x', 'y', 'width', 'height', 'rotation',
  'opacity', 'blendMode', 'effects', 'cssFilters', 'visible', 'locked', 'aspectRatioLocked', 'excludeFromAutoHeight', 'transformOrigin', 'scaleX', 'scaleY', 'visualOffset', 'customPivot', 'layerColor', 'parentId', 'onCanvas', 'physicsCollider', 'physicsColliderOneWay', 'physicsColliderMoving', 'physicsColliderSlope', 'physicsColliderTerrain', 'physicsColliderMaterial', 'physicsColliderTerrainMode', 'clipMaskBaseId',
  'clipMaskMode', 'drawMode',
  'semanticTag', 'ariaLabel', 'href', 'linkTarget', 'htmlId', 'className',
  'cursor', 'pointerEvents', 'userSelect', 'transition', 'stateOverrides', 'surface3d',
  'layout', 'layoutChild', 'responsive', 'tokenBindings',
] as const;

const TEXT_ALIGN_VALUES = new Set(['left', 'center', 'right', 'justify']);
const TEXT_VERTICAL_ALIGN_VALUES = new Set(['top', 'middle', 'bottom']);
const STROKE_ALIGN_VALUES = new Set(['inside', 'center', 'outside']);
const BORDER_LINE_STYLES = new Set(['solid', 'dashed', 'dotted']);
const CLIP_MASK_MODE_VALUES = new Set(['inside', 'outside']);
const DRAW_MODE_VALUES = new Set(['normal', 'inside', 'outside']);
const TEXT_WRAP_VALUES = new Set(['wrap', 'nowrap']);
const TEXT_TRANSFORM_VALUES = new Set(['none', 'uppercase', 'lowercase', 'capitalize']);
const TEXT_DECORATION_VALUES = new Set(['none', 'underline', 'line-through']);
const IMAGE_FIT_VALUES = new Set(['cover', 'contain', 'fill']);
const CURSOR_TYPES = new Set(['default', 'pointer', 'grab', 'text', 'not-allowed']);
const AUTO_NONE_VALUES = new Set(['auto', 'none']);
const LINK_TARGET_VALUES = new Set(['_self', '_blank']);
const FONT_SIZE_UNITS = new Set(['px', 'rem', 'em']);
const LETTER_SPACING_UNITS = new Set(['px', 'em']);
const LINE_HEIGHT_UNITS = new Set(['', 'px', '%']);
const TRIM_PATH_MODE_VALUES = new Set(['simultaneous', 'sequential']);
const SHAPE_STYLE_KEYS = [
  'fill', 'fills', 'stroke', 'strokeWidth', 'strokeWidthUnit', 'strokeStyle',
  'strokeDasharray', 'strokeAlign', 'borderSides', 'radius', 'radiusUnit', 'cornerRadii',
  'trimStart', 'trimEnd', 'trimOffset', 'trimMode',
] as const;

function isValidCommandTrimFields(style: Record<string, unknown>): boolean {
  return (
    (style.trimStart === undefined || (isFiniteNumber(style.trimStart) && style.trimStart >= 0 && style.trimStart <= 100)) &&
    (style.trimEnd === undefined || (isFiniteNumber(style.trimEnd) && style.trimEnd >= 0 && style.trimEnd <= 100)) &&
    (style.trimOffset === undefined || (isFiniteNumber(style.trimOffset) && style.trimOffset >= -1000 && style.trimOffset <= 1000)) &&
    (style.trimMode === undefined || TRIM_PATH_MODE_VALUES.has(String(style.trimMode)))
  );
}

function isValidFillsList(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 16 && value.every(isFillPaint);
}

function isValidEffectsList(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 16 && value.every(isVisualEffect);
}

export function isDesignNodeData(value: unknown): value is DesignNode {
  if (!isRecord(value)) return false;
  if (
    !isNonEmptyString(value.id) ||
    typeof value.name !== 'string' || value.name.length > 512 ||
    !isFiniteNumber(value.x) ||
    !isFiniteNumber(value.y) ||
    !isFiniteNumber(value.width) || value.width < 0 ||
    !isFiniteNumber(value.height) || value.height < 0 ||
    !isFiniteNumber(value.rotation) ||
    !isFiniteNumber(value.opacity) || value.opacity < 0 || value.opacity > 1 ||
    (value.blendMode !== undefined && !isBlendMode(value.blendMode)) ||
    (value.effects !== undefined && !isValidEffectsList(value.effects)) ||
    (value.cssFilters !== undefined && !isNodeCssFilters(value.cssFilters)) ||
    typeof value.visible !== 'boolean' ||
    typeof value.locked !== 'boolean' ||
    (value.aspectRatioLocked !== undefined && typeof value.aspectRatioLocked !== 'boolean') ||
    (value.excludeFromAutoHeight !== undefined && typeof value.excludeFromAutoHeight !== 'boolean') ||
    (value.transformOrigin !== undefined && !isReferenceOrigin(value.transformOrigin)) ||
    !isNodeVisualTransformFieldsValid(value) ||
    (value.layerColor !== undefined && (typeof value.layerColor !== 'string' || value.layerColor.length > 128)) ||
    (value.onCanvas !== undefined && typeof value.onCanvas !== 'boolean') || (value.physicsCollider !== undefined && typeof value.physicsCollider !== 'boolean') || (value.physicsColliderOneWay !== undefined && typeof value.physicsColliderOneWay !== 'boolean') || (value.physicsColliderMoving !== undefined && typeof value.physicsColliderMoving !== 'boolean') || (value.physicsColliderSlope !== undefined && value.physicsColliderSlope !== 'rising-right' && value.physicsColliderSlope !== 'rising-left') || (value.physicsColliderOneWay === true && value.physicsCollider !== true) || (value.physicsColliderMoving === true && value.physicsCollider !== true) || (value.physicsColliderSlope !== undefined && value.physicsCollider !== true) || (value.physicsColliderTerrain !== undefined && !isValidPhysicsColliderTerrain(value.physicsColliderTerrain)) || (value.physicsColliderTerrain !== undefined && (value.physicsCollider !== true || value.physicsColliderSlope !== undefined)) || (value.physicsColliderMaterial !== undefined && !['default', 'ice', 'mud', 'rubber'].includes(String(value.physicsColliderMaterial))) || (value.physicsColliderMaterial !== undefined && value.physicsCollider !== true) || (value.physicsColliderTerrainMode !== undefined && value.physicsColliderTerrainMode !== 'linear' && value.physicsColliderTerrainMode !== 'smooth') || (value.physicsColliderTerrainMode !== undefined && (value.physicsColliderTerrain === undefined || value.physicsCollider !== true || value.physicsColliderSlope !== undefined)) ||
    (value.parentId !== undefined && value.parentId !== null && !isNonEmptyString(value.parentId)) ||
    (value.clipMaskBaseId !== undefined && !isNonEmptyString(value.clipMaskBaseId)) ||
    (value.clipMaskMode !== undefined && !CLIP_MASK_MODE_VALUES.has(String(value.clipMaskMode))) ||
    (value.drawMode !== undefined && !DRAW_MODE_VALUES.has(String(value.drawMode))) ||
    (value.semanticTag !== undefined && !SEMANTIC_HTML_TAGS.has(String(value.semanticTag))) ||
    (value.ariaLabel !== undefined && (typeof value.ariaLabel !== 'string' || value.ariaLabel.length > 512)) ||
    (value.href !== undefined && (typeof value.href !== 'string' || value.href.length > 2048)) ||
    (value.linkTarget !== undefined && !LINK_TARGET_VALUES.has(String(value.linkTarget))) ||
    (value.htmlId !== undefined && (typeof value.htmlId !== 'string' || !isSafeHtmlId(value.htmlId))) ||
    (value.className !== undefined && (typeof value.className !== 'string' || !isSafeHtmlClassName(value.className))) ||
    (value.cursor !== undefined && !CURSOR_TYPES.has(String(value.cursor))) ||
    (value.pointerEvents !== undefined && !AUTO_NONE_VALUES.has(String(value.pointerEvents))) ||
    (value.userSelect !== undefined && !AUTO_NONE_VALUES.has(String(value.userSelect))) ||
    (value.transition !== undefined && !isNodeTransitionConfig(value.transition)) ||
    (value.stateOverrides !== undefined && !isNodeStateOverrides(value.stateOverrides)) ||
    (value.surface3d !== undefined && !isNodeSurface3D(value.surface3d)) ||
    (value.layout !== undefined && !isNodeLayoutConfig(value.layout)) ||
    (value.layoutChild !== undefined && !isNodeLayoutChildConfig(value.layoutChild)) ||
    (value.responsive !== undefined && !isResponsiveOverrides(value.responsive)) ||
    (value.tokenBindings !== undefined && !isNodeTokenBindings(value.tokenBindings))
  ) {
    return false;
  }

  if (value.type === 'group') {
    return hasOnlyKeys(value, COMMON_NODE_KEYS);
  }

  if (value.type === 'frame') {
    if (!hasOnlyKeys(value, [...COMMON_NODE_KEYS, 'style', 'clipContent', 'isSection']) || !isRecord(value.style)) {
      return false;
    }
    const style = value.style;
    if (!hasOnlyKeys(style, SHAPE_STYLE_KEYS)) return false;
    return (
      typeof style.fill === 'string' && style.fill.length <= 128 &&
      (style.fills === undefined || isValidFillsList(style.fills)) &&
      typeof style.stroke === 'string' && style.stroke.length <= 128 &&
      isFiniteNumber(style.strokeWidth) && style.strokeWidth >= 0 &&
      (style.strokeWidthUnit === undefined || isCssLengthUnit(style.strokeWidthUnit)) &&
      (style.strokeStyle === undefined || BORDER_LINE_STYLES.has(String(style.strokeStyle))) &&
      (style.strokeDasharray === undefined || (typeof style.strokeDasharray === 'string' && style.strokeDasharray.length <= 128)) &&
      (style.strokeAlign === undefined || STROKE_ALIGN_VALUES.has(String(style.strokeAlign))) &&
      (style.borderSides === undefined || isBorderSidesConfig(style.borderSides)) &&
      (style.radius === undefined || (isFiniteNumber(style.radius) && style.radius >= 0)) &&
      (style.radiusUnit === undefined || isCssLengthUnit(style.radiusUnit)) &&
      (style.cornerRadii === undefined || isCornerRadiiConfig(style.cornerRadii)) &&
      isValidCommandTrimFields(style) &&
      (value.clipContent === undefined || typeof value.clipContent === 'boolean') &&
      (value.isSection === undefined || typeof value.isSection === 'boolean')
    );
  }

  if (value.type === 'rect' || value.type === 'ellipse') {
    if (!hasOnlyKeys(value, [...COMMON_NODE_KEYS, 'style', 'isContainer', 'clipContent']) || !isRecord(value.style)) return false;
    const style = value.style;
    if (!hasOnlyKeys(style, SHAPE_STYLE_KEYS)) return false;
    return (
      typeof style.fill === 'string' && style.fill.length <= 128 &&
      (style.fills === undefined || isValidFillsList(style.fills)) &&
      typeof style.stroke === 'string' && style.stroke.length <= 128 &&
      isFiniteNumber(style.strokeWidth) && style.strokeWidth >= 0 &&
      (style.strokeWidthUnit === undefined || isCssLengthUnit(style.strokeWidthUnit)) &&
      (style.strokeStyle === undefined || BORDER_LINE_STYLES.has(String(style.strokeStyle))) &&
      (style.strokeDasharray === undefined || (typeof style.strokeDasharray === 'string' && style.strokeDasharray.length <= 128)) &&
      (style.strokeAlign === undefined || STROKE_ALIGN_VALUES.has(String(style.strokeAlign))) &&
      (style.borderSides === undefined || isBorderSidesConfig(style.borderSides)) &&
      (style.radius === undefined || (isFiniteNumber(style.radius) && style.radius >= 0)) &&
      (style.radiusUnit === undefined || isCssLengthUnit(style.radiusUnit)) &&
      (style.cornerRadii === undefined || isCornerRadiiConfig(style.cornerRadii)) &&
      isValidCommandTrimFields(style) &&
      (value.isContainer === undefined || typeof value.isContainer === 'boolean') &&
      (value.clipContent === undefined || typeof value.clipContent === 'boolean')
    );
  }

  if (value.type === 'path') {
    if (!hasOnlyKeys(value, [...COMMON_NODE_KEYS, 'points', 'closed', 'style', 'pathKind', 'subpaths', 'shapeMeta', 'isContainer', 'clipContent'])) return false;
    if (!isRecord(value.style) || !Array.isArray(value.points) || value.points.length === 0 || value.points.length > 500) {
      return false;
    }
    if (typeof value.closed !== 'boolean') return false;
    const isHandle = (h: unknown): boolean =>
      isRecord(h) && hasOnlyKeys(h, ['x', 'y']) && isFiniteNumber(h.x) && isFiniteNumber(h.y);
    const isAnchor = (pt: unknown): boolean =>
      isRecord(pt) &&
      hasOnlyKeys(pt, ['id', 'x', 'y', 'handleIn', 'handleOut', 'pointType', 'cornerRadius']) &&
      isNonEmptyString(pt.id) &&
      isFiniteNumber(pt.x) &&
      isFiniteNumber(pt.y) &&
      (pt.handleIn === undefined || isHandle(pt.handleIn)) &&
      (pt.handleOut === undefined || isHandle(pt.handleOut)) &&
      (pt.pointType === 'corner' || pt.pointType === 'smooth' || pt.pointType === 'symmetric') &&
      (pt.cornerRadius === undefined || (isFiniteNumber(pt.cornerRadius) && pt.cornerRadius >= 0));

    if (!value.points.every(isAnchor)) return false;
    if (value.subpaths !== undefined) {
      if (!Array.isArray(value.subpaths) || value.subpaths.length > 64) return false;
      const validSubpaths = value.subpaths.every((sp) =>
        isRecord(sp) &&
        hasOnlyKeys(sp, ['points', 'closed']) &&
        typeof sp.closed === 'boolean' &&
        Array.isArray(sp.points) && sp.points.length > 0 && sp.points.length <= 500 &&
        sp.points.every(isAnchor),
      );
      if (!validSubpaths) return false;
    }
    if (value.pathKind !== undefined &&
      !['pen', 'curvature', 'pencil', 'line', 'arrow', 'triangle', 'polygon', 'star', 'boolean', 'outline'].includes(String(value.pathKind))) {
      return false;
    }
    if (value.shapeMeta !== undefined) {
      if (!isRecord(value.shapeMeta)) return false;
      if (value.shapeMeta.kind === 'triangle') {
        if (!hasOnlyKeys(value.shapeMeta, ['kind'])) {
          return false;
        }
      } else if (value.shapeMeta.kind === 'polygon') {
        if (
          !hasOnlyKeys(value.shapeMeta, ['kind', 'sides']) ||
          !isFiniteNumber(value.shapeMeta.sides) ||
          !Number.isInteger(value.shapeMeta.sides) ||
          value.shapeMeta.sides < 3 ||
          value.shapeMeta.sides > 32
        ) {
          return false;
        }
      } else if (value.shapeMeta.kind === 'star') {
        if (
          !hasOnlyKeys(value.shapeMeta, ['kind', 'spikes', 'innerRatio']) ||
          !isFiniteNumber(value.shapeMeta.spikes) ||
          !Number.isInteger(value.shapeMeta.spikes) ||
          value.shapeMeta.spikes < 3 ||
          value.shapeMeta.spikes > 32 ||
          !isFiniteNumber(value.shapeMeta.innerRatio) ||
          value.shapeMeta.innerRatio < 0.1 ||
          value.shapeMeta.innerRatio > 0.95
        ) {
          return false;
        }
      } else {
        return false;
      }
    }
    const style = value.style;
    if (!hasOnlyKeys(style, [
      'fill', 'fills', 'stroke', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin',
      'strokeDasharray', 'strokeAlign', 'fillRule', 'arrowStart', 'arrowEnd',
      'trimStart', 'trimEnd', 'trimOffset', 'trimMode',
    ])) return false;
    return (
      typeof style.fill === 'string' && style.fill.length <= 128 &&
      (style.fills === undefined || isValidFillsList(style.fills)) &&
      typeof style.stroke === 'string' && style.stroke.length <= 128 &&
      isFiniteNumber(style.strokeWidth) && style.strokeWidth >= 0 &&
      (style.strokeLinecap === undefined || ['butt', 'round', 'square'].includes(String(style.strokeLinecap))) &&
      (style.strokeLinejoin === undefined || ['miter', 'round', 'bevel'].includes(String(style.strokeLinejoin))) &&
      (style.strokeDasharray === undefined || (typeof style.strokeDasharray === 'string' && style.strokeDasharray.length <= 128)) &&
      (style.strokeAlign === undefined || STROKE_ALIGN_VALUES.has(String(style.strokeAlign))) &&
      (style.fillRule === undefined || style.fillRule === 'nonzero' || style.fillRule === 'evenodd') &&
      (style.arrowStart === undefined || typeof style.arrowStart === 'boolean') &&
      (style.arrowEnd === undefined || typeof style.arrowEnd === 'boolean') &&
      isValidCommandTrimFields(style) &&
      (value.isContainer === undefined || typeof value.isContainer === 'boolean') &&
      (value.clipContent === undefined || typeof value.clipContent === 'boolean')
    );
  }

  if (value.type === 'text') {
    if (!hasOnlyKeys(value, [...COMMON_NODE_KEYS, 'text', 'style']) || !isRecord(value.style)) return false;
    if (typeof value.text !== 'string' || value.text.length > 10000) return false;
    const style = value.style;
    if (!hasOnlyKeys(style, [
      'fill', 'fontSize', 'fontSizeUnit', 'fontFamily', 'fontWeight', 'letterSpacing', 'letterSpacingUnit', 'lineHeight', 'lineHeightUnit',
      'textAlign', 'verticalAlign', 'textWrap', 'textTransform', 'textDecoration',
    ])) return false;
    return (
      typeof style.fill === 'string' && style.fill.length <= 128 &&
      isFiniteNumber(style.fontSize) && style.fontSize > 0 &&
      (style.fontSizeUnit === undefined || FONT_SIZE_UNITS.has(String(style.fontSizeUnit))) &&
      typeof style.fontFamily === 'string' && style.fontFamily.length <= 256 &&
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
    if (!hasOnlyKeys(value, [...COMMON_NODE_KEYS, 'assetId', 'alt', 'naturalWidth', 'naturalHeight', 'style']) || !isRecord(value.style)) {
      return false;
    }
    if (!isNonEmptyString(value.assetId, 256)) return false;
    if (value.alt !== undefined && (typeof value.alt !== 'string' || value.alt.length > 512)) return false;
    if (value.naturalWidth !== undefined && (!isFiniteNumber(value.naturalWidth) || value.naturalWidth <= 0)) return false;
    if (value.naturalHeight !== undefined && (!isFiniteNumber(value.naturalHeight) || value.naturalHeight <= 0)) return false;
    const style = value.style;
    if (!hasOnlyKeys(style, ['fit', 'objectPositionX', 'objectPositionY', 'radius', 'radiusUnit', 'cornerRadii', 'stroke', 'strokeWidth', 'strokeWidthUnit', 'strokeStyle', 'borderSides'])) return false;
    return (
      IMAGE_FIT_VALUES.has(String(style.fit)) &&
      (style.objectPositionX === undefined || (isFiniteNumber(style.objectPositionX) && style.objectPositionX >= 0 && style.objectPositionX <= 100)) &&
      (style.objectPositionY === undefined || (isFiniteNumber(style.objectPositionY) && style.objectPositionY >= 0 && style.objectPositionY <= 100)) &&
      (style.radius === undefined || (isFiniteNumber(style.radius) && style.radius >= 0)) &&
      (style.radiusUnit === undefined || isCssLengthUnit(style.radiusUnit)) &&
      (style.cornerRadii === undefined || isCornerRadiiConfig(style.cornerRadii)) &&
      (style.stroke === undefined || (typeof style.stroke === 'string' && style.stroke.length <= 128)) &&
      (style.strokeWidth === undefined || (isFiniteNumber(style.strokeWidth) && style.strokeWidth >= 0)) &&
      (style.strokeWidthUnit === undefined || isCssLengthUnit(style.strokeWidthUnit)) &&
      (style.strokeStyle === undefined || BORDER_LINE_STYLES.has(String(style.strokeStyle))) &&
      (style.borderSides === undefined || isBorderSidesConfig(style.borderSides))
    );
  }

  if (value.type === 'component-instance') {
    if (!hasOnlyKeys(value, [...COMMON_NODE_KEYS, 'componentId', 'overrides', 'variantSelection', 'slotAssignments'])) return false;
    if (!isNonEmptyString(value.componentId) || !isRecord(value.overrides)) return false;
    if (value.width <= 0 || value.height <= 0) return false;
    const validOverrides = Object.entries(value.overrides).every(([childId, override]) =>
      isNonEmptyString(childId) &&
      isRecord(override) &&
      hasOnlyKeys(override, ['fill', 'stroke', 'text', 'visible']) &&
      (override.fill === undefined || (typeof override.fill === 'string' && override.fill.length <= 128)) &&
      (override.stroke === undefined || (typeof override.stroke === 'string' && override.stroke.length <= 128)) &&
      (override.text === undefined || (typeof override.text === 'string' && override.text.length <= 10000)) &&
      (override.visible === undefined || typeof override.visible === 'boolean'),
    );
    if (!validOverrides) return false;
    if (value.variantSelection !== undefined) {
      if (!isRecord(value.variantSelection)) return false;
      const validSelection = Object.entries(value.variantSelection).every(([axisId, optionId]) =>
        isNonEmptyString(axisId) && isNonEmptyString(optionId),
      );
      if (!validSelection) return false;
    }
    if (value.slotAssignments !== undefined) {
      if (!isRecord(value.slotAssignments)) return false;
      const validSlots = Object.entries(value.slotAssignments).every(([slotId, assignment]) =>
        isNonEmptyString(slotId) &&
        isRecord(assignment) &&
        hasOnlyKeys(assignment, ['text', 'fill', 'visible']) &&
        (assignment.text === undefined || (typeof assignment.text === 'string' && assignment.text.length <= 10000)) &&
        (assignment.fill === undefined || (typeof assignment.fill === 'string' && assignment.fill.length <= 128)) &&
        (assignment.visible === undefined || typeof assignment.visible === 'boolean'),
      );
      if (!validSlots) return false;
    }
    return true;
  }

  return false;
}

export function isFolioDocumentData(value: unknown): value is FolioDocument {
  if (!isRecord(value) || !hasOnlyKeys(value, ['id', 'name', 'width', 'height', 'heightMode', 'minHeight', 'background', 'nodes', 'rigs'])) {
    return false;
  }
  if (
    !isNonEmptyString(value.id) ||
    typeof value.name !== 'string' || value.name.length > 512 ||
    !isFiniteNumber(value.width) || value.width <= 0 ||
    !isFiniteNumber(value.height) || value.height <= 0 ||
    (value.heightMode !== undefined && value.heightMode !== 'fixed' && value.heightMode !== 'auto') ||
    (value.minHeight !== undefined && (!isFiniteNumber(value.minHeight) || value.minHeight <= 0)) ||
    typeof value.background !== 'string' || value.background.length > 128 ||
    !Array.isArray(value.nodes)
  ) {
    return false;
  }
  if (value.rigs !== undefined && !isRigList(value.rigs)) {
    return false;
  }
  const seenIds = new Set<string>();
  for (const node of value.nodes) {
    if (!isDesignNodeData(node) || seenIds.has(node.id)) return false;
    seenIds.add(node.id);
  }
  return true;
}

export function isFolioApplicationData(value: unknown): value is FolioApplication {
  if (!isRecord(value) || !hasOnlyKeys(value, ['id', 'name', 'slug', 'basePath'])) return false;
  return (
    isNonEmptyString(value.id, 128) &&
    isNonEmptyString(value.name, 160) &&
    typeof value.slug === 'string' &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.slug) &&
    typeof value.basePath === 'string' &&
    value.basePath.startsWith('/') &&
    value.basePath.length <= 256 &&
    !/[\u0000-\u001F\u007F\u2028\u2029]/.test(value.basePath)
  );
}

export function isFolioPageData(value: unknown): value is FolioPage {
  if (!isRecord(value) || !hasOnlyKeys(value, ['id', 'name', 'route', 'applicationId', 'document'])) return false;
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.name, 512) &&
    isNonEmptyString(value.route, 512) &&
    (value.applicationId === undefined || isNonEmptyString(value.applicationId, 128)) &&
    isFolioDocumentData(value.document)
  );
}

export function isComponentDefinitionData(value: unknown): value is ComponentDefinition {
  if (!isRecord(value) || !hasOnlyKeys(value, ['id', 'name', 'document', 'createdAt', 'updatedAt', 'variants', 'slots', 'nodeLogicEnabled', 'animations', 'stateMachines', 'scope', 'applicationId'])) {
    return false;
  }
  if (
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.name, 512) ||
    !isFolioDocumentData(value.document) ||
    !isIsoTimestamp(value.createdAt) ||
    !isIsoTimestamp(value.updatedAt)
  ) {
    return false;
  }
  const masterNodesById = new Map(value.document.nodes.map((node) => [node.id, node]));
  if (value.variants !== undefined && !isComponentVariantsList(value.variants, masterNodesById)) return false;
  if (value.slots !== undefined && !isComponentSlotsList(value.slots, masterNodesById)) return false;
  if (value.nodeLogicEnabled !== undefined && typeof value.nodeLogicEnabled !== 'boolean') return false;
  if (value.animations !== undefined && (!Array.isArray(value.animations) || value.animations.length > 100 || !value.animations.every(isAnimationClip))) return false;
  if (value.stateMachines !== undefined && !isAnimationStateMachineList(value.stateMachines, STATE_MACHINE_LIMITS.MAX_MACHINES_PER_OWNER)) return false;
  if (value.scope !== undefined && value.scope !== 'global' && value.scope !== 'local') return false;
  if (value.applicationId !== undefined && !isNonEmptyString(value.applicationId, 128)) return false;
  if (value.scope === 'local' && !isNonEmptyString(value.applicationId, 128)) return false;
  return true;
}
