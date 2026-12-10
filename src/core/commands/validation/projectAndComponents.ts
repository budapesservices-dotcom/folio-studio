import type { FolioProject } from '../../document/types';
import {
  isAnimationClip,
  isAnimationStateMachineList,
  isComponentSlotsList,
  isComponentVariantsList,
  validateProject,
} from '../../document/validation';
import { STATE_MACHINE_LIMITS } from '../../document/stateMachineModel';
import type {
  AppCreatePayload,
  AppRenamePayload,
  AppSetActivePayload,
  ComponentCreatePayload,
  ComponentDeletePayload,
  ComponentRenamePayload,
  ComponentSetScopePayload,
  ComponentSyncDocumentPayload,
  ComponentUpdateContractPayload,
  DocumentSetBackgroundPayload,
  DocumentSetSizePayload,
  PageCreatePayload,
  PageSetActivePayload,
  ProjectRenamePayload,
  ProjectReplacePayload,
} from '../types';
import {
  isComponentDefinitionData,
  isFolioApplicationData,
  isFolioDocumentData,
  isFolioPageData,
} from './nodeSchema';
import {
  type ValidationOutcome,
  cloneRuntimeData,
  hasOnlyKeys,
  invalid,
  isFiniteNumber,
  isIsoTimestamp,
  isNonEmptyString,
  isRecord,
} from './runtime';

export const MIN_DOCUMENT_DIMENSION = 64;
export const MAX_DOCUMENT_DIMENSION = 8192;

export function validateProjectRenamePayload(
  value: unknown,
): ValidationOutcome<ProjectRenamePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['name']) || !isNonEmptyString(data.name)) {
    return invalid('INVALID_PAYLOAD', 'Project rename requires a non-empty project name.');
  }
  return { ok: true, value: { name: data.name.trim() } };
}

export function validateProjectReplacePayload(
  value: unknown,
): ValidationOutcome<ProjectReplacePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['project']) || !validateProject(data.project).ok) {
    return invalid('INVALID_PAYLOAD', 'Project replacement requires a complete valid Folio project.');
  }
  return { ok: true, value: { project: data.project as FolioProject } };
}

export function validatePageCreatePayload(
  value: unknown,
): ValidationOutcome<PageCreatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['page']) || !isFolioPageData(data.page)) {
    return invalid('INVALID_PAYLOAD', 'Page creation requires a valid Folio page.');
  }
  return { ok: true, value: { page: data.page } };
}

export function validatePageSetActivePayload(
  value: unknown,
): ValidationOutcome<PageSetActivePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['pageId']) || !isNonEmptyString(data.pageId)) {
    return invalid('INVALID_PAYLOAD', 'Setting the active page requires a non-empty page ID.');
  }
  return { ok: true, value: { pageId: data.pageId } };
}

export function validateAppCreatePayload(
  value: unknown,
): ValidationOutcome<AppCreatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['application', 'homePage']) ||
    !isFolioApplicationData(data.application) ||
    !isFolioPageData(data.homePage)
  ) {
    return invalid('INVALID_PAYLOAD', 'Creating an application requires a valid application definition and home page.');
  }
  if (data.homePage.applicationId !== undefined && data.homePage.applicationId !== data.application.id) {
    return invalid('INVALID_PAYLOAD', 'Application home page applicationId must match the created application ID.');
  }
  return {
    ok: true,
    value: {
      application: data.application,
      homePage: { ...data.homePage, applicationId: data.application.id },
    },
  };
}

export function validateAppSetActivePayload(
  value: unknown,
): ValidationOutcome<AppSetActivePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['applicationId']) || !isNonEmptyString(data.applicationId, 128)) {
    return invalid('INVALID_PAYLOAD', 'Switching active application requires a non-empty applicationId.');
  }
  return { ok: true, value: { applicationId: data.applicationId } };
}

export function validateAppRenamePayload(
  value: unknown,
): ValidationOutcome<AppRenamePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['applicationId', 'name']) ||
    !isNonEmptyString(data.applicationId, 128) ||
    !isNonEmptyString(data.name, 160)
  ) {
    return invalid('INVALID_PAYLOAD', 'Renaming an application requires an applicationId and non-empty name.');
  }
  return { ok: true, value: { applicationId: data.applicationId, name: data.name.trim() } };
}

export function validateComponentSetScopePayload(
  value: unknown,
): ValidationOutcome<ComponentSetScopePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['componentId', 'scope', 'applicationId']) ||
    !isNonEmptyString(data.componentId, 128) ||
    (data.scope !== 'global' && data.scope !== 'local')
  ) {
    return invalid('INVALID_PAYLOAD', 'Updating component scope requires a componentId and scope ("global" or "local").');
  }
  if (data.scope === 'local' && !isNonEmptyString(data.applicationId, 128)) {
    return invalid('INVALID_PAYLOAD', 'Local components require an owning applicationId.');
  }
  if (data.applicationId !== undefined && !isNonEmptyString(data.applicationId, 128)) {
    return invalid('INVALID_PAYLOAD', 'Component applicationId must be a non-empty string when provided.');
  }
  return {
    ok: true,
    value: {
      componentId: data.componentId,
      scope: data.scope,
      ...(data.scope === 'local' && typeof data.applicationId === 'string' ? { applicationId: data.applicationId } : {}),
    },
  };
}

export function validateComponentCreatePayload(
  value: unknown,
): ValidationOutcome<ComponentCreatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['component']) || !isComponentDefinitionData(data.component)) {
    return invalid('INVALID_PAYLOAD', 'Component creation requires a complete valid component definition.');
  }
  return { ok: true, value: { component: data.component } };
}

export function validateDocumentSetBackgroundPayload(
  value: unknown,
): ValidationOutcome<DocumentSetBackgroundPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['background']) ||
    typeof data.background !== 'string' ||
    data.background.length > 128
  ) {
    return invalid('INVALID_PAYLOAD', 'Document background update requires a valid background color string.');
  }
  return { ok: true, value: { background: data.background } };
}

export function validateDocumentSetSizePayload(
  value: unknown,
): ValidationOutcome<DocumentSetSizePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['width', 'height', 'heightMode', 'minHeight', 'coalesceKey']) ||
    !isFiniteNumber(data.width) ||
    !isFiniteNumber(data.height) ||
    data.width < MIN_DOCUMENT_DIMENSION ||
    data.width > MAX_DOCUMENT_DIMENSION ||
    data.height < MIN_DOCUMENT_DIMENSION ||
    data.height > MAX_DOCUMENT_DIMENSION
  ) {
    return invalid(
      'INVALID_PAYLOAD',
      `Document size update requires finite width and height between ${MIN_DOCUMENT_DIMENSION} and ${MAX_DOCUMENT_DIMENSION}.`,
    );
  }
  if (data.heightMode !== undefined && data.heightMode !== 'fixed' && data.heightMode !== 'auto') {
    return invalid('INVALID_PAYLOAD', 'Document heightMode must be either "fixed" or "auto".');
  }
  if (
    data.minHeight !== undefined &&
    (!isFiniteNumber(data.minHeight) || data.minHeight < MIN_DOCUMENT_DIMENSION || data.minHeight > MAX_DOCUMENT_DIMENSION)
  ) {
    return invalid(
      'INVALID_PAYLOAD',
      `Document minHeight must be a finite number between ${MIN_DOCUMENT_DIMENSION} and ${MAX_DOCUMENT_DIMENSION}.`,
    );
  }
  if (data.coalesceKey !== undefined && !isNonEmptyString(data.coalesceKey, 128)) {
    return invalid('INVALID_PAYLOAD', 'Document size coalesceKey must be a non-empty string when provided.');
  }
  return {
    ok: true,
    value: {
      width: Math.round(data.width),
      height: Math.round(data.height),
      ...(data.heightMode !== undefined ? { heightMode: data.heightMode } : {}),
      ...(data.minHeight !== undefined ? { minHeight: Math.round(data.minHeight) } : {}),
      ...(data.coalesceKey !== undefined ? { coalesceKey: data.coalesceKey } : {}),
    },
  };
}

export function validateComponentSyncDocumentPayload(
  value: unknown,
): ValidationOutcome<ComponentSyncDocumentPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['componentId', 'document', 'animations', 'stateMachines', 'updatedAt', 'expectedUpdatedAt', 'expectedMasterDocument']) ||
    !isNonEmptyString(data.componentId) ||
    !isFolioDocumentData(data.document) ||
    !isIsoTimestamp(data.updatedAt) ||
    !isIsoTimestamp(data.expectedUpdatedAt) ||
    !isFolioDocumentData(data.expectedMasterDocument) ||
    (data.animations !== undefined && (!Array.isArray(data.animations) || data.animations.length > 100 || !data.animations.every(isAnimationClip))) ||
    (data.stateMachines !== undefined && !isAnimationStateMachineList(data.stateMachines, STATE_MACHINE_LIMITS.MAX_MACHINES_PER_OWNER))
  ) {
    return invalid('INVALID_PAYLOAD', 'Component sync requires a valid component ID, document, and optimistic concurrency guard.');
  }
  return {
    ok: true,
    value: {
      componentId: data.componentId,
      document: data.document,
      ...(data.animations !== undefined ? { animations: data.animations } : {}),
      ...(data.stateMachines !== undefined ? { stateMachines: data.stateMachines } : {}),
      updatedAt: data.updatedAt,
      expectedUpdatedAt: data.expectedUpdatedAt,
      expectedMasterDocument: data.expectedMasterDocument,
    },
  };
}

export function validateComponentRenamePayload(
  value: unknown,
): ValidationOutcome<ComponentRenamePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['componentId', 'name', 'expectedUpdatedAt', 'expectedMasterDocument']) ||
    !isNonEmptyString(data.componentId) ||
    !isNonEmptyString(data.name, 512) ||
    !isIsoTimestamp(data.expectedUpdatedAt) ||
    !isFolioDocumentData(data.expectedMasterDocument)
  ) {
    return invalid('INVALID_PAYLOAD', 'Component rename requires a valid component ID, non-empty name, and concurrency guard.');
  }
  return {
    ok: true,
    value: {
      componentId: data.componentId,
      name: data.name.trim(),
      expectedUpdatedAt: data.expectedUpdatedAt,
      expectedMasterDocument: data.expectedMasterDocument,
    },
  };
}

export function validateComponentDeletePayload(
  value: unknown,
): ValidationOutcome<ComponentDeletePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['componentId', 'expectedUpdatedAt', 'expectedMasterDocument']) ||
    !isNonEmptyString(data.componentId) ||
    !isIsoTimestamp(data.expectedUpdatedAt) ||
    !isFolioDocumentData(data.expectedMasterDocument)
  ) {
    return invalid('INVALID_PAYLOAD', 'Component deletion requires a valid component ID and concurrency guard.');
  }
  return {
    ok: true,
    value: {
      componentId: data.componentId,
      expectedUpdatedAt: data.expectedUpdatedAt,
      expectedMasterDocument: data.expectedMasterDocument,
    },
  };
}

export function validateComponentUpdateContractPayload(
  value: unknown,
): ValidationOutcome<ComponentUpdateContractPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['componentId', 'variants', 'slots', 'nodeLogicEnabled', 'expectedUpdatedAt', 'expectedMasterDocument']) ||
    !isNonEmptyString(data.componentId) ||
    !isIsoTimestamp(data.expectedUpdatedAt) ||
    !isFolioDocumentData(data.expectedMasterDocument) ||
    (data.variants === undefined && data.slots === undefined && data.nodeLogicEnabled === undefined)
  ) {
    return invalid('INVALID_PAYLOAD', 'Component contract update requires a component ID, contract changes, and concurrency guard.');
  }
  const masterNodesById = new Map(data.expectedMasterDocument.nodes.map((node) => [node.id, node]));
  if (data.variants !== undefined && !isComponentVariantsList(data.variants, masterNodesById)) {
    return invalid('INVALID_PAYLOAD', 'Component variants must be valid and compatible with existing master nodes.');
  }
  if (data.slots !== undefined && !isComponentSlotsList(data.slots, masterNodesById)) {
    return invalid('INVALID_PAYLOAD', 'Component slots must be valid and compatible with existing master nodes.');
  }
  if (data.nodeLogicEnabled !== undefined && typeof data.nodeLogicEnabled !== 'boolean') {
    return invalid('INVALID_PAYLOAD', 'Component nodeLogicEnabled flag must be a boolean.');
  }
  return {
    ok: true,
    value: {
      componentId: data.componentId,
      ...(data.variants !== undefined ? { variants: data.variants as ComponentUpdateContractPayload['variants'] } : {}),
      ...(data.slots !== undefined ? { slots: data.slots as ComponentUpdateContractPayload['slots'] } : {}),
      ...(data.nodeLogicEnabled !== undefined ? { nodeLogicEnabled: data.nodeLogicEnabled } : {}),
      expectedUpdatedAt: data.expectedUpdatedAt,
      expectedMasterDocument: data.expectedMasterDocument,
    },
  };
}
