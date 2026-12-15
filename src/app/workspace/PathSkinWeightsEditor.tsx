import { useEffect, useMemo, useState } from 'preact/hooks';
import type {
  BonePathPointWeights,
  PathNode,
  RigDefinition,
  VectorAnchorPoint,
} from '../../core/document/types';
import { NumericTextInput } from './NumericTextInput';

const MAX_INFLUENCES_PER_POINT = 4;

export interface PathSkinWeightsEditorProps {
  readonly rig: RigDefinition;
  readonly pathNodes: readonly PathNode[];
  readonly selectedNodeId: string | null;
  readonly activeBoneId: string;
  readonly onUpdateWeights: (pathNodeId: string, pointWeights: readonly BonePathPointWeights[]) => void;
  readonly onUnbindPath: (pathNodeId: string) => void;
}

function collectPathAnchors(node: PathNode): VectorAnchorPoint[] {
  return [
    ...node.points,
    ...(node.subpaths ?? []).flatMap((subpath) => subpath.points),
  ];
}

function clampWeight(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function PathSkinWeightsEditor({
  rig,
  pathNodes,
  selectedNodeId,
  activeBoneId,
  onUpdateWeights,
  onUnbindPath,
}: PathSkinWeightsEditorProps) {
  const pathIdsKey = pathNodes.map((node) => node.id).join('|');
  const preferredPathId =
    selectedNodeId && pathNodes.some((node) => node.id === selectedNodeId)
      ? selectedNodeId
      : null;
  const [pathNodeId, setPathNodeId] = useState(() => (
    preferredPathId
    ?? pathNodes.find((node) => rig.pathSkinBindings?.some((binding) => binding.targetNodeId === node.id))?.id
    ?? pathNodes[0]?.id
    ?? ''
  ));

  useEffect(() => {
    if (preferredPathId) {
      setPathNodeId(preferredPathId);
      return;
    }
    if (!pathNodes.some((node) => node.id === pathNodeId)) {
      const nextPath = pathNodes.find((node) =>
        rig.pathSkinBindings?.some((binding) => binding.targetNodeId === node.id),
      ) ?? pathNodes[0];
      setPathNodeId(nextPath?.id ?? '');
    }
  }, [preferredPathId, pathIdsKey, pathNodeId, rig.pathSkinBindings]);

  const selectedPath = pathNodes.find((node) => node.id === pathNodeId) ?? null;
  const anchors = useMemo(
    () => selectedPath ? collectPathAnchors(selectedPath) : [],
    [selectedPath],
  );
  const binding = rig.pathSkinBindings?.find((item) => item.targetNodeId === pathNodeId);
  const weightsByPointId = useMemo(
    () => new Map((binding?.pointWeights ?? []).map((entry) => [entry.pointId, entry])),
    [binding],
  );
  const weightedPointCount = anchors.reduce(
    (count, point) => count + (weightsByPointId.has(point.id) ? 1 : 0),
    0,
  );
  const activeBone = rig.bones.find((bone) => bone.id === activeBoneId) ?? rig.bones[0] ?? null;

  const commitPointInfluences = (
    pointId: string,
    influences: readonly { readonly boneId: string; readonly weight: number }[],
  ) => {
    if (!selectedPath) return;
    const nextByPointId = new Map(weightsByPointId);
    if (influences.length === 0) {
      nextByPointId.delete(pointId);
    } else {
      nextByPointId.set(pointId, {
        pointId,
        influences: influences.map((influence) => ({ ...influence })),
      });
    }
    const pointOrder = new Map(anchors.map((point, index) => [point.id, index]));
    const nextWeights = [...nextByPointId.values()].sort(
      (a, b) => (pointOrder.get(a.pointId) ?? Number.MAX_SAFE_INTEGER)
        - (pointOrder.get(b.pointId) ?? Number.MAX_SAFE_INTEGER),
    );
    onUpdateWeights(selectedPath.id, nextWeights);
  };

  const bindAllAnchorsToActiveBone = () => {
    if (!selectedPath || !activeBone || anchors.length === 0) return;
    onUpdateWeights(
      selectedPath.id,
      anchors.map((point) => ({
        pointId: point.id,
        influences: [{ boneId: activeBone.id, weight: 1 }],
      })),
    );
  };

  const addInfluence = (point: VectorAnchorPoint) => {
    const existing = weightsByPointId.get(point.id)?.influences ?? [];
    if (existing.length >= MAX_INFLUENCES_PER_POINT) return;
    const nextBone = rig.bones.find(
      (candidate) => !existing.some((influence) => influence.boneId === candidate.id),
    );
    if (!nextBone) return;
    if (existing.length === 0) {
      commitPointInfluences(point.id, [{ boneId: nextBone.id, weight: 1 }]);
      return;
    }
    const total = existing.reduce((sum, influence) => sum + influence.weight, 0);
    const retainedTotal = existing.length / (existing.length + 1);
    const next = existing.map((influence) => ({
      boneId: influence.boneId,
      weight: (total > 0 ? influence.weight / total : 1 / existing.length) * retainedTotal,
    }));
    next.push({ boneId: nextBone.id, weight: 1 / (existing.length + 1) });
    commitPointInfluences(point.id, next);
  };

  const changeInfluenceBone = (
    pointId: string,
    currentBoneId: string,
    nextBoneId: string,
  ) => {
    const current = weightsByPointId.get(pointId)?.influences ?? [];
    if (
      current.some((influence) => influence.boneId === nextBoneId && influence.boneId !== currentBoneId)
    ) return;
    commitPointInfluences(
      pointId,
      current.map((influence) => ({
        ...influence,
        boneId: influence.boneId === currentBoneId ? nextBoneId : influence.boneId,
      })),
    );
  };

  const changeInfluenceWeight = (
    pointId: string,
    boneId: string,
    rawWeight: number,
  ) => {
    const current = weightsByPointId.get(pointId)?.influences ?? [];
    const nextWeight = clampWeight(rawWeight);
    const others = current.filter((influence) => influence.boneId !== boneId);
    if (others.length === 0) {
      commitPointInfluences(pointId, nextWeight <= 0 ? [] : [{ boneId, weight: 1 }]);
      return;
    }
    const otherTotal = others.reduce((sum, influence) => sum + influence.weight, 0);
    const remaining = 1 - nextWeight;
    const next = current.flatMap((influence) => {
      if (influence.boneId === boneId) {
        return nextWeight > 0 ? [{ boneId, weight: nextWeight }] : [];
      }
      const share = otherTotal > 0
        ? influence.weight / otherTotal
        : 1 / others.length;
      const weight = remaining * share;
      return weight > 0 ? [{ boneId: influence.boneId, weight }] : [];
    });
    commitPointInfluences(pointId, next);
  };

  const removeInfluence = (pointId: string, boneId: string) => {
    const current = weightsByPointId.get(pointId)?.influences ?? [];
    commitPointInfluences(
      pointId,
      current.filter((influence) => influence.boneId !== boneId),
    );
  };

  if (pathNodes.length === 0) return null;

  return (
    <section class="bone-inspector-card bone-path-skin-editor" data-testid="bone-path-skin-editor">
      <div class="bone-path-skin-heading">
        <div>
          <div class="bone-inspector-card-title">Path Skin Weights</div>
          <div class="bone-field-hint">Deform PathNode anchors with up to four bone influences per point.</div>
        </div>
        {binding && (
          <button
            type="button"
            class="bone-mini-btn is-danger"
            data-testid="bone-path-skin-unbind"
            onClick={() => onUnbindPath(pathNodeId)}
          >
            Unbind
          </button>
        )}
      </div>

      <label class="bone-field">
        <span>Path target</span>
        <select
          aria-label="Path skin target"
          data-testid="bone-path-skin-target"
          value={pathNodeId}
          onChange={(event) => setPathNodeId(event.currentTarget.value)}
        >
          {pathNodes.map((node) => (
            <option key={node.id} value={node.id}>{node.name}</option>
          ))}
        </select>
      </label>

      {!selectedPath ? (
        <div class="bone-empty-note">Select a PathNode to edit its anchor weights.</div>
      ) : (
        <>
          <div class="bone-path-skin-summary">
            <span>{weightedPointCount} / {anchors.length} anchors weighted</span>
            <span>{binding ? 'Bound' : 'Not bound'}</span>
          </div>
          {!binding && (
            <div class="bone-field-hint">
              Start by binding every anchor to the selected bone, then add other bones where deformation should blend.
            </div>
          )}
          <button
            type="button"
            class="bone-mini-btn is-primary"
            data-testid="bone-path-skin-bind-all"
            disabled={!activeBone || anchors.length === 0}
            onClick={bindAllAnchorsToActiveBone}
          >
            Bind all anchors to {activeBone?.name ?? 'active bone'}
          </button>
          {anchors.length === 0 ? (
            <div class="bone-empty-note">This PathNode has no editable anchors.</div>
          ) : (
            <div class="bone-path-skin-points">
              {anchors.map((point, index) => {
                const pointWeights = weightsByPointId.get(point.id);
                const influences = pointWeights?.influences ?? [];
                const canAddInfluence =
                  influences.length < MAX_INFLUENCES_PER_POINT
                  && influences.length < rig.bones.length;
                return (
                  <div class="bone-path-skin-point" key={point.id} data-testid={`bone-path-skin-point-${point.id}`}>
                    <div class="bone-path-skin-point-header">
                      <span>Anchor {index + 1}</span>
                      <span class="bone-path-skin-coordinate">
                        {point.x.toFixed(1)}, {point.y.toFixed(1)}
                      </span>
                      {influences.length > 0 && (
                        <span class="bone-path-skin-percent">
                          {Math.round(influences.reduce((sum, influence) => sum + influence.weight, 0) * 100)}%
                        </span>
                      )}
                    </div>
                    {influences.length === 0 ? (
                      <div class="bone-path-skin-unweighted">
                        <span>Unweighted</span>
                        <button
                          type="button"
                          class="bone-mini-btn"
                          data-testid={`bone-path-skin-add-first-${point.id}`}
                          disabled={rig.bones.length === 0}
                          onClick={() => addInfluence(point)}
                        >
                          + Add bone
                        </button>
                      </div>
                    ) : (
                      <div class="bone-path-skin-influences">
                        {influences.map((influence) => (
                          <div class="bone-path-skin-influence" key={influence.boneId}>
                            <select
                              aria-label={`Anchor ${index + 1} bone influence`}
                              data-testid={`bone-path-skin-bone-${point.id}-${influence.boneId}`}
                              value={influence.boneId}
                              onChange={(event) => changeInfluenceBone(point.id, influence.boneId, event.currentTarget.value)}
                            >
                              {rig.bones.map((candidate) => (
                                <option
                                  key={candidate.id}
                                  value={candidate.id}
                                  disabled={influences.some((item) => item.boneId === candidate.id && item.boneId !== influence.boneId)}
                                >
                                  {candidate.name}
                                </option>
                              ))}
                            </select>
                            <NumericTextInput
                              class="bone-path-skin-weight"
                              ariaLabel={`Anchor ${index + 1} ${rig.bones.find((candidate) => candidate.id === influence.boneId)?.name ?? 'Bone'} weight`}
                              testId={`bone-path-skin-weight-${point.id}-${influence.boneId}`}
                              min={0}
                              max={1}
                              step={0.01}
                              value={influence.weight}
                              onValueChange={(value) => {
                                if (value !== null) changeInfluenceWeight(point.id, influence.boneId, value);
                              }}
                            />
                            <button
                              type="button"
                              class="bone-row-icon-btn"
                              aria-label={`Remove ${rig.bones.find((candidate) => candidate.id === influence.boneId)?.name ?? 'bone'} influence from anchor ${index + 1}`}
                              title="Remove influence"
                              data-testid={`bone-path-skin-remove-${point.id}-${influence.boneId}`}
                              onClick={() => removeInfluence(point.id, influence.boneId)}
                            >
                              ×
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {influences.length > 0 && (
                      <button
                        type="button"
                        class="bone-path-skin-add-influence"
                        data-testid={`bone-path-skin-add-${point.id}`}
                        disabled={!canAddInfluence}
                        onClick={() => addInfluence(point)}
                      >
                        + Add influence ({influences.length}/{Math.min(MAX_INFLUENCES_PER_POINT, rig.bones.length)})
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
