import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createBlankProject,
  createEllipseNode,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { createComponentInstance } from '../src/core/document/components';
import { createLogicConnection, createLogicGraph, createLogicNode } from '../src/engines/prototype';

const STABLE_TIME = '2026-12-22T00:00:00.000Z';

function createClip(id, pageId, targetNodeId, property, startValue, endValue) {
  return {
    id,
    name: id,
    pageId,
    durationMs: 1000,
    loop: true,
    autoplay: false,
    tracks: [{
      id: `${id}-track`,
      targetNodeId,
      property,
      keyframes: [
        { id: `${id}-start`, timeMs: 0, value: startValue, easing: 'linear' },
        { id: `${id}-end`, timeMs: 1000, value: endValue, easing: 'ease-in-out' },
      ],
    }],
    createdAt: STABLE_TIME,
    updatedAt: STABLE_TIME,
  };
}

function createStateMachine(id, pageId, idleClipId, activeClipId) {
  return {
    id,
    name: `${id} State Machine`,
    schemaVersion: 1,
    pageId,
    enabled: true,
    defaultStateId: 'state-idle',
    exitBehavior: 'hold-last-pose',
    parameters: [
      { id: 'parameter-active', name: 'active', type: 'boolean', defaultValue: false },
    ],
    states: [
      {
        id: 'state-idle',
        name: 'Idle',
        clipId: idleClipId,
        speed: 1,
        playbackMode: 'loop',
      },
      {
        id: 'state-active',
        name: 'Active',
        clipId: activeClipId,
        speed: 1.15,
        playbackMode: 'loop',
      },
    ],
    transitions: [
      {
        id: 'transition-idle-active',
        fromStateId: 'state-idle',
        toStateId: 'state-active',
        priority: 1,
        hasExitTime: false,
        durationMs: 180,
        easing: 'ease-in-out',
        interruptionPolicy: 'any',
        conditions: [
          { id: 'condition-active', parameterId: 'parameter-active', op: 'isTrue' },
        ],
      },
      {
        id: 'transition-active-idle',
        fromStateId: 'state-active',
        toStateId: 'state-idle',
        priority: 1,
        hasExitTime: false,
        durationMs: 180,
        easing: 'ease-in-out',
        interruptionPolicy: 'any',
        conditions: [
          { id: 'condition-inactive', parameterId: 'parameter-active', op: 'isFalse' },
        ],
      },
    ],
    createdAt: STABLE_TIME,
    updatedAt: STABLE_TIME,
  };
}

function createComplexFixture() {
  const project = createBlankProject('Complex Cross Process Determinism Fixture');
  project.metadata.createdAt = STABLE_TIME;
  project.metadata.updatedAt = STABLE_TIME;

  const page = project.pages[0];
  const surface = {
    ...createRectNode(0),
    id: 'component-card-surface',
    name: 'Card Surface',
    x: 0,
    y: 0,
    width: 320,
    height: 190,
    style: { fill: '#24324A', stroke: '#64748B', strokeWidth: 1, radius: 18 },
  };
  const title = {
    ...createTextNode(0),
    id: 'component-card-title',
    name: 'Card Title',
    x: 24,
    y: 24,
    width: 272,
    height: 48,
    text: 'Component fixture',
    style: {
      ...createTextNode(0).style,
      fill: '#F8FAFC',
      fontSize: 26,
      fontWeight: 700,
      textAlign: 'left',
    },
  };
  const indicator = {
    ...createEllipseNode(0),
    id: 'component-card-indicator',
    name: 'Status Indicator',
    x: 24,
    y: 104,
    width: 18,
    height: 18,
    style: { fill: '#22C55E', stroke: '#166534', strokeWidth: 1 },
  };

  const componentClipIdle = createClip(
    'component-clip-idle',
    'component-master',
    surface.id,
    'fill',
    '#24324A',
    '#2B3B56',
  );
  const componentClipActive = createClip(
    'component-clip-active',
    'component-master',
    indicator.id,
    'scale',
    1,
    1.2,
  );

  const component = {
    id: 'component-interactive-card',
    name: 'InteractiveCard',
    document: {
      id: 'document-interactive-card',
      name: 'InteractiveCard',
      width: 320,
      height: 190,
      background: '#00000000',
      nodes: [surface, title, indicator],
    },
    variants: [{
      id: 'variant-axis-tone',
      name: 'Tone',
      defaultOptionId: 'variant-tone-dark',
      options: [
        {
          id: 'variant-tone-dark',
          label: 'Dark',
          overrides: {
            [surface.id]: { fill: '#24324A' },
          },
        },
        {
          id: 'variant-tone-light',
          label: 'Light',
          overrides: {
            [surface.id]: { fill: '#E2E8F0' },
            [title.id]: { fill: '#0F172A' },
          },
        },
      ],
    }],
    slots: [{
      id: 'slot-card-title',
      name: 'Title',
      targetNodeId: title.id,
      defaultText: 'Default slot title',
    }],
    nodeLogicEnabled: true,
    animations: [componentClipIdle, componentClipActive],
    stateMachines: [
      createStateMachine(
        'component-state-machine',
        'component-master',
        componentClipIdle.id,
        componentClipActive.id,
      ),
    ],
    createdAt: STABLE_TIME,
    updatedAt: STABLE_TIME,
  };

  const instance = createComponentInstance(component, 360, 180, 'page-card-instance');
  instance.slotAssignments = {
    'slot-card-title': { text: 'Assigned from page instance' },
  };
  instance.overrides = {
    [indicator.id]: { fill: '#F59E0B' },
  };

  const asset = {
    id: 'asset-fixture-pixel',
    name: 'fixture-pixel.png',
    kind: 'image',
    mimeType: 'image/png',
    source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvMwAAAAASUVORK5CYII=',
    createdAt: STABLE_TIME,
    width: 1,
    height: 1,
  };
  const image = {
    id: 'page-fixture-image',
    type: 'image',
    name: 'Bundled Fixture Image',
    assetId: asset.id,
    alt: 'One pixel export fixture',
    naturalWidth: 1,
    naturalHeight: 1,
    x: 40,
    y: 190,
    width: 24,
    height: 24,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fit: 'cover', radius: 4, stroke: 'none', strokeWidth: 0 },
  };

  const pageClipIdle = createClip(
    'page-clip-idle',
    page.id,
    image.id,
    'opacity',
    0.75,
    0.85,
  );
  const pageClipActive = createClip(
    'page-clip-active',
    page.id,
    image.id,
    'opacity',
    0.85,
    1,
  );

  const clickSurface = createLogicNode({
    id: 'component-logic-click',
    type: 'event.on-click',
    x: 0,
    y: 0,
    data: { targetNodeId: surface.id, mode: 'click' },
  });
  const setSurfaceFill = createLogicNode({
    id: 'component-logic-set-fill',
    type: 'action.set-layer',
    x: 260,
    y: 0,
    data: {
      targetMode: 'override',
      targetNodeId: surface.id,
      property: 'fill',
      fill: '#0F766E',
    },
  });
  const componentGraph = createLogicGraph({
    id: 'component-logic-graph',
    name: 'Card Interaction',
    scope: 'component',
    targetId: component.id,
    nodes: [clickSurface, setSurfaceFill],
    connections: [
      createLogicConnection({
        id: 'component-logic-connection',
        sourceNodeId: clickSurface.id,
        sourcePortId: 'exec',
        targetNodeId: setSurfaceFill.id,
        targetPortId: 'exec',
      }),
    ],
    now: STABLE_TIME,
  });

  const pageStateMachine = createStateMachine(
    'page-state-machine',
    page.id,
    pageClipIdle.id,
    pageClipActive.id,
  );

  project.components = [component];
  project.logicGraphs = [componentGraph];
  project.assets = [asset];
  project.animations = [pageClipIdle, pageClipActive];
  project.stateMachines = [pageStateMachine];
  project.pages = [{
    ...page,
    document: {
      ...page.document,
      nodes: [instance, image],
    },
  }];

  return project;
}

describe('Complex cross-process export determinism', () => {
  it('preserves byte-identical HTML/CSS and React exports for components, Node Logic, state machines, animations, variants, slots, and binary assets', () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), 'folio-export-complex-process-'));
    const inputPath = join(tempDirectory, 'complex-project.json');
    const workerPath = resolve(process.cwd(), 'tests/exportDeterminismWorker.test.mjs');
    const vitestPath = resolve(process.cwd(), 'node_modules/vitest/vitest.mjs');
    writeFileSync(inputPath, JSON.stringify(createComplexFixture()), 'utf8');

    const runWorker = (outputName) => {
      const outputPath = join(tempDirectory, outputName);
      const child = spawnSync(
        process.execPath,
        [vitestPath, 'run', workerPath, '--reporter=dot'],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          timeout: 120000,
          maxBuffer: 16 * 1024 * 1024,
          env: {
            ...process.env,
            FOLIO_EXPORT_DETERMINISM_WORKER: '1',
            FOLIO_EXPORT_DETERMINISM_INPUT: inputPath,
            FOLIO_EXPORT_DETERMINISM_OUTPUT: outputPath,
          },
        },
      );
      if (child.error) throw child.error;
      if (child.status !== 0) {
        throw new Error(
          `Complex cross-process export worker failed (status=${String(child.status)}).` +
            `\nstdout:\n${child.stdout}\nstderr:\n${child.stderr}`,
        );
      }
      return JSON.parse(readFileSync(outputPath, 'utf8'));
    };

    try {
      const firstProcess = runWorker('first-complex-process.json');
      const secondProcess = runWorker('second-complex-process.json');
      expect(secondProcess).toEqual(firstProcess);
      for (const target of ['html-css', 'react']) {
        expect(firstProcess[target].files.length).toBeGreaterThan(0);
        expect(firstProcess[target].zipBase64.length).toBeGreaterThan(0);
        expect(firstProcess[target].files.some((file) => file.path === 'folio-integrity.json')).toBe(false);
      }
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  }, 150000);
});
