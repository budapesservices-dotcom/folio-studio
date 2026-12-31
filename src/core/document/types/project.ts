import type { AnimationClip, CustomEasingPreset } from './animation';
import type { ComponentDefinition, DesignTokenCollection } from './componentsAndTokens';
import type { LogicFramePreset, LogicGraph } from './logic';
import type { FolioDocument } from './nodes';
import type { AnimationStateMachine } from './stateMachine';
import type { PrototypeScopeAST } from './prototype';

export const FOLIO_FORMAT = 'folio-project' as const;
export const FOLIO_LEGACY_FORMAT_VERSION = 1 as const;
export const FOLIO_FORMAT_VERSION = 2 as const;

export interface ProjectMetadata {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface FolioApplication {
  id: string;
  name: string;
  slug: string;
  basePath: string;
}

export interface FolioPage {
  id: string;
  name: string;
  route: string;
  /** Optional owning application ID for multi-application projects. */
  applicationId?: string;
  /** Canonical per-page prototype interaction data, independent of editor UI memory. */
  prototypeScope?: PrototypeScopeAST;
  document: FolioDocument;
}

export type AssetProvenanceProvider = 'pexels' | 'unsplash' | 'pixabay' | 'wikimedia-commons';

/**
 * Immutable-at-import snapshot of the origin and reuse terms for third-party media.
 * This is provenance evidence, not a warranty that the asset has no other rights restrictions.
 */
export interface AssetProvenance {
  provider: AssetProvenanceProvider;
  providerAssetId: string;
  sourceUrl: string;
  assetPageUrl: string;
  creatorName?: string;
  creatorUrl?: string;
  licenseName: string;
  licenseUrl: string;
  licenseVersion?: string;
  attributionText: string;
  attributionRequired: boolean;
  apiGuidelinesUrl?: string;
  retrievedAt: string;
}

export interface AssetReference {
  id: string;
  name: string;
  kind: 'image' | 'video' | 'font' | 'file';
  mimeType: string;
  source: string;
  createdAt: string;
  /** Optional SHA-256 content hash for deduplicated IndexedDB binary blob storage. */
  sha256?: string;
  /** Optional decoded binary byte length. */
  byteLength?: number;
  /** Optional natural pixel width/height for image and video assets. */
  width?: number;
  height?: number;
  /** Optional playback duration in seconds for video assets. */
  durationSec?: number;
  /** Import-time creator, source, and license snapshot for third-party media. */
  provenance?: AssetProvenance;
}

/** Legacy single-document project accepted only at migration boundaries. */
export interface FolioProjectV1 {
  format: typeof FOLIO_FORMAT;
  formatVersion: typeof FOLIO_LEGACY_FORMAT_VERSION;
  appVersion: string;
  metadata: ProjectMetadata;
  document: FolioDocument;
}

export type CodeMappingCategory = 'generated' | 'mapped' | 'custom' | 'extension';
export type CodeModuleLanguage = 'html' | 'css' | 'tsx' | 'ts' | 'js';

/**
 * Developer-authored custom code or node/page extension stored inside the
 * unified `.flop` v2 project. Visual edits never overwrite custom or extension
 * modules, and stable IDs (`targetNodeId`, `targetPageId`) anchor extensions
 * safely across visual hierarchy updates.
 */
export interface CodeModuleRecord {
  id: string;
  path: string;
  language: CodeModuleLanguage;
  mapping: 'custom' | 'extension';
  content: string;
  targetNodeId?: string;
  targetPageId?: string;
  description?: string;
  updatedAt: string;
}

/** Unified native project. All workspace content belongs to this aggregate. */
export interface FolioProjectV2 {
  format: typeof FOLIO_FORMAT;
  formatVersion: typeof FOLIO_FORMAT_VERSION;
  appVersion: string;
  metadata: ProjectMetadata;
  activePageId: string;
  pages: FolioPage[];
  components: ComponentDefinition[];
  logicGraphs: LogicGraph[];
  assets: AssetReference[];
  /** Optional project-level Design Tokens & Theme definitions. */
  designTokens?: DesignTokenCollection;
  /** Optional developer-authored Custom & Extension code modules. */
  codeModules?: CodeModuleRecord[];
  /** Optional Motion & Animation timeline clips anchored to pages & stable node IDs. */
  animations?: AnimationClip[];
  /** Optional Native Animation State Machines (Phase 2E) anchored to pages & clips. */
  stateMachines?: AnimationStateMachine[];
  /** Optional reusable custom easing curves saved from the Motion Graph Editor. */
  customEasings?: CustomEasingPreset[];
  /** Optional reusable Smart Logic Frame presets saved by the user. */
  logicFramePresets?: LogicFramePreset[];
  /** Optional multi-application manifest inside a unified `.flop` v2 project. */
  applications?: FolioApplication[];
  /** Optional currently active application ID when `applications` is defined. */
  activeApplicationId?: string;
}

/** Current project alias used by the editor, persistence and file I/O. */
export type FolioProject = FolioProjectV2;
