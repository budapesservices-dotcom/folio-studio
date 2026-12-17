import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPathSkinningBenchmarkScene } from '../scripts/pathSkinningBenchmark.ts';
import { createAnimationClip, recordRigPoseSnapshotInClip } from '../src/engines/animation/index.ts';
import { createComponentInstance } from '../src/core/document/components.ts';
import { serializeDocumentToSvgString } from '../src/app/visualExport.ts';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();

async function startSvgFixtureServer(svg) {
  const server = http.createServer((req, res) => {
    if ((req.url || '/').split('?')[0] !== '/bone-path-smil-duration.html') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset="utf-8"></head><body>' + svg + '</body></html>');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('SVG duration fixture did not expose a port.');
  }
  return {
    url: 'http://127.0.0.1:' + address.port + '/bone-path-smil-duration.html',
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function buildMixedDurationBonePathSvg() {
  const scene = createPathSkinningBenchmarkScene(1, 16, 'Mixed Duration Bone Path SMIL');
  const rig = scene.document.rigs?.[0];
  if (!rig) throw new Error('Mixed duration fixture did not produce a rig.');

  let boneClip = createAnimationClip({
    id: 'mixed-duration-bone-clip',
    pageId: 'mixed-duration-page',
    name: 'Finite Bone Pose',
    durationMs: 1000,
    loop: false,
    autoplay: true,
  });
  boneClip = recordRigPoseSnapshotInClip(boneClip, rig, 0, {
    [rig.id]: {
      [scene.rootBoneId]: { rotationDeg: 0 },
      [scene.childBoneId]: { rotationDeg: 0 },
    },
  });
  boneClip = recordRigPoseSnapshotInClip(boneClip, rig, 1000, {
    [rig.id]: {
      [scene.rootBoneId]: { rotationDeg: 18 },
      [scene.childBoneId]: { rotationDeg: 70, stretch: 1.08 },
    },
  }, { easing: 'linear' });

  const longerTransformClip = {
    ...createAnimationClip({
      id: 'mixed-duration-transform-clip',
      pageId: 'mixed-duration-page',
      name: 'Longer Path Transform',
      durationMs: 1500,
      loop: false,
      autoplay: true,
    }),
    tracks: [{
      id: 'mixed-duration-x-track',
      targetNodeId: 'skin-path-0',
      property: 'x',
      keyframes: [
        { id: 'mixed-duration-x-0', timeMs: 0, value: 0, easing: 'linear' },
        { id: 'mixed-duration-x-1', timeMs: 1500, value: 90, easing: 'linear' },
      ],
    }],
  };

  return serializeDocumentToSvgString(scene.document, [], {
    embedAnimations: true,
    activeClips: [boneClip, longerTransformClip],
  });
}

function buildComponentInstanceBonePathSvg() {
  const scene = createPathSkinningBenchmarkScene(1, 16, 'Component Instance Bone Path SMIL');
  const rig = scene.document.rigs?.[0];
  if (!rig) throw new Error('Component Instance fixture did not produce a rig.');

  let clip = createAnimationClip({
    id: 'component-bone-path-clip',
    pageId: 'component-master',
    name: 'Component Bone Deformation',
    durationMs: 1000,
    loop: false,
    autoplay: true,
  });
  clip = recordRigPoseSnapshotInClip(clip, rig, 0, {
    [rig.id]: {
      [scene.rootBoneId]: { rotationDeg: 0 },
      [scene.childBoneId]: { rotationDeg: 0 },
    },
  });
  clip = recordRigPoseSnapshotInClip(clip, rig, 1000, {
    [rig.id]: {
      [scene.rootBoneId]: { rotationDeg: 18 },
      [scene.childBoneId]: { rotationDeg: 70, stretch: 1.08 },
    },
  }, { easing: 'linear' });

  const component = {
    id: 'svg-bone-rig-component',
    name: 'SVG Bone Rig Component',
    document: scene.document,
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    animations: [clip],
  };
  const instance = createComponentInstance(component, 48, 36, 'svg-bone-rig-instance');
  const hostDocument = {
    ...scene.document,
    id: 'svg-bone-rig-instance-host',
    nodes: [instance],
    rigs: [],
  };

  return serializeDocumentToSvgString(hostDocument, [component], { embedAnimations: true });
}

describe('Bone Path SMIL — mixed finite clip durations (Chromium)', () => {
  let fixture = null;
  let browser = null;

  beforeAll(async () => {
    if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    if (typeof WebSocket === 'undefined') throw new Error('Node WebSocket API is unavailable.');
    fixture = await startSvgFixtureServer(buildMixedDurationBonePathSvg() + buildComponentInstanceBonePathSvg());
    browser = await launchChromiumSession(fixture.url, {
      chromiumBin: chromium,
      profilePrefix: 'folio-bone-path-smil-duration-',
      matchUrlPrefix: 'http://127.0.0.1:',
      waitForComplete: true,
      commandTimeoutMs: 30000,
      initialViewport: { width: 1280, height: 900 },
    });
    const ready = await browser.evaluate(`(() => {
      const root = document.querySelector('svg');
      const path = root && Array.from(root.querySelectorAll('path'))
        .find((candidate) => candidate.querySelector('animate[attributeName="d"]'));
      return Boolean(root && typeof root.setCurrentTime === 'function' && path);
    })()`);
    if (!ready) throw new Error('Mixed-duration export did not emit a Bone Path SMIL animation.');
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    browser = null;
    await fixture?.close();
    fixture = null;
  });

  it('uses the longest finite clip as the SVG clock while each clip clamps at its own final pose', async () => {
    if (!browser) throw new Error('Chromium fixture was not initialized.');
    await browser.evaluate(`(() => {
      const root = document.querySelector('svg');
      root.pauseAnimations();
      root.setCurrentTime(0);
    })()`);
    await delay(80);
    const atStart = await browser.evaluate(`(() => {
      const path = Array.from(document.querySelector('svg').querySelectorAll('path'))
        .find((candidate) => candidate.querySelector('animate[attributeName="d"]'));
      const animation = path?.querySelector('animate[attributeName="d"]');
      const transform = path?.getCTM();
      if (!path || !animation) return { duration: '', geometry: '', transformX: 0 };
      const length = path.getTotalLength();
      const sample = path.getPointAtLength(length * 0.61);
      return {
        duration: animation.getAttribute('dur') || '',
        geometry: [length, sample.x, sample.y].map((value) => Number(value.toFixed(4))).join(','),
        transformX: Number(transform?.e?.toFixed(4) ?? 0),
      };
    })()`);

    await browser.evaluate(`document.querySelector('svg').setCurrentTime(0.75)`);
    await delay(80);
    const atMid = await browser.evaluate(`(() => {
      const path = Array.from(document.querySelector('svg').querySelectorAll('path'))
        .find((candidate) => candidate.querySelector('animate[attributeName="d"]'));
      const length = path?.getTotalLength() ?? 0;
      const sample = path?.getPointAtLength(length * 0.61);
      return {
        geometry: sample ? [length, sample.x, sample.y].map((value) => Number(value.toFixed(4))).join(',') : '',
        transformX: Number(path?.getCTM()?.e?.toFixed(4) ?? 0),
      };
    })()`);

    await browser.evaluate(`document.querySelector('svg').setCurrentTime(1.25)`);
    await delay(80);
    const atLate = await browser.evaluate(`(() => {
      const path = Array.from(document.querySelector('svg').querySelectorAll('path'))
        .find((candidate) => candidate.querySelector('animate[attributeName="d"]'));
      const animation = path?.querySelector('animate[attributeName="d"]');
      return {
        duration: animation?.getAttribute('dur') || '',
        transformX: Number(path?.getCTM()?.e?.toFixed(4) ?? 0),
      };
    })()`);

    expect(atStart.duration).toBe('1.5s');
    expect(atMid.geometry).not.toBe('');
    expect(atMid.geometry).not.toBe(atStart.geometry);
    expect(atMid.transformX).toBeGreaterThan(atStart.transformX + 1);
    expect(atLate.duration).toBe('1.5s');
    expect(atLate.transformX).toBeGreaterThan(atMid.transformX + 1);
    expect(browser.consoleErrors ?? []).toEqual([]);
    expect(browser.pageErrors ?? []).toEqual([]);
  }, 30_000);

  it('recursively exports and animates Bone Path SMIL inside a Component Instance in Chromium', async () => {
    if (!browser) throw new Error('Chromium fixture was not initialized.');
    const ready = await browser.evaluate(`(() => {
      const roots = Array.from(document.querySelectorAll('svg'));
      const root = roots[1];
      const path = root && Array.from(root.querySelectorAll('path'))
        .find((candidate) => candidate.querySelector('animate[attributeName="d"]'));
      return Boolean(root && typeof root.setCurrentTime === 'function' && path);
    })()`);
    expect(ready).toBe(true);

    await browser.evaluate(`(() => {
      const root = document.querySelectorAll('svg')[1];
      root.pauseAnimations();
      root.setCurrentTime(0);
    })()`);
    await delay(80);
    const atStart = await browser.evaluate(`(() => {
      const root = document.querySelectorAll('svg')[1];
      const path = Array.from(root.querySelectorAll('path'))
        .find((candidate) => candidate.querySelector('animate[attributeName="d"]'));
      const animation = path?.querySelector('animate[attributeName="d"]');
      if (!path || !animation) return { duration: '', geometry: '' };
      const length = path.getTotalLength();
      const sample = path.getPointAtLength(length * 0.61);
      return {
        duration: animation.getAttribute('dur') || '',
        geometry: [length, sample.x, sample.y].map((value) => Number(value.toFixed(4))).join(','),
      };
    })()`);

    await browser.evaluate(`document.querySelectorAll('svg')[1].setCurrentTime(0.75)`);
    await delay(80);
    const atMid = await browser.evaluate(`(() => {
      const root = document.querySelectorAll('svg')[1];
      const path = Array.from(root.querySelectorAll('path'))
        .find((candidate) => candidate.querySelector('animate[attributeName="d"]'));
      if (!path) return { geometry: '' };
      const length = path.getTotalLength();
      const sample = path.getPointAtLength(length * 0.61);
      return {
        geometry: [length, sample.x, sample.y].map((value) => Number(value.toFixed(4))).join(','),
      };
    })()`);

    expect(atStart.duration).toBe('1s');
    expect(atStart.geometry).not.toBe('');
    expect(atMid.geometry).not.toBe('');
    expect(atMid.geometry).not.toBe(atStart.geometry);
    expect(browser.consoleErrors ?? []).toEqual([]);
    expect(browser.pageErrors ?? []).toEqual([]);
  }, 30_000);
});
