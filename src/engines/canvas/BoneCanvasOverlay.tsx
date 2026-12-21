import { memo } from 'preact/compat';
import type {
  BonePose,
  DesignNode,
  DocumentRigPoseInput,
  RigBone,
  RigDefinition,
  RigPoseMap,
} from '../../core/document/types';
import {
  canReparentBone,
  evaluateRigFk,
  hasNonRestPose,
  type DocumentRigsEvaluationResult,
  type EvaluatedBoneState,
  type Point2D,
  type RigEvaluationResult,
  type RigIkStatus,
} from '../rig';
import type { CanvasToolId } from './tools/types';

export interface DraftCreateBonePreview {
  readonly start: Point2D;
  readonly end: Point2D;
  readonly parentBoneId: string | null;
}

export interface CanvasRigIkFeedback {
  readonly rigId: string;
  readonly endEffectorBoneId: string;
  readonly target: Point2D;
  readonly status: RigIkStatus;
  readonly errorPx: number;
  readonly iterations: number;
  readonly chainBoneIds: readonly string[];
  readonly clampedBoneIds: readonly string[];
}

export interface CanvasRigEditorProps {
  readonly active: boolean;
  readonly rigs: readonly RigDefinition[];
  readonly evaluatedRigs: DocumentRigsEvaluationResult | null;
  readonly selectedRigId: string | null;
  readonly selectedBoneId: string | null;
  readonly reparentSourceBoneId: string | null;
  readonly activePosesByRigId: Readonly<DocumentRigPoseInput>;
  readonly onSelectBone: (rigId: string | null, boneId: string | null) => void;
  readonly onCreateBoneFromDrag: (
    start: Point2D,
    end: Point2D,
    options?: { rigId?: string | null; parentBoneId?: string | null },
  ) => void;
  readonly onUpdateRig: (
    rig: RigDefinition,
    description: string,
    coalesceKey?: string,
  ) => void;
  readonly onCycleBoneJoint: (rigId: string, boneId: string) => void;
  readonly onReparentBoneClick: (rigId: string, targetBoneId: string | null) => void;
  readonly onBindNodeToSelectedBone: (nodeId: string) => void;
  readonly onUnbindNodeOrBone: (target: { nodeId?: string; rigId?: string; boneId?: string }) => void;
  readonly onUpdateLiveBonePose: (rigId: string, boneId: string, pose: BonePose) => void;
  readonly onUpdateLiveRigPose?: (rigId: string, poses: RigPoseMap) => void;
  readonly ikFeedback?: CanvasRigIkFeedback | null;
  readonly onUpdateIkFeedback?: (feedback: CanvasRigIkFeedback | null) => void;
  readonly onToggleRootAnchorPinned: (rigId: string) => void;
  readonly onCommitRigEdit?: () => void;
  readonly onNotice?: (message: string) => void;
}

export interface BoneCanvasOverlayProps {
  readonly rigs: readonly RigDefinition[];
  readonly evaluatedRigs: DocumentRigsEvaluationResult | null;
  readonly canvasNodes: readonly DesignNode[];
  readonly toolId: CanvasToolId;
  readonly selectedRigId: string | null;
  readonly selectedBoneId: string | null;
  readonly reparentSourceBoneId: string | null;
  readonly activePosesByRigId: Readonly<DocumentRigPoseInput>;
  readonly draftCreateBone: DraftCreateBonePreview | null;
  readonly hoveredBoneId: string | null;
  readonly hoveredNodeId: string | null;
  readonly ikFeedback?: CanvasRigIkFeedback | null;
  readonly invZoom: number;
  readonly interactive: boolean;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function computeBonePolygonPoints(
  head: Point2D,
  tail: Point2D,
  invZoom: number,
): string {
  const dx = tail.x - head.x;
  const dy = tail.y - head.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) {
    const r = 4 * invZoom;
    return `${head.x - r},${head.y} ${head.x},${head.y - r} ${head.x + r},${head.y} ${head.x},${head.y + r}`;
  }
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const collarDist = Math.min(len * 0.24, Math.max(8 * invZoom, len * 0.16));
  const halfWidth = Math.min(Math.max(4.5 * invZoom, len * 0.085), 11 * invZoom);
  const cx = head.x + ux * collarDist;
  const cy = head.y + uy * collarDist;
  const p1x = cx + nx * halfWidth;
  const p1y = cy + ny * halfWidth;
  const p2x = cx - nx * halfWidth;
  const p2y = cy - ny * halfWidth;
  return `${head.x.toFixed(2)},${head.y.toFixed(2)} ${p1x.toFixed(2)},${p1y.toFixed(2)} ${tail.x.toFixed(2)},${tail.y.toFixed(2)} ${p2x.toFixed(2)},${p2y.toFixed(2)}`;
}

function describeArcSectorPath(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number,
): string {
  const clampedSpan = Math.min(359.5, Math.max(0.5, endDeg - startDeg));
  const sRad = startDeg * DEG_TO_RAD;
  const eRad = (startDeg + clampedSpan) * DEG_TO_RAD;
  const x1 = cx + Math.cos(sRad) * radius;
  const y1 = cy + Math.sin(sRad) * radius;
  const x2 = cx + Math.cos(eRad) * radius;
  const y2 = cy + Math.sin(eRad) * radius;
  const largeArc = clampedSpan > 180 ? 1 : 0;
  return `M ${cx.toFixed(2)} ${cy.toFixed(2)} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
}

function getNodeVisualCenter(node: DesignNode): Point2D {
  return {
    x: node.x + node.width / 2,
    y: node.y + node.height / 2,
  };
}

function getBonePoseDeltaSummary(
  rigId: string,
  boneId: string,
  activePosesByRigId: Readonly<DocumentRigPoseInput>,
): boolean {
  const pose = activePosesByRigId[rigId]?.[boneId];
  if (!pose) return false;
  return (
    Math.abs(pose.rotationDeg ?? 0) > 1e-4 ||
    Math.abs(pose.translateX ?? 0) > 1e-4 ||
    Math.abs(pose.translateY ?? 0) > 1e-4 ||
    Math.abs(pose.slide ?? 0) > 1e-4 ||
    Math.abs((pose.stretch ?? 1) - 1) > 1e-4
  );
}

export const BoneCanvasOverlay = memo(function BoneCanvasOverlay({
  rigs,
  evaluatedRigs,
  canvasNodes,
  toolId,
  selectedRigId,
  selectedBoneId,
  reparentSourceBoneId,
  activePosesByRigId,
  draftCreateBone,
  hoveredBoneId,
  hoveredNodeId,
  ikFeedback = null,
  invZoom,
  interactive,
}: BoneCanvasOverlayProps) {
  const nodeById = new Map(canvasNodes.map((node) => [node.id, node]));
  const isBindTool = toolId === 'bone-bind';
  const isUnbindTool = toolId === 'bone-unbind';
  const isEditTool = toolId === 'bone-edit';
  const isPoseTool = toolId === 'bone-pose';
  const isIkTool = toolId === 'bone-ik';
  const isAnchorTool = toolId === 'bone-anchor';
  const isJointTool = toolId === 'bone-joint';
  const isReparentTool = toolId === 'bone-reparent';
  const hoveredNode = (isBindTool || isUnbindTool) && hoveredNodeId ? nodeById.get(hoveredNodeId) ?? null : null;

  const sw = Math.max(0.75, 1.4 * invZoom);
  const swThin = Math.max(0.6, 1.0 * invZoom);
  const handleR = 4.6 * invZoom;
  const hitR = 9 * invZoom;
  const rootSize = 6.5 * invZoom;

  const renderJointLimits = (
    rig: RigDefinition,
    bone: RigBone,
    evalBone: EvaluatedBoneState,
    evalRig: RigEvaluationResult,
  ) => {
    const parentEval = bone.parentBoneId ? evalRig.bonesById[bone.parentBoneId] ?? null : null;
    const parentWorldRotDeg = parentEval
      ? parentEval.worldRotationDeg
      : (rig.rootAnchor.rotationDeg ?? 0);
    const baseRotDeg = parentWorldRotDeg + bone.restPose.rotationDeg;
    const headX = evalBone.headX;
    const headY = evalBone.headY;
    const limits = bone.joint.limits;

    if (bone.joint.type === 'hinge') {
      const minRot = limits?.minRotationDeg;
      const maxRot = limits?.maxRotationDeg;
      if (minRot !== undefined || maxRot !== undefined) {
        const startDeg = baseRotDeg + (minRot ?? -180);
        const endDeg = baseRotDeg + (maxRot ?? 180);
        const radius = Math.max(18 * invZoom, Math.min(evalBone.effectiveLength * 0.45, 42 * invZoom));
        return (
          <path
            class="canvas-bone-limit-arc"
            d={describeArcSectorPath(headX, headY, radius, startDeg, endDeg)}
            stroke-width={swThin}
            pointer-events="none"
          />
        );
      }
    }

    if (bone.joint.type === 'slider') {
      const axis = bone.joint.sliderAxis ?? { x: 1, y: 0 };
      const axisLen = Math.hypot(axis.x, axis.y) || 1;
      const ax = axis.x / axisLen;
      const ay = axis.y / axisLen;
      const parentRad = parentWorldRotDeg * DEG_TO_RAD;
      const pCos = Math.cos(parentRad);
      const pSin = Math.sin(parentRad);
      const wx = ax * pCos - ay * pSin;
      const wy = ax * pSin + ay * pCos;
      const minT = limits?.minTranslate ?? -48;
      const maxT = limits?.maxTranslate ?? 48;
      const clampedDx = evalBone.clampedLocalPose.translateX;
      const clampedDy = evalBone.clampedLocalPose.translateY;
      const originX = headX - (clampedDx * pCos - clampedDy * pSin);
      const originY = headY - (clampedDx * pSin + clampedDy * pCos);
      const x1 = originX + wx * minT;
      const y1 = originY + wy * minT;
      const x2 = originX + wx * maxT;
      const y2 = originY + wy * maxT;
      const tickX = -wy * 4.5 * invZoom;
      const tickY = wx * 4.5 * invZoom;
      return (
        <g class="canvas-bone-slider-rail" data-testid={`bone-slider-rail-${bone.id}`} pointer-events="none">
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke-width={sw * 1.15}
            stroke-dasharray={`${3.5 * invZoom} ${2.5 * invZoom}`}
          />
          <line x1={x1 - tickX} y1={y1 - tickY} x2={x1 + tickX} y2={y1 + tickY} stroke-width={sw} />
          <line x1={x2 - tickX} y1={y2 - tickY} x2={x2 + tickX} y2={y2 + tickY} stroke-width={sw} />
        </g>
      );
    }

    if (bone.joint.type === 'free') {
      const minRot = limits?.minRotationDeg;
      const maxRot = limits?.maxRotationDeg;
      const minX = limits?.minTranslateX ?? limits?.minTranslate;
      const maxX = limits?.maxTranslateX ?? limits?.maxTranslate;
      const minY = limits?.minTranslateY ?? limits?.minTranslate;
      const maxY = limits?.maxTranslateY ?? limits?.maxTranslate;
      const hasRot = minRot !== undefined || maxRot !== undefined;
      const hasBox = minX !== undefined || maxX !== undefined || minY !== undefined || maxY !== undefined;
      if (!hasRot && !hasBox) return null;
      const radius = Math.max(18 * invZoom, Math.min(evalBone.effectiveLength * 0.45, 42 * invZoom));
      const bx = minX ?? -40;
      const by = minY ?? -40;
      const bw = (maxX ?? 40) - bx;
      const bh = (maxY ?? 40) - by;
      const parentRad = parentWorldRotDeg * DEG_TO_RAD;
      const pCos = Math.cos(parentRad);
      const pSin = Math.sin(parentRad);
      const clampedDx = evalBone.clampedLocalPose.translateX;
      const clampedDy = evalBone.clampedLocalPose.translateY;
      const originX = headX - (clampedDx * pCos - clampedDy * pSin);
      const originY = headY - (clampedDx * pSin + clampedDy * pCos);
      return (
        <g pointer-events="none">
          {hasBox && (
            <rect
              class="canvas-bone-free-bounds"
              data-testid={`bone-free-bounds-${bone.id}`}
              x={originX + bx}
              y={originY + by}
              width={Math.max(4, bw)}
              height={Math.max(4, bh)}
              transform={Math.abs(parentWorldRotDeg) > 1e-4 ? `rotate(${parentWorldRotDeg} ${originX} ${originY})` : undefined}
              stroke-width={swThin}
              stroke-dasharray={`${3 * invZoom} ${3 * invZoom}`}
            />
          )}
          {hasRot && (
            <path
              class="canvas-bone-limit-arc"
              d={describeArcSectorPath(headX, headY, radius, baseRotDeg + (minRot ?? -180), baseRotDeg + (maxRot ?? 180))}
              stroke-width={swThin}
            />
          )}
        </g>
      );
    }

    return null;
  };

  return (
    <g
      class="canvas-bone-rig-overlay"
      data-testid="canvas-bone-rig-overlay"
      data-active-tool={toolId}
      data-folio-inv-zoom={invZoom}
      data-folio-inv-zoom={invZoom}
    >
      {/* Hover highlight on target Canvas node for Bind / Unbind tools */}
      {hoveredNode && (
        <rect
          class={isUnbindTool ? 'canvas-bone-bind-target is-unbind' : 'canvas-bone-bind-target'}
          x={hoveredNode.x - 2 * invZoom}
          y={hoveredNode.y - 2 * invZoom}
          width={hoveredNode.width + 4 * invZoom}
          height={hoveredNode.height + 4 * invZoom}
          rx={3 * invZoom}
          stroke-width={sw * 1.4}
          stroke-dasharray={`${5 * invZoom} ${3 * invZoom}`}
          pointer-events="none"
        />
      )}

      {rigs.map((rig) => {
        const evalRig =
          evaluatedRigs?.results.find((entry) => entry.rigId === rig.id) ??
          evaluateRigFk(rig, activePosesByRigId[rig.id]);
        const rigHasLivePose = hasNonRestPose(activePosesByRigId, rig.id);
        const restEvalRig = rigHasLivePose ? evaluateRigFk(rig) : null;
        const isRigSelected = rig.id === selectedRigId;

        const activeIkEndEffector =
          isIkTool && isRigSelected && selectedBoneId && evalRig.valid
            ? (rig.bones.find((entry) => entry.id === selectedBoneId) ?? null)
            : null;
        const activeIkEvalEndEffector = activeIkEndEffector
          ? (evalRig.bonesById[activeIkEndEffector.id] ?? null)
          : null;
        const matchingIkFeedback =
          activeIkEndEffector &&
          ikFeedback &&
          ikFeedback.rigId === rig.id &&
          ikFeedback.endEffectorBoneId === activeIkEndEffector.id
            ? ikFeedback
            : null;
        const activeIkChainSet = new Set<string>();
        if (activeIkEndEffector) {
          if (matchingIkFeedback && matchingIkFeedback.chainBoneIds.length > 0) {
            for (const id of matchingIkFeedback.chainBoneIds) activeIkChainSet.add(id);
          } else {
            const boneById = new Map(rig.bones.map((entry) => [entry.id, entry]));
            let cursor: RigBone | undefined = activeIkEndEffector;
            let guard = 0;
            while (cursor && guard <= rig.bones.length) {
              activeIkChainSet.add(cursor.id);
              cursor = cursor.parentBoneId ? boneById.get(cursor.parentBoneId) : undefined;
              guard += 1;
            }
          }
        }

        return (
          <g
            key={rig.id}
            class={'canvas-rig-group' + (isRigSelected ? ' is-selected-rig' : '')}
            data-rig-id={rig.id}
          >
            {/* Ghost rest skeleton when live pose preview deviates from rest */}
            {restEvalRig && (
              <g class="canvas-bone-rest-ghost" pointer-events="none">
                {rig.bones.map((bone) => {
                  const restBone = restEvalRig.bonesById[bone.id];
                  if (!restBone) return null;
                  return (
                    <polygon
                      key={`ghost-${bone.id}`}
                      points={computeBonePolygonPoints(
                        { x: restBone.headX, y: restBone.headY },
                        { x: restBone.tailX, y: restBone.tailY },
                        invZoom,
                      )}
                      stroke-width={swThin}
                      stroke-dasharray={`${3 * invZoom} ${2.5 * invZoom}`}
                    />
                  );
                })}
              </g>
            )}

            {/* Binding tether lines connecting bound Canvas nodes to their bone */}
            <g class="canvas-bone-bindings-layer" pointer-events="none">
              {rig.bindings.map((binding) => {
                const evalBone = evalRig.bonesById[binding.boneId];
                if (!evalBone) return null;
                const boneMid: Point2D = {
                  x: (evalBone.headX + evalBone.tailX) * 0.5,
                  y: (evalBone.headY + evalBone.tailY) * 0.5,
                };
                const targetNode = nodeById.get(binding.targetNodeId);
                const isSelectedBoneBinding =
                  rig.id === selectedRigId && binding.boneId === selectedBoneId;

                if (!targetNode) {
                  return (
                    <g
                      key={`missing-${binding.id}`}
                      class="canvas-bone-binding-missing"
                      transform={`translate(${boneMid.x}, ${boneMid.y - 10 * invZoom})`}
                    >
                      <circle r={5 * invZoom} stroke-width={swThin} />
                      <text
                        text-anchor="middle"
                        dominant-baseline="central"
                        font-size={7 * invZoom}
                      >
                        !
                      </text>
                    </g>
                  );
                }

                const center = getNodeVisualCenter(targetNode);
                return (
                  <g
                    key={binding.id}
                    class={
                      'canvas-bone-binding-tether'
                      + (isSelectedBoneBinding ? ' is-selected' : '')
                      + (isUnbindTool && hoveredNodeId === binding.targetNodeId ? ' is-unbind-hover' : '')
                    }
                  >
                    <line
                      x1={boneMid.x}
                      y1={boneMid.y}
                      x2={center.x}
                      y2={center.y}
                      stroke-width={isSelectedBoneBinding ? sw * 1.15 : swThin}
                      stroke-dasharray={`${3 * invZoom} ${3 * invZoom}`}
                    />
                    <circle
                      cx={center.x}
                      cy={center.y}
                      r={(isSelectedBoneBinding ? 3.5 : 2.5) * invZoom}
                      stroke-width={swThin}
                    />
                  </g>
                );
              })}
            </g>

            {/* Parent-to-child dashed hierarchy connectors */}
            <g class="canvas-bone-connectors-layer" pointer-events="none">
              {rig.bones.map((bone) => {
                if (!bone.parentBoneId) return null;
                const evalBone = evalRig.bonesById[bone.id];
                const parentEval = evalRig.bonesById[bone.parentBoneId];
                if (!evalBone || !parentEval) return null;
                const ratio = bone.attachRatio ?? 1;
                const attachX =
                  parentEval.headX + (parentEval.tailX - parentEval.headX) * ratio;
                const attachY =
                  parentEval.headY + (parentEval.tailY - parentEval.headY) * ratio;
                const gap = Math.hypot(evalBone.headX - attachX, evalBone.headY - attachY);
                if (gap < 2) return null;
                return (
                  <line
                    key={`conn-${bone.id}`}
                    class="canvas-bone-parent-connector"
                    data-folio-bone-connector={bone.id}
                    data-rig-id={rig.id}
                    data-folio-bone-connector={bone.id}
                    data-rig-id={rig.id}
                    x1={attachX}
                    y1={attachY}
                    x2={evalBone.headX}
                    y2={evalBone.headY}
                    stroke-width={swThin}
                    stroke-dasharray={`${3.5 * invZoom} ${2.5 * invZoom}`}
                  />
                );
              })}
            </g>

            {/* Bones & Joint Pivots */}
            {rig.bones.map((bone) => {
              const evalBone = evalRig.bonesById[bone.id];
              if (!evalBone) return null;
              const isSelected = rig.id === selectedRigId && bone.id === selectedBoneId;
              const isHovered = hoveredBoneId === bone.id;
              const isReparentSource =
                isReparentTool && rig.id === selectedRigId && reparentSourceBoneId === bone.id;
              const reparentCandidate =
                isReparentTool && reparentSourceBoneId && rig.id === selectedRigId && reparentSourceBoneId !== bone.id
                  ? canReparentBone(rig, reparentSourceBoneId, bone.id)
                  : null;
              const isPosed = getBonePoseDeltaSummary(rig.id, bone.id, activePosesByRigId);

              const dirRad = evalBone.worldRotationDeg * DEG_TO_RAD;
              const rotateHandleOffset = Math.max(14 * invZoom, 12 * invZoom);
              const rotHandleX = evalBone.tailX + Math.cos(dirRad) * rotateHandleOffset;
              const rotHandleY = evalBone.tailY + Math.sin(dirRad) * rotateHandleOffset;
              const showLimits = isSelected || (isJointTool && isHovered);
              const showDirectHandles =
                interactive &&
                isSelected &&
                (isEditTool || isPoseTool || toolId === 'bone-select');
              const showRotateHandle =
                showDirectHandles &&
                (isEditTool ||
                  (isPoseTool && (bone.joint.type === 'hinge' || bone.joint.type === 'free')));
              const showTailHandle =
                showDirectHandles &&
                (isEditTool ||
                  (isPoseTool &&
                    !bone.capabilities.rigid &&
                    (bone.capabilities.stretch || bone.capabilities.squashStretch)));
              const showHeadHandle =
                showDirectHandles &&
                (isEditTool ||
                  (isPoseTool && (bone.joint.type === 'slider' || bone.joint.type === 'free')));

              const isInIkChain = isIkTool && activeIkChainSet.has(bone.id);
              const isIkEndEffector = isIkTool && activeIkEndEffector?.id === bone.id;
              const isIkClamped = Boolean(
                matchingIkFeedback?.clampedBoneIds.includes(bone.id),
              );

              const boneClasses = [
                'canvas-bone-item',
                `is-joint-${bone.joint.type}`,
                isSelected ? 'is-selected' : '',
                isHovered ? 'is-hovered' : '',
                isPosed ? 'is-posed' : '',
                isInIkChain ? 'is-ik-chain' : '',
                isIkEndEffector ? 'is-ik-end-effector' : '',
                isIkClamped ? 'is-ik-clamped' : '',
                isReparentSource ? 'is-reparent-source' : '',
                reparentCandidate?.ok ? 'is-reparent-valid' : '',
                reparentCandidate && !reparentCandidate.ok ? 'is-reparent-invalid' : '',
              ]
                .filter(Boolean)
                .join(' ');

              const polyPoints = computeBonePolygonPoints(
                { x: evalBone.headX, y: evalBone.headY },
                { x: evalBone.tailX, y: evalBone.tailY },
                invZoom,
              );

              return (
                <g key={bone.id} class={boneClasses} data-bone-group={bone.id}>
                  {/* Joint Limit Guide */}
                  {showLimits && renderJointLimits(rig, bone, evalBone, evalRig)}

                  {/* Bone Silhouette Polygon */}
                  <polygon
                    class="canvas-bone-polygon"
                    points={polyPoints}
                    stroke-width={isSelected ? sw * 1.35 : sw}
                    data-bone-body="true"
                    data-rig-id={rig.id}
                    data-bone-id={bone.id}
                    data-testid={`bone-shape-${bone.id}`}
                    pointer-events={interactive && !isBindTool ? 'all' : 'none'}
                  />

                  {/* Center Spine Hairline */}
                  <line
                    class="canvas-bone-spine"
                    data-folio-bone-spine="true"
                    data-rig-id={rig.id}
                    data-bone-id={bone.id}
                    data-folio-bone-spine="true"
                    data-rig-id={rig.id}
                    data-bone-id={bone.id}
                    x1={evalBone.headX}
                    y1={evalBone.headY}
                    x2={evalBone.tailX}
                    y2={evalBone.tailY}
                    stroke-width={swThin * 0.9}
                    pointer-events="none"
                  />

                  {/* Joint Pivot Glyph at World Head */}
                  <g
                    class={`canvas-bone-joint-glyph is-joint-${bone.joint.type}`}
                    data-folio-bone-head="true"
                    data-folio-bone-head="true"
                    transform={`translate(${evalBone.headX}, ${evalBone.headY})`}
                    data-bone-handle={showHeadHandle ? 'head' : undefined}
                    data-bone-body={!showHeadHandle ? 'true' : undefined}
                    data-rig-id={rig.id}
                    data-bone-id={bone.id}
                    data-testid={`bone-head-${bone.id}`}
                    pointer-events={interactive && !isBindTool ? 'all' : 'none'}
                  >
                    <circle r={hitR} fill="transparent" />
                    {bone.joint.type === 'fixed' && (
                      <>
                        <rect
                          x={-handleR * 0.85}
                          y={-handleR * 0.85}
                          width={handleR * 1.7}
                          height={handleR * 1.7}
                          rx={1 * invZoom}
                          stroke-width={sw}
                        />
                        <line
                          x1={-handleR * 0.45}
                          y1={-handleR * 0.45}
                          x2={handleR * 0.45}
                          y2={handleR * 0.45}
                          stroke-width={swThin}
                        />
                        <line
                          x1={handleR * 0.45}
                          y1={-handleR * 0.45}
                          x2={-handleR * 0.45}
                          y2={handleR * 0.45}
                          stroke-width={swThin}
                        />
                      </>
                    )}
                    {bone.joint.type === 'hinge' && (
                      <>
                        <circle r={handleR} stroke-width={sw} />
                        <circle class="canvas-bone-joint-core" r={handleR * 0.36} />
                      </>
                    )}
                    {bone.joint.type === 'slider' && (
                      <>
                        <rect
                          x={-handleR * 1.25}
                          y={-handleR * 0.65}
                          width={handleR * 2.5}
                          height={handleR * 1.3}
                          rx={handleR * 0.65}
                          transform={`rotate(${evalBone.worldRotationDeg})`}
                          stroke-width={sw}
                        />
                        <circle class="canvas-bone-joint-core" r={handleR * 0.32} />
                      </>
                    )}
                    {bone.joint.type === 'free' && (
                      <polygon
                        points={`0,${-handleR * 1.15} ${handleR * 1.15},0 0,${handleR * 1.15} ${-handleR * 1.15},0`}
                        stroke-width={sw}
                      />
                    )}
                  </g>

                  {/* Tail / Length / Stretch Handle */}
                  <g
                    class={
                      'canvas-bone-tail-handle'
                      + (showTailHandle ? ' is-interactive' : '')
                    }
                    transform={`translate(${evalBone.tailX}, ${evalBone.tailY})`}
                    data-bone-handle={showTailHandle ? 'tail' : undefined}
                    data-rig-id={rig.id}
                    data-bone-id={bone.id}
                    data-testid={`bone-tail-${bone.id}`}
                    data-folio-bone-tail="true"
                    data-folio-bone-tail="true"
                    pointer-events={showTailHandle ? 'all' : 'none'}
                  >
                    {showTailHandle && <circle r={hitR} fill="transparent" />}
                    <circle r={showTailHandle ? handleR * 0.85 : handleR * 0.52} stroke-width={swThin} />
                  </g>

                  {/* Dedicated Rotation Orbital Handle */}
                  {showRotateHandle && (
                    <g
                      class="canvas-bone-rotate-handle"
                      data-folio-bone-rotate="true"
                      data-folio-bone-rotate="true"
                      data-bone-handle="rotate"
                      data-rig-id={rig.id}
                      data-bone-id={bone.id}
                      data-testid={`bone-rotate-${bone.id}`}
                      pointer-events="all"
                    >
                      <line
                        x1={evalBone.tailX}
                        y1={evalBone.tailY}
                        x2={rotHandleX}
                        y2={rotHandleY}
                        stroke-width={swThin}
                        pointer-events="none"
                      />
                      <circle cx={rotHandleX} cy={rotHandleY} r={hitR} fill="transparent" />
                      <circle
                        class="canvas-bone-rotate-knob"
                        cx={rotHandleX}
                        cy={rotHandleY}
                        r={handleR * 0.82}
                        stroke-width={sw}
                      />
                    </g>
                  )}

                  {/* Selected Bone Compact Label */}
                  {isSelected && (
                    <g
                      class="canvas-bone-label"
                      data-folio-bone-label="true"
                      data-rig-id={rig.id}
                      data-bone-id={bone.id}
                      data-folio-bone-label="true"
                      data-rig-id={rig.id}
                      data-bone-id={bone.id}
                      transform={`translate(${(evalBone.headX + evalBone.tailX) * 0.5}, ${Math.min(evalBone.headY, evalBone.tailY) - 10 * invZoom})`}
                      pointer-events="none"
                    >
                      <text text-anchor="middle" font-size={9.5 * invZoom}>
                        {bone.name} · {Math.round(evalBone.effectiveLength)}px · {Math.round(evalBone.worldRotationDeg)}°
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Root Anchor Diamond / Pin Handle */}
            <g
              class={
                'canvas-bone-root-anchor'
                + (rig.rootAnchor.pinned ? ' is-pinned' : '')
                + (isAnchorTool ? ' is-anchor-tool' : '')
              }
              transform={`translate(${rig.rootAnchor.x}, ${rig.rootAnchor.y})`}
              data-bone-handle="root-anchor"
              data-rig-id={rig.id}
              data-testid={`rig-root-anchor-${rig.id}`}
              pointer-events={interactive && (isAnchorTool || isEditTool || toolId === 'bone-select') ? 'all' : 'none'}
            >
              <circle r={hitR * 1.15} fill="transparent" />
              <polygon
                points={`0,${-rootSize} ${rootSize},0 0,${rootSize} ${-rootSize},0`}
                stroke-width={sw * 1.2}
              />
              {rig.rootAnchor.pinned && (
                <circle class="canvas-bone-root-pin-dot" r={rootSize * 0.34} />
              )}
            </g>

            {/* Interactive IK Target Handle & Status Indicator (IK Tool only) */}
            {activeIkEndEffector && activeIkEvalEndEffector && (() => {
              const targetPt: Point2D = matchingIkFeedback
                ? matchingIkFeedback.target
                : { x: activeIkEvalEndEffector.tailX, y: activeIkEvalEndEffector.tailY };
              const ikStatus: RigIkStatus = matchingIkFeedback?.status ?? 'reached';
              const ikErrorPx = matchingIkFeedback?.errorPx ?? 0;
              const tetherDist = Math.hypot(
                targetPt.x - activeIkEvalEndEffector.tailX,
                targetPt.y - activeIkEvalEndEffector.tailY,
              );
              const reticleR = 8.5 * invZoom;
              const crosshairGap = 4 * invZoom;
              const crosshairOut = 12 * invZoom;
              const statusLabel =
                ikStatus === 'reached'
                  ? 'IK · Reached'
                  : ikStatus === 'constrained'
                    ? `IK · Constrained (${Math.round(ikErrorPx)}px)`
                    : ikStatus === 'unreachable'
                      ? `IK · Unreachable (${Math.round(ikErrorPx)}px)`
                      : 'IK · Invalid';
              return (
                <g
                  class={`canvas-bone-ik-layer is-ik-${ikStatus}`}
                  data-testid="bone-ik-overlay-layer"
                >
                  {tetherDist > 1 && (
                    <line
                      class="canvas-bone-ik-tether"
                      x1={activeIkEvalEndEffector.tailX}
                      y1={activeIkEvalEndEffector.tailY}
                      x2={targetPt.x}
                      y2={targetPt.y}
                      stroke-width={sw * 1.1}
                      stroke-dasharray={`${4 * invZoom} ${3 * invZoom}`}
                      pointer-events="none"
                    />
                  )}
                  <g
                    class={`canvas-bone-ik-target is-ik-${ikStatus}`}
                    transform={`translate(${targetPt.x}, ${targetPt.y})`}
                    data-bone-handle="ik-target"
                    data-rig-id={rig.id}
                    data-bone-id={activeIkEndEffector.id}
                    data-ik-status={ikStatus}
                    data-testid={`bone-ik-target-${activeIkEndEffector.id}`}
                    pointer-events={interactive ? 'all' : 'none'}
                  >
                    <circle r={hitR * 1.7} fill="transparent" />
                    <circle
                      class="canvas-bone-ik-ring"
                      r={reticleR}
                      stroke-width={sw * 1.35}
                    />
                    <line x1={-crosshairOut} y1={0} x2={-crosshairGap} y2={0} stroke-width={sw} />
                    <line x1={crosshairGap} y1={0} x2={crosshairOut} y2={0} stroke-width={sw} />
                    <line x1={0} y1={-crosshairOut} x2={0} y2={-crosshairGap} stroke-width={sw} />
                    <line x1={0} y1={crosshairGap} x2={0} y2={crosshairOut} stroke-width={sw} />
                    <circle class="canvas-bone-ik-core" r={handleR * 0.55} />
                  </g>
                  <g
                    class={`canvas-bone-ik-status-badge is-ik-${ikStatus}`}
                    transform={`translate(${targetPt.x + 15 * invZoom}, ${targetPt.y - 12 * invZoom})`}
                    data-testid="bone-ik-status-badge"
                    data-ik-status={ikStatus}
                    data-ik-feedback-active={matchingIkFeedback ? 'true' : 'false'}
                    pointer-events="none"
                  >
                    <text font-size={9.5 * invZoom} dominant-baseline="central">
                      {statusLabel}
                    </text>
                  </g>
                </g>
              );
            })()}
          </g>
        );
      })}

      {/* Live Bone Create Rubber-Band Preview */}
      {draftCreateBone && (
        <g class="canvas-bone-draft-preview" pointer-events="none" data-testid="bone-create-preview">
          <polygon
            points={computeBonePolygonPoints(draftCreateBone.start, draftCreateBone.end, invZoom)}
            stroke-width={sw * 1.3}
            stroke-dasharray={`${4 * invZoom} ${3 * invZoom}`}
          />
          <circle cx={draftCreateBone.start.x} cy={draftCreateBone.start.y} r={handleR * 0.9} stroke-width={sw} />
          <circle cx={draftCreateBone.end.x} cy={draftCreateBone.end.y} r={handleR * 0.75} stroke-width={sw} />
          <text
            x={(draftCreateBone.start.x + draftCreateBone.end.x) * 0.5}
            y={Math.min(draftCreateBone.start.y, draftCreateBone.end.y) - 10 * invZoom}
            text-anchor="middle"
            font-size={9.5 * invZoom}
          >
            {Math.round(Math.hypot(draftCreateBone.end.x - draftCreateBone.start.x, draftCreateBone.end.y - draftCreateBone.start.y))}px ·{' '}
            {Math.round(Math.atan2(draftCreateBone.end.y - draftCreateBone.start.y, draftCreateBone.end.x - draftCreateBone.start.x) * RAD_TO_DEG)}°
          </text>
        </g>
      )}
    </g>
  );
});
