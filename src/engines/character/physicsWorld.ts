import type { DesignNode, FolioDocument, NodePhysicsBody } from '../../core/document/types';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../../core/transform';
import type { CharacterPhysicsWorld, PhysicsCollider2D } from './physics2d';

function isColliderNode(node: DesignNode): node is DesignNode & { physicsBody: NodePhysicsBody } {
  return (
    (node.type === 'frame' || node.type === 'rect' || node.type === 'ellipse' || node.type === 'path') &&
    node.physicsBody !== undefined &&
    node.physicsBody.enabled !== false &&
    node.visible !== false &&
    node.onCanvas !== false &&
    node.width > 0 &&
    node.height > 0
  );
}

/**
 * Resolves explicit physics-body nodes to document-space axis-aligned colliders.
 * Rotated/scaled/parented nodes are transformed by FOLIO's hierarchy kernel;
 * curved/path/ellipse bodies intentionally use conservative AABB collision.
 */
export function buildCharacterPhysicsWorld(
  document: Pick<FolioDocument, 'nodes'>,
  gravityY = 1800,
): CharacterPhysicsWorld {
  const nodeById = new Map(document.nodes.map((node) => [node.id, node]));
  const colliders: PhysicsCollider2D[] = [];
  for (const node of document.nodes) {
    if (!isColliderNode(node)) continue;
    const matrix = computeNodeWorldMatrix(node, nodeById);
    const corners = [
      applyMatrixToPoint(matrix, { x: 0, y: 0 }),
      applyMatrixToPoint(matrix, { x: node.width, y: 0 }),
      applyMatrixToPoint(matrix, { x: node.width, y: node.height }),
      applyMatrixToPoint(matrix, { x: 0, y: node.height }),
    ];
    const xs = corners.map((point) => point.x);
    const ys = corners.map((point) => point.y);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    const right = Math.max(...xs);
    const bottom = Math.max(...ys);
    if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) continue;
    colliders.push({
      id: node.id,
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      oneWay: node.physicsBody.kind === 'one-way-platform',
    });
  }
  return { gravityY, colliders };
}
