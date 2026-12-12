/**
 * Left node catalog search & category palette sidebar for NodeLogicWorkspace.
 */

import { useMemo } from 'preact/hooks';
import type { BuiltInLogicNodeType, LogicNodeCategory } from '../../engines/prototype';
import { LOGIC_CATALOG_LIST } from './nodeLogicGraphHelpers';
import { CATEGORY_FILTER_OPTIONS, CATEGORY_MARKERS } from './nodeLogicWorkspaceTypes';

export interface NodeLogicPaletteProps {
  readonly paletteCategory: 'all' | LogicNodeCategory;
  readonly paletteSearch: string;
  readonly onChangeCategory: (category: 'all' | LogicNodeCategory) => void;
  readonly onChangeSearch: (query: string) => void;
  readonly onAddNode: (type: BuiltInLogicNodeType) => void;
  readonly sharedSidebar?: boolean;
}

export function NodeLogicPalette({
  paletteCategory,
  paletteSearch,
  onChangeCategory,
  onChangeSearch,
  onAddNode,
  sharedSidebar = false,
}: NodeLogicPaletteProps) {
  const filteredCatalog = useMemo(() => {
    const query = paletteSearch.trim().toLowerCase();
    return LOGIC_CATALOG_LIST.filter((item) => {
      if (paletteCategory !== 'all' && item.category !== paletteCategory) return false;
      if (!query) return true;
      return (
        item.label.toLowerCase().includes(query)
        || item.type.toLowerCase().includes(query)
        || item.description.toLowerCase().includes(query)
      );
    });
  }, [paletteCategory, paletteSearch]);

  return (
    <aside class={'nl-palette' + (sharedSidebar ? ' nl-palette-shared-sidebar' : '')} aria-label="Node catalog" data-testid="node-logic-palette">
      <div class="nl-palette-search-wrap">
        <input
          class="nl-input"
          type="search"
          aria-label="Search logic nodes"
          placeholder={`Filter ${LOGIC_CATALOG_LIST.length} nodes…`}
          value={paletteSearch}
          onInput={(event) => onChangeSearch(event.currentTarget.value)}
        />
      </div>
      <div class="nl-palette-filters" role="group" aria-label="Filter nodes by category">
        {CATEGORY_FILTER_OPTIONS.map((cat) => (
          <button
            key={cat.id}
            type="button"
            class={`nl-cat-btn ${paletteCategory === cat.id ? 'is-active' : ''}`}
            aria-pressed={paletteCategory === cat.id}
            onClick={() => onChangeCategory(cat.id)}
          >
            {cat.label}
          </button>
        ))}
      </div>
      <div class="nl-palette-list">
        {filteredCatalog.map((item) => {
          const marker = CATEGORY_MARKERS[item.category];
          return (
            <button
              key={item.type}
              type="button"
              class={`nl-palette-item nl-cat-${item.category}`}
              title={item.description}
              onClick={() => onAddNode(item.type)}
            >
              <span class="nl-palette-marker" aria-hidden="true">{marker.glyph}</span>
              <span class="nl-palette-copy">
                <strong>{item.label}</strong>
                <span>{item.paletteSubtitle ?? marker.label}</span>
              </span>
              <span class="nl-palette-plus" aria-hidden="true">+</span>
            </button>
          );
        })}
        {filteredCatalog.length === 0 && (
          <div class="nl-palette-empty">No matching logic nodes.</div>
        )}
      </div>
    </aside>
  );
}
