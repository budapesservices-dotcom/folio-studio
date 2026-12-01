import { useState } from 'preact/hooks';
import type { BoneJointType, DesignNode, DocumentRigPoseInput, RigDefinition } from '../../core/document/types';
import {
  buildBoneHierarchyRows,
  canReparentBone,
  findMissingBoundNodeIds,
  getBoneDeletionImpact,
  hasNonRestPose,
} from '../../engines/rig';

const JOINT_SHORT_BADGE: Record<BoneJointType, string> = {
  fixed: 'FIX',
  hinge: 'HNG',
  slider: 'SLD',
  free: 'FRE',
};

export interface BoneHierarchyPanelProps {
  rigs: readonly RigDefinition[];
  activeRig: RigDefinition | null;
  selectedBoneId: string | null;
  canvasNodes: readonly DesignNode[];
  selectedNodeIds: readonly string[];
  activePosesByRigId: Readonly<DocumentRigPoseInput>;
  onSelectRigAndBone: (rigId: string | null, boneId: string | null) => void;
  onCreateNewRig: () => void;
  onDeleteRig: (rigId: string) => void;
  onAddChildBone: (rigId: string, parentBoneId: string | null) => void;
  onAddSiblingBone: (rigId: string, referenceBoneId: string) => void;
  onRenameBone: (rigId: string, boneId: string, name: string) => void;
  onReparentBone: (rigId: string, boneId: string, newParentBoneId: string | null) => void;
  onDeleteBone: (
    rigId: string,
    boneId: string,
    strategy?: 'reparent-children' | 'delete-subtree',
  ) => void;
  onBindNode: (rigId: string, boneId: string, nodeId: string) => void;
  onUnbindNode: (rigId: string, nodeId: string) => void;
  onResetRigPose: (rigId: string) => void;
}

export function BoneHierarchyPanel({
  rigs,
  activeRig,
  selectedBoneId,
  canvasNodes,
  selectedNodeIds,
  activePosesByRigId,
  onSelectRigAndBone,
  onCreateNewRig,
  onDeleteRig,
  onAddChildBone,
  onAddSiblingBone,
  onRenameBone,
  onReparentBone,
  onDeleteBone,
  onBindNode,
  onUnbindNode,
  onResetRigPose,
}: BoneHierarchyPanelProps) {
  const [renamingBoneId, setRenamingBoneId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [pendingDeleteBoneId, setPendingDeleteBoneId] = useState<string | null>(null);

  const nodeById = new Map(canvasNodes.map((node) => [node.id, node]));
  const rows = activeRig ? buildBoneHierarchyRows(activeRig) : [];
  const rigHasLivePose = Boolean(activeRig && hasNonRestPose(activePosesByRigId, activeRig.id));
  const missingNodeIds = activeRig
    ? new Set(findMissingBoundNodeIds(activeRig, canvasNodes))
    : new Set<string>();
  const primarySelectedNodeId = selectedNodeIds[0] ?? null;
  const primarySelectedNode = primarySelectedNodeId ? nodeById.get(primarySelectedNodeId) ?? null : null;

  const pendingDeleteImpact =
    activeRig && pendingDeleteBoneId
      ? getBoneDeletionImpact(activeRig, pendingDeleteBoneId, 'reparent-children')
      : null;
  const pendingDeleteBone =
    activeRig && pendingDeleteBoneId
      ? activeRig.bones.find((entry) => entry.id === pendingDeleteBoneId) ?? null
      : null;

  const commitRename = () => {
    if (!activeRig || !renamingBoneId) return;
    const trimmed = renameDraft.trim();
    if (trimmed) {
      onRenameBone(activeRig.id, renamingBoneId, trimmed);
    }
    setRenamingBoneId(null);
  };

  return (
    <div class="bone-hierarchy-panel" data-testid="bone-hierarchy-panel">
      <div class="bone-panel-header">
        <div class="bone-panel-rig-row">
          {rigs.length > 0 ? (
            <select
              class="bone-rig-select"
              aria-label="Active rig"
              data-testid="bone-rig-select"
              value={activeRig?.id ?? ''}
              onChange={(event) => {
                const nextRigId = event.currentTarget.value;
                const nextRig = rigs.find((entry) => entry.id === nextRigId);
                onSelectRigAndBone(nextRig?.id ?? null, nextRig?.bones[0]?.id ?? null);
                setPendingDeleteBoneId(null);
              }}
            >
              {rigs.map((rig) => (
                <option key={rig.id} value={rig.id}>
                  {rig.name} ({rig.bones.length})
                </option>
              ))}
            </select>
          ) : (
            <span class="bone-panel-empty-label">No Rigs</span>
          )}
          <button
            type="button"
            class="bone-mini-btn is-primary"
            data-testid="rig-new-btn"
            title="Create a new Native Bone Rig"
            onClick={onCreateNewRig}
          >
            + Rig
          </button>
          {activeRig && (
            <button
              type="button"
              class="bone-mini-btn is-danger"
              data-testid="rig-delete-btn"
              title="Delete active rig"
              onClick={() => {
                setPendingDeleteBoneId(null);
                onDeleteRig(activeRig.id);
              }}
            >
              Del
            </button>
          )}
        </div>

        {activeRig && (
          <div class="bone-pose-status-row">
            <span
              class={'bone-pose-badge ' + (rigHasLivePose ? 'is-live' : 'is-rest')}
              data-testid="rig-pose-status"
            >
              {rigHasLivePose ? 'Live Preview' : 'Rest Pose'}
            </span>
            <button
              type="button"
              class="bone-mini-btn"
              data-testid="rig-reset-pose-btn"
              disabled={!rigHasLivePose}
              title="Reset live preview pose back to rest pose"
              onClick={() => onResetRigPose(activeRig.id)}
            >
              Reset Pose
            </button>
          </div>
        )}
      </div>

      {!activeRig ? (
        <div class="bone-hierarchy-empty">
          <p>Use the <strong>Bone Create (B)</strong> tool to drag a skeleton on Canvas, or click <strong>+ Rig</strong>.</p>
        </div>
      ) : (
        <>
          <div class="bone-hierarchy-actions">
            <button
              type="button"
              class="bone-mini-btn"
              data-testid="bone-add-child-btn"
              title="Add child bone under selected bone"
              onClick={() => onAddChildBone(activeRig.id, selectedBoneId ?? activeRig.rootBoneId)}
            >
              + Child
            </button>
            <button
              type="button"
              class="bone-mini-btn"
              data-testid="bone-add-sibling-btn"
              disabled={!selectedBoneId}
              title="Add sibling bone sharing the same parent"
              onClick={() => {
                if (selectedBoneId) onAddSiblingBone(activeRig.id, selectedBoneId);
              }}
            >
              + Sibling
            </button>
            {primarySelectedNode && selectedBoneId && (
              <button
                type="button"
                class="bone-mini-btn is-accent"
                data-testid="bone-bind-selected-btn"
                title={`Bind "${primarySelectedNode.name}" to selected bone`}
                onClick={() => onBindNode(activeRig.id, selectedBoneId, primarySelectedNode.id)}
              >
                Bind Layer
              </button>
            )}
          </div>

          {pendingDeleteBone && pendingDeleteImpact && (
            <div class="bone-delete-warning" data-testid="bone-delete-warning">
              <div class="bone-delete-warning-text">
                Delete <strong>{pendingDeleteBone.name}</strong>?
                {pendingDeleteImpact.affectedBindingCount > 0 && (
                  <span>
                    {' '}
                    {pendingDeleteImpact.affectedBindingCount} object binding
                    {pendingDeleteImpact.affectedBindingCount === 1 ? '' : 's'} will be detached.
                  </span>
                )}
                {pendingDeleteImpact.affectedChildrenCount > 0 && (
                  <span>
                    {' '}
                    {pendingDeleteImpact.affectedChildrenCount} child bone
                    {pendingDeleteImpact.affectedChildrenCount === 1 ? '' : 's'} will be preserved.
                  </span>
                )}
              </div>
              <div class="bone-delete-warning-actions">
                <button
                  type="button"
                  class="bone-mini-btn is-danger"
                  data-testid="bone-confirm-delete-btn"
                  onClick={() => {
                    onDeleteBone(activeRig.id, pendingDeleteBone.id, 'reparent-children');
                    setPendingDeleteBoneId(null);
                  }}
                >
                  Confirm Delete
                </button>
                <button
                  type="button"
                  class="bone-mini-btn"
                  onClick={() => setPendingDeleteBoneId(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div class="bone-tree-list" role="tree" aria-label="Bone hierarchy">
            {rows.map((row) => {
              const { bone, depth, boundNodeIds, isRoot } = row;
              const isSelected = bone.id === selectedBoneId;
              const isRenaming = renamingBoneId === bone.id;
              const hasMissingBinding = boundNodeIds.some((nodeId) => missingNodeIds.has(nodeId));
              return (
                <div
                  key={bone.id}
                  role="treeitem"
                  aria-selected={isSelected}
                  data-testid={`bone-tree-row-${bone.id}`}
                  class={'bone-tree-row ' + (isSelected ? 'is-selected' : '')}
                  style={{ paddingLeft: `${8 + depth * 14}px` }}
                  onClick={() => onSelectRigAndBone(activeRig.id, bone.id)}
                >
                  <span class={'bone-joint-chip is-' + bone.joint.type} title={`Joint: ${bone.joint.type}`}>
                    {JOINT_SHORT_BADGE[bone.joint.type]}
                  </span>
                  {isRenaming ? (
                    <input
                      type="text"
                      class="bone-rename-input"
                      value={renameDraft}
                      autoFocus
                      onClick={(event) => event.stopPropagation()}
                      onInput={(event) => setRenameDraft(event.currentTarget.value)}
                      onBlur={commitRename}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          commitRename();
                        } else if (event.key === 'Escape') {
                          event.preventDefault();
                          setRenamingBoneId(null);
                        }
                      }}
                    />
                  ) : (
                    <span
                      class="bone-tree-name"
                      onDblClick={(event) => {
                        event.stopPropagation();
                        setRenamingBoneId(bone.id);
                        setRenameDraft(bone.name);
                      }}
                    >
                      {bone.name}
                    </span>
                  )}
                  {isRoot && <span class="bone-root-tag">ROOT</span>}
                  {boundNodeIds.length > 0 && (
                    <span
                      class={'bone-bound-count' + (hasMissingBinding ? ' is-warning' : '')}
                      title={
                        hasMissingBinding
                          ? 'Contains missing bound object reference'
                          : `${boundNodeIds.length} bound object${boundNodeIds.length === 1 ? '' : 's'}`
                      }
                    >
                      {boundNodeIds.length}
                    </span>
                  )}
                  <div class="bone-row-actions" onClick={(event) => event.stopPropagation()}>
                    <button
                      type="button"
                      class="bone-row-icon-btn"
                      title="Rename bone"
                      onClick={() => {
                        setRenamingBoneId(bone.id);
                        setRenameDraft(bone.name);
                      }}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      class="bone-row-icon-btn is-danger"
                      title="Delete bone"
                      data-testid={`bone-delete-row-${bone.id}`}
                      onClick={() => {
                        const impact = getBoneDeletionImpact(activeRig, bone.id, 'reparent-children');
                        if (impact.affectedBindingCount > 0 || impact.deletesWholeRig) {
                          setPendingDeleteBoneId(bone.id);
                        } else {
                          onDeleteBone(activeRig.id, bone.id, 'reparent-children');
                        }
                      }}
                    >
                      ×
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {selectedBoneId && (
            <div class="bone-reparent-bar">
              <label class="bone-inline-field">
                <span>Parent</span>
                <select
                  aria-label="Bone parent"
                  data-testid="bone-hierarchy-parent-select"
                  value={activeRig.bones.find((b) => b.id === selectedBoneId)?.parentBoneId ?? ''}
                  onChange={(event) => {
                    const nextParent = event.currentTarget.value || null;
                    onReparentBone(activeRig.id, selectedBoneId, nextParent);
                  }}
                >
                  <option value="">(Root)</option>
                  {activeRig.bones.map((candidate) => {
                    const check = canReparentBone(activeRig, selectedBoneId, candidate.id);
                    return (
                      <option
                        key={candidate.id}
                        value={candidate.id}
                        disabled={!check.ok}
                      >
                        {candidate.name}
                      </option>
                    );
                  })}
                </select>
              </label>
            </div>
          )}

          <div class="bone-bindings-section">
            <div class="bone-section-title">
              Bound Objects ({activeRig.bindings.length})
            </div>
            {activeRig.bindings.length === 0 ? (
              <div class="bone-empty-note">
                Use <strong>Bind (G)</strong> and click a Canvas layer to attach it to the selected bone.
              </div>
            ) : (
              <div class="bone-bindings-list">
                {activeRig.bindings.map((binding) => {
                  const node = nodeById.get(binding.targetNodeId);
                  const bone = activeRig.bones.find((b) => b.id === binding.boneId);
                  const isMissing = !node;
                  return (
                    <div
                      key={binding.id}
                      class={'bone-binding-row' + (isMissing ? ' is-missing' : '')}
                      data-testid={`bone-binding-row-${binding.targetNodeId}`}
                    >
                      <span class="bone-binding-name" title={binding.targetNodeId}>
                        {isMissing ? `Missing (${binding.targetNodeId})` : node.name}
                      </span>
                      <span class="bone-binding-arrow">→</span>
                      <span class="bone-binding-bone">{bone?.name ?? 'Unknown'}</span>
                      <button
                        type="button"
                        class="bone-row-icon-btn is-danger"
                        title="Unbind object"
                        data-testid={`bone-unbind-btn-${binding.targetNodeId}`}
                        onClick={() => onUnbindNode(activeRig.id, binding.targetNodeId)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
