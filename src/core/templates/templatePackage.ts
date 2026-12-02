import type {
  AnimationClip,
  AnimationStateMachine,
  AssetReference,
  ComponentDefinition,
  DesignNode,
  FolioPage,
  LogicGraph,
  RigDefinition,
} from '../document/types';

export const TEMPLATE_PACKAGE_FORMAT = 'folio-template' as const;
export const TEMPLATE_PACKAGE_SCHEMA_VERSION = 1 as const;

export const TEMPLATE_KINDS = ['page', 'component', 'node', 'animation', 'bundle'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

export type TemplateOwnerType = 'admin' | 'community';
export type TemplatePublication =
  | 'private'
  | 'official'
  | 'shop-draft'
  | 'shop-pending'
  | 'shop-published';
export type TemplatePublishChannel = 'official' | 'shop';

export interface TemplatePackageMetadata {
  readonly name: string;
  readonly author: string;
  /** Calendar date selected by the author, serialized as YYYY-MM-DD. */
  readonly releaseDate: string;
  readonly kind: TemplateKind;
  readonly description?: string;
}

export interface TemplatePackageContent {
  readonly pages?: FolioPage[];
  readonly components?: ComponentDefinition[];
  /** Standalone visual nodes or a selected node group. */
  readonly nodes?: DesignNode[];
  readonly logicGraphs?: LogicGraph[];
  readonly animations?: AnimationClip[];
  readonly stateMachines?: AnimationStateMachine[];
  readonly rigs?: RigDefinition[];
  readonly assets?: AssetReference[];
}

export interface TemplatePackageManifest {
  readonly pageCount: number;
  readonly componentCount: number;
  readonly nodeCount: number;
  readonly logicGraphCount: number;
  readonly logicNodeCount: number;
  readonly animationCount: number;
  readonly stateMachineCount: number;
  readonly rigCount: number;
  readonly assetCount: number;
}

export interface TemplatePackageDraft {
  /** Increases whenever the author saves a change. */
  readonly revision: number;
  readonly metadata: TemplatePackageMetadata;
  readonly manifest: TemplatePackageManifest;
  readonly content: TemplatePackageContent;
  readonly updatedAt: string;
}

export interface TemplatePublishedVersion {
  readonly version: string;
  readonly revision: number;
  readonly channel: TemplatePublishChannel;
  readonly publishedAt: string;
  readonly metadata: TemplatePackageMetadata;
  readonly manifest: TemplatePackageManifest;
  readonly content: TemplatePackageContent;
}

/**
 * One permanent template identity. Draft edits never replace published snapshots;
 * publishing adds a version to this same record instead of creating a duplicate.
 */
export interface TemplatePackageRecord {
  readonly format: typeof TEMPLATE_PACKAGE_FORMAT;
  readonly schemaVersion: typeof TEMPLATE_PACKAGE_SCHEMA_VERSION;
  readonly id: string;
  readonly ownerType: TemplateOwnerType;
  readonly publication: TemplatePublication;
  readonly currentVersion: string | null;
  readonly publishedRevision: number | null;
  readonly draft: TemplatePackageDraft;
  readonly versions: TemplatePublishedVersion[];
  readonly createdAt: string;
}

export interface CreateTemplatePackageInput {
  readonly ownerType: TemplateOwnerType;
  readonly metadata: TemplatePackageMetadata;
  readonly content: TemplatePackageContent;
}

export interface TemplatePackageCreateOptions {
  readonly id?: string;
  readonly now?: string;
}

const CONTENT_ARRAY_KEYS = [
  'pages',
  'components',
  'nodes',
  'logicGraphs',
  'animations',
  'stateMachines',
  'rigs',
  'assets',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isReleaseDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function cloneContent(content: TemplatePackageContent): TemplatePackageContent {
  return structuredClone(content);
}

function assertMetadata(metadata: unknown): asserts metadata is TemplatePackageMetadata {
  if (!isRecord(metadata)) throw new Error('Template metadata must be an object.');
  if (typeof metadata.name !== 'string' || metadata.name.trim().length === 0 || metadata.name.length > 120) {
    throw new Error('Template name must contain 1–120 characters.');
  }
  if (typeof metadata.author !== 'string' || metadata.author.trim().length === 0 || metadata.author.length > 80) {
    throw new Error('Template author must contain 1–80 characters.');
  }
  if (!isReleaseDate(metadata.releaseDate)) {
    throw new Error('Template release date must be a valid YYYY-MM-DD date.');
  }
  if (!(TEMPLATE_KINDS as readonly unknown[]).includes(metadata.kind)) {
    throw new Error('Template kind is not supported.');
  }
  if (metadata.description !== undefined &&
      (typeof metadata.description !== 'string' || metadata.description.length > 600)) {
    throw new Error('Template description must contain no more than 600 characters.');
  }
}

function assertContent(content: unknown, kind: TemplateKind): asserts content is TemplatePackageContent {
  if (!isRecord(content)) throw new Error('Template content must be an object.');

  for (const key of CONTENT_ARRAY_KEYS) {
    const value = content[key];
    if (value === undefined) continue;
    if (!Array.isArray(value)) throw new Error(`Template content "${key}" must be an array.`);
    if (value.length > 50_000) throw new Error(`Template content "${key}" exceeds the item limit.`);
    if (value.some((item) => !isRecord(item) || typeof item.id !== 'string' || item.id.length === 0)) {
      throw new Error(`Template content "${key}" contains an invalid item or missing ID.`);
    }
    if (key === 'pages' || key === 'components') {
      for (const item of value as Record<string, unknown>[]) {
        if (!isRecord(item.document) || !Array.isArray(item.document.nodes)) {
          throw new Error(`Template content "${key}" must include a document with a nodes array.`);
        }
        if (item.document.rigs !== undefined && !Array.isArray(item.document.rigs)) {
          throw new Error(`Template content "${key}" contains invalid rig data.`);
        }
        if (key === 'components') {
          if (
            item.animations !== undefined &&
            (!Array.isArray(item.animations) ||
              item.animations.some((clip) => !isRecord(clip) || typeof clip.id !== 'string' || clip.id.length === 0))
          ) {
            throw new Error('Template component contains invalid embedded animation data.');
          }
          if (
            item.stateMachines !== undefined &&
            (!Array.isArray(item.stateMachines) ||
              item.stateMachines.some((sm) => !isRecord(sm) || typeof sm.id !== 'string' || sm.id.length === 0))
          ) {
            throw new Error('Template component contains invalid embedded state machine data.');
          }
        }
      }
    }
    if (key === 'logicGraphs') {
      for (const item of value as Record<string, unknown>[]) {
        if (!Array.isArray(item.nodes)) {
          throw new Error('Template Logic Graphs must include a nodes array.');
        }
      }
    }
  }

  const hasItems = CONTENT_ARRAY_KEYS.some((key) => {
    const value = content[key];
    return Array.isArray(value) && value.length > 0;
  });
  if (!hasItems) throw new Error('A template must contain at least one reusable item.');

  const count = (key: (typeof CONTENT_ARRAY_KEYS)[number]) =>
    Array.isArray(content[key]) ? (content[key] as unknown[]).length : 0;

  if (kind === 'page' && count('pages') === 0) {
    throw new Error('A Page template must contain at least one page.');
  }
  if (kind === 'component' && count('components') === 0) {
    throw new Error('A Component template must contain at least one component.');
  }
  if (kind === 'node' && count('nodes') + count('logicGraphs') === 0) {
    throw new Error('A Node template must contain visual nodes or Node Logic graphs.');
  }
  if (kind === 'animation' &&
      count('animations') + count('stateMachines') + count('rigs') === 0) {
    throw new Error('An Animation template must contain an animation, state machine, or rig.');
  }
}

export function deriveTemplateManifest(content: TemplatePackageContent): TemplatePackageManifest {
  const pages = content.pages ?? [];
  const components = content.components ?? [];
  const nodeCount =
    (content.nodes?.length ?? 0) +
    pages.reduce((total, page) => total + page.document.nodes.length, 0) +
    components.reduce((total, component) => total + component.document.nodes.length, 0);
  const logicGraphs = content.logicGraphs ?? [];

  const animationIds = new Set<string>();
  for (const clip of content.animations ?? []) animationIds.add(clip.id);
  for (const component of components) {
    for (const clip of component.animations ?? []) animationIds.add(clip.id);
  }

  const stateMachineIds = new Set<string>();
  for (const machine of content.stateMachines ?? []) stateMachineIds.add(machine.id);
  for (const component of components) {
    for (const machine of component.stateMachines ?? []) stateMachineIds.add(machine.id);
  }

  const rigIds = new Set<string>();
  for (const rig of content.rigs ?? []) rigIds.add(rig.id);
  for (const page of pages) {
    for (const rig of page.document.rigs ?? []) rigIds.add(rig.id);
  }
  for (const component of components) {
    for (const rig of component.document.rigs ?? []) rigIds.add(rig.id);
  }

  return {
    pageCount: pages.length,
    componentCount: components.length,
    nodeCount,
    logicGraphCount: logicGraphs.length,
    logicNodeCount: logicGraphs.reduce((total, graph) => total + graph.nodes.length, 0),
    animationCount: animationIds.size,
    stateMachineCount: stateMachineIds.size,
    rigCount: rigIds.size,
    assetCount: content.assets?.length ?? 0,
  };
}

function createId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ? `tpl-${random}` : `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createTemplatePackage(
  input: CreateTemplatePackageInput,
  options: TemplatePackageCreateOptions = {},
): TemplatePackageRecord {
  assertMetadata(input.metadata);
  assertContent(input.content, input.metadata.kind);
  const now = options.now ?? new Date().toISOString();
  if (!isIsoDateTime(now)) throw new Error('Template creation timestamp must be a valid date-time.');
  const content = cloneContent(input.content);
  const metadata = structuredClone(input.metadata);

  return {
    format: TEMPLATE_PACKAGE_FORMAT,
    schemaVersion: TEMPLATE_PACKAGE_SCHEMA_VERSION,
    id: options.id ?? createId(),
    ownerType: input.ownerType,
    publication: input.ownerType === 'admin' ? 'private' : 'shop-draft',
    currentVersion: null,
    publishedRevision: null,
    draft: {
      revision: 1,
      metadata,
      manifest: deriveTemplateManifest(content),
      content,
      updatedAt: now,
    },
    versions: [],
    createdAt: now,
  };
}

export function saveTemplateDraft(
  record: TemplatePackageRecord,
  metadata: TemplatePackageMetadata,
  content: TemplatePackageContent,
  updatedAt = new Date().toISOString(),
): TemplatePackageRecord {
  requireValidTemplatePackageRecord(record);
  assertMetadata(metadata);
  assertContent(content, metadata.kind);
  if (!isIsoDateTime(updatedAt)) throw new Error('Template update timestamp must be a valid date-time.');

  return {
    ...record,
    // A pending Shop submission is withdrawn when the author changes its draft.
    publication: record.publication === 'shop-pending' ? 'shop-draft' : record.publication,
    draft: {
      revision: record.draft.revision + 1,
      metadata: structuredClone(metadata),
      manifest: deriveTemplateManifest(content),
      content: cloneContent(content),
      updatedAt,
    },
  };
}

export function isTemplateDraftDirty(record: TemplatePackageRecord): boolean {
  return record.publishedRevision === null || record.draft.revision > record.publishedRevision;
}

export function submitTemplateToShop(record: TemplatePackageRecord): TemplatePackageRecord {
  requireValidTemplatePackageRecord(record);
  if (record.ownerType !== 'community') {
    throw new Error('Only community-owned templates can be submitted to FOLIO Shop.');
  }
  if (record.publication !== 'shop-draft' && record.publication !== 'shop-published') {
    throw new Error('This template is not in a state that can be submitted to FOLIO Shop.');
  }
  if (!isTemplateDraftDirty(record)) {
    throw new Error('Save a change before submitting this template again.');
  }
  return { ...record, publication: 'shop-pending' };
}

function nextPatchVersion(currentVersion: string | null): string {
  if (!currentVersion) return '1.0.0';
  const parts = currentVersion.split('.').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isSafeInteger(part) || part < 0)) {
    throw new Error('The current template version is invalid.');
  }
  if (parts[2] === Number.MAX_SAFE_INTEGER) throw new Error('The template patch version limit was reached.');
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

export function publishTemplateVersion(
  record: TemplatePackageRecord,
  channel: TemplatePublishChannel,
  publishedAt = new Date().toISOString(),
): TemplatePackageRecord {
  requireValidTemplatePackageRecord(record);
  if (!isIsoDateTime(publishedAt)) throw new Error('Template publication timestamp must be a valid date-time.');
  if (channel === 'official' && record.ownerType !== 'admin') {
    throw new Error('Only admin-owned templates can be published as official FOLIO templates.');
  }
  if (channel === 'shop' &&
      (record.ownerType !== 'community' || record.publication !== 'shop-pending')) {
    throw new Error('Community templates must be submitted and approved before Shop publication.');
  }
  if (record.publishedRevision === record.draft.revision) return record;

  const version = nextPatchVersion(record.currentVersion);
  const snapshot: TemplatePublishedVersion = {
    version,
    revision: record.draft.revision,
    channel,
    publishedAt,
    metadata: structuredClone(record.draft.metadata),
    manifest: structuredClone(record.draft.manifest),
    content: cloneContent(record.draft.content),
  };

  return {
    ...record,
    publication: channel === 'official' ? 'official' : 'shop-published',
    currentVersion: version,
    publishedRevision: record.draft.revision,
    versions: [...record.versions, snapshot],
  };
}

export function getLatestPublishedTemplateVersion(
  record: TemplatePackageRecord,
): TemplatePublishedVersion | null {
  return record.versions[record.versions.length - 1] ?? null;
}

export function validateTemplatePackageRecord(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) return ['Template package must be an object.'];
  if (value.format !== TEMPLATE_PACKAGE_FORMAT) errors.push('Unsupported template package format.');
  if (value.schemaVersion !== TEMPLATE_PACKAGE_SCHEMA_VERSION) errors.push('Unsupported template package schema version.');
  if (typeof value.id !== 'string' || value.id.trim().length === 0 || value.id.length > 128) {
    errors.push('Template package ID is invalid.');
  }
  if (value.ownerType !== 'admin' && value.ownerType !== 'community') errors.push('Template owner type is invalid.');
  const allowedPublications: readonly string[] = [
    'private',
    'official',
    'shop-draft',
    'shop-pending',
    'shop-published',
  ];
  if (typeof value.publication !== 'string' || !allowedPublications.includes(value.publication)) {
    errors.push('Template publication state is invalid.');
  }
  if (!isIsoDateTime(value.createdAt)) errors.push('Template creation timestamp is invalid.');

  const draft = value.draft;
  if (!isRecord(draft)) {
    errors.push('Template draft is missing.');
  } else {
    try {
      assertMetadata(draft.metadata);
      assertContent(draft.content, (draft.metadata as TemplatePackageMetadata).kind);
      if (!Number.isSafeInteger(draft.revision) || (draft.revision as number) < 1) {
        errors.push('Template draft revision is invalid.');
      }
      if (!isIsoDateTime(draft.updatedAt)) errors.push('Template draft timestamp is invalid.');
      if (isRecord(draft.content)) {
        const expected = deriveTemplateManifest(draft.content as unknown as TemplatePackageContent);
        const manifest = draft.manifest;
        if (!isRecord(manifest) ||
            Object.keys(expected).some((key) => manifest[key] !== expected[key as keyof TemplatePackageManifest])) {
          errors.push('Template draft manifest does not match its content.');
        }
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'Template draft is invalid.');
    }
  }

  if (!Array.isArray(value.versions)) {
    errors.push('Template version history must be an array.');
  } else {
    let previousVersion: string | null = null;
    for (const item of value.versions) {
      if (!isRecord(item)) {
        errors.push('Template version history contains an invalid entry.');
        continue;
      }
      if (typeof item.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(item.version)) {
        errors.push('Template version number is invalid.');
      }
      if (typeof item.revision !== 'number' || !Number.isSafeInteger(item.revision) || item.revision < 1) {
        errors.push('Template published revision is invalid.');
      }
      if (item.channel !== 'official' && item.channel !== 'shop') errors.push('Template version channel is invalid.');
      if (!isIsoDateTime(item.publishedAt)) errors.push('Template version publication timestamp is invalid.');
      try {
        assertMetadata(item.metadata);
        assertContent(item.content, (item.metadata as TemplatePackageMetadata).kind);
        const expected = deriveTemplateManifest(item.content as TemplatePackageContent);
        const manifest = item.manifest;
        if (!isRecord(manifest) ||
            Object.keys(expected).some((key) => manifest[key] !== expected[key as keyof TemplatePackageManifest])) {
          errors.push('Template published manifest does not match its content.');
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'Template published version is invalid.');
      }
      if (typeof item.version === 'string') previousVersion = item.version;
    }
    if (value.currentVersion !== previousVersion) errors.push('Current template version does not match version history.');
  }

  if (value.publishedRevision !== null &&
      (!Number.isSafeInteger(value.publishedRevision) || (value.publishedRevision as number) < 1)) {
    errors.push('Published template revision is invalid.');
  }
  if ((value.versions as unknown[] | undefined)?.length === 0 &&
      (value.currentVersion !== null || value.publishedRevision !== null)) {
    errors.push('An unpublished template cannot have a current published version.');
  }
  if (value.ownerType === 'admin' && typeof value.publication === 'string' && value.publication.startsWith('shop-')) {
    errors.push('Admin-owned templates cannot use community Shop states.');
  }
  if (value.ownerType === 'community' && value.publication === 'official') {
    errors.push('Community-owned templates cannot be published as official FOLIO templates.');
  }
  if (value.publication === 'official' && value.ownerType !== 'admin') {
    errors.push('Official templates must be admin-owned.');
  }
  if (value.publication === 'shop-published' && value.ownerType !== 'community') {
    errors.push('Shop templates must be community-owned.');
  }

  return [...new Set(errors)];
}

export function requireValidTemplatePackageRecord(value: unknown): TemplatePackageRecord {
  const errors = validateTemplatePackageRecord(value);
  if (errors.length > 0) throw new Error(`Invalid template package: ${errors.join(' ')}`);
  return value as TemplatePackageRecord;
}
