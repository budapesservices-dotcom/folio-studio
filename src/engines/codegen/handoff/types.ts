import type { A11yQuickFix } from '../a11yAudit';
import type { CodeOutputTarget, CompiledCodeFile } from '../types';

export type ExportCodeProfile = 'studio-synced' | 'clean-production';

export type ReadinessCategory =
  | 'accessibility'
  | 'naming'
  | 'assets'
  | 'runtime'
  | 'tokens';

export type ReadinessSeverity = 'blocker' | 'warning' | 'info' | 'pass';

export interface ExportReadinessItem {
  readonly id: string;
  readonly category: ReadinessCategory;
  readonly severity: ReadinessSeverity;
  readonly title: string;
  readonly message: string;
  readonly detail?: string;
  readonly pageId?: string;
  readonly pageName?: string;
  readonly nodeId?: string;
  readonly nodeName?: string;
  readonly a11yFix?: A11yQuickFix;
}

export interface ExportReadinessCategorySummary {
  readonly category: ReadinessCategory;
  readonly label: string;
  readonly blockerCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
  readonly passedCount: number;
}

export interface ExportReadinessReport {
  readonly status: 'ready' | 'warnings' | 'needs-attention';
  readonly pageCount: number;
  readonly componentCount: number;
  readonly blockerCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
  readonly passedCount: number;
  readonly fixableA11yCount: number;
  readonly tokenCoveragePercent: number;
  readonly boundPropertyCount: number;
  readonly bindablePropertyCount: number;
  readonly categories: readonly ExportReadinessCategorySummary[];
  readonly items: readonly ExportReadinessItem[];
}

export interface ExportReadinessAuditOptions {
  readonly themeId?: string;
  readonly target?: CodeOutputTarget;
}

export interface RuntimeAnchorAnalysis {
  readonly requiredNodeIds: ReadonlySet<string>;
  readonly hasAnyDynamicAnchor: boolean;
}

export interface HandoffArtifactBundle {
  readonly tokensJsonFile: CompiledCodeFile;
  readonly handoffMarkdownFile: CompiledCodeFile;
}
