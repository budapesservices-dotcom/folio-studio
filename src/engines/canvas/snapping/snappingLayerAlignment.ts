import type { DesignNode } from '../../../core/document/types';
import type { Bounds } from '../geometry';
import { getNodeWorldGeometry } from './snappingGeometry';
import {
  FRACTION_SPECS,
  PRIORITY_ALIGNMENT,
  PRIORITY_CENTER,
  PRIORITY_CROSS_ALIGNMENT,
  PRIORITY_FRACTIONAL,
  isBoundsEnclosing,
  roundSnapValue,
  type ConsiderAxisFn,
  type ContainerContext,
} from './snappingTypes';

export interface AxialAlignmentSnapParams {
  artboard: Bounds;
  containerCtx: ContainerContext;
  axialNodes: readonly DesignNode[];
  nodeById: ReadonlyMap<string, DesignNode>;
  rawBounds: Bounds;
  rawRight: number;
  rawBottom: number;
  rawCenterX: number;
  rawCenterY: number;
  rawDx: number;
  rawDy: number;
  releaseTol: number;
  centerReleaseTol: number;
  overhang: number;
  allowX: boolean;
  allowY: boolean;
  subjectFitsHoriz: boolean;
  subjectFitsVert: boolean;
  mirrorHandlesArtboardX: boolean;
  mirrorHandlesArtboardY: boolean;
  subjectXAnchors: readonly { readonly value: number; readonly name: string }[];
  subjectYAnchors: readonly { readonly value: number; readonly name: string }[];
  considerAxis: ConsiderAxisFn;
}

/**
 * LAYER 4A: AXIAL OBJECT & ARTBOARD ALIGNMENT (Priority 2, center-to-center Priority 0.5)
 */
export function evaluateAxialAlignmentSnap({
  artboard,
  containerCtx,
  axialNodes,
  nodeById,
  rawBounds,
  rawRight,
  rawBottom,
  rawCenterX,
  rawCenterY,
  rawDx,
  rawDy,
  releaseTol,
  centerReleaseTol,
  overhang,
  allowX,
  allowY,
  subjectFitsHoriz,
  subjectFitsVert,
  mirrorHandlesArtboardX,
  mirrorHandlesArtboardY,
  subjectXAnchors,
  subjectYAnchors,
  considerAxis,
}: AxialAlignmentSnapParams): void {
  const content = containerCtx.contentBounds;

  // Artboard horizontal & vertical center (Center-to-Center, top-tier magnetic priority).
  // Edge-to-1/2 alignment remains in Layer 1 Fractional so 1/2 edge guides stay distinct.
  if (!containerCtx.isFrameScope && allowX && artboard.width > 0 && !mirrorHandlesArtboardX) {
    const artboardCenterX = artboard.x + artboard.width * 0.5;
    const adj = artboardCenterX - rawCenterX;
    if (Math.abs(adj) <= centerReleaseTol + 1e-6) {
      considerAxis(
        'align:artboard:x:center:c',
        'x',
        'alignment',
        PRIORITY_CENTER,
        rawDx + adj,
        artboardCenterX,
        {
          axis: 'x',
          position: roundSnapValue(artboardCenterX),
          x1: roundSnapValue(artboardCenterX),
          y1: roundSnapValue(artboard.y),
          x2: roundSnapValue(artboardCenterX),
          y2: roundSnapValue(artboard.y + artboard.height),
          kind: 'alignment',
          label: 'Center',
        },
        { isCenter: true, useCenterTolerance: true },
      );
    }
  }

  if (!containerCtx.isFrameScope && allowY && artboard.height > 0 && !mirrorHandlesArtboardY) {
    const artboardCenterY = artboard.y + artboard.height * 0.5;
    const adj = artboardCenterY - rawCenterY;
    if (Math.abs(adj) <= centerReleaseTol + 1e-6) {
      considerAxis(
        'align:artboard:y:center:m',
        'y',
        'alignment',
        PRIORITY_CENTER,
        rawDy + adj,
        artboardCenterY,
        {
          axis: 'y',
          position: roundSnapValue(artboardCenterY),
          x1: roundSnapValue(artboard.x),
          y1: roundSnapValue(artboardCenterY),
          x2: roundSnapValue(artboard.x + artboard.width),
          y2: roundSnapValue(artboardCenterY),
          kind: 'alignment',
          label: 'Center',
        },
        { isCenter: true, useCenterTolerance: true },
      );
    }
  }

  // Artboard outer edges (active breakpoint effectiveDocWidth x docHeight)
  const artboardXEdges: readonly { readonly value: number; readonly name: string }[] = [
    { value: artboard.x, name: 'left' },
    { value: artboard.x + artboard.width, name: 'right' },
  ];
  const artboardYEdges: readonly { readonly value: number; readonly name: string }[] = [
    { value: artboard.y, name: 'top' },
    { value: artboard.y + artboard.height, name: 'bottom' },
  ];

  if (!containerCtx.isFrameScope && allowX) {
    for (const sa of subjectXAnchors) {
      for (const ae of artboardXEdges) {
        const adj = ae.value - sa.value;
        if (Math.abs(adj) > releaseTol + 1e-6) continue;
        considerAxis(
          `align:artboard:x:${ae.name}:${sa.name}`,
          'x',
          'alignment',
          PRIORITY_ALIGNMENT,
          rawDx + adj,
          ae.value,
          {
            axis: 'x',
            position: roundSnapValue(ae.value),
            x1: roundSnapValue(ae.value),
            y1: roundSnapValue(artboard.y),
            x2: roundSnapValue(ae.value),
            y2: roundSnapValue(artboard.y + artboard.height),
            kind: 'alignment',
          },
        );
      }
    }
  }

  if (!containerCtx.isFrameScope && allowY) {
    for (const sa of subjectYAnchors) {
      for (const ae of artboardYEdges) {
        const adj = ae.value - sa.value;
        if (Math.abs(adj) > releaseTol + 1e-6) continue;
        considerAxis(
          `align:artboard:y:${ae.name}:${sa.name}`,
          'y',
          'alignment',
          PRIORITY_ALIGNMENT,
          rawDy + adj,
          ae.value,
          {
            axis: 'y',
            position: roundSnapValue(ae.value),
            x1: roundSnapValue(artboard.x),
            y1: roundSnapValue(ae.value),
            x2: roundSnapValue(artboard.x + artboard.width),
            y2: roundSnapValue(ae.value),
            kind: 'alignment',
          },
        );
      }
    }
  }

  // Object-to-object axial alignment using exact worldBounds (works for rotated objects too).
  for (let i = 0; i < axialNodes.length; i += 1) {
    const geom = getNodeWorldGeometry(axialNodes[i], nodeById);
    if (geom.id === containerCtx.id && !containerCtx.axisAligned) continue;
    const tb = geom.worldBounds;
    const tLeft = tb.x;
    const tCenterX = tb.x + tb.width * 0.5;
    const tRight = tb.x + tb.width;
    const tTop = tb.y;
    const tCenterY = tb.y + tb.height * 0.5;
    const tBottom = tb.y + tb.height;
    const isEnclosingTarget =
      isBoundsEnclosing(tb, rawBounds) &&
      (tb.width > rawBounds.width + 1 || tb.height > rawBounds.height + 1);
    const isParentWithMirrorX =
      !containerCtx.isArtboard &&
      geom.id === containerCtx.id &&
      subjectFitsHoriz &&
      (content.width - rawBounds.width) * 0.5 >= 0.5 &&
      Math.abs(tCenterX - (content.x + content.width * 0.5)) <= 0.5;
    const isParentWithMirrorY =
      !containerCtx.isArtboard &&
      geom.id === containerCtx.id &&
      subjectFitsVert &&
      (content.height - rawBounds.height) * 0.5 >= 0.5 &&
      Math.abs(tCenterY - (content.y + content.height * 0.5)) <= 0.5;

    if (allowX) {
      const targetXs = [
        { value: tLeft, name: 'l' },
        { value: tCenterX, name: 'c' },
        { value: tRight, name: 'r' },
      ];
      const guideY1 = isEnclosingTarget ? tTop : Math.min(rawBounds.y, tTop) - overhang;
      const guideY2 = isEnclosingTarget ? tBottom : Math.max(rawBottom, tBottom) + overhang;
      for (let sIdx = 0; sIdx < subjectXAnchors.length; sIdx += 1) {
        const sa = subjectXAnchors[sIdx];
        for (let tIdx = 0; tIdx < targetXs.length; tIdx += 1) {
          const ta = targetXs[tIdx];
          const isCenterToCenter = ta.name === 'c' && sa.name === 'c';
          if (isCenterToCenter && isParentWithMirrorX) continue;
          const isCrossAnchor = (ta.name === 'c') !== (sa.name === 'c');
          const adj = ta.value - sa.value;
          const checkTol = isCenterToCenter && isEnclosingTarget ? centerReleaseTol : releaseTol;
          if (Math.abs(adj) > checkTol + 1e-6) continue;
          const priority =
            isCenterToCenter && isEnclosingTarget
              ? PRIORITY_CENTER
              : isCrossAnchor
                ? PRIORITY_CROSS_ALIGNMENT
                : PRIORITY_ALIGNMENT;
          considerAxis(
            `align:obj:x:${geom.id}:${ta.name}:${sa.name}`,
            'x',
            'alignment',
            priority,
            rawDx + adj,
            ta.value,
            {
              axis: 'x',
              position: roundSnapValue(ta.value),
              x1: roundSnapValue(ta.value),
              y1: roundSnapValue(guideY1),
              x2: roundSnapValue(ta.value),
              y2: roundSnapValue(guideY2),
              kind: 'alignment',
              ...(isCenterToCenter && isEnclosingTarget ? { label: 'Center' } : {}),
            },
            {
              isCenter: isCenterToCenter,
              useCenterTolerance: isCenterToCenter && isEnclosingTarget,
            },
          );
        }
      }
    }

    if (allowY) {
      const targetYs = [
        { value: tTop, name: 't' },
        { value: tCenterY, name: 'm' },
        { value: tBottom, name: 'b' },
      ];
      const guideX1 = isEnclosingTarget ? tLeft : Math.min(rawBounds.x, tLeft) - overhang;
      const guideX2 = isEnclosingTarget ? tRight : Math.max(rawRight, tRight) + overhang;
      for (let sIdx = 0; sIdx < subjectYAnchors.length; sIdx += 1) {
        const sa = subjectYAnchors[sIdx];
        for (let tIdx = 0; tIdx < targetYs.length; tIdx += 1) {
          const ta = targetYs[tIdx];
          const isCenterToCenter = ta.name === 'm' && sa.name === 'm';
          if (isCenterToCenter && isParentWithMirrorY) continue;
          const isCrossAnchor = (ta.name === 'm') !== (sa.name === 'm');
          const adj = ta.value - sa.value;
          const checkTol = isCenterToCenter && isEnclosingTarget ? centerReleaseTol : releaseTol;
          if (Math.abs(adj) > checkTol + 1e-6) continue;
          const priority =
            isCenterToCenter && isEnclosingTarget
              ? PRIORITY_CENTER
              : isCrossAnchor
                ? PRIORITY_CROSS_ALIGNMENT
                : PRIORITY_ALIGNMENT;
          considerAxis(
            `align:obj:y:${geom.id}:${ta.name}:${sa.name}`,
            'y',
            'alignment',
            priority,
            rawDy + adj,
            ta.value,
            {
              axis: 'y',
              position: roundSnapValue(ta.value),
              x1: roundSnapValue(guideX1),
              y1: roundSnapValue(ta.value),
              x2: roundSnapValue(guideX2),
              y2: roundSnapValue(ta.value),
              kind: 'alignment',
              ...(isCenterToCenter && isEnclosingTarget ? { label: 'Center' } : {}),
            },
            {
              isCenter: isCenterToCenter,
              useCenterTolerance: isCenterToCenter && isEnclosingTarget,
            },
          );
        }
      }
    }
  }
}

export interface FractionalGuidesSnapParams {
  artboard: Bounds;
  containerCtx: ContainerContext;
  rawDx: number;
  rawDy: number;
  releaseTol: number;
  allowX: boolean;
  allowY: boolean;
  subjectXAnchors: readonly { readonly value: number; readonly name: string }[];
  subjectYAnchors: readonly { readonly value: number; readonly name: string }[];
  considerAxis: ConsiderAxisFn;
}

/**
 * LAYER 1: FRACTIONAL GUIDES (1/4, 1/3, 1/2, 2/3, 3/4 — Priority 4, deduplicated)
 */
export function evaluateFractionalGuidesSnap({
  artboard,
  containerCtx,
  rawDx,
  rawDy,
  releaseTol,
  allowX,
  allowY,
  subjectXAnchors,
  subjectYAnchors,
  considerAxis,
}: FractionalGuidesSnapParams): void {
  const fractionalScopes: { readonly scope: string; readonly bounds: Bounds }[] = containerCtx.isFrameScope
    ? (containerCtx.axisAligned
        ? [{ scope: `frame:${containerCtx.id}`, bounds: containerCtx.contentBounds }]
        : [])
    : [{ scope: 'artboard', bounds: artboard }];
  if (!containerCtx.isFrameScope && !containerCtx.isArtboard && containerCtx.contentBounds.width > 1 && containerCtx.contentBounds.height > 1) {
    fractionalScopes.push({ scope: `container:${containerCtx.id}`, bounds: containerCtx.contentBounds });
  }

  const seenFracX = new Set<number>();
  const seenFracY = new Set<number>();

  for (let scIdx = 0; scIdx < fractionalScopes.length; scIdx += 1) {
    const { scope, bounds } = fractionalScopes[scIdx];
    for (let fIdx = 0; fIdx < FRACTION_SPECS.length; fIdx += 1) {
      const spec = FRACTION_SPECS[fIdx];

      if (allowX && bounds.width > 0) {
        const posX = roundSnapValue(bounds.x + bounds.width * spec.ratio);
        const dedupKey = Math.round(posX * 100);
        if (!seenFracX.has(dedupKey)) {
          seenFracX.add(dedupKey);
          for (let sIdx = 0; sIdx < subjectXAnchors.length; sIdx += 1) {
            const sa = subjectXAnchors[sIdx];
            const adj = posX - sa.value;
            if (Math.abs(adj) > releaseTol + 1e-6) continue;
            considerAxis(
              `frac:${scope}:x:${spec.label}:${sa.name}`,
              'x',
              'fractional',
              PRIORITY_FRACTIONAL,
              rawDx + adj,
              posX,
              {
                axis: 'x',
                position: posX,
                x1: posX,
                y1: roundSnapValue(bounds.y),
                x2: posX,
                y2: roundSnapValue(bounds.y + bounds.height),
                kind: 'fractional',
                label: spec.label,
              },
            );
          }
        }
      }

      if (allowY && bounds.height > 0) {
        const posY = roundSnapValue(bounds.y + bounds.height * spec.ratio);
        const dedupKey = Math.round(posY * 100);
        if (!seenFracY.has(dedupKey)) {
          seenFracY.add(dedupKey);
          for (let sIdx = 0; sIdx < subjectYAnchors.length; sIdx += 1) {
            const sa = subjectYAnchors[sIdx];
            const adj = posY - sa.value;
            if (Math.abs(adj) > releaseTol + 1e-6) continue;
            considerAxis(
              `frac:${scope}:y:${spec.label}:${sa.name}`,
              'y',
              'fractional',
              PRIORITY_FRACTIONAL,
              rawDy + adj,
              posY,
              {
                axis: 'y',
                position: posY,
                x1: roundSnapValue(bounds.x),
                y1: posY,
                x2: roundSnapValue(bounds.x + bounds.width),
                y2: posY,
                kind: 'fractional',
                label: spec.label,
              },
            );
          }
        }
      }
    }
  }
}
