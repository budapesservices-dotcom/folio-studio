import type {
  DesignNode,
  FolioDocument,
  NodeCssFilters,
  VisualEffect,
} from '../../../core/document/types';
import {
  formatColorWithAlpha,
  parseColorWithAlpha,
} from '../../../core/document/styling';
import { scalePathNodeGeometry } from '../../../core/document/vector';
import { applyMorphGeometryToDesignNode } from '../../../core/document/pathMorph';
import {
  IDENTITY_MATRIX,
  applyHierarchicalTransformToNodeBounds,
  composeTransformAroundPivot,
  computeNodeLocalVisualMatrix,
  decomposeMatrix2D,
  hasPersistentTransformInChain,
  isIdentityMatrix,
  multiplyMatrices,
  resolveNodePivot,
  setNodeVisualTransform,
  type Matrix2D,
} from '../../../core/transform';
import type { AnimatedNodePose } from '../runtimeContracts';
import {
  collectAffectedNodeIndices,
  composeAncestorPoseChain,
  getPreparedTransformHierarchy,
} from '../transformHierarchy';
import { clamp, roundTo2, roundTo3 } from './math';

/**
 * Tracks node arrays produced by Motion/Rig pose evaluation so Canvas scene data
 * never feeds animated visual transforms back into the Auto-Layout solver (preventing
 * Auto-Layout from resetting or clamping motion across Flex/Grid gaps).
 */
const motionEvaluatedNodeArrays = new WeakSet<readonly DesignNode[]>();

export function markMotionEvaluatedNodes(nodes: readonly DesignNode[]): void {
  motionEvaluatedNodeArrays.add(nodes);
}

export function isMotionEvaluatedNodes(nodes: readonly DesignNode[]): boolean {
  return motionEvaluatedNodeArrays.has(nodes);
}

/**
 * Applies evaluated poses as a pure non-destructive visual overlay onto a FolioDocument
 * for live Main Canvas playback and scrubbing without mutating canonical AST state.
 *
 * Uses FOLIO's Unified Transform Kernel (`src/core/transform`) for deterministic
 * parent -> child 2D affine matrix composition (translate, rotate, uniform & non-uniform
 * scale, shear preservation via non-destructive WeakMap `VisualAffineTransform`, and
 * 9-point Reference Origin) across arbitrary nesting depths, plus WeakMap-cached
 * `PreparedTransformHierarchy` so static subtrees are skipped in O(1).
 */
export function applyAnimatedPosesToDocument(
  document: FolioDocument,
  poses: Readonly<Record<string, AnimatedNodePose>>,
): FolioDocument {
  let hasAnyPose = false;
  for (const _key in poses) {
    hasAnyPose = true;
    break;
  }
  if (!hasAnyPose) return document;

  const hierarchy = getPreparedTransformHierarchy(document.nodes);
  const affectedIndices = collectAffectedNodeIndices(hierarchy, poses);
  if (affectedIndices.length === 0) return document;

  let nextNodes: DesignNode[] | null = null;
  for (let idxPos = 0; idxPos < affectedIndices.length; idxPos += 1) {
    const nodeIndex = affectedIndices[idxPos];
    const node = document.nodes[nodeIndex];
    const pose = poses[node.id];
    const ancestors = hierarchy.ancestorsByNodeId.get(node.id);

    const {
      deltaMatrix: ancestorDeltaMatrix,
      hasScaleOrRot: ancestorHasScaleOrRot,
      effectiveScale: ancestorEffectiveScale,
      inheritedOpacityMul,
      hasInheritedTransform,
    } = composeAncestorPoseChain(ancestors, poses);
    if (!pose && !hasInheritedTransform) continue;

    const baseWidth = pose?.width !== undefined ? Math.max(1, roundTo2(pose.width)) : node.width;
    const baseHeight = pose?.height !== undefined ? Math.max(1, roundTo2(pose.height)) : node.height;
    const childHasExplicitPos =
      pose?.motionPathCenterX !== undefined ||
      pose?.motionPathCenterY !== undefined ||
      pose?.x !== undefined ||
      pose?.y !== undefined;

    const localDx = pose?.motionPathCenterX !== undefined
      ? roundTo2(pose.motionPathCenterX - baseWidth / 2 - node.x)
      : pose?.x !== undefined
        ? pose.x - node.x
        : 0;
    const localDy = pose?.motionPathCenterY !== undefined
      ? roundTo2(pose.motionPathCenterY - baseHeight / 2 - node.y)
      : pose?.y !== undefined
        ? pose.y - node.y
        : 0;

    const childHasExplicitRot =
      (pose?.motionPathAutoOrient && pose.motionPathRotationDeg !== undefined) ||
      pose?.rotation !== undefined;
    const childOwnRot =
      pose?.motionPathAutoOrient && pose.motionPathRotationDeg !== undefined
        ? roundTo2(
            pose.motionPathRotationDeg +
              (pose.rotation !== undefined ? pose.rotation - (node.rotation || 0) : 0),
          )
        : pose?.rotation !== undefined
          ? pose.rotation
          : (node.rotation || 0);

    const localScaleX = pose?.scaleX ?? pose?.scale ?? 1;
    const localScaleY = pose?.scaleY ?? pose?.scale ?? 1;
    const localScaleAvg = Math.sqrt(Math.abs(localScaleX * localScaleY));

    // V2.3 Persistent Transform Chain: when `node` or any ancestor carries persistent
    // `scaleX`/`scaleY`/`visualOffset`/`customPivot`, compose the full outermost->node
    // 2D affine world matrix non-destructively (additive visualOffset + pose translation,
    // multiplicative persistent × animated scale, exact shear preservation, zero double-rotation).
    const usesV23AffineChain =
      hasPersistentTransformInChain(node, hierarchy.nodeById) ||
      Boolean(node.customPivot) ||
      Boolean(ancestors?.some((anc) => Boolean(anc.customPivot)));

    let v23WorldMatrix: Matrix2D | null = null;
    let v23Decomposed = null as ReturnType<typeof decomposeMatrix2D> | null;
    let v23HasShear = false;

    if (usesV23AffineChain) {
      let accWorld: Matrix2D = IDENTITY_MATRIX;
      const chainLen = (ancestors?.length ?? 0) + 1;
      for (let cIdx = 0; cIdx < chainLen; cIdx += 1) {
        const item =
          ancestors && cIdx < ancestors.length
            ? ancestors[ancestors.length - 1 - cIdx]
            : node;
        const itemPose = poses[item.id];
        let step: Matrix2D;
        if (!itemPose) {
          step = computeNodeLocalVisualMatrix({
            ...item,
            rotation: item.type === 'group' ? 0 : (item.rotation || 0),
          });
        } else {
          const itemW = itemPose.width !== undefined ? Math.max(1, roundTo2(itemPose.width)) : item.width;
          const itemH = itemPose.height !== undefined ? Math.max(1, roundTo2(itemPose.height)) : item.height;
          const itemDx = itemPose.motionPathCenterX !== undefined
            ? roundTo2(itemPose.motionPathCenterX - itemW / 2 - item.x)
            : itemPose.x !== undefined
              ? itemPose.x - item.x
              : 0;
          const itemDy = itemPose.motionPathCenterY !== undefined
            ? roundTo2(itemPose.motionPathCenterY - itemH / 2 - item.y)
            : itemPose.y !== undefined
              ? itemPose.y - item.y
              : 0;
          const itemRot =
            item.type === 'group'
              ? 0
              : itemPose.motionPathAutoOrient && itemPose.motionPathRotationDeg !== undefined
                ? roundTo2(
                    itemPose.motionPathRotationDeg +
                      (itemPose.rotation !== undefined ? itemPose.rotation - (item.rotation || 0) : 0),
                  )
                : itemPose.rotation !== undefined
                  ? itemPose.rotation
                  : (item.rotation || 0);
          const itemPoseSx = itemPose.scaleX ?? itemPose.scale ?? 1;
          const itemPoseSy = itemPose.scaleY ?? itemPose.scale ?? 1;
          const itemPivot = resolveNodePivot({ ...item, width: itemW, height: itemH });
          step = composeTransformAroundPivot({
            pivotX: itemPivot.x,
            pivotY: itemPivot.y,
            translateX: (item.visualOffset?.x ?? 0) + itemDx,
            translateY: (item.visualOffset?.y ?? 0) + itemDy,
            rotationDeg: itemRot,
            scaleX: (item.scaleX ?? 1) * itemPoseSx,
            scaleY: (item.scaleY ?? 1) * itemPoseSy,
          });
        }
        if (!isIdentityMatrix(step)) {
          accWorld = multiplyMatrices(accWorld, step);
        }
      }
      v23WorldMatrix = accWorld;
      v23Decomposed = decomposeMatrix2D(accWorld);
      v23HasShear = Math.abs(v23Decomposed.skewXDeg) > 0.05;
    }

    // Legacy V2.2 path (unchanged when no V2.3 persistent transforms/customPivot exist in chain)
    const effectiveAncestorMatrix: Matrix2D =
      childHasExplicitPos && !ancestorHasScaleOrRot ? IDENTITY_MATRIX : ancestorDeltaMatrix;

    const hierarchical = usesV23AffineChain
      ? null
      : applyHierarchicalTransformToNodeBounds({
          baseBounds: { x: node.x, y: node.y, width: node.width, height: node.height },
          baseRotationDeg: node.rotation || 0,
          ancestorDeltaMatrix: effectiveAncestorMatrix,
          localTranslateX: localDx,
          localTranslateY: localDy,
          localWidth: baseWidth,
          localHeight: baseHeight,
          localRotationDeg: childOwnRot,
          localScaleX,
          localScaleY,
          origin: node.transformOrigin ?? 'center',
          customPivot: node.customPivot,
        });

    const preserveExactAffineMatrix = usesV23AffineChain || Boolean(hierarchical?.hasShear);
    const centeredX = preserveExactAffineMatrix ? node.x : hierarchical!.x;
    const centeredY = preserveExactAffineMatrix ? node.y : hierarchical!.y;
    const scaledWidth = preserveExactAffineMatrix ? baseWidth : hierarchical!.width;
    const scaledHeight = preserveExactAffineMatrix ? baseHeight : hierarchical!.height;
    const totalVisualScale = Math.abs(
      childHasExplicitPos && !ancestorHasScaleOrRot
        ? localScaleAvg
        : localScaleAvg * ancestorEffectiveScale,
    );
    const effectiveRotation = usesV23AffineChain
      ? node.rotation
      : preserveExactAffineMatrix
        ? 0
        : childHasExplicitRot && !ancestorHasScaleOrRot
          ? childOwnRot
          : hierarchical!.rotation;
    const effectiveOpacity =
      pose?.opacity !== undefined
        ? roundTo3(clamp(pose.opacity, 0, 1))
        : roundTo3(clamp(node.opacity * inheritedOpacityMul, 0, 1));

    const basePatch = {
      x: centeredX,
      y: centeredY,
      width: scaledWidth,
      height: scaledHeight,
      rotation: effectiveRotation,
      opacity: effectiveOpacity,
    };

    let nextNode: DesignNode;
    const morphPayload = pose?.pathMorphGeometry ?? pose?.pathMorph;
    if (
      morphPayload &&
      (node.type === 'path' ||
        node.type === 'ellipse' ||
        node.type === 'rect' ||
        node.type === 'frame')
    ) {
      const morphed = applyMorphGeometryToDesignNode(node, morphPayload);
      if (
        !preserveExactAffineMatrix &&
        morphed.type === 'path' &&
        (scaledWidth !== morphed.width || scaledHeight !== morphed.height)
      ) {
        nextNode = {
          ...scalePathNodeGeometry(morphed, centeredX, centeredY, scaledWidth, scaledHeight),
          rotation: basePatch.rotation,
          opacity: basePatch.opacity,
        };
      } else {
        nextNode = {
          ...morphed,
          ...basePatch,
        };
      }
    } else if (
      !preserveExactAffineMatrix &&
      node.type === 'path' &&
      (scaledWidth !== node.width || scaledHeight !== node.height)
    ) {
      nextNode = {
        ...scalePathNodeGeometry(
          node,
          centeredX,
          centeredY,
          scaledWidth,
          scaledHeight,
          Math.abs(totalVisualScale - 1) > 1e-3 ? totalVisualScale : undefined,
        ),
        rotation: basePatch.rotation,
        opacity: basePatch.opacity,
      };
    } else if (
      !preserveExactAffineMatrix &&
      node.type === 'text' &&
      Math.abs(ancestorEffectiveScale - 1) > 1e-3 &&
      !pose?.width &&
      !pose?.height
    ) {
      nextNode = {
        ...node,
        ...basePatch,
        style: {
          ...node.style,
          fontSize: Math.max(4, roundTo2(node.style.fontSize * totalVisualScale)),
        },
      };
    } else if (
      !preserveExactAffineMatrix &&
      (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') &&
      Math.abs(ancestorEffectiveScale - 1) > 1e-3
    ) {
      const nextStyle = { ...node.style } as typeof node.style & {
        radius?: number;
        cornerRadii?: { topLeft: number; topRight: number; bottomRight: number; bottomLeft: number };
      };
      if ('radius' in node.style && pose?.radius === undefined && node.style.radius !== undefined) {
        nextStyle.radius = roundTo2(node.style.radius * totalVisualScale);
      }
      if ('cornerRadii' in node.style && pose?.radius === undefined && node.style.cornerRadii) {
        nextStyle.cornerRadii = {
          topLeft: roundTo2(node.style.cornerRadii.topLeft * totalVisualScale),
          topRight: roundTo2(node.style.cornerRadii.topRight * totalVisualScale),
          bottomRight: roundTo2(node.style.cornerRadii.bottomRight * totalVisualScale),
          bottomLeft: roundTo2(node.style.cornerRadii.bottomLeft * totalVisualScale),
        };
      }
      if (pose?.strokeWidth === undefined && typeof node.style.strokeWidth === 'number' && node.style.strokeWidth > 0) {
        nextStyle.strokeWidth = roundTo2(node.style.strokeWidth * totalVisualScale);
      }
      nextNode = {
        ...node,
        ...basePatch,
        style: nextStyle,
      } as DesignNode;
    } else {
      nextNode = { ...node, ...basePatch } as DesignNode;
    }

    const hasStyleAnim = Boolean(
      pose && (
        pose.fill !== undefined ||
        pose.stroke !== undefined ||
        pose.strokeWidth !== undefined ||
        pose.radius !== undefined ||
        pose.trimStart !== undefined ||
        pose.trimEnd !== undefined ||
        pose.trimOffset !== undefined ||
        pose.trimMode !== undefined
      ),
    );

    if (hasStyleAnim && pose && 'style' in nextNode) {
      const nextStyle: Record<string, unknown> = { ...nextNode.style };
      if (pose.fill !== undefined && 'fill' in nextNode.style) {
        nextStyle.fill = pose.fill;
        if ('fills' in nextStyle) {
          nextStyle.fills = undefined;
        }
      }
      if (pose.stroke !== undefined && 'stroke' in nextNode.style) {
        nextStyle.stroke = pose.stroke;
        if ('strokes' in nextStyle) {
          nextStyle.strokes = undefined;
        }
      }
      if (pose.strokeWidth !== undefined && 'strokeWidth' in nextNode.style) {
        nextStyle.strokeWidth = Math.max(0, roundTo2(pose.strokeWidth));
      }
      if (pose.radius !== undefined && 'radius' in nextNode.style) {
        nextStyle.radius = Math.max(0, roundTo2(pose.radius));
        if ('cornerRadii' in nextStyle) {
          delete nextStyle.cornerRadii;
        }
      }
      if ('stroke' in nextNode.style) {
        if (pose.trimStart !== undefined) {
          nextStyle.trimStart = clamp(roundTo2(pose.trimStart), 0, 100);
        }
        if (pose.trimEnd !== undefined) {
          nextStyle.trimEnd = clamp(roundTo2(pose.trimEnd), 0, 100);
        }
        if (pose.trimOffset !== undefined) {
          nextStyle.trimOffset = clamp(roundTo2(pose.trimOffset), -1000, 1000);
        }
        if (pose.trimMode !== undefined) {
          nextStyle.trimMode = pose.trimMode;
        }
      }
      nextNode = {
        ...nextNode,
        style: nextStyle,
      } as DesignNode;
    }

    // Apply animated Modern Effects (layerBlur, backdropBlur, drop-shadow)
    const hasShadowAnim = Boolean(
      pose && (
        pose.shadowOffsetX !== undefined ||
        pose.shadowOffsetY !== undefined ||
        pose.shadowBlur !== undefined ||
        pose.shadowSpread !== undefined ||
        pose.shadowOpacity !== undefined
      ),
    );
    const hasEffectAnim = Boolean(
      pose && (pose.layerBlur !== undefined || pose.backdropBlur !== undefined || hasShadowAnim),
    );

    if (hasEffectAnim && pose) {
      let nextEffects: VisualEffect[] = [...(nextNode.effects ?? [])];

      if (pose.layerBlur !== undefined) {
        const radius = Math.max(0, roundTo2(pose.layerBlur));
        const withoutLayerBlur = nextEffects.filter((fx) => fx.type !== 'layer-blur');
        if (radius > 0) {
          const existing = nextEffects.find((fx) => fx.type === 'layer-blur');
          nextEffects = [
            ...withoutLayerBlur,
            { id: existing?.id ?? 'fx-anim-layer-blur', type: 'layer-blur', radius, visible: true },
          ];
        } else {
          nextEffects = withoutLayerBlur;
        }
      }

      if (pose.backdropBlur !== undefined) {
        const radius = Math.max(0, roundTo2(pose.backdropBlur));
        const withoutBackdrop = nextEffects.filter((fx) => fx.type !== 'backdrop-blur');
        if (radius > 0) {
          const existing = nextEffects.find((fx) => fx.type === 'backdrop-blur');
          nextEffects = [
            ...withoutBackdrop,
            { id: existing?.id ?? 'fx-anim-backdrop-blur', type: 'backdrop-blur', radius, visible: true },
          ];
        } else {
          nextEffects = withoutBackdrop;
        }
      }

      if (hasShadowAnim) {
        const existingShadow = nextEffects.find(
          (fx): fx is Extract<VisualEffect, { type: 'drop-shadow' }> => fx.type === 'drop-shadow',
        );
        const withoutDropShadow = nextEffects.filter((fx) => fx.type !== 'drop-shadow');
        const baseColor = existingShadow?.color ?? 'rgba(15, 23, 42, 0.32)';
        const parsedBase = parseColorWithAlpha(baseColor, '#0F172A');
        const nextAlpha = pose.shadowOpacity !== undefined
          ? roundTo3(clamp(pose.shadowOpacity, 0, 1))
          : parsedBase.alpha;
        const nextShadowColor = formatColorWithAlpha(parsedBase.hex, nextAlpha);
        const nextX = pose.shadowOffsetX !== undefined ? roundTo2(pose.shadowOffsetX) : (existingShadow?.x ?? 0);
        const nextY = pose.shadowOffsetY !== undefined ? roundTo2(pose.shadowOffsetY) : (existingShadow?.y ?? 12);
        const nextBlur = pose.shadowBlur !== undefined ? Math.max(0, roundTo2(pose.shadowBlur)) : (existingShadow?.blur ?? 24);
        const nextSpread = pose.shadowSpread !== undefined ? roundTo2(pose.shadowSpread) : (existingShadow?.spread ?? 0);
        nextEffects = [
          {
            id: existingShadow?.id ?? 'fx-anim-drop-shadow',
            type: 'drop-shadow',
            x: nextX,
            y: nextY,
            blur: nextBlur,
            spread: nextSpread,
            color: nextShadowColor,
            visible: true,
          },
          ...withoutDropShadow,
        ];
      }

      nextNode = {
        ...nextNode,
        effects: nextEffects.length > 0 ? nextEffects : undefined,
      } as DesignNode;
    }

    // Apply animated CSS Filters (brightness, contrast, saturate, grayscale)
    const hasCssFilterAnim = Boolean(
      pose && (
        pose.brightness !== undefined ||
        pose.contrast !== undefined ||
        pose.saturate !== undefined ||
        pose.grayscale !== undefined
      ),
    );

    if (hasCssFilterAnim && pose) {
      const nextFilters: NodeCssFilters = {
        ...(nextNode.cssFilters ?? {}),
        ...(pose.brightness !== undefined ? { brightness: Math.max(0, roundTo2(pose.brightness)) } : {}),
        ...(pose.contrast !== undefined ? { contrast: Math.max(0, roundTo2(pose.contrast)) } : {}),
        ...(pose.saturate !== undefined ? { saturate: Math.max(0, roundTo2(pose.saturate)) } : {}),
        ...(pose.grayscale !== undefined ? { grayscale: Math.max(0, roundTo2(pose.grayscale)) } : {}),
      };
      nextNode = {
        ...nextNode,
        cssFilters: nextFilters,
      } as DesignNode;
    }

    // Attach exact non-destructive 2D affine matrix on the final cloned node reference
    // when parent non-uniform scale × rotated child produces shear, so Canvas SVG,
    // Hit-Test, Overlays, and Fit Content render with 0.00px shear loss even when
    // style/effect/filter animations also run on the same frame.
    if (preserveExactAffineMatrix) {
      if (usesV23AffineChain && v23WorldMatrix && v23Decomposed) {
        setNodeVisualTransform(nextNode, {
          worldMatrix: v23WorldMatrix,
          hasShear: v23HasShear,
          decomposed: v23Decomposed,
          sourceBounds: { x: node.x, y: node.y, width: baseWidth, height: baseHeight },
        });
      } else if (hierarchical) {
        setNodeVisualTransform(nextNode, {
          worldMatrix: hierarchical.worldMatrix,
          hasShear: true,
          decomposed: hierarchical.decomposed,
          sourceBounds: { x: node.x, y: node.y, width: baseWidth, height: baseHeight },
        });
      }
    }

    if (!nextNodes) {
      nextNodes = document.nodes.slice();
    }
    nextNodes[nodeIndex] = nextNode;
  }

  if (!nextNodes) return document;
  markMotionEvaluatedNodes(nextNodes);
  return {
    ...document,
    nodes: nextNodes,
  };
}
