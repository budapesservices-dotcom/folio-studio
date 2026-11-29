import { useMemo, useRef, useState } from 'preact/hooks';
import type {
  AssetReference,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  FolioDocument,
  LogicNode,
} from '../../core/document/types';
import { getEffectiveLayerStates, getLayerRenderOrder, type EffectiveLayerState } from '../../core/document/layers';
import { DocumentArtworkContent } from '../../engines/canvas/artwork';
import { hitTestNodesAtPoint } from '../../engines/canvas/hitTest';
import {
  areSnapGuidesEqual,
  solveTranslationSnap,
  type SnapGuide,
  type SnapLockState,
  type SnapProfile,
} from '../../engines/canvas/geometry';
import {
  computeVisualTransformDelta,
  parseCssTransformForVisual,
  parseSetLayerActionsConfig,
  serializeSetLayerActionsConfig,
  serializeVisualTransformToCss,
  SET_LAYER_ACTIONS_FIELD,
  type PrototypeNodeOverride,
} from '../../engines/prototype';
import { StudioIcon } from './StudioIcon';

export interface NodeLogicTransformPreviewProps {
  document: FolioDocument;
  components: ComponentDefinition[];
  assets?: readonly AssetReference[];
  tokens?: DesignTokenCollection;
  logicNode: LogicNode;
  multiActionTargetId?: string | null;
  multiActionPropId?: string | null;
  ownerLabel: string;
  snapProfile?: SnapProfile;
  onUpdateNodeData: (nodeId: string, patch: Record<string, string | number | boolean | null>) => void;
  onClose: () => void;
}

interface DragSession {
  pointerId: number;
  targetNode: DesignNode;
  startDocX: number;
  startDocY: number;
  baseTranslateX: number;
  baseTranslateY: number;
  snapLock: SnapLockState | null;
}

export interface TransformPreviewSnapInput {
  targetNode: DesignNode;
  baseTranslateX: number;
  baseTranslateY: number;
  dragDeltaX: number;
  dragDeltaY: number;
  documentWidth: number;
  documentHeight: number;
  canvasNodes: readonly DesignNode[];
  nodeById: ReadonlyMap<string, DesignNode>;
  layerStates: ReadonlyMap<string, EffectiveLayerState>;
  canvasUnitsPerPixel: number;
  profile: SnapProfile;
  shiftKey: boolean;
  bypassSnap: boolean;
  previousLock: SnapLockState | null;
}

export interface TransformPreviewSnapResult {
  translateX: number;
  translateY: number;
  guides: SnapGuide[];
  nextLock: SnapLockState | null;
}

/**
 * Solves Set-in-Canvas translation snapping using Folio's unified `solveTranslationSnap`
 * engine so edge/center/spacing/artboard snapping, Shift axis-lock, Ctrl/Cmd bypass,
 * and hysteresis lock behavior match Main Canvas and Component Canvas identically.
 */
export function solveTransformPreviewDragSnap(
  input: TransformPreviewSnapInput,
): TransformPreviewSnapResult {
  let dragDx = input.dragDeltaX;
  let dragDy = input.dragDeltaY;
  let lockAxis: 'x' | 'y' | null = null;
  if (input.shiftKey) {
    if (Math.abs(dragDx) >= Math.abs(dragDy)) {
      dragDy = 0;
      lockAxis = 'x';
    } else {
      dragDx = 0;
      lockAxis = 'y';
    }
  }

  const rawTranslateX = input.baseTranslateX + dragDx;
  const rawTranslateY = input.baseTranslateY + dragDy;
  const otherNodes = input.canvasNodes.filter((node) => node.id !== input.targetNode.id);

  const solved = solveTranslationSnap({
    movingNodes: [input.targetNode],
    dx: rawTranslateX,
    dy: rawTranslateY,
    artboard: {
      x: 0,
      y: 0,
      width: Math.max(1, input.documentWidth),
      height: Math.max(1, input.documentHeight),
    },
    profile: input.profile,
    canvasUnitsPerPixel: Math.max(0.05, input.canvasUnitsPerPixel),
    bypass: input.bypassSnap,
    lockAxis,
    nodeById: input.nodeById,
    layerStates: input.layerStates,
    otherNodes,
    allNodes: input.canvasNodes,
    excludeIds: [input.targetNode.id],
    previousLock: input.bypassSnap ? null : input.previousLock,
  });

  return {
    translateX: Math.round(solved.dx * 10) / 10,
    translateY: Math.round(solved.dy * 10) / 10,
    guides: solved.guides,
    nextLock: solved.nextLock,
  };
}

function getSvgDocumentMetrics(
  svg: SVGSVGElement,
  docWidth: number,
  docHeight: number,
): { scale: number; offsetX: number; offsetY: number; rect: DOMRect } {
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { scale: 1, offsetX: 0, offsetY: 0, rect };
  }
  const scale = Math.min(rect.width / Math.max(1, docWidth), rect.height / Math.max(1, docHeight));
  const renderedW = docWidth * scale;
  const renderedH = docHeight * scale;
  return {
    scale: Math.max(0.0001, scale),
    offsetX: (rect.width - renderedW) / 2,
    offsetY: (rect.height - renderedH) / 2,
    rect,
  };
}

function getSvgDocumentPoint(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
  docWidth: number,
  docHeight: number,
): { x: number; y: number; unitsPerPixel: number } {
  const { scale, offsetX, offsetY, rect } = getSvgDocumentMetrics(svg, docWidth, docHeight);
  return {
    x: (clientX - rect.left - offsetX) / scale,
    y: (clientY - rect.top - offsetY) / scale,
    unitsPerPixel: 1 / scale,
  };
}

function formatCompactCoord(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Lightweight contextual canvas preview rendered inside Node Logic Workspace when
 * the user clicks "Set in Canvas" on a Transform node.
 *
 * Reuses Folio's existing `DocumentArtworkContent` SVG renderer, `hitTestNodesAtPoint`
 * hit-testing, and `solveTranslationSnap` smart-guide snapping engine directly —
 * identical snapping to Main/Component Canvas with zero duplicate canvas engine.
 */
export function NodeLogicTransformPreview({
  document,
  components,
  assets = [],
  tokens,
  logicNode,
  multiActionTargetId = null,
  multiActionPropId = null,
  ownerLabel,
  snapProfile = 'main',
  onUpdateNodeData,
  onClose,
}: NodeLogicTransformPreviewProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const draftCssRef = useRef<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [draftCss, setDraftCss] = useState<string | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [invZoom, setInvZoom] = useState(1);

  const parsedMulti = useMemo(() => parseSetLayerActionsConfig(logicNode.data), [logicNode.data]);
  const activeMultiGroup = useMemo(() => {
    if (parsedMulti.mode !== 'multi' || !multiActionTargetId) return null;
    return parsedMulti.config.targets.find((g) => g.id === multiActionTargetId) ?? null;
  }, [parsedMulti, multiActionTargetId]);
  const activeMultiProp = useMemo(() => {
    if (!activeMultiGroup || !multiActionPropId) return null;
    return activeMultiGroup.properties.find((p) => p.id === multiActionPropId) ?? null;
  }, [activeMultiGroup, multiActionPropId]);

  const commitTransformPreviewPatch = (nextTargetNodeId: string | null, nextTransform: string | null) => {
    if (parsedMulti.mode === 'multi' && activeMultiGroup && activeMultiProp) {
      const nextTargets = parsedMulti.config.targets.map((group) => {
        if (group.id !== activeMultiGroup.id) return group;
        return {
          ...group,
          ...(nextTargetNodeId !== null
            ? {
                target: {
                  ...group.target,
                  targetMode: 'override' as const,
                  targetNodeId: nextTargetNodeId,
                },
              }
            : {}),
          properties: group.properties.map((prop) => {
            if (prop.id !== activeMultiProp.id || nextTransform === null) return prop;
            return { ...prop, transform: nextTransform };
          }),
        };
      });
      onUpdateNodeData(logicNode.id, {
        [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
          ...parsedMulti.config,
          targets: nextTargets,
        }),
      });
      return;
    }

    const patch: Record<string, string | number | boolean | null> = {};
    if (nextTargetNodeId !== null) {
      patch.targetMode = 'override';
      patch.targetNodeId = nextTargetNodeId;
    }
    if (nextTransform !== null) {
      patch.transform = nextTransform;
    }
    onUpdateNodeData(logicNode.id, patch);
  };

  const rawTransform = activeMultiProp
    ? (typeof activeMultiProp.transform === 'string' ? activeMultiProp.transform : '')
    : (typeof logicNode.data.transform === 'string' ? logicNode.data.transform : '');
  const activeCss = draftCss ?? rawTransform;
  const parsed = useMemo(() => parseCssTransformForVisual(activeCss), [activeCss]);

  const canvasNodes = useMemo(
    () => document.nodes.filter((node) => node.onCanvas !== false),
    [document.nodes],
  );
  const orderedCanvasNodes = useMemo(
    () => getLayerRenderOrder(canvasNodes),
    [canvasNodes],
  );
  const layerStates = useMemo(
    () => getEffectiveLayerStates(orderedCanvasNodes),
    [orderedCanvasNodes],
  );
  const nodeById = useMemo(() => {
    const map = new Map<string, DesignNode>();
    for (const node of canvasNodes) {
      map.set(node.id, node);
    }
    return map;
  }, [canvasNodes]);

  const targetNodeId = activeMultiGroup
    ? activeMultiGroup.target.targetNodeId
    : (typeof logicNode.data.targetNodeId === 'string' ? logicNode.data.targetNodeId : '');
  const targetNode: DesignNode | null = useMemo(
    () => document.nodes.find((node) => node.id === targetNodeId) ?? null,
    [document.nodes, targetNodeId],
  );

  const previewOverrides = useMemo<Readonly<Record<string, PrototypeNodeOverride>> | undefined>(() => {
    if (!targetNode || !activeCss.trim() || activeCss.trim().toLowerCase() === 'none') return undefined;
    return {
      [targetNode.id]: { transform: activeCss },
    };
  }, [targetNode, activeCss]);

  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !svgRef.current) return;
    const svg = svgRef.current;
    const docPoint = getSvgDocumentPoint(svg, event.clientX, event.clientY, document.width, document.height);
    setInvZoom(docPoint.unitsPerPixel);

    // Check if the user grabbed the currently targeted layer at its transformed position first.
    let pickedNode: DesignNode | null = null;
    if (targetNode) {
      const tx = parsed.values.translateX;
      const ty = parsed.values.translateY;
      const hitAtTranslated =
        docPoint.x >= targetNode.x + tx
        && docPoint.x <= targetNode.x + tx + targetNode.width
        && docPoint.y >= targetNode.y + ty
        && docPoint.y <= targetNode.y + ty + targetNode.height;
      if (hitAtTranslated) {
        pickedNode = targetNode;
      }
    }

    if (!pickedNode) {
      const hitId = hitTestNodesAtPoint(orderedCanvasNodes, docPoint, layerStates);
      const hit = hitId ? nodeById.get(hitId) ?? null : null;
      if (hit) {
        pickedNode = hit;
        if (hit.id !== targetNodeId) {
          commitTransformPreviewPatch(hit.id, null);
        }
      }
    }

    if (!pickedNode) return;

    event.preventDefault();
    event.stopPropagation();
    svg.setPointerCapture?.(event.pointerId);

    const baseVals = pickedNode.id === targetNodeId
      ? parsed.values
      : parseCssTransformForVisual(rawTransform).values;

    dragRef.current = {
      pointerId: event.pointerId,
      targetNode: pickedNode,
      startDocX: docPoint.x,
      startDocY: docPoint.y,
      baseTranslateX: baseVals.translateX,
      baseTranslateY: baseVals.translateY,
      snapLock: null,
    };
    draftCssRef.current = null;
    setDragging(true);
    setGuides([]);
  };

  const handlePointerMove = (event: PointerEvent) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId || !svgRef.current) return;
    event.preventDefault();
    const current = getSvgDocumentPoint(
      svgRef.current,
      event.clientX,
      event.clientY,
      document.width,
      document.height,
    );
    setInvZoom(current.unitsPerPixel);

    const delta = computeVisualTransformDelta(
      { x: session.startDocX, y: session.startDocY },
      current,
    );

    const snapped = solveTransformPreviewDragSnap({
      targetNode: session.targetNode,
      baseTranslateX: session.baseTranslateX,
      baseTranslateY: session.baseTranslateY,
      dragDeltaX: delta.translateX,
      dragDeltaY: delta.translateY,
      documentWidth: document.width,
      documentHeight: document.height,
      canvasNodes,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: current.unitsPerPixel,
      profile: snapProfile,
      shiftKey: event.shiftKey,
      bypassSnap: event.ctrlKey || event.metaKey,
      previousLock: session.snapLock,
    });

    session.snapLock = snapped.nextLock;
    setGuides((prev) => (areSnapGuidesEqual(prev, snapped.guides) ? prev : snapped.guides));

    const nextValues = {
      ...parsed.values,
      translateX: snapped.translateX,
      translateY: snapped.translateY,
    };
    const nextCss = serializeVisualTransformToCss(nextValues);
    draftCssRef.current = nextCss;
    setDraftCss(nextCss);
  };

  const finishDrag = (event: PointerEvent, commit: boolean) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    setGuides([]);
    svgRef.current?.releasePointerCapture?.(event.pointerId);

    const committedCss = draftCssRef.current ?? draftCss;
    draftCssRef.current = null;
    if (commit && committedCss !== null) {
      commitTransformPreviewPatch(session.targetNode.id, committedCss);
    }
    setDraftCss(null);
  };

  const docWidth = Math.max(1, document.width);
  const docHeight = Math.max(1, document.height);
  const destX = targetNode ? targetNode.x + parsed.values.translateX : 0;
  const destY = targetNode ? targetNode.y + parsed.values.translateY : 0;
  const tickHalf = 4 * invZoom;
  const markerRadius = 3.2 * invZoom;

  return (
    <section
      class="nl-transform-preview-pane"
      aria-label="Visual Transform Canvas Preview"
      data-testid="nl-transform-preview-pane"
    >
      <div class="nl-transform-preview-header">
        <div class="nl-transform-preview-title">
          <StudioIcon name="canvas" />
          <span>Set in Canvas · {ownerLabel}</span>
        </div>
        <div class="nl-transform-preview-actions">
          <button
            type="button"
            class="nl-bar-btn"
            data-testid="nl-transform-preview-reset"
            title="Reset transform delta to 0"
            onClick={() => {
              draftCssRef.current = null;
              setDraftCss(null);
              setGuides([]);
              commitTransformPreviewPatch(null, 'scale(1)');
            }}
          >
            Reset
          </button>
          <button
            type="button"
            class="nl-bar-btn is-accent"
            data-testid="nl-transform-preview-done"
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>

      {/* Fixed-height non-wrapping readout prevents any vertical stage jitter while dragging */}
      <div class="nl-transform-preview-meta nl-tabular" data-testid="nl-transform-preview-readout">
        {targetNode ? (
          <>
            <div class="nl-transform-preview-meta-row">
              <span class="nl-transform-preview-meta-target" title={targetNode.name}>
                Target: <strong>{targetNode.name}</strong>
              </span>
              <span class="nl-transform-preview-meta-hint">Shift: axis · Ctrl: free</span>
            </div>
            <div class="nl-transform-preview-meta-coords">
              <span>Start {Math.round(targetNode.x)}, {Math.round(targetNode.y)}</span>
              <span>End {formatCompactCoord(destX)}, {formatCompactCoord(destY)}</span>
              <span>Δ {formatCompactCoord(parsed.values.translateX)}, {formatCompactCoord(parsed.values.translateY)}</span>
            </div>
          </>
        ) : (
          <>
            <div class="nl-transform-preview-meta-row">
              <span class="nl-transform-preview-meta-target">Click a layer on the preview to select</span>
            </div>
            <div class="nl-transform-preview-meta-row">
              <span class="nl-transform-preview-meta-hint">Drag to set destination · Shift: axis · Ctrl: free move</span>
            </div>
          </>
        )}
      </div>

      <div class={`nl-transform-preview-stage${dragging ? ' is-dragging' : ''}`}>
        <svg
          ref={svgRef}
          class="nl-transform-preview-svg"
          data-testid="nl-transform-preview-svg"
          viewBox={`0 0 ${docWidth} ${docHeight}`}
          style={{ aspectRatio: `${docWidth} / ${docHeight}` }}
          preserveAspectRatio="xMidYMid meet"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => finishDrag(event, true)}
          onPointerCancel={(event) => finishDrag(event, false)}
        >
          <DocumentArtworkContent
            document={document}
            components={components}
            assets={assets}
            maskPrefix={`nl-xform-${logicNode.id}`}
            tokens={tokens}
            nodeOverrides={previewOverrides}
          />
          {targetNode && (
            <g class="nl-transform-preview-guides" pointer-events="none">
              {/* Dashed outline at the original AST position */}
              <rect
                x={targetNode.x}
                y={targetNode.y}
                width={targetNode.width}
                height={targetNode.height}
                fill="none"
                stroke="#94A3B8"
                stroke-width={Math.max(1, Math.min(docWidth, docHeight) * 0.003)}
                stroke-dasharray="5 4"
                data-testid="nl-transform-ghost-origin"
              />
              {/* Vector connector line from original center to destination center */}
              {(parsed.values.translateX !== 0 || parsed.values.translateY !== 0) && (
                <line
                  x1={targetNode.x + targetNode.width / 2}
                  y1={targetNode.y + targetNode.height / 2}
                  x2={targetNode.x + targetNode.width / 2 + parsed.values.translateX}
                  y2={targetNode.y + targetNode.height / 2 + parsed.values.translateY}
                  stroke="#38BDF8"
                  stroke-width={Math.max(1.5, Math.min(docWidth, docHeight) * 0.004)}
                  stroke-dasharray="4 3"
                />
              )}
              {/* Highlight box at the transformed destination */}
              <rect
                x={targetNode.x + parsed.values.translateX}
                y={targetNode.y + parsed.values.translateY}
                width={targetNode.width}
                height={targetNode.height}
                fill="rgba(56, 189, 248, 0.08)"
                stroke="#38BDF8"
                stroke-width={Math.max(1.5, Math.min(docWidth, docHeight) * 0.004)}
                data-testid="nl-transform-target-box"
              />
            </g>
          )}
          {guides.length > 0 && (
            <g class="canvas-guides-layer" data-testid="nl-transform-snap-guides" pointer-events="none">
              {guides.map((guide, index) => {
                const kindClass = guide.kind ? ` is-${guide.kind}` : '';
                const isCenterGuide = guide.label === 'Center';
                const centerCrossHalf = 7 * invZoom;
                const x1 = guide.axis === 'x'
                  ? (guide.x1 ?? guide.position)
                  : (guide.x1 ?? 0);
                const y1 = guide.axis === 'y'
                  ? (guide.y1 ?? guide.position)
                  : (guide.y1 ?? 0);
                const x2 = guide.axis === 'x'
                  ? (guide.x2 ?? guide.position)
                  : (guide.x2 ?? docWidth);
                const y2 = guide.axis === 'y'
                  ? (guide.y2 ?? guide.position)
                  : (guide.y2 ?? docHeight);

                return (
                  <g key={`nl-guide-${guide.axis}-${guide.kind ?? 'base'}-${index}`} pointer-events="none">
                    <line
                      class={`canvas-guide${kindClass}${isCenterGuide ? ' is-center' : ''}`}
                      data-guide-axis={guide.axis}
                      data-guide-kind={guide.kind ?? 'alignment'}
                      data-guide-center={isCenterGuide ? 'true' : undefined}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      vector-effect="non-scaling-stroke"
                      pointer-events="none"
                    />

                    {guide.marker && (
                      guide.marker.kind === 'center' ? (
                        <g class="canvas-guide-center-marker" pointer-events="none">
                          <line
                            class="canvas-guide-center-cross"
                            x1={guide.marker.x - centerCrossHalf}
                            y1={guide.marker.y}
                            x2={guide.marker.x + centerCrossHalf}
                            y2={guide.marker.y}
                            vector-effect="non-scaling-stroke"
                            pointer-events="none"
                          />
                          <line
                            class="canvas-guide-center-cross"
                            x1={guide.marker.x}
                            y1={guide.marker.y - centerCrossHalf}
                            x2={guide.marker.x}
                            y2={guide.marker.y + centerCrossHalf}
                            vector-effect="non-scaling-stroke"
                            pointer-events="none"
                          />
                          <circle
                            class="canvas-guide-marker is-center"
                            cx={guide.marker.x}
                            cy={guide.marker.y}
                            r={4 * invZoom}
                            vector-effect="non-scaling-stroke"
                            pointer-events="none"
                          />
                        </g>
                      ) : (
                        <circle
                          class="canvas-guide-marker"
                          cx={guide.marker.x}
                          cy={guide.marker.y}
                          r={markerRadius}
                          vector-effect="non-scaling-stroke"
                          pointer-events="none"
                        />
                      )
                    )}

                    {guide.kind === 'fractional' && guide.label && (
                      <g
                        class="canvas-guide-chip is-fractional"
                        transform={`translate(${guide.axis === 'x' ? x1 : x1 + 18 * invZoom} ${guide.axis === 'x' ? y1 + 12 * invZoom : y1}) scale(${invZoom})`}
                        pointer-events="none"
                      >
                        <rect x="-14" y="-7.5" width="28" height="15" rx="3" />
                        <text x="0" y="0.5" text-anchor="middle" dominant-baseline="middle">
                          {guide.label}
                        </text>
                      </g>
                    )}

                    {guide.spacingSegments && guide.spacingSegments.map((seg, segIndex) => {
                      const midX = (seg.x1 + seg.x2) * 0.5;
                      const midY = (seg.y1 + seg.y2) * 0.5;
                      const labelText = `${seg.value}`;
                      const chipWidth = Math.max(22, labelText.length * 6.5 + 8);
                      return (
                        <g key={`nl-guide-seg-${index}-${segIndex}`} pointer-events="none">
                          <line
                            class="canvas-guide-spacing-line"
                            x1={seg.x1}
                            y1={seg.y1}
                            x2={seg.x2}
                            y2={seg.y2}
                            vector-effect="non-scaling-stroke"
                            pointer-events="none"
                          />
                          {seg.orientation === 'horizontal' ? (
                            <>
                              <line class="canvas-guide-spacing-tick" x1={seg.x1} y1={seg.y1 - tickHalf} x2={seg.x1} y2={seg.y1 + tickHalf} vector-effect="non-scaling-stroke" pointer-events="none" />
                              <line class="canvas-guide-spacing-tick" x1={seg.x2} y1={seg.y2 - tickHalf} x2={seg.x2} y2={seg.y2 + tickHalf} vector-effect="non-scaling-stroke" pointer-events="none" />
                            </>
                          ) : (
                            <>
                              <line class="canvas-guide-spacing-tick" x1={seg.x1 - tickHalf} y1={seg.y1} x2={seg.x1 + tickHalf} y2={seg.y1} vector-effect="non-scaling-stroke" pointer-events="none" />
                              <line class="canvas-guide-spacing-tick" x1={seg.x2 - tickHalf} y1={seg.y2} x2={seg.x2 + tickHalf} y2={seg.y2} vector-effect="non-scaling-stroke" pointer-events="none" />
                            </>
                          )}
                          {seg.value > 0 && (
                            <g
                              class="canvas-guide-chip"
                              transform={`translate(${midX} ${midY}) scale(${invZoom})`}
                              pointer-events="none"
                            >
                              <rect x={-chipWidth * 0.5} y="-7.5" width={chipWidth} height="15" rx="3" />
                              <text x="0" y="0.5" text-anchor="middle" dominant-baseline="middle">
                                {labelText}
                              </text>
                            </g>
                          )}
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </g>
          )}
        </svg>
      </div>
    </section>
  );
}
