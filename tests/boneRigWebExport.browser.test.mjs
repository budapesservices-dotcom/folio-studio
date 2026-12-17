import http from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';
import { createInitialProject } from '../src/core/document/factory.ts';
import { getActivePage } from '../src/core/document/project.ts';
import { extractMorphSnapshotFromNode } from '../src/core/document/pathMorph.ts';
import {
  addBoneToHierarchy,
  bindNodeToBone,
  bindPathPointsToRig,
  createRigFromDrag,
  updateBoneProperties,
} from '../src/engines/rig/index.ts';
import {
  createAnimationClip,
  recordRigPoseSnapshotInClip,
} from '../src/engines/animation/index.ts';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler.ts';
import { compilePageStateMachinesPayload } from '../src/engines/animation/stateMachineCodegen.ts';

const chromium = findChromium();
const HYDRATED_SHELL_EXPR =
  `!document.querySelector('.project-hydration-overlay') && !document.querySelector('.app-shell.is-hydrating')`;

function makeRect(id, name, x, y, width, height) {
  return {
    id,
    type: 'rect',
    name,
    parentId: null,
    x,
    y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: { fill: '#38bdf8', stroke: '#ffffff', strokeWidth: 1 },
  };
}

async function startHtmlFixtureServer(routes) {
  const server = http.createServer((req, res) => {
    const pathName = (req.url || '/').split('?')[0];
    const html = routes[pathName];
    if (!html) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Fixture HTTP server did not expose a port.');
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

async function startViteApp() {
  const server = await createViteServer({
    configFile: resolve(process.cwd(), 'vite.config.ts'),
    base: '/',
    mode: 'test',
    logLevel: 'error',
    clearScreen: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
  });
  await server.listen();

  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') {
    await server.close();
    throw new Error('Vite did not expose its HTTP server address.');
  }

  const url = `http://127.0.0.1:${address.port}/`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const response = await fetch(url);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        // Vite still booting
      }
      await delay(50);
    }
    if (!ready) throw new Error('Vite-served Folio App did not become ready.');
    return { url, close: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}

async function waitForApp(browser, expression, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastNavigationError = null;
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    try {
      await browser.evaluate(
        `new Promise((resolve,reject)=>{const deadline=Date.now()+${remaining};` +
          `const check=()=>{let passed=false;try{passed=Boolean(${expression});}catch(error){reject(error);return;}` +
          `if(passed)resolve(true);else if(Date.now()>=deadline)reject(new Error("Timed out waiting for "+${JSON.stringify(description)}));` +
          `else setTimeout(check,40);};check();})`,
      );
      return;
    } catch (error) {
      const message = String(error);
      if (
        /Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id|No frame with given id/i.test(
          message,
        )
      ) {
        lastNavigationError = message;
        await delay(40);
        continue;
      }
      throw new Error(`Browser wait failed (${description}): ${message}`);
    }
  }
  throw new Error(
    `Browser wait failed (${description}): timed out after ${timeout}ms` +
      (lastNavigationError ? `; last transient navigation error: ${lastNavigationError}` : ''),
  );
}

async function dragMouse(browser, x1, y1, x2, y2, steps = 10) {
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none', buttons: 0 });
  await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: x1 + (x2 - x1) * t,
      y: y1 + (y2 - y1) * t,
      button: 'left',
      buttons: 1,
    });
    await delay(14);
  }
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 });
}

function buildStandaloneBoneRigHtml() {
  const baseProject = createInitialProject('Browser Standalone Bone Rig');
  const page = getActivePage(baseProject);

  const upperArm = makeRect('upper-arm', 'Upper Arm', 120, 140, 100, 24);
  const forearm = makeRect('forearm', 'Forearm', 220, 140, 100, 20);

  const rootBuilt = createRigFromDrag({ x: 120, y: 152 }, { x: 220, y: 152 }, { name: 'Arm Rig' });
  const foreAdded = addBoneToHierarchy(rootBuilt.rig, rootBuilt.rootBoneId, 'child');
  let rig = updateBoneProperties(foreAdded.rig, foreAdded.boneId, {
    capabilities: { squashStretch: true },
    restPose: { length: 100 },
  });
  const b1 = bindNodeToBone(rig, rootBuilt.rootBoneId, upperArm);
  const b2 = bindNodeToBone(b1.rig, foreAdded.boneId, forearm);
  rig = b2.rig;

  let clip = createAnimationClip({
    pageId: page.id,
    name: 'Arm Swing',
    durationMs: 1000,
    autoplay: true,
    loop: true,
  });
  clip = recordRigPoseSnapshotInClip(clip, rig, 0, {});
  clip = recordRigPoseSnapshotInClip(
    clip,
    rig,
    500,
    {
      [rig.id]: {
        [rootBuilt.rootBoneId]: { rotationDeg: 45 },
        [foreAdded.boneId]: { rotationDeg: 45, stretch: 1.25, squashStrength: 1 },
      },
    },
    { easing: 'linear' },
  );



  const project = {
    ...baseProject,
    animations: [clip],
    pages: baseProject.pages.map((p) =>
      p.id === page.id
        ? { ...p, document: { ...p.document, nodes: [upperArm, forearm], rigs: [rig] } }
        : p,
    ),
  };

  return buildLivePreviewHtml(project, { pageId: page.id });
}

function buildStandaloneScrollBoneRigHtml() {
  const baseProject = createInitialProject('Browser Scroll Bone Rig');
  const page = getActivePage(baseProject);
  const arm = makeRect('scroll-bone-arm', 'Scroll Bone Arm', 120, 140, 100, 24);
  const section = makeRect('scroll-section', 'Scroll Trigger Section', 0, 900, 900, 600);
  const footer = makeRect('scroll-footer', 'Scroll Footer', 0, 1750, 900, 300);

  const built = createRigFromDrag({ x: 120, y: 152 }, { x: 220, y: 152 }, { name: 'Scroll Arm Rig' });
  const bound = bindNodeToBone(built.rig, built.rootBoneId, arm);
  const rig = bound.rig;

  let clip = createAnimationClip({
    pageId: page.id,
    name: 'Scroll Arm Rotation',
    durationMs: 1000,
    autoplay: true,
    loop: true,
  });
  clip = {
    ...clip,
    scrollTrigger: {
      enabled: true,
      axis: 'vertical',
      triggerNodeId: section.id,
      start: { triggerEdge: 'start', viewportEdge: 'end' },
      end: { triggerEdge: 'end', viewportEdge: 'start' },
    },
  };
  clip = recordRigPoseSnapshotInClip(clip, rig, 0, {});
  clip = recordRigPoseSnapshotInClip(
    clip,
    rig,
    1000,
    { [rig.id]: { [built.rootBoneId]: { rotationDeg: 60 } } },
    { easing: 'linear' },
  );

  const project = {
    ...baseProject,
    animations: [clip],
    pages: baseProject.pages.map((entry) =>
      entry.id === page.id
        ? { ...entry, document: { ...entry.document, height: 2200, nodes: [arm, section, footer], rigs: [rig] } }
        : entry,
    ),
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}

function buildStandaloneScrollStateMachineBoneRigHtml() {
  const baseProject = createInitialProject('Browser Scroll State Machine Bone Rig');
  const page = getActivePage(baseProject);
  const arm = makeRect('scroll-sm-bone-arm', 'Scroll State Machine Bone Arm', 120, 140, 100, 24);
  const section = makeRect('scroll-sm-section', 'Scroll State Machine Trigger Section', 0, 900, 900, 600);

  const built = createRigFromDrag({ x: 120, y: 152 }, { x: 220, y: 152 }, { name: 'Scroll State Machine Arm Rig' });
  const bound = bindNodeToBone(built.rig, built.rootBoneId, arm);
  const rig = bound.rig;

  let clip = createAnimationClip({
    pageId: page.id,
    name: 'Scroll State Machine Arm Rotation',
    durationMs: 1000,
    autoplay: false,
    loop: false,
  });
  clip = {
    ...clip,
    scrollTrigger: {
      enabled: true,
      axis: 'vertical',
      triggerNodeId: section.id,
      start: { triggerEdge: 'start', viewportEdge: 'end' },
      end: { triggerEdge: 'end', viewportEdge: 'start' },
    },
  };
  clip = recordRigPoseSnapshotInClip(clip, rig, 0, {});
  clip = recordRigPoseSnapshotInClip(
    clip,
    rig,
    1000,
    { [rig.id]: { [built.rootBoneId]: { rotationDeg: 60 } } },
    { easing: 'linear' },
  );

  const now = '2026-12-17T00:00:00.000Z';
  const machine = {
    id: 'sm-scroll-bone-rig',
    schemaVersion: 1,
    pageId: page.id,
    name: 'Scroll Bone Rig State Machine',
    enabled: true,
    defaultStateId: 'state-scroll-bone-rig',
    exitBehavior: 'hold-last-pose',
    parameters: [],
    states: [{
      id: 'state-scroll-bone-rig',
      name: 'Scroll Pose',
      clipId: clip.id,
      playbackMode: 'clip-default',
      speed: 1,
    }],
    transitions: [],
    createdAt: now,
    updatedAt: now,
  };

  const project = {
    ...baseProject,
    animations: [clip],
    stateMachines: [machine],
    pages: baseProject.pages.map((entry) =>
      entry.id === page.id
        ? { ...entry, document: { ...entry.document, height: 2200, nodes: [arm, section], rigs: [rig] } }
        : entry,
    ),
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}

function buildStandalonePathSkinHtml() {
  const baseProject = createInitialProject('Browser Path Skin Export');
  const page = getActivePage(baseProject);
  const path = {
    id: 'skin-body',
    type: 'path',
    name: 'Skinned Body',
    parentId: null,
    x: 0,
    y: 0,
    width: 120,
    height: 120,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: [
      { id: 'skin-top-left', x: 50, y: 40, pointType: 'corner', cornerRadius: 6 },
      { id: 'skin-top-right', x: 110, y: 40, pointType: 'corner', cornerRadius: 6 },
      { id: 'skin-bottom-right', x: 110, y: 100, pointType: 'corner', cornerRadius: 6 },
      { id: 'skin-bottom-left', x: 50, y: 100, pointType: 'corner', cornerRadius: 6 },
    ],
    closed: true,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 2 },
  };
  const rigBuilt = createRigFromDrag({ x: 50, y: 40 }, { x: 110, y: 40 }, { name: 'Path Skin Rig' });
  const childBone = addBoneToHierarchy(rigBuilt.rig, rigBuilt.rootBoneId, 'child', {
    name: 'Path Tip Bone',
    length: 60,
    now: '2026-12-16T00:00:00.000Z',
  });
  const authored = bindPathPointsToRig(
    childBone.rig,
    path,
    path.points.map((point) => ({
      pointId: point.id,
      influences: point.id === 'skin-top-right'
        ? [
            { boneId: rigBuilt.rootBoneId, weight: 0.25 },
            { boneId: childBone.boneId, weight: 0.75 },
          ]
        : point.id === 'skin-bottom-right'
          ? [{ boneId: childBone.boneId, weight: 1 }]
          : [{ boneId: rigBuilt.rootBoneId, weight: 1 }],
    })),
    { bindingId: 'skin-body-binding', now: '2026-12-16T00:00:00.000Z' },
  );
  if (!authored.ok) throw new Error(authored.reason ?? 'Could not author Path Skin Binding.');

  let clip = createAnimationClip({
    pageId: page.id,
    name: 'Path Skin Quarter Turn',
    durationMs: 1000,
    autoplay: true,
    loop: false,
  });
  clip = recordRigPoseSnapshotInClip(clip, authored.rig, 0, {});
  clip = recordRigPoseSnapshotInClip(
    clip,
    authored.rig,
    500,
    { [authored.rig.id]: { [childBone.boneId]: { rotationDeg: 90 } } },
    { easing: 'linear' },
  );

  const morphFrom = extractMorphSnapshotFromNode(path);
  if (!morphFrom) throw new Error('Could not capture the PathNode Morph bind pose.');
  const morphSource = JSON.parse(morphFrom);
  const morphTarget = {
    ...morphSource,
    points: morphSource.points.map((point, index) => ({
      ...point,
      x: point.x + (index === 1 || index === 2 ? 12 : 0),
      y: point.y + (index >= 2 ? 8 : 0),
    })),
  };
  const morphClip = createAnimationClip({
    id: 'skin-path-morph',
    pageId: page.id,
    name: 'Path Skin Compatible Morph',
    durationMs: 1000,
    autoplay: false,
    loop: false,
    tracks: [{
      id: 'skin-path-morph-track',
      targetNodeId: path.id,
      property: 'pathMorph',
      keyframes: [
        { id: 'skin-path-morph-start', timeMs: 0, value: morphFrom, easing: 'linear' },
        { id: 'skin-path-morph-end', timeMs: 1000, value: JSON.stringify(morphTarget), easing: 'linear' },
      ],
    }],
  });

  const project = {
    ...baseProject,
    animations: [clip, morphClip],
    pages: baseProject.pages.map((entry) =>
      entry.id === page.id
        ? { ...entry, document: { ...entry.document, nodes: [path], rigs: [authored.rig] } }
        : entry,
    ),
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}

function buildLayeredPathSkinHtml() {
  const baseProject = createInitialProject('Browser Layered Path Skin');
  const page = getActivePage(baseProject);
  const path = {
    id: 'layered-skin-body',
    type: 'path',
    name: 'Layered Skinned Body',
    parentId: null,
    x: 0,
    y: 0,
    width: 120,
    height: 120,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: [
      { id: 'layered-left-top', x: 50, y: 40, pointType: 'corner' },
      { id: 'layered-right-top', x: 110, y: 40, pointType: 'corner' },
      { id: 'layered-right-bottom', x: 110, y: 100, pointType: 'corner' },
      { id: 'layered-left-bottom', x: 50, y: 100, pointType: 'corner' },
    ],
    closed: true,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 2 },
  };
  const built = createRigFromDrag({ x: 50, y: 40 }, { x: 110, y: 40 }, { name: 'Layered Skin Rig' });
  const child = addBoneToHierarchy(built.rig, built.rootBoneId, 'child', {
    name: 'Layered Tip',
    length: 60,
    now: '2026-12-16T00:00:00.000Z',
  });
  const authored = bindPathPointsToRig(
    child.rig,
    path,
    path.points.map((point) => ({
      pointId: point.id,
      influences: point.id === 'layered-right-top'
        ? [
            { boneId: built.rootBoneId, weight: 0.25 },
            { boneId: child.boneId, weight: 0.75 },
          ]
        : point.id === 'layered-right-bottom'
          ? [{ boneId: child.boneId, weight: 1 }]
          : [{ boneId: built.rootBoneId, weight: 1 }],
    })),
    { bindingId: 'layered-body-binding', now: '2026-12-16T00:00:00.000Z' },
  );
  if (!authored.ok) throw new Error(authored.reason ?? 'Could not author layered path skin.');

  let lowClip = createAnimationClip({
    pageId: page.id,
    name: 'Low Priority Bone Pose',
    durationMs: 1000,
    loop: true,
    autoplay: false,
  });
  lowClip = recordRigPoseSnapshotInClip(lowClip, authored.rig, 0, {});
  lowClip = recordRigPoseSnapshotInClip(
    lowClip,
    authored.rig,
    500,
    { [authored.rig.id]: { [built.rootBoneId]: { rotationDeg: 90 } } },
    { easing: 'linear' },
  );

  let highClip = createAnimationClip({
    pageId: page.id,
    name: 'High Priority Bone Pose',
    durationMs: 1000,
    loop: true,
    autoplay: false,
  });
  highClip = recordRigPoseSnapshotInClip(highClip, authored.rig, 0, {});
  highClip = recordRigPoseSnapshotInClip(
    highClip,
    authored.rig,
    500,
    { [authored.rig.id]: { [child.boneId]: { rotationDeg: -45 } } },
    { easing: 'linear' },
  );

  const now = '2026-12-16T00:00:00.000Z';
  const makeMachine = (id, name, clipId, priority, blendMode) => ({
    id,
    schemaVersion: 1,
    pageId: page.id,
    name,
    enabled: true,
    defaultStateId: id + '-state',
    exitBehavior: 'hold-last-pose',
    layer: { weight: 0.5, priority, blendMode },
    parameters: [],
    states: [{
      id: id + '-state',
      name,
      clipId,
      playbackMode: 'loop',
      speed: 1,
    }],
    transitions: [],
    createdAt: now,
    updatedAt: now,
  });

  const project = {
    ...baseProject,
    animations: [lowClip, highClip],
    stateMachines: [
      makeMachine('sm-layer-low', 'Low Priority', lowClip.id, 0, 'override'),
      makeMachine('sm-layer-high', 'High Priority', highClip.id, 10, 'additive'),
    ],
    pages: baseProject.pages.map((entry) =>
      entry.id === page.id
        ? { ...entry, document: { ...entry.document, nodes: [path], rigs: [authored.rig] } }
        : entry,
    ),
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}

function buildComponentSmPreFkHtml() {
  const baseProject = createInitialProject('Browser Component SM Pre-FK');
  const page = getActivePage(baseProject);

  const compUpper = makeRect('comp-upper', 'Upper', 60, 80, 100, 20);
  const compLower = makeRect('comp-lower', 'Lower', 160, 80, 100, 20);
  const rigBuilt = createRigFromDrag({ x: 60, y: 90 }, { x: 160, y: 90 }, { name: 'Bot Arm' });
  const childAdded = addBoneToHierarchy(rigBuilt.rig, rigBuilt.rootBoneId, 'child');
  let rig = updateBoneProperties(childAdded.rig, childAdded.boneId, { restPose: { length: 100 } });
  const b1 = bindNodeToBone(rig, rigBuilt.rootBoneId, compUpper);
  const b2 = bindNodeToBone(b1.rig, childAdded.boneId, compLower);
  rig = b2.rig;

  const compBody = {
    id: 'comp-body',
    type: 'path',
    name: 'Skinned body',
    parentId: null,
    x: 0,
    y: 0,
    width: 320,
    height: 240,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: [
      { id: 'body-left-top', x: 110, y: 20, pointType: 'corner' },
      { id: 'body-right-top', x: 210, y: 20, pointType: 'corner' },
      { id: 'body-right-bottom', x: 210, y: 80, pointType: 'corner' },
      { id: 'body-left-bottom', x: 110, y: 80, pointType: 'corner' },
    ],
    closed: true,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 2 },
  };
  const pathBinding = bindPathPointsToRig(
    rig,
    compBody,
    compBody.points.map((point) => ({
      pointId: point.id,
      influences: point.id === 'body-right-top'
        ? [
            { boneId: rigBuilt.rootBoneId, weight: 0.25 },
            { boneId: childAdded.boneId, weight: 0.75 },
          ]
        : point.id === 'body-right-bottom'
          ? [{ boneId: childAdded.boneId, weight: 1 }]
          : [{ boneId: rigBuilt.rootBoneId, weight: 1 }],
    })),
    { bindingId: 'comp-body-skin', now: '2026-12-16T00:00:00.000Z' },
  );
  if (!pathBinding.ok) throw new Error(pathBinding.reason ?? 'Could not bind Component Path Skin.');

  rig = pathBinding.rig;

  let clipIdle = createAnimationClip({ pageId: 'comp-doc-bot', name: 'Idle', durationMs: 1000, loop: true });
  clipIdle = recordRigPoseSnapshotInClip(clipIdle, rig, 0, {
    [rig.id]: { [rigBuilt.rootBoneId]: { rotationDeg: 0 }, [childAdded.boneId]: { rotationDeg: 0 } },
  });
  let clipRaise = createAnimationClip({ pageId: 'comp-doc-bot', name: 'Raise', durationMs: 1000, loop: true });
  clipRaise = recordRigPoseSnapshotInClip(clipRaise, rig, 0, {
    [rig.id]: { [rigBuilt.rootBoneId]: { rotationDeg: 90 }, [childAdded.boneId]: { rotationDeg: 0 } },
  });

  const compSm = {
    id: 'sm-bot-arm',
    schemaVersion: 1,
    pageId: 'component-master',
    name: 'Bot Arm SM',
    enabled: true,
    defaultStateId: 'st-idle',
    exitBehavior: 'hold-last-pose',
    parameters: [{ id: 'param-raise', name: 'raise', type: 'trigger' }],
    states: [
      { id: 'st-idle', name: 'Idle', clipId: clipIdle.id, playbackMode: 'loop', speed: 1 },
      { id: 'st-raise', name: 'Raise', clipId: clipRaise.id, playbackMode: 'loop', speed: 1 },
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
    ],
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  };

  const botComponent = {
    id: 'comp-bot',
    name: 'Bot Arm Rig',
    document: {
      id: 'comp-doc-bot',
      name: 'Bot Arm Rig',
      width: 320,
      height: 240,
      background: '#111827',
      nodes: [compUpper, compLower, compBody],
      rigs: [rig],
    },
    animations: [clipIdle, clipRaise],
    stateMachines: [compSm],
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  };

  const instA = {
    id: 'inst-bot-a',
    type: 'component-instance',
    name: 'Bot A',
    parentId: null,
    componentId: botComponent.id,
    x: 40,
    y: 40,
    width: 320,
    height: 240,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    overrides: {},
  };
  const instB = {
    ...instA,
    id: 'inst-bot-b',
    name: 'Bot B',
    x: 400,
  };

  const project = {
    ...baseProject,
    components: [botComponent],
    pages: baseProject.pages.map((p) =>
      p.id === page.id ? { ...p, document: { ...p.document, nodes: [instA, instB] } } : p,
    ),
  };

  const compiledInstances = compilePageStateMachinesPayload(project, getActivePage(project))
    .filter((payload) => payload.scopeKind === 'component-instance');
  for (const instanceId of ['inst-bot-a', 'inst-bot-b']) {
    const payload = compiledInstances.find((entry) => entry.instanceId === instanceId);
    const pathBindings = payload?.rigs.flatMap((rigEntry) => rigEntry.pathSkinBindings ?? []) ?? [];
    if (pathBindings.length !== 1 || pathBindings[0].targetNodeId !== instanceId + '__comp-body') {
      throw new Error('Component Path Skin payload is missing or incorrectly scoped for ' + instanceId);
    }
  }

  return buildLivePreviewHtml(project, { pageId: page.id });
}

describe('Bone Rig FK — Web & React Runtime Export (Chromium E2E)', () => {
  let fixtureServer = null;
  let viteServer = null;

  beforeAll(async () => {
    if (!chromium) {
      throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    }
    if (typeof WebSocket === 'undefined') {
      throw new Error('Node WebSocket API is unavailable.');
    }
    fixtureServer = await startHtmlFixtureServer({
      '/standalone-rig.html': buildStandaloneBoneRigHtml(),
      '/scroll-bone-rig.html': buildStandaloneScrollBoneRigHtml(),
      '/scroll-sm-bone-rig.html': buildStandaloneScrollStateMachineBoneRigHtml(),
      '/standalone-path-skin.html': buildStandalonePathSkinHtml(),
      '/layered-path-skin.html': buildLayeredPathSkinHtml(),
      '/component-sm-prefk.html': buildComponentSmPreFkHtml(),
    });
    viteServer = await startViteApp();
  }, 30_000);

  afterAll(async () => {
    if (fixtureServer) {
      await fixtureServer.close();
      fixtureServer = null;
    }
    if (viteServer) {
      await viteServer.close();
      viteServer = null;
    }
  });

  it(
    'scrubs State Machine Bone Rig FK from scroll progress and reverses the pose in Chromium',
    async () => {
      let browser;
      try {
        const url = `${fixtureServer.baseUrl}/scroll-sm-bone-rig.html`;
        browser = await launchChromiumSession(url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-scroll-sm-bone-rig-',
          matchUrlPrefix: fixtureServer.baseUrl,
          waitForComplete: true,
          commandTimeoutMs: 20000,
          initialViewport: { width: 1280, height: 800 },
        });

        await waitForApp(
          browser,
          `Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 1`,
          'scroll-driven State Machine runtime mounted',
        );
        await waitForApp(
          browser,
          'document.documentElement.scrollHeight > window.innerHeight + 100',
          'State Machine scroll fixture exposes a real page scroll range',
        );
        await delay(180);
        const initial = await browser.evaluate(
          `document.querySelector('[data-folio-id="scroll-sm-bone-arm"]')?.style.transform || ''`,
        );

        await browser.evaluate('window.scrollTo(0, 800)');
        await waitForApp(
          browser,
          `(document.querySelector('[data-folio-id="scroll-sm-bone-arm"]')?.style.transform || '').includes('rotate(30deg)')`,
          'State Machine Bone Rig reached the 50% scroll pose',
        );
        const midpoint = await browser.evaluate(`(() => ({
          transform: document.querySelector('[data-folio-id="scroll-sm-bone-arm"]')?.style.transform || '',
          stateTime: window.__FOLIO_SM__.getSnapshots()[0]?.activeStateTimeMs ?? null,
        }))()`);
        expect(midpoint.transform).toContain('rotate(30deg)');
        expect(midpoint.stateTime).toBe(500);

        await browser.evaluate('window.scrollTo(0, 0)');
        await waitForApp(
          browser,
          `(document.querySelector('[data-folio-id="scroll-sm-bone-arm"]')?.style.transform || '') === ${JSON.stringify(initial)} && window.__FOLIO_SM__.getSnapshots()[0]?.activeStateTimeMs === 0`,
          'State Machine Bone Rig returned to its initial pose after reverse scrolling',
        );
        const reversed = await browser.evaluate(
          `document.querySelector('[data-folio-id="scroll-sm-bone-arm"]')?.style.transform || ''`,
        );

        expect(reversed).toBe(initial);
        expect(browser.consoleErrors ?? []).toEqual([]);
        expect(browser.pageErrors ?? []).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    30_000,
  );

  it(
    'executes compiled standalone HTML5 Bone Rig FK runtime in Chromium with computed CSS transforms and zero CSP/console errors',
    async () => {
      let browser;
      try {
        const url = `${fixtureServer.baseUrl}/standalone-rig.html`;
        browser = await launchChromiumSession(url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-rig-standalone-',
          matchUrlPrefix: fixtureServer.baseUrl,
          waitForComplete: true,
          commandTimeoutMs: 20000,
          initialViewport: { width: 1280, height: 800 },
        });

        await waitForApp(
          browser,
          `Boolean(window.__FOLIO_BONE_RIG__) && window.__FOLIO_BONE_RIG__.getActiveScopeCount() === 1`,
          'window.__FOLIO_BONE_RIG__ mounted',
        );

        const result = await browser.evaluate(`(() => {
          window.__FOLIO_BONE_RIG__.setTime(500);
          const upper = document.querySelector('[data-folio-id="upper-arm"]');
          const fore = document.querySelector('[data-folio-id="forearm"]');
          const upperStyle = upper ? getComputedStyle(upper).transform : '';
          const foreStyle = fore ? getComputedStyle(fore).transform : '';
          return {
            scopeCount: window.__FOLIO_BONE_RIG__.getActiveScopeCount(),
            upperInline: upper?.style.transform || '',
            foreInline: fore?.style.transform || '',
            upperComputed: upperStyle,
            foreComputed: foreStyle,
            upperOrigin: upper?.style.transformOrigin || '',
          };
        })()`);

        expect(result.scopeCount).toBe(1);
        expect(result.upperOrigin).toMatch(/^center(\s+center)?$/);
        expect(result.upperInline).toContain('rotate(45deg)');
        expect(result.foreInline).toContain('rotate(90deg)');
        expect(result.foreInline).toContain('scale(1.25, 0.8)');
        expect(result.upperComputed).toMatch(/^matrix\(/);
        expect(result.foreComputed).toMatch(/^matrix\(/);
        expect(browser.consoleErrors ?? []).toEqual([]);
        expect(browser.pageErrors ?? []).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    30_000,
  );

  it(
    'scrubs native Bone Rig FK from scroll progress and reverses the pose when scrolling back in Chromium',
    async () => {
      let browser;
      try {
        const url = `${fixtureServer.baseUrl}/scroll-bone-rig.html`;
        browser = await launchChromiumSession(url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-scroll-bone-rig-',
          matchUrlPrefix: fixtureServer.baseUrl,
          waitForComplete: true,
          commandTimeoutMs: 20000,
          initialViewport: { width: 1280, height: 800 },
        });

        await waitForApp(
          browser,
          `Boolean(window.__FOLIO_BONE_RIG__) && window.__FOLIO_BONE_RIG__.getActiveScopeCount() === 1`,
          'scroll-driven Bone Rig runtime mounted',
        );
        await waitForApp(
          browser,
          'document.documentElement.scrollHeight > window.innerHeight + 100',
          'scroll fixture exposes a real page scroll range',
        );
        await delay(180);
        const initial = await browser.evaluate(
          `document.querySelector('[data-folio-id="scroll-bone-arm"]')?.style.transform || ''`,
        );

        await browser.evaluate('window.scrollTo(0, 800)');
        await waitForApp(
          browser,
          `(document.querySelector('[data-folio-id="scroll-bone-arm"]')?.style.transform || '').includes('rotate(30deg)')`,
          'Bone Rig reached the 50% scroll pose',
        );

        const midpoint = await browser.evaluate(
          `document.querySelector('[data-folio-id="scroll-bone-arm"]')?.style.transform || ''`,
        );
        await browser.evaluate('window.scrollTo(0, 0)');
        await waitForApp(
          browser,
          `(document.querySelector('[data-folio-id="scroll-bone-arm"]')?.style.transform || '') === ${JSON.stringify(initial)}`,
          'Bone Rig returned to its initial pose after reverse scrolling',
        );
        const reversed = await browser.evaluate(
          `document.querySelector('[data-folio-id="scroll-bone-arm"]')?.style.transform || ''`,
        );

        expect(midpoint).toContain('rotate(30deg)');
        expect(reversed).toBe(initial);
        expect(browser.consoleErrors ?? []).toEqual([]);
        expect(browser.pageErrors ?? []).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    30_000,
  );

  it(
    'deforms vector PathNode anchors in standalone HTML export with the shared Bone Rig FK runtime',
    async () => {
      let browser;
      try {
        const url = `${fixtureServer.baseUrl}/standalone-path-skin.html`;
        browser = await launchChromiumSession(url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-path-skin-export-',
          matchUrlPrefix: fixtureServer.baseUrl,
          waitForComplete: true,
          commandTimeoutMs: 20000,
          initialViewport: { width: 1280, height: 800 },
        });

        await delay(250);
        const runtimeStatus = await browser.evaluate(`(() => ({
          readyState: document.readyState,
          hasRuntime: Boolean(window.__FOLIO_BONE_RIG__),
          scopeCount: window.__FOLIO_BONE_RIG__ ? window.__FOLIO_BONE_RIG__.getActiveScopeCount() : null,
          hasPayloadMarker: Array.from(document.scripts).some((script) => script.textContent.includes('FOLIO_BONE_RIG_META:scopes=1')),
          hasSkinSvgMarker: Boolean(document.querySelector('[data-folio-path-skin-main]')),
          pageCount: document.querySelectorAll('main[data-folio-page]').length,
        }))()`);
        expect(runtimeStatus.hasRuntime, JSON.stringify({
          ...runtimeStatus,
          pageErrors: browser.pageErrors ?? [],
          consoleErrors: browser.consoleErrors ?? [],
        })).toBe(true);
        expect(runtimeStatus.scopeCount).toBe(1);

        const result = await browser.evaluate(`(() => {
          const wrapper = document.querySelector('[data-folio-id="skin-body"]');
          const path = wrapper && wrapper.querySelector('[data-folio-path-skin-main]');
          const before = path ? path.getAttribute('d') : '';
          // Drive the real Morph script at a deterministic sample. The Morph runtime
          // writes its sampled M/C/Z source into the skinning bridge before FK deforms it.
          document.dispatchEvent(new CustomEvent('folio-scroll-progress', {
            detail: { clipId: 'skin-path-morph', progress: 0.5, timeMs: 500 },
          }));
          const morphSource = path ? path.__folioPathSkinSourceD || '' : '';
          // Model the two live path geometries produced by Morph cross-fade. The
          // skin runtime must deform each SVG node independently using its own D.
          const fadeClone = path ? path.cloneNode(false) : null;
          if (fadeClone) {
            fadeClone.removeAttribute('data-folio-morph-path');
            fadeClone.setAttribute('data-folio-morph-fade', 'true');
            const fadeTokens = morphSource.trim().split(' ');
            const firstSegmentCommand = fadeTokens.findIndex((token) => token === 'L' || token === 'C');
            const firstWeightedAnchorX = firstSegmentCommand
              + (fadeTokens[firstSegmentCommand] === 'C' ? 5 : 1);
            if (firstSegmentCommand < 0 || !Number.isFinite(Number(fadeTokens[firstWeightedAnchorX]))) {
              throw new Error('Morph fixture did not expose the first weighted PathNode anchor.');
            }
            fadeTokens[firstWeightedAnchorX] = String(Number(fadeTokens[firstWeightedAnchorX]) + 8);
            const fadeSourceD = fadeTokens.join(' ');
            if (fadeSourceD === morphSource) throw new Error('Morph cross-fade fixture must use distinct source geometry.');
            fadeClone.__folioPathSkinSourceD = fadeSourceD;
            path.__folioSmMorphFade = { clone: fadeClone, originalOpacity: '' };
            path.parentNode.insertBefore(fadeClone, path.nextSibling);
          }
          const fadeSource = fadeClone ? fadeClone.__folioPathSkinSourceD : '';
          window.__FOLIO_BONE_RIG__.setTime(500);
          const after = path ? path.getAttribute('d') : '';
          const fadeAfter = fadeClone ? fadeClone.getAttribute('d') : '';
          return {
            before,
            morphSource,
            after,
            fadeSource,
            fadeAfter,
            activeScopeCount: window.__FOLIO_BONE_RIG__.getActiveScopeCount(),
            hasCompiledSkin: Boolean(document.querySelector('[data-folio-path-skin-main]')),
          };
        })()`);

        expect(result.activeScopeCount).toBe(1);
        expect(result.hasCompiledSkin).toBe(true);
        expect(result.before).not.toBe('');
        expect(result.morphSource).not.toBe('');
        expect(result.morphSource).not.toBe(result.before);
        expect(result.after).not.toBe(result.morphSource);
        expect(result.fadeSource).not.toBe('');
        expect(result.fadeSource).not.toBe(result.morphSource);
        expect(result.fadeAfter).not.toBe(result.fadeSource);
        expect(result.fadeAfter).not.toBe(result.after);
        expect(result.after).not.toContain('110 100');
        expect(browser.consoleErrors ?? []).toEqual([]);
        expect(browser.pageErrors ?? []).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    30_000,
  );

  it(
    'composes multiple page State Machine bone layers before one Path Skin pass in Chromium',
    async () => {
      let browser;
      try {
        const url = `${fixtureServer.baseUrl}/layered-path-skin.html`;
        browser = await launchChromiumSession(url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-layered-path-skin-',
          matchUrlPrefix: fixtureServer.baseUrl,
          waitForComplete: true,
          commandTimeoutMs: 20000,
          initialViewport: { width: 1280, height: 800 },
        });

        await waitForApp(
          browser,
          `Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2`,
          'two page State Machine layers mounted',
        );

        const result = await browser.evaluate(`(() => {
          const wrapper = document.querySelector('[data-folio-id="layered-skin-body"]');
          const path = wrapper && wrapper.querySelector('[data-folio-path-skin-main]');
          const before = path ? path.getAttribute('d') : '';
          window.__FOLIO_SM__.step(250);
          const after = path ? path.getAttribute('d') : '';
          const snapshots = window.__FOLIO_SM__.getSnapshots();
          return {
            snapshotCount: snapshots.length,
            hasStandaloneRig: Boolean(window.__FOLIO_BONE_RIG__),
            before,
            after,
            hasPathMarker: Boolean(path),
          };
        })()`);

        expect(result.snapshotCount).toBe(2);
        expect(result.hasStandaloneRig).toBe(false);
        expect(result.hasPathMarker).toBe(true);
        expect(result.before).not.toBe('');
        expect(result.after).not.toBe(result.before);
        expect(browser.consoleErrors ?? []).toEqual([]);
        expect(browser.pageErrors ?? []).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    30_000,
  );

  it(
    'executes Component Instance State Machine Pre-FK Bone Cross-Fade in Chromium with per-instance isolation and sole-orchestrator precedence',
    async () => {
      let browser;
      try {
        const url = `${fixtureServer.baseUrl}/component-sm-prefk.html`;
        browser = await launchChromiumSession(url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-rig-sm-prefk-',
          matchUrlPrefix: fixtureServer.baseUrl,
          waitForComplete: true,
          commandTimeoutMs: 20000,
          initialViewport: { width: 1280, height: 800 },
        });

        await waitForApp(
          browser,
          `Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2`,
          'window.__FOLIO_SM__ mounted with 2 component instances',
        );

        const result = await browser.evaluate(`(() => {
          const hasStandaloneRig = Boolean(window.__FOLIO_BONE_RIG__);
          const snaps = window.__FOLIO_SM__.getSnapshots();
          const lowerA = document.querySelector('[data-folio-id="inst-bot-a__comp-lower"]');
          const lowerB = document.querySelector('[data-folio-id="inst-bot-b__comp-lower"]');
          const bodyA = document.querySelector('[data-folio-id="inst-bot-a__comp-body"]');
          const bodyB = document.querySelector('[data-folio-id="inst-bot-b__comp-body"]');
          const bodyPathA = bodyA?.querySelector('[data-folio-path-skin-main]');
          const bodyPathB = bodyB?.querySelector('[data-folio-path-skin-main]');
          const bodyBeforeA = bodyPathA?.getAttribute('d') || '';
          const bodyBeforeB = bodyPathB?.getAttribute('d') || '';
          // Trigger ONLY Instance A after both path geometries have been captured at rest.
          window.__FOLIO_SM__.fireTrigger('sm-bot-arm', 'raise', 'inst-bot-a');
          for (let i = 0; i < 4; i++) {
            window.__FOLIO_SM__.step(50);
          }
          const matA = lowerA ? getComputedStyle(lowerA).transform : '';
          const matB = lowerB ? getComputedStyle(lowerB).transform : '';
          return {
            hasStandaloneRig,
            scopeKeys: snaps.map((s) => s.scopeKey),
            inlineA: lowerA?.style.transform || '',
            inlineB: lowerB?.style.transform || '',
            computedA: matA,
            computedB: matB,
            bodyBeforeA,
            bodyBeforeB,
            bodyAfterA: bodyPathA?.getAttribute('d') || '',
            bodyAfterB: bodyPathB?.getAttribute('d') || '',
            hasBodyA: Boolean(bodyPathA),
            hasBodyB: Boolean(bodyPathB),
          };
        })()`);

        // Sole orchestrator precedence: standalone bone rig runtime must NOT be emitted when all rigs are owned by State Machines
        expect(result.hasStandaloneRig).toBe(false);
        expect(result.scopeKeys).toHaveLength(2);
        // Instance A midpoint (alpha=0.5 of 0->90 deg): exact 45deg pre-FK arc rotation
        expect(result.inlineA).toContain('rotate(45deg)');
        expect(result.computedA).toMatch(/^matrix\(0\.707/);
        // Instance B remains strictly isolated at rest
        expect(result.inlineB).not.toContain('rotate(45deg)');
        expect(result.computedB === 'none' || /^matrix\(1,\s*0,\s*0,\s*1,\s*0,\s*0\)$/.test(result.computedB)).toBe(true);
        expect(result.hasBodyA).toBe(true);
        expect(result.hasBodyB).toBe(true);
        expect(result.bodyBeforeA).not.toBe('');
        expect(result.bodyBeforeB).not.toBe('');
        expect(result.bodyAfterA).not.toBe(result.bodyBeforeA);
        expect(result.bodyAfterB).toBe(result.bodyBeforeB);
        expect(browser.consoleErrors ?? []).toEqual([]);
        expect(browser.pageErrors ?? []).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    30_000,
  );

  it(
    'authors a Page Bone Rig + keyframes in Folio Studio and verifies React TSX useFolioBoneRig.ts, HTML/CSS script file, and Live Preview iframe runtime',
    async () => {
      let browser;
      try {
        browser = await launchChromiumSession(viteServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-rig-studio-e2e-',
          matchUrlPrefix: viteServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && Boolean(document.querySelector('[data-testid="main-canvas-rig-mode-btn"]'))`,
          'Folio Studio hydrated',
        );

        await browser.evaluate(`(() => {
          window.__folioBoneExportErrors = [];
          window.addEventListener('error', (e) => window.__folioBoneExportErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioBoneExportErrors.push(String(e.reason || e)));
        })()`);

        // 1. Enter Page Rig Mode and create a root bone
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="tool-rack-btn-bone-create"]'))`,
          'Bone Create tool ready',
        );
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await waitForApp(browser, `Boolean(document.querySelector('[data-testid="rig-tool-options-bar"]'))`, 'Rig options bar');

        const dragPos = await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const box = svg.getBoundingClientRect();
          return { x: box.left + box.width * 0.35, y: box.top + box.height * 0.45 };
        })()`);
        await dragMouse(browser, dragPos.x, dragPos.y, dragPos.x + 110, dragPos.y, 8);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 1`,
          'Root bone created on Main Canvas',
        );

        // 2. Bind an existing starter layer to the root bone via Bone Bind tool
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-bind"]').click()`);
        await delay(100);
        const targetPos = await browser.evaluate(`(() => {
          const nodeEl = document.querySelector('svg.artboard [data-node-id]');
          const box = nodeEl.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        })()`);
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: targetPos.x, y: targetPos.y, button: 'none', buttons: 0 });
        await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: targetPos.x, y: targetPos.y, button: 'left', buttons: 1, clickCount: 1 });
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: targetPos.x, y: targetPos.y, button: 'left', buttons: 0, clickCount: 1 });
        await delay(150);

        // 3. Record initial rig keyframe
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-record-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length >= 1`,
          'Bone keyframe recorded on Page timeline',
        );

        // 4. Open Code & Preview Studio -> verify HTML/CSS script file, React TSX useFolioBoneRig.ts, and Live Preview iframe runtime
        await browser.evaluate(`document.querySelector('button[aria-label="Open Code & Preview Studio"]').click()`);
        await waitForApp(browser, `Boolean(document.querySelector('.code-studio-header'))`, 'Code & Preview Studio opened');

        await waitForApp(
          browser,
          `document.body.textContent.includes('folio-bone-rig-')`,
          'HTML/CSS compiler emitted generated bone rig script file',
        );

        // Switch to React TSX
        await browser.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll('.code-studio-header button')).find((b) => b.textContent.trim() === 'React TSX');
          btn.click();
        })()`);
        await waitForApp(
          browser,
          `document.body.textContent.includes('useFolioBoneRig.ts') && document.body.textContent.includes('useFolioBoneRig(FOLIO_BONE_RIGS)')`,
          'React TSX compiler emitted useFolioBoneRig.ts and page hook call',
        );

        // Confirm no stale "unsupported" bone warning banner in React TSX view
        const hasStaleUnsupportedWarning = await browser.evaluate(
          `document.body.textContent.includes('Bone Animation is not supported')`,
        );
        expect(hasStaleUnsupportedWarning).toBe(false);

        // Switch to Split view -> inspect Live Preview iframe srcdoc
        await browser.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll('.code-studio-header button')).find((b) => b.textContent.trim() === 'Split');
          btn.click();
        })()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('iframe.live-preview-iframe')?.getAttribute('srcdoc')?.includes('window.__FOLIO_BONE_RIG__'))`,
          'Live Preview iframe srcdoc includes window.__FOLIO_BONE_RIG__ runtime',
        );

        const runtimeErrors = await browser.evaluate(`window.__folioBoneExportErrors || []`);
        expect(runtimeErrors).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    60_000,
  );
});
