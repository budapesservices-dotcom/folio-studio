import { useEffect, useRef, useState } from 'preact/hooks';
import {
  isSafeCssColorString,
  type CssLengthUnit,
} from '../../core/document/cssUnits';
import {
  convertLinearGradientTransitionStyle,
  detectLinearGradientTransitionStyle,
} from '../../core/document/colorBlend';
import {
  createDefaultLinearGradientFill,
  createDefaultRadialGradientFill,
  formatColorWithAlpha,
  getVisibleFillPaints,
  isTransparentColor,
  parseColorWithAlpha,
} from '../../core/document/styling';
import type {
  AssetReference,
  BorderLineStyle,
  BorderSidesConfig,
  BorderSideStyle,
  CornerRadiiConfig,
  DesignNode,
  DesignTokenCollection,
  FillPaint,
  ImageFitMode,
  InteractiveStateId,
  NodeStateOverride,
  PseudoStateKey,
  StrokeAlign,
  TrimPathMode,
} from '../../core/document/types';
import {
  createDefaultImageFill,
  createDefaultVideoFill,
  isMediaFillPaint,
} from '../../core/document/mediaFill';
import {
  setAllPathCornerRadii,
  setAnchorCornerRadius,
} from '../../core/document/vector';
import {
  FillStackManager,
  MediaFillControls,
  ProjectAssetPicker,
  type UploadMediaAssetResult,
} from './mediaFill';
import type { StockMediaSearchItem } from '../../core/document/stockMedia';
import { NumericUnitInput } from './NumericUnitInput';

export interface InspectorAppearanceSectionProps {
  selectedNode: DesignNode;
  activeState: InteractiveStateId;
  designTokens: DesignTokenCollection;
  assets?: readonly AssetReference[];
  defaultFillColor: string;
  onUpdateSelected: (patch: Partial<DesignNode>) => void;
  onUpdateSelectedStyle: (patch: Record<string, unknown>) => void;
  onReplaceImageFile?: (nodeId: string, file: File, options?: { keepAlt?: boolean }) => void;
  onUploadMediaAsset?: (file: File, kind: 'image' | 'video') => Promise<UploadMediaAssetResult>;
  onImportStockMedia?: (item: StockMediaSearchItem, workerUrl: string) => Promise<UploadMediaAssetResult>;
  onConvertToPath?: () => void;
  onCommitEdit: () => void;
}

const RADIUS_PRESETS = [
  { label: 'Sharp (0)', value: 0, unit: 'px' as const },
  { label: 'Soft (8)', value: 8, unit: 'px' as const },
  { label: 'Card (16)', value: 16, unit: 'px' as const },
  { label: 'Pill (9999)', value: 9999, unit: 'px' as const },
];

const BORDER_WIDTH_PRESETS = [
  { label: '0 px', value: 0, unit: 'px' as const },
  { label: '1 px', value: 1, unit: 'px' as const },
  { label: '2 px', value: 2, unit: 'px' as const },
  { label: '4 px', value: 4, unit: 'px' as const },
];

// Keep All-mode style updates primitive so Solid clears legacy dash data.
const STROKE_STYLE_DASH: Record<BorderLineStyle, string> = {
  solid: '',
  dashed: '8 5',
  dotted: '2 4',
};

type BorderSideKey = 'top' | 'right' | 'bottom' | 'left';
const BORDER_SIDES: ReadonlyArray<{ key: BorderSideKey; label: string }> = [
  { key: 'top', label: 'T' },
  { key: 'right', label: 'R' },
  { key: 'bottom', label: 'B' },
  { key: 'left', label: 'L' },
];

const FOCAL_PRESETS: ReadonlyArray<{ x: number; y: number; label: string }> = [
  { x: 0, y: 0, label: 'Top Left' },
  { x: 50, y: 0, label: 'Top Center' },
  { x: 100, y: 0, label: 'Top Right' },
  { x: 0, y: 50, label: 'Center Left' },
  { x: 50, y: 50, label: 'Center' },
  { x: 100, y: 50, label: 'Center Right' },
  { x: 0, y: 100, label: 'Bottom Left' },
  { x: 50, y: 100, label: 'Bottom Center' },
  { x: 100, y: 100, label: 'Bottom Right' },
];

export function InspectorAppearanceSection({
  selectedNode,
  activeState,
  designTokens: _designTokens,
  assets,
  defaultFillColor,
  onUpdateSelected,
  onUpdateSelectedStyle,
  onReplaceImageFile,
  onUploadMediaAsset,
  onImportStockMedia,
  onConvertToPath,
  onCommitEdit,
}: InspectorAppearanceSectionProps) {
  const isShape = selectedNode.type === 'rect' || selectedNode.type === 'frame' || selectedNode.type === 'ellipse';
  const isPath = selectedNode.type === 'path';
  const isImage = selectedNode.type === 'image';
  const isText = selectedNode.type === 'text';

  const supportsPerSideBorder = selectedNode.type === 'rect' || selectedNode.type === 'frame' || isImage;
  const hasPerSideBorders = Boolean(
    supportsPerSideBorder && selectedNode.style.borderSides && Object.keys(selectedNode.style.borderSides).length > 0,
  );
  const hasPerCornerRadii = Boolean(supportsPerSideBorder && selectedNode.style.cornerRadii);

  const [borderMode, setBorderMode] = useState<'all' | 'per-side'>(hasPerSideBorders ? 'per-side' : 'all');
  const [activeSide, setActiveSide] = useState<BorderSideKey>('top');
  const [radiusMode, setRadiusMode] = useState<'uniform' | 'per-corner'>(hasPerCornerRadii ? 'per-corner' : 'uniform');
  const [fillPasteDraft, setFillPasteDraft] = useState<string | null>(null);
  const [strokePasteDraft, setStrokePasteDraft] = useState<string | null>(null);
  const [keepAltOnReplace, setKeepAltOnReplace] = useState(true);
  const [activeFillIndex, setActiveFillIndex] = useState(0);
  const [imagePickerOpen, setImagePickerOpen] = useState(false);
  const replaceImageInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setFillPasteDraft(null);
    setStrokePasteDraft(null);
    setActiveFillIndex(0);
    setImagePickerOpen(false);
    setBorderMode(hasPerSideBorders ? 'per-side' : 'all');
    setRadiusMode(hasPerCornerRadii ? 'per-corner' : 'uniform');
  }, [selectedNode.id]);

  if (selectedNode.type === 'group' || selectedNode.type === 'component-instance') {
    return null;
  }

  const isPseudoState = activeState !== 'default';
  const pseudoKey = activeState as PseudoStateKey;
  const activeStateOverride: NodeStateOverride | undefined = isPseudoState
    ? selectedNode.stateOverrides?.[pseudoKey]
    : undefined;

  const updatePseudoOverride = (patch: Partial<NodeStateOverride>) => {
    if (!isPseudoState) return;
    const prevAll = selectedNode.stateOverrides ?? {};
    const nextState: NodeStateOverride = { ...(prevAll[pseudoKey] ?? {}), ...patch };
    for (const [k, v] of Object.entries(nextState)) {
      if (v === undefined) delete (nextState as Record<string, unknown>)[k];
    }
    const nextAll: Partial<Record<PseudoStateKey, NodeStateOverride>> = { ...prevAll };
    if (Object.keys(nextState).length === 0) {
      delete nextAll[pseudoKey];
    } else {
      nextAll[pseudoKey] = nextState;
    }
    onUpdateSelected({
      stateOverrides: Object.keys(nextAll).length > 0 ? nextAll : undefined,
    });
    onCommitEdit();
  };

  const hasFillToken = Boolean(selectedNode.tokenBindings?.fill);
  const hasRadiusToken = Boolean(selectedNode.tokenBindings?.radius);

  const rawFill = isPseudoState && activeStateOverride?.fill !== undefined
    ? activeStateOverride.fill
    : (isImage ? 'transparent' : selectedNode.style.fill);
  const parsedFill = parseColorWithAlpha(rawFill, defaultFillColor || '#00E5FF');

  const currentFills: FillPaint[] = isShape || isPath
    ? (Array.isArray(selectedNode.style.fills) ? selectedNode.style.fills : getVisibleFillPaints(selectedNode))
    : [];
  const safeActiveFillIndex = currentFills.length > 0
    ? Math.max(0, Math.min(activeFillIndex, currentFills.length - 1))
    : 0;
  const activeFill: FillPaint | undefined = currentFills[safeActiveFillIndex];
  const activeGradient =
    activeFill && (activeFill.type === 'linear-gradient' || activeFill.type === 'radial-gradient')
      ? activeFill
      : undefined;
  const activeMediaFill = activeFill && isMediaFillPaint(activeFill) ? activeFill : undefined;
  const fillKind: FillPaint['type'] = activeFill?.type ?? 'solid';

  const deriveLegacyFillColor = (fills: readonly FillPaint[]): string => {
    const firstVisible = fills.find((p) => p.visible !== false);
    if (!firstVisible) return 'none';
    if (firstVisible.type === 'solid') return firstVisible.color;
    if (firstVisible.type === 'linear-gradient' || firstVisible.type === 'radial-gradient') {
      return firstVisible.stops[0]?.color ?? parsedFill.hex;
    }
    return 'none';
  };

  const commitFillsStack = (nextFills: FillPaint[], commit = true) => {
    if (!isShape && !isPath) return;
    onUpdateSelectedStyle({
      fill: deriveLegacyFillColor(nextFills),
      fills: nextFills,
    });
    if (commit) onCommitEdit();
  };

  const activeSolidColor =
    !isPseudoState && (isShape || isPath) && activeFill?.type === 'solid'
      ? activeFill.color
      : rawFill;
  const parsedActiveSolid = parseColorWithAlpha(activeSolidColor, defaultFillColor || '#00E5FF');

  const commitFillColor = (nextColor: string, commit = true) => {
    if (isPseudoState) {
      updatePseudoOverride({ fill: nextColor });
      return;
    }
    if (isShape || isPath) {
      if (currentFills.length > 1 && activeFill?.type === 'solid') {
        const nextFills = currentFills.map((p, idx) =>
          idx === safeActiveFillIndex && p.type === 'solid'
            ? { ...p, color: nextColor, opacity: 1 }
            : p,
        );
        commitFillsStack(nextFills, commit);
      } else {
        onUpdateSelectedStyle({
          fill: nextColor,
          fills: [{ id: activeFill?.id ?? 'fill-base', type: 'solid', color: nextColor, opacity: 1, visible: true }],
        });
        if (commit) onCommitEdit();
      }
      return;
    } else if (isText) {
      onUpdateSelectedStyle({ fill: nextColor });
    }
    if (commit) onCommitEdit();
  };

  const buildPaintForKind = (kind: FillPaint['type'], reuseId?: string): FillPaint => {
    const id = reuseId ?? `fill-${kind}-${Math.random().toString(36).slice(2, 7)}`;
    if (kind === 'solid') {
      const baseHex = activeGradient?.stops[0]?.color ?? parsedActiveSolid.hex;
      return { id, type: 'solid', color: baseHex, opacity: 1, visible: true };
    }
    if (kind === 'linear-gradient') {
      const grad = createDefaultLinearGradientFill(id);
      grad.stops[0] = { offset: 0, color: parsedActiveSolid.hex, opacity: 1 };
      return grad;
    }
    if (kind === 'radial-gradient') {
      const grad = createDefaultRadialGradientFill(id);
      grad.stops[0] = { offset: 0, color: parsedActiveSolid.hex, opacity: 1 };
      return grad;
    }
    if (kind === 'image') {
      return createDefaultImageFill(id);
    }
    return createDefaultVideoFill(id);
  };

  const switchFillKind = (kind: FillPaint['type']) => {
    if (!isShape && !isPath) return;
    if (currentFills.length === 0) {
      const created = buildPaintForKind(kind, 'fill-base');
      setActiveFillIndex(0);
      commitFillsStack([created], true);
      return;
    }
    const target = currentFills[safeActiveFillIndex];
    if (target && target.type === kind) return;
    const replacement = buildPaintForKind(kind, target?.id);
    const nextFills = currentFills.map((p, idx) => (idx === safeActiveFillIndex ? replacement : p));
    commitFillsStack(nextFills, true);
  };

  const addFillLayer = (kind: FillPaint['type']) => {
    if (!isShape && !isPath) return;
    if (currentFills.length >= 16) return;
    const newPaint =
      kind === 'linear-gradient' && currentFills.some((p) => p.type === 'image' || p.type === 'video')
        ? {
            id: `fill-overlay-${Math.random().toString(36).slice(2, 7)}`,
            type: 'linear-gradient' as const,
            angle: 180,
            stops: [
              { offset: 0, color: '#0F172A', opacity: 0.25 },
              { offset: 1, color: '#0F172A', opacity: 0.78 },
            ],
            opacity: 1,
            visible: true,
          }
        : buildPaintForKind(kind);
    const nextFills = [...currentFills, newPaint];
    setActiveFillIndex(nextFills.length - 1);
    commitFillsStack(nextFills, true);
  };

  const updateActiveFill = (nextPaint: FillPaint, commit = true) => {
    if (!isShape && !isPath) return;
    const nextFills =
      currentFills.length > 0
        ? currentFills.map((p, idx) => (idx === safeActiveFillIndex ? nextPaint : p))
        : [nextPaint];
    commitFillsStack(nextFills, commit);
  };

  const updateGradient = (updater: (g: Extract<FillPaint, { type: 'linear-gradient' | 'radial-gradient' }>) => FillPaint) => {
    if (!activeGradient) return;
    const nextFills = currentFills.map((p, idx) => (idx === safeActiveFillIndex ? updater(activeGradient) : p));
    commitFillsStack(nextFills, true);
  };

  // Stroke / Border state
  const supportsBorder = isShape || isPath || isImage;
  const rawStroke = isPseudoState && activeStateOverride?.stroke !== undefined
    ? activeStateOverride.stroke
    : (supportsBorder ? (selectedNode.style.stroke ?? 'none') : 'none');
  const rawStrokeWidth = isPseudoState && activeStateOverride?.strokeWidth !== undefined
    ? activeStateOverride.strokeWidth
    : (supportsBorder ? (selectedNode.style.strokeWidth ?? 0) : 0);
  const strokeWidthUnit: CssLengthUnit =
    (isShape || isImage) && selectedNode.style.strokeWidthUnit ? selectedNode.style.strokeWidthUnit : 'px';
  const strokeStyle: BorderLineStyle =
    (isShape || isImage) && selectedNode.style.strokeStyle
      ? selectedNode.style.strokeStyle
      : (isShape || isPath) && selectedNode.style.strokeDasharray
        ? (selectedNode.style.strokeDasharray.startsWith('2') ? 'dotted' : 'dashed')
        : 'solid';
  const parsedStroke = parseColorWithAlpha(rawStroke, '#4A5568');
  const strokeAlphaPct = Math.round(parsedStroke.alpha * 100);
  const strokeIsLegacyKeyword = rawStroke.trim().toLowerCase() === 'none' || rawStroke.trim().toLowerCase() === 'transparent';

  const commitStrokeColor = (nextColor: string, commit = true) => {
    if (isPseudoState) {
      updatePseudoOverride({ stroke: nextColor });
      return;
    }
    onUpdateSelectedStyle({
      stroke: nextColor,
      strokeWidth: rawStrokeWidth <= 0 ? 1 : rawStrokeWidth,
    });
    if (commit) onCommitEdit();
  };

  const currentBorderSides: BorderSidesConfig = (isShape || isImage) ? (selectedNode.style.borderSides ?? {}) : {};
  const activeSideCfg: BorderSideStyle = currentBorderSides[activeSide] ?? {
    width: 0,
    widthUnit: 'px',
    color: parsedStroke.hex,
    style: 'solid',
  };

  const updateSideBorder = (side: BorderSideKey, patch: Partial<BorderSideStyle>) => {
    if (!isShape && !isImage) return;
    const existing = currentBorderSides[side] ?? {
      width: 1,
      widthUnit: 'px',
      color: parsedStroke.hex,
      style: 'solid' as const,
    };
    const nextSide: BorderSideStyle = { ...existing, ...patch };
    const nextSides: BorderSidesConfig = { ...currentBorderSides };
    if (nextSide.width <= 0 || isTransparentColor(nextSide.color)) {
      delete nextSides[side];
    } else {
      nextSides[side] = nextSide;
    }
    onUpdateSelectedStyle({
      borderSides: Object.keys(nextSides).length > 0 ? nextSides : undefined,
    });
    onCommitEdit();
  };

  // Radius state
  const supportsRadius = selectedNode.type === 'rect' || selectedNode.type === 'frame' || isImage;
  const currentRadius = isPseudoState && activeStateOverride?.radius !== undefined
    ? activeStateOverride.radius
    : (supportsRadius ? (selectedNode.style.radius ?? 0) : 0);
  const currentRadiusUnit: CssLengthUnit =
    supportsRadius && selectedNode.style.radiusUnit ? selectedNode.style.radiusUnit : 'px';
  const currentCornerRadii: CornerRadiiConfig =
    supportsRadius && selectedNode.style.cornerRadii
      ? selectedNode.style.cornerRadii
      : {
          topLeft: currentRadius,
          topRight: currentRadius,
          bottomRight: currentRadius,
          bottomLeft: currentRadius,
        };

  return (
    <div class="folio-appearance-stack">
      {/* IMAGE SOURCE, FIT, FOCAL POSITION & ALT TEXT */}
      {isImage && !isPseudoState && (() => {
        const linkedAsset = assets?.find((a) => a.id === selectedNode.assetId);
        const focalX = selectedNode.style.objectPositionX ?? 50;
        const focalY = selectedNode.style.objectPositionY ?? 50;
        const hasCustomFocal =
          selectedNode.style.objectPositionX !== undefined ||
          selectedNode.style.objectPositionY !== undefined;

        return (
        <>
          <div class="folio-prop-group" data-testid="inspector-image-source-group">
            <div class="folio-prop-header-row">
              <span class="folio-prop-label">Image Source</span>
              <div class="folio-inline-actions">
                <button
                  type="button"
                  class={`folio-chip-btn${imagePickerOpen ? ' is-active' : ''}`}
                  data-testid="inspector-image-library-btn"
                  title="Choose an existing image asset from this project"
                  onClick={() => setImagePickerOpen((open) => !open)}
                >
                  Library
                </button>
                {onReplaceImageFile && (
                  <button
                    type="button"
                    class="folio-chip-btn"
                    data-testid="inspector-image-replace-btn"
                    title="Replace image asset while preserving position, size, and styles"
                    onClick={() => replaceImageInputRef.current?.click()}
                  >
                    Replace
                  </button>
                )}
              </div>
            </div>
            <div class="folio-image-source-meta">
              <span class="folio-image-source-name" title={linkedAsset?.name ?? selectedNode.assetId}>
                {linkedAsset?.name ?? selectedNode.assetId}
              </span>
              {selectedNode.naturalWidth && selectedNode.naturalHeight ? (
                <span class="folio-bp-source-tag">
                  {Math.round(selectedNode.naturalWidth)}×{Math.round(selectedNode.naturalHeight)}
                </span>
              ) : null}
            </div>
            {imagePickerOpen && (
              <ProjectAssetPicker
                assets={assets ?? []}
                kindFilter="image"
                selectedAssetId={selectedNode.assetId}
                onSelectAsset={(asset) => {
                  onUpdateSelected({
                    assetId: asset.id,
                    naturalWidth: asset.width ?? selectedNode.naturalWidth,
                    naturalHeight: asset.height ?? selectedNode.naturalHeight,
                  } as Partial<DesignNode>);
                  onCommitEdit();
                }}
                onUploadMediaAsset={onUploadMediaAsset}
                onImportStockMedia={onImportStockMedia}
                onClose={() => setImagePickerOpen(false)}
              />
            )}
            {onReplaceImageFile && (
              <>
                <input
                  ref={replaceImageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  data-testid="inspector-image-replace-input"
                  style={{ display: 'none' }}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (file) {
                      onReplaceImageFile(selectedNode.id, file, { keepAlt: keepAltOnReplace });
                    }
                    event.currentTarget.value = '';
                  }}
                />
                <label class="folio-checkbox-row">
                  <input
                    type="checkbox"
                    checked={keepAltOnReplace}
                    data-testid="inspector-image-keep-alt-checkbox"
                    onChange={(event) => setKeepAltOnReplace(event.currentTarget.checked)}
                  />
                  <span>Keep current alt text on replace</span>
                </label>
              </>
            )}
          </div>

          <div class="folio-prop-group">
            <span class="folio-prop-label">Image Fit</span>
            <div class="folio-seg-3" role="group" aria-label="Image object-fit mode">
              {(['cover', 'contain', 'fill'] as ImageFitMode[]).map((fit) => (
                <button
                  key={fit}
                  type="button"
                  data-testid={`inspector-image-fit-${fit}`}
                  class={`folio-seg-btn${selectedNode.style.fit === fit ? ' is-active' : ''}`}
                  aria-pressed={selectedNode.style.fit === fit}
                  onClick={() => {
                    onUpdateSelectedStyle({ fit });
                    onCommitEdit();
                  }}
                >
                  {fit === 'cover' ? 'Cover' : fit === 'contain' ? 'Contain' : 'Fill'}
                </button>
              ))}
            </div>
          </div>

          <div class="folio-prop-group" data-testid="inspector-image-focal-group">
            <div class="folio-prop-header-row">
              <span class="folio-prop-label">Focal Position</span>
              {hasCustomFocal && (
                <button
                  type="button"
                  class="folio-chip-btn"
                  data-testid="inspector-image-focal-reset-btn"
                  title="Reset focal position to center (50% 50%)"
                  onClick={() => {
                    onUpdateSelectedStyle({
                      objectPositionX: undefined,
                      objectPositionY: undefined,
                    });
                    onCommitEdit();
                  }}
                >
                  Reset
                </button>
              )}
            </div>
            <div class="folio-focal-row">
              <div class="folio-focal-grid" role="group" aria-label="Image focal position presets">
                {FOCAL_PRESETS.map((preset) => {
                  const isActive = Math.round(focalX) === preset.x && Math.round(focalY) === preset.y;
                  return (
                    <button
                      key={`${preset.x}-${preset.y}`}
                      type="button"
                      class={`folio-focal-cell${isActive ? ' is-active' : ''}`}
                      data-testid={`inspector-focal-${preset.x}-${preset.y}`}
                      title={`${preset.label} (${preset.x}% ${preset.y}%)`}
                      aria-label={`Focal point ${preset.label}`}
                      aria-pressed={isActive}
                      onClick={() => {
                        onUpdateSelectedStyle({
                          objectPositionX: preset.x,
                          objectPositionY: preset.y,
                        });
                        onCommitEdit();
                      }}
                    >
                      <span class="folio-focal-dot" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
              <div class="folio-focal-inputs">
                <NumericUnitInput
                  label="X"
                  ariaLabel="Image focal position X"
                  value={Math.round(focalX)}
                  unit="%"
                  units={['%']}
                  min={0}
                  max={100}
                  step={5}
                  onPreview={(res) => onUpdateSelectedStyle({ objectPositionX: res.value })}
                  onChange={(res) => {
                    onUpdateSelectedStyle({ objectPositionX: res.value });
                    onCommitEdit();
                  }}
                />
                <NumericUnitInput
                  label="Y"
                  ariaLabel="Image focal position Y"
                  value={Math.round(focalY)}
                  unit="%"
                  units={['%']}
                  min={0}
                  max={100}
                  step={5}
                  onPreview={(res) => onUpdateSelectedStyle({ objectPositionY: res.value })}
                  onChange={(res) => {
                    onUpdateSelectedStyle({ objectPositionY: res.value });
                    onCommitEdit();
                  }}
                />
              </div>
            </div>
          </div>

          <div class="folio-prop-group" data-testid="inspector-image-alt-group">
            <div class="folio-prop-header-row">
              <span class="folio-prop-label">Alt Text</span>
              <div class="folio-inline-actions">
                {selectedNode.alt !== '' && (
                  <button
                    type="button"
                    class="folio-chip-btn"
                    data-testid="inspector-image-alt-decorative-btn"
                    title='Set empty alt="" for decorative images'
                    onClick={() => {
                      onUpdateSelected({ alt: '' });
                      onCommitEdit();
                    }}
                  >
                    Decorative
                  </button>
                )}
                {selectedNode.alt !== undefined && (
                  <button
                    type="button"
                    class="folio-chip-btn"
                    data-testid="inspector-image-alt-reset-btn"
                    title="Reset alt text to layer name fallback"
                    onClick={() => {
                      onUpdateSelected({ alt: undefined });
                      onCommitEdit();
                    }}
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>
            <input
              class="folio-web-attr-input"
              type="text"
              data-testid="inspector-image-alt-input"
              aria-label="Image alt text"
              placeholder={`Describe image (fallback: ${selectedNode.name})`}
              value={selectedNode.alt ?? ''}
              onInput={(event) => {
                onUpdateSelected({ alt: event.currentTarget.value });
              }}
              onBlur={onCommitEdit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.currentTarget.blur();
                  onCommitEdit();
                }
              }}
            />
            <span class="folio-field-hint" data-testid="inspector-image-alt-status">
              {selectedNode.alt === ''
                ? 'Decorative image — exports as alt=""'
                : selectedNode.alt !== undefined
                  ? 'Custom alt attribute — distinct from aria-label'
                  : `Default fallback — exports as alt="${selectedNode.name}"`}
            </span>
          </div>
        </>
        );
      })()}

      {/* FILL */}
      {!isImage && (
        <div class="folio-prop-group">
          <div class="folio-prop-header-row">
            <span class="folio-prop-label">
              {isPseudoState && activeStateOverride?.fill !== undefined && (
                <span class="folio-override-dot" aria-hidden="true" />
              )}
              {isText ? 'Text Color' : 'Fill'}
            </span>
          </div>

          {(isShape || isPath) && !isPseudoState && (
            <>
              <FillStackManager
                fills={currentFills}
                activeFillIndex={safeActiveFillIndex}
                assets={assets}
                onSelectIndex={(idx) => setActiveFillIndex(idx)}
                onAddFill={addFillLayer}
                onToggleVisibility={(idx) => {
                  const next = currentFills.map((p, i) =>
                    i === idx ? { ...p, visible: p.visible === false ? true : false } : p,
                  );
                  commitFillsStack(next, true);
                }}
                onMoveFill={(idx, dir) => {
                  const target = idx + dir;
                  if (target < 0 || target >= currentFills.length) return;
                  const next = [...currentFills];
                  const [moved] = next.splice(idx, 1);
                  next.splice(target, 0, moved);
                  setActiveFillIndex(target);
                  commitFillsStack(next, true);
                }}
                onRemoveFill={(idx) => {
                  const next = currentFills.filter((_, i) => i !== idx);
                  setActiveFillIndex(Math.max(0, Math.min(safeActiveFillIndex, next.length - 1)));
                  commitFillsStack(next, true);
                }}
              />
              <div class="folio-mini-seg folio-fill-type-seg" role="group" aria-label="Fill type">
                <button
                  type="button"
                  data-testid="fill-type-solid"
                  class={`folio-mini-seg-btn${fillKind === 'solid' ? ' is-active' : ''}`}
                  onClick={() => switchFillKind('solid')}
                >
                  Solid
                </button>
                <button
                  type="button"
                  data-testid="fill-type-linear"
                  class={`folio-mini-seg-btn${fillKind === 'linear-gradient' ? ' is-active' : ''}`}
                  onClick={() => switchFillKind('linear-gradient')}
                >
                  Linear
                </button>
                <button
                  type="button"
                  data-testid="fill-type-radial"
                  class={`folio-mini-seg-btn${fillKind === 'radial-gradient' ? ' is-active' : ''}`}
                  onClick={() => switchFillKind('radial-gradient')}
                >
                  Radial
                </button>
                <button
                  type="button"
                  data-testid="fill-type-image"
                  class={`folio-mini-seg-btn${fillKind === 'image' ? ' is-active' : ''}`}
                  onClick={() => switchFillKind('image')}
                >
                  Image
                </button>
                <button
                  type="button"
                  data-testid="fill-type-video"
                  class={`folio-mini-seg-btn${fillKind === 'video' ? ' is-active' : ''}`}
                  onClick={() => switchFillKind('video')}
                >
                  Video
                </button>
              </div>
            </>
          )}

          {fillKind === 'solid' || isPseudoState || isText ? (
            <>
              <div class="folio-color-row">
                <input
                  class="color-swatch"
                  type="color"
                  aria-label="Fill color picker"
                  value={parsedActiveSolid.hex}
                  onInput={(event) => {
                    const isLegacyNone = activeSolidColor.trim().toLowerCase() === 'transparent' || activeSolidColor.trim().toLowerCase() === 'none';
                    const alpha = isLegacyNone ? 1 : parsedActiveSolid.alpha;
                    commitFillColor(formatColorWithAlpha(event.currentTarget.value, alpha), false);
                  }}
                  onPointerUp={onCommitEdit}
                  onBlur={onCommitEdit}
                />
                <input
                  class="folio-color-paste-input"
                  type="text"
                  aria-label="Fill hex or CSS color"
                  placeholder="#00E5FF / rgba(...) / var(--...)"
                  value={fillPasteDraft ?? activeSolidColor}
                  onFocus={(e) => setFillPasteDraft(e.currentTarget.value)}
                  onInput={(e) => setFillPasteDraft(e.currentTarget.value)}
                  onBlur={(e) => {
                    const val = e.currentTarget.value.trim();
                    setFillPasteDraft(null);
                    if (val && isSafeCssColorString(val)) {
                      commitFillColor(val, true);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const val = e.currentTarget.value.trim();
                      setFillPasteDraft(null);
                      if (val && isSafeCssColorString(val)) {
                        commitFillColor(val, true);
                      }
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      setFillPasteDraft(null);
                      e.currentTarget.blur();
                    }
                  }}
                />
              </div>

              <div class="folio-slider-inline-row">
                <span class="folio-mini-label">Fill Opacity</span>
                <input
                  class="folio-range-slider"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  aria-label="Fill opacity slider"
                  value={Math.round(parsedActiveSolid.alpha * 100)}
                  onInput={(event) => {
                    const pct = Math.min(100, Math.max(0, Number(event.currentTarget.value))) / 100;
                    commitFillColor(formatColorWithAlpha(parsedActiveSolid.hex, pct), false);
                  }}
                  onPointerUp={onCommitEdit}
                  onKeyUp={onCommitEdit}
                  onBlur={onCommitEdit}
                />
                <span class="folio-slider-readout">{`${Math.round(parsedActiveSolid.alpha * 100)}%`}</span>
              </div>

              {!isPseudoState && hasFillToken && (
                <span class="folio-context-pill" title="Bound to a color design token in Advanced">
                  Token Bound (edit in Advanced)
                </span>
              )}
            </>
          ) : activeMediaFill ? (
            <MediaFillControls
              paint={activeMediaFill}
              assets={assets ?? []}
              onChange={(nextPaint, commit) => updateActiveFill(nextPaint, commit)}
              onCommitEdit={onCommitEdit}
              onUploadMediaAsset={onUploadMediaAsset}
              onImportStockMedia={onImportStockMedia}
            />
          ) : activeGradient ? (
            <div class="folio-gradient-box">
              {activeGradient.type === 'linear-gradient' && (() => {
                const transitionStyle = detectLinearGradientTransitionStyle(activeGradient.stops);
                return (
                  <>
                    <div class="folio-prop-header-row">
                      <span class="folio-mini-label">Color Transition</span>
                      <div class="folio-mini-seg" role="group" aria-label="Gradient transition style">
                        <button
                          type="button"
                          data-testid="gradient-transition-linear"
                          class={`folio-mini-seg-btn${transitionStyle === 'linear' ? ' is-active' : ''}`}
                          aria-pressed={transitionStyle === 'linear'}
                          onClick={() => {
                            updateGradient((g) =>
                              g.type === 'linear-gradient'
                                ? convertLinearGradientTransitionStyle(g, 'linear')
                                : g,
                            );
                          }}
                        >
                          Linear
                        </button>
                        <button
                          type="button"
                          data-testid="gradient-transition-hard"
                          class={`folio-mini-seg-btn${transitionStyle === 'hard' ? ' is-active' : ''}`}
                          aria-pressed={transitionStyle === 'hard'}
                          onClick={() => {
                            updateGradient((g) =>
                              g.type === 'linear-gradient'
                                ? convertLinearGradientTransitionStyle(g, 'hard')
                                : g,
                            );
                          }}
                        >
                          Sharp Split
                        </button>
                      </div>
                    </div>
                    <NumericUnitInput
                      label="Angle"
                      ariaLabel="Gradient angle"
                      value={Math.round(activeGradient.angle)}
                      unit="deg"
                      units={['deg']}
                      min={0}
                      max={360}
                      step={15}
                      presets={[
                        { label: '0 deg', value: 0, unit: 'deg' },
                        { label: '90 deg', value: 90, unit: 'deg' },
                        { label: '135 deg', value: 135, unit: 'deg' },
                        { label: '180 deg', value: 180, unit: 'deg' },
                      ]}
                      onChange={(res) => {
                        updateGradient((g) =>
                          g.type === 'linear-gradient'
                            ? { ...g, angle: ((res.value % 360) + 360) % 360 }
                            : g,
                        );
                      }}
                    />
                  </>
                );
              })()}
              <div class="folio-gradient-stops">
                {activeGradient.stops.map((stop, idx) => (
                  <div key={`stop-${idx}`} class="folio-gradient-stop-row">
                    <input
                      class="color-swatch"
                      type="color"
                      aria-label={`Gradient stop ${idx + 1} color`}
                      value={parseColorWithAlpha(stop.color, '#00E5FF').hex}
                      onInput={(e) => {
                        const nextColor = e.currentTarget.value;
                        updateGradient((g) => ({
                          ...g,
                          stops: g.stops.map((s, sIdx) => (sIdx === idx ? { ...s, color: nextColor } : s)),
                        }));
                      }}
                    />
                    <NumericUnitInput
                      label={`S${idx + 1}`}
                      ariaLabel={`Gradient stop ${idx + 1} position`}
                      value={Math.round(stop.offset * 100)}
                      unit="%"
                      units={['%']}
                      min={0}
                      max={100}
                      step={5}
                      onChange={(res) => {
                        updateGradient((g) => ({
                          ...g,
                          stops: g.stops.map((s, sIdx) =>
                            sIdx === idx ? { ...s, offset: Math.max(0, Math.min(1, res.value / 100)) } : s,
                          ),
                        }));
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* BORDER / STROKE */}
      {supportsBorder && (
        <div class="folio-prop-group">
          <div class="folio-prop-header-row">
            <span class="folio-prop-label">
              {isPseudoState && (activeStateOverride?.stroke !== undefined || activeStateOverride?.strokeWidth !== undefined) && (
                <span class="folio-override-dot" aria-hidden="true" />
              )}
              Border &amp; Stroke
            </span>
            <div class="folio-inline-actions">
              {supportsPerSideBorder && !isPseudoState && (
                <div class="folio-mini-seg" role="group" aria-label="Border side mode">
                  <button
                    type="button"
                    class={`folio-mini-seg-btn${borderMode === 'all' ? ' is-active' : ''}`}
                    onClick={() => {
                      setBorderMode('all');
                      if (selectedNode.style.borderSides) {
                        onUpdateSelectedStyle({ borderSides: undefined });
                        onCommitEdit();
                      }
                    }}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    class={`folio-mini-seg-btn${borderMode === 'per-side' ? ' is-active' : ''}`}
                    onClick={() => {
                      setBorderMode('per-side');
                      if (!selectedNode.style.borderSides && rawStrokeWidth > 0 && !isTransparentColor(rawStroke)) {
                        const base: BorderSideStyle = {
                          width: rawStrokeWidth,
                          widthUnit: strokeWidthUnit,
                          color: rawStroke,
                          style: strokeStyle,
                        };
                        onUpdateSelectedStyle({
                          borderSides: { top: base, right: base, bottom: base, left: base },
                        });
                        onCommitEdit();
                      }
                    }}
                  >
                    Sides
                  </button>
                </div>
              )}
            </div>
          </div>

          {borderMode === 'per-side' && supportsPerSideBorder && !isPseudoState ? (
            <div class="folio-perside-box">
              <div class="folio-seg-4" role="group" aria-label="Select border side">
                {BORDER_SIDES.map((s) => {
                  const hasSide = Boolean(currentBorderSides[s.key] && (currentBorderSides[s.key]?.width ?? 0) > 0);
                  return (
                    <button
                      key={s.key}
                      type="button"
                      class={`folio-seg-btn${activeSide === s.key ? ' is-active' : ''}${hasSide ? ' has-side-val' : ''}`}
                      onClick={() => setActiveSide(s.key)}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
              <div class="folio-two-col">
                <NumericUnitInput
                  label={activeSide.slice(0, 1).toUpperCase()}
                  ariaLabel={`Border ${activeSide} width`}
                  value={activeSideCfg.width}
                  unit={activeSideCfg.widthUnit ?? 'px'}
                  units={['px', 'rem', 'em']}
                  presets={BORDER_WIDTH_PRESETS}
                  min={0}
                  max={64}
                  step={1}
                  onChange={(res) => {
                    updateSideBorder(activeSide, {
                      width: res.value,
                      widthUnit: res.unit as CssLengthUnit,
                      color: isTransparentColor(activeSideCfg.color) ? '#4A5568' : activeSideCfg.color,
                    });
                  }}
                />
                <select
                  class="select-field"
                  aria-label={`Border ${activeSide} style`}
                  value={activeSideCfg.style ?? 'solid'}
                  onChange={(e) => updateSideBorder(activeSide, { style: e.currentTarget.value as BorderLineStyle })}
                >
                  <option value="solid">Solid</option>
                  <option value="dashed">Dashed</option>
                  <option value="dotted">Dotted</option>
                </select>
              </div>
              <div class="folio-color-row">
                <input
                  class="color-swatch"
                  type="color"
                  aria-label={`Border ${activeSide} color`}
                  value={parseColorWithAlpha(activeSideCfg.color, '#4A5568').hex}
                  onInput={(e) => updateSideBorder(activeSide, { color: e.currentTarget.value, width: Math.max(1, activeSideCfg.width) })}
                />
                <button
                  type="button"
                  class="folio-chip-btn"
                  onClick={() => updateSideBorder(activeSide, { width: 0 })}
                >
                  Clear {activeSide}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div class="folio-color-row">
                <input
                  class="color-swatch"
                  type="color"
                  aria-label="Border color picker"
                  value={parsedStroke.hex}
                  onInput={(event) => {
                    const alpha = strokeIsLegacyKeyword ? 1 : parsedStroke.alpha;
                    commitStrokeColor(formatColorWithAlpha(event.currentTarget.value, alpha), false);
                  }}
                  onPointerUp={onCommitEdit}
                  onBlur={onCommitEdit}
                />
                <input
                  class="folio-color-paste-input"
                  type="text"
                  aria-label="Border hex or CSS color"
                  placeholder="#4A5568 / rgba(...)"
                  value={strokePasteDraft ?? (strokeIsLegacyKeyword ? formatColorWithAlpha(parsedStroke.hex, 0) : rawStroke)}
                  onFocus={(e) => setStrokePasteDraft(e.currentTarget.value)}
                  onInput={(e) => setStrokePasteDraft(e.currentTarget.value)}
                  onBlur={(e) => {
                    const val = e.currentTarget.value.trim();
                    setStrokePasteDraft(null);
                    if (val && isSafeCssColorString(val)) {
                      if (isPseudoState) updatePseudoOverride({ stroke: val });
                      else {
                        onUpdateSelectedStyle({
                          stroke: val,
                          strokeWidth: Math.max(1, rawStrokeWidth),
                        });
                        onCommitEdit();
                      }
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      setStrokePasteDraft(null);
                      e.currentTarget.blur();
                    }
                  }}
                />
              </div>

              <div class="folio-slider-inline-row">
                <span class="folio-mini-label">Stroke Opacity</span>
                <input
                  class="folio-range-slider"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  aria-label="Stroke opacity slider"
                  value={strokeAlphaPct}
                  onInput={(event) => {
                    const pct = Math.min(100, Math.max(0, Number(event.currentTarget.value))) / 100;
                    commitStrokeColor(formatColorWithAlpha(parsedStroke.hex, pct), false);
                  }}
                  onPointerUp={onCommitEdit}
                  onKeyUp={onCommitEdit}
                  onBlur={onCommitEdit}
                />
                <span class="folio-slider-readout">{`${strokeAlphaPct}%`}</span>
              </div>

              <div class="folio-two-col">
                <NumericUnitInput
                  label="W"
                  ariaLabel="Border width"
                  value={rawStrokeWidth}
                  unit={strokeWidthUnit}
                  units={['px', 'rem', 'em']}
                  presets={BORDER_WIDTH_PRESETS}
                  min={0}
                  max={64}
                  step={1}
                  hasOverrideDot={isPseudoState && activeStateOverride?.strokeWidth !== undefined}
                  onChange={(res) => {
                    if (isPseudoState) {
                      updatePseudoOverride({ strokeWidth: res.value });
                    } else {
                      onUpdateSelectedStyle({
                        strokeWidth: res.value,
                        ...(isShape || isImage ? { strokeWidthUnit: res.unit as CssLengthUnit } : {}),
                        ...(res.value > 0 && isTransparentColor(rawStroke) ? { stroke: '#4A5568' } : {}),
                      });
                      onCommitEdit();
                    }
                  }}
                />
                {!isPseudoState && (
                  <select
                    class="select-field"
                    aria-label="Border line style"
                    value={strokeStyle}
                    onChange={(event) => {
                      const nextStyle = event.currentTarget.value as BorderLineStyle;
                      onUpdateSelectedStyle({
                        ...(isShape || isImage ? { strokeStyle: nextStyle } : {}),
                        ...(isShape || isPath ? { strokeDasharray: STROKE_STYLE_DASH[nextStyle] } : {}),
                      });
                      onCommitEdit();
                    }}
                  >
                    <option value="solid">Solid</option>
                    <option value="dashed">Dashed</option>
                    <option value="dotted">Dotted</option>
                  </select>
                )}
              </div>

              {(isShape || isPath) && !isPseudoState && (
                <div class="folio-seg-3" role="group" aria-label="Stroke alignment">
                  {(['inside', 'center', 'outside'] as StrokeAlign[]).map((align) => (
                    <button
                      key={align}
                      type="button"
                      class={`folio-seg-btn${(selectedNode.style.strokeAlign ?? 'center') === align ? ' is-active' : ''}`}
                      onClick={() => {
                        onUpdateSelectedStyle({ strokeAlign: align });
                        onCommitEdit();
                      }}
                    >
                      {align === 'inside' ? 'Inside' : align === 'center' ? 'Center' : 'Outside'}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* CORNER RADIUS */}
      {supportsRadius && (
        <div class="folio-prop-group">
          <div class="folio-prop-header-row">
            <span class="folio-prop-label">
              {isPseudoState && activeStateOverride?.radius !== undefined && (
                <span class="folio-override-dot" aria-hidden="true" />
              )}
              Corner Radius
            </span>
            {!isPseudoState && (
              <div class="folio-inline-actions">
                {(currentRadius > 0 || Boolean(selectedNode.style.cornerRadii)) && (
                  <button
                    type="button"
                    class="folio-chip-btn"
                    title="Reset corner radius to 0"
                    onClick={() => {
                      setRadiusMode('uniform');
                      onUpdateSelectedStyle({ radius: 0, cornerRadii: undefined });
                      onCommitEdit();
                    }}
                  >
                    Reset
                  </button>
                )}
                <div class="folio-mini-seg" role="group" aria-label="Corner radius mode">
                  <button
                    type="button"
                    class={`folio-mini-seg-btn${radiusMode === 'uniform' ? ' is-active' : ''}`}
                    onClick={() => {
                      setRadiusMode('uniform');
                      if (selectedNode.style.cornerRadii) {
                        onUpdateSelectedStyle({
                          radius: currentCornerRadii.topLeft,
                          cornerRadii: undefined,
                        });
                        onCommitEdit();
                      }
                    }}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    class={`folio-mini-seg-btn${radiusMode === 'per-corner' ? ' is-active' : ''}`}
                    onClick={() => {
                      setRadiusMode('per-corner');
                      if (!selectedNode.style.cornerRadii) {
                        onUpdateSelectedStyle({
                          cornerRadii: {
                            topLeft: currentRadius,
                            topRight: currentRadius,
                            bottomRight: currentRadius,
                            bottomLeft: currentRadius,
                          },
                        });
                        onCommitEdit();
                      }
                    }}
                  >
                    4 Corners
                  </button>
                </div>
              </div>
            )}
          </div>

          {radiusMode === 'per-corner' && !isPseudoState ? (
            <div class="folio-two-col">
              {(
                [
                  ['topLeft', 'TL', 'tl'],
                  ['topRight', 'TR', 'tr'],
                  ['bottomRight', 'BR', 'br'],
                  ['bottomLeft', 'BL', 'bl'],
                ] as const
              ).map(([cornerKey, shortLabel, testKey]) => (
                <div key={cornerKey} data-testid={`corner-radius-${testKey}`}>
                  <NumericUnitInput
                    label={shortLabel}
                    ariaLabel={`Corner radius ${shortLabel}`}
                    value={currentCornerRadii[cornerKey]}
                    unit={currentRadiusUnit}
                    units={['px', '%', 'rem']}
                    min={0}
                    max={9999}
                    step={2}
                    onChange={(res) => {
                      const nextCorners: CornerRadiiConfig = {
                        ...currentCornerRadii,
                        [cornerKey]: res.value,
                      };
                      onUpdateSelectedStyle({
                        cornerRadii: nextCorners,
                        radius: nextCorners.topLeft,
                        radiusUnit: res.unit as CssLengthUnit,
                      });
                      onCommitEdit();
                    }}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div data-testid="corner-radius-all">
              <NumericUnitInput
                label="R"
                ariaLabel="Corner radius"
                value={currentRadius}
                unit={currentRadiusUnit}
                units={['px', '%', 'rem']}
                presets={RADIUS_PRESETS}
                min={0}
                max={9999}
                step={2}
                hasOverrideDot={isPseudoState && activeStateOverride?.radius !== undefined}
                onChange={(res) => {
                  if (isPseudoState) {
                    updatePseudoOverride({ radius: res.value });
                  } else {
                    onUpdateSelectedStyle({
                      radius: res.value,
                      radiusUnit: res.unit as CssLengthUnit,
                      cornerRadii: undefined,
                    });
                    onCommitEdit();
                  }
                }}
              />
            </div>
          )}

          {!isPseudoState && hasRadiusToken && (
            <span class="folio-context-pill" title="Bound to a radius design token in Advanced">
              Token Bound (edit in Advanced)
            </span>
          )}
        </div>
      )}

      {/* TRIM PATH CONTROLS (PATH NODES ONLY) */}
      {isPath && !isPseudoState && (() => {
        const trimStart = selectedNode.style.trimStart ?? 0;
        const trimEnd = selectedNode.style.trimEnd ?? 100;
        const trimOffset = selectedNode.style.trimOffset ?? 0;
        const trimMode: TrimPathMode = selectedNode.style.trimMode ?? 'simultaneous';
        const isTrimCustomized =
          trimStart !== 0 || trimEnd !== 100 || trimOffset !== 0 || trimMode !== 'simultaneous';

        return (
          <div class="folio-prop-group" data-testid="path-trim-section">
            <div class="folio-prop-header-row">
              <span class="folio-prop-label">Trim Path</span>
              {isTrimCustomized && (
                <button
                  type="button"
                  class="folio-chip-btn"
                  data-testid="path-trim-reset-btn"
                  title="Reset trim path to full stroke (0% – 100%)"
                  onClick={() => {
                    onUpdateSelectedStyle({
                      trimStart: 0,
                      trimEnd: 100,
                      trimOffset: 0,
                      trimMode: 'simultaneous',
                    });
                    onCommitEdit();
                  }}
                >
                  Reset
                </button>
              )}
            </div>
            <div class="folio-two-col">
              <NumericUnitInput
                label="Start"
                ariaLabel="Trim Path Start"
                value={trimStart}
                unit="%"
                units={['%']}
                min={0}
                max={100}
                step={2}
                onPreview={(res) => onUpdateSelectedStyle({ trimStart: res.value })}
                onChange={(res) => {
                  onUpdateSelectedStyle({ trimStart: res.value });
                  onCommitEdit();
                }}
              />
              <NumericUnitInput
                label="End"
                ariaLabel="Trim Path End"
                value={trimEnd}
                unit="%"
                units={['%']}
                min={0}
                max={100}
                step={2}
                onPreview={(res) => onUpdateSelectedStyle({ trimEnd: res.value })}
                onChange={(res) => {
                  onUpdateSelectedStyle({ trimEnd: res.value });
                  onCommitEdit();
                }}
              />
            </div>
            <div class="folio-two-col">
              <NumericUnitInput
                label="Off"
                ariaLabel="Trim Path Offset"
                value={trimOffset}
                unit="%"
                units={['%']}
                min={-1000}
                max={1000}
                step={5}
                allowNegative
                onPreview={(res) => onUpdateSelectedStyle({ trimOffset: res.value })}
                onChange={(res) => {
                  onUpdateSelectedStyle({ trimOffset: res.value });
                  onCommitEdit();
                }}
              />
              <div class="folio-mini-seg" role="group" aria-label="Trim Path mode">
                {(
                  [
                    { id: 'simultaneous', label: 'Simul' },
                    { id: 'sequential', label: 'Seq' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    class={`folio-mini-seg-btn${trimMode === opt.id ? ' is-active' : ''}`}
                    aria-pressed={trimMode === opt.id}
                    onClick={() => {
                      onUpdateSelectedStyle({ trimMode: opt.id });
                      onCommitEdit();
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        );
      })()}

      {/* PER-CORNER POINT ROUNDING FOR ALL VECTOR / POLYGON / TRIANGLE / STAR / BOOLEAN SHAPES */}
      {isPath && !isPseudoState && selectedNode.points.length >= 2 && (() => {
        const editablePoints = selectedNode.points.slice(0, 12);
        const cornerValues = selectedNode.points.map((pt) => pt.cornerRadius ?? 0);
        const avgCorner = cornerValues.length > 0
          ? Math.round((cornerValues.reduce((sum, v) => sum + v, 0) / cornerValues.length) * 10) / 10
          : 0;
        const maxCorner = Math.max(0, ...cornerValues);
        return (
          <div class="folio-prop-group" data-testid="path-corner-rounding-section">
            <div class="folio-prop-header-row">
              <span class="folio-prop-label">Corner Points</span>
              {maxCorner > 0 && (
                <button
                  type="button"
                  class="folio-chip-btn"
                  title="Reset all corner point radii to 0"
                  onClick={() => {
                    const next = setAllPathCornerRadii(selectedNode, 0);
                    onUpdateSelected({ points: next.points, subpaths: next.subpaths });
                    onCommitEdit();
                  }}
                >
                  Reset
                </button>
              )}
            </div>
            <div data-testid="path-corner-radius-all">
              <NumericUnitInput
                label="All"
                ariaLabel="All corner points radius"
                value={avgCorner}
                unit="px"
                units={['px']}
                presets={[
                  { label: 'Sharp (0)', value: 0, unit: 'px' },
                  { label: 'Soft (8)', value: 8, unit: 'px' },
                  { label: 'Round (18)', value: 18, unit: 'px' },
                  { label: 'Smooth (32)', value: 32, unit: 'px' },
                ]}
                min={0}
                max={400}
                step={2}
                onChange={(res) => {
                  const next = setAllPathCornerRadii(selectedNode, res.value);
                  onUpdateSelected({ points: next.points, subpaths: next.subpaths });
                  onCommitEdit();
                }}
              />
            </div>
            <div class="folio-path-corners-grid">
              {editablePoints.map((pt, idx) => (
                <div key={`corner-pt-${idx}`} data-testid={`corner-point-radius-${idx}`}>
                  <NumericUnitInput
                    label={`P${idx + 1}`}
                    ariaLabel={`Corner point ${idx + 1} radius`}
                    value={Math.round((pt.cornerRadius ?? 0) * 10) / 10}
                    unit="px"
                    units={['px']}
                    min={0}
                    max={400}
                    step={2}
                    onChange={(res) => {
                      const next = setAnchorCornerRadius(selectedNode, idx, res.value);
                      onUpdateSelected({ points: next.points, subpaths: next.subpaths });
                      onCommitEdit();
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* ELLIPSE CORNER ROUNDING CONVERSION */}
      {selectedNode.type === 'ellipse' && !isPseudoState && onConvertToPath && (
        <div class="folio-prop-group" data-testid="ellipse-corner-rounding-section">
          <span class="folio-prop-label">Corner Points</span>
          <button
            type="button"
            class="folio-chip-btn"
            data-testid="ellipse-edit-corners-btn"
            title="Convert ellipse into editable vector corner points to round or reshape vertices"
            onClick={onConvertToPath}
          >
            Edit / Round Corner Points
          </button>
        </div>
      )}
    </div>
  );
}
