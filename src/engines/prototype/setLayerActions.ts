/**
 * Folio Node Logic — Multi-Action Set Layer Schema, Parser, Validator Helpers & Scoped Rewriter.
 *
 * Single source of truth shared across:
 * - Node Logic Inspector UI (`NodeLogicNodeFields.tsx`, `NodeLogicTransformPreview.tsx`, `nodeLogicGraphHelpers.ts`)
 * - Semantic Validator (`validator.ts`)
 * - Headless Prototype Runtime (`runtime.ts`)
 * - Component Scope Instance Expansion (`componentScope.ts`)
 * - Parity Discovery (`parity.ts`)
 * - Live Preview & React Codegen (`codegen.ts`)
 *
 * Preserves `LogicNode.data: Record<string, string | number | boolean | null>` and `.flop` v2
 * compatibility by storing versioned multi-action configurations in `node.data.actionsJson`.
 */

import type { LogicNode } from '../../core/document/types';
import type { PipelineContext, PipelineTargetMode } from './pipeline';
import { DEFAULT_LAYER_SPRING_PARAMS } from './layerTransition';

export const SET_LAYER_ACTIONS_FIELD = 'actionsJson' as const;
export const SET_LAYER_ACTIONS_VERSION = 1 as const;

export const SET_LAYER_PROPERTY_KINDS = [
  'visible',
  'fill',
  'opacity',
  'transform',
  'text',
  'image',
  'disabled',
] as const;

export type SetLayerPropertyKind = (typeof SET_LAYER_PROPERTY_KINDS)[number];

export const SET_LAYER_VISIBLE_MODES = ['show', 'hide', 'toggle'] as const;
export type SetLayerVisibleMode = (typeof SET_LAYER_VISIBLE_MODES)[number];

export interface SetLayerTargetSelector {
  readonly targetMode: PipelineTargetMode;
  readonly targetNodeId: string;
  readonly pipelineChildId: string;
}

export interface SetLayerPropertyAction {
  readonly id: string;
  readonly property: SetLayerPropertyKind;
  readonly pipelineRef?: string;
  readonly visibleMode?: SetLayerVisibleMode;
  readonly fill?: string;
  readonly opacity?: number;
  readonly transform?: string;
  readonly transformOrigin?: string;
  readonly text?: string;
  readonly imageUrl?: string;
  readonly disabled?: boolean;
  readonly transitionMs?: number;
  readonly transitionEasing?: string;
  readonly springStiffness?: number;
  readonly springDamping?: number;
  readonly springMass?: number;
}

export interface SetLayerTargetActionGroup {
  readonly id: string;
  readonly target: SetLayerTargetSelector;
  readonly properties: readonly SetLayerPropertyAction[];
}

export interface SetLayerMultiActionConfigV1 {
  readonly version: typeof SET_LAYER_ACTIONS_VERSION;
  readonly targets: readonly SetLayerTargetActionGroup[];
}

export type SetLayerActionsParseErrorCode =
  | 'INVALID_SET_LAYER_ACTIONS_JSON'
  | 'UNSUPPORTED_SET_LAYER_ACTIONS_VERSION'
  | 'INVALID_SET_LAYER_ACTIONS_SCHEMA'
  | 'DUPLICATE_SET_LAYER_TARGET'
  | 'DUPLICATE_SET_LAYER_PROPERTY';

export interface SetLayerActionsParseError {
  readonly code: SetLayerActionsParseErrorCode;
  readonly message: string;
  readonly targetId?: string;
  readonly propertyId?: string;
}

export type ParsedSetLayerActionsResult =
  | { readonly mode: 'legacy' }
  | { readonly mode: 'multi'; readonly config: SetLayerMultiActionConfigV1 }
  | { readonly mode: 'invalid'; readonly errors: readonly SetLayerActionsParseError[] };

const VALID_PROPERTY_SET: ReadonlySet<string> = new Set<string>(SET_LAYER_PROPERTY_KINDS);
const VALID_VISIBLE_MODE_SET: ReadonlySet<string> = new Set<string>(SET_LAYER_VISIBLE_MODES);

const MAX_PARSE_CACHE_SIZE = 512;
const parseCache = new Map<string, ParsedSetLayerActionsResult>();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSetLayerPropertyKind(value: unknown): value is SetLayerPropertyKind {
  return typeof value === 'string' && VALID_PROPERTY_SET.has(value);
}

export function hasSetLayerMultiActionField(
  data: Readonly<Record<string, unknown>> | undefined | null,
): boolean {
  if (!data) return false;
  const raw = data[SET_LAYER_ACTIONS_FIELD];
  return typeof raw === 'string' && raw.trim().length > 0;
}

export function getSetLayerTargetSelectorKey(target: SetLayerTargetSelector): string {
  if (target.targetMode === 'pipeline') {
    return `pipeline:${target.pipelineChildId.trim()}`;
  }
  return `override:${target.targetNodeId.trim()}`;
}

export function isConcreteSetLayerTargetSelector(target: SetLayerTargetSelector): boolean {
  return target.targetMode === 'pipeline' || target.targetNodeId.trim().length > 0;
}

function parseFiniteOptionalNumber(
  raw: unknown,
  fieldName: string,
  errors: SetLayerActionsParseError[],
  targetId: string,
  propertyId: string,
): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    errors.push({
      code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
      message: `Property "${propertyId}" field "${fieldName}" must be a finite number.`,
      targetId,
      propertyId,
    });
    return undefined;
  }
  return raw;
}

function parseOptionalString(
  raw: unknown,
  fieldName: string,
  errors: SetLayerActionsParseError[],
  targetId: string,
  propertyId: string,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    errors.push({
      code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
      message: `Property "${propertyId}" field "${fieldName}" must be a string.`,
      targetId,
      propertyId,
    });
    return undefined;
  }
  return raw;
}

function parseActionsJsonUncached(rawJson: string): ParsedSetLayerActionsResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      mode: 'invalid',
      errors: [
        {
          code: 'INVALID_SET_LAYER_ACTIONS_JSON',
          message: `Set Layer actionsJson is not valid JSON: ${err instanceof Error ? err.message : 'syntax error'}.`,
        },
      ],
    };
  }

  if (!isPlainRecord(parsed)) {
    return {
      mode: 'invalid',
      errors: [
        {
          code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
          message: 'Set Layer actionsJson must be a JSON object.',
        },
      ],
    };
  }

  if (parsed.version !== SET_LAYER_ACTIONS_VERSION) {
    return {
      mode: 'invalid',
      errors: [
        {
          code: 'UNSUPPORTED_SET_LAYER_ACTIONS_VERSION',
          message: `Unsupported Set Layer actionsJson version "${String(parsed.version)}". Expected version ${SET_LAYER_ACTIONS_VERSION}.`,
        },
      ],
    };
  }

  if (!Array.isArray(parsed.targets)) {
    return {
      mode: 'invalid',
      errors: [
        {
          code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
          message: 'Set Layer actionsJson must contain a "targets" array.',
        },
      ],
    };
  }

  if (parsed.targets.length === 0) {
    return {
      mode: 'invalid',
      errors: [
        {
          code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
          message: 'Set Layer multi-action configuration must contain at least one target.',
        },
      ],
    };
  }

  const errors: SetLayerActionsParseError[] = [];
  const targets: SetLayerTargetActionGroup[] = [];
  const seenTargetIds = new Set<string>();
  const seenSelectorKeys = new Set<string>();

  for (let tIdx = 0; tIdx < parsed.targets.length; tIdx += 1) {
    const rawGroup = parsed.targets[tIdx];
    if (!isPlainRecord(rawGroup)) {
      errors.push({
        code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
        message: `Target entry #${tIdx + 1} must be an object.`,
      });
      continue;
    }

    const groupId = typeof rawGroup.id === 'string' ? rawGroup.id.trim() : '';
    if (!groupId) {
      errors.push({
        code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
        message: `Target entry #${tIdx + 1} is missing a stable non-empty "id".`,
      });
      continue;
    }
    if (seenTargetIds.has(groupId)) {
      errors.push({
        code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
        message: `Duplicate target group id "${groupId}" in Set Layer actionsJson.`,
        targetId: groupId,
      });
      continue;
    }
    seenTargetIds.add(groupId);

    if (!isPlainRecord(rawGroup.target)) {
      errors.push({
        code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
        message: `Target "${groupId}" is missing a valid "target" selector object.`,
        targetId: groupId,
      });
      continue;
    }

    const rawMode = rawGroup.target.targetMode;
    if (rawMode !== 'override' && rawMode !== 'pipeline') {
      errors.push({
        code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
        message: `Target "${groupId}" has invalid targetMode "${String(rawMode)}". Expected "override" or "pipeline".`,
        targetId: groupId,
      });
      continue;
    }

    const rawTargetNodeId = rawGroup.target.targetNodeId;
    const rawPipelineChildId = rawGroup.target.pipelineChildId;
    if (
      (rawTargetNodeId !== undefined && typeof rawTargetNodeId !== 'string')
      || (rawPipelineChildId !== undefined && typeof rawPipelineChildId !== 'string')
    ) {
      errors.push({
        code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
        message: `Target "${groupId}" targetNodeId and pipelineChildId must be strings.`,
        targetId: groupId,
      });
      continue;
    }

    const target: SetLayerTargetSelector = {
      targetMode: rawMode,
      targetNodeId: typeof rawTargetNodeId === 'string' ? rawTargetNodeId.trim() : '',
      pipelineChildId: typeof rawPipelineChildId === 'string' ? rawPipelineChildId.trim() : '',
    };

    // An empty pipeline child is the editor's temporary "choose Origin or Child" state.
    // Multiple sibling targets may pass through that state while the user configures each
    // selector; only concrete pipeline children and explicit override IDs participate in
    // duplicate-target validation.
    const isPendingPipelineSelection =
      target.targetMode === 'pipeline' && target.pipelineChildId.length === 0;

    if (isConcreteSetLayerTargetSelector(target) && !isPendingPipelineSelection) {
      const selectorKey = getSetLayerTargetSelectorKey(target);
      if (seenSelectorKeys.has(selectorKey)) {
        errors.push({
          code: 'DUPLICATE_SET_LAYER_TARGET',
          message: `Duplicate target selector "${selectorKey}" inside the same Set Layer node. Combine properties under a single target group instead.`,
          targetId: groupId,
        });
      } else {
        seenSelectorKeys.add(selectorKey);
      }
    }

    if (!Array.isArray(rawGroup.properties) || rawGroup.properties.length === 0) {
      errors.push({
        code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
        message: `Target "${groupId}" must contain at least one property action.`,
        targetId: groupId,
      });
      continue;
    }

    const properties: SetLayerPropertyAction[] = [];
    const seenPropIds = new Set<string>();
    const seenPropKinds = new Set<SetLayerPropertyKind>();

    for (let pIdx = 0; pIdx < rawGroup.properties.length; pIdx += 1) {
      const rawProp = rawGroup.properties[pIdx];
      if (!isPlainRecord(rawProp)) {
        errors.push({
          code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
          message: `Target "${groupId}" property entry #${pIdx + 1} must be an object.`,
          targetId: groupId,
        });
        continue;
      }

      const propId = typeof rawProp.id === 'string' ? rawProp.id.trim() : '';
      if (!propId) {
        errors.push({
          code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
          message: `Target "${groupId}" property entry #${pIdx + 1} is missing a stable non-empty "id".`,
          targetId: groupId,
        });
        continue;
      }
      if (seenPropIds.has(propId)) {
        errors.push({
          code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
          message: `Target "${groupId}" has duplicate property id "${propId}".`,
          targetId: groupId,
          propertyId: propId,
        });
        continue;
      }
      seenPropIds.add(propId);

      if (!isSetLayerPropertyKind(rawProp.property)) {
        errors.push({
          code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
          message: `Target "${groupId}" property "${propId}" has unsupported property type "${String(rawProp.property)}".`,
          targetId: groupId,
          propertyId: propId,
        });
        continue;
      }

      if (seenPropKinds.has(rawProp.property)) {
        errors.push({
          code: 'DUPLICATE_SET_LAYER_PROPERTY',
          message: `Target "${groupId}" defines property "${rawProp.property}" more than once. Each property can only appear once per target.`,
          targetId: groupId,
          propertyId: propId,
        });
        continue;
      }
      seenPropKinds.add(rawProp.property);

      let visibleMode: SetLayerVisibleMode | undefined;
      if (rawProp.visibleMode !== undefined && rawProp.visibleMode !== null) {
        if (typeof rawProp.visibleMode !== 'string' || !VALID_VISIBLE_MODE_SET.has(rawProp.visibleMode)) {
          errors.push({
            code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
            message: `Property "${propId}" has invalid visibleMode "${String(rawProp.visibleMode)}".`,
            targetId: groupId,
            propertyId: propId,
          });
        } else {
          visibleMode = rawProp.visibleMode as SetLayerVisibleMode;
        }
      }

      let disabledVal: boolean | undefined;
      if (rawProp.disabled !== undefined && rawProp.disabled !== null) {
        if (typeof rawProp.disabled !== 'boolean') {
          errors.push({
            code: 'INVALID_SET_LAYER_ACTIONS_SCHEMA',
            message: `Property "${propId}" field "disabled" must be a boolean.`,
            targetId: groupId,
            propertyId: propId,
          });
        } else {
          disabledVal = rawProp.disabled;
        }
      }

      const pipelineRef = parseOptionalString(rawProp.pipelineRef, 'pipelineRef', errors, groupId, propId);
      const fill = parseOptionalString(rawProp.fill, 'fill', errors, groupId, propId);
      const opacity = parseFiniteOptionalNumber(rawProp.opacity, 'opacity', errors, groupId, propId);
      const transform = parseOptionalString(rawProp.transform, 'transform', errors, groupId, propId);
      const transformOrigin = parseOptionalString(rawProp.transformOrigin, 'transformOrigin', errors, groupId, propId);
      const text = parseOptionalString(rawProp.text, 'text', errors, groupId, propId);
      const imageUrl = parseOptionalString(rawProp.imageUrl, 'imageUrl', errors, groupId, propId);
      const transitionMs = parseFiniteOptionalNumber(rawProp.transitionMs, 'transitionMs', errors, groupId, propId);
      const transitionEasing = parseOptionalString(rawProp.transitionEasing, 'transitionEasing', errors, groupId, propId);
      const springStiffness = parseFiniteOptionalNumber(rawProp.springStiffness, 'springStiffness', errors, groupId, propId);
      const springDamping = parseFiniteOptionalNumber(rawProp.springDamping, 'springDamping', errors, groupId, propId);
      const springMass = parseFiniteOptionalNumber(rawProp.springMass, 'springMass', errors, groupId, propId);

      const action: SetLayerPropertyAction = {
        id: propId,
        property: rawProp.property,
        ...(pipelineRef !== undefined && pipelineRef.trim().length > 0 ? { pipelineRef: pipelineRef.trim() } : {}),
        ...(visibleMode !== undefined ? { visibleMode } : {}),
        ...(fill !== undefined ? { fill } : {}),
        ...(opacity !== undefined ? { opacity } : {}),
        ...(transform !== undefined ? { transform } : {}),
        ...(transformOrigin !== undefined ? { transformOrigin } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(imageUrl !== undefined ? { imageUrl } : {}),
        ...(disabledVal !== undefined ? { disabled: disabledVal } : {}),
        ...(transitionMs !== undefined ? { transitionMs } : {}),
        ...(transitionEasing !== undefined ? { transitionEasing } : {}),
        ...(springStiffness !== undefined ? { springStiffness } : {}),
        ...(springDamping !== undefined ? { springDamping } : {}),
        ...(springMass !== undefined ? { springMass } : {}),
      };
      properties.push(action);
    }

    targets.push({
      id: groupId,
      target,
      properties,
    });
  }

  if (errors.length > 0) {
    return { mode: 'invalid', errors };
  }

  return {
    mode: 'multi',
    config: {
      version: SET_LAYER_ACTIONS_VERSION,
      targets,
    },
  };
}

/**
 * Parses `node.data.actionsJson` with bounded memoization.
 *
 * - Returns `{ mode: 'legacy' }` if `actionsJson` is absent, null, or empty whitespace.
 * - Returns `{ mode: 'multi', config }` if valid v1 multi-action JSON with unique targets & unique properties per target.
 * - Returns `{ mode: 'invalid', errors }` if corrupted, unsupported version, or duplicate conflicts exist.
 */
export function parseSetLayerActionsConfig(
  data: Readonly<Record<string, unknown>> | undefined | null,
): ParsedSetLayerActionsResult {
  if (!data) return { mode: 'legacy' };
  const raw = data[SET_LAYER_ACTIONS_FIELD];
  if (raw === undefined || raw === null) {
    return { mode: 'legacy' };
  }
  if (typeof raw !== 'string') {
    return {
      mode: 'invalid',
      errors: [
        {
          code: 'INVALID_SET_LAYER_ACTIONS_JSON',
          message: 'Set Layer actionsJson field must be a string.',
        },
      ],
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { mode: 'legacy' };
  }

  const cached = parseCache.get(trimmed);
  if (cached) return cached;

  const result = parseActionsJsonUncached(trimmed);
  if (parseCache.size >= MAX_PARSE_CACHE_SIZE) {
    const oldestKey = parseCache.keys().next().value;
    if (oldestKey !== undefined) {
      parseCache.delete(oldestKey);
    }
  }
  parseCache.set(trimmed, result);
  return result;
}

export function clearSetLayerActionsParseCacheForTest(): void {
  parseCache.clear();
}

export function serializeSetLayerActionsConfig(config: SetLayerMultiActionConfigV1): string {
  const normalized: SetLayerMultiActionConfigV1 = {
    version: SET_LAYER_ACTIONS_VERSION,
    targets: config.targets.map((group) => ({
      id: group.id,
      target: {
        targetMode: group.target.targetMode === 'pipeline' ? 'pipeline' : 'override',
        targetNodeId: group.target.targetNodeId.trim(),
        pipelineChildId: group.target.pipelineChildId.trim(),
      },
      properties: group.properties.map((prop) => {
        const cleaned: Record<string, unknown> = {
          id: prop.id,
          property: prop.property,
        };
        if (typeof prop.pipelineRef === 'string' && prop.pipelineRef.trim().length > 0) {
          cleaned.pipelineRef = prop.pipelineRef.trim();
        }
        if (prop.visibleMode !== undefined) cleaned.visibleMode = prop.visibleMode;
        if (prop.fill !== undefined) cleaned.fill = prop.fill;
        if (prop.opacity !== undefined) cleaned.opacity = prop.opacity;
        if (prop.transform !== undefined) cleaned.transform = prop.transform;
        if (prop.transformOrigin !== undefined) cleaned.transformOrigin = prop.transformOrigin;
        if (prop.text !== undefined) cleaned.text = prop.text;
        if (prop.imageUrl !== undefined) cleaned.imageUrl = prop.imageUrl;
        if (prop.disabled !== undefined) cleaned.disabled = prop.disabled;
        if (prop.transitionMs !== undefined) cleaned.transitionMs = prop.transitionMs;
        if (prop.transitionEasing !== undefined) cleaned.transitionEasing = prop.transitionEasing;
        if (prop.springStiffness !== undefined) cleaned.springStiffness = prop.springStiffness;
        if (prop.springDamping !== undefined) cleaned.springDamping = prop.springDamping;
        if (prop.springMass !== undefined) cleaned.springMass = prop.springMass;
        return cleaned as unknown as SetLayerPropertyAction;
      }),
    })),
  };
  return JSON.stringify(normalized);
}

export function buildNextStableSetLayerId(prefix: 'target' | 'prop', existingIds: Iterable<string>): string {
  const used = new Set<string>(existingIds);
  let idx = 1;
  while (used.has(`${prefix}-${idx}`)) {
    idx += 1;
  }
  return `${prefix}-${idx}`;
}

export function createDefaultSetLayerPropertyAction(
  property: SetLayerPropertyKind,
  id: string,
): SetLayerPropertyAction {
  const base: SetLayerPropertyAction = {
    id,
    property,
    transitionMs: 0,
    transitionEasing: 'ease-out',
    springStiffness: DEFAULT_LAYER_SPRING_PARAMS.stiffness,
    springDamping: DEFAULT_LAYER_SPRING_PARAMS.damping,
    springMass: DEFAULT_LAYER_SPRING_PARAMS.mass,
  };
  switch (property) {
    case 'visible':
      return { ...base, visibleMode: 'toggle' };
    case 'fill':
      return { ...base, fill: '#2563eb' };
    case 'opacity':
      return { ...base, opacity: 1 };
    case 'transform':
      return { ...base, transform: '' };
    case 'text':
      return { ...base, text: 'Updated text' };
    case 'image':
      return { ...base, imageUrl: '' };
    case 'disabled':
      return { ...base, disabled: true };
  }
}

export function createDefaultSetLayerTargetGroup(
  id: string,
  firstPropId: string,
  options?: {
    readonly targetMode?: PipelineTargetMode;
    readonly targetNodeId?: string;
    readonly pipelineChildId?: string;
    readonly property?: SetLayerPropertyKind;
  },
): SetLayerTargetActionGroup {
  const propKind = options?.property ?? 'fill';
  return {
    id,
    target: {
      targetMode: options?.targetMode === 'pipeline' ? 'pipeline' : 'override',
      targetNodeId: (options?.targetNodeId ?? '').trim(),
      pipelineChildId: (options?.pipelineChildId ?? '').trim(),
    },
    properties: [createDefaultSetLayerPropertyAction(propKind, firstPropId)],
  };
}

/**
 * Extracts a single-target, single-property multi-action representation from legacy
 * `action.set-layer` scalar fields without mutating the node data.
 */
export function buildLegacySetLayerAsMultiConfig(
  data: Readonly<Record<string, unknown>>,
): SetLayerMultiActionConfigV1 {
  const rawProp = data.property;
  const property: SetLayerPropertyKind = isSetLayerPropertyKind(rawProp) ? rawProp : 'text';
  const rawVisibleMode = data.visibleMode;
  const visibleMode: SetLayerVisibleMode =
    typeof rawVisibleMode === 'string' && VALID_VISIBLE_MODE_SET.has(rawVisibleMode)
      ? (rawVisibleMode as SetLayerVisibleMode)
      : 'toggle';

  const propAction: SetLayerPropertyAction = {
    id: 'prop-1',
    property,
    ...(typeof data.pipelineRef === 'string' && data.pipelineRef.trim().length > 0
      ? { pipelineRef: data.pipelineRef.trim() }
      : {}),
    visibleMode,
    fill: typeof data.fill === 'string' ? data.fill : '#2563eb',
    opacity: typeof data.opacity === 'number' && Number.isFinite(data.opacity) ? data.opacity : 1,
    transform: typeof data.transform === 'string' ? data.transform : '',
    ...(typeof data.transformOrigin === 'string' && data.transformOrigin.trim().length > 0
      ? { transformOrigin: data.transformOrigin.trim() }
      : {}),
    text: typeof data.text === 'string' ? data.text : '',
    imageUrl: typeof data.imageUrl === 'string' ? data.imageUrl : '',
    disabled: Boolean(data.disabled),
    transitionMs: typeof data.transitionMs === 'number' && Number.isFinite(data.transitionMs) ? data.transitionMs : 0,
    transitionEasing: typeof data.transitionEasing === 'string' ? data.transitionEasing : 'ease-out',
    springStiffness:
      typeof data.springStiffness === 'number' && Number.isFinite(data.springStiffness)
        ? data.springStiffness
        : DEFAULT_LAYER_SPRING_PARAMS.stiffness,
    springDamping:
      typeof data.springDamping === 'number' && Number.isFinite(data.springDamping)
        ? data.springDamping
        : DEFAULT_LAYER_SPRING_PARAMS.damping,
    springMass:
      typeof data.springMass === 'number' && Number.isFinite(data.springMass)
        ? data.springMass
        : DEFAULT_LAYER_SPRING_PARAMS.mass,
  };

  return {
    version: SET_LAYER_ACTIONS_VERSION,
    targets: [
      {
        id: 'target-1',
        target: {
          targetMode: data.targetMode === 'pipeline' ? 'pipeline' : 'override',
          targetNodeId: typeof data.targetNodeId === 'string' ? data.targetNodeId.trim() : '',
          pipelineChildId: typeof data.pipelineChildId === 'string' ? data.pipelineChildId.trim() : '',
        },
        properties: [propAction],
      },
    ],
  };
}

/**
 * Resolves a concrete layer ID for a `SetLayerTargetSelector` using the same
 * pipeline target rules as `resolvePipelineTargetLayerId`.
 */
export function resolveSetLayerTargetId(
  selector: SetLayerTargetSelector,
  context: PipelineContext | null | undefined,
): string {
  if (selector.targetMode !== 'pipeline') {
    return selector.targetNodeId.trim();
  }
  if (!context?.origin) return '';
  const childId = selector.pipelineChildId.trim();
  if (!childId || childId === context.origin.layerId) {
    return context.origin.layerId;
  }
  const hasChild = context.origin.children?.some((child) => child.id === childId) ?? false;
  return hasChild ? childId : '';
}

/**
 * Rewrites `actionsJson` inside a Component Logic `action.set-layer` node when
 * expanding a component master graph for a specific instance on a page.
 */
export function rewriteSetLayerActionsForComponentInstance(
  rawActionsJson: string,
  rewriteNodeTarget: (rawId: unknown) => string | null,
  rewriteTemplate: (template: string) => string,
): string {
  const parsed = parseSetLayerActionsConfig({ [SET_LAYER_ACTIONS_FIELD]: rawActionsJson });
  if (parsed.mode !== 'multi') {
    return rawActionsJson;
  }

  let changed = false;
  const rewrittenTargets: SetLayerTargetActionGroup[] = parsed.config.targets.map((group) => {
    const scopedTargetNodeId = rewriteNodeTarget(group.target.targetNodeId);
    const scopedPipelineChildId = rewriteNodeTarget(group.target.pipelineChildId);

    const nextTarget: SetLayerTargetSelector = {
      targetMode: group.target.targetMode,
      targetNodeId: scopedTargetNodeId ?? group.target.targetNodeId,
      pipelineChildId: scopedPipelineChildId ?? group.target.pipelineChildId,
    };
    if (
      nextTarget.targetNodeId !== group.target.targetNodeId
      || nextTarget.pipelineChildId !== group.target.pipelineChildId
    ) {
      changed = true;
    }

    const nextProperties: SetLayerPropertyAction[] = group.properties.map((prop) => {
      if (typeof prop.text === 'string' && prop.text.includes('{{')) {
        const nextText = rewriteTemplate(prop.text);
        if (nextText !== prop.text) {
          changed = true;
          return { ...prop, text: nextText };
        }
      }
      return prop;
    });

    return {
      ...group,
      target: nextTarget,
      properties: nextProperties,
    };
  });

  if (!changed) return rawActionsJson;
  return serializeSetLayerActionsConfig({
    version: SET_LAYER_ACTIONS_VERSION,
    targets: rewrittenTargets,
  });
}

export function getSetLayerPropertyLabel(property: SetLayerPropertyKind): string {
  switch (property) {
    case 'visible':
      return 'Visibility';
    case 'fill':
      return 'Fill';
    case 'opacity':
      return 'Opacity';
    case 'transform':
      return 'Transform';
    case 'text':
      return 'Text';
    case 'image':
      return 'Image';
    case 'disabled':
      return 'Disabled';
  }
}

export function formatSetLayerPropertyCompactValue(prop: SetLayerPropertyAction): string {
  if (prop.pipelineRef && prop.pipelineRef.trim().length > 0) {
    return 'From Pipeline';
  }
  switch (prop.property) {
    case 'visible':
      return prop.visibleMode ?? 'toggle';
    case 'fill':
      return prop.fill && prop.fill.trim() ? prop.fill.trim() : '#2563eb';
    case 'opacity':
      return typeof prop.opacity === 'number' ? String(Math.round(prop.opacity * 100) / 100) : '1';
    case 'transform':
      return prop.transform && prop.transform.trim() ? prop.transform.trim() : 'Reset';
    case 'text': {
      const raw = prop.text ?? '';
      return raw.length > 18 ? `${raw.slice(0, 17)}…` : (raw || '""');
    }
    case 'image':
      return prop.imageUrl && prop.imageUrl.trim() ? 'URL set' : 'Empty';
    case 'disabled':
      return prop.disabled ? 'Disabled' : 'Enabled';
  }
}

export function summarizeSetLayerNode(
  node: LogicNode,
  resolveTargetName: (targetId: string) => string,
): string | null {
  const parsed = parseSetLayerActionsConfig(node.data);
  if (parsed.mode === 'legacy') return null;
  if (parsed.mode === 'invalid') {
    return 'Invalid multi-action config';
  }
  const targetCount = parsed.config.targets.length;
  let propCount = 0;
  for (const group of parsed.config.targets) {
    propCount += group.properties.length;
  }
  if (targetCount === 1) {
    const first = parsed.config.targets[0];
    const targetName = first.target.targetMode === 'pipeline'
      ? (first.target.pipelineChildId ? `Pipeline:${resolveTargetName(first.target.pipelineChildId)}` : 'Pipeline')
      : (first.target.targetNodeId ? resolveTargetName(first.target.targetNodeId) : 'Unbound');
    const propNames = first.properties.map((p) => p.property).join(', ');
    return `${targetName} · ${propNames}`;
  }
  return `${targetCount} targets · ${propCount} properties`;
}

/**
 * Emits a compact, zero-`eval`, ES5-compatible parser/validator helper for Live Preview
 * (`codegen.ts`) so Live Preview applies the exact same v1 schema and duplicate-conflict
 * rules as the TypeScript runtime.
 */
export function emitPreviewSetLayerActionsParserLines(indent = '  '): string[] {
  const i = indent;
  return [
    `${i}var SET_LAYER_VALID_PROPS = { visible:1, fill:1, opacity:1, transform:1, text:1, image:1, disabled:1 };`,
    `${i}var SET_LAYER_VALID_VIS = { show:1, hide:1, toggle:1 };`,
    `${i}var setLayerParseCache = Object.create(null);`,
    `${i}function parseSetLayerActionsJson(raw) {`,
    `${i}  if (raw === undefined || raw === null) return { mode: "legacy" };`,
    `${i}  if (typeof raw !== "string") return { mode: "invalid", reason: "actionsJson must be a string" };`,
    `${i}  var trimmed = raw.trim();`,
    `${i}  if (!trimmed) return { mode: "legacy" };`,
    `${i}  if (Object.prototype.hasOwnProperty.call(setLayerParseCache, trimmed)) return setLayerParseCache[trimmed];`,
    `${i}  var res;`,
    `${i}  try {`,
    `${i}    var obj = JSON.parse(trimmed);`,
    `${i}    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {`,
    `${i}      res = { mode: "invalid", reason: "actionsJson must be an object" };`,
    `${i}    } else if (obj.version !== 1) {`,
    `${i}      res = { mode: "invalid", reason: "unsupported actionsJson version" };`,
    `${i}    } else if (!Array.isArray(obj.targets) || obj.targets.length === 0) {`,
    `${i}      res = { mode: "invalid", reason: "actionsJson targets must be a non-empty array" };`,
    `${i}    } else {`,
    `${i}      var seenGroupIds = Object.create(null);`,
    `${i}      var seenSelectors = Object.create(null);`,
    `${i}      var ok = true; var errReason = "";`,
    `${i}      for (var ti = 0; ti < obj.targets.length; ti++) {`,
    `${i}        var grp = obj.targets[ti];`,
    `${i}        if (!grp || typeof grp !== "object" || typeof grp.id !== "string" || !grp.id.trim() || seenGroupIds[grp.id.trim()]) { ok = false; errReason = "invalid or duplicate target id"; break; }`,
    `${i}        seenGroupIds[grp.id.trim()] = true;`,
    `${i}        var tgt = grp.target;`,
    `${i}        if (!tgt || typeof tgt !== "object" || (tgt.targetMode !== "override" && tgt.targetMode !== "pipeline")) { ok = false; errReason = "invalid target selector"; break; }`,
    `${i}        var tid = typeof tgt.targetNodeId === "string" ? tgt.targetNodeId.trim() : "";`,
    `${i}        var cid = typeof tgt.pipelineChildId === "string" ? tgt.pipelineChildId.trim() : "";`,
    `${i}        if (tgt.targetMode === "pipeline" || tid) {`,
    `${i}          var skey = tgt.targetMode === "pipeline" ? ("pipeline:" + cid) : ("override:" + tid);`,
    `${i}          if (seenSelectors[skey]) { ok = false; errReason = "duplicate target selector"; break; }`,
    `${i}          seenSelectors[skey] = true;`,
    `${i}        }`,
    `${i}        if (!Array.isArray(grp.properties) || grp.properties.length === 0) { ok = false; errReason = "target properties must be non-empty"; break; }`,
    `${i}        var seenPids = Object.create(null); var seenKinds = Object.create(null);`,
    `${i}        for (var pi = 0; pi < grp.properties.length; pi++) {`,
    `${i}          var pr = grp.properties[pi];`,
    `${i}          if (!pr || typeof pr !== "object" || typeof pr.id !== "string" || !pr.id.trim() || seenPids[pr.id.trim()]) { ok = false; errReason = "invalid or duplicate property id"; break; }`,
    `${i}          seenPids[pr.id.trim()] = true;`,
    `${i}          if (typeof pr.property !== "string" || !SET_LAYER_VALID_PROPS[pr.property]) { ok = false; errReason = "invalid property kind"; break; }`,
    `${i}          if (seenKinds[pr.property]) { ok = false; errReason = "duplicate property on target"; break; }`,
    `${i}          seenKinds[pr.property] = true;`,
    `${i}          if (pr.visibleMode !== undefined && pr.visibleMode !== null && !SET_LAYER_VALID_VIS[pr.visibleMode]) { ok = false; errReason = "invalid visibleMode"; break; }`,
    `${i}        }`,
    `${i}        if (!ok) break;`,
    `${i}      }`,
    `${i}      res = ok ? { mode: "multi", config: obj } : { mode: "invalid", reason: errReason };`,
    `${i}    }`,
    `${i}  } catch (e) {`,
    `${i}    res = { mode: "invalid", reason: "invalid JSON" };`,
    `${i}  }`,
    `${i}  setLayerParseCache[trimmed] = res;`,
    `${i}  return res;`,
    `${i}}`,
  ];
}
