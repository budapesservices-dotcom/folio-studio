import type { ComponentChildren } from 'preact';
import { memo } from 'preact/compat';
import { useRef } from 'preact/hooks';

export interface InspectorAccordionSectionProps {
  id: string;
  title: string;
  badge?: string;
  isOpen: boolean;
  onToggle: (id: string) => void;
  children: ComponentChildren;
}

interface InspectorAccordionSectionInnerProps {
  id: string;
  title: string;
  badge?: string;
  isOpen: boolean;
  onToggleRef: { current: (id: string) => void };
  children: ComponentChildren;
}

const InspectorAccordionSectionInner = memo(
  function InspectorAccordionSectionInner({
    id,
    title,
    badge,
    isOpen,
    onToggleRef,
    children,
  }: InspectorAccordionSectionInnerProps) {
    return (
      <section
        class={`inspector-accordion${isOpen ? ' is-open' : ''}`}
        data-accordion-id={id}
      >
        <button
          type="button"
          class="inspector-accordion-header"
          aria-expanded={isOpen}
          aria-controls={`inspector-accordion-body-${id}`}
          onClick={() => onToggleRef.current(id)}
        >
          <span class="inspector-accordion-title-group">
            <svg
              class={`inspector-accordion-chevron${isOpen ? ' is-open' : ''}`}
              viewBox="0 0 12 12"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4.25 2.5L7.75 6L4.25 9.5"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span class="inspector-accordion-title">{title}</span>
          </span>
          {badge && <span class="inspector-accordion-badge">{badge}</span>}
        </button>
        {isOpen && (
          <div
            id={`inspector-accordion-body-${id}`}
            class="inspector-accordion-body"
          >
            {children}
          </div>
        )}
      </section>
    );
  },
  (prev, next) => {
    if (
      prev.id !== next.id ||
      prev.title !== next.title ||
      prev.badge !== next.badge ||
      prev.isOpen !== next.isOpen
    ) {
      return false;
    }
    if (!next.isOpen) return true;
    return prev.children === next.children;
  },
);

export function InspectorAccordionSection(props: InspectorAccordionSectionProps) {
  const onToggleRef = useRef(props.onToggle);
  onToggleRef.current = props.onToggle;
  return (
    <InspectorAccordionSectionInner
      id={props.id}
      title={props.title}
      badge={props.badge}
      isOpen={props.isOpen}
      onToggleRef={onToggleRef}
    >
      {props.isOpen ? props.children : null}
    </InspectorAccordionSectionInner>
  );
}

export interface InspectorAccordionToolbarProps {
  allExpanded: boolean;
  openCount: number;
  totalCount: number;
  onToggleAll: () => void;
}

const InspectorAccordionToolbarInner = memo(function InspectorAccordionToolbarInner({
  allExpanded,
  openCount,
  totalCount,
  onToggleAllRef,
}: {
  allExpanded: boolean;
  openCount: number;
  totalCount: number;
  onToggleAllRef: { current: () => void };
}) {
  return (
    <div class="inspector-accordion-toolbar">
      <span class="inspector-accordion-toolbar-meta">
        SECTIONS · {openCount}/{totalCount}
      </span>
      <button
        type="button"
        class="inspector-accordion-toggle-all"
        onClick={() => onToggleAllRef.current()}
        title={allExpanded ? 'Collapse all inspector sections' : 'Expand all inspector sections'}
      >
        {allExpanded ? 'Collapse All' : 'Expand All'}
      </button>
    </div>
  );
});

export function InspectorAccordionToolbar(props: InspectorAccordionToolbarProps) {
  const onToggleAllRef = useRef(props.onToggleAll);
  onToggleAllRef.current = props.onToggleAll;
  return (
    <InspectorAccordionToolbarInner
      allExpanded={props.allExpanded}
      openCount={props.openCount}
      totalCount={props.totalCount}
      onToggleAllRef={onToggleAllRef}
    />
  );
}
