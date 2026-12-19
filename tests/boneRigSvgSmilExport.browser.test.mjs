import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPathSkinningBenchmarkScene } from '../scripts/pathSkinningBenchmark.ts';
import {
  createAnimationClip,
  recordRigPoseSnapshotInClip,
} from '../src/engines/animation/index.ts';
import { serializeDocumentToSvgString } from '../src/app/visualExport.ts';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();

async function startSvgFixtureServer(svg) {
  const server = http.createServer((req, res) => {
    if ((req.url || '/').split('?')[0] !== '/bone-path-smil.html') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset="utf-8"></head><body>' + svg + '</body></html>');
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Bone Path SMIL fixture did not expose an HTTP port.');
  }
  return {
    url: 'http://127.0.0.1:' + address.port + '/bone-path-smil.html',
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

function buildBonePathSmilSvg() {
  const scene = createPathSkinningBenchmarkScene(1, 16, 'Chromium Bone Path SMIL');
  const sourceRig = scene.document.rigs?.[0];
  if (!sourceRig) throw new Error('Bone Path SMIL fixture did not produce a rig.');
  const rig = {
    ...sourceRig,
    bones: sourceRig.bones.map((bone) => bone.id === scene.childBoneId
      ? {
          ...bone,
          capabilities: { ...bone.capabilities, elasticSpring: true },
          secondaryMotion: {
            stiffness: 120,
            damping: 12,
            inertiaSeconds: 0.2,
            linearInertiaSeconds: 0.06,
            maxAngleDeg: 45,
          },
        }
      : bone),
  };
  const document = { ...scene.document, rigs: [rig] };

  let clip = createAnimationClip({
    id: 'chromium-bone-path-smil-clip',
    pageId: 'chromium-bone-path-smil-page',
    name: 'Chromium Bone Path SMIL',
    durationMs: 1000,
    loop: true,
    autoplay: true,
  });
  clip = recordRigPoseSnapshotInClip(clip, rig, 0, {
    [rig.id]: {
      [scene.rootBoneId]: { rotationDeg: 0 },
      [scene.childBoneId]: { rotationDeg: 0 },
    },
  });
  clip = recordRigPoseSnapshotInClip(
    clip,
    rig,
    1000,
    {
      [rig.id]: {
        [scene.rootBoneId]: { rotationDeg: 18 },
        [scene.childBoneId]: { rotationDeg: 70, stretch: 1.08 },
      },
    },
    { easing: 'linear' },
  );

  return serializeDocumentToSvgString(document, [], {
    embedAnimations: true,
    activeClip: clip,
  });
}

describe('Bone Rig Path Skinning — Animated SVG SMIL (Chromium)', () => {
  let fixture = null;
  let browser = null;

  beforeAll(async () => {
    if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    if (typeof WebSocket === 'undefined') throw new Error('Node WebSocket API is unavailable.');

    fixture = await startSvgFixtureServer(buildBonePathSmilSvg());
    browser = await launchChromiumSession(fixture.url, {
      chromiumBin: chromium,
      profilePrefix: 'folio-bone-path-smil-',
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
    if (!ready) throw new Error('Exported Bone Rig SVG did not mount an SMIL-animated Path.');
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    browser = null;
    await fixture?.close();
    fixture = null;
  });

  it('changes bound Path geometry when the exported SVG timeline advances', async () => {
    if (!browser) throw new Error('Chromium fixture was not initialized.');

    await browser.evaluate(`(() => {
      const root = document.querySelector("svg");
      root.pauseAnimations();
      root.setCurrentTime(0);
    })()`);
    await delay(80);
    const atStart = await browser.evaluate(`(() => {
      const root = document.querySelector('svg');
      const path = Array.from(root.querySelectorAll('path'))
        .find((candidate) => candidate.querySelector('animate[attributeName="d"]'));
      const animation = path?.querySelector('animate[attributeName="d"]');
      if (!path) return { geometry: '', keyTimeCount: 0, hasFillAnimation: false };
      const length = path.getTotalLength();
      const sampleA = path.getPointAtLength(length * 0.23);
      const sampleB = path.getPointAtLength(length * 0.71);
      return {
        geometry: [length, sampleA.x, sampleA.y, sampleB.x, sampleB.y].map((value) => Number(value.toFixed(4))).join(','),
        keyTimeCount: (animation?.getAttribute('keyTimes') || '').split(';').length,
        hasFillAnimation: Boolean(path.querySelector('animate[attributeName="fill"]')),
      };
    })()`);

    await browser.evaluate('document.querySelector("svg").setCurrentTime(0.75)');
    await delay(100);
    const atLaterTime = await browser.evaluate(`(() => {
      const root = document.querySelector('svg');
      const path = Array.from(root.querySelectorAll('path'))
        .find((candidate) => candidate.querySelector('animate[attributeName="d"]'));
      if (!path) return { geometry: '', animationCount: 0 };
      const length = path.getTotalLength();
      const sampleA = path.getPointAtLength(length * 0.23);
      const sampleB = path.getPointAtLength(length * 0.71);
      return {
        geometry: [length, sampleA.x, sampleA.y, sampleB.x, sampleB.y].map((value) => Number(value.toFixed(4))).join(','),
        animationCount: path.querySelectorAll('animate').length,
      };
    })()`);

    expect(atStart.geometry).not.toBe('');
    expect(atStart.keyTimeCount).toBeGreaterThan(2);
    expect(atLaterTime.geometry).not.toBe('');
    expect(atLaterTime.geometry).not.toBe(atStart.geometry);
    expect(atLaterTime.animationCount).toBeGreaterThan(0);
    expect(browser.consoleErrors ?? []).toEqual([]);
    expect(browser.pageErrors ?? []).toEqual([]);
  }, 30_000);
});
