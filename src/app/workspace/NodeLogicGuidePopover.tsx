/**
 * Connection guide popover dialog for an inspected Node Logic card.
 */

import type { getLogicNodeGuide } from '../../engines/prototype';

export type NodeLogicGuideData = NonNullable<ReturnType<typeof getLogicNodeGuide>>;

export interface NodeLogicGuidePopoverProps {
  readonly guide: NodeLogicGuideData;
  readonly onClose: () => void;
}

export function NodeLogicGuidePopover({ guide, onClose }: NodeLogicGuidePopoverProps) {
  return (
    <div
      class="nl-node-guide-popover"
      role="dialog"
      aria-label={`${guide.label} connection guide`}
      data-testid="nl-node-guide-popover"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <div class="nl-guide-popover-header">
        <span class="nl-guide-popover-title">
          <svg class="nl-guide-bulb-svg" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M8 1.75a4.25 4.25 0 0 0-2.55 7.65c.44.33.8.95.8 1.55v.3h3.5v-.3c0-.6.36-1.22.8-1.55A4.25 4.25 0 0 0 8 1.75Z"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M6.25 13.1h3.5M6.9 14.5h2.2"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
          </svg>
          <strong>{guide.label}</strong>
          <span>Connection Guide</span>
        </span>
        <button
          type="button"
          class="nl-guide-popover-close"
          aria-label="Close connection guide"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <p class="nl-guide-role">{guide.roleSummary}</p>

      <div class="nl-guide-section">
        <div class="nl-guide-section-title">IN — Connects from</div>
        {guide.inHints.length === 0 ? (
          <p class="nl-guide-empty">Starting trigger / source node — no input wire required.</p>
        ) : (
          <ul class="nl-guide-port-list">
            {guide.inHints.map((hint) => (
              <li key={hint.portId} class="nl-guide-port-item">
                <span class={`nl-guide-port-tag nl-port-${hint.dataType}`}>
                  {hint.portLabel} · {hint.dataType}
                </span>
                <span class="nl-guide-port-text">{hint.summary}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div class="nl-guide-section">
        <div class="nl-guide-section-title">OUT — Connects to</div>
        {guide.outHints.length === 0 ? (
          <p class="nl-guide-empty">Terminal node — no outgoing port.</p>
        ) : (
          <ul class="nl-guide-port-list">
            {guide.outHints.map((hint) => (
              <li key={hint.portId} class="nl-guide-port-item">
                <span class={`nl-guide-port-tag nl-port-${hint.dataType}`}>
                  {hint.portLabel} · {hint.dataType}
                </span>
                <span class="nl-guide-port-text">{hint.summary}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div class="nl-guide-example">
        <span class="nl-guide-example-label">Example Flow</span>
        <span class="nl-guide-example-text">{guide.exampleFlow}</span>
      </div>
    </div>
  );
}
