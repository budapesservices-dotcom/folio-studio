import type { DesignNode, PathNode, RigDefinition, VectorAnchorPoint } from '../../core/document/types';
import { getPreparedRig } from '../rig/preparedRig';
import { preparePathSkinning } from '../rig/pathSkinningKernel';

export interface CompiledPathSkinContour {
  readonly pointCount: number;
  readonly closed: boolean;
}

export interface CompiledPathSkinBinding {
  readonly targetNodeId: string;
  readonly nodeX: number;
  readonly nodeY: number;
  readonly points: readonly VectorAnchorPoint[];
  readonly contours: readonly CompiledPathSkinContour[];
  readonly pointInfluenceOffsets: readonly number[];
  readonly influenceBoneIndices: readonly number[];
  readonly influenceWeights: readonly number[];
  readonly inverseBindMatrices: readonly number[];
  readonly usedBoneIndices: readonly number[];
  readonly usedBoneIds: readonly string[];
}

/**
 * Compiles a canonical .flop Path Skin Binding into an immutable JSON-safe
 * payload for the browser/React runtime. It reuses the native prepared kernel:
 * same validated CSR influence tables, inverse bind matrices and bone indices.
 */
export function compilePathSkinBindingsForRig(
  rig: RigDefinition,
  nodesById: ReadonlyMap<string, DesignNode>,
  rewriteNodeId?: (nodeId: string) => string,
): readonly CompiledPathSkinBinding[] {
  const sourceBindings = rig.pathSkinBindings ?? [];
  if (sourceBindings.length === 0) return [];

  const preparedRig = getPreparedRig(rig);
  if (!preparedRig.valid || preparedRig.evalCount === 0) return [];

  const compiled: CompiledPathSkinBinding[] = [];
  for (let i = 0; i < sourceBindings.length; i += 1) {
    const sourceBinding = sourceBindings[i];
    const node = nodesById.get(sourceBinding.targetNodeId);
    if (!node || node.type !== 'path' || node.visible === false || node.onCanvas === false) continue;

    // Arrowheads are generated from endpoints and need a matching polygon adapter.
    // Skip those targets instead of exporting a partially deformed arrow.
    const path = node as PathNode;
    if (path.style.arrowStart || path.style.arrowEnd) continue;

    const preparation = preparePathSkinning(rig, path);
    if (!preparation.valid || !preparation.prepared) continue;
    const prepared = preparation.prepared;
    const usedBoneIndices: number[] = [];
    let valid = true;
    for (let boneIndex = 0; boneIndex < prepared.usedBoneIds.length; boneIndex += 1) {
      const evalIndex = preparedRig.evalIndexByBoneId.get(prepared.usedBoneIds[boneIndex]);
      if (evalIndex === undefined) {
        valid = false;
        break;
      }
      usedBoneIndices.push(evalIndex);
    }
    if (!valid) continue;

    const points: VectorAnchorPoint[] = path.points.slice();
    const contours: CompiledPathSkinContour[] = [{
      pointCount: path.points.length,
      closed: path.closed,
    }];
    for (let subpathIndex = 0; subpathIndex < (path.subpaths?.length ?? 0); subpathIndex += 1) {
      const subpath = path.subpaths![subpathIndex];
      points.push(...subpath.points);
      contours.push({ pointCount: subpath.points.length, closed: subpath.closed });
    }
    if (points.length !== prepared.pointCount) continue;

    compiled.push({
      targetNodeId: rewriteNodeId ? rewriteNodeId(path.id) : path.id,
      nodeX: path.x,
      nodeY: path.y,
      points,
      contours,
      pointInfluenceOffsets: Array.from(prepared.pointInfluenceOffsets),
      influenceBoneIndices: Array.from(prepared.influenceBoneIndices),
      influenceWeights: Array.from(prepared.influenceWeights),
      inverseBindMatrices: Array.from(prepared.inverseBindMatrices),
      usedBoneIndices,
      usedBoneIds: prepared.usedBoneIds.slice(),
    });
  }
  return compiled;
}

export function emitPathSkinningRuntimeLines(_indent: string, _mode: 'js' | 'ts'): string[] {
  return [];
}
