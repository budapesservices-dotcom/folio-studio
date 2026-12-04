import { memo } from 'preact/compat';
import type {
  NodeSurface3D,
  Surface3DInteractive,
} from '../../../core/document/types';
import {
  DEFAULT_SURFACE_3D_INTERACTIVE,
  SURFACE_3D_LIMITS,
  clampSurface3DInteractive,
} from '../../../engines/effects3d';

export interface Interactive3DControlsProps {
  surface3d: NodeSurface3D;
  supportsGlare?: boolean;
  onUpdateInteractive: (
    patch: Partial<Surface3DInteractive>,
    coalesceKey?: string,
    commitNow?: boolean,
  ) => void;
  onCommitEdit: () => void;
}

function Interactive3DControlsInner({
  surface3d,
  supportsGlare = true,
  onUpdateInteractive,
  onCommitEdit,
}: Interactive3DControlsProps) {
  const interactive = clampSurface3DInteractive(
    surface3d.interactive ?? DEFAULT_SURFACE_3D_INTERACTIVE,
  );
  const hasStaticTilt = Boolean(surface3d.tilt?.enabled);

  const handleToggleInteractive = () => {
    if (interactive.enabled) {
      onUpdateInteractive({ enabled: false }, 'surface3d-interactive-toggle', true);
      return;
    }
    const nextPerspective =
      surface3d.tilt?.perspective ?? interactive.perspective ?? DEFAULT_SURFACE_3D_INTERACTIVE.perspective;
    onUpdateInteractive(
      {
        enabled: true,
        perspective: nextPerspective,
      },
      'surface3d-interactive-toggle',
      true,
    );
  };

  return (
    <div class="surface3d-group surface3d-subblock" data-testid="surface3d-interactive-block">
      <div class="surface3d-group-head">
        <span class="surface3d-group-label">Interactive Hover Tilt</span>
        <div class="surface3d-inline-actions">
          <button
            type="button"
            role="switch"
            aria-checked={interactive.enabled}
            aria-label="Toggle Interactive 3D Hover Tilt"
            data-testid="surface3d-interactive-toggle"
            class={`surface3d-switch surface3d-switch--sm${interactive.enabled ? ' is-on' : ''}`}
            onClick={handleToggleInteractive}
          >
            <span class="surface3d-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </div>

      {interactive.enabled && (
        <div class="surface3d-slider-list">
          {!hasStaticTilt && (
            <label class="surface3d-slider-row">
              <span class="surface3d-slider-label">Persp.</span>
              <input
                type="range"
                class="surface3d-range"
                aria-label="Interactive 3D Perspective"
                data-testid="surface3d-interactive-perspective"
                min={SURFACE_3D_LIMITS.perspectiveMin}
                max={SURFACE_3D_LIMITS.perspectiveMax}
                step={25}
                value={Math.round(interactive.perspective)}
                onInput={(event) =>
                  onUpdateInteractive(
                    { perspective: Number(event.currentTarget.value) },
                    'surface3d-interactive-perspective',
                  )
                }
                onPointerUp={onCommitEdit}
                onKeyUp={onCommitEdit}
              />
              <span class="surface3d-slider-value">{Math.round(interactive.perspective)}</span>
            </label>
          )}

          <label class="surface3d-slider-row">
            <span class="surface3d-slider-label">Max Tilt</span>
            <input
              type="range"
              class="surface3d-range"
              aria-label="Interactive Max Tilt"
              data-testid="surface3d-interactive-max-tilt"
              min={SURFACE_3D_LIMITS.interactiveMaxTiltMin}
              max={SURFACE_3D_LIMITS.interactiveMaxTiltMax}
              step={1}
              value={Math.round(interactive.maxTilt)}
              onInput={(event) =>
                onUpdateInteractive(
                  { maxTilt: Number(event.currentTarget.value) },
                  'surface3d-interactive-max-tilt',
                )
              }
              onPointerUp={onCommitEdit}
              onKeyUp={onCommitEdit}
            />
            <span class="surface3d-slider-value">{Math.round(interactive.maxTilt)}°</span>
          </label>

          <label class="surface3d-slider-row">
            <span class="surface3d-slider-label">Scale</span>
            <input
              type="range"
              class="surface3d-range"
              aria-label="Interactive Hover Scale"
              data-testid="surface3d-interactive-scale"
              min={SURFACE_3D_LIMITS.interactiveScaleMin}
              max={SURFACE_3D_LIMITS.interactiveScaleMax}
              step={0.01}
              value={Number(interactive.scaleOnHover.toFixed(2))}
              onInput={(event) =>
                onUpdateInteractive(
                  { scaleOnHover: Number(event.currentTarget.value) },
                  'surface3d-interactive-scale',
                )
              }
              onPointerUp={onCommitEdit}
              onKeyUp={onCommitEdit}
            />
            <span class="surface3d-slider-value">{interactive.scaleOnHover.toFixed(2)}×</span>
          </label>

          <label class="surface3d-slider-row">
            <span class="surface3d-slider-label">Speed</span>
            <input
              type="range"
              class="surface3d-range"
              aria-label="Interactive Tilt Speed"
              data-testid="surface3d-interactive-speed"
              min={SURFACE_3D_LIMITS.interactiveSpeedMin}
              max={SURFACE_3D_LIMITS.interactiveSpeedMax}
              step={10}
              value={Math.round(interactive.speedMs)}
              onInput={(event) =>
                onUpdateInteractive(
                  { speedMs: Number(event.currentTarget.value) },
                  'surface3d-interactive-speed',
                )
              }
              onPointerUp={onCommitEdit}
              onKeyUp={onCommitEdit}
            />
            <span class="surface3d-slider-value">{Math.round(interactive.speedMs)}ms</span>
          </label>

          <div class="surface3d-interactive-chips">
            {supportsGlare && (
              <button
                type="button"
                class={`surface3d-autoshade-chip${interactive.glare ? ' is-active' : ''}`}
                aria-pressed={interactive.glare}
                data-testid="surface3d-interactive-glare-toggle"
                onClick={() =>
                  onUpdateInteractive(
                    { glare: !interactive.glare },
                    'surface3d-interactive-glare',
                    true,
                  )
                }
              >
                Dynamic Glare
              </button>
            )}
            <button
              type="button"
              class={`surface3d-autoshade-chip${interactive.reverse ? ' is-active' : ''}`}
              aria-pressed={Boolean(interactive.reverse)}
              data-testid="surface3d-interactive-reverse"
              onClick={() =>
                onUpdateInteractive(
                  { reverse: !interactive.reverse },
                  'surface3d-interactive-reverse',
                  true,
                )
              }
            >
              Reverse
            </button>
          </div>

          {supportsGlare && interactive.glare && (
            <label class="surface3d-slider-row">
              <span class="surface3d-slider-label">Glare</span>
              <input
                type="range"
                class="surface3d-range"
                aria-label="Interactive Glare Opacity"
                data-testid="surface3d-interactive-glare-opacity"
                min={SURFACE_3D_LIMITS.percentMin}
                max={SURFACE_3D_LIMITS.percentMax}
                step={1}
                value={Math.round(interactive.glareOpacity)}
                onInput={(event) =>
                  onUpdateInteractive(
                    { glareOpacity: Number(event.currentTarget.value) },
                    'surface3d-interactive-glare-opacity',
                  )
                }
                onPointerUp={onCommitEdit}
                onKeyUp={onCommitEdit}
              />
              <span class="surface3d-slider-value">{Math.round(interactive.glareOpacity)}%</span>
            </label>
          )}
        </div>
      )}
    </div>
  );
}

export const Interactive3DControls = memo(Interactive3DControlsInner);
