import { describe, expect, it } from 'vitest';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import {
  buildLivePreviewStateMachineScript,
  buildReactStateMachineHookSource,
  compilePageStateMachinesPayload,
} from '../src/engines/animation';
import {
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationEasing,
  type AnimationStateMachine,
  type ComponentDefinition,
  type ComponentInstanceNode,
  type FolioProject,
  type LogicGraph,
  type MotionPathBinding,
  type RigDefinition,
} from '../src/core/document/types';
import {
  createEmptyDocument,
  createInitialProject,
  createRectNode,
  createTextNode,
  createVectorPathNode,
} from '../src/core/document/factory';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import {
  buildLivePreviewLogicScript,
  buildReactPageLogicPlan,
  createPrototypeRuntime,
  getLogicNodeDefinition,
  NODE_RUNTIME_PARITY_MATRIX,
  RUNTIME_FEATURE_PARITY_MATRIX,
} from '../src/engines/prototype';
import { validateLogicGraphSemantics } from '../src/engines/prototype/validator';
import {
  evaluateMotionPathAtProgress,
  evaluateMotionPathBindingAtTime,
} from '../src/core/document/pathStudio';
import { evaluateEasing } from '../src/engines/animation/easing';
import { createMorphPresetSnapshot } from '../src/core/document/pathMorph';
import { createRigidBoneBinding } from '../src/engines/rig';

interface MockSvgParent {
  readonly children: MockSvgGeometry[];
  insertBefore: (node: MockSvgGeometry, reference: MockSvgGeometry | null) => void;
  removeChild: (node: MockSvgGeometry) => void;
}

interface MockSvgGeometry {
  readonly attributes: Record<string, string>;
  readonly style: Record<string, string>;
  parentNode?: MockSvgParent;
  getTotalLength: () => number;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  cloneNode: (deep?: boolean) => MockSvgGeometry;
}

interface MockDomElement {
  readonly id: string;
  readonly trimContours: MockSvgGeometry[];
  readonly morphPaths: MockSvgGeometry[];
  readonly style: Record<string, string>;
  readonly classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    contains: (cls: string) => boolean;
  };
  getAttribute: (name: string) => string | null;
  querySelector: (selector: string) => MockSvgGeometry | null;
  querySelectorAll: (selector: string) => MockSvgGeometry[];
}

function createMockElement(
  id: string,
  trimLengths: readonly number[] = [],
  initialTrimAttributes: readonly Record<string, string>[] = [],
): MockDomElement {
  const classes = new Set<string>();
  const svgChildren: MockSvgGeometry[] = [];
  const parent: MockSvgParent = {
    children: svgChildren,
    insertBefore: (node, reference) => {
      const index = reference ? svgChildren.indexOf(reference) : -1;
      if (index < 0) svgChildren.push(node); else svgChildren.splice(index, 0, node);
      node.parentNode = parent;
    },
    removeChild: (node) => {
      const index = svgChildren.indexOf(node);
      if (index >= 0) svgChildren.splice(index, 1);
      node.parentNode = undefined;
    },
  };
  const createGeometry = (attributes: Record<string, string>, length: number, attached: boolean): MockSvgGeometry => {
    const path: MockSvgGeometry = {
      attributes: { ...attributes },
      style: {},
      ...(attached ? { parentNode: parent } : {}),
      getTotalLength: () => length,
      getAttribute: (name) => path.attributes[name] ?? null,
      setAttribute: (name, value) => { path.attributes[name] = value; },
      removeAttribute: (name) => { delete path.attributes[name]; },
      cloneNode: () => createGeometry(path.attributes, length, false),
    };
    if (attached) svgChildren.push(path);
    return path;
  };
  const trimContours = trimLengths.map((length, index) =>
    createGeometry(initialTrimAttributes[index] ?? {}, length, true),
  );
  const morphPaths = initialTrimAttributes.map((attributes, index) =>
    createGeometry(attributes, trimLengths[index] ?? 100, true),
  );
  return {
    id,
    style: {},
    classList: {
      add: (...cls: string[]) => cls.forEach((clsName) => classes.add(clsName)),
      remove: (...cls: string[]) => cls.forEach((clsName) => classes.delete(clsName)),
      contains: (cls: string) => classes.has(cls),
    },
    trimContours,
    morphPaths,
    getAttribute: (name) => (name === "data-folio-id" ? id : null),
    querySelector: (selector) => selector === "svg path" ? morphPaths[0] ?? trimContours[0] ?? null : null,
    querySelectorAll: (selector) => {
      if (selector === "[data-folio-trim-contour]") return trimContours;
      if (selector === "[data-folio-morph-path]") return morphPaths;
      return [];
    },
  };
}
function runScriptInMockDom(
  script: string,
  nodeIds: readonly string[],
  trimLengthsByNodeId: Readonly<Record<string, readonly number[]>> = {},
  initialTrimAttributesByNodeId: Readonly<Record<string, readonly Record<string, string>[]>> = {},
  options: { initialReducedMotion?: boolean; enableAnimationFrame?: boolean } = {},
) {
  const elements = new Map<string, MockDomElement>();
  for (const id of nodeIds) {
    elements.set(id, createMockElement(id, trimLengthsByNodeId[id] ?? [], initialTrimAttributesByNodeId[id] ?? []));
  }
  const messageListeners: Array<(evt: { data: unknown }) => void> = [];
  const postedToParent: unknown[] = [];
  const reducedMotionListeners = new Set<(event: { matches: boolean }) => void>();
  let reducedMotion = options.initialReducedMotion ?? false;
  const mediaQuery = {
    get matches() {
      return reducedMotion;
    },
    addEventListener: (type: string, listener: (event: { matches: boolean }) => void) => {
      if (type === 'change') reducedMotionListeners.add(listener);
    },
    removeEventListener: (type: string, listener: (event: { matches: boolean }) => void) => {
      if (type === 'change') reducedMotionListeners.delete(listener);
    },
  };

  let nextAnimationFrameId = 1;
  const scheduledAnimationFrames = new Map<number, (timestampMs: number) => void>();
  const requestAnimationFrameMock = options.enableAnimationFrame
    ? (callback: (timestampMs: number) => void) => {
        const id = nextAnimationFrameId++;
        scheduledAnimationFrames.set(id, callback);
        return id;
      }
    : undefined;
  const cancelAnimationFrameMock = options.enableAnimationFrame
    ? (id: number) => {
        scheduledAnimationFrames.delete(id);
      }
    : undefined;

  const mockDocument = {
    documentElement: createMockElement('__doc__'),
    querySelector: (selector: string) => {
      const m = /^\[data-folio-id="([^"]+)"\]$/.exec(selector);
      if (!m) return null;
      return elements.get(m[1]) ?? null;
    },
    querySelectorAll: (selector: string) => {
      if (selector === '[data-folio-id]') {
        return Array.from(elements.values());
      }
      const m = /^\[data-folio-id="([^"]+)"\]$/.exec(selector);
      if (!m) return [];
      const el = elements.get(m[1]);
      return el ? [el] : [];
    },
  };

  const mockWindow: Record<string, unknown> = {
    document: mockDocument,
    addEventListener: (type: string, fn: (evt: { data: unknown }) => void) => {
      if (type === 'message') messageListeners.push(fn);
    },
    removeEventListener: (type: string, fn: (evt: { data: unknown }) => void) => {
      if (type === 'message') {
        const idx = messageListeners.indexOf(fn);
        if (idx >= 0) messageListeners.splice(idx, 1);
      }
    },
    parent: {
      postMessage: (msg: unknown) => {
        postedToParent.push(msg);
      },
    },
    matchMedia: () => mediaQuery,
  };
  mockWindow.window = mockWindow;

  // Execute the emitted CSP-safe browser script against its isolated mock browser APIs.
  const runner = new Function('window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', script);
  runner(mockWindow, mockDocument, requestAnimationFrameMock, cancelAnimationFrameMock);

  return {
    elements,
    postedToParent,
    api: mockWindow.__FOLIO_SM__ as {
      dispatch: (cmd: Record<string, unknown>) => boolean;
      setParameter: (
        machineId: string,
        parameterId: string,
        value: boolean | number,
        instanceId?: string,
      ) => boolean;
      fireTrigger: (machineId: string, parameterId: string, instanceId?: string) => boolean;
      reset: (machineId?: string, instanceId?: string) => boolean;
      pause: () => boolean;
      resume: () => boolean;
      step: (dtMs: number) => void;
      getSnapshots: () => Array<{
        scopeKey: string;
        machineId: string;
        instanceId: string | null;
        activeStateId: string;
        activeStateName: string;
        activeStateTimeMs: number;
        exited: boolean;
        transition: { fromStateId: string; toStateId: string; progress: number } | null;
        parameters: Array<{ id: string; name: string; type: string; value: unknown }>;
      }>;
      getTrackDiagnostics: () => Array<{
        code: string;
        property: string;
        scopeKey: string;
        machineId: string;
      }>;
    },
    sendParentMessage: (data: unknown) => {
      for (const fn of messageListeners) {
        fn({ data });
      }
    },
    setReducedMotion: (nextValue: boolean) => {
      reducedMotion = nextValue;
      for (const listener of reducedMotionListeners) listener({ matches: nextValue });
    },
    pendingAnimationFrameCount: () => scheduledAnimationFrames.size,
  };
}

function buildTestProjectWithPageAndComponentStateMachines(): {
  project: FolioProject;
  pageId: string;
  heroBoxId: string;
  pageSmId: string;
  compSmId: string;
  instAId: string;
  instBId: string;
  compChildId: string;
} {
  const baseProject = createInitialProject('State Machine E2E Studio');
  const page = baseProject.pages[0];

  const NOW_ISO = '2026-12-01T00:00:00.000Z';

  const heroBox = {
    ...createRectNode(0),
    id: 'hero-box',
    name: 'Hero Box',
    x: 100,
    y: 80,
    width: 200,
    height: 120,
    opacity: 1,
    style: { fill: '#2563EB', stroke: 'transparent', strokeWidth: 0, radius: 12 },
  };

  const clipIdle: AnimationClip = {
    id: 'clip-idle',
    name: 'Idle Clip',
    pageId: page.id,
    durationMs: 1000,
    loop: true,
    autoplay: false,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    tracks: [
      {
        id: 'tr-idle-x',
        targetNodeId: heroBox.id,
        property: 'x',
        keyframes: [{ id: 'kf-ix-0', timeMs: 0, value: 100, easing: 'linear' }],
      },
      {
        id: 'tr-idle-op',
        targetNodeId: heroBox.id,
        property: 'opacity',
        keyframes: [{ id: 'kf-iop-0', timeMs: 0, value: 1, easing: 'linear' }],
      },
    ],
  };

  const clipActive: AnimationClip = {
    id: 'clip-active',
    name: 'Active Clip',
    pageId: page.id,
    durationMs: 1000,
    loop: false,
    autoplay: false,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    tracks: [
      {
        id: 'tr-act-x',
        targetNodeId: heroBox.id,
        property: 'x',
        keyframes: [{ id: 'kf-ax-0', timeMs: 0, value: 300, easing: 'linear' }],
      },
      {
        id: 'tr-act-op',
        targetNodeId: heroBox.id,
        property: 'opacity',
        keyframes: [{ id: 'kf-aop-0', timeMs: 0, value: 0.4, easing: 'linear' }],
      },
    ],
  };

  const pageSm: AnimationStateMachine = {
    id: 'sm-page-hero',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    name: 'Hero Controller',
    pageId: page.id,
    enabled: true,
    exitBehavior: 'hold-last-pose',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    parameters: [
      { id: 'p-open', name: 'isOpen', type: 'boolean', defaultValue: false },
      { id: 'p-speed', name: 'speed', type: 'number', defaultValue: 0, min: 0, max: 10 },
      { id: 'p-burst', name: 'burst', type: 'trigger' },
    ],
    states: [
      { id: 'st-idle', name: 'Idle', clipId: clipIdle.id, playbackMode: 'loop', speed: 1 },
      { id: 'st-active', name: 'Active', clipId: clipActive.id, playbackMode: 'hold', speed: 1 },
    ],
    defaultStateId: 'st-idle',
    transitions: [
      {
        id: 'tr-open',
        fromStateId: 'st-idle',
        toStateId: 'st-active',
        conditions: [{ id: 'c-open', parameterId: 'p-open', op: 'isTrue' }],
        durationMs: 200,
        easing: 'linear',
        hasExitTime: false,
        priority: 10,
        interruptionPolicy: 'any',
      },
      {
        id: 'tr-close',
        fromStateId: 'st-active',
        toStateId: 'st-idle',
        conditions: [{ id: 'c-close', parameterId: 'p-open', op: 'isFalse' }],
        durationMs: 0,
        easing: 'linear',
        hasExitTime: false,
        priority: 10,
        interruptionPolicy: 'any',
      },
    ],
  };

  const badgeRect = {
    ...createRectNode(1),
    id: 'badge-rect',
    name: 'Badge Rect',
    x: 0,
    y: 0,
    width: 80,
    height: 40,
    opacity: 1,
    style: { fill: '#10B981', stroke: 'transparent', strokeWidth: 0, radius: 8 },
  };

  const compOffClip: AnimationClip = {
    id: 'clip-badge-off',
    name: 'Badge Off',
    pageId: 'component',
    durationMs: 500,
    loop: false,
    autoplay: false,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    tracks: [
      {
        id: 'tr-boff-op',
        targetNodeId: badgeRect.id,
        property: 'opacity',
        keyframes: [{ id: 'kf-boff-0', timeMs: 0, value: 0.5, easing: 'linear' }],
      },
    ],
  };

  const compOnClip: AnimationClip = {
    id: 'clip-badge-on',
    name: 'Badge On',
    pageId: 'component',
    durationMs: 500,
    loop: false,
    autoplay: false,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    tracks: [
      {
        id: 'tr-bon-op',
        targetNodeId: badgeRect.id,
        property: 'opacity',
        keyframes: [{ id: 'kf-bon-0', timeMs: 0, value: 1, easing: 'linear' }],
      },
    ],
  };

  const compSm: AnimationStateMachine = {
    id: 'sm-comp-badge',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    name: 'Badge Toggle',
    pageId: 'component',
    enabled: true,
    exitBehavior: 'hold-last-pose',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    parameters: [{ id: 'cp-lit', name: 'lit', type: 'boolean', defaultValue: false }],
    states: [
      { id: 'cst-off', name: 'Off', clipId: compOffClip.id, playbackMode: 'hold', speed: 1 },
      { id: 'cst-on', name: 'On', clipId: compOnClip.id, playbackMode: 'hold', speed: 1 },
    ],
    defaultStateId: 'cst-off',
    transitions: [
      {
        id: 'ctr-on',
        fromStateId: 'cst-off',
        toStateId: 'cst-on',
        conditions: [{ id: 'cc-on', parameterId: 'cp-lit', op: 'isTrue' }],
        durationMs: 0,
        easing: 'linear',
        hasExitTime: false,
        priority: 5,
        interruptionPolicy: 'any',
      },
      {
        id: 'ctr-off',
        fromStateId: 'cst-on',
        toStateId: 'cst-off',
        conditions: [{ id: 'cc-off', parameterId: 'cp-lit', op: 'isFalse' }],
        durationMs: 0,
        easing: 'linear',
        hasExitTime: false,
        priority: 5,
        interruptionPolicy: 'any',
      },
    ],
  };

  const badgeComp: ComponentDefinition = {
    id: 'comp-badge',
    name: 'Interactive Badge',
    scope: 'global',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    document: {
      ...createEmptyDocument('Badge Doc'),
      width: 80,
      height: 40,
      nodes: [badgeRect],
    },
    animations: [compOffClip, compOnClip],
    stateMachines: [compSm],
  };

  const instA: ComponentInstanceNode = {
    id: 'inst-badge-a',
    type: 'component-instance',
    name: 'Badge A',
    parentId: null,
    componentId: badgeComp.id,
    x: 40,
    y: 240,
    width: 80,
    height: 40,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    overrides: {},
  };

  const instB: ComponentInstanceNode = {
    id: 'inst-badge-b',
    type: 'component-instance',
    name: 'Badge B',
    parentId: null,
    componentId: badgeComp.id,
    x: 160,
    y: 240,
    width: 80,
    height: 40,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    overrides: {},
  };

  const updatedPage = {
    ...page,
    document: {
      ...page.document,
      nodes: [heroBox, instA, instB],
    },
  };

  const project: FolioProject = {
    ...baseProject,
    pages: [updatedPage],
    components: [badgeComp],
    animations: [clipIdle, clipActive],
    stateMachines: [pageSm],
  };

  return {
    project,
    pageId: updatedPage.id,
    heroBoxId: heroBox.id,
    pageSmId: pageSm.id,
    compSmId: compSm.id,
    instAId: instA.id,
    instBId: instB.id,
    compChildId: badgeRect.id,
  };
}

function runReactStateMachineHookInMockDom(
  source: string,
  machines: readonly unknown[],
  initialReducedMotion: boolean,
) {
  let reducedMotion = initialReducedMotion;
  const reducedMotionListeners = new Set<(event: { matches: boolean }) => void>();
  const mediaQuery = {
    get matches() { return reducedMotion; },
    addEventListener: (type: string, listener: (event: { matches: boolean }) => void) => {
      if (type === 'change') reducedMotionListeners.add(listener);
    },
    removeEventListener: (type: string, listener: (event: { matches: boolean }) => void) => {
      if (type === 'change') reducedMotionListeners.delete(listener);
    },
  };

  const scheduledFrames = new Map<number, (timestampMs: number) => void>();
  let nextFrameId = 1;
  const requestFrame = (callback: (timestampMs: number) => void): number => {
    const id = nextFrameId++;
    scheduledFrames.set(id, callback);
    return id;
  };
  const cancelFrame = (id: number): void => {
    scheduledFrames.delete(id);
  };

  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const mockWindow: Record<string, unknown> = {
    matchMedia: () => mediaQuery,
    addEventListener: (type: string, listener: (...args: unknown[]) => void) => {
      let listeners = windowListeners.get(type);
      if (!listeners) {
        listeners = new Set();
        windowListeners.set(type, listeners);
      }
      listeners.add(listener);
    },
    removeEventListener: (type: string, listener: (...args: unknown[]) => void) => {
      windowListeners.get(type)?.delete(listener);
    },
  };
  mockWindow.window = mockWindow;

  const documentListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const mockDocument = {
    addEventListener: (type: string, listener: (...args: unknown[]) => void) => {
      let listeners = documentListeners.get(type);
      if (!listeners) {
        listeners = new Set();
        documentListeners.set(type, listeners);
      }
      listeners.add(listener);
    },
    removeEventListener: (type: string, listener: (...args: unknown[]) => void) => {
      documentListeners.get(type)?.delete(listener);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  const js = transpileModule(source, {
    compilerOptions: {
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2020,
    },
  }).outputText;
  const moduleExports: Record<string, unknown> = {};
  let effectCleanup: (() => void) | undefined;
  const mockRequire = (id: string) => {
    if (id === 'react') {
      return {
        useEffect: (effect: () => void | (() => void)) => {
          effectCleanup = effect() || undefined;
        },
      };
    }
    throw new Error(`Unexpected generated runtime import: ${id}`);
  };

  new Function(
    'exports',
    'require',
    'window',
    'document',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    js,
  )(
    moduleExports,
    mockRequire,
    mockWindow,
    mockDocument,
    requestFrame,
    cancelFrame,
  );

  const runtimeModule = moduleExports as {
    useFolioStateMachine: (compiledMachines: readonly unknown[]) => void;
  };
  runtimeModule.useFolioStateMachine(machines);

  return {
    api: mockWindow.__FOLIO_SM__ as { pause: () => boolean; resume: () => boolean },
    pendingAnimationFrameCount: () => scheduledFrames.size,
    setReducedMotion: (nextValue: boolean) => {
      reducedMotion = nextValue;
      for (const listener of reducedMotionListeners) listener({ matches: nextValue });
    },
    dispose: () => effectCleanup?.(),
    reducedMotionListenerCount: () => reducedMotionListeners.size,
  };
}

describe('Phase 2E.3: End-to-End State Machine Runtime, Codegen & Node Logic Bridge', () => {
  it('compiles Page State Machines + isolated per-instance Component State Machines', () => {
    const { project, pageSmId, compSmId, instAId, instBId, compChildId } =
      buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];

    const payload = compilePageStateMachinesPayload(project, page);
    expect(payload).toHaveLength(3);

    const pageEntry = payload.find((m) => m.scopeKind === 'page');
    expect(pageEntry).toBeDefined();
    expect(pageEntry!.machineId).toBe(pageSmId);
    expect(pageEntry!.instanceId).toBeNull();

    const compEntries = payload.filter((m) => m.scopeKind === 'component-instance');
    expect(compEntries).toHaveLength(2);
    const entryA = compEntries.find((m) => m.instanceId === instAId);
    const entryB = compEntries.find((m) => m.instanceId === instBId);
    expect(entryA).toBeDefined();
    expect(entryB).toBeDefined();
    expect(entryA!.machineId).toBe(compSmId);
    expect(entryB!.machineId).toBe(compSmId);
    expect(entryA!.scopeKey).not.toBe(entryB!.scopeKey);
    expect(entryA!.baseNodes[`${instAId}__${compChildId}`]).toBeDefined();
    expect(entryB!.baseNodes[`${instBId}__${compChildId}`]).toBeDefined();
  });

  it('bakes authored phoneme timelines into additive bone tracks for HTML5 and React export', () => {
    const { project, pageId } = buildTestProjectWithPageAndComponentStateMachines();
    const originalPage = project.pages.find((candidate) => candidate.id === pageId)!;
    const faceMesh = originalPage.document.nodes.find((node) => node.id === 'hero-box');
    if (!faceMesh) throw new Error('Facial export fixture mesh is missing.');
    const faceRigDraft: RigDefinition = {
      id: 'rig-export-face',
      name: 'Export Face',
      schemaVersion: 1,
      rootBoneId: 'root',
      rootAnchor: { x: 0, y: 0 },
      bones: [
        {
          id: 'root',
          name: 'Root',
          parentBoneId: null,
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
          joint: { type: 'fixed' },
          capabilities: {},
        },
        {
          id: 'jaw',
          name: 'Jaw',
          parentBoneId: 'root',
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 12 },
          joint: { type: 'hinge' },
          capabilities: {},
        },
      ],
      bindings: [],
    };
    const faceRig: RigDefinition = {
      ...faceRigDraft,
      bindings: [createRigidBoneBinding(faceRigDraft, 'jaw', faceMesh)],
    };
    const speechTrack = {
      id: 'facial-phonemes',
      rigId: faceRig.id,
      coarticulationMs: 50,
      tokens: [{ id: 'phoneme-aa', phoneme: 'AA' as const, startMs: 100, endMs: 250 }],
    };
    const animations = (project.animations ?? []).map((clip) =>
      clip.id === 'clip-active'
        ? { ...clip, facialPhonemeTracks: [speechTrack] }
        : clip,
    );
    const pageWithFaceRig = {
      ...originalPage,
      document: {
        ...originalPage.document,
        rigs: [faceRig],
      },
    };
    const exportProject: FolioProject = {
      ...project,
      pages: project.pages.map((candidate) =>
        candidate.id === pageId ? pageWithFaceRig : candidate,
      ),
      animations,
    };
    const exportPage = exportProject.pages.find((candidate) => candidate.id === pageId)!;
    const payload = compilePageStateMachinesPayload(exportProject, exportPage);
    const pageMachine = payload.find((entry) => entry.scopeKind === 'page');
    expect(pageMachine).toBeDefined();

    const compiledClip = pageMachine!.clips['clip-active'];
    const jawTrack = compiledClip.boneTracks?.find(
      (track) => track.rigId === faceRig.id && track.boneId === 'jaw',
    );
    expect(jawTrack?.blendMode).toBe('additive');
    expect(jawTrack?.keyframes.find((keyframe) => keyframe.timeMs === 100)?.pose.rotationDeg)
      .toBeCloseTo(32);

    const html5Runtime = buildLivePreviewStateMachineScript(exportProject, exportPage);
    expect(html5Runtime).toContain('"blendMode":"additive"');
    const reactRuntime = buildReactStateMachineHookSource();
    expect(reactRuntime).toContain('tr.blendMode === "additive"');

    // Component-scoped phoneme tracks must compile through the same baked bone-track path
    // for every placed instance, without a separate browser-side facial runtime.
    const originalComponent = exportProject.components.find((entry) => entry.id === 'comp-badge');
    if (!originalComponent) throw new Error('Facial export fixture component is missing.');
    const componentMesh = originalComponent.document.nodes.find((node) => node.id === 'badge-rect');
    if (!componentMesh) throw new Error('Facial export fixture component mesh is missing.');
    const componentFaceRigDraft: RigDefinition = {
      id: 'rig-component-export-face',
      name: 'Component Export Face',
      schemaVersion: 1,
      rootBoneId: 'root',
      rootAnchor: { x: 0, y: 0 },
      bones: [
        {
          id: 'root',
          name: 'Root',
          parentBoneId: null,
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
          joint: { type: 'fixed' },
          capabilities: {},
        },
        {
          id: 'jaw',
          name: 'Jaw',
          parentBoneId: 'root',
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 12 },
          joint: { type: 'hinge' },
          capabilities: {},
        },
      ],
      bindings: [],
    };
    const componentFaceRig: RigDefinition = {
      ...componentFaceRigDraft,
      bindings: [createRigidBoneBinding(componentFaceRigDraft, 'jaw', componentMesh)],
    };
    const componentAnimations = (originalComponent.animations ?? []).map((clip) =>
      clip.id === 'clip-badge-on'
        ? {
            ...clip,
            facialPhonemeTracks: [{
              id: 'component-facial-phonemes',
              rigId: componentFaceRig.id,
              coarticulationMs: 50,
              tokens: [{ id: 'component-phoneme-aa', phoneme: 'AA' as const, startMs: 80, endMs: 220 }],
            }],
          }
        : clip,
    );
    const projectWithComponentFace: FolioProject = {
      ...exportProject,
      components: exportProject.components.map((entry) => entry.id === originalComponent.id
        ? {
            ...entry,
            document: { ...entry.document, rigs: [componentFaceRig] },
            animations: componentAnimations,
          }
        : entry),
    };
    const componentPayload = compilePageStateMachinesPayload(projectWithComponentFace, exportPage);
    const componentEntries = componentPayload.filter((entry) => entry.scopeKind === 'component-instance');
    expect(componentEntries).toHaveLength(2);
    for (const entry of componentEntries) {
      const compiledComponentClip = entry.clips['clip-badge-on'];
      const componentJawTrack = compiledComponentClip.boneTracks?.find(
        (track) => track.rigId === componentFaceRig.id && track.boneId === 'jaw',
      );
      expect(componentJawTrack?.blendMode).toBe('additive');
      expect(componentJawTrack?.keyframes.find((keyframe) => keyframe.timeMs === 80)?.pose.rotationDeg)
        .toBeCloseTo(32);
    }
  });

  it('reports State Machine tracks omitted by the DOM runtime and exposes diagnostics to preview/export consumers', () => {
    const { project, heroBoxId } = buildTestProjectWithPageAndComponentStateMachines();
    const basePage = project.pages[0];
    const unsupportedTrimTarget = { ...createTextNode(0), id: 'unsupported-trim-target' };
    const pageWithUnsupportedTrimTarget = {
      ...basePage,
      document: { ...basePage.document, nodes: [...basePage.document.nodes, unsupportedTrimTarget] },
    };
    const baseClip = project.animations?.find((clip) => clip.id === 'clip-idle');
    if (!baseClip) throw new Error('Expected idle clip in State Machine fixture.');

    const clipWithUnsupportedTracks: AnimationClip = {
      ...baseClip,
      tracks: [
        ...baseClip.tracks,
        {
          id: 'tr-unsupported-morph',
          targetNodeId: heroBoxId,
          property: 'pathMorph',
          keyframes: [{ id: 'kf-unsupported-morph', timeMs: 0, value: '{}', easing: 'linear' }],
        },
        {
          id: 'tr-unsupported-motion-path',
          targetNodeId: heroBoxId,
          property: 'motionPathProgress',
          keyframes: [{ id: 'kf-unsupported-motion-path', timeMs: 0, value: 50, easing: 'linear' }],
        },
        {
          id: 'tr-unsupported-trim',
          targetNodeId: unsupportedTrimTarget.id,
          property: 'trimStart',
          keyframes: [{ id: 'kf-unsupported-trim', timeMs: 0, value: 20, easing: 'linear' }],
        },
        {
          id: 'tr-missing-target',
          targetNodeId: 'missing-runtime-target',
          property: 'x',
          keyframes: [{ id: 'kf-missing-target', timeMs: 0, value: 80, easing: 'linear' }],
        },
      ],
    };
    const projectWithUnsupportedTracks: FolioProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === basePage.id ? pageWithUnsupportedTrimTarget : candidate),
      animations: project.animations?.map((clip) =>
        clip.id === baseClip.id ? clipWithUnsupportedTracks : clip,
      ),
    };
    const page = projectWithUnsupportedTracks.pages[0];
    const payload = compilePageStateMachinesPayload(projectWithUnsupportedTracks, page);
    const pageMachine = payload.find((machine) => machine.scopeKind === 'page');
    expect(pageMachine).toBeDefined();
    expect(pageMachine!.trackDiagnostics.map((item) => [item.code, item.property])).toEqual([
      ['unsupported-property', 'pathMorph'],
      ['unsupported-property', 'motionPathProgress'],
      ['unsupported-property', 'trimStart'],
      ['missing-target', 'x'],
    ]);
    expect(pageMachine!.clips[baseClip.id]?.tracks.map((track) => track.property)).toContain('opacity');
    expect(pageMachine!.trackDiagnostics.every((item) => item.severity === 'warning')).toBe(true);

    const livePreviewScript = buildLivePreviewStateMachineScript(projectWithUnsupportedTracks, page);
    expect(livePreviewScript).toContain('getTrackDiagnostics');
    expect(livePreviewScript).toContain('trackDiagnostics');
    const livePreviewRuntime = runScriptInMockDom(livePreviewScript!, [heroBoxId]);
    expect(livePreviewRuntime.api.getTrackDiagnostics().map((item) => [item.code, item.property])).toEqual([
      ['unsupported-property', 'pathMorph'],
      ['unsupported-property', 'motionPathProgress'],
      ['unsupported-property', 'trimStart'],
      ['missing-target', 'x'],
    ]);
    const reactHook = buildReactStateMachineHookSource();
    expect(reactHook).toContain('FolioStateMachineTrackDiagnostic');
    expect(reactHook).toContain('getTrackDiagnostics');
  });

  it('plays State Machine Path Morph geometry, cross-fades compatible shapes, and restores the base SVG path', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const baseClip = project.animations?.find((clip) => clip.id === 'clip-idle');
    if (!baseClip) throw new Error('Expected idle clip in State Machine fixture.');

    const square = createMorphPresetSnapshot('square', 200, 120);
    const triangle = createMorphPresetSnapshot('triangle', 200, 120);
    const clipWithMorph: AnimationClip = {
      ...baseClip,
      tracks: [
        ...baseClip.tracks,
        {
          id: 'tr-sm-path-morph',
          targetNodeId: heroBoxId,
          property: 'pathMorph',
          keyframes: [
            { id: 'kf-sm-morph-square', timeMs: 0, value: square, easing: 'linear' },
            { id: 'kf-sm-morph-triangle', timeMs: 1000, value: triangle, easing: 'ease-in-out' },
          ],
        },
      ],
    };
    const projectWithMorph: FolioProject = {
      ...project,
      animations: project.animations?.map((clip) => clip.id === baseClip.id ? clipWithMorph : clip),
    };

    const payload = compilePageStateMachinesPayload(projectWithMorph, page);
    const machine = payload.find((item) => item.scopeKind === 'page');
    expect(machine).toBeDefined();
    const compiledClip = machine!.clips[baseClip.id];
    expect(compiledClip.morphTracks).toHaveLength(1);
    expect(compiledClip.morphTracks?.[0].nodeId).toBe(heroBoxId);
    expect(compiledClip.morphTracks?.[0].segments).toHaveLength(1);
    expect(compiledClip.tracks.map((track) => track.property)).not.toContain('pathMorph');
    expect(machine!.baseNodes[heroBoxId].isMorphCapable).toBe(true);
    expect(machine!.trackDiagnostics).toEqual([]);

    const script = buildLivePreviewStateMachineScript(projectWithMorph, page);
    expect(script).toContain('evalSmMorphTrack');
    expect(script).toContain('applySmMorphToElement');
    expect(script).toContain('applySmMorphCrossFadeToElement');
    expect(script).toContain('syncSmMorphClipPaths');
    expect(script).toContain('syncSmMorphTrimContours');
    const runtime = runScriptInMockDom(
      script!,
      [heroBoxId],
      { [heroBoxId]: [100] },
      { [heroBoxId]: [{ d: 'M 0 0 L 200 0 Z', 'fill-rule': 'nonzero' }] },
    );
    const path = runtime.elements.get(heroBoxId)!.morphPaths[0];
    const originalD = 'M 0 0 L 200 0 Z';
    expect(path.getAttribute('d')).not.toBe(originalD);
    for (let i = 0; i < 4; i++) runtime.api.step(100);
    const midMorphD = path.getAttribute('d');
    expect(midMorphD).toBeTruthy();
    expect(midMorphD).toContain('C');

    expect(runtime.api.setParameter(pageSmId, 'p-open', true)).toBe(true);
    runtime.api.step(100);
    expect(Number(path.style.opacity)).toBeGreaterThan(0);
    expect(Number(path.style.opacity)).toBeLessThan(1);
    expect(path.parentNode?.children.length).toBeGreaterThan(2);
    runtime.api.step(100);
    expect(path.getAttribute('d')).toBe(originalD);
    expect(path.style.opacity).toBe('');
    expect(path.parentNode?.children.length).toBe(2);
    expect(path.getAttribute('fill-rule')).toBe('nonzero');

    const reactHook = buildReactStateMachineHookSource();
    expect(reactHook).toContain('evalSmMorphTrack');
    expect(reactHook).toContain('morphTracks');
  });

  it('applies State Machine drop-shadow channels with base-relative cross-fades and restores the original shadow', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const hero = page.document.nodes.find((node) => node.id === heroBoxId);
    if (!hero) throw new Error('Expected Hero Box in State Machine fixture.');
    const pageWithBaseShadow = {
      ...page,
      document: {
        ...page.document,
        nodes: page.document.nodes.map((node) => node.id === heroBoxId
          ? {
              ...node,
              effects: [{
                id: 'fx-base-shadow',
                type: 'drop-shadow' as const,
                x: 2,
                y: 4,
                blur: 6,
                spread: 1,
                color: 'rgba(15, 23, 42, 0.5)',
                visible: true,
              }],
            }
          : node),
      },
    };
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');
    const shadowTracks: AnimationClip['tracks'] = [
      { id: 'tr-shadow-x', targetNodeId: heroBoxId, property: 'shadowOffsetX', keyframes: [{ id: 'kf-shadow-x', timeMs: 0, value: 6, easing: 'linear' }] },
      { id: 'tr-shadow-y', targetNodeId: heroBoxId, property: 'shadowOffsetY', keyframes: [{ id: 'kf-shadow-y', timeMs: 0, value: 8, easing: 'linear' }] },
      { id: 'tr-shadow-blur', targetNodeId: heroBoxId, property: 'shadowBlur', keyframes: [{ id: 'kf-shadow-blur', timeMs: 0, value: 12, easing: 'linear' }] },
      { id: 'tr-shadow-spread', targetNodeId: heroBoxId, property: 'shadowSpread', keyframes: [{ id: 'kf-shadow-spread', timeMs: 0, value: 5, easing: 'linear' }] },
      { id: 'tr-shadow-opacity', targetNodeId: heroBoxId, property: 'shadowOpacity', keyframes: [{ id: 'kf-shadow-opacity', timeMs: 0, value: 0.8, easing: 'linear' }] },
    ];
    const projectWithShadow: FolioProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? pageWithBaseShadow : candidate),
      animations: project.animations?.map((clip) => clip.id === activeClip.id
        ? { ...clip, tracks: [...clip.tracks, ...shadowTracks] }
        : clip),
    };
    const payload = compilePageStateMachinesPayload(projectWithShadow, pageWithBaseShadow);
    const pageMachine = payload.find((machine) => machine.machineId === pageSmId);
    expect(pageMachine).toBeDefined();
    expect(pageMachine!.trackDiagnostics).toEqual([]);
    expect(pageMachine!.clips[activeClip.id]?.tracks.map((track) => track.property)).toEqual(
      expect.arrayContaining(['shadowOffsetX', 'shadowOffsetY', 'shadowBlur', 'shadowSpread', 'shadowOpacity']),
    );
    expect(pageMachine!.baseNodes[heroBoxId]).toMatchObject({
      shadowOffsetX: 2,
      shadowOffsetY: 4,
      shadowBlur: 6,
      shadowSpread: 1,
      shadowOpacity: 0.5,
      shadowColor: 'rgba(15, 23, 42, 0.5)',
      hasDropShadow: true,
    });

    const script = buildLivePreviewStateMachineScript(projectWithShadow, pageWithBaseShadow);
    if (!script) throw new Error('Expected Live Preview State Machine script.');
    const dom = runScriptInMockDom(script, [heroBoxId]);
    const element = dom.elements.get(heroBoxId);
    expect(element?.style.boxShadow).toBe('2px 4px 6px 1px rgba(15,23,42,0.5)');

    expect(dom.api.setParameter(pageSmId, 'p-open', true)).toBe(true);
    dom.api.step(100);
    expect(element?.style.boxShadow).toBe('4px 6px 9px 3px rgba(15,23,42,0.65)');

    dom.api.step(100);
    expect(element?.style.boxShadow).toBe('6px 8px 12px 5px rgba(15,23,42,0.8)');

    expect(dom.api.setParameter(pageSmId, 'p-open', false)).toBe(true);
    dom.api.step(16);
    expect(element?.style.boxShadow).toBe('2px 4px 6px 1px rgba(15,23,42,0.5)');

    // A node without a base shadow must not retain the animated shadow after returning to Idle.
    const pageWithoutShadow = project.pages[0];
    const projectWithoutBaseShadow: FolioProject = {
      ...project,
      animations: project.animations?.map((clip) => clip.id === activeClip.id
        ? { ...clip, tracks: [...clip.tracks, ...shadowTracks] }
        : clip),
    };
    const scriptWithoutBaseShadow = buildLivePreviewStateMachineScript(projectWithoutBaseShadow, pageWithoutShadow);
    if (!scriptWithoutBaseShadow) throw new Error('Expected State Machine script without a base shadow.');
    const domWithoutBaseShadow = runScriptInMockDom(scriptWithoutBaseShadow, [heroBoxId]);
    const elementWithoutBaseShadow = domWithoutBaseShadow.elements.get(heroBoxId);
    expect(domWithoutBaseShadow.api.setParameter(pageSmId, 'p-open', true)).toBe(true);
    domWithoutBaseShadow.api.step(100);
    expect(elementWithoutBaseShadow?.style.boxShadow).toBe('3px 4px 6px 2.5px rgba(15,23,42,0.4)');
    domWithoutBaseShadow.api.step(100);
    expect(elementWithoutBaseShadow?.style.boxShadow).toBe('6px 8px 12px 5px rgba(15,23,42,0.8)');
    expect(domWithoutBaseShadow.api.setParameter(pageSmId, 'p-open', false)).toBe(true);
    domWithoutBaseShadow.api.step(16);
    expect(elementWithoutBaseShadow?.style.boxShadow).toBe('none');
  });


  it('animates Trim Path on SVG paths and shape overlays, blends modes, and restores original dash attributes', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');

    const originalHero = page.document.nodes.find((node) => node.id === heroBoxId);
    if (!originalHero || originalHero.type !== 'rect') throw new Error('Expected Hero Box rect in State Machine fixture.');
    const heroWithStroke = {
      ...originalHero,
      style: {
        ...originalHero.style,
        stroke: '#2563EB',
        strokeWidth: 4,
        strokeDasharray: '8 4',
        trimStart: 0,
        trimEnd: 100,
        trimOffset: 0,
        trimMode: 'simultaneous' as const,
      },
    };
    const basePath = createVectorPathNode([
      { id: 'trim-p0', x: 0, y: 0, pointType: 'corner' },
      { id: 'trim-p1', x: 100, y: 0, pointType: 'corner' },
    ], {
      id: 'state-machine-trim-path',
      name: 'State Machine Trim Path',
      closed: false,
      fill: 'none',
      stroke: '#2563EB',
      strokeWidth: 4,
      strokeDasharray: '8 4',
    });
    const trimPath = {
      ...basePath,
      style: {
        ...basePath.style,
        trimStart: 0,
        trimEnd: 100,
        trimOffset: 0,
        trimMode: 'simultaneous' as const,
      },
    };
    const compoundBase = createVectorPathNode([
      { id: 'compound-p0', x: 0, y: 0, pointType: 'corner' },
      { id: 'compound-p1', x: 100, y: 0, pointType: 'corner' },
    ], {
      id: 'state-machine-trim-compound',
      name: 'Sequential Trim Path',
      closed: false,
      fill: 'none',
      stroke: '#2563EB',
      strokeWidth: 4,
      strokeDasharray: '8 4',
    });
    const compoundPath = {
      ...compoundBase,
      subpaths: [{
        points: [
          { id: 'compound-sub-p0', x: 0, y: 10, pointType: 'corner' as const },
          { id: 'compound-sub-p1', x: 100, y: 10, pointType: 'corner' as const },
        ],
        closed: false,
      }],
      style: {
        ...compoundBase.style,
        trimStart: 0,
        trimEnd: 100,
        trimOffset: 0,
        trimMode: 'sequential' as const,
      },
    };
    const pageWithTrim = {
      ...page,
      document: {
        ...page.document,
        nodes: [
          ...page.document.nodes.map((node) => node.id === heroBoxId ? heroWithStroke : node),
          trimPath,
          compoundPath,
        ],
      },
    };
    const trimTracks: AnimationClip['tracks'] = [
      { id: 'tr-trim-path-start', targetNodeId: trimPath.id, property: 'trimStart', trimMode: 'simultaneous', keyframes: [{ id: 'kf-trim-path-start', timeMs: 0, value: 20, easing: 'linear' }] },
      { id: 'tr-trim-path-end', targetNodeId: trimPath.id, property: 'trimEnd', trimMode: 'simultaneous', keyframes: [{ id: 'kf-trim-path-end', timeMs: 0, value: 70, easing: 'linear' }] },
      { id: 'tr-trim-path-offset', targetNodeId: trimPath.id, property: 'trimOffset', trimMode: 'simultaneous', keyframes: [{ id: 'kf-trim-path-offset', timeMs: 0, value: 50, easing: 'linear' }] },
      { id: 'tr-trim-rect-end', targetNodeId: heroBoxId, property: 'trimEnd', trimMode: 'simultaneous', keyframes: [{ id: 'kf-trim-rect-end', timeMs: 0, value: 50, easing: 'linear' }] },
      { id: 'tr-trim-compound-end', targetNodeId: compoundPath.id, property: 'trimEnd', trimMode: 'sequential', keyframes: [{ id: 'kf-trim-compound-end', timeMs: 0, value: 50, easing: 'linear' }] },
    ];
    const projectWithTrim: FolioProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? pageWithTrim : candidate),
      animations: project.animations?.map((clip) => clip.id === activeClip.id
        ? { ...clip, tracks: [...clip.tracks, ...trimTracks] }
        : clip),
    };

    const payload = compilePageStateMachinesPayload(projectWithTrim, pageWithTrim);
    const pageMachine = payload.find((machine) => machine.machineId === pageSmId);
    expect(pageMachine).toBeDefined();
    expect(pageMachine!.trackDiagnostics).toEqual([]);
    const compiledTrimTracks = pageMachine!.clips[activeClip.id]?.tracks.filter((track) =>
      track.property === 'trimStart' || track.property === 'trimEnd' || track.property === 'trimOffset',
    );
    expect(compiledTrimTracks).toHaveLength(5);
    expect(compiledTrimTracks?.filter((track) => track.nodeId === compoundPath.id).every((track) => track.trimMode === 'sequential')).toBe(true);
    expect(compiledTrimTracks?.filter((track) => track.nodeId !== compoundPath.id).every((track) => track.trimMode === 'simultaneous')).toBe(true);
    expect(pageMachine!.baseNodes[trimPath.id]).toMatchObject({
      isTrimCapable: true,
      trimStart: 0,
      trimEnd: 100,
      trimOffset: 0,
      trimMode: 'simultaneous',
    });
    expect(pageMachine!.baseNodes[compoundPath.id]).toMatchObject({
      isTrimCapable: true,
      trimMode: 'sequential',
    });

    const html = buildLivePreviewHtml(projectWithTrim, { pageId: page.id });
    expect(html.match(/data-folio-trim-contour=/g)?.length).toBeGreaterThanOrEqual(4);
    const script = buildLivePreviewStateMachineScript(projectWithTrim, pageWithTrim);
    if (!script) throw new Error('Expected State Machine Live Preview script.');
    const reactHook = buildReactStateMachineHookSource();
    expect(reactHook).toContain('applySmTrimToElement');
    expect(reactHook).toContain('trimStart');

    const dom = runScriptInMockDom(script, [heroBoxId, trimPath.id, compoundPath.id], {
      [heroBoxId]: [100],
      [trimPath.id]: [100],
      [compoundPath.id]: [100, 200],
    }, {
      [heroBoxId]: [{ 'stroke-dasharray': '8 4' }],
      [trimPath.id]: [{ 'stroke-dasharray': '8 4' }],
      [compoundPath.id]: [{ 'stroke-dasharray': '8 4' }, { 'stroke-dasharray': '8 4' }],
    });
    const heroContour = dom.elements.get(heroBoxId)?.trimContours[0];
    const pathContour = dom.elements.get(trimPath.id)?.trimContours[0];
    const compoundContours = dom.elements.get(compoundPath.id)?.trimContours ?? [];

    expect(dom.api.setParameter(pageSmId, 'p-open', true)).toBe(true);
    dom.api.step(100);
    expect(heroContour?.getAttribute('stroke-dasharray')).toBe('75 104');
    expect(heroContour?.getAttribute('stroke-dashoffset')).toBe('0');
    expect(pathContour?.getAttribute('stroke-dasharray')).toBe('10 25 65 4');
    expect(pathContour?.getAttribute('stroke-dashoffset')).toBe('0');

    dom.api.step(100);
    expect(heroContour?.getAttribute('stroke-dasharray')).toBe('50 104');
    expect(pathContour?.getAttribute('stroke-dasharray')).toBe('20 50 30 4');
    expect(pathContour?.getAttribute('stroke-dashoffset')).toBe('0');
    expect(compoundContours[0]?.getAttribute('stroke-dasharray')).toBe('8 4');
    expect(compoundContours[1]?.getAttribute('stroke-dasharray')).toBe('50 204');

    expect(dom.api.setParameter(pageSmId, 'p-open', false)).toBe(true);
    dom.api.step(16);
    expect(heroContour?.getAttribute('stroke-dasharray')).toBe('8 4');
    expect(heroContour?.getAttribute('stroke-dashoffset')).toBeNull();
    expect(pathContour?.getAttribute('stroke-dasharray')).toBe('8 4');
    expect(pathContour?.getAttribute('stroke-dashoffset')).toBeNull();
    expect(compoundContours[0]?.getAttribute('stroke-dasharray')).toBe('8 4');
    expect(compoundContours[1]?.getAttribute('stroke-dasharray')).toBe('8 4');
  });


  it('plays State Machine Motion Paths with constant-speed progress, normal offset, and auto-orientation in Live Preview and React export', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');

    const binding: MotionPathBinding = {
      id: 'sm-motion-path-main',
      targetNodeId: heroBoxId,
      points: [
        {
          id: 'sm-motion-p0',
          x: 200,
          y: 140,
          handleOut: { x: 266.6667, y: 140 },
          pointType: 'smooth',
        },
        {
          id: 'sm-motion-p1',
          x: 400,
          y: 140,
          handleIn: { x: 333.3333, y: 140 },
          pointType: 'smooth',
        },
      ],
      closed: false,
      autoOrient: true,
      orientOffsetDeg: 0,
      reverse: false,
      startPct: 0,
      endPct: 100,
      offsetPx: 20,
      constantSpeed: true,
      loopMode: 'none',
    };
    const progressTrack: AnimationClip['tracks'][number] = {
      id: 'sm-motion-progress-track',
      targetNodeId: heroBoxId,
      property: 'motionPathProgress',
      keyframes: [
        { id: 'sm-motion-progress-0', timeMs: 0, value: 0, easing: 'linear' },
        { id: 'sm-motion-progress-100', timeMs: 1000, value: 100, easing: 'linear' },
      ],
    };
    const projectWithMotionPath: FolioProject = {
      ...project,
      stateMachines: project.stateMachines?.map((machine) =>
        machine.id === pageSmId
          ? {
              ...machine,
              defaultStateId: 'st-active',
              parameters: machine.parameters.map((parameter) =>
                parameter.id === 'p-open' && parameter.type === 'boolean'
                  ? { ...parameter, defaultValue: true }
                  : parameter,
              ),
            }
          : machine,
      ),
      animations: project.animations?.map((clip) => clip.id === activeClip.id
        ? { ...clip, tracks: [...clip.tracks, progressTrack], motionPaths: [binding] }
        : clip),
    };

    const payload = compilePageStateMachinesPayload(projectWithMotionPath, page);
    const machine = payload.find((entry) => entry.machineId === pageSmId);
    expect(machine).toBeDefined();
    expect(machine!.defaultStateId).toBe('st-active');
    expect(machine!.trackDiagnostics).toEqual([]);
    expect(machine!.baseNodes[heroBoxId]).toMatchObject({ x: 100, y: 80, width: 200, height: 120 });
    expect(machine!.clips[activeClip.id]?.motionPaths).toHaveLength(1);
    expect(machine!.clips[activeClip.id]?.tracks.map((track) => track.property)).toContain('motionPathProgress');

    const script = buildLivePreviewStateMachineScript(projectWithMotionPath, page);
    if (!script) throw new Error('Expected Live Preview State Machine script.');
    const reactHook = buildReactStateMachineHookSource();
    expect(reactHook).toContain('evaluateSmMotionPath');
    expect(reactHook).toContain('motionPaths');

    const dom = runScriptInMockDom(script, [heroBoxId]);
    const element = dom.elements.get(heroBoxId);
    expect(dom.api.getSnapshots().find((snapshot) => snapshot.machineId === pageSmId)?.activeStateId).toBe('st-active');
    dom.api.step(0);
    expect(element?.style.transform).toBe('translate(0px, 20px)');

    for (let frame = 0; frame < 5; frame += 1) dom.api.step(100);
    expect(element?.style.transform).toBe('translate(100px, 20px)');

    for (let frame = 0; frame < 5; frame += 1) dom.api.step(100);
    expect(element?.style.transform).toBe('translate(200px, 20px)');
  });

  it('matches Path Studio sampling for curved State Machine paths with animated window and offset controls', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');

    const binding: MotionPathBinding = {
      id: 'sm-motion-path-curved-parity',
      targetNodeId: heroBoxId,
      points: [
        {
          id: 'sm-motion-curve-p0',
          x: 200,
          y: 140,
          handleOut: { x: 245, y: 48 },
          pointType: 'smooth',
        },
        {
          id: 'sm-motion-curve-p1',
          x: 300,
          y: 92,
          handleIn: { x: 260, y: 126 },
          handleOut: { x: 348, y: 58 },
          pointType: 'smooth',
        },
        {
          id: 'sm-motion-curve-p2',
          x: 450,
          y: 170,
          handleIn: { x: 382, y: 150 },
          pointType: 'smooth',
        },
      ],
      closed: false,
      autoOrient: true,
      orientOffsetDeg: 17,
      reverse: true,
      startPct: 8,
      endPct: 92,
      offsetPx: -20,
      constantSpeed: true,
      loopMode: 'none',
    };
    const makeTrack = (
      id: string,
      property: 'motionPathProgress' | 'motionPathStart' | 'motionPathEnd' | 'motionPathOffset',
      from: number,
      to: number,
    ): AnimationClip['tracks'][number] => ({
      id,
      targetNodeId: heroBoxId,
      property,
      keyframes: [
        { id: id + '-0', timeMs: 0, value: from, easing: 'linear' },
        { id: id + '-100', timeMs: 1000, value: to, easing: 'linear' },
      ],
    });
    const tracks = [
      makeTrack('sm-curve-progress', 'motionPathProgress', 0, 100),
      makeTrack('sm-curve-start', 'motionPathStart', 8, 26),
      makeTrack('sm-curve-end', 'motionPathEnd', 92, 76),
      makeTrack('sm-curve-offset', 'motionPathOffset', -20, 36),
    ];
    const projectWithMotionPath: FolioProject = {
      ...project,
      stateMachines: project.stateMachines?.map((machine) =>
        machine.id === pageSmId
          ? {
              ...machine,
              defaultStateId: 'st-active',
              parameters: machine.parameters.map((parameter) =>
                parameter.id === 'p-open' && parameter.type === 'boolean'
                  ? { ...parameter, defaultValue: true }
                  : parameter,
              ),
            }
          : machine,
      ),
      animations: project.animations?.map((clip) => clip.id === activeClip.id
        ? { ...clip, tracks: [...clip.tracks, ...tracks], motionPaths: [binding] }
        : clip),
    };

    const script = buildLivePreviewStateMachineScript(projectWithMotionPath, page);
    if (!script) throw new Error('Expected Live Preview State Machine script.');
    const dom = runScriptInMockDom(script, [heroBoxId]);
    for (let i = 0; i < 4; i += 1) dom.api.step(100);
    dom.api.step(20);

    const progressPct = 42;
    const effectiveBinding: MotionPathBinding = {
      ...binding,
      startPct: 8 + (26 - 8) * 0.42,
      endPct: 92 + (76 - 92) * 0.42,
      offsetPx: -20 + (36 - -20) * 0.42,
    };
    const expected = evaluateMotionPathAtProgress(effectiveBinding, progressPct);
    expect(expected).not.toBeNull();

    const transform = dom.elements.get(heroBoxId)?.style.transform ?? '';
    const translation = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(transform);
    const rotation = /rotate\((-?[\d.]+)deg\)/.exec(transform);
    expect(translation).not.toBeNull();
    expect(rotation).not.toBeNull();
    expect(Number(translation?.[1])).toBeCloseTo(expected!.x - 200, 2);
    expect(Number(translation?.[2])).toBeCloseTo(expected!.y - 140, 2);
    expect(Number(rotation?.[1])).toBeCloseTo(expected!.tangentAngleDeg + 17, 2);
  });

  it('interpolates Motion Path shape keyframes with the Path Studio evaluator in State Machine playback', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');

    const pointsA: MotionPathBinding['points'] = [
      { id: 'shape-a-0', x: 200, y: 140, handleOut: { x: 260, y: 140 }, pointType: 'smooth' },
      { id: 'shape-a-1', x: 400, y: 140, handleIn: { x: 340, y: 140 }, pointType: 'smooth' },
    ];
    const pointsB: MotionPathBinding['points'] = [
      { id: 'shape-b-0', x: 200, y: 140, handleOut: { x: 200, y: 200 }, pointType: 'smooth' },
      { id: 'shape-b-1', x: 200, y: 340, handleIn: { x: 200, y: 280 }, pointType: 'smooth' },
    ];
    const binding: MotionPathBinding = {
      id: 'sm-shape-keyframed-path',
      targetNodeId: heroBoxId,
      points: pointsA,
      pathKeyframes: [
        { id: 'sm-shape-kf-a', timeMs: 0, points: pointsA, easing: 'linear' },
        { id: 'sm-shape-kf-b', timeMs: 1000, points: pointsB, easing: 'linear' },
      ],
      closed: false,
      autoOrient: true,
      orientOffsetDeg: 13,
      reverse: false,
      startPct: 0,
      endPct: 100,
      offsetPx: 0,
      constantSpeed: true,
      loopMode: 'none',
    };
    const projectWithShapeKeyframes: FolioProject = {
      ...project,
      stateMachines: project.stateMachines?.map((machine) =>
        machine.id === pageSmId
          ? {
              ...machine,
              defaultStateId: 'st-active',
              parameters: machine.parameters.map((parameter) =>
                parameter.id === 'p-open' && parameter.type === 'boolean'
                  ? { ...parameter, defaultValue: true }
                  : parameter,
              ),
            }
          : machine,
      ),
      animations: project.animations?.map((clip) => clip.id === activeClip.id
        ? { ...clip, motionPaths: [binding] }
        : clip),
    };

    const payload = compilePageStateMachinesPayload(projectWithShapeKeyframes, page);
    const machine = payload.find((entry) => entry.machineId === pageSmId);
    const compiledPath = machine?.clips[activeClip.id]?.motionPaths?.[0];
    expect(compiledPath?.pathKeyframes).toHaveLength(2);
    expect(compiledPath?.pathKeyframes?.[0].points).toHaveLength(2);

    const script = buildLivePreviewStateMachineScript(projectWithShapeKeyframes, page);
    if (!script) throw new Error('Expected Live Preview State Machine script.');
    const dom = runScriptInMockDom(script, [heroBoxId]);
    for (let frame = 0; frame < 5; frame += 1) dom.api.step(100);

    const timedBinding = evaluateMotionPathBindingAtTime(binding, 500);
    const expected = evaluateMotionPathAtProgress(timedBinding, 50);
    expect(expected).not.toBeNull();
    const transform = dom.elements.get(heroBoxId)?.style.transform ?? '';
    const translation = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(transform);
    const rotation = /rotate\((-?[\d.]+)deg\)/.exec(transform);
    expect(translation).not.toBeNull();
    expect(rotation).not.toBeNull();
    expect(Number(translation?.[1])).toBeCloseTo(expected!.x - 200, 2);
    expect(Number(translation?.[2])).toBeCloseTo(expected!.y - 140, 2);
    expect(Number(rotation?.[1])).toBeCloseTo(expected!.tangentAngleDeg + 13, 2);
  });

  it('matches Path Studio when Motion Path shape keyframes have different anchor counts and native easing', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');

    const pointsA: MotionPathBinding['points'] = [
      { id: 'morph-a0', x: 200, y: 140, handleOut: { x: 260, y: 80 }, pointType: 'smooth' },
      { id: 'morph-a1', x: 440, y: 160, handleIn: { x: 370, y: 240 }, pointType: 'smooth' },
    ];
    const pointsB: MotionPathBinding['points'] = [
      { id: 'morph-b0', x: 200, y: 140, handleOut: { x: 220, y: 230 }, pointType: 'smooth' },
      { id: 'morph-b1', x: 310, y: 300, handleIn: { x: 270, y: 260 }, handleOut: { x: 350, y: 330 }, pointType: 'symmetric' },
      { id: 'morph-b2', x: 450, y: 170, handleIn: { x: 420, y: 110 }, pointType: 'smooth' },
    ];
    const easings: AnimationEasing[] = [
      'spring-bouncy',
      'steps-4',
      'ease-in-sine',
      'bounce-out',
      'elastic-in-out',
      { type: 'cubic-bezier', p1: [0.18, 0.42], p2: [0.72, 1.16] },
      {
        type: 'multi-point',
        points: [
          { x: 0, y: 0 },
          { x: 0.28, y: 0.04 },
          { x: 0.68, y: 0.96 },
          { x: 1, y: 1 },
        ],
      },
    ];
    const progressTrack: AnimationClip['tracks'][number] = {
      id: 'morph-progress-track',
      targetNodeId: heroBoxId,
      property: 'motionPathProgress',
      keyframes: [
        { id: 'morph-progress-start', timeMs: 0, value: 0, easing: 'linear' },
        { id: 'morph-progress-end', timeMs: 1000, value: 100, easing: 'linear' },
      ],
    };

    for (let index = 0; index < easings.length; index += 1) {
      const easing = easings[index];
      const binding: MotionPathBinding = {
        id: 'sm-mismatched-shape-path-' + index,
        targetNodeId: heroBoxId,
        points: pointsA,
        pathKeyframes: [
          { id: 'sm-morph-start-' + index, timeMs: 0, points: pointsA, easing: 'linear' },
          { id: 'sm-morph-end-' + index, timeMs: 1000, points: pointsB, easing },
        ],
        closed: false,
        autoOrient: true,
        orientOffsetDeg: 13,
        reverse: false,
        startPct: 0,
        endPct: 100,
        offsetPx: 0,
        constantSpeed: true,
        loopMode: 'none',
      };
      const projectWithMorph: FolioProject = {
        ...project,
        stateMachines: project.stateMachines?.map((machine) =>
          machine.id === pageSmId
            ? {
                ...machine,
                defaultStateId: 'st-active',
                parameters: machine.parameters.map((parameter) =>
                  parameter.id === 'p-open' && parameter.type === 'boolean'
                    ? { ...parameter, defaultValue: true }
                    : parameter,
                ),
              }
            : machine,
        ),
        animations: project.animations?.map((clip) => clip.id === activeClip.id
          ? { ...clip, tracks: [...clip.tracks, progressTrack], motionPaths: [binding] }
          : clip),
      };

      const payload = compilePageStateMachinesPayload(projectWithMorph, page);
      const compiledPath = payload.find((machine) => machine.machineId === pageSmId)
        ?.clips[activeClip.id]?.motionPaths?.[0];
      expect(compiledPath?.points).toHaveLength(2);
      expect(compiledPath?.pathKeyframes?.map((frame) => frame.points.length)).toEqual([2, 3]);
      expect(compiledPath?.pathKeyframes?.[1].easing).toEqual(easing);

      const script = buildLivePreviewStateMachineScript(projectWithMorph, page);
      if (!script) throw new Error('Expected Live Preview State Machine script.');
      const dom = runScriptInMockDom(script, [heroBoxId]);
      dom.api.step(100);
      dom.api.step(100);
      dom.api.step(100);
      dom.api.step(75);

      const snapshot = dom.api.getSnapshots().find((entry) => entry.machineId === pageSmId);
      expect(snapshot?.activeStateId).toBe('st-active');
      expect(snapshot?.activeStateTimeMs).toBe(375);
      const timedBinding = evaluateMotionPathBindingAtTime(binding, snapshot!.activeStateTimeMs, evaluateEasing);
      const expected = evaluateMotionPathAtProgress(timedBinding, 37.5);
      expect(expected).not.toBeNull();
      const transform = dom.elements.get(heroBoxId)?.style.transform ?? '';
      const translation = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(transform);
      const rotation = /rotate\((-?[\d.]+)deg\)/.exec(transform);
      expect(translation).not.toBeNull();
      expect(rotation).not.toBeNull();
      expect(Number(translation?.[1])).toBeCloseTo(expected!.x - 200, 2);
      expect(Number(translation?.[2])).toBeCloseTo(expected!.y - 140, 2);
      expect(Number(rotation?.[1])).toBeCloseTo(expected!.tangentAngleDeg + 13, 2);
    }
  });

  it('resamples each adjacent Motion Path shape-keyframe pair independently across 2→3→4 anchors', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');

    const pointsA: MotionPathBinding['points'] = [
      { id: 'pair-a0', x: 200, y: 140, handleOut: { x: 245, y: 70 }, pointType: 'smooth' },
      { id: 'pair-a1', x: 440, y: 160, handleIn: { x: 360, y: 235 }, pointType: 'smooth' },
    ];
    const pointsB: MotionPathBinding['points'] = [
      { id: 'pair-b0', x: 200, y: 140, handleOut: { x: 220, y: 220 }, pointType: 'smooth' },
      { id: 'pair-b1', x: 310, y: 320, handleIn: { x: 275, y: 280 }, handleOut: { x: 365, y: 300 }, pointType: 'symmetric' },
      { id: 'pair-b2', x: 450, y: 170, handleIn: { x: 420, y: 95 }, pointType: 'smooth' },
    ];
    const pointsC: MotionPathBinding['points'] = [
      { id: 'pair-c0', x: 195, y: 145, handleOut: { x: 235, y: 60 }, pointType: 'smooth' },
      { id: 'pair-c1', x: 285, y: 250, handleIn: { x: 250, y: 215 }, handleOut: { x: 330, y: 290 }, pointType: 'symmetric' },
      { id: 'pair-c2', x: 390, y: 330, handleIn: { x: 355, y: 355 }, handleOut: { x: 425, y: 305 }, pointType: 'smooth' },
      { id: 'pair-c3', x: 475, y: 165, handleIn: { x: 455, y: 105 }, pointType: 'smooth' },
    ];
    const binding: MotionPathBinding = {
      id: 'sm-pairwise-resample-path',
      targetNodeId: heroBoxId,
      points: pointsA,
      pathKeyframes: [
        { id: 'sm-pair-a', timeMs: 0, points: pointsA, easing: 'linear' },
        { id: 'sm-pair-b', timeMs: 500, points: pointsB, easing: 'linear' },
        { id: 'sm-pair-c', timeMs: 1000, points: pointsC, easing: 'linear' },
      ],
      closed: false,
      autoOrient: true,
      orientOffsetDeg: 7,
      reverse: false,
      startPct: 0,
      endPct: 100,
      offsetPx: 0,
      constantSpeed: true,
      loopMode: 'none',
    };
    const progressTrack: AnimationClip['tracks'][number] = {
      id: 'sm-pairwise-progress-track',
      targetNodeId: heroBoxId,
      property: 'motionPathProgress',
      keyframes: [
        { id: 'sm-pairwise-progress-start', timeMs: 0, value: 0, easing: 'linear' },
        { id: 'sm-pairwise-progress-end', timeMs: 1000, value: 100, easing: 'linear' },
      ],
    };
    const projectWithMorph: FolioProject = {
      ...project,
      stateMachines: project.stateMachines?.map((machine) =>
        machine.id === pageSmId
          ? {
              ...machine,
              defaultStateId: 'st-active',
              parameters: machine.parameters.map((parameter) =>
                parameter.id === 'p-open' && parameter.type === 'boolean'
                  ? { ...parameter, defaultValue: true }
                  : parameter,
              ),
            }
          : machine,
      ),
      animations: project.animations?.map((clip) => clip.id === activeClip.id
        ? { ...clip, tracks: [...clip.tracks, progressTrack], motionPaths: [binding] }
        : clip),
    };

    const payload = compilePageStateMachinesPayload(projectWithMorph, page);
    const compiledPath = payload.find((machine) => machine.machineId === pageSmId)
      ?.clips[activeClip.id]?.motionPaths?.[0];
    expect(compiledPath?.points).toHaveLength(2);
    expect(compiledPath?.pathKeyframes?.map((frame) => frame.points.length)).toEqual([2, 3, 4]);

    const script = buildLivePreviewStateMachineScript(projectWithMorph, page);
    if (!script) throw new Error('Expected Live Preview State Machine script.');
    const dom = runScriptInMockDom(script, [heroBoxId]);

    const assertMatchesPathStudio = (expectedTimeMs: number) => {
      const snapshot = dom.api.getSnapshots().find((entry) => entry.machineId === pageSmId);
      expect(snapshot?.activeStateId).toBe('st-active');
      expect(snapshot?.activeStateTimeMs).toBe(expectedTimeMs);
      const timedBinding = evaluateMotionPathBindingAtTime(binding, expectedTimeMs, evaluateEasing);
      const expected = evaluateMotionPathAtProgress(timedBinding, expectedTimeMs / 10);
      expect(expected).not.toBeNull();
      const transform = dom.elements.get(heroBoxId)?.style.transform ?? '';
      const translation = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(transform);
      const rotation = /rotate\((-?[\d.]+)deg\)/.exec(transform);
      expect(translation).not.toBeNull();
      expect(rotation).not.toBeNull();
      expect(Number(translation?.[1])).toBeCloseTo(expected!.x - 200, 2);
      expect(Number(translation?.[2])).toBeCloseTo(expected!.y - 140, 2);
      expect(Number(rotation?.[1])).toBeCloseTo(expected!.tangentAngleDeg + 7, 2);
    };

    dom.api.step(100);
    dom.api.step(100);
    dom.api.step(50);
    assertMatchesPathStudio(250);

    dom.api.step(100);
    dom.api.step(100);
    dom.api.step(100);
    dom.api.step(100);
    dom.api.step(100);
    assertMatchesPathStudio(750);
  });

  it('matches Path Studio Loop, Ping-Pong, and clamp behavior for State Machine Motion Paths', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');

    const cases: Array<{
      loopMode: MotionPathBinding['loopMode'];
      progressEnd: number;
    }> = [
      { loopMode: 'none', progressEnd: 200 },
      { loopMode: 'loop', progressEnd: 200 },
      { loopMode: 'ping-pong', progressEnd: 100 },
    ];

    for (const testCase of cases) {
      const binding: MotionPathBinding = {
        id: 'sm-loop-path-' + testCase.loopMode,
        targetNodeId: heroBoxId,
        points: [
          { id: 'sm-loop-p0', x: 200, y: 140, pointType: 'corner' },
          { id: 'sm-loop-p1', x: 400, y: 140, pointType: 'corner' },
        ],
        closed: false,
        autoOrient: true,
        orientOffsetDeg: 0,
        reverse: false,
        startPct: 0,
        endPct: 100,
        offsetPx: 0,
        constantSpeed: true,
        loopMode: testCase.loopMode,
      };
      const progressTrack: AnimationClip['tracks'][number] = {
        id: 'sm-loop-progress-' + testCase.loopMode,
        targetNodeId: heroBoxId,
        property: 'motionPathProgress',
        keyframes: [
          { id: 'sm-loop-progress-0-' + testCase.loopMode, timeMs: 0, value: 0, easing: 'linear' },
          { id: 'sm-loop-progress-100-' + testCase.loopMode, timeMs: 1000, value: testCase.progressEnd, easing: 'linear' },
        ],
      };
      const projectWithLoop: FolioProject = {
        ...project,
        stateMachines: project.stateMachines?.map((machine) =>
          machine.id === pageSmId
            ? {
                ...machine,
                defaultStateId: 'st-active',
                parameters: machine.parameters.map((parameter) =>
                  parameter.id === 'p-open' && parameter.type === 'boolean'
                    ? { ...parameter, defaultValue: true }
                    : parameter,
                ),
              }
            : machine,
        ),
        animations: project.animations?.map((clip) => clip.id === activeClip.id
          ? { ...clip, tracks: [...clip.tracks, progressTrack], motionPaths: [binding] }
          : clip),
      };
      const script = buildLivePreviewStateMachineScript(projectWithLoop, page);
      if (!script) throw new Error('Expected Live Preview State Machine script.');
      const dom = runScriptInMockDom(script, [heroBoxId]);
      for (let frame = 0; frame < 7; frame += 1) dom.api.step(100);
      dom.api.step(50);

      const transform = dom.elements.get(heroBoxId)?.style.transform ?? '';
      const translation = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(transform);
      const rotation = /rotate\((-?[\d.]+)deg\)/.exec(transform);
      const expected = evaluateMotionPathAtProgress(binding, testCase.progressEnd * 0.75);
      expect(expected).not.toBeNull();
      expect(translation).not.toBeNull();
      expect(Number(translation?.[1])).toBeCloseTo(expected!.x - 200, 2);
      expect(Number(translation?.[2])).toBeCloseTo(expected!.y - 140, 2);
      const actualAngle = ((Number(rotation?.[1] ?? 0) % 360) + 360) % 360;
      const expectedAngle = ((expected!.tangentAngleDeg % 360) + 360) % 360;
      expect(actualAngle).toBeCloseTo(expectedAngle, 2);
    }
  });


  it('keeps closed State Machine Motion Paths in Path Studio parity across shape morph, Constant Speed, Auto Orient, and Loop', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');

    const pointsA: MotionPathBinding['points'] = [
      { id: 'sm-closed-a0', x: 200, y: 140, handleIn: { x: 160, y: 200 }, handleOut: { x: 240, y: 80 }, pointType: 'smooth' },
      { id: 'sm-closed-a1', x: 420, y: 140, handleIn: { x: 360, y: 110 }, handleOut: { x: 470, y: 140 }, pointType: 'smooth' },
      { id: 'sm-closed-a2', x: 310, y: 340, handleIn: { x: 360, y: 320 }, handleOut: { x: 260, y: 340 }, pointType: 'smooth' },
    ];
    const pointsB: MotionPathBinding['points'] = [
      { id: 'sm-closed-b0', x: 200, y: 140, handleIn: { x: 170, y: 200 }, handleOut: { x: 230, y: 80 }, pointType: 'smooth' },
      { id: 'sm-closed-b1', x: 400, y: 150, handleIn: { x: 350, y: 120 }, handleOut: { x: 440, y: 180 }, pointType: 'smooth' },
      { id: 'sm-closed-b2', x: 360, y: 330, handleIn: { x: 380, y: 280 }, handleOut: { x: 330, y: 380 }, pointType: 'smooth' },
      { id: 'sm-closed-b3', x: 180, y: 300, handleIn: { x: 210, y: 350 }, handleOut: { x: 140, y: 260 }, pointType: 'smooth' },
    ];
    const binding: MotionPathBinding = {
      id: 'sm-closed-loop-shape-path',
      targetNodeId: heroBoxId,
      points: pointsA,
      pathKeyframes: [
        { id: 'sm-closed-shape-a', timeMs: 0, points: pointsA, easing: 'linear' },
        { id: 'sm-closed-shape-b', timeMs: 1000, points: pointsB, easing: 'ease-in-out' },
      ],
      closed: true,
      autoOrient: true,
      orientOffsetDeg: 11,
      reverse: false,
      startPct: 0,
      endPct: 100,
      offsetPx: 8,
      constantSpeed: true,
      loopMode: 'loop',
    };
    const progressTrack: AnimationClip['tracks'][number] = {
      id: 'sm-closed-loop-progress',
      targetNodeId: heroBoxId,
      property: 'motionPathProgress',
      keyframes: [
        { id: 'sm-closed-loop-progress-0', timeMs: 0, value: 0, easing: 'linear' },
        { id: 'sm-closed-loop-progress-1000', timeMs: 1000, value: 200, easing: 'linear' },
      ],
    };
    const projectWithClosedPath: FolioProject = {
      ...project,
      stateMachines: project.stateMachines?.map((machine) =>
        machine.id === pageSmId
          ? {
              ...machine,
              defaultStateId: 'st-active',
              parameters: machine.parameters.map((parameter) =>
                parameter.id === 'p-open' && parameter.type === 'boolean'
                  ? { ...parameter, defaultValue: true }
                  : parameter,
              ),
            }
          : machine,
      ),
      animations: project.animations?.map((clip) => clip.id === activeClip.id
        ? { ...clip, tracks: [...clip.tracks, progressTrack], motionPaths: [binding] }
        : clip),
    };

    const payload = compilePageStateMachinesPayload(projectWithClosedPath, page);
    const compiledPath = payload.find((machine) => machine.machineId === pageSmId)
      ?.clips[activeClip.id]?.motionPaths?.[0];
    expect(compiledPath?.closed).toBe(true);
    expect(compiledPath?.constantSpeed).toBe(true);
    expect(compiledPath?.autoOrient).toBe(true);
    expect(compiledPath?.loopMode).toBe('loop');
    expect(compiledPath?.pathKeyframes?.map((frame) => frame.points.length)).toEqual([3, 4]);

    const script = buildLivePreviewStateMachineScript(projectWithClosedPath, page);
    if (!script) throw new Error('Expected Live Preview State Machine script.');
    const reactHook = buildReactStateMachineHookSource();
    expect(reactHook).toContain('resampleSmMotionAnchorPoints');
    expect(reactHook).toContain('getSmMotionPathPairPoints');
    expect(reactHook).toContain('evaluateSmMotionPath');

    const dom = runScriptInMockDom(script, [heroBoxId]);
    const element = dom.elements.get(heroBoxId);
    dom.api.step(0);

    const assertMatchesPathStudio = (timeMs: number, progressPct: number) => {
      const snapshot = dom.api.getSnapshots().find((entry) => entry.machineId === pageSmId);
      expect(snapshot?.activeStateId).toBe('st-active');
      expect(snapshot?.activeStateTimeMs).toBe(timeMs);
      const timedBinding = evaluateMotionPathBindingAtTime(binding, timeMs, evaluateEasing);
      const expected = evaluateMotionPathAtProgress(timedBinding, progressPct);
      expect(expected).not.toBeNull();

      const transform = element?.style.transform ?? '';
      const translation = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(transform);
      const rotation = /rotate\((-?[\d.]+)deg\)/.exec(transform);
      expect(translation).not.toBeNull();
      expect(rotation).not.toBeNull();
      expect(Number(translation?.[1])).toBeCloseTo(expected!.x - 200, 2);
      expect(Number(translation?.[2])).toBeCloseTo(expected!.y - 140, 2);
      expect(Number(rotation?.[1])).toBeCloseTo(expected!.tangentAngleDeg + 11, 2);
    };

    for (let frame = 0; frame < 5; frame += 1) dom.api.step(100);
    assertMatchesPathStudio(500, 100);

    for (let frame = 0; frame < 2; frame += 1) dom.api.step(100);
    dom.api.step(50);
    assertMatchesPathStudio(750, 150);
  });

  it('exports Motion Path shape keys and loop semantics through the generated React State Machine runtime', () => {
    const { project, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const activeClip = project.animations?.find((clip) => clip.id === 'clip-active');
    if (!activeClip) throw new Error('Expected Active Clip in State Machine fixture.');
    const pointsA: MotionPathBinding['points'] = [
      { id: 'react-mp-a0', x: 200, y: 140, handleOut: { x: 250, y: 130 }, pointType: 'smooth' },
      { id: 'react-mp-a1', x: 400, y: 140, handleIn: { x: 350, y: 150 }, pointType: 'smooth' },
    ];
    const pointsB: MotionPathBinding['points'] = [
      { id: 'react-mp-b0', x: 200, y: 140, handleOut: { x: 210, y: 210 }, pointType: 'smooth' },
      { id: 'react-mp-b1', x: 280, y: 300, handleIn: { x: 270, y: 230 }, pointType: 'smooth' },
    ];
    const binding: MotionPathBinding = {
      id: 'sm-react-motion-path',
      targetNodeId: heroBoxId,
      points: pointsA,
      pathKeyframes: [
        { id: 'sm-react-shape-a', timeMs: 0, points: pointsA, easing: 'linear' },
        { id: 'sm-react-shape-b', timeMs: 1000, points: pointsB, easing: 'ease-in-out' },
      ],
      closed: false,
      autoOrient: true,
      orientOffsetDeg: 9,
      reverse: true,
      startPct: 5,
      endPct: 95,
      offsetPx: 14,
      constantSpeed: true,
      loopMode: 'ping-pong',
    };
    const projectWithReactPath: FolioProject = {
      ...project,
      stateMachines: project.stateMachines?.map((machine) =>
        machine.id === pageSmId
          ? {
              ...machine,
              defaultStateId: 'st-active',
              parameters: machine.parameters.map((parameter) =>
                parameter.id === 'p-open' && parameter.type === 'boolean'
                  ? { ...parameter, defaultValue: true }
                  : parameter,
              ),
            }
          : machine,
      ),
      animations: project.animations?.map((clip) => clip.id === activeClip.id
        ? { ...clip, motionPaths: [binding] }
        : clip),
    };
    const files = compileReactProjectFiles(projectWithReactPath, page.id);
    const hookFile = files.find((file) => file.path === 'src/motion/useFolioStateMachine.ts');
    const pageFile = files.find((file) => file.path.startsWith('src/pages/') && file.path.endsWith('.tsx'));
    expect(hookFile).toBeDefined();
    expect(pageFile).toBeDefined();
    expect(hookFile!.content).toContain('function resolveSmMotionPathPoints');
    expect(hookFile!.content).toContain('function resolveSmMotionLoopProgress');
    expect(hookFile!.content).toContain('function evaluateSmMotionPath');
    expect(hookFile!.content).toContain('function resolveSmMotionShapeEasing');
    expect(hookFile!.content).toContain('function resampleSmMotionAnchorPoints');
    expect(hookFile!.content).toContain('function getSmMotionPathPairPoints');
    expect(pageFile!.content).toContain('"loopMode":"ping-pong"');
    expect(pageFile!.content).toContain('"pathKeyframes"');
    expect(pageFile!.content).toContain('"easing":"ease-in-out"');
    expect(pageFile!.content).toContain('"orientOffsetDeg":9');
  });

  it('executes deterministic transitions, cross-fade blending, instance isolation, and postMessage HUD sync in Live Preview script', () => {
    const { project, heroBoxId, pageSmId, compSmId, instAId, instBId, compChildId } =
      buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];

    const script = buildLivePreviewStateMachineScript(project, page);
    expect(script).toBeTruthy();
    expect(script!).not.toContain('eval(');
    expect(script!).not.toContain('new Function(');

    const dom = runScriptInMockDom(script!, [
      heroBoxId,
      `${instAId}__${compChildId}`,
      `${instBId}__${compChildId}`,
    ]);

    // Initial pose applied immediately (x=100 === base.x -> transform 'none', opacity '1')
    expect(dom.elements.get(heroBoxId)?.style.transform).toBe('none');
    expect(dom.elements.get(heroBoxId)?.style.opacity).toBe('1');
    expect(dom.elements.get(`${instAId}__${compChildId}`)?.style.opacity).toBe('0.5');
    expect(dom.elements.get(`${instBId}__${compChildId}`)?.style.opacity).toBe('0.5');

    // Trigger 200ms linear cross-fade from x=100,op=1 -> x=300,op=0.4
    expect(dom.api.setParameter(pageSmId, 'p-open', true)).toBe(true);
    dom.api.step(100);
    const midSnap = dom.api.getSnapshots().find((s) => s.machineId === pageSmId);
    expect(midSnap?.transition).not.toBeNull();
    expect(Math.round(midSnap!.transition!.progress * 100)).toBe(50);
    expect(dom.elements.get(heroBoxId)?.style.transform).toBe('translate(100px, 0px)');
    expect(dom.elements.get(heroBoxId)?.style.opacity).toBe('0.7');

    // Finish transition
    dom.api.step(100);
    const doneSnap = dom.api.getSnapshots().find((s) => s.machineId === pageSmId);
    expect(doneSnap?.activeStateId).toBe('st-active');
    expect(doneSnap?.transition).toBeNull();
    expect(dom.elements.get(heroBoxId)?.style.transform).toBe('translate(200px, 0px)');
    expect(dom.elements.get(heroBoxId)?.style.opacity).toBe('0.4');

    // Component instance isolation: turning ON Instance A MUST NOT affect Instance B
    expect(dom.api.setParameter(compSmId, 'cp-lit', true, instAId)).toBe(true);
    dom.api.step(16);
    expect(dom.elements.get(`${instAId}__${compChildId}`)?.style.opacity).toBe('1');
    expect(dom.elements.get(`${instBId}__${compChildId}`)?.style.opacity).toBe('0.5');

    // Parent postMessage HUD dispatch -> toggle Page SM back to false
    dom.sendParentMessage({
      type: 'folio:sm-dispatch',
      payload: { scopeKey: `page:${pageSmId}`, action: 'set-param', parameterId: 'p-open', value: 'toggle' },
    });
    dom.api.step(16);
    const backSnap = dom.api.getSnapshots().find((s) => s.machineId === pageSmId);
    expect(backSnap?.activeStateId).toBe('st-idle');
    expect(dom.elements.get(heroBoxId)?.style.transform).toBe('none');
    expect(
      dom.postedToParent.some((msg) => (msg as { type?: string })?.type === 'folio:sm-snapshots'),
    ).toBe(true);
  });

  it('composes concurrent Page State Machine layers by priority and weight in Live Preview', () => {
    const { project, heroBoxId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const baseMachine = project.stateMachines?.[0];
    const idleClip = project.animations?.find((clip) => clip.id === 'clip-idle');
    if (!baseMachine) throw new Error('Expected base state machine in fixture.');
    if (!idleClip) throw new Error('Expected base idle clip in state machine fixture.');

    const baseClipWithColor: AnimationClip = {
      ...idleClip,
      tracks: [
        ...idleClip.tracks,
        {
          id: 'tr-layer-base-fill',
          targetNodeId: heroBoxId,
          property: 'fill',
          keyframes: [{ id: 'kf-layer-base-fill', timeMs: 0, value: '#2563EB', easing: 'linear' }],
        },
        {
          id: 'tr-layer-base-stroke',
          targetNodeId: heroBoxId,
          property: 'stroke',
          keyframes: [{ id: 'kf-layer-base-stroke', timeMs: 0, value: '#000000', easing: 'linear' }],
        },
      ],
    };
    const overlayClip: AnimationClip = {
      id: 'clip-layer-overlay',
      name: 'Overlay Layer',
      pageId: page.id,
      durationMs: 1000,
      loop: false,
      autoplay: false,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      tracks: [
        {
          id: 'tr-layer-overlay-x',
          targetNodeId: heroBoxId,
          property: 'x',
          keyframes: [{ id: 'kf-layer-overlay-x', timeMs: 0, value: 300, easing: 'linear' }],
        },
        {
          id: 'tr-layer-overlay-opacity',
          targetNodeId: heroBoxId,
          property: 'opacity',
          keyframes: [{ id: 'kf-layer-overlay-opacity', timeMs: 0, value: 0.2, easing: 'linear' }],
        },
        {
          id: 'tr-layer-overlay-fill',
          targetNodeId: heroBoxId,
          property: 'fill',
          keyframes: [{ id: 'kf-layer-overlay-fill', timeMs: 0, value: 'rgb(100% 0% 0% / 100%)', easing: 'linear' }],
        },
        {
          id: 'tr-layer-overlay-stroke',
          targetNodeId: heroBoxId,
          property: 'stroke',
          keyframes: [{ id: 'kf-layer-overlay-stroke', timeMs: 0, value: '#FFFFFF', easing: 'linear' }],
        },
      ],
    };
    const additiveClip: AnimationClip = {
      id: 'clip-layer-additive',
      name: 'Additive Offset',
      pageId: page.id,
      durationMs: 1000,
      loop: false,
      autoplay: false,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      tracks: [{
        id: 'tr-layer-additive-x',
        targetNodeId: heroBoxId,
        property: 'x',
        keyframes: [{ id: 'kf-layer-additive-x', timeMs: 0, value: 120, easing: 'linear' }],
      }],
    };
    const makeMachine = (args: {
      id: string;
      name: string;
      clipId: string;
      priority: number;
      blendMode?: 'override' | 'additive';
    }): AnimationStateMachine => ({
      id: args.id,
      name: args.name,
      schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
      pageId: page.id,
      enabled: true,
      defaultStateId: `${args.id}-state`,
      layer: { weight: 0.5, priority: args.priority, ...(args.blendMode ? { blendMode: args.blendMode } : {}) },
      parameters: [],
      states: [{
        id: `${args.id}-state`,
        name: args.name,
        clipId: args.clipId,
        playbackMode: 'hold',
        speed: 1,
      }],
      transitions: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    const lowMachine: AnimationStateMachine = {
      ...baseMachine,
      layer: { weight: 0.5, priority: 0 },
    };
    const overlayMachine = makeMachine({
      id: 'sm-layer-overlay',
      name: 'Overlay Layer',
      clipId: overlayClip.id,
      priority: 10,
    });
    const additiveMachine = makeMachine({
      id: 'sm-layer-additive',
      name: 'Additive Offset',
      clipId: additiveClip.id,
      priority: 20,
      blendMode: 'additive',
    });
    const layeredProject: FolioProject = {
      ...project,
      animations: [
        ...(project.animations ?? []).filter((clip) => clip.id !== idleClip.id),
        baseClipWithColor,
        overlayClip,
        additiveClip,
      ],
      // Reverse the declared order to prove explicit layer priority is authoritative.
      stateMachines: [additiveMachine, overlayMachine, lowMachine],
    };

    const script = buildLivePreviewStateMachineScript(layeredProject, page);
    expect(script).toBeTruthy();
    const dom = runScriptInMockDom(script!, [heroBoxId]);

    expect(dom.elements.get(heroBoxId)?.style.transform).toBe('translate(110px, 0px)');
    expect(dom.elements.get(heroBoxId)?.style.opacity).toBe('0.6');
    expect(dom.elements.get(heroBoxId)?.style.backgroundColor).toBe('rgb(146,50,118)');
    expect(dom.elements.get(heroBoxId)?.style.borderColor).toBe('rgba(128,128,128,0.75)');
  });

  it('coordinates multiple Page State Machines even when neither declares an explicit layer', () => {
    const { project, heroBoxId } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const now = '2026-12-13T00:00:00.000Z';
    const makeXClip = (id: string, value: number): AnimationClip => ({
      id,
      name: id,
      pageId: page.id,
      durationMs: 1000,
      loop: false,
      autoplay: false,
      createdAt: now,
      updatedAt: now,
      tracks: [{
        id: `track-${id}`,
        targetNodeId: heroBoxId,
        property: 'x',
        keyframes: [{ id: `keyframe-${id}`, timeMs: 0, value, easing: 'linear' }],
      }],
    });
    const overrideClip = makeXClip('clip-layerless-override', 200);
    const additiveClip = makeXClip('clip-layerless-additive', 120);
    const makeMachine = (
      id: string,
      clipId: string,
      blendMode: 'override' | 'additive',
    ): AnimationStateMachine => ({
      id,
      name: id,
      schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
      pageId: page.id,
      enabled: true,
      defaultStateId: `${id}-state`,
      parameters: [],
      states: [{
        id: `${id}-state`,
        name: id,
        clipId,
        playbackMode: 'hold',
        speed: 1,
        blendMode,
      }],
      transitions: [],
      createdAt: now,
      updatedAt: now,
    });
    const layeredProject: FolioProject = {
      ...project,
      animations: [overrideClip, additiveClip],
      stateMachines: [
        makeMachine('sm-layerless-override', overrideClip.id, 'override'),
        makeMachine('sm-layerless-additive', additiveClip.id, 'additive'),
      ],
    };

    const payload = compilePageStateMachinesPayload(layeredProject, page);
    const pageMachines = payload.filter((machine) => machine.scopeKind === 'page');
    expect(pageMachines).toHaveLength(2);
    expect(pageMachines.every((machine) => machine.layer === undefined)).toBe(true);
    expect(pageMachines.every((machine) => machine.layerGroupKey === `page:${page.id}`)).toBe(true);

    const script = buildLivePreviewStateMachineScript(layeredProject, page);
    expect(script).toBeTruthy();
    const dom = runScriptInMockDom(script!, [heroBoxId]);
    // Base X=100, override X=200, then additive clip contributes +20 => final X=220.
    expect(dom.elements.get(heroBoxId)?.style.transform).toBe('translate(120px, 0px)');
  });

  it('emits State Machine runtime in Live Preview HTML and React TSX only when enabled', () => {
    const { project } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];

    const html = buildLivePreviewHtml(project, { pageId: page.id });
    expect(html).toContain('window.__FOLIO_SM__');

    const reactFiles = compileReactProjectFiles(project, page.id);
    const hookFile = reactFiles.find((f) => f.path === 'src/motion/useFolioStateMachine.ts');
    expect(hookFile).toBeDefined();
    expect(hookFile!.content).toContain('export function useFolioStateMachine');

    const pageFile = reactFiles.find((f) => f.path.startsWith('src/pages/') && f.path.endsWith('.tsx'));
    expect(pageFile).toBeDefined();
    expect(pageFile!.content).toContain('useFolioStateMachine(FOLIO_STATE_MACHINES)');

    // Clean project without State Machines must NOT emit State Machine runtime or hook file
    const cleanProject = createInitialProject('Empty Clean');
    const cleanPage = cleanProject.pages[0];
    expect(buildLivePreviewStateMachineScript(cleanProject, cleanPage)).toBeNull();
    expect(buildLivePreviewHtml(cleanProject, { pageId: cleanPage.id })).not.toContain('window.__FOLIO_SM__');
    const cleanReactFiles = compileReactProjectFiles(cleanProject, cleanPage.id);
    expect(cleanReactFiles.some((f) => f.path === 'src/motion/useFolioStateMachine.ts')).toBe(false);
    expect(buildReactStateMachineHookSource()).toContain('FolioCompiledStateMachine');
  });

  it('bridges Node Logic action.media-animation (state-machine) across Catalog, Validator, Headless Runtime, Live Preview, and React TSX', () => {
    const { project, pageId, heroBoxId, pageSmId } = buildTestProjectWithPageAndComponentStateMachines();

    // 1. Catalog exposes value input port and stateMachine defaultData
    const def = getLogicNodeDefinition('action.media-animation');
    expect(def).toBeDefined();
    expect(def!.ports.some((p) => p.id === 'value' && p.direction === 'in')).toBe(true);
    expect(def!.defaultData.stateMachineAction).toBe('set-param');

    // 2. Valid graph: clicking Hero Box toggles Page State Machine parameter `p-open`
    const validGraph: LogicGraph = {
      id: 'graph-sm-bridge',
      name: 'SM Bridge Graph',
      scope: 'page',
      targetId: pageId,
      nodes: [
        {
          id: 'n-click',
          type: 'event.on-click',
          x: 0,
          y: 0,
          data: { targetNodeId: heroBoxId },
        },
        {
          id: 'n-sm',
          type: 'action.media-animation',
          x: 240,
          y: 0,
          data: {
            targetKind: 'state-machine',
            stateMachineId: pageSmId,
            stateMachineAction: 'set-param',
            stateMachineParameterId: 'p-open',
            stateMachineValue: 'toggle',
          },
        },
      ],
      connections: [
        {
          id: 'c1',
          sourceNodeId: 'n-click',
          sourcePortId: 'exec',
          targetNodeId: 'n-sm',
          targetPortId: 'exec',
        },
      ],
      variables: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };

    const projectWithLogic: FolioProject = {
      ...project,
      logicGraphs: [validGraph],
    };

    // Validator passes on valid reference
    const validReport = validateLogicGraphSemantics(validGraph, projectWithLogic);
    expect(validReport.ok).toBe(true);

    // Validator catches missing machine
    const brokenGraph: LogicGraph = {
      ...validGraph,
      nodes: [
        validGraph.nodes[0],
        {
          ...validGraph.nodes[1],
          data: {
            targetKind: 'state-machine',
            stateMachineId: 'nonexistent-sm',
            stateMachineAction: 'set-param',
            stateMachineParameterId: 'p-open',
          },
        },
      ],
    };
    const brokenReport = validateLogicGraphSemantics(brokenGraph, projectWithLogic);
    expect(brokenReport.ok).toBe(false);
    expect(brokenReport.errors.some((e) => e.code === 'MISSING_STATE_MACHINE')).toBe(true);

    // Validator catches missing parameter
    const missingParamGraph: LogicGraph = {
      ...validGraph,
      nodes: [
        validGraph.nodes[0],
        {
          ...validGraph.nodes[1],
          data: {
            targetKind: 'state-machine',
            stateMachineId: pageSmId,
            stateMachineAction: 'set-param',
            stateMachineParameterId: 'nonexistent-param',
          },
        },
      ],
    };
    const missingParamReport = validateLogicGraphSemantics(missingParamGraph, projectWithLogic);
    expect(missingParamReport.ok).toBe(false);
    expect(missingParamReport.errors.some((e) => e.code === 'MISSING_STATE_MACHINE_PARAMETER')).toBe(true);

    // 3. Headless Prototype Runtime records typed stateMachineCommands
    const runtime = createPrototypeRuntime(projectWithLogic, { pageId });
    runtime.mount();
    const snap = runtime.dispatchNodeEvent(heroBoxId, 'click');
    expect(snap.stateMachineCommands).toHaveLength(1);
    expect(snap.stateMachineCommands?.[0]).toMatchObject({
      machineId: pageSmId,
      parameterId: 'p-open',
      action: 'set-param',
      value: 'toggle',
    });

    // 4. Live Preview logic script & HTML ordering (State Machine initializes BEFORE Node Logic)
    const logicScript = buildLivePreviewLogicScript(projectWithLogic, projectWithLogic.pages[0]);
    expect(logicScript).toContain('window.__FOLIO_SM__.dispatch');
    const previewHtml = buildLivePreviewHtml(projectWithLogic, { pageId });
    const smIndex = previewHtml.indexOf('window.__FOLIO_SM__ =');
    const logicDispatchIndex = previewHtml.indexOf('window.__FOLIO_SM__.dispatch');
    expect(smIndex).toBeGreaterThan(0);
    expect(logicDispatchIndex).toBeGreaterThan(smIndex);

    // 5. React logic plan emits typed window.__FOLIO_SM__ dispatch
    const reactPlan = buildReactPageLogicPlan(projectWithLogic, projectWithLogic.pages[0]);
    expect(reactPlan.hookLines.join('\n')).toContain('__FOLIO_SM__');

    // 6. Runtime parity matrix honestly reports full parity for motion.state-machine
    const smParity = RUNTIME_FEATURE_PARITY_MATRIX.find((e) => e.feature === 'motion.state-machine');
    expect(smParity).toBeDefined();
    expect(smParity!.headless).toBe('full');
    expect(smParity!.livePreview).toBe('full');
    expect(smParity!.reactCodegen).toBe('full');
    const actionParity = NODE_RUNTIME_PARITY_MATRIX.find((e) => e.type === 'action.media-animation');
    expect(actionParity?.notes).toContain('State Machine');
  });

  it('pauses and resumes the exported State Machine loop when reduced-motion preference changes', () => {
    const { project } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const script = buildLivePreviewStateMachineScript(project, page);

    expect(script).toBeTruthy();
    const runtime = runScriptInMockDom(
      script!,
      page.document.nodes.map((node) => node.id),
      {},
      {},
      { initialReducedMotion: true, enableAnimationFrame: true },
    );

    // Initial reduced-motion preference prevents animation frames from being scheduled.
    expect(runtime.pendingAnimationFrameCount()).toBe(0);

    runtime.setReducedMotion(false);
    expect(runtime.pendingAnimationFrameCount()).toBe(1);

    // Re-enabling reduced motion cancels the pending frame; clearing it resumes the loop.
    runtime.setReducedMotion(true);
    expect(runtime.pendingAnimationFrameCount()).toBe(0);
    runtime.setReducedMotion(false);
    expect(runtime.pendingAnimationFrameCount()).toBe(1);

    // Explicit runtime pause remains authoritative while OS preference changes.
    expect(runtime.api.pause()).toBe(true);
    expect(runtime.pendingAnimationFrameCount()).toBe(0);
    runtime.setReducedMotion(true);
    runtime.setReducedMotion(false);
    expect(runtime.pendingAnimationFrameCount()).toBe(0);
    expect(runtime.api.resume()).toBe(true);
    expect(runtime.pendingAnimationFrameCount()).toBe(1);
  });

  it('pauses and resumes the React State Machine export when reduced-motion changes at runtime', () => {
    const { project } = buildTestProjectWithPageAndComponentStateMachines();
    const page = project.pages[0];
    const machines = compilePageStateMachinesPayload(project, page);
    const source = buildReactStateMachineHookSource();
    const runtime = runReactStateMachineHookInMockDom(source, machines, true);

    // Initial reduced-motion preference prevents non-physics animation scheduling.
    expect(runtime.pendingAnimationFrameCount()).toBe(0);
    expect(runtime.reducedMotionListenerCount()).toBe(1);

    runtime.setReducedMotion(false);
    expect(runtime.pendingAnimationFrameCount()).toBe(1);

    // Re-enabling reduced motion cancels the frame; clearing it resumes the loop.
    runtime.setReducedMotion(true);
    expect(runtime.pendingAnimationFrameCount()).toBe(0);
    runtime.setReducedMotion(false);
    expect(runtime.pendingAnimationFrameCount()).toBe(1);

    // Explicit pause remains authoritative while the OS preference changes.
    expect(runtime.api.pause()).toBe(true);
    expect(runtime.pendingAnimationFrameCount()).toBe(0);
    runtime.setReducedMotion(true);
    runtime.setReducedMotion(false);
    expect(runtime.pendingAnimationFrameCount()).toBe(0);
    expect(runtime.api.resume()).toBe(true);
    expect(runtime.pendingAnimationFrameCount()).toBe(1);

    runtime.dispose();
    expect(runtime.pendingAnimationFrameCount()).toBe(0);
    expect(runtime.reducedMotionListenerCount()).toBe(0);
  });
});
