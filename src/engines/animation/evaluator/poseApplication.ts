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
import type { AnimatedNodePose } from '../runtimeContracts';
import {
  collectAffectedNodeIndices,
  getPreparedTransformHierarchy,
} from '../transformHierarchy';
import { clamp, roundTo2, roundTo3 } from './math';

/**
 * Applies evaluated poses as a pure non-destructive visual overlay onto a FolioDocument
 * for live Main Canvas playback and scrubbing without mutating canonical AST state.
 *
 * Uses WeakMap-cached `PreparedTransformHierarchy` so static subtrees are skipped
 * in O(1) without per-frame map/ancestor allocations.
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

    // Nearest animated ancestor provides inherited world displacement & frame rotation/opacity
    let inheritedDx = 0;
    let inheritedDy = 0;
    let inheritedRotDelta = 0;
    let inheritedOpacityMul = 1;
    let orbitOriginX = 0;
    let orbitOriginY = 0;
    let hasOrbit = false;

    if (ancestors) {
      for (let a = 0; a < ancestors.length; a += 1) {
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
        if (inheritedDx === 0 && ancX !== undefined) {
          inheritedDx = ancX - anc.x;
        }
        if (inheritedDy === 0 && ancY !== undefined) {
          inheritedDy = ancY - anc.y;
        }
        const ancEffectiveRot = ancPose.motionPathAutoOrient && ancPose.motionPathRotationDeg !== undefined
          ? roundTo2(ancPose.motionPathRotationDeg + (ancPose.rotation !== undefined ? ancPose.rotation - (anc.rotation || 0) : 0))
          : ancPose.rotation;
        if (!hasOrbit && anc.type !== 'group' && ancEffectiveRot !== undefined) {
          const dRot = ancEffectiveRot - (anc.rotation || 0);
          if (Math.abs(dRot) > 0.001) {
            inheritedRotDelta = dRot;
            orbitOriginX = (ancX ?? anc.x) + ancW / 2;
            orbitOriginY = (ancY ?? anc.y) + ancH / 2;
            hasOrbit = true;
          }
        }
        if (ancPose.opacity !== undefined) {
          const baseAncOp = anc.opacity > 0.001 ? anc.opacity : 1;
          inheritedOpacityMul *= clamp(ancPose.opacity, 0, 1) / baseAncOp;
        }
      }
    }

    const hasInheritedTransform =
      inheritedDx !== 0 || inheritedDy !== 0 || hasOrbit || Math.abs(inheritedOpacityMul - 1) > 0.001;
    if (!pose && !hasInheritedTransform) continue;

    const baseWidth = pose?.width !== undefined ? Math.max(1, roundTo2(pose.width)) : node.width;
    const baseHeight = pose?.height !== undefined ? Math.max(1, roundTo2(pose.height)) : node.height;
    let baseX = pose?.motionPathCenterX !== undefined
      ? roundTo2(pose.motionPathCenterX - baseWidth / 2)
      : pose?.x !== undefined
        ? pose.x
        : roundTo2(node.x + inheritedDx);
    let baseY = pose?.motionPathCenterY !== undefined
      ? roundTo2(pose.motionPathCenterY - baseHeight / 2)
      : pose?.y !== undefined
        ? pose.y
        : roundTo2(node.y + inheritedDy);

    // Orbit un-keyed child center around animated rotated Frame parent's center to match CSS DOM nesting
    if (
      hasOrbit &&
      pose?.motionPathCenterX === undefined &&
      pose?.motionPathCenterY === undefined &&
      pose?.x === undefined &&
      pose?.y === undefined
    ) {
      const childCx = baseX + baseWidth / 2;
      const childCy = baseY + baseHeight / 2;
      const rad = (inheritedRotDelta * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const relX = childCx - orbitOriginX;
      const relY = childCy - orbitOriginY;
      const rotatedCx = orbitOriginX + relX * cos - relY * sin;
      const rotatedCy = orbitOriginY + relX * sin + relY * cos;
      baseX = roundTo2(rotatedCx - baseWidth / 2);
      baseY = roundTo2(rotatedCy - baseHeight / 2);
    }

    const scale = pose?.scale ?? 1;
    const scaledWidth = scale !== 1 ? Math.max(1, roundTo2(baseWidth * scale)) : baseWidth;
    const scaledHeight = scale !== 1 ? Math.max(1, roundTo2(baseHeight * scale)) : baseHeight;
    const centeredX = scale !== 1 ? roundTo2(baseX + (baseWidth - scaledWidth) / 2) : baseX;
    const centeredY = scale !== 1 ? roundTo2(baseY + (baseHeight - scaledHeight) / 2) : baseY;

    const effectiveRotation =
      pose?.motionPathAutoOrient && pose.motionPathRotationDeg !== undefined
        ? roundTo2(pose.motionPathRotationDeg + (pose.rotation !== undefined ? pose.rotation - (node.rotation || 0) : 0))
        : pose?.rotation !== undefined
          ? pose.rotation
          : roundTo2((node.rotation || 0) + (hasOrbit ? inheritedRotDelta : 0));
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
        ...scalePathNodeGeometry(node, centeredX, centeredY, scaledWidth, scaledHeight),
        rotation: basePatch.rotation,
        opacity: basePatch.opacity,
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
  return {
    ...document,
    nodes: nextNodes,
  };
}
