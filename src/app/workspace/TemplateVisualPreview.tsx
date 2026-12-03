import { useEffect, useId, useMemo, useState } from 'preact/hooks';
import { resolveComponentDefaultNodes } from '../../core/document/components';
import { getEffectiveLayerStates } from '../../core/document/layers';
import { isTransparentColor } from '../../core/document/styling';
import type {
  AnimationClip,
  AnimationStateMachine,
  AssetReference,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  FolioDocument,
  FolioPage,
  LogicGraph,
  RigDefinition,
} from '../../core/document/types';
import { getAssetCacheRevision, subscribeAssetCacheUpdates } from '../../core/persistence/assetStore';
import type { TemplateKind, TemplatePackageContent } from '../../core/templates/templatePackage';
import { evaluateClipsBonePosesAtTime } from '../../engines/animation/boneAnimation';
import { evaluateDocumentWithRigsAtTime } from '../../engines/animation/evaluator';
import { DocumentArtworkContent, sanitizeMaskIdSegment } from '../../engines/canvas/artwork';
import { computeAutoLayoutNodes } from '../../engines/layout/autoLayout';
import { evaluateRigFk } from '../../engines/rig/fkEvaluator';

export interface TemplateVisualPreviewProps {
  content: TemplatePackageContent;
  kind: TemplateKind;
  projectComponents?: readonly ComponentDefinition[];
  projectAssets?: readonly AssetReference[];
  designTokens?: DesignTokenCollection;
  variant?: 'author' | 'detail' | 'card';
  testId?: string;
}

type PreviewTarget =
  | {
      id: string;
      kind: 'page';
      label: string;
      page: FolioPage;
      clips: AnimationClip[];
    }
  | {
      id: string;
      kind: 'component';
      label: string;
      component: ComponentDefinition;
      clips: AnimationClip[];
    }
  | {
      id: string;
      kind: 'nodes';
      label: string;
      nodes: DesignNode[];
      rigs: RigDefinition[];
      clips: AnimationClip[];
    }
  | {
      id: string;
      kind: 'motion';
      label: string;
      clips: AnimationClip[];
      stateMachines: AnimationStateMachine[];
      rigs: RigDefinition[];
    }
  | {
      id: string;
      kind: 'logic';
      label: string;
      graph: LogicGraph;
    };

function mergeById<T extends { id: string }>(
  primary: readonly T[] | undefined,
  fallback: readonly T[] | undefined,
): T[] {
  const map = new Map<string, T>();
  for (const item of fallback ?? []) {
    map.set(item.id, item);
  }
  for (const item of primary ?? []) {
    map.set(item.id, item);
  }
  return Array.from(map.values());
}

function buildPreviewTargets(
  content: TemplatePackageContent,
  kind: TemplateKind,
): PreviewTarget[] {
  const targets: PreviewTarget[] = [];

  for (const page of content.pages ?? []) {
    const pageClips = (content.animations ?? []).filter(
      (clip) => !clip.pageId || clip.pageId === page.id,
    );
    targets.push({
      id: `page:${page.id}`,
      kind: 'page',
      label: `Page · ${page.name}`,
      page,
      clips: pageClips,
    });
  }

  for (const component of content.components ?? []) {
    targets.push({
      id: `component:${component.id}`,
      kind: 'component',
      label: `Component · ${component.name}`,
      component,
      clips: component.animations ?? [],
    });
  }

  if ((content.nodes?.length ?? 0) > 0) {
    targets.push({
      id: 'nodes:selection',
      kind: 'nodes',
      label: `Layers (${content.nodes!.length})`,
      nodes: content.nodes!,
      rigs: content.rigs ?? [],
      clips: content.animations ?? [],
    });
  }

  const hasMotionArtifacts =
    (content.animations?.length ?? 0) > 0 ||
    (content.stateMachines?.length ?? 0) > 0 ||
    (content.rigs?.length ?? 0) > 0;
  if (hasMotionArtifacts) {
    targets.push({
      id: 'motion:overview',
      kind: 'motion',
      label: 'Motion / Rig',
      clips: content.animations ?? [],
      stateMachines: content.stateMachines ?? [],
      rigs: content.rigs ?? [],
    });
  }

  for (const graph of content.logicGraphs ?? []) {
    targets.push({
      id: `logic:${graph.id}`,
      kind: 'logic',
      label: `Logic · ${graph.name}`,
      graph,
    });
  }

  // Prioritize the target matching the template's primary category first.
  const priorityOrder: Record<TemplateKind, PreviewTarget['kind'][]> = {
    page: ['page', 'nodes', 'component', 'motion', 'logic'],
    component: ['component', 'page', 'nodes', 'motion', 'logic'],
    node: ['nodes', 'logic', 'component', 'page', 'motion'],
    animation: ['motion', 'nodes', 'component', 'page', 'logic'],
    bundle: ['page', 'component', 'nodes', 'motion', 'logic'],
  };
  const order = priorityOrder[kind] ?? priorityOrder.bundle;
  targets.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return targets;
}

function computeNodesViewBox(
  nodes: readonly DesignNode[],
  fallbackWidth: number,
  fallbackHeight: number,
  designTokens?: DesignTokenCollection,
): { viewBox: string; hasVisibleArtwork: boolean } {
  const laidOut = computeAutoLayoutNodes([...nodes], {
    breakpoint: 'desktop',
    tokens: designTokens,
    canvasWidth: fallbackWidth,
  });
  const visibleNodes = laidOut.filter((node) => node.onCanvas !== false);
  const states = getEffectiveLayerStates(visibleNodes);
  const leaves = visibleNodes.filter(
    (node) => node.type !== 'group' && states.get(node.id)?.visible,
  );
  if (leaves.length === 0) {
    return {
      viewBox: `0 0 ${Math.max(120, fallbackWidth)} ${Math.max(80, fallbackHeight)}`,
      hasVisibleArtwork: false,
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of leaves) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + Math.max(1, node.width));
    maxY = Math.max(maxY, node.y + Math.max(1, node.height));
  }

  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const pad = Math.max(12, Math.round(Math.max(contentW, contentH) * 0.08));
  return {
    viewBox: `${Math.floor(minX - pad)} ${Math.floor(minY - pad)} ${Math.ceil(contentW + pad * 2)} ${Math.ceil(contentH + pad * 2)}`,
    hasVisibleArtwork: true,
  };
}

function getPreviewDurationMs(clips: readonly AnimationClip[]): number {
  let maxDuration = 0;
  for (const clip of clips) {
    if (Number.isFinite(clip.durationMs) && clip.durationMs > maxDuration) {
      maxDuration = clip.durationMs;
    }
  }
  return maxDuration > 0 ? maxDuration : 1500;
}

function LogicGraphNativeSvg({
  graph,
}: {
  graph: LogicGraph;
}) {
  const nodeW = 152;
  const nodeH = 44;

  const { viewBox, nodePositions } = useMemo(() => {
    const positions = new Map<string, { x: number; y: number }>();
    if (graph.nodes.length === 0) {
      return { viewBox: '0 0 420 180', nodePositions: positions };
    }
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    graph.nodes.forEach((node, index) => {
      const x = Number.isFinite(node.x) ? node.x : (index % 3) * 190;
      const y = Number.isFinite(node.y) ? node.y : Math.floor(index / 3) * 84;
      positions.set(node.id, { x, y });
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + nodeW);
      maxY = Math.max(maxY, y + nodeH);
    });

    const pad = 28;
    const width = Math.max(320, maxX - minX + pad * 2);
    const height = Math.max(140, maxY - minY + pad * 2);
    return {
      viewBox: `${Math.floor(minX - pad)} ${Math.floor(minY - pad)} ${Math.ceil(width)} ${Math.ceil(height)}`,
      nodePositions: positions,
    };
  }, [graph]);

  return (
    <svg
      class="template-visual-preview-svg"
      data-testid="template-visual-preview-svg"
      data-preview-kind="logic"
      viewBox={viewBox}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`Native Node Logic preview for ${graph.name}`}
    >
      {graph.connections.map((conn) => {
        const src = nodePositions.get(conn.sourceNodeId);
        const dst = nodePositions.get(conn.targetNodeId);
        if (!src || !dst) return null;
        const x1 = src.x + nodeW;
        const y1 = src.y + nodeH / 2;
        const x2 = dst.x;
        const y2 = dst.y + nodeH / 2;
        const dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
        return (
          <path
            key={conn.id}
            d={`M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`}
            fill="none"
            stroke="#5b8cff"
            stroke-width="2"
            stroke-opacity="0.85"
          />
        );
      })}

      {graph.nodes.map((node) => {
        const pos = nodePositions.get(node.id);
        if (!pos) return null;
        const label =
          typeof node.data.label === 'string' && node.data.label.trim().length > 0
            ? node.data.label.trim()
            : node.type;
        return (
          <g key={node.id} transform={`translate(${pos.x}, ${pos.y})`}>
            <rect
              x="0"
              y="0"
              width={nodeW}
              height={nodeH}
              rx="6"
              fill="#1c222d"
              stroke="#3b475c"
              stroke-width="1.5"
            />
            <rect x="0" y="0" width="4" height={nodeH} rx="2" fill="#5b8cff" />
            <circle cx="0" cy={nodeH / 2} r="3.5" fill="#7ea5ff" />
            <circle cx={nodeW} cy={nodeH / 2} r="3.5" fill="#7ea5ff" />
            <text
              x="12"
              y="18"
              fill="#e7edf7"
              font-size="11"
              font-weight="600"
              font-family="Inter, system-ui, sans-serif"
            >
              {label.slice(0, 20)}
            </text>
            <text
              x="12"
              y="33"
              fill="#8f9db5"
              font-size="9.5"
              font-family="JetBrains Mono, monospace"
            >
              {node.type.slice(0, 22)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function MotionAndRigNativeSvg({
  clips,
  stateMachines,
  rigs,
  playTimeMs,
}: {
  clips: readonly AnimationClip[];
  stateMachines: readonly AnimationStateMachine[];
  rigs: readonly RigDefinition[];
  playTimeMs: number;
}) {
  // 1. If a Rig is present, render live evaluated FK bones via FOLIO's native FK evaluator.
  if (rigs.length > 0) {
    const primaryRig = rigs[0];
    const clipBonePoses =
      clips.length > 0 ? evaluateClipsBonePosesAtTime(clips, playTimeMs) : {};
    const evaluated = evaluateRigFk(primaryRig, clipBonePoses[primaryRig.id] ?? {});
    const bones = evaluated.boneOrder
      .map((boneId) => evaluated.bonesById[boneId])
      .filter((bone): bone is NonNullable<typeof bone> => Boolean(bone));

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const bone of bones) {
      minX = Math.min(minX, bone.headX, bone.tailX);
      minY = Math.min(minY, bone.headY, bone.tailY);
      maxX = Math.max(maxX, bone.headX, bone.tailX);
      maxY = Math.max(maxY, bone.headY, bone.tailY);
    }
    const pad = 28;
    const viewBox =
      bones.length > 0
        ? `${Math.floor(minX - pad)} ${Math.floor(minY - pad)} ${Math.ceil(Math.max(120, maxX - minX + pad * 2))} ${Math.ceil(Math.max(80, maxY - minY + pad * 2))}`
        : '0 0 360 160';

    return (
      <svg
        class="template-visual-preview-svg"
        data-testid="template-visual-preview-svg"
        data-preview-kind="rig"
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`Native Bone Rig preview for ${primaryRig.name}`}
      >
        {bones.map((bone) => (
          <g key={bone.boneId}>
            <line
              x1={bone.headX}
              y1={bone.headY}
              x2={bone.tailX}
              y2={bone.tailY}
              stroke="#46d39a"
              stroke-width="3.5"
              stroke-linecap="round"
            />
            <circle
              cx={bone.headX}
              cy={bone.headY}
              r="5"
              fill="#11161f"
              stroke="#46d39a"
              stroke-width="2"
            />
            <circle cx={bone.tailX} cy={bone.tailY} r="3" fill="#9bf2cc" />
          </g>
        ))}
      </svg>
    );
  }

  // 2. If a State Machine is present without rigs, render its states and transition graph.
  if (stateMachines.length > 0 && clips.length === 0) {
    const sm = stateMachines[0];
    const cardW = 112;
    const cardH = 38;
    const positions = new Map<string, { x: number; y: number }>();
    sm.states.forEach((state, idx) => {
      positions.set(state.id, {
        x: state.editorPosition?.x ?? 24 + (idx % 3) * 144,
        y: state.editorPosition?.y ?? 32 + Math.floor(idx / 3) * 72,
      });
    });
    const width = Math.max(360, 48 + Math.min(3, Math.max(1, sm.states.length)) * 144);
    const height = Math.max(128, 64 + Math.ceil(Math.max(1, sm.states.length) / 3) * 72);

    return (
      <svg
        class="template-visual-preview-svg"
        data-testid="template-visual-preview-svg"
        data-preview-kind="state-machine"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`Native State Machine preview for ${sm.name}`}
      >
        {sm.transitions.map((tr) => {
          const from = positions.get(tr.fromStateId);
          const to = positions.get(tr.toStateId);
          if (!from || !to) return null;
          return (
            <line
              key={tr.id}
              x1={from.x + cardW / 2}
              y1={from.y + cardH / 2}
              x2={to.x + cardW / 2}
              y2={to.y + cardH / 2}
              stroke="#7ea5ff"
              stroke-width="2"
              stroke-dasharray="4 3"
            />
          );
        })}
        {sm.states.map((state) => {
          const pos = positions.get(state.id)!;
          const isDefault = state.id === sm.defaultStateId;
          return (
            <g key={state.id} transform={`translate(${pos.x}, ${pos.y})`}>
              <rect
                x="0"
                y="0"
                width={cardW}
                height={cardH}
                rx="6"
                fill="#1c222d"
                stroke={isDefault ? '#46d39a' : '#4a5a75'}
                stroke-width={isDefault ? '2' : '1.4'}
              />
              <text
                x="10"
                y="23"
                fill="#eef3fa"
                font-size="11"
                font-weight="600"
                font-family="Inter, system-ui, sans-serif"
              >
                {state.name.slice(0, 14)}
              </text>
            </g>
          );
        })}
      </svg>
    );
  }

  // 3. Keyframe clip track timeline schematic with live playhead.
  const clip = clips[0];
  const duration = Math.max(100, clip?.durationMs ?? 1000);
  const trackRows = [
    ...(clip?.tracks ?? []).map((track) => ({
      id: track.id,
      label: track.property,
      times: track.keyframes.map((kf) => kf.timeMs),
    })),
    ...(clip?.boneTracks ?? []).map((bt) => ({
      id: bt.id,
      label: `bone.${bt.boneId.slice(0, 7)}`,
      times: bt.keyframes.map((kf) => kf.timeMs),
    })),
  ].slice(0, 6);

  const chartLeft = 96;
  const chartRight = 384;
  const chartWidth = chartRight - chartLeft;
  const rowHeight = 24;
  const height = Math.max(116, 44 + Math.max(1, trackRows.length) * rowHeight);
  const playheadX = chartLeft + ((playTimeMs % duration) / duration) * chartWidth;

  return (
    <svg
      class="template-visual-preview-svg"
      data-testid="template-visual-preview-svg"
      data-preview-kind="animation"
      viewBox={`0 0 404 ${height}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`Native Animation Timeline preview for ${clip?.name ?? 'Animation'}`}
    >
      <rect x="0" y="0" width="404" height={height} fill="transparent" />
      <text
        x="12"
        y="18"
        fill="#b8c4d9"
        font-size="10.5"
        font-weight="600"
        font-family="Inter, system-ui, sans-serif"
      >
        {(clip?.name ?? 'Animation Clip').slice(0, 26)}
      </text>
      <text
        x={chartRight}
        y="18"
        text-anchor="end"
        fill="#8b9ab3"
        font-size="9.5"
        font-family="JetBrains Mono, monospace"
      >
        {(duration / 1000).toFixed(2)}s
      </text>
      <line x1={chartLeft} y1="26" x2={chartRight} y2="26" stroke="#30394a" stroke-width="1" />

      {trackRows.map((row, idx) => {
        const y = 40 + idx * rowHeight;
        return (
          <g key={row.id}>
            <text
              x="12"
              y={y + 4}
              fill="#d7e0ef"
              font-size="10"
              font-family="JetBrains Mono, monospace"
            >
              {row.label.slice(0, 12)}
            </text>
            <line
              x1={chartLeft}
              y1={y}
              x2={chartRight}
              y2={y}
              stroke="#2d3646"
              stroke-width="2"
            />
            {row.times.map((timeMs, kfIndex) => {
              const cx = chartLeft + Math.min(1, Math.max(0, timeMs / duration)) * chartWidth;
              return (
                <polygon
                  key={`${row.id}-${kfIndex}`}
                  points={`${cx},${y - 5} ${cx + 5},${y} ${cx},${y + 5} ${cx - 5},${y}`}
                  fill="#5b8cff"
                  stroke="#dce7ff"
                  stroke-width="1"
                />
              );
            })}
          </g>
        );
      })}

      <line
        x1={playheadX}
        y1="24"
        x2={playheadX}
        y2={height - 10}
        stroke="#46d39a"
        stroke-width="1.5"
      />
    </svg>
  );
}

/**
 * Native FOLIO Visual Preview for Universal Template Package V1 content.
 * Renders real live vector artwork through FOLIO's `<DocumentArtworkContent />`,
 * Auto-Layout, Component Contract resolution, and Motion/Rig evaluator — never
 * screenshots or raster thumbnails.
 */
export function TemplateVisualPreview({
  content,
  kind,
  projectComponents,
  projectAssets,
  designTokens,
  variant = 'detail',
  testId,
}: TemplateVisualPreviewProps) {
  const uniquePrefix = useId();
  const [, setAssetCacheRevision] = useState(() => getAssetCacheRevision());

  useEffect(() =>
    subscribeAssetCacheUpdates(() => {
      setAssetCacheRevision(getAssetCacheRevision());
    }),
  []);

  const targets = useMemo(() => buildPreviewTargets(content, kind), [content, kind]);
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(
    () => targets[0]?.id ?? null,
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [playTimeMs, setPlayTimeMs] = useState(0);

  useEffect(() => {
    setSelectedTargetId((current) => {
      if (current && targets.some((item) => item.id === current)) return current;
      return targets[0]?.id ?? null;
    });
    setIsPlaying(false);
    setPlayTimeMs(0);
  }, [targets]);

  const activeTarget = useMemo(
    () => targets.find((item) => item.id === selectedTargetId) ?? targets[0] ?? null,
    [targets, selectedTargetId],
  );

  const activeClips = useMemo<AnimationClip[]>(() => {
    if (!activeTarget) return [];
    if (activeTarget.kind === 'logic') return [];
    return activeTarget.clips;
  }, [activeTarget]);

  const previewDurationMs = useMemo(() => getPreviewDurationMs(activeClips), [activeClips]);
  const canAnimate = activeClips.length > 0;

  useEffect(() => {
    if (!isPlaying || !canAnimate) return;
    let rafId = 0;
    let startTimestamp: number | null = null;
    const baseOffset = playTimeMs;

    const tick = (now: number) => {
      if (startTimestamp === null) startTimestamp = now;
      const elapsed = now - startTimestamp;
      setPlayTimeMs((baseOffset + elapsed) % previewDurationMs);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying, canAnimate, previewDurationMs]);

  const mergedComponents = useMemo(
    () => mergeById(content.components, projectComponents),
    [content.components, projectComponents],
  );
  const mergedAssets = useMemo(
    () => mergeById(content.assets, projectAssets),
    [content.assets, projectAssets],
  );

  const maskBase = useMemo(
    () => `folio-tpl-prev-${sanitizeMaskIdSegment(uniquePrefix)}`,
    [uniquePrefix],
  );

  const canvasPreviewModel = useMemo(() => {
    if (!activeTarget) return null;

    if (activeTarget.kind === 'page') {
      const baseDoc = activeTarget.page.document;
      const evaluated =
        playTimeMs > 0 || isPlaying
          ? evaluateDocumentWithRigsAtTime(baseDoc, activeTarget.clips, playTimeMs).document
          : baseDoc;
      const rawBg = (baseDoc.background ?? '').trim();
      const isTransparent = isTransparentColor(rawBg);
      return {
        document: evaluated,
        viewBox: `0 0 ${Math.max(1, baseDoc.width)} ${Math.max(1, baseDoc.height)}`,
        artboardRect: {
          width: baseDoc.width,
          height: baseDoc.height,
          background: isTransparent ? 'transparent' : rawBg,
          isTransparent,
        },
        caption: `${baseDoc.width} × ${baseDoc.height} · ${baseDoc.nodes.length} ${baseDoc.nodes.length === 1 ? 'layer' : 'layers'}`,
      };
    }

    if (activeTarget.kind === 'component') {
      const resolvedNodes = resolveComponentDefaultNodes(activeTarget.component, designTokens);
      const baseDoc: FolioDocument = {
        ...activeTarget.component.document,
        nodes: resolvedNodes,
      };
      const evaluated =
        playTimeMs > 0 || isPlaying
          ? evaluateDocumentWithRigsAtTime(baseDoc, activeTarget.clips, playTimeMs).document
          : baseDoc;
      const { viewBox } = computeNodesViewBox(
        evaluated.nodes,
        baseDoc.width,
        baseDoc.height,
        designTokens,
      );
      return {
        document: evaluated,
        viewBox,
        artboardRect: null,
        caption: `${baseDoc.width} × ${baseDoc.height} · ${baseDoc.nodes.length} ${baseDoc.nodes.length === 1 ? 'layer' : 'layers'}`,
      };
    }

    if (activeTarget.kind === 'nodes') {
      const baseDoc: FolioDocument = {
        id: 'template-nodes-preview-doc',
        name: 'Template Layers Preview',
        width: 1280,
        height: 720,
        background: 'transparent',
        nodes: activeTarget.nodes,
        ...(activeTarget.rigs.length > 0 ? { rigs: activeTarget.rigs } : {}),
      };
      const evaluated =
        playTimeMs > 0 || isPlaying
          ? evaluateDocumentWithRigsAtTime(baseDoc, activeTarget.clips, playTimeMs).document
          : baseDoc;
      const { viewBox } = computeNodesViewBox(
        evaluated.nodes,
        baseDoc.width,
        baseDoc.height,
        designTokens,
      );
      return {
        document: evaluated,
        viewBox,
        artboardRect: null,
        caption: `${activeTarget.nodes.length} ${activeTarget.nodes.length === 1 ? 'layer' : 'layers'}`,
      };
    }

    return null;
  }, [activeTarget, designTokens, isPlaying, playTimeMs]);

  const isCardVariant = variant === 'card';

  return (
    <div
      class={`template-visual-preview is-${variant}`}
      data-testid={testId ?? 'template-visual-preview'}
    >
      {!isCardVariant && (
        <div class="template-visual-preview-bar">
          <div class="template-visual-preview-title">
            <strong>Native Visual Preview</strong>
            {canvasPreviewModel && (
              <span class="template-mono">{canvasPreviewModel.caption}</span>
            )}
            {activeTarget?.kind === 'logic' && (
              <span class="template-mono">
                {activeTarget.graph.nodes.length} nodes · {activeTarget.graph.connections.length}{' '}
                connections
              </span>
            )}
            {activeTarget?.kind === 'motion' && (
              <span class="template-mono">
                {activeTarget.clips.length} clips · {activeTarget.stateMachines.length} SM ·{' '}
                {activeTarget.rigs.length} rigs
              </span>
            )}
          </div>

          {canAnimate && (
            <div class="template-visual-preview-playback">
              <span class="template-mono">
                {(playTimeMs / 1000).toFixed(1)}s/{(previewDurationMs / 1000).toFixed(1)}s
              </span>
              <button
                type="button"
                class="template-preview-play-btn"
                data-testid="template-preview-play-btn"
                aria-pressed={isPlaying}
                onClick={() => setIsPlaying((current) => !current)}
              >
                {isPlaying ? 'Pause' : 'Play'}
              </button>
            </div>
          )}
        </div>
      )}

      {!isCardVariant && targets.length > 1 && (
        <div
          class="template-visual-preview-switcher"
          role="tablist"
          aria-label="Preview template content"
        >
          {targets.slice(0, 6).map((target) => (
            <button
              key={target.id}
              type="button"
              role="tab"
              aria-selected={activeTarget?.id === target.id}
              class={`template-preview-target-btn ${activeTarget?.id === target.id ? 'active' : ''}`}
              onClick={() => {
                setSelectedTargetId(target.id);
                setIsPlaying(false);
                setPlayTimeMs(0);
              }}
            >
              {target.label}
            </button>
          ))}
        </div>
      )}

      <div class="template-visual-preview-stage">
        {!activeTarget ? (
          <div class="template-visual-preview-empty">
            No previewable native content extracted yet.
          </div>
        ) : canvasPreviewModel ? (
          <svg
            class="template-visual-preview-svg"
            data-testid="template-visual-preview-svg"
            data-preview-kind={activeTarget.kind}
            viewBox={canvasPreviewModel.viewBox}
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label={`Native visual preview for ${activeTarget.label}`}
          >
            {canvasPreviewModel.artboardRect?.isTransparent && (
              <defs>
                <pattern
                  id={`${maskBase}-checker`}
                  width="36"
                  height="36"
                  patternUnits="userSpaceOnUse"
                >
                  <rect width="36" height="36" fill="#f8fafc" />
                  <rect width="18" height="18" fill="#e2e8f0" />
                  <rect x="18" y="18" width="18" height="18" fill="#e2e8f0" />
                </pattern>
              </defs>
            )}
            {canvasPreviewModel.artboardRect && (
              <rect
                x="0"
                y="0"
                width={canvasPreviewModel.artboardRect.width}
                height={canvasPreviewModel.artboardRect.height}
                fill={
                  canvasPreviewModel.artboardRect.isTransparent
                    ? `url(#${maskBase}-checker)`
                    : canvasPreviewModel.artboardRect.background
                }
                stroke="rgba(128, 146, 176, 0.45)"
                stroke-width="2"
              />
            )}
            <DocumentArtworkContent
              document={canvasPreviewModel.document}
              components={mergedComponents}
              maskPrefix={`${maskBase}-${sanitizeMaskIdSegment(activeTarget.id)}`}
              tokens={designTokens}
              assets={mergedAssets}
            />
          </svg>
        ) : activeTarget.kind === 'logic' ? (
          <LogicGraphNativeSvg graph={activeTarget.graph} />
        ) : activeTarget.kind === 'motion' ? (
          <MotionAndRigNativeSvg
            clips={activeTarget.clips}
            stateMachines={activeTarget.stateMachines}
            rigs={activeTarget.rigs}
            playTimeMs={playTimeMs}
          />
        ) : null}
      </div>
    </div>
  );
}
