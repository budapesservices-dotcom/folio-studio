import type {
  DesignNode,
  DesignTokenCollection,
  FrameNode,
  LayoutAlignItems,
  LayoutDirection,
  LayoutJustifyContent,
  NodePadding,
} from '../../../core/document/types';
import type { OutOfFlowClassificationRole } from '../childNormalization';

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
   * to pass the pre-commit visual inspection check. Default: 4px.
   */
  readonly maxDisplacementTolerancePx?: number;
  /** Optional design token collection for token-bound layout solving. */
  readonly tokens?: DesignTokenCollection;
  /** Optional deterministic ID generator for synthesized nested frames. */
  readonly createFrameId?: (index: number, direction: LayoutDirection) => string;
}

export interface AutoLayoutConstructedGroup {
  readonly id: string;
  readonly name: string;
  readonly mode: 'flex' | 'grid';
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
  readonly displacements: readonly AutoLayoutNodeDisplacement[];
  readonly warnings: readonly string[];
  readonly blockingReasons: readonly string[];
  readonly summaryText: string;
}

export interface AutoLayoutConstructionPlan {
  readonly containerId: string;
  readonly rootMode: 'flex' | 'grid';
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
  | 'VISUAL_INSPECTION_BLOCKED';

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
