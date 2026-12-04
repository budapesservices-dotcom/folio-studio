import { memo } from 'preact/compat';
import type {
  NodeSurface3D,
  Surface3DExtrusion,
  Surface3DTilt,
} from '../../../core/document/types';
import {
  DEFAULT_SURFACE_3D_EXTRUSION,
  DEFAULT_SURFACE_3D_TILT,
  SURFACE_3D_LIMITS,
  clampSurface3DExtrusion,
  clampSurface3DTilt,
} from '../../../engines/effects3d';

export interface TiltExtrusionControlsProps {
  surface3d: NodeSurface3D;
  hideExtrusion?: boolean;
  onUpdateTilt: (patch: Partial<Surface3DTilt>, coalesceKey?: string, commitNow?: boolean) => void;
  onResetTilt: () => void;
  onUpdateExtrusion: (
    patch: Partial<Surface3DExtrusion>,
    coalesceKey?: string,
    commitNow?: boolean,
  ) => void;
  onCommitEdit: () => void;
}

function TiltExtrusionControlsInner({
  surface3d,
  hideExtrusion = false,
  onUpdateTilt,
  onResetTilt,
  onUpdateExtrusion,
  onCommitEdit,
}: TiltExtrusionControlsProps) {
  const tilt = clampSurface3DTilt(surface3d.tilt ?? DEFAULT_SURFACE_3D_TILT);
  const extrusion = clampSurface3DExtrusion(surface3d.extrusion ?? DEFAULT_SURFACE_3D_EXTRUSION);
  const sideColor = extrusion.color ?? DEFAULT_SURFACE_3D_EXTRUSION.color ?? '#334155';

  const hasNonDefaultTilt =
    Math.abs(tilt.rotateX) > 0.01 ||
    Math.abs(tilt.rotateY) > 0.01 ||
    tilt.perspective !== DEFAULT_SURFACE_3D_TILT.perspective;

  const handleToggleTilt = () => {
    if (tilt.enabled) {
      onUpdateTilt({ enabled: false }, 'surface3d-tilt-toggle', true);
      return;
    }
    const isFlat = Math.abs(tilt.rotateX) < 0.01 && Math.abs(tilt.rotateY) < 0.01;
    onUpdateTilt(
      isFlat
        ? { enabled: true, perspective: tilt.perspective || 900, rotateX: 14, rotateY: -16 }
        : { enabled: true },
      'surface3d-tilt-toggle',
      true,
    );
  };

  const handleToggleExtrusion = () => {
    if (extrusion.enabled) {
      onUpdateExtrusion({ enabled: false }, 'surface3d-extrusion-toggle', true);
      return;
    }
    const needsDepth = extrusion.depth <= 0.01;
    onUpdateExtrusion(
      needsDepth ? { enabled: true, depth: DEFAULT_SURFACE_3D_EXTRUSION.depth } : { enabled: true },
      'surface3d-extrusion-toggle',
      true,
    );
  };

  return (
    <>
      {/* 3D Tilt & Perspective */}
      <div class="surface3d-group surface3d-subblock" data-testid="surface3d-tilt-block">
        <div class="surface3d-group-head">
          <span class="surface3d-group-label">3D Tilt</span>
          <div class="surface3d-inline-actions">
            {tilt.enabled && hasNonDefaultTilt && (
              <button
                type="button"
                class="surface3d-reset-btn"
                data-testid="surface3d-tilt-reset"
                onClick={onResetTilt}
              >
                Reset
              </button>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={tilt.enabled}
              aria-label="Toggle 3D Tilt"
              data-testid="surface3d-tilt-toggle"
              class={`surface3d-switch surface3d-switch--sm${tilt.enabled ? ' is-on' : ''}`}
              onClick={handleToggleTilt}
            >
              <span class="surface3d-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        </div>

        {tilt.enabled && (
          <div class="surface3d-slider-list">
            <label class="surface3d-slider-row">
              <span class="surface3d-slider-label">Persp.</span>
              <input
                type="range"
                class="surface3d-range"
                aria-label="3D Perspective"
                data-testid="surface3d-tilt-perspective"
                min={SURFACE_3D_LIMITS.perspectiveMin}
                max={SURFACE_3D_LIMITS.perspectiveMax}
                step={25}
                value={Math.round(tilt.perspective)}
                onInput={(event) =>
                  onUpdateTilt(
                    { perspective: Number(event.currentTarget.value) },
                    'surface3d-tilt-perspective',
                  )
                }
                onPointerUp={onCommitEdit}
                onKeyUp={onCommitEdit}
              />
              <span class="surface3d-slider-value">{Math.round(tilt.perspective)}</span>
            </label>

            <label class="surface3d-slider-row">
              <span class="surface3d-slider-label">Rotate X</span>
              <input
                type="range"
                class="surface3d-range"
                aria-label="3D Rotate X"
                data-testid="surface3d-tilt-rotate-x"
                min={SURFACE_3D_LIMITS.rotateMin}
                max={SURFACE_3D_LIMITS.rotateMax}
                step={1}
                value={Math.round(tilt.rotateX)}
                onInput={(event) =>
                  onUpdateTilt(
                    { rotateX: Number(event.currentTarget.value) },
                    'surface3d-tilt-rotate-x',
                  )
                }
                onPointerUp={onCommitEdit}
                onKeyUp={onCommitEdit}
              />
              <span class="surface3d-slider-value">{Math.round(tilt.rotateX)}°</span>
            </label>

            <label class="surface3d-slider-row">
              <span class="surface3d-slider-label">Rotate Y</span>
              <input
                type="range"
                class="surface3d-range"
                aria-label="3D Rotate Y"
                data-testid="surface3d-tilt-rotate-y"
                min={SURFACE_3D_LIMITS.rotateMin}
                max={SURFACE_3D_LIMITS.rotateMax}
                step={1}
                value={Math.round(tilt.rotateY)}
                onInput={(event) =>
                  onUpdateTilt(
                    { rotateY: Number(event.currentTarget.value) },
                    'surface3d-tilt-rotate-y',
                  )
                }
                onPointerUp={onCommitEdit}
                onKeyUp={onCommitEdit}
              />
              <span class="surface3d-slider-value">{Math.round(tilt.rotateY)}°</span>
            </label>
          </div>
        )}
      </div>

      {/* 3D Extrusion */}
      {!hideExtrusion && (
      <div class="surface3d-group surface3d-subblock" data-testid="surface3d-extrusion-block">
        <div class="surface3d-group-head">
          <span class="surface3d-group-label">3D Extrusion</span>
          <div class="surface3d-inline-actions">
            <button
              type="button"
              role="switch"
              aria-checked={extrusion.enabled}
              aria-label="Toggle 3D Extrusion"
              data-testid="surface3d-extrusion-toggle"
              class={`surface3d-switch surface3d-switch--sm${extrusion.enabled ? ' is-on' : ''}`}
              onClick={handleToggleExtrusion}
            >
              <span class="surface3d-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        </div>

        {extrusion.enabled && (
          <div class="surface3d-slider-list">
            <label class="surface3d-slider-row">
              <span class="surface3d-slider-label">Depth</span>
              <input
                type="range"
                class="surface3d-range"
                aria-label="Extrusion Depth"
                data-testid="surface3d-extrusion-depth"
                min={SURFACE_3D_LIMITS.extrusionDepthMin}
                max={SURFACE_3D_LIMITS.extrusionDepthMax}
                step={1}
                value={Math.round(extrusion.depth)}
                onInput={(event) =>
                  onUpdateExtrusion(
                    { depth: Number(event.currentTarget.value) },
                    'surface3d-extrusion-depth',
                  )
                }
                onPointerUp={onCommitEdit}
                onKeyUp={onCommitEdit}
              />
              <span class="surface3d-slider-value">{Math.round(extrusion.depth)}px</span>
            </label>

            <label class="surface3d-slider-row">
              <span class="surface3d-slider-label">Shade</span>
              <input
                type="range"
                class="surface3d-range"
                aria-label="Extrusion Shade Strength"
                data-testid="surface3d-extrusion-shade"
                min={SURFACE_3D_LIMITS.percentMin}
                max={SURFACE_3D_LIMITS.percentMax}
                step={1}
                value={Math.round(extrusion.shadeStrength)}
                onInput={(event) =>
                  onUpdateExtrusion(
                    { shadeStrength: Number(event.currentTarget.value) },
                    'surface3d-extrusion-shade',
                  )
                }
                onPointerUp={onCommitEdit}
                onKeyUp={onCommitEdit}
              />
              <span class="surface3d-slider-value">{Math.round(extrusion.shadeStrength)}%</span>
            </label>

            <div class="surface3d-extrusion-color-row">
              <button
                type="button"
                class={`surface3d-autoshade-chip${extrusion.autoShade ? ' is-active' : ''}`}
                aria-pressed={extrusion.autoShade}
                data-testid="surface3d-extrusion-autoshade"
                onClick={() =>
                  onUpdateExtrusion(
                    { autoShade: !extrusion.autoShade },
                    'surface3d-extrusion-autoshade',
                    true,
                  )
                }
              >
                Auto-Shade
              </button>

              <label
                class={`surface3d-tint-control surface3d-side-color${extrusion.autoShade ? ' is-muted' : ''}`}
                title={
                  extrusion.autoShade
                    ? 'Fallback side color (used for gradients or images)'
                    : 'Custom extrusion side wall color'
                }
              >
                <input
                  type="color"
                  class="surface3d-color-input"
                  aria-label="Extrusion Side Color"
                  data-testid="surface3d-extrusion-color"
                  value={sideColor}
                  onInput={(event) =>
                    onUpdateExtrusion(
                      { color: event.currentTarget.value, autoShade: false },
                      'surface3d-extrusion-color',
                    )
                  }
                  onChange={onCommitEdit}
                />
                <span class="surface3d-color-code">
                  {extrusion.autoShade ? 'Auto' : sideColor}
                </span>
              </label>
            </div>
          </div>
        )}
      </div>
      )}
    </>
  );
}

export const TiltExtrusionControls = memo(TiltExtrusionControlsInner);
