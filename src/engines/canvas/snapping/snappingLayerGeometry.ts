import type { Point2D } from '../../../core/document/vector';
import type { Bounds } from '../geometry';
import {
  DIAGONAL_EXTENSION_LIMIT,
  GUIDE_OVERHANG_PX,
  PARALLEL_CROSS_EPS,
  PRIORITY_ALIGNMENT,
  PRIORITY_GEOMETRY,
  roundSnapValue,
  type ConsiderAxisFn,
  type ConsiderCoupledFn,
  type NodeWorldGeometry,
  type SnapCoupledLock,
  type SubjectGeometry,
} from './snappingTypes';

export interface DiagonalLockContinuationParams {
  allowCoupled: boolean;
  prevCoupledLock: SnapCoupledLock | null;
  rawDx: number;
  rawDy: number;
  releaseTol: number;
  unitsPerPx: number;
  considerCoupled: ConsiderCoupledFn;
}

/**
 * Preserves active diagonal slide lock smoothly when sliding along the locked slanted edge.
 */
export function evaluateDiagonalLockContinuation({
  allowCoupled,
  prevCoupledLock,
  rawDx,
  rawDy,
  releaseTol,
  unitsPerPx,
  considerCoupled,
}: DiagonalLockContinuationParams): void {
  if (
    !allowCoupled ||
    !prevCoupledLock ||
    prevCoupledLock.mode !== 'line' ||
    !prevCoupledLock.linePoint ||
    !prevCoupledLock.dir ||
    !prevCoupledLock.normal ||
    !prevCoupledLock.subjectStartPoint
  ) {
    return;
  }

  const px = prevCoupledLock.subjectStartPoint.x + rawDx;
  const py = prevCoupledLock.subjectStartPoint.y + rawDy;
  const signedPerp =
    (px - prevCoupledLock.linePoint.x) * prevCoupledLock.normal.x +
    (py - prevCoupledLock.linePoint.y) * prevCoupledLock.normal.y;
  if (Math.abs(signedPerp) > releaseTol + 1e-6) return;

  const snappedDx = rawDx - signedPerp * prevCoupledLock.normal.x;
  const snappedDy = rawDy - signedPerp * prevCoupledLock.normal.y;
  const projPt: Point2D = {
    x: px - signedPerp * prevCoupledLock.normal.x,
    y: py - signedPerp * prevCoupledLock.normal.y,
  };
  const segA = prevCoupledLock.segmentA ?? prevCoupledLock.linePoint;
  const segB = prevCoupledLock.segmentB ?? projPt;
  const tA = (segA.x - prevCoupledLock.linePoint.x) * prevCoupledLock.dir.x + (segA.y - prevCoupledLock.linePoint.y) * prevCoupledLock.dir.y;
  const tB = (segB.x - prevCoupledLock.linePoint.x) * prevCoupledLock.dir.x + (segB.y - prevCoupledLock.linePoint.y) * prevCoupledLock.dir.y;
  const tP = (projPt.x - prevCoupledLock.linePoint.x) * prevCoupledLock.dir.x + (projPt.y - prevCoupledLock.linePoint.y) * prevCoupledLock.dir.y;
  const minT = Math.min(tA, tB, tP) - GUIDE_OVERHANG_PX * unitsPerPx;
  const maxT = Math.max(tA, tB, tP) + GUIDE_OVERHANG_PX * unitsPerPx;
  const gx1 = prevCoupledLock.linePoint.x + prevCoupledLock.dir.x * minT;
  const gy1 = prevCoupledLock.linePoint.y + prevCoupledLock.dir.y * minT;
  const gx2 = prevCoupledLock.linePoint.x + prevCoupledLock.dir.x * maxT;
  const gy2 = prevCoupledLock.linePoint.y + prevCoupledLock.dir.y * maxT;
  const position = roundSnapValue(
    prevCoupledLock.linePoint.x * prevCoupledLock.normal.x +
    prevCoupledLock.linePoint.y * prevCoupledLock.normal.y,
  );
  considerCoupled(
    prevCoupledLock.id,
    prevCoupledLock.kind,
    prevCoupledLock.priority,
    'line',
    snappedDx,
    snappedDy,
    [
      {
        axis: 'diagonal',
        position,
        x1: roundSnapValue(gx1),
        y1: roundSnapValue(gy1),
        x2: roundSnapValue(gx2),
        y2: roundSnapValue(gy2),
        kind: prevCoupledLock.kind,
        marker: { x: roundSnapValue(projPt.x), y: roundSnapValue(projPt.y), kind: 'edge-point' },
      },
    ],
    {
      linePoint: prevCoupledLock.linePoint,
      dir: prevCoupledLock.dir,
      normal: prevCoupledLock.normal,
      subjectStartPoint: prevCoupledLock.subjectStartPoint,
      segmentA: segA,
      segmentB: segB,
    },
  );
}

export interface GeometryAndDiagonalSnapParams {
  subject: SubjectGeometry;
  movedVertices: readonly Point2D[];
  localGeoms: readonly NodeWorldGeometry[];
  startBounds: Bounds;
  rawBounds: Bounds;
  rawRight: number;
  rawBottom: number;
  rawCenterX: number;
  rawCenterY: number;
  rawDx: number;
  rawDy: number;
  releaseTol: number;
  overhang: number;
  allowCoupled: boolean;
  considerAxis: ConsiderAxisFn;
  considerCoupled: ConsiderCoupledFn;
}

/**
 * LAYER 2: GEOMETRY SNAPPING (Vertex-to-Vertex, Vertex-to-Edge, Edge-to-Edge)
 * & LAYER 4B: DIAGONAL EDGE / LINE ALIGNMENT
 */
export function evaluateGeometryAndDiagonalSnap({
  subject,
  movedVertices,
  localGeoms,
  startBounds,
  rawBounds,
  rawRight,
  rawBottom,
  rawCenterX,
  rawCenterY,
  rawDx,
  rawDy,
  releaseTol,
  overhang,
  allowCoupled,
  considerAxis,
  considerCoupled,
}: GeometryAndDiagonalSnapParams): void {
  for (let c = 0; c < localGeoms.length; c += 1) {
    const target = localGeoms[c];
    const tb = target.worldBounds;
    const targetMinX = tb.x;
    const targetMaxX = tb.x + tb.width;
    const targetMinY = tb.y;
    const targetMaxY = tb.y + tb.height;

    const withinLocalGeomRange =
      rawBounds.x <= targetMaxX + releaseTol + 4 &&
      rawRight >= targetMinX - releaseTol - 4 &&
      rawBounds.y <= targetMaxY + releaseTol + 4 &&
      rawBottom >= targetMinY - releaseTol - 4;

    if (withinLocalGeomRange) {
      // 2A. Vertex-to-Vertex (2D coupled exact corner/anchor joining)
      if (allowCoupled) {
        for (let svIdx = 0; svIdx < movedVertices.length; svIdx += 1) {
          const sv = movedVertices[svIdx];
          for (let tvIdx = 0; tvIdx < target.vertices.length; tvIdx += 1) {
            const tv = target.vertices[tvIdx];
            const ddx = tv.x - sv.x;
            const ddy = tv.y - sv.y;
            if (Math.abs(ddx) > releaseTol + 1e-6 || Math.abs(ddy) > releaseTol + 1e-6) continue;
            const dist = Math.hypot(ddx, ddy);
            if (dist > releaseTol + 1e-6) continue;

            const spanMinY = Math.min(rawBounds.y + ddy, targetMinY) - overhang;
            const spanMaxY = Math.max(rawBottom + ddy, targetMaxY) + overhang;
            const spanMinX = Math.min(rawBounds.x + ddx, targetMinX) - overhang;
            const spanMaxX = Math.max(rawRight + ddx, targetMaxX) + overhang;

            considerCoupled(
              `geom:v2v:${target.id}:${svIdx}:${tvIdx}`,
              'geometry',
              PRIORITY_GEOMETRY,
              'point',
              rawDx + ddx,
              rawDy + ddy,
              [
                {
                  axis: 'x',
                  position: roundSnapValue(tv.x),
                  x1: roundSnapValue(tv.x),
                  y1: roundSnapValue(spanMinY),
                  x2: roundSnapValue(tv.x),
                  y2: roundSnapValue(spanMaxY),
                  kind: 'geometry',
                  marker: { x: roundSnapValue(tv.x), y: roundSnapValue(tv.y), kind: 'vertex' },
                },
                {
                  axis: 'y',
                  position: roundSnapValue(tv.y),
                  x1: roundSnapValue(spanMinX),
                  y1: roundSnapValue(tv.y),
                  x2: roundSnapValue(spanMaxX),
                  y2: roundSnapValue(tv.y),
                  kind: 'geometry',
                },
              ],
              {},
            );
          }
        }
      }

      // 2B. Vertex-to-Edge (exact perpendicular projection onto target segment)
      for (let eIdx = 0; eIdx < target.edges.length; eIdx += 1) {
        const edge = target.edges[eIdx];
        if (
          rawBounds.x > edge.maxX + releaseTol + 2 ||
          rawRight < edge.minX - releaseTol - 2 ||
          rawBounds.y > edge.maxY + releaseTol + 2 ||
          rawBottom < edge.minY - releaseTol - 2
        ) {
          continue;
        }

        for (let svIdx = 0; svIdx < movedVertices.length; svIdx += 1) {
          const sv = movedVertices[svIdx];
          const relX = sv.x - edge.a.x;
          const relY = sv.y - edge.a.y;
          const tAlong = relX * edge.dirX + relY * edge.dirY;
          if (tAlong < -0.5 || tAlong > edge.length + 0.5) continue;

          const clampedT = Math.max(0, Math.min(edge.length, tAlong));
          const projX = edge.a.x + edge.dirX * clampedT;
          const projY = edge.a.y + edge.dirY * clampedT;
          const ddx = projX - sv.x;
          const ddy = projY - sv.y;
          const dist = Math.hypot(ddx, ddy);
          if (dist > releaseTol + 1e-6) continue;

          if (edge.isVertical) {
            const xPos = edge.a.x;
            considerAxis(
              `geom:v2e:x:${target.id}:${svIdx}:${eIdx}`,
              'x',
              'geometry',
              PRIORITY_GEOMETRY,
              rawDx + (xPos - sv.x),
              xPos,
              {
                axis: 'x',
                position: roundSnapValue(xPos),
                x1: roundSnapValue(xPos),
                y1: roundSnapValue(Math.min(edge.minY, sv.y) - overhang),
                x2: roundSnapValue(xPos),
                y2: roundSnapValue(Math.max(edge.maxY, sv.y) + overhang),
                kind: 'geometry',
                marker: { x: roundSnapValue(xPos), y: roundSnapValue(projY), kind: 'edge-point' },
              },
            );
          } else if (edge.isHorizontal) {
            const yPos = edge.a.y;
            considerAxis(
              `geom:v2e:y:${target.id}:${svIdx}:${eIdx}`,
              'y',
              'geometry',
              PRIORITY_GEOMETRY,
              rawDy + (yPos - sv.y),
              yPos,
              {
                axis: 'y',
                position: roundSnapValue(yPos),
                x1: roundSnapValue(Math.min(edge.minX, sv.x) - overhang),
                y1: roundSnapValue(yPos),
                x2: roundSnapValue(Math.max(edge.maxX, sv.x) + overhang),
                y2: roundSnapValue(yPos),
                kind: 'geometry',
                marker: { x: roundSnapValue(projX), y: roundSnapValue(yPos), kind: 'edge-point' },
              },
            );
          } else if (allowCoupled) {
            const gx1 = edge.a.x - edge.dirX * overhang;
            const gy1 = edge.a.y - edge.dirY * overhang;
            const gx2 = edge.b.x + edge.dirX * overhang;
            const gy2 = edge.b.y + edge.dirY * overhang;
            const linePos = edge.a.x * edge.normalX + edge.a.y * edge.normalY;
            considerCoupled(
              `geom:v2e:diag:${target.id}:${svIdx}:${eIdx}`,
              'geometry',
              PRIORITY_GEOMETRY,
              'line',
              rawDx + ddx,
              rawDy + ddy,
              [
                {
                  axis: 'diagonal',
                  position: roundSnapValue(linePos),
                  x1: roundSnapValue(gx1),
                  y1: roundSnapValue(gy1),
                  x2: roundSnapValue(gx2),
                  y2: roundSnapValue(gy2),
                  kind: 'geometry',
                  marker: { x: roundSnapValue(projX), y: roundSnapValue(projY), kind: 'edge-point' },
                },
              ],
              {
                linePoint: edge.a,
                dir: { x: edge.dirX, y: edge.dirY },
                normal: { x: edge.normalX, y: edge.normalY },
                subjectStartPoint: subject.vertices[svIdx],
                segmentA: edge.a,
                segmentB: edge.b,
              },
            );
          }
        }
      }

      // 2C. Edge-to-Edge (parallel touching or collinear edges)
      for (let seIdx = 0; seIdx < subject.edges.length; seIdx += 1) {
        const se = subject.edges[seIdx];
        const seAx = se.a.x + rawDx;
        const seAy = se.a.y + rawDy;
        const seBx = se.b.x + rawDx;
        const seBy = se.b.y + rawDy;

        for (let teIdx = 0; teIdx < target.edges.length; teIdx += 1) {
          const te = target.edges[teIdx];
          const cross = Math.abs(se.dirX * te.dirY - se.dirY * te.dirX);
          if (cross > PARALLEL_CROSS_EPS) continue;

          const signedPerp = (seAx - te.a.x) * te.normalX + (seAy - te.a.y) * te.normalY;
          if (Math.abs(signedPerp) > releaseTol + 1e-6) continue;

          // Verify longitudinal overlap or close proximity along edge direction so touching edges get priority 1.
          const t0 = (seAx - te.a.x) * te.dirX + (seAy - te.a.y) * te.dirY;
          const t1 = (seBx - te.a.x) * te.dirX + (seBy - te.a.y) * te.dirY;
          const sMinT = Math.min(t0, t1);
          const sMaxT = Math.max(t0, t1);
          const overlapsLongitudinal = sMaxT >= -releaseTol && sMinT <= te.length + releaseTol;
          if (!overlapsLongitudinal) continue;

          if (te.isVertical) {
            const xPos = te.a.x;
            const ddx = xPos - seAx;
            const minY = Math.min(te.minY, seAy, seBy) - overhang;
            const maxY = Math.max(te.maxY, seAy, seBy) + overhang;
            considerAxis(
              `geom:e2e:x:${target.id}:${seIdx}:${teIdx}`,
              'x',
              'geometry',
              PRIORITY_GEOMETRY,
              rawDx + ddx,
              xPos,
              {
                axis: 'x',
                position: roundSnapValue(xPos),
                x1: roundSnapValue(xPos),
                y1: roundSnapValue(minY),
                x2: roundSnapValue(xPos),
                y2: roundSnapValue(maxY),
                kind: 'geometry',
              },
            );
          } else if (te.isHorizontal) {
            const yPos = te.a.y;
            const ddy = yPos - seAy;
            const minX = Math.min(te.minX, seAx, seBx) - overhang;
            const maxX = Math.max(te.maxX, seAx, seBx) + overhang;
            considerAxis(
              `geom:e2e:y:${target.id}:${seIdx}:${teIdx}`,
              'y',
              'geometry',
              PRIORITY_GEOMETRY,
              rawDy + ddy,
              yPos,
              {
                axis: 'y',
                position: roundSnapValue(yPos),
                x1: roundSnapValue(minX),
                y1: roundSnapValue(yPos),
                x2: roundSnapValue(maxX),
                y2: roundSnapValue(yPos),
                kind: 'geometry',
              },
            );
          } else if (allowCoupled) {
            const ddx = -signedPerp * te.normalX;
            const ddy = -signedPerp * te.normalY;
            const minT = Math.min(0, sMinT) - overhang;
            const maxT = Math.max(te.length, sMaxT) + overhang;
            const gx1 = te.a.x + te.dirX * minT;
            const gy1 = te.a.y + te.dirY * minT;
            const gx2 = te.a.x + te.dirX * maxT;
            const gy2 = te.a.y + te.dirY * maxT;
            const linePos = te.a.x * te.normalX + te.a.y * te.normalY;
            considerCoupled(
              `geom:e2e:diag:${target.id}:${seIdx}:${teIdx}`,
              'diagonal',
              PRIORITY_GEOMETRY,
              'line',
              rawDx + ddx,
              rawDy + ddy,
              [
                {
                  axis: 'diagonal',
                  position: roundSnapValue(linePos),
                  x1: roundSnapValue(gx1),
                  y1: roundSnapValue(gy1),
                  x2: roundSnapValue(gx2),
                  y2: roundSnapValue(gy2),
                  kind: 'diagonal',
                },
              ],
              {
                linePoint: te.a,
                dir: { x: te.dirX, y: te.dirY },
                normal: { x: te.normalX, y: te.normalY },
                subjectStartPoint: se.a,
                segmentA: te.a,
                segmentB: te.b,
              },
            );
          }
        }
      }
    }

    // 4B. Diagonal line alignment along extended slanted edges (beyond segment endpoints)
    if (allowCoupled && target.hasSlantedEdges) {
      for (let eIdx = 0; eIdx < target.edges.length; eIdx += 1) {
        const edge = target.edges[eIdx];
        if (!edge.isSlanted) continue;

        // Test moving subject vertices & center against extended diagonal line.
        const testPoints: { pt: Point2D; startPt: Point2D; tag: string }[] = [
          {
            pt: { x: rawCenterX, y: rawCenterY },
            startPt: { x: startBounds.x + startBounds.width * 0.5, y: startBounds.y + startBounds.height * 0.5 },
            tag: 'center',
          },
        ];
        for (let vIdx = 0; vIdx < Math.min(movedVertices.length, 8); vIdx += 1) {
          testPoints.push({
            pt: movedVertices[vIdx],
            startPt: subject.vertices[vIdx],
            tag: `v${vIdx}`,
          });
        }

        for (let pIdx = 0; pIdx < testPoints.length; pIdx += 1) {
          const { pt, startPt, tag } = testPoints[pIdx];
          const relX = pt.x - edge.a.x;
          const relY = pt.y - edge.a.y;
          const signedPerp = relX * edge.normalX + relY * edge.normalY;
          if (Math.abs(signedPerp) > releaseTol + 1e-6) continue;

          const tAlong = relX * edge.dirX + relY * edge.dirY;
          // Skip on-segment vertices already handled with higher priority in Layer 2B.
          if (tag !== 'center' && tAlong >= -0.5 && tAlong <= edge.length + 0.5) continue;
          if (tAlong < -DIAGONAL_EXTENSION_LIMIT || tAlong > edge.length + DIAGONAL_EXTENSION_LIMIT) continue;

          const ddx = -signedPerp * edge.normalX;
          const ddy = -signedPerp * edge.normalY;
          const projX = pt.x + ddx;
          const projY = pt.y + ddy;
          const minT = Math.min(0, tAlong) - overhang;
          const maxT = Math.max(edge.length, tAlong) + overhang;
          const gx1 = edge.a.x + edge.dirX * minT;
          const gy1 = edge.a.y + edge.dirY * minT;
          const gx2 = edge.a.x + edge.dirX * maxT;
          const gy2 = edge.a.y + edge.dirY * maxT;
          const linePos = edge.a.x * edge.normalX + edge.a.y * edge.normalY;

          considerCoupled(
            `diag:line:${target.id}:${eIdx}:${tag}`,
            'diagonal',
            PRIORITY_ALIGNMENT,
            'line',
            rawDx + ddx,
            rawDy + ddy,
            [
              {
                axis: 'diagonal',
                position: roundSnapValue(linePos),
                x1: roundSnapValue(gx1),
                y1: roundSnapValue(gy1),
                x2: roundSnapValue(gx2),
                y2: roundSnapValue(gy2),
                kind: 'diagonal',
                marker: { x: roundSnapValue(projX), y: roundSnapValue(projY), kind: 'edge-point' },
              },
            ],
            {
              linePoint: edge.a,
              dir: { x: edge.dirX, y: edge.dirY },
              normal: { x: edge.normalX, y: edge.normalY },
              subjectStartPoint: startPt,
              segmentA: edge.a,
              segmentB: edge.b,
            },
          );
        }
      }
    }
  }
}
