import type { PhysicsColliderTerrainMode, PhysicsColliderTerrainPoint } from './types/nodes';
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
function getTangent(points: readonly PhysicsColliderTerrainPoint[], index: number): number {
  if (index <= 0) return (points[1].y - points[0].y) / Math.max(Number.EPSILON, points[1].x - points[0].x);
  if (index >= points.length - 1) {
    const a = points[points.length - 2], b = points[points.length - 1];
    return (b.y - a.y) / Math.max(Number.EPSILON, b.x - a.x);
  }
  const a = points[index - 1], b = points[index + 1];
  return (b.y - a.y) / Math.max(Number.EPSILON, b.x - a.x);
}
/** Samples the cubic curve used to render smooth custom terrain in HTML/React. */
export function samplePhysicsTerrainProfile(points: readonly PhysicsColliderTerrainPoint[], mode: PhysicsColliderTerrainMode = 'linear', subdivisions = 8): PhysicsColliderTerrainPoint[] {
  if (points.length < 2 || mode !== 'smooth') return points.map((point) => ({ ...point }));
  const steps = Math.round(clamp(Number.isFinite(subdivisions) ? subdivisions : 8, 2, 24));
  const output: PhysicsColliderTerrainPoint[] = [{ ...points[0] }];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i], b = points[i + 1], span = Math.max(Number.EPSILON, b.x - a.x);
    const m0 = getTangent(points, i), m1 = getTangent(points, i + 1);
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps, t2 = t * t, t3 = t2 * t;
      const y = (2*t3-3*t2+1)*a.y + (t3-2*t2+t)*span*m0 + (-2*t3+3*t2)*b.y + (t3-t2)*span*m1;
      output.push({ x: a.x + span*t, y: clamp(y, 0, 1) });
    }
  }
  return output;
}
