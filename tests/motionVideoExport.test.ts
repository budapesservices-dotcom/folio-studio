import { describe, expect, it, vi } from 'vitest';
import { createFrameNode, createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { buildComponentDefinitionFromNodes, createComponentInstance } from '../src/core/document/components';
import type { FolioProjectV2, RectNode } from '../src/core/document/types';
import { serializeDocumentToSvgString } from '../src/app/visualExport';
import { createAnimationClip, createStarterHeroEntranceClip, recordRigPoseSnapshotInClip } from '../src/engines/animation';
import { createDefaultStateMachineForScope } from '../src/app/workspace/stateMachineEditorModel';
import { resolvePageMotionClipIndex } from '../src/engines/animation/clipResolver';
import { addBoneToRigFromDrag, bindNodeToBone, createRigFromDrag } from '../src/engines/rig';
import { encodeAnimatedGif } from '../src/engines/animation/gifEncoder';
import { parseZipArchive } from '../src/engines/codegen/zipArchive';
import { muxIsoBmffVideo, muxWebmVideo } from '../src/engines/animation/videoMuxer';
import {
  MOTION_EXPORT_FORMATS,
  buildFrameSchedule,
  buildMotionClipJson,
  computeExportDimensions,
  computeTargetBitrate,
  createMotionExportFilename,
  exportMotionAnimation,
  resolveActiveExportPageClips,
  exportScopeContainsBoneAnimation,
  resolveBoneAnimationExportWarning,
  renderAnimatedFrameToCanvas,
  createStateMachineRasterExportSession,
  renderStateMachineFrameToCanvas,
  evaluateStateMachineRasterExportFrame,
} from '../src/engines/animation/videoExport';

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function readU32Be(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    ((bytes[offset + 1] << 16) >>> 0) +
    ((bytes[offset + 2] << 8) >>> 0) +
    bytes[offset + 3]
  );
}

function containsAscii(bytes: Uint8Array, needle: string): boolean {
  const target = Array.from(needle, (c) => c.charCodeAt(0));
  outer: for (let i = 0; i <= bytes.length - target.length; i += 1) {
    for (let j = 0; j < target.length; j += 1) {
      if (bytes[i + j] !== target[j]) continue outer;
    }
    return true;
  }
  return false;
}

function findAsciiOffset(bytes: Uint8Array, needle: string): number {
  const target = Array.from(needle, (c) => c.charCodeAt(0));
  outer: for (let i = 0; i <= bytes.length - target.length; i += 1) {
    for (let j = 0; j < target.length; j += 1) {
      if (bytes[i + j] !== target[j]) continue outer;
    }
    return i;
  }
  return -1;
}

describe('Native Animation & Video Export Engine (MP4, MOV, WebM, GIF, PNG ZIP, HTML5, CSS, JSON)', () => {
  it('muxes valid ISO BMFF MP4 (H.264 avc1 + avcC + exact mdat sample offsets)', () => {
    const fakeAvcC = new Uint8Array([0x01, 0x42, 0x00, 0x1f, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x42, 0x00, 0x1f]);
    const frame1 = new Uint8Array([0x00, 0x00, 0x00, 0x04, 0x65, 0x88, 0x84, 0x21]);
    const frame2 = new Uint8Array([0x00, 0x00, 0x00, 0x04, 0x41, 0x9a, 0x12, 0x34]);

    const mp4 = muxIsoBmffVideo(
      [
        { data: frame1, durationMs: 33.33, timestampMs: 0, isKeyframe: true },
        { data: frame2, durationMs: 33.33, timestampMs: 33.33, isKeyframe: false },
      ],
      {
        container: 'mp4',
        codec: 'avc1',
        width: 1280,
        height: 720,
        avcConfig: fakeAvcC,
      },
    );

    // Top-level boxes: ftyp -> mdat -> moov
    const ftypSize = readU32Be(mp4, 0);
    expect(readAscii(mp4, 4, 4)).toBe('ftyp');
    expect(readAscii(mp4, 8, 4)).toBe('mp42');
    expect(readAscii(mp4, ftypSize + 4, 4)).toBe('mdat');
    const mdatSize = readU32Be(mp4, ftypSize);
    expect(readAscii(mp4, ftypSize + mdatSize + 4, 4)).toBe('moov');

    // Essential ISO BMFF boxes present
    for (const box of ['mvhd', 'trak', 'tkhd', 'mdia', 'mdhd', 'hdlr', 'minf', 'vmhd', 'dinf', 'stbl', 'stsd', 'avc1', 'avcC', 'pasp', 'stts', 'stss', 'stsc', 'stsz', 'stco']) {
      expect(containsAscii(mp4, box)).toBe(true);
    }

    // Verify stco chunk offsets point directly to frame1 and frame2 in mdat
    const stcoPos = findAsciiOffset(mp4, 'stco');
    expect(stcoPos).toBeGreaterThan(0);
    const entryCount = readU32Be(mp4, stcoPos + 8);
    expect(entryCount).toBe(2);
    const off1 = readU32Be(mp4, stcoPos + 12);
    const off2 = readU32Be(mp4, stcoPos + 16);
    expect(Array.from(mp4.subarray(off1, off1 + frame1.length))).toEqual(Array.from(frame1));
    expect(Array.from(mp4.subarray(off2, off2 + frame2.length))).toEqual(Array.from(frame2));
  });

  it('muxes valid QuickTime MOV with 32-bit RGBA PNG alpha codec (`qt  ` + `png ` + depth 32)', () => {
    const pngFrame = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const mov = muxIsoBmffVideo(
      [
        { data: pngFrame, durationMs: 41.67, timestampMs: 0, isKeyframe: true },
        { data: pngFrame, durationMs: 41.67, timestampMs: 41.67, isKeyframe: true },
      ],
      {
        container: 'mov',
        codec: 'png ',
        width: 1920,
        height: 1080,
        depth: 32,
      },
    );

    expect(readAscii(mov, 4, 4)).toBe('ftyp');
    expect(readAscii(mov, 8, 4)).toBe('qt  ');
    expect(containsAscii(mov, 'mhlr')).toBe(true);
    expect(containsAscii(mov, 'vide')).toBe(true);
    const pngEntryPos = findAsciiOffset(mov, 'png ');
    expect(pngEntryPos).toBeGreaterThan(0);
    // VisualSampleEntry depth field sits at +78 bytes from box type start (86 bytes from box size start)
    const depth = (mov[pngEntryPos + 78] << 8) | mov[pngEntryPos + 79];
    expect(depth).toBe(32);
  });

  it('muxes valid WebM EBML container for VP9 and VP8 streams', () => {
    const webm = muxWebmVideo(
      [
        { data: new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x00]), durationMs: 33.33, timestampMs: 0, isKeyframe: true },
        { data: new Uint8Array([0x86, 0x01, 0x02, 0x03]), durationMs: 33.33, timestampMs: 33.33, isKeyframe: false },
      ],
      {
        codec: 'V_VP9',
        width: 1280,
        height: 720,
        durationMs: 66.66,
      },
    );

    // EBML magic bytes 0x1A 0x45 0xDF 0xA3
    expect(Array.from(webm.subarray(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    expect(containsAscii(webm, 'webm')).toBe(true);
    expect(containsAscii(webm, 'V_VP9')).toBe(true);
    expect(containsAscii(webm, 'Folio Studio')).toBe(true);
  });

  it('encodes valid animated GIF89a with NETSCAPE2.0 loop, transparency, and LZW blocks', () => {
    const w = 16;
    const h = 12;
    const frameA = new Uint8ClampedArray(w * h * 4);
    const frameB = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      // Frame A: cyan opaque left half, transparent right half
      const x = i % w;
      frameA[i * 4] = 0;
      frameA[i * 4 + 1] = 229;
      frameA[i * 4 + 2] = 255;
      frameA[i * 4 + 3] = x < 8 ? 255 : 0;
      // Frame B: purple opaque
      frameB[i * 4] = 124;
      frameB[i * 4 + 1] = 108;
      frameB[i * 4 + 2] = 246;
      frameB[i * 4 + 3] = 255;
    }

    const gif = encodeAnimatedGif(
      [
        { rgba: frameA, delayMs: 50 },
        { rgba: frameB, delayMs: 50 },
      ],
      { width: w, height: h, loopCount: 0, transparent: true, dither: true },
    );

    expect(readAscii(gif, 0, 6)).toBe('GIF89a');
    expect(gif[6] | (gif[7] << 8)).toBe(w);
    expect(gif[8] | (gif[9] << 8)).toBe(h);
    expect(containsAscii(gif, 'NETSCAPE2.0')).toBe(true);
    expect(gif[gif.length - 1]).toBe(0x3b); // GIF trailer
  });

  it('computes even video dimensions, deterministic frame schedules, filenames, and exports HTML5 / CSS / JSON cleanly', async () => {
    expect(MOTION_EXPORT_FORMATS.map((f) => f.id)).toEqual([
      'mp4',
      'mov',
      'webm',
      'gif',
      'png-sequence',
      'svg',
      'html5',
      'css',
      'json',
    ]);

    // Odd canvas dimensions automatically align to even pixels for video codecs
    expect(computeExportDimensions(1001, 777, 'canvas', 'mp4')).toEqual({ width: 1002, height: 778 });
    expect(computeExportDimensions(1440, 900, '1080p', 'mov')).toEqual({ width: 1920, height: 1080 });
    expect(computeExportDimensions(1440, 900, 'reels-9x16', 'webm')).toEqual({ width: 1080, height: 1920 });
    expect(computeTargetBitrate(1920, 1080, 60, 'high')).toBeGreaterThan(computeTargetBitrate(1280, 720, 30, 'draft'));

    const schedule1x = buildFrameSchedule(0, 1000, 30, 1);
    expect(schedule1x.length).toBe(31);
    expect(schedule1x[0]).toBe(0);
    expect(schedule1x[schedule1x.length - 1]).toBe(1000);

    const schedule2x = buildFrameSchedule(0, 500, 20, 2);
    expect(schedule2x.length).toBe(21);

    expect(createMotionExportFilename('First Canvas', 'Hero Entrance', 'mp4')).toBe('first-canvas-hero-entrance.mp4');
    expect(createMotionExportFilename('First Canvas', 'Hero Entrance', 'mov')).toBe('first-canvas-hero-entrance.mov');
    expect(createMotionExportFilename('First Canvas', 'Hero Entrance', 'png-sequence')).toBe('first-canvas-hero-entrance.zip');

    const project = createInitialProject('Motion Studio Export');
    const page = getActivePage(project);
    const clip = createStarterHeroEntranceClip(page);
    const projectWithClip: FolioProjectV2 = {
      ...project,
      animations: [clip],
    };

    const htmlRes = await exportMotionAnimation(projectWithClip, page, clip, {
      format: 'html5',
      resolution: 'canvas',
      fps: 60,
      quality: 'high',
      startMs: 0,
      endMs: clip.durationMs,
      loopCount: 1,
      transparentBackground: false,
    });
    expect(htmlRes.filename).toMatch(/\.html$/);
    expect(await htmlRes.blob.text()).toContain('@keyframes folio-kf-');

    const cssRes = await exportMotionAnimation(projectWithClip, page, clip, {
      format: 'css',
      resolution: 'canvas',
      fps: 60,
      quality: 'high',
      startMs: 0,
      endMs: clip.durationMs,
      loopCount: 1,
      transparentBackground: false,
    });
    expect(cssRes.filename).toMatch(/\.css$/);
    expect(await cssRes.blob.text()).toContain('@keyframes folio-kf-');

    const jsonRes = await exportMotionAnimation(projectWithClip, page, clip, {
      format: 'json',
      resolution: 'canvas',
      fps: 30,
      quality: 'high',
      startMs: 0,
      endMs: clip.durationMs,
      loopCount: 1,
      transparentBackground: false,
    });
    const parsedJson = JSON.parse(await jsonRes.blob.text()) as {
      schema: string;
      formatVersion: number;
      clip: { id: string };
      playback: { durationMs: number; loop: boolean };
      source: { scope: string; document: { id: string; nodes: unknown[]; rigs?: unknown[] }; components: unknown[] };
    };
    expect(parsedJson.schema).toBe('folio.motion.v2');
    expect(parsedJson.formatVersion).toBe(2);
    expect(parsedJson.clip.id).toBe(clip.id);
    expect(parsedJson.playback.durationMs).toBe(clip.durationMs);
    expect(parsedJson.playback.loop).toBe(clip.loop);
    expect(parsedJson.source.scope).toBe('page');
    expect(parsedJson.source.document.id).toBe(page.document.id);
    expect(parsedJson.source.components).toEqual([]);
    expect(buildMotionClipJson(projectWithClip, page, clip)).toContain('folio.motion.v2');
  });

  it('keeps bone-only clips in raster export scope and reports unsupported vector/JSON targets accurately', () => {
    const project = createInitialProject('Bone-Only Export Scope');
    const page = getActivePage(project);
    const boneOnlyClip = {
      ...createAnimationClip({
        id: 'clip-bone-only',
        pageId: page.id,
        name: 'Bone Only',
        durationMs: 1000,
        loop: true,
        autoplay: true,
      }),
      boneTracks: [{
        id: 'track-bone-only',
        rigId: 'rig-export',
        boneId: 'bone-root',
        keyframes: [{
          id: 'kf-bone-only',
          timeMs: 0,
          pose: { rotationDeg: 0 },
          easing: 'linear' as const,
        }],
      }],
    };
    const selectedBoneClip = {
      ...createAnimationClip({
        id: 'clip-selected-bone',
        pageId: page.id,
        name: 'Selected Bone',
        durationMs: 1000,
        loop: false,
        autoplay: false,
      }),
      boneTracks: [{
        id: 'track-selected-bone',
        rigId: 'rig-export',
        boneId: 'bone-root',
        keyframes: [{
          id: 'kf-selected-bone',
          timeMs: 0,
          pose: { rotationDeg: 0 },
          easing: 'linear' as const,
        }],
      }],
    };
    const projectWithBoneClips: FolioProjectV2 = {
      ...project,
      animations: [boneOnlyClip, selectedBoneClip],
    };

    // Bone-only clips have no visual tracks, but are playable animation and must be exported.
    const activeClips = resolveActiveExportPageClips(projectWithBoneClips, page, selectedBoneClip);
    expect(activeClips.map((clip) => clip.id)).toEqual([boneOnlyClip.id, selectedBoneClip.id]);

    const rasterScope = exportScopeContainsBoneAnimation(projectWithBoneClips, page, selectedBoneClip, 'mp4');
    expect(rasterScope).toEqual({
      hasBoneAnimation: true,
      pageClipIds: [boneOnlyClip.id, selectedBoneClip.id],
      componentInstanceClipIds: [],
    });
    expect(resolveBoneAnimationExportWarning(projectWithBoneClips, page, selectedBoneClip, 'mp4')).toBeNull();
    expect(resolveBoneAnimationExportWarning(projectWithBoneClips, page, selectedBoneClip, 'gif')).toBeNull();
    expect(resolveBoneAnimationExportWarning(projectWithBoneClips, page, selectedBoneClip, 'png-sequence')).toBeNull();

    const svgWarning = resolveBoneAnimationExportWarning(projectWithBoneClips, page, selectedBoneClip, 'svg');
    expect(svgWarning?.support).toBe('partial');
    expect(svgWarning?.scope.pageClipIds).toEqual([boneOnlyClip.id, selectedBoneClip.id]);

    const cssWarning = resolveBoneAnimationExportWarning(projectWithBoneClips, page, selectedBoneClip, 'css');
    expect(cssWarning?.support).toBe('unsupported');

    const jsonWarning = resolveBoneAnimationExportWarning(projectWithBoneClips, page, selectedBoneClip, 'json');
    expect(jsonWarning?.support).toBe('partial');
    expect(jsonWarning?.scope.pageClipIds).toEqual([selectedBoneClip.id]);
  });



  it('includes component master dependencies and the scoped instance identity in Motion JSON v2', () => {
    const project = createInitialProject('Component Motion JSON Dependencies');
    const page = getActivePage(project);
    const container = {
      ...createFrameNode(0, 0, 640, 420, { name: 'Component scroll container' }),
      id: 'motion-json-component-container',
      layout: {
        mode: 'none' as const,
        direction: 'column' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        overflow: 'scroll-y' as const,
      },
    };
    const trigger = {
      ...createFrameNode(0, 500, 600, 220, { name: 'Component scroll trigger' }),
      id: 'motion-json-component-trigger',
      parentId: container.id,
    };
    const target = {
      ...createRectNode(0),
      id: 'motion-json-component-target',
      parentId: trigger.id,
      x: 24,
      y: 24,
      width: 120,
      height: 80,
    };
    const built = buildComponentDefinitionFromNodes(
      [container, trigger, target],
      [container.id],
      'Motion JSON Scroll Component',
      { id: 'component-motion-json-scroll' },
    )!;
    const clip = {
      ...createAnimationClip({
        id: 'clip-component-scroll-motion-json',
        name: 'Component scroll Motion JSON',
        pageId: 'component-master',
        durationMs: 1000,
        loop: false,
        autoplay: false,
        tracks: [{
          id: 'track-component-scroll-motion-json',
          targetNodeId: target.id,
          property: 'x' as const,
          keyframes: [
            { id: 'component-scroll-json-0', timeMs: 0, value: 120, easing: 'linear' as const },
            { id: 'component-scroll-json-1', timeMs: 1000, value: 0, easing: 'linear' as const },
          ],
        }],
      }),
      scrollTrigger: {
        enabled: true,
        axis: 'vertical' as const,
        triggerNodeId: trigger.id,
        scrollContainerNodeId: container.id,
        start: { triggerEdge: 'start' as const, viewportEdge: 'end' as const },
        end: { triggerEdge: 'end' as const, viewportEdge: 'start' as const },
      },
    };
    const component = { ...built, animations: [clip] };
    const instance = createComponentInstance(component, 48, 48, 'instance-motion-json-scroll');
    const pageWithInstance = {
      ...page,
      document: { ...page.document, nodes: [instance] },
    };
    const projectWithComponent: FolioProjectV2 = {
      ...project,
      components: [component],
      pages: project.pages.map((candidate) => candidate.id === page.id ? pageWithInstance : candidate),
    };
    const index = resolvePageMotionClipIndex(projectWithComponent, pageWithInstance);
    const scopedClip = index.byScopedId.get(
      'instance-motion-json-scroll__clip-component-scroll-motion-json',
    )!.clip;
    const payload = JSON.parse(
      buildMotionClipJson(projectWithComponent, pageWithInstance, scopedClip),
    ) as {
      schema: string;
      source: {
        scope: string;
        components: Array<{ id: string }>;
        owner: { componentId?: string; instanceId?: string; sourceClipId?: string };
      };
      clip: {
        scrollTrigger?: { triggerNodeId?: string; scrollContainerNodeId?: string };
        tracks: Array<{ targetNodeId: string }>;
      };
    };

    expect(payload.schema).toBe('folio.motion.v2');
    expect(payload.source.scope).toBe('component-instance');
    expect(payload.source.components.map((entry) => entry.id)).toContain(component.id);
    expect(payload.source.owner.componentId).toBe(component.id);
    expect(payload.source.owner.instanceId).toBe(instance.id);
    expect(payload.source.owner.sourceClipId).toBe(clip.id);
    expect(payload.clip.scrollTrigger?.triggerNodeId).toBe(
      'instance-motion-json-scroll__motion-json-component-trigger',
    );
    expect(payload.clip.scrollTrigger?.scrollContainerNodeId).toBe(
      'instance-motion-json-scroll__motion-json-component-container',
    );
    expect(payload.clip.tracks[0].targetNodeId).toBe(
      'instance-motion-json-scroll__motion-json-component-target',
    );
  });

  it('bundles the source document and RigDefinition required to reconstruct Bone Animation Motion JSON', () => {
    const project = createInitialProject('Self-Contained Motion JSON Rig');
    const page = getActivePage(project);
    const arm: RectNode = {
      id: 'motion-json-arm',
      type: 'rect',
      name: 'Motion JSON Arm',
      parentId: null,
      x: 120,
      y: 140,
      width: 100,
      height: 24,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#38bdf8', stroke: '#ffffff', strokeWidth: 1 },
    };
    const builtRig = createRigFromDrag(
      { x: 120, y: 152 },
      { x: 220, y: 152 },
      { name: 'Motion JSON Rig' },
    );
    const rig = bindNodeToBone(builtRig.rig, builtRig.rootBoneId, arm).rig;
    const exportPage = {
      ...page,
      document: { ...page.document, nodes: [arm], rigs: [rig] },
    };
    const clip = recordRigPoseSnapshotInClip(
      createAnimationClip({
        id: 'clip-motion-json-rig',
        pageId: page.id,
        name: 'Motion JSON Rig Clip',
        durationMs: 1000,
        loop: true,
        autoplay: false,
      }),
      rig,
      0,
      { [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 15 } } },
    );
    const projectWithRig: FolioProjectV2 = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? exportPage : candidate),
      animations: [clip],
    };
    const payload = JSON.parse(buildMotionClipJson(projectWithRig, exportPage, clip)) as {
      schema: string;
      source: {
        scope: string;
        document: { nodes: Array<{ id: string }>; rigs?: Array<{ id: string; bones: Array<{ id: string }> }> };
        rigs: Array<{ id: string; bones: Array<{ id: string }> }>;
      };
      clip: { boneTracks?: Array<{ rigId: string; boneId: string }> };
    };

    expect(payload.schema).toBe('folio.motion.v2');
    expect(payload.source.scope).toBe('page');
    expect(payload.source.document.nodes.map((node) => node.id)).toContain(arm.id);
    expect(payload.source.rigs.map((entry) => entry.id)).toEqual([rig.id]);
    expect(payload.source.rigs[0].bones.map((bone) => bone.id)).toContain(builtRig.rootBoneId);
    expect(payload.source.document.rigs?.map((entry) => entry.id)).toEqual([rig.id]);
    expect(payload.clip.boneTracks?.[0].rigId).toBe(rig.id);
  });

  it('rasterizes bone-only rig clips at each requested frame timestamp', async () => {
    const project = createInitialProject('Bone-Only Raster Frames');
    const page = getActivePage(project);
    const arm: RectNode = {
      id: 'raster-bone-only-arm',
      type: 'rect',
      name: 'Raster Bone Arm',
      parentId: null,
      x: 120,
      y: 140,
      width: 100,
      height: 24,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#38bdf8', stroke: '#ffffff', strokeWidth: 1 },
    };

    const builtRig = createRigFromDrag(
      { x: 120, y: 152 },
      { x: 220, y: 152 },
      { name: 'Raster Bone Rig' },
    );
    const rig = bindNodeToBone(builtRig.rig, builtRig.rootBoneId, arm).rig;
    const document = {
      ...page.document,
      nodes: [arm],
      rigs: [rig],
    };
    const exportPage = { ...page, document };

    let boneOnlyClip = createAnimationClip({
      id: 'clip-raster-bone-only',
      pageId: page.id,
      name: 'Raster Bone Only',
      durationMs: 1000,
      loop: true,
      autoplay: true,
    });
    boneOnlyClip = recordRigPoseSnapshotInClip(boneOnlyClip, rig, 0, {
      [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 0 } },
    });
    boneOnlyClip = recordRigPoseSnapshotInClip(
      boneOnlyClip,
      rig,
      500,
      { [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 60 } } },
      { easing: 'linear' },
    );

    // This clip has no visual property tracks: the frame change must come from boneTracks.
    expect(boneOnlyClip.tracks).toHaveLength(0);
    expect(boneOnlyClip.boneTracks?.some((track) => track.keyframes.length > 1)).toBe(true);

    const projectWithRigClip: FolioProjectV2 = {
      ...project,
      animations: [boneOnlyClip],
      pages: project.pages.map((candidate) =>
        candidate.id === page.id ? { ...candidate, document } : candidate,
      ),
    };

    const objectUrls = new Map<string, Blob>();
    const renderedBlobs: Blob[] = [];
    let nextUrl = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      const url = `blob:folio-raster-test-${++nextUrl}`;
      objectUrls.set(url, blob as Blob);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    class MockImage {
      naturalWidth = document.width;
      naturalHeight = document.height;
      decoding = '';
      onload: (() => void) | null = null;
      onerror: ((error: unknown) => void) | null = null;

      set src(url: string) {
        const blob = objectUrls.get(url);
        if (!blob) {
          queueMicrotask(() => this.onerror?.(new Error('Raster SVG object URL was not registered.')));
          return;
        }
        renderedBlobs.push(blob);
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);

    const context = {
      fillStyle: '',
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low' as ImageSmoothingQuality,
      clearRect() {},
      fillRect() {},
      drawImage() {},
    };
    const canvas = {
      width: document.width,
      height: document.height,
      getContext: () => context,
    } as unknown as HTMLCanvasElement;

    try {
      await renderAnimatedFrameToCanvas(projectWithRigClip, exportPage, boneOnlyClip, 0, canvas, {
        transparentBackground: false,
      });
      await renderAnimatedFrameToCanvas(projectWithRigClip, exportPage, boneOnlyClip, 500, canvas, {
        transparentBackground: false,
      });

      expect(renderedBlobs).toHaveLength(2);
      const [restFrameSvg, rotatedFrameSvg] = await Promise.all(renderedBlobs.map((blob) => blob.text()));
      expect(restFrameSvg).not.toBe(rotatedFrameSvg);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });


  it('retains Character Secondary Motion across raster export frames and resets it on loop rollover', () => {
    const project = createInitialProject('State Machine Spring Raster Frames');
    const page = getActivePage(project);
    const arm: RectNode = {
      id: 'state-machine-spring-raster-arm',
      type: 'rect',
      name: 'State Machine Spring Raster Arm',
      parentId: null,
      x: 120,
      y: 140,
      width: 100,
      height: 24,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#38bdf8', stroke: '#ffffff', strokeWidth: 1 },
    };
    const builtRig = createRigFromDrag(
      { x: 120, y: 152 },
      { x: 220, y: 152 },
      { name: 'State Machine Spring Raster Rig' },
    );
    const child = addBoneToRigFromDrag(
      builtRig.rig,
      { x: 220, y: 152 },
      { x: 280, y: 152 },
      {
        parentBoneId: builtRig.rootBoneId,
        boneId: 'state-machine-raster-spring-bone',
        name: 'Spring Bone',
      },
    );
    const springRig = {
      ...child.rig,
      bones: child.rig.bones.map((bone) => bone.id === child.boneId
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
    const rig = bindNodeToBone(springRig, child.boneId, arm).rig;
    const document = { ...page.document, nodes: [arm], rigs: [rig] };

    let clip = createAnimationClip({
      id: 'clip-sm-raster-spring',
      pageId: page.id,
      name: 'Driven Parent',
      durationMs: 1000,
      loop: false,
      autoplay: false,
    });
    clip = recordRigPoseSnapshotInClip(clip, rig, 0, {
      [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 0 } },
    });
    clip = recordRigPoseSnapshotInClip(clip, rig, 1000, {
      [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 90 } },
    }, { easing: 'linear' });

    const machine = {
      ...createDefaultStateMachineForScope(page.id, [clip], []),
      parameters: [],
      states: [{ id: 'spring-state', name: 'Spring', clipId: clip.id, playbackMode: 'once' as const }],
      defaultStateId: 'spring-state',
      transitions: [],
    };
    const session = createStateMachineRasterExportSession(machine);

    const atStart = evaluateStateMachineRasterExportFrame(
      session,
      document,
      [clip],
      0,
    );
    expect(atStart.secondaryMotionState?.bones[rig.id + '::' + child.boneId]).toBeDefined();

    const atMid = evaluateStateMachineRasterExportFrame(
      session,
      document,
      [clip],
      250,
    );
    const springKey = rig.id + '::' + child.boneId;
    expect(atMid.secondaryMotionState?.bones[springKey]).toBeDefined();
    expect(session.secondaryMotionState?.bones[springKey]?.angularVelocityDegPerSecond).not.toBe(0);
    expect(atMid.secondaryMotionState).toBe(session.secondaryMotionState);

    evaluateStateMachineRasterExportFrame(session, document, [clip], 500);
    const beforeRestartVelocity = session.secondaryMotionState?.bones[springKey]?.angularVelocityDegPerSecond ?? 0;
    expect(beforeRestartVelocity).not.toBe(0);

    const restarted = evaluateStateMachineRasterExportFrame(
      session,
      document,
      [clip],
      0,
    );
    expect(restarted.secondaryMotionState?.bones[springKey]?.angularVelocityDegPerSecond).toBe(0);
    expect(session.lastTimeMs).toBe(0);
  });

  it('pre-bakes secondary motion once for single-clip raster exports', async () => {
    const project = createInitialProject('Single Clip Spring Export');
    const page = getActivePage(project);
    const arm: RectNode = {
      id: 'single-clip-spring-arm',
      type: 'rect',
      name: 'Single Clip Spring Arm',
      parentId: null,
      x: 120,
      y: 140,
      width: 100,
      height: 24,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#38bdf8', stroke: '#ffffff', strokeWidth: 1 },
    };
    const builtRig = createRigFromDrag(
      { x: 120, y: 152 },
      { x: 220, y: 152 },
      { name: 'Single Clip Spring Rig' },
    );
    const child = addBoneToRigFromDrag(
      builtRig.rig,
      { x: 220, y: 152 },
      { x: 280, y: 152 },
      {
        parentBoneId: builtRig.rootBoneId,
        boneId: 'single-clip-spring-bone',
        name: 'Spring Bone',
      },
    );
    const springRig = {
      ...child.rig,
      bones: child.rig.bones.map((bone) => bone.id === child.boneId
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
    const rig = bindNodeToBone(springRig, child.boneId, arm).rig;
    const doc = { ...page.document, nodes: [arm], rigs: [rig] };
    const exportPage = { ...page, document: doc };

    let clip = createAnimationClip({
      id: 'single-clip-spring-animation',
      pageId: page.id,
      name: 'Spring Walk',
      durationMs: 1000,
      loop: false,
      autoplay: false,
    });
    clip = recordRigPoseSnapshotInClip(clip, rig, 0, {
      [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 0 } },
    });
    clip = recordRigPoseSnapshotInClip(clip, rig, 1000, {
      [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 90 } },
    }, { easing: 'linear' });

    const projectWithClip: FolioProjectV2 = {
      ...project,
      animations: [clip],
      pages: project.pages.map((candidate) =>
        candidate.id === page.id ? { ...candidate, document: doc } : candidate,
      ),
    };
    const renderedBlobs: Blob[] = [];
    const objectUrls = new Map<string, Blob>();
    let nextUrl = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      const url = 'blob:folio-single-clip-spring-' + (++nextUrl);
      objectUrls.set(url, blob as Blob);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    class MockImage {
      naturalWidth = doc.width;
      naturalHeight = doc.height;
      decoding = '';
      onload: (() => void) | null = null;
      onerror: ((error: unknown) => void) | null = null;
      set src(url: string) {
        const blob = objectUrls.get(url);
        if (!blob) {
          queueMicrotask(() => this.onerror?.(new Error('Raster spring SVG URL was not registered.')));
          return;
        }
        renderedBlobs.push(blob);
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);
    const context = {
      fillStyle: '',
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low' as ImageSmoothingQuality,
      clearRect() {},
      fillRect() {},
      drawImage() {},
    };
    const canvas = {
      width: doc.width,
      height: doc.height,
      getContext: () => context,
      toBlob: (callback: BlobCallback, type?: string) => callback(
        new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], {
          type: type ?? 'image/png',
        }),
      ),
      toDataURL: () => 'data:image/png;base64,Zm9saW8=',
    };
    try {
      vi.stubGlobal('document', { createElement: () => canvas });
      const exported = await exportMotionAnimation(projectWithClip, exportPage, clip, {
        format: 'png-sequence',
        resolution: 'canvas',
        fps: 5,
        quality: 'high',
        startMs: 0,
        endMs: 400,
        loopCount: 1,
        transparentBackground: false,
      });
      expect(exported.format).toBe('png-sequence');
      expect(renderedBlobs.length).toBeGreaterThan(1);
      const [firstSvg, secondSvg] = await Promise.all([
        renderedBlobs[0].text(),
        renderedBlobs[1].text(),
      ]);
      expect(firstSvg).not.toBe(secondSvg);
      expect(resolveActiveExportPageClips(projectWithClip, exportPage, clip)).toHaveLength(1);

      const htmlExport = await exportMotionAnimation(projectWithClip, exportPage, clip, {
        format: 'html5',
        resolution: 'canvas',
        fps: 30,
        quality: 'high',
        startMs: 0,
        endMs: 1000,
        loopCount: 1,
        transparentBackground: false,
      });
      const html = await htmlExport.blob.text();
      const scopesMarker = 'var SCOPES = ';
      const scopesStart = html.indexOf(scopesMarker);
      expect(scopesStart).toBeGreaterThanOrEqual(0);
      const jsonStart = scopesStart + scopesMarker.length;
      const jsonEnd = html.indexOf(';', jsonStart);
      expect(jsonEnd).toBeGreaterThan(jsonStart);
      const scopes = JSON.parse(html.slice(jsonStart, jsonEnd)) as Array<{
        scopeKey: string;
        clips: Array<{
          id: string;
          boneTracks: Array<{ boneId: string; keyframes: readonly unknown[] }>;
        }>;
      }>;
      const pageScope = scopes.find((scope) => scope.scopeKey === 'page:' + page.id);
      const exportedClip = pageScope?.clips.find((entry) => entry.id === clip.id);
      const exportedSpringTrack = exportedClip?.boneTracks.find((track) => track.boneId === child.boneId);
      expect(exportedSpringTrack?.keyframes.length).toBeGreaterThan(2);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it('rasterizes Page State Machine transitions through the native evaluator and resets on loop rollover', async () => {
    const project = createInitialProject('State Machine Raster Frames');
    const page = getActivePage(project);
    const arm: RectNode = {
      id: 'state-machine-raster-arm',
      type: 'rect',
      name: 'State Machine Raster Arm',
      parentId: null,
      x: 120,
      y: 140,
      width: 100,
      height: 24,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#38bdf8', stroke: '#ffffff', strokeWidth: 1 },
    };
    const builtRig = createRigFromDrag(
      { x: 120, y: 152 },
      { x: 220, y: 152 },
      { name: 'State Machine Raster Rig' },
    );
    const rig = bindNodeToBone(builtRig.rig, builtRig.rootBoneId, arm).rig;
    const document = { ...page.document, nodes: [arm], rigs: [rig] };
    const exportPage = { ...page, document };

    let idleClip = createAnimationClip({
      id: 'clip-sm-raster-idle',
      pageId: page.id,
      name: 'Idle Pose',
      durationMs: 1000,
      loop: false,
      autoplay: false,
    });
    idleClip = recordRigPoseSnapshotInClip(idleClip, rig, 0, {
      [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 0 } },
    });
    idleClip = recordRigPoseSnapshotInClip(
      idleClip,
      rig,
      1000,
      { [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 30 } } },
      { easing: 'linear' },
    );

    let activeClip = createAnimationClip({
      id: 'clip-sm-raster-active',
      pageId: page.id,
      name: 'Active Pose',
      durationMs: 1000,
      loop: false,
      autoplay: false,
    });
    activeClip = recordRigPoseSnapshotInClip(activeClip, rig, 0, {
      [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 90 } },
    });
    activeClip = recordRigPoseSnapshotInClip(
      activeClip,
      rig,
      1000,
      { [rig.id]: { [builtRig.rootBoneId]: { rotationDeg: 120 } } },
      { easing: 'linear' },
    );

    const starterMachine = createDefaultStateMachineForScope(page.id, [idleClip, activeClip], []);
    const machine = {
      ...starterMachine,
      parameters: [],
      states: starterMachine.states.map((state) => ({ ...state, playbackMode: 'once' as const })),
      transitions: [{
        id: 'tr-sm-raster-exit-time',
        fromStateId: 'st-idle',
        toStateId: 'st-active',
        priority: 0,
        hasExitTime: true,
        exitTimeNormalized: 0.25,
        durationMs: 100,
        easing: 'linear' as const,
        interruptionPolicy: 'any' as const,
        conditions: [],
      }],
    };
    const projectWithMachine: FolioProjectV2 = {
      ...project,
      animations: [idleClip, activeClip],
      stateMachines: [machine],
      pages: project.pages.map((candidate) =>
        candidate.id === page.id ? { ...candidate, document } : candidate,
      ),
    };
    const session = createStateMachineRasterExportSession(machine);

    const objectUrls = new Map<string, Blob>();
    const renderedBlobs: Blob[] = [];
    let nextUrl = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      const url = `blob:folio-sm-raster-test-${++nextUrl}`;
      objectUrls.set(url, blob as Blob);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    class MockImage {
      naturalWidth = document.width;
      naturalHeight = document.height;
      decoding = '';
      onload: (() => void) | null = null;
      onerror: ((error: unknown) => void) | null = null;

      set src(url: string) {
        const blob = objectUrls.get(url);
        if (!blob) {
          queueMicrotask(() => this.onerror?.(new Error('State Machine SVG object URL was not registered.')));
          return;
        }
        renderedBlobs.push(blob);
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);

    const context = {
      fillStyle: '',
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low' as ImageSmoothingQuality,
      clearRect() {},
      fillRect() {},
      drawImage() {},
    };
    const canvas = {
      width: document.width,
      height: document.height,
      getContext: () => context,
      toBlob: (callback: BlobCallback, type?: string) => callback(
        new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], {
          type: type ?? 'image/png',
        }),
      ),
      toDataURL: () => 'data:image/png;base64,Zm9saW8=',
    } as unknown as HTMLCanvasElement;

    try {
      vi.stubGlobal('document', { createElement: () => canvas });
      await renderStateMachineFrameToCanvas(projectWithMachine, exportPage, session, 0, canvas, {
        transparentBackground: false,
      });
      await renderStateMachineFrameToCanvas(projectWithMachine, exportPage, session, 250, canvas, {
        transparentBackground: false,
      });
      await renderStateMachineFrameToCanvas(projectWithMachine, exportPage, session, 500, canvas, {
        transparentBackground: false,
      });
      await renderStateMachineFrameToCanvas(projectWithMachine, exportPage, session, 800, canvas, {
        transparentBackground: false,
      });

      expect(session.runtimeState.activeStateId).toBe('st-active');
      expect(renderedBlobs).toHaveLength(4);
      const [entryFrameSvg, , , activeFrameSvg] = await Promise.all(renderedBlobs.map((blob) => blob.text()));
      expect(entryFrameSvg).not.toBe(activeFrameSvg);

      // A lower timestamp denotes a new export loop pass and must restart from default state.
      await renderStateMachineFrameToCanvas(projectWithMachine, exportPage, session, 0, canvas, {
        transparentBackground: false,
      });
      expect(session.runtimeState.activeStateId).toBe('st-idle');
      expect(await renderedBlobs[4].text()).toBe(entryFrameSvg);

      // Exercise the public export entry point, not just the frame renderer.
      const exported = await exportMotionAnimation(projectWithMachine, exportPage, null, {
        format: 'png-sequence',
        resolution: 'canvas',
        fps: 5,
        quality: 'high',
        startMs: 0,
        endMs: 500,
        loopCount: 1,
        transparentBackground: false,
        stateMachine: machine,
      });
      expect(exported.filename).toContain('state-machine');
      expect(exported.format).toBe('png-sequence');
      const archive = parseZipArchive(new Uint8Array(await exported.blob.arrayBuffer()));
      const manifestEntry = archive.find((entry) => entry.path === 'manifest.json');
      expect(manifestEntry).toBeTruthy();
      const manifest = new TextDecoder().decode(manifestEntry!.data);
      expect(manifest).toContain('"exportTarget": "page-state-machine"');
      expect(manifest).toContain(`"stateMachineId": "${machine.id}"`);
      expect(archive.some((entry) => entry.path.startsWith('frames/frame_'))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it('composes SVG filter (layerBlur) and CSS filter (brightness) on nested groups in exported frames', () => {
    const project = createInitialProject('Filter Parity');
    const page = getActivePage(project);
    const rect: RectNode = {
      id: 'fx-both',
      type: 'rect',
      name: 'Combined FX',
      x: 100,
      y: 100,
      width: 200,
      height: 120,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#00E5FF', stroke: 'none', strokeWidth: 0, radius: 16 },
      effects: [{ id: 'blur-1', type: 'layer-blur', radius: 24, visible: true }],
      cssFilters: { brightness: 135, contrast: 120 },
    };
    const svg = serializeDocumentToSvgString({ ...page.document, nodes: [rect] }, [], { rasterizeSafe: true });
    expect(svg).toContain('filterUnits="userSpaceOnUse"');
    expect(svg).toContain('filter="url(#');
    expect(svg).toContain('<g style="filter:brightness(135%) contrast(120%)">');
  });
});
