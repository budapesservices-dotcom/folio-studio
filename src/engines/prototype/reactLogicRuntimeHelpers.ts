import type { LogicRuntimeFeatureFlags } from '../codegen/reactLogicUsageAnalyzer';
import { SOURCE_ELEMENT_EVENT_PORT_TO_KIND } from './catalog';
import { emitSafeRegexTestLines } from './codegenHelpers';

export interface ReactLogicRunTriggerHelpersOptions {
  readonly varValType: string;
  readonly usesStorage: boolean;
  readonly hasScopedComputedNames?: boolean;
  readonly hasEventScheduling?: boolean;
  readonly flags: LogicRuntimeFeatureFlags;
}

export function emitReactLogicRunTriggerHelpersLines(
  options: ReactLogicRunTriggerHelpersOptions,
): string[] {
  const { varValType, usesStorage, hasScopedComputedNames = false, hasEventScheduling = false, flags } = options;
  const { usedNodeTypes, usedTriggerKinds } = flags;

  return [
    '    type PipelineOrigin = { layerId: string; name: string; type: string; instanceId?: string; animationIds: string[]; children: Array<{ id: string; name: string; type: string }> };',
    '    type PipelineCtx = { executionId: string; eventKind: string; origin: PipelineOrigin | null; steps: Record<string, Record<string, unknown>> };',
    ...(flags.usesSetLayerLegacy || flags.usesSetLayerMulti
      ? [
          '    const normalizeLogicTransformOriginCss = (raw: unknown): string | undefined => {',
          '      if (typeof raw !== "string") return undefined;',
          '      const value = raw.trim(); if (!value) return "50% 50%";',
          '      const named: Record<string, string> = { "top-left": "0% 0%", tl: "0% 0%", "top-center": "50% 0%", tc: "50% 0%", "top-right": "100% 0%", tr: "100% 0%", "center-left": "0% 50%", ml: "0% 50%", center: "50% 50%", c: "50% 50%", "center-right": "100% 50%", mr: "100% 50%", "bottom-left": "0% 100%", bl: "0% 100%", "bottom-center": "50% 100%", bc: "50% 100%", "bottom-right": "100% 100%", br: "100% 100%" };',
          '      const key = value.toLowerCase();',
          '      if (named[key]) return named[key];',
          '      const pairs: Record<string, string> = { "left top": "0% 0%", "center top": "50% 0%", "right top": "100% 0%", "left center": "0% 50%", "center center": "50% 50%", "right center": "100% 50%", "left bottom": "0% 100%", "center bottom": "50% 100%", "right bottom": "100% 100%", "0% 0%": "0% 0%", "50% 0%": "50% 0%", "100% 0%": "100% 0%", "0% 50%": "0% 50%", "50% 50%": "50% 50%", "100% 50%": "100% 50%", "0% 100%": "0% 100%", "50% 100%": "50% 100%", "100% 100%": "100% 100%" };',
          '      if (pairs[key]) return pairs[key];',
          '      return value;',
          '    };',
        ]
      : []),
    ...(flags.usesBuildOrigin
      ? [
          '    const buildOrigin = (layerId?: string): PipelineOrigin | null => {',
          '      if (!layerId || !logicNodeMeta[layerId]) return null;',
          '      const m = logicNodeMeta[layerId];',
          '      return { layerId, name: m.name, type: m.type, ...(m.instanceId ? { instanceId: m.instanceId } : {}), animationIds: m.animationIds ?? [], children: m.children ?? [] };',
          '    };',
        ]
      : []),
    ...(flags.usesCreateCtx
      ? [
          `    const createCtx = (eventKind: string, ${flags.usesBuildOrigin ? 'originLayerId?: string' : '_originLayerId?: string'}): PipelineCtx => {`,
          '      logicExecCounterRef.current += 1;',
          `      return { executionId: \`\${eventKind}-\${logicExecCounterRef.current}\`, eventKind, origin: ${flags.usesBuildOrigin ? 'buildOrigin(originLayerId)' : 'null'}, steps: {} };`,
          '    };',
        ]
      : []),
    ...(flags.usesCloneCtx
      ? [
          '    const cloneCtx = (ctx: PipelineCtx, nodeId: string, stepOut: Record<string, unknown>): PipelineCtx => ({',
          '      executionId: ctx.executionId,',
          '      eventKind: ctx.eventKind,',
          '      origin: ctx.origin,',
          '      steps: { ...ctx.steps, [nodeId]: { ...stepOut } },',
          '    });',
        ]
      : []),
    ...(flags.usesListHelpers
      ? [
          '    const parseListVal = (raw: unknown): unknown[] => {',
          '      if (Array.isArray(raw)) return [...raw];',
          '      if (typeof raw === "string") {',
          '        const trimmed = raw.trim();',
          '        if (!trimmed) return [];',
          '        try { const parsed = JSON.parse(trimmed); if (Array.isArray(parsed)) return parsed; } catch { /* fallback */ }',
          '        return trimmed.split(",").map((s) => s.trim()).filter(Boolean);',
          '      }',
          '      return [];',
          '    };',
        ]
      : []),
    ...(flags.usesObjHelpers
      ? [
          '    const parseObjVal = (raw: unknown): Record<string, unknown> => {',
          '      if (raw && typeof raw === "object" && !Array.isArray(raw)) return { ...(raw as Record<string, unknown>) };',
          '      if (typeof raw === "string") {',
          '        try { const parsed = JSON.parse(raw); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>; } catch { /* fallback */ }',
          '      }',
          '      return {};',
          '    };',
        ]
      : []),
    ...(flags.usesGetNestedVal
      ? [
          '    const getNestedVal = (source: unknown, path: string): unknown => {',
          '      if (!path || source === null || source === undefined) return source;',
          '      const segs = path.split(".").filter(Boolean);',
          '      let cur: unknown = source;',
          '      for (const seg of segs) {',
          '        if (cur === null || cur === undefined || typeof cur !== "object") return null;',
          '        if (seg === "__proto__" || seg === "constructor" || seg === "prototype") return null;',
          '        cur = Array.isArray(cur) ? cur[Number(seg)] : (cur as Record<string, unknown>)[seg];',
          '      }',
          '      return cur === undefined ? null : cur;',
          '    };',
        ]
      : []),
    ...(flags.usesSetNestedVal
      ? [
          '    const setNestedVal = (obj: Record<string, unknown>, path: string, val: unknown): Record<string, unknown> => {',
          '      const clone: Record<string, unknown> = { ...obj };',
          '      const segs = path.split(".").filter(Boolean);',
          '      if (segs.length === 0) return clone;',
          '      let cur = clone;',
          '      for (let i = 0; i < segs.length - 1; i += 1) {',
          '        const seg = segs[i];',
          '        if (seg === "__proto__" || seg === "constructor" || seg === "prototype") return clone;',
          '        const ex = cur[seg];',
          '        const nextObj: Record<string, unknown> = ex && typeof ex === "object" && !Array.isArray(ex) ? { ...(ex as Record<string, unknown>) } : {};',
          '        cur[seg] = nextObj;',
          '        cur = nextObj;',
          '      }',
          '      const last = segs[segs.length - 1];',
          '      if (last !== "__proto__" && last !== "constructor" && last !== "prototype") cur[last] = val;',
          '      return clone;',
          '    };',
        ]
      : []),
    ...(flags.usesCoerceVar
      ? [
          `    const coerceVar = (raw: unknown, expected: string, fallback: ${varValType}): ${varValType} => {`,
          '      if (expected === "string") return raw == null ? "" : String(raw);',
          '      if (expected === "number") { const n = typeof raw === "number" ? raw : Number(raw); return Number.isFinite(n) ? n : (typeof fallback === "number" ? fallback : 0); }',
          ...(flags.usesListHelpers ? ['      if (expected === "list") return parseListVal(raw);'] : []),
          ...(flags.usesObjHelpers ? ['      if (expected === "object") return parseObjVal(raw);'] : []),
          '      if (typeof raw === "boolean") return raw;',
          '      if (typeof raw === "string") { const l = raw.trim().toLowerCase(); return l !== "" && l !== "false" && l !== "0"; }',
          '      return Boolean(raw);',
          '    };',
        ]
      : []),
    ...(flags.usesResolvePipelineRef
      ? [
          '    const resolvePipelineRef = (ctx: PipelineCtx, ref: unknown): { found: boolean; value: unknown } => {',
          '      if (typeof ref !== "string") return { found: false, value: undefined };',
          '      const t = ref.trim();',
          '      if (!t) return { found: false, value: undefined };',
          '      if (t.startsWith("origin:")) {',
          '        if (!ctx.origin) return { found: false, value: undefined };',
          '        const field = t.slice(7).trim();',
          '        if (field === "instanceId") return { found: true, value: ctx.origin.instanceId ?? "" };',
          '        const originRec = ctx.origin as unknown as Record<string, unknown>;',
          '        return Object.prototype.hasOwnProperty.call(originRec, field) ? { found: true, value: originRec[field] } : { found: false, value: undefined };',
          '      }',
          '      if (t.startsWith("step:")) {',
          '        const rest = t.slice(5);',
          '        const idx = rest.indexOf(":");',
          '        if (idx <= 0) return { found: false, value: undefined };',
          '        const sid = rest.slice(0, idx).trim();',
          '        const fld = rest.slice(idx + 1).trim();',
          '        const stepObj = ctx.steps[sid];',
          '        if (stepObj && Object.prototype.hasOwnProperty.call(stepObj, fld)) return { found: true, value: stepObj[fld] };',
          '      }',
          '      return { found: false, value: undefined };',
          '    };',
        ]
      : []),
    ...(flags.usesResolveTargetSelector
      ? [
          '    const resolveTargetSelector = (sel: Record<string, unknown> | undefined, ctx: PipelineCtx): string => {',
          '      if (sel?.targetMode === "pipeline") {',
          '        if (!ctx.origin) return "";',
          '        const cid = typeof sel.pipelineChildId === "string" ? sel.pipelineChildId.trim() : "";',
          '        if (!cid || cid === ctx.origin.layerId) return ctx.origin.layerId;',
          '        return ctx.origin.children.some((c) => c.id === cid) ? cid : "";',
          '      }',
          '      return typeof sel?.targetNodeId === "string" ? sel.targetNodeId.trim() : "";',
          '    };',
        ]
      : []),
    ...(flags.usesResolveTargetId
      ? [
          '    const resolveTargetId = (n: { data: Record<string, unknown> }, ctx: PipelineCtx): string => resolveTargetSelector(n.data, ctx);',
        ]
      : []),
    ...(flags.usesSetLayerMulti
      ? [
          '    const parseSetLayerMulti = (raw: unknown): { mode: "legacy" } | { mode: "invalid" } | { mode: "multi"; targets: Array<{ id: string; target: Record<string, unknown>; properties: Array<Record<string, unknown>> }> } => {',
          '      if (raw === undefined || raw === null) return { mode: "legacy" };',
          '      if (typeof raw !== "string") return { mode: "invalid" };',
          '      const trimmed = raw.trim();',
          '      if (!trimmed) return { mode: "legacy" };',
          '      try {',
          '        const obj = JSON.parse(trimmed) as Record<string, unknown>;',
          '        if (!obj || typeof obj !== "object" || Array.isArray(obj) || obj.version !== 1 || !Array.isArray(obj.targets) || obj.targets.length === 0) return { mode: "invalid" };',
          '        const validProps = new Set(["visible", "fill", "opacity", "transform", "text", "image", "disabled"]);',
          '        const seenGroupIds = new Set<string>(); const seenSelectors = new Set<string>();',
          '        const targets: Array<{ id: string; target: Record<string, unknown>; properties: Array<Record<string, unknown>> }> = [];',
          '        for (const rawGrp of obj.targets) {',
          '          if (!rawGrp || typeof rawGrp !== "object" || Array.isArray(rawGrp)) return { mode: "invalid" };',
          '          const grp = rawGrp as Record<string, unknown>;',
          '          const gid = typeof grp.id === "string" ? grp.id.trim() : "";',
          '          if (!gid || seenGroupIds.has(gid)) return { mode: "invalid" };',
          '          seenGroupIds.add(gid);',
          '          if (!grp.target || typeof grp.target !== "object" || Array.isArray(grp.target)) return { mode: "invalid" };',
          '          const tgt = grp.target as Record<string, unknown>;',
          '          if (tgt.targetMode !== "override" && tgt.targetMode !== "pipeline") return { mode: "invalid" };',
          '          const tnid = typeof tgt.targetNodeId === "string" ? tgt.targetNodeId.trim() : "";',
          '          const pcid = typeof tgt.pipelineChildId === "string" ? tgt.pipelineChildId.trim() : "";',
          '          if (tgt.targetMode === "pipeline" || tnid) {',
          '            const skey = tgt.targetMode === "pipeline" ? `pipeline:${pcid}` : `override:${tnid}`;',
          '            if (seenSelectors.has(skey)) return { mode: "invalid" };',
          '            seenSelectors.add(skey);',
          '          }',
          '          if (!Array.isArray(grp.properties) || grp.properties.length === 0) return { mode: "invalid" };',
          '          const seenPids = new Set<string>(); const seenKinds = new Set<string>();',
          '          const props: Array<Record<string, unknown>> = [];',
          '          for (const rawPr of grp.properties) {',
          '            if (!rawPr || typeof rawPr !== "object" || Array.isArray(rawPr)) return { mode: "invalid" };',
          '            const pr = rawPr as Record<string, unknown>;',
          '            const pid = typeof pr.id === "string" ? pr.id.trim() : "";',
          '            const pk = typeof pr.property === "string" ? pr.property : "";',
          '            if (!pid || seenPids.has(pid) || !validProps.has(pk) || seenKinds.has(pk)) return { mode: "invalid" };',
          '            seenPids.add(pid); seenKinds.add(pk); props.push(pr);',
          '          }',
          '          targets.push({ id: gid, target: tgt, properties: props });',
          '        }',
          '        return { mode: "multi", targets };',
          '      } catch { return { mode: "invalid" }; }',
          '    };',
        ]
      : []),
    ...(flags.usesBakedFrames
      ? [
          '    const indexedGraphs = logicGraphs.map((g) => {',
          '      const bakedByNode: Record<string, string> = {};',
          '      const stepByNode: Record<string, { frameId: string; step: (typeof g.bakedFrames)[number]["compiledPlan"]["steps"][number]; childSet: Set<string> }> = {};',
          '      for (const bf of g.bakedFrames) {',
          '        const childSet = new Set(bf.childNodeIds);',
          '        for (const cid of bf.childNodeIds) bakedByNode[cid] = bf.id;',
          '        for (const st of bf.compiledPlan.steps) stepByNode[st.nodeId] = { frameId: bf.id, step: st, childSet };',
          '      }',
          '      return { graph: g, bakedByNode, stepByNode };',
          '    });',
        ]
      : ['    const indexedGraphs = logicGraphs.map((g) => ({ graph: g }));']),
    ...(flags.usesKeyCombo
      ? [
          '    const matchKeyCombo = (payload: Record<string, unknown> | undefined, combo: unknown): boolean => {',
          '      if (!combo) return true;',
          '      const parts = String(combo).toLowerCase().split("+").map((s) => s.trim()).filter(Boolean);',
          '      const key = String(payload?.key ?? "").toLowerCase();',
          '      for (const p of parts) {',
          '        if (p === "ctrl" || p === "control") { if (key !== "control" && key !== "ctrl" && !payload?.ctrlKey) return false; }',
          '        else if (p === "meta" || p === "cmd") { if (key !== "meta" && key !== "cmd" && key !== "os" && !payload?.metaKey) return false; }',
          '        else if (p === "shift") { if (key !== "shift" && !payload?.shiftKey) return false; }',
          '        else if (p === "alt") { if (key !== "alt" && !payload?.altKey) return false; }',
          '        else if (p === "esc") { if (key !== "escape" && key !== "esc") return false; }',
          '        else if (p === "space") { if (key !== " " && key !== "space") return false; }',
          '        else if (key !== p) return false;',
          '      }',
          '      return true;',
          '    };',
        ]
      : []),
    ...(flags.usesRegex ? emitSafeRegexTestLines('ts', '    ') : []),
    '    const queue: Array<{ ig: (typeof indexedGraphs)[number]; nodeId: string; outPortId?: string; ctx: PipelineCtx; initPayload?: Record<string, unknown>; eventScheduled?: boolean }> = [];',
    ...(() => {
      const branches: string[] = [];
      if (usedTriggerKinds.has('page-load') && (usedNodeTypes.has('event.on-page-load') || usedNodeTypes.has('event.on-lifecycle'))) {
        branches.push('(triggerKind === "page-load" && (n.type === "event.on-page-load" || (n.type === "event.on-lifecycle" && (!n.data.trigger || n.data.trigger === "page-load")))) queue.push({ ig, nodeId: n.id, ctx: createCtx("page-load", ig.graph.instanceId) });');
      }
      if (usedTriggerKinds.has('resize') && usedNodeTypes.has('event.on-lifecycle')) {
        branches.push('(triggerKind === "resize" && n.type === "event.on-lifecycle" && n.data.trigger === "resize") queue.push({ ig, nodeId: n.id, ctx: createCtx("resize", ig.graph.instanceId), initPayload: extraPayload });');
      }
      if (usedNodeTypes.has('source.page') || usedNodeTypes.has('source.context')) {
        branches.push('(triggerKind === "page-load" && (n.type === "source.page" || n.type === "source.context") && (!n.data.pageId || n.data.pageId === logicActivePageId)) queue.push({ ig, nodeId: n.id, outPortId: "onLoad", ctx: createCtx("page-load", ig.graph.instanceId) });');
      }
      if (flags.usesExternalData) {
        branches.push('(triggerKind === "page-load" && n.type === "source.external") queue.push({ ig, nodeId: n.id, outPortId: "onReady", ctx: createCtx("page-load", ig.graph.instanceId) });');
      }
      if (usedNodeTypes.has('event.on-click') && usedTriggerKinds.has('click')) {
        branches.push('(triggerKind === "click" && n.type === "event.on-click" && n.data.targetNodeId === targetNodeId && (!n.data.mode || n.data.mode === "click")) queue.push({ ig, nodeId: n.id, ctx: createCtx("click", targetNodeId), initPayload: { targetLayerId: targetNodeId } });');
      }
      if (usedNodeTypes.has('event.on-click') && usedTriggerKinds.has('double-click')) {
        branches.push('(triggerKind === "double-click" && n.type === "event.on-click" && n.data.targetNodeId === targetNodeId && n.data.mode === "double-click") queue.push({ ig, nodeId: n.id, ctx: createCtx("double-click", targetNodeId), initPayload: { targetLayerId: targetNodeId } });');
      }
      if (usedNodeTypes.has('event.on-click') && usedTriggerKinds.has('click-outside')) {
        branches.push('(triggerKind === "click-outside" && n.type === "event.on-click" && n.data.targetNodeId === targetNodeId && n.data.mode === "click-outside") queue.push({ ig, nodeId: n.id, ctx: createCtx("click-outside", targetNodeId), initPayload: { targetLayerId: targetNodeId } });');
      }
      if (usedNodeTypes.has('event.on-hover') && usedTriggerKinds.has('hover-enter')) {
        branches.push('(triggerKind === "hover-enter" && n.type === "event.on-hover" && n.data.targetNodeId === targetNodeId && n.data.phase !== "leave") queue.push({ ig, nodeId: n.id, ctx: createCtx("hover-enter", targetNodeId), initPayload: { targetLayerId: targetNodeId, isHovered: true, hoverMode: (n.data.phase === "both" || (n.data.phase !== "enter" && n.data.phase !== "leave")) ? "both" : undefined } });');
      }
      if (usedNodeTypes.has('event.on-hover') && usedTriggerKinds.has('hover-leave')) {
        branches.push('(triggerKind === "hover-leave" && n.type === "event.on-hover" && n.data.targetNodeId === targetNodeId && n.data.phase !== "enter") queue.push({ ig, nodeId: n.id, ctx: createCtx("hover-leave", targetNodeId), initPayload: { targetLayerId: targetNodeId, isHovered: false, hoverMode: (n.data.phase === "both" || (n.data.phase !== "enter" && n.data.phase !== "leave")) ? "both" : undefined } });');
      }
      if (usedNodeTypes.has('event.on-input')) {
        branches.push('(triggerKind.startsWith("input-") && n.type === "event.on-input" && n.data.targetNodeId === targetNodeId && String(n.data.mode ?? n.data.trigger ?? "change") === triggerKind.slice(6)) queue.push({ ig, nodeId: n.id, ctx: createCtx(triggerKind, targetNodeId), initPayload: { targetLayerId: targetNodeId, ...(extraPayload ?? {}) } });');
      }
      if (usedNodeTypes.has('event.on-drag')) {
        branches.push('(triggerKind.startsWith("drag-") && n.type === "event.on-drag" && n.data.targetNodeId === targetNodeId && String(n.data.phase ?? "start") === triggerKind.slice(5)) queue.push({ ig, nodeId: n.id, ctx: createCtx(triggerKind, targetNodeId), initPayload: { targetLayerId: targetNodeId, ...(extraPayload ?? {}) } });');
      }
      if (usedNodeTypes.has('event.on-pointer-move') && usedTriggerKinds.has('pointer-move')) {
        branches.push('(triggerKind === "pointer-move" && n.type === "event.on-pointer-move" && (!onlyNodeKeys || onlyNodeKeys.indexOf(ig.graph.id + ":" + (ig.graph.instanceId ?? "") + ":" + n.id) >= 0)) { const pointerPayload: Record<string, unknown> = { ...(extraPayload ?? {}) }; const clientX = Number(pointerPayload.clientX ?? pointerPayload.x ?? 0), clientY = Number(pointerPayload.clientY ?? pointerPayload.y ?? 0); const trackedId = typeof n.data.targetNodeId === "string" ? n.data.targetNodeId.trim() : ""; const trackedEl = trackedId ? findFolioEl(trackedId, ig.graph.instanceId) : null; const pageRoot = typeof document !== "undefined" ? document.querySelector("[data-folio-page]") : null; Object.assign(pointerPayload, mapPointerToLocalCoordinates(trackedEl, clientX, clientY), mapPointerToPageCoordinates(pageRoot, clientX, clientY)); queue.push({ ig, nodeId: n.id, ctx: createCtx("pointer-move", ig.graph.instanceId), initPayload: pointerPayload }); }');
      }
      if (usedNodeTypes.has('event.on-scroll-view') && (usedTriggerKinds.has('enter-view') || usedTriggerKinds.has('leave-view'))) {
        branches.push('((triggerKind === "enter-view" || triggerKind === "leave-view") && n.type === "event.on-scroll-view" && n.data.targetNodeId === targetNodeId && String(n.data.mode ?? n.data.trigger ?? "enter-view") === triggerKind) queue.push({ ig, nodeId: n.id, ctx: createCtx(triggerKind, targetNodeId), initPayload: { targetLayerId: targetNodeId } });');
      }
      if (usedNodeTypes.has('event.on-scroll-view') && usedTriggerKinds.has('page-scroll')) {
        branches.push('(triggerKind === "page-scroll" && n.type === "event.on-scroll-view" && String(n.data.mode ?? n.data.trigger ?? "") === "page-scroll") queue.push({ ig, nodeId: n.id, ctx: createCtx("page-scroll", ig.graph.instanceId), initPayload: extraPayload });');
      }
      if (flags.usesKeyCombo) {
        branches.push('((triggerKind === "key-down" || triggerKind === "key-up") && n.type === "event.on-key-press" && String(n.data.direction ?? n.data.phase ?? "down") === (triggerKind === "key-up" ? "up" : "down") && matchKeyCombo(extraPayload, n.data.keyCombo)) queue.push({ ig, nodeId: n.id, ctx: createCtx(triggerKind, ig.graph.instanceId), initPayload: extraPayload });');
      }
      if (usedNodeTypes.has('source.element')) {
        const sourceElementExtraPayload = flags.usesExtraPayloadParam ? '...(extraPayload ?? {}),' : '';
        const sourceElementRoutes = Object.entries(SOURCE_ELEMENT_EVENT_PORT_TO_KIND)
          .filter(([, eventKind]) => usedTriggerKinds.has(eventKind))
          .map(([portId, eventKind]) =>
            `if (triggerKind === "${eventKind}") queue.push({ ig, nodeId: n.id, outPortId: "${portId}", ctx: createCtx("${eventKind}", targetNodeId), initPayload: { targetLayerId: targetNodeId, ${sourceElementExtraPayload} ${portId === 'onHoverBoth' ? 'isHovered: triggerKind === "hover-enter", hoverMode: "both"' : ''} } });`,
          );
        if (usedTriggerKinds.has('hover-leave')) {
          sourceElementRoutes.push(
            `if (triggerKind === "hover-leave" && ig.graph.connections.some((connection) => connection.sourceNodeId === n.id && connection.sourcePortId === "onHoverBoth")) queue.push({ ig, nodeId: n.id, outPortId: "onHoverBoth", ctx: createCtx("hover-leave", targetNodeId), initPayload: { targetLayerId: targetNodeId, ${sourceElementExtraPayload} isHovered: false, hoverMode: "both" } });`,
          );
        }
        if (sourceElementRoutes.length > 0) {
          branches.push(`(n.type === "source.element" && (n.data.targetNodeId === targetNodeId || (targetCompId && n.data.componentId === targetCompId))) {\n          ${sourceElementRoutes.join('\n          ')}\n        }`);
        }
      }
      if (usedNodeTypes.has('source.component')) {
        branches.push('(n.type === "source.component" && (typeof n.data.targetNodeId === "string" && n.data.targetNodeId ? n.data.targetNodeId === targetNodeId : (targetCompId && n.data.componentId === targetCompId))) {\n          if (triggerKind === "click") queue.push({ ig, nodeId: n.id, outPortId: "onClick", ctx: createCtx("click", targetNodeId) });\n          else if (triggerKind === "hover-enter") queue.push({ ig, nodeId: n.id, outPortId: "onHover", ctx: createCtx("hover-enter", targetNodeId) });\n        }');
      }
      if (branches.length === 0) return [];
      return [
        ...(usedNodeTypes.has('source.component') || usedNodeTypes.has('source.element')
          ? ['    const targetCompId = targetNodeId ? logicInstanceComponentById[targetNodeId] : undefined;']
          : []),
        '    for (const ig of indexedGraphs) {',
        '      for (const n of ig.graph.nodes) {',
        ...branches.map((b, idx) => `${idx === 0 ? '        if ' : '        else if '}${b}`),
        '      }',
        '    }',
      ];
    })(),
    '    let steps = 0;',
    ...(flags.usesNotifyStateChange
      ? [
          `    const notifyStateChange = (varId: string, val: ${varValType}) => {`,
          '      for (const ig of indexedGraphs) {',
          '        for (const cn of ig.graph.nodes) {',
          '          if (cn.type === "event.on-state-change" && cn.data.variableId === varId) {',
          '            queue.push({ ig, nodeId: cn.id, ctx: createCtx("state-change", ig.graph.instanceId), initPayload: { variableId: varId, value: val } });',
          '          }',
          '        }',
          '      }',
          '    };',
        ]
      : []),
    ...(flags.usesPersistVarValue
      ? [
          `    const persistVarValue = (varId: string, val: ${varValType}) => {`,
          '      const scope = logicVarPersist[varId];',
          '      if (!scope) return;',
          '      const serialized = JSON.stringify(val);',
          '      logicMemoryStorageRef.current[scope][`folio:var:${varId}`] = serialized;',
          '      try { if (typeof window !== "undefined") (scope === "session" ? window.sessionStorage : window.localStorage).setItem(`folio:var:${varId}`, serialized); } catch { /* memory fallback */ }',
          '    };',
        ]
      : []),
    ...(flags.usesRecomputeComputedVars
      ? [
          '    const recomputeComputedVars = () => {',
          '      for (const cid of logicComputedOrder) {',
          '        const ct = logicVarTypes[cid];',
          '        const expr = logicVarComputed[cid];',
          '        if (!ct || !expr) continue;',
          ...(hasScopedComputedNames
            ? [
                '        const sepIdx = cid.lastIndexOf("::");',
                '        const scopeMap = sepIdx > 0 ? logicVarScopedNameToId[cid.slice(0, sepIdx)] : undefined;',
                '        const ev = evalComputedExpr(expr, nextVars, logicVarNameToId, scopeMap);',
              ]
            : ['        const ev = evalComputedExpr(expr, nextVars, logicVarNameToId);']),
          '        if (!ev.ok) continue;',
          '        const prevC = nextVars[cid];',
          '        const nextC = coerceVar(ev.value, ct, logicInitialVars[cid] ?? prevC);',
          '        if (JSON.stringify(nextC) !== JSON.stringify(prevC)) {',
          '          nextVars[cid] = nextC;',
          ...(flags.usesPersistVarValue ? ['          persistVarValue(cid, nextC);'] : []),
          ...(flags.usesNotifyStateChange ? ['          notifyStateChange(cid, nextC);'] : []),
          '        }',
          '      }',
          '    };',
        ]
      : []),
    ...(flags.usesEvalData
      ? [
          '    const evalData = (ig: (typeof indexedGraphs)[number], nodeId: string, portId: string, seen: Set<string>, ctx: PipelineCtx): unknown => {',
          '      const stepOut = ctx.steps[nodeId];',
          '      if (stepOut) {',
          '        if (Object.prototype.hasOwnProperty.call(stepOut, portId)) return stepOut[portId];',
          '        if (portId === "result" && Object.prototype.hasOwnProperty.call(stepOut, "value")) return stepOut.value;',
          '        if (portId === "target" && Object.prototype.hasOwnProperty.call(stepOut, "targetLayerId")) return stepOut.targetLayerId;',
          '      }',
          '      const key = `${ig.graph.id}:${nodeId}:${portId}`;',
          '      if (seen.has(key)) return null;',
          '      const n = ig.graph.nodes.find((item) => item.id === nodeId);',
          '      if (!n) return null;',
          '      seen.add(key);',
          '      try {',
          ...(usedNodeTypes.has('state.toggle')
            ? [
                '        if (n.type === "state.toggle") {',
                '          const tvid = typeof n.data.variableId === "string" ? n.data.variableId.trim() : "";',
                ...(flags.usesPrivateToggleMemory
                  ? [
                      '          if (!tvid) {',
                      ...(flags.usesBakedFrames ? ['            const frameId = ig.bakedByNode[n.id];'] : []),
                      '            const instId = ig.graph.instanceId || ctx.origin?.instanceId || "";',
                      `            const mk = [instId, ${flags.usesBakedFrames ? 'frameId ?? ""' : '""'}, n.id, ctx.origin?.layerId ?? "default"].filter(Boolean).join(":");`,
                      '            return Object.prototype.hasOwnProperty.call(privateMemory, mk) ? privateMemory[mk] : Boolean(n.data.initialValue);',
                      '          }',
                    ]
                  : []),
                ...(flags.hasVariables
                  ? ['          return Boolean(nextVars[tvid]);']
                  : ['          return Boolean(tvid && n.data.initialValue);']),
                '        }',
              ]
            : []),
          ...(flags.hasVariables
            && (usedNodeTypes.has('state.get')
              || usedNodeTypes.has('state.set')
              || usedNodeTypes.has('state.increment')
              || usedNodeTypes.has('state.update')
              || usedNodeTypes.has('event.on-state-change'))
            ? [
                '        if (n.type === "state.get" || n.type === "state.set" || n.type === "state.increment" || n.type === "state.update" || n.type === "event.on-state-change") {',
                '          return nextVars[String(n.data.variableId ?? "")] ?? null;',
                '        }',
              ]
            : []),
          ...(usedNodeTypes.has('source.page')
            ? ['        if (n.type === "source.page") return logicPageRouteById[String(n.data.pageId ?? "")] ?? "";']
            : []),
          ...(usedNodeTypes.has('source.context')
            ? [
                '        if (n.type === "source.context") {',
                '          const ctxKind = String(n.data.contextKind ?? n.data.contextType ?? "page");',
                '          if (portId === "route") return logicPageRouteById[String(n.data.pageId ?? "")] ?? logicRouteRef.current;',
                '          if (portId === "themeId" || ctxKind === "theme") return String(n.data.themeId || logicThemeRef.current || "");',
                '          if (ctxKind === "viewport") return n.data.viewportMetric === "height" ? (typeof window !== "undefined" ? (window.innerHeight || 900) : 900) : (typeof window !== "undefined" ? (window.innerWidth || 1440) : 1440);',
                '          if (ctxKind === "user-auth") return n.data.authField === "email" ? "guest@folio.app" : false;',
                '          if (ctxKind === "url-params") {',
                '            const pk = String(n.data.paramKey ?? "");',
                '            if (!pk || typeof window === "undefined") return "";',
                '            try { return new URLSearchParams(window.location?.search ?? "").get(pk) ?? ""; } catch { return ""; }',
                '          }',
                ...(usesStorage && flags.usesMemoryStorageRef
                  ? [
                      '          if (ctxKind === "storage") {',
                      '            const sk = String(n.data.storageKey ?? "").trim();',
                      '            const sc: "local" | "session" = n.data.storageScope === "session" ? "session" : "local";',
                      '            let raw: string | null = null;',
                      '            if (sk) {',
                      '              try { if (typeof window !== "undefined") raw = (sc === "session" ? window.sessionStorage : window.localStorage).getItem(sk); } catch { raw = null; }',
                      '              if (raw === null && Object.prototype.hasOwnProperty.call(logicMemoryStorageRef.current[sc], sk)) raw = logicMemoryStorageRef.current[sc][sk];',
                      '            }',
                      '            return raw !== null ? raw : (n.data.value ?? "");',
                      '          }',
                    ]
                  : []),
                '          return logicPageRouteById[String(n.data.pageId ?? "")] ?? logicRouteRef.current;',
                '        }',
              ]
            : []),
          ...(flags.usesExternalData
            ? [
                '        if (n.type === "source.external") {',
                '          const extCached = logicExternalDataRef.current[n.id];',
                '          return extCached ? (portId === "count" ? extCached.count : extCached.data) : (portId === "count" ? 0 : []);',
                '        }',
              ]
            : []),
          ...(flags.usesHttp
            ? [
                '        if (n.type === "network.http") {',
                '          const httpCached = logicHttpResponsesRef.current[n.id];',
                '          return httpCached ? (portId === "status" ? httpCached.status : portId === "error" ? (httpCached.error ?? "") : httpCached.data) : (portId === "status" ? 0 : null);',
                '        }',
              ]
            : []),
          ...(usedNodeTypes.has('source.component')
            ? ['        if (n.type === "source.component") return String(n.data.componentId ?? "");']
            : []),
          ...(usedNodeTypes.has('source.element')
            ? [
                '        if (n.type === "source.element") {',
                '          const elId = String(n.data.targetNodeId ?? "");',
                '          if (portId === "target") return elId;',
                '          const prop = String(n.data.property ?? "text");',
                '          const ov = nextOverrides[elId]; const meta = logicNodeMeta[elId];',
                '          if (prop === "visible") return ov?.visible ?? meta?.visible ?? true;',
                '          if (prop === "fill") return ov?.fill ?? meta?.fill ?? "";',
                '          if (prop === "opacity") return ov?.opacity ?? meta?.opacity ?? 1;',
                '          if (prop === "componentId") return String(n.data.componentId ?? meta?.componentId ?? "");',
                '          return ov?.text ?? meta?.text ?? "";',
                '        }',
              ]
            : []),
          ...(usedNodeTypes.has('source.theme')
            ? ['        if (n.type === "source.theme") return String(n.data.themeId ?? "");']
            : []),
          ...(usedNodeTypes.has('logic.compare') || usedNodeTypes.has('logic.condition')
            ? [
                '        if (n.type === "logic.compare" || n.type === "logic.condition") {',
                '          const l = resolveIn(ig, n, "left", n.data.left, seen, ctx, "leftRef");',
                '          const r = resolveIn(ig, n, "right", n.data.right, seen, ctx, "rightRef");',
                '          const cmode = n.type === "logic.condition" ? String(n.data.mode ?? "compare") : "compare";',
                '          if (cmode === "and") return Boolean(l) && Boolean(r);',
                '          if (cmode === "or") return Boolean(l) || Boolean(r);',
                '          if (cmode === "not") return !Boolean(l);',
                '          if (cmode === "is-empty") return l === null || l === undefined || l === "" || (Array.isArray(l) && l.length === 0) || (typeof l === "object" && !Array.isArray(l) && Object.keys(l as Record<string, unknown>).length === 0);',
                ...(flags.usesRegex
                  ? ['          if (cmode === "regex") return safeRegexTest(String(n.data.pattern ?? ""), String(l ?? ""));']
                  : []),
                '          const op = String(n.data.operator ?? "==");',
                '          if (op === "==") return l === r;',
                '          if (op === "!=") return l !== r;',
                '          if (op === ">") return typeof l === "number" && typeof r === "number" && l > r;',
                '          if (op === ">=") return typeof l === "number" && typeof r === "number" && l >= r;',
                '          if (op === "<") return typeof l === "number" && typeof r === "number" && l < r;',
                '          if (op === "<=") return typeof l === "number" && typeof r === "number" && l <= r;',
                '          return false;',
                '        }',
              ]
            : []),
          ...(usedNodeTypes.has('logic.math')
            ? [
                '        if (n.type === "logic.math") {',
                '          const rawA = Number(resolveIn(ig, n, "a", n.data.a ?? 0, seen, ctx, "leftRef"));',
                '          const rawB = Number(resolveIn(ig, n, "b", n.data.b ?? 0, seen, ctx, "rightRef"));',
                '          const a = Number.isFinite(rawA) ? rawA : 0; const b = Number.isFinite(rawB) ? rawB : 0;',
                '          const mop = String(n.data.operation ?? "+");',
                '          if (mop === "-") return a - b;',
                '          if (mop === "*") return a * b;',
                '          if (mop === "/") return b === 0 ? 0 : a / b;',
                '          if (mop === "%") return b === 0 ? 0 : a % b;',
                '          if (mop === "clamp") return Math.max(Number(n.data.min ?? 0), Math.min(Number(n.data.max ?? 100), a));',
                '          if (mop === "map-range") { const i0 = Number(n.data.inMin ?? 0); const i1 = Number(n.data.inMax ?? 100); const o0 = Number(n.data.outMin ?? 0); const o1 = Number(n.data.outMax ?? 1); return i1 === i0 ? o0 : o0 + ((a - i0) / (i1 - i0)) * (o1 - o0); }',
                '          return a + b;',
                '        }',
              ]
            : []),
          ...(usedNodeTypes.has('logic.template') || usedNodeTypes.has('logic.text')
            ? [
                '        if (n.type === "logic.template" || n.type === "logic.text") {',
                ...(flags.usesTextFormatNumber
                  ? ['          const tmode = n.type === "logic.text" ? String(n.data.mode ?? "template") : "template";']
                  : []),
                '          const connected = resolveIn(ig, n, "value", undefined, seen, ctx, "pipelineRef");',
                ...(flags.usesTextFormatNumber
                  ? [
                      '          if (tmode === "format-number" || tmode === "format-currency") {',
                      '            const num = Number(connected ?? 0); const safeNum = Number.isFinite(num) ? num : 0;',
                      '            const loc = typeof n.data.locale === "string" && n.data.locale ? n.data.locale : "en-US";',
                      '            const dec = typeof n.data.decimals === "number" ? Math.max(0, Math.min(6, n.data.decimals)) : 2;',
                      '            try { return tmode === "format-currency" ? new Intl.NumberFormat(loc, { style: "currency", currency: String(n.data.currency ?? "USD"), maximumFractionDigits: dec }).format(safeNum) : new Intl.NumberFormat(loc, { maximumFractionDigits: dec }).format(safeNum); } catch { return safeNum.toFixed(dec); }',
                      '          }',
                    ]
                  : []),
                ...(flags.usesTemplateInterpolation
                  ? [
                      '          const fmtTpl = (val: unknown) => (typeof val === "object" && val !== null ? JSON.stringify(val) : String(val));',
                      '          return String(n.data.template ?? "").replace(/\\{\\{\\s*([a-zA-Z0-9_.:-]+)\\s*\\}\\}/g, (_, k: string) => {',
                      '            if (k === "value" && connected !== undefined && connected !== null) return fmtTpl(connected);',
                      ...(flags.hasVariables
                        ? [
                            '            if (Object.prototype.hasOwnProperty.call(nextVars, k)) return fmtTpl(nextVars[k]);',
                            ...(flags.usesVarNameToId
                              ? [
                                  '            const mapped = logicVarNameToId[k] ?? logicVarNameToId[k.toLowerCase()];',
                                  '            return mapped && Object.prototype.hasOwnProperty.call(nextVars, mapped) ? fmtTpl(nextVars[mapped]) : "";',
                                ]
                              : ['            return "";']),
                          ]
                        : ['            return "";']),
                      '          });',
                    ]
                  : ['          return connected == null ? "" : String(connected);']),
                '        }',
              ]
            : []),
          ...(usedNodeTypes.has('logic.list')
            ? [
                '        if (n.type === "logic.list") {',
                '          const listArr = parseListVal(resolveIn(ig, n, "list", [], seen, ctx, "pipelineRef"));',
                '          const lop = String(n.data.operation ?? "filter");',
                '          const lfield = typeof n.data.field === "string" ? n.data.field.trim() : "";',
                '          const lquery = String(resolveIn(ig, n, "query", n.data.matchValue ?? "", seen, ctx) ?? "").trim().toLowerCase();',
                '          let outList = [...listArr];',
                '          if (lop === "filter" && lquery) outList = listArr.filter((it) => String((lfield ? getNestedVal(it, lfield) : it) ?? "").toLowerCase().includes(lquery));',
                '          else if (lop === "sort") { const desc = n.data.sortOrder === "desc"; outList.sort((a, b) => { const cmp = String((lfield ? getNestedVal(a, lfield) : a) ?? "").localeCompare(String((lfield ? getNestedVal(b, lfield) : b) ?? ""), undefined, { numeric: true }); return desc ? -cmp : cmp; }); }',
                '          else if (lop === "map" && lfield) outList = listArr.map((it) => getNestedVal(it, lfield));',
                '          return portId === "count" ? outList.length : outList;',
                '        }',
              ]
            : []),
          ...(usedNodeTypes.has('network.json')
            ? [
                '        if (n.type === "network.json") {',
                '          const jraw = resolveIn(ig, n, "input", null, seen, ctx, "pipelineRef");',
                '          const jmode = String(n.data.mode ?? "get-field");',
                '          if (jmode === "stringify") { if (portId === "valid") return true; try { return JSON.stringify(jraw); } catch { return ""; } }',
                '          if (jmode === "parse") { if (typeof jraw === "string") { try { const jp = JSON.parse(jraw); return portId === "valid" ? true : jp; } catch { return portId === "valid" ? false : null; } } return portId === "valid" ? jraw !== null : jraw; }',
                ...(flags.usesGetNestedVal && flags.usesObjHelpers
                  ? [
                      '          const jbase = typeof jraw === "string" ? parseObjVal(jraw) : jraw;',
                      '          const jext = getNestedVal(jbase, String(n.data.path ?? ""));',
                      '          return portId === "valid" ? jext !== null : jext;',
                    ]
                  : ['          return portId === "valid" ? jraw !== null : jraw;']),
                '        }',
              ]
            : []),
          '        return null;',
          '      } finally { seen.delete(key); }',
          '    };',
        ]
      : []),
    ...(flags.usesResolveIn
      ? [
          `    const resolveIn = (${flags.usesEvalData ? 'ig' : '_ig'}: (typeof indexedGraphs)[number], ${flags.usesEvalData || flags.usesResolvePipelineRef ? 'n' : '_n'}: { id: string; data: Record<string, unknown> }, ${flags.usesEvalData ? 'portId' : '_portId'}: string, fallback: unknown, ${flags.usesEvalData ? 'seen' : '_seen'}: Set<string>, ${flags.usesEvalData || flags.usesResolvePipelineRef ? 'ctx' : '_ctx'}: PipelineCtx, ${flags.usesResolvePipelineRef ? 'refField' : '_refField'}?: string): unknown => {`,
          ...(flags.usesEvalData && flags.usesBakedFrames
            ? [
                '      const bs = ig.stepByNode[n.id];',
                '      const di = bs?.step.dataInputs[portId];',
                '      if (di) return evalData(ig, di.sourceNodeId, di.sourcePort, seen, ctx);',
              ]
            : []),
          ...(flags.usesEvalData
            ? [
                '      const conn = ig.graph.connections.find((c) => c.targetNodeId === n.id && c.targetPortId === portId);',
                '      if (conn) return evalData(ig, conn.sourceNodeId, conn.sourcePortId, seen, ctx);',
              ]
            : []),
          ...(flags.usesResolvePipelineRef
            ? ['      if (refField) { const rr = resolvePipelineRef(ctx, n.data[refField]); if (rr.found) return rr.value; }']
            : []),
          '      return fallback;',
          '    };',
        ]
      : []),
    ...(flags.usesHasDynIn
      ? [
          `    const hasDynIn = (ig: (typeof indexedGraphs)[number], n: { id: string; data: Record<string, unknown> }, portId: string, ${flags.usesResolvePipelineRef ? 'ctx' : '_ctx'}: PipelineCtx, ${flags.usesResolvePipelineRef ? 'refField' : '_refField'}?: string): boolean => {`,
          ...(flags.usesBakedFrames
            ? ['      if (ig.stepByNode[n.id]?.step.dataInputs[portId]) return true;']
            : []),
          '      if (ig.graph.connections.some((c) => c.targetNodeId === n.id && c.targetPortId === portId)) return true;',
          ...(flags.usesResolvePipelineRef
            ? ['      if (refField && resolvePipelineRef(ctx, n.data[refField]).found) return true;']
            : []),
          '      return false;',
          '    };',
        ]
      : []),
    '    const collectOut = (ig: (typeof indexedGraphs)[number], nodeId: string, portId: string, nextCtx: PipelineCtx) => {',
    '      const items: Array<{ ig: (typeof indexedGraphs)[number]; nodeId: string; ctx: PipelineCtx; outPortId?: string; initPayload?: Record<string, unknown> }> = [];',
    ...(flags.usesBakedFrames
      ? [
          '      const bs = ig.stepByNode[nodeId];',
          '      if (bs) {',
          '        for (const edge of bs.step.nextByPort[portId] ?? []) items.push({ ig, nodeId: edge.targetNodeId, ctx: nextCtx });',
          '        for (const c of ig.graph.connections) {',
          '          if (c.sourceNodeId === nodeId && c.sourcePortId === portId && !bs.childSet.has(c.targetNodeId)) items.push({ ig, nodeId: c.targetNodeId, ctx: nextCtx });',
          '        }',
          '        return items;',
          '      }',
        ]
      : []),
    '      for (const c of ig.graph.connections) {',
    '        if (c.sourceNodeId === nodeId && c.sourcePortId === portId) items.push({ ig, nodeId: c.targetNodeId, ctx: nextCtx });',
    '      }',
    '      return items;',
    '    };',
    ...(flags.usesTransformActions
      ? [
          '    const VALID_TR_FN = new Set(["translate","translatex","translatey","translatez","translate3d","rotate","rotatex","rotatey","rotatez","rotate3d","scale","scalex","scaley","scalez","scale3d","skew","skewx","skewy","matrix","matrix3d","perspective"]);',
          '    const validateTrExpr = (raw: string): { valid: boolean; value: string } => {',
          '      const trimmed = raw.trim();',
          '      if (!trimmed) return { valid: true, value: "" };',
          '      if (trimmed.toLowerCase() === "none") return { valid: true, value: "none" };',
          '      const cleaned = trimmed.replace(/[\\u0000-\\u001F\\u007F\\r\\n;{}<>\\\\]/g, "").trim();',
          '      if (!cleaned || /\\/\\*|\\*\\/|@import|\\b(?:expression|url|javascript|vbscript|data|behavior)\\s*[:(]/i.test(cleaned)) return { valid: false, value: "" };',
          '      let cur = 0; let count = 0;',
          '      while (cur < cleaned.length) {',
          '        while (cur < cleaned.length && /\\s/.test(cleaned[cur])) cur += 1;',
          '        if (cur >= cleaned.length) break;',
          '        const ns = cur; while (cur < cleaned.length && /[a-zA-Z0-9_-]/.test(cleaned[cur])) cur += 1;',
          '        const fn = cleaned.slice(ns, cur).toLowerCase(); if (!fn || !VALID_TR_FN.has(fn)) return { valid: false, value: "" };',
          '        while (cur < cleaned.length && /\\s/.test(cleaned[cur])) cur += 1;',
          '        if (cleaned[cur] !== "(") return { valid: false, value: "" };',
          '        cur += 1; const as = cur; let depth = 1;',
          '        while (cur < cleaned.length && depth > 0) { if (cleaned[cur] === "(") depth += 1; else if (cleaned[cur] === ")") depth -= 1; cur += 1; }',
          '        if (depth !== 0) return { valid: false, value: "" };',
          '        const body = cleaned.slice(as, cur - 1).trim();',
          '        if (!body || !/^[0-9a-zA-Z.%+\\-,/\\s()]+$/.test(body)) return { valid: false, value: "" };',
          '        count += 1;',
          '      }',
          '      return count > 0 ? { valid: true, value: cleaned } : { valid: false, value: "" };',
          '    };',
          '    const composePassTr = (prev: string | undefined, next: string): string => {',
          '      const nt = next.trim(); if (!nt || nt.toLowerCase() === "none") return nt;',
          '      const pt = (prev ?? "").trim(); if (!pt || pt.toLowerCase() === "none") return nt;',
          '      const parseTr = (s: string) => {',
          '        const st = { tx: 0, ty: 0, rot: 0, sx: 1, sy: 1, hasTx: false, hasTy: false, hasRot: false, hasSx: false, hasSy: false };',
          '        const re = /([a-zA-Z0-9_-]+)\\s*\\(([^()]*)\\)/g; let m: RegExpExecArray | null; let used = "";',
          '        const pPx = (t: string) => { if (/^[+-]?(?:0(?:\\.0+)?|\\.0+)$/.test(t)) return 0; const r = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+))px$/i.exec(t); return r ? Number(r[1]) : null; };',
          '        const pDeg = (t: string) => { if (/^[+-]?(?:0(?:\\.0+)?|\\.0+)$/.test(t)) return 0; const r = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+))deg$/i.exec(t); return r ? Number(r[1]) : null; };',
          '        const pNum = (t: string) => /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+))$/.test(t) ? Number(t) : null;',
          '        while ((m = re.exec(s)) !== null) {',
          '          if (s.slice(used.length, m.index).trim()) return null; used = s.slice(0, m.index + m[0].length);',
          '          const fn = m[1].toLowerCase(); const args = m[2].split(",").map((a) => a.trim()).filter(Boolean); if (!args.length) return null;',
          '          if (fn === "translate") { const x = pPx(args[0]); const y = args.length === 2 ? pPx(args[1]) : 0; if (x === null || y === null) return null; st.tx = x; st.ty = y; st.hasTx = true; if (args.length === 2) st.hasTy = true; }',
          '          else if (fn === "translatex") { const x = pPx(args[0]); if (x === null) return null; st.tx = x; st.hasTx = true; }',
          '          else if (fn === "translatey") { const y = pPx(args[0]); if (y === null) return null; st.ty = y; st.hasTy = true; }',
          '          else if (fn === "rotate" || fn === "rotatez") { const d = pDeg(args[0]); if (d === null) return null; st.rot = d; st.hasRot = true; }',
          '          else if (fn === "scale") { const sx = pNum(args[0]); const sy = args.length === 2 ? pNum(args[1]) : sx; if (sx === null || sy === null) return null; st.sx = sx; st.sy = sy; st.hasSx = true; st.hasSy = true; }',
          '          else if (fn === "scalex") { const sx = pNum(args[0]); if (sx === null) return null; st.sx = sx; st.hasSx = true; }',
          '          else if (fn === "scaley") { const sy = pNum(args[0]); if (sy === null) return null; st.sy = sy; st.hasSy = true; }',
          '          else return null;',
          '        }',
          '        return used && !s.slice(used.length).trim() ? st : null;',
          '      };',
          '      const a = parseTr(pt); const b = parseTr(nt);',
          '      if (a && b) {',
          '        const tx = b.hasTx ? b.tx : a.tx; const ty = b.hasTy ? b.ty : a.ty; const rot = b.hasRot ? b.rot : a.rot;',
          '        const sx = b.hasSx ? b.sx : a.sx; const sy = b.hasSy ? b.sy : a.sy;',
          '        const parts: string[] = [];',
          '        if (tx !== 0 && ty !== 0) parts.push(`translate(${tx}px, ${ty}px)`); else if (tx !== 0) parts.push(`translateX(${tx}px)`); else if (ty !== 0) parts.push(`translateY(${ty}px)`);',
          '        if (rot !== 0) parts.push(`rotate(${rot}deg)`);',
          '        if (Math.abs(sx - 1) >= 0.0005 || Math.abs(sy - 1) >= 0.0005) parts.push(Math.abs(sx - sy) < 0.0005 ? `scale(${sx})` : `scale(${sx}, ${sy})`);',
          '        return parts.length ? parts.join(" ") : "scale(1)";',
          '      }',
          '      return pt === nt ? nt : `${pt} ${nt}`;',
          '    };',
        ]
      : []),
    ...(flags.usesResumeTrigger || hasEventScheduling
      ? [
          '    if (triggerKind === "__resume__" && resumeStep) {',
          '      const resumeIg = indexedGraphs.find((item) => item.graph.id === resumeStep.graphId);',
          '      if (resumeIg) {',
          '        if (resumeStep.eventScheduled) queue.push({ ig: resumeIg, nodeId: resumeStep.nodeId, outPortId: resumeStep.outPortId, ctx: resumeStep.ctx, initPayload: resumeStep.initPayload, eventScheduled: true });',
          '        else for (const nextItem of collectOut(resumeIg, resumeStep.nodeId, resumeStep.outPortId, resumeStep.ctx)) queue.push(nextItem);',
          '      }',
          '    }',
        ]
      : []),
  ];
}
