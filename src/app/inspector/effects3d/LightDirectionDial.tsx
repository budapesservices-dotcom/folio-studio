import { useRef } from 'preact/hooks';
import {
  SURFACE_3D_LIMITS,
  clampElevation,
  normalizeAzimuth,
  sanitizeSurface3DColor,
} from '../../../engines/effects3d';
import { NumericUnitInput } from '../../workspace/NumericUnitInput';

export interface LightDirectionDialProps {
  azimuth: number;
  elevation: number;
  lightColor: string;
  disabled?: boolean;
  onChange: (azimuth: number, elevation: number, coalesceKey?: string) => void;
  onCommit: () => void;
}

const DIAL_SIZE = 86;
const DIAL_CENTER = DIAL_SIZE / 2;
const DIAL_MAX_RADIUS = 33;
const ELEVATION_SPAN = SURFACE_3D_LIMITS.elevationMax - SURFACE_3D_LIMITS.elevationMin;

function polarFromAngles(azimuth: number, elevation: number): { x: number; y: number } {
  const azRad = (normalizeAzimuth(azimuth) * Math.PI) / 180;
  const clampedEl = clampElevation(elevation);
  const normalizedRadius = (SURFACE_3D_LIMITS.elevationMax - clampedEl) / ELEVATION_SPAN;
  const radius = Math.max(0, Math.min(1, normalizedRadius)) * DIAL_MAX_RADIUS;
  return {
    x: DIAL_CENTER + Math.cos(azRad) * radius,
    y: DIAL_CENTER + Math.sin(azRad) * radius,
  };
}

function anglesFromPointer(
  clientX: number,
  clientY: number,
  rect: DOMRect,
): { azimuth: number; elevation: number } {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const maxR = Math.max(1, (Math.min(rect.width, rect.height) / DIAL_SIZE) * DIAL_MAX_RADIUS);
  const dx = clientX - cx;
  const dy = clientY - cy;
  const distance = Math.hypot(dx, dy);
  const rNorm = Math.max(0, Math.min(1, distance / maxR));
  const azimuth =
    distance < 1.5
      ? 225
      : Math.round(normalizeAzimuth((Math.atan2(dy, dx) * 180) / Math.PI));
  const elevation = Math.round(
    clampElevation(SURFACE_3D_LIMITS.elevationMax - rNorm * ELEVATION_SPAN),
  );
  return { azimuth, elevation };
}

export function LightDirectionDial({
  azimuth,
  elevation,
  lightColor,
  disabled = false,
  onChange,
  onCommit,
}: LightDirectionDialProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingPointerIdRef = useRef<number | null>(null);

  const safeAzimuth = Math.round(normalizeAzimuth(azimuth));
  const safeElevation = Math.round(clampElevation(elevation));
  const safeTint = sanitizeSurface3DColor(lightColor, '#FFFFFF');
  const dot = polarFromAngles(safeAzimuth, safeElevation);

  const fxPercent = Math.round((dot.x / DIAL_SIZE) * 100);
  const fyPercent = Math.round((dot.y / DIAL_SIZE) * 100);

  const applyPointerEvent = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const next = anglesFromPointer(clientX, clientY, rect);
    onChange(next.azimuth, next.elevation, 'surface3d-light-dial');
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    draggingPointerIdRef.current = event.pointerId;
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    applyPointerEvent(event.clientX, event.clientY);
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (draggingPointerIdRef.current !== event.pointerId) return;
    applyPointerEvent(event.clientX, event.clientY);
  };

  const handlePointerEnd = (event: PointerEvent) => {
    if (draggingPointerIdRef.current !== event.pointerId) return;
    draggingPointerIdRef.current = null;
    (event.currentTarget as Element).releasePointerCapture?.(event.pointerId);
    onCommit();
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (disabled) return;
    const step = event.shiftKey ? 15 : 5;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onChange(normalizeAzimuth(safeAzimuth - step), safeElevation, 'surface3d-light-dial');
      onCommit();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onChange(normalizeAzimuth(safeAzimuth + step), safeElevation, 'surface3d-light-dial');
      onCommit();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      onChange(safeAzimuth, clampElevation(safeElevation + step), 'surface3d-light-dial');
      onCommit();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      onChange(safeAzimuth, clampElevation(safeElevation - step), 'surface3d-light-dial');
      onCommit();
    }
  };

  return (
    <div class={`surface3d-dial-row${disabled ? ' is-disabled' : ''}`}>
      <div
        class="surface3d-dial-pad"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="3D Light Direction Dial"
        aria-valuetext={`Azimuth ${safeAzimuth} degrees, Elevation ${safeElevation} degrees`}
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={safeAzimuth}
        data-testid="surface3d-light-dial"
        title="Drag to aim light direction (center = overhead, edge = grazing). Arrow keys nudge by 5°."
        onKeyDown={handleKeyDown}
      >
        <svg
          ref={svgRef}
          class="surface3d-dial-svg"
          viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
          width={DIAL_SIZE}
          height={DIAL_SIZE}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
        >
          <defs>
            <radialGradient
              id="surface3d-dial-sphere"
              cx="50%"
              cy="50%"
              r="58%"
              fx={`${fxPercent}%`}
              fy={`${fyPercent}%`}
            >
              <stop offset="0%" stop-color={safeTint} stop-opacity="0.34" />
              <stop offset="52%" stop-color="rgba(148, 163, 184, 0.12)" />
              <stop offset="100%" stop-color="rgba(2, 6, 23, 0.52)" />
            </radialGradient>
          </defs>

          <circle
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={DIAL_MAX_RADIUS + 4}
            fill="url(#surface3d-dial-sphere)"
            class="surface3d-dial-bg"
          />

          {/* Concentric elevation guides: 60° (inner), 30° (mid), 5° (rim) */}
          <circle
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={Math.round(DIAL_MAX_RADIUS * 0.31)}
            class="surface3d-dial-ring"
          />
          <circle
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={Math.round(DIAL_MAX_RADIUS * 0.68)}
            class="surface3d-dial-ring"
          />

          {/* Crosshair guides */}
          <line
            x1={DIAL_CENTER - DIAL_MAX_RADIUS}
            y1={DIAL_CENTER}
            x2={DIAL_CENTER + DIAL_MAX_RADIUS}
            y2={DIAL_CENTER}
            class="surface3d-dial-axis"
          />
          <line
            x1={DIAL_CENTER}
            y1={DIAL_CENTER - DIAL_MAX_RADIUS}
            x2={DIAL_CENTER}
            y2={DIAL_CENTER + DIAL_MAX_RADIUS}
            class="surface3d-dial-axis"
          />

          {/* Center origin & active light vector */}
          <line
            x1={DIAL_CENTER}
            y1={DIAL_CENTER}
            x2={dot.x}
            y2={dot.y}
            class="surface3d-dial-vector"
          />
          <circle cx={DIAL_CENTER} cy={DIAL_CENTER} r={2} class="surface3d-dial-origin" />

          {/* Glowing light indicator */}
          <circle
            cx={dot.x}
            cy={dot.y}
            r={8}
            fill={safeTint}
            fill-opacity="0.28"
            class="surface3d-dial-dot-halo"
          />
          <circle
            cx={dot.x}
            cy={dot.y}
            r={4.25}
            fill={safeTint}
            class="surface3d-dial-dot"
            data-testid="surface3d-light-dial-dot"
          />
        </svg>
      </div>

      <div class="surface3d-dial-readouts">
        <NumericUnitInput
          label="Az"
          ariaLabel="Light Azimuth"
          value={safeAzimuth}
          unit="deg"
          units={['deg']}
          min={0}
          max={360}
          step={1}
          precision={0}
          disabled={disabled}
          onPreview={(payload) => {
            if (payload.kind === 'numeric') {
              onChange(normalizeAzimuth(payload.value), safeElevation, 'surface3d-azimuth');
            }
          }}
          onChange={(payload) => {
            if (payload.kind === 'numeric') {
              onChange(normalizeAzimuth(payload.value), safeElevation, 'surface3d-azimuth');
            }
          }}
          onCommit={onCommit}
        />
        <NumericUnitInput
          label="El"
          ariaLabel="Light Elevation"
          value={safeElevation}
          unit="deg"
          units={['deg']}
          min={SURFACE_3D_LIMITS.elevationMin}
          max={SURFACE_3D_LIMITS.elevationMax}
          step={1}
          precision={0}
          disabled={disabled}
          onPreview={(payload) => {
            if (payload.kind === 'numeric') {
              onChange(safeAzimuth, clampElevation(payload.value), 'surface3d-elevation');
            }
          }}
          onChange={(payload) => {
            if (payload.kind === 'numeric') {
              onChange(safeAzimuth, clampElevation(payload.value), 'surface3d-elevation');
            }
          }}
          onCommit={onCommit}
        />
      </div>
    </div>
  );
}
