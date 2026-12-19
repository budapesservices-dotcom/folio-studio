import type {
  AnimationClip,
  AnimationStateMachine,
  BreakpointId,
  ComponentDefinition,
  FolioDocument,
  FolioPage,
  FolioProject,
} from '../../core/document/types';
import { getProjectDesignTokens } from '../../core/document/tokens';
import { serializeDocumentToSvgString } from '../../app/visualExport';
import { buildLivePreviewHtml } from '../codegen/htmlCssCompiler';
import { buildZipArchive, type ZipArchiveEntry } from '../codegen/zipArchive';
import { clipHasBoneKeyframes } from './boneAnimation';
import {
  createStateMachineRuntimeState,
  type StateMachineRuntimeState,
} from './stateMachine';
import { evaluateStateMachineOnDocument } from './stateMachineEvaluator';
import { bakeSecondaryMotionIntoClip } from './secondaryMotionBaker';
import type { RigSecondaryMotionState } from './secondaryMotion';
import { collectScopedComponentAnimationsFromNodes, resolvePageMotionClipIndex } from './clipResolver';
import { compilePageAnimationsCss } from './codegen';
import { evaluateDocumentWithRigsAtTime } from './evaluator';
import { encodeAnimatedGif, type GifFrameInput } from './gifEncoder';
import { muxIsoBmffVideo, muxWebmVideo, type MuxedVideoSample } from './videoMuxer';
import { getEffectivePageAnimationDurationMs } from './svgExport';

export type MotionExportFormatId =
  | 'mp4'
  | 'mov'
  | 'webm'
  | 'gif'
  | 'png-sequence'
  | 'svg'
  | 'html5'
  | 'css'
  | 'json';

export type MotionExportResolutionId =
  | 'canvas'
  | '720p'
  | '1080p'
  | '4k'
  | 'reels-9x16'
  | 'square-1x1';

export type MotionExportQualityId = 'draft' | 'standard' | 'high' | 'lossless';

export type BoneAnimationExportSupportLevel = 'full' | 'partial' | 'unsupported';

export interface BoneAnimationExportCapabilityEntry {
  readonly target:
    | 'live-preview'
    | 'html-css'
    | 'react-tsx'
    | 'animated-svg'
    | 'video-gif-png-sequence'
    | 'motion-json';
  readonly support: BoneAnimationExportSupportLevel;
  readonly evaluatorPath: string;
  readonly notes: string;
}

/**
 * Audited, single-source capability report for `AnimationClip.boneTracks` across
 * every FOLIO preview and export pipeline.
 */
export const BONE_ANIMATION_EXPORT_CAPABILITIES: readonly BoneAnimationExportCapabilityEntry[] = [
  {
    target: 'video-gif-png-sequence',
    support: 'full',
    evaluatorPath: 'evaluateDocumentWithRigsAtTime + evaluateComponentInstanceWithRigsAtTime',
    notes: 'Rasterizes per-frame Page Rig and Component Instance bone poses into MP4, MOV, WebM, Animated GIF, and PNG Sequence ZIP.',
  },
  {
    target: 'motion-json',
    support: 'partial',
    evaluatorPath: 'buildMotionClipJson',
    notes: 'Exports a versioned Motion bundle with source document AST, referenced rigs, component dependencies, state machines, tokens, and referenced asset records. The bundle does not embed a generic playback runtime or guarantee playback in third-party hosts.',
  },
  {
    target: 'live-preview',
    support: 'full',
    evaluatorPath: 'buildLivePreviewHtml + buildLivePreviewBoneRigScript / buildLivePreviewStateMachineScript',
    notes: 'Evaluates Page and per-instance Component Bone Rig FK animations and State Machine pre-FK cross-fades natively in CSP-safe Live Preview.',
  },
  {
    target: 'html-css',
    support: 'full',
    evaluatorPath: 'compilePageHtmlCss + buildLivePreviewBoneRigScript',
    notes: 'Emits a zero-eval deferred Bone Rig FK runtime script alongside compiled HTML/CSS pages for Page and Component Instance rigs.',
  },
  {
    target: 'react-tsx',
    support: 'full',
    evaluatorPath: 'compileReactProjectFiles + useFolioBoneRig / useFolioStateMachine',
    notes: 'Emits typed React runtime hooks (`src/motion/useFolioBoneRig.ts` and `useFolioStateMachine.ts`) executing Page and Component Instance Bone Rig FK & pre-FK cross-fades.',
  },
  {
    target: 'animated-svg',
    support: 'partial',
    evaluatorPath: 'buildSvgBonePathSmilByNode + evaluateDocumentWithRigsAtTime',
    notes: 'Composes Page and Component Instance Path Skinning through canonical evaluators. Multiple non-looping clips can use different durations; looping clips require one shared duration/loop clock. Scroll-driven bone clips and non-Path bone-bound nodes remain unsupported in this SVG path.'
  },
] as const;

export interface MotionExportFormatSpec {
  readonly id: MotionExportFormatId;
  readonly label: string;
  readonly shortLabel: string;
  readonly extension: string;
  readonly mimeType: string;
  readonly category: 'video' | 'image' | 'web';
  readonly supportsAlpha: boolean;
  readonly supportsFps: boolean;
  readonly supportsResolution: boolean;
  readonly supportsQuality: boolean;
  readonly boneAnimationSupport: BoneAnimationExportSupportLevel;
  readonly boneAnimationNote: string;
  readonly description: string;
}

export const MOTION_EXPORT_FORMATS: readonly MotionExportFormatSpec[] = [
  {
    id: 'mp4',
    label: 'MP4 Video (H.264)',
    shortLabel: 'MP4',
    extension: 'mp4',
    mimeType: 'video/mp4',
    category: 'video',
    supportsAlpha: false,
    supportsFps: true,
    supportsResolution: true,
    supportsQuality: true,
    boneAnimationSupport: 'full',
    boneAnimationNote: 'Evaluates Page & Component bone rig animations per frame.',
    description: 'Universal H.264 video for YouTube, Reels, CapCut, Windows & Mobile.',
  },
  {
    id: 'mov',
    label: 'QuickTime MOV',
    shortLabel: 'MOV',
    extension: 'mov',
    mimeType: 'video/quicktime',
    category: 'video',
    supportsAlpha: true,
    supportsFps: true,
    supportsResolution: true,
    supportsQuality: true,
    boneAnimationSupport: 'full',
    boneAnimationNote: 'Evaluates Page & Component bone rig animations per frame.',
    description: 'H.264 QuickTime or Lossless 32-bit RGBA Alpha MOV for Premiere, After Effects & DaVinci.',
  },
  {
    id: 'webm',
    label: 'WebM Video (VP9/VP8)',
    shortLabel: 'WebM',
    extension: 'webm',
    mimeType: 'video/webm',
    category: 'video',
    supportsAlpha: false,
    supportsFps: true,
    supportsResolution: true,
    supportsQuality: true,
    boneAnimationSupport: 'full',
    boneAnimationNote: 'Evaluates Page & Component bone rig animations per frame.',
    description: 'High-efficiency open web video with crisp motion at small file sizes.',
  },
  {
    id: 'gif',
    label: 'Animated GIF',
    shortLabel: 'GIF',
    extension: 'gif',
    mimeType: 'image/gif',
    category: 'image',
    supportsAlpha: true,
    supportsFps: true,
    supportsResolution: true,
    supportsQuality: false,
    boneAnimationSupport: 'full',
    boneAnimationNote: 'Evaluates Page & Component bone rig animations per frame.',
    description: 'Native GIF89a with Bayer dithering, loop control & transparent background.',
  },
  {
    id: 'png-sequence',
    label: 'PNG Sequence (ZIP)',
    shortLabel: 'PNG ZIP',
    extension: 'zip',
    mimeType: 'application/zip',
    category: 'image',
    supportsAlpha: true,
    supportsFps: true,
    supportsResolution: true,
    supportsQuality: false,
    boneAnimationSupport: 'full',
    boneAnimationNote: 'Evaluates Page & Component bone rig animations per frame.',
    description: 'Lossless frame-by-frame PNGs + manifest.json with full RGBA transparency.',
  },
  {
    id: 'svg',
    label: 'Animated SVG',
    shortLabel: 'SVG',
    extension: 'svg',
    mimeType: 'image/svg+xml;charset=utf-8',
    category: 'web',
    supportsAlpha: true,
    supportsFps: false,
    supportsResolution: false,
    supportsQuality: false,
    boneAnimationSupport: 'partial',
    boneAnimationNote: 'Page and Component Instance Path Skinning are sampled through the canonical evaluator and emitted as native SMIL d geometry. Multiple non-looping clips may use different durations; looping clips require a shared clock. Scroll-driven bone clips and non-Path bone targets remain unsupported in Animated SVG.',
    description: 'Resolution-independent vector SVG with native SMIL animations & shape morphing.',
  },
  {
    id: 'html5',
    label: 'HTML5 Animation',
    shortLabel: 'HTML5',
    extension: 'html',
    mimeType: 'text/html;charset=utf-8',
    category: 'web',
    supportsAlpha: false,
    supportsFps: false,
    supportsResolution: false,
    supportsQuality: false,
    boneAnimationSupport: 'full',
    boneAnimationNote: 'Evaluates Page & Component bone rig FK animations and State Machine pre-FK cross-fades natively in standalone HTML5.',
    description: 'Self-contained interactive HTML5 file with compiled @keyframes, Bone Rig FK & Modern Effects.',
  },
  {
    id: 'css',
    label: 'CSS @keyframes',
    shortLabel: 'CSS',
    extension: 'css',
    mimeType: 'text/css;charset=utf-8',
    category: 'web',
    supportsAlpha: false,
    supportsFps: false,
    supportsResolution: false,
    supportsQuality: false,
    boneAnimationSupport: 'unsupported',
    boneAnimationNote: 'Bone rig tracks (boneTracks) cannot be expressed in pure CSS @keyframes alone; use HTML5, React TSX, Video, GIF, or PNG Sequence.',
    description: 'Production CSS @keyframes stylesheet with custom cubic-bezier & linear() curves.',
  },
  {
    id: 'json',
    label: 'Motion JSON',
    shortLabel: 'JSON',
    extension: 'json',
    mimeType: 'application/json;charset=utf-8',
    category: 'web',
    supportsAlpha: false,
    supportsFps: false,
    supportsResolution: false,
    supportsQuality: false,
    boneAnimationSupport: 'partial',
    boneAnimationNote: 'Includes raw clip.boneTracks keyframes in JSON, without baked rig geometry or playback runtime.',
    description: 'Portable Folio animation tracks, keyframes & custom easing curves JSON.',
  },
];

export const MOTION_EXPORT_RESOLUTIONS: ReadonlyArray<{
  readonly id: MotionExportResolutionId;
  readonly label: string;
  readonly width: number;
  readonly height: number;
}> = [
  { id: 'canvas', label: 'Canvas Native (1×)', width: 0, height: 0 },
  { id: '720p', label: 'HD 720p (1280×720)', width: 1280, height: 720 },
  { id: '1080p', label: 'Full HD 1080p (1920×1080)', width: 1920, height: 1080 },
  { id: '4k', label: 'Ultra HD 4K (3840×2160)', width: 3840, height: 2160 },
  { id: 'reels-9x16', label: 'Vertical / Reels (1080×1920)', width: 1080, height: 1920 },
  { id: 'square-1x1', label: 'Square Social (1080×1080)', width: 1080, height: 1080 },
];

export interface MotionExportOptions {
  readonly format: MotionExportFormatId;
  readonly resolution: MotionExportResolutionId;
  readonly fps: number;
  readonly quality: MotionExportQualityId;
  readonly startMs: number;
  readonly endMs: number;
  /** Number of playback passes for video/sequence, or GIF loop count (0 = infinite). */
  readonly loopCount: number;
  readonly transparentBackground: boolean;
  /** When present, raster formats play this Page-scoped State Machine instead of a single clip. */
  readonly stateMachine?: AnimationStateMachine;
  /** Optional initial Boolean/Number overrides; Trigger values are not exported as an input script. */
  readonly stateMachineInitialParameters?: Readonly<Record<string, boolean | number>>;
  readonly breakpoint?: BreakpointId;
  readonly fitMode?: 'contain' | 'cover';
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: MotionExportProgress) => void;
}

export interface MotionExportProgress {
  readonly phase: 'preparing' | 'rendering' | 'encoding' | 'muxing' | 'complete';
  readonly frame: number;
  readonly totalFrames: number;
  readonly percent: number;
  readonly message: string;
  readonly previewDataUrl?: string;
}

export interface MotionExportResult {
  readonly blob: Blob;
  readonly filename: string;
  readonly format: MotionExportFormatId;
  readonly codecLabel: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly totalFrames: number;
  readonly durationMs: number;
  readonly sizeBytes: number;
}

export interface VideoExportCapabilities {
  readonly webCodecsAvc: boolean;
  readonly webCodecsVp9: boolean;
  readonly webCodecsVp8: boolean;
  readonly mediaRecorderMp4: boolean;
  readonly mediaRecorderWebm: boolean;
  readonly avcCodecString: string | null;
  readonly webmCodecString: string | null;
}

function makeEven(n: number): number {
  const rounded = Math.max(2, Math.round(n));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

/**
 * Computes encoder-safe (even-aligned) target dimensions for any resolution preset.
 */
export function computeExportDimensions(
  docWidth: number,
  docHeight: number,
  resolution: MotionExportResolutionId,
  format: MotionExportFormatId,
): { width: number; height: number } {
  const preset = MOTION_EXPORT_RESOLUTIONS.find((r) => r.id === resolution);
  const rawW = preset && preset.width > 0 ? preset.width : Math.max(16, docWidth);
  const rawH = preset && preset.height > 0 ? preset.height : Math.max(16, docHeight);
  // Video hardware encoders (H.264, VP9, VP8) require even pixel dimensions.
  if (format === 'mp4' || format === 'mov' || format === 'webm') {
    return { width: makeEven(rawW), height: makeEven(rawH) };
  }
  return { width: Math.max(2, Math.round(rawW)), height: Math.max(2, Math.round(rawH)) };
}

/**
 * Computes sensible target bitrate (bits/sec) scaled by pixel area, FPS, and quality preset.
 */
export function computeTargetBitrate(
  width: number,
  height: number,
  fps: number,
  quality: MotionExportQualityId,
): number {
  const pixelsPerSec = Math.max(1, width * height * Math.max(1, fps));
  const bppByQuality: Record<MotionExportQualityId, number> = {
    draft: 0.06,
    standard: 0.14,
    high: 0.26,
    lossless: 0.45,
  };
  const raw = Math.round(pixelsPerSec * bppByQuality[quality]);
  return Math.max(600_000, Math.min(45_000_000, raw));
}

/**
 * Builds deterministic frame timestamps (ms) across `[startMs, endMs]` for `fps` and `passes`.
 */
export function buildFrameSchedule(
  startMs: number,
  endMs: number,
  fps: number,
  passes = 1,
): number[] {
  const safeFps = Math.max(1, Math.min(60, Math.round(fps)));
  const safeStart = Math.max(0, Math.round(startMs));
  const safeEnd = Math.max(safeStart, Math.round(endMs));
  const spanMs = safeEnd - safeStart;
  const frameStepMs = 1000 / safeFps;
  const framesPerPass = Math.max(1, Math.round((spanMs / 1000) * safeFps) + 1);
  const safePasses = Math.max(1, Math.min(10, Math.round(passes)));
  const schedule: number[] = [];

  for (let pass = 0; pass < safePasses; pass += 1) {
    for (let i = 0; i < framesPerPass; i += 1) {
      if (pass > 0 && i === 0 && framesPerPass > 1) continue;
      const t = i === framesPerPass - 1 ? safeEnd : Math.min(safeEnd, safeStart + i * frameStepMs);
      schedule.push(Math.round(t * 100) / 100);
    }
  }
  return schedule;
}

export function createMotionExportFilename(
  projectName: string,
  clipName: string,
  format: MotionExportFormatId,
): string {
  const spec = MOTION_EXPORT_FORMATS.find((f) => f.id === format);
  const ext = spec?.extension ?? 'mp4';
  const base = `${projectName || 'folio'}-${clipName || 'motion'}`
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base || 'folio-animation'}.${ext}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function bytesToBlob(bytes: Uint8Array, type: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type });
}

export function triggerMotionBlobDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Probes live browser WebCodecs & MediaRecorder support for MP4 (H.264), MOV, and WebM (VP9/VP8).
 */
export async function detectVideoExportCapabilities(
  sampleWidth = 1280,
  sampleHeight = 720,
): Promise<VideoExportCapabilities> {
  const hasWebCodecs = typeof VideoEncoder === 'function' && typeof VideoFrame === 'function';
  let avcCodecString: string | null = null;
  let webmCodecString: string | null = null;
  let webCodecsVp9 = false;
  let webCodecsVp8 = false;

  if (hasWebCodecs) {
    const avcCandidates = ['avc1.640028', 'avc1.4d0028', 'avc1.42001f', 'avc1.42E01E'];
    for (const codec of avcCandidates) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec,
          width: makeEven(sampleWidth),
          height: makeEven(sampleHeight),
          bitrate: 4_000_000,
          framerate: 30,
          avc: { format: 'avc' },
        });
        if (res.supported) {
          avcCodecString = codec;
          break;
        }
      } catch {
        // Probe next profile
      }
    }

    try {
      const vp9 = await VideoEncoder.isConfigSupported({
        codec: 'vp09.00.10.08',
        width: makeEven(sampleWidth),
        height: makeEven(sampleHeight),
        bitrate: 3_000_000,
        framerate: 30,
      });
      if (vp9.supported) {
        webCodecsVp9 = true;
        webmCodecString = 'vp09.00.10.08';
      }
    } catch {
      // Ignore probe error
    }

    try {
      const vp8 = await VideoEncoder.isConfigSupported({
        codec: 'vp8',
        width: makeEven(sampleWidth),
        height: makeEven(sampleHeight),
        bitrate: 3_000_000,
        framerate: 30,
      });
      if (vp8.supported) {
        webCodecsVp8 = true;
        if (!webmCodecString) webmCodecString = 'vp8';
      }
    } catch {
      // Ignore probe error
    }
  }

  const hasMediaRecorder = typeof MediaRecorder === 'function' && typeof MediaRecorder.isTypeSupported === 'function';
  const mediaRecorderMp4 = hasMediaRecorder
    && (MediaRecorder.isTypeSupported('video/mp4;codecs=avc1.42E01E') || MediaRecorder.isTypeSupported('video/mp4'));
  const mediaRecorderWebm = hasMediaRecorder
    && (MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      || MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      || MediaRecorder.isTypeSupported('video/webm'));

  return {
    webCodecsAvc: Boolean(avcCodecString),
    webCodecsVp9,
    webCodecsVp8,
    mediaRecorderMp4,
    mediaRecorderWebm,
    avcCodecString,
    webmCodecString,
  };
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Animation export cancelled.', 'AbortError');
  }
}

async function yieldToMainThread(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function parseColorLuminance(color: string | undefined): number | null {
  if (!color) return null;
  const trimmed = color.trim().toLowerCase();
  if (!trimmed || trimmed === 'none' || trimmed === 'transparent') return null;

  let r: number | null = null;
  let g: number | null = null;
  let b: number | null = null;
  let a = 1;

  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      r = parseInt(hex[0] + hex[0], 16);
      g = parseInt(hex[1] + hex[1], 16);
      b = parseInt(hex[2] + hex[2], 16);
      if (hex.length === 4) a = parseInt(hex[3] + hex[3], 16) / 255;
    } else if (hex.length === 6 || hex.length === 8) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
      if (hex.length === 8) a = parseInt(hex.slice(6, 8), 16) / 255;
    }
  } else {
    const rgbMatch = trimmed.match(/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/);
    if (rgbMatch) {
      r = Number(rgbMatch[1]);
      g = Number(rgbMatch[2]);
      b = Number(rgbMatch[3]);
      if (rgbMatch[4] !== undefined) a = Number(rgbMatch[4]);
    }
  }

  if (r === null || g === null || b === null || Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || a <= 0.05) {
    return null;
  }
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function resolveOpaqueExportBackground(doc: FolioDocument): string {
  const bg = doc.background?.trim();
  const normalized = bg?.toLowerCase();
  if (
    bg
    && normalized !== 'transparent'
    && normalized !== 'none'
    && normalized !== '#00000000'
    && normalized !== '#0000'
    && !/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)$/.test(normalized ?? '')
  ) {
    return bg;
  }

  let luminanceSum = 0;
  let sampleCount = 0;
  for (const node of doc.nodes) {
    if (!node.visible || node.opacity <= 0.05) continue;
    if ('style' in node && node.style) {
      const weight = node.type === 'text' ? 2 : 1;
      const fillColor = 'fill' in node.style ? node.style.fill : undefined;
      const strokeColor = 'stroke' in node.style ? node.style.stroke : undefined;
      const lum = parseColorLuminance(fillColor) ?? parseColorLuminance(strokeColor);
      if (lum !== null) {
        luminanceSum += lum * weight;
        sampleCount += weight;
      }
    }
  }
  if (sampleCount > 0 && luminanceSum / sampleCount > 0.62) {
    return '#12161A';
  }
  return '#FFFFFF';
}

/**
 * Resolves the canonical ordered list of active page clips for export:
 * includes all playable `autoplay` clips on `page` plus the explicitly selected `clip`
 * (deduplicated by ID, preserving `project.animations` order).
 */
export function resolveActiveExportPageClips(
  project: FolioProject,
  page: FolioPage,
  selectedClip: AnimationClip | null,
): AnimationClip[] {
  const isPlayable = (c: AnimationClip | null | undefined): c is AnimationClip =>
    Boolean(
      c &&
        (c.tracks.length > 0 ||
          (c.motionPaths !== undefined && c.motionPaths.length > 0) ||
          (c.boneTracks !== undefined && c.boneTracks.some((bt) => bt.keyframes.length > 0))),
    );
  const result: AnimationClip[] = [];
  const seen = new Set<string>();
  for (const candidate of project.animations ?? []) {
    if (candidate.pageId !== page.id || !isPlayable(candidate)) continue;
    if (candidate.autoplay || (selectedClip && candidate.id === selectedClip.id)) {
      seen.add(candidate.id);
      result.push(candidate);
    }
  }
  if (isPlayable(selectedClip) && !seen.has(selectedClip.id)) {
    result.push(selectedClip);
  }
  return result;
}

export type BoneAnimationExportCheckFormat = MotionExportFormatId | 'react-tsx' | 'live-preview';

export interface BoneAnimationExportScopeResult {
  readonly hasBoneAnimation: boolean;
  readonly pageClipIds: readonly string[];
  readonly componentInstanceClipIds: readonly string[];
}

export interface BoneAnimationExportWarning {
  readonly support: BoneAnimationExportSupportLevel;
  readonly message: string;
  readonly scope: BoneAnimationExportScopeResult;
}

/**
 * Resolves whether the actual export payload for `(project, page, selectedClip, format)`
 * includes playable bone animation (`boneTracks` with >=1 keyframe), using the exact same
 * canonical resolvers as playback/export:
 *   - Page clips: `resolveActiveExportPageClips` (selected clip + all autoplay clips on `page`;
 *     for `'json'`, strictly `selectedClip` because `buildMotionClipJson` exports only `clip`).
 *   - Component instances (top-level, inside Groups, and nested Component Instances):
 *     `collectScopedComponentAnimationsFromNodes` (honors ancestor `onCanvas !== false`,
 *     `resolveComponentClipsPlaybackPolicy` effectiveAutoplay, `MAX_COMPONENT_ANIM_DEPTH`,
 *     and anti-cycle visited tracking; never inspects unused components).
 */
export function exportScopeContainsBoneAnimation(
  project: FolioProject,
  page: FolioPage,
  selectedClip: AnimationClip | null,
  format?: BoneAnimationExportCheckFormat,
): BoneAnimationExportScopeResult {
  if (format === 'json') {
    const hasSelected = Boolean(selectedClip && clipHasBoneKeyframes(selectedClip));
    return {
      hasBoneAnimation: hasSelected,
      pageClipIds: hasSelected && selectedClip ? [selectedClip.id] : [],
      componentInstanceClipIds: [],
    };
  }

  const activePageClips = resolveActiveExportPageClips(project, page, selectedClip);
  const pageClipIds = activePageClips
    .filter((candidate) => clipHasBoneKeyframes(candidate))
    .map((candidate) => candidate.id);

  const { scopedClips } = collectScopedComponentAnimationsFromNodes(
    project,
    page.document.nodes,
    page.id,
    { includeBoneOnlyClips: true },
  );
  const componentInstanceClipIds = scopedClips
    .filter((candidate) => candidate.autoplay && clipHasBoneKeyframes(candidate))
    .map((candidate) => candidate.id);

  return {
    hasBoneAnimation: pageClipIds.length > 0 || componentInstanceClipIds.length > 0,
    pageClipIds,
    componentInstanceClipIds,
  };
}

/**
 * Returns the canonical bone-animation export capability warning for `format` when
 * the actual exported scope contains bone animation AND `format` does not have `'full'`
 * bone-animation support. Returns `null` when no bone animation enters export or when
 * `format` fully supports bone animation (`mp4`, `mov`, `webm`, `gif`, `png-sequence`).
 */
export function resolveBoneAnimationExportWarning(
  project: FolioProject,
  page: FolioPage,
  selectedClip: AnimationClip | null,
  format: BoneAnimationExportCheckFormat,
): BoneAnimationExportWarning | null {
  const scope = exportScopeContainsBoneAnimation(project, page, selectedClip, format);
  if (!scope.hasBoneAnimation) return null;

  if (format === 'react-tsx' || format === 'live-preview') {
    const cap = BONE_ANIMATION_EXPORT_CAPABILITIES.find((entry) => entry.target === format);
    if (!cap || cap.support === 'full') return null;
    return {
      support: cap.support,
      message: cap.notes,
      scope,
    };
  }

  const formatSpec = MOTION_EXPORT_FORMATS.find((entry) => entry.id === format);
  if (!formatSpec || formatSpec.boneAnimationSupport === 'full') return null;
  return {
    support: formatSpec.boneAnimationSupport,
    message: formatSpec.boneAnimationNote,
    scope,
  };
}

/**
 * Stateful, deterministic Page State Machine evaluator context for sequential raster export.
 * Reuse one session for each rendered frame sequence; decreasing timestamps reset it for
 * the next loop pass. Component-scoped State Machines are intentionally evaluated by their
 * own instance runtime and are not implicitly merged into this Page-scoped session.
 */
export interface StateMachineRasterExportSession {
  readonly machine: AnimationStateMachine;
  readonly initialParameters: Readonly<Record<string, boolean | number>> | undefined;
  runtimeState: StateMachineRuntimeState;
  /** Persistent spring simulation state for sequential raster frames. */
  secondaryMotionState?: RigSecondaryMotionState;
  lastTimeMs: number | null;
}

export function createStateMachineRasterExportSession(
  machine: AnimationStateMachine,
  initialParameters?: Readonly<Record<string, boolean | number>>,
): StateMachineRasterExportSession {
  return {
    machine,
    initialParameters,
    runtimeState: createStateMachineRuntimeState(machine, initialParameters),
    lastTimeMs: null,
  };
}

/**
 * Advances one raster-export frame while retaining transient spring state between
 * frames. A timestamp rollback starts a fresh State Machine and spring simulation.
 */
export function evaluateStateMachineRasterExportFrame(
  session: StateMachineRasterExportSession,
  document: FolioDocument,
  clips: readonly AnimationClip[],
  timeMs: number,
): ReturnType<typeof evaluateStateMachineOnDocument> {
  const safeTimeMs = Math.max(0, Number.isFinite(timeMs) ? timeMs : 0);
  let previousTimeMs = session.lastTimeMs ?? 0;
  if (session.lastTimeMs !== null && safeTimeMs + 1e-6 < session.lastTimeMs) {
    session.runtimeState = createStateMachineRuntimeState(session.machine, session.initialParameters);
    session.secondaryMotionState = undefined;
    previousTimeMs = 0;
  }

  const evaluation = evaluateStateMachineOnDocument(
    document,
    clips,
    session.machine,
    session.runtimeState,
    Math.max(0, safeTimeMs - previousTimeMs),
    undefined,
    { secondaryMotionState: session.secondaryMotionState },
  );
  session.runtimeState = evaluation.nextState;
  session.secondaryMotionState = evaluation.secondaryMotionState;
  session.lastTimeMs = safeTimeMs;
  return evaluation;
}

/** Estimates a useful default export range from the clips referenced by the machine states. */
export function getStateMachineRasterExportDurationMs(
  project: FolioProject,
  page: FolioPage,
  machine: AnimationStateMachine,
): number {
  const clipsById = new Map(
    (project.animations ?? [])
      .filter((clip) => clip.pageId === page.id)
      .map((clip) => [clip.id, clip] as const),
  );
  let totalMs = 0;
  for (const state of machine.states) {
    const clipIds = new Set<string>();
    if (state.clipId) clipIds.add(state.clipId);
    for (const entry of state.blend1D?.entries ?? []) clipIds.add(entry.clipId);
    for (const entry of state.blend2D?.entries ?? []) clipIds.add(entry.clipId);
    let stateDurationMs = 0;
    for (const clipId of clipIds) {
      stateDurationMs = Math.max(stateDurationMs, clipsById.get(clipId)?.durationMs ?? 0);
    }
    totalMs += stateDurationMs;
  }
  return Math.max(1000, Math.min(60_000, totalMs));
}

async function rasterizeEvaluatedDocumentToCanvas(
  project: FolioProject,
  page: FolioPage,
  frameDoc: FolioDocument,
  title: string,
  timeMs: number,
  canvas: HTMLCanvasElement,
  options: {
    transparentBackground: boolean;
    breakpoint?: BreakpointId;
    fitMode?: 'contain' | 'cover';
  },
): Promise<void> {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('2D canvas context is unavailable for animation frame rendering.');
  }

  if (options.transparentBackground) {
    frameDoc = { ...frameDoc, background: 'transparent' };
  }
  const tokens = getProjectDesignTokens(project);
  const svg = serializeDocumentToSvgString(frameDoc, project.components, {
    title,
    designTokens: tokens,
    assets: project.assets,
    breakpoint: options.breakpoint ?? 'desktop',
    rasterizeSafe: true,
    animationTimeMs: timeMs,
  });

  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Browser failed to rasterize animation SVG frame.'));
      image.src = svgUrl;
    });

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!options.transparentBackground) {
      ctx.fillStyle = resolveOpaqueExportBackground(page.document);
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    const srcW = Math.max(1, img.naturalWidth || page.document.width);
    const srcH = Math.max(1, img.naturalHeight || page.document.height);
    const scale = options.fitMode === 'cover'
      ? Math.max(canvas.width / srcW, canvas.height / srcH)
      : Math.min(canvas.width / srcW, canvas.height / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const dx = (canvas.width - drawW) / 2;
    const dy = (canvas.height - drawH) / 2;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, dx, dy, drawW, drawH);
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

/**
 * Renders a single evaluated AnimationClip frame onto `canvas` with exact aspect-ratio fit.
 */
export async function renderAnimatedFrameToCanvas(
  project: FolioProject,
  page: FolioPage,
  clip: AnimationClip | null,
  timeMs: number,
  canvas: HTMLCanvasElement,
  options: {
    transparentBackground: boolean;
    breakpoint?: BreakpointId;
    fitMode?: 'contain' | 'cover';
    stateMachineSession?: StateMachineRasterExportSession;
  },
): Promise<void> {
  if (options.stateMachineSession) {
    await renderStateMachineFrameToCanvas(project, page, options.stateMachineSession, timeMs, canvas, {
      transparentBackground: options.transparentBackground,
      breakpoint: options.breakpoint,
      fitMode: options.fitMode,
    });
    return;
  }
  let frameDoc: FolioDocument = page.document;
  const activePageClips = resolveActiveExportPageClips(project, page, clip);
  if (activePageClips.length > 0) {
    frameDoc = evaluateDocumentWithRigsAtTime(page.document, activePageClips, timeMs).document;
  }
  await rasterizeEvaluatedDocumentToCanvas(
    project,
    page,
    frameDoc,
    `${project.metadata.name} - ${clip?.name ?? page.name}`,
    timeMs,
    canvas,
    options,
  );
}

/**
 * Renders a deterministic Page State Machine frame. The same native State Machine
 * evaluator used by Live Preview handles transitions, clip timing, 1D/2D blends,
 * Override/Additive composition, constraints, and Bone Rig FK. Supply frames in
 * nondecreasing time order; a timestamp rollback starts a fresh playback pass.
 */
export async function renderStateMachineFrameToCanvas(
  project: FolioProject,
  page: FolioPage,
  session: StateMachineRasterExportSession,
  timeMs: number,
  canvas: HTMLCanvasElement,
  options: {
    transparentBackground: boolean;
    breakpoint?: BreakpointId;
    fitMode?: 'contain' | 'cover';
  },
): Promise<void> {
  const safeTimeMs = Math.max(0, Number.isFinite(timeMs) ? timeMs : 0);
  const pageClips = (project.animations ?? []).filter((clip) => clip.pageId === page.id);
  const evaluation = evaluateStateMachineRasterExportFrame(
    session,
    page.document,
    pageClips,
    safeTimeMs,
  );

  await rasterizeEvaluatedDocumentToCanvas(
    project,
    page,
    evaluation.document,
    `${project.metadata.name} - ${session.machine.name}`,
    safeTimeMs,
    canvas,
    options,
  );
}

async function canvasToBytes(canvas: HTMLCanvasElement, mime: 'image/png' | 'image/jpeg', quality?: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error(`Failed to encode frame as ${mime}.`));
      },
      mime,
      quality,
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Encodes frames deterministically via WebCodecs `VideoEncoder` (zero dropped frames, exact timestamps).
 */
async function encodeFramesWithWebCodecs(
  project: FolioProject,
  page: FolioPage,
  clip: AnimationClip | null,
  schedule: readonly number[],
  canvas: HTMLCanvasElement,
  config: {
    codec: string;
    isAvc: boolean;
    fps: number;
    bitrate: number;
    transparentBackground: boolean;
    breakpoint?: BreakpointId;
    fitMode?: 'contain' | 'cover';
    stateMachineSession?: StateMachineRasterExportSession;
    signal?: AbortSignal;
    onProgress?: (progress: MotionExportProgress) => void;
  },
): Promise<{ samples: MuxedVideoSample[]; avcConfig?: Uint8Array }> {
  const samples: MuxedVideoSample[] = [];
  let avcConfig: Uint8Array | undefined;
  let encoderError: Error | null = null;
  const frameDurationMs = 1000 / config.fps;
  const frameDurationUs = Math.round(frameDurationMs * 1000);

  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      if (config.isAvc && !avcConfig && metadata?.decoderConfig?.description) {
        const desc = metadata.decoderConfig.description;
        if (desc instanceof ArrayBuffer) {
          avcConfig = new Uint8Array(desc.slice(0));
        } else if (ArrayBuffer.isView(desc)) {
          avcConfig = new Uint8Array(desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength));
        }
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({
        data,
        durationMs: chunk.duration ? chunk.duration / 1000 : frameDurationMs,
        timestampMs: chunk.timestamp / 1000,
        isKeyframe: chunk.type === 'key',
      });
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  const encoderConfig: VideoEncoderConfig = {
    codec: config.codec,
    width: canvas.width,
    height: canvas.height,
    bitrate: config.bitrate,
    framerate: config.fps,
    latencyMode: 'quality',
    ...(config.isAvc ? { avc: { format: 'avc' as const } } : {}),
  };

  encoder.configure(encoderConfig);
  const keyframeInterval = Math.max(1, Math.round(config.fps * 2));

  try {
    for (let i = 0; i < schedule.length; i += 1) {
      checkAborted(config.signal);
      if (encoderError) throw encoderError;

      await renderAnimatedFrameToCanvas(project, page, clip, schedule[i], canvas, {
        transparentBackground: config.transparentBackground,
        breakpoint: config.breakpoint,
        fitMode: config.fitMode,
        stateMachineSession: config.stateMachineSession,
      });

      const frame = new VideoFrame(canvas, {
        timestamp: i * frameDurationUs,
        duration: frameDurationUs,
      });
      try {
        encoder.encode(frame, { keyFrame: i === 0 || i % keyframeInterval === 0 });
      } finally {
        frame.close();
      }

      // Backpressure guard for low-spec PCs so encoder queue never spikes RAM
      while (encoder.encodeQueueSize > 8) {
        checkAborted(config.signal);
        await yieldToMainThread();
      }

      if (i % 2 === 0 || i === schedule.length - 1) {
        config.onProgress?.({
          phase: 'encoding',
          frame: i + 1,
          totalFrames: schedule.length,
          percent: Math.round(((i + 1) / schedule.length) * 90),
          message: `Encoding frame ${i + 1} / ${schedule.length} (${config.isAvc ? 'H.264' : config.codec.toUpperCase()})…`,
          previewDataUrl: i % 4 === 0 || i === schedule.length - 1 ? canvas.toDataURL('image/jpeg', 0.6) : undefined,
        });
        await yieldToMainThread();
      }
    }

    await encoder.flush();
    if (encoderError) throw encoderError;
  } finally {
    if (encoder.state !== 'closed') {
      encoder.close();
    }
  }

  return { samples, avcConfig };
}

/**
 * Fallback encoder using MediaRecorder when WebCodecs isn't available for a container.
 */
async function encodeFramesWithMediaRecorder(
  project: FolioProject,
  page: FolioPage,
  clip: AnimationClip | null,
  schedule: readonly number[],
  canvas: HTMLCanvasElement,
  config: {
    mimeType: string;
    fps: number;
    bitrate: number;
    transparentBackground: boolean;
    breakpoint?: BreakpointId;
    fitMode?: 'contain' | 'cover';
    stateMachineSession?: StateMachineRasterExportSession;
    signal?: AbortSignal;
    onProgress?: (progress: MotionExportProgress) => void;
  },
): Promise<Blob> {
  const stream = canvas.captureStream(config.fps);
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType: config.mimeType,
    videoBitsPerSecond: config.bitrate,
  });

  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onerror = () => reject(new Error('MediaRecorder failed during video capture.'));
    recorder.onstop = () => resolve(new Blob(chunks, { type: config.mimeType }));
  });

  const frameDelayMs = Math.max(16, Math.round(1000 / config.fps));
  recorder.start();

  try {
    for (let i = 0; i < schedule.length; i += 1) {
      checkAborted(config.signal);
      await renderAnimatedFrameToCanvas(project, page, clip, schedule[i], canvas, {
        transparentBackground: config.transparentBackground,
        breakpoint: config.breakpoint,
        fitMode: config.fitMode,
        stateMachineSession: config.stateMachineSession,
      });
      config.onProgress?.({
        phase: 'encoding',
        frame: i + 1,
        totalFrames: schedule.length,
        percent: Math.round(((i + 1) / schedule.length) * 92),
        message: `Capturing frame ${i + 1} / ${schedule.length}…`,
      });
      await new Promise<void>((r) => setTimeout(r, frameDelayMs));
    }
  } finally {
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    for (const track of stream.getTracks()) track.stop();
  }

  return stopped;
}

type MotionJsonSourceScope = 'page' | 'component' | 'component-instance';

interface MotionJsonSourceResolution {
  scope: MotionJsonSourceScope;
  document: FolioDocument;
  rootComponentIds: string[];
  componentId?: string;
  instanceId?: string;
  sourceClipId?: string;
}

/**
 * Identifies the document that owns the selected clip. Component-instance clips
 * are resolved through the same scope-aware clip index used by the preview/export
 * runtimes, so their namespaced target IDs can be reconstructed from the included
 * page document and component dependency graph.
 */
function resolveMotionJsonSource(
  project: FolioProject,
  page: FolioPage,
  clip: AnimationClip | null,
): MotionJsonSourceResolution {
  if (!clip) {
    return { scope: 'page', document: page.document, rootComponentIds: [] };
  }

  const pageClip = (project.animations ?? []).find(
    (candidate) => candidate === clip || (candidate.id === clip.id && candidate.pageId === page.id),
  );
  if (pageClip) {
    return { scope: 'page', document: page.document, rootComponentIds: [] };
  }

  const master = project.components.find((component) =>
    (component.animations ?? []).some((candidate) => candidate === clip || candidate.id === clip.id),
  );
  if (master) {
    return {
      scope: 'component',
      document: master.document,
      rootComponentIds: [master.id],
      componentId: master.id,
      sourceClipId: clip.id,
    };
  }

  const scoped = resolvePageMotionClipIndex(project, page).byScopedId.get(clip.id);
  if (scoped?.owner.scope === 'component-instance' && scoped.owner.componentId && scoped.owner.instanceId) {
    return {
      scope: 'component-instance',
      document: page.document,
      rootComponentIds: [scoped.owner.componentId],
      componentId: scoped.owner.componentId,
      instanceId: scoped.owner.instanceId,
      sourceClipId: scoped.owner.sourceClipId,
    };
  }

  return { scope: 'page', document: page.document, rootComponentIds: [] };
}

/** Collect component definitions reachable from the source document and explicit owner. */
function collectMotionJsonComponents(
  project: FolioProject,
  sourceDocument: FolioDocument,
  rootComponentIds: readonly string[],
): ComponentDefinition[] {
  const byId = new Map(project.components.map((component) => [component.id, component]));
  const included: ComponentDefinition[] = [];
  const visited = new Set<string>();

  const visitComponent = (componentId: string): void => {
    if (visited.has(componentId)) return;
    visited.add(componentId);
    const component = byId.get(componentId);
    if (!component) return;
    included.push(component);
    visitDocument(component.document);
  };

  const visitDocument = (document: FolioDocument): void => {
    for (const node of document.nodes) {
      if (node.type === 'component-instance') visitComponent(node.componentId);
    }
  };

  for (const componentId of rootComponentIds) visitComponent(componentId);
  visitDocument(sourceDocument);
  return included;
}

/** Extract referenced asset IDs from source AST records without embedding binary assets. */
function collectMotionJsonAssetIds(
  value: unknown,
  output = new Set<string>(),
  visited = new Set<object>(),
): Set<string> {
  if (!value || typeof value !== 'object') return output;
  const objectValue = value as object;
  if (visited.has(objectValue)) return output;
  visited.add(objectValue);

  if (Array.isArray(value)) {
    for (const entry of value) collectMotionJsonAssetIds(entry, output, visited);
    return output;
  }

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'assetId' && typeof entry === 'string' && entry.length > 0) {
      output.add(entry);
    } else if (entry && typeof entry === 'object') {
      collectMotionJsonAssetIds(entry, output, visited);
    }
  }
  return output;
}

/**
 * Builds a versioned, source-aware Folio Motion bundle. source.document retains
 * the full owner AST (including document.rigs), while source.components supplies
 * recursively referenced component definitions. Asset records are included by ID;
 * binary asset bytes are intentionally not duplicated in the JSON document.
 *
 * This is a portable editable data bundle, not an embedded standalone playback engine.
 */
export function buildMotionClipJson(
  project: FolioProject,
  page: FolioPage,
  clip: AnimationClip | null,
): string {
  const morphTracks = (clip?.tracks ?? []).filter(
    (track) => track.property === 'pathMorph' && track.keyframes.length > 0,
  );
  const resolution = resolveMotionJsonSource(project, page, clip);
  const components = collectMotionJsonComponents(project, resolution.document, resolution.rootComponentIds);
  const sourceDocuments = [resolution.document, ...components.map((component) => component.document)];
  const referencedAssetIds = collectMotionJsonAssetIds(sourceDocuments);
  const assets = project.assets.filter((asset) => referencedAssetIds.has(asset.id));
  const componentStateMachines = components
    .filter((component) => (component.stateMachines ?? []).length > 0)
    .map((component) => ({
      componentId: component.id,
      stateMachines: component.stateMachines ?? [],
    }));
  const pageStateMachines = resolution.scope === 'component'
    ? []
    : (project.stateMachines ?? []).filter((machine) => machine.pageId === page.id);
  const payload = {
    schema: 'folio.motion.v2',
    formatVersion: 2,
    exportedAt: new Date().toISOString(),
    projectName: project.metadata.name,
    page: {
      id: page.id,
      name: page.name,
      route: page.route,
      width: page.document.width,
      height: page.document.height,
      background: page.document.background,
    },
    source: {
      scope: resolution.scope,
      document: resolution.document,
      rigs: resolution.document.rigs ?? [],
      components,
      componentStateMachines,
      pageStateMachines,
      assets,
      designTokens: project.designTokens ?? null,
      owner: {
        pageId: page.id,
        ...(resolution.componentId ? { componentId: resolution.componentId } : {}),
        ...(resolution.instanceId ? { instanceId: resolution.instanceId } : {}),
        ...(resolution.sourceClipId ? { sourceClipId: resolution.sourceClipId } : {}),
      },
    },
    clip: clip ?? null,
    playback: clip ? {
      startMs: 0,
      endMs: clip.durationMs,
      durationMs: clip.durationMs,
      loop: clip.loop,
      autoplay: clip.autoplay,
    } : null,
    morphSummary: {
      trackCount: morphTracks.length,
      targetNodeIds: [...new Set(morphTracks.map((track) => track.targetNodeId))],
    },
    customEasings: project.customEasings ?? [],
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Master entry point: exports an animation clip (or static page pose) in any of Folio's
 * 8 supported animation formats: MP4, MOV, WebM, GIF, PNG Sequence (ZIP), HTML5, CSS, JSON.
 */
export async function exportMotionAnimation(
  project: FolioProject,
  page: FolioPage,
  clip: AnimationClip | null,
  options: MotionExportOptions,
): Promise<MotionExportResult> {
  const rasterFormats: readonly MotionExportFormatId[] = ['mp4', 'mov', 'webm', 'gif', 'png-sequence'];
  if (options.stateMachine && !rasterFormats.includes(options.format)) {
    throw new Error('Page State Machine export is currently available as MP4, MOV, WebM, GIF, or PNG Sequence. SVG, HTML5, CSS, and Motion JSON do not yet bundle the State Machine runtime.');
  }
  if (options.stateMachine && options.stateMachine.pageId !== page.id) {
    throw new Error('The selected State Machine does not belong to the active Page.');
  }
  const clipName = options.stateMachine?.name ?? clip?.name ?? page.name;
  const filename = createMotionExportFilename(project.metadata.name, clipName, options.format);
  const startMs = Math.max(0, Math.round(options.startMs));
  const rawEnd = Math.round(options.endMs);
  const effectiveDuration = options.stateMachine
    ? getStateMachineRasterExportDurationMs(project, page, options.stateMachine)
    : getEffectivePageAnimationDurationMs(project, page, clip);
  const endMs = Math.max(startMs, rawEnd > startMs ? rawEnd : effectiveDuration);
  const durationMs = Math.max(100, endMs - startMs);
  const stateMachineSession = options.stateMachine
    ? createStateMachineRasterExportSession(options.stateMachine, options.stateMachineInitialParameters)
    : undefined;

  // --- Lightweight Web / Code Formats (Instant, zero canvas rasterization needed) ---
  if (options.format === 'svg') {
    options.onProgress?.({ phase: 'encoding', frame: 1, totalFrames: 1, percent: 80, message: 'Compiling standalone Animated SVG…' });
    const svgDoc = options.transparentBackground
      ? { ...page.document, background: 'transparent' }
      : page.document;
    const activePageClips = resolveActiveExportPageClips(project, page, clip);
    const svg = serializeDocumentToSvgString(svgDoc, project.components, {
      title: `${project.metadata.name} - ${clipName}`,
      designTokens: getProjectDesignTokens(project),
      assets: project.assets,
      breakpoint: options.breakpoint ?? 'desktop',
      embedAnimations: true,
      activeClip: clip,
      activeClips: activePageClips,
    });
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    options.onProgress?.({ phase: 'complete', frame: 1, totalFrames: 1, percent: 100, message: 'Animated SVG ready.' });
    return {
      blob,
      filename,
      format: 'svg',
      codecLabel: 'Standalone SMIL Animated SVG',
      width: page.document.width,
      height: page.document.height,
      fps: 60,
      totalFrames: 1,
      durationMs,
      sizeBytes: blob.size,
    };
  }

  if (options.format === 'html5') {
    options.onProgress?.({ phase: 'encoding', frame: 1, totalFrames: 1, percent: 80, message: 'Compiling standalone HTML5 animation…' });
    const activeHtmlClips = resolveActiveExportPageClips(project, page, clip);
    const bakedHtmlClip = activeHtmlClips.length === 1
      ? bakeSecondaryMotionIntoClip(activeHtmlClips[0], page.document.rigs ?? []).clip
      : null;
    const bakedHtmlClipId = bakedHtmlClip ? activeHtmlClips[0].id : null;
    const exportProject: FolioProject = {
      ...project,
      pages: options.transparentBackground
        ? project.pages.map((p) =>
            p.id === page.id
              ? { ...p, document: { ...p.document, background: 'transparent' } }
              : p,
          )
        : project.pages,
      animations: (project.animations ?? []).map((item) => {
        const prepared = bakedHtmlClip && item.id === bakedHtmlClipId
          ? bakedHtmlClip
          : item;
        if (clip && item.id === clip.id) {
          return {
            ...prepared,
            autoplay: true,
            loop: options.loopCount === 0 ? true : prepared.loop,
          };
        }
        return prepared;
      }),
    };
    const html = buildLivePreviewHtml(exportProject, {
      pageId: page.id,
      includeCustomScripts: false,
      themeId: getProjectDesignTokens(project).activeThemeId,
      assetMode: 'portable',
    });
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    options.onProgress?.({ phase: 'complete', frame: 1, totalFrames: 1, percent: 100, message: 'HTML5 animation ready.' });
    return {
      blob,
      filename,
      format: 'html5',
      codecLabel: 'HTML5 + CSS @keyframes',
      width: page.document.width,
      height: page.document.height,
      fps: 60,
      totalFrames: 1,
      durationMs,
      sizeBytes: blob.size,
    };
  }

  if (options.format === 'css') {
    options.onProgress?.({ phase: 'encoding', frame: 1, totalFrames: 1, percent: 80, message: 'Compiling CSS @keyframes…' });
    const css = compilePageAnimationsCss(project, page)
      || '/* No animated tracks found on this page yet. Add keyframes in Motion Timeline. */\n';
    const blob = new Blob([css], { type: 'text/css;charset=utf-8' });
    options.onProgress?.({ phase: 'complete', frame: 1, totalFrames: 1, percent: 100, message: 'CSS @keyframes ready.' });
    return {
      blob,
      filename,
      format: 'css',
      codecLabel: 'CSS3 @keyframes',
      width: page.document.width,
      height: page.document.height,
      fps: 60,
      totalFrames: 1,
      durationMs,
      sizeBytes: blob.size,
    };
  }

  if (options.format === 'json') {
    options.onProgress?.({ phase: 'encoding', frame: 1, totalFrames: 1, percent: 80, message: 'Serializing Motion JSON…' });
    const json = buildMotionClipJson(project, page, clip);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    options.onProgress?.({ phase: 'complete', frame: 1, totalFrames: 1, percent: 100, message: 'Motion JSON ready.' });
    return {
      blob,
      filename,
      format: 'json',
      codecLabel: 'Folio Motion JSON v2',
      width: page.document.width,
      height: page.document.height,
      fps: options.fps,
      totalFrames: 1,
      durationMs,
      sizeBytes: blob.size,
    };
  }

  // --- Frame-Rendered Formats (MP4, MOV, WebM, GIF, PNG Sequence ZIP) ---
  // Pre-bake only a single active page clip. Multiple clips must be composed
  // before spring simulation, so independent per-clip baking would be incorrect.
  let rasterProject = project;
  let rasterClip = clip;
  if (!stateMachineSession) {
    const activePageClips = resolveActiveExportPageClips(project, page, clip);
    if (activePageClips.length === 1) {
      const sourceClip = activePageClips[0];
      const baked = bakeSecondaryMotionIntoClip(sourceClip, page.document.rigs ?? []);
      if (baked.changed) {
        rasterProject = {
          ...project,
          animations: (project.animations ?? []).map((candidate) =>
            candidate.id === sourceClip.id && candidate.pageId === sourceClip.pageId
              ? baked.clip
              : candidate,
          ),
        };
        if (clip?.id === sourceClip.id) rasterClip = baked.clip;
      }
    }
  }
  checkAborted(options.signal);
  const { width, height } = computeExportDimensions(
    page.document.width,
    page.document.height,
    options.resolution,
    options.format,
  );
  const fps = Math.max(5, Math.min(60, Math.round(options.fps)));
  const passes = options.format === 'gif' ? 1 : Math.max(1, Math.min(5, Math.round(options.loopCount || 1)));
  const schedule = buildFrameSchedule(startMs, endMs, fps, passes);
  const frameDurationMs = 1000 / fps;
  const totalDurationMs = schedule.length * frameDurationMs;

  options.onProgress?.({
    phase: 'preparing',
    frame: 0,
    totalFrames: schedule.length,
    percent: 2,
    message: `Preparing ${width}×${height} @ ${fps} FPS (${schedule.length} frames)…`,
  });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  // --- PNG Sequence (ZIP) ---
  if (options.format === 'png-sequence') {
    const entries: ZipArchiveEntry[] = [];
    const padLen = Math.max(4, String(schedule.length).length);
    for (let i = 0; i < schedule.length; i += 1) {
      checkAborted(options.signal);
      await renderAnimatedFrameToCanvas(rasterProject, page, rasterClip, schedule[i], canvas, {
        transparentBackground: options.transparentBackground,
        breakpoint: options.breakpoint,
        fitMode: options.fitMode,
        stateMachineSession,
      });
      const pngBytes = await canvasToBytes(canvas, 'image/png');
      const frameIndex = String(i + 1).padStart(padLen, '0');
      entries.push({ path: `frames/frame_${frameIndex}.png`, content: pngBytes });
      if (i % 2 === 0 || i === schedule.length - 1) {
        options.onProgress?.({
          phase: 'rendering',
          frame: i + 1,
          totalFrames: schedule.length,
          percent: Math.round(((i + 1) / schedule.length) * 90),
          message: `Rendering PNG frame ${i + 1} / ${schedule.length}…`,
          previewDataUrl: i % 4 === 0 || i === schedule.length - 1 ? canvas.toDataURL('image/png') : undefined,
        });
        await yieldToMainThread();
      }
    }

    options.onProgress?.({ phase: 'muxing', frame: schedule.length, totalFrames: schedule.length, percent: 95, message: 'Packing ZIP archive…' });
    const manifest = JSON.stringify(
      {
        schema: 'folio.png-sequence.v1',
        projectName: project.metadata.name,
        clipName,
        ...(options.stateMachine ? {
          exportTarget: 'page-state-machine',
          stateMachineId: options.stateMachine.id,
          stateMachineName: options.stateMachine.name,
          parameterDefaults: options.stateMachine.parameters
            .filter((parameter) => parameter.type !== 'trigger')
            .map((parameter) => ({
              id: parameter.id,
              name: parameter.name,
              value: options.stateMachineInitialParameters?.[parameter.id] ?? parameter.defaultValue,
            })),
        } : { exportTarget: 'clip' }),
        width,
        height,
        fps,
        totalFrames: schedule.length,
        durationMs: Math.round(totalDurationMs),
        transparentBackground: options.transparentBackground,
        files: entries.map((e) => e.path),
      },
      null,
      2,
    );
    entries.unshift({ path: 'manifest.json', content: manifest });
    const zipBytes = buildZipArchive(entries);
    const blob = bytesToBlob(zipBytes, 'application/zip');
    options.onProgress?.({ phase: 'complete', frame: schedule.length, totalFrames: schedule.length, percent: 100, message: 'PNG Sequence ZIP ready.' });
    return {
      blob,
      filename,
      format: 'png-sequence',
      codecLabel: options.stateMachine
        ? (options.transparentBackground ? 'Page State Machine · Lossless PNG RGBA (ZIP)' : 'Page State Machine · Lossless PNG (ZIP)')
        : (options.transparentBackground ? 'Lossless PNG RGBA (ZIP)' : 'Lossless PNG RGB (ZIP)'),
      width,
      height,
      fps,
      totalFrames: schedule.length,
      durationMs: Math.round(totalDurationMs),
      sizeBytes: blob.size,
    };
  }

  // --- Animated GIF (GIF89a) ---
  if (options.format === 'gif') {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D context unavailable for GIF export.');
    const gifFrames: GifFrameInput[] = [];
    for (let i = 0; i < schedule.length; i += 1) {
      checkAborted(options.signal);
      await renderAnimatedFrameToCanvas(rasterProject, page, rasterClip, schedule[i], canvas, {
        transparentBackground: options.transparentBackground,
        breakpoint: options.breakpoint,
        fitMode: options.fitMode,
        stateMachineSession,
      });
      const imgData = ctx.getImageData(0, 0, width, height);
      gifFrames.push({
        rgba: new Uint8ClampedArray(imgData.data),
        delayMs: frameDurationMs,
      });
      if (i % 2 === 0 || i === schedule.length - 1) {
        options.onProgress?.({
          phase: 'rendering',
          frame: i + 1,
          totalFrames: schedule.length,
          percent: Math.round(((i + 1) / schedule.length) * 80),
          message: `Capturing GIF frame ${i + 1} / ${schedule.length}…`,
          previewDataUrl: i % 4 === 0 || i === schedule.length - 1 ? canvas.toDataURL('image/png') : undefined,
        });
        await yieldToMainThread();
      }
    }
    options.onProgress?.({ phase: 'muxing', frame: schedule.length, totalFrames: schedule.length, percent: 90, message: 'Compressing GIF89a LZW stream…' });
    await yieldToMainThread();
    const gifBytes = encodeAnimatedGif(gifFrames, {
      width,
      height,
      loopCount: options.loopCount,
      transparent: options.transparentBackground,
      dither: true,
    });
    const blob = bytesToBlob(gifBytes, 'image/gif');
    options.onProgress?.({ phase: 'complete', frame: schedule.length, totalFrames: schedule.length, percent: 100, message: 'Animated GIF ready.' });
    return {
      blob,
      filename,
      format: 'gif',
      codecLabel: options.stateMachine
        ? (options.transparentBackground ? 'Page State Machine · GIF89a (LZW + Alpha)' : 'Page State Machine · GIF89a (LZW)')
        : (options.transparentBackground ? 'GIF89a (LZW + Alpha)' : 'GIF89a (LZW 256-Color)'),
      width,
      height,
      fps,
      totalFrames: schedule.length,
      durationMs: Math.round(totalDurationMs),
      sizeBytes: blob.size,
    };
  }

  // --- Video Formats (MP4, MOV, WebM) ---
  const capabilities = await detectVideoExportCapabilities(width, height);
  const bitrate = computeTargetBitrate(width, height, fps, options.quality);

  // --- MOV (QuickTime): Alpha RGBA (`png ` codec) OR H.264 (`avc1` + `qt  `) ---
  if (options.format === 'mov') {
    const useQuickTimePng = options.transparentBackground || options.quality === 'lossless' || !capabilities.webCodecsAvc;
    if (useQuickTimePng) {
      const samples: MuxedVideoSample[] = [];
      for (let i = 0; i < schedule.length; i += 1) {
        checkAborted(options.signal);
        await renderAnimatedFrameToCanvas(rasterProject, page, rasterClip, schedule[i], canvas, {
          transparentBackground: options.transparentBackground,
          breakpoint: options.breakpoint,
          fitMode: options.fitMode,
        });
        const pngBytes = await canvasToBytes(canvas, 'image/png');
        samples.push({
          data: pngBytes,
          durationMs: frameDurationMs,
          timestampMs: i * frameDurationMs,
          isKeyframe: true,
        });
        if (i % 2 === 0 || i === schedule.length - 1) {
          options.onProgress?.({
            phase: 'encoding',
            frame: i + 1,
            totalFrames: schedule.length,
            percent: Math.round(((i + 1) / schedule.length) * 90),
            message: `Encoding QuickTime PNG frame ${i + 1} / ${schedule.length}…`,
            previewDataUrl: i % 4 === 0 || i === schedule.length - 1 ? canvas.toDataURL('image/png') : undefined,
          });
          await yieldToMainThread();
        }
      }
      options.onProgress?.({ phase: 'muxing', frame: schedule.length, totalFrames: schedule.length, percent: 95, message: 'Muxing QuickTime .mov container…' });
      const movBytes = muxIsoBmffVideo(samples, {
        container: 'mov',
        codec: 'png ',
        width,
        height,
        depth: options.transparentBackground ? 32 : 24,
      });
      const blob = bytesToBlob(movBytes, 'video/quicktime');
      options.onProgress?.({ phase: 'complete', frame: schedule.length, totalFrames: schedule.length, percent: 100, message: 'QuickTime MOV ready.' });
      return {
        blob,
        filename,
        format: 'mov',
        codecLabel: options.transparentBackground ? 'QuickTime MOV (Lossless PNG 32-bit RGBA)' : 'QuickTime MOV (Lossless PNG)',
        width,
        height,
        fps,
        totalFrames: schedule.length,
        durationMs: Math.round(totalDurationMs),
        sizeBytes: blob.size,
      };
    }

    // Opaque H.264 QuickTime `.mov` via WebCodecs
    const encoded = await encodeFramesWithWebCodecs(rasterProject, page, rasterClip, schedule, canvas, {
      codec: capabilities.avcCodecString!,
      isAvc: true,
      fps,
      bitrate,
      transparentBackground: false,
      breakpoint: options.breakpoint,
      fitMode: options.fitMode,
      stateMachineSession,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    options.onProgress?.({ phase: 'muxing', frame: schedule.length, totalFrames: schedule.length, percent: 95, message: 'Muxing QuickTime H.264 .mov…' });
    const movBytes = muxIsoBmffVideo(encoded.samples, {
      container: 'mov',
      codec: 'avc1',
      width,
      height,
      avcConfig: encoded.avcConfig,
      depth: 24,
    });
    const blob = bytesToBlob(movBytes, 'video/quicktime');
    options.onProgress?.({ phase: 'complete', frame: schedule.length, totalFrames: schedule.length, percent: 100, message: 'QuickTime MOV (H.264) ready.' });
    return {
      blob,
      filename,
      format: 'mov',
      codecLabel: 'QuickTime MOV (H.264 / AVC)',
      width,
      height,
      fps,
      totalFrames: schedule.length,
      durationMs: Math.round(totalDurationMs),
      sizeBytes: blob.size,
    };
  }

  // --- MP4 (ISO BMFF): WebCodecs H.264 -> MediaRecorder MP4 -> ISO BMFF MJPEG Fallback ---
  if (options.format === 'mp4') {
    if (capabilities.webCodecsAvc && capabilities.avcCodecString) {
      const encoded = await encodeFramesWithWebCodecs(rasterProject, page, rasterClip, schedule, canvas, {
        codec: capabilities.avcCodecString,
        isAvc: true,
        fps,
        bitrate,
        transparentBackground: false,
        breakpoint: options.breakpoint,
        fitMode: options.fitMode,
        stateMachineSession,
        signal: options.signal,
        onProgress: options.onProgress,
      });
      options.onProgress?.({ phase: 'muxing', frame: schedule.length, totalFrames: schedule.length, percent: 95, message: 'Muxing MP4 (H.264) container…' });
      const mp4Bytes = muxIsoBmffVideo(encoded.samples, {
        container: 'mp4',
        codec: 'avc1',
        width,
        height,
        avcConfig: encoded.avcConfig,
        depth: 24,
      });
      const blob = bytesToBlob(mp4Bytes, 'video/mp4');
      options.onProgress?.({ phase: 'complete', frame: schedule.length, totalFrames: schedule.length, percent: 100, message: 'MP4 (H.264) ready.' });
      return {
        blob,
        filename,
        format: 'mp4',
        codecLabel: 'MP4 (H.264 / AVC)',
        width,
        height,
        fps,
        totalFrames: schedule.length,
        durationMs: Math.round(totalDurationMs),
        sizeBytes: blob.size,
      };
    }

    if (capabilities.mediaRecorderMp4) {
      const mimeType = MediaRecorder.isTypeSupported('video/mp4;codecs=avc1.42E01E')
        ? 'video/mp4;codecs=avc1.42E01E'
        : 'video/mp4';
      const blob = await encodeFramesWithMediaRecorder(rasterProject, page, rasterClip, schedule, canvas, {
        mimeType,
        fps,
        bitrate,
        transparentBackground: false,
        breakpoint: options.breakpoint,
        fitMode: options.fitMode,
        stateMachineSession,
        signal: options.signal,
        onProgress: options.onProgress,
      });
      options.onProgress?.({ phase: 'complete', frame: schedule.length, totalFrames: schedule.length, percent: 100, message: 'MP4 ready.' });
      return {
        blob,
        filename,
        format: 'mp4',
        codecLabel: 'MP4 (MediaRecorder AVC)',
        width,
        height,
        fps,
        totalFrames: schedule.length,
        durationMs: Math.round(totalDurationMs),
        sizeBytes: blob.size,
      };
    }

    // Universal fallback when browser lacks proprietary H.264 hardware/software encoder: Photo-JPEG inside ISO BMFF MP4
    const jpegQuality = options.quality === 'draft' ? 0.72 : options.quality === 'standard' ? 0.85 : 0.94;
    const samples: MuxedVideoSample[] = [];
    for (let i = 0; i < schedule.length; i += 1) {
      checkAborted(options.signal);
      await renderAnimatedFrameToCanvas(rasterProject, page, rasterClip, schedule[i], canvas, {
        transparentBackground: false,
        breakpoint: options.breakpoint,
        fitMode: options.fitMode,
        stateMachineSession,
      });
      const jpgBytes = await canvasToBytes(canvas, 'image/jpeg', jpegQuality);
      samples.push({
        data: jpgBytes,
        durationMs: frameDurationMs,
        timestampMs: i * frameDurationMs,
        isKeyframe: true,
      });
      if (i % 2 === 0 || i === schedule.length - 1) {
        options.onProgress?.({
          phase: 'encoding',
          frame: i + 1,
          totalFrames: schedule.length,
          percent: Math.round(((i + 1) / schedule.length) * 90),
          message: `Encoding MP4 MJPEG frame ${i + 1} / ${schedule.length}…`,
          previewDataUrl: i % 4 === 0 || i === schedule.length - 1 ? canvas.toDataURL('image/jpeg', 0.6) : undefined,
        });
        await yieldToMainThread();
      }
    }
    options.onProgress?.({ phase: 'muxing', frame: schedule.length, totalFrames: schedule.length, percent: 95, message: 'Muxing MP4 container…' });
    const mp4Bytes = muxIsoBmffVideo(samples, {
      container: 'mp4',
      codec: 'jpeg',
      width,
      height,
      depth: 24,
    });
    const blob = bytesToBlob(mp4Bytes, 'video/mp4');
    options.onProgress?.({ phase: 'complete', frame: schedule.length, totalFrames: schedule.length, percent: 100, message: 'MP4 (MJPEG) ready.' });
    return {
      blob,
      filename,
      format: 'mp4',
      codecLabel: 'MP4 (Motion-JPEG Fallback)',
      width,
      height,
      fps,
      totalFrames: schedule.length,
      durationMs: Math.round(totalDurationMs),
      sizeBytes: blob.size,
    };
  }

  // --- WebM (VP9 / VP8): WebCodecs + Native EBML Muxer -> MediaRecorder WebM Fallback ---
  if (capabilities.webmCodecString) {
    const encoded = await encodeFramesWithWebCodecs(rasterProject, page, rasterClip, schedule, canvas, {
      codec: capabilities.webmCodecString,
      isAvc: false,
      fps,
      bitrate,
      transparentBackground: false,
      breakpoint: options.breakpoint,
      fitMode: options.fitMode,
      stateMachineSession,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    options.onProgress?.({ phase: 'muxing', frame: schedule.length, totalFrames: schedule.length, percent: 95, message: 'Muxing WebM (EBML) container…' });
    const webmCodec = capabilities.webmCodecString.startsWith('vp09') ? 'V_VP9' : 'V_VP8';
    const webmBytes = muxWebmVideo(encoded.samples, {
      codec: webmCodec,
      width,
      height,
      durationMs: totalDurationMs,
    });
    const blob = bytesToBlob(webmBytes, 'video/webm');
    options.onProgress?.({ phase: 'complete', frame: schedule.length, totalFrames: schedule.length, percent: 100, message: 'WebM video ready.' });
    return {
      blob,
      filename,
      format: 'webm',
      codecLabel: webmCodec === 'V_VP9' ? 'WebM (VP9)' : 'WebM (VP8)',
      width,
      height,
      fps,
      totalFrames: schedule.length,
      durationMs: Math.round(totalDurationMs),
      sizeBytes: blob.size,
    };
  }

  if (capabilities.mediaRecorderWebm) {
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
        ? 'video/webm;codecs=vp8'
        : 'video/webm';
    const blob = await encodeFramesWithMediaRecorder(rasterProject, page, rasterClip, schedule, canvas, {
      mimeType,
      fps,
      bitrate,
      transparentBackground: false,
      breakpoint: options.breakpoint,
      fitMode: options.fitMode,
      stateMachineSession,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    options.onProgress?.({ phase: 'complete', frame: schedule.length, totalFrames: schedule.length, percent: 100, message: 'WebM video ready.' });
    return {
      blob,
      filename,
      format: 'webm',
      codecLabel: 'WebM (MediaRecorder)',
      width,
      height,
      fps,
      totalFrames: schedule.length,
      durationMs: Math.round(totalDurationMs),
      sizeBytes: blob.size,
    };
  }

  throw new Error('WebM video encoding is not supported in this browser. Try MOV (Lossless PNG), GIF, or PNG Sequence (ZIP).');
}
