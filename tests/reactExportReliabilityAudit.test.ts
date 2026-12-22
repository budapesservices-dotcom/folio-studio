import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  createComponentInstance,
  createComponentVariantAxis,
} from '../src/core/document/components';
import {
  createEllipseNode,
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type { ComponentDefinition, FolioProject, LogicGraph, PathNode } from '../src/core/document/types';
import { compileFolioProject } from '../src/engines/codegen';
import { buildCompiledProjectBundle } from '../src/engines/codegen/projectBundle';
import {
  buildLayerCssTimingFunction,
  resolveLayerSpringParams,
  SET_LAYER_EASING_OPTIONS,
} from '../src/engines/prototype/layerTransition';
import { buildLivePreviewLogicScript } from '../src/engines/prototype/codegen';
import { createLogicConnection, createLogicGraph, createLogicNode, createLogicVariable } from '../src/engines/prototype';
import { serializeSetLayerActionsConfig } from '../src/engines/prototype/setLayerActions';
import { createPreviewDomHarness, createReactTsxHarness } from './helpers/parityRuntimeHarness';

function createSunMoonProject(options: {
  readonly instanceCount?: number;
  readonly includeNetworkGraph?: boolean;
  readonly customSpring?: { stiffness: number; damping: number; mass: number };
} = {}): {
  readonly project: FolioProject;
  readonly pageId: string;
  readonly compId: string;
  readonly instanceIds: string[];
  readonly ids: {
    readonly track: string;
    readonly knob: string;
    readonly crater: string;
    readonly sunRays: string;
    readonly star: string;
    readonly label: string;
    readonly modeAxisId: string;
    readonly dayOptId: string;
    readonly nightOptId: string;
    readonly httpSimBtnId: string;
    readonly httpLiveBtnId: string;
    readonly sockBtnId: string;
    readonly statusTextId: string;
  };
} {
  const instanceCount = options.instanceCount ?? 3;
  const springCfg = options.customSpring ?? { stiffness: 260, damping: 22, mass: 1.1 };

  const track = {
    ...createRectNode(0),
    id: 'sm-track',
    name: 'Track',
    x: 0,
    y: 0,
    width: 96,
    height: 48,
    style: { fill: '#38BDF8', stroke: '#0284C7', strokeWidth: 1, radius: 24 },
  };
  const knob = {
    ...createEllipseNode(1),
    id: 'sm-knob',
    name: 'Knob',
    x: 6,
    y: 6,
    width: 36,
    height: 36,
    style: { fill: '#FACC15', stroke: '#EAB308', strokeWidth: 0 },
  };
  const crater = {
    ...createEllipseNode(2),
    id: 'sm-crater',
    name: 'Moon Crater',
    x: 16,
    y: 12,
    width: 24,
    height: 24,
    clipMaskBaseId: knob.id,
    clipMaskMode: 'inside' as const,
    style: { fill: '#CBD5E1', stroke: '#94A3B8', strokeWidth: 0 },
  };
  const sunRays: PathNode = {
    id: 'sm-sun-rays',
    type: 'path',
    name: 'Sun Rays',
    x: 54,
    y: 10,
    width: 28,
    height: 28,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    closed: true,
    points: [
      { id: 'pt-1', x: 14, y: 0, pointType: 'corner' },
      { id: 'pt-2', x: 28, y: 14, pointType: 'corner' },
      { id: 'pt-3', x: 14, y: 28, pointType: 'corner' },
      { id: 'pt-4', x: 0, y: 14, pointType: 'corner' },
    ],
    style: { fill: '#FEF08A', stroke: '#F59E0B', strokeWidth: 1.5 },
  };
  const star = {
    ...createEllipseNode(4),
    id: 'sm-star',
    name: 'Night Star',
    x: 14,
    y: 10,
    width: 10,
    height: 10,
    visible: false,
    style: { fill: '#E2E8F0', stroke: '#FFFFFF', strokeWidth: 0 },
  };
  const label = {
    ...createTextNode(5),
    id: 'sm-label',
    name: 'Mode Label',
    x: 0,
    y: 54,
    width: 96,
    height: 20,
    text: 'Day',
  };

  const modeAxis = createComponentVariantAxis('Mode', {
    id: 'axis-mode',
    optionLabels: ['Day', 'Night'],
  });
  const dayOpt = modeAxis.options[0];
  const nightOpt = modeAxis.options[1];
  dayOpt.overrides[sunRays.id] = { visible: true };
  dayOpt.overrides[star.id] = { visible: false };
  dayOpt.overrides[track.id] = { fill: '#38BDF8' };
  dayOpt.overrides[label.id] = { text: 'Day' };
  nightOpt.overrides[sunRays.id] = { visible: false };
  nightOpt.overrides[star.id] = { visible: true };
  nightOpt.overrides[track.id] = { fill: '#0F172A' };
  nightOpt.overrides[label.id] = { text: 'Night' };

  const now = '2026-11-29T00:00:00.000Z';
  const comp: ComponentDefinition = {
    id: 'comp-sun-moon',
    name: 'SunMoonToggle',
    scope: 'global',
    nodeLogicEnabled: true,
    variants: [modeAxis],
    slots: [],
    document: {
      id: 'doc-sun-moon',
      name: 'SunMoonToggle',
      width: 96,
      height: 76,
      background: '#00000000',
      nodes: [track, knob, crater, sunRays, star, label],
    },
    createdAt: now,
    updatedAt: now,
  };

  // Component-scoped Logic Graph: click Track -> toggle -> Night/Day variant + multi-easing Set Layer
  const onTrackClick = createLogicNode({
    id: 'sm-ev-click',
    type: 'event.on-click',
    data: { targetNodeId: track.id },
  });
  const toggleMode = createLogicNode({
    id: 'sm-st-toggle',
    type: 'state.toggle',
    data: { initialValue: false },
  });
  const branchMode = createLogicNode({
    id: 'sm-lg-branch',
    type: 'logic.branch',
    data: { mode: 'if-else' },
  });
  const setNightVariant = createLogicNode({
    id: 'sm-act-var-night',
    type: 'action.set-variant',
    data: { targetMode: 'override', targetNodeId: comp.id, axisId: modeAxis.id, optionId: nightOpt.id },
  });
  const setDayVariant = createLogicNode({
    id: 'sm-act-var-day',
    type: 'action.set-variant',
    data: { targetMode: 'override', targetNodeId: comp.id, axisId: modeAxis.id, optionId: dayOpt.id },
  });
  const setNightMulti = createLogicNode({
    id: 'sm-act-night-multi',
    type: 'action.set-layer',
    data: {
      actionsJson: serializeSetLayerActionsConfig({
        version: 1,
        targets: [
          {
            id: 't-knob',
            target: {
              targetMode: 'override',
              targetNodeId: knob.id,
              pipelineChildId: '',
            },
            properties: [
              {
                id: 'p-knob-tr',
                property: 'transform',
                transform: 'translateX(44px) rotate(180deg)',
                transitionMs: 480,
                transitionEasing: 'spring',
                springStiffness: springCfg.stiffness,
                springDamping: springCfg.damping,
                springMass: springCfg.mass,
              },
              {
                id: 'p-knob-op',
                property: 'opacity',
                opacity: 0.92,
                transitionMs: 240,
                transitionEasing: 'ease-in',
              },
            ],
          },
          {
            id: 't-sun',
            target: {
              targetMode: 'override',
              targetNodeId: sunRays.id,
              pipelineChildId: '',
            },
            properties: [
              {
                id: 'p-sun-fill',
                property: 'fill',
                fill: '#FDE047',
                transitionMs: 320,
                transitionEasing: 'linear',
              },
              {
                id: 'p-sun-tr',
                property: 'transform',
                transform: 'scale(0.8)',
                transitionMs: 360,
                transitionEasing: 'spring',
                springStiffness: 200,
                springDamping: 20,
                springMass: 1,
              },
            ],
          },
        ],
      }),
    },
  });
  const setDayKnob = createLogicNode({
    id: 'sm-act-day-knob',
    type: 'action.set-layer',
    data: {
      targetMode: 'override',
      targetNodeId: knob.id,
      property: 'transform',
      transform: 'translateX(0px) rotate(0deg)',
      transitionMs: 420,
      transitionEasing: 'ease-out',
    },
  });

  const compGraph = createLogicGraph({
    id: 'graph-sun-moon',
    name: 'SunMoon Toggle Logic',
    scope: 'component',
    targetId: comp.id,
    nodes: [
      onTrackClick,
      toggleMode,
      branchMode,
      setNightVariant,
      setDayVariant,
      setNightMulti,
      setDayKnob,
    ],
    connections: [
      createLogicConnection({ id: 'c1', sourceNodeId: onTrackClick.id, sourcePortId: 'exec', targetNodeId: toggleMode.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c2', sourceNodeId: toggleMode.id, sourcePortId: 'next', targetNodeId: branchMode.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c3', sourceNodeId: toggleMode.id, sourcePortId: 'value', targetNodeId: branchMode.id, targetPortId: 'condition' }),
      createLogicConnection({ id: 'c4', sourceNodeId: branchMode.id, sourcePortId: 'true', targetNodeId: setNightVariant.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c5', sourceNodeId: setNightVariant.id, sourcePortId: 'next', targetNodeId: setNightMulti.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c6', sourceNodeId: branchMode.id, sourcePortId: 'false', targetNodeId: setDayVariant.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c7', sourceNodeId: setDayVariant.id, sourcePortId: 'next', targetNodeId: setDayKnob.id, targetPortId: 'exec' }),
    ],
  });

  const baseProject = createInitialProject('Sun Moon Studio');
  const activePage = getActivePage(baseProject);

  const heroWrapper = {
    ...createFrameNode(0),
    id: 'hero-wrapper',
    name: 'Hero Wrapper',
    x: 40,
    y: 40,
    width: 600,
    height: 180,
    responsive: {
      mobile: { width: 340, padding: { top: 12, right: 12, bottom: 12, left: 12 } },
    },
  };
  const instanceIds: string[] = [];
  const instances = Array.from({ length: instanceCount }, (_, idx) => {
    const id = `toggle-${idx + 1}`;
    instanceIds.push(id);
    return {
      ...createComponentInstance(comp, 40 + idx * 140, 260, id),
      name: `Toggle ${idx + 1}`,
    };
  });

  const httpSimBtn = { ...createRectNode(10), id: 'btn-http-sim', name: 'HTTP Sim Btn', x: 40, y: 400, width: 120, height: 36 };
  const httpLiveBtn = { ...createRectNode(11), id: 'btn-http-live', name: 'HTTP Live Btn', x: 180, y: 400, width: 120, height: 36 };
  const sockBtn = { ...createRectNode(12), id: 'btn-sock', name: 'Socket Btn', x: 320, y: 400, width: 120, height: 36 };
  const statusText = { ...createTextNode(13), id: 'txt-net-status', name: 'Net Status', x: 40, y: 450, width: 360, height: 24, text: 'Idle' };

  const logicGraphs: LogicGraph[] = [compGraph];

  if (options.includeNetworkGraph) {
    const simResultVar = createLogicVariable({ id: 'var-sim-res', name: 'simRes', valueType: 'string', initialValue: '' });
    const onSimClick = createLogicNode({ id: 'ev-sim-http', type: 'event.on-click', data: { targetNodeId: httpSimBtn.id } });
    const httpSim = createLogicNode({ id: 'net-http-sim', type: 'network.http', data: { method: 'GET', url: '/api/weather', executionMode: 'simulate' } });
    const readSimFlag = createLogicNode({ id: 'net-json-sim', type: 'network.json', data: { mode: 'get-field', path: 'simulated' } });
    const writeSimStatus = createLogicNode({ id: 'act-sim-status', type: 'action.set-layer', data: { targetMode: 'override', targetNodeId: statusText.id, property: 'text' } });

    const onLiveClick = createLogicNode({ id: 'ev-live-http', type: 'event.on-click', data: { targetNodeId: httpLiveBtn.id } });
    const httpLive = createLogicNode({ id: 'net-http-live', type: 'network.http', data: { method: 'GET', url: 'https://api.example.com/status', executionMode: 'live' } });
    const readLiveData = createLogicNode({ id: 'net-json-live', type: 'network.json', data: { mode: 'get-field', path: 'label' } });
    const writeLiveStatus = createLogicNode({ id: 'act-live-status', type: 'action.set-layer', data: { targetMode: 'override', targetNodeId: statusText.id, property: 'text' } });

    const onSockClick = createLogicNode({ id: 'ev-sock', type: 'event.on-click', data: { targetNodeId: sockBtn.id } });
    const sockNode = createLogicNode({ id: 'net-sock-sim', type: 'network.socket', data: { action: 'listen', channel: 'sky' } });

    const extSrc = createLogicNode({ id: 'src-ext-sim', type: 'source.external', data: { sourceName: 'astronomy', executionMode: 'simulate' } });

    logicGraphs.push(
      createLogicGraph({
        id: 'graph-network-transparency',
        name: 'Network Transparency',
        scope: 'page',
        targetId: activePage.id,
        variables: [simResultVar],
        nodes: [
          onSimClick,
          httpSim,
          readSimFlag,
          writeSimStatus,
          onLiveClick,
          httpLive,
          readLiveData,
          writeLiveStatus,
          onSockClick,
          sockNode,
          extSrc,
        ],
        connections: [
          createLogicConnection({ id: 'n1', sourceNodeId: onSimClick.id, sourcePortId: 'exec', targetNodeId: httpSim.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'n2', sourceNodeId: httpSim.id, sourcePortId: 'success', targetNodeId: writeSimStatus.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'n3', sourceNodeId: httpSim.id, sourcePortId: 'data', targetNodeId: readSimFlag.id, targetPortId: 'input' }),
          createLogicConnection({ id: 'n4', sourceNodeId: readSimFlag.id, sourcePortId: 'output', targetNodeId: writeSimStatus.id, targetPortId: 'value' }),
          createLogicConnection({ id: 'n5', sourceNodeId: onLiveClick.id, sourcePortId: 'exec', targetNodeId: httpLive.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'n6', sourceNodeId: httpLive.id, sourcePortId: 'success', targetNodeId: writeLiveStatus.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'n7', sourceNodeId: httpLive.id, sourcePortId: 'data', targetNodeId: readLiveData.id, targetPortId: 'input' }),
          createLogicConnection({ id: 'n8', sourceNodeId: readLiveData.id, sourcePortId: 'output', targetNodeId: writeLiveStatus.id, targetPortId: 'value' }),
          createLogicConnection({ id: 'n9', sourceNodeId: onSockClick.id, sourcePortId: 'exec', targetNodeId: sockNode.id, targetPortId: 'exec' }),
        ],
      }),
    );
  }

  const project: FolioProject = {
    ...baseProject,
    components: [comp],
    logicGraphs,
    codeModules: [
      {
        id: 'mod-custom',
        path: 'src/styles/custom-theme.css',
        language: 'css',
        mapping: 'custom',
        content: '.custom-sky-glow { box-shadow: 0 0 24px rgba(56, 189, 248, 0.35); }\n',
        updatedAt: '2026-11-29T00:00:00.000Z',
      },
      {
        id: 'mod-ext',
        path: 'src/styles/hero-extension.css',
        language: 'css',
        mapping: 'extension',
        targetNodeId: heroWrapper.id,
        content: '.f-hero-wrapper-hero-wrapper { border-radius: 16px; }\n',
        updatedAt: '2026-11-29T00:00:00.000Z',
      },
    ],
    pages: [
      {
        ...activePage,
        document: {
          ...activePage.document,
          nodes: [
            heroWrapper,
            ...instances,
            ...(options.includeNetworkGraph ? [httpSimBtn, httpLiveBtn, sockBtn, statusText] : []),
          ],
        },
      },
    ],
  };

  return {
    project,
    pageId: activePage.id,
    compId: comp.id,
    instanceIds,
    ids: {
      track: track.id,
      knob: knob.id,
      crater: crater.id,
      sunRays: sunRays.id,
      star: star.id,
      label: label.id,
      modeAxisId: modeAxis.id,
      dayOptId: dayOpt.id,
      nightOptId: nightOpt.id,
      httpSimBtnId: httpSimBtn.id,
      httpLiveBtnId: httpLiveBtn.id,
      sockBtnId: sockBtn.id,
      statusTextId: statusText.id,
    },
  };
}

/**
 * Runs real semantic TypeScript type-checking (`ts.createProgram` +
 * `ts.getPreEmitDiagnostics`) under `strict: true` against every exported
 * `.ts`/`.tsx` file in a compiled React project bundle.
 */
function runStrictSemanticTypeCheck(
  bundleFiles: ReadonlyArray<{ readonly path: string; readonly content: string }>,
): string[] {
  const virtualFiles = new Map<string, string>();
  const rootNames: string[] = [];

  for (const f of bundleFiles) {
    if (f.path.endsWith('.ts') || f.path.endsWith('.tsx')) {
      const normalized = `/${f.path}`;
      virtualFiles.set(normalized, f.content);
      rootNames.push(normalized);
    }
  }

  // Minimal strict ambient declarations for React 18 + CSS imports
  const ambientPath = '/__virtual_react_env__.d.ts';
  virtualFiles.set(
    ambientPath,
    `
declare module '*.css' {}
declare namespace React {
  export type ReactNode = string | number | boolean | null | undefined | ReactElement | ReactNode[];
  export interface ReactElement<P = unknown> { type: unknown; props: P; key: string | null; }
  export interface CSSProperties { [key: string]: string | number | undefined; }
  export interface SyntheticEvent<T = Element> { currentTarget: T; target: EventTarget; preventDefault(): void; }
  export interface PointerEvent<T = Element> extends SyntheticEvent<T> { clientX: number; clientY: number; }
  export interface ChangeEvent<T = Element> extends SyntheticEvent<T> {}
  export interface FocusEvent<T = Element> extends SyntheticEvent<T> {}
  export interface FormEvent<T = Element> extends SyntheticEvent<T> {}
  export interface MutableRefObject<T> { current: T; }
  export function useState<S>(initial: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void];
  export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  export function useRef<T>(initialValue: T): MutableRefObject<T>;
  export function useId(): string;
  export const StrictMode: (props: { children?: ReactNode }) => ReactElement;
  export const Fragment: (props: { children?: ReactNode }) => ReactElement;
  export function createElement(...args: unknown[]): ReactElement;
}
declare module 'react' {
  export = React;
}
declare module 'react-dom/client' {
  export function createRoot(container: Element): { render(node: React.ReactNode): void };
}
declare namespace JSX {
  interface Element extends React.ReactElement {}
  interface IntrinsicElements {
    [elemName: string]: Record<string, unknown>;
  }
}
`,
  );
  rootNames.push(ambientPath);

  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    skipLibCheck: true,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
  };

  const defaultHost = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...defaultHost,
    fileExists: (fileName) => virtualFiles.has(fileName) || defaultHost.fileExists(fileName),
    readFile: (fileName) => virtualFiles.get(fileName) ?? defaultHost.readFile(fileName),
    getSourceFile: (fileName, languageVersion) => {
      const content = virtualFiles.get(fileName);
      if (content !== undefined) {
        return ts.createSourceFile(fileName, content, languageVersion, true);
      }
      return defaultHost.getSourceFile(fileName, languageVersion);
    },
    resolveModuleNames: (moduleNames, containingFile) =>
      moduleNames.map((modName) => {
        if (modName === 'react' || modName === 'react-dom/client' || modName.endsWith('.css')) {
          return { resolvedFileName: ambientPath, isExternalLibraryImport: true };
        }
        if (modName.startsWith('.')) {
          const dir = containingFile.split('/').slice(0, -1).join('/');
          const parts = [...dir.split('/'), ...modName.split('/')];
          const normalized: string[] = [];
          for (const p of parts) {
            if (!p || p === '.') continue;
            if (p === '..') normalized.pop();
            else normalized.push(p);
          }
          const base = `/${normalized.join('/')}`;
          for (const ext of ['.tsx', '.ts', '']) {
            const candidate = `${base}${ext}`;
            if (virtualFiles.has(candidate)) {
              return { resolvedFileName: candidate, isExternalLibraryImport: false };
            }
          }
        }
        return undefined;
      }),
  };

  const program = ts.createProgram(rootNames, options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  return diagnostics.map((d) => {
    const loc = d.file && d.start !== undefined
      ? `${d.file.fileName}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
      : 'global';
    return `${loc} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
  });
}

describe('React Export Reliability Audit & Fix (P0 + P1)', () => {
  it('P0-A: passes strict TypeScript semantic type checking (logicNodeMeta & shared logicOverrides contracts, zero `any`)', async () => {
    const fx = createSunMoonProject({ instanceCount: 3, includeNetworkGraph: true });
    const bundle = await buildCompiledProjectBundle(fx.project, { target: 'react' });
    const textFiles = bundle.entries
      .filter((e) => e.path.startsWith('src/') && (e.path.endsWith('.ts') || e.path.endsWith('.tsx')))
      .map((e) => ({
        path: e.path,
        content: typeof e.content === 'string' ? e.content : new TextDecoder().decode(e.content),
      }));

    const pageTsx = textFiles.find((f) => f.path.startsWith('src/pages/'))?.content ?? '';
    const compTsx = textFiles.find((f) => f.path === 'src/components/SunMoonToggle.tsx')?.content ?? '';

    // Verify all emitted runtime metadata fields are typed cleanly in logicNodeMeta
    expect(pageTsx).toContain('variantSelection?: Record<string, string>');
    expect(pageTsx).toContain('baseVisible?: boolean');
    expect(pageTsx).toContain('baseFill?: string');
    expect(pageTsx).toContain('baseStroke?: string');
    expect(pageTsx).toContain('lockVisible?: boolean');
    expect(pageTsx).not.toMatch(/:\s*any\b/);
    expect(compTsx).not.toMatch(/:\s*any\b/);

    // Full semantic TypeScript strict check across entire exported project
    const errors = runStrictSemanticTypeCheck(textFiles);
    expect(errors).toEqual([]);
  }, 15000);

  it('P0-B: preserves Spring, Linear, Ease In, Ease Out & custom spring params without clobbering or swapping properties', () => {
    const customSpring = { stiffness: 320, damping: 16, mass: 0.9 };
    const fx = createSunMoonProject({ instanceCount: 2, customSpring });
    const compiled = compileFolioProject(fx.project, { target: 'react' });
    const pageTsx = compiled.files.find((f) => f.path.startsWith('src/pages/'))?.content ?? '';

    const expectedCustomSpringCss = buildLayerCssTimingFunction(
      'spring',
      resolveLayerSpringParams({
        springStiffness: customSpring.stiffness,
        springDamping: customSpring.damping,
        springMass: customSpring.mass,
      }),
      480,
    );
    const expectedDefaultSpringCss = buildLayerCssTimingFunction('spring', undefined, 480);
    expect(expectedCustomSpringCss).not.toBe(expectedDefaultSpringCss);
    expect(expectedCustomSpringCss.startsWith('linear(')).toBe(true);
    const expectedEaseInCss = buildLayerCssTimingFunction('ease-in', undefined, 240);
    const expectedEaseOutCss = buildLayerCssTimingFunction('ease-out', undefined, 420);
    expect(pageTsx).toContain(expectedCustomSpringCss);
    expect(pageTsx).toContain(expectedEaseInCss);
    expect(pageTsx).toContain(expectedEaseOutCss);

    // Execute generated React TSX and inspect runtime transitions on animated elements
    const harness = createReactTsxHarness(fx.project, fx.pageId);
    const inst1 = fx.instanceIds[0];
    harness.click(`${inst1}__${fx.ids.track}`);

    const knobStyleNight = harness.getStyle(`${inst1}__${fx.ids.knob}`);
    expect(knobStyleNight.transform).toBe('translateX(44px) rotate(180deg)');
    expect(knobStyleNight.opacity).toBe(0.92);
    // Transform uses custom Spring `linear(...)` AND Opacity keeps its own Ease In without overwriting
    expect(String(knobStyleNight.transition)).toContain(`transform 480ms ${expectedCustomSpringCss}`);
    expect(String(knobStyleNight.transition)).toContain(`opacity 240ms ${expectedEaseInCss}`);
    expect(String(knobStyleNight.transition)).not.toContain('transform 480ms ease');

    // Path fill transition carries exact `linear` timing onto SVG `<path>`
    const sunNode = harness.findAll((n) => n.props['data-folio-id'] === `${inst1}__${fx.ids.sunRays}`)[0];
    const svgPath = sunNode ? harness.findAll((n) => n.type === 'path').find((p) => {
      const style = p.props.style as Record<string, unknown> | undefined;
      return typeof style?.transition === 'string' && style.transition.includes('fill 320ms linear');
    }) : undefined;
    expect(svgPath).toBeTruthy();

    // Toggle back to Day: Knob transform switches to Ease Out (`ease-out`)
    harness.click(`${inst1}__${fx.ids.track}`);
    const knobStyleDay = harness.getStyle(`${inst1}__${fx.ids.knob}`);
    expect(knobStyleDay.transform).toBe('translateX(0px) rotate(0deg)');
    expect(String(knobStyleDay.transition)).toContain(`transform 420ms ${expectedEaseOutCss}`);
  });

  it('P0-C: isolates SVG <mask> IDs and dynamic mask transforms across 1, 2, and 3 component instances', () => {
    for (const count of [1, 2, 3]) {
      const fx = createSunMoonProject({ instanceCount: count });
      const compiled = compileFolioProject(fx.project, { target: 'react' });
      const compTsx = compiled.files.find((f) => f.path === 'src/components/SunMoonToggle.tsx')?.content ?? '';
      const compCss = compiled.files.find((f) => f.path === 'src/components/SunMoonToggle.css')?.content ?? '';

      expect(compTsx).toContain("import React, { useId } from 'react';");
      expect(compTsx).toContain('useId()');
      expect(compCss).not.toContain('mask: url(#');
      expect(compCss).not.toContain('-webkit-mask: url(#');

      const harness = createReactTsxHarness(fx.project, fx.pageId);
      const maskEls = harness.findAll((n) => n.type === 'mask');
      expect(maskEls.length).toBe(count);

      const maskIds = maskEls.map((m) => String(m.props.id ?? ''));
      expect(new Set(maskIds).size).toBe(count);

      // Each instance's masked layer references ONLY its own unique mask ID
      fx.instanceIds.forEach((instId, idx) => {
        const craterStyle = harness.getStyle(`${instId}__${fx.ids.crater}`);
        expect(craterStyle.mask).toBe(`url(#${maskIds[idx]})`);
        expect(craterStyle.WebkitMask).toBe(`url(#${maskIds[idx]})`);
      });

      // Trigger transform ONLY on instance 2 (if present) and verify mask <g> isolation
      if (count >= 2) {
        const inst1 = fx.instanceIds[0];
        const inst2 = fx.instanceIds[1];
        harness.click(`${inst2}__${fx.ids.track}`);

        const g1 = harness.findAll((n) => n.type === 'g' && n.props['data-folio-mask-base'] === `${inst1}__${fx.ids.knob}`)[0];
        const g2 = harness.findAll((n) => n.type === 'g' && n.props['data-folio-mask-base'] === `${inst2}__${fx.ids.knob}`)[0];
        expect(g1).toBeTruthy();
        expect(g2).toBeTruthy();
        expect(g1?.props.transform ?? '').toBe('');
        expect(String(g2?.props.transform ?? '')).toContain('translate(44 0)');
        expect(String(g2?.props.transform ?? '')).toContain('rotate(180');
      }
    }
  });

  it('P0-D: uses transitionable Variant visibility (no abrupt display: none) with reduced-motion, aria-hidden, and Set Layer transform coexistence', () => {
    const fx = createSunMoonProject({ instanceCount: 3 });
    const compiled = compileFolioProject(fx.project, { target: 'react' });
    const compCss = compiled.files.find((f) => f.path === 'src/components/SunMoonToggle.css')?.content ?? '';

    expect(compCss).toContain('[data-variant-mode="Night"]');
    expect(compCss).toContain('[data-variant-mode="Day"]');
    expect(compCss).not.toContain('display: none;');
    expect(compCss).toContain('opacity: 0;');
    expect(compCss).toContain('visibility: hidden;');
    expect(compCss).toContain('pointer-events: none;');
    expect(compCss).toContain('visibility: visible;');
    expect(compCss).toContain('@media (prefers-reduced-motion: reduce)');

    const harness = createReactTsxHarness(fx.project, fx.pageId);
    const inst1 = fx.instanceIds[0];
    const inst2 = fx.instanceIds[1];

    // Initial Day state: Sun Rays visible, Night Star hidden (aria-hidden="true")
    expect(harness.getAttr(inst1, 'data-variant-mode')).toBe('Day');
    expect(harness.getAttr(`${inst1}__${fx.ids.sunRays}`, 'aria-hidden')).toBeNull();
    expect(harness.getAttr(`${inst1}__${fx.ids.star}`, 'aria-hidden')).toBe('true');

    // Toggle instance 1 to Night: Variant + Set Layer transform run together without canceling each other
    harness.click(`${inst1}__${fx.ids.track}`);
    expect(harness.getAttr(inst1, 'data-variant-mode')).toBe('Night');
    expect(harness.getAttr(`${inst1}__${fx.ids.sunRays}`, 'aria-hidden')).toBe('true');
    expect(harness.getAttr(`${inst1}__${fx.ids.star}`, 'aria-hidden')).toBeNull();

    // Sun Rays keeps BOTH its Set Layer spring transform transition AND Variant opacity/visibility fade!
    const sunStyleNight = harness.getStyle(`${inst1}__${fx.ids.sunRays}`);
    expect(sunStyleNight.transform).toBe('scale(0.8)');
    expect(String(sunStyleNight.transition)).toContain('transform 360ms linear(');
    expect(String(sunStyleNight.transition)).toContain('opacity 220ms ease-out');
    expect(String(sunStyleNight.transition)).toContain('visibility 0ms linear 220ms');

    // Instance 2 remains unaffected in Day state
    expect(harness.getAttr(inst2, 'data-variant-mode')).toBe('Day');
    expect(harness.getAttr(`${inst2}__${fx.ids.star}`, 'aria-hidden')).toBe('true');
  });

  it('P1-1: selectively binds only required event handlers in React components and preserves Live Preview parity', () => {
    const fx = createSunMoonProject({ instanceCount: 3 });
    const compiled = compileFolioProject(fx.project, { target: 'react' });
    const compTsx = compiled.files.find((f) => f.path === 'src/components/SunMoonToggle.tsx')?.content ?? '';

    // Only Track has onClick; zero unneeded handlers (no onDoubleClick, onMouseEnter, onPointerDown, etc.)
    expect((compTsx.match(/onClick=/g) ?? []).length).toBe(1);
    expect(compTsx).not.toContain('onDoubleClick=');
    expect(compTsx).not.toContain('onMouseEnter=');
    expect(compTsx).not.toContain('onMouseLeave=');
    expect(compTsx).not.toContain('onChange=');
    expect(compTsx).not.toContain('onFocus=');
    expect(compTsx).not.toContain('onBlur=');
    expect(compTsx).not.toContain('onPointerDown=');
    expect(compTsx).not.toContain('onPointerMove=');
    expect(compTsx).not.toContain('onPointerUp=');

    const reactHarness = createReactTsxHarness(fx.project, fx.pageId);
    const nonInteractiveIds = [fx.ids.knob, fx.ids.crater, fx.ids.sunRays, fx.ids.star, fx.ids.label];
    for (const localId of nonInteractiveIds) {
      const node = reactHarness.findAll((n) => n.props['data-folio-id'] === `${fx.instanceIds[0]}__${localId}`)[0];
      expect(node).toBeTruthy();
      expect(node?.props.onClick).toBeUndefined();
      expect(node?.props.onMouseEnter).toBeUndefined();
      expect(node?.props.onPointerDown).toBeUndefined();
    }

    // Live Preview <-> React TSX behavioral parity across 3 independent instances
    const page = getActivePage(fx.project);
    const script = buildLivePreviewLogicScript(fx.project, page)!;
    const allIds = fx.instanceIds.flatMap((id) => [
      id,
      `${id}__${fx.ids.track}`,
      `${id}__${fx.ids.knob}`,
      `${id}__${fx.ids.sunRays}`,
      `${id}__${fx.ids.star}`,
      `${id}__${fx.ids.label}`,
    ]);
    const preview = createPreviewDomHarness(script, allIds, {
      initialAttrsById: Object.fromEntries(fx.instanceIds.map((id) => [id, { 'data-variant-mode': 'Day' }])),
    });

    preview.click(`${fx.instanceIds[0]}__${fx.ids.track}`);
    reactHarness.click(`${fx.instanceIds[0]}__${fx.ids.track}`);
    preview.click(`${fx.instanceIds[2]}__${fx.ids.track}`);
    reactHarness.click(`${fx.instanceIds[2]}__${fx.ids.track}`);

    for (const id of fx.instanceIds) {
      expect(reactHarness.getAttr(id, 'data-variant-mode')).toBe(preview.getAttr(id, 'data-variant-mode'));
      expect(reactHarness.getText(`${id}__${fx.ids.label}`)).toBe(
        preview.getAttr(id, 'data-variant-mode') === 'Night' ? 'Night' : 'Day',
      );
    }
    expect(reactHarness.getAttr(fx.instanceIds[0], 'data-variant-mode')).toBe('Night');
    expect(reactHarness.getAttr(fx.instanceIds[1], 'data-variant-mode')).toBe('Day');
    expect(reactHarness.getAttr(fx.instanceIds[2], 'data-variant-mode')).toBe('Night');
  });

  it('P1-2: removes dead component-instance child CSS from React page stylesheets while keeping wrappers, responsive rules, custom & extension CSS', () => {
    const fx = createSunMoonProject({ instanceCount: 3 });
    const reactOut = compileFolioProject(fx.project, { target: 'react' });
    const pageCss = reactOut.files.find((f) => f.path.startsWith('src/styles/') && f.path !== 'src/styles/tokens.css' && !f.path.includes('custom') && !f.path.includes('extension'))?.content ?? '';

    // Zero dead internal component-instance child rules (.f-...__...) in React page CSS
    expect(pageCss).not.toMatch(/\.f-[a-z0-9-]+__[a-z0-9_-]+/i);
    expect(pageCss).not.toContain('__inner');

    // Wrapper layout classes, instance wrappers, responsive rules, custom & extension CSS remain intact
    expect(pageCss).toContain('.folio-page-');
    expect(pageCss).toContain('.f-hero-wrapper-rapper');
    expect(pageCss).toContain('.f-toggle-1-ggle-1');
    expect(pageCss).toContain('.f-toggle-2-ggle-2');
    expect(pageCss).toContain('.f-toggle-3-ggle-3');
    expect(pageCss).toContain('@media (max-width: 390px)');
    expect(reactOut.files.some((f) => f.path === 'src/styles/custom-theme.css' && f.category === 'custom')).toBe(true);
    expect(reactOut.files.some((f) => f.path === 'src/styles/hero-extension.css' && f.category === 'extension')).toBe(true);

    // HTML/CSS target still emits expanded instance children CSS (no regression)
    const htmlOut = compileFolioProject(fx.project, { target: 'html-css' });
    const htmlPageCss = htmlOut.files.find((f) => f.path.endsWith('.css') && !f.path.includes('tokens') && !f.path.includes('custom') && !f.path.includes('extension'))?.content ?? '';
    expect(htmlPageCss).toContain('.f-track--track');
    expect(htmlPageCss).toContain('.f-knob-m-knob');
    expect(htmlPageCss).toContain('#folio-mask-index-toggle-1__-inside-sm-crater');
  });

  it('P1-3: marks simulated network.http, source.external, and network.socket honestly while preserving Live HTTP proxy behavior', async () => {
    const fx = createSunMoonProject({ instanceCount: 1, includeNetworkGraph: true });
    const compiled = compileFolioProject(fx.project, { target: 'react' });
    const pageTsx = compiled.files.find((f) => f.path.startsWith('src/pages/'))?.content ?? '';

    // Simulated HTTP must never masquerade as real HTTP 200 ok: true
    expect(pageTsx).toContain('simulated: true, mode: "simulated" as const, ok: false, status: 0');
    expect(pageTsx).toContain("Simulated HTTP response (executionMode is not 'live')");
    // WebSocket must surface explicit simulation diagnostic
    expect(pageTsx).toContain('connected: false, simulated: true, mode: "simulated"');
    expect(pageTsx).toContain('Simulated WebSocket event');

    // Runtime execution: simulated HTTP exposes `simulated: true`, live HTTP calls `/api/logic/http-proxy`
    const fetchCalls: Array<{ url: string; body: string }> = [];
    const harness = createReactTsxHarness(fx.project, fx.pageId, {
      fetchMock: async (url, init) => {
        fetchCalls.push({ url, body: typeof init?.body === 'string' ? init.body : '' });
        const payload = { ok: true, status: 200, data: { label: 'Live Sky OK' } };
        return {
          status: 200,
          ok: true,
          text: async () => JSON.stringify(payload),
          json: async () => payload,
        };
      },
    });

    harness.click(fx.ids.httpSimBtnId);
    expect(harness.getText(fx.ids.statusTextId)).toBe('true');
    expect(fetchCalls.length).toBe(0);

    harness.click(fx.ids.httpLiveBtnId);
    await new Promise((r) => setTimeout(r, 20));
    harness.rerender();
    expect(fetchCalls.length).toBe(1);
    expect(fetchCalls[0].url).toBe('/api/logic/http-proxy');
    expect(harness.getText(fx.ids.statusTextId)).toBe('Live Sky OK');
  });

  it('P0-B (all 19 easings + visible transition): propagates every SET_LAYER_EASING_OPTIONS preset and never degrades to `all ... ease-out`', () => {
    const baseProject = createInitialProject('All Easings Parity');
    const page = getActivePage(baseProject);
    const triggers = SET_LAYER_EASING_OPTIONS.map((opt, idx) => ({
      ...createRectNode(idx),
      id: `btn-ease-${idx}`,
      name: `Ease ${opt.id}`,
      x: 20,
      y: 20 + idx * 36,
      width: 120,
      height: 28,
    }));
    const targetBox = {
      ...createRectNode(99),
      id: 'box-ease-target',
      name: 'Ease Target',
      x: 180,
      y: 20,
      width: 100,
      height: 100,
    };
    const visBox = {
      ...createRectNode(100),
      id: 'box-vis-target',
      name: 'Vis Target',
      x: 320,
      y: 20,
      width: 100,
      height: 100,
    };

    const nodes = [];
    const connections = [];
    SET_LAYER_EASING_OPTIONS.forEach((opt, idx) => {
      const ev = createLogicNode({
        id: `ev-ease-${idx}`,
        type: 'event.on-click',
        data: { targetNodeId: triggers[idx].id },
      });
      const act = createLogicNode({
        id: `act-ease-${idx}`,
        type: 'action.set-layer',
        data: {
          targetMode: 'override',
          targetNodeId: targetBox.id,
          property: 'transform',
          transform: `translateX(${(idx + 1) * 8}px)`,
          transitionMs: 360,
          transitionEasing: opt.id,
        },
      });
      nodes.push(ev, act);
      connections.push(
        createLogicConnection({
          id: `c-ease-${idx}`,
          sourceNodeId: ev.id,
          sourcePortId: 'exec',
          targetNodeId: act.id,
          targetPortId: 'exec',
        }),
      );
    });

    // Also verify Set Layer `visible` with transitionMs + linear easing preserves `opacity 300ms linear` (never `all 300ms ease-out`)
    const evVis = createLogicNode({ id: 'ev-vis-linear', type: 'event.on-click', data: { targetNodeId: visBox.id } });
    const actVis = createLogicNode({
      id: 'act-vis-linear',
      type: 'action.set-layer',
      data: {
        targetMode: 'override',
        targetNodeId: visBox.id,
        property: 'visible',
        visibleMode: 'hide',
        transitionMs: 300,
        transitionEasing: 'linear',
      },
    });
    nodes.push(evVis, actVis);
    connections.push(
      createLogicConnection({ id: 'c-vis-linear', sourceNodeId: evVis.id, sourcePortId: 'exec', targetNodeId: actVis.id, targetPortId: 'exec' }),
    );

    const project: FolioProject = {
      ...baseProject,
      logicGraphs: [
        createLogicGraph({
          id: 'g-all-easings',
          name: 'All Easings',
          scope: 'page',
          targetId: page.id,
          nodes,
          connections,
        }),
      ],
      pages: [
        {
          ...page,
          document: { ...page.document, nodes: [...triggers, targetBox, visBox] },
        },
      ],
    };

    const compiled = compileFolioProject(project, { target: 'react' });
    const pageTsx = compiled.files.find((f) => f.path.startsWith('src/pages/'))?.content ?? '';
    expect(pageTsx).not.toContain('`all ${');

    const harness = createReactTsxHarness(project, page.id);
    const observedTimings = new Set<string>();
    SET_LAYER_EASING_OPTIONS.forEach((opt, idx) => {
      const expectedTiming = buildLayerCssTimingFunction(opt.id, undefined, 360);
      observedTimings.add(expectedTiming);
      harness.click(triggers[idx].id);
      const st = harness.getStyle(targetBox.id);
      expect(st.transform).toBe(`translateX(${(idx + 1) * 8}px)`);
      expect(String(st.transition)).toBe(`transform 360ms ${expectedTiming}`);
    });
    expect(observedTimings.size).toBeGreaterThanOrEqual(15);

    harness.click(visBox.id);
    const visSt = harness.getStyle(visBox.id);
    expect(String(visSt.transition)).toBe('opacity 300ms linear');
  });

  it('P0-D (deep coordination): preserves base node.transition, keeps opacity:0 + delayed visibility when Set Layer sets opacity, and sets tabIndex=-1 on hidden interactive nodes', () => {
    const fx = createSunMoonProject({ instanceCount: 2 });
    const comp = fx.project.components[0];
    // Give Sun Rays a static base transition AND wire an interactive click event on Sun Rays
    // AND add an opacity property to Set Layer on Sun Rays in Night branch.
    const updatedMasterNodes = comp.document.nodes.map((n) =>
      n.id === fx.ids.sunRays ? { ...n, transition: { preset: 'bouncy' as const, durationMs: 360 } } : n,
    );
    const origGraph = fx.project.logicGraphs[0];
    const updatedGraphNodes = origGraph.nodes.map((n) => {
      if (n.id !== 'sm-act-night-multi') return n;
      return {
        ...n,
        data: {
          ...n.data,
          actionsJson: serializeSetLayerActionsConfig({
            version: 1,
            targets: [
              {
                id: 't-sun',
                target: { targetMode: 'override', targetNodeId: fx.ids.sunRays, pipelineChildId: '' },
                properties: [
                  {
                    id: 'p-sun-tr',
                    property: 'transform',
                    transform: 'scale(0.8)',
                    transitionMs: 360,
                    transitionEasing: 'spring',
                    springStiffness: 200,
                    springDamping: 20,
                    springMass: 1,
                  },
                  {
                    id: 'p-sun-op',
                    property: 'opacity',
                    opacity: 0.75,
                    transitionMs: 300,
                    transitionEasing: 'linear',
                  },
                ],
              },
            ],
          }),
        },
      };
    });
    const extraSunClick = createLogicNode({
      id: 'sm-ev-sun-click',
      type: 'event.on-click',
      data: { targetNodeId: fx.ids.sunRays },
    });

    const project: FolioProject = {
      ...fx.project,
      components: [{ ...comp, document: { ...comp.document, nodes: updatedMasterNodes } }],
      logicGraphs: [{ ...origGraph, nodes: [...updatedGraphNodes, extraSunClick] }],
    };

    const compiled = compileFolioProject(project, { target: 'react' });
    const compCss = compiled.files.find((f) => f.path === 'src/components/SunMoonToggle.css')?.content ?? '';
    // Static base transition on Sun Rays is composed with Variant visibility transition, never overwritten
    expect(compCss).toContain(
      'transition: all 360ms cubic-bezier(0.34, 1.56, 0.64, 1), visibility 0ms linear 220ms;',
    );
    expect(compCss).toContain(
      'transition: all 360ms cubic-bezier(0.34, 1.56, 0.64, 1), visibility 0ms linear 0ms;',
    );

    const harness = createReactTsxHarness(project, fx.pageId);
    const inst1 = fx.instanceIds[0];
    harness.click(`${inst1}__${fx.ids.track}`);

    // Variant Night hides Sun Rays: inline opacity MUST stay 0 (not clobbered by Set Layer 0.75),
    // delayed visibility transition MUST remain present alongside custom opacity & spring transform,
    // and interactive Sun Rays MUST receive tabIndex={-1} while hidden.
    const sunStyleNight = harness.getStyle(`${inst1}__${fx.ids.sunRays}`);
    expect(sunStyleNight.opacity).toBe(0);
    expect(sunStyleNight.transform).toBe('scale(0.8)');
    expect(String(sunStyleNight.transition)).toContain('transform 360ms linear(');
    expect(String(sunStyleNight.transition)).toContain('opacity 300ms linear');
    expect(String(sunStyleNight.transition)).toContain('visibility 0ms linear 300ms');
    expect(harness.getAttr(`${inst1}__${fx.ids.sunRays}`, 'aria-hidden')).toBe('true');
    expect(harness.getAttr(`${inst1}__${fx.ids.sunRays}`, 'tabIndex')).toBe('-1');
  });

  it('P1-1 (page-level source.element): binds only connected outgoing ports (click-only, hover-only, data-only)', () => {
    const baseProject = createInitialProject('Page Selective Binding');
    const page = getActivePage(baseProject);
    const clickOnlyBox = { ...createRectNode(0), id: 'el-click-only', name: 'Click Only', x: 20, y: 20, width: 100, height: 40 };
    const hoverOnlyBox = { ...createRectNode(1), id: 'el-hover-only', name: 'Hover Only', x: 140, y: 20, width: 100, height: 40 };
    const dataOnlyBox = { ...createRectNode(2), id: 'el-data-only', name: 'Data Only', x: 260, y: 20, width: 100, height: 40 };
    const outputLabel = { ...createTextNode(3), id: 'el-out-label', name: 'Out Label', x: 20, y: 80, width: 200, height: 24, text: 'init' };

    const srcClick = createLogicNode({ id: 'src-c', type: 'source.element', data: { targetNodeId: clickOnlyBox.id } });
    const srcHover = createLogicNode({ id: 'src-h', type: 'source.element', data: { targetNodeId: hoverOnlyBox.id } });
    const srcData = createLogicNode({ id: 'src-d', type: 'source.element', data: { targetNodeId: dataOnlyBox.id } });
    const actWrite = createLogicNode({
      id: 'act-w',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: outputLabel.id, property: 'text', text: 'ok' },
    });

    const project: FolioProject = {
      ...baseProject,
      logicGraphs: [
        createLogicGraph({
          id: 'g-selective',
          name: 'Selective Sources',
          scope: 'page',
          targetId: page.id,
          nodes: [srcClick, srcHover, srcData, actWrite],
          connections: [
            createLogicConnection({ id: 'sc-1', sourceNodeId: srcClick.id, sourcePortId: 'onClick', targetNodeId: actWrite.id, targetPortId: 'exec' }),
            createLogicConnection({ id: 'sc-2', sourceNodeId: srcHover.id, sourcePortId: 'onHover', targetNodeId: actWrite.id, targetPortId: 'exec' }),
            createLogicConnection({ id: 'sc-3', sourceNodeId: srcData.id, sourcePortId: 'value', targetNodeId: actWrite.id, targetPortId: 'value' }),
          ],
        }),
      ],
      pages: [{ ...page, document: { ...page.document, nodes: [clickOnlyBox, hoverOnlyBox, dataOnlyBox, outputLabel] } }],
    };

    const harness = createReactTsxHarness(project, page.id);
    const clickNode = harness.findAll((n) => n.props['data-folio-id'] === clickOnlyBox.id)[0];
    const hoverNode = harness.findAll((n) => n.props['data-folio-id'] === hoverOnlyBox.id)[0];
    const dataNode = harness.findAll((n) => n.props['data-folio-id'] === dataOnlyBox.id)[0];

    expect(typeof clickNode?.props.onClick).toBe('function');
    expect(clickNode?.props.onMouseEnter).toBeUndefined();
    expect(hoverNode?.props.onClick).toBeUndefined();
    expect(typeof hoverNode?.props.onMouseEnter).toBe('function');
    expect(dataNode?.props.onClick).toBeUndefined();
    expect(dataNode?.props.onMouseEnter).toBeUndefined();
  });

  it('P1-2 (exhaustive selector audit): every generated .f-* and .fc-* class in React page & component CSS is referenced by emitted JSX', () => {
    const fx = createSunMoonProject({ instanceCount: 3 });
    const reactOut = compileFolioProject(fx.project, { target: 'react' });
    const pageTsx = reactOut.files.find((f) => f.path.startsWith('src/pages/'))?.content ?? '';
    const pageCss = reactOut.files.find((f) => f.path.startsWith('src/styles/') && f.path !== 'src/styles/tokens.css' && !f.path.includes('custom') && !f.path.includes('extension'))?.content ?? '';
    const compTsx = reactOut.files.find((f) => f.path === 'src/components/SunMoonToggle.tsx')?.content ?? '';
    const compCss = reactOut.files.find((f) => f.path === 'src/components/SunMoonToggle.css')?.content ?? '';

    const pageClasses = Array.from(new Set(Array.from(pageCss.matchAll(/\.(f-[a-z0-9-]+)\b/g), (m) => m[1])));
    expect(pageClasses.length).toBeGreaterThan(0);
    for (const cls of pageClasses) {
      expect(pageTsx).toContain(cls);
    }

    const compClasses = Array.from(new Set(Array.from(compCss.matchAll(/\.(fc-[a-z0-9-]+)\b/g), (m) => m[1])));
    expect(compClasses.length).toBeGreaterThan(0);
    for (const cls of compClasses) {
      expect(compTsx).toContain(cls);
    }
  });

  it('P1-3 (live proxy error diagnostics & exported README): reports clear diagnostic on non-JSON 404 proxy and documents network modes in bundle README', async () => {
    const fx = createSunMoonProject({ instanceCount: 1, includeNetworkGraph: true });
    // Wire the `error` output of `net-http-live` -> `act-err-status` reading `step:net-http-live:diagnostic`
    const netGraph = fx.project.logicGraphs.find((g) => g.id === 'graph-network-transparency')!;
    const writeErrStatus = createLogicNode({
      id: 'act-err-status',
      type: 'action.set-layer',
      data: {
        targetMode: 'override',
        targetNodeId: fx.ids.statusTextId,
        property: 'text',
        pipelineRef: 'step:net-http-live:diagnostic',
      },
    });
    const project: FolioProject = {
      ...fx.project,
      logicGraphs: fx.project.logicGraphs.map((g) =>
        g.id !== netGraph.id
          ? g
          : {
              ...g,
              nodes: [...g.nodes, writeErrStatus],
              connections: [
                ...g.connections,
                createLogicConnection({ id: 'ne-1', sourceNodeId: 'net-http-live', sourcePortId: 'error', targetNodeId: writeErrStatus.id, targetPortId: 'exec' }),
              ],
            },
      ),
    };

    const bundle = await buildCompiledProjectBundle(project, { target: 'react' });
    const readmeEntry = bundle.entries.find((e) => e.path === 'README.md');
    const readme = typeof readmeEntry?.content === 'string' ? readmeEntry.content : '';
    expect(readme).toContain('## Network & Runtime Modes');
    expect(readme).toContain('Simulation Mode');
    expect(readme).toContain('Live HTTP Mode');
    expect(readme).toContain('/api/logic/http-proxy');
    expect(readme).toContain('Simulation Only');

    // Simulate opening the exported static bundle without a hosted /api/logic/http-proxy (404 HTML)
    const harness = createReactTsxHarness(project, fx.pageId, {
      fetchMock: async () => ({
        status: 404,
        ok: false,
        text: async () => '<!doctype html><html><body>Not Found</body></html>',
        json: async () => {
          throw new Error('Unexpected HTML');
        },
      }),
    });

    harness.click(fx.ids.httpLiveBtnId);
    await new Promise((r) => setTimeout(r, 20));
    harness.rerender();
    expect(harness.getText(fx.ids.statusTextId)).toContain('Live HTTP requires a hosted /api/logic/http-proxy endpoint');
    expect(harness.getText(fx.ids.statusTextId)).toContain('404');
  });
});
