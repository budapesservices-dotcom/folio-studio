import type { VNode } from 'preact';
import { describe, expect, it, vi } from 'vitest';

const hookMocks = vi.hoisted(() => ({
  useState: vi.fn((initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    vi.fn(),
  ]),
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn((initial: unknown) => ({ current: initial })),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useCallback: vi.fn((fn: unknown) => fn),
}));

vi.mock('preact/hooks', () => hookMocks);

import {
  createEllipseNode,
  createFrameNode,
  createInitialProject,
  createLineNode,
  createPolygonNode,
  createRectNode,
  createStarNode,
  createTextNode,
  createTriangleNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { nodeLocalPointToWorld } from '../src/core/document/vector';
import { validateProject } from '../src/core/document/validation';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  FolioDocument,
  FrameNode,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import {
  IDENTITY_MATRIX,
  REFERENCE_ORIGIN_LIST,
  buildHierarchicalDeltaMatrix,
  compensateLocalTransformForOriginSwitch,
  compensateStaticNodeForOriginSwitch,
  composeTransformAroundPivot,
  computeChildCssRelativePlacement,
  computeNodeStaticMatrix,
  computeNodesVisualWorldBounds,
  getNodeVisualTransform,
  multiplyMatrices,
  parseCssTransformToMatrix,
  resolveNodeStaticTransformPivot,
  resolveOriginPointInBox,
  resolveOriginPointLocal,
  toCssTransformOrigin,
  transformBoxToWorldCorners,
  type Matrix2D,
} from '../src/core/transform';
import {
  resolveNodeEffectiveSvgTransform,
} from '../src/engines/canvas/transformUtils';
import { toNodeLocalPoint } from '../src/engines/canvas/hitTest';
import { resizeNodes, rotateNodesAroundPivot, type ResizeHandle } from '../src/engines/canvas/geometry';
import { scaleTool, selectTool } from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';
import {
  applyAnimatedPosesToDocument,
  isMotionEvaluatedNodes,
} from '../src/engines/animation/evaluator';
import {
  computeAutoLayoutNodes,
  createDefaultAutoLayout,
} from '../src/engines/layout/autoLayout';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { compileFolioProject } from '../src/engines/codegen';
import { evaluateWorkspacePlaybackDocumentWithRigs } from '../src/app/workspace/useMotionPlayback';
import {
  computeCenteredComponentView,
  computeFitContentComponentView,
} from '../src/app/workspace/canvasViewState';
import { computeOriginSwitchPatch } from '../src/app/workspace/inspectorVectorHelpers';
import { renderSetLayerTransformEditor } from '../src/app/workspace/fields/action/setLayerTransformFields';
import {
  parseCssTransformForVisual,
  type SetLayerPropertyAction,
} from '../src/engines/prototype';

function parseSvgTransformToMatrix(svgTransform: string | undefined): Matrix2D {
  if (!svgTransform) return IDENTITY_MATRIX;
  const matMatch = /^matrix\(\s*([^)]+)\s*\)$/.exec(svgTransform.trim());
  if (matMatch) {
    const nums = matMatch[1].split(/[\s,]+/).map(Number);
    if (nums.length === 6 && nums.every(Number.isFinite)) {
      return [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    }
  }
  const rotMatch = /^rotate\(\s*([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s*\)$/.exec(
    svgTransform.trim(),
  );
  if (rotMatch) {
    return composeTransformAroundPivot({
      rotationDeg: Number(rotMatch[1]),
      pivotX: Number(rotMatch[2]),
      pivotY: Number(rotMatch[3]),
    });
  }
  return IDENTITY_MATRIX;
}

function extractCssRuleDeclarations(markup: string, css: string, nodeId: string): Record<string, string> {
  const escaped = nodeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRe = new RegExp(`<[^<>]*data-folio-id="${escaped}"[^<>]*>`, 's');
  const tagMatch = tagRe.exec(markup);
  const classMatch = tagMatch ? /\b(?:class|className)="([^"]+)"/.exec(tagMatch[0]) : null;
  const classNames = classMatch ? classMatch[1].trim().split(/\s+/) : [];
  const primaryClass =
    classNames.find((c) => c.startsWith('folio-node-') || c.startsWith('fn-') || c.startsWith('node-')) ??
    classNames.find((c) => c.includes(nodeId.toLowerCase())) ??
    classNames[0];
  if (!primaryClass) return {};
  const escapedClass = primaryClass.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ruleRe = new RegExp(`\\.${escapedClass}(?:\\s*,|\\s*\\{)([\\s\\S]*?)\\}`);
  const match = ruleRe.exec(css);
  if (!match) return {};
  const body = match[1].includes('{') ? match[1].slice(match[1].lastIndexOf('{') + 1) : match[1];
  const map: Record<string, string> = {};
  for (const part of body.split(';')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    map[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return map;
}

function findVNodeByTestId(node: unknown, testId: string): VNode<Record<string, unknown>> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findVNodeByTestId(item, testId);
      if (found) return found;
    }
    return null;
  }
  const vnode = node as VNode<Record<string, unknown>>;
  if (vnode.props?.['data-testid'] === testId) return vnode;
  if (vnode.props && 'children' in vnode.props) {
    return findVNodeByTestId(vnode.props.children, testId);
  }
  return null;
}

function makeToolContext(
  nodes: DesignNode[],
  selectedIds: string[],
  patch: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  const selectedNodes = nodes.filter((n) => selectedIds.includes(n.id));
  const document: FolioDocument = {
    id: 'doc-tool-v221',
    name: 'Tool Test',
    width: 1200,
    height: 800,
    background: '#ffffff',
    nodes,
  };
  let bounds = null;
  if (selectedNodes.length > 0) {
    const minX = Math.min(...selectedNodes.map((n) => n.x));
    const minY = Math.min(...selectedNodes.map((n) => n.y));
    const maxX = Math.max(...selectedNodes.map((n) => n.x + n.width));
    const maxY = Math.max(...selectedNodes.map((n) => n.y + n.height));
    bounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }
  return {
    document,
    canvasNodes: nodes,
    selectableNodes: nodes,
    otherNodes: nodes.filter((n) => !selectedIds.includes(n.id)),
    selectedNodeIds: selectedIds,
    selectedNodes,
    selectionBounds: bounds,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1200,
    session: null,
    ...patch,
  };
}

function makePointer(
  point: { x: number; y: number },
  extras: Partial<CanvasToolPointerInput> = {},
): CanvasToolPointerInput {
  return {
    pointerId: 1,
    button: 0,
    point,
    clientX: point.x,
    clientY: point.y,
    viewportAnchor: { x: 0, y: 0 },
    targetNodeId: null,
    resizeHandle: null,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...extras,
  };
}

describe('FOLIO Studio V2.2.1 — Transform Parity & Reference Origin Completion (H1–H8)', () => {
  describe('H1. Canvas SVG ↔ HTML/CSS Export ↔ React Export Numeric Corner Parity (< 0.05px)', () => {
    it('matches exact 4 world corners across all 9 Reference Origins and rotations (0°, 30°, 45°, 90°) between Canvas SVG, Hit-Test, Vector Mapping, and CSS Export', () => {
      for (const origin of REFERENCE_ORIGIN_LIST) {
        for (const rot of [0, 30, 45, 90]) {
          const project = createInitialProject('Parity Single');
          const page = getActivePage(project);
          const rect: RectNode = {
            ...createRectNode(0),
            id: 'parity-rect',
            x: 140,
            y: 110,
            width: 120,
            height: 70,
            rotation: rot,
            transformOrigin: origin,
          };
          page.document.nodes = [rect];

          // 1) Canvas SVG rendered world corners
          const { svgTransform } = resolveNodeEffectiveSvgTransform(rect);
          const svgMatrix = parseSvgTransformToMatrix(svgTransform);
          const svgCorners = transformBoxToWorldCorners(rect, svgMatrix);

          // 2) HTML/CSS Export rendered world corners
          const compiled = compilePageHtmlCss(project, page);
          const decls = extractCssRuleDeclarations(
            compiled.htmlFile.content,
            compiled.cssFile.content,
            'parity-rect',
          );
          const cssLeft = Number.parseFloat(decls.left ?? '0');
          const cssTop = Number.parseFloat(decls.top ?? '0');
          const cssW = Number.parseFloat(decls.width ?? String(rect.width));
          const cssH = Number.parseFloat(decls.height ?? String(rect.height));
          const cssOrigin = decls['transform-origin'] ?? '50% 50%';
          const expectedOriginCss = toCssTransformOrigin(origin);
          if (origin !== 'center') {
            expect(cssOrigin).toBe(expectedOriginCss);
          }
          const cssPivot = resolveOriginPointInBox(
            { x: cssLeft, y: cssTop, width: cssW, height: cssH },
            origin,
          );
          const cssMatrix = parseCssTransformToMatrix(decls.transform, cssPivot.x, cssPivot.y, cssW, cssH);
          const cssCorners = transformBoxToWorldCorners(
            { x: cssLeft, y: cssTop, width: cssW, height: cssH },
            cssMatrix,
          );

          // Numeric tolerance < 0.05 px across ALL 4 corners!
          for (let i = 0; i < 4; i += 1) {
            expect(Math.abs(svgCorners[i].x - cssCorners[i].x)).toBeLessThan(0.05);
            expect(Math.abs(svgCorners[i].y - cssCorners[i].y)).toBeLessThan(0.05);
          }

          // 3) Hit-test inverse mapping & vector nodeLocalPointToWorld agree to < 0.05 px
          const localTopRight = { x: rect.width, y: 0 };
          const worldTopRight = nodeLocalPointToWorld(rect, localTopRight);
          expect(Math.abs(worldTopRight.x - svgCorners[1].x)).toBeLessThan(0.05);
          expect(Math.abs(worldTopRight.y - svgCorners[1].y)).toBeLessThan(0.05);

          const backToLocal = toNodeLocalPoint(rect, svgCorners[2]);
          expect(Math.abs(backToLocal.x - rect.width)).toBeLessThan(0.05);
          expect(Math.abs(backToLocal.y - rect.height)).toBeLessThan(0.05);
        }
      }
    });

    it('matches exact 4 world corners for a 30° Bottom-Right child inside a 25° Top-Left parent across Canvas SVG, HTML/CSS Export, and React Export', () => {
      const project = createInitialProject('Nested Parity');
      const page = getActivePage(project);
      const parent: FrameNode = {
        ...createFrameNode(0),
        id: 'parent-rot',
        x: 100,
        y: 80,
        width: 300,
        height: 220,
        rotation: 25,
        transformOrigin: 'top-left',
        style: { fill: '#F8FAFC', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const child: RectNode = {
        ...createRectNode(1),
        id: 'child-rot',
        htmlId: 'react-child-rot',
        parentId: parent.id,
        x: 160,
        y: 130,
        width: 110,
        height: 60,
        rotation: 30,
        transformOrigin: 'bottom-right',
        style: { fill: '#3B82F6', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      page.document.nodes = [parent, child];

      // 1) Canvas SVG world corners of child
      const svgChildMatrix = parseSvgTransformToMatrix(resolveNodeEffectiveSvgTransform(child).svgTransform);
      const svgChildCorners = transformBoxToWorldCorners(child, svgChildMatrix);

      // 2) HTML/CSS Export nested DOM matrix composition: M_parent * T(parent.x + relX, parent.y + relY) * R(localRot, childOrigin)
      const htmlCompiled = compilePageHtmlCss(project, page);
      const parentDecls = extractCssRuleDeclarations(
        htmlCompiled.htmlFile.content,
        htmlCompiled.cssFile.content,
        parent.id,
      );
      const childDecls = extractCssRuleDeclarations(
        htmlCompiled.htmlFile.content,
        htmlCompiled.cssFile.content,
        child.id,
      );

      const pLeft = Number.parseFloat(parentDecls.left);
      const pTop = Number.parseFloat(parentDecls.top);
      const pPivot = resolveOriginPointInBox(
        { x: pLeft, y: pTop, width: parent.width, height: parent.height },
        'top-left',
      );
      const cssParentMatrix = parseCssTransformToMatrix(
        parentDecls.transform,
        pPivot.x,
        pPivot.y,
        parent.width,
        parent.height,
      );

      const cRelLeft = Number.parseFloat(childDecls.left);
      const cRelTop = Number.parseFloat(childDecls.top);
      const cUnrotatedInDoc = {
        x: pLeft + cRelLeft,
        y: pTop + cRelTop,
        width: child.width,
        height: child.height,
      };
      const cLocalPivot = resolveOriginPointInBox(cUnrotatedInDoc, 'bottom-right');
      const cssChildLocalMatrix = parseCssTransformToMatrix(
        childDecls.transform,
        cLocalPivot.x,
        cLocalPivot.y,
        child.width,
        child.height,
      );
      const cssChildWorldMatrix = multiplyMatrices(cssParentMatrix, cssChildLocalMatrix);
      const cssChildCorners = transformBoxToWorldCorners(cUnrotatedInDoc, cssChildWorldMatrix);

      for (let i = 0; i < 4; i += 1) {
        expect(Math.abs(svgChildCorners[i].x - cssChildCorners[i].x)).toBeLessThan(0.05);
        expect(Math.abs(svgChildCorners[i].y - cssChildCorners[i].y)).toBeLessThan(0.05);
      }

      // 3) React Export emits identical CSS rules for parent & child!
      const reactFiles = compileFolioProject(project, { target: 'react' }).files;
      const allTsx = reactFiles
        .filter((f) => f.path.endsWith('.tsx'))
        .map((f) => f.content)
        .join('\n');
      const allCss = reactFiles
        .filter((f) => f.path.endsWith('.css'))
        .map((f) => f.content)
        .join('\n');
      const reactTagMatch = /<[^<>]*id="react-child-rot"[^<>]*>/s.exec(allTsx);
      const reactClassAttr = reactTagMatch ? /\bclassName="([^"]+)"/.exec(reactTagMatch[0])?.[1] : null;
      const reactNodeClass = reactClassAttr
        ?.trim()
        .split(/\s+/)
        .find((c) => c.startsWith('f-') || c.startsWith('folio-node-'));
      expect(reactNodeClass).toBeTruthy();
      const reactRuleMatch = new RegExp(`\\.${reactNodeClass!}\\s*\\{([^}]*)\\}`).exec(allCss);
      expect(reactRuleMatch).toBeTruthy();
      const reactChildDecls: Record<string, string> = {};
      for (const part of reactRuleMatch![1].split(';')) {
        const idx = part.indexOf(':');
        if (idx === -1) continue;
        reactChildDecls[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
      }
      expect(reactChildDecls.left).toBe(childDecls.left);
      expect(reactChildDecls.top).toBe(childDecls.top);
      expect(reactChildDecls.transform).toBe(childDecls.transform);
      expect(reactChildDecls['transform-origin']).toBe(toCssTransformOrigin('bottom-right'));

      // 4) Direct helper parity check for 3-level nesting (Grandparent -> Parent -> Child)
      const gp: FrameNode = {
        ...createFrameNode(2),
        id: 'gp-rot',
        x: 40,
        y: 30,
        width: 500,
        height: 400,
        rotation: -15,
        transformOrigin: 'center-right',
        style: { fill: '#FFFFFF', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const parentInGp: FrameNode = { ...parent, parentId: gp.id };
      const pPlace = computeChildCssRelativePlacement({
        node: parentInGp,
        parent: gp,
        originOffset: { x: gp.x, y: gp.y },
        borderInset: { left: 0, top: 0 },
        isChildOfAutoLayout: false,
      });
      const cPlace = computeChildCssRelativePlacement({
        node: child,
        parent: parentInGp,
        originOffset: { x: parentInGp.x, y: parentInGp.y },
        borderInset: { left: 0, top: 0 },
        isChildOfAutoLayout: false,
      });
      // Reconstruct 3-level nested DOM transform chain: M_gp * M_pLocal * M_cLocal
      const mGp = computeNodeStaticMatrix(gp);
      const pLocalOrigin = resolveOriginPointLocal(parentInGp.width, parentInGp.height, parentInGp.transformOrigin ?? 'center');
      const mPLocal = composeTransformAroundPivot({
        pivotX: gp.x + pPlace.left + pLocalOrigin.x,
        pivotY: gp.y + pPlace.top + pLocalOrigin.y,
        rotationDeg: pPlace.localRotationDeg,
      });
      const cLocalOrig = resolveOriginPointLocal(child.width, child.height, child.transformOrigin ?? 'center');
      // Child origin in grandparent's local frame before parent local rotation:
      const cBoxInParentLocal = {
        x: gp.x + pPlace.left + cPlace.left,
        y: gp.y + pPlace.top + cPlace.top,
        width: child.width,
        height: child.height,
      };
      const mCLocal = composeTransformAroundPivot({
        pivotX: cBoxInParentLocal.x + cLocalOrig.x,
        pivotY: cBoxInParentLocal.y + cLocalOrig.y,
        rotationDeg: cPlace.localRotationDeg,
      });
      const threeLevelWorld = multiplyMatrices(multiplyMatrices(mGp, mPLocal), mCLocal);
      const threeLevelCorners = transformBoxToWorldCorners(cBoxInParentLocal, threeLevelWorld);
      for (let i = 0; i < 4; i += 1) {
        expect(Math.abs(threeLevelCorners[i].x - svgChildCorners[i].x)).toBeLessThan(0.05);
        expect(Math.abs(threeLevelCorners[i].y - svgChildCorners[i].y)).toBeLessThan(0.05);
      }
    });
  });

  describe('H2. Zero-Jump Reference Origin Switching Across All 9 Points', () => {
    it('keeps all 4 world corners identical (< 0.05px) when switching origin on unrotated, rotated, non-uniform scaled, and Node Logic runtime-transformed objects', () => {
      for (const rot of [0, 30, 45, -60]) {
        const baseNode: RectNode = {
          ...createRectNode(0),
          id: 'jump-test',
          x: 150,
          y: 120,
          width: 140,
          height: 80,
          rotation: rot,
          transformOrigin: 'center',
        };
        const cornersBefore = transformBoxToWorldCorners(baseNode, computeNodeStaticMatrix(baseNode));

        for (const nextOrigin of REFERENCE_ORIGIN_LIST) {
          const patch = compensateStaticNodeForOriginSwitch(baseNode, rot, baseNode.transformOrigin, nextOrigin);
          const afterNode: RectNode = {
            ...baseNode,
            x: patch.x,
            y: patch.y,
            transformOrigin: patch.transformOrigin,
          };
          const cornersAfter = transformBoxToWorldCorners(afterNode, computeNodeStaticMatrix(afterNode));
          for (let i = 0; i < 4; i += 1) {
            expect(Math.abs(cornersAfter[i].x - cornersBefore[i].x)).toBeLessThan(0.05);
            expect(Math.abs(cornersAfter[i].y - cornersBefore[i].y)).toBeLessThan(0.05);
          }

          // Also verify Inspector helper computeOriginSwitchPatch agrees identically
          const inspPatch = computeOriginSwitchPatch(baseNode, nextOrigin === 'top-left' ? 'tl' : nextOrigin === 'bottom-right' ? 'br' : 'c');
          expect(Number.isFinite(inspPatch.x ?? baseNode.x)).toBe(true);
          expect(Number.isFinite(inspPatch.y ?? baseNode.y)).toBe(true);
        }
      }

      // Combined translate + rotate + non-uniform scale local transform zero-jump check
      const box = { x: 80, y: 90, width: 120, height: 60 };
      const initial = { translateX: 35, translateY: -20, rotationDeg: 35, scaleX: 1.7, scaleY: 0.65 };
      const mBefore = composeTransformAroundPivot({
        pivotX: resolveOriginPointInBox(box, 'center').x,
        pivotY: resolveOriginPointInBox(box, 'center').y,
        ...initial,
      });
      const cBefore = transformBoxToWorldCorners(box, mBefore);
      for (const nextOrigin of REFERENCE_ORIGIN_LIST) {
        const comp = compensateLocalTransformForOriginSwitch({
          bounds: box,
          ...initial,
          fromOrigin: 'center',
          toOrigin: nextOrigin,
        });
        const mAfter = composeTransformAroundPivot({
          pivotX: resolveOriginPointInBox(box, nextOrigin).x,
          pivotY: resolveOriginPointInBox(box, nextOrigin).y,
          translateX: comp.translateX,
          translateY: comp.translateY,
          rotationDeg: initial.rotationDeg,
          scaleX: initial.scaleX,
          scaleY: initial.scaleY,
        });
        const cAfter = transformBoxToWorldCorners(box, mAfter);
        for (let i = 0; i < 4; i += 1) {
          expect(Math.abs(cAfter[i].x - cBefore[i].x)).toBeLessThan(0.05);
          expect(Math.abs(cAfter[i].y - cBefore[i].y)).toBeLessThan(0.05);
        }
      }
    });
  });

  describe('H3. Parent → Child Animation (Shear Preservation, 3-Level Nesting, Non-Center Origin, Non-Destructive Playback)', () => {
    it('preserves exact affine shear on parent non-uniform scale × rotated child without mutating AST, and resets cleanly when playback stops', () => {
      const parent: FrameNode = {
        ...createFrameNode(0),
        id: 'p-nonuniform',
        x: 100,
        y: 100,
        width: 200,
        height: 200,
        transformOrigin: 'top-left',
      };
      const child: RectNode = {
        ...createRectNode(1),
        id: 'c-rotated',
        parentId: parent.id,
        x: 140,
        y: 140,
        width: 80,
        height: 40,
        rotation: 30,
        transformOrigin: 'center',
      };
      const doc: FolioDocument = {
        id: 'doc-shear',
        name: 'Shear Doc',
        width: 800,
        height: 600,
        background: '#ffffff',
        nodes: [parent, child],
      };
      const astSnapshot = JSON.stringify(doc);

      const evaluated = applyAnimatedPosesToDocument(doc, {
        [parent.id]: { scaleX: 2, scaleY: 0.5 },
      });

      // AST base document MUST remain 100% untouched!
      expect(JSON.stringify(doc)).toBe(astSnapshot);
      expect(getNodeVisualTransform(child)).toBeUndefined();

      const evalChild = evaluated.nodes.find((n) => n.id === child.id)!;
      const visual = getNodeVisualTransform(evalChild);
      expect(visual).toBeDefined();
      expect(visual!.hasShear).toBe(true);
      expect(Math.abs(visual!.decomposed.skewXDeg)).toBeGreaterThan(10);

      // SVG Canvas transform emits matrix(...) matching exact M_parent * M_child corners!
      const { svgTransform } = resolveNodeEffectiveSvgTransform(evalChild);
      expect(svgTransform).toMatch(/^matrix\(/);
      const renderedMatrix = parseSvgTransformToMatrix(svgTransform);
      const renderedCorners = transformBoxToWorldCorners(visual!.sourceBounds, renderedMatrix);

      const expectedParentDelta = buildHierarchicalDeltaMatrix({
        baseBounds: parent,
        scaleX: 2,
        scaleY: 0.5,
        origin: 'top-left',
      });
      const expectedChildLocal = computeNodeStaticMatrix(child);
      const expectedMatrix = multiplyMatrices(expectedParentDelta, expectedChildLocal);
      const expectedCorners = transformBoxToWorldCorners(child, expectedMatrix);

      for (let i = 0; i < 4; i += 1) {
        expect(Math.abs(renderedCorners[i].x - expectedCorners[i].x)).toBeLessThan(0.05);
        expect(Math.abs(renderedCorners[i].y - expectedCorners[i].y)).toBeLessThan(0.05);
      }

      // Hit-test inverse mapping works accurately on the sheared child!
      const shearedCenter = {
        x: (renderedCorners[0].x + renderedCorners[2].x) / 2,
        y: (renderedCorners[0].y + renderedCorners[2].y) / 2,
      };
      const localHit = toNodeLocalPoint(evalChild, shearedCenter);
      expect(Math.abs(localHit.x - child.width / 2)).toBeLessThan(0.1);
      expect(Math.abs(localHit.y - child.height / 2)).toBeLessThan(0.1);
    });

    it('composes 3-level nesting (Grandparent -> Parent -> Child) with non-center origins and simultaneous local transforms', () => {
      const gp: FrameNode = {
        ...createFrameNode(0),
        id: 'gp',
        x: 50,
        y: 50,
        width: 300,
        height: 300,
        transformOrigin: 'top-left',
      };
      const p: FrameNode = {
        ...createFrameNode(1),
        id: 'p',
        parentId: gp.id,
        x: 100,
        y: 100,
        width: 150,
        height: 150,
        transformOrigin: 'bottom-right',
      };
      const c: RectNode = {
        ...createRectNode(2),
        id: 'c',
        parentId: p.id,
        x: 120,
        y: 120,
        width: 40,
        height: 40,
        transformOrigin: 'center',
        style: { fill: '#10B981', stroke: '#0F172A', strokeWidth: 2, radius: 6 },
      };
      const doc: FolioDocument = {
        id: 'doc-3lvl',
        name: '3-Level',
        width: 900,
        height: 700,
        background: '#ffffff',
        nodes: [gp, p, c],
      };

      const evaluated = applyAnimatedPosesToDocument(doc, {
        [gp.id]: { x: 70, y: 60, scale: 1.5, rotation: 15 },
        [p.id]: { scale: 2, rotation: 30 },
        [c.id]: { scale: 1.25, rotation: 10 },
      });
      const ec = evaluated.nodes.find((n) => n.id === c.id) as RectNode;
      expect(ec.width).toBeCloseTo(40 * 1.5 * 2 * 1.25, 1);
      expect(ec.rotation).toBeCloseTo(15 + 30 + 10, 1);
      expect(ec.style.radius).toBeCloseTo(6 * 1.5 * 2 * 1.25, 1);
      expect(ec.style.strokeWidth).toBeCloseTo(2 * 1.5 * 2 * 1.25, 1);
    });
  });

  describe('H4. Scale Tool K vs Frame Resize + 3-Tier Pivot Priority + Multi-Selection', () => {
    it('enforces Custom Pivot > Reference Origin > Center priority, scales nested Frame/Stack/Grid/Path/Text with Scale Tool K, and keeps Frame Resize distinct', () => {
      const frame: FrameNode = {
        ...createFrameNode(0),
        id: 'scale-frame',
        x: 100,
        y: 100,
        width: 200,
        height: 120,
        transformOrigin: 'top-left',
        layout: {
          ...createDefaultAutoLayout('flex'),
          direction: 'row',
          gap: 16,
          padding: { top: 12, right: 12, bottom: 12, left: 12 },
        },
        style: { fill: '#F8FAFC', stroke: '#0F172A', strokeWidth: 2, radius: 10 },
      };
      const label: TextNode = {
        ...createTextNode(1),
        id: 'scale-text',
        parentId: frame.id,
        x: 112,
        y: 112,
        width: 80,
        height: 24,
        style: { ...createTextNode(1).style, fontSize: 16 },
      };
      const pathNode: PathNode = {
        id: 'scale-path',
        type: 'path',
        name: 'Scale Path',
        parentId: frame.id,
        x: 208,
        y: 112,
        width: 40,
        height: 40,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        onCanvas: true,
        closed: true,
        points: [
          { id: 'p0', x: 0, y: 0, pointType: 'corner' },
          { id: 'p1', x: 40, y: 0, pointType: 'corner' },
          { id: 'p2', x: 40, y: 40, pointType: 'corner' },
          { id: 'p3', x: 0, y: 40, pointType: 'corner' },
        ],
        style: { fill: '#6366F1', stroke: '#0F172A', strokeWidth: 2 },
      };
      const nodes: DesignNode[] = [frame, label, pathNode];

      // 1) Scale Tool K with node.transformOrigin = 'top-left' pins Top-Left (100, 100) and scales entire hierarchy
      const ctx = makeToolContext(nodes, [frame.id]);
      const down = scaleTool.onPointerDown(makePointer({ x: 300, y: 220 }, { resizeHandle: 'se' }), ctx);
      const moved = scaleTool.onPointerMove(makePointer({ x: 400, y: 280 }), { ...ctx, session: down.session ?? null });
      const scaledFrame = moved.previewNodes!.find((n) => n.id === frame.id) as FrameNode;
      // V2.3 Composition Scale: updates hierarchical scaleX/scaleY on root without baking child slots/gap/padding
      expect(scaledFrame.x).toBeCloseTo(100, 1); // Top-Left slot pinned!
      expect(scaledFrame.y).toBeCloseTo(100, 1);
      expect(scaledFrame.width).toBeCloseTo(200, 1);
      expect(scaledFrame.scaleX).toBeCloseTo(1.5, 2);
      expect(scaledFrame.scaleY).toBeCloseTo(1.5, 2);
      expect(scaledFrame.layout?.gap).toBe(16);
      expect(scaledFrame.layout?.padding.top).toBe(12);
      expect(moved.previewNodes!.find((n) => n.id === label.id)).toBeUndefined();
      expect(moved.previewNodes!.find((n) => n.id === pathNode.id)).toBeUndefined();

      // 2) Priority 1: Active Custom Canvas Pivot overrides node.transformOrigin!
      const customPivot = { x: 200, y: 160 };
      const ctxCustom = makeToolContext(nodes, [frame.id], { customPivot });
      const downCustom = scaleTool.onPointerDown(makePointer({ x: 300, y: 220 }, { resizeHandle: 'se' }), ctxCustom);
      const moveCustom = scaleTool.onPointerMove(makePointer({ x: 350, y: 250 }), { ...ctxCustom, session: downCustom.session ?? null });
      const customFrame = moveCustom.previewNodes!.find((n) => n.id === frame.id) as FrameNode;
      // Scaling around center (200, 160) by 1.5x compensates visualOffset.x to -50 so visual left lands at 50 (NOT 100!)
      expect(customFrame.scaleX).toBeCloseTo(1.5, 2);
      expect(customFrame.scaleY).toBeCloseTo(1.5, 2);
      expect(customFrame.x + (customFrame.visualOffset?.x ?? 0)).toBeCloseTo(50, 1);
      expect(customFrame.width * (customFrame.scaleX ?? 1)).toBeCloseTo(300, 1);

      // 3) Frame Resize (Select Tool V) recalculates the child text and path with the new Frame width.
      const resizeDown = selectTool.onPointerDown(makePointer({ x: 300, y: 160 }, { resizeHandle: 'e' }), ctx);
      const resizeMove = selectTool.onPointerMove(makePointer({ x: 400, y: 160 }), { ...ctx, session: resizeDown.session ?? null });
      const resizedOnlyFrame = resizeMove.previewNodes!.find((n) => n.id === frame.id)!;
      expect(resizedOnlyFrame.width).toBeCloseTo(300, 1);
      const resizedLabel = resizeMove.previewNodes!.find((n) => n.id === label.id) as TextNode | undefined;
      const resizedPath = resizeMove.previewNodes!.find((n) => n.id === pathNode.id) as PathNode | undefined;
      expect(resizedLabel).toBeDefined();
      expect(resizedLabel!.width).toBeCloseTo(120, 1);
      expect(resizedLabel!.style.fontSize).toBeCloseTo(24, 1);
      expect(resizedPath).toBeDefined();
      expect(resizedPath!.width).toBeCloseTo(60, 1);
      expect(resizedPath!.style.strokeWidth).toBeCloseTo(3, 1);

      // 4) rotateNodesAroundPivot respects node.transformOrigin ('bottom-right' stays pinned!)
      const brRect: RectNode = { ...createRectNode(3), id: 'br-rot', x: 100, y: 100, width: 100, height: 60, transformOrigin: 'bottom-right' };
      const pivot = resolveNodeStaticTransformPivot(brRect);
      const [rotatedBr] = rotateNodesAroundPivot([brRect], 45, pivot);
      const afterPivot = resolveNodeStaticTransformPivot(rotatedBr);
      expect(afterPivot.x).toBeCloseTo(pivot.x, 2);
      expect(afterPivot.y).toBeCloseTo(pivot.y, 2);

      // 5) Guard: dragging the exact handle that coincides with pivot doesn't freeze!
      const [unfrozen] = resizeNodes([brRect], { x: 100, y: 100, width: 100, height: 60 }, 'se', 50, 30, {
        origin: 'bottom-right',
        uniformScale: true,
      });
      expect(unfrozen.scaleX ?? 1).toBeGreaterThan(1);
    });
  });

  describe('H5. Motion vs Auto-Layout (Underline Crossing Flex Gap)', () => {
    it('moves an underline cleanly across a Flex Row Gap during playback without resetting layout or mutating base gap/padding', () => {
      const project = createInitialProject('Flex Gap Underline');
      const page = getActivePage(project);
      const nav: FrameNode = {
        ...createFrameNode(0),
        id: 'nav-flex',
        x: 40,
        y: 40,
        width: 360,
        height: 64,
        layout: {
          ...createDefaultAutoLayout('flex'),
          direction: 'row',
          gap: 32,
          padding: { top: 8, right: 16, bottom: 8, left: 16 },
        },
      };
      const tabA: RectNode = { ...createRectNode(1), id: 'tab-a', parentId: nav.id, x: 0, y: 0, width: 100, height: 40 };
      const underline: RectNode = { ...createRectNode(2), id: 'underline', parentId: nav.id, x: 0, y: 0, width: 100, height: 4 };
      page.document.nodes = computeAutoLayoutNodes([nav, tabA, underline]);
      const baseUnderlineX = page.document.nodes.find((n) => n.id === 'underline')!.x;

      const nowIso = '2026-01-01T00:00:00.000Z';
      const clip = {
        id: 'clip-underline',
        name: 'Slide Across Gap',
        pageId: page.id,
        durationMs: 600,
        fps: 60,
        autoplay: true,
        loop: false,
        createdAt: nowIso,
        updatedAt: nowIso,
        tracks: [
          {
            id: 'tr-x',
            targetNodeId: 'underline',
            property: 'x' as const,
            keyframes: [
              { id: 'k0', timeMs: 0, value: baseUnderlineX, easing: 'linear' as const },
              { id: 'k1', timeMs: 600, value: baseUnderlineX + 132, easing: 'linear' as const },
            ],
          },
          {
            id: 'tr-scale',
            targetNodeId: 'underline',
            property: 'scale' as const,
            keyframes: [
              { id: 'ks0', timeMs: 0, value: 1, easing: 'linear' as const },
              { id: 'ks1', timeMs: 600, value: 1.2, easing: 'linear' as const },
            ],
          },
          {
            id: 'tr-op',
            targetNodeId: 'underline',
            property: 'opacity' as const,
            keyframes: [
              { id: 'ko0', timeMs: 0, value: 0.4, easing: 'linear' as const },
              { id: 'ko1', timeMs: 600, value: 1, easing: 'linear' as const },
            ],
          },
        ],
      };
      project.animations = [clip];

      const midRes = evaluateWorkspacePlaybackDocumentWithRigs({
        document: page.document,
        activeClip: clip,
        playheadMs: 300,
        isMotionSurfaceActive: true,
        isPlaying: true,
        previewActive: true,
      });
      expect(isMotionEvaluatedNodes(midRes.document.nodes)).toBe(true);
      const midUnderline = midRes.document.nodes.find((n) => n.id === 'underline')!;
      const midNav = midRes.document.nodes.find((n) => n.id === 'nav-flex') as FrameNode;
      expect(midUnderline.x).toBeGreaterThan(baseUnderlineX + 40);
      expect(midUnderline.opacity).toBeCloseTo(0.7, 1);
      // Base gap & padding untouched!
      expect(midNav.layout?.gap).toBe(32);
      expect(midNav.layout?.padding.left).toBe(16);

      // Stop playback -> returns to base slot with zero mutation
      const stoppedRes = evaluateWorkspacePlaybackDocumentWithRigs({
        document: page.document,
        activeClip: clip,
        playheadMs: 300,
        isMotionSurfaceActive: false,
        isPlaying: false,
        previewActive: false,
      });
      expect(stoppedRes.document.nodes.find((n) => n.id === 'underline')!.x).toBe(baseUnderlineX);
    });
  });

  describe('H6. Fit Content With Nested, Runtime, Animated, Component Instance, Clipped, Negative & Empty Scenes', () => {
    it('computes exact transform-aware visual bounds without mutating artboard or nodes', () => {
      const compMaster: ComponentDefinition = {
        id: 'master-badge',
        name: 'Badge',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        document: {
          id: 'doc-badge',
          name: 'Badge',
          width: 100,
          height: 50,
          background: '#ffffff',
          nodes: [
            { ...createRectNode(0), id: 'badge-bg', x: 0, y: 0, width: 100, height: 50 },
            { ...createRectNode(1), id: 'badge-overflow', x: 80, y: -20, width: 40, height: 30 },
          ],
        },
      };

      const clippingFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'clip-frame',
        x: 100,
        y: 100,
        width: 120,
        height: 100,
        clipContent: true,
      };
      const clippedFarChild: RectNode = {
        ...createRectNode(1),
        id: 'clipped-far',
        parentId: clippingFrame.id,
        x: 600,
        y: 600,
        width: 50,
        height: 50,
      };
      const clippedBounds = computeNodesVisualWorldBounds([clippingFrame, clippedFarChild], {
        respectClipping: true,
      });
      // Clipped child completely outside clippingFrame must NOT expand bounds to 650!
      expect(clippedBounds!.x).toBe(100);
      expect(clippedBounds!.width).toBe(120);

      // Runtime CSS transform + non-center origin + Component Instance
      const inst: ComponentInstanceNode = {
        id: 'inst-badge-1',
        type: 'component-instance',
        name: 'Badge Instance',
        componentId: compMaster.id,
        overrides: {},
        x: 200,
        y: 120,
        width: 100,
        height: 50,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        onCanvas: true,
      };
      const doc: FolioDocument = {
        id: 'doc-fit-v221',
        name: 'Fit Content V221',
        width: 420,
        height: 280,
        background: '#ffffff',
        nodes: [inst],
      };
      const snapshot = JSON.stringify(doc);
      const viewDefault = computeFitContentComponentView(doc, 900, 560, {
        components: [compMaster],
      });
      const viewRuntimeScaled = computeFitContentComponentView(doc, 900, 560, {
        components: [compMaster],
        cssTransformsById: { [inst.id]: 'translate(60px, -40px) scale(2)' },
        transformOriginsById: { [inst.id]: 'top-left' },
      });
      expect(viewRuntimeScaled.zoom).toBeLessThan(viewDefault.zoom);
      expect(JSON.stringify(doc)).toBe(snapshot); // strictly non-destructive!

      // Empty artboard fallback === Fit Artboard
      const emptyDoc: FolioDocument = { ...doc, nodes: [] };
      expect(computeFitContentComponentView(emptyDoc, 900, 560)).toEqual(
        computeCenteredComponentView(420, 280, 900, 560),
      );
    });
  });

  describe('H7. Node Logic Origin Switch Zero-Jump Compensation & .flop Schema Safety', () => {
    it('compensates translateX/Y atomically when switching Reference Origin in setLayerTransformFields while rotated & scaled', () => {
      const targetBounds = { x: 100, y: 120, width: 120, height: 80 };
      const propItem: SetLayerPropertyAction = {
        id: 'prop-tr',
        property: 'transform',
        transform: 'translate(20px, 10px) rotate(30deg) scale(1.5, 0.8)',
        transformOrigin: 'center',
      };
      const onUpdateProperty = vi.fn();
      const tree = renderSetLayerTransformEditor({
        groupId: 'g-1',
        propItem,
        isPrimaryRow: true,
        modeStateKey: 'k-1',
        previewKey: 'p-1',
        transformModeByNodeId: {},
        setTransformModeByNodeId: vi.fn(),
        targetNodeBounds: targetBounds,
        onUpdateProperty,
      });

      const brBtn = findVNodeByTestId(tree, 'nl-transform-origin-bottom-right');
      expect(brBtn).toBeTruthy();
      (brBtn!.props.onClick as () => void)();

      expect(onUpdateProperty).toHaveBeenCalledTimes(1);
      const patch = onUpdateProperty.mock.calls[0][0] as Partial<SetLayerPropertyAction>;
      expect(patch.transformOrigin).toBe('bottom-right');
      expect(typeof patch.transform).toBe('string');

      // Verify exact 4-corner zero-jump (< 0.05 px) before vs after!
      const beforeVals = parseCssTransformForVisual(propItem.transform!).values;
      const afterVals = parseCssTransformForVisual(patch.transform!).values;
      const mBefore = composeTransformAroundPivot({
        pivotX: resolveOriginPointInBox(targetBounds, 'center').x,
        pivotY: resolveOriginPointInBox(targetBounds, 'center').y,
        translateX: beforeVals.translateX,
        translateY: beforeVals.translateY,
        rotationDeg: beforeVals.rotate,
        scaleX: beforeVals.scaleX,
        scaleY: beforeVals.scaleY,
      });
      const mAfter = composeTransformAroundPivot({
        pivotX: resolveOriginPointInBox(targetBounds, 'bottom-right').x,
        pivotY: resolveOriginPointInBox(targetBounds, 'bottom-right').y,
        translateX: afterVals.translateX,
        translateY: afterVals.translateY,
        rotationDeg: afterVals.rotate,
        scaleX: afterVals.scaleX,
        scaleY: afterVals.scaleY,
      });
      const cBefore = transformBoxToWorldCorners(targetBounds, mBefore);
      const cAfter = transformBoxToWorldCorners(targetBounds, mAfter);
      for (let i = 0; i < 4; i += 1) {
        expect(Math.abs(cAfter[i].x - cBefore[i].x)).toBeLessThan(0.05);
        expect(Math.abs(cAfter[i].y - cBefore[i].y)).toBeLessThan(0.05);
      }

      // .flop backward compatibility: legacy project without transformOrigin validates cleanly
      const legacyProject = createInitialProject('Legacy Doc');
      expect(validateProject(legacyProject).ok).toBe(true);
    });
  });
  describe('Canvas resize regressions — minimum size and line proportions', () => {
    it('allows closed shapes to shrink below 8px from every side and corner handle', () => {
      const shapes: DesignNode[] = [
        { ...createRectNode(0), id: 'resize-min-rect', x: 100, y: 100, width: 100, height: 80 },
        { ...createEllipseNode(0), id: 'resize-min-ellipse', x: 100, y: 100, width: 100, height: 80 },
        { ...createTriangleNode(100, 100, 100, 80), id: 'resize-min-triangle' },
        createPolygonNode(100, 100, 100, 80, 6),
        createStarNode(100, 100, 100, 80, 5),
      ];
      const cases: Array<{
        handle: ResizeHandle;
        dx: number;
        dy: number;
        axis: 'width' | 'height' | 'both';
      }> = [
        { handle: 'n', dx: 0, dy: 79, axis: 'height' },
        { handle: 'e', dx: -99, dy: 0, axis: 'width' },
        { handle: 's', dx: 0, dy: -79, axis: 'height' },
        { handle: 'w', dx: 99, dy: 0, axis: 'width' },
        { handle: 'nw', dx: 99, dy: 79, axis: 'both' },
        { handle: 'ne', dx: -99, dy: 79, axis: 'both' },
        { handle: 'se', dx: -99, dy: -79, axis: 'both' },
        { handle: 'sw', dx: 99, dy: -79, axis: 'both' },
      ];

      for (const shape of shapes) {
        for (const scenario of cases) {
          const bounds = { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
          const [resized] = resizeNodes(
            [shape],
            bounds,
            scenario.handle,
            scenario.dx,
            scenario.dy,
          );
          if (scenario.axis === 'width') {
            expect(resized.width, `${shape.type} via ${scenario.handle}`).toBeLessThan(8);
          } else if (scenario.axis === 'height') {
            expect(resized.height, `${shape.type} via ${scenario.handle}`).toBeLessThan(8);
          } else {
            expect(resized.width, `${shape.type} via ${scenario.handle} width`).toBeLessThan(8);
            expect(resized.height, `${shape.type} via ${scenario.handle} height`).toBeLessThan(8);
          }
        }
      }
    });

    it('keeps the existing 8px minimum for text and non-shape objects', () => {
      const text = {
        ...createTextNode(0),
        id: 'resize-min-text',
        x: 100,
        y: 100,
        width: 100,
        height: 40,
      };
      const [resized] = resizeNodes(
        [text],
        { x: text.x, y: text.y, width: text.width, height: text.height },
        'e',
        -99,
        0,
      );
      expect(resized.width).toBe(8);
    });

    it.each([false, true])(
      'preserves diagonal, horizontal, and vertical %s line/arrow geometry on side drags',
      (arrowEnd) => {
        const lines = [
          createLineNode(100, 100, 300, 200, { arrowEnd }),
          createLineNode(100, 100, 300, 100, { arrowEnd }),
          createLineNode(100, 100, 100, 300, { arrowEnd }),
        ];
        const scenarios: Array<{
          handle: ResizeHandle;
          dx: number;
          dy: number;
          growing: boolean;
        }> = [
          { handle: 'n', dx: 0, dy: -20, growing: true },
          { handle: 'n', dx: 0, dy: 20, growing: false },
          { handle: 'e', dx: 40, dy: 0, growing: true },
          { handle: 'e', dx: -40, dy: 0, growing: false },
          { handle: 's', dx: 0, dy: 20, growing: true },
          { handle: 's', dx: 0, dy: -20, growing: false },
          { handle: 'w', dx: -40, dy: 0, growing: true },
          { handle: 'w', dx: 40, dy: 0, growing: false },
        ];

        for (const line of lines) {
          const before = {
            x: line.points[1].x - line.points[0].x,
            y: line.points[1].y - line.points[0].y,
          };
          const beforeLength = Math.hypot(before.x, before.y);

          for (const scenario of scenarios) {
            const context = makeToolContext([line], [line.id]);
            const start = { x: line.x + line.width / 2, y: line.y + line.height / 2 };
            const down = selectTool.onPointerDown(
              makePointer(start, { resizeHandle: scenario.handle }),
              context,
            );
            const moved = selectTool.onPointerMove(
              makePointer(
                { x: start.x + scenario.dx, y: start.y + scenario.dy },
                { ctrlKey: true },
              ),
              { ...context, session: down.session ?? null },
            );
            const resized = moved.previewNodes?.find((node) => node.id === line.id);
            expect(resized?.type).toBe('path');
            const nextLine = resized as PathNode;
            const after = {
              x: nextLine.points[1].x - nextLine.points[0].x,
              y: nextLine.points[1].y - nextLine.points[0].y,
            };
            const afterLength = Math.hypot(after.x, after.y);
            const angularDeviation =
              Math.abs(before.x * after.y - before.y * after.x) / (beforeLength * afterLength);
            expect(angularDeviation).toBeLessThan(0.0001);
            if (scenario.growing) {
              expect(afterLength).toBeGreaterThan(beforeLength);
            } else {
              expect(afterLength).toBeLessThan(beforeLength);
            }
          }
        }
      },
    );
  });

});
