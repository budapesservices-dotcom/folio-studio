import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildComponentDefinitionFromNodes,
  createComponentInstance,
  createComponentVariantAxis,
} from '../src/core/document/components';
import {
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { createDefaultDesignTokens } from '../src/core/document/tokens';
import type { FolioProject } from '../src/core/document/types';
import { analyzeReactLogicUsage, compileFolioProject } from '../src/engines/codegen';
import type { CompiledCodeFile } from '../src/engines/codegen';
import {
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
  createLogicVariable,
} from '../src/engines/prototype';
import { createReactTsxHarness } from './helpers/parityRuntimeHarness';

/**
 * Type-checks generated React TSX files with full `strict`, `noUnusedLocals`,
 * and `noUnusedParameters` diagnostics using TypeScript's real program checker.
 */
function typeCheckGeneratedReactFiles(files: readonly CompiledCodeFile[]): string[] {
  const virtualFiles = new Map<string, string>();
  const rootNames: string[] = [];

  for (const f of files) {
    if (f.language === 'tsx' || f.language === 'ts') {
      const virtualPath = `/${f.path}`;
      virtualFiles.set(virtualPath, f.content);
      rootNames.push(virtualPath);
    }
  }

  // Minimal ambient declarations for React and CSS imports in generated TSX
  const ambientPath = '/__folio_test_ambient.d.ts';
  virtualFiles.set(
    ambientPath,
    [
      'declare module "*.css";',
      'declare module "react" {',
      '  export type CSSProperties = Record<string, unknown>;',
      '  export type ReactNode = unknown;',
      '  export interface SyntheticEvent<T = Element> { currentTarget: T; target: EventTarget; preventDefault(): void; }',
      '  export interface KeyboardEvent<T = Element> extends SyntheticEvent<T> { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; }',
      '  export interface PointerEvent<T = Element> extends SyntheticEvent<T> { clientX: number; clientY: number; }',
      '  export function useState<S>(init: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void];',
      '  export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;',
      '  export function useRef<T>(initialValue: T): { current: T };',
      '  export function useId(): string;',
      '  const React: { useRef: typeof useRef; useState: typeof useState; useEffect: typeof useEffect; useId: typeof useId; createElement: (...args: unknown[]) => unknown; Fragment: unknown };',
      '  export default React;',
      '}',
      'declare namespace JSX {',
      '  interface IntrinsicElements { [elemName: string]: Record<string, unknown>; }',
      '}',
    ].join('\n'),
  );
  rootNames.push(ambientPath);

  const options: ts.CompilerOptions = {
    jsx: ts.JsxEmit.React,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    noEmit: true,
    skipLibCheck: true,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
  };

  const defaultHost = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...defaultHost,
    fileExists(fileName) {
      return virtualFiles.has(fileName) || defaultHost.fileExists(fileName);
    },
    readFile(fileName) {
      return virtualFiles.get(fileName) ?? defaultHost.readFile(fileName);
    },
    getSourceFile(fileName, languageVersion) {
      const content = virtualFiles.get(fileName);
      if (content !== undefined) {
        return ts.createSourceFile(fileName, content, languageVersion);
      }
      return defaultHost.getSourceFile(fileName, languageVersion);
    },
    resolveModuleNames(moduleNames, containingFile) {
      return moduleNames.map((name) => {
        if (name.endsWith('.css')) {
          return undefined;
        }
        if (name.startsWith('.')) {
          const dir = containingFile.split('/').slice(0, -1);
          for (const seg of name.split('/')) {
            if (seg === '.' || seg === '') continue;
            if (seg === '..') dir.pop();
            else dir.push(seg);
          }
          const base = dir.join('/');
          for (const ext of ['.tsx', '.ts', '']) {
            const candidate = `${base}${ext}`;
            if (virtualFiles.has(candidate)) {
              return { resolvedFileName: candidate, isExternalLibraryImport: false };
            }
          }
        }
        return undefined;
      });
    },
  };

  const program = ts.createProgram(rootNames, options, host);
  const pageFiles = rootNames.filter((p) => p.includes('/pages/'));
  const diagnostics: string[] = [];

  for (const filePath of pageFiles) {
    const sf = program.getSourceFile(filePath);
    if (!sf) continue;
    const diags = [
      ...program.getSyntacticDiagnostics(sf),
      ...program.getSemanticDiagnostics(sf),
    ];
    for (const d of diags) {
      if (d.code === 2307 && String(d.messageText).includes('.css')) continue;
      const pos = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : null;
      const loc = pos ? `${filePath}:${pos.line + 1}:${pos.character + 1}` : filePath;
      diagnostics.push(`${loc} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
    }
  }
  return diagnostics;
}

function buildMinimalToggleSwitchProject() {
  const base = createInitialProject('Minimal Toggle Switch');
  const tokens = createDefaultDesignTokens();
  const defaultThemeId = tokens.activeThemeId;
  const darkThemeId = tokens.themes[1]?.id ?? defaultThemeId;

  const masterTrack = { ...createRectNode(0), id: 'sw-track', name: 'Track', x: 0, y: 0, width: 64, height: 32 };
  const masterKnob = { ...createRectNode(1), id: 'sw-knob', name: 'Knob', x: 4, y: 4, width: 24, height: 24, fill: '#ffffff' };
  const rawComp = buildComponentDefinitionFromNodes(
    [masterTrack, masterKnob],
    ['sw-track', 'sw-knob'],
    'Switch',
    { id: 'comp-switch' },
  )!;
  const stateAxis = createComponentVariantAxis('State', {
    id: 'axis-state',
    optionLabels: ['Off', 'On'],
  });
  const offOptId = stateAxis.options[0].id;
  const onOptId = stateAxis.options[1].id;
  const switchComp = {
    ...rawComp,
    variants: [stateAxis],
  };

  const switchInst = {
    ...createComponentInstance(switchComp, 40, 40),
    id: 'inst-switch',
    name: 'Theme Switch',
  };
  const statusLabel = {
    ...createTextNode(1),
    id: 'lbl-status',
    name: 'Theme Label',
    x: 120,
    y: 44,
    width: 140,
    height: 28,
    text: 'Light',
  };

  const pageId = base.pages[0].id;
  // Minimal toggle-switch graph: zero declared variables!
  const srcEl = createLogicNode({
    id: 'n-src',
    type: 'source.element',
    data: { targetNodeId: switchInst.id, property: 'text' },
  });
  const toggle = createLogicNode({
    id: 'n-toggle',
    type: 'state.toggle',
    data: { initialValue: false },
  });
  const branch = createLogicNode({
    id: 'n-branch',
    type: 'logic.branch',
    data: { mode: 'if-else' },
  });
  const setVarOn = createLogicNode({
    id: 'n-var-on',
    type: 'action.set-variant',
    data: {
      targetMode: 'override',
      targetNodeId: switchInst.id,
      axisId: stateAxis.id,
      optionId: onOptId,
    },
  });
  const setVarOff = createLogicNode({
    id: 'n-var-off',
    type: 'action.set-variant',
    data: {
      targetMode: 'override',
      targetNodeId: switchInst.id,
      axisId: stateAxis.id,
      optionId: offOptId,
    },
  });
  const setLabelDark = createLogicNode({
    id: 'n-lbl-dark',
    type: 'action.set-layer',
    data: {
      targetMode: 'override',
      targetNodeId: statusLabel.id,
      property: 'text',
      text: 'Dark',
    },
  });
  const setLabelLight = createLogicNode({
    id: 'n-lbl-light',
    type: 'action.set-layer',
    data: {
      targetMode: 'override',
      targetNodeId: statusLabel.id,
      property: 'text',
      text: 'Light',
    },
  });
  const setThemeDark = createLogicNode({
    id: 'n-theme-dark',
    type: 'action.system-form',
    data: { action: 'set-theme', themeId: darkThemeId },
  });
  const setThemeDefault = createLogicNode({
    id: 'n-theme-light',
    type: 'action.system-form',
    data: { action: 'set-theme', themeId: defaultThemeId },
  });

  const graph = createLogicGraph({
    id: 'g-toggle-switch',
    name: 'Toggle Switch',
    scope: 'page',
    targetId: pageId,
    nodes: [
      srcEl,
      toggle,
      branch,
      setVarOn,
      setVarOff,
      setLabelDark,
      setLabelLight,
      setThemeDark,
      setThemeDefault,
    ],
    connections: [
      createLogicConnection({ id: 'c1', sourceNodeId: srcEl.id, sourcePortId: 'onClick', targetNodeId: toggle.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c2', sourceNodeId: toggle.id, sourcePortId: 'next', targetNodeId: branch.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c3', sourceNodeId: toggle.id, sourcePortId: 'value', targetNodeId: branch.id, targetPortId: 'condition' }),
      createLogicConnection({ id: 'c4', sourceNodeId: branch.id, sourcePortId: 'true', targetNodeId: setVarOn.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c5', sourceNodeId: setVarOn.id, sourcePortId: 'next', targetNodeId: setLabelDark.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c6', sourceNodeId: setLabelDark.id, sourcePortId: 'next', targetNodeId: setThemeDark.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c7', sourceNodeId: branch.id, sourcePortId: 'false', targetNodeId: setVarOff.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c8', sourceNodeId: setVarOff.id, sourcePortId: 'next', targetNodeId: setLabelLight.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c9', sourceNodeId: setLabelLight.id, sourcePortId: 'next', targetNodeId: setThemeDefault.id, targetPortId: 'exec' }),
    ],
  });

  const project: FolioProject = {
    ...base,
    designTokens: tokens,
    components: [switchComp],
    pages: [
      {
        ...base.pages[0],
        name: 'Main Page',
        document: {
          ...base.pages[0].document,
          nodes: [switchInst, statusLabel],
        },
      },
    ],
    logicGraphs: [graph],
  };

  return { project, pageId, switchInst, statusLabel };
}

function buildFullFeaturedGraphProject() {
  const base = createInitialProject('Full Featured Runtime');
  const pageId = base.pages[0].id;

  const triggerBtn = {
    ...createRectNode(0),
    id: 'btn-run',
    name: 'Run',
    x: 20,
    y: 20,
    width: 120,
    height: 40,
    fill: '#3b82f6',
  };
  const resultLabel = {
    ...createTextNode(1),
    id: 'lbl-result',
    name: 'Result',
    x: 20,
    y: 80,
    width: 240,
    height: 32,
    text: 'Idle',
  };
  const timerLabel = {
    ...createTextNode(2),
    id: 'lbl-timer',
    name: 'Timer',
    x: 20,
    y: 120,
    width: 240,
    height: 32,
    text: '0',
  };

  const itemsVar = createLogicVariable({
    id: 'var-items',
    name: 'items',
    valueType: 'list',
    initialValue: ['alpha'],
  });
  const profileVar = createLogicVariable({
    id: 'var-profile',
    name: 'profile',
    valueType: 'object',
    initialValue: { status: 'init' },
  });
  const countVar = createLogicVariable({
    id: 'var-ticks',
    name: 'ticks',
    valueType: 'number',
    initialValue: 0,
  });

  const onClick = createLogicNode({
    id: 'n-click',
    type: 'event.on-click',
    data: { targetNodeId: triggerBtn.id, mode: 'click' },
  });
  const pointerMove = createLogicNode({ id: 'n-pointer-move', type: 'event.on-pointer-move', data: { throttleMs: 16 } });
  const shiftKeyUp = createLogicNode({ id: 'n-shift-key-up', type: 'event.on-key-press', data: { keyCombo: 'shift', phase: 'up', direction: 'up' } });
  const regexCond = createLogicNode({
    id: 'n-regex',
    type: 'logic.condition',
    data: { mode: 'regex', pattern: '^[a-z]+@folio\\.dev$', left: 'dev@folio.dev' },
  });
  const branch = createLogicNode({
    id: 'n-branch',
    type: 'logic.branch',
    data: { mode: 'if-else' },
  });
  const pushList = createLogicNode({
    id: 'n-push',
    type: 'state.update',
    data: { variableId: itemsVar.id, operation: 'push', value: 'beta' },
  });
  const setPropObj = createLogicNode({
    id: 'n-set-prop',
    type: 'state.update',
    data: {
      variableId: profileVar.id,
      operation: 'set-property',
      propertyPath: 'meta.verified',
      value: true,
    },
  });
  const httpNode = createLogicNode({
    id: 'n-http',
    type: 'network.http',
    data: { method: 'GET', url: '/api/items', executionMode: 'simulated' },
  });
  const delayNode = createLogicNode({
    id: 'n-delay',
    type: 'flow.delay',
    data: { duration: 100, unit: 'ms' },
  });
  const setDelayedText = createLogicNode({
    id: 'n-set-text',
    type: 'action.set-text',
    data: { targetNodeId: resultLabel.id, text: 'Delayed Done' },
  });
  const loopTimer = createLogicNode({
    id: 'n-timer',
    type: 'flow.loop-timer',
    data: { mode: 'interval-start', timerId: 'poll', intervalMs: 100 },
  });
  const incTicks = createLogicNode({
    id: 'n-inc',
    type: 'state.increment',
    data: { variableId: countVar.id, step: 1 },
  });
  const tplTicks = createLogicNode({
    id: 'n-tpl',
    type: 'logic.template',
    data: { template: 'Ticks: {{ticks}}' },
  });
  const setTimerText = createLogicNode({
    id: 'n-timer-text',
    type: 'action.set-text',
    data: { targetNodeId: timerLabel.id },
  });

  const graph = createLogicGraph({
    id: 'g-full',
    name: 'Full Graph',
    scope: 'page',
    targetId: pageId,
    variables: [itemsVar, profileVar, countVar],
    nodes: [
      onClick,
      pointerMove,
      shiftKeyUp,
      regexCond,
      branch,
      pushList,
      setPropObj,
      httpNode,
      delayNode,
      setDelayedText,
      loopTimer,
      incTicks,
      tplTicks,
      setTimerText,
    ],
    connections: [
      createLogicConnection({ id: 'c1', sourceNodeId: onClick.id, sourcePortId: 'exec', targetNodeId: branch.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c2', sourceNodeId: regexCond.id, sourcePortId: 'result', targetNodeId: branch.id, targetPortId: 'condition' }),
      createLogicConnection({ id: 'c3', sourceNodeId: branch.id, sourcePortId: 'true', targetNodeId: pushList.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c4', sourceNodeId: pushList.id, sourcePortId: 'next', targetNodeId: setPropObj.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c5', sourceNodeId: setPropObj.id, sourcePortId: 'next', targetNodeId: httpNode.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c6', sourceNodeId: httpNode.id, sourcePortId: 'success', targetNodeId: delayNode.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c7', sourceNodeId: delayNode.id, sourcePortId: 'next', targetNodeId: setDelayedText.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c8', sourceNodeId: httpNode.id, sourcePortId: 'success', targetNodeId: loopTimer.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c9', sourceNodeId: loopTimer.id, sourcePortId: 'tick', targetNodeId: incTicks.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c10', sourceNodeId: incTicks.id, sourcePortId: 'next', targetNodeId: setTimerText.id, targetPortId: 'exec' }),
      createLogicConnection({ id: 'c11', sourceNodeId: tplTicks.id, sourcePortId: 'result', targetNodeId: setTimerText.id, targetPortId: 'text' }),
    ],
  });

  const project: FolioProject = {
    ...base,
    pages: [
      {
        ...base.pages[0],
        name: 'Dashboard',
        document: {
          ...base.pages[0].document,
          nodes: [triggerBtn, resultLabel, timerLabel],
        },
      },
    ],
    logicGraphs: [graph],
  };

  return { project, pageId, triggerBtn, resultLabel, timerLabel };
}

describe('Wave 2 React Node Logic Tree-Shaking', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pure analyzeReactLogicUsage computes exact minimal flags without React/DOM dependencies', () => {
    const flags = analyzeReactLogicUsage({
      graphs: [
        {
          id: 'g1',
          nodes: [
            { id: 'n1', type: 'source.element', data: { targetNodeId: 'el-1' } },
            { id: 'n2', type: 'state.toggle', data: { initialValue: false } },
            { id: 'n3', type: 'logic.branch', data: { mode: 'if-else' } },
            { id: 'n4', type: 'action.set-layer', data: { targetMode: 'override', targetNodeId: 'lbl-1', property: 'text', text: 'On' } },
            { id: 'n5', type: 'action.system-form', data: { action: 'set-theme', themeId: 'dark' } },
          ],
          connections: [
            { sourceNodeId: 'n1', sourcePortId: 'onClick', targetNodeId: 'n2', targetPortId: 'exec' },
            { sourceNodeId: 'n2', sourcePortId: 'next', targetNodeId: 'n3', targetPortId: 'exec' },
            { sourceNodeId: 'n2', sourcePortId: 'value', targetNodeId: 'n3', targetPortId: 'condition' },
            { sourceNodeId: 'n3', sourcePortId: 'true', targetNodeId: 'n4', targetPortId: 'exec' },
            { sourceNodeId: 'n4', sourcePortId: 'next', targetNodeId: 'n5', targetPortId: 'exec' },
          ],
        },
      ],
      variableTypes: {},
      variablePersist: {},
      variableComputed: {},
      hasSetLayerTimingFns: false,
      hasToastAction: false,
      hasThemeAction: true,
      hasNavigation: false,
      hasAnimationAction: false,
      hasVariantTargets: false,
      usesLiveHttp: false,
      usesStorage: false,
      usesComputed: false,
      needsDomTargetLookup: false,
      needsFindFolioEl: false,
    });

    expect(flags.hasVariables).toBe(false);
    expect(flags.usesPrivateToggleMemory).toBe(true);
    expect(flags.usesRegex).toBe(false);
    expect(flags.usesListHelpers).toBe(false);
    expect(flags.usesObjHelpers).toBe(false);
    expect(flags.usesNestedPathHelpers).toBe(false);
    expect(flags.usesTransformActions).toBe(false);
    expect(flags.usesSetLayerMulti).toBe(false);
    expect(flags.usesSetLayerLegacy).toBe(true);
    expect(flags.usesDelay).toBe(false);
    expect(flags.usesLoopTimer).toBe(false);
    expect(flags.usesAsyncTimers).toBe(false);
    expect(flags.usesHttp).toBe(false);
    expect(flags.usesExternalData).toBe(false);
    expect(flags.usesSocket).toBe(false);
    expect(flags.usesKeyCombo).toBe(false);
    expect(flags.usesOnceEvents).toBe(false);
    expect(flags.usesBakedFrames).toBe(false);
    expect(flags.usesThemeRef).toBe(true);
    expect(flags.usesRouteRef).toBe(false);
    expect(flags.usesEvalData).toBe(true);
    expect(flags.usesTextFormatNumber).toBe(false);
  });

  it('tree-shakes a minimal toggle-switch page, passes strict noUnusedLocals/noUnusedParameters TS check, and executes identically', () => {
    const { project, pageId, switchInst, statusLabel } = buildMinimalToggleSwitchProject();
    const compiled = compileFolioProject(project, { target: 'react', pageId });
    const pageFile = compiled.files.find((f) => f.path.includes('pages/MainPagePage.tsx'));
    expect(pageFile).toBeDefined();
    const tsx = pageFile!.content;

    // Must NOT emit dead runtime helpers, refs, or unreachable execution branches
    expect(tsx).not.toContain('safeRegexTest');
    expect(tsx).not.toContain('network.http');
    expect(tsx).not.toContain('network.socket');
    expect(tsx).not.toContain('flow.loop-timer');
    expect(tsx).not.toContain('logicHttpResponsesRef');
    expect(tsx).not.toContain('logicExternalDataRef');
    expect(tsx).not.toContain('logicTimersRef');
    expect(tsx).not.toContain('logicTimeoutsRef');
    expect(tsx).not.toContain('logicMountedRef');
    expect(tsx).not.toContain('Intl.NumberFormat');
    expect(tsx).not.toContain('logicState');
    expect(tsx).not.toContain('parseListVal');
    expect(tsx).not.toContain('parseObjVal');
    expect(tsx).not.toContain('getNestedVal');
    expect(tsx).not.toContain('setNestedVal');
    expect(tsx).not.toContain('matchKeyCombo');
    expect(tsx).not.toContain('validateTrExpr');
    expect(tsx).not.toContain('composePassTr');
    expect(tsx).not.toContain('parseSetLayerMulti');
    expect(tsx).not.toContain('useEffect');

    // Must pass full strict TypeScript check including noUnusedLocals & noUnusedParameters
    const diagnostics = typeCheckGeneratedReactFiles(compiled.files);
    expect(diagnostics).toEqual([]);

    // Execute real compiled React TSX and verify toggle + variant + layer + theme parity
    const harness = createReactTsxHarness(project, pageId);
    expect(harness.getText(statusLabel.id)).toBe('Light');

    // First click -> toggles private memory true -> Variant On, Label "Dark", dark theme
    harness.click(switchInst.id);
    expect(harness.getText(statusLabel.id)).toBe('Dark');
    expect(harness.getAttr(switchInst.id, 'data-variant-state')).toBe('On');
    expect(harness.docElementAttrs['data-theme']).toBe('dark');

    // Second click -> toggles private memory false -> Variant Off, Label "Light", default theme removed
    harness.click(switchInst.id);
    expect(harness.getText(statusLabel.id)).toBe('Light');
    expect(harness.getAttr(switchInst.id, 'data-variant-state')).toBe('Off');
    expect(harness.docElementAttrs['data-theme']).toBeUndefined();
  });

  it('retains regex, list/object helpers, timers, HTTP refs, and unmount cleanup when used, and passes strict TS + runtime execution', () => {
    vi.useFakeTimers();
    const { project, pageId, triggerBtn, resultLabel, timerLabel } = buildFullFeaturedGraphProject();
    const compiled = compileFolioProject(project, { target: 'react', pageId });
    const pageFile = compiled.files.find((f) => f.path.includes('pages/DashboardPage.tsx'));
    expect(pageFile).toBeDefined();
    const tsx = pageFile!.content;

    // Must emit all required feature helpers & refs
    expect(tsx).toContain('const safeRegexTest = (pat: string, str: string): boolean => {');
    expect(tsx).toContain('const parseListVal =');
    expect(tsx).toContain('const parseObjVal =');
    expect(tsx).toContain('const setNestedVal =');
    expect(tsx).toContain('logicTimersRef');
    expect(tsx).toContain('logicTimeoutsRef');
    expect(tsx).toContain('logicHttpResponsesRef');
    expect(tsx).toContain('logicMountedRef');
    expect(tsx).toContain('clearInterval(id)');
    expect(tsx).toContain('clearTimeout(id)');
    expect(tsx).toContain('useEffect(() => { logicMountedRef.current = true;');
    expect(tsx).toContain('window.addEventListener("pointermove", onPointerMove, { passive: true });');
    expect(tsx).toContain('scheduleLogicEvent');
    expect(tsx).toContain('logicEventSchedulerRef');
    expect(tsx).toContain('clearLogicEventScheduler');
    expect(tsx).toContain('centeredX: normalizedX * 2 - 1');
    expect(tsx).toContain('mapPointerToLocalCoordinates');
    expect(tsx).toContain('localNormalizedX');
    expect(tsx).toContain('window.cancelAnimationFrame(pendingFrame)');

    // Retains the key matcher required by the Shift Key Up controller event.
    expect(tsx).toContain('matchKeyCombo');
    expect(tsx).toContain('key !== "shift" && !payload?.shiftKey');
    expect(tsx).not.toContain('network.socket');
    expect(tsx).not.toContain('logicExternalDataRef');
    expect(tsx).not.toContain('Intl.NumberFormat');

    // Full strict TS check including noUnusedLocals & noUnusedParameters
    const diagnostics = typeCheckGeneratedReactFiles(compiled.files);
    expect(diagnostics).toEqual([]);

    // Execute runtime and verify regex match -> delay + interval timer -> clean unmount stop
    const harness = createReactTsxHarness(project, pageId);
    expect(harness.getText(resultLabel.id)).toBe('Idle');
    expect(harness.getText(timerLabel.id)).toBe('0');

    harness.click(triggerBtn.id);
    // Interval fires immediately on tick 1 -> Ticks: 1; delay has not fired yet
    expect(harness.getText(timerLabel.id)).toBe('Ticks: 1');
    expect(harness.getText(resultLabel.id)).toBe('Idle');

    // Advance 120ms -> delay fires ("Delayed Done") and interval ticks again ("Ticks: 2")
    vi.advanceTimersByTime(120);
    harness.rerender();
    expect(harness.getText(resultLabel.id)).toBe('Delayed Done');
    expect(harness.getText(timerLabel.id)).toBe('Ticks: 2');

    // Unmount clears active interval & timeouts; advancing timers further does NOT mutate state
    harness.unmount();
    vi.advanceTimersByTime(500);
    harness.rerender();
    expect(harness.getText(timerLabel.id)).toBe('Ticks: 2');
  });
});
