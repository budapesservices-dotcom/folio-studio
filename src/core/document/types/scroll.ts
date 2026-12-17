/**
 * Native scroll-trigger contract for FOLIO Motion clips.
 * Geometry is supplied by the owning runtime in scroll-content coordinates.
 */
export type ScrollAxis = 'vertical' | 'horizontal';
export type ScrollEdge = 'start' | 'center' | 'end';

export interface ScrollTriggerBoundary {
  triggerEdge: ScrollEdge;
  viewportEdge: ScrollEdge;
  /** Positive offsets move the boundary later in the scroll range. */
  offsetPx?: number;
}

/**
 * Attaches a deterministic scroll-progress driver to an existing AnimationClip.
 * Without triggerNodeId, boundaries measure the full page content. With one,
 * the owning runtime must supply the node's measured content-space bounds.
 */
export type ScrollPinScope = 'section' | 'element';

export interface ScrollPinConfig {
  enabled: boolean;
  /** Section pins preserve page flow; element pins hold one Canvas object independently. */
  scope?: ScrollPinScope;
  /** Root Frame/Section for section scope, or any visible Canvas node for element scope. */
  targetNodeId: string;
  /** Viewport top offset while pinned. */
  topPx?: number;
  /** Stacking order while pinned. */
  zIndex?: number;
  /** Add the pin travel distance to page height after release. */
  releaseSpacing?: boolean;
}

export interface ScrollSceneTransitionConfig {
  /** Child rail translated horizontally while its parent viewport is pinned. */
  type: 'horizontal-rail';
  railNodeId: string;
}

export interface ScrollTriggerConfig {
  enabled: boolean;
  axis: ScrollAxis;
  triggerNodeId?: string;
  /** Optional nested Frame used as the native scroll container instead of the document scroller. */
  scrollContainerNodeId?: string;
  start: ScrollTriggerBoundary;
  end: ScrollTriggerBoundary;
  pin?: ScrollPinConfig;
  /** Optional scene orchestration measured by the runtime in rendered CSS pixels. */
  sceneTransition?: ScrollSceneTransitionConfig;
}
