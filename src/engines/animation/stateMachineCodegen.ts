import { type AnimationEasing, type AnimationTrack, type FolioPage, type FolioProject, type StateExitBehavior, type StateMachineParameter, type StateMachineCharacterPhysicsConfig, type StatePlaybackMode, type StateBlendMode, type AnimationBlend2DEntry, type StateTransitionCondition, type StateTransitionInterruptionPolicy, type MotionPathBinding, type VectorAnchorPoint } from '../../core/document/types';
import { sanitizeJsText } from '../codegen/sanitize';
import { type CompiledBoneRig, type CompiledBoneTrack } from './boneRigCodegen';
import { type CompiledMorphTrack } from './codegen';
import { compilePageStateMachinesPayload } from './stateMachineCodegen/stateGraphSerializer';
import { emitStateMachineRuntimeCoreLines } from './stateMachineCodegen/runtimeCoreEmitter';
import { buildReactStateMachineHookSource } from './stateMachineCodegen/reactHookEmitter';
export { STATE_MACHINE_DOM_TRACK_PROPERTIES, compilePageStateMachinesPayload } from './stateMachineCodegen/stateGraphSerializer';
export { buildReactStateMachineHookSource };
export interface CompiledStateMachineKeyframe {
  readonly timeMs: number;
  readonly value: number | string;
  readonly bezier: readonly [number, number, number, number];
}

export interface CompiledStateMachineTrack {
  readonly nodeId: string;
  readonly property: string;
  readonly trimMode?: NonNullable<AnimationTrack['trimMode']>;
  readonly keyframes: readonly CompiledStateMachineKeyframe[];
}

export interface CompiledStateMachineMotionPath {
  readonly id: string;
  readonly nodeId: string;
  readonly points: readonly VectorAnchorPoint[];
  readonly pathKeyframes?: readonly {
    readonly timeMs: number;
    readonly points: readonly VectorAnchorPoint[];
    readonly bezier: readonly [number, number, number, number];
    /** Original easing data preserves native Spring/Bounce/Elastic/Multi-Point semantics. */
    readonly easing?: AnimationEasing;
  }[];
  readonly closed: boolean;
  readonly autoOrient: boolean;
  readonly orientOffsetDeg: number;
  readonly reverse: boolean;
  readonly startPct: number;
  readonly endPct: number;
  readonly offsetPx: number;
  readonly constantSpeed: boolean;
  readonly loopMode: MotionPathBinding['loopMode'];
}

export interface CompiledStateMachineClip {
  readonly id: string;
  readonly durationMs: number;
  readonly loop: boolean;
  /** Scroll clips are sampled from their owning Motion scroll event, never from RAF time. */
  readonly scrollDriven?: boolean;
  readonly scrollEventId?: string;
  readonly tracks: readonly CompiledStateMachineTrack[];
  readonly motionPaths?: readonly CompiledStateMachineMotionPath[];
  readonly morphTracks?: readonly CompiledMorphTrack[];
  readonly boneTracks?: readonly CompiledBoneTrack[];
}

export interface CompiledStateMachineTrackDiagnostic {
  readonly severity: 'warning';
  readonly code: 'unsupported-property' | 'missing-target';
  readonly clipId: string;
  readonly trackId: string;
  readonly targetNodeId: string;
  readonly property: AnimationTrack['property'];
  readonly message: string;
}

export interface CompiledStateMachineBaseNode {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly opacity: number;
  readonly radius?: number;
  readonly fill?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly trimStart?: number;
  readonly trimEnd?: number;
  readonly trimOffset?: number;
  readonly trimMode?: NonNullable<AnimationTrack['trimMode']>;
  readonly isTrimCapable?: boolean;
  readonly shadowOffsetX?: number;
  readonly shadowOffsetY?: number;
  readonly shadowBlur?: number;
  readonly shadowSpread?: number;
  readonly shadowOpacity?: number;
  readonly shadowColor?: string;
  readonly hasDropShadow?: boolean;
  readonly layerBlur?: number;
  readonly backdropBlur?: number;
  readonly brightness?: number;
  readonly contrast?: number;
  readonly saturate?: number;
  readonly grayscale?: number;
  readonly isText?: boolean;
  readonly isPath?: boolean;
  readonly isMorphCapable?: boolean;
  readonly morphEvenOdd?: boolean;
}

export interface CompiledStateMachineParameter {
  readonly id: string;
  readonly name: string;
  readonly type: StateMachineParameter['type'];
  readonly defaultValue: boolean | number | null;
  readonly min?: number;
  readonly max?: number;
}

export interface CompiledStateMachineState {
  readonly id: string;
  readonly name: string;
  readonly clipId: string | null;
  readonly playbackMode: StatePlaybackMode;
  readonly blendMode: StateBlendMode;
  readonly speed: number;
  readonly blend1D?: {
    readonly parameterId: string;
    readonly entries: readonly { readonly id: string; readonly clipId: string; readonly threshold: number }[];
  };
  readonly blend2D?: {
    readonly parameterXId: string;
    readonly parameterYId: string;
    readonly entries: readonly AnimationBlend2DEntry[];
  };
}

export interface CompiledStateMachineTransition {
  readonly id: string;
  readonly fromStateId: string;
  readonly toStateId: string;
  readonly conditions: readonly StateTransitionCondition[];
  readonly hasExitTime: boolean;
  readonly exitTimeNormalized: number;
  readonly durationMs: number;
  readonly bezier: readonly [number, number, number, number];
  readonly priority: number;
  readonly interruptionPolicy: StateTransitionInterruptionPolicy;
}

export interface CompiledStateMachineIkConstraint {
  readonly id: string;
  readonly name: string;
  readonly rigId: string;
  readonly endEffectorBoneId: string;
  readonly targetXParameterId: string;
  readonly targetYParameterId: string;
  readonly enabled: boolean;
  readonly chainLength?: number;
  readonly maxIterations?: number;
  readonly tolerancePx?: number;
  readonly damping?: number;
  readonly weight: number;
}

export interface CompiledStateMachineAimConstraint {
  readonly id: string;
  readonly name: string;
  readonly rigId: string;
  readonly boneId: string;
  readonly targetXParameterId: string;
  readonly targetYParameterId: string;
  readonly enabled: boolean;
  readonly offsetDeg: number;
  readonly weight: number;
}

export interface CompiledStateMachineFollowConstraint {
  readonly id: string;
  readonly name: string;
  readonly rigId: string;
  readonly boneId: string;
  readonly targetXParameterId: string;
  readonly targetYParameterId: string;
  readonly enabled: boolean;
  readonly maxIterations: number;
  readonly tolerancePx: number;
  readonly damping: number;
  readonly weight: number;
}

export interface CompiledStateMachinePayload {
  readonly scopeKey: string;
  readonly machineId: string;
  readonly machineName: string;
  readonly scopeKind: 'page' | 'component-instance';
  readonly instanceId: string | null;
  readonly instanceName: string | null;
  readonly instanceDocumentSize?: { readonly width: number; readonly height: number };
  readonly layer?: {
    readonly weight: number;
    readonly weightParameterId?: string;
    readonly weightTransitionMs?: number;
    readonly weightEasingBezier?: readonly [number, number, number, number];
    readonly priority: number;
    readonly blendMode?: StateBlendMode;
    readonly boneMask?: Readonly<Record<string, readonly string[]>>;
  };
  readonly layerGroupKey: string;
  readonly defaultStateId: string;
  readonly exitBehavior: StateExitBehavior;
  readonly characterPhysics?: StateMachineCharacterPhysicsConfig;
  readonly parameters: readonly CompiledStateMachineParameter[];
  readonly states: readonly CompiledStateMachineState[];
  readonly transitions: readonly CompiledStateMachineTransition[];
  readonly ikConstraints?: readonly CompiledStateMachineIkConstraint[];
  readonly aimConstraints?: readonly CompiledStateMachineAimConstraint[];
  readonly followConstraints?: readonly CompiledStateMachineFollowConstraint[];
  readonly clips: Readonly<Record<string, CompiledStateMachineClip>>;
  readonly baseNodes: Readonly<Record<string, CompiledStateMachineBaseNode>>;
  /** Non-fatal track omissions that preview/export tooling must surface. */
  readonly trackDiagnostics: readonly CompiledStateMachineTrackDiagnostic[];
  readonly rigs?: readonly CompiledBoneRig[];
}

export interface LivePreviewStateMachineSnapshot {
  readonly scopeKey: string;
  readonly machineId: string;
  readonly machineName: string;
  readonly scopeKind: 'page' | 'component-instance';
  readonly instanceId: string | null;
  readonly instanceName: string | null;
  readonly activeStateId: string;
  readonly activeStateName: string;
  readonly activeBlendMode: StateBlendMode;
  readonly activeStateTimeMs: number;
  readonly exited: boolean;
  readonly transition: {
    readonly fromStateId: string;
    readonly toStateId: string;
    readonly fromStateName: string;
    readonly toStateName: string;
    readonly progress: number;
  } | null;
  readonly states: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly parameters: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly type: StateMachineParameter['type'];
    readonly value: boolean | number | null;
    readonly min?: number;
    readonly max?: number;
  }>;
}
function computeStateMachineDocSignature(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Emits a self-contained, zero-eval, CSP-safe State Machine runtime script for
 * Folio's Live Preview iframe and Standalone HTML5 export.
 * Returns `null` when the page has no enabled Page or Component Instance State Machines.
 */
export function buildLivePreviewStateMachineScript(
  project: FolioProject,
  page: FolioPage,
): string | null {
  const machines = compilePageStateMachinesPayload(project, page);
  if (machines.length === 0) return null;

  const safeJson = sanitizeJsText(JSON.stringify(machines));
  const docSignature = computeStateMachineDocSignature(safeJson);
  return [
    '/* Generated by FOLIO Native Animation State Machine Runtime (v1, zero-eval, CSP-safe) */',
    `/* FOLIO_SM_META:count=${machines.length};sig=${docSignature} */`,
    '(function () {',
    `  var MACHINES = ${safeJson};`,
    `  var DOC_SIG = ${JSON.stringify(docSignature)};`,
    '  var scrollDrivenClipTimes = Object.create(null);',
    '  if (!Array.isArray(MACHINES) || !MACHINES.length) return;',
    ...emitStateMachineRuntimeCoreLines('  ', 'js'),
    '  var instances = MACHINES.map(createMachineInstance);',
    '  var cleanupCharacterPhysicsInput = bindCharacterPhysicsInputs(instances);',
    '  if (typeof window !== "undefined") window.addEventListener("pagehide", cleanupCharacterPhysicsInput, { once: true });',
    '  var runtimeId = "folio-sm-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now();',
    '  var receivedRequestCount = 0;',
    '  var lastHandshakeToken = null;',
    '  function postToParent(message) {',
    '    if (typeof window !== "undefined" && window.parent && window.parent !== window && typeof window.parent.postMessage === "function") {',
    '      try {',
    '        window.parent.postMessage(message, "*");',
    '      } catch (e) {}',
    '    }',
    '  }',
    '  try {',
    '  function hasRuntimeApi() {',
    '    return typeof window !== "undefined" && Boolean(window.__FOLIO_SM__);',
    '  }',
    '  function getTrackDiagnostics() {',
    '    var out = [];',
    '    for (var i = 0; i < MACHINES.length; i++) {',
    '      var machine = MACHINES[i];',
    '      var diagnostics = machine.trackDiagnostics || [];',
    '      for (var j = 0; j < diagnostics.length; j++) {',
    '        var diagnostic = Object.assign({}, diagnostics[j]);',
    '        diagnostic.scopeKey = machine.scopeKey;',
    '        diagnostic.machineId = machine.machineId;',
    '        out.push(diagnostic);',
    '      }',
    '    }',
    '    return out;',
    '  }',
    '  function notifyReady() {',
    '    postToParent({',
    '      type: "folio:sm-ready",',
    '      trackDiagnostics: getTrackDiagnostics(),',
    '      runtimeId: runtimeId,',
    '      docSignature: DOC_SIG,',
    '      machineCount: instances.length,',
    '      hasApi: hasRuntimeApi(),',
    '      receivedRequestCount: receivedRequestCount,',
    '      handshakeToken: lastHandshakeToken',
    '    });',
    '  }',
    '  function notifyParent(explicitToken) {',
    '    var token = typeof explicitToken === "string" && explicitToken ? explicitToken : lastHandshakeToken;',
    '    postToParent({',
    '      type: "folio:sm-snapshots",',
    '      runtimeId: runtimeId,',
    '      docSignature: DOC_SIG,',
    '      machineCount: instances.length,',
    '      hasApi: hasRuntimeApi(),',
    '      receivedRequestCount: receivedRequestCount,',
    '      handshakeToken: token,',
    '      snapshots: buildSnapshots(instances),',
    '      trackDiagnostics: getTrackDiagnostics()',
    '    });',
    '  }',
    '  function tickAll(dtMs, forceNotify) {',
    '    var reducedMotion = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;',
    '    var anyChanged = stepAndApplyMachineLayers(instances, dtMs, reducedMotion);',
    '    if (anyChanged || forceNotify) notifyParent(null);',
    '    return anyChanged;',
    '  }',
    '  function applyScrollDrivenStateMachineProgress(event) {',
    '    var detail = event && event.detail;',
    '    if (!detail || typeof detail.clipId !== "string" || !Number.isFinite(detail.timeMs)) return;',
    '    var matched = false;',
    '    for (var i = 0; i < instances.length; i++) {',
    '      var clips = instances[i].machine.clips || Object.create(null);',
    '      for (var clipId in clips) {',
    '        var clip = clips[clipId];',
    '        if (!clip || !clip.scrollDriven || (clip.scrollEventId || clip.id) !== detail.clipId) continue;',
    '        scrollDrivenClipTimes[detail.clipId] = Math.max(0, Math.min(clip.durationMs, detail.timeMs));',
    '        matched = true;',
    '      }',
    '    }',
    '    if (matched) tickAll(0, true);',
    '  }',
    '  if (typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("folio-scroll-progress", applyScrollDrivenStateMachineProgress);',
    '  var animationLoopPaused = false;',
    '  var animationFrameId = null;',
    '  var animationFrame = null;',
    '  var lastTs = null;',
    '  var reducedMotionQuery = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;',
    '  var reducedMotion = Boolean(reducedMotionQuery && reducedMotionQuery.matches);',
    '  var hasCharacterPhysics = instances.some(function (instance) { return Boolean(instance.characterPhysics); });',
    '  function shouldRunAnimationLoop() { return !animationLoopPaused && (!reducedMotion || hasCharacterPhysics); }',
    '  function scheduleAnimationFrame() {',
    '    if (!shouldRunAnimationLoop() || !animationFrame || animationFrameId !== null || typeof requestAnimationFrame !== "function") return;',
    '    animationFrameId = requestAnimationFrame(animationFrame);',
    '  }',
    '  function handleReducedMotionChange(event) {',
    '    reducedMotion = Boolean(event && event.matches);',
    '    lastTs = null;',
    '    if (!shouldRunAnimationLoop()) {',
    '      if (animationFrameId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(animationFrameId);',
    '      animationFrameId = null;',
    '    } else {',
    '      scheduleAnimationFrame();',
    '    }',
    '  }',
    '  if (reducedMotionQuery && typeof reducedMotionQuery.addEventListener === "function") reducedMotionQuery.addEventListener("change", handleReducedMotionChange);',
    '  else if (reducedMotionQuery && typeof reducedMotionQuery.addListener === "function") reducedMotionQuery.addListener(handleReducedMotionChange);',
    '  function pauseAnimationLoop() {',
    '    if (animationLoopPaused) return false;',
    '    animationLoopPaused = true;',
    '    if (animationFrameId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(animationFrameId);',
    '    animationFrameId = null;',
    '    lastTs = null;',
    '    return true;',
    '  }',
    '  function resumeAnimationLoop() {',
    '    if (!animationLoopPaused) return false;',
    '    animationLoopPaused = false;',
    '    lastTs = null;',
    '    scheduleAnimationFrame();',
    '    return true;',
    '  }',
    '  var api = {',
    '    dispatch: function (cmd) {',
    '      var ok = applyDispatchCommand(instances, cmd);',
    '      if (ok) tickAll(0, true);',
    '      return ok;',
    '    },',
    '    setParameter: function (scopeOrMachineId, parameterId, value, instanceId) {',
    '      var keyStr = String(scopeOrMachineId || "");',
    '      return api.dispatch({ scopeKey: keyStr.indexOf(":") !== -1 ? keyStr : undefined, machineId: keyStr.indexOf(":") === -1 ? keyStr : undefined, instanceId: instanceId || undefined, action: "set-param", parameterId: parameterId, value: value });',
    '    },',
    '    fireTrigger: function (scopeOrMachineId, parameterId, instanceId) {',
    '      var keyStr = String(scopeOrMachineId || "");',
    '      return api.dispatch({ scopeKey: keyStr.indexOf(":") !== -1 ? keyStr : undefined, machineId: keyStr.indexOf(":") === -1 ? keyStr : undefined, instanceId: instanceId || undefined, action: "fire-trigger", parameterId: parameterId });',
    '    },',
    '    reset: function (scopeOrMachineId, instanceId) {',
    '      if (!scopeOrMachineId && !instanceId) {',
    '        for (var i = 0; i < instances.length; i++) applyDispatchCommand([instances[i]], { scopeKey: instances[i].machine.scopeKey, action: "reset" });',
    '        tickAll(0, true);',
    '        return true;',
    '      }',
    '      var keyStr = String(scopeOrMachineId || "");',
    '      return api.dispatch({ scopeKey: keyStr.indexOf(":") !== -1 ? keyStr : undefined, machineId: keyStr && keyStr.indexOf(":") === -1 ? keyStr : undefined, instanceId: instanceId || undefined, action: "reset" });',
    '    },',
    '    pause: function () { return pauseAnimationLoop(); },',
    '    resume: function () { return resumeAnimationLoop(); },',
    '    step: function (dtMs) { return tickAll(dtMs, false); },',
    '    getSnapshots: function () { return buildSnapshots(instances); },',
    '    getCharacterPhysicsSnapshots: function () { return buildCharacterPhysicsSnapshots(instances); },',
    '    getTrackDiagnostics: function () { return getTrackDiagnostics(); }',
    '  };',
    '  if (typeof window !== "undefined") {',
    '    window.__FOLIO_SM__ = api;',
    '    if (typeof window.addEventListener === "function") {',
    '      window.addEventListener("message", function (ev) {',
    '        var d = ev && ev.data;',
    '        if (!d || typeof d.type !== "string") return;',
    '        if (d.type === "folio:sm-request-snapshots") {',
    '          receivedRequestCount += 1;',
    '          var reqToken = typeof d.handshakeToken === "string" && d.handshakeToken ? d.handshakeToken : null;',
    '          if (reqToken) lastHandshakeToken = reqToken;',
    '          notifyParent(reqToken);',
    '        } else if (d.type === "folio:sm-dispatch" && d.payload) {',
    '          api.dispatch(d.payload);',
    '        }',
    '      });',
    '    }',
    '  }',
    '  function startLoop() {',
    '    notifyReady();',
    '    tickAll(0, true);',
    '    var reduced = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;',
    '    var hasCharacterPhysics = instances.some(function (instance) { return Boolean(instance.characterPhysics); });',
    '    if ((reduced && !hasCharacterPhysics) || typeof requestAnimationFrame !== "function") return;',
    '    function resetAnimationClock() { lastTs = null; }',
    '    if (typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("visibilitychange", resetAnimationClock);',
    '    if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("blur", resetAnimationClock);',
    '    if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("pagehide", resetAnimationClock);',
    '    if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("pageshow", resetAnimationClock);',
    '    function frame(ts) {',
    '      animationFrameId = null;',
    '      if (animationLoopPaused) return;',
    '      var dt = lastTs === null ? 0 : (ts - lastTs);',
    '      lastTs = ts;',
    '      tickAll(dt, false);',
    '      animationFrameId = requestAnimationFrame(frame);',
    '    }',
    '    animationFrame = frame;',
    '    if (!animationLoopPaused) animationFrameId = requestAnimationFrame(frame);',
    '  }',
    '  if (typeof document !== "undefined" && document.readyState === "loading") {',
    '    notifyReady();',
    '    document.addEventListener("DOMContentLoaded", startLoop, { once: true });',
    '  } else {',
    '    startLoop();',
    '  }',
    '  } catch (err) {',
    '    postToParent({',
    '      type: "folio:sm-error",',
    '      runtimeId: runtimeId,',
    '      docSignature: DOC_SIG,',
    '      error: String(err && err.message ? err.message : err)',
    '    });',
    '  }',
    '})();',
  ].join('\n');
}

/**
 * Emits the standalone `src/motion/useFolioStateMachine.ts` React hook file
 * for exported React TSX projects (`reactCompiler.ts`).
 */