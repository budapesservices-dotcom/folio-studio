import type { AssetReference, FillPaint } from '../../../core/document/types';

export interface FillStackManagerProps {
  fills: readonly FillPaint[];
  activeFillIndex: number;
  assets?: readonly AssetReference[];
  onSelectIndex: (index: number) => void;
  onAddFill: (kind: FillPaint['type']) => void;
  onToggleVisibility: (index: number) => void;
  onMoveFill: (index: number, direction: -1 | 1) => void;
  onRemoveFill: (index: number) => void;
}

function describeFillLayer(
  paint: FillPaint,
  assetById: ReadonlyMap<string, AssetReference>,
): { label: string; swatchStyle: Record<string, string>; tag: string } {
  if (paint.type === 'solid') {
    return {
      label: paint.color.toUpperCase(),
      swatchStyle: { background: paint.color },
      tag: 'Solid',
    };
  }
  if (paint.type === 'linear-gradient') {
    const c0 = paint.stops[0]?.color ?? '#6366F1';
    const c1 = paint.stops[paint.stops.length - 1]?.color ?? '#22D3EE';
    return {
      label: `Linear ${Math.round(paint.angle)}°`,
      swatchStyle: { background: `linear-gradient(${paint.angle}deg, ${c0}, ${c1})` },
      tag: 'Linear',
    };
  }
  if (paint.type === 'radial-gradient') {
    const c0 = paint.stops[0]?.color ?? '#6366F1';
    const c1 = paint.stops[paint.stops.length - 1]?.color ?? '#22D3EE';
    return {
      label: 'Radial Gradient',
      swatchStyle: { background: `radial-gradient(circle, ${c0}, ${c1})` },
      tag: 'Radial',
    };
  }
  const linked = paint.assetId ? assetById.get(paint.assetId) : undefined;
  const sourceLabel = linked?.name ?? (paint.url ? 'External URL' : 'No source');
  return {
    label: sourceLabel,
    swatchStyle: {
      background:
        paint.type === 'video'
          ? 'linear-gradient(135deg, #4338CA, #7C3AED)'
          : 'linear-gradient(135deg, #0F766E, #0284C7)',
    },
    tag: paint.type === 'video' ? 'Video' : 'Image',
  };
}

export function FillStackManager({
  fills,
  activeFillIndex,
  assets,
  onSelectIndex,
  onAddFill,
  onToggleVisibility,
  onMoveFill,
  onRemoveFill,
}: FillStackManagerProps) {
  const assetById = new Map((assets ?? []).map((asset) => [asset.id, asset]));

  return (
    <div class="folio-fill-stack" data-testid="fill-stack-manager">
      <div class="folio-fill-stack-toolbar">
        <span class="folio-mini-label">Fill Layers ({fills.length})</span>
        <div class="folio-fill-stack-add-btns">
          <button
            type="button"
            class="folio-mini-btn"
            title="Add solid overlay layer"
            onClick={() => onAddFill('solid')}
          >
            + Solid
          </button>
          <button
            type="button"
            class="folio-mini-btn"
            title="Add gradient overlay layer"
            onClick={() => onAddFill('linear-gradient')}
          >
            + Grad
          </button>
          <button
            type="button"
            class="folio-mini-btn"
            title="Add image fill layer"
            onClick={() => onAddFill('image')}
          >
            + Img
          </button>
          <button
            type="button"
            class="folio-mini-btn"
            title="Add video fill layer"
            onClick={() => onAddFill('video')}
          >
            + Vid
          </button>
        </div>
      </div>

      {fills.length > 1 && (
        <div class="folio-fill-stack-list" role="listbox" aria-label="Fill layers">
          {fills.map((paint, index) => {
            const info = describeFillLayer(paint, assetById);
            const isSelected = index === activeFillIndex;
            const isHidden = paint.visible === false;
            return (
              <div
                key={paint.id}
                role="option"
                aria-selected={isSelected}
                class={`folio-fill-stack-row${isSelected ? ' is-selected' : ''}${isHidden ? ' is-hidden' : ''}`}
                onClick={() => onSelectIndex(index)}
              >
                <span class="folio-fill-stack-swatch" style={info.swatchStyle} />
                <span class="folio-fill-stack-tag">{info.tag}</span>
                <span class="folio-fill-stack-name" title={info.label}>{info.label}</span>
                <span class="folio-fill-stack-opacity">{Math.round((paint.opacity ?? 1) * 100)}%</span>
                <div
                  class="folio-fill-stack-row-actions"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    class="folio-mini-icon-btn"
                    title={isHidden ? 'Show fill layer' : 'Hide fill layer'}
                    aria-label={isHidden ? `Show fill layer ${index + 1}` : `Hide fill layer ${index + 1}`}
                    onClick={() => onToggleVisibility(index)}
                  >
                    {isHidden ? '○' : '●'}
                  </button>
                  <button
                    type="button"
                    class="folio-mini-icon-btn"
                    title="Move fill down"
                    aria-label={`Move fill layer ${index + 1} down`}
                    disabled={index === 0}
                    onClick={() => onMoveFill(index, -1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    class="folio-mini-icon-btn"
                    title="Move fill up"
                    aria-label={`Move fill layer ${index + 1} up`}
                    disabled={index === fills.length - 1}
                    onClick={() => onMoveFill(index, 1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    class="folio-mini-icon-btn"
                    title="Remove fill layer"
                    aria-label={`Remove fill layer ${index + 1}`}
                    onClick={() => onRemoveFill(index)}
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
