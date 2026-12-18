import type { DesignNode, FolioDocument, PathNode, RigDefinition } from '../../core/document/types';
import { computeNodeWorldMatrix, invertMatrix } from '../../core/transform';
import type { RigEvaluationResult } from './fkEvaluator';
import {
  applyPathSkinningBufferToNode,
  createPathSkinningScratchBuffer,
  evaluatePreparedPathSkinningIntoBuffer,
  preparePathSkinning,
  type PathSkinningIssue,
  type PathSkinningScratchBuffer,
  type PreparedPathSkinning,
} from './pathSkinningKernel';

/** Non-destructive document geometry projection result for the Vector Skinning stage. */
export interface DocumentPathSkinningResult {
  readonly document: FolioDocument;
  readonly diagnostics: readonly PathSkinningIssue[];
}

const scratchByPreparedSkin = new WeakMap<PreparedPathSkinning, PathSkinningScratchBuffer>();

/**
 * Mutable lookup workspace retained between playback frames. It is deliberately
 * separate from .flop data and can be owned per canvas/preview/export renderer.
 */
export interface PathSkinningRuntimeWorkspace {
  sourceNodesRef: readonly DesignNode[] | null;
  sourceNodesById: Map<string, DesignNode>;
  evaluatedNodesById: Map<string, DesignNode>;
  evaluatedIndexById: Map<string, number>;
  rigResultsById: Map<string, RigEvaluationResult>;
}

export function createPathSkinningRuntimeWorkspace(): PathSkinningRuntimeWorkspace {
  return {
    sourceNodesRef: null,
    sourceNodesById: new Map(),
    evaluatedNodesById: new Map(),
    evaluatedIndexById: new Map(),
    rigResultsById: new Map(),
  };
}

const defaultWorkspaceByDocument = new WeakMap<FolioDocument, PathSkinningRuntimeWorkspace>();

function resolveRuntimeWorkspace(
  sourceDocument: FolioDocument,
  supplied?: PathSkinningRuntimeWorkspace,
): PathSkinningRuntimeWorkspace {
  if (supplied) return supplied;
  let workspace = defaultWorkspaceByDocument.get(sourceDocument);
  if (!workspace) {
    workspace = createPathSkinningRuntimeWorkspace();
    defaultWorkspaceByDocument.set(sourceDocument, workspace);
  }
  return workspace;
}

function createIssue(
  rig: RigDefinition,
  targetNodeId: string,
  code: PathSkinningIssue['code'],
  message: string,
  bindingId?: string,
): PathSkinningIssue {
  return {
    code,
    rigId: rig.id,
    targetNodeId,
    message,
    ...(bindingId ? { bindingId } : {}),
  };
}

/**
 * Applies native Path Skin Bindings as a transient geometry stage.
 *
 * sourceDocument supplies immutable bind-topology and weight authoring data.
 * evaluatedDocument supplies post-Morph/post-pose geometry and the exact
 * hierarchy transforms used by the current render frame.
 *
 * The canonical project AST is never mutated. Prepared weights/inverse-bind data
 * are cached by the canonical rig + PathNode references; typed-array scratch
 * buffers and per-renderer lookup Maps are retained for reuse across playback frames.
 */
export function applyRigPathSkinningToDocument(
  sourceDocument: FolioDocument,
  evaluatedDocument: FolioDocument,
  rigResults: readonly RigEvaluationResult[],
  suppliedWorkspace?: PathSkinningRuntimeWorkspace,
): DocumentPathSkinningResult {
  const rigs = sourceDocument.rigs;
  if (!rigs?.some((rig) => (rig.pathSkinBindings?.length ?? 0) > 0) || rigResults.length === 0) {
    return { document: evaluatedDocument, diagnostics: [] };
  }

  const workspace = resolveRuntimeWorkspace(sourceDocument, suppliedWorkspace);
  const {
    sourceNodesById,
    evaluatedNodesById,
    evaluatedIndexById,
    rigResultsById,
  } = workspace;

  if (workspace.sourceNodesRef !== sourceDocument.nodes) {
    sourceNodesById.clear();
    for (let i = 0; i < sourceDocument.nodes.length; i += 1) {
      sourceNodesById.set(sourceDocument.nodes[i].id, sourceDocument.nodes[i]);
    }
    workspace.sourceNodesRef = sourceDocument.nodes;
  }

  // Reuse renderer-local Maps; clear before repopulating to avoid stale removed IDs.
  rigResultsById.clear();
  for (let i = 0; i < rigResults.length; i += 1) {
    rigResultsById.set(rigResults[i].rigId, rigResults[i]);
  }
  evaluatedNodesById.clear();
  evaluatedIndexById.clear();
  for (let i = 0; i < evaluatedDocument.nodes.length; i += 1) {
    const node = evaluatedDocument.nodes[i];
    evaluatedNodesById.set(node.id, node);
    evaluatedIndexById.set(node.id, i);
  }
  let nextNodes: typeof evaluatedDocument.nodes | null = null;
  const diagnostics: PathSkinningIssue[] = [];

  for (let rigIndex = 0; rigIndex < rigs.length; rigIndex += 1) {
    const rig = rigs[rigIndex];
    const bindings = rig.pathSkinBindings;
    if (!bindings || bindings.length === 0) continue;
    const evaluatedRig = rigResultsById.get(rig.id);
    if (!evaluatedRig) continue;

    for (let bindingIndex = 0; bindingIndex < bindings.length; bindingIndex += 1) {
      const binding = bindings[bindingIndex];
      const sourceNode = sourceNodesById.get(binding.targetNodeId);
      const evaluatedNode = evaluatedNodesById.get(binding.targetNodeId);
      if (!sourceNode || sourceNode.type !== 'path' || !evaluatedNode || evaluatedNode.type !== 'path') {
        diagnostics.push(createIssue(
          rig,
          binding.targetNodeId,
          'PATH_TOPOLOGY_MISMATCH',
          'Path Skin Binding target is missing or is no longer a PathNode in the source or evaluated document.',
          binding.id,
        ));
        continue;
      }

      const preparation = preparePathSkinning(rig, sourceNode as PathNode);
      if (!preparation.valid || !preparation.prepared) {
        diagnostics.push(...preparation.diagnostics);
        continue;
      }

      const prepared = preparation.prepared;
      let scratch = scratchByPreparedSkin.get(prepared);
      if (!scratch) {
        scratch = createPathSkinningScratchBuffer(
          prepared.pointCount,
          prepared.usedBoneIds.length,
          prepared.subpathTopologies.length,
        );
        scratchByPreparedSkin.set(prepared, scratch);
      }

      const worldMatrix = computeNodeWorldMatrix(evaluatedNode, evaluatedNodesById);
      const inverseWorldMatrix = invertMatrix(worldMatrix);
      const frame = evaluatePreparedPathSkinningIntoBuffer(
        prepared,
        evaluatedNode as PathNode,
        evaluatedRig,
        evaluatedNodesById,
        scratch,
        inverseWorldMatrix ? { worldMatrix, inverseWorldMatrix } : undefined,
      );
      if (!frame.valid) {
        diagnostics.push(...frame.diagnostics);
        continue;
      }
      if (frame.deformedPointCount === 0) continue;

      const index = evaluatedIndexById.get(binding.targetNodeId);
      if (index === undefined) continue;
      const deformedNode = applyPathSkinningBufferToNode(evaluatedNode as PathNode, prepared, scratch);
      if (!nextNodes) nextNodes = evaluatedDocument.nodes.slice();
      nextNodes[index] = deformedNode;
      evaluatedNodesById.set(deformedNode.id, deformedNode);
    }
  }

  return {
    document: nextNodes ? { ...evaluatedDocument, nodes: nextNodes } : evaluatedDocument,
    diagnostics,
  };
}
