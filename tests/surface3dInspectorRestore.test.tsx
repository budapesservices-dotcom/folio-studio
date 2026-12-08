import { describe, expect, it, vi } from 'vitest';
import { createRef } from 'preact';

const hookMocks = vi.hoisted(() => {
  let forceModernEffectsOpen = false;
  return {
    setForceModernEffectsOpen(value: boolean) {
      forceModernEffectsOpen = value;
    },
    useState: vi.fn((initial: unknown) => {
      const resolved = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      if (
        forceModernEffectsOpen &&
        resolved &&
        typeof resolved === 'object' &&
        'modern-effects' in (resolved as Record<string, unknown>)
      ) {
        return [{ ...(resolved as Record<string, boolean>), 'modern-effects': true }, vi.fn()];
      }
      return [resolved, vi.fn()];
    }),
    useEffect: vi.fn(),
    useLayoutEffect: vi.fn(),
    useRef: vi.fn((initial: unknown) => ({ current: initial })),
    useMemo: vi.fn((factory: () => unknown) => factory()),
    useCallback: vi.fn((fn: unknown) => fn),
  };
});

vi.mock('preact/hooks', () => ({
  useState: hookMocks.useState,
  useEffect: hookMocks.useEffect,
  useLayoutEffect: hookMocks.useLayoutEffect,
  useRef: hookMocks.useRef,
  useMemo: hookMocks.useMemo,
  useCallback: hookMocks.useCallback,
}));

import {
  createEllipseNode,
  createFrameNode,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { createDefaultDesignTokens } from '../src/core/document/tokens';
import type {
  ComponentInstanceNode,
  DesignNode,
  ImageNode,
  NodeSurface3D,
  PathNode,
} from '../src/core/document/types';
import { isNodeSurface3D } from '../src/core/document/validation';
import { createStarPathPoints } from '../src/core/document/vector';
import { InspectorPanel, type InspectorPanelProps } from '../src/app/InspectorPanel';
import { Surface3DSection } from '../src/app/inspector/effects3d';
import {
  SURFACE_3D_BEVEL_STYLES,
  SURFACE_3D_PRESETS,
  createSurface3DFromPreset,
} from '../src/engines/effects3d';

interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown> & { children?: unknown };
}

function collectElements(
  node: unknown,
  predicate: (el: VNodeLike) => boolean,
  out: VNodeLike[] = [],
): VNodeLike[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectElements(item, predicate, out);
    return out;
  }
  const vnode = node as VNodeLike;
  if (typeof vnode.type === 'function') {
    const rendered = (vnode.type as (props: Record<string, unknown>) => unknown)(vnode.props ?? {});
    collectElements(rendered, predicate, out);
    return out;
  }
  if (
    typeof vnode.type === 'object' &&
    vnode.type !== null &&
    'type' in (vnode.type as Record<string, unknown>) &&
    typeof (vnode.type as { type: unknown }).type === 'function'
  ) {
    const innerFn = (vnode.type as { type: (props: Record<string, unknown>) => unknown }).type;
    collectElements(innerFn(vnode.props ?? {}), predicate, out);
    return out;
  }
  if (predicate(vnode)) out.push(vnode);
  const children = vnode.props?.children;
  if (children !== undefined && children !== null) {
    collectElements(children, predicate, out);
  }
  return out;
}

function createBaseInspectorProps(
  overrides: Partial<InspectorPanelProps> = {},
): InspectorPanelProps {
  return {
    visible: true,
    width: 300,
    isResizing: false,
    resizeHandleRef: createRef<HTMLDivElement>(),
    activeEditorId: 'main',
    selectedNode: null,
    selectedNodes: [],
    selectedCount: 0,
    canRemoveFromCanvas: false,
    selectedInstanceComponent: null,
    editingMasterComponent: null,
    instanceOverrideTargets: null,
    activeBreakpoint: 'desktop',
    designTokens: createDefaultDesignTokens(),
    assets: [],
    defaultFillColor: '#00E5FF',
    renderIcon: () => <span />,
    onStartResize: vi.fn(),
    onResizeDoubleClick: vi.fn(),
    onResizeKeyDown: vi.fn(),
    onCommitEdit: vi.fn(),
    onHoverHint: vi.fn(),
    onRemoveFromCanvas: vi.fn(),
    onUpdateSelected: vi.fn(),
    onUpdateSelectedStyle: vi.fn(),
    onApplyAutoLayout: vi.fn(),
    onConvertFrameLayoutMode: vi.fn(),
    onSwitchBreakpoint: vi.fn(),
    onUpdateInstanceOverride: vi.fn(),
    onUpdateInstanceVariant: vi.fn(),
    onUpdateInstanceSlot: vi.fn(),
    onUpdateMasterContract: vi.fn(),
    onToggleComponentNodeLogic: vi.fn(),
    onResetInstanceOverrides: vi.fn(),
    onDetachInstance: vi.fn(),
    onConvertToPath: vi.fn(),
    onTogglePathClosed: vi.fn(),
    onSimplifyPath: vi.fn(),
    onChooseTool: vi.fn(),
    onQuickAdd: vi.fn(),
    onDuplicateSelection: vi.fn(),
    onCopySelection: vi.fn(),
    ...overrides,
  };
}

function makePathNode(): PathNode {
  return {
    id: 'path-3d-1',
    type: 'path',
    name: 'Star Vector',
    x: 40,
    y: 40,
    width: 120,
    height: 120,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    closed: true,
    points: createStarPathPoints(120, 120),
    style: {
      fill: '#38BDF8',
      stroke: '#0284C7',
      strokeWidth: 2,
    },
  };
}

function makeImageNode(): ImageNode {
  return {
    id: 'img-3d-1',
    type: 'image',
    name: 'Product Image',
    assetId: 'asset-img-1',
    x: 40,
    y: 40,
    width: 240,
    height: 160,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    naturalWidth: 240,
    naturalHeight: 160,
    style: {
      fit: 'cover',
      radius: 12,
    },
  };
}

function makeComponentInstanceNode(): ComponentInstanceNode {
  return {
    id: 'inst-3d-1',
    type: 'component-instance',
    name: 'Card Instance',
    componentId: 'comp-card-1',
    x: 20,
    y: 20,
    width: 240,
    height: 140,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    overrides: {},
  };
}

describe('3D Inspector Regression Restoration', () => {
  it('mounts Surface3DSection inside modern-effects alongside InspectorModernEffectsSection and updates ACTIVE badge', () => {
    const onUpdateSelected = vi.fn();
    const onCommitEdit = vi.fn();

    // 1. When surface3d is disabled/undefined (and no other effects), modern-effects badge is NOT ACTIVE
    const plainRect = createRectNode(0);
    hookMocks.setForceModernEffectsOpen(true);
    try {
      const plainTree = InspectorPanel(
        createBaseInspectorProps({
          selectedNode: plainRect,
          selectedNodes: [plainRect],
          selectedCount: 1,
          scopedNodes: [plainRect],
          onUpdateSelected,
          onCommitEdit,
        }),
      );

      const modernSectionPlain = collectElements(
        plainTree,
        (el) => el.props?.['data-accordion-id'] === 'modern-effects',
      );
      expect(modernSectionPlain).toHaveLength(1);
      const plainBadges = collectElements(
        modernSectionPlain[0],
        (el) => el.props?.class === 'inspector-accordion-badge',
      );
      expect(plainBadges).toHaveLength(0);

      // Surface3DSection is mounted inside modern-effects even when 3D is currently OFF
      const surface3dSectionPlain = collectElements(
        modernSectionPlain[0],
        (el) => el.props?.['data-testid'] === 'surface3d-section',
      );
      expect(surface3dSectionPlain).toHaveLength(1);

      // Toggling 3D ON inside InspectorPanel dispatches through InspectorPanel's onUpdateSelected & onCommitEdit
      const toggleButtons = collectElements(
        surface3dSectionPlain[0],
        (el) => el.props?.['data-testid'] === 'surface3d-toggle',
      );
      expect(toggleButtons).toHaveLength(1);
      expect(toggleButtons[0].props?.['aria-checked']).toBe(false);
      (toggleButtons[0].props?.onClick as () => void)();
      expect(onUpdateSelected).toHaveBeenCalledTimes(1);
      const [patch] = onUpdateSelected.mock.calls[0] as [Partial<DesignNode>, string?];
      expect(patch.surface3d?.enabled).toBe(true);
      expect(isNodeSurface3D(patch.surface3d)).toBe(true);
      expect(onCommitEdit).toHaveBeenCalledTimes(1);

      // 2. When surface3d.enabled === true (with zero effects/cssFilters/blendMode), modern-effects shows ACTIVE badge
      const enabledRect: DesignNode = {
        ...plainRect,
        effects: [],
        cssFilters: undefined,
        blendMode: 'normal',
        surface3d: createSurface3DFromPreset('isometric-card', true),
      };
      const enabledTree = InspectorPanel(
        createBaseInspectorProps({
          selectedNode: enabledRect,
          selectedNodes: [enabledRect],
          selectedCount: 1,
          scopedNodes: [enabledRect],
          onUpdateSelected,
          onCommitEdit,
        }),
      );

      const modernSectionEnabled = collectElements(
        enabledTree,
        (el) => el.props?.['data-accordion-id'] === 'modern-effects',
      );
      expect(modernSectionEnabled).toHaveLength(1);
      const enabledBadges = collectElements(
        modernSectionEnabled[0],
        (el) => el.props?.class === 'inspector-accordion-badge',
      );
      expect(enabledBadges).toHaveLength(1);
      expect(enabledBadges[0].props?.children).toBe('ACTIVE');

      // 3. When surface3d.enabled === false, ACTIVE badge is cleared while stored surface3d config remains intact
      const disabledRect: DesignNode = {
        ...enabledRect,
        surface3d: { ...enabledRect.surface3d!, enabled: false },
      };
      const disabledTree = InspectorPanel(
        createBaseInspectorProps({
          selectedNode: disabledRect,
          selectedNodes: [disabledRect],
          selectedCount: 1,
          scopedNodes: [disabledRect],
          onUpdateSelected,
          onCommitEdit,
        }),
      );
      const modernSectionDisabled = collectElements(
        disabledTree,
        (el) => el.props?.['data-accordion-id'] === 'modern-effects',
      );
      const disabledBadges = collectElements(
        modernSectionDisabled[0],
        (el) => el.props?.class === 'inspector-accordion-badge',
      );
      expect(disabledBadges).toHaveLength(0);
    } finally {
      hookMocks.setForceModernEffectsOpen(false);
    }
  });

  it('restores full 3D control surface (presets, lighting, bevel, tilt, extrusion, interactive hover/glare, reset) and preserves node-type rules', () => {
    const fullConfig: NodeSurface3D = {
      ...createSurface3DFromPreset('extruded-badge', true),
      tilt: { enabled: true, perspective: 950, rotateX: 14, rotateY: -18 },
      extrusion: { enabled: true, depth: 12, shadeStrength: 55, autoShade: true, color: '#334155' },
      interactive: {
        enabled: true,
        perspective: 950,
        maxTilt: 16,
        scaleOnHover: 1.04,
        speedMs: 220,
        glare: true,
        glareOpacity: 30,
        reverse: false,
      },
    };

    const rectWith3d: DesignNode = { ...createRectNode(0), surface3d: fullConfig };
    const onUpdateSelected = vi.fn();
    const onCommitEdit = vi.fn();

    const tree = Surface3DSection({
      selectedNode: rectWith3d,
      onUpdateSelected,
      onCommitEdit,
    });

    // Presets
    for (const preset of SURFACE_3D_PRESETS) {
      const presetBtn = collectElements(
        tree,
        (el) => el.props?.['data-testid'] === `surface3d-preset-${preset.id}`,
      );
      expect(presetBtn, `Preset ${preset.id} button should be rendered`).toHaveLength(1);
    }

    // Lighting, Bevel, Tilt, Extrusion, Interactive, Glare, Reset
    for (const bevelStyle of SURFACE_3D_BEVEL_STYLES) {
      const bevelBtn = collectElements(
        tree,
        (el) => el.props?.['data-testid'] === `surface3d-bevel-${bevelStyle.id}`,
      );
      expect(bevelBtn, `Bevel style ${bevelStyle.id} button should be rendered`).toHaveLength(1);
    }

    const expectedTestIds = [
      'surface3d-section',
      'surface3d-toggle',
      'surface3d-reset',
      'surface3d-light-dial',
      'surface3d-tilt-block',
      'surface3d-tilt-toggle',
      'surface3d-tilt-perspective',
      'surface3d-tilt-rotate-x',
      'surface3d-tilt-rotate-y',
      'surface3d-tilt-reset',
      'surface3d-extrusion-block',
      'surface3d-extrusion-toggle',
      'surface3d-extrusion-depth',
      'surface3d-extrusion-shade',
      'surface3d-extrusion-autoshade',
      'surface3d-extrusion-color',
      'surface3d-interactive-block',
      'surface3d-interactive-toggle',
      'surface3d-interactive-max-tilt',
      'surface3d-interactive-scale',
      'surface3d-interactive-speed',
      'surface3d-interactive-glare-toggle',
      'surface3d-interactive-glare-opacity',
      'surface3d-interactive-reverse',
    ];

    for (const testId of expectedTestIds) {
      const found = collectElements(tree, (el) => el.props?.['data-testid'] === testId);
      expect(found, `Expected control [data-testid="${testId}"]`).toHaveLength(1);
    }

    // Verify all supported node types render Surface3DSection via InspectorPanel
    const supportedNodes: DesignNode[] = [
      { ...createRectNode(0), surface3d: fullConfig },
      { ...createFrameNode(0), surface3d: fullConfig },
      { ...createEllipseNode(0), surface3d: fullConfig },
      { ...createTextNode(0), surface3d: fullConfig },
      { ...makePathNode(), surface3d: fullConfig },
      { ...makeImageNode(), surface3d: fullConfig },
      { ...makeComponentInstanceNode(), surface3d: fullConfig },
    ];

    hookMocks.setForceModernEffectsOpen(true);
    try {
      for (const node of supportedNodes) {
        const panelTree = InspectorPanel(
          createBaseInspectorProps({
            selectedNode: node,
            selectedNodes: [node],
            selectedCount: 1,
            scopedNodes: [node],
          }),
        );
        const s3d = collectElements(
          panelTree,
          (el) => el.props?.['data-testid'] === 'surface3d-section',
        );
        expect(s3d, `Node type "${node.type}" should mount Surface3DSection`).toHaveLength(1);

        // All supported node types expose 3D Extrusion; Text/Path/Image respect supportsGlare rule
        const extrusionBlock = collectElements(
          s3d[0],
          (el) => el.props?.['data-testid'] === 'surface3d-extrusion-block',
        );
        expect(extrusionBlock).toHaveLength(1);

        const glareToggle = collectElements(
          s3d[0],
          (el) => el.props?.['data-testid'] === 'surface3d-interactive-glare-toggle',
        );
        if (
          node.type === 'rect' ||
          node.type === 'frame' ||
          node.type === 'ellipse' ||
          node.type === 'component-instance'
        ) {
          expect(glareToggle).toHaveLength(1);
        } else {
          expect(glareToggle).toHaveLength(0);
        }
      }
    } finally {
      hookMocks.setForceModernEffectsOpen(false);
    }
  });

  it('toggling 3D OFF preserves stored surface3d parameters without destroying document data', () => {
    const customConfig: NodeSurface3D = {
      ...createSurface3DFromPreset('isometric-card', true),
      lighting: {
        azimuth: 145,
        elevation: 52,
        intensity: 84,
        specular: 66,
        ambient: 28,
        lightColor: '#FFF7ED',
        shadowColor: '#0F172A',
      },
    };
    const rect: DesignNode = { ...createRectNode(0), surface3d: customConfig };
    const onUpdateSelected = vi.fn();
    const onCommitEdit = vi.fn();

    const tree = Surface3DSection({
      selectedNode: rect,
      onUpdateSelected,
      onCommitEdit,
    });
    const toggle = collectElements(tree, (el) => el.props?.['data-testid'] === 'surface3d-toggle')[0];
    (toggle.props?.onClick as () => void)();

    expect(onUpdateSelected).toHaveBeenCalledTimes(1);
    const [patch] = onUpdateSelected.mock.calls[0] as [Partial<DesignNode>, string?];
    expect(patch.surface3d?.enabled).toBe(false);
    expect(patch.surface3d?.lighting.azimuth).toBe(145);
    expect(patch.surface3d?.lighting.intensity).toBe(84);
    expect(patch.surface3d?.tilt?.enabled).toBe(true);
    expect(isNodeSurface3D(patch.surface3d)).toBe(true);
    expect(onCommitEdit).toHaveBeenCalledTimes(1);
  });

  it('does not reset openSections on initial mount deferred useEffect flush so fast accordion clicks are never clobbered', () => {
    const queuedEffects: Array<() => void> = [];
    const stateSetters: Array<ReturnType<typeof vi.fn>> = [];
    hookMocks.useEffect.mockImplementation((fn: () => void) => {
      queuedEffects.push(fn);
    });
    hookMocks.useState.mockImplementation((initial: unknown) => {
      const resolved = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      const setter = vi.fn();
      stateSetters.push(setter);
      return [resolved, setter];
    });

    try {
      const rect = createRectNode(0);
      const tree = InspectorPanel(
        createBaseInspectorProps({
          selectedNode: rect,
          selectedNodes: [rect],
          selectedCount: 1,
          scopedNodes: [rect],
        }),
      );
      // Force traversal of InspectorSelectedNodeBody so its hooks execute
      const modernSection = collectElements(
        tree,
        (el) => el.props?.['data-accordion-id'] === 'modern-effects',
      );
      expect(modernSection).toHaveLength(1);

      // Flush Preact's deferred mount effects (simulating afterPaint running after a user click)
      for (const effect of queuedEffects) {
        effect();
      }

      // First useState inside InspectorSelectedNodeBody is openSections; mount effect MUST NOT call its setter!
      const openSectionsSetter = stateSetters[0];
      expect(openSectionsSetter).toBeDefined();
      expect(openSectionsSetter).not.toHaveBeenCalled();
    } finally {
      hookMocks.useEffect.mockReset();
      hookMocks.useState.mockImplementation((initial: unknown) => {
        const resolved = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [resolved, vi.fn()];
      });
    }
  });
});
