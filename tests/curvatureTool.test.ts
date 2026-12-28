import { describe, expect, it } from 'vitest';
import {
  createInitialProject,
  createRectNode,
} from '../src/core/document/factory';
import { serializeProjectToFlopZip } from '../src/core/persistence/flopArchive';
import { readProjectFile } from '../src/core/persistence/projectFile';
import { scalePathNodeGeometry } from '../src/core/document/vector';
import { rotateNodesAroundPivot } from '../src/engines/canvas/geometry';
import type {
  CanvasToolContext,
  CanvasToolKeyInput,
  CanvasToolPointerInput,
  PenDraftSession,
} from '../src/engines/canvas/tools/types';
import { DEFAULT_CANVAS_TOOL_OPTIONS } from '../src/engines/canvas/tools/types';
import { compileFolioProject } from '../src/engines/codegen';
import { buildRenderedSvgFromSelection } from '../src/app/renderSelectionToSvg';
import { getStudioTool } from './support/studioToolRegistry';

const curvature = getStudioTool('curvature');
const pen = getStudioTool('pen');
const TOOL_OPTIONS = {
  ...DEFAULT_CANVAS_TOOL_OPTIONS,
  fillColor: '#ff3366',
  strokeColor: '#123456',
  strokeWidth: 4,
};

function makePointer(overrides: Partial<CanvasToolPointerInput> = {}): CanvasToolPointerInput {
  const point = overrides.point ?? { x: 100, y: 100 };
  return {
    pointerId: 17,
    button: 0,
    point,
    clientX: point.x,
    clientY: point.y,
    viewportAnchor: { x: 0, y: 0 },
    targetNodeId: null,
    resizeHandle: null,
    rotateHandle: false,
    anchorHit: null,
    detail: 1,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  };
}

function projectFileFromArchive(bytes: Uint8Array): File {
  const copy = bytes.slice();
  return {
    name: 'curvature-round-trip.flop',
    size: copy.byteLength,
    arrayBuffer: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
  } as File;
}

function makeContext(
  session: CanvasToolContext['session'] = null,
  workspace: 'main' | 'component' = 'main',
): CanvasToolContext {
  const document = {
    id: 'curvature-tool-test-document',
    name: 'Curvature Tool Test',
    width: 800,
    height: 600,
    background: '#ffffff',
    nodes: [],
  };
  return {
    document,
    canvasNodes: [],
    selectableNodes: [],
    otherNodes: [],
    selectedNodeIds: [],
    selectedNodes: [],
    selectionBounds: null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1200,
    session,
    toolOptions: TOOL_OPTIONS,
    workspace,
  };
}

function makeKey(key: string): CanvasToolKeyInput {
  return {
    key,
    code: key === ' ' ? 'Space' : key,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
  };
}

function asDraft(session: CanvasToolContext['session']): PenDraftSession {
  if (!session || session.kind !== 'pen-draft') {
    throw new Error('Expected a Pen/Curvature draft session.');
  }
  return session;
}

function clickCurvature(
  session: CanvasToolContext['session'],
  point: { x: number; y: number },
  overrides: Partial<CanvasToolPointerInput> = {},
): PenDraftSession {
  return asDraft(curvature.onPointerDown(
    makePointer({ point, ...overrides }),
    makeContext(session),
  ).session ?? null);
}

function readPathNode(transition: ReturnType<typeof curvature.onKeyDown>) {
  const node = transition.createNodes?.[0];
  if (!node || node.type !== 'path') throw new Error('Curvature did not commit a PathNode.');
  return node;
}

describe('Curvature Tool — draft isolation and interaction contract', () => {
  it('never lets Pen cancellation or keyboard actions consume a Curvature draft (or vice versa)', () => {
    const curvatureDraft = clickCurvature(null, { x: 40, y: 40 });
    const penDraft = asDraft(pen.onPointerDown(
      makePointer({ point: { x: 70, y: 80 } }),
      makeContext(),
    ).session ?? null);

    expect(pen.onPointerCancel(makePointer(), makeContext(curvatureDraft))).toEqual({});
    expect(curvature.onPointerCancel(makePointer(), makeContext(penDraft))).toEqual({});

    expect(pen.onPointerMove(makePointer({ point: { x: 90, y: 90 } }), makeContext(curvatureDraft))).toEqual({});
    expect(curvature.onPointerMove(makePointer({ point: { x: 90, y: 90 } }), makeContext(penDraft))).toEqual({});
    expect(pen.renderOverlay(makeContext(curvatureDraft))).toBeNull();
    expect(curvature.renderOverlay(makeContext(penDraft))).toBeNull();

    for (const key of ['Enter', 'Escape', 'Backspace', 'Delete']) {
      expect(pen.onKeyDown(makeKey(key), makeContext(curvatureDraft))).toEqual({});
      expect(curvature.onKeyDown(makeKey(key), makeContext(penDraft))).toEqual({});
    }

    // Double-click is represented by PointerEvent.detail in onPointerDown.
    // A mismatched draft must never be finalized by the other tool.
    const penDoubleClick = pen.onPointerDown(
      makePointer({ point: { x: 120, y: 140 }, detail: 2 }),
      makeContext(curvatureDraft),
    );
    const curvatureDoubleClick = curvature.onPointerDown(
      makePointer({ point: { x: 120, y: 140 }, detail: 2 }),
      makeContext(penDraft),
    );
    // Pointer-down from another tool must not replace or finalize the foreign draft.
    expect(penDoubleClick).toEqual({});
    expect(curvatureDoubleClick).toEqual({});
    expect(penDraft.mode).toBe('pen');
    expect(penDraft.points).toHaveLength(1);
    expect(curvatureDraft.mode).toBe('curvature');
    expect(curvatureDraft.rawCurvaturePoints).toHaveLength(1);

    // Starting another tool while a draft is active is a no-op; ownership stays
    // with the tool that created the draft until it commits or cancels it.
    expect(curvature.onPointerDown(
      makePointer({ point: { x: 300, y: 300 } }),
      makeContext(penDraft),
    )).toEqual({});
    expect(penDraft.mode).toBe('pen');
    expect(penDraft.points).toHaveLength(1);
    expect(pen.onPointerDown(
      makePointer({ point: { x: 300, y: 300 } }),
      makeContext(curvatureDraft),
    )).toEqual({});
    expect(curvatureDraft.mode).toBe('curvature');
    expect(curvatureDraft.rawCurvaturePoints).toHaveLength(1);

    const penCancel = pen.onPointerCancel(makePointer(), makeContext(penDraft));
    const curvatureCancel = curvature.onPointerCancel(makePointer(), makeContext(curvatureDraft));
    for (const cleanup of [penCancel, curvatureCancel]) {
      expect(cleanup.session).toBeNull();
      expect(cleanup.previewNodes).toBeNull();
      expect(cleanup.previewCreateNodes).toBeNull();
      expect(cleanup.guides).toEqual([]);
    }
  });

  it('creates explicit corner anchors with Alt+Click instead of smoothing them', () => {
    let session = clickCurvature(null, { x: 40, y: 40 });
    session = clickCurvature(session, { x: 120, y: 40 }, { altKey: true });
    session = clickCurvature(session, { x: 180, y: 100 });

    expect(session.rawCurvaturePoints?.[1]).toEqual({ x: 120, y: 40, corner: true });
    expect(session.points[1].pointType).toBe('corner');
    expect(session.points[1].handleIn).toBeUndefined();
    expect(session.points[1].handleOut).toBeUndefined();
    expect(session.points[0].pointType).toBe('smooth');
    expect(session.points[2].pointType).toBe('smooth');
  });

  it('snaps Shift-click and live preview to the nearest 45-degree angle from the previous anchor', () => {
    const first = clickCurvature(null, { x: 100, y: 100 });
    const rawTarget = { x: 200, y: 160 };
    const expectedCoordinate = Math.round((100 + Math.hypot(100, 60) / Math.SQRT2) * 100) / 100;

    const moved = curvature.onPointerMove(
      makePointer({ point: rawTarget, shiftKey: true }),
      makeContext(first),
    );
    const movedDraft = asDraft(moved.session ?? null);
    const overlay = curvature.renderOverlay(makeContext(movedDraft));

    expect(movedDraft.cursor.x).toBeCloseTo(expectedCoordinate, 2);
    expect(movedDraft.cursor.y).toBeCloseTo(expectedCoordinate, 2);
    expect(overlay?.kind).toBe('pen-draft');
    if (overlay?.kind !== 'pen-draft') throw new Error('Curvature preview overlay is missing.');
    expect(overlay.previewPoints?.at(-1)?.x).toBeCloseTo(expectedCoordinate, 2);
    expect(overlay.previewPoints?.at(-1)?.y).toBeCloseTo(expectedCoordinate, 2);

    const clicked = clickCurvature(first, rawTarget, { shiftKey: true });
    expect(clicked.rawCurvaturePoints?.[1].x).toBeCloseTo(expectedCoordinate, 2);
    expect(clicked.rawCurvaturePoints?.[1].y).toBeCloseTo(expectedCoordinate, 2);
  });

  it('renders an accurate open preview and commits a closed curve with fill and no duplicate anchor', () => {
    let session = clickCurvature(null, { x: 40, y: 40 });
    session = clickCurvature(session, { x: 160, y: 40 });
    session = clickCurvature(session, { x: 160, y: 160 });

    const openPreview = curvature.onPointerMove(
      makePointer({ point: { x: 220, y: 180 } }),
      makeContext(session),
    );
    const openOverlay = curvature.renderOverlay(makeContext(openPreview.session ?? null));
    expect(openOverlay?.kind).toBe('pen-draft');
    if (openOverlay?.kind !== 'pen-draft') throw new Error('Open Curvature preview is missing.');
    expect(openOverlay.previewPoints).toHaveLength(4);
    expect(openOverlay.previewPoints?.at(-1)?.x).toBe(220);
    expect(openOverlay.previewPoints?.at(-1)?.y).toBe(180);
    expect(openOverlay.closedPreview).toBe(false);

    const closingPreview = curvature.onPointerMove(
      makePointer({ point: { x: 45, y: 44 } }),
      makeContext(session),
    );
    const closingOverlay = curvature.renderOverlay(makeContext(closingPreview.session ?? null));
    expect(closingOverlay?.kind).toBe('pen-draft');
    if (closingOverlay?.kind !== 'pen-draft') throw new Error('Closed Curvature preview is missing.');
    expect(closingOverlay.closedPreview).toBe(true);
    expect(closingOverlay.previewPoints).toHaveLength(3);

    const closed = curvature.onPointerDown(
      makePointer({ point: { x: 45, y: 44 } }),
      makeContext(session),
    );
    const path = readPathNode(closed);
    expect(path.closed).toBe(true);
    expect(path.pathKind).toBe('curvature');
    expect(path.points).toHaveLength(3);
    expect(path.style.fill).toBe('#ff3366');
    expect(path.style.stroke).toBe('#123456');
    expect(closed.session).toBeNull();
  });

  it('finishes double-click open paths without adding a duplicate terminal anchor', () => {
    let session = clickCurvature(null, { x: 20, y: 30 });
    session = clickCurvature(session, { x: 100, y: 60 });
    session = clickCurvature(session, { x: 180, y: 90 }, { detail: 1 });

    const finished = curvature.onPointerDown(
      makePointer({ point: { x: 180, y: 90 }, detail: 2 }),
      makeContext(session),
    );
    const path = readPathNode(finished);

    expect(path.closed).toBe(false);
    expect(path.pathKind).toBe('curvature');
    expect(path.points).toHaveLength(3);
    // PathNode anchors are normalized to node-local coordinates after commit.
    expect(path.x + path.points[2].x).toBe(180);
    expect(path.y + path.points[2].y).toBe(90);
  });

  it('undoes Curvature anchors with Backspace/Delete and clears Escape/cancelled drafts completely', () => {
    let session = clickCurvature(null, { x: 20, y: 30 });
    session = clickCurvature(session, { x: 100, y: 60 });
    session = clickCurvature(session, { x: 180, y: 90 });

    const backspace = curvature.onKeyDown(makeKey('Backspace'), makeContext(session));
    session = asDraft(backspace.session ?? null);
    expect(session.rawCurvaturePoints).toHaveLength(2);
    expect(session.rawCurvaturePoints?.[1]).toEqual({ x: 100, y: 60, corner: false });

    const deletion = curvature.onKeyDown(makeKey('Delete'), makeContext(session));
    session = asDraft(deletion.session ?? null);
    expect(session.rawCurvaturePoints).toHaveLength(1);
    expect(session.rawCurvaturePoints?.[0]).toEqual({ x: 20, y: 30, corner: false });

    const removeLast = curvature.onKeyDown(makeKey('Backspace'), makeContext(session));
    expect(removeLast.session).toBeNull();

    const freshDraft = clickCurvature(null, { x: 60, y: 70 });
    const escape = curvature.onKeyDown(makeKey('Escape'), makeContext(freshDraft));
    expect(escape.session).toBeNull();
    expect(escape.previewNodes).toBeNull();
    expect(escape.previewCreateNodes).toBeNull();
    expect(escape.guides).toEqual([]);

    const cancel = curvature.onPointerCancel(makePointer(), makeContext(freshDraft));
    expect(cancel.session).toBeNull();
    expect(cancel.previewNodes).toBeNull();
    expect(cancel.previewCreateNodes).toBeNull();
    expect(cancel.guides).toEqual([]);
  });
});

describe('Curvature Tool — transform, .flop, SVG, HTML and React round-trip', () => {
  it('preserves Curvature path identity and Bezier geometry through transform, .flop persistence and export', async () => {
    let session = clickCurvature(null, { x: 40, y: 50 });
    session = clickCurvature(session, { x: 140, y: 50 });
    session = clickCurvature(session, { x: 180, y: 150 });
    const committed = curvature.onPointerDown(
      makePointer({ point: { x: 41, y: 51 } }),
      makeContext(session),
    );
    const sourcePath = readPathNode(committed);
    expect(sourcePath.closed).toBe(true);
    expect(sourcePath.style.fill).toBe('#ff3366');

    const scaled = scalePathNodeGeometry(sourcePath, 70, 90, 260, 180);
    const rotated = rotateNodesAroundPivot(
      [scaled],
      27,
      { x: scaled.x + scaled.width / 2, y: scaled.y + scaled.height / 2 },
    )[0];
    if (rotated.type !== 'path') throw new Error('Rotating Curvature geometry changed its node type.');
    // Translation is the persisted node position update used by the transform pipeline.
    const transformed = {
      ...rotated,
      x: rotated.x + 24,
      y: rotated.y + 16,
    };

    expect(transformed.rotation).toBe(27);
    expect(transformed.pathKind).toBe('curvature');
    expect(transformed.points.some((point) => point.handleIn || point.handleOut)).toBe(true);

    const project = createInitialProject('Curvature Persistence & Export');
    const rect = { ...createRectNode(0), id: 'curvature-export-support-rect', x: 420, y: 240 };
    project.pages[0].document.nodes = [transformed, rect];

    // Exercise the actual native .flop ZIP archive, not only its internal JSON payload.
    const flopBytes = await serializeProjectToFlopZip(project);
    expect(Array.from(flopBytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const migrated = await readProjectFile(projectFileFromArchive(flopBytes));
    const restoredPage = migrated.pages.find((page) => page.id === migrated.activePageId);
    const restoredPath = restoredPage?.document.nodes.find((node) => node.id === transformed.id);

    expect(restoredPath?.type).toBe('path');
    if (restoredPath?.type !== 'path') throw new Error('Curvature path was lost during .flop round-trip.');
    expect(restoredPath.pathKind).toBe('curvature');
    expect(restoredPath.rotation).toBe(27);
    expect(restoredPath.points).toEqual(transformed.points);

    const svg = await buildRenderedSvgFromSelection({
      doc: restoredPage!.document,
      selectedIds: [transformed.id, rect.id],
      name: 'Curvature Round Trip',
    });
    expect(svg.svgMarkup).toContain('<svg');
    expect(svg.svgMarkup).toContain('<path');
    expect(svg.svgMarkup).toContain('C ');
    expect(svg.svgMarkup).toContain('#ff3366');

    const html = compileFolioProject(migrated, { target: 'html-css' });
    const htmlContent = html.files.filter((file) => file.path.endsWith('.html')).map((file) => file.content).join('\n');
    expect(htmlContent).toContain('<svg');
    expect(htmlContent).toContain('<path');
    expect(htmlContent).toContain('C ');

    const react = compileFolioProject(migrated, { target: 'react' });
    const reactContent = react.files.filter((file) => file.path.endsWith('.tsx')).map((file) => file.content).join('\n');
    expect(reactContent).toContain('<svg');
    expect(reactContent).toContain('<path');
    expect(reactContent).toContain('C ');
  });
});
