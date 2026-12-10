import type { Bounds } from '../geometry';
import {
  PRIORITY_CENTER,
  PRIORITY_SPACING,
  isBoundsEnclosing,
  roundSnapValue,
  type ConsiderAxisFn,
  type ContainerContext,
  type NodeWorldGeometry,
} from './snappingTypes';

export interface MirrorPaddingAndSpacingParams {
  containerCtx: ContainerContext;
  localGeoms: readonly NodeWorldGeometry[];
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
  enableMirrorOnRoot: boolean;
  considerAxis: ConsiderAxisFn;
}

/**
 * LAYER 3: MIRROR PADDING & EQUAL SPACING (Priority 3; Mirror Center at Priority 0.5)
 */
export function evaluateMirrorPaddingAndSpacingSnap({
  containerCtx,
  localGeoms,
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
  enableMirrorOnRoot,
  considerAxis,
}: MirrorPaddingAndSpacingParams): void {
  const content = containerCtx.contentBounds;

  // 3A. Mirror Padding relative to active parent container content box (or Component Canvas root)
  if (containerCtx.axisAligned && allowX && subjectFitsHoriz) {
    // Explicit container inner padding edges (when container defines layout.padding)
    if (!containerCtx.isArtboard && containerCtx.hasExplicitPadding) {
      const leftPadAdj = content.x - rawBounds.x;
      if (Math.abs(leftPadAdj) <= releaseTol + 1e-6) {
        considerAxis(
          `pad:content:x:left:${containerCtx.id}`,
          'x',
          'mirror-padding',
          PRIORITY_SPACING,
          rawDx + leftPadAdj,
          content.x,
          {
            axis: 'x',
            position: roundSnapValue(content.x),
            x1: roundSnapValue(content.x),
            y1: roundSnapValue(content.y),
            x2: roundSnapValue(content.x),
            y2: roundSnapValue(content.y + content.height),
            kind: 'mirror-padding',
            spacingSegments: [
              {
                x1: roundSnapValue(containerCtx.outerBounds.x),
                y1: roundSnapValue(rawCenterY),
                x2: roundSnapValue(content.x),
                y2: roundSnapValue(rawCenterY),
                value: Math.round(content.x - containerCtx.outerBounds.x),
                orientation: 'horizontal',
              },
            ],
          },
        );
      }

      const contentRight = content.x + content.width;
      const rightPadAdj = contentRight - rawRight;
      if (Math.abs(rightPadAdj) <= releaseTol + 1e-6) {
        considerAxis(
          `pad:content:x:right:${containerCtx.id}`,
          'x',
          'mirror-padding',
          PRIORITY_SPACING,
          rawDx + rightPadAdj,
          contentRight,
          {
            axis: 'x',
            position: roundSnapValue(contentRight),
            x1: roundSnapValue(contentRight),
            y1: roundSnapValue(content.y),
            x2: roundSnapValue(contentRight),
            y2: roundSnapValue(content.y + content.height),
            kind: 'mirror-padding',
            spacingSegments: [
              {
                x1: roundSnapValue(contentRight),
                y1: roundSnapValue(rawCenterY),
                x2: roundSnapValue(containerCtx.outerBounds.x + containerCtx.outerBounds.width),
                y2: roundSnapValue(rawCenterY),
                value: Math.round(containerCtx.outerBounds.x + containerCtx.outerBounds.width - contentRight),
                orientation: 'horizontal',
              },
            ],
          },
        );
      }
    }

    // Equal left/right mirror padding inside parent container (and Component Canvas root)
    if (enableMirrorOnRoot) {
      const mirrorLeft = content.x + (content.width - rawBounds.width) * 0.5;
      const mirrorGap = (content.width - rawBounds.width) * 0.5;
      const adj = mirrorLeft - rawBounds.x;
      if (mirrorGap >= 0.5 && Math.abs(adj) <= centerReleaseTol + 1e-6) {
        const centerX = content.x + content.width * 0.5;
        const gapVal = Math.round(mirrorGap);
        considerAxis(
          `mirror:x:${containerCtx.id}`,
          'x',
          'mirror-padding',
          PRIORITY_CENTER,
          rawDx + adj,
          centerX,
          {
            axis: 'x',
            position: roundSnapValue(centerX),
            x1: roundSnapValue(centerX),
            y1: roundSnapValue(content.y),
            x2: roundSnapValue(centerX),
            y2: roundSnapValue(content.y + content.height),
            kind: 'mirror-padding',
            label: `${gapVal}`,
            spacingSegments: [
              {
                x1: roundSnapValue(content.x),
                y1: roundSnapValue(rawCenterY),
                x2: roundSnapValue(mirrorLeft),
                y2: roundSnapValue(rawCenterY),
                value: gapVal,
                orientation: 'horizontal',
              },
              {
                x1: roundSnapValue(mirrorLeft + rawBounds.width),
                y1: roundSnapValue(rawCenterY),
                x2: roundSnapValue(content.x + content.width),
                y2: roundSnapValue(rawCenterY),
                value: gapVal,
                orientation: 'horizontal',
              },
            ],
          },
          { isCenter: true, useCenterTolerance: true },
        );
      }
    }
  }

  if (containerCtx.axisAligned && allowY && subjectFitsVert) {
    if (!containerCtx.isArtboard && containerCtx.hasExplicitPadding) {
      const topPadAdj = content.y - rawBounds.y;
      if (Math.abs(topPadAdj) <= releaseTol + 1e-6) {
        considerAxis(
          `pad:content:y:top:${containerCtx.id}`,
          'y',
          'mirror-padding',
          PRIORITY_SPACING,
          rawDy + topPadAdj,
          content.y,
          {
            axis: 'y',
            position: roundSnapValue(content.y),
            x1: roundSnapValue(content.x),
            y1: roundSnapValue(content.y),
            x2: roundSnapValue(content.x + content.width),
            y2: roundSnapValue(content.y),
            kind: 'mirror-padding',
            spacingSegments: [
              {
                x1: roundSnapValue(rawCenterX),
                y1: roundSnapValue(containerCtx.outerBounds.y),
                x2: roundSnapValue(rawCenterX),
                y2: roundSnapValue(content.y),
                value: Math.round(content.y - containerCtx.outerBounds.y),
                orientation: 'vertical',
              },
            ],
          },
        );
      }

      const contentBottom = content.y + content.height;
      const bottomPadAdj = contentBottom - rawBottom;
      if (Math.abs(bottomPadAdj) <= releaseTol + 1e-6) {
        considerAxis(
          `pad:content:y:bottom:${containerCtx.id}`,
          'y',
          'mirror-padding',
          PRIORITY_SPACING,
          rawDy + bottomPadAdj,
          contentBottom,
          {
            axis: 'y',
            position: roundSnapValue(contentBottom),
            x1: roundSnapValue(content.x),
            y1: roundSnapValue(contentBottom),
            x2: roundSnapValue(content.x + content.width),
            y2: roundSnapValue(contentBottom),
            kind: 'mirror-padding',
            spacingSegments: [
              {
                x1: roundSnapValue(rawCenterX),
                y1: roundSnapValue(contentBottom),
                x2: roundSnapValue(rawCenterX),
                y2: roundSnapValue(containerCtx.outerBounds.y + containerCtx.outerBounds.height),
                value: Math.round(containerCtx.outerBounds.y + containerCtx.outerBounds.height - contentBottom),
                orientation: 'vertical',
              },
            ],
          },
        );
      }
    }

    if (enableMirrorOnRoot) {
      const mirrorTop = content.y + (content.height - rawBounds.height) * 0.5;
      const mirrorGap = (content.height - rawBounds.height) * 0.5;
      const adj = mirrorTop - rawBounds.y;
      if (mirrorGap >= 0.5 && Math.abs(adj) <= centerReleaseTol + 1e-6) {
        const centerY = content.y + content.height * 0.5;
        const gapVal = Math.round(mirrorGap);
        considerAxis(
          `mirror:y:${containerCtx.id}`,
          'y',
          'mirror-padding',
          PRIORITY_CENTER,
          rawDy + adj,
          centerY,
          {
            axis: 'y',
            position: roundSnapValue(centerY),
            x1: roundSnapValue(content.x),
            y1: roundSnapValue(centerY),
            x2: roundSnapValue(content.x + content.width),
            y2: roundSnapValue(centerY),
            kind: 'mirror-padding',
            label: `${gapVal}`,
            spacingSegments: [
              {
                x1: roundSnapValue(rawCenterX),
                y1: roundSnapValue(content.y),
                x2: roundSnapValue(rawCenterX),
                y2: roundSnapValue(mirrorTop),
                value: gapVal,
                orientation: 'vertical',
              },
              {
                x1: roundSnapValue(rawCenterX),
                y1: roundSnapValue(mirrorTop + rawBounds.height),
                x2: roundSnapValue(rawCenterX),
                y2: roundSnapValue(content.y + content.height),
                value: gapVal,
                orientation: 'vertical',
              },
            ],
          },
          { isCenter: true, useCenterTolerance: true },
        );
      }
    }
  }

  // 3B. Equal Spacing (between 2 objects or matching adjacent neighbor gap)
  // Exclude enclosing containers so spacing only compares sibling/peer objects.
  const peerGeoms = localGeoms.filter((geom) => {
    if (geom.id === containerCtx.id) return false;
    if (isBoundsEnclosing(geom.worldBounds, rawBounds)) return false;
    return true;
  });

  if (allowX && peerGeoms.length >= 2) {
    const horizPeers = peerGeoms.filter((geom) => {
      const tb = geom.worldBounds;
      const overlap = Math.min(rawBottom, tb.y + tb.height) - Math.max(rawBounds.y, tb.y);
      return overlap > 1;
    });

    const leftPeers = horizPeers
      .filter((g) => g.worldBounds.x + g.worldBounds.width <= rawBounds.x + releaseTol)
      .sort((a, b) => (b.worldBounds.x + b.worldBounds.width) - (a.worldBounds.x + a.worldBounds.width) || a.id.localeCompare(b.id));

    const rightPeers = horizPeers
      .filter((g) => g.worldBounds.x >= rawRight - releaseTol)
      .sort((a, b) => a.worldBounds.x - b.worldBounds.x || a.id.localeCompare(b.id));

    // Case 1: Center between nearest left and nearest right peer
    if (leftPeers.length >= 1 && rightPeers.length >= 1) {
      const left = leftPeers[0];
      const right = rightPeers[0];
      const leftEdge = left.worldBounds.x + left.worldBounds.width;
      const rightEdge = right.worldBounds.x;
      const avail = rightEdge - leftEdge;
      if (avail >= rawBounds.width + 0.5) {
        const gap = (avail - rawBounds.width) * 0.5;
        const targetLeft = leftEdge + gap;
        const adj = targetLeft - rawBounds.x;
        if (Math.abs(adj) <= releaseTol + 1e-6) {
          const bandTop = Math.max(rawBounds.y, left.worldBounds.y, right.worldBounds.y);
          const bandBottom = Math.min(rawBottom, left.worldBounds.y + left.worldBounds.height, right.worldBounds.y + right.worldBounds.height);
          const lineY = bandBottom > bandTop ? (bandTop + bandBottom) * 0.5 : rawCenterY;
          const gapVal = Math.round(gap);
          const centerX = targetLeft + rawBounds.width * 0.5;
          considerAxis(
            `space:x:between:${left.id}:${right.id}`,
            'x',
            'spacing',
            PRIORITY_SPACING,
            rawDx + adj,
            centerX,
            {
              axis: 'x',
              position: roundSnapValue(centerX),
              x1: roundSnapValue(centerX),
              y1: roundSnapValue(rawBounds.y - overhang),
              x2: roundSnapValue(centerX),
              y2: roundSnapValue(rawBottom + overhang),
              kind: 'spacing',
              label: `${gapVal}`,
              spacingSegments: [
                {
                  x1: roundSnapValue(leftEdge),
                  y1: roundSnapValue(lineY),
                  x2: roundSnapValue(targetLeft),
                  y2: roundSnapValue(lineY),
                  value: gapVal,
                  orientation: 'horizontal',
                },
                {
                  x1: roundSnapValue(targetLeft + rawBounds.width),
                  y1: roundSnapValue(lineY),
                  x2: roundSnapValue(rightEdge),
                  y2: roundSnapValue(lineY),
                  value: gapVal,
                  orientation: 'horizontal',
                },
              ],
            },
          );
        }
      }
    }

    // Case 2: Match gap between two adjacent peers to the left ([L2] --gap-- [L1] --gap-- [Subject])
    if (leftPeers.length >= 2) {
      const l1 = leftPeers[0];
      const l2 = leftPeers[1];
      const l2Right = l2.worldBounds.x + l2.worldBounds.width;
      const l1Left = l1.worldBounds.x;
      const l1Right = l1.worldBounds.x + l1.worldBounds.width;
      const refGap = l1Left - l2Right;
      if (refGap >= 0.5) {
        const targetLeft = l1Right + refGap;
        const adj = targetLeft - rawBounds.x;
        if (Math.abs(adj) <= releaseTol + 1e-6) {
          const lineY = rawCenterY;
          const gapVal = Math.round(refGap);
          considerAxis(
            `space:x:after:${l2.id}:${l1.id}`,
            'x',
            'spacing',
            PRIORITY_SPACING,
            rawDx + adj,
            targetLeft,
            {
              axis: 'x',
              position: roundSnapValue(targetLeft),
              x1: roundSnapValue(targetLeft),
              y1: roundSnapValue(Math.min(rawBounds.y, l1.worldBounds.y) - overhang),
              x2: roundSnapValue(targetLeft),
              y2: roundSnapValue(Math.max(rawBottom, l1.worldBounds.y + l1.worldBounds.height) + overhang),
              kind: 'spacing',
              label: `${gapVal}`,
              spacingSegments: [
                {
                  x1: roundSnapValue(l2Right),
                  y1: roundSnapValue(lineY),
                  x2: roundSnapValue(l1Left),
                  y2: roundSnapValue(lineY),
                  value: gapVal,
                  orientation: 'horizontal',
                },
                {
                  x1: roundSnapValue(l1Right),
                  y1: roundSnapValue(lineY),
                  x2: roundSnapValue(targetLeft),
                  y2: roundSnapValue(lineY),
                  value: gapVal,
                  orientation: 'horizontal',
                },
              ],
            },
          );
        }
      }
    }

    // Case 3: Match gap between two adjacent peers to the right ([Subject] --gap-- [R1] --gap-- [R2])
    if (rightPeers.length >= 2) {
      const r1 = rightPeers[0];
      const r2 = rightPeers[1];
      const r1Left = r1.worldBounds.x;
      const r1Right = r1.worldBounds.x + r1.worldBounds.width;
      const r2Left = r2.worldBounds.x;
      const refGap = r2Left - r1Right;
      if (refGap >= 0.5) {
        const targetRight = r1Left - refGap;
        const targetLeft = targetRight - rawBounds.width;
        const adj = targetLeft - rawBounds.x;
        if (Math.abs(adj) <= releaseTol + 1e-6) {
          const lineY = rawCenterY;
          const gapVal = Math.round(refGap);
          considerAxis(
            `space:x:before:${r1.id}:${r2.id}`,
            'x',
            'spacing',
            PRIORITY_SPACING,
            rawDx + adj,
            targetRight,
            {
              axis: 'x',
              position: roundSnapValue(targetRight),
              x1: roundSnapValue(targetRight),
              y1: roundSnapValue(Math.min(rawBounds.y, r1.worldBounds.y) - overhang),
              x2: roundSnapValue(targetRight),
              y2: roundSnapValue(Math.max(rawBottom, r1.worldBounds.y + r1.worldBounds.height) + overhang),
              kind: 'spacing',
              label: `${gapVal}`,
              spacingSegments: [
                {
                  x1: roundSnapValue(targetRight),
                  y1: roundSnapValue(lineY),
                  x2: roundSnapValue(r1Left),
                  y2: roundSnapValue(lineY),
                  value: gapVal,
                  orientation: 'horizontal',
                },
                {
                  x1: roundSnapValue(r1Right),
                  y1: roundSnapValue(lineY),
                  x2: roundSnapValue(r2Left),
                  y2: roundSnapValue(lineY),
                  value: gapVal,
                  orientation: 'horizontal',
                },
              ],
            },
          );
        }
      }
    }
  }

  if (allowY && peerGeoms.length >= 2) {
    const vertPeers = peerGeoms.filter((geom) => {
      const tb = geom.worldBounds;
      const overlap = Math.min(rawRight, tb.x + tb.width) - Math.max(rawBounds.x, tb.x);
      return overlap > 1;
    });

    const topPeers = vertPeers
      .filter((g) => g.worldBounds.y + g.worldBounds.height <= rawBounds.y + releaseTol)
      .sort((a, b) => (b.worldBounds.y + b.worldBounds.height) - (a.worldBounds.y + a.worldBounds.height) || a.id.localeCompare(b.id));

    const bottomPeers = vertPeers
      .filter((g) => g.worldBounds.y >= rawBottom - releaseTol)
      .sort((a, b) => a.worldBounds.y - b.worldBounds.y || a.id.localeCompare(b.id));

    // Case 1: Center vertically between nearest top and bottom peer
    if (topPeers.length >= 1 && bottomPeers.length >= 1) {
      const top = topPeers[0];
      const bottom = bottomPeers[0];
      const topEdge = top.worldBounds.y + top.worldBounds.height;
      const bottomEdge = bottom.worldBounds.y;
      const avail = bottomEdge - topEdge;
      if (avail >= rawBounds.height + 0.5) {
        const gap = (avail - rawBounds.height) * 0.5;
        const targetTop = topEdge + gap;
        const adj = targetTop - rawBounds.y;
        if (Math.abs(adj) <= releaseTol + 1e-6) {
          const bandLeft = Math.max(rawBounds.x, top.worldBounds.x, bottom.worldBounds.x);
          const bandRight = Math.min(rawRight, top.worldBounds.x + top.worldBounds.width, bottom.worldBounds.x + bottom.worldBounds.width);
          const lineX = bandRight > bandLeft ? (bandLeft + bandRight) * 0.5 : rawCenterX;
          const gapVal = Math.round(gap);
          const centerY = targetTop + rawBounds.height * 0.5;
          considerAxis(
            `space:y:between:${top.id}:${bottom.id}`,
            'y',
            'spacing',
            PRIORITY_SPACING,
            rawDy + adj,
            centerY,
            {
              axis: 'y',
              position: roundSnapValue(centerY),
              x1: roundSnapValue(rawBounds.x - overhang),
              y1: roundSnapValue(centerY),
              x2: roundSnapValue(rawRight + overhang),
              y2: roundSnapValue(centerY),
              kind: 'spacing',
              label: `${gapVal}`,
              spacingSegments: [
                {
                  x1: roundSnapValue(lineX),
                  y1: roundSnapValue(topEdge),
                  x2: roundSnapValue(lineX),
                  y2: roundSnapValue(targetTop),
                  value: gapVal,
                  orientation: 'vertical',
                },
                {
                  x1: roundSnapValue(lineX),
                  y1: roundSnapValue(targetTop + rawBounds.height),
                  x2: roundSnapValue(lineX),
                  y2: roundSnapValue(bottomEdge),
                  value: gapVal,
                  orientation: 'vertical',
                },
              ],
            },
          );
        }
      }
    }

    // Case 2: Match gap between two adjacent peers above
    if (topPeers.length >= 2) {
      const t1 = topPeers[0];
      const t2 = topPeers[1];
      const t2Bottom = t2.worldBounds.y + t2.worldBounds.height;
      const t1Top = t1.worldBounds.y;
      const t1Bottom = t1.worldBounds.y + t1.worldBounds.height;
      const refGap = t1Top - t2Bottom;
      if (refGap >= 0.5) {
        const targetTop = t1Bottom + refGap;
        const adj = targetTop - rawBounds.y;
        if (Math.abs(adj) <= releaseTol + 1e-6) {
          const lineX = rawCenterX;
          const gapVal = Math.round(refGap);
          considerAxis(
            `space:y:after:${t2.id}:${t1.id}`,
            'y',
            'spacing',
            PRIORITY_SPACING,
            rawDy + adj,
            targetTop,
            {
              axis: 'y',
              position: roundSnapValue(targetTop),
              x1: roundSnapValue(Math.min(rawBounds.x, t1.worldBounds.x) - overhang),
              y1: roundSnapValue(targetTop),
              x2: roundSnapValue(Math.max(rawRight, t1.worldBounds.x + t1.worldBounds.width) + overhang),
              y2: roundSnapValue(targetTop),
              kind: 'spacing',
              label: `${gapVal}`,
              spacingSegments: [
                {
                  x1: roundSnapValue(lineX),
                  y1: roundSnapValue(t2Bottom),
                  x2: roundSnapValue(lineX),
                  y2: roundSnapValue(t1Top),
                  value: gapVal,
                  orientation: 'vertical',
                },
                {
                  x1: roundSnapValue(lineX),
                  y1: roundSnapValue(t1Bottom),
                  x2: roundSnapValue(lineX),
                  y2: roundSnapValue(targetTop),
                  value: gapVal,
                  orientation: 'vertical',
                },
              ],
            },
          );
        }
      }
    }

    // Case 3: Match gap between two adjacent peers below
    if (bottomPeers.length >= 2) {
      const b1 = bottomPeers[0];
      const b2 = bottomPeers[1];
      const b1Top = b1.worldBounds.y;
      const b1Bottom = b1.worldBounds.y + b1.worldBounds.height;
      const b2Top = b2.worldBounds.y;
      const refGap = b2Top - b1Bottom;
      if (refGap >= 0.5) {
        const targetBottom = b1Top - refGap;
        const targetTop = targetBottom - rawBounds.height;
        const adj = targetTop - rawBounds.y;
        if (Math.abs(adj) <= releaseTol + 1e-6) {
          const lineX = rawCenterX;
          const gapVal = Math.round(refGap);
          considerAxis(
            `space:y:before:${b1.id}:${b2.id}`,
            'y',
            'spacing',
            PRIORITY_SPACING,
            rawDy + adj,
            targetBottom,
            {
              axis: 'y',
              position: roundSnapValue(targetBottom),
              x1: roundSnapValue(Math.min(rawBounds.x, b1.worldBounds.x) - overhang),
              y1: roundSnapValue(targetBottom),
              x2: roundSnapValue(Math.max(rawRight, b1.worldBounds.x + b1.worldBounds.width) + overhang),
              y2: roundSnapValue(targetBottom),
              kind: 'spacing',
              label: `${gapVal}`,
              spacingSegments: [
                {
                  x1: roundSnapValue(lineX),
                  y1: roundSnapValue(targetBottom),
                  x2: roundSnapValue(lineX),
                  y2: roundSnapValue(b1Top),
                  value: gapVal,
                  orientation: 'vertical',
                },
                {
                  x1: roundSnapValue(lineX),
                  y1: roundSnapValue(b1Bottom),
                  x2: roundSnapValue(lineX),
                  y2: roundSnapValue(b2Top),
                  value: gapVal,
                  orientation: 'vertical',
                },
              ],
            },
          );
        }
      }
    }
  }
}
