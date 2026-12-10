import { describe, expect, it } from 'vitest';
import {
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  FolioPage,
  FolioProject,
  LogicGraph,
  LogicVariableDefinition,
} from '../src/core/document/types';
import {
  buildLivePreviewLogicScript,
  compilePageLogicRuntimeConfig,
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
  createLogicVariable,
  createPrototypeRuntime,
  extractComputedExpressionDependencies,
  planComputedVariables,
  validateLogicGraphSemantics,
} from '../src/engines/prototype';
import { createPreviewDomHarness, createReactTsxHarness } from './helpers/parityRuntimeHarness';

function makeBasePageProject(
  nodes: DesignNode[],
  graphs: LogicGraph[],
  components: ComponentDefinition[] = [],
  extraPages: FolioPage[] = [],
): { project: FolioProject; page: FolioPage } {
  const base = createInitialProject('Computed Stabilization');
  const firstPage = getActivePage(base);
  const page: FolioPage = {
    ...firstPage,
    document: {
      ...firstPage.document,
      nodes,
    },
  };
  const project: FolioProject = {
    ...base,
    pages: [page, ...extraPages],
    components,
    logicGraphs: graphs,
  };
  return { project, page };
}

function makeMemoryBucket(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    map,
    bucket: {
      getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
      setItem: (k: string, v: string) => {
        map.set(k, String(v));
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      clear: () => {
        map.clear();
      },
    },
  };
}

describe('FOLIO-COMPUTED-DEPENDENCY-STABILIZATION-001 — Computed Variable Engine Parity & Cycle Safety', () => {
  it('Test 1 & Test 2: resolves a 12-level reverse-declared computed chain on load and reactively on base mutation across Headless, Live Preview, and React TSX', () => {
    const outText: DesignNode = { ...createTextNode(1), id: 'txt-out', name: 'Output', text: 'init' };
    const incBtn: DesignNode = { ...createRectNode(2), id: 'btn-inc', name: 'Update Base', semanticTag: 'button' };

    const baseVar = createLogicVariable({ id: 'v-base', name: 'base', valueType: 'number', initialValue: 2 });
    // Declare c12 -> c1 in REVERSE order so naive fixed-pass declaration order fails (>6 passes needed)
    const chainVars: LogicVariableDefinition[] = [];
    for (let i = 12; i >= 1; i -= 1) {
      const prevName = i === 1 ? 'base' : `c${i - 1}`;
      chainVars.push(
        createLogicVariable({
          id: `v-c${i}`,
          name: `c${i}`,
          valueType: 'number',
          initialValue: 0,
          computed: true,
          computedExpression: `${prevName} + 1`,
        }),
      );
    }

    const onLoad = createLogicNode({ id: 'ev-load', type: 'event.on-page-load', data: {} });
    const tplLoad = createLogicNode({
      id: 'tpl-load',
      type: 'logic.template',
      data: { template: 'c1={{c1}},c6={{c6}},c10={{c10}},c12={{c12}}' },
    });
    const setLoadText = createLogicNode({
      id: 'act-load-txt',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: outText.id, property: 'text' },
    });

    const onClick = createLogicNode({ id: 'ev-click', type: 'event.on-click', data: { targetNodeId: incBtn.id, mode: 'click' } });
    const setBase = createLogicNode({
      id: 'st-set-base',
      type: 'state.update',
      data: { variableId: baseVar.id, operation: 'set', value: 10 },
    });
    const tplClick = createLogicNode({
      id: 'tpl-click',
      type: 'logic.template',
      data: { template: 'c1={{c1}},c6={{c6}},c10={{c10}},c12={{c12}}' },
    });
    const setClickText = createLogicNode({
      id: 'act-click-txt',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: outText.id, property: 'text' },
    });

    const graph = createLogicGraph({
      id: 'g-deep-chain',
      name: 'Deep Chain',
      scope: 'page',
      targetId: 'page-1',
      variables: [...chainVars, baseVar],
      nodes: [onLoad, tplLoad, setLoadText, onClick, setBase, tplClick, setClickText],
      connections: [
        createLogicConnection({ id: 'e1', sourceNodeId: onLoad.id, sourcePortId: 'exec', targetNodeId: setLoadText.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'd1', sourceNodeId: tplLoad.id, sourcePortId: 'text', targetNodeId: setLoadText.id, targetPortId: 'value' }),
        createLogicConnection({ id: 'e2', sourceNodeId: onClick.id, sourcePortId: 'exec', targetNodeId: setBase.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'e3', sourceNodeId: setBase.id, sourcePortId: 'next', targetNodeId: setClickText.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'd2', sourceNodeId: tplClick.id, sourcePortId: 'text', targetNodeId: setClickText.id, targetPortId: 'value' }),
      ],
    });

    const { project, page } = makeBasePageProject([outText, incBtn], [{ ...graph, targetId: getActivePage(createInitialProject()).id }]);
    const fixedGraph = { ...graph, targetId: page.id };
    const finalProject: FolioProject = { ...project, logicGraphs: [fixedGraph] };

    // Planner & Validator check
    const report = validateLogicGraphSemantics(fixedGraph, finalProject);
    expect(report.ok).toBe(true);
    const config = compilePageLogicRuntimeConfig(finalProject, page, [fixedGraph]);
    expect(config.variableComputedOrder).toEqual([
      'v-c1', 'v-c2', 'v-c3', 'v-c4', 'v-c5', 'v-c6',
      'v-c7', 'v-c8', 'v-c9', 'v-c10', 'v-c11', 'v-c12',
    ]);

    const expectedInitial = 'c1=3,c6=8,c10=12,c12=14';
    const expectedAfterMutation = 'c1=11,c6=16,c10=20,c12=22';

    // 1. Headless Prototype Runtime
    const rt = createPrototypeRuntime(finalProject);
    const sInit = rt.mount();
    expect(sInit.variables['v-c12']).toBe(14);
    expect(sInit.nodeOverrides[outText.id]?.text).toBe(expectedInitial);
    const sClick = rt.dispatchNodeEvent(incBtn.id, 'click');
    expect(sClick.variables['v-c1']).toBe(11);
    expect(sClick.variables['v-c10']).toBe(20);
    expect(sClick.variables['v-c12']).toBe(22);
    expect(sClick.nodeOverrides[outText.id]?.text).toBe(expectedAfterMutation);

    // Also test direct runtime.setVariable reactivity
    const sDirect = rt.setVariable(baseVar.id, 100);
    expect(sDirect.variables['v-c12']).toBe(112);

    // 2. Live Preview Micro-Runtime (DOM Harness)
    const previewScript = buildLivePreviewLogicScript(finalProject, page)!;
    const preview = createPreviewDomHarness(previewScript, [outText.id, incBtn.id]);
    expect(preview.elements.get(outText.id)?.textContent).toBe(expectedInitial);
    preview.click(incBtn.id);
    expect(preview.elements.get(outText.id)?.textContent).toBe(expectedAfterMutation);

    // 3. Exported React TSX Runtime (Real Compiled & Executed Harness)
    const react = createReactTsxHarness(finalProject, page.id);
    expect(react.getText(outText.id)).toBe(expectedInitial);
    react.click(incBtn.id);
    expect(react.getText(outText.id)).toBe(expectedAfterMutation);
  });

  it('Test 3: hydrates local and session storage BEFORE computing dependent variables across all 3 runtimes', () => {
    const outText: DesignNode = { ...createTextNode(1), id: 'txt-hyd', name: 'Hydrated Out', text: '' };
    const localBase = createLogicVariable({
      id: 'v-local',
      name: 'localPrice',
      valueType: 'number',
      initialValue: 1,
      persist: 'local',
    });
    const sessionBonus = createLogicVariable({
      id: 'v-session',
      name: 'sessionBonus',
      valueType: 'number',
      initialValue: 2,
      persist: 'session',
    });
    const sumComp = createLogicVariable({
      id: 'v-sum',
      name: 'sumVal',
      valueType: 'number',
      initialValue: 0,
      computed: true,
      computedExpression: 'localPrice + sessionBonus',
    });
    const finalComp = createLogicVariable({
      id: 'v-final',
      name: 'finalVal',
      valueType: 'number',
      initialValue: 0,
      computed: true,
      computedExpression: 'sumVal * 3',
    });

    const onLoad = createLogicNode({ id: 'ev-load', type: 'event.on-page-load', data: {} });
    const tpl = createLogicNode({ id: 'tpl-hyd', type: 'logic.template', data: { template: '{{sumVal}}|{{finalVal}}' } });
    const setTxt = createLogicNode({ id: 'act-hyd', type: 'action.set-layer', data: { targetMode: 'override', targetNodeId: outText.id, property: 'text' } });

    const base = createInitialProject('Hydration Test');
    const pageId = getActivePage(base).id;
    // Reverse order: finalComp before sumComp before persisted bases
    const graph = createLogicGraph({
      id: 'g-hyd',
      name: 'Hydration Graph',
      scope: 'page',
      targetId: pageId,
      variables: [finalComp, sumComp, localBase, sessionBonus],
      nodes: [onLoad, tpl, setTxt],
      connections: [
        createLogicConnection({ id: 'e1', sourceNodeId: onLoad.id, sourcePortId: 'exec', targetNodeId: setTxt.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'd1', sourceNodeId: tpl.id, sourcePortId: 'text', targetNodeId: setTxt.id, targetPortId: 'value' }),
      ],
    });
    const { project, page } = makeBasePageProject([outText], [graph]);

    const preLocal = { 'folio:var:v-local': '20' };
    const preSession = { 'folio:var:v-session': '5' };
    // Expected: sumVal = 20 + 5 = 25, finalVal = 25 * 3 = 75 (NOT initial 3|9)
    const expectedText = '25|75';

    // 1. Headless
    const localMem = makeMemoryBucket(preLocal);
    const sessionMem = makeMemoryBucket(preSession);
    const rt = createPrototypeRuntime(project, {
      storage: { local: localMem.bucket, session: sessionMem.bucket },
    });
    const snap = rt.mount();
    expect(snap.variables['v-sum']).toBe(25);
    expect(snap.variables['v-final']).toBe(75);
    expect(snap.nodeOverrides[outText.id]?.text).toBe(expectedText);

    // 2. Live Preview
    const script = buildLivePreviewLogicScript(project, page)!;
    const preview = createPreviewDomHarness(script, [outText.id], {
      initialLocalStorage: preLocal,
      initialSessionStorage: preSession,
    });
    expect(preview.elements.get(outText.id)?.textContent).toBe(expectedText);

    // 3. React TSX
    const react = createReactTsxHarness(project, page.id, {
      initialLocalStorage: preLocal,
      initialSessionStorage: preSession,
    });
    expect(react.getText(outText.id)).toBe(expectedText);
  });

  it('Test 4, 5, 6, 7 & 8: detects self-cycle, mutual cycle, 4-node cycle, blocks downstream variables, keeps independent variables working, and never persists cyclic values across all 3 runtimes', () => {
    const outText: DesignNode = { ...createTextNode(1), id: 'txt-cyc', name: 'Cycle Out', text: '' };
    const btnBump: DesignNode = { ...createRectNode(2), id: 'btn-bump', name: 'Bump Base', semanticTag: 'button' };

    const baseVar = createLogicVariable({ id: 'v-base', name: 'base', valueType: 'number', initialValue: 4 });
    // Test 4: Self-cycle
    const selfA = createLogicVariable({
      id: 'v-self',
      name: 'selfA',
      valueType: 'number',
      initialValue: 7,
      persist: 'local',
      computed: true,
      computedExpression: 'selfA + 1',
    });
    // Test 5: Mutual cycle + Test 7: Downstream blocked
    const mutA = createLogicVariable({
      id: 'v-mut-a',
      name: 'mutA',
      valueType: 'number',
      initialValue: 11,
      persist: 'local',
      computed: true,
      computedExpression: 'mutB + 1',
    });
    const mutB = createLogicVariable({
      id: 'v-mut-b',
      name: 'mutB',
      valueType: 'number',
      initialValue: 13,
      computed: true,
      computedExpression: 'mutA + 1',
    });
    const blockedC = createLogicVariable({
      id: 'v-blocked-c',
      name: 'blockedC',
      valueType: 'number',
      initialValue: 99,
      persist: 'local',
      computed: true,
      computedExpression: 'mutA + 10',
    });
    // Test 6: 4-variable cycle
    const l1 = createLogicVariable({ id: 'v-l1', name: 'l1', valueType: 'number', initialValue: 1, computed: true, computedExpression: 'l2 + 1' });
    const l2 = createLogicVariable({ id: 'v-l2', name: 'l2', valueType: 'number', initialValue: 2, computed: true, computedExpression: 'l3 + 1' });
    const l3 = createLogicVariable({ id: 'v-l3', name: 'l3', valueType: 'number', initialValue: 3, computed: true, computedExpression: 'l4 + 1' });
    const l4 = createLogicVariable({ id: 'v-l4', name: 'l4', valueType: 'number', initialValue: 4, computed: true, computedExpression: 'l1 + 1' });
    // Test 8: Independent computed variable
    const indepD = createLogicVariable({
      id: 'v-indep-d',
      name: 'indepD',
      valueType: 'number',
      initialValue: 0,
      computed: true,
      computedExpression: 'base * 5',
    });

    const onLoad = createLogicNode({ id: 'ev-load', type: 'event.on-page-load', data: {} });
    const onClick = createLogicNode({ id: 'ev-click', type: 'event.on-click', data: { targetNodeId: btnBump.id, mode: 'click' } });
    const incBase = createLogicNode({ id: 'st-inc', type: 'state.increment', data: { variableId: baseVar.id, step: 2 } });
    const tpl = createLogicNode({
      id: 'tpl-cyc',
      type: 'logic.template',
      data: { template: 'self={{selfA}}|mut={{mutA}},{{mutB}}|blk={{blockedC}}|long={{l1}},{{l4}}|indep={{indepD}}' },
    });
    const setTxt = createLogicNode({ id: 'act-txt', type: 'action.set-layer', data: { targetMode: 'override', targetNodeId: outText.id, property: 'text' } });

    const base = createInitialProject('Cycle Safety');
    const pageId = getActivePage(base).id;
    const graph = createLogicGraph({
      id: 'g-cycles',
      name: 'Cycles Graph',
      scope: 'page',
      targetId: pageId,
      variables: [blockedC, selfA, mutA, mutB, l1, l2, l3, l4, indepD, baseVar],
      nodes: [onLoad, onClick, incBase, tpl, setTxt],
      connections: [
        createLogicConnection({ id: 'e1', sourceNodeId: onLoad.id, sourcePortId: 'exec', targetNodeId: setTxt.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'e2', sourceNodeId: onClick.id, sourcePortId: 'exec', targetNodeId: incBase.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'e3', sourceNodeId: incBase.id, sourcePortId: 'next', targetNodeId: setTxt.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'd1', sourceNodeId: tpl.id, sourcePortId: 'text', targetNodeId: setTxt.id, targetPortId: 'value' }),
      ],
    });
    const { project, page } = makeBasePageProject([outText, btnBump], [graph]);

    // Validator diagnostics check (distinct from DATAFLOW_CYCLE)
    const report = validateLogicGraphSemantics(graph, project);
    expect(report.ok).toBe(false);
    const cycleDiags = report.diagnostics.filter((d) => d.code === 'COMPUTED_VARIABLE_CYCLE');
    const blockedDiags = report.diagnostics.filter((d) => d.code === 'COMPUTED_VARIABLE_BLOCKED_BY_CYCLE');
    expect(report.diagnostics.some((d) => d.code === 'DATAFLOW_CYCLE')).toBe(false);
    expect(cycleDiags).toHaveLength(3); // selfA, mutA<->mutB, l1..l4
    expect(blockedDiags).toHaveLength(1);
    expect(blockedDiags[0].message).toContain('blockedC');

    // Canonical plan check
    const config = compilePageLogicRuntimeConfig(project, page, [graph]);
    expect(config.variableComputedOrder).toEqual(['v-indep-d']);
    expect(config.variableComputedBlockedIds).toEqual(['v-blocked-c']);
    expect(config.variableComputedCycleGroups).toHaveLength(3);

    const expectedInit = 'self=7|mut=11,13|blk=99|long=1,4|indep=20';
    const expectedAfterClick = 'self=7|mut=11,13|blk=99|long=1,4|indep=30';

    // 1. Headless Runtime
    const localMem = makeMemoryBucket();
    const rt = createPrototypeRuntime(project, { storage: { local: localMem.bucket } });
    const s1 = rt.mount();
    expect(s1.nodeOverrides[outText.id]?.text).toBe(expectedInit);
    expect(s1.warnings.some((w) => w.includes('COMPUTED_VARIABLE_CYCLE'))).toBe(true);
    expect(s1.warnings.some((w) => w.includes('COMPUTED_VARIABLE_BLOCKED_BY_CYCLE'))).toBe(true);
    // Cyclic & blocked variables MUST NOT be written to persistence
    expect(localMem.map.has('folio:var:v-self')).toBe(false);
    expect(localMem.map.has('folio:var:v-mut-a')).toBe(false);
    expect(localMem.map.has('folio:var:v-blocked-c')).toBe(false);
    const s2 = rt.dispatchNodeEvent(btnBump.id, 'click');
    expect(s2.nodeOverrides[outText.id]?.text).toBe(expectedAfterClick);
    expect(localMem.map.has('folio:var:v-self')).toBe(false);
    expect(localMem.map.has('folio:var:v-mut-a')).toBe(false);
    expect(localMem.map.has('folio:var:v-blocked-c')).toBe(false);

    // 2. Live Preview DOM Harness
    const script = buildLivePreviewLogicScript(project, page)!;
    const preview = createPreviewDomHarness(script, [outText.id, btnBump.id]);
    expect(preview.elements.get(outText.id)?.textContent).toBe(expectedInit);
    expect(preview.localStorageStore.has('folio:var:v-self')).toBe(false);
    expect(preview.localStorageStore.has('folio:var:v-blocked-c')).toBe(false);
    preview.click(btnBump.id);
    expect(preview.elements.get(outText.id)?.textContent).toBe(expectedAfterClick);
    expect(preview.localStorageStore.has('folio:var:v-self')).toBe(false);

    // 3. Exported React TSX Harness
    const react = createReactTsxHarness(project, page.id);
    expect(react.getText(outText.id)).toBe(expectedInit);
    expect(react.localStorageStore.has('folio:var:v-self')).toBe(false);
    expect(react.localStorageStore.has('folio:var:v-blocked-c')).toBe(false);
    react.click(btnBump.id);
    expect(react.getText(outText.id)).toBe(expectedAfterClick);
    expect(react.localStorageStore.has('folio:var:v-self')).toBe(false);
  });

  it('Test 9: extracts expression dependencies accurately (ignores string literals, built-ins, true/false/null; reads {{templates}}, IDs, and case-insensitive names)', () => {
    const vars = [
      { id: 'v_price', name: 'BasePrice', computed: false },
      { id: 'v-tax', name: 'TaxRate', computed: false },
      { id: 'v_min', name: 'min', computed: false },
      { id: 'v_lit', name: 'strOnly', computed: true, computedExpression: '"strOnly BasePrice" + (true ? "v_price" : "false")' },
      { id: 'v_fn', name: 'fnCalc', computed: true, computedExpression: 'clamp(round(max(baseprice, v_price)), 0, 100) + len("BasePrice") + (false ? null : num(1))' },
      { id: 'v_tpl', name: 'tplLabel', computed: true, computedExpression: 'Price: {{BASEPRICE}} / Tax: {{v-tax}}' },
      { id: 'v_tpl_cyc', name: 'tplSelf', computed: true, computedExpression: 'Loop {{tplSelf}}' },
    ];
    const declared = new Set(vars.map((v) => v.id));
    const nameToId = new Map<string, string>();
    for (const v of vars) {
      nameToId.set(v.name, v.id);
      nameToId.set(v.name.toLowerCase(), v.id);
    }

    // String literal containing own name & other var names must produce 0 dependencies (NOT a self-cycle!)
    const litDeps = extractComputedExpressionDependencies(vars[3].computedExpression!, declared, nameToId);
    expect(litDeps).toEqual({ ok: true, dependencies: [] });

    // Built-in functions (clamp, round, max, len, num) & true/false/null are ignored; case-insensitive name & ID deduplicated
    const fnDeps = extractComputedExpressionDependencies(vars[4].computedExpression!, declared, nameToId);
    expect(fnDeps).toEqual({ ok: true, dependencies: ['v_price'] });

    // Template {{BASEPRICE}} (case-insensitive) and {{v-tax}} (ID with hyphen) both extracted
    const tplDeps = extractComputedExpressionDependencies(vars[5].computedExpression!, declared, nameToId);
    expect(tplDeps).toEqual({ ok: true, dependencies: ['v_price', 'v-tax'] });

    // Full plan: v_lit is NOT cyclic; v_tpl_cyc IS a self-cycle; v_fn & v_tpl are valid
    const plan = planComputedVariables(vars);
    expect(plan.cycleIds).toEqual(['v_tpl_cyc']);
    expect(plan.evaluationOrder).toEqual(['v_lit', 'v_fn', 'v_tpl']);
  });

  it('Test 10: maintains exact event.on-state-change notification parity (once per valid change, zero for unchanged or blocked/cyclic) across all 3 runtimes', () => {
    const outText: DesignNode = { ...createTextNode(1), id: 'txt-notif', name: 'Notif Out', text: '' };
    const btnGo: DesignNode = { ...createRectNode(2), id: 'btn-go', name: 'Go', semanticTag: 'button' };

    const baseVar = createLogicVariable({ id: 'v-base', name: 'base', valueType: 'number', initialValue: 2 });
    // Diamond dependency: c2 depends on BOTH c1 and base (naive order fires duplicate c2 notifications!)
    const c1 = createLogicVariable({ id: 'v-c1', name: 'c1', valueType: 'number', initialValue: 0, computed: true, computedExpression: 'base + 1' });
    const c2 = createLogicVariable({ id: 'v-c2', name: 'c2', valueType: 'number', initialValue: 0, computed: true, computedExpression: 'c1 + base' });
    // Unchanged computed variable: stays 100 whether base is 2 or 10
    const unchanged = createLogicVariable({ id: 'v-const', name: 'constComp', valueType: 'number', initialValue: 0, computed: true, computedExpression: 'base > 0 ? 100 : 0' });
    // Cyclic & blocked variables (must NEVER notify)
    const cyc = createLogicVariable({ id: 'v-cyc', name: 'cyc', valueType: 'number', initialValue: 5, computed: true, computedExpression: 'cyc + 1' });
    const blk = createLogicVariable({ id: 'v-blk', name: 'blk', valueType: 'number', initialValue: 6, computed: true, computedExpression: 'cyc + 2' });
    // Notification counters
    const cntC1 = createLogicVariable({ id: 'v-cnt-c1', name: 'cntC1', valueType: 'number', initialValue: 0 });
    const cntC2 = createLogicVariable({ id: 'v-cnt-c2', name: 'cntC2', valueType: 'number', initialValue: 0 });
    const cntConst = createLogicVariable({ id: 'v-cnt-const', name: 'cntConst', valueType: 'number', initialValue: 0 });
    const cntBlk = createLogicVariable({ id: 'v-cnt-blk', name: 'cntBlk', valueType: 'number', initialValue: 0 });

    const onClick = createLogicNode({ id: 'ev-click', type: 'event.on-click', data: { targetNodeId: btnGo.id, mode: 'click' } });
    const setBase = createLogicNode({ id: 'st-set', type: 'state.set', data: { variableId: baseVar.id, value: 10 } });

    const onC1 = createLogicNode({ id: 'ev-c1', type: 'event.on-state-change', data: { variableId: c1.id } });
    const incC1 = createLogicNode({ id: 'inc-c1', type: 'state.increment', data: { variableId: cntC1.id, step: 1 } });

    const onC2 = createLogicNode({ id: 'ev-c2', type: 'event.on-state-change', data: { variableId: c2.id } });
    const incC2 = createLogicNode({ id: 'inc-c2', type: 'state.increment', data: { variableId: cntC2.id, step: 1 } });

    const onConst = createLogicNode({ id: 'ev-const', type: 'event.on-state-change', data: { variableId: unchanged.id } });
    const incConst = createLogicNode({ id: 'inc-const', type: 'state.increment', data: { variableId: cntConst.id, step: 1 } });

    const onBlk = createLogicNode({ id: 'ev-blk', type: 'event.on-state-change', data: { variableId: blk.id } });
    const incBlk = createLogicNode({ id: 'inc-blk', type: 'state.increment', data: { variableId: cntBlk.id, step: 1 } });

    const tpl = createLogicNode({
      id: 'tpl-n',
      type: 'logic.template',
      data: { template: 'c2={{c2}}|n1={{cntC1}}|n2={{cntC2}}|nc={{cntConst}}|nb={{cntBlk}}' },
    });
    const setTxt = createLogicNode({ id: 'act-n', type: 'action.set-layer', data: { targetMode: 'override', targetNodeId: outText.id, property: 'text' } });

    const base = createInitialProject('Notif Parity');
    const pageId = getActivePage(base).id;
    // Deliberately declare c2 BEFORE c1!
    const graph = createLogicGraph({
      id: 'g-notif',
      name: 'Notif Graph',
      scope: 'page',
      targetId: pageId,
      variables: [c2, c1, unchanged, cyc, blk, baseVar, cntC1, cntC2, cntConst, cntBlk],
      nodes: [onClick, setBase, onC1, incC1, onC2, incC2, onConst, incConst, onBlk, incBlk, tpl, setTxt],
      connections: [
        createLogicConnection({ id: 'e0', sourceNodeId: onClick.id, sourcePortId: 'exec', targetNodeId: setBase.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ec1', sourceNodeId: onC1.id, sourcePortId: 'exec', targetNodeId: incC1.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ec2', sourceNodeId: onC2.id, sourcePortId: 'exec', targetNodeId: incC2.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'eout', sourceNodeId: incC2.id, sourcePortId: 'next', targetNodeId: setTxt.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'econ', sourceNodeId: onConst.id, sourcePortId: 'exec', targetNodeId: incConst.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'eblk', sourceNodeId: onBlk.id, sourcePortId: 'exec', targetNodeId: incBlk.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'dtpl', sourceNodeId: tpl.id, sourcePortId: 'text', targetNodeId: setTxt.id, targetPortId: 'value' }),
      ],
    });
    const { project, page } = makeBasePageProject([outText, btnGo], [graph]);

    // c1: 3 -> 11 (1x), c2: 5 -> 21 (1x), constComp: 100 -> 100 (0x), blk: blocked (0x)
    const expected = 'c2=21|n1=1|n2=1|nc=0|nb=0';

    // 1. Headless
    const rt = createPrototypeRuntime(project);
    const snap = rt.dispatchNodeEvent(btnGo.id, 'click');
    expect(snap.nodeOverrides[outText.id]?.text).toBe(expected);
    expect(snap.variables['v-cnt-c1']).toBe(1);
    expect(snap.variables['v-cnt-c2']).toBe(1);
    expect(snap.variables['v-cnt-const']).toBe(0);
    expect(snap.variables['v-cnt-blk']).toBe(0);

    // 2. Live Preview
    const script = buildLivePreviewLogicScript(project, page)!;
    const preview = createPreviewDomHarness(script, [outText.id, btnGo.id]);
    preview.click(btnGo.id);
    expect(preview.elements.get(outText.id)?.textContent).toBe(expected);

    // 3. React TSX
    const react = createReactTsxHarness(project, page.id);
    react.click(btnGo.id);
    expect(react.getText(outText.id)).toBe(expected);
  });

  it('Test 11: isolates component-scoped computed variable chains across multiple instances and prevents cross-scope validator false positives', () => {
    const btnChild: DesignNode = { ...createRectNode(1), id: 'comp-btn', name: 'Bump', semanticTag: 'button', x: 0, y: 0, width: 80, height: 32 };
    const lblChild: DesignNode = { ...createTextNode(2), id: 'comp-lbl', name: 'Label', text: 'init', x: 0, y: 40, width: 80, height: 24 };

    const comp: ComponentDefinition = {
      id: 'comp-counter',
      name: 'CounterCard',
      nodeLogicEnabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      document: {
        id: 'comp-counter-doc',
        name: 'CounterCard Doc',
        width: 120,
        height: 80,
        background: 'transparent',
        nodes: [btnChild, lblChild],
      },
    };

    const instA: ComponentInstanceNode = {
      id: 'inst-a',
      name: 'Counter A',
      type: 'component-instance',
      componentId: comp.id,
      overrides: {},
      x: 20,
      y: 20,
      width: 120,
      height: 80,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const instB: ComponentInstanceNode = {
      ...instA,
      id: 'inst-b',
      name: 'Counter B',
      x: 180,
      y: 20,
    };

    const cBase = createLogicVariable({ id: 'cv-base', name: 'count', valueType: 'number', initialValue: 1 });
    const c1 = createLogicVariable({ id: 'cv-1', name: 'step1', valueType: 'number', initialValue: 0, computed: true, computedExpression: 'count + 1' });
    const c2 = createLogicVariable({ id: 'cv-2', name: 'step2', valueType: 'number', initialValue: 0, computed: true, computedExpression: 'step1 * 2' });
    const c3 = createLogicVariable({ id: 'cv-3', name: 'step3', valueType: 'number', initialValue: 0, computed: true, computedExpression: 'step2 + 1' });

    const onLoad = createLogicNode({ id: 'cev-load', type: 'event.on-page-load', data: {} });
    const onClick = createLogicNode({ id: 'cev-click', type: 'event.on-click', data: { targetNodeId: btnChild.id, mode: 'click' } });
    const inc = createLogicNode({ id: 'cst-inc', type: 'state.increment', data: { variableId: cBase.id, step: 1 } });
    const tpl = createLogicNode({ id: 'ctpl', type: 'logic.template', data: { template: 'v={{step3}}' } });
    const setLbl = createLogicNode({ id: 'cact-lbl', type: 'action.set-layer', data: { targetMode: 'override', targetNodeId: lblChild.id, property: 'text' } });

    const compGraph = createLogicGraph({
      id: 'g-comp-counter',
      name: 'Counter Logic',
      scope: 'component',
      targetId: comp.id,
      // Reverse declaration order inside component master
      variables: [c3, c2, c1, cBase],
      nodes: [onLoad, onClick, inc, tpl, setLbl],
      connections: [
        createLogicConnection({ id: 'ce0', sourceNodeId: onLoad.id, sourcePortId: 'exec', targetNodeId: setLbl.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ce1', sourceNodeId: onClick.id, sourcePortId: 'exec', targetNodeId: inc.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ce2', sourceNodeId: inc.id, sourcePortId: 'next', targetNodeId: setLbl.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'cd1', sourceNodeId: tpl.id, sourcePortId: 'text', targetNodeId: setLbl.id, targetPortId: 'value' }),
      ],
    });

    // Second page with same variable names in opposite direction to ensure validator does NOT produce cross-scope false-positive cycles!
    const page2: FolioPage = {
      id: 'page-other',
      name: 'Other Page',
      route: '/other',
      document: { id: 'doc-other', name: 'Other', width: 800, height: 600, background: '#fff', nodes: [] },
    };
    const otherPageGraph = createLogicGraph({
      id: 'g-other-page',
      name: 'Other Page Graph',
      scope: 'page',
      targetId: page2.id,
      variables: [
        createLogicVariable({ id: 'op-step1', name: 'step1', valueType: 'number', initialValue: 5 }),
        createLogicVariable({ id: 'op-count', name: 'count', valueType: 'number', initialValue: 0, computed: true, computedExpression: 'step1 + 10' }),
      ],
      nodes: [],
      connections: [],
    });

    const { project, page } = makeBasePageProject([instA, instB], [compGraph, otherPageGraph], [comp], [page2]);

    // Validator: ZERO false-positive cycles between component graph and otherPageGraph
    expect(validateLogicGraphSemantics(compGraph, project).ok).toBe(true);
    expect(validateLogicGraphSemantics(otherPageGraph, project).ok).toBe(true);

    // Master component simulator mode check
    const compRt = createPrototypeRuntime(project, { componentId: comp.id });
    const compInit = compRt.mount();
    expect(compInit.variables['cv-3']).toBe(5); // (1+1)*2+1 = 5
    const compAfter = compRt.dispatchNodeEvent(btnChild.id, 'click');
    expect(compAfter.variables['cv-3']).toBe(7); // (2+1)*2+1 = 7

    const aBtn = 'inst-a__comp-btn';
    const aLbl = 'inst-a__comp-lbl';
    const bBtn = 'inst-b__comp-btn';
    const bLbl = 'inst-b__comp-lbl';

    // 1. Headless Page Runtime (2 isolated instances)
    const rt = createPrototypeRuntime(project);
    const s0 = rt.mount();
    expect(s0.nodeOverrides[aLbl]?.text).toBe('v=5');
    expect(s0.nodeOverrides[bLbl]?.text).toBe('v=5');
    const s1 = rt.dispatchNodeEvent(aBtn, 'click');
    expect(s1.nodeOverrides[aLbl]?.text).toBe('v=7');
    expect(s1.nodeOverrides[bLbl]?.text).toBe('v=5'); // strictly isolated!

    // 2. Live Preview DOM Harness
    const script = buildLivePreviewLogicScript(project, page)!;
    const preview = createPreviewDomHarness(script, [instA.id, instB.id, aBtn, aLbl, bBtn, bLbl]);
    expect(preview.elements.get(aLbl)?.textContent).toBe('v=5');
    expect(preview.elements.get(bLbl)?.textContent).toBe('v=5');
    preview.click(aBtn);
    expect(preview.elements.get(aLbl)?.textContent).toBe('v=7');
    expect(preview.elements.get(bLbl)?.textContent).toBe('v=5');

    // 3. Exported React TSX Harness
    const react = createReactTsxHarness(project, page.id);
    expect(react.getText(aLbl)).toBe('v=5');
    expect(react.getText(bLbl)).toBe('v=5');
    react.click(aBtn);
    expect(react.getText(aLbl)).toBe('v=7');
    expect(react.getText(bLbl)).toBe('v=5');
  });

  it('Test 12: produces deterministic results and scales cleanly to large dependency chains (250 vars, non-recursive)', () => {
    const vars: Array<{ id: string; name: string; computed: boolean; computedExpression?: string }> = [{ id: 'v0', name: 'v0', computed: false }];
    for (let i = 250; i >= 1; i -= 1) {
      vars.push({
        id: `v${i}`,
        name: `v${i}`,
        computed: true,
        computedExpression: `v${i - 1} + 1`,
      });
    }

    const plan1 = planComputedVariables(vars);
    const plan2 = planComputedVariables(vars);

    expect(plan1.cycleGroups).toEqual([]);
    expect(plan1.blockedIds).toEqual([]);
    expect(plan1.evaluationOrder).toHaveLength(250);
    expect(plan1.evaluationOrder[0]).toBe('v1');
    expect(plan1.evaluationOrder[249]).toBe('v250');
    expect(plan1).toEqual(plan2);
  });
  it('Invalid Dependency Fix: excludes standalone invalid expressions, blocks direct & chained dependents, preserves initial/persisted values without persisting or notifying, keeps independent variables running, and keeps cycle diagnostics separate across all 3 runtimes', () => {
    const outText: DesignNode = { ...createTextNode(1), id: 'txt-inv', name: 'Invalid Out', text: '' };
    const btnBump: DesignNode = { ...createRectNode(2), id: 'btn-inv-bump', name: 'Bump', semanticTag: 'button' };

    const baseVar = createLogicVariable({ id: 'v-base', name: 'base', valueType: 'number', initialValue: 5 });
    // 1. Standalone invalid expression without dependencies
    const standaloneInvalid = createLogicVariable({
      id: 'v-inv-solo',
      name: 'invSolo',
      valueType: 'number',
      initialValue: 41,
      persist: 'local',
      computed: true,
      computedExpression: '1 + * 2',
    });
    // 2. Invalid expression with direct dependent & 3-level dependent chain
    const invalidRoot = createLogicVariable({
      id: 'v-inv-root',
      name: 'invRoot',
      valueType: 'number',
      initialValue: 10,
      persist: 'local',
      computed: true,
      computedExpression: 'base + (',
    });
    const dep1 = createLogicVariable({
      id: 'v-inv-dep1',
      name: 'invDep1',
      valueType: 'number',
      initialValue: 101,
      persist: 'local',
      computed: true,
      computedExpression: 'invRoot + 5',
    });
    const dep2 = createLogicVariable({
      id: 'v-inv-dep2',
      name: 'invDep2',
      valueType: 'number',
      initialValue: 202,
      persist: 'local',
      computed: true,
      computedExpression: 'invDep1 * 2',
    });
    const dep3 = createLogicVariable({
      id: 'v-inv-dep3',
      name: 'invDep3',
      valueType: 'number',
      initialValue: 303,
      persist: 'local',
      computed: true,
      computedExpression: 'invDep2 + base',
    });
    // 3. Independent valid computed variable
    const indepValid = createLogicVariable({
      id: 'v-indep-ok',
      name: 'indepOk',
      valueType: 'number',
      initialValue: 0,
      computed: true,
      computedExpression: 'base * 3',
    });
    // 4. Separate cycle in the same graph to verify diagnostics never mix
    const cycA = createLogicVariable({
      id: 'v-cyc-a',
      name: 'cycA',
      valueType: 'number',
      initialValue: 7,
      computed: true,
      computedExpression: 'cycB + 1',
    });
    const cycB = createLogicVariable({
      id: 'v-cyc-b',
      name: 'cycB',
      valueType: 'number',
      initialValue: 8,
      computed: true,
      computedExpression: 'cycA + 1',
    });
    const cycDown = createLogicVariable({
      id: 'v-cyc-down',
      name: 'cycDown',
      valueType: 'number',
      initialValue: 9,
      computed: true,
      computedExpression: 'cycA + 10',
    });

    // Notification counters for invalid, invalid-dependent, and independent variables
    const cntSolo = createLogicVariable({ id: 'v-cnt-solo', name: 'cntSolo', valueType: 'number', initialValue: 0 });
    const cntDep1 = createLogicVariable({ id: 'v-cnt-dep1', name: 'cntDep1', valueType: 'number', initialValue: 0 });
    const cntDep3 = createLogicVariable({ id: 'v-cnt-dep3', name: 'cntDep3', valueType: 'number', initialValue: 0 });
    const cntIndep = createLogicVariable({ id: 'v-cnt-indep', name: 'cntIndep', valueType: 'number', initialValue: 0 });

    const onLoad = createLogicNode({ id: 'ev-load', type: 'event.on-page-load', data: {} });
    const onClick = createLogicNode({ id: 'ev-click', type: 'event.on-click', data: { targetNodeId: btnBump.id, mode: 'click' } });
    const incBase = createLogicNode({ id: 'st-inc', type: 'state.increment', data: { variableId: baseVar.id, step: 5 } });

    const onSolo = createLogicNode({ id: 'ev-solo', type: 'event.on-state-change', data: { variableId: standaloneInvalid.id } });
    const incSolo = createLogicNode({ id: 'inc-solo', type: 'state.increment', data: { variableId: cntSolo.id, step: 1 } });

    const onDep1 = createLogicNode({ id: 'ev-dep1', type: 'event.on-state-change', data: { variableId: dep1.id } });
    const incDep1 = createLogicNode({ id: 'inc-dep1', type: 'state.increment', data: { variableId: cntDep1.id, step: 1 } });

    const onDep3 = createLogicNode({ id: 'ev-dep3', type: 'event.on-state-change', data: { variableId: dep3.id } });
    const incDep3 = createLogicNode({ id: 'inc-dep3', type: 'state.increment', data: { variableId: cntDep3.id, step: 1 } });

    const onIndep = createLogicNode({ id: 'ev-indep', type: 'event.on-state-change', data: { variableId: indepValid.id } });
    const incIndep = createLogicNode({ id: 'inc-indep', type: 'state.increment', data: { variableId: cntIndep.id, step: 1 } });

    const tpl = createLogicNode({
      id: 'tpl-inv',
      type: 'logic.template',
      data: {
        template: 'solo={{invSolo}}|root={{invRoot}}|d={{invDep1}},{{invDep2}},{{invDep3}}|ok={{indepOk}}|cnt={{cntSolo}},{{cntDep1}},{{cntDep3}},{{cntIndep}}',
      },
    });
    const setTxt = createLogicNode({
      id: 'act-inv-txt',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: outText.id, property: 'text' },
    });

    const base = createInitialProject('Invalid Dependency Test');
    const pageId = getActivePage(base).id;
    const graph = createLogicGraph({
      id: 'g-invalid-deps',
      name: 'Invalid Dependencies Graph',
      scope: 'page',
      targetId: pageId,
      variables: [
        dep3, dep2, dep1, invalidRoot, standaloneInvalid,
        indepValid, cycDown, cycA, cycB, baseVar,
        cntSolo, cntDep1, cntDep3, cntIndep,
      ],
      nodes: [
        onLoad, onClick, incBase,
        onSolo, incSolo, onDep1, incDep1, onDep3, incDep3, onIndep, incIndep,
        tpl, setTxt,
      ],
      connections: [
        createLogicConnection({ id: 'ie0', sourceNodeId: onLoad.id, sourcePortId: 'exec', targetNodeId: setTxt.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ie1', sourceNodeId: onClick.id, sourcePortId: 'exec', targetNodeId: incBase.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ie2', sourceNodeId: onSolo.id, sourcePortId: 'exec', targetNodeId: incSolo.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ie3', sourceNodeId: onDep1.id, sourcePortId: 'exec', targetNodeId: incDep1.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ie4', sourceNodeId: onDep3.id, sourcePortId: 'exec', targetNodeId: incDep3.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ie5', sourceNodeId: onIndep.id, sourcePortId: 'exec', targetNodeId: incIndep.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ie6', sourceNodeId: incIndep.id, sourcePortId: 'next', targetNodeId: setTxt.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'id1', sourceNodeId: tpl.id, sourcePortId: 'text', targetNodeId: setTxt.id, targetPortId: 'value' }),
      ],
    });
    const { project, page } = makeBasePageProject([outText, btnBump], [graph]);

    // 1. Planner invariants: invalidIds & blockedByInvalidIds excluded from evaluationOrder
    const plan = planComputedVariables(graph.variables ?? []);
    expect(plan.invalidIds).toEqual(['v-inv-root', 'v-inv-solo']);
    expect(plan.blockedByInvalidIds).toEqual(['v-inv-dep3', 'v-inv-dep2', 'v-inv-dep1']);
    expect(plan.evaluationOrder).toEqual(['v-indep-ok']);
    expect(plan.cycleIds).toEqual(['v-cyc-a', 'v-cyc-b']);
    expect(plan.blockedIds).toEqual(['v-cyc-down']);

    // 2. Validator diagnostics: distinct codes, zero mixing between cycle & invalid dependency
    const report = validateLogicGraphSemantics(graph, project);
    const invalidExprDiags = report.diagnostics.filter((d) => d.code === 'INVALID_COMPUTED_EXPRESSION');
    const invalidBlockedDiags = report.diagnostics.filter((d) => d.code === 'COMPUTED_VARIABLE_BLOCKED_BY_INVALID_DEPENDENCY');
    const cycleDiags = report.diagnostics.filter((d) => d.code === 'COMPUTED_VARIABLE_CYCLE');
    const cycleBlockedDiags = report.diagnostics.filter((d) => d.code === 'COMPUTED_VARIABLE_BLOCKED_BY_CYCLE');
    expect(invalidExprDiags).toHaveLength(2);
    expect(invalidBlockedDiags).toHaveLength(3);
    expect(invalidBlockedDiags.every((d) => d.message.includes('invRoot'))).toBe(true);
    expect(cycleDiags).toHaveLength(1);
    expect(cycleBlockedDiags).toHaveLength(1);
    expect(cycleBlockedDiags[0].message).toContain('cycDown');

    // Pre-seed persisted value for dep2 to verify persisted values are preserved deterministically without being overwritten
    const preLocal = { 'folio:var:v-inv-dep2': '777' };
    const expectedInit = 'solo=41|root=10|d=101,777,303|ok=15|cnt=0,0,0,0';
    const expectedAfterClick = 'solo=41|root=10|d=101,777,303|ok=30|cnt=0,0,0,1';

    // 3. Headless Runtime
    const localMem = makeMemoryBucket(preLocal);
    const rt = createPrototypeRuntime(project, { storage: { local: localMem.bucket } });
    const s0 = rt.mount();
    expect(s0.nodeOverrides[outText.id]?.text).toBe(expectedInit);
    expect(s0.warnings.some((w) => w.includes('COMPUTED_VARIABLE_BLOCKED_BY_INVALID_DEPENDENCY'))).toBe(true);
    expect(localMem.map.has('folio:var:v-inv-solo')).toBe(false);
    expect(localMem.map.has('folio:var:v-inv-root')).toBe(false);
    expect(localMem.map.has('folio:var:v-inv-dep1')).toBe(false);
    expect(localMem.map.get('folio:var:v-inv-dep2')).toBe('777');
    expect(localMem.map.has('folio:var:v-inv-dep3')).toBe(false);
    const s1 = rt.dispatchNodeEvent(btnBump.id, 'click');
    expect(s1.nodeOverrides[outText.id]?.text).toBe(expectedAfterClick);
    expect(localMem.map.has('folio:var:v-inv-dep1')).toBe(false);
    expect(localMem.map.has('folio:var:v-inv-dep3')).toBe(false);

    // 4. Live Preview DOM Harness
    const script = buildLivePreviewLogicScript(project, page)!;
    const preview = createPreviewDomHarness(script, [outText.id, btnBump.id], {
      initialLocalStorage: preLocal,
    });
    expect(preview.elements.get(outText.id)?.textContent).toBe(expectedInit);
    expect(preview.localStorageStore.has('folio:var:v-inv-solo')).toBe(false);
    expect(preview.localStorageStore.has('folio:var:v-inv-dep1')).toBe(false);
    expect(preview.localStorageStore.get('folio:var:v-inv-dep2')).toBe('777');
    preview.click(btnBump.id);
    expect(preview.elements.get(outText.id)?.textContent).toBe(expectedAfterClick);
    expect(preview.localStorageStore.has('folio:var:v-inv-dep1')).toBe(false);
    expect(preview.localStorageStore.has('folio:var:v-inv-dep3')).toBe(false);

    // 5. Exported React TSX Harness (strict TS + real execution)
    const react = createReactTsxHarness(project, page.id, {
      initialLocalStorage: preLocal,
    });
    expect(react.getText(outText.id)).toBe(expectedInit);
    expect(react.localStorageStore.has('folio:var:v-inv-solo')).toBe(false);
    expect(react.localStorageStore.has('folio:var:v-inv-dep1')).toBe(false);
    expect(react.localStorageStore.get('folio:var:v-inv-dep2')).toBe('777');
    react.click(btnBump.id);
    expect(react.getText(outText.id)).toBe(expectedAfterClick);
    expect(react.localStorageStore.has('folio:var:v-inv-dep1')).toBe(false);
    expect(react.localStorageStore.has('folio:var:v-inv-dep3')).toBe(false);
  });

});
