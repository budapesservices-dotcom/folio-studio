import type {
  DesignNode,
  DesignTokenCollection,
  FrameNode,
  GroupNode,
  LayoutAlignItems,
  LayoutDirection,
  LayoutJustifyContent,
  NodePadding,
} from '../../../core/document/types';
import type { OutOfFlowClassificationRole } from '../childNormalization';

/** Sub-pixel epsilon for numeric equality only, not for deciding whether a layout pattern is acceptable. */
export const AUTO_LAYOUT_NUMERIC_EPSILON_PX = 0.1;

/** More forgiving default for spatial inference and visual-preservation checks. */
export const DEFAULT_AUTO_LAYOUT_TOLERANCE_PX = 8;

export type SynthesizedLayoutContainer = FrameNode | GroupNode;

export interface AutoLayoutBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AutoLayoutConstructionOptions {
  /**
   * When true (default), allows synthesizing nested row/column Stack wrappers
   * (`konstruksi bertingkat`) when a 2-level hierarchy fits the visual layout better
   * than a flat 1D stack.
   */
  readonly allowNestedConstruction?: boolean;
  /**
   * Maximum allowed positional displacement in pixels (`distancePx`) for a node
   * to pass the pre-commit visual inspection check. Default: 8px.
   * 0.1px is reserved for numeric equality; as a displacement limit it would be much stricter.
   */
  readonly maxDisplacementTolerancePx?: number;
  /** Optional design token collection for token-bound layout solving. */
  readonly tokens?: DesignTokenCollection;
  /** Optional deterministic ID generator for synthesized nested frames. */
  readonly createFrameId?: (index: number, direction: LayoutDirection) => string;
}

export type InferredStructureKind = 'flex' | 'grid' | 'overlay' | 'freeform';

export interface InferredLeafNode {
  readonly kind: 'leaf';
  readonly nodeId: string;
  readonly node: DesignNode;
  readonly bounds: AutoLayoutBounds;
}

export interface InferredOverlayGroup {
  readonly kind: 'overlay';
  readonly bounds: AutoLayoutBounds;
  readonly baseNodeId: string;
  readonly children: readonly InferredLeafNode[];
  readonly confidence: number;
  readonly reason: string;
}

export interface InferredFreeformGroup {
  readonly kind: 'freeform';
  readonly bounds: AutoLayoutBounds;
  readonly children: readonly InferredLayoutNode[];
  readonly confidence: number;
  readonly reason: string;
}

export interface InferredGridGroup {
  readonly kind: 'grid';
  readonly bounds: AutoLayoutBounds;
  readonly columns: number;
  readonly rows?: number;
  readonly columnGap: number;
  readonly rowGap: number;
  readonly children: readonly InferredLayoutNode[];
  readonly confidence: number;
  readonly reason: string;
}

export interface InferredFlexGroup {
  readonly kind: 'flex';
  readonly direction: LayoutDirection;
  readonly bounds: AutoLayoutBounds;
  readonly gap: number;
  readonly alignItems: LayoutAlignItems;
  readonly justifyContent: LayoutJustifyContent;
  readonly childAlignSelf?: Readonly<Record<string, LayoutAlignItems>>;
  readonly children: readonly InferredLayoutNode[];
  readonly confidence: number;
  readonly reason: string;
}

export type InferredLayoutNode =
  | InferredLeafNode
  | InferredFlexGroup
  | InferredGridGroup
  | InferredOverlayGroup
  | InferredFreeformGroup;

export interface StructureInferenceOptions {
  /** Whether recursive nested Flex / local Overlay groups are allowed. Default: true. */
  readonly allowNestedConstruction?: boolean;
  /** Maximum recursion depth for nested structural groups. Default: 4. */
  readonly maxDepth?: number;
  /** Positional tolerance in pixels for Flex/Grid alignment & gap consistency checks. Default: 8. */
  readonly tolerancePx?: number;
  /** Optional parent content area bounds for space-between and fill inference. */
  readonly parentContentBounds?: AutoLayoutBounds;
}

export interface AutoLayoutConstructedGroup {
  readonly id: string;
  readonly name: string;
  readonly mode: 'flex' | 'grid' | 'none';
  readonly structureKind?: InferredStructureKind;
  readonly direction: LayoutDirection;
  readonly gap: number;
  readonly padding: NodePadding;
  readonly alignItems: LayoutAlignItems;
  readonly justifyContent: LayoutJustifyContent;
  readonly bounds: AutoLayoutBounds;
  readonly childIds: readonly string[];
  readonly isSynthesizedWrapper: boolean;
}

export interface AutoLayoutOutOfFlowPin {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly role: OutOfFlowClassificationRole;
}

export type AutoLayoutVisualInspectionStatus = 'PASS' | 'WARNING' | 'BLOCKED';

export interface AutoLayoutNodeDisplacement {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly before: AutoLayoutBounds;
  readonly after: AutoLayoutBounds;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
  readonly distancePx: number;
  readonly sizeDeltaPx: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly isOutOfFlow: boolean;
  readonly overflowsContentArea: boolean;
  readonly penetratesPadding: boolean;
}

export interface VisualInspectionOptions {
  /** Allows glyph-bound inspection only for a default, unconstrained text box normalized to fixed-width / hug-height inside an explicitly clipped Frame. */
  readonly allowTextGlyphBoundsForClippedContainer?: boolean;
  /** Additional baseline nodes outside the primary container (e.g. affected Auto-Layout ancestors & unselected siblings) whose geometry and properties must stay stable. */
  readonly additionalBaselineNodes?: readonly DesignNode[];
  /** Ancestor container IDs whose bounds and children must remain free of unintended shifts or padding breaches. */
  readonly affectedAncestorIds?: readonly string[];
  /** Optional map of nodeId -> allowed rebound clipMaskBaseId (e.g. external layer rebound from grouped root to new Group container). */
  readonly allowedReboundClipMaskBaseIds?: ReadonlyMap<string, string>;
  /** When true, enforces strict relative paint/Z-order across all inspected pairs (used for Overlay and Freeform compositions). */
  readonly enforceFullZOrder?: boolean;
  /** Optional node IDs whose subtree hierarchy and paint order should be verified inside `afterNodes`. */
  readonly verifyHierarchyIds?: readonly string[];
}

export interface AutoLayoutVisualInspectionReport {
  readonly status: AutoLayoutVisualInspectionStatus;
  readonly passed: boolean;
  readonly tolerancePx: number;
  readonly maxDisplacementPx: number;
  readonly maxSizeDeltaPx: number;
  readonly meanDisplacementPx: number;
  readonly zeroJumpNodeCount: number;
  readonly totalInspectedNodeCount: number;
  readonly containerBoundsStable: boolean;
  readonly noUnintendedOverlaps: boolean;
  readonly intentionalOverlapsPreserved: boolean;
  readonly noContentOverflow: boolean;
  readonly noPaddingBreach: boolean;
  readonly outOfFlowStable: boolean;
  readonly visualPropertiesPreserved?: boolean;
  readonly zOrderPreserved?: boolean;
  readonly hierarchyValid?: boolean;
  readonly affectedSiblingsStable?: boolean;
  readonly displacements: readonly AutoLayoutNodeDisplacement[];
  readonly warnings: readonly string[];
  readonly blockingReasons: readonly string[];
  readonly summaryText: string;
}

export interface AutoLayoutConstructionPlan {
  readonly containerId: string;
  readonly rootMode: 'flex' | 'grid' | 'none';
  readonly inferredKind?: InferredStructureKind;
  readonly confidence?: number;
  readonly isAlreadyStructured?: boolean;
  readonly fallbackReason?: string;
  readonly rootDirection: LayoutDirection;
  readonly rootGap: number;
  readonly rootPadding: NodePadding;
  readonly rootAlignItems: LayoutAlignItems;
  readonly gridColumns?: number;
  readonly columnGap?: number;
  readonly rowGap?: number;
  readonly isMultiLevel: boolean;
  readonly synthesizedFrames: readonly FrameNode[];
  readonly groups: readonly AutoLayoutConstructedGroup[];
  readonly pinnedOutOfFlow: readonly AutoLayoutOutOfFlowPin[];
  readonly previewNodes: readonly DesignNode[];
  readonly visualInspection: AutoLayoutVisualInspectionReport;
  readonly sourceSignature?: string;
}

export interface AutoLayoutConstructionReplacementPayload {
  readonly removeIds: readonly string[];
  readonly insertNodes: readonly DesignNode[];
  readonly selectIds: readonly string[];
}

export type AutoLayoutCommitRejectionCode =
  | 'INVALID_PLAN'
  | 'STALE_PLAN'
  | 'VISUAL_INSPECTION_BLOCKED'
  | 'LOCKED_TARGET';

export type AutoLayoutConstructionCommitValidationResult =
  | {
      readonly ok: true;
      readonly payload: AutoLayoutConstructionReplacementPayload;
      readonly visualInspection: AutoLayoutVisualInspectionReport;
    }
  | {
      readonly ok: false;
      readonly code: AutoLayoutCommitRejectionCode;
      readonly reason: string;
      readonly visualInspection?: AutoLayoutVisualInspectionReport;
    };

export interface StructuredSelectionOptions extends AutoLayoutConstructionOptions {
  /** Optional custom name for the synthesized root container. */
  readonly rootName?: string;
  /** Optional deterministic ID for the synthesized root container. */
  readonly rootFrameId?: string;
  /** Container node type to synthesize ('frame' default for direct structured API; 'group' for unified Group workflow). */
  readonly rootContainerType?: 'frame' | 'group';
  /** Optional padding around the wrapped selection (default: 0 on all sides for exact 0px visual preservation). */
  readonly padding?: NodePadding;
}

export interface StructuredSelectionPlan {
  readonly rootContainerId: string;
  readonly rootMode: 'flex' | 'grid' | 'none';
  readonly inferredKind: InferredStructureKind;
  readonly confidence: number;
  readonly isMultiLevel: boolean;
  readonly isNoOpAlreadyStructured: boolean;
  readonly fallbackReason?: string;
  readonly parentId?: string;
  readonly selectedRootIds: readonly string[];
  readonly synthesizedFrames: readonly SynthesizedLayoutContainer[];
  readonly groups: readonly AutoLayoutConstructedGroup[];
  readonly previewNodes: readonly DesignNode[];
  readonly visualInspection: AutoLayoutVisualInspectionReport;
  readonly sourceSignature?: string;
  /** Optional IDs of external clipped siblings rebound to `rootContainerId` in the atomic transaction. */
  readonly reboundClipNodeIds?: readonly string[];
}
