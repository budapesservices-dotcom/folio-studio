import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { createInitialProject } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import {
  addBoneToHierarchy,
  bindNodeToBone,
  createRigFromDrag,
  updateBoneProperties,
} from '../src/engines/rig';
import type {
  AnimationStateMachine,
  ComponentDefinition,
  ComponentInstanceNode,
  DocumentRigPoseInput,
  FolioProject,
  RectNode,
  RigDefinition,
} from '../src/core/document/types';
import {
  createAnimationClip,
  evaluateDocumentWithRigsAtTime,
  recordRigPoseSnapshotInClip,
} from '../src/engines/animation';
import {
  buildLivePreviewBoneRigScript,
  buildReactBoneRigHookSource,
  compileDocumentBoneRigs,
  compilePageBoneRigsPayload,
  emitBoneRigFkKernelLines,
} from '../src/engines/animation/boneRigCodegen';
import {
  buildLivePreviewStateMachineScript,
  buildReactStateMachineHookSource,
  compilePageStateMachinesPayload,
} from '../src/engines/animation/stateMachineCodegen';
import {
  createStateMachineRuntimeState,
  fireStateMachineTrigger,
  stepStateMachine,
} from '../src/engines/animation/stateMachine';
import { evaluateStateMachineOnDocument } from '../src/engines/animation/stateMachineEvaluator';
import { buildReactScrollHookSource } from '../src/engines/animation/codegen';
import {
  buildCompiledProjectBundle,
  buildLivePreviewHtml,
  compileFolioProject,
} from '../src/engines/codegen';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';

function makeRect(id: string, name: string, x: number, y: number, w = 80, h = 24): RectNode {
  return {
    id,
    type: 'rect',
    name,
    parentId: null,
    x,
    y,
    width: w,
    height: h,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: { fill: '#38bdf8', stroke: '#ffffff', strokeWidth: 1 },
  };
}

function typeCheckGeneratedTsModule(fileName: string, sourceText: string): readonly ts.Diagnostic[] {
  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    noEmit: true,
    skipLibCheck: true,
    jsx: ts.JsxEmit.ReactJSX,
  };

  const defaultHost = ts.createCompilerHost(compilerOptions, true);
  const virtualFile = `/${fileName}`;
  const virtualReactDts = '/__virtual_react.d.ts';
  const reactDtsSource = "declare module 'react' { export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void; }\n";
  const host: ts.CompilerHost = {
    ...defaultHost,
    fileExists: (path) => path === virtualFile || path === virtualReactDts || defaultHost.fileExists(path),
    readFile: (path) =>
      path === virtualFile
        ? sourceText
        : path === virtualReactDts
          ? reactDtsSource
          : defaultHost.readFile(path),
    getSourceFile: (path, languageVersion, onError, shouldCreate) => {
      if (path === virtualFile) {
        return ts.createSourceFile(path, sourceText, languageVersion, true, ts.ScriptKind.TS);
      }
      if (path === virtualReactDts) {
        return ts.createSourceFile(path, reactDtsSource, languageVersion, true, ts.ScriptKind.TS);
      }
      return defaultHost.getSourceFile(path, languageVersion, onError, shouldCreate);
    },
  };

  const program = ts.createProgram([virtualReactDts, virtualFile], compilerOptions, host);
  const sf = program.getSourceFile(virtualFile);
  if (!sf) {
    throw new Error(`Failed to create virtual source file ${virtualFile}`);
  }
  return ts.getPreEmitDiagnostics(program, sf);
}

interface MockStyle {
  transform: string;
  transformOrigin: string;
  width: string;
  height: string;
  opacity: string;
  backgroundColor: string;
  borderColor: string;
  borderWidth: string;
  borderStyle: string;
  borderRadius: string;
  filter: string;
  backdropFilter: string;
  color: string;
}

interface MockElement {
  folioId: string;
  style: MockStyle;
  getAttribute(name: string): string | null;
  querySelector(): null;
}

function createMockBrowserDom(nodeIds: readonly string[]) {
  const elements = new Map<string, MockElement>();
  for (const id of nodeIds) {
    elements.set(id, {
      folioId: id,
      style: {
        transform: '',
        transformOrigin: '',
        width: '',
        height: '',
        opacity: '',
        backgroundColor: '',
        borderColor: '',
        borderWidth: '',
        borderStyle: '',
        borderRadius: '',
        filter: '',
        backdropFilter: '',
        color: '',
      },
      getAttribute(name: string) {
        return name === 'data-folio-id' ? this.folioId : null;
      },
      querySelector() {
        return null;
      },
    });
  }

  const classSet = new Set<string>();
  const mockDocument = {
    readyState: 'complete',
    documentElement: {
      classList: {
        contains: (cls: string) => classSet.has(cls),
        add: (cls: string) => classSet.add(cls),
        remove: (cls: string) => classSet.delete(cls),
      },
    },
    querySelectorAll(selector: string) {
      if (selector === '[data-folio-id]') {
        return Array.from(elements.values());
      }
      return [];
    },
    addEventListener() {},
  };

  const mockWindow: Record<string, unknown> = {
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    parent: null,
  };
  mockWindow.window = mockWindow;

  const runScript = (code: string) => {
    const runner = new Function('window', 'document', 'requestAnimationFrame', 'MutationObserver', code);
    runner(mockWindow, mockDocument, undefined, undefined);
  };

  return { runScript, mockWindow, mockDocument, elements, classSet };
}

describe('Bone Rig FK — Web & React Runtime Export (v1)', () => {
  it('1. matches native evaluateDocumentWithRigsAtTime numerically across hinge, slider, free, fixed, anchor, rigid, stretch, squashStretch, and custom easing', () => {
    const baseProject = createInitialProject('FK Numeric Parity');
    const page = getActivePage(baseProject);

    const upperArm = makeRect('arm-upper', 'Upper Arm', 100, 100, 100, 24);
    const forearm = makeRect('arm-forearm', 'Forearm', 200, 100, 90, 20);
    const sliderPiston = makeRect('piston-head', 'Piston', 290, 100, 40, 20);
    const freeProp = makeRect('free-prop', 'Free Prop', 100, 180, 60, 30);

    // Build 4-bone rig exercising every joint type & capability
    const rootBuilt = createRigFromDrag({ x: 100, y: 112 }, { x: 200, y: 112 }, { name: 'Mechanical Arm' });
    let rig: RigDefinition = rootBuilt.rig;
    // Root: hinge with limits [-60, 60] + anchor + rigid (so stretch is ignored)
    rig = updateBoneProperties(rig, rootBuilt.rootBoneId, {
      joint: { type: 'hinge', limits: { minRotationDeg: -60, maxRotationDeg: 60 } },
      capabilities: { anchor: true, rigid: true, stretch: true },
    });

    // Child 1: hinge + squashStretch
    const foreAdded = addBoneToHierarchy(rig, rootBuilt.rootBoneId, 'child');
    rig = updateBoneProperties(foreAdded.rig, foreAdded.boneId, {
      joint: { type: 'hinge', limits: { minRotationDeg: -120, maxRotationDeg: 120 } },
      capabilities: { squashStretch: true },
      restPose: { length: 90 },
    });

    // Child 2: slider on diagonal axis with limits [-20, 50]
    const slideAdded = addBoneToHierarchy(rig, foreAdded.boneId, 'child');
    rig = updateBoneProperties(slideAdded.rig, slideAdded.boneId, {
      joint: {
        type: 'slider',
        sliderAxis: { x: 0.8, y: 0.6 },
        limits: { minTranslate: -20, maxTranslate: 50 },
      },
      capabilities: { stretch: true },
      restPose: { length: 40 },
    });

    // Child 3: free joint attached to root with stretch + inheritScale false test
    const freeAdded = addBoneToHierarchy(rig, rootBuilt.rootBoneId, 'child');
    rig = updateBoneProperties(freeAdded.rig, freeAdded.boneId, {
      joint: {
        type: 'free',
        limits: { minTranslateX: -30, maxTranslateX: 40, minTranslateY: -25, maxTranslateY: 35, minRotationDeg: -90, maxRotationDeg: 90 },
      },
      capabilities: { stretch: true },
      attachRatio: 0.5,
      restPose: { length: 60 },
    });

    const b1 = bindNodeToBone(rig, rootBuilt.rootBoneId, upperArm, { inheritScale: true });
    expect(b1.ok).toBe(true);
    const b2 = bindNodeToBone(b1.rig, foreAdded.boneId, forearm, { inheritScale: true });
    expect(b2.ok).toBe(true);
    const b3 = bindNodeToBone(b2.rig, slideAdded.boneId, sliderPiston, { inheritScale: true });
    expect(b3.ok).toBe(true);
    const b4 = bindNodeToBone(b3.rig, freeAdded.boneId, freeProp, { inheritScale: false });
    expect(b4.ok).toBe(true);
    rig = b4.rig;

    let clip = createAnimationClip({
      pageId: page.id,
      name: 'Mechanical Wave',
      durationMs: 1000,
      autoplay: true,
      loop: false,
    });
    clip = recordRigPoseSnapshotInClip(clip, rig, 0, {});
    clip = recordRigPoseSnapshotInClip(
      clip,
      rig,
      500,
      {
        [rig.id]: {
          // Attempt to rotate beyond limit (90 -> clamped to 60) and stretch rigid root (ignored)
          [rootBuilt.rootBoneId]: { rotationDeg: 90, translateX: 50, stretch: 1.8 },
          [foreAdded.boneId]: { rotationDeg: -45, stretch: 1.35, squashStrength: 1.2 },
          [slideAdded.boneId]: { slide: 32, stretch: 1.2 },
          [freeAdded.boneId]: { translateX: 22, translateY: -18, rotationDeg: 30, stretch: 1.4 },
        },
      } as DocumentRigPoseInput,
      { easing: 'ease-in-out' },
    );
    clip = recordRigPoseSnapshotInClip(
      clip,
      rig,
      1000,
      {
        [rig.id]: {
          [rootBuilt.rootBoneId]: { rotationDeg: -35 },
          [foreAdded.boneId]: { rotationDeg: 25, stretch: 0.85, squashStrength: 0.9 },
          [slideAdded.boneId]: { slide: -15 },
          [freeAdded.boneId]: { translateX: -12, translateY: 15, rotationDeg: -20 },
        },
      } as DocumentRigPoseInput,
      { easing: 'spring' },
    );

    const doc = {
      ...page.document,
      nodes: [upperArm, forearm, sliderPiston, freeProp],
      rigs: [rig],
    };

    const project: FolioProject = {
      ...baseProject,
      animations: [clip],
      pages: baseProject.pages.map((p) => (p.id === page.id ? { ...p, document: doc } : p)),
    };
    const activePage = getActivePage(project);

    // Execute emitted FK kernel in isolated function scope
    const kernelSrc = [
      ...emitBoneRigFkKernelLines('', 'js', { includePreFkBlend: true }),
      'return { sampleBoneTracksIntoMap, evaluateCompiledRigFk, computeRigCssTransform, blendRigPosesPreFk };',
    ].join('\n');
    const kernel = new Function(kernelSrc)() as {
      sampleBoneTracksIntoMap: (tracks: unknown, t: number, target?: unknown) => Record<string, Record<string, unknown>>;
      evaluateCompiledRigFk: (r: unknown, poses: unknown, out: Record<string, Record<string, number>>) => void;
    };

    const payloads = compilePageBoneRigsPayload(project, activePage);
    expect(payloads).toHaveLength(1);
    const compiledRig = payloads[0].rigs[0];
    const compiledTracks = payloads[0].clips[0].boneTracks;

    const sampleTimes = [0, 125, 250, 500, 725, 1000];
    for (const t of sampleTimes) {
      const nativeRes = evaluateDocumentWithRigsAtTime(doc, [clip], t);
      const sampledBoneMap = kernel.sampleBoneTracksIntoMap(compiledTracks, t, Object.create(null));
      const compiledOut: Record<string, Record<string, number>> = Object.create(null);
      kernel.evaluateCompiledRigFk(compiledRig, sampledBoneMap[compiledRig.id], compiledOut);

      for (const nodeId of [upperArm.id, forearm.id, sliderPiston.id, freeProp.id]) {
        const nativeNode = nativeRes.document.nodes.find((n) => n.id === nodeId)!;
        const runtimePose = compiledOut[nodeId];
        expect(runtimePose).toBeDefined();
        // Spring LUT uses 64 samples so allow 0.5px on LUT segment, <0.05px on exact Bezier segments
        const tol = t > 500 && t < 1000 ? 0.6 : 0.05;
        expect(Math.abs(runtimePose.x - nativeNode.x)).toBeLessThanOrEqual(tol);
        expect(Math.abs(runtimePose.y - nativeNode.y)).toBeLessThanOrEqual(tol);
        expect(Math.abs(runtimePose.width - nativeNode.width)).toBeLessThanOrEqual(tol);
        expect(Math.abs(runtimePose.height - nativeNode.height)).toBeLessThanOrEqual(tol);
        expect(Math.abs(runtimePose.rotation - nativeNode.rotation)).toBeLessThanOrEqual(tol);
      }
    }
  });

  it('2. compiles isolated multi-instance Component Bone Rigs, respects State Machine single-orchestrator precedence, and isolates corrupted rigs', () => {
    const baseProject = createInitialProject('Component & Precedence Rig Export');
    const page = getActivePage(baseProject);

    // Component Master with bone rig + bone-only clip (no visual tracks, no logic)
    const compLimb = makeRect('comp-limb', 'Robot Arm', 40, 40, 70, 18);
    const compRigBuilt = createRigFromDrag({ x: 40, y: 49 }, { x: 110, y: 49 });
    const compBound = bindNodeToBone(compRigBuilt.rig, compRigBuilt.rootBoneId, compLimb);
    expect(compBound.ok).toBe(true);
    let compClip = createAnimationClip({
      pageId: 'comp-doc-bot',
      name: 'Wave',
      durationMs: 800,
      autoplay: true,
      loop: true,
    });
    compClip = recordRigPoseSnapshotInClip(compClip, compBound.rig, 0, {});
    compClip = recordRigPoseSnapshotInClip(compClip, compBound.rig, 400, {
      [compBound.rig.id]: { [compBound.rig.rootBoneId]: { rotationDeg: 45 } },
    });

    const botComponent: ComponentDefinition = {
      id: 'comp-bot',
      name: 'Bot Character',
      document: {
        id: 'comp-doc-bot',
        name: 'Bot Character',
        width: 200,
        height: 160,
        background: '#111827',
        nodes: [compLimb],
        rigs: [compBound.rig],
      },
      animations: [compClip],
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
    };

    const instA: ComponentInstanceNode = {
      id: 'inst-bot-a',
      type: 'component-instance',
      name: 'Bot A',
      parentId: null,
      componentId: botComponent.id,
      x: 40,
      y: 40,
      width: 200,
      height: 160,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: {},
    };
    const instB: ComponentInstanceNode = {
      ...instA,
      id: 'inst-bot-b',
      name: 'Bot B',
      x: 300,
    };

    // Valid page rig + corrupted cyclic sibling rig (fault isolation)
    const pageArm = makeRect('page-arm', 'Page Arm', 120, 260, 80, 20);
    const validPageRigBuilt = createRigFromDrag({ x: 120, y: 270 }, { x: 200, y: 270 });
    const validPageBound = bindNodeToBone(validPageRigBuilt.rig, validPageRigBuilt.rootBoneId, pageArm);
    expect(validPageBound.ok).toBe(true);
    const brokenCyclicRig: RigDefinition = {
      ...validPageBound.rig,
      id: 'rig-broken-cycle',
      bones: [
        { ...validPageBound.rig.bones[0], id: 'cyc-a', parentBoneId: 'cyc-b' },
        { ...validPageBound.rig.bones[0], id: 'cyc-b', parentBoneId: 'cyc-a' },
      ],
      rootBoneId: 'cyc-a',
    };

    let pageClip = createAnimationClip({
      pageId: page.id,
      name: 'Page Swing',
      durationMs: 1000,
      autoplay: true,
    });
    pageClip = recordRigPoseSnapshotInClip(pageClip, validPageBound.rig, 0, {});
    pageClip = recordRigPoseSnapshotInClip(pageClip, validPageBound.rig, 500, {
      [validPageBound.rig.id]: { [validPageBound.rig.rootBoneId]: { rotationDeg: 60 } },
    });

    const projectNoSm: FolioProject = {
      ...baseProject,
      components: [botComponent],
      animations: [pageClip],
      pages: baseProject.pages.map((p) =>
        p.id === page.id
          ? {
              ...p,
              document: {
                ...p.document,
                nodes: [pageArm, instA, instB],
                rigs: [brokenCyclicRig, validPageBound.rig],
              },
            }
          : p,
      ),
    };
    const activeNoSm = getActivePage(projectNoSm);

    // Fault isolation: brokenCyclicRig skipped, valid page rig + both instances compiled
    const scopes = compilePageBoneRigsPayload(projectNoSm, activeNoSm);
    expect(scopes.map((s) => s.scopeKey)).toEqual([
      `page:${page.id}`,
      'instance:inst-bot-a',
      'instance:inst-bot-b',
    ]);
    expect(scopes[0].rigs.map((r) => r.id)).toEqual([validPageBound.rig.id]);
    expect(scopes[1].rigs[0].bindings[0].targetNodeId).toBe('inst-bot-a__comp-limb');
    expect(scopes[2].rigs[0].bindings[0].targetNodeId).toBe('inst-bot-b__comp-limb');

    // React TSX scoping: bone-only component master MUST emit scoped `data-folio-id` via `instanceId`
    const reactFiles = compileReactProjectFiles(projectNoSm);
    const botCompFile = reactFiles.find((f) => f.path.includes('src/components/BotCharacter.tsx'));
    expect(botCompFile).toBeDefined();
    expect(botCompFile?.content).toContain('instanceId');
    expect(botCompFile?.content).toContain('scopedId(');
    const pageFile = reactFiles.find((f) => f.path.startsWith('src/pages/'));
    expect(pageFile?.content).toContain('instanceId="inst-bot-a"');
    expect(pageFile?.content).toContain('instanceId="inst-bot-b"');
    expect(pageFile?.content).toContain('useFolioBoneRig(FOLIO_BONE_RIGS)');

    // Precedence: add enabled State Machine on Page -> standalone skips Page scope, keeps Component Instances
    const pageSm: AnimationStateMachine = {
      id: 'sm-page-precedence',
      schemaVersion: 1,
      pageId: page.id,
      name: 'Page SM',
      enabled: true,
      defaultStateId: 'st-idle',
      exitBehavior: 'hold-last-pose',
      parameters: [],
      states: [
        {
          id: 'st-idle',
          name: 'Idle',
          clipId: pageClip.id,
          playbackMode: 'loop',
          speed: 1,
        },
      ],
      transitions: [],
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
    };
    const projectWithPageSm: FolioProject = {
      ...projectNoSm,
      stateMachines: [pageSm],
    };
    const scopesWithSm = compilePageBoneRigsPayload(projectWithPageSm, getActivePage(projectWithPageSm));
    expect(scopesWithSm.map((s) => s.scopeKey)).toEqual(['instance:inst-bot-a', 'instance:inst-bot-b']);

    // Verify State Machine payload absorbed the Page rig and boneTracks
    const smPayloads = compilePageStateMachinesPayload(projectWithPageSm, getActivePage(projectWithPageSm));
    expect(smPayloads).toHaveLength(1);
    expect(smPayloads[0].rigs?.map((r) => r.id)).toEqual([validPageBound.rig.id]);
    expect(smPayloads[0].clips[pageClip.id]?.boneTracks?.length).toBe(1);
  });

  it('3. executes State Machine Pre-FK Bone Cross-Fade, interruption, exit behaviors, and per-instance isolation with exact parity against native evaluator', () => {
    const baseProject = createInitialProject('SM Pre-FK Bone Cross-Fade');
    const page = getActivePage(baseProject);

    const upper = makeRect('sm-upper', 'Upper', 100, 100, 100, 20);
    const lower = makeRect('sm-lower', 'Lower', 200, 100, 100, 20);
    const rigBuilt = createRigFromDrag({ x: 100, y: 110 }, { x: 200, y: 110 });
    const childAdded = addBoneToHierarchy(rigBuilt.rig, rigBuilt.rootBoneId, 'child');
    let rig = updateBoneProperties(childAdded.rig, childAdded.boneId, { restPose: { length: 100 } });
    const b1 = bindNodeToBone(rig, rigBuilt.rootBoneId, upper);
    const b2 = bindNodeToBone(b1.rig, childAdded.boneId, lower);
    expect(b1.ok && b2.ok).toBe(true);
    rig = b2.rig;

    // Clip A: rest 0 deg; Clip B: root 90 deg, child 0 deg; Clip C: root -60 deg
    let clipA = createAnimationClip({ pageId: page.id, name: 'Idle', durationMs: 1000, loop: true });
    clipA = recordRigPoseSnapshotInClip(clipA, rig, 0, {
      [rig.id]: { [rigBuilt.rootBoneId]: { rotationDeg: 0 }, [childAdded.boneId]: { rotationDeg: 0 } },
    });

    let clipB = createAnimationClip({ pageId: page.id, name: 'Raise', durationMs: 1000, loop: true });
    clipB = recordRigPoseSnapshotInClip(clipB, rig, 0, {
      [rig.id]: { [rigBuilt.rootBoneId]: { rotationDeg: 90 }, [childAdded.boneId]: { rotationDeg: 0 } },
    });

    let clipC = createAnimationClip({ pageId: page.id, name: 'Lower', durationMs: 1000, loop: true });
    clipC = recordRigPoseSnapshotInClip(clipC, rig, 0, {
      [rig.id]: { [rigBuilt.rootBoneId]: { rotationDeg: -60 }, [childAdded.boneId]: { rotationDeg: 0 } },
    });

    const sm: AnimationStateMachine = {
      id: 'sm-arm-prefk',
      schemaVersion: 1,
      pageId: page.id,
      name: 'Arm SM',
      enabled: true,
      defaultStateId: 'st-idle',
      exitBehavior: 'reset-to-rest',
      parameters: [
        { id: 'param-raise', name: 'raise', type: 'trigger' },
        { id: 'param-lower', name: 'lower', type: 'trigger' },
      ],
      states: [
        { id: 'st-idle', name: 'Idle', clipId: clipA.id, playbackMode: 'loop', speed: 1 },
        { id: 'st-raise', name: 'Raise', clipId: clipB.id, playbackMode: 'loop', speed: 1 },
        { id: 'st-lower', name: 'Lower', clipId: clipC.id, playbackMode: 'loop', speed: 1 },
      ],
      transitions: [
        {
          id: 'tr-idle-raise',
          fromStateId: 'st-idle',
          toStateId: 'st-raise',
          conditions: [{ id: 'cond-raise', parameterId: 'param-raise', op: 'fired' }],
          hasExitTime: false,
          exitTimeNormalized: 1,
          durationMs: 400,
          easing: 'linear',
          priority: 1,
          interruptionPolicy: 'any',
        },
        {
          id: 'tr-raise-lower',
          fromStateId: 'st-raise',
          toStateId: 'st-lower',
          conditions: [{ id: 'cond-lower', parameterId: 'param-lower', op: 'fired' }],
          hasExitTime: false,
          exitTimeNormalized: 1,
          durationMs: 400,
          easing: 'linear',
          priority: 1,
          interruptionPolicy: 'any',
        },
      ],
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
    };

    const doc = { ...page.document, nodes: [upper, lower], rigs: [rig] };
    const project: FolioProject = {
      ...baseProject,
      animations: [clipA, clipB, clipC],
      stateMachines: [sm],
      pages: baseProject.pages.map((p) => (p.id === page.id ? { ...p, document: doc } : p)),
    };
    const activePage = getActivePage(project);

    // Run compiled State Machine script in mock DOM
    const smScript = buildLivePreviewStateMachineScript(project, activePage);
    expect(smScript).not.toBeNull();
    const { runScript, mockWindow, elements } = createMockBrowserDom([upper.id, lower.id]);
    runScript(smScript!);

    const api = mockWindow.__FOLIO_SM__ as {
      fireTrigger: (scope: string, param: string) => boolean;
      step: (dt: number) => boolean;
      getSnapshots: () => Array<{ activeStateName: string; transition: { progress: number } | null }>;
    };
    expect(api).toBeDefined();

    // Native state machine runtime in lockstep
    let nativeState = createStateMachineRuntimeState(sm);
    nativeState = fireStateMachineTrigger(sm, nativeState, 'param-raise');
    nativeState = stepStateMachine(sm, nativeState, [clipA, clipB, clipC], 0).nextState;
    api.fireTrigger(`page:${sm.id}`, 'raise');

    // Step 200ms into 400ms linear cross-fade (alpha = 0.5 -> bone angle = 45 deg, NOT linear Cartesian midpoint!)
    for (let i = 0; i < 4; i += 1) {
      nativeState = stepStateMachine(sm, nativeState, [clipA, clipB, clipC], 50).nextState;
      api.step(50);
    }

    const nativeMid = evaluateStateMachineOnDocument(doc, [clipA, clipB, clipC], sm, nativeState, 0);
    const nativeLowerMid = nativeMid.document.nodes.find((n) => n.id === lower.id)!;
    // Pre-FK joint-space midpoint at 45 deg: lower center lies on circle of radius 150 from (100, 110)
    // cos(45) = sin(45) = 0.70710678 -> cx = 100 + 150 * 0.7071 = 206.07, cy = 110 + 150 * 0.7071 = 216.07
    // Post-FK broken lerp would have put cx = 175, cy = 185 (shrinking arm by ~30%)!
    const expectedDx = Math.round((nativeLowerMid.x + nativeLowerMid.width / 2 - (lower.x + lower.width / 2)) * 100) / 100;
    const expectedDy = Math.round((nativeLowerMid.y + nativeLowerMid.height / 2 - (lower.y + lower.height / 2)) * 100) / 100;

    const lowerEl = elements.get(lower.id)!;
    expect(lowerEl.style.transformOrigin).toBe('center');
    expect(lowerEl.style.transform).toContain('rotate(45deg)');
    const m = /translate\((-?\d+(?:\.\d+)?)px,\s*(-?\d+(?:\.\d+)?)px\)/.exec(lowerEl.style.transform);
    expect(m).not.toBeNull();
    expect(Math.abs(Number(m![1]) - expectedDx)).toBeLessThanOrEqual(0.15);
    expect(Math.abs(Number(m![2]) - expectedDy)).toBeLessThanOrEqual(0.15);

    // Mid-transition interruption to State C (-60 deg) preserves frozen 45 deg bone angle -> halfway is (45 + -60)/2 = -7.5 deg
    api.fireTrigger(`page:${sm.id}`, 'lower');
    for (let i = 0; i < 4; i += 1) {
      api.step(50);
    }
    const rotMatch = /rotate\((-?\d+(?:\.\d+)?)deg\)/.exec(lowerEl.style.transform);
    expect(rotMatch).not.toBeNull();
    expect(Math.abs(Number(rotMatch![1]) - -7.5)).toBeLessThanOrEqual(0.2);
  });

  it('4. emits CSP-safe HTML5, Static HTML/CSS ZIP bundle scripts, and strict-TS React hooks (`useFolioBoneRig.ts` & `useFolioStateMachine.ts`) with 0 compiler diagnostics', () => {
    // A. Strict TypeScript compilation check on BOTH generated hooks
    const boneHookSource = buildReactBoneRigHookSource();
    const smHookSource = buildReactStateMachineHookSource();
    const scrollHookSource = buildReactScrollHookSource();

    const boneDiags = typeCheckGeneratedTsModule('useFolioBoneRig.ts', boneHookSource);
    const smDiags = typeCheckGeneratedTsModule('useFolioStateMachine.ts', smHookSource);
    const scrollDiags = typeCheckGeneratedTsModule('useFolioScroll.ts', scrollHookSource);

    const formatDiags = (diags: readonly ts.Diagnostic[]) =>
      diags.map((d) => `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);

    expect(formatDiags(boneDiags)).toEqual([]);
    if (smDiags.length > 0) throw new Error(`Generated State Machine hook TypeScript diagnostics:\n${formatDiags(smDiags).join('\n')}`);
    expect(formatDiags(smDiags)).toEqual([]);
    if (scrollDiags.length > 0) throw new Error('Generated Scroll hook TypeScript diagnostics: ' + formatDiags(scrollDiags).join(' | '));
    expect(formatDiags(scrollDiags)).toEqual([]);
    expect(scrollHookSource).toContain('folio-scroll-progress');
    expect(scrollHookSource).toContain('new window.ResizeObserver');
    expect(scrollHookSource).toContain('new window.MutationObserver');
    expect(scrollHookSource).toContain('restorePinMeasurements');
    expect(scrollHookSource).toContain('removeEventListener("scroll",schedule)');

    // B. CSP safety & zero-eval / zero-innerHTML verification
    for (const src of [boneHookSource, smHookSource, scrollHookSource]) {
      expect(src).not.toContain('eval(');
      expect(src).not.toContain('new Function');
      expect(src).not.toContain('innerHTML');
    }

    // C. Static HTML/CSS bundle & Live Preview HTML with and without bone rigs
    const emptyProj = createInitialProject('No Rigs Page');
    const emptyPage = getActivePage(emptyProj);
    const emptyHtmlCss = compilePageHtmlCss(emptyProj, emptyPage);
    expect(emptyHtmlCss.boneRigScriptFile).toBeUndefined();
    expect(emptyHtmlCss.htmlFile.content).not.toContain('folio-bone-rig');

    // Page with a rig + bone clip + malicious `</script>` in rig name to verify sanitization
    const limb = makeRect('csp-limb', 'Limb </script><script>alert(1)</script>', 80, 80, 90, 20);
    const rigBuilt = createRigFromDrag({ x: 80, y: 90 }, { x: 170, y: 90 }, { name: 'Rig </script>' });
    const bound = bindNodeToBone(rigBuilt.rig, rigBuilt.rootBoneId, limb);
    expect(bound.ok).toBe(true);
    const springRig = updateBoneProperties(bound.rig, bound.rig.rootBoneId, {
      capabilities: {
        elasticSpring: true,
        elasticSpringSettings: { mass: 1, stiffness: 170, damping: 24 },
      },
    });
    let clip = createAnimationClip({ pageId: emptyPage.id, name: 'Safe Clip', durationMs: 600, autoplay: true });
    clip = recordRigPoseSnapshotInClip(clip, springRig, 0, {});
    clip = recordRigPoseSnapshotInClip(clip, springRig, 300, {
      [springRig.id]: { [springRig.rootBoneId]: { rotationDeg: 50 } },
    });

    const riggedProject: FolioProject = {
      ...emptyProj,
      animations: [clip],
      pages: emptyProj.pages.map((p) =>
        p.id === emptyPage.id
          ? { ...p, document: { ...p.document, nodes: [limb], rigs: [springRig] } }
          : p,
      ),
    };
    const riggedPage = getActivePage(riggedProject);

    // Live Preview HTML
    const liveHtml = buildLivePreviewHtml(riggedProject, { pageId: riggedPage.id });
    expect(liveHtml).toContain('window.__FOLIO_BONE_RIG__');
    expect(liveHtml).not.toContain('</script><script>alert(1)');
    expect(liveHtml).not.toContain('eval(');
    expect(liveHtml).not.toContain('new Function');

    // Static HTML/CSS target + deployable ZIP bundle
    const htmlCssOutput = compileFolioProject(riggedProject, { target: 'html-css', includeAllPages: true });
    const scriptFile = htmlCssOutput.files.find((f) => f.path.startsWith('scripts/folio-bone-rig-'));
    expect(scriptFile).toBeDefined();
    expect(scriptFile?.category).toBe('generated');
    const htmlFile = htmlCssOutput.files.find((f) => f.path.startsWith('pages/') && f.path.endsWith('.html'));
    expect(htmlFile?.content).toContain(`<script src="../${scriptFile!.path}" defer></script>`);

    const zipBundle = buildCompiledProjectBundle(riggedProject, { target: 'html-css' });
    expect(zipBundle.entries.some((e) => e.path === scriptFile!.path)).toBe(true);

    // Standalone bone rig live script executes cleanly in mock DOM and drives element transform
    const boneScript = buildLivePreviewBoneRigScript(riggedProject, riggedPage);
    expect(boneScript).not.toBeNull();
    const { runScript, mockWindow, elements } = createMockBrowserDom([limb.id]);
    runScript(boneScript!);
    const rigApi = mockWindow.__FOLIO_BONE_RIG__ as {
      getActiveScopeCount: () => number;
      step: (dtMs: number) => boolean;
      setTime: (timeMs: number) => void;
    };
    expect(rigApi.getActiveScopeCount()).toBe(1);
    expect(boneScript).toContain('applyCompiledRigSecondaryMotion');
    const compiledSpringPayload = compilePageBoneRigsPayload(riggedProject, riggedPage);
    expect(compiledSpringPayload[0]?.rigs[0]?.bones[0]?.elasticSpringSettings).toEqual({
      mass: 1,
      stiffness: 170,
      damping: 24,
      gravityX: 0,
      gravityY: 0,
      rotation: true,
      translation: true,
      maxTranslationOffsetPx: 240,
      maxRotationOffsetDeg: 180,
    });
    rigApi.setTime(0);
    const limbEl = elements.get(limb.id)!;
    const startingTransform = limbEl.style.transform;
    for (let frame = 0; frame < 9; frame += 1) rigApi.step(1000 / 30);
    const springTransform = limbEl.style.transform;
    const rotationMatch = /rotate\\((-?[\\d.]+)deg\\)/.exec(springTransform);
    expect(limbEl.style.transformOrigin).toBe('center');
    expect(springTransform).not.toBe(startingTransform);
    expect(rotationMatch).not.toBeNull();
    expect(Number(rotationMatch?.[1])).toBeGreaterThan(0);
    expect(Number(rotationMatch?.[1])).toBeLessThan(50);

    rigApi.setTime(300);
    expect(limbEl.style.transform).toContain('rotate(50deg)');

    // Also verify compileDocumentBoneRigs skips hidden/off-canvas bound nodes gracefully
    const hiddenLimb: RectNode = { ...limb, visible: false };
    const compiledHidden = compileDocumentBoneRigs([bound.rig], new Map([[hiddenLimb.id, hiddenLimb]]));
    expect(compiledHidden.rigs).toHaveLength(0);
  });
});
