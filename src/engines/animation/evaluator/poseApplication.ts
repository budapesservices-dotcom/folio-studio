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
  buildHierarchicalDeltaMatrix,
  isIdentityMatrix,
  multiplyMatrices,
  type Matrix2D,
} from '../../../core/transform';
import type { AnimatedNodePose } from '../runtimeContracts';
import {
  collectAffectedNodeIndices,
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
 * parent -> child 2D affine matrix composition (translate, rotate, scale, and 9-point
 * Reference Origin) across arbitrary nesting depths, plus WeakMap-cached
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

    // Compose ALL animated ancestors outermost -> direct parent using 2D affine matrices.
    // Handles parent translate, rotate, scale, 9-point Reference Origin, and multi-level nesting.
    let ancestorDeltaMatrix: Matrix2D = IDENTITY_MATRIX;
    let ancestorHasScaleOrRot = false;
    let ancestorEffectiveScale = 1;
    let inheritedOpacityMul = 1;

    if (ancestors) {
      for (let a = ancestors.length - 1; a >= 0; a -= 1) {
        const anc = ancestors[a];
        const ancPose = poses[anc.id];
        if (!ancPose) continue;

        const ancW = ancPose.width !== undefined ? Math.max(1, roundTo2(ancPose.width)) : anc.width;
        const ancH = ancPose.height !== undefined ? Math.max(1, roundTo2(ancPose.height)) : anc.height;
        const ancX = ancPose.motionPathCenterX !== undefined
          ? roundTo2(ancPose.motionPathCenterX - ancW / 2)
          : ancPose.x;
        const ancY = ancPose.motionPathCenterY !== undefined
          ? roundTo2(ancPose.motionPathCenterY - ancH / 2)
          : ancPose.y;
        const ancDx = ancX !== undefined ? ancX - anc.x : 0;
        const ancDy = ancY !== undefined ? ancY - anc.y : 0;

        const ancEffectiveRot = ancPose.motionPathAutoOrient && ancPose.motionPathRotationDeg !== undefined
          ? roundTo2(
              ancPose.motionPathRotationDeg +
                (ancPose.rotation !== undefined ? ancPose.rotation - (anc.rotation || 0) : 0),
            )
          : ancPose.rotation;
        const ancRotDelta =
          anc.type !== 'group' && ancEffectiveRot !== undefined
            ? ancEffectiveRot - (anc.rotation || 0)
            : 0;
        const ancScale = ancPose.scale !== undefined ? ancPose.scale : 1;

        if (Math.abs(ancScale - 1) > 1e-4 || Math.abs(ancRotDelta) > 1e-3) {
          ancestorHasScaleOrRot = true;
        }
        ancestorEffectiveScale *= ancScale;

        const stepMatrix = buildHierarchicalDeltaMatrix({
          baseBounds: { x: anc.x, y: anc.y, width: ancW, height: ancH },
          translateX: ancDx,
          translateY: ancDy,
          rotationDeltaDeg: ancRotDelta,
          scaleX: ancScale,
          scaleY: ancScale,
          origin: anc.transformOrigin ?? 'center',
        });
        if (!isIdentityMatrix(stepMatrix)) {
          ancestorDeltaMatrix = multiplyMatrices(ancestorDeltaMatrix, stepMatrix);
        }

        if (ancPose.opacity !== undefined) {
          const baseAncOp = anc.opacity > 0.001 ? anc.opacity : 1;
          inheritedOpacityMul *= clamp(ancPose.opacity, 0, 1) / baseAncOp;
        }
      }
    }

    const hasInheritedTransform =
      !isIdentityMatrix(ancestorDeltaMatrix) || Math.abs(inheritedOpacityMul - 1) > 0.001;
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

    const localScale = pose?.scale ?? 1;

    // When a child has explicit world x/y keyframes and ancestors ONLY translated (no parent
    // scale or rotation), preserve the child's explicit world x/y coordinate (preventing double
    // translation when parent & child were keyed together). When any ancestor scales or rotates,
    // compose the full 2D affine hierarchy so parent scale/rotate/origin inherit deterministically.
    const effectiveAncestorMatrix: Matrix2D =
      childHasExplicitPos && !ancestorHasScaleOrRot ? IDENTITY_MATRIX : ancestorDeltaMatrix;

    const hierarchical = applyHierarchicalTransformToNodeBounds({
      baseBounds: { x: node.x, y: node.y, width: node.width, height: node.height },
      baseRotationDeg: node.rotation || 0,
      ancestorDeltaMatrix: effectiveAncestorMatrix,
      localTranslateX: localDx,
      localTranslateY: localDy,
      localWidth: baseWidth,
      localHeight: baseHeight,
      localRotationDeg: childOwnRot,
      localScaleX: localScale,
      localScaleY: localScale,
      origin: node.transformOrigin ?? 'center',
    });

    const centeredX = hierarchical.x;
    const centeredY = hierarchical.y;
    const scaledWidth = hierarchical.width;
    const scaledHeight = hierarchical.height;
    const totalVisualScale = Math.abs(
      (childHasExplicitPos && !ancestorHasScaleOrRot ? localScale : localScale * ancestorEffectiveScale),
    );
    const effectiveRotation = childHasExplicitRot && !ancestorHasScaleOrRot
      ? childOwnRot
      : hierarchical.rotation;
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
      if (morphed.type === 'path' && (scaledWidth !== morphed.width || scaledHeight !== morphed.height)) {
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
    } else if (node.type === 'path' && (scaledWidth !== node.width || scaledHeight !== node.height)) {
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
      (node.type === 'rect' || node.type === 'frame') &&
      Math.abs(ancestorEffectiveScale - 1) > 1e-3 &&
      pose?.radius === undefined &&
      node.style.radius !== undefined
    ) {
      nextNode = {
        ...node,
        ...basePatch,
        style: {
          ...node.style,
          radius: roundTo2(node.style.radius * totalVisualScale),
        },
      };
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
