import type { AnimationClip } from './animation';
import type { FolioDocument } from './nodes';
import type { AnimationStateMachine } from './stateMachine';
import type { PrototypeScopeAST } from './prototype';

export type ComponentScope = 'global' | 'local';

export interface ComponentVariantOverride {
  fill?: string;
  stroke?: string;
  text?: string;
  visible?: boolean;
}

export interface ComponentVariantOption {
  id: string;
  label: string;
  /** Per master-layer ID overrides applied when this variant option is active. */
  overrides: Record<string, ComponentVariantOverride>;
}

export interface ComponentVariantAxis {
  id: string;
  name: string;
  defaultOptionId: string;
  options: ComponentVariantOption[];
}

export interface ComponentSlotDefinition {
  id: string;
  name: string;
  /** Internal master node ID targeted by this slot. */
  targetNodeId: string;
  description?: string;
  defaultText?: string;
}

export interface ComponentDefinition {
  id: string;
  name: string;
  document: FolioDocument;
  createdAt: string;
  updatedAt: string;
  /** Optional named variant axes defining typed visual/content states. */
  variants?: ComponentVariantAxis[];
  /** Optional named slots enabling structured content insertion on instances. */
  slots?: ComponentSlotDefinition[];
  /** Optional opt-in flag exposing this component inside Node Logic Component nodes. */
  nodeLogicEnabled?: boolean;
  /** Optional Motion Timeline clips authored in Component Canvas so saved instances animate as 1 unified object. */
  animations?: AnimationClip[];
  /** Optional Native Animation State Machines (Phase 2E) scoped to this Component Master. */
  stateMachines?: AnimationStateMachine[];
  /** Canonical component-scoped prototype interaction data (state deltas only). */
  prototypeScope?: PrototypeScopeAST;
  /** Project-wide Global component (default) or application-scoped Local component. */
  scope?: ComponentScope;
  /** Owning application ID when scope === 'local'. */
  applicationId?: string;
}

export type DesignTokenLayer = 'primitive' | 'semantic';
export type DesignTokenCategory = 'color' | 'spacing' | 'radius' | 'typography';
export type DesignTokenUnit = 'px' | 'rem' | '%' | 'em';

export type DesignTokenValue =
  | { kind: 'literal'; value: string | number; unit?: DesignTokenUnit }
  | { kind: 'alias'; tokenId: string };

export interface DesignTokenDefinition {
  /** Stable internal token ID independent of editable token name. */
  id: string;
  name: string;
  layer: DesignTokenLayer;
  category: DesignTokenCategory;
  value: DesignTokenValue;
  description?: string;
  /** Optional theme-specific value overrides keyed by DesignThemeDefinition.id. */
  themeValues?: Record<string, DesignTokenValue>;
}

export interface DesignThemeDefinition {
  id: string;
  name: string;
}

export interface DesignTokenCollection {
  activeThemeId: string;
  themes: DesignThemeDefinition[];
  tokens: DesignTokenDefinition[];
}
