import { memo } from 'preact/compat';
import { useRef, useState } from 'preact/hooks';
import type {
  DesignNode,
  NodeSurface3D,
  Surface3DBevel,
  Surface3DBevelStyle,
  Surface3DExtrusion,
  Surface3DInteractive,
  Surface3DLighting,
  Surface3DPresetId,
  Surface3DTilt,
} from '../../../core/document/types';
import {
  DEFAULT_SURFACE_3D,
  DEFAULT_SURFACE_3D_EXTRUSION,
  DEFAULT_SURFACE_3D_INTERACTIVE,
  DEFAULT_SURFACE_3D_TILT,
  SURFACE_3D_LIMITS,
  SURFACE_3D_PRESETS,
  clampSurface3D,
  clampSurface3DExtrusion,
  clampSurface3DInteractive,
  clampSurface3DTilt,
  createSurface3DFromPreset,
  isSurface3DActive,
  isSurface3DInteractiveActive,
  isSurface3DTiltActive,
} from '../../../engines/effects3d';
import { Interactive3DControls } from './Interactive3DControls';
import { LightDirectionDial } from './LightDirectionDial';
import { TiltExtrusionControls } from './TiltExtrusionControls';

export interface Surface3DSectionProps {
  selectedNode: DesignNode;
  onUpdateSelected: (patch: Partial<DesignNode>, coalesceKey?: string) => void;
  onCommitEdit: () => void;
}

const BEVEL_STYLE_OPTIONS: readonly { id: Surface3DBevelStyle; label: string }[] = [
  { id: 'inner', label: 'Inner' },
  { id: 'outer', label: 'Outer' },
  { id: 'pillow', label: 'Pillow' },
  { id: 'glass-rim', label: 'Glass' },
];

function resolveEditableSurface3D(node: DesignNode): NodeSurface3D {
  if (node.surface3d) {
    return clampSurface3D(node.surface3d);
  }
  return clampSurface3D({ ...DEFAULT_SURFACE_3D, enabled: false });
}

function formatPresetBadge(
  surface3d: NodeSurface3D | undefined,
  isGroup: boolean,
): string | null {
  if (!isSurface3DActive(surface3d)) return null;
  if (isGroup) {
    if (isSurface3DInteractiveActive(surface3d)) return 'Interactive';
    if (isSurface3DTiltActive(surface3d)) return '3D Tilt';
    return '3D Group';
  }
  const presetId = surface3d?.preset;
  if (!presetId || presetId === 'custom') {
    return isSurface3DInteractiveActive(surface3d) ? 'Interactive' : 'Custom';
  }
  const match = SURFACE_3D_PRESETS.find((item) => item.id === presetId);
  return match ? match.label : 'Custom';
}

function Surface3DSectionInner(props: Surface3DSectionProps) {
  const propsRef = useRef(props);
  propsRef.current = props;
  const { selectedNode } = props;

  const [expanded, setExpanded] = useState<boolean>(true);

  const isGroup = selectedNode.type === 'group';
  const supportsGlare =
    selectedNode.type === 'rect' ||
    selectedNode.type === 'frame' ||
    selectedNode.type === 'ellipse';
  const surface3d = resolveEditableSurface3D(selectedNode);
  const enabled = isSurface3DActive(selectedNode.surface3d);
  const activePresetId: Surface3DPresetId = surface3d.preset ?? 'custom';
  const badgeText = formatPresetBadge(selectedNode.surface3d, isGroup);

  const commitUpdate = (next: NodeSurface3D, coalesceKey?: string, commitNow = false) => {
    const sanitized = clampSurface3D(next);
    propsRef.current.onUpdateSelected({ surface3d: sanitized }, coalesceKey);
    if (commitNow) {
      propsRef.current.onCommitEdit();
    }
  };

  const handleToggleEnabled = () => {
    if (enabled) {
      commitUpdate({ ...surface3d, enabled: false }, 'surface3d-toggle', true);
    } else if (selectedNode.surface3d) {
      commitUpdate({ ...surface3d, enabled: true }, 'surface3d-toggle', true);
      setExpanded(true);
    } else if (isGroup) {
      commitUpdate(
        {
          ...DEFAULT_SURFACE_3D,
          enabled: true,
          preset: 'custom',
          bevel: { ...DEFAULT_SURFACE_3D.bevel, depth: 0, strength: 0 },
          tilt: { enabled: true, perspective: 900, rotateX: 12, rotateY: -14 },
        },
        'surface3d-toggle',
        true,
      );
      setExpanded(true);
    } else {
      commitUpdate(createSurface3DFromPreset('soft-clay', true), 'surface3d-toggle', true);
      setExpanded(true);
    }
  };

  const handleApplyPreset = (presetId: Exclude<Surface3DPresetId, 'custom'>) => {
    commitUpdate(createSurface3DFromPreset(presetId, true), `surface3d-preset-${presetId}`, true);
    setExpanded(true);
  };

  const handleReset = () => {
    propsRef.current.onUpdateSelected({ surface3d: undefined }, 'surface3d-reset');
    propsRef.current.onCommitEdit();
  };

  const updateLighting = (
    patch: Partial<Surface3DLighting>,
    coalesceKey?: string,
    commitNow = false,
  ) => {
    commitUpdate(
      {
        ...surface3d,
        enabled: true,
        preset: 'custom',
        lighting: {
          ...surface3d.lighting,
          ...patch,
        },
      },
      coalesceKey,
      commitNow,
    );
  };

  const updateBevel = (
    patch: Partial<Surface3DBevel>,
    coalesceKey?: string,
    commitNow = false,
  ) => {
    commitUpdate(
      {
        ...surface3d,
        enabled: true,
        preset: 'custom',
        bevel: {
          ...surface3d.bevel,
          ...patch,
        },
      },
      coalesceKey,
      commitNow,
    );
  };

  const updateTilt = (
    patch: Partial<Surface3DTilt>,
    coalesceKey?: string,
    commitNow = false,
  ) => {
    const baseTilt = clampSurface3DTilt(surface3d.tilt ?? DEFAULT_SURFACE_3D_TILT);
    commitUpdate(
      {
        ...surface3d,
        enabled: true,
        preset: 'custom',
        tilt: {
          ...baseTilt,
          ...patch,
        },
      },
      coalesceKey,
      commitNow,
    );
  };

  const resetTilt = () => {
    updateTilt(
      {
        enabled: true,
        perspective: DEFAULT_SURFACE_3D_TILT.perspective,
        rotateX: 0,
        rotateY: 0,
      },
      'surface3d-tilt-reset',
      true,
    );
  };

  const updateExtrusion = (
    patch: Partial<Surface3DExtrusion>,
    coalesceKey?: string,
    commitNow = false,
  ) => {
    const baseExtrusion = clampSurface3DExtrusion(
      surface3d.extrusion ?? DEFAULT_SURFACE_3D_EXTRUSION,
    );
    commitUpdate(
      {
        ...surface3d,
        enabled: true,
        preset: 'custom',
        extrusion: {
          ...baseExtrusion,
          ...patch,
        },
      },
      coalesceKey,
      commitNow,
    );
  };

  const updateInteractive = (
    patch: Partial<Surface3DInteractive>,
    coalesceKey?: string,
    commitNow = false,
  ) => {
    const baseInteractive = clampSurface3DInteractive(
      surface3d.interactive ?? DEFAULT_SURFACE_3D_INTERACTIVE,
    );
    commitUpdate(
      {
        ...surface3d,
        enabled: true,
        preset: 'custom',
        interactive: {
          ...baseInteractive,
          ...patch,
        },
      },
      coalesceKey,
      commitNow,
    );
  };

  const handleCommitEdit = () => propsRef.current.onCommitEdit();

  return (
    <section
      class={`inspector-section surface3d-section${enabled ? ' is-active' : ''}`}
      data-testid="surface3d-section"
      aria-label="3D and Lighting"
    >
      <div class="surface3d-header">
        <button
          type="button"
          class="surface3d-collapse-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span class={`surface3d-chevron${expanded ? ' is-open' : ''}`} aria-hidden="true">
            ▸
          </span>
          <span class="surface3d-title">3D &amp; Lighting</span>
        </button>

        <div class="surface3d-header-actions">
          {badgeText && <span class="surface3d-status-badge">{badgeText}</span>}
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="Toggle 3D and Lighting"
            data-testid="surface3d-toggle"
            class={`surface3d-switch${enabled ? ' is-on' : ''}`}
            onClick={handleToggleEnabled}
          >
            <span class="surface3d-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </div>

      {expanded && (
        <div class="surface3d-body">
          {/* 1-Click Modern Presets (hidden for transparent group containers) */}
          {!isGroup && (
            <div class="surface3d-group">
              <div class="surface3d-group-head">
                <span class="surface3d-group-label">Presets</span>
                {enabled && (
                  <button
                    type="button"
                    class="surface3d-reset-btn"
                    data-testid="surface3d-reset"
                    onClick={handleReset}
                  >
                    Clear
                  </button>
                )}
              </div>
              <div class="surface3d-preset-grid" role="group" aria-label="3D lighting presets">
                {SURFACE_3D_PRESETS.map((preset) => {
                  const isSelected = enabled && activePresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      class={`surface3d-preset-chip${isSelected ? ' is-active' : ''}`}
                      aria-pressed={isSelected}
                      title={preset.description}
                      data-testid={`surface3d-preset-${preset.id}`}
                      onClick={() => handleApplyPreset(preset.id)}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {enabled && (
            <>
              {!isGroup && (
              <>
              {/* Light Source */}
              <div class="surface3d-group">
                <div class="surface3d-group-head">
                  <span class="surface3d-group-label">Light Source</span>
                </div>

                <LightDirectionDial
                  azimuth={surface3d.lighting.azimuth}
                  elevation={surface3d.lighting.elevation}
                  lightColor={surface3d.lighting.lightColor}
                  onChange={(azimuth, elevation, coalesceKey) =>
                    updateLighting({ azimuth, elevation }, coalesceKey)
                  }
                  onCommit={handleCommitEdit}
                />

                <div class="surface3d-slider-list">
                  <label class="surface3d-slider-row">
                    <span class="surface3d-slider-label">Intensity</span>
                    <input
                      type="range"
                      class="surface3d-range"
                      aria-label="Light Intensity"
                      min={SURFACE_3D_LIMITS.percentMin}
                      max={SURFACE_3D_LIMITS.percentMax}
                      step={1}
                      value={Math.round(surface3d.lighting.intensity)}
                      onInput={(event) =>
                        updateLighting(
                          { intensity: Number(event.currentTarget.value) },
                          'surface3d-intensity',
                        )
                      }
                      onPointerUp={handleCommitEdit}
                      onKeyUp={handleCommitEdit}
                    />
                    <span class="surface3d-slider-value">
                      {Math.round(surface3d.lighting.intensity)}%
                    </span>
                  </label>

                  <label class="surface3d-slider-row">
                    <span class="surface3d-slider-label">Specular</span>
                    <input
                      type="range"
                      class="surface3d-range"
                      aria-label="Specular Highlight"
                      min={SURFACE_3D_LIMITS.percentMin}
                      max={SURFACE_3D_LIMITS.percentMax}
                      step={1}
                      value={Math.round(surface3d.lighting.specular)}
                      onInput={(event) =>
                        updateLighting(
                          { specular: Number(event.currentTarget.value) },
                          'surface3d-specular',
                        )
                      }
                      onPointerUp={handleCommitEdit}
                      onKeyUp={handleCommitEdit}
                    />
                    <span class="surface3d-slider-value">
                      {Math.round(surface3d.lighting.specular)}%
                    </span>
                  </label>

                  <label class="surface3d-slider-row">
                    <span class="surface3d-slider-label">Ambient</span>
                    <input
                      type="range"
                      class="surface3d-range"
                      aria-label="Ambient Light"
                      min={SURFACE_3D_LIMITS.percentMin}
                      max={SURFACE_3D_LIMITS.percentMax}
                      step={1}
                      value={Math.round(surface3d.lighting.ambient)}
                      onInput={(event) =>
                        updateLighting(
                          { ambient: Number(event.currentTarget.value) },
                          'surface3d-ambient',
                        )
                      }
                      onPointerUp={handleCommitEdit}
                      onKeyUp={handleCommitEdit}
                    />
                    <span class="surface3d-slider-value">
                      {Math.round(surface3d.lighting.ambient)}%
                    </span>
                  </label>
                </div>

                <div class="surface3d-tint-row">
                  <label class="surface3d-tint-field">
                    <span class="surface3d-tint-label">Light</span>
                    <span class="surface3d-tint-control">
                      <input
                        type="color"
                        class="surface3d-color-input"
                        aria-label="Light Tint Color"
                        value={surface3d.lighting.lightColor}
                        onInput={(event) =>
                          updateLighting(
                            { lightColor: event.currentTarget.value },
                            'surface3d-light-color',
                          )
                        }
                        onChange={handleCommitEdit}
                      />
                      <span class="surface3d-color-code">{surface3d.lighting.lightColor}</span>
                    </span>
                  </label>

                  <label class="surface3d-tint-field">
                    <span class="surface3d-tint-label">Shadow</span>
                    <span class="surface3d-tint-control">
                      <input
                        type="color"
                        class="surface3d-color-input"
                        aria-label="Shadow Tint Color"
                        value={surface3d.lighting.shadowColor}
                        onInput={(event) =>
                          updateLighting(
                            { shadowColor: event.currentTarget.value },
                            'surface3d-shadow-color',
                          )
                        }
                        onChange={handleCommitEdit}
                      />
                      <span class="surface3d-color-code">{surface3d.lighting.shadowColor}</span>
                    </span>
                  </label>
                </div>
              </div>

              {/* Bevel & Emboss */}
              <div class="surface3d-group">
                <div class="surface3d-group-head">
                  <span class="surface3d-group-label">Bevel &amp; Emboss</span>
                </div>

                <div class="surface3d-bevel-styles" role="group" aria-label="Bevel style">
                  {BEVEL_STYLE_OPTIONS.map((option) => {
                    const isSelected = surface3d.bevel.style === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        class={`surface3d-style-btn${isSelected ? ' is-active' : ''}`}
                        aria-pressed={isSelected}
                        data-testid={`surface3d-bevel-${option.id}`}
                        onClick={() => updateBevel({ style: option.id }, 'surface3d-bevel-style', true)}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>

                <div class="surface3d-slider-list">
                  <label class="surface3d-slider-row">
                    <span class="surface3d-slider-label">Depth</span>
                    <input
                      type="range"
                      class="surface3d-range"
                      aria-label="Bevel Depth"
                      min={SURFACE_3D_LIMITS.depthMin}
                      max={SURFACE_3D_LIMITS.depthMax}
                      step={1}
                      value={Math.round(surface3d.bevel.depth)}
                      onInput={(event) =>
                        updateBevel({ depth: Number(event.currentTarget.value) }, 'surface3d-depth')
                      }
                      onPointerUp={handleCommitEdit}
                      onKeyUp={handleCommitEdit}
                    />
                    <span class="surface3d-slider-value">
                      {Math.round(surface3d.bevel.depth)}px
                    </span>
                  </label>

                  <label class="surface3d-slider-row">
                    <span class="surface3d-slider-label">Softness</span>
                    <input
                      type="range"
                      class="surface3d-range"
                      aria-label="Bevel Softness"
                      min={SURFACE_3D_LIMITS.percentMin}
                      max={SURFACE_3D_LIMITS.percentMax}
                      step={1}
                      value={Math.round(surface3d.bevel.softness)}
                      onInput={(event) =>
                        updateBevel(
                          { softness: Number(event.currentTarget.value) },
                          'surface3d-softness',
                        )
                      }
                      onPointerUp={handleCommitEdit}
                      onKeyUp={handleCommitEdit}
                    />
                    <span class="surface3d-slider-value">
                      {Math.round(surface3d.bevel.softness)}%
                    </span>
                  </label>

                  <label class="surface3d-slider-row">
                    <span class="surface3d-slider-label">Strength</span>
                    <input
                      type="range"
                      class="surface3d-range"
                      aria-label="Bevel Strength"
                      min={SURFACE_3D_LIMITS.percentMin}
                      max={SURFACE_3D_LIMITS.percentMax}
                      step={1}
                      value={Math.round(surface3d.bevel.strength)}
                      onInput={(event) =>
                        updateBevel(
                          { strength: Number(event.currentTarget.value) },
                          'surface3d-strength',
                        )
                      }
                      onPointerUp={handleCommitEdit}
                      onKeyUp={handleCommitEdit}
                    />
                    <span class="surface3d-slider-value">
                      {Math.round(surface3d.bevel.strength)}%
                    </span>
                  </label>
                </div>
              </div>
              </>
              )}

              <TiltExtrusionControls
                surface3d={surface3d}
                hideExtrusion={isGroup}
                onUpdateTilt={updateTilt}
                onResetTilt={resetTilt}
                onUpdateExtrusion={updateExtrusion}
                onCommitEdit={handleCommitEdit}
              />

              <Interactive3DControls
                surface3d={surface3d}
                supportsGlare={supportsGlare}
                onUpdateInteractive={updateInteractive}
                onCommitEdit={handleCommitEdit}
              />
            </>
          )}
        </div>
      )}
    </section>
  );
}

export const Surface3DSection = memo(
  Surface3DSectionInner,
  (prev, next) =>
    prev.selectedNode.id === next.selectedNode.id &&
    prev.selectedNode.type === next.selectedNode.type &&
    prev.selectedNode.surface3d === next.selectedNode.surface3d,
);
