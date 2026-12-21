import http from 'node:http';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';
import { createEmptyDocument, createInitialProject, createRectNode } from '../src/core/document/factory.ts';
import { createCharacterControllerPresetBundle } from '../src/app/workspace/nodeLogic/characterControllerPreset.ts';
import { buildComponentDefinitionFromNodes } from '../src/core/document/components.ts';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler.ts';
import { compileFolioProject } from '../src/engines/codegen/index.ts';
import { DEFAULT_CHARACTER_PHYSICS_CONFIG } from '../src/engines/physics/characterPhysics.ts';

const chromium = findChromium();
let fixtureServer = null;
let fixtureUrl = null;


async function startCompiledExportServer(files) {
  const filesByPath = new Map(
    files.map((file) => ['/' + file.path, file]),
  );
  const server = http.createServer((req, res) => {
    const requestPath = (req.url || '/').split('?')[0];
    const file = filesByPath.get(requestPath);
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const contentType = file.language === 'html'
      ? 'text/html; charset=utf-8'
      : file.language === 'css'
        ? 'text/css; charset=utf-8'
        : file.language === 'js'
          ? 'text/javascript; charset=utf-8'
          : 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(file.content);
  });

  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Compiled export fixture server did not expose a port.');
  }
  return {
    baseUrl: 'http://127.0.0.1:' + address.port,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
  };
}


function hasOfficialReactDomTestRuntime() {
  const modulesRoot = process.env.FOLIO_REACT_DOM_NODE_MODULES;
  return Boolean(
    modulesRoot
    && existsSync(join(modulesRoot, 'react', 'index.js'))
    && existsSync(join(modulesRoot, 'react-dom', 'client.js')),
  );
}

async function startReactDomExportServer(files) {
  const modulesRoot = process.env.FOLIO_REACT_DOM_NODE_MODULES;
  if (!hasOfficialReactDomTestRuntime()) {
    throw new Error(
      'Official React DOM test runtime is missing. Set FOLIO_REACT_DOM_NODE_MODULES to an isolated node_modules directory containing react and react-dom.',
    );
  }

  const root = await mkdtemp(join(process.cwd(), '.folio-react-dom-export-'));
  let server = null;
  try {
    const sourceFiles = files.filter((file) => file.path.startsWith('src/'));
    if (!sourceFiles.some((file) => file.path === 'src/App.tsx')) {
      throw new Error('React export is missing src/App.tsx.');
    }
    for (const file of sourceFiles) {
      const target = join(root, file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content, 'utf8');
    }
    await writeFile(join(root, 'package.json'), JSON.stringify({
      private: true,
      type: 'module',
    }), 'utf8');
    await writeFile(join(root, 'index.html'), [
      '<!doctype html>',
      '<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>FOLIO Official React DOM Export E2E</title></head>',
      '<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
    ].join('\n'), 'utf8');
    await writeFile(join(root, 'src/main.tsx'), [
      "import React from 'react';",
      "import { createRoot } from 'react-dom/client';",
      "import { App } from './App';",
      "const element = document.getElementById('root');",
      "if (!element) throw new Error('React export mount root is missing.');",
      "const root = createRoot(element);",
      "window.__FOLIO_REACT_RUNTIME__ = { reactVersion: React.version, renderer: 'react-dom' };",
      "root.render(React.createElement(App, {}));",
      '',
    ].join('\n'), 'utf8');

    server = await createViteServer({
      configFile: false,
      root,
      base: '/',
      mode: 'test',
      logLevel: 'error',
      clearScreen: false,
      esbuild: { jsx: 'automatic', jsxImportSource: 'react' },
      resolve: {
        alias: [
          { find: /^react$/, replacement: join(modulesRoot, 'react', 'index.js') },
          { find: /^react\/jsx-runtime$/, replacement: join(modulesRoot, 'react', 'jsx-runtime.js') },
          { find: /^react\/jsx-dev-runtime$/, replacement: join(modulesRoot, 'react', 'jsx-dev-runtime.js') },
          { find: /^react-dom\/client$/, replacement: join(modulesRoot, 'react-dom', 'client.js') },
        ],
        dedupe: ['react', 'react-dom'],
      },
      optimizeDeps: {
        include: ['react', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
      },
      server: {
        fs: { allow: [root, modulesRoot] },
        host: '127.0.0.1',
        port: 0,
        strictPort: false,
        open: false,
      },
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') {
      throw new Error('Official React DOM export Vite server did not expose a port.');
    }
    const url = 'http://127.0.0.1:' + address.port + '/';
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const response = await fetch(url);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        // Vite is still starting.
      }
      await new Promise((resolveReady) => setTimeout(resolveReady, 50));
    }
    if (!ready) throw new Error('Official React DOM export Vite server did not become ready.');
    return {
      url,
      close: async () => {
        await server?.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await server?.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

async function startPreactCompatReactExportServer(files) {
  const root = await mkdtemp(join(process.cwd(), '.folio-react-export-'));
  let server = null;
  try {
    const sourceFiles = files.filter((file) => file.path.startsWith('src/'));
    if (!sourceFiles.some((file) => file.path === 'src/App.tsx')) {
      throw new Error('React export is missing src/App.tsx.');
    }
    for (const file of sourceFiles) {
      const target = join(root, file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content, 'utf8');
    }
    await writeFile(join(root, 'package.json'), JSON.stringify({
      private: true,
      type: 'module',
    }), 'utf8');
    await writeFile(join(root, 'index.html'), [
      '<!doctype html>',
      '<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>FOLIO React Export E2E</title></head>',
      '<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
    ].join('\n'), 'utf8');
    await writeFile(join(root, 'src/main.tsx'), [
      "import { h, render } from 'preact';",
      "import { App } from './App';",
      "const root = document.getElementById('root');",
      "if (!root) throw new Error('React export mount root is missing.');",
      'render(h(App, {}), root);',
      '',
    ].join('\n'), 'utf8');

    server = await createViteServer({
      configFile: resolve(process.cwd(), 'vite.config.ts'),
      root,
      base: '/',
      mode: 'test',
      logLevel: 'error',
      clearScreen: false,
      server: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') {
      throw new Error('Compiled React export Vite server did not expose a port.');
    }
    const url = 'http://127.0.0.1:' + address.port + '/';
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const response = await fetch(url);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        // Vite is still starting.
      }
      await new Promise((resolveReady) => setTimeout(resolveReady, 50));
    }
    if (!ready) throw new Error('Compiled React export Vite server did not become ready.');
    return {
      url,
      close: async () => {
        await server?.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await server?.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

function buildCharacterPhysicsHtml(options = {}) {
  const base = createInitialProject('Character Physics Runtime Browser E2E');
  const page = base.pages[0];
  const hero = {
    ...createRectNode(0),
    id: 'physics-hero',
    name: 'Physics Hero One',
    x: 220,
    y: 168,
    width: 40,
    height: 64,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 1 },
  };
  const secondHero = {
    ...createRectNode(2),
    id: 'physics-hero-two',
    name: 'Physics Hero Two',
    x: options.surfaceComparison ? 980 : 580,
    y: 168,
    width: 40,
    height: 64,
    style: { fill: '#a78bfa', stroke: '#0f172a', strokeWidth: 1 },
  };
  const platform = {
    ...createRectNode(1),
    id: 'physics-platform',
    name: 'Physics Platform',
    x: 0,
    y: 400,
    width: page.document.width,
    height: 40,
    physicsCollider: true,
    physicsColliderMoving: !options.customTerrain && !options.sensor,
    ...(options.sensor ? { physicsColliderSensor: true } : {}),
    ...(options.customTerrain ? {
      physicsColliderTerrain: [
        { x: 0, y: 0.9 },
        { x: 0.25, y: 0.1 },
        { x: 0.55, y: 0.85 },
        { x: 1, y: 0.55 },
      ],
      ...(options.smoothTerrain ? { physicsColliderTerrainMode: 'smooth' } : {}),
    } : {}),
    style: { fill: '#475569', stroke: '#0f172a', strokeWidth: 1 },
  };
  const physicsPlatforms = options.surfaceComparison
    ? [
        { ...platform, id: 'physics-platform-ice', name: 'Ice Surface', width: 720, physicsColliderMoving: false, physicsColliderMaterial: 'ice' },
        { ...platform, id: 'physics-platform-mud', name: 'Mud Surface', x: 720, width: 720, physicsColliderMoving: false, physicsColliderMaterial: 'mud' },
      ]
    : [platform];
  const makeRig = (id, name, rootX, targetNode) => ({
    id,
    name,
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: rootX, y: 200 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 32 },
      joint: { type: 'fixed' },
      capabilities: {},
    }],
    bindings: [{
      id: id + '-binding',
      kind: 'rigid',
      boneId: 'root',
      targetNodeId: targetNode.id,
      offsetX: 0,
      offsetY: 0,
      rotationOffsetDeg: 0,
      inheritScale: true,
      bindWidth: targetNode.width,
      bindHeight: targetNode.height,
    }],
  });
  const firstRig = makeRig('physics-browser-rig-one', 'Physics Browser Rig One', 240, hero);
  const secondRig = makeRig('physics-browser-rig-two', 'Physics Browser Rig Two', options.surfaceComparison ? 1000 : 600, secondHero);
  const pageWithPhysics = {
    ...page,
    document: {
      ...page.document,
      nodes: [hero, secondHero, ...physicsPlatforms],
      rigs: [firstRig, secondRig],
    },
  };
  const projectWithoutController = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithPhysics : candidate),
  };
  const controller = createCharacterControllerPresetBundle(projectWithoutController, pageWithPhysics);
  const makeMachine = (id, name, rigId, priority, keyBindings) => ({
    ...controller.stateMachine,
    id,
    name,
    layer: { weight: 1, priority },
    characterPhysics: {
      enabled: true,
      rigId,
      keyBindings,
      ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
      body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
    },
  });
  const firstMachine = makeMachine(
    'physics-controller-one',
    'Character Controller Player One',
    firstRig.id,
    0,
    { left: 'a', right: 'd', run: 'shift', jump: 'space', crouch: 'c', attack: 'f', dash: 'e', hurt: 'h', die: 'x' },
  );
  const secondMachine = makeMachine(
    'physics-controller-two',
    'Character Controller Player Two',
    secondRig.id,
    1,
    { left: 'j', right: 'l', run: 'g', jump: 'i', crouch: 'k', attack: 'o', dash: 'p', hurt: 'u', die: 'y' },
  );
  const project = {
    ...projectWithoutController,
    stateMachines: [firstMachine, secondMachine],
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}


function buildCharacterSecondaryMotionHtml() {
  const base = createInitialProject('Character Physics + Secondary Motion Browser E2E');
  const page = base.pages[0];
  const hero = {
    ...createRectNode(0),
    id: 'secondary-motion-hero',
    name: 'Secondary Motion Hero',
    x: 220,
    y: 168,
    width: 40,
    height: 64,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 1 },
  };
  const hair = {
    ...createRectNode(1),
    id: 'secondary-motion-hair',
    name: 'Secondary Motion Hair',
    x: 262,
    y: 206,
    width: 18,
    height: 42,
    style: { fill: '#a78bfa', stroke: '#0f172a', strokeWidth: 1 },
  };
  const platform = {
    ...createRectNode(2),
    id: 'physics-secondary-platform',
    name: 'Physics Secondary Platform',
    x: 0,
    y: 400,
    width: page.document.width,
    height: 40,
    physicsCollider: true,
    physicsColliderMoving: false,
    style: { fill: '#475569', stroke: '#0f172a', strokeWidth: 1 },
  };
  const springConfig = {
    stiffness: 180,
    damping: 20,
    inertiaSeconds: 0.08,
    linearInertiaSeconds: 0.18,
    maxAngleDeg: 42,
  };
  const rig = {
    id: 'secondary-motion-browser-rig',
    name: 'Secondary Motion Browser Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 240, y: 200 },
    bones: [
      {
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 32 },
        joint: { type: 'fixed' },
        capabilities: { rigid: true },
      },
      {
        id: 'hair-mid',
        name: 'Hair Mid',
        parentBoneId: 'root',
        attachRatio: 0.9,
        restPose: { x: 0, y: 0, rotationDeg: 90, length: 26 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, elasticSpring: true },
        secondaryMotion: springConfig,
      },
      {
        id: 'hair-tip',
        name: 'Hair Tip',
        parentBoneId: 'hair-mid',
        attachRatio: 1,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 22 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, elasticSpring: true },
        secondaryMotion: {
          ...springConfig,
          stiffness: 150,
          damping: 18,
          linearInertiaSeconds: 0.22,
        },
      },
    ],
    bindings: [
      {
        id: 'secondary-motion-root-binding',
        kind: 'rigid',
        boneId: 'root',
        targetNodeId: hero.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: hero.width,
        bindHeight: hero.height,
      },
      {
        id: 'secondary-motion-hair-binding',
        kind: 'rigid',
        boneId: 'hair-tip',
        targetNodeId: hair.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: hair.width,
        bindHeight: hair.height,
      },
    ],
  };
  const pageWithPhysics = {
    ...page,
    document: {
      ...page.document,
      nodes: [hero, hair, platform],
      rigs: [rig],
    },
  };
  const projectWithoutController = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithPhysics : candidate),
  };
  const preset = createCharacterControllerPresetBundle(projectWithoutController, pageWithPhysics);
  const machine = {
    ...preset.stateMachine,
    id: 'secondary-motion-browser-controller',
    name: 'Character Controller · Secondary Motion E2E',
    characterPhysics: {
      enabled: true,
      rigId: rig.id,
      ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
      body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
      keyBindings: {
        left: 'a',
        right: 'd',
        run: 'shift',
        jump: 'space',
        crouch: 'c',
      },
    },
  };

  return buildLivePreviewHtml({
    ...projectWithoutController,
    stateMachines: [machine],
  }, { pageId: page.id });
}



const COMPONENT_CHARACTER_RIGHT_KEYS = Object.freeze([
  // Avoid collisions with shared/default actions and the second instance's
  // remapped left/jump keys so each input exercises movement only.
  'd', 'l', 'b', 'g', 'm', 'n', 'o', 'p', 'q', 'r', 't', 'u', 'v', 'z', '1', '2',
]);

function createComponentCharacterPhysicsProject(options = {}) {
  const base = createInitialProject('Component Character Physics Runtime Browser E2E');
  const page = base.pages[0];
  const masterHero = {
    ...createRectNode(0),
    id: 'component-physics-hero',
    name: 'Component Physics Hero',
    x: 0,
    y: 0,
    width: 40,
    height: 64,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 1 },
  };
  const masterHair = {
    ...createRectNode(1),
    id: 'component-physics-hair',
    name: 'Component Physics Hair',
    x: 10,
    y: 18,
    width: 18,
    height: 34,
    style: { fill: '#a78bfa', stroke: '#0f172a', strokeWidth: 1 },
  };
  const componentRig = {
    id: 'component-physics-rig',
    name: 'Component Physics Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 20, y: 32 },
    bones: [
      {
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 32 },
        joint: { type: 'fixed' },
        capabilities: {},
      },
      {
        id: 'hair-mid',
        name: 'Hair Mid',
        parentBoneId: 'root',
        attachRatio: 1,
        restPose: { x: 0, y: 0, rotationDeg: 90, length: 26 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, elasticSpring: true },
        secondaryMotion: { stiffness: 180, damping: 20, inertiaSeconds: 0.08, linearInertiaSeconds: 0.18, maxAngleDeg: 42 },
      },
      {
        id: 'hair-tip',
        name: 'Hair Tip',
        parentBoneId: 'hair-mid',
        attachRatio: 1,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 22 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, elasticSpring: true },
        secondaryMotion: { stiffness: 150, damping: 18, inertiaSeconds: 0.08, linearInertiaSeconds: 0.22, maxAngleDeg: 42 },
      },
    ],
    bindings: [
      {
        id: 'component-physics-binding',
        kind: 'rigid',
        boneId: 'root',
        targetNodeId: masterHero.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: masterHero.width,
        bindHeight: masterHero.height,
      },
      {
        id: 'component-physics-hair-binding',
        kind: 'rigid',
        boneId: 'hair-tip',
        targetNodeId: masterHair.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: masterHair.width,
        bindHeight: masterHair.height,
      },
    ],
  };
  const pageForPreset = {
    ...page,
    document: { ...page.document, nodes: [masterHero, masterHair], rigs: [componentRig] },
  };
  const projectForPreset = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageForPreset : candidate),
  };
  const preset = createCharacterControllerPresetBundle(projectForPreset, pageForPreset);
  const baseComponent = buildComponentDefinitionFromNodes(
    [masterHero, masterHair],
    [masterHero.id, masterHair.id],
    'Physics Player',
    { id: 'component-physics-player' },
  );
  if (!baseComponent) throw new Error('Could not build the Character Physics component fixture.');
  const component = {
    ...baseComponent,
    document: { ...baseComponent.document, rigs: [componentRig] },
    stateMachines: [{
      ...preset.stateMachine,
      id: 'component-physics-controller',
      name: 'Character Controller · Component',
      pageId: 'component-master',
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        rigId: componentRig.id,
        body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
        keyBindings: {
          left: 'a',
          right: 'd',
          run: 'shift',
          jump: 'space',
          crouch: 'c',
          attack: 'f',
          dash: 'e',
          hurt: 'h',
          die: 'x',
        },
      },
    }],
  };
  const actorCount = options.actorCount ?? 2;
  if (!Number.isInteger(actorCount) || actorCount < 1 || actorCount > 16) {
    throw new Error('Component Character Physics fixture actorCount must be an integer from 1 to 16.');
  }
  const instances = Array.from({ length: actorCount }, (_, index) => {
    const x = actorCount === 1
      ? 140
      : actorCount === 2
        ? (index === 0 ? 140 : 560)
        : 80 + (index * (page.document.width - 160)) / (actorCount - 1);
    return {
      ...createRectNode(index),
      id: index === 0 ? 'component-player-one' : index === 1 ? 'component-player-two' : `component-player-${index + 1}`,
      name: `Component Player ${index + 1}`,
      type: 'component-instance',
      componentId: component.id,
      overrides: {},
      x,
      y: 100,
      width: 80,
      height: 128,
      characterPhysicsKeyBindings: {
        left: index === 1 ? 'j' : 'a',
        right: COMPONENT_CHARACTER_RIGHT_KEYS[index],
        jump: index === 1 ? 'i' : 'space',
      },
    };
  });
  const platform = {
    ...createRectNode(1),
    id: 'component-physics-platform',
    name: 'Component Physics Platform',
    x: 0,
    y: 420,
    width: page.document.width,
    height: 40,
    physicsCollider: true,
    ...(options.sensor ? { physicsColliderSensor: true } : {}),
    style: { fill: '#475569', stroke: '#0f172a', strokeWidth: 1 },
  };
  const pageWithInstances = {
    ...page,
    document: { ...page.document, nodes: [...instances, platform] },
  };
  const project = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithInstances : candidate),
    components: [component],
    stateMachines: [],
  };
  return { project, pageId: page.id };
}


function createComponentStateMachineReactExportProject() {
  const base = createInitialProject('Component State Machine React Export Browser E2E');
  const page = base.pages[0];
  const createdAt = '2026-12-21T00:00:00.000Z';
  const badgeRect = {
    ...createRectNode(0),
    id: 'react-export-state-machine-badge',
    name: 'React Export State Machine Badge',
    x: 0,
    y: 0,
    width: 80,
    height: 40,
    opacity: 1,
    style: { fill: '#10b981', stroke: 'transparent', strokeWidth: 0, radius: 8 },
  };
  const clipOff = {
    id: 'clip-react-export-badge-off',
    name: 'Badge Off',
    pageId: 'component',
    durationMs: 500,
    loop: false,
    autoplay: false,
    createdAt,
    updatedAt: createdAt,
    tracks: [{
      id: 'track-react-export-badge-off',
      targetNodeId: badgeRect.id,
      property: 'opacity',
      keyframes: [{ id: 'key-react-export-badge-off', timeMs: 0, value: 0.5, easing: 'linear' }],
    }],
  };
  const clipOn = {
    id: 'clip-react-export-badge-on',
    name: 'Badge On',
    pageId: 'component',
    durationMs: 500,
    loop: false,
    autoplay: false,
    createdAt,
    updatedAt: createdAt,
    tracks: [{
      id: 'track-react-export-badge-on',
      targetNodeId: badgeRect.id,
      property: 'opacity',
      keyframes: [{ id: 'key-react-export-badge-on', timeMs: 0, value: 1, easing: 'linear' }],
    }],
  };
  const stateMachine = {
    id: 'sm-react-export-badge',
    schemaVersion: 1,
    name: 'Export Badge Toggle',
    pageId: 'component',
    enabled: true,
    exitBehavior: 'hold-last-pose',
    createdAt,
    updatedAt: createdAt,
    parameters: [{ id: 'parameter-lit', name: 'lit', type: 'boolean', defaultValue: false }],
    states: [
      { id: 'state-off', name: 'Off', clipId: clipOff.id, playbackMode: 'hold', speed: 1 },
      { id: 'state-on', name: 'On', clipId: clipOn.id, playbackMode: 'hold', speed: 1 },
    ],
    defaultStateId: 'state-off',
    transitions: [
      {
        id: 'transition-badge-on',
        fromStateId: 'state-off',
        toStateId: 'state-on',
        conditions: [{ id: 'condition-badge-on', parameterId: 'parameter-lit', op: 'isTrue' }],
        durationMs: 0,
        easing: 'linear',
        hasExitTime: false,
        priority: 5,
        interruptionPolicy: 'any',
      },
      {
        id: 'transition-badge-off',
        fromStateId: 'state-on',
        toStateId: 'state-off',
        conditions: [{ id: 'condition-badge-off', parameterId: 'parameter-lit', op: 'isFalse' }],
        durationMs: 0,
        easing: 'linear',
        hasExitTime: false,
        priority: 5,
        interruptionPolicy: 'any',
      },
    ],
  };
  const component = {
    id: 'component-react-export-badge',
    name: 'React Export Badge',
    scope: 'global',
    createdAt,
    updatedAt: createdAt,
    document: {
      ...createEmptyDocument('React Export Badge'),
      width: 80,
      height: 40,
      nodes: [badgeRect],
    },
    animations: [clipOff, clipOn],
    stateMachines: [stateMachine],
  };
  const createInstance = (id, x) => ({
    id,
    type: 'component-instance',
    name: id,
    parentId: null,
    componentId: component.id,
    x,
    y: 240,
    width: 80,
    height: 40,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    overrides: {},
  });
  const updatedPage = {
    ...page,
    document: {
      ...page.document,
      nodes: [createInstance('instance-a', 40), createInstance('instance-b', 160)],
    },
  };
  return {
    project: {
      ...base,
      pages: [updatedPage],
      components: [component],
      animations: [],
      stateMachines: [],
    },
    pageId: updatedPage.id,
  };
}

function buildComponentCharacterPhysicsHtml(options = {}) {
  const { project, pageId } = createComponentCharacterPhysicsProject(options);
  return buildLivePreviewHtml(project, { pageId });
}

function buildComponentConstraintRuntimeHtml(kind) {
  const base = createInitialProject('Component Constraint Runtime Browser E2E');
  const page = base.pages[0];
  const body = {
    ...createRectNode(0),
    id: 'constraint-body',
    name: 'Constraint Body',
    x: 0,
    y: 30,
    width: 60,
    height: 24,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 1 },
  };
  const tip = {
    ...createRectNode(1),
    id: 'constraint-tip',
    name: 'Constraint Tip',
    x: 60,
    y: 44,
    width: 40,
    height: 12,
    style: { fill: '#a78bfa', stroke: '#0f172a', strokeWidth: 1 },
  };
  const rig = {
    id: 'constraint-component-rig',
    name: 'Constraint Component Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 20, y: 50 },
    bones: [
      {
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 60 },
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true },
      },
      {
        id: 'tip',
        name: 'Tip',
        parentBoneId: 'root',
        attachRatio: 1,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true },
      },
    ],
    bindings: [
      {
        id: 'constraint-body-binding',
        kind: 'rigid',
        boneId: 'root',
        targetNodeId: body.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: body.width,
        bindHeight: body.height,
      },
      {
        id: 'constraint-tip-binding',
        kind: 'rigid',
        boneId: 'tip',
        targetNodeId: tip.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: tip.width,
        bindHeight: tip.height,
      },
    ],
  };
  const masterDocument = {
    ...page.document,
    id: 'constraint-component-document',
    name: 'Constraint Component',
    width: 120,
    height: 100,
    nodes: [body, tip],
    rigs: [rig],
  };
  const pointConstraint = {
    id: 'component-' + kind + '-constraint',
    name: kind.toUpperCase() + ' Constraint',
    rigId: rig.id,
    boneId: kind === 'aim' ? 'root' : 'tip',
    targetXParameterId: 'target-x',
    targetYParameterId: 'target-y',
    enabled: true,
    weight: 1,
    ...(kind === 'follow' ? { maxIterations: 32, tolerancePx: 0.1, damping: 1 } : {}),
  };
  const machine = {
    id: 'component-constraint-machine',
    name: 'Component ' + kind.toUpperCase(),
    schemaVersion: 1,
    pageId: 'component-master',
    enabled: true,
    defaultStateId: 'rest',
    exitBehavior: 'hold-last-pose',
    parameters: [
      { id: 'target-x', name: 'Target X', type: 'number', defaultValue: kind === 'aim' ? 100 : 80 },
      { id: 'target-y', name: 'Target Y', type: 'number', defaultValue: kind === 'aim' ? 50 : 100 },
    ],
    states: [{ id: 'rest', name: 'Rest', clipId: null, playbackMode: 'hold', speed: 1 }],
    transitions: [],
    ...(kind === 'aim'
      ? { aimConstraints: [pointConstraint] }
      : kind === 'follow'
        ? { followConstraints: [pointConstraint] }
        : { ikConstraints: [{
            id: pointConstraint.id,
            name: pointConstraint.name,
            rigId: rig.id,
            endEffectorBoneId: 'tip',
            targetXParameterId: 'target-x',
            targetYParameterId: 'target-y',
            enabled: true,
            chainLength: 2,
            maxIterations: 32,
            tolerancePx: 0.1,
            damping: 1,
            weight: 1,
          }] }),
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const component = {
    id: 'constraint-component',
    name: 'Constraint Component',
    scope: 'global',
    document: masterDocument,
    animations: [],
    stateMachines: [machine],
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const makeInstance = (id, name, x) => ({
    ...createRectNode(2),
    id,
    name,
    type: 'component-instance',
    componentId: component.id,
    overrides: {},
    x,
    y: 120,
    width: 120,
    height: 100,
  });
  const first = makeInstance('constraint-instance-a', 'Constraint Instance A', 100);
  const second = makeInstance('constraint-instance-b', 'Constraint Instance B', 440);
  const pageWithInstances = {
    ...page,
    document: { ...page.document, nodes: [first, second] },
  };
  const project = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithInstances : candidate),
    components: [component],
    stateMachines: [],
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}

function buildOneWayDropThroughHtml() {
  const base = createInitialProject('One-way Platform Drop-through Browser E2E');
  const page = base.pages[0];
  const hero = {
    ...createRectNode(0),
    id: 'drop-through-hero',
    name: 'Drop-through Hero',
    x: 220,
    y: 168,
    width: 40,
    height: 64,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 1 },
  };
  const oneWay = {
    ...createRectNode(1),
    id: 'drop-through-platform',
    name: 'Drop-through Platform',
    x: 100,
    y: 300,
    width: 420,
    height: 12,
    physicsCollider: true,
    physicsColliderOneWay: true,
    style: { fill: '#0ea5e9', stroke: '#0f172a', strokeWidth: 1 },
  };
  const lowerFloor = {
    ...createRectNode(2),
    id: 'drop-through-lower-floor',
    name: 'Lower Floor',
    x: 0,
    y: 400,
    width: page.document.width,
    height: 40,
    physicsCollider: true,
    style: { fill: '#475569', stroke: '#0f172a', strokeWidth: 1 },
  };
  const rig = {
    id: 'drop-through-rig',
    name: 'Drop-through Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 240, y: 200 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 32 },
      joint: { type: 'fixed' },
      capabilities: {},
    }],
    bindings: [{
      id: 'drop-through-binding',
      kind: 'rigid',
      boneId: 'root',
      targetNodeId: hero.id,
      offsetX: 0,
      offsetY: 0,
      rotationOffsetDeg: 0,
      inheritScale: true,
      bindWidth: hero.width,
      bindHeight: hero.height,
    }],
  };
  const pageWithPhysics = {
    ...page,
    document: { ...page.document, nodes: [hero, oneWay, lowerFloor], rigs: [rig] },
  };
  const projectWithoutController = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithPhysics : candidate),
  };
  const preset = createCharacterControllerPresetBundle(projectWithoutController, pageWithPhysics);
  const machine = {
    ...preset.stateMachine,
    id: 'drop-through-controller',
    name: 'Character Controller · Drop-through',
    characterPhysics: {
      enabled: true,
      ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
      rigId: rig.id,
      body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
      keyBindings: {
        left: 'a',
        right: 'd',
        jump: 'space',
        crouch: 'c',
      },
    },
  };
  return buildLivePreviewHtml({
    ...projectWithoutController,
    stateMachines: [machine],
  }, { pageId: page.id });
}

function buildConstraintOnlyRuntimeHtml(kind) {
  const base = createInitialProject('Constraint-only State Machine Runtime');
  const page = base.pages[0];
  const body = {
    ...createRectNode(0),
    id: 'constraint-only-body',
    name: 'Constraint-only Body',
    x: 180,
    y: 188,
    width: 100,
    height: 24,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 1 },
  };
  const rig = {
    id: 'constraint-only-rig',
    name: 'Constraint-only Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 180, y: 200 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 100 },
      joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
      capabilities: { rigid: true },
    }],
    bindings: [{
      id: 'constraint-only-binding',
      kind: 'rigid',
      boneId: 'root',
      targetNodeId: body.id,
      offsetX: 0,
      offsetY: 0,
      rotationOffsetDeg: 0,
      inheritScale: true,
      bindWidth: body.width,
      bindHeight: body.height,
    }],
  };
  const pageWithRig = {
    ...page,
    document: { ...page.document, nodes: [body], rigs: [rig] },
  };
  const machineId = 'constraint-only-' + kind;
  const pointConstraint = {
    id: machineId + '-constraint',
    name: kind === 'aim' ? 'Aim Only' : 'Follow Only',
    rigId: rig.id,
    boneId: 'root',
    targetXParameterId: 'target-x',
    targetYParameterId: 'target-y',
    enabled: true,
    weight: 1,
    ...(kind === 'follow' ? { maxIterations: 32, tolerancePx: 0.1, damping: 1 } : {}),
  };
  const machine = {
    id: machineId,
    name: kind === 'aim' ? 'Aim Only Machine' : 'Follow Only Machine',
    schemaVersion: 1,
    pageId: page.id,
    enabled: true,
    defaultStateId: 'rest',
    exitBehavior: 'hold-last-pose',
    parameters: [
      { id: 'target-x', name: 'Target X', type: 'number', defaultValue: 180 },
      { id: 'target-y', name: 'Target Y', type: 'number', defaultValue: 300 },
    ],
    states: [{ id: 'rest', name: 'Rest', clipId: null, playbackMode: 'hold', speed: 1 }],
    transitions: [],
    ...(kind === 'aim' ? { aimConstraints: [pointConstraint] } : { followConstraints: [pointConstraint] }),
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const project = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithRig : candidate),
    stateMachines: [machine],
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}

async function startHtmlFixtureServer(html) {
  const server = http.createServer((req, res) => {
    if ((req.url || '/').split('?')[0] !== '/') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise((resolve) => server.close(resolve));
    throw new Error('Character Physics fixture server did not expose a port.');
  }
  return {
    server,
    url: `http://127.0.0.1:${address.port}/`,
  };
}

async function waitFor(browser, expression, description, timeout = 12000) {
  const remaining = timeout;
  await browser.evaluate(
    `new Promise((resolve,reject)=>{const deadline=Date.now()+${remaining};const check=()=>{let ready=false;try{ready=Boolean(${expression});}catch(error){reject(error);return;}if(ready)resolve(true);else if(Date.now()>deadline)reject(new Error("Timed out: "+${JSON.stringify(description)}));else setTimeout(check,35);};check();})`,
  );
}

const browserRuntimeCpuThrottleRate = Number(process.env.FOLIO_BROWSER_CPU_THROTTLE ?? 4);
if (![1, 2, 4].includes(browserRuntimeCpuThrottleRate)) {
  throw new Error('FOLIO_BROWSER_CPU_THROTTLE must be one of 1, 2, or 4.');
}

describe('Character Physics runtime — browser integration', () => {
  beforeAll(async () => {
    if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    fixtureServer = await startHtmlFixtureServer(buildCharacterPhysicsHtml());
    fixtureUrl = fixtureServer.url;
  }, 30_000);

  afterAll(async () => {
    if (fixtureServer?.server) {
      await new Promise((resolve) => fixtureServer.server.close(resolve));
      fixtureServer = null;
      fixtureUrl = null;
    }
  });

  it.each(['follow', 'aim'])(
    'evaluates %s-only constraints in a clipless rest state in Chromium',
    async (kind) => {
      let browser;
      let constraintFixture;
      try {
        constraintFixture = await startHtmlFixtureServer(buildConstraintOnlyRuntimeHtml(kind));
        browser = await launchChromiumSession(constraintFixture.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-constraint-only-' + kind + '-',
          matchUrlPrefix: constraintFixture.url,
          waitForComplete: true,
          commandTimeoutMs: 20_000,
          initialViewport: { width: 1280, height: 900 },
        });
        await waitFor(
          browser,
          'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 1',
          kind + '-only State Machine mounted without an animation clip',
        );
        await browser.evaluate('window.__FOLIO_SM__.pause();');
        const initialAngle = await browser.evaluate(`(() => {
          const element = document.querySelector('[data-folio-id="constraint-only-body"]');
          if (!element) throw new Error('Constraint-bound node was not rendered.');
          const transform = getComputedStyle(element).transform;
          const matrix = new DOMMatrixReadOnly(transform === 'none' ? 'matrix(1,0,0,1,0,0)' : transform);
          return { transform, angleDeg: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI };
        })()`);
        expect(Math.abs(initialAngle.angleDeg)).toBeGreaterThan(55);

        await browser.evaluate(`(() => {
          const runtime = window.__FOLIO_SM__;
          runtime.setParameter('constraint-only-${kind}', 'target-x', 280);
          runtime.setParameter('constraint-only-${kind}', 'target-y', 200);
          runtime.step(0);
        })()`);
        const updatedAngle = await browser.evaluate(`(() => {
          const element = document.querySelector('[data-folio-id="constraint-only-body"]');
          const transform = getComputedStyle(element).transform;
          const matrix = new DOMMatrixReadOnly(transform === 'none' ? 'matrix(1,0,0,1,0,0)' : transform);
          return { transform, angleDeg: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI };
        })()`);
        expect(Math.abs(updatedAngle.angleDeg)).toBeLessThan(20);
        expect(Math.abs(updatedAngle.angleDeg - initialAngle.angleDeg)).toBeGreaterThan(45);
        expect(browser.consoleErrors ?? []).toEqual([]);
        expect(browser.pageErrors ?? []).toEqual([]);
      } finally {
        await browser?.close();
        if (constraintFixture?.server) {
          await new Promise((resolve) => constraintFixture.server.close(resolve));
        }
      }
    },
    // Allow both 20s isolated Chromium startup attempts, the 12s mount wait, and CDP cleanup.
    75_000,
  );

  it('dispatches sensor enter and exit events while characters pass through a non-blocking volume', async () => {
    let browser;
    let sensorFixture;
    try {
      sensorFixture = await startHtmlFixtureServer(buildCharacterPhysicsHtml({ sensor: true }));
      browser = await launchChromiumSession(sensorFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-physics-sensor-volume-',
        matchUrlPrefix: sensorFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'two Character Physics controllers mounted with a sensor volume',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');
      const result = await browser.evaluate(`(() => {
        var pageRoot = document.querySelector("[data-folio-page]");
        var sensor = document.querySelector('[data-folio-id="physics-platform"]');
        var events = [];
        pageRoot.addEventListener("folio:physics-sensor-enter", function (event) {
          events.push({ phase: "enter", machineId: event.detail && event.detail.machineId, instanceId: event.detail && event.detail.instanceId, scopeKey: event.detail && event.detail.scopeKey, sensorIds: event.detail && event.detail.sensorIds || [] });
        });
        pageRoot.addEventListener("folio:physics-sensor-exit", function (event) {
          events.push({ phase: "exit", machineId: event.detail && event.detail.machineId, instanceId: event.detail && event.detail.instanceId, scopeKey: event.detail && event.detail.scopeKey, sensorIds: event.detail && event.detail.sensorIds || [] });
        });
        for (var frame = 0; frame < 180; frame++) window.__FOLIO_SM__.step(16);
        var hero = document.querySelector('[data-folio-id="physics-hero"]');
        var heroRect = hero.getBoundingClientRect();
        var sensorRect = sensor.getBoundingClientRect();
        return {
          events: events,
          heroTop: heroRect.top,
          sensorBottom: sensorRect.bottom,
        };
      })()`);
      expect(result.events.some((event) => event.phase === 'enter' && event.sensorIds.includes('physics-platform') && (event.machineId === 'physics-controller-one' || event.machineId === 'physics-controller-two') && event.scopeKey.startsWith('page:'))).toBe(true);
      expect(result.events.some((event) => event.phase === 'exit' && event.sensorIds.includes('physics-platform') && (event.machineId === 'physics-controller-one' || event.machineId === 'physics-controller-two') && event.scopeKey.startsWith('page:'))).toBe(true);
      expect(result.heroTop).toBeGreaterThan(result.sensorBottom);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      if (sensorFixture?.server) {
        await new Promise((resolve) => sensorFixture.server.close(resolve));
      }
    }
  }, 30_000);

  it('dispatches sensor events from isolated component Character Controller instances', async () => {
    let browser;
    let sensorFixture;
    try {
      sensorFixture = await startHtmlFixtureServer(buildComponentCharacterPhysicsHtml({ sensor: true }));
      browser = await launchChromiumSession(sensorFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-component-physics-sensor-',
        matchUrlPrefix: sensorFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'two component Character Controller instances mounted with a sensor volume',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');
      const result = await browser.evaluate(`(() => {
        var pageRoot = document.querySelector("[data-folio-page]");
        var events = [];
        pageRoot.addEventListener("folio:physics-sensor-enter", function (event) {
          events.push({ phase: "enter", instanceId: event.detail && event.detail.instanceId, scopeKey: event.detail && event.detail.scopeKey, sensorIds: event.detail && event.detail.sensorIds || [] });
        });
        pageRoot.addEventListener("folio:physics-sensor-exit", function (event) {
          events.push({ phase: "exit", instanceId: event.detail && event.detail.instanceId, scopeKey: event.detail && event.detail.scopeKey, sensorIds: event.detail && event.detail.sensorIds || [] });
        });
        for (var frame = 0; frame < 180; frame++) window.__FOLIO_SM__.step(16);
        return { events: events };
      })()`);
      for (const instanceId of ['component-player-one', 'component-player-two']) {
        expect(result.events.some((event) => event.phase === 'enter' && event.instanceId === instanceId && event.sensorIds.includes('component-physics-platform') && event.scopeKey.startsWith('instance:'))).toBe(true);
        expect(result.events.some((event) => event.phase === 'exit' && event.instanceId === instanceId && event.sensorIds.includes('component-physics-platform') && event.scopeKey.startsWith('instance:'))).toBe(true);
      }
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      if (sensorFixture?.server) {
        await new Promise((resolve) => sensorFixture.server.close(resolve));
      }
    }
  }, 30_000);

  it('lands on and walks along a custom terrain profile in Chromium', async () => {
    let browser;
    let terrainFixture;
    try {
      terrainFixture = await startHtmlFixtureServer(buildCharacterPhysicsHtml({ customTerrain: true }));
      browser = await launchChromiumSession(terrainFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-custom-terrain-profile-',
        matchUrlPrefix: terrainFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'two Character Physics controllers mounted over a custom terrain',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');
      await waitFor(
        browser,
        'document.querySelector("[data-folio-physics-terrain]")',
        'custom terrain profile metadata emitted',
      );

      const landed = await browser.evaluate(`(() => {
        for (var frame = 0; frame < 100; frame++) window.__FOLIO_SM__.step(16);
        var snapshot = window.__FOLIO_SM__.getSnapshots()[0];
        var grounded = snapshot.parameters.find((parameter) => parameter.name === "grounded")?.value;
        var hero = document.querySelector('[data-folio-id="physics-hero"]');
        var rect = hero.getBoundingClientRect();
        return { grounded, left: rect.left, top: rect.top };
      })()`);
      expect(landed.grounded).toBe(true);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));');
      const walking = await browser.evaluate(`(() => {
        for (var frame = 0; frame < 24; frame++) window.__FOLIO_SM__.step(16);
        var snapshot = window.__FOLIO_SM__.getSnapshots()[0];
        var grounded = snapshot.parameters.find((parameter) => parameter.name === "grounded")?.value;
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        return { grounded, left: rect.left, top: rect.top };
      })()`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }));');

      expect(walking.grounded).toBe(true);
      expect(walking.left).toBeGreaterThan(landed.left + 12);
      expect(walking.top).toBeLessThan(landed.top - 1);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      if (terrainFixture?.server) {
        await new Promise((resolve) => terrainFixture.server.close(resolve));
      }
    }
  }, 30_000);

  it('applies distinct ice and mud traction in the exported browser runtime', async () => {
    let browser;
    let materialFixture;
    try {
      materialFixture = await startHtmlFixtureServer(buildCharacterPhysicsHtml({ surfaceComparison: true }));
      browser = await launchChromiumSession(materialFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-surface-material-physics-',
        matchUrlPrefix: materialFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'two Character Physics controllers mounted on different surface materials',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');
      await waitFor(
        browser,
        'document.querySelector("[data-folio-physics-material=ice]") && document.querySelector("[data-folio-physics-material=mud]")',
        'ice and mud collider material metadata emitted',
      );

      const coast = await browser.evaluate(`(() => {
        var runtime = window.__FOLIO_SM__;
        for (var settleFrame = 0; settleFrame < 100; settleFrame++) runtime.step(16);
        var iceHero = document.querySelector('[data-folio-id="physics-hero"]');
        var mudHero = document.querySelector('[data-folio-id="physics-hero-two"]');
        var iceStart = iceHero.getBoundingClientRect().left;
        var mudStart = mudHero.getBoundingClientRect().left;

        document.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }));
        for (var moveFrame = 0; moveFrame < 150; moveFrame++) runtime.step(16);
        document.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }));
        document.dispatchEvent(new KeyboardEvent("keyup", { key: "l", bubbles: true }));

        var iceBeforeCoast = iceHero.getBoundingClientRect().left;
        var mudBeforeCoast = mudHero.getBoundingClientRect().left;
        for (var coastFrame = 0; coastFrame < 30; coastFrame++) runtime.step(16);
        return {
          iceTravel: iceHero.getBoundingClientRect().left - iceStart,
          mudTravel: mudHero.getBoundingClientRect().left - mudStart,
          iceCoast: iceHero.getBoundingClientRect().left - iceBeforeCoast,
          mudCoast: mudHero.getBoundingClientRect().left - mudBeforeCoast,
        };
      })()`);

      expect(coast.iceTravel).toBeGreaterThan(coast.mudTravel + 30);
      expect(coast.iceCoast).toBeGreaterThan(coast.mudCoast + 25);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      if (materialFixture?.server) {
        await new Promise((resolve) => materialFixture.server.close(resolve));
      }
    }
  }, 30_000);

  it('runs smooth spline terrain collision in Chromium Live Preview runtime', async () => {
    let browser;
    let terrainFixture;
    try {
      terrainFixture = await startHtmlFixtureServer(buildCharacterPhysicsHtml({
        customTerrain: true,
        smoothTerrain: true,
      }));
      browser = await launchChromiumSession(terrainFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-smooth-terrain-profile-',
        matchUrlPrefix: terrainFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'Character Physics runtime mounted for smooth terrain',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');
      await waitFor(
        browser,
        'document.querySelector("[data-folio-physics-terrain-mode=smooth]")',
        'smooth terrain mode metadata emitted',
      );
      const landed = await browser.evaluate(`(() => {
        for (var frame = 0; frame < 100; frame++) window.__FOLIO_SM__.step(16);
        var snapshot = window.__FOLIO_SM__.getSnapshots()[0];
        var grounded = snapshot.parameters.find((parameter) => parameter.name === "grounded")?.value;
        var hero = document.querySelector('[data-folio-id="physics-hero"]');
        var rect = hero.getBoundingClientRect();
        return { grounded, left: rect.left, top: rect.top };
      })()`);
      expect(landed.grounded).toBe(true);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));');
      const walking = await browser.evaluate(`(() => {
        for (var frame = 0; frame < 24; frame++) window.__FOLIO_SM__.step(16);
        var snapshot = window.__FOLIO_SM__.getSnapshots()[0];
        var grounded = snapshot.parameters.find((parameter) => parameter.name === "grounded")?.value;
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        return { grounded, left: rect.left, top: rect.top };
      })()`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }));');

      expect(walking.grounded).toBe(true);
      expect(walking.left).toBeGreaterThan(landed.left + 12);
      expect(walking.top).not.toBeCloseTo(landed.top, 1);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      if (terrainFixture?.server) {
        await new Promise((resolve) => terrainFixture.server.close(resolve));
      }
    }
  }, 30_000);

  it('releases held controller keys when keyup lands in an editable target or the window loses focus', async () => {
    let browser;
    try {
      browser = await launchChromiumSession(fixtureUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-physics-input-release-',
        matchUrlPrefix: fixtureUrl,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 2',
        'Character Controller runtimes mounted for input lifecycle verification',
      );

      const editableRelease = await browser.evaluate(`(() => {
        const runtime = window.__FOLIO_SM__;
        for (let frame = 0; frame < 90; frame += 1) runtime.step(16);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
        for (let frame = 0; frame < 18; frame += 1) runtime.step(16);
        const movingVelocity = runtime.getCharacterPhysicsSnapshots()[0].state.velocity.x;

        const input = document.createElement('input');
        input.setAttribute('aria-label', 'Character Physics input release fixture');
        document.body.appendChild(input);
        input.focus();
        const keyup = new KeyboardEvent('keyup', { key: 'd', bubbles: true, cancelable: true });
        input.dispatchEvent(keyup);

        for (let frame = 0; frame < 45; frame += 1) runtime.step(16);
        const releasedVelocity = runtime.getCharacterPhysicsSnapshots()[0].state.velocity.x;
        const moveSpeed = runtime.getSnapshots()[0].parameters.find((parameter) => parameter.name === 'moveSpeed')?.value;

        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
        for (let frame = 0; frame < 45; frame += 1) runtime.step(16);
        const typingVelocity = runtime.getCharacterPhysicsSnapshots()[0].state.velocity.x;
        return { movingVelocity, releasedVelocity, moveSpeed, typingVelocity, keyupDefaultPrevented: keyup.defaultPrevented };
      })()`);

      expect(editableRelease.movingVelocity).toBeGreaterThan(0);
      expect(Math.abs(editableRelease.releasedVelocity)).toBeLessThan(0.01);
      expect(editableRelease.moveSpeed).toBe(0);
      expect(Math.abs(editableRelease.typingVelocity)).toBeLessThan(0.01);
      expect(editableRelease.keyupDefaultPrevented).toBe(false);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
    }
  }, 30_000);

  it('releases held controller input when the document becomes hidden', async () => {
    let browser;
    try {
      browser = await launchChromiumSession(fixtureUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-physics-visibility-release-',
        matchUrlPrefix: fixtureUrl,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 2',
        'Character Controller runtimes mounted for visibility lifecycle verification',
      );

      const visibilityResult = await browser.evaluate(`(() => {
        const runtime = window.__FOLIO_SM__;
        for (let frame = 0; frame < 90; frame += 1) runtime.step(16);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
        for (let frame = 0; frame < 18; frame += 1) runtime.step(16);
        const movingVelocity = runtime.getCharacterPhysicsSnapshots()[0].state.velocity.x;

        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        for (let frame = 0; frame < 45; frame += 1) runtime.step(16);
        const hiddenVelocity = runtime.getCharacterPhysicsSnapshots()[0].state.velocity.x;
        const moveSpeed = runtime.getSnapshots()[0].parameters.find((parameter) => parameter.name === 'moveSpeed')?.value;

        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
        return { movingVelocity, hiddenVelocity, moveSpeed };
      })()`);

      expect(visibilityResult.movingVelocity).toBeGreaterThan(0);
      expect(Math.abs(visibilityResult.hiddenVelocity)).toBeLessThan(0.01);
      expect(visibilityResult.moveSpeed).toBe(0);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
    }
  }, 30_000);


  it('carries a grounded character on the first BFCache resume frame without catch-up simulation', async () => {
    let browser;
    try {
      browser = await launchChromiumSession(fixtureUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-physics-bfcache-resume-',
        matchUrlPrefix: fixtureUrl,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 2',
        'Character Controllers mounted for BFCache lifecycle verification',
      );

      await browser.evaluate(`(() => {
        const runtime = window.__FOLIO_SM__;
        for (let frame = 0; frame < 110; frame += 1) runtime.step(16);
        window.__folioPendingResumeFrame = null;
        window.requestAnimationFrame = (callback) => {
          window.__folioPendingResumeFrame = callback;
          return 1;
        };
      })()`);
      await waitFor(
        browser,
        'typeof window.__folioPendingResumeFrame === "function"',
        'RAF driver paused with one resumable frame captured',
      );

      const before = await browser.evaluate(`(() => {
        const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots()[1];
        const hero = document.querySelector('[data-folio-id="physics-hero-two"]');
        const platform = document.querySelector('[data-folio-id="physics-platform"]');
        return {
          physics,
          heroLeft: hero.getBoundingClientRect().left,
          heroTop: hero.getBoundingClientRect().top,
          platformLeft: platform.getBoundingClientRect().left,
        };
      })()`);
      expect(before.physics.state.grounded).toBe(true);
      expect(before.physics.state.groundedColliderId).toBe('node:physics-platform');

      await browser.evaluate(`(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        window.dispatchEvent(new Event('pagehide'));
        const platform = document.querySelector('[data-folio-id="physics-platform"]');
        platform.style.transition = 'translate 180ms linear';
        platform.style.translate = '72px 0px';
      })()`);
      await browser.evaluate('new Promise((resolve) => setTimeout(resolve, 260))');

      const suspended = await browser.evaluate(`(() => {
        const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots()[1];
        const hero = document.querySelector('[data-folio-id="physics-hero-two"]');
        const platform = document.querySelector('[data-folio-id="physics-platform"]');
        return {
          physics,
          heroLeft: hero.getBoundingClientRect().left,
          platformLeft: platform.getBoundingClientRect().left,
        };
      })()`);
      expect(suspended.platformLeft).toBeGreaterThan(before.platformLeft + 40);
      expect(suspended.heroLeft).toBeCloseTo(before.heroLeft, 1);
      expect(suspended.physics.state.tick).toBe(before.physics.state.tick);

      const resumed = await browser.evaluate(`(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        window.dispatchEvent(new Event('pageshow'));
        const resumeFrame = window.__folioPendingResumeFrame;
        if (typeof resumeFrame !== 'function') throw new Error('The suspended RAF callback was not captured');
        window.__folioPendingResumeFrame = null;
        // A deliberately stale timestamp makes a missing lifecycle reset visible
        // as an unwanted multi-step catch-up on the first resumed frame.
        resumeFrame(performance.now() + 10000);
        const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots()[1];
        const hero = document.querySelector('[data-folio-id="physics-hero-two"]');
        const platform = document.querySelector('[data-folio-id="physics-platform"]');
        return {
          physics,
          heroLeft: hero.getBoundingClientRect().left,
          heroTop: hero.getBoundingClientRect().top,
          platformLeft: platform.getBoundingClientRect().left,
        };
      })()`);

      expect(resumed.physics.state.grounded).toBe(true);
      expect(resumed.physics.state.tick).toBe(suspended.physics.state.tick);
      expect(resumed.physics.state.position.x).toBeGreaterThan(before.physics.state.position.x + 40);
      expect(resumed.heroLeft).toBeGreaterThan(before.heroLeft + 40);
      expect(resumed.heroLeft - before.heroLeft).toBeCloseTo(
        resumed.platformLeft - before.platformLeft,
        1,
      );
      expect(resumed.heroTop).toBeCloseTo(before.heroTop, 1);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
    }
  }, 30_000);

  it('clears held controller input when the browser window loses focus', async () => {
    let browser;
    try {
      browser = await launchChromiumSession(fixtureUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-physics-window-blur-',
        matchUrlPrefix: fixtureUrl,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 2',
        'Character Controller runtimes mounted for focus-loss verification',
      );

      const blurResult = await browser.evaluate(`(() => {
        const runtime = window.__FOLIO_SM__;
        for (let frame = 0; frame < 90; frame += 1) runtime.step(16);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
        for (let frame = 0; frame < 18; frame += 1) runtime.step(16);
        const movingVelocity = runtime.getCharacterPhysicsSnapshots()[0].state.velocity.x;
        window.dispatchEvent(new Event('blur'));
        for (let frame = 0; frame < 45; frame += 1) runtime.step(16);
        const releasedVelocity = runtime.getCharacterPhysicsSnapshots()[0].state.velocity.x;
        const moveSpeed = runtime.getSnapshots()[0].parameters.find((parameter) => parameter.name === 'moveSpeed')?.value;

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
        for (let frame = 0; frame < 18; frame += 1) runtime.step(16);
        const pagehideMovingVelocity = runtime.getCharacterPhysicsSnapshots()[0].state.velocity.x;
        window.dispatchEvent(new Event('pagehide'));
        for (let frame = 0; frame < 45; frame += 1) runtime.step(16);
        const pagehideReleasedVelocity = runtime.getCharacterPhysicsSnapshots()[0].state.velocity.x;
        const pagehideMoveSpeed = runtime.getSnapshots()[0].parameters.find((parameter) => parameter.name === 'moveSpeed')?.value;
        return { movingVelocity, releasedVelocity, moveSpeed, pagehideMovingVelocity, pagehideReleasedVelocity, pagehideMoveSpeed };
      })()`);

      expect(blurResult.movingVelocity).toBeGreaterThan(0);
      expect(Math.abs(blurResult.releasedVelocity)).toBeLessThan(0.01);
      expect(blurResult.moveSpeed).toBe(0);
      expect(blurResult.pagehideMovingVelocity).toBeGreaterThan(0);
      expect(Math.abs(blurResult.pagehideReleasedVelocity)).toBeLessThan(0.01);
      expect(blurResult.pagehideMoveSpeed).toBe(0);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
    }
  }, 30_000);

  it('lands on authored colliders, updates locomotion parameters, and applies jump root motion', async () => {
    let browser;
    try {
      browser = await launchChromiumSession(fixtureUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-physics-runtime-',
        matchUrlPrefix: fixtureUrl,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });

      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'two independent Character Controller State Machines mounted',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');
      await waitFor(
        browser,
        "document.querySelector('[data-folio-physics-solid=\"true\"]')",
        'authored physics collider emitted into HTML',
      );
      await waitFor(
        browser,
        "document.querySelector('[data-folio-id=\\\"physics-platform\\\"][data-folio-physics-moving=true]')",
        'moving collider metadata and stable node ID emitted into HTML',
      );

      // Step the actual browser runtime; its public step API shares the exact RAF driver.
      const landed = await browser.evaluate(`(() => {
        for (var i = 0; i < 90; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var first = snapshots[0];
        var second = snapshots[1];
        var grounded = first.parameters.find((parameter) => parameter.name === "grounded")?.value;
        var secondGrounded = second.parameters.find((parameter) => parameter.name === "grounded")?.value;
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        var secondRect = document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect();
        return {
          grounded,
          secondGrounded,
          top: rect.top,
          left: rect.left,
          secondTop: secondRect.top,
          secondLeft: secondRect.left,
        };
      })()`);

      expect(landed.grounded).toBe(true);
      expect(landed.secondGrounded).toBe(true);
      expect(typeof landed.top).toBe('number');
      expect(landed.top).toBeGreaterThan(100);
      expect(landed.secondTop).toBeGreaterThan(100);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));');
      const walking = await browser.evaluate(`(() => {
        for (var i = 0; i < 18; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var params = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var secondParams = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        var secondRect = document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect();
        return {
          moveSpeed: params.moveSpeed,
          facing: params.facing,
          left: rect.left,
          top: rect.top,
          grounded: params.grounded,
          secondMoveSpeed: secondParams.moveSpeed,
          secondLeft: secondRect.left,
        };
      })()`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }));');

      expect(walking.moveSpeed).toBe(1);
      expect(walking.facing).toBe(1);
      expect(walking.grounded).toBe(true);
      expect(walking.left).toBeGreaterThan(landed.left);
      expect(walking.secondMoveSpeed).toBe(0);
      expect(walking.secondLeft).toBeCloseTo(landed.secondLeft, 1);

      const settled = await browser.evaluate(`(() => {
        for (var i = 0; i < 30; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var firstParams = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var secondParams = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        return {
          firstMoveSpeed: firstParams.moveSpeed,
          secondMoveSpeed: secondParams.moveSpeed,
          firstLeft: document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect().left,
          secondLeft: document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect().left,
        };
      })()`);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }));');
      const secondWalking = await browser.evaluate(`(() => {
        for (var i = 0; i < 18; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var firstParams = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var secondParams = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        return {
          firstMoveSpeed: firstParams.moveSpeed,
          secondMoveSpeed: secondParams.moveSpeed,
          firstLeft: document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect().left,
          secondLeft: document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect().left,
        };
      })()`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "l", bubbles: true }));');

      expect(settled.firstMoveSpeed).toBe(0);
      expect(settled.secondMoveSpeed).toBe(0);
      expect(secondWalking.firstMoveSpeed).toBe(0);
      expect(secondWalking.secondMoveSpeed).toBe(1);
      expect(secondWalking.firstLeft).toBeCloseTo(settled.firstLeft, 1);
      expect(secondWalking.secondLeft).toBeGreaterThan(settled.secondLeft);

      // Let Player Two finish its configured ground-deceleration drift before
      // measuring passive carry from the moving platform.
      await browser.evaluate(`(() => {
        for (var i = 0; i < 36; i++) window.__FOLIO_SM__.step(16);
      })()`);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));');
      const jumping = await browser.evaluate(`(() => {
        for (var i = 0; i < 3; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var params = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var secondParams = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        var secondRect = document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect();
        return {
          grounded: params.grounded,
          top: rect.top,
          secondGrounded: secondParams.grounded,
          secondTop: secondRect.top,
        };
      })()`);

      expect(jumping.grounded).toBe(false);
      expect(jumping.secondGrounded).toBe(true);
      expect(jumping.top).toBeLessThan(walking.top);
      expect(jumping.secondTop).toBeCloseTo(landed.secondTop, 1);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));');

      const movingPlatformBefore = await browser.evaluate(`(() => {
        const platform = document.querySelector('[data-folio-physics-moving="true"]');
        const hero = document.querySelector('[data-folio-id="physics-hero-two"]');
        const snapshots = window.__FOLIO_SM__.getSnapshots();
        const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots()[1];
        const parameters = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        return {
          hasPlatform: Boolean(platform),
          grounded: Boolean(parameters.grounded),
          physics,
          heroLeft: hero.getBoundingClientRect().left,
          heroTop: hero.getBoundingClientRect().top,
          platformLeft: platform?.getBoundingClientRect().left ?? null,
        };
      })()`);
      // The earlier manual stepping phase deliberately paused RAF for determinism.
      // Resume the live loop before validating DOM-driven moving-platform carry.
      expect(await browser.evaluate('window.__FOLIO_SM__.resume();')).toBe(true);
      await browser.evaluate(`(() => {
        var platform = document.querySelector('[data-folio-id="physics-platform"]');
        // Keep FOLIO's base transform (x/y placement) intact while the collider moves.
        platform.style.transition = 'translate 900ms linear';
        platform.style.translate = '72px 0px';
      })()`);
      await browser.evaluate('new Promise((resolve) => setTimeout(resolve, 760))');
      const movingPlatformResult = await browser.evaluate(`(() => {
        const platform = document.querySelector('[data-folio-physics-moving="true"]');
        const hero = document.querySelector('[data-folio-id="physics-hero-two"]');
        const snapshots = window.__FOLIO_SM__.getSnapshots();
        const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots()[1];
        const parameters = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        return {
          hasPlatform: Boolean(platform),
          grounded: Boolean(parameters.grounded),
          physics,
          heroLeft: hero.getBoundingClientRect().left,
          heroTop: hero.getBoundingClientRect().top,
          platformLeft: platform?.getBoundingClientRect().left ?? null,
        };
      })()`);
      expect(movingPlatformBefore.hasPlatform).toBe(true);
      expect(movingPlatformResult.hasPlatform).toBe(true);
      expect(movingPlatformBefore.grounded).toBe(true);
      expect(movingPlatformResult.grounded).toBe(true);
      expect(movingPlatformBefore.physics.state.groundedColliderId).toBe('node:physics-platform');
      expect(movingPlatformResult.physics.state.groundedColliderId).toBe('node:physics-platform');
      expect(movingPlatformBefore.platformLeft).not.toBeNull();
      expect(movingPlatformResult.platformLeft).not.toBeNull();
      expect(movingPlatformResult.platformLeft).toBeGreaterThan(movingPlatformBefore.platformLeft + 25);
      expect(movingPlatformResult.heroLeft).toBeGreaterThan(movingPlatformBefore.heroLeft + 25);
      expect(movingPlatformResult.heroTop).toBeCloseTo(movingPlatformBefore.heroTop, 1);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
    }
  }, 30_000);

  it('maps Jump key hold and release to different jump heights in Chromium', async () => {
    let browser;
    try {
      browser = await launchChromiumSession(fixtureUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-variable-jump-height-',
        matchUrlPrefix: fixtureUrl,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'two Character Controllers mounted for variable-height jump',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');

      const jumpHeights = await browser.evaluate(`(() => {
        var runtime = window.__FOLIO_SM__;
        var firstHero = document.querySelector('[data-folio-id="physics-hero"]');
        var secondHero = document.querySelector('[data-folio-id="physics-hero-two"]');
        for (var frame = 0; frame < 90; frame++) runtime.step(16);
        var firstStartTop = firstHero.getBoundingClientRect().top;
        var secondStartTop = secondHero.getBoundingClientRect().top;
        var firstPeakTop = firstStartTop;
        var secondPeakTop = secondStartTop;

        document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true }));
        runtime.step(16);
        document.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));

        firstPeakTop = Math.min(firstPeakTop, firstHero.getBoundingClientRect().top);
        secondPeakTop = Math.min(secondPeakTop, secondHero.getBoundingClientRect().top);
        for (var holdFrame = 0; holdFrame < 12; holdFrame++) {
          runtime.step(16);
          firstPeakTop = Math.min(firstPeakTop, firstHero.getBoundingClientRect().top);
          secondPeakTop = Math.min(secondPeakTop, secondHero.getBoundingClientRect().top);
        }
        document.dispatchEvent(new KeyboardEvent("keyup", { key: "i", bubbles: true }));
        for (var settleFrame = 0; settleFrame < 90; settleFrame++) {
          runtime.step(16);
          firstPeakTop = Math.min(firstPeakTop, firstHero.getBoundingClientRect().top);
          secondPeakTop = Math.min(secondPeakTop, secondHero.getBoundingClientRect().top);
        }
        return {
          shortJumpHeight: firstStartTop - firstPeakTop,
          heldJumpHeight: secondStartTop - secondPeakTop,
        };
      })()`);

      expect(jumpHeights.shortJumpHeight).toBeGreaterThan(20);
      expect(jumpHeights.heldJumpHeight).toBeGreaterThan(jumpHeights.shortJumpHeight + 30);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
    }
  }, 30_000);

  it('drops through a one-way platform with Down + Jump in the browser runtime', async () => {
    let browser;
    let dropFixture;
    try {
      dropFixture = await startHtmlFixtureServer(buildOneWayDropThroughHtml());
      browser = await launchChromiumSession(dropFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-one-way-drop-through-',
        matchUrlPrefix: dropFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });
      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 1',
        'one-way Character Controller mounted',
      );
      await waitFor(
        browser,
        'window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 1 && window.__FOLIO_SM__.getCharacterPhysicsSnapshots()[0].state.groundedColliderId === "node:drop-through-platform"',
        'one-way character grounded on the sampled platform',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');
      const landed = await browser.evaluate(`(() => {
        for (var i = 0; i < 90; i++) window.__FOLIO_SM__.step(16);
        var snapshot = window.__FOLIO_SM__.getSnapshots()[0];
        var physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots()[0];
        var params = Object.fromEntries(snapshot.parameters.map((parameter) => [parameter.name, parameter.value]));
        return {
          grounded: params.grounded,
          physics,
          top: document.querySelector('[data-folio-id="drop-through-hero"]').getBoundingClientRect().top,
        };
      })()`);
      expect(landed.grounded).toBe(true);
      expect(
        landed.physics.sampling.colliders,
        JSON.stringify({ physics: landed.physics, top: landed.top }),
      ).toContainEqual(expect.objectContaining({ id: 'node:drop-through-platform', oneWay: true }));
      expect(landed.physics.state.groundedColliderId).toBe('node:drop-through-platform');

      const dropped = await browser.evaluate(`(() => {
        const runtime = window.__FOLIO_SM__;
        // Dispatch the chord and step the first simulation frames in one task.
        // Separate browser round-trips can legitimately deliver blur/visibility
        // events between the two keys and turn this into an ordinary jump.
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true }));
        document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
        for (var frame = 0; frame < 6; frame++) runtime.step(16);
        var earlyPhysics = runtime.getCharacterPhysicsSnapshots()[0];
        var earlyTop = document.querySelector('[data-folio-id="drop-through-hero"]').getBoundingClientRect().top;
        for (var settleFrame = 6; settleFrame < 45; settleFrame++) runtime.step(16);
        var snapshot = runtime.getSnapshots()[0];
        var params = Object.fromEntries(snapshot.parameters.map((parameter) => [parameter.name, parameter.value]));
        return {
          grounded: params.grounded,
          physics: earlyPhysics,
          top: document.querySelector('[data-folio-id="drop-through-hero"]').getBoundingClientRect().top,
          dropStarted: earlyPhysics.state.grounded === false,
          dropStartedTop: earlyTop,
        };
      })()`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));');
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "c", bubbles: true }));');
      const releasedDropInputs = await browser.evaluate(`(() => {
        var physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots()[0];
        return { jump: Boolean(physics.input.held.jump), crouch: Boolean(physics.input.held.crouch) };
      })()`);

      expect(releasedDropInputs).toEqual({ jump: false, crouch: false });
      expect(dropped.physics.state.dropThroughRemainingMs, JSON.stringify(dropped.physics)).toBeGreaterThan(0);
      expect(dropped.physics.state.dropThroughColliderId).toBe('node:drop-through-platform');
      expect(dropped.physics.input.held.crouch).toBe(true);
      expect(dropped.physics.input.held.jump).toBe(true);
      expect(dropped.dropStarted).toBe(true);
      expect(dropped.dropStartedTop).toBeGreaterThan(landed.top);
      expect(dropped.grounded).toBe(true);
      expect(dropped.top).toBeGreaterThan(landed.top);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      if (dropFixture?.server) {
        await new Promise((resolve) => dropFixture.server.close(resolve));
      }
    }
  }, 30_000);

  it('applies character-driven secondary spring motion to bound nodes in Chromium Live Preview', async () => {
    let browser;
    let secondaryFixture;
    try {
      secondaryFixture = await startHtmlFixtureServer(buildCharacterSecondaryMotionHtml());
      browser = await launchChromiumSession(secondaryFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-secondary-motion-',
        matchUrlPrefix: secondaryFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });

      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 1 && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 1',
        'page Character Controller with a spring-enabled Bone Rig mounted',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');

      const landed = await browser.evaluate([
        '(() => {',
        '  const runtime = window.__FOLIO_SM__;',
        '  for (let frame = 0; frame < 120; frame += 1) runtime.step(16);',
        '  const physics = runtime.getCharacterPhysicsSnapshots()[0];',
        '  const hair = document.querySelector("[data-folio-id=\\\"secondary-motion-hair\\\"]");',
        '  if (!hair) throw new Error("Bound secondary-motion hair node is missing.");',
        '  const transform = getComputedStyle(hair).transform;',
        '  const matrix = transform === "none" ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform);',
        '  return {',
        '    grounded: Boolean(physics && physics.state && physics.state.grounded),',
        '    groundedColliderId: physics && physics.state && physics.state.groundedColliderId,',
        '    transform,',
        '    rotationDeg: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI,',
        '  };',
        '})()',
      ].join("\n"));

      expect(landed.grounded).toBe(true);
      expect(landed.groundedColliderId).toBe('node:physics-secondary-platform');
      expect(landed.transform).not.toBe('none');

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));');
      const moving = await browser.evaluate([
        '(() => {',
        '  const runtime = window.__FOLIO_SM__;',
        '  for (let frame = 0; frame < 16; frame += 1) runtime.step(16);',
        '  const snapshot = runtime.getSnapshots()[0];',
        '  const parameters = Object.fromEntries(snapshot.parameters.map((parameter) => [parameter.name, parameter.value]));',
        '  const physics = runtime.getCharacterPhysicsSnapshots()[0];',
        '  const hair = document.querySelector("[data-folio-id=\\\"secondary-motion-hair\\\"]");',
        '  const transform = getComputedStyle(hair).transform;',
        '  const matrix = transform === "none" ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform);',
        '  return {',
        '    moveSpeed: parameters.moveSpeed,',
        '    heldRight: Boolean(physics && physics.input && physics.input.held.right),',
        '    transform,',
        '    rotationDeg: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI,',
        '  };',
        '})()',
      ].join("\n"));
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }));');

      const movingSpringDelta = Math.abs(moving.rotationDeg - landed.rotationDeg);
      expect(moving.moveSpeed).toBeGreaterThan(0.2);
      expect(moving.heldRight).toBe(true);
      expect(moving.transform).not.toBe(landed.transform);
      expect(movingSpringDelta).toBeGreaterThan(0.25);

      const settling = await browser.evaluate([
        '(() => {',
        '  const runtime = window.__FOLIO_SM__;',
        '  for (let frame = 0; frame < 75; frame += 1) runtime.step(16);',
        '  const physics = runtime.getCharacterPhysicsSnapshots()[0];',
        '  const hair = document.querySelector("[data-folio-id=\\\"secondary-motion-hair\\\"]");',
        '  const transform = getComputedStyle(hair).transform;',
        '  const matrix = transform === "none" ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform);',
        '  return {',
        '    heldRight: Boolean(physics && physics.input && physics.input.held.right),',
        '    transform,',
        '    rotationDeg: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI,',
        '  };',
        '})()',
      ].join("\n"));

      const settledSpringDelta = Math.abs(settling.rotationDeg - landed.rotationDeg);
      expect(settling.heldRight).toBe(false);
      expect(settling.transform).not.toBe(moving.transform);
      expect(settledSpringDelta).toBeLessThan(movingSpringDelta * 0.9);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      if (secondaryFixture?.server) {
        await new Promise((resolve) => secondaryFixture.server.close(resolve));
      }
    }
  }, 30_000);

  it('runs two scaled Component Instances with independent physics state, rig motion, and key maps', async () => {
    let browser;
    let componentFixture;
    try {
      componentFixture = await startHtmlFixtureServer(buildComponentCharacterPhysicsHtml());
      browser = await launchChromiumSession(componentFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-component-character-physics-',
        matchUrlPrefix: componentFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });

      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'two component-scoped Character Physics controllers mounted',
      );
      await waitFor(
        browser,
        'document.querySelector("[data-folio-component-instance-id=component-player-one]") && document.querySelector("[data-folio-component-instance-id=component-player-two]")',
        'both component instance root markers emitted',
      );
      await waitFor(
        browser,
        'window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 2 && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().every((physics) => physics.state.groundedColliderId === "node:component-physics-platform")',
        'both component characters grounded on the sampled platform',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');

      const landed = await browser.evaluate(`(() => {
        for (var i = 0; i < 100; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();
        var first = snapshots[0].parameters.find((parameter) => parameter.name === "grounded")?.value;
        var second = snapshots[1].parameters.find((parameter) => parameter.name === "grounded")?.value;
        var firstRect = document.querySelector('[data-folio-id="component-player-one__component-physics-hero"]').getBoundingClientRect();
        var secondRect = document.querySelector('[data-folio-id="component-player-two__component-physics-hero"]').getBoundingClientRect();
        var firstHair = document.querySelector('[data-folio-id="component-player-one__component-physics-hair"]');
        var secondHair = document.querySelector('[data-folio-id="component-player-two__component-physics-hair"]');
        var hairAngle = function (element) {
          var transform = getComputedStyle(element).transform;
          var matrix = new DOMMatrixReadOnly(transform === "none" ? "matrix(1,0,0,1,0,0)" : transform);
          return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
        };
        var platformRect = document.querySelector('[data-folio-id="component-physics-platform"]').getBoundingClientRect();
        return {
          first, second, physics,
          platform: { left: platformRect.left, top: platformRect.top, width: platformRect.width, height: platformRect.height },
          firstLeft: firstRect.left, secondLeft: secondRect.left, firstTop: firstRect.top, secondTop: secondRect.top,
          firstHairAngle: hairAngle(firstHair), secondHairAngle: hairAngle(secondHair),
        };
      })()`);

      expect(landed.first, JSON.stringify(landed.physics?.[0] ?? null)).toBe(true);
      expect(landed.second, JSON.stringify({ physics: landed.physics?.[1] ?? null, platform: landed.platform })).toBe(true);
      expect(landed.physics?.[0]?.state.groundedColliderId, JSON.stringify(landed.physics?.[0] ?? null)).toBe('node:component-physics-platform');
      expect(landed.physics?.[1]?.state.groundedColliderId, JSON.stringify(landed.physics?.[1] ?? null)).toBe('node:component-physics-platform');
      expect(landed.firstTop).toBeGreaterThan(100);
      expect(landed.secondTop).toBeGreaterThan(100);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));');
      const firstWalking = await browser.evaluate(`(() => {
        for (var i = 0; i < 18; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var a = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var b = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        var firstRect = document.querySelector('[data-folio-id="component-player-one__component-physics-hero"]').getBoundingClientRect();
        var secondRect = document.querySelector('[data-folio-id="component-player-two__component-physics-hero"]').getBoundingClientRect();
        var firstHair = document.querySelector('[data-folio-id="component-player-one__component-physics-hair"]');
        var secondHair = document.querySelector('[data-folio-id="component-player-two__component-physics-hair"]');
        var hairAngle = function (element) {
          var transform = getComputedStyle(element).transform;
          var matrix = new DOMMatrixReadOnly(transform === "none" ? "matrix(1,0,0,1,0,0)" : transform);
          return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
        };
        var physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();
        return {
          firstSpeed: a.moveSpeed,
          secondSpeed: b.moveSpeed,
          firstLeft: firstRect.left,
          secondLeft: secondRect.left,
          firstHairAngle: hairAngle(firstHair),
          secondHairAngle: hairAngle(secondHair),
          firstInput: physics[0] && physics[0].input,
          secondInput: physics[1] && physics[1].input,
        };
      })()`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }));');

      expect(firstWalking.firstSpeed).toBe(1);
      expect(firstWalking.secondSpeed).toBe(0);
      expect(Boolean(firstWalking.firstInput?.held?.right)).toBe(true);
      expect(Boolean(firstWalking.secondInput?.held?.right)).toBe(false);
      expect(firstWalking.firstLeft).toBeGreaterThan(landed.firstLeft);
      expect(firstWalking.secondLeft).toBeCloseTo(landed.secondLeft, 1);
      expect(Math.abs(firstWalking.firstHairAngle - landed.firstHairAngle)).toBeGreaterThan(0.25);
      expect(firstWalking.secondHairAngle).toBeCloseTo(landed.secondHairAngle, 1);

      // Let Player One complete its configured ground-deceleration drift before
      // asserting that Player Two's input cannot move Player One.
      const firstStopped = await browser.evaluate(`(() => {
        for (var i = 0; i < 18; i++) window.__FOLIO_SM__.step(16);
        var brakingRect = document.querySelector('[data-folio-id="component-player-one__component-physics-hero"]').getBoundingClientRect();
        for (var j = 0; j < 18; j++) window.__FOLIO_SM__.step(16);
        var stoppedRect = document.querySelector('[data-folio-id="component-player-one__component-physics-hero"]').getBoundingClientRect();
        var physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();
        return {
          brakingLeft: brakingRect.left,
          stoppedLeft: stoppedRect.left,
          firstHeldRight: Boolean(physics[0] && physics[0].input && physics[0].input.held.right),
          secondHeldRight: Boolean(physics[1] && physics[1].input && physics[1].input.held.right),
        };
      })()`);
      expect(firstStopped.stoppedLeft).toBeCloseTo(firstStopped.brakingLeft, 1);
      expect(firstStopped.firstHeldRight).toBe(false);
      expect(firstStopped.secondHeldRight).toBe(false);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }));');
      const secondWalking = await browser.evaluate(`(() => {
        for (var i = 0; i < 18; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var a = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var b = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        var firstRect = document.querySelector('[data-folio-id="component-player-one__component-physics-hero"]').getBoundingClientRect();
        var secondRect = document.querySelector('[data-folio-id="component-player-two__component-physics-hero"]').getBoundingClientRect();
        var physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();
        return {
          firstSpeed: a.moveSpeed,
          secondSpeed: b.moveSpeed,
          firstLeft: firstRect.left,
          secondLeft: secondRect.left,
          firstInput: physics[0] && physics[0].input,
          secondInput: physics[1] && physics[1].input,
        };
      })()`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "l", bubbles: true }));');
      const secondReleasedInputs = await browser.evaluate(`(() => {
        var physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();
        return physics.map(function (entry) { return Boolean(entry && entry.input && entry.input.held.right); });
      })()`);

      expect(secondWalking.firstSpeed).toBe(0);
      expect(secondWalking.secondSpeed).toBe(1);
      expect(Boolean(secondWalking.firstInput?.held?.right)).toBe(false);
      expect(Boolean(secondWalking.secondInput?.held?.right)).toBe(true);
      expect(secondReleasedInputs).toEqual([false, false]);
      expect(secondWalking.firstLeft).toBeCloseTo(firstStopped.stoppedLeft, 1);
      expect(secondWalking.secondLeft).toBeGreaterThan(firstWalking.secondLeft);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      if (componentFixture?.server) {
        await new Promise((resolve) => componentFixture.server.close(resolve));
      }
    }
  }, 30_000);


  it('executes the standalone HTML5 Component Character Physics export in Chromium with isolated instance input', async () => {
    let browser;
    let exportFixture;
    try {
      const { project, pageId } = createComponentCharacterPhysicsProject();
      const compiled = compileFolioProject(project, { target: 'html-css', pageId });
      const htmlFile = compiled.files.find((file) => file.language === 'html' && file.pageId === pageId);
      expect(htmlFile).toBeDefined();
      if (!htmlFile) return;

      exportFixture = await startCompiledExportServer(compiled.files);
      browser = await launchChromiumSession(exportFixture.baseUrl + '/' + htmlFile.path, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-physics-standalone-export-',
        matchUrlPrefix: exportFixture.baseUrl,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });

      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'standalone HTML5 export mounted both Component Character Physics instances',
      );
      await waitFor(
        browser,
        'window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 2 && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().every((snapshot) => snapshot.active === true && snapshot.state.grounded === true && snapshot.state.groundedColliderId === "node:component-physics-platform")',
        'standalone HTML5 export grounded both characters on the shared platform',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');

      const initial = await browser.evaluate("(() => {\n  const readLeft = (id) => {\n    const node = document.querySelector('[data-folio-id=\"' + id + '\"]');\n    if (!node) throw new Error('Missing exported actor node: ' + id);\n    return node.getBoundingClientRect().left;\n  };\n  return {\n    firstLeft: readLeft('component-player-one__component-physics-hero'),\n    secondLeft: readLeft('component-player-two__component-physics-hero'),\n  };\n})()");
      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));");
      const firstMoved = await browser.evaluate("(() => {\n  for (let frame = 0; frame < 18; frame += 1) window.__FOLIO_SM__.step(16);\n  const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();\n  const readLeft = (id) => document.querySelector('[data-folio-id=\"' + id + '\"]').getBoundingClientRect().left;\n  return {\n    firstLeft: readLeft('component-player-one__component-physics-hero'),\n    secondLeft: readLeft('component-player-two__component-physics-hero'),\n    firstRight: Boolean(physics[0]?.input?.held?.right),\n    secondRight: Boolean(physics[1]?.input?.held?.right),\n  };\n})()");
      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keyup', { key: 'd', bubbles: true, cancelable: true }));");
      await browser.evaluate('for (let frame = 0; frame < 120; frame += 1) window.__FOLIO_SM__.step(16);');
      const firstStopped = await browser.evaluate("(() => ({\n  firstLeft: document.querySelector('[data-folio-id=\"component-player-one__component-physics-hero\"]').getBoundingClientRect().left,\n  secondLeft: document.querySelector('[data-folio-id=\"component-player-two__component-physics-hero\"]').getBoundingClientRect().left,\n  held: window.__FOLIO_SM__.getCharacterPhysicsSnapshots().map((entry) => Boolean(entry.input?.held?.right)),\n}))()");

      expect(firstMoved.firstRight).toBe(true);
      expect(firstMoved.secondRight).toBe(false);
      expect(firstMoved.firstLeft - initial.firstLeft).toBeGreaterThan(0.5);
      expect(firstMoved.secondLeft).toBeCloseTo(initial.secondLeft, 1);
      expect(firstStopped.held).toEqual([false, false]);

      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));");
      const secondMoved = await browser.evaluate("(() => {\n  for (let frame = 0; frame < 18; frame += 1) window.__FOLIO_SM__.step(16);\n  const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();\n  const readLeft = (id) => document.querySelector('[data-folio-id=\"' + id + '\"]').getBoundingClientRect().left;\n  return {\n    firstLeft: readLeft('component-player-one__component-physics-hero'),\n    secondLeft: readLeft('component-player-two__component-physics-hero'),\n    firstRight: Boolean(physics[0]?.input?.held?.right),\n    secondRight: Boolean(physics[1]?.input?.held?.right),\n  };\n})()");
      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keyup', { key: 'l', bubbles: true, cancelable: true }));");

      expect(secondMoved.firstRight).toBe(false);
      expect(secondMoved.secondRight).toBe(true);
      expect(secondMoved.firstLeft).toBeCloseTo(firstStopped.firstLeft, 1);
      expect(secondMoved.secondLeft).toBeGreaterThan(firstStopped.secondLeft + 0.5);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      await exportFixture?.close();
    }
  }, 30_000);

  it('runs the compiled React Component Character Physics export through Preact/compat in Chromium with isolated instance input', async () => {
    let browser;
    let reactFixture;
    try {
      const { project, pageId } = createComponentCharacterPhysicsProject();
      const compiled = compileFolioProject(project, { target: 'react', pageId });
      reactFixture = await startPreactCompatReactExportServer(compiled.files);
      browser = await launchChromiumSession(reactFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-physics-react-export-',
        matchUrlPrefix: reactFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 25_000,
        initialViewport: { width: 1280, height: 900 },
      });

      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'compiled React export mounted both Component Character Physics instances',
      );
      await waitFor(
        browser,
        'window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 2 && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().every((snapshot) => snapshot.active === true && snapshot.state.grounded === true && snapshot.state.groundedColliderId === "node:component-physics-platform")',
        'compiled React export grounded both characters on the shared platform',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');

      const initial = await browser.evaluate("(() => {\n  const readLeft = (id) => {\n    const node = document.querySelector('[data-folio-id=\"' + id + '\"]');\n    if (!node) throw new Error('Missing React-exported actor node: ' + id);\n    return node.getBoundingClientRect().left;\n  };\n  return {\n    firstLeft: readLeft('component-player-one__component-physics-hero'),\n    secondLeft: readLeft('component-player-two__component-physics-hero'),\n  };\n})()");
      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));");
      const firstMoved = await browser.evaluate("(() => {\n  for (let frame = 0; frame < 18; frame += 1) window.__FOLIO_SM__.step(16);\n  const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();\n  const readLeft = (id) => document.querySelector('[data-folio-id=\"' + id + '\"]').getBoundingClientRect().left;\n  return {\n    firstLeft: readLeft('component-player-one__component-physics-hero'),\n    secondLeft: readLeft('component-player-two__component-physics-hero'),\n    firstRight: Boolean(physics[0]?.input?.held?.right),\n    secondRight: Boolean(physics[1]?.input?.held?.right),\n  };\n})()");
      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keyup', { key: 'd', bubbles: true, cancelable: true }));");
      await browser.evaluate('for (let frame = 0; frame < 120; frame += 1) window.__FOLIO_SM__.step(16);');
      const firstStopped = await browser.evaluate("(() => ({\n  firstLeft: document.querySelector('[data-folio-id=\"component-player-one__component-physics-hero\"]').getBoundingClientRect().left,\n  secondLeft: document.querySelector('[data-folio-id=\"component-player-two__component-physics-hero\"]').getBoundingClientRect().left,\n  held: window.__FOLIO_SM__.getCharacterPhysicsSnapshots().map((entry) => Boolean(entry.input?.held?.right)),\n}))()");

      expect(firstMoved.firstRight).toBe(true);
      expect(firstMoved.secondRight).toBe(false);
      expect(firstMoved.firstLeft - initial.firstLeft).toBeGreaterThan(0.5);
      expect(firstMoved.secondLeft).toBeCloseTo(initial.secondLeft, 1);
      expect(firstStopped.held).toEqual([false, false]);

      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));");
      const secondMoved = await browser.evaluate("(() => {\n  for (let frame = 0; frame < 18; frame += 1) window.__FOLIO_SM__.step(16);\n  const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();\n  const readLeft = (id) => document.querySelector('[data-folio-id=\"' + id + '\"]').getBoundingClientRect().left;\n  return {\n    firstLeft: readLeft('component-player-one__component-physics-hero'),\n    secondLeft: readLeft('component-player-two__component-physics-hero'),\n    firstRight: Boolean(physics[0]?.input?.held?.right),\n    secondRight: Boolean(physics[1]?.input?.held?.right),\n  };\n})()");
      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keyup', { key: 'l', bubbles: true, cancelable: true }));");

      expect(secondMoved.firstRight).toBe(false);
      expect(secondMoved.secondRight).toBe(true);
      expect(secondMoved.firstLeft).toBeCloseTo(firstStopped.firstLeft, 1);
      expect(secondMoved.secondLeft).toBeGreaterThan(firstStopped.secondLeft + 0.5);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      await reactFixture?.close();
    }
  }, 60_000);


  it('runs the compiled React Component State Machine export through Preact/compat in Chromium with per-instance isolation', async () => {
    let browser;
    let reactFixture;
    try {
      const { project, pageId } = createComponentStateMachineReactExportProject();
      const compiled = compileFolioProject(project, { target: 'react', pageId });
      reactFixture = await startPreactCompatReactExportServer(compiled.files);
      browser = await launchChromiumSession(reactFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-component-state-machine-react-export-',
        matchUrlPrefix: reactFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 25_000,
        initialViewport: { width: 1280, height: 900 },
      });

      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().filter((snapshot) => snapshot.machineId === "sm-react-export-badge").length === 2',
        'React TSX export mounted two isolated Component State Machine instances',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');

      const readStateExpression = [
        '(() => {',
        '  const readOpacity = (id) => {',
        '    const node = Array.from(document.querySelectorAll("[data-folio-id]")).find((element) => element.getAttribute("data-folio-id") === id);',
        '    if (!node) throw new Error("Missing React-exported badge node: " + id);',
        '    return Number(getComputedStyle(node).opacity);',
        '  };',
        '  const states = Object.fromEntries(window.__FOLIO_SM__.getSnapshots().filter((snapshot) => snapshot.machineId === "sm-react-export-badge").map((snapshot) => [snapshot.instanceId, snapshot.activeStateId]));',
        '  return { firstOpacity: readOpacity("instance-a__react-export-state-machine-badge"), secondOpacity: readOpacity("instance-b__react-export-state-machine-badge"), states };',
        '})()',
      ].join("\n");
      const readState = () => browser.evaluate(readStateExpression);
      const initial = await readState();
      expect(initial.firstOpacity).toBeCloseTo(0.5, 3);
      expect(initial.secondOpacity).toBeCloseTo(0.5, 3);
      expect(initial.states).toEqual({
        'instance-a': 'state-off',
        'instance-b': 'state-off',
      });

      const firstSet = await browser.evaluate(
        'window.__FOLIO_SM__.setParameter("sm-react-export-badge", "parameter-lit", true, "instance-a");',
      );
      expect(firstSet).toBe(true);
      await browser.evaluate('window.__FOLIO_SM__.step(16);');
      const firstActivated = await readState();
      expect(firstActivated.firstOpacity).toBeCloseTo(1, 3);
      expect(firstActivated.secondOpacity).toBeCloseTo(0.5, 3);
      expect(firstActivated.states).toEqual({
        'instance-a': 'state-on',
        'instance-b': 'state-off',
      });

      const secondSet = await browser.evaluate(
        'window.__FOLIO_SM__.setParameter("sm-react-export-badge", "parameter-lit", true, "instance-b");',
      );
      expect(secondSet).toBe(true);
      await browser.evaluate('window.__FOLIO_SM__.step(16);');
      const bothActivated = await readState();
      expect(bothActivated.firstOpacity).toBeCloseTo(1, 3);
      expect(bothActivated.secondOpacity).toBeCloseTo(1, 3);
      expect(bothActivated.states).toEqual({
        'instance-a': 'state-on',
        'instance-b': 'state-on',
      });

      const firstReset = await browser.evaluate(
        'window.__FOLIO_SM__.setParameter("sm-react-export-badge", "parameter-lit", false, "instance-a");',
      );
      expect(firstReset).toBe(true);
      await browser.evaluate('window.__FOLIO_SM__.step(16);');
      const firstReturned = await readState();
      expect(firstReturned.firstOpacity).toBeCloseTo(0.5, 3);
      expect(firstReturned.secondOpacity).toBeCloseTo(1, 3);
      expect(firstReturned.states).toEqual({
        'instance-a': 'state-off',
        'instance-b': 'state-on',
      });
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      await reactFixture?.close();
    }
  }, 60_000);

it.skipIf(!hasOfficialReactDomTestRuntime())('runs the compiled React Component Character Physics export through official React DOM in Chromium with isolated instance input', async () => {
    let browser;
    let reactFixture;
    try {
      const { project, pageId } = createComponentCharacterPhysicsProject();
      const compiled = compileFolioProject(project, { target: 'react', pageId });
      reactFixture = await startReactDomExportServer(compiled.files);
      browser = await launchChromiumSession(reactFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-physics-react-dom-export-',
        matchUrlPrefix: reactFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 25_000,
        initialViewport: { width: 1280, height: 900 },
      });

      const reactRuntime = await browser.evaluate('window.__FOLIO_REACT_RUNTIME__');
      expect(reactRuntime).toEqual({ reactVersion: '19.3.1', renderer: 'react-dom' });

      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'compiled React export mounted both Component Character Physics instances',
      );
      await waitFor(
        browser,
        'window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === 2 && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().every((snapshot) => snapshot.active === true && snapshot.state.grounded === true && snapshot.state.groundedColliderId === "node:component-physics-platform")',
        'compiled React export grounded both characters on the shared platform',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');

      const initial = await browser.evaluate("(() => {\n  const readLeft = (id) => {\n    const node = document.querySelector('[data-folio-id=\"' + id + '\"]');\n    if (!node) throw new Error('Missing React-exported actor node: ' + id);\n    return node.getBoundingClientRect().left;\n  };\n  return {\n    firstLeft: readLeft('component-player-one__component-physics-hero'),\n    secondLeft: readLeft('component-player-two__component-physics-hero'),\n  };\n})()");
      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));");
      const firstMoved = await browser.evaluate("(() => {\n  for (let frame = 0; frame < 18; frame += 1) window.__FOLIO_SM__.step(16);\n  const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();\n  const readLeft = (id) => document.querySelector('[data-folio-id=\"' + id + '\"]').getBoundingClientRect().left;\n  return {\n    firstLeft: readLeft('component-player-one__component-physics-hero'),\n    secondLeft: readLeft('component-player-two__component-physics-hero'),\n    firstRight: Boolean(physics[0]?.input?.held?.right),\n    secondRight: Boolean(physics[1]?.input?.held?.right),\n  };\n})()");
      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keyup', { key: 'd', bubbles: true, cancelable: true }));");
      await browser.evaluate('for (let frame = 0; frame < 120; frame += 1) window.__FOLIO_SM__.step(16);');
      const firstStopped = await browser.evaluate("(() => ({\n  firstLeft: document.querySelector('[data-folio-id=\"component-player-one__component-physics-hero\"]').getBoundingClientRect().left,\n  secondLeft: document.querySelector('[data-folio-id=\"component-player-two__component-physics-hero\"]').getBoundingClientRect().left,\n  held: window.__FOLIO_SM__.getCharacterPhysicsSnapshots().map((entry) => Boolean(entry.input?.held?.right)),\n}))()");

      expect(firstMoved.firstRight).toBe(true);
      expect(firstMoved.secondRight).toBe(false);
      expect(firstMoved.firstLeft - initial.firstLeft).toBeGreaterThan(0.5);
      expect(firstMoved.secondLeft).toBeCloseTo(initial.secondLeft, 1);
      expect(firstStopped.held).toEqual([false, false]);

      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));");
      const secondMoved = await browser.evaluate("(() => {\n  for (let frame = 0; frame < 18; frame += 1) window.__FOLIO_SM__.step(16);\n  const physics = window.__FOLIO_SM__.getCharacterPhysicsSnapshots();\n  const readLeft = (id) => document.querySelector('[data-folio-id=\"' + id + '\"]').getBoundingClientRect().left;\n  return {\n    firstLeft: readLeft('component-player-one__component-physics-hero'),\n    secondLeft: readLeft('component-player-two__component-physics-hero'),\n    firstRight: Boolean(physics[0]?.input?.held?.right),\n    secondRight: Boolean(physics[1]?.input?.held?.right),\n  };\n})()");
      await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keyup', { key: 'l', bubbles: true, cancelable: true }));");

      expect(secondMoved.firstRight).toBe(false);
      expect(secondMoved.secondRight).toBe(true);
      expect(secondMoved.firstLeft).toBeCloseTo(firstStopped.firstLeft, 1);
      expect(secondMoved.secondLeft).toBeGreaterThan(firstStopped.secondLeft + 0.5);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      await reactFixture?.close();
    }
  }, 60_000);

it.skipIf(!hasOfficialReactDomTestRuntime())('runs the compiled React Component State Machine export through official React DOM in Chromium with per-instance isolation', async () => {
    let browser;
    let reactFixture;
    try {
      const { project, pageId } = createComponentStateMachineReactExportProject();
      const compiled = compileFolioProject(project, { target: 'react', pageId });
      reactFixture = await startReactDomExportServer(compiled.files);
      browser = await launchChromiumSession(reactFixture.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-component-state-machine-react-dom-export-',
        matchUrlPrefix: reactFixture.url,
        waitForComplete: true,
        commandTimeoutMs: 25_000,
        initialViewport: { width: 1280, height: 900 },
      });

      const reactRuntime = await browser.evaluate('window.__FOLIO_REACT_RUNTIME__');
      expect(reactRuntime).toEqual({ reactVersion: '19.3.1', renderer: 'react-dom' });

      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().filter((snapshot) => snapshot.machineId === "sm-react-export-badge").length === 2',
        'React TSX export mounted two isolated Component State Machine instances',
      );
      await browser.evaluate('window.__FOLIO_SM__.pause();');

      const readStateExpression = [
        '(() => {',
        '  const readOpacity = (id) => {',
        '    const node = Array.from(document.querySelectorAll("[data-folio-id]")).find((element) => element.getAttribute("data-folio-id") === id);',
        '    if (!node) throw new Error("Missing React-exported badge node: " + id);',
        '    return Number(getComputedStyle(node).opacity);',
        '  };',
        '  const states = Object.fromEntries(window.__FOLIO_SM__.getSnapshots().filter((snapshot) => snapshot.machineId === "sm-react-export-badge").map((snapshot) => [snapshot.instanceId, snapshot.activeStateId]));',
        '  return { firstOpacity: readOpacity("instance-a__react-export-state-machine-badge"), secondOpacity: readOpacity("instance-b__react-export-state-machine-badge"), states };',
        '})()',
      ].join("\n");
      const readState = () => browser.evaluate(readStateExpression);
      const initial = await readState();
      expect(initial.firstOpacity).toBeCloseTo(0.5, 3);
      expect(initial.secondOpacity).toBeCloseTo(0.5, 3);
      expect(initial.states).toEqual({
        'instance-a': 'state-off',
        'instance-b': 'state-off',
      });

      const firstSet = await browser.evaluate(
        'window.__FOLIO_SM__.setParameter("sm-react-export-badge", "parameter-lit", true, "instance-a");',
      );
      expect(firstSet).toBe(true);
      await browser.evaluate('window.__FOLIO_SM__.step(16);');
      const firstActivated = await readState();
      expect(firstActivated.firstOpacity).toBeCloseTo(1, 3);
      expect(firstActivated.secondOpacity).toBeCloseTo(0.5, 3);
      expect(firstActivated.states).toEqual({
        'instance-a': 'state-on',
        'instance-b': 'state-off',
      });

      const secondSet = await browser.evaluate(
        'window.__FOLIO_SM__.setParameter("sm-react-export-badge", "parameter-lit", true, "instance-b");',
      );
      expect(secondSet).toBe(true);
      await browser.evaluate('window.__FOLIO_SM__.step(16);');
      const bothActivated = await readState();
      expect(bothActivated.firstOpacity).toBeCloseTo(1, 3);
      expect(bothActivated.secondOpacity).toBeCloseTo(1, 3);
      expect(bothActivated.states).toEqual({
        'instance-a': 'state-on',
        'instance-b': 'state-on',
      });

      const firstReset = await browser.evaluate(
        'window.__FOLIO_SM__.setParameter("sm-react-export-badge", "parameter-lit", false, "instance-a");',
      );
      expect(firstReset).toBe(true);
      await browser.evaluate('window.__FOLIO_SM__.step(16);');
      const firstReturned = await readState();
      expect(firstReturned.firstOpacity).toBeCloseTo(0.5, 3);
      expect(firstReturned.secondOpacity).toBeCloseTo(1, 3);
      expect(firstReturned.states).toEqual({
        'instance-a': 'state-off',
        'instance-b': 'state-on',
      });
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
      await reactFixture?.close();
    }
  }, 60_000);

  it('profiles browser runtime scaling across 1, 2, 4, 8, and 16 Component actors', async () => {
    const actorCounts = [1, 2, 4, 8, 16];
    const scenarioMetrics = [];

    for (const actorCount of actorCounts) {
      let browser;
      let componentFixture;
      try {
        componentFixture = await startHtmlFixtureServer(
          buildComponentCharacterPhysicsHtml({ actorCount }),
        );
        browser = await launchChromiumSession(componentFixture.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-character-runtime-browser-perf-' + actorCount + '-',
          matchUrlPrefix: componentFixture.url,
          waitForComplete: true,
          commandTimeoutMs: 30_000,
          initialViewport: { width: 1280, height: 900 },
        });

        await waitFor(
          browser,
          'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === ' +
            actorCount +
            ' && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === ' + actorCount,
          actorCount + ' Component Character Runtime actors mounted for browser performance telemetry',
        );
        await waitFor(
          browser,
          'window.__FOLIO_SM__.getCharacterPhysicsSnapshots().length === ' + actorCount +
            ' && window.__FOLIO_SM__.getCharacterPhysicsSnapshots().every((snapshot) => snapshot.active === true && snapshot.state.grounded === true && snapshot.state.groundedColliderId === "node:component-physics-platform")',
          actorCount + ' Component Character Runtime actors grounded on the shared platform',
        );
        await browser.evaluate('window.__FOLIO_SM__.pause();');

        // Exercise every Component scope before collecting performance data:
        // all actors must mount, land on the same world collider, and receive
        // only their own configured movement key.
        const isolation = await browser.evaluate(`(() => {
          const runtime = window.__FOLIO_SM__;
          const actorCount = ${actorCount};
          const rightKeys = ${JSON.stringify(COMPONENT_CHARACTER_RIGHT_KEYS)};
          const getInstanceId = (index) => index === 0
            ? 'component-player-one'
            : index === 1
              ? 'component-player-two'
              : 'component-player-' + (index + 1);
          const readPositions = () => Array.from({ length: actorCount }, (_, index) => {
            const id = getInstanceId(index) + '__component-physics-hero';
            const node = document.querySelector('[data-folio-id="' + id + '"]');
            if (!node) throw new Error('Missing Component Character Runtime actor node: ' + id);
            return node.getBoundingClientRect().left;
          });

          for (let frame = 0; frame < 120; frame += 1) runtime.step(16);
          const initialPhysics = runtime.getCharacterPhysicsSnapshots();
          const rootMarkers = Array.from({ length: actorCount }, (_, index) => {
            const id = getInstanceId(index);
            return Boolean(document.querySelector('[data-folio-component-instance-id="' + id + '"]'));
          });
          const uniqueScopeCount = new Set(initialPhysics.map((snapshot) => snapshot.scopeKey)).size;
          const grounded = initialPhysics.length === actorCount && initialPhysics.every((snapshot) =>
            snapshot.active === true && snapshot.state.grounded === true &&
            snapshot.state.groundedColliderId === 'node:component-physics-platform');
          const reservedActionKeys = new Set([
            'a', 'arrowleft', 'd', 'arrowright', 'shift', 'space', 'w', 'arrowup',
            'c', 's', 'arrowdown', 'f', 'e', 'h', 'x', 'j', 'i',
          ]);
          const rightKeysAreIsolated = new Set(rightKeys).size === rightKeys.length &&
            rightKeys[0] === 'd' && rightKeys.slice(1).every((key) => !reservedActionKeys.has(key));
          const actionNames = ['left', 'right', 'run', 'jump', 'crouch', 'attack', 'dash', 'hurt', 'die'];
          const cases = [];

          for (let actorIndex = 0; actorIndex < actorCount; actorIndex += 1) {
            const beforePositions = readPositions();
            const key = rightKeys[actorIndex];
            document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
            for (let frame = 0; frame < 18; frame += 1) runtime.step(16);
            const duringPhysics = runtime.getCharacterPhysicsSnapshots();
            const activeActionsByActor = duringPhysics.map((snapshot) => actionNames.filter((action) =>
              snapshot.input && snapshot.input.held && snapshot.input.held[action] === true,
            ));
            const duringPositions = readPositions();
            document.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
            for (let frame = 0; frame < 120; frame += 1) runtime.step(16);
            cases.push({
              actorIndex,
              key,
              activeActionsByActor,
              deltaByActor: duringPositions.map((position, index) => position - beforePositions[index]),
            });
          }

          return {
            actorCount: initialPhysics.length,
            activeCount: initialPhysics.filter((snapshot) => snapshot.active === true).length,
            rootMarkerCount: rootMarkers.filter(Boolean).length,
            uniqueScopeCount,
            grounded,
            rightKeysAreIsolated,
            actorPhysics: initialPhysics.map((snapshot) => ({
              scopeKey: snapshot.scopeKey,
              active: snapshot.active,
              grounded: snapshot.state?.grounded,
              groundedColliderId: snapshot.state?.groundedColliderId,
              position: snapshot.state?.position,
              velocity: snapshot.state?.velocity,
              colliders: snapshot.sampling?.colliders?.map((collider) => ({
                id: collider.id,
                x: collider.x,
                y: collider.y,
                width: collider.width,
                height: collider.height,
              })),
            })),
            cases,
          };
        })()`);

        expect(isolation.actorCount).toBe(actorCount);
        expect(isolation.activeCount).toBe(actorCount);
        expect(isolation.rootMarkerCount).toBe(actorCount);
        expect(isolation.uniqueScopeCount).toBe(actorCount);
        expect(
          isolation.grounded,
          JSON.stringify({ actorCount, actors: isolation.actorPhysics }),
        ).toBe(true);
        expect(isolation.rightKeysAreIsolated).toBe(true);
        expect(isolation.cases).toHaveLength(actorCount);
        for (const scenario of isolation.cases) {
          expect(scenario.activeActionsByActor).toHaveLength(actorCount);
          for (let actorIndex = 0; actorIndex < actorCount; actorIndex += 1) {
            expect(scenario.activeActionsByActor[actorIndex]).toEqual(
              actorIndex === scenario.actorIndex ? ['right'] : [],
            );
          }
          expect(scenario.deltaByActor[scenario.actorIndex]).toBeGreaterThan(0.5);
          expect(scenario.deltaByActor.every((delta, index) =>
            index === scenario.actorIndex || Math.abs(delta) < 0.05,
          )).toBe(true);
        }

        await browser.send('Emulation.setCPUThrottlingRate', { rate: browserRuntimeCpuThrottleRate });

        const hostMetadata = {
          cpuThrottleRate: browserRuntimeCpuThrottleRate,
          hostPlatform: process.platform,
          hostArchitecture: process.arch,
          hostOsRelease: os.release(),
          hostCpuModel: os.cpus()[0]?.model ?? null,
          hostLogicalCpuCount: os.cpus().length,
          hostMemoryTotalBytes: os.totalmem(),
          hostMemoryFreeBytes: os.freemem(),
        };
        const browserMetrics = await browser.evaluate(`(async () => {
          const runtime = window.__FOLIO_SM__;
          const nodeIds = Array.from({ length: ${actorCount} }, (_, index) => {
            const instanceId = index === 0
              ? 'component-player-one'
              : index === 1
                ? 'component-player-two'
                : 'component-player-' + (index + 1);
            return [
              instanceId + '__component-physics-hero',
              instanceId + '__component-physics-hair',
            ];
          }).flat();
          const nodes = nodeIds.map((id) => {
            const element = document.querySelector('[data-folio-id="' + id + '"]');
            if (!element) throw new Error('Missing rendered Component Runtime node: ' + id);
            return element;
          });
          let layoutChecksum = 0;

          // Exercise independent instance input paths while advancing at a
          // fixed 60 Hz simulation delta.
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
          for (let frame = 0; frame < 24; frame += 1) runtime.step(16);

          // Start observers after warm-up so page-load and initialization tasks
          // are not misreported as measured-frame stalls.
          const longTasks = [];
          let observer = null;
          if (typeof PerformanceObserver !== 'undefined' &&
              PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
            observer = new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) longTasks.push(entry.duration);
            });
            observer.observe({ type: 'longtask', buffered: false });
          }
          const heapBeforeBytes = performance.memory?.usedJSHeapSize ?? null;
          const samplesMs = [];
          const frameIntervalsMs = [];
          let previousRafTimestamp = await new Promise((resolve) => requestAnimationFrame(resolve));
          for (let frame = 0; frame < 120; frame += 1) {
            const startedAt = performance.now();
            runtime.step(16);
            // Force style/layout reads after each update to include the browser
            // DOM update path, not only the pure TypeScript runtime kernel.
            for (const node of nodes) {
              const rect = node.getBoundingClientRect();
              const transform = getComputedStyle(node).transform;
              layoutChecksum += rect.left + rect.top + rect.width + rect.height +
                (transform === 'none' ? 0 : 1);
            }
            samplesMs.push(performance.now() - startedAt);

            // Yield per sample so rAF cadence and Long Task observation see
            // individual frame workloads instead of one synthetic batch task.
            const rafTimestamp = await new Promise((resolve) => requestAnimationFrame(resolve));
            frameIntervalsMs.push(rafTimestamp - previousRafTimestamp);
            previousRafTimestamp = rafTimestamp;
          }

          document.dispatchEvent(new KeyboardEvent('keyup', { key: 'd', bubbles: true }));
          document.dispatchEvent(new KeyboardEvent('keyup', { key: 'l', bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 0));
          observer?.disconnect();

          const sorted = [...samplesMs].sort((a, b) => a - b);
          const sortedFrameIntervals = [...frameIntervalsMs].sort((a, b) => a - b);
          const percentile = (values, fraction) =>
            values[Math.min(values.length - 1, Math.ceil(values.length * fraction) - 1)];
          const rounded = (value) => Math.round(value * 1000) / 1000;
          const heapAfterBytes = performance.memory?.usedJSHeapSize ?? null;
          return {
            browserUserAgent: navigator.userAgent,
            hardwareConcurrency: navigator.hardwareConcurrency ?? null,
            deviceMemoryGb: navigator.deviceMemory ?? null,
            viewport: { width: innerWidth, height: innerHeight },
            devicePixelRatio,
            actors: runtime.getSnapshots().length,
            physicsActors: runtime.getCharacterPhysicsSnapshots().length,
            renderedNodesPerFrame: nodes.length,
            sampleCount: samplesMs.length,
            p50Ms: rounded(percentile(sorted, 0.50)),
            p95Ms: rounded(percentile(sorted, 0.95)),
            p99Ms: rounded(percentile(sorted, 0.99)),
            maxMs: rounded(sorted[sorted.length - 1]),
            over16_67ms: samplesMs.filter((sample) => sample > 16.67).length,
            over33_33ms: samplesMs.filter((sample) => sample > 33.33).length,
            rafSampleCount: frameIntervalsMs.length,
            rafP50Ms: rounded(percentile(sortedFrameIntervals, 0.50)),
            rafP95Ms: rounded(percentile(sortedFrameIntervals, 0.95)),
            rafP99Ms: rounded(percentile(sortedFrameIntervals, 0.99)),
            rafMaxMs: rounded(sortedFrameIntervals[sortedFrameIntervals.length - 1]),
            // rAF timestamps are browser-scheduled and commonly quantize to
            // ~16.7 ms on a 60 Hz display. Keep a small scheduling tolerance
            // so normal 16.7 ms cadence is not mislabeled as a missed frame.
            rafOver17_5ms: frameIntervalsMs.filter((sample) => sample > 17.5).length,
            rafOver34ms: frameIntervalsMs.filter((sample) => sample > 34).length,
            longTaskCount: longTasks.length,
            longestLongTaskMs: longTasks.length ? rounded(Math.max(...longTasks)) : null,
            heapBeforeBytes,
            heapAfterBytes,
            heapDeltaBytes: heapBeforeBytes === null || heapAfterBytes === null
              ? null
              : heapAfterBytes - heapBeforeBytes,
            layoutChecksum: rounded(layoutChecksum),
          };
        })()`);
        const metrics = { ...hostMetadata, requestedActors: actorCount, ...browserMetrics };
        scenarioMetrics.push(metrics);

        expect(metrics.actors).toBe(actorCount);
        expect(metrics.physicsActors).toBe(actorCount);
        expect(metrics.sampleCount).toBe(120);
        expect(metrics.rafSampleCount).toBe(120);
        expect(metrics.p50Ms).toBeGreaterThanOrEqual(0);
        expect(metrics.rafP50Ms).toBeGreaterThan(0);
        expect(metrics.p95Ms).toBeGreaterThanOrEqual(metrics.p50Ms);
        expect(Number.isFinite(metrics.layoutChecksum)).toBe(true);
        expect(browser.consoleErrors ?? []).toEqual([]);
        expect(browser.pageErrors ?? []).toEqual([]);
      } finally {
        if (browser) {
          await browser.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
          await browser.close();
        }
        if (componentFixture?.server) {
          await new Promise((resolve) => componentFixture.server.close(resolve));
        }
      }
    }

    // No machine-specific pass threshold: use these results to compare actor
    // scaling on CI and on the intended low-spec target device.
    process.stdout.write(
      '[FOLIO_BROWSER_RUNTIME_PERF] ' + JSON.stringify(scenarioMetrics) + String.fromCharCode(10),
    );
  }, 120_000);

});

describe('Component State Machine rig constraint isolation — Chromium E2E', () => {
  it.each(['aim', 'follow', 'ik'])(
    'keeps %s target parameters and bone poses isolated between two Component Instances',
    async (kind) => {
      let browser;
      let fixture;
      try {
        fixture = await startHtmlFixtureServer(buildComponentConstraintRuntimeHtml(kind));
        browser = await launchChromiumSession(fixture.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-component-constraint-' + kind + '-',
          matchUrlPrefix: fixture.url,
          waitForComplete: true,
          commandTimeoutMs: 20_000,
          initialViewport: { width: 1280, height: 900 },
        });
        await waitFor(
          browser,
          'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
          'two ' + kind + ' component State Machine instances mounted',
        );
        await waitFor(
          browser,
          'document.querySelector(\'[data-folio-id="constraint-instance-a__constraint-body"]\') && document.querySelector(\'[data-folio-id="constraint-instance-b__constraint-body"]\')',
          'both constraint component instances rendered with scoped node IDs',
        );
        await browser.evaluate('window.__FOLIO_SM__.pause();');

        const focusNodeId = kind === 'aim' ? 'constraint-body' : 'constraint-tip';
        const readState = await browser.evaluate(`(() => {
          const readAngle = (instanceId) => {
            const element = document.querySelector('[data-folio-id="' + instanceId + '__' + '${focusNodeId}' + '"]');
            if (!element) throw new Error('Missing constrained node for ' + instanceId);
            const transform = getComputedStyle(element).transform;
            const matrix = new DOMMatrixReadOnly(transform === 'none' ? 'matrix(1,0,0,1,0,0)' : transform);
            return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
          };
          return {
            first: readAngle('constraint-instance-a'),
            second: readAngle('constraint-instance-b'),
            snapshots: window.__FOLIO_SM__.getSnapshots().map((snapshot) => ({
              instanceId: snapshot.instanceId,
              targetX: snapshot.parameters.find((parameter) => parameter.id === 'target-x')?.value,
              targetY: snapshot.parameters.find((parameter) => parameter.id === 'target-y')?.value,
            })),
          };
        })()`);
        expect(readState.snapshots.map((snapshot) => snapshot.instanceId).sort()).toEqual([
          'constraint-instance-a',
          'constraint-instance-b',
        ]);
        expect(readState.first).toBeCloseTo(readState.second, 1);

        const nextTarget = kind === 'aim'
          ? { x: 20, y: 150 }
          : { x: 80, y: 0 };
        const updated = await browser.evaluate(`(() => {
          const runtime = window.__FOLIO_SM__;
          const machineId = 'component-constraint-machine';
          const instanceId = 'constraint-instance-a';
          const xOk = runtime.setParameter(machineId, 'target-x', ${nextTarget.x}, instanceId);
          const yOk = runtime.setParameter(machineId, 'target-y', ${nextTarget.y}, instanceId);
          runtime.step(0);
          const readAngle = (id) => {
            const element = document.querySelector('[data-folio-id="' + id + '__' + '${focusNodeId}' + '"]');
            const transform = getComputedStyle(element).transform;
            const matrix = new DOMMatrixReadOnly(transform === 'none' ? 'matrix(1,0,0,1,0,0)' : transform);
            return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
          };
          return {
            xOk, yOk,
            first: readAngle('constraint-instance-a'),
            second: readAngle('constraint-instance-b'),
            snapshots: runtime.getSnapshots().map((snapshot) => ({
              instanceId: snapshot.instanceId,
              targetX: snapshot.parameters.find((parameter) => parameter.id === 'target-x')?.value,
              targetY: snapshot.parameters.find((parameter) => parameter.id === 'target-y')?.value,
            })),
          };
        })()`);
        expect(updated.xOk).toBe(true);
        expect(updated.yOk).toBe(true);
        expect(updated.snapshots.find((snapshot) => snapshot.instanceId === 'constraint-instance-a')?.targetY).toBe(nextTarget.y);
        expect(updated.snapshots.find((snapshot) => snapshot.instanceId === 'constraint-instance-b')?.targetY).toBe(kind === 'aim' ? 50 : 100);
        expect(Math.abs(updated.first - readState.first)).toBeGreaterThan(kind === 'follow' ? 20 : 30);
        expect(updated.second).toBeCloseTo(readState.second, 1);
        expect(browser.consoleErrors ?? []).toEqual([]);
        expect(browser.pageErrors ?? []).toEqual([]);
      } finally {
        await browser?.close();
        if (fixture?.server) {
          await new Promise((resolve) => fixture.server.close(resolve));
        }
      }
    },
    30_000,
  );
});
