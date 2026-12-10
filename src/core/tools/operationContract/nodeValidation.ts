import { isSafeHtmlClassName, isSafeHtmlId } from '../../document/cssUnits';
import { isBlendMode, isVisualEffect } from '../../document/styling';
import type { DesignNode } from '../../document/types';
import { isNodeVisualTransformFieldsValid, isReferenceOrigin } from '../../transform';
import {
  isNodeCssFilters,
  isNodeLayoutChildConfig,
  isNodeLayoutConfig,
  isNodeStateOverrides,
  isNodeTokenBindings,
  isNodeTransitionConfig,
  isResponsiveOverrides,
  SEMANTIC_HTML_TAGS,
} from '../../document/validation';
import {
  COMMON_NODE_KEYS,
  FRAME_NODE_KEYS,
  IMAGE_NODE_KEYS,
  INSTANCE_NODE_KEYS,
  INSTANCE_OVERRIDE_KEYS,
  PATH_NODE_KEYS,
  SHAPE_NODE_KEYS,
  SLOT_ASSIGNMENT_KEYS,
  SUBPATH_KEYS,
  TEXT_NODE_KEYS,
  VALID_AUTO_NONE,
  VALID_CLIP_MASK_MODES,
  VALID_CURSORS,
  VALID_DRAW_MODES,
  VALID_LINK_TARGETS,
  VALID_PATH_KINDS,
  fail,
  findUnexpectedKey,
  isDenseArray,
  isFiniteNumber,
  isNonEmptyString,
  isPlainRecord,
} from './primitives';
import {
  validateAnchorPoint,
  validateImageStyle,
  validatePathStyle,
  validateShapeStyle,
  validateTextStyle,
} from './styleValidation';
import {
  TOOL_OPERATION_LIMITS,
  type ToolOperationEnvelopeValidationResult,
} from './types';

function validatePathNodeSpecific(
  value: Record<string, unknown>,
  path: string,
): ToolOperationEnvelopeValidationResult | null {
  const extra = findUnexpectedKey(value, PATH_NODE_KEYS);
  if (extra) return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
  if (value.isContainer !== undefined && typeof value.isContainer !== 'boolean') {
    return fail('INVALID_NODE', `${path}.isContainer must be a boolean.`, `${path}.isContainer`);
  }
  if (value.clipContent !== undefined && typeof value.clipContent !== 'boolean') {
    return fail('INVALID_NODE', `${path}.clipContent must be a boolean.`, `${path}.clipContent`);
  }
  if (typeof value.closed !== 'boolean') {
    return fail('INVALID_NODE', `${path}.closed must be a boolean.`, `${path}.closed`);
  }
  if (
    !isDenseArray(value.points) ||
    value.points.length === 0 ||
    value.points.length > TOOL_OPERATION_LIMITS.maxPathPoints
  ) {
    return fail(
      'INVALID_GEOMETRY',
      `Path node ${String(value.id)} must contain between 1 and ${TOOL_OPERATION_LIMITS.maxPathPoints} anchor points.`,
      `${path}.points`,
    );
  }
  for (let i = 0; i < value.points.length; i += 1) {
    const ptErr = validateAnchorPoint(value.points[i], `${path}.points[${i}]`);
    if (ptErr) return ptErr;
  }
  if (value.subpaths !== undefined) {
    if (!isDenseArray(value.subpaths) || value.subpaths.length > TOOL_OPERATION_LIMITS.maxSubpaths) {
      return fail(
        'INVALID_NODE',
        `${path}.subpaths must be an array with at most ${TOOL_OPERATION_LIMITS.maxSubpaths} entries.`,
        `${path}.subpaths`,
      );
    }
    for (let s = 0; s < value.subpaths.length; s += 1) {
      const sp = value.subpaths[s];
      const spPath = `${path}.subpaths[${s}]`;
      if (!isPlainRecord(sp)) {
        return fail('INVALID_NODE', `${spPath} must be a plain subpath object.`, spPath);
      }
      const spExtra = findUnexpectedKey(sp, SUBPATH_KEYS);
      if (spExtra) {
        return fail('INVALID_NODE', `Unexpected property "${spExtra}" on ${spPath}.`, `${spPath}.${spExtra}`);
      }
      if (typeof sp.closed !== 'boolean') {
        return fail('INVALID_NODE', `${spPath}.closed must be a boolean.`, `${spPath}.closed`);
      }
      if (
        !isDenseArray(sp.points) ||
        sp.points.length === 0 ||
        sp.points.length > TOOL_OPERATION_LIMITS.maxPathPoints
      ) {
        return fail('INVALID_GEOMETRY', `${spPath}.points must contain valid anchor points.`, `${spPath}.points`);
      }
      for (let j = 0; j < sp.points.length; j += 1) {
        const ptErr = validateAnchorPoint(sp.points[j], `${spPath}.points[${j}]`);
        if (ptErr) return ptErr;
      }
    }
  }
  if (value.pathKind !== undefined && (typeof value.pathKind !== 'string' || !VALID_PATH_KINDS.has(value.pathKind))) {
    return fail('INVALID_NODE', `${path}.pathKind "${String(value.pathKind)}" is not supported.`, `${path}.pathKind`);
  }
  if (value.shapeMeta !== undefined) {
    if (!isPlainRecord(value.shapeMeta)) {
      return fail('INVALID_NODE', `${path}.shapeMeta must be a plain object.`, `${path}.shapeMeta`);
    }
    if (value.shapeMeta.kind === 'triangle') {
      const metaExtra = findUnexpectedKey(value.shapeMeta, ['kind']);
      if (metaExtra) {
        return fail(
          'INVALID_NODE',
          `Unexpected property "${metaExtra}" on ${path}.shapeMeta.`,
          `${path}.shapeMeta.${metaExtra}`,
        );
      }
    } else if (value.shapeMeta.kind === 'polygon') {
      const metaExtra = findUnexpectedKey(value.shapeMeta, ['kind', 'sides']);
      if (metaExtra) {
        return fail(
          'INVALID_NODE',
          `Unexpected property "${metaExtra}" on ${path}.shapeMeta.`,
          `${path}.shapeMeta.${metaExtra}`,
        );
      }
      if (
        !isFiniteNumber(value.shapeMeta.sides) ||
        !Number.isInteger(value.shapeMeta.sides) ||
        value.shapeMeta.sides < 3 ||
        value.shapeMeta.sides > 32
      ) {
        return fail(
          'INVALID_GEOMETRY',
          `${path}.shapeMeta.sides must be an integer between 3 and 32.`,
          `${path}.shapeMeta.sides`,
        );
      }
    } else if (value.shapeMeta.kind === 'star') {
      const metaExtra = findUnexpectedKey(value.shapeMeta, ['kind', 'spikes', 'innerRatio']);
      if (metaExtra) {
        return fail(
          'INVALID_NODE',
          `Unexpected property "${metaExtra}" on ${path}.shapeMeta.`,
          `${path}.shapeMeta.${metaExtra}`,
        );
      }
      if (
        !isFiniteNumber(value.shapeMeta.spikes) ||
        !Number.isInteger(value.shapeMeta.spikes) ||
        value.shapeMeta.spikes < 3 ||
        value.shapeMeta.spikes > 32
      ) {
        return fail(
          'INVALID_GEOMETRY',
          `${path}.shapeMeta.spikes must be an integer between 3 and 32.`,
          `${path}.shapeMeta.spikes`,
        );
      }
      if (
        !isFiniteNumber(value.shapeMeta.innerRatio) ||
        value.shapeMeta.innerRatio < 0.1 ||
        value.shapeMeta.innerRatio > 0.95
      ) {
        return fail(
          'INVALID_GEOMETRY',
          `${path}.shapeMeta.innerRatio must be between 0.1 and 0.95.`,
          `${path}.shapeMeta.innerRatio`,
        );
      }
    } else {
      return fail(
        'INVALID_NODE',
        `${path}.shapeMeta.kind must be "triangle", "polygon", or "star".`,
        `${path}.shapeMeta.kind`,
      );
    }
  }
  return validatePathStyle(value.style, `${path}.style`);
}

function validateComponentInstanceSpecific(
  value: Record<string, unknown>,
  path: string,
): ToolOperationEnvelopeValidationResult | null {
  const extra = findUnexpectedKey(value, INSTANCE_NODE_KEYS);
  if (extra) return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
  if (!isNonEmptyString(value.componentId)) {
    return fail('INVALID_NODE', `${path}.componentId must be a non-empty string.`, `${path}.componentId`);
  }
  if ((value.width as number) <= 0 || (value.height as number) <= 0) {
    return fail('INVALID_GEOMETRY', `Component instance ${String(value.id)} must have positive dimensions.`, path);
  }
  if (!isPlainRecord(value.overrides)) {
    return fail('INVALID_NODE', `${path}.overrides must be a plain object.`, `${path}.overrides`);
  }
  for (const [childId, override] of Object.entries(value.overrides)) {
    const overridePath = `${path}.overrides.${childId}`;
    if (!isNonEmptyString(childId)) {
      return fail('INVALID_NODE', `${path}.overrides keys must be non-empty strings.`, overridePath);
    }
    if (!isPlainRecord(override)) {
      return fail('INVALID_NODE', `${overridePath} must be a plain override object.`, overridePath);
    }
    const ovExtra = findUnexpectedKey(override, INSTANCE_OVERRIDE_KEYS);
    if (ovExtra) {
      return fail('INVALID_NODE', `Unexpected property "${ovExtra}" on ${overridePath}.`, `${overridePath}.${ovExtra}`);
    }
    if (
      override.fill !== undefined &&
      (typeof override.fill !== 'string' || override.fill.length > TOOL_OPERATION_LIMITS.maxColorLength)
    ) {
      return fail('INVALID_NODE', `${overridePath}.fill must be a string.`, `${overridePath}.fill`);
    }
    if (
      override.stroke !== undefined &&
      (typeof override.stroke !== 'string' || override.stroke.length > TOOL_OPERATION_LIMITS.maxColorLength)
    ) {
      return fail('INVALID_NODE', `${overridePath}.stroke must be a string.`, `${overridePath}.stroke`);
    }
    if (
      override.text !== undefined &&
      (typeof override.text !== 'string' || override.text.length > TOOL_OPERATION_LIMITS.maxTextLength)
    ) {
      return fail('INVALID_NODE', `${overridePath}.text must be a string.`, `${overridePath}.text`);
    }
    if (override.visible !== undefined && typeof override.visible !== 'boolean') {
      return fail('INVALID_NODE', `${overridePath}.visible must be a boolean.`, `${overridePath}.visible`);
    }
  }
  if (value.variantSelection !== undefined) {
    if (!isPlainRecord(value.variantSelection)) {
      return fail('INVALID_NODE', `${path}.variantSelection must be a plain object.`, `${path}.variantSelection`);
    }
    for (const [axisId, optionId] of Object.entries(value.variantSelection)) {
      if (!isNonEmptyString(axisId) || !isNonEmptyString(optionId)) {
        return fail(
          'INVALID_NODE',
          `${path}.variantSelection entries must map non-empty axis IDs to option IDs.`,
          `${path}.variantSelection.${axisId}`,
        );
      }
    }
  }
  if (value.slotAssignments !== undefined) {
    if (!isPlainRecord(value.slotAssignments)) {
      return fail('INVALID_NODE', `${path}.slotAssignments must be a plain object.`, `${path}.slotAssignments`);
    }
    for (const [slotId, assignment] of Object.entries(value.slotAssignments)) {
      const slotPath = `${path}.slotAssignments.${slotId}`;
      if (!isNonEmptyString(slotId) || !isPlainRecord(assignment)) {
        return fail('INVALID_NODE', `${slotPath} must be a plain slot assignment object.`, slotPath);
      }
      const slotExtra = findUnexpectedKey(assignment, SLOT_ASSIGNMENT_KEYS);
      if (slotExtra) {
        return fail('INVALID_NODE', `Unexpected property "${slotExtra}" on ${slotPath}.`, `${slotPath}.${slotExtra}`);
      }
      if (
        assignment.text !== undefined &&
        (typeof assignment.text !== 'string' || assignment.text.length > TOOL_OPERATION_LIMITS.maxTextLength)
      ) {
        return fail('INVALID_NODE', `${slotPath}.text must be a string.`, `${slotPath}.text`);
      }
      if (
        assignment.fill !== undefined &&
        (typeof assignment.fill !== 'string' || assignment.fill.length > TOOL_OPERATION_LIMITS.maxColorLength)
      ) {
        return fail('INVALID_NODE', `${slotPath}.fill must be a string.`, `${slotPath}.fill`);
      }
      if (assignment.visible !== undefined && typeof assignment.visible !== 'boolean') {
        return fail('INVALID_NODE', `${slotPath}.visible must be a boolean.`, `${slotPath}.visible`);
      }
    }
  }
  return null;
}

export function validateDesignNodePayload(
  value: unknown,
  path = 'node',
): ToolOperationEnvelopeValidationResult | null {
  if (!isPlainRecord(value)) {
    return fail('INVALID_NODE', `${path} must be a plain DesignNode object.`, path);
  }
  if (!isNonEmptyString(value.id)) {
    return fail('INVALID_NODE', `${path}.id must be a non-empty string.`, `${path}.id`);
  }
  if (typeof value.name !== 'string' || value.name.length > TOOL_OPERATION_LIMITS.maxNameLength) {
    return fail('INVALID_NODE', `${path}.name must be a string.`, `${path}.name`);
  }
  if (typeof value.visible !== 'boolean') {
    return fail('INVALID_NODE', `${path}.visible must be a boolean.`, `${path}.visible`);
  }
  if (typeof value.locked !== 'boolean') {
    return fail('INVALID_NODE', `${path}.locked must be a boolean.`, `${path}.locked`);
  }
  if (value.aspectRatioLocked !== undefined && typeof value.aspectRatioLocked !== 'boolean') {
    return fail('INVALID_NODE', `${path}.aspectRatioLocked must be a boolean.`, `${path}.aspectRatioLocked`);
  }
  if (!isNodeVisualTransformFieldsValid(value)) {
    return fail(
      'INVALID_NODE',
      `${path} has invalid scaleX/scaleY/visualOffset/customPivot.`,
      path,
    );
  }
  if (value.transformOrigin !== undefined && !isReferenceOrigin(value.transformOrigin)) {
    return fail(
      'INVALID_NODE',
      `${path}.transformOrigin must be a valid 9-point ReferenceOrigin.`,
      `${path}.transformOrigin`,
    );
  }
  if (
    value.layerColor !== undefined &&
    (typeof value.layerColor !== 'string' || value.layerColor.length > TOOL_OPERATION_LIMITS.maxColorLength)
  ) {
    return fail('INVALID_NODE', `${path}.layerColor must be a string.`, `${path}.layerColor`);
  }
  if (value.onCanvas !== undefined && typeof value.onCanvas !== 'boolean') {
    return fail('INVALID_NODE', `${path}.onCanvas must be a boolean.`, `${path}.onCanvas`);
  }
  if (value.parentId !== undefined && value.parentId !== null && !isNonEmptyString(value.parentId)) {
    return fail('INVALID_NODE', `${path}.parentId must be null or a non-empty string.`, `${path}.parentId`);
  }
  if (value.clipMaskBaseId !== undefined && !isNonEmptyString(value.clipMaskBaseId)) {
    return fail('INVALID_NODE', `${path}.clipMaskBaseId must be a non-empty string.`, `${path}.clipMaskBaseId`);
  }
  if (value.clipMaskMode !== undefined && (typeof value.clipMaskMode !== 'string' || !VALID_CLIP_MASK_MODES.has(value.clipMaskMode))) {
    return fail('INVALID_NODE', `${path}.clipMaskMode must be "inside" or "outside".`, `${path}.clipMaskMode`);
  }
  if (value.drawMode !== undefined && (typeof value.drawMode !== 'string' || !VALID_DRAW_MODES.has(value.drawMode))) {
    return fail('INVALID_NODE', `${path}.drawMode must be "normal", "inside", or "outside".`, `${path}.drawMode`);
  }
  if (value.blendMode !== undefined && !isBlendMode(value.blendMode)) {
    return fail('INVALID_NODE', `${path}.blendMode is not a supported BlendMode.`, `${path}.blendMode`);
  }
  if (value.effects !== undefined) {
    if (!isDenseArray(value.effects) || value.effects.length > 16 || !value.effects.every(isVisualEffect)) {
      return fail('INVALID_NODE', `${path}.effects must contain up to 16 valid VisualEffect entries.`, `${path}.effects`);
    }
  }
  if (value.cssFilters !== undefined && !isNodeCssFilters(value.cssFilters)) {
    return fail('INVALID_NODE', `${path}.cssFilters is not a valid CSS filter configuration.`, `${path}.cssFilters`);
  }
  if (value.semanticTag !== undefined && !SEMANTIC_HTML_TAGS.has(String(value.semanticTag))) {
    return fail('INVALID_NODE', `${path}.semanticTag is not a supported semantic HTML tag.`, `${path}.semanticTag`);
  }
  if (value.ariaLabel !== undefined && (typeof value.ariaLabel !== 'string' || value.ariaLabel.length > 512)) {
    return fail('INVALID_NODE', `${path}.ariaLabel must be a string.`, `${path}.ariaLabel`);
  }
  if (value.href !== undefined && (typeof value.href !== 'string' || value.href.length > 2048)) {
    return fail('INVALID_NODE', `${path}.href must be a string.`, `${path}.href`);
  }
  if (value.linkTarget !== undefined && (typeof value.linkTarget !== 'string' || !VALID_LINK_TARGETS.has(value.linkTarget))) {
    return fail('INVALID_NODE', `${path}.linkTarget must be "_self" or "_blank".`, `${path}.linkTarget`);
  }
  if (value.htmlId !== undefined && (typeof value.htmlId !== 'string' || !isSafeHtmlId(value.htmlId))) {
    return fail('INVALID_NODE', `${path}.htmlId is not a valid HTML id.`, `${path}.htmlId`);
  }
  if (value.className !== undefined && (typeof value.className !== 'string' || !isSafeHtmlClassName(value.className))) {
    return fail('INVALID_NODE', `${path}.className is not a valid HTML class list.`, `${path}.className`);
  }
  if (value.cursor !== undefined && (typeof value.cursor !== 'string' || !VALID_CURSORS.has(value.cursor))) {
    return fail('INVALID_NODE', `${path}.cursor is not a supported cursor value.`, `${path}.cursor`);
  }
  if (value.pointerEvents !== undefined && (typeof value.pointerEvents !== 'string' || !VALID_AUTO_NONE.has(value.pointerEvents))) {
    return fail('INVALID_NODE', `${path}.pointerEvents must be "auto" or "none".`, `${path}.pointerEvents`);
  }
  if (value.userSelect !== undefined && (typeof value.userSelect !== 'string' || !VALID_AUTO_NONE.has(value.userSelect))) {
    return fail('INVALID_NODE', `${path}.userSelect must be "auto" or "none".`, `${path}.userSelect`);
  }
  if (value.transition !== undefined && !isNodeTransitionConfig(value.transition)) {
    return fail('INVALID_NODE', `${path}.transition is not a valid transition configuration.`, `${path}.transition`);
  }
  if (value.stateOverrides !== undefined && !isNodeStateOverrides(value.stateOverrides)) {
    return fail('INVALID_NODE', `${path}.stateOverrides is not a valid interactive state map.`, `${path}.stateOverrides`);
  }
  if (value.layout !== undefined && !isNodeLayoutConfig(value.layout)) {
    return fail('INVALID_NODE', `${path}.layout is not a valid Auto-Layout configuration.`, `${path}.layout`);
  }
  if (value.layoutChild !== undefined && !isNodeLayoutChildConfig(value.layoutChild)) {
    return fail('INVALID_NODE', `${path}.layoutChild is not a valid layout child configuration.`, `${path}.layoutChild`);
  }
  if (value.responsive !== undefined && !isResponsiveOverrides(value.responsive)) {
    return fail('INVALID_NODE', `${path}.responsive is not a valid responsive override map.`, `${path}.responsive`);
  }
  if (value.tokenBindings !== undefined && !isNodeTokenBindings(value.tokenBindings)) {
    return fail('INVALID_NODE', `${path}.tokenBindings is not a valid token binding map.`, `${path}.tokenBindings`);
  }
  if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y)) {
    return fail('INVALID_GEOMETRY', `Node ${value.id} has non-finite coordinates.`, path);
  }
  if (!isFiniteNumber(value.width) || value.width < 0 || !isFiniteNumber(value.height) || value.height < 0) {
    return fail(
      'INVALID_GEOMETRY',
      `Node ${value.id} has invalid dimensions (${String(value.width)}x${String(value.height)}).`,
      path,
    );
  }
  if (!isFiniteNumber(value.rotation)) {
    return fail('INVALID_GEOMETRY', `Node ${value.id} has non-finite rotation.`, `${path}.rotation`);
  }
  if (!isFiniteNumber(value.opacity) || value.opacity < 0 || value.opacity > 1) {
    return fail(
      'INVALID_GEOMETRY',
      `Node ${value.id} has out-of-range opacity (${String(value.opacity)}).`,
      `${path}.opacity`,
    );
  }

  switch (value.type) {
    case 'group': {
      const extra = findUnexpectedKey(value, COMMON_NODE_KEYS);
      if (extra) return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
      return null;
    }

    case 'rect':
    case 'ellipse': {
      const extra = findUnexpectedKey(value, SHAPE_NODE_KEYS);
      if (extra) return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
      if (value.isContainer !== undefined && typeof value.isContainer !== 'boolean') {
        return fail('INVALID_NODE', `${path}.isContainer must be a boolean.`, `${path}.isContainer`);
      }
      if (value.clipContent !== undefined && typeof value.clipContent !== 'boolean') {
        return fail('INVALID_NODE', `${path}.clipContent must be a boolean.`, `${path}.clipContent`);
      }
      return validateShapeStyle(value.style, `${path}.style`);
    }

    case 'frame': {
      const extra = findUnexpectedKey(value, FRAME_NODE_KEYS);
      if (extra) return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
      if (value.clipContent !== undefined && typeof value.clipContent !== 'boolean') {
        return fail('INVALID_NODE', `${path}.clipContent must be a boolean.`, `${path}.clipContent`);
      }
      if (value.isSection !== undefined && typeof value.isSection !== 'boolean') {
        return fail('INVALID_NODE', `${path}.isSection must be a boolean.`, `${path}.isSection`);
      }
      return validateShapeStyle(value.style, `${path}.style`);
    }

    case 'text': {
      const extra = findUnexpectedKey(value, TEXT_NODE_KEYS);
      if (extra) return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
      if (typeof value.text !== 'string' || value.text.length > TOOL_OPERATION_LIMITS.maxTextLength) {
        return fail('INVALID_NODE', `${path}.text must be a string.`, `${path}.text`);
      }
      return validateTextStyle(value.style, value.id, `${path}.style`);
    }

    case 'image': {
      const extra = findUnexpectedKey(value, IMAGE_NODE_KEYS);
      if (extra) return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
      if (!isNonEmptyString(value.assetId)) {
        return fail('INVALID_NODE', `${path}.assetId must be a non-empty string.`, `${path}.assetId`);
      }
      if (value.alt !== undefined && (typeof value.alt !== 'string' || value.alt.length > TOOL_OPERATION_LIMITS.maxNameLength)) {
        return fail('INVALID_NODE', `${path}.alt must be a string.`, `${path}.alt`);
      }
      if (value.naturalWidth !== undefined && (!isFiniteNumber(value.naturalWidth) || value.naturalWidth <= 0)) {
        return fail('INVALID_GEOMETRY', `${path}.naturalWidth must be a positive finite number.`, `${path}.naturalWidth`);
      }
      if (value.naturalHeight !== undefined && (!isFiniteNumber(value.naturalHeight) || value.naturalHeight <= 0)) {
        return fail('INVALID_GEOMETRY', `${path}.naturalHeight must be a positive finite number.`, `${path}.naturalHeight`);
      }
      return validateImageStyle(value.style, `${path}.style`);
    }

    case 'path':
      return validatePathNodeSpecific(value, path);

    case 'component-instance':
      return validateComponentInstanceSpecific(value, path);

    default:
      return fail('INVALID_NODE', `${path}.type "${String(value.type)}" is not a supported DesignNode type.`, `${path}.type`);
  }
}

export function validateNodeArray(
  value: unknown,
  path: string,
  options: { readonly allowEmpty: boolean },
): ToolOperationEnvelopeValidationResult | null {
  if (!isDenseArray(value)) {
    return fail('INVALID_PAYLOAD', `${path} must be a dense array of DesignNode objects.`, path);
  }
  if (!options.allowEmpty && value.length === 0) {
    return fail('EMPTY_OPERATION', `${path} must contain at least one node.`, path);
  }
  if (value.length > TOOL_OPERATION_LIMITS.maxNodesPerOperation) {
    return fail(
      'INVALID_PAYLOAD',
      `${path} exceeds maximum allowed length (${TOOL_OPERATION_LIMITS.maxNodesPerOperation}).`,
      path,
    );
  }
  const seenIds = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const node = value[i];
    const nodePath = `${path}[${i}]`;
    const err = validateDesignNodePayload(node, nodePath);
    if (err) return err;
    const id = (node as DesignNode).id;
    if (seenIds.has(id)) {
      return fail('DUPLICATE_NODE_ID', `Duplicate node id "${id}" inside ${path}.`, `${nodePath}.id`);
    }
    seenIds.add(id);
  }
  return null;
}
