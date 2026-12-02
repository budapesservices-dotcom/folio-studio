import {
  recoverLegacyBoneTracksOnRawClips,
  type BoneAnimationRecoveryEntry,
  type BoneAnimationRecoveryReport,
} from './boneAnimationModel';
import {
  createEmptyStateMachineRecoveryReport,
  recoverLegacyStateMachinesOnRawProject,
  type StateMachineRecoveryReport,
} from './stateMachineModel';
import {
  sanitizeLogicNodeDataRecord,
  sanitizeNetworkSettingsForPersistence,
} from './networkSecrets';
import {
  FOLIO_FORMAT,
  FOLIO_FORMAT_VERSION,
  type FolioProject,
  type FolioProjectV1,
} from './types';
import { requireValidProject, requireValidProjectV1 } from './validation';

/**
 * Wrap a valid single-document v1 project in the unified v2 aggregate.
 * The legacy document ID, geometry, layers and styling are preserved.
 */
export function migrateProjectV1ToV2(input: FolioProjectV1): FolioProject {
  const legacy = requireValidProjectV1(input);
  const legacyProjectFields = { ...(input as unknown as Record<string, unknown>) };
  delete legacyProjectFields.document;
  const pageId = 'page-main';

  return {
    // Preserve v1 extension fields that this version does not interpret.
    ...legacyProjectFields,
    format: FOLIO_FORMAT,
    formatVersion: FOLIO_FORMAT_VERSION,
    appVersion: legacy.appVersion,
    metadata: { ...legacy.metadata },
    activePageId: pageId,
    pages: [{
      id: pageId,
      name: 'Main Page',
      route: '/',
      document: {
        ...legacy.document,
        name: 'Main Page',
        nodes: legacy.document.nodes.map((node) => ({ ...node })),
      },
    }],
    components: [],
    logicGraphs: [],
    assets: [],
  };
}

function sanitizeRawLogicNodesArray(rawNodes: unknown): { readonly nodes: unknown; readonly mutated: boolean } {
  if (!Array.isArray(rawNodes)) return { nodes: rawNodes, mutated: false };
  let nodesMutated = false;
  const mappedNodes = rawNodes.map((nodeEntry) => {
    if (typeof nodeEntry !== 'object' || nodeEntry === null || Array.isArray(nodeEntry)) {
      return nodeEntry;
    }
    const nodeRecord = nodeEntry as Record<string, unknown>;
    const nodeType = typeof nodeRecord.type === 'string' ? nodeRecord.type : '';
    const nodeData = nodeRecord.data;
    if (typeof nodeData !== 'object' || nodeData === null || Array.isArray(nodeData)) {
      return nodeEntry;
    }
    const cleanData = sanitizeLogicNodeDataRecord(nodeType, nodeData as Record<string, unknown>);
    if (cleanData === nodeData) return nodeEntry;
    nodesMutated = true;
    return { ...nodeRecord, data: cleanData };
  });
  return nodesMutated ? { nodes: mappedNodes, mutated: true } : { nodes: rawNodes, mutated: false };
}

function normalizeLegacyNetworkSettingsOnGraphs(
  candidate: Record<string, unknown>,
): Record<string, unknown> {
  let mutated = false;
  let nextGraphs = candidate.logicGraphs;

  if (Array.isArray(candidate.logicGraphs)) {
    let graphsMutated = false;
    const mappedGraphs = candidate.logicGraphs.map((entry) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const graphRecord = entry as Record<string, unknown>;
      let graphMutated = false;
      let nextSettings = graphRecord.networkSettings;

      if (
        typeof nextSettings === 'object'
        && nextSettings !== null
        && !Array.isArray(nextSettings)
      ) {
        const settingsRecord = nextSettings as Record<string, unknown>;
        const sanitized = sanitizeNetworkSettingsForPersistence(settingsRecord);
        const hasExtraKeys = Object.keys(settingsRecord).some(
          (key) => key !== 'baseUrl' && key !== 'globalHeaders' && key !== 'authSecretRef',
        );
        if (
          hasExtraKeys
          || sanitized.baseUrl !== settingsRecord.baseUrl
          || sanitized.globalHeaders !== settingsRecord.globalHeaders
          || sanitized.authSecretRef !== settingsRecord.authSecretRef
        ) {
          nextSettings = sanitized;
          graphMutated = true;
        }
      }

      const nodesRes = sanitizeRawLogicNodesArray(graphRecord.nodes);
      if (nodesRes.mutated) {
        graphMutated = true;
      }

      if (!graphMutated) return entry;
      graphsMutated = true;
      return {
        ...graphRecord,
        ...(nextSettings !== undefined ? { networkSettings: nextSettings } : {}),
        ...(nodesRes.nodes !== undefined ? { nodes: nodesRes.nodes } : {}),
      };
    });
    if (graphsMutated) {
      nextGraphs = mappedGraphs;
      mutated = true;
    }
  }

  let nextPresets = candidate.logicFramePresets;
  if (Array.isArray(candidate.logicFramePresets)) {
    let presetsMutated = false;
    const mappedPresets = candidate.logicFramePresets.map((presetEntry) => {
      if (typeof presetEntry !== 'object' || presetEntry === null || Array.isArray(presetEntry)) {
        return presetEntry;
      }
      const presetRecord = presetEntry as Record<string, unknown>;
      const nodesRes = sanitizeRawLogicNodesArray(presetRecord.nodes);
      if (!nodesRes.mutated) return presetEntry;
      presetsMutated = true;
      return {
        ...presetRecord,
        nodes: nodesRes.nodes,
      };
    });
    if (presetsMutated) {
      nextPresets = mappedPresets;
      mutated = true;
    }
  }

  if (!mutated) return candidate;
  return {
    ...candidate,
    ...(nextGraphs !== candidate.logicGraphs ? { logicGraphs: nextGraphs } : {}),
    ...(nextPresets !== candidate.logicFramePresets ? { logicFramePresets: nextPresets } : {}),
  };
}

export interface ProjectMigrationOptions {
  /** When false (e.g. passive Project Library listing), avoids recording into the active diagnostics registry. Defaults to true. */
  readonly recordDiagnostics?: boolean;
}

export interface ProjectMigrationResult {
  readonly project: FolioProject;
  readonly mutated: boolean;
  readonly boneAnimationRecovery: BoneAnimationRecoveryReport;
  readonly stateMachineRecovery: StateMachineRecoveryReport;
}

const EMPTY_BONE_RECOVERY_REPORT: BoneAnimationRecoveryReport = Object.freeze({
  entries: Object.freeze([]),
  discardedTrackCount: 0,
  preservedValidTrackCount: 0,
  mutated: false,
});

const EMPTY_STATE_MACHINE_RECOVERY_REPORT: StateMachineRecoveryReport = Object.freeze(
  createEmptyStateMachineRecoveryReport(),
);

const MAX_RECORDED_RECOVERY_PROJECTS = 32;
const projectRecoveryReportsByProjectId = new Map<string, BoneAnimationRecoveryReport>();
const projectStateMachineRecoveryByProjectId = new Map<string, StateMachineRecoveryReport>();

/** Records a project's latest migration/recovery report so Folio's existing Diagnostics system can surface it. */
export function recordProjectRecoveryReport(
  projectId: string,
  report: BoneAnimationRecoveryReport,
): void {
  if (!projectId) return;
  if (report.entries.length === 0 && !report.mutated) {
    return;
  }
  if (projectRecoveryReportsByProjectId.size >= MAX_RECORDED_RECOVERY_PROJECTS) {
    const oldestKey = projectRecoveryReportsByProjectId.keys().next().value;
    if (oldestKey !== undefined) {
      projectRecoveryReportsByProjectId.delete(oldestKey);
    }
  }
  projectRecoveryReportsByProjectId.set(projectId, {
    ...report,
    recordedAtIso: report.recordedAtIso ?? new Date().toISOString(),
  });
}

/** Records a project's latest State Machine recovery report for Diagnostics. */
export function recordStateMachineRecoveryReport(
  projectId: string,
  report: StateMachineRecoveryReport,
): void {
  if (!projectId) return;
  if (!report.recovered && report.notices.length === 0) return;
  if (projectStateMachineRecoveryByProjectId.size >= MAX_RECORDED_RECOVERY_PROJECTS) {
    const oldestKey = projectStateMachineRecoveryByProjectId.keys().next().value;
    if (oldestKey !== undefined) {
      projectStateMachineRecoveryByProjectId.delete(oldestKey);
    }
  }
  projectStateMachineRecoveryByProjectId.set(projectId, report);
}

/** Reads the latest recorded bone animation recovery report for `projectId` (used by `studioProfiler`). */
export function getProjectRecoveryReport(projectId: string): BoneAnimationRecoveryReport | null {
  return projectRecoveryReportsByProjectId.get(projectId) ?? null;
}

/** Reads the latest recorded state machine recovery report for `projectId` (used by `studioProfiler`). */
export function getStateMachineRecoveryReport(projectId: string): StateMachineRecoveryReport | null {
  return projectStateMachineRecoveryByProjectId.get(projectId) ?? null;
}

/** Marks a previously recorded recovery report as durably persisted back to local storage. */
export function markProjectRecoveryPersisted(projectId: string): void {
  const existing = projectRecoveryReportsByProjectId.get(projectId);
  if (!existing) return;
  projectRecoveryReportsByProjectId.set(projectId, {
    ...existing,
    persistedToStorage: true,
  });
}

/** Clears recorded recovery diagnostics for `projectId` (or all projects when omitted). */
export function clearProjectRecoveryReport(projectId?: string): void {
  if (projectId === undefined) {
    projectRecoveryReportsByProjectId.clear();
    projectStateMachineRecoveryByProjectId.clear();
  } else {
    projectRecoveryReportsByProjectId.delete(projectId);
    projectStateMachineRecoveryByProjectId.delete(projectId);
  }
}

function recoverLegacyBoneAnimations(
  candidate: Record<string, unknown>,
): { readonly candidate: Record<string, unknown>; readonly report: BoneAnimationRecoveryReport } {
  let mutated = false;
  const entries: BoneAnimationRecoveryEntry[] = [];
  let discardedTrackCount = 0;
  let preservedValidTrackCount = 0;

  const pageRigsById = new Map<string, unknown>();
  if (Array.isArray(candidate.pages)) {
    for (const rawPage of candidate.pages) {
      if (typeof rawPage !== 'object' || rawPage === null || Array.isArray(rawPage)) continue;
      const pageRecord = rawPage as Record<string, unknown>;
      if (typeof pageRecord.id !== 'string') continue;
      const doc = pageRecord.document;
      if (typeof doc === 'object' && doc !== null && !Array.isArray(doc)) {
        pageRigsById.set(pageRecord.id, (doc as Record<string, unknown>).rigs);
      } else {
        pageRigsById.set(pageRecord.id, undefined);
      }
    }
  }

  let nextAnimations = candidate.animations;
  if (Array.isArray(candidate.animations)) {
    const recoveredPageClips = recoverLegacyBoneTracksOnRawClips(
      candidate.animations,
      (clip) => (typeof clip.pageId === 'string' ? pageRigsById.get(clip.pageId) : undefined),
      {
        scope: 'page',
        resolveOwnerId: (clip) => (typeof clip.pageId === 'string' ? clip.pageId : 'unknown-page'),
      },
    );
    entries.push(...recoveredPageClips.entries);
    discardedTrackCount += recoveredPageClips.discardedTrackCount;
    preservedValidTrackCount += recoveredPageClips.preservedValidTrackCount;
    if (recoveredPageClips.mutated) {
      nextAnimations = recoveredPageClips.clips;
      mutated = true;
    }
  }

  let nextComponents = candidate.components;
  if (Array.isArray(candidate.components)) {
    let componentsMutated = false;
    const mappedComponents = candidate.components.map((rawComp, compIndex) => {
      if (typeof rawComp !== 'object' || rawComp === null || Array.isArray(rawComp)) {
        return rawComp;
      }
      const compRecord = rawComp as Record<string, unknown>;
      if (!Array.isArray(compRecord.animations)) return rawComp;
      const compId =
        typeof compRecord.id === 'string' && compRecord.id.trim().length > 0
          ? compRecord.id
          : `component-${compIndex + 1}`;
      const doc = compRecord.document;
      const compRigs =
        typeof doc === 'object' && doc !== null && !Array.isArray(doc)
          ? (doc as Record<string, unknown>).rigs
          : undefined;
      const recoveredCompClips = recoverLegacyBoneTracksOnRawClips(
        compRecord.animations,
        () => compRigs,
        {
          scope: 'component',
          resolveOwnerId: () => compId,
        },
      );
      entries.push(...recoveredCompClips.entries);
      discardedTrackCount += recoveredCompClips.discardedTrackCount;
      preservedValidTrackCount += recoveredCompClips.preservedValidTrackCount;
      if (!recoveredCompClips.mutated) return rawComp;
      componentsMutated = true;
      return {
        ...compRecord,
        animations: recoveredCompClips.clips,
      };
    });
    if (componentsMutated) {
      nextComponents = mappedComponents;
      mutated = true;
    }
  }

  const report: BoneAnimationRecoveryReport =
    mutated || entries.length > 0
      ? {
          entries,
          discardedTrackCount,
          preservedValidTrackCount,
          mutated,
          recordedAtIso: new Date().toISOString(),
        }
      : EMPTY_BONE_RECOVERY_REPORT;

  if (!mutated) {
    return { candidate, report };
  }
  return {
    candidate: {
      ...candidate,
      ...(nextAnimations !== candidate.animations ? { animations: nextAnimations } : {}),
      ...(nextComponents !== candidate.components ? { components: nextComponents } : {}),
    },
    report,
  };
}

/**
 * Normalize any supported native project version to the current v2 schema and return
 * a structured migration & bone-animation recovery report for durability and diagnostics.
 */
export function migrateProjectToV2WithReport(
  input: unknown,
  options: ProjectMigrationOptions = {},
): ProjectMigrationResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('The file does not contain a Folio project object.');
  }

  const version = (input as { formatVersion?: unknown }).formatVersion;
  if (version === 1) {
    return {
      project: migrateProjectV1ToV2(input as FolioProjectV1),
      mutated: true,
      boneAnimationRecovery: EMPTY_BONE_RECOVERY_REPORT,
      stateMachineRecovery: EMPTY_STATE_MACHINE_RECOVERY_REPORT,
    };
  }
  if (version === FOLIO_FORMAT_VERSION) {
    const rawRecord = input as Record<string, unknown>;
    const afterNetwork = normalizeLegacyNetworkSettingsOnGraphs(rawRecord);
    let mutated = afterNetwork !== rawRecord;
    const boneRecovery = recoverLegacyBoneAnimations(afterNetwork);
    let candidate = boneRecovery.candidate;
    if (boneRecovery.report.mutated) {
      mutated = true;
    }
    const smRecovery = recoverLegacyStateMachinesOnRawProject(candidate);
    if (smRecovery.project !== candidate) {
      candidate = smRecovery.project as Record<string, unknown>;
      mutated = true;
    }
    if (Array.isArray(candidate.pages) && candidate.pages.length > 0) {
      const activePageExists = candidate.pages.some(
        (page) => typeof page === 'object' && page !== null &&
          (page as { id?: unknown }).id === candidate.activePageId,
      );
      if (!activePageExists) {
        const firstPage = candidate.pages[0] as { id?: unknown };
        if (typeof firstPage?.id === 'string') {
          candidate = { ...candidate, activePageId: firstPage.id };
          mutated = true;
        }
      }
    }
    const project = requireValidProject(candidate);
    if (options.recordDiagnostics !== false && boneRecovery.report.entries.length > 0) {
      recordProjectRecoveryReport(project.metadata.id, boneRecovery.report);
    }
    if (options.recordDiagnostics !== false && smRecovery.report.recovered) {
      recordStateMachineRecoveryReport(project.metadata.id, smRecovery.report);
    }
    return {
      project,
      mutated,
      boneAnimationRecovery: boneRecovery.report,
      stateMachineRecovery: smRecovery.report,
    };
  }

  throw new Error(`Unsupported .flop format version: ${String(version)}.`);
}

/** Normalize any supported native project version to the current v2 schema. */
export function migrateProjectToV2(input: unknown): FolioProject {
  return migrateProjectToV2WithReport(input).project;
}
