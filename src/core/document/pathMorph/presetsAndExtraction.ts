import type { CornerRadiiConfig, DesignNode } from '../types';
import {
  KAPPA,
  encodeAnchors,
  round2,
  type MorphShapePresetId,
  type PathMorphMatchOptions,
  type PathMorphPoint,
  type PathMorphSnapshot,
  type PathMorphSubpath,
} from './types';
import { checkNodeMorphSupport } from './validation';

/**
 * Generates canonical clockwise cubic Bezier points for an ellipse in local `[0..w, 0..h]`.
 */
function buildCircleMorphPoints(w: number, h: number): PathMorphPoint[] {
  const rx = w / 2;
  const ry = h / 2;
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    {
      x: round2(rx),
      y: 0,
      hi: [round2(rx - kx), 0],
      ho: [round2(rx + kx), 0],
      pt: 'y',
    },
    {
      x: round2(w),
      y: round2(ry),
      hi: [round2(w), round2(ry - ky)],
      ho: [round2(w), round2(ry + ky)],
      pt: 'y',
    },
    {
      x: round2(rx),
      y: round2(h),
      hi: [round2(rx + kx), round2(h)],
      ho: [round2(rx - kx), round2(h)],
      pt: 'y',
    },
    {
      x: 0,
      y: round2(ry),
      hi: [0, round2(ry + ky)],
      ho: [0, round2(ry - ky)],
      pt: 'y',
    },
  ];
}

/**
 * Generates canonical clockwise cubic Bezier points for a sharp or rounded rectangle
 * (supporting both uniform `radius` and per-corner `cornerRadii`) in local `[0..w, 0..h]`.
 */
function buildRectMorphPoints(
  w: number,
  h: number,
  uniformRadius = 0,
  cornerRadii?: CornerRadiiConfig,
): PathMorphPoint[] {
  const maxR = Math.min(w, h) / 2;
  const clampR = (val: number) => Math.max(0, Math.min(maxR, Number.isFinite(val) ? val : 0));
  const tl = clampR(cornerRadii ? cornerRadii.topLeft : uniformRadius);
  const tr = clampR(cornerRadii ? cornerRadii.topRight : uniformRadius);
  const br = clampR(cornerRadii ? cornerRadii.bottomRight : uniformRadius);
  const bl = clampR(cornerRadii ? cornerRadii.bottomLeft : uniformRadius);

  if (tl < 0.5 && tr < 0.5 && br < 0.5 && bl < 0.5) {
    return [
      { x: 0, y: 0, pt: 'c' },
      { x: round2(w), y: 0, pt: 'c' },
      { x: round2(w), y: round2(h), pt: 'c' },
      { x: 0, y: round2(h), pt: 'c' },
    ];
  }

  // Emit symmetric clockwise rounded-rect contour starting at Top-Center (0 deg)
  // with cardinal edge midpoints so Circle <-> Rounded Square has 0-deg phase offset.
  const pts: PathMorphPoint[] = [];
  const ktl = tl * KAPPA;
  const ktr = tr * KAPPA;
  const kbr = br * KAPPA;
  const kbl = bl * KAPPA;
  const pushIfDistinct = (pt: PathMorphPoint) => {
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.05 && !pt.hi && !pt.ho) {
      return;
    }
    pts.push(pt);
  };

  // Top edge midpoint (0 deg)
  if (w - tl - tr > 1) {
    pushIfDistinct({ x: round2((tl + (w - tr)) * 0.5), y: 0, pt: 'c' });
  }
  // Top-right corner
  pushIfDistinct({
    x: round2(w - tr),
    y: 0,
    ...(tr >= 0.5 ? { ho: [round2(w - tr + ktr), 0] as [number, number] } : {}),
    pt: 'c',
  });
  pushIfDistinct({
    x: round2(w),
    y: round2(tr),
    ...(tr >= 0.5 ? { hi: [round2(w), round2(tr - ktr)] as [number, number] } : {}),
    pt: 'c',
  });
  // Right edge midpoint (90 deg)
  if (h - tr - br > 1) {
    pushIfDistinct({ x: round2(w), y: round2((tr + (h - br)) * 0.5), pt: 'c' });
  }
  // Bottom-right corner
  pushIfDistinct({
    x: round2(w),
    y: round2(h - br),
    ...(br >= 0.5 ? { ho: [round2(w), round2(h - br + kbr)] as [number, number] } : {}),
    pt: 'c',
  });
  pushIfDistinct({
    x: round2(w - br),
    y: round2(h),
    ...(br >= 0.5 ? { hi: [round2(w - br + kbr), round2(h)] as [number, number] } : {}),
    pt: 'c',
  });
  // Bottom edge midpoint (180 deg)
  if (w - bl - br > 1) {
    pushIfDistinct({ x: round2((bl + (w - br)) * 0.5), y: round2(h), pt: 'c' });
  }
  // Bottom-left corner
  pushIfDistinct({
    x: round2(bl),
    y: round2(h),
    ...(bl >= 0.5 ? { ho: [round2(bl - kbl), round2(h)] as [number, number] } : {}),
    pt: 'c',
  });
  pushIfDistinct({
    x: 0,
    y: round2(h - bl),
    ...(bl >= 0.5 ? { hi: [0, round2(h - bl + kbl)] as [number, number] } : {}),
    pt: 'c',
  });
  // Left edge midpoint (270 deg)
  if (h - tl - bl > 1) {
    pushIfDistinct({ x: 0, y: round2((tl + (h - bl)) * 0.5), pt: 'c' });
  }
  // Top-left corner
  pushIfDistinct({
    x: 0,
    y: round2(tl),
    ...(tl >= 0.5 ? { ho: [0, round2(tl - ktl)] as [number, number] } : {}),
    pt: 'c',
  });
  pushIfDistinct({
    x: round2(tl),
    y: 0,
    ...(tl >= 0.5 ? { hi: [round2(tl - ktl), 0] as [number, number] } : {}),
    pt: 'c',
  });

  // Deduplicate zero-length coincident corners if a single corner had radius 0 while others were > 0
  return pts.filter((pt, idx) => {
    const prev = pts[(idx - 1 + pts.length) % pts.length];
    return Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.05 || Boolean(pt.hi || pt.ho);
  });
}

function buildPolygonMorphPoints(w: number, h: number, sides: number): PathMorphPoint[] {
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2;
  const ry = h / 2;
  const out: PathMorphPoint[] = [];
  for (let i = 0; i < sides; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI * 2) / sides;
    out.push({
      x: round2(cx + Math.cos(angle) * rx),
      y: round2(cy + Math.sin(angle) * ry),
      pt: 'c',
    });
  }
  return out;
}

function buildTriangleMorphPoints(w: number, h: number): PathMorphPoint[] {
  return [
    { x: round2(w * 0.5), y: 0, pt: 'c' },
    { x: round2(w), y: round2(h), pt: 'c' },
    { x: 0, y: round2(h), pt: 'c' },
  ];
}

function buildArrowMorphPoints(w: number, h: number): PathMorphPoint[] {
  // Clean right-pointing block arrow, clockwise from top-left shaft corner
  return [
    { x: 0, y: round2(h * 0.3), pt: 'c' },
    { x: round2(w * 0.54), y: round2(h * 0.3), pt: 'c' },
    { x: round2(w * 0.54), y: round2(h * 0.08), pt: 'c' },
    { x: round2(w), y: round2(h * 0.5), pt: 'c' },
    { x: round2(w * 0.54), y: round2(h * 0.92), pt: 'c' },
    { x: round2(w * 0.54), y: round2(h * 0.7), pt: 'c' },
    { x: 0, y: round2(h * 0.7), pt: 'c' },
  ];
}

function buildStarMorphPoints(w: number, h: number, spikes = 5, innerRatio = 0.44): PathMorphPoint[] {
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2;
  const ry = h / 2;
  const total = spikes * 2;
  const out: PathMorphPoint[] = [];
  for (let i = 0; i < total; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI * 2) / total;
    const scale = i % 2 === 0 ? 1 : innerRatio;
    out.push({
      x: round2(cx + Math.cos(angle) * rx * scale),
      y: round2(cy + Math.sin(angle) * ry * scale),
      pt: 'c',
    });
  }
  return out;
}

/**
 * Generates a canonical serialized `PathMorphSnapshot` for a built-in shape preset
 * sized to `[0..width, 0..height]`.
 */
export function createMorphPresetSnapshot(
  preset: MorphShapePresetId,
  width: number,
  height: number,
  options?: PathMorphMatchOptions,
): string {
  const w = Math.max(2, Number.isFinite(width) ? width : 100);
  const h = Math.max(2, Number.isFinite(height) ? height : 100);
  let points: PathMorphPoint[];
  let label: string;

  switch (preset) {
    case 'circle':
      points = buildCircleMorphPoints(w, h);
      label = 'Circle';
      break;
    case 'rounded-rect':
      points = buildRectMorphPoints(w, h, Math.min(w, h) * 0.24);
      label = 'Rounded Square';
      break;
    case 'square':
      points = buildRectMorphPoints(w, h, 0);
      label = 'Square';
      break;
    case 'triangle':
      points = buildTriangleMorphPoints(w, h);
      label = 'Triangle';
      break;
    case 'arrow':
      points = buildArrowMorphPoints(w, h);
      label = 'Arrow';
      break;
    case 'pentagon':
      points = buildPolygonMorphPoints(w, h, 5);
      label = 'Pentagon';
      break;
    case 'hexagon':
      points = buildPolygonMorphPoints(w, h, 6);
      label = 'Hexagon';
      break;
    case 'star':
      points = buildStarMorphPoints(w, h, 5, 0.44);
      label = 'Star';
      break;
  }

  const snapshot: PathMorphSnapshot = {
    v: 1,
    closed: true,
    points,
    label,
    w: round2(w),
    h: round2(h),
    ...(options && (options.matchMode || options.startOffset || options.reverse)
      ? { morph: options }
      : {}),
  };
  return JSON.stringify(snapshot);
}

/**
 * Extracts a canonical serialized `PathMorphSnapshot` from ANY supported FOLIO shape node
 * (`EllipseNode`, `RectNode`, `FrameNode`, or closed `PathNode`) without mutating the node.
 * Returns `null` if the node does not support Shape Morph.
 */
export function extractMorphSnapshotFromNode(node: DesignNode): string | null {
  const support = checkNodeMorphSupport(node);
  if (!support.supported) return null;

  const w = Math.max(1, node.width);
  const h = Math.max(1, node.height);

  if (node.type === 'ellipse') {
    const snapshot: PathMorphSnapshot = {
      v: 1,
      closed: true,
      points: buildCircleMorphPoints(w, h),
      label: 'Circle',
      w: round2(w),
      h: round2(h),
    };
    return JSON.stringify(snapshot);
  }

  if (node.type === 'rect' || node.type === 'frame') {
    const r = node.style.radius ?? 0;
    const hasRounding =
      r >= 0.5 ||
      Boolean(
        node.style.cornerRadii &&
          (node.style.cornerRadii.topLeft >= 0.5 ||
            node.style.cornerRadii.topRight >= 0.5 ||
            node.style.cornerRadii.bottomRight >= 0.5 ||
            node.style.cornerRadii.bottomLeft >= 0.5),
      );
    const snapshot: PathMorphSnapshot = {
      v: 1,
      closed: true,
      points: buildRectMorphPoints(w, h, r, node.style.cornerRadii),
      label: hasRounding ? 'Rounded Rect' : 'Rectangle',
      w: round2(w),
      h: round2(h),
    };
    return JSON.stringify(snapshot);
  }

  if (node.type === 'path') {
    const encodedSubpaths: PathMorphSubpath[] | undefined =
      node.subpaths && node.subpaths.length > 0
        ? node.subpaths.map((sp) => ({
            closed: Boolean(sp.closed),
            points: encodeAnchors(sp.points),
          }))
        : undefined;
    const snapshot: PathMorphSnapshot = {
      v: 1,
      closed: Boolean(node.closed),
      points: encodeAnchors(node.points),
      ...(encodedSubpaths ? { subpaths: encodedSubpaths } : {}),
      label: encodedSubpaths
        ? 'Compound Path'
        : node.points.length === 3
          ? 'Triangle'
          : 'Path',
      w: round2(w),
      h: round2(h),
    };
    return JSON.stringify(snapshot);
  }

  return null;
}
