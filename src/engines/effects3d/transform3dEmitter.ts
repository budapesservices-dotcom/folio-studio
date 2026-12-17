import {
  SURFACE_3D_LIMITS,
  clampNumber,
  clampSurface3DInteractive,
  isSurface3DActive,
  isSurface3DInteractiveActive,
  round3d,
  type NodeSurface3D,
  type Surface3DSpecularOverlayRule,
} from './types';

/**
 * Returns true when static 3D Tilt / Perspective is enabled with a non-zero rotation.
 */
export function isSurface3DTiltActive(surface3d: NodeSurface3D | undefined): boolean {
  if (!isSurface3DActive(surface3d)) return false;
  const tilt = surface3d?.tilt;
  if (!tilt || !tilt.enabled) return false;
  const rx = clampNumber(tilt.rotateX, SURFACE_3D_LIMITS.rotateMin, SURFACE_3D_LIMITS.rotateMax, 0);
  const ry = clampNumber(tilt.rotateY, SURFACE_3D_LIMITS.rotateMin, SURFACE_3D_LIMITS.rotateMax, 0);
  return Math.abs(rx) > 0.01 || Math.abs(ry) > 0.01;
}

/**
 * Generates a composable 3D CSS transform fragment combining static 3D tilt
 * (`perspective(Npx) rotateX(Adeg) rotateY(Bdeg)`) and/or interactive pointer-follow
 * CSS custom properties (`var(--f3d-rx, 0deg)`, `var(--f3d-ry, 0deg)`, `var(--f3d-sc, 1)`).
 * Returns `null` when neither static tilt nor interactive 3D tilt is active.
 */
export function emitSurface3DTransformFragment(
  surface3d: NodeSurface3D | undefined,
): string | null {
  const hasStaticTilt = isSurface3DTiltActive(surface3d);
  const hasInteractive = isSurface3DInteractiveActive(surface3d);
  if (!hasStaticTilt && !hasInteractive) return null;

  const interactiveCfg = hasInteractive ? clampSurface3DInteractive(surface3d!.interactive) : null;
  const rawPerspective = hasStaticTilt
    ? surface3d!.tilt!.perspective
    : interactiveCfg!.perspective;
  const perspective = Math.round(
    clampNumber(
      rawPerspective,
      SURFACE_3D_LIMITS.perspectiveMin,
      SURFACE_3D_LIMITS.perspectiveMax,
      900,
    ),
  );

  const rotateX = hasStaticTilt
    ? round3d(clampNumber(surface3d!.tilt!.rotateX, SURFACE_3D_LIMITS.rotateMin, SURFACE_3D_LIMITS.rotateMax, 0))
    : 0;
  const rotateY = hasStaticTilt
    ? round3d(clampNumber(surface3d!.tilt!.rotateY, SURFACE_3D_LIMITS.rotateMin, SURFACE_3D_LIMITS.rotateMax, 0))
    : 0;

  const parts: string[] = [`perspective(${perspective}px)`];
  if (hasInteractive) {
    parts.push(
      Math.abs(rotateX) > 0.01
        ? `rotateX(calc(${rotateX}deg + var(--f3d-rx, 0deg)))`
        : 'rotateX(var(--f3d-rx, 0deg))',
    );
    parts.push(
      Math.abs(rotateY) > 0.01
        ? `rotateY(calc(${rotateY}deg + var(--f3d-ry, 0deg)))`
        : 'rotateY(var(--f3d-ry, 0deg))',
    );
    parts.push('scale(var(--f3d-sc, 1))');
  } else {
    if (Math.abs(rotateX) > 0.01) parts.push(`rotateX(${rotateX}deg)`);
    if (Math.abs(rotateY) > 0.01) parts.push(`rotateY(${rotateY}deg)`);
  }
  return parts.join(' ');
}

/**
 * Composes a 3D tilt transform fragment with an existing 2D CSS `transform` value
 * without ever overwriting existing `translate(...)`, `rotate(...)`, or `scale(...)` transforms.
 * `perspective(...)` is placed first so perspective projection applies cleanly to the element.
 */
export function composeTransformWith3D(
  existingTransform: string | undefined,
  tiltFragment: string | null | undefined,
): string | null {
  const cleanedExisting = existingTransform?.trim() ?? '';
  const hasExisting = cleanedExisting.length > 0 && cleanedExisting.toLowerCase() !== 'none';
  const cleanedTilt = tiltFragment?.trim() ?? '';
  const hasTilt = cleanedTilt.length > 0;

  if (!hasTilt) {
    return hasExisting ? cleanedExisting : null;
  }
  if (!hasExisting) {
    return cleanedTilt;
  }
  return `${cleanedTilt} ${cleanedExisting}`;
}

/**
 * Merges active 3D tilt / interactive 3D pointer-follow transform into a CSS declarations array in place,
 * preserving any existing `transform:` and `transition:` declarations and emitting `transform-origin: center;`
 * only when active (zero output diff when disabled).
 */
export function mergeSurface3DTransformIntoDeclarations(
  declarations: string[],
  surface3d: NodeSurface3D | undefined,
): boolean {
  const tiltFragment = emitSurface3DTransformFragment(surface3d);
  if (!tiltFragment) return false;

  const existingIdx = declarations.findIndex((decl) => /^transform\s*:/i.test(decl.trim()));
  if (existingIdx >= 0) {
    const existingVal = declarations[existingIdx]
      .replace(/^transform\s*:/i, '')
      .replace(/;\s*$/, '')
      .trim();
    const merged = composeTransformWith3D(existingVal, tiltFragment);
    if (merged) {
      declarations[existingIdx] = `transform: ${merged};`;
    }
  } else {
    declarations.push(`transform: ${tiltFragment};`);
  }

  const hasOrigin = declarations.some((decl) => /^transform-origin\s*:/i.test(decl.trim()));
  if (!hasOrigin) {
    declarations.push('transform-origin: center;');
  }

  if (isSurface3DInteractiveActive(surface3d)) {
    const interactiveCfg = clampSurface3DInteractive(surface3d.interactive);
    const transformTransition = `transform ${interactiveCfg.speedMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
    const existingTransIdx = declarations.findIndex((decl) => /^transition\s*:/i.test(decl.trim()));
    if (existingTransIdx >= 0) {
      const existingVal = declarations[existingTransIdx]
        .replace(/^transition\s*:/i, '')
        .replace(/;\s*$/, '')
        .trim();
      if (existingVal && existingVal.toLowerCase() !== 'none' && !/\btransform\b/i.test(existingVal)) {
        declarations[existingTransIdx] = `transition: ${existingVal}, ${transformTransition};`;
      } else if (!existingVal || existingVal.toLowerCase() === 'none') {
        declarations[existingTransIdx] = `transition: ${transformTransition};`;
      }
    } else {
      declarations.push(`transition: ${transformTransition};`);
    }
    const hasWillChange = declarations.some((decl) => /^will-change\s*:/i.test(decl.trim()));
    if (!hasWillChange) {
      declarations.push('will-change: transform;');
    }
  }
  return true;
}

/**
 * Builds a responsive active-tracking transition rule (`[data-folio-tilt3d-active="true"]`)
 * so cursor movement feels crisp while pointer-leave smoothly eases back over `speedMs`.
 */
export function buildSurface3DInteractiveActiveRule(
  selector: string,
  surface3d: NodeSurface3D | undefined,
): Surface3DSpecularOverlayRule | null {
  if (!isSurface3DInteractiveActive(surface3d)) return null;
  return {
    selector: `${selector}[data-folio-tilt3d-active="true"]`,
    declarations: ['transition: transform 65ms ease-out;'],
  };
}

/**
 * Computes Canvas SVG `<g>` native `transform="matrix(...)"` for 3D tilt centered on `(cx, cy)`.
 * Uses the exact W3C `Rx(rotateX) * Ry(rotateY)` 3D rotation projection into SVG 2D space
 * (with subtle perspective foreshortening modulation) so Chromium/WebKit/Gecko render crisp
 * isometric 3D tilt without Blink's SVG `perspective()` `m34` affine-truncation distortion,
 * while keeping AST `(x, y)` coordinates and pointer hit geometry untouched.
 */
export function computeCanvasTiltTransformProps(
  surface3d: NodeSurface3D | undefined,
  cx: number,
  cy: number,
): {
  readonly svgTransform: string;
  readonly cssTransform: string;
  readonly transformOrigin: string;
} | null {
  if (!isSurface3DTiltActive(surface3d) || !surface3d?.tilt) return null;
  const tiltFragment = emitSurface3DTransformFragment(surface3d);
  if (!tiltFragment) return null;

  const tilt = surface3d.tilt;
  const perspective = clampNumber(
    tilt.perspective,
    SURFACE_3D_LIMITS.perspectiveMin,
    SURFACE_3D_LIMITS.perspectiveMax,
    900,
  );
  const rotateX = clampNumber(tilt.rotateX, SURFACE_3D_LIMITS.rotateMin, SURFACE_3D_LIMITS.rotateMax, 0);
  const rotateY = clampNumber(tilt.rotateY, SURFACE_3D_LIMITS.rotateMin, SURFACE_3D_LIMITS.rotateMax, 0);

  // Perspective distance subtly modulates apparent foreshortening pitch on SVG Canvas
  // (tighter perspective = slightly stronger depth compression; telephoto = flatter).
  const perspBoost = clampNumber(1 + (900 - perspective) / 3600, 0.82, 1.2, 1);
  const rxRad = ((rotateX * perspBoost) * Math.PI) / 180;
  const ryRad = ((rotateY * perspBoost) * Math.PI) / 180;

  const cosX = Math.cos(rxRad);
  const sinX = Math.sin(rxRad);
  const cosY = Math.cos(ryRad);
  const sinY = Math.sin(ryRad);

  // W3C CSS Transforms Level 2: M = Rx(rx) * Ry(ry) projected onto XY plane:
  // x' = cosY * x
  // y' = (sinX * sinY) * x + cosX * y
  const a = round3d(cosY);
  const b = round3d(sinX * sinY);
  const c = 0;
  const d = round3d(cosX);
  const e = round3d(cx - (a * cx + c * cy));
  const f = round3d(cy - (b * cx + d * cy));

  return {
    svgTransform: `matrix(${a} ${b} ${c} ${d} ${e} ${f})`,
    cssTransform: tiltFragment,
    transformOrigin: `${round3d(cx)}px ${round3d(cy)}px`,
  };
}
