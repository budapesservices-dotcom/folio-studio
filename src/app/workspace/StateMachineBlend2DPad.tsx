import type {
  AnimationBlend2DEntry,
  StateMachineNumberParameter,
} from '../../core/document/types';
import {
  BLEND2D_PAD_LAYOUT,
  projectBlend2DPoint,
  resolveBlend2DAxisBounds,
  unprojectBlend2DPoint,
} from './stateMachineBlend2DGeometry';

interface StateMachineBlend2DPadProps {
  entries: readonly AnimationBlend2DEntry[];
  parameterX: StateMachineNumberParameter;
  parameterY: StateMachineNumberParameter;
  clips: readonly { id: string; name: string }[];
  onMoveEntry: (entryId: string, point: { x: number; y: number }) => void;
}

interface Blend2DPointerEvent {
  currentTarget: SVGGElement;
  clientX: number;
  clientY: number;
  pointerId: number;
  buttons: number;
  preventDefault: () => void;
  stopPropagation: () => void;
}

interface Blend2DKeyboardEvent {
  currentTarget: SVGGElement;
  key: string;
  shiftKey: boolean;
  preventDefault: () => void;
}

function formatAxisValue(value: number): string {
  return Number(value.toFixed(2)).toString();
}

export function StateMachineBlend2DPad({
  entries,
  parameterX,
  parameterY,
  clips,
  onMoveEntry,
}: StateMachineBlend2DPadProps) {
  const xBounds = resolveBlend2DAxisBounds(parameterX);
  const yBounds = resolveBlend2DAxisBounds(parameterY);
  const plotWidth = BLEND2D_PAD_LAYOUT.width - BLEND2D_PAD_LAYOUT.left - BLEND2D_PAD_LAYOUT.right;
  const plotHeight = BLEND2D_PAD_LAYOUT.height - BLEND2D_PAD_LAYOUT.top - BLEND2D_PAD_LAYOUT.bottom;
  const axisY = BLEND2D_PAD_LAYOUT.top + plotHeight;
  const gridFractions = [0.25, 0.5, 0.75];

  const updateFromPointer = (
    entryId: string,
    event: Blend2DPointerEvent,
  ) => {
    const svg = event.currentTarget.ownerSVGElement;
    const rect = svg?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const svgX = (event.clientX - rect.left) * (BLEND2D_PAD_LAYOUT.width / rect.width);
    const svgY = (event.clientY - rect.top) * (BLEND2D_PAD_LAYOUT.height / rect.height);
    onMoveEntry(entryId, unprojectBlend2DPoint(svgX, svgY, parameterX, parameterY));
  };

  const handlePointerDown = (entryId: string) => (event: Blend2DPointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    updateFromPointer(entryId, event);
  };

  const handlePointerMove = (entryId: string) => (event: Blend2DPointerEvent) => {
    if (event.buttons !== 1) return;
    updateFromPointer(entryId, event);
  };

  const handlePointerUp = (event: Blend2DPointerEvent) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleKeyDown = (entry: AnimationBlend2DEntry) => (event: Blend2DKeyboardEvent) => {
    const stepX = (xBounds.max - xBounds.min) * (event.shiftKey ? 0.1 : 0.01);
    const stepY = (yBounds.max - yBounds.min) * (event.shiftKey ? 0.1 : 0.01);
    let x = entry.x;
    let y = entry.y;
    if (event.key === 'ArrowLeft') x -= stepX;
    else if (event.key === 'ArrowRight') x += stepX;
    else if (event.key === 'ArrowDown') y -= stepY;
    else if (event.key === 'ArrowUp') y += stepY;
    else return;
    event.preventDefault();
    x = Math.min(xBounds.max, Math.max(xBounds.min, x));
    y = Math.min(yBounds.max, Math.max(yBounds.min, y));
    onMoveEntry(entry.id, { x, y });
  };

  return (
    <div class="sm-blend2d-pad-wrap" data-testid="sm-blend2d-pad-wrap">
      <div class="sm-blend2d-pad-heading">
        <span>Blend Map</span>
        <span>Drag points · Arrow keys to nudge</span>
      </div>
      <svg
        class="sm-blend2d-pad"
        data-testid="sm-blend2d-pad"
        viewBox={`0 0 ${BLEND2D_PAD_LAYOUT.width} ${BLEND2D_PAD_LAYOUT.height}`}
        role="group"
        aria-label={`2D Blend Space map for ${parameterX.name} and ${parameterY.name}`}
      >
        <rect
          class="sm-blend2d-pad-background"
          x={BLEND2D_PAD_LAYOUT.left}
          y={BLEND2D_PAD_LAYOUT.top}
          width={plotWidth}
          height={plotHeight}
          rx="5"
        />
        {gridFractions.map((fraction) => {
          const x = BLEND2D_PAD_LAYOUT.left + plotWidth * fraction;
          const y = BLEND2D_PAD_LAYOUT.top + plotHeight * fraction;
          return (
            <g key={fraction} aria-hidden="true">
              <line class="sm-blend2d-pad-grid" x1={x} y1={BLEND2D_PAD_LAYOUT.top} x2={x} y2={axisY} />
              <line class="sm-blend2d-pad-grid" x1={BLEND2D_PAD_LAYOUT.left} y1={y} x2={BLEND2D_PAD_LAYOUT.left + plotWidth} y2={y} />
            </g>
          );
        })}
        <line class="sm-blend2d-pad-axis" x1={BLEND2D_PAD_LAYOUT.left} y1={axisY} x2={BLEND2D_PAD_LAYOUT.left + plotWidth} y2={axisY} />
        <line class="sm-blend2d-pad-axis" x1={BLEND2D_PAD_LAYOUT.left} y1={BLEND2D_PAD_LAYOUT.top} x2={BLEND2D_PAD_LAYOUT.left} y2={axisY} />
        <text class="sm-blend2d-pad-range" x={BLEND2D_PAD_LAYOUT.left} y={BLEND2D_PAD_LAYOUT.top - 5}>
          {formatAxisValue(yBounds.max)}
        </text>
        <text class="sm-blend2d-pad-range" x={BLEND2D_PAD_LAYOUT.left} y={BLEND2D_PAD_LAYOUT.height - 17}>
          {formatAxisValue(yBounds.min)}
        </text>
        <text class="sm-blend2d-pad-range" x={BLEND2D_PAD_LAYOUT.left} y={BLEND2D_PAD_LAYOUT.height - 4}>
          {parameterX.name} ({formatAxisValue(xBounds.min)}–{formatAxisValue(xBounds.max)})
        </text>
        <text
          class="sm-blend2d-pad-y-label"
          transform={`translate(10 ${BLEND2D_PAD_LAYOUT.top + plotHeight / 2}) rotate(-90)`}
          text-anchor="middle"
        >
          {parameterY.name}
        </text>
        {entries.map((entry, index) => {
          const point = projectBlend2DPoint(entry, parameterX, parameterY);
          const clipName = clips.find((clip) => clip.id === entry.clipId)?.name ?? entry.clipId;
          return (
            <g
              key={entry.id}
              class="sm-blend2d-pad-point"
              data-blend-point-id={entry.id}
              data-testid={`sm-blend2d-pad-point-${entry.id}`}
              role="button"
              tabIndex={0}
              aria-label={`${clipName}, X ${formatAxisValue(entry.x)}, Y ${formatAxisValue(entry.y)}`}
              onPointerDown={handlePointerDown(entry.id)}
              onPointerMove={handlePointerMove(entry.id)}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onKeyDown={handleKeyDown(entry)}
            >
              <circle class="sm-blend2d-pad-point-ring" cx={point.x} cy={point.y} r="9" />
              <circle class="sm-blend2d-pad-point-dot" cx={point.x} cy={point.y} r="5" />
              <text class="sm-blend2d-pad-point-index" x={point.x} y={point.y + 3}>
                {index + 1}
              </text>
              <text class="sm-blend2d-pad-point-name" x={point.x + 10} y={point.y - 9}>
                {clipName}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
