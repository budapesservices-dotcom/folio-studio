import type { LogicRuntimeFeatureFlags } from '../codegen/reactLogicUsageAnalyzer';

export interface ReactLogicDrainQueueOptions {
  readonly varValType: string;
  readonly usesStorage: boolean;
  readonly usesLiveHttp: boolean;
  readonly needsDomTargetLookup: boolean;
  readonly needsFindFolioEl: boolean;
  readonly hasToastAction: boolean;
  readonly hasEventScheduling?: boolean;
  readonly flags: LogicRuntimeFeatureFlags;
}

export function emitReactLogicDrainQueueLines(
  options: ReactLogicDrainQueueOptions,
): string[] {
  const {
    varValType,
    usesStorage,
    usesLiveHttp,
    needsDomTargetLookup,
    needsFindFolioEl,
    hasToastAction,
    hasEventScheduling = false,
    flags,
  } = options;
  const { usedNodeTypes } = flags;

  const branches: Array<{ cond: string; body: string[] }> = [];

  if (
    usedNodeTypes.has('source.page')
    || usedNodeTypes.has('source.context')
    || usedNodeTypes.has('source.component')
    || usedNodeTypes.has('source.element')
  ) {
    branches.push({
      cond: 'n.type === "source.page" || n.type === "source.context" || n.type === "source.component" || n.type === "source.element"',
      body: [
        '        const sp: Record<string, unknown> = { ...(step.initPayload ?? {}), ...(ctx.origin ? { targetLayerId: ctx.origin.layerId, originName: ctx.origin.name } : {}) };',
        '        const defPort = n.type === "source.page" || n.type === "source.context" ? "onLoad" : "onClick";',
        '        enqueueOut(step.ig, n.id, step.outPortId ?? defPort, cloneCtx(ctx, n.id, sp));',
      ],
    });
  }

  if (flags.usesExternalData) {
    branches.push({
      cond: 'n.type === "source.external"',
      body: usesLiveHttp
        ? [
            '        if (n.data.executionMode === "live" && typeof fetch === "function") {',
            '          const extCfg = logicNetworkSettingsByGraphId[step.ig.graph.id] ?? {};',
            '          const extKind = n.data.sourceKind === "cms" ? "cms" : "api";',
            '          const rawTarget = extKind === "cms" ? (typeof n.data.endpoint === "string" && n.data.endpoint.trim() ? n.data.endpoint.trim() : `/collections/${String(n.data.collection ?? "").replace(/^\\/+/, "")}`) : String(n.data.endpoint ?? "").trim();',
            '          let extFullUrl = /^https?:\\/\\//i.test(rawTarget) ? rawTarget : (extCfg.baseUrl ? `${extCfg.baseUrl.replace(/\\/+$/, "")}/${rawTarget.replace(/^\\/+/, "")}` : rawTarget);',
            '          const extQuery = typeof n.data.query === "string" ? n.data.query.trim().replace(/^\\?/, "") : "";',
            '          if (extQuery && extFullUrl) extFullUrl += (extFullUrl.includes("?") ? "&" : "?") + extQuery;',
            '          const extGraphId = step.ig.graph.id;',
            '          const extNodeId = n.id;',
            '          void fetch("/api/logic/http-proxy", {',
            '            method: "POST",',
            '            headers: { "Content-Type": "application/json" },',
            '            body: JSON.stringify({ url: extFullUrl, method: "GET", headers: extCfg.globalHeaders, authSecretRef: n.data.useAuth ? extCfg.authSecretRef : undefined }),',
            '          }).then((resp) => resp.text().then((txt) => { try { return JSON.parse(txt) as { ok?: boolean; data?: unknown; status?: number; error?: string; diagnostic?: string }; } catch { return { ok: false, data: txt, status: resp.status, error: `Proxy returned non-JSON HTTP ${resp.status}`, diagnostic: `Live External Data requires a hosted /api/logic/http-proxy endpoint; received non-JSON HTTP ${resp.status}.` }; } })).then((resObj) => {',
            '            if (!logicMountedRef.current) return;',
            '            const ok = Boolean(resObj?.ok);',
            '            const rawData = resObj?.data;',
            '            const listData = ok ? (Array.isArray(rawData) ? rawData : (rawData && typeof rawData === "object" && Array.isArray((rawData as Record<string, unknown>).items) ? ((rawData as Record<string, unknown>).items as unknown[]) : (rawData && typeof rawData === "object" && Array.isArray((rawData as Record<string, unknown>).data) ? ((rawData as Record<string, unknown>).data as unknown[]) : (rawData !== null && rawData !== undefined && rawData !== "" ? [rawData] : [])))) : [];',
            '            const extState = { data: listData, count: listData.length, status: resObj?.status ?? 0, ok, simulated: false, mode: "live" as const, error: resObj?.error, ...(resObj?.diagnostic ? { diagnostic: resObj.diagnostic } : !ok ? { diagnostic: `Live External Data request returned HTTP ${resObj?.status ?? 0} via /api/logic/http-proxy.` } : {}) };',
            '            logicExternalDataRef.current[extNodeId] = extState;',
            '            if (ok) runLogicTrigger("__resume__", undefined, undefined, { graphId: extGraphId, nodeId: extNodeId, outPortId: "onReady", ctx: cloneCtx(ctx, extNodeId, extState) });',
            '          }).catch((err: unknown) => {',
            '            if (!logicMountedRef.current) return;',
            '            const errMsg = err instanceof Error ? err.message : "Network error";',
            '            logicExternalDataRef.current[extNodeId] = { data: [], count: 0, status: 0, ok: false, simulated: false, mode: "live", error: errMsg, diagnostic: `Live External Data request failed via /api/logic/http-proxy: ${errMsg}` };',
            '          });',
            '        } else {',
            '          const simExt = { data: [] as unknown[], count: 0, status: 0, ok: false, simulated: true, mode: "simulated" as const, diagnostic: "Simulated External Data source (executionMode is not \'live\'); no external server was contacted." };',
            '          logicExternalDataRef.current[n.id] = simExt;',
            '          enqueueOut(step.ig, n.id, step.outPortId ?? "onReady", cloneCtx(ctx, n.id, simExt));',
            '        }',
          ]
        : [
            '        const simExt = { data: [] as unknown[], count: 0, status: 0, ok: false, simulated: true, mode: "simulated" as const, diagnostic: "Simulated External Data source (executionMode is not \'live\'); no external server was contacted." };',
            '        logicExternalDataRef.current[n.id] = simExt;',
            '        enqueueOut(step.ig, n.id, step.outPortId ?? "onReady", cloneCtx(ctx, n.id, simExt));',
          ],
    });
  }

  if (Array.from(usedNodeTypes).some((t) => t.startsWith('event.'))) {
    branches.push({
      cond: 'n.type.startsWith("event.")',
      body: [
        '        const ep: Record<string, unknown> = { ...(step.initPayload ?? {}), ...(ctx.origin ? { targetLayerId: ctx.origin.layerId, originName: ctx.origin.name } : {}) };',
        '        enqueueOut(step.ig, n.id, "exec", cloneCtx(ctx, n.id, ep));',
      ],
    });
  }

  if (usedNodeTypes.has('state.toggle')) {
    const toggleBody: string[] = [
      '        const vid = typeof n.data.variableId === "string" ? n.data.variableId.trim() : "";',
    ];
    if (flags.usesPrivateToggleMemory) {
      toggleBody.push(
        '        if (!vid) {',
        ...(flags.usesBakedFrames ? ['          const frameId = step.ig.bakedByNode[n.id];'] : []),
        '          const instId = step.ig.graph.instanceId || ctx.origin?.instanceId || "";',
        `          const mk = [instId, ${flags.usesBakedFrames ? 'frameId ?? ""' : '""'}, n.id, ctx.origin?.layerId ?? "default"].filter(Boolean).join(":");`,
        '          const prevPriv = Object.prototype.hasOwnProperty.call(privateMemory, mk) ? privateMemory[mk] : Boolean(n.data.initialValue);',
        '          const nextPriv = !prevPriv;',
        '          privateMemory[mk] = nextPriv;',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { value: nextPriv, previous: prevPriv, memoryKey: mk }));',
        '        }',
      );
    }
    if (flags.hasVariables && flags.usesVarTypes) {
      const condPrefix = flags.usesPrivateToggleMemory ? '        else if ' : '        if ';
      toggleBody.push(
        `${condPrefix}(vid && logicVarTypes[vid] === "boolean") {`,
        '          const prevBool = Boolean(nextVars[vid]);',
        '          const nextBool = !prevBool;',
        '          nextVars[vid] = nextBool;',
        ...(flags.usesPersistVarValue ? ['          persistVarValue(vid, nextBool);'] : []),
        ...(flags.usesRecomputeComputedVars ? ['          recomputeComputedVars();'] : []),
        ...(flags.usesNotifyStateChange ? ['          notifyStateChange(vid, nextBool);'] : []),
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { value: nextBool, previous: prevBool, variableId: vid }));',
        '        }',
      );
    }
    branches.push({ cond: 'n.type === "state.toggle"', body: toggleBody });
  }

  if (usedNodeTypes.has('state.increment')) {
    branches.push({
      cond: 'n.type === "state.increment"',
      body: [
        '        const vid = String(n.data.variableId ?? "");',
        '        if (logicVarTypes[vid] === "number") {',
        '          const prevVal = nextVars[vid];',
        '          const inc = resolveIn(step.ig, n, "step", n.data.step ?? 1, seen, ctx);',
        '          let val = (typeof prevVal === "number" ? prevVal : 0) + (typeof inc === "number" && Number.isFinite(inc) ? inc : 1);',
        '          if (typeof n.data.min === "number") val = Math.max(n.data.min, val);',
        '          if (typeof n.data.max === "number") val = Math.min(n.data.max, val);',
        '          nextVars[vid] = val;',
        ...(flags.usesPersistVarValue ? ['          persistVarValue(vid, val);'] : []),
        ...(flags.usesRecomputeComputedVars ? ['          recomputeComputedVars();'] : []),
        ...(flags.usesNotifyStateChange ? ['          if (val !== prevVal) notifyStateChange(vid, val);'] : []),
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { variableId: vid, value: val, previous: prevVal }));',
        '        }',
      ],
    });
  }

  if (usedNodeTypes.has('state.set') || usedNodeTypes.has('state.update')) {
    const updateCases: string[] = [];
    if (flags.usesInitialVars) {
      updateCases.push(
        '          if (op === "reset") coercedVal = Object.prototype.hasOwnProperty.call(logicInitialVars, vid) ? logicInitialVars[vid] : prevVal;',
      );
    }
    updateCases.push(
      `${updateCases.length === 0 ? '          if ' : '          else if '}(op === "increment" && t === "number") {`,
      '            const rawStep = resolveIn(step.ig, n, "step", n.data.step ?? 1, seen, ctx);',
      '            const stepVal = Number(rawStep ?? 1);',
      '            let numVal = (typeof prevVal === "number" ? prevVal : 0) + (Number.isFinite(stepVal) ? stepVal : 1);',
      '            if (typeof n.data.min === "number") numVal = Math.max(n.data.min, numVal);',
      '            if (typeof n.data.max === "number") numVal = Math.min(n.data.max, numVal);',
      '            coercedVal = numVal;',
      '          }',
    );
    if (flags.usesListHelpers) {
      updateCases.push(
        '          else if (op === "push" && t === "list") coercedVal = [...parseListVal(prevVal), raw];',
        '          else if (op === "remove" && t === "list") {',
        '            const curL = parseListVal(prevVal);',
        '            const rMode = n.data.removeMode === "index" || n.data.removeMode === "value" ? n.data.removeMode : null;',
        '            if (rMode === "index" || (rMode === null && typeof raw === "number")) {',
        '              const rIdx = typeof raw === "number" ? raw : (typeof raw === "string" && /^\\d+$/.test(raw.trim()) ? Number(raw.trim()) : -1);',
        '              if (Number.isInteger(rIdx) && rIdx >= 0 && rIdx < curL.length) {',
        '                const nextL = [...curL];',
        '                nextL.splice(rIdx, 1);',
        '                coercedVal = nextL;',
        '              } else {',
        '                coercedVal = Array.isArray(prevVal) ? prevVal : curL;',
        '              }',
        '            } else {',
        '              coercedVal = curL.filter((it) => it !== raw);',
        '            }',
        '          }',
      );
    }
    if (flags.usesSetNestedVal && flags.usesObjHelpers) {
      updateCases.push(
        '          else if (op === "set-property" && t === "object") coercedVal = setNestedVal(parseObjVal(prevVal), String(n.data.propertyPath ?? ""), raw);',
      );
    }
    updateCases.push(
      '          else if (op === "cycle") {',
      '            const items = String(n.data.cycleValues ?? "").split(",").map((s) => s.trim()).filter(Boolean);',
      '            if (items.length > 0) { const ci = items.indexOf(String(prevVal)); coercedVal = coerceVar(items[(ci + 1) % items.length], t, prevVal); }',
      '          } else coercedVal = coerceVar(raw, t, prevVal);',
    );
    branches.push({
      cond: 'n.type === "state.set" || n.type === "state.update"',
      body: [
        '        const vid = String(n.data.variableId ?? "");',
        '        const t = logicVarTypes[vid];',
        '        if (t) {',
        '          const prevVal = nextVars[vid];',
        '          const op = n.type === "state.update" ? String(n.data.operation ?? "set") : "set";',
        '          const raw = resolveIn(step.ig, n, "value", n.data.value, seen, ctx, "pipelineRef");',
        `          let coercedVal: ${varValType} = prevVal;`,
        ...updateCases,
        '          nextVars[vid] = coercedVal;',
        ...(flags.usesPersistVarValue ? ['          persistVarValue(vid, coercedVal);'] : []),
        ...(flags.usesRecomputeComputedVars ? ['          recomputeComputedVars();'] : []),
        ...(flags.usesNotifyStateChange ? ['          if (coercedVal !== prevVal) notifyStateChange(vid, coercedVal);'] : []),
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { variableId: vid, operation: op, value: coercedVal, previous: prevVal }));',
        '        }',
      ],
    });
  }

  if (usedNodeTypes.has('logic.branch')) {
    branches.push({
      cond: 'n.type === "logic.branch"',
      body: [
        '        const bMode = String(n.data.mode ?? "if-else");',
        '        let bPort = "false"; let bCond = false;',
        '        if (bMode === "switch-case") {',
        '          const mv = String(resolveIn(step.ig, n, "value", "", seen, ctx, "pipelineRef") ?? "");',
        '          if (mv === String(n.data.caseA ?? "")) { bPort = "true"; bCond = true; }',
        '          else if (mv === String(n.data.caseB ?? "")) { bPort = "elseIf"; bCond = true; }',
        '        } else {',
        '          bCond = Boolean(resolveIn(step.ig, n, "condition", Boolean(n.data.condition), seen, ctx, "pipelineRef"));',
        '          if (bCond) bPort = "true";',
        '          else if (bMode === "else-if" && Boolean(n.data.elseIfCondition)) bPort = "elseIf";',
        '        }',
        '        enqueueOut(step.ig, n.id, bPort, cloneCtx(ctx, n.id, { matchedBranch: bPort, condition: bCond, mode: bMode }));',
      ],
    });
  }
  if (flags.usesSetLayerMulti || flags.usesSetLayerLegacy) {
    const multiBody: string[] = [
      '          const portHasVal = hasDynIn(step.ig, n, "value", ctx);',
      '          const portVal = portHasVal ? resolveIn(step.ig, n, "value", null, seen, ctx) : undefined;',
      '          const seenMulti = new Set<string>();',
      '          const prepared: Array<{ tid: string; propId: string; prop: string; val: unknown; transMs: number; timingFn: string; hoverKey?: string; hoverRestore?: boolean; restoreTransformOrigin?: string | null; transformOrigin?: string }> = [];',
      '          let aborted = false;',
      '          for (const grp of parsedSl.targets) {',
      '            if (aborted) break;',
      '            const mTid = resolveTargetSelector(grp.target, ctx);',
      '            if (!mTid || !logicNodeMeta[mTid]) continue;',
      '            for (const pr of grp.properties) {',
      '              const pk = String(pr.property ?? "text");',
      '              const mk = `${mTid}:${pk}`;',
      '              if (seenMulti.has(mk)) { aborted = true; break; }',
      '              seenMulti.add(mk);',
      '              let hasDyn = false; let dynVal: unknown = undefined;',
      ...(flags.usesResolvePipelineRef
        ? [
            '              if (typeof pr.pipelineRef === "string" && pr.pipelineRef.trim()) {',
            '                const rr = resolvePipelineRef(ctx, pr.pipelineRef);',
            '                if (rr.found) { hasDyn = true; dynVal = rr.value; }',
            '              } else if (portHasVal) { hasDyn = true; dynVal = portVal; }',
          ]
        : ['              if (portHasVal) { hasDyn = true; dynVal = portVal; }']),
      '              let nextVal: unknown = null;',
      ...(flags.usesSetLayerVisible
        ? [
            '              if (pk === "visible") {',
            '                const cur = nextOverrides[mTid]?.visible ?? logicInitialVisible[mTid] ?? true;',
            '                nextVal = hasDyn ? Boolean(dynVal) : pr.visibleMode === "show" ? true : pr.visibleMode === "hide" ? false : !cur;',
            '              } else if (pk === "text") {',
          ]
        : ['              if (pk === "text") {']),
      '                nextVal = String(hasDyn ? (dynVal ?? "") : (pr.text ?? ""));',
      '              } else if (pk === "fill") {',
      '                const fill = String(hasDyn ? (dynVal ?? "") : (pr.fill ?? "")).trim();',
      '                if (!/^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|transparent|currentcolor|inherit|var\\(--[a-z0-9-]+\\)|(?:rgba?|hsla?)\\([0-9.%,\\s/+-]+\\)|[a-z]{3,24})$/i.test(fill)) { aborted = true; break; }',
      '                nextVal = fill;',
      '              } else if (pk === "opacity") {',
      '                const opNum = Number(hasDyn ? dynVal : (pr.opacity ?? 1));',
      '                nextVal = Number.isFinite(opNum) ? Math.max(0, Math.min(1, opNum)) : 1;',
      ...(flags.usesTransformActions
        ? [
            '              } else if (pk === "transform") {',
            '                const rawTr = String(hasDyn ? (dynVal ?? "") : (pr.transform ?? "")).trim();',
            '                const check = validateTrExpr(rawTr);',
            '                if (!check.valid) { aborted = true; break; }',
            '                nextVal = check.value;',
          ]
        : []),
      '              } else if (pk === "image") {',
      '                const imgUrl = String(hasDyn ? (dynVal ?? "") : (pr.imageUrl ?? "")).replace(/[\\u0000-\\u001F\\u007F]/g, "").trim();',
      '                if (imgUrl && (imgUrl.startsWith("//") || (!/^(?:https?:\\/\\/|\\/(?!\\/)|\\.\\/|\\.\\.\\/)/i.test(imgUrl) && !/^data:image\\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\\s]+$/i.test(imgUrl)))) { aborted = true; break; }',
      '                nextVal = imgUrl;',
      '              } else if (pk === "disabled") {',
      '                nextVal = hasDyn ? Boolean(dynVal) : Boolean(pr.disabled);',
      '              }',
      ...(flags.usesSetLayerTimingFns ? ['              const gId = String(grp.id ?? "");'] : []),
      '              const pId = String(pr.id ?? "");',
      '              const rawTrMs = Number(pr.transitionMs ?? 0);',
      '              const tMs = Number.isFinite(rawTrMs) && rawTrMs > 0 ? Math.min(5000, Math.round(rawTrMs)) : 0;',
      ...(flags.usesSetLayerTimingFns
        ? ['              const tFn = logicLayerTimingFns[`${step.ig.graph.id}::${n.id}::${gId}::${pId}`] ?? logicLayerTimingFns[`${n.id}::${gId}::${pId}`] ?? "ease-out";']
        : ['              const tFn = "ease-out";']),
      ...(flags.usesSetLayerMulti
        ? [
            '              let hoverKey: string | undefined; let hoverRestore = false; let restoreTransformOrigin: string | null | undefined;',
            '              if (hoverBothPayload) {',
            '                hoverKey = [step.ig.graph.id, step.ig.graph.instanceId ?? "", ctx.origin?.instanceId ?? "", n.id, mTid, pk].join(":");',
            '                const hoverMeta = logicNodeMeta[mTid] as unknown as Record<string, unknown>;',
            '                const hoverOverride = nextOverrides[mTid] as unknown as Record<string, unknown> | undefined;',
            '                const hoverCurrent = hoverOverride && Object.prototype.hasOwnProperty.call(hoverOverride, pk) ? hoverOverride[pk] : (pk === "visible" ? (hoverMeta.visible ?? true) : pk === "opacity" ? (hoverMeta.opacity ?? 1) : pk === "fill" ? (hoverMeta.fill ?? "") : pk === "text" ? (hoverMeta.text ?? "") : pk === "image" ? (hoverMeta.imageUrl ?? "") : pk === "disabled" ? (hoverMeta.disabled ?? false) : "");',
            '                if (hoverBothPayload.isHovered) {',
            '                  if (!Object.prototype.hasOwnProperty.call(logicHoverRevertRef.current, hoverKey)) logicHoverRevertRef.current[hoverKey] = { value: hoverCurrent, ...(pk === "transform" ? { transformOrigin: normalizeLogicTransformOriginCss(hoverOverride?.transformOrigin ?? hoverMeta.transformOrigin) ?? null } : {}) };',
            '                } else {',
            '                  const snapshot = logicHoverRevertRef.current[hoverKey];',
            '                  if (!snapshot) continue;',
            '                  nextVal = snapshot.value; hoverRestore = true; restoreTransformOrigin = snapshot.transformOrigin;',
            '                }',
            '              }',
          ]
        : []),
      '              prepared.push({ tid: mTid, propId: pId, prop: pk, val: nextVal, transMs: tMs, timingFn: tFn, ...(pk === "transform" ? { transformOrigin: normalizeLogicTransformOriginCss(pr.transformOrigin) } : {}), ...(hoverKey ? { hoverKey, hoverRestore, restoreTransformOrigin } : {}) });',
      '            }',
      '          }',
      '          if (aborted) {',
      '            enqueueOut(step.ig, n.id, "next", ctx);',
      '          } else {',
      '            const touched = new Set<string>();',
      '            let lastOut: Record<string, unknown> = {};',
      '            for (const op of prepared) {',
      '              touched.add(op.tid);',
      '              const prevOv = nextOverrides[op.tid] ?? {};',
      '              const nextPropTr: Record<string, string> = { ...(prevOv.propTransitions ?? {}) };',
      '              const cssTrProps = op.prop === "transform" ? ["transform"] : op.prop === "opacity" || op.prop === "disabled" || op.prop === "visible" ? ["opacity"] : op.prop === "fill" ? (logicNodeMeta[op.tid]?.type === "text" ? ["color"] : logicNodeMeta[op.tid]?.type === "path" ? ["fill"] : ["background-color", "background"]) : [];',
      '              for (const cp of cssTrProps) {',
      '                if (op.transMs > 0) nextPropTr[cp] = `${cp} ${op.transMs}ms ${op.timingFn}`;',
      '                else delete nextPropTr[cp];',
      '              }',
      '              const trValues = Object.values(nextPropTr);',
      '              const baseOv: typeof prevOv = {',
      '                ...prevOv,',
      '                ...(op.transMs > 0 ? { transitionMs: op.transMs } : {}),',
      '                propTransitions: trValues.length > 0 ? nextPropTr : undefined,',
      '                transitionCss: trValues.length > 0 ? trValues.join(", ") : undefined,',
      '                ...((op.prop === "transform" || op.prop === "opacity" || op.prop === "fill") ? { clearAnimation: true } : {}),',
      '              };',
      '              let committedVal = op.val;',
      '              if (op.prop === "visible") nextOverrides[op.tid] = { ...baseOv, visible: Boolean(op.val) };',
      '              else if (op.prop === "text") nextOverrides[op.tid] = { ...baseOv, text: String(op.val ?? "") };',
      '              else if (op.prop === "fill") nextOverrides[op.tid] = { ...baseOv, fill: String(op.val ?? "") };',
      '              else if (op.prop === "opacity") nextOverrides[op.tid] = { ...baseOv, opacity: Number(op.val) };',
      ...(flags.usesTransformActions
        ? [
            '              else if (op.prop === "transform") {',
            '                const finalTr = transformedInPass.has(op.tid) ? composePassTr(prevOv.transform, String(op.val ?? "")) : String(op.val ?? "");',
            '                transformedInPass.add(op.tid);',
            '                committedVal = finalTr;',
            '                nextOverrides[op.tid] = { ...baseOv, transform: finalTr, ...(op.transformOrigin ? { transformOrigin: op.transformOrigin } : {}) };',
            '                if (!finalTr.trim() || finalTr.trim().toLowerCase() === "none") { const withoutOrigin = { ...(nextOverrides[op.tid] ?? {}) }; delete withoutOrigin.transformOrigin; nextOverrides[op.tid] = withoutOrigin; }',
            '              }',
          ]
        : []),
      '              else if (op.prop === "image") nextOverrides[op.tid] = { ...baseOv, imageUrl: String(op.val ?? "") };',
      '              else if (op.prop === "disabled") nextOverrides[op.tid] = { ...baseOv, disabled: Boolean(op.val) };',
      '              if (op.hoverRestore && op.hoverKey) {',
      '                if (op.prop === "transform") { const restored = { ...(nextOverrides[op.tid] ?? {}) }; if (op.restoreTransformOrigin) restored.transformOrigin = op.restoreTransformOrigin; else delete restored.transformOrigin; nextOverrides[op.tid] = restored; }',
      '                delete logicHoverRevertRef.current[op.hoverKey];',
      '              }',
      '              lastOut = { targetNodeId: op.tid, property: op.prop, value: committedVal };',
      '            }',
      '            enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { targetsCount: touched.size, propertiesCount: prepared.length, ...lastOut }));',
      '          }',
    ];

    const legacyBody: string[] = [
      '        const tid = resolveTargetId(n, ctx);',
      '        const prop = String(n.data.property ?? "text");',
      ...(flags.usesSetLayerLegacy
        ? [
            '        const hoverKey = [step.ig.graph.id, step.ig.graph.instanceId ?? "", ctx.origin?.instanceId ?? "", n.id, tid, prop].join(":");',
            '        const hoverMeta = logicNodeMeta[tid] as unknown as Record<string, unknown> | undefined;',
            '        const hoverOverride = nextOverrides[tid] as unknown as Record<string, unknown> | undefined;',
            '        const hoverCurrent = hoverOverride && Object.prototype.hasOwnProperty.call(hoverOverride, prop) ? hoverOverride[prop] : (prop === "visible" ? (hoverMeta?.visible ?? true) : prop === "opacity" ? (hoverMeta?.opacity ?? 1) : prop === "fill" ? (hoverMeta?.fill ?? "") : prop === "text" ? (hoverMeta?.text ?? "") : prop === "image" ? (hoverMeta?.imageUrl ?? "") : prop === "disabled" ? (hoverMeta?.disabled ?? false) : "");',
            '        const hoverSnapshot = hoverBothPayload ? logicHoverRevertRef.current[hoverKey] : undefined;',
            '        const hoverRestore = Boolean(hoverBothPayload && !hoverBothPayload.isHovered && hoverSnapshot);',
            '        const shouldApplyHoverAction = !hoverBothPayload || hoverBothPayload.isHovered || Boolean(hoverSnapshot);',
            '        if (hoverBothPayload?.isHovered && !hoverSnapshot) logicHoverRevertRef.current[hoverKey] = { value: hoverCurrent, ...(prop === "transform" ? { transformOrigin: normalizeLogicTransformOriginCss(hoverOverride?.transformOrigin ?? hoverMeta?.transformOrigin) ?? null } : {}) };',
          ]
        : []),
      '        const hasVal = hasDynIn(step.ig, n, "value", ctx, "pipelineRef");',
      '        const val = hasVal ? resolveIn(step.ig, n, "value", null, seen, ctx, "pipelineRef") : undefined;',
      '        const rawTransMs = Number(n.data.transitionMs ?? 0);',
      '        const transMs = Number.isFinite(rawTransMs) && rawTransMs > 0 ? Math.min(5000, Math.round(rawTransMs)) : 0;',
      ...(flags.usesSetLayerTimingFns
        ? ['        const timingFn = logicLayerTimingFns[`${step.ig.graph.id}::${n.id}`] ?? logicLayerTimingFns[n.id] ?? "ease-out";']
        : ['        const timingFn = "ease-out";']),
      '        let applied: unknown = null;',
      ...(flags.usesSetLayerLegacy
        ? ['        if (tid && shouldApplyHoverAction) {']
        : ['        if (tid) {']),
      '          const prevOv = nextOverrides[tid] ?? {};',
      '          const nextPropTr: Record<string, string> = { ...(prevOv.propTransitions ?? {}) };',
      '          const cssTrProps = prop === "transform" ? ["transform"] : prop === "opacity" || prop === "disabled" || prop === "visible" ? ["opacity"] : prop === "fill" ? (logicNodeMeta[tid]?.type === "text" ? ["color"] : logicNodeMeta[tid]?.type === "path" ? ["fill"] : ["background-color", "background"]) : [];',
      '          for (const cp of cssTrProps) {',
      '            if (transMs > 0) nextPropTr[cp] = `${cp} ${transMs}ms ${timingFn}`;',
      '            else delete nextPropTr[cp];',
      '          }',
      '          const trValues = Object.values(nextPropTr);',
      '          const baseOv: typeof prevOv = {',
      '            ...prevOv,',
      '            ...(transMs > 0 ? { transitionMs: transMs } : { transitionMs: undefined }),',
      '            propTransitions: trValues.length > 0 ? nextPropTr : undefined,',
      '            transitionCss: trValues.length > 0 ? trValues.join(", ") : undefined,',
      '            ...((prop === "transform" || prop === "opacity" || prop === "fill") ? { clearAnimation: true } : {}),',
      '          };',
      ...(flags.usesSetLayerVisible
        ? [
            '          if (prop === "visible") {',
            '            const cur = nextOverrides[tid]?.visible ?? logicInitialVisible[tid] ?? true;',
            '            const nextVis = hasVal ? Boolean(val) : n.data.visibleMode === "show" ? true : n.data.visibleMode === "hide" ? false : !cur;',
            '            nextOverrides[tid] = { ...baseOv, visible: nextVis }; applied = nextVis;',
            '          } else if (prop === "text") {',
          ]
        : ['          if (prop === "text") {']),
      '            applied = String(hasVal ? (val ?? "") : (n.data.text ?? ""));',
      '            nextOverrides[tid] = { ...baseOv, text: applied as string };',
      '          } else if (prop === "fill") {',
      '            const fill = String(hasVal ? (val ?? "") : (n.data.fill ?? "")).trim();',
      '            if (/^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|transparent|currentcolor|inherit|var\\(--[a-z0-9-]+\\)|(?:rgba?|hsla?)\\([0-9.%,\\s/+-]+\\)|[a-z]{3,24})$/i.test(fill)) {',
      '              nextOverrides[tid] = { ...baseOv, fill }; applied = fill;',
      '            }',
      '          } else if (prop === "opacity") {',
      '            const opNum = Number(hasVal ? val : (n.data.opacity ?? 1));',
      '            const clamped = Number.isFinite(opNum) ? Math.max(0, Math.min(1, opNum)) : 1;',
      '            nextOverrides[tid] = { ...baseOv, opacity: clamped }; applied = clamped;',
      ...(flags.usesTransformActions
        ? [
            '          } else if (prop === "transform") {',
            '            const rawTr = String(hasVal ? (val ?? "") : (n.data.transform ?? "")).trim();',
            '            const check = validateTrExpr(rawTr);',
            '            if (check.valid) {',
            '              const finalTr = transformedInPass.has(tid) ? composePassTr(prevOv.transform, check.value) : check.value;',
            '              transformedInPass.add(tid);',
            '              const transformOrigin = normalizeLogicTransformOriginCss(n.data.transformOrigin);',
            '              nextOverrides[tid] = { ...baseOv, transform: finalTr, ...(transformOrigin ? { transformOrigin } : {}) }; applied = finalTr;',
            '              if (!finalTr.trim() || finalTr.trim().toLowerCase() === "none") delete nextOverrides[tid].transformOrigin;',
            '            }',
          ]
        : []),
      '          } else if (prop === "image") {',
      '            const imgUrl = String(hasVal ? (val ?? "") : (n.data.imageUrl ?? "")).replace(/[\\u0000-\\u001F\\u007F]/g, "").trim();',
      '            if (!imgUrl || (!imgUrl.startsWith("//") && (/^(?:https?:\\/\\/|\\/(?!\\/)|\\.\\/|\\.\\.\\/)/i.test(imgUrl) || /^data:image\\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\\s]+$/i.test(imgUrl)))) {',
      '              nextOverrides[tid] = { ...baseOv, imageUrl: imgUrl }; applied = imgUrl;',
      '            }',
      '          } else if (prop === "disabled") {',
      '            const dis = hasVal ? Boolean(val) : Boolean(n.data.disabled);',
      '            nextOverrides[tid] = { ...baseOv, disabled: dis }; applied = dis;',
      '          }',
      ...(flags.usesSetLayerLegacy
        ? [
            '          if (hoverRestore && hoverSnapshot) {',
            '            const restored = { ...(nextOverrides[tid] ?? {}) };',
            '            if (prop === "visible") restored.visible = Boolean(hoverSnapshot.value);',
            '            else if (prop === "text") restored.text = String(hoverSnapshot.value ?? "");',
            '            else if (prop === "fill") restored.fill = String(hoverSnapshot.value ?? "");',
            '            else if (prop === "opacity") restored.opacity = Number(hoverSnapshot.value);',
            '            else if (prop === "transform") { restored.transform = String(hoverSnapshot.value ?? ""); if (hoverSnapshot.transformOrigin) restored.transformOrigin = hoverSnapshot.transformOrigin; else delete restored.transformOrigin; }',
            '            else if (prop === "image") restored.imageUrl = String(hoverSnapshot.value ?? "");',
            '            else if (prop === "disabled") restored.disabled = Boolean(hoverSnapshot.value);',
            '            nextOverrides[tid] = restored;',
            '            applied = hoverSnapshot.value;',
            '            delete logicHoverRevertRef.current[hoverKey];',
            '          }',
          ]
        : []),
      '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { targetNodeId: tid, property: prop, value: applied }));',
      '        } else {',
      '          enqueueOut(step.ig, n.id, "next", ctx);',
      '        }',
    ];

    const setLayerBody: string[] = [];
    if (flags.usesSetLayerMulti) {
      setLayerBody.push(
        '        const parsedSl = parseSetLayerMulti(n.data.actionsJson);',
        '        if (parsedSl.mode === "invalid") {',
        '          enqueueOut(step.ig, n.id, "next", ctx);',
        '        } else if (parsedSl.mode === "multi") {',
        ...multiBody,
      );
      if (flags.usesSetLayerLegacy) {
        setLayerBody.push('        } else {', ...legacyBody, '        }');
      } else {
        setLayerBody.push('        }');
      }
    } else {
      setLayerBody.push(...legacyBody);
    }

    branches.push({ cond: 'n.type === "action.set-layer"', body: setLayerBody });
  }

  if (usedNodeTypes.has('action.set-visible')) {
    branches.push({
      cond: 'n.type === "action.set-visible"',
      body: [
        '        const tid = resolveTargetId(n, ctx);',
        '        if (tid) {',
        '          const cur = nextOverrides[tid]?.visible ?? logicInitialVisible[tid] ?? true;',
        '          const hasIn = hasDynIn(step.ig, n, "visible", ctx, "pipelineRef");',
        '          const nextVis = hasIn ? Boolean(resolveIn(step.ig, n, "visible", true, seen, ctx, "pipelineRef")) : n.data.mode === "show" ? true : n.data.mode === "hide" ? false : !cur;',
        '          nextOverrides[tid] = { ...(nextOverrides[tid] ?? {}), visible: nextVis };',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { targetNodeId: tid, visible: nextVis }));',
        '        }',
      ],
    });
  }

  if (usedNodeTypes.has('action.set-text')) {
    branches.push({
      cond: 'n.type === "action.set-text"',
      body: [
        '        const tid = resolveTargetId(n, ctx);',
        '        if (tid) {',
        '          const txt = String(resolveIn(step.ig, n, "text", n.data.text ?? "", seen, ctx, "pipelineRef") ?? "");',
        '          nextOverrides[tid] = { ...(nextOverrides[tid] ?? {}), text: txt };',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { targetNodeId: tid, text: txt }));',
        '        }',
      ],
    });
  }

  if (usedNodeTypes.has('action.set-fill')) {
    branches.push({
      cond: 'n.type === "action.set-fill"',
      body: [
        '        const tid = resolveTargetId(n, ctx);',
        '        const fill = String(resolveIn(step.ig, n, "fill", n.data.fill ?? "", seen, ctx, "pipelineRef") ?? "").trim();',
        '        if (tid && /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|transparent|currentcolor|inherit|var\\(--[a-z0-9-]+\\)|(?:rgba?|hsla?)\\([0-9.%,\\s/+-]+\\)|[a-z]{3,24})$/i.test(fill)) {',
        '          nextOverrides[tid] = { ...(nextOverrides[tid] ?? {}), fill };',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { targetNodeId: tid, fill }));',
        '        }',
      ],
    });
  }

  if (flags.usesActionSetVariant) {
    branches.push({
      cond: 'n.type === "action.set-variant"',
      body: [
        '        let tid = resolveTargetId(n, ctx);',
        '        if (!logicInstanceComponentById[tid] && n.data.targetMode === "pipeline" && ctx.origin?.instanceId) {',
        '          tid = ctx.origin.instanceId;',
        '        }',
        '        const axisId = String(n.data.axisId ?? "");',
        '        const optId = String(resolveIn(step.ig, n, "optionId", n.data.optionId ?? "", seen, ctx, "pipelineRef") ?? "");',
        '        const compId = logicInstanceComponentById[tid];',
        '        const label = compId ? logicVariantLabels[compId]?.[axisId]?.[optId] : undefined;',
        '        if (label) {',
        '          nextOverrides[tid] = {',
        '            ...(nextOverrides[tid] ?? {}),',
        '            variants: { ...(nextOverrides[tid]?.variants ?? {}), [axisId]: label },',
        '          };',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { targetNodeId: tid, axisId, optionId: optId }));',
        '        }',
      ],
    });
  }

  if (usedNodeTypes.has('action.overlay-toast')) {
    const overlayBody: string[] = [
      '        const otMode = String(n.data.mode ?? "show-toast");',
    ];
    if (flags.usesOverlayShowToast) {
      overlayBody.push(
        '        if (otMode === "show-toast") {',
        '          const msg = String(resolveIn(step.ig, n, "message", n.data.message ?? "", seen, ctx, "pipelineRef") ?? "");',
        '          const tone = String(n.data.tone ?? "info");',
        ...(hasToastAction
          ? ['          emittedToasts.push({ id: `${ctx.executionId}-${steps}`, message: msg, tone });']
          : []),
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { mode: otMode, tone, message: msg }));',
        '        }',
      );
    }
    if (flags.usesOverlayModalDrawer) {
      const condPrefix = flags.usesOverlayShowToast ? '        else {' : '        if (otMode !== "show-toast") {';
      overlayBody.push(
        condPrefix,
        '          const tid = resolveTargetId(n, ctx);',
        '          const open = otMode === "open-modal" || otMode === "open-drawer";',
        '          if (tid) nextOverrides[tid] = { ...(nextOverrides[tid] ?? {}), visible: open };',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { mode: otMode, targetNodeId: tid, visible: open }));',
        '        }',
      );
    }
    branches.push({ cond: 'n.type === "action.overlay-toast"', body: overlayBody });
  }

  if (flags.usesActionSetTheme) {
    branches.push({
      cond: 'n.type === "action.set-theme" || (n.type === "action.system-form" && n.data.action === "set-theme")',
      body: [
        '        const themeId = String(resolveIn(step.ig, n, n.type === "action.set-theme" ? "themeId" : "value", n.data.themeId ?? "", seen, ctx, "pipelineRef") ?? "");',
        '        if (Object.prototype.hasOwnProperty.call(logicThemeSlugById, themeId)) {',
        '          logicThemeRef.current = themeId;',
        '          if (typeof document !== "undefined") {',
        '            const slug = logicThemeSlugById[themeId];',
        '            if (slug) document.documentElement.setAttribute("data-theme", slug);',
        '            else document.documentElement.removeAttribute("data-theme");',
        '          }',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { themeId }));',
        '        }',
      ],
    });
  }
  if (flags.usesNonThemeSystemForm) {
    const nonStorageBody: string[] = [];
    if (needsDomTargetLookup) {
      nonStorageBody.push(
        '          const sysTarget = resolveTargetId(n, ctx);',
        '          const sysEl = sysTarget ? (findFolioEl(sysTarget) as (HTMLElement & { reset?: () => void }) | null) : null;',
        '          if ((sysAct === "focus" || sysAct === "focus-input") && sysEl && typeof sysEl.focus === "function") sysEl.focus();',
        '          else if ((sysAct === "blur" || sysAct === "blur-input") && sysEl && typeof sysEl.blur === "function") sysEl.blur();',
        '          else if (sysAct === "reset-form" && sysEl && typeof sysEl.reset === "function") sysEl.reset();',
      );
    }
    if (flags.usesSystemFormClipboard) {
      nonStorageBody.push(
        '          if ((sysAct === "clipboard" || sysAct === "copy-clipboard") && typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {',
        '            const clipTxt = String(resolveIn(step.ig, n, "value", n.data.value ?? "", seen, ctx, "pipelineRef") ?? "");',
        '            try { void navigator.clipboard.writeText(clipTxt); } catch { /* ignore */ }',
        '          }',
      );
    }
    nonStorageBody.push(
      '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { action: sysAct }));',
    );

    const sysFormBody: string[] = [
      '        const sysAct = String(n.data.action ?? "set-theme");',
    ];
    if (usesStorage && flags.usesSystemFormStorage) {
      const writeValExpr = flags.usesResolveIn
        ? 'resolveIn(step.ig, n, "value", n.data.value ?? "", seen, ctx, "pipelineRef")'
        : '(n.data.value ?? "")';
      sysFormBody.push(
        '        if (sysAct === "storage" || sysAct.startsWith("storage.") || sysAct.startsWith("storage-")) {',
        '          const sKey = String(n.data.storageKey ?? "").trim();',
        '          const sScope: "local" | "session" = n.data.storageScope === "session" ? "session" : "local";',
        '          const memBucket = logicMemoryStorageRef.current[sScope];',
        '          let nativeStore: Storage | null = null;',
        '          try { if (typeof window !== "undefined") nativeStore = sScope === "session" ? window.sessionStorage : window.localStorage; } catch { nativeStore = null; }',
        '          if (sysAct === "storage" || sysAct === "storage.set" || sysAct === "storage-set" || sysAct === "storage.write") {',
        `            const writeVal = ${writeValExpr};`,
        '            const serialized = typeof writeVal === "string" ? writeVal : JSON.stringify(writeVal ?? "");',
        '            if (sKey) {',
        '              memBucket[sKey] = serialized;',
        '              try { nativeStore?.setItem(sKey, serialized); } catch { /* memory fallback */ }',
        '            }',
        '            enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { action: sysAct, storageKey: sKey, storageScope: sScope, value: writeVal }));',
        '          } else if (sysAct === "storage.get" || sysAct === "storage-get" || sysAct === "storage.read") {',
        '            let raw: string | null = null;',
        '            if (sKey) {',
        '              try { raw = nativeStore?.getItem(sKey) ?? null; } catch { raw = null; }',
        '              if (raw === null && Object.prototype.hasOwnProperty.call(memBucket, sKey)) raw = memBucket[sKey];',
        '            }',
        '            const readVal = raw !== null ? raw : (n.data.value ?? "");',
        '            enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { action: sysAct, storageKey: sKey, storageScope: sScope, value: readVal, found: raw !== null }));',
        '          } else if (sysAct === "storage.remove" || sysAct === "storage-remove" || sysAct === "storage.delete") {',
        '            if (sKey) { delete memBucket[sKey]; try { nativeStore?.removeItem(sKey); } catch { /* memory fallback */ } }',
        '            enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { action: sysAct, storageKey: sKey, storageScope: sScope, removed: true }));',
        '          } else {',
        '            logicMemoryStorageRef.current[sScope] = {};',
        '            try { nativeStore?.clear(); } catch { /* memory fallback */ }',
        '            enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { action: sysAct, storageScope: sScope, cleared: true }));',
        '          }',
        '        } else {',
        ...nonStorageBody,
        '        }',
      );
    } else {
      sysFormBody.push(
        ...nonStorageBody.map((line) => (line.startsWith('          ') ? line.slice(2) : line)),
      );
    }
    branches.push({ cond: 'n.type === "action.system-form"', body: sysFormBody });
  }

  if (flags.usesActionNavigate) {
    const navBody: string[] = ['        const navMode = String(n.data.mode ?? "internal");'];
    const scrollToBlock = [
      '          const stId = resolveTargetId(n, ctx);',
      ...(needsFindFolioEl
        ? [
            '          const stEl = stId ? (findFolioEl(stId) as (Element & { scrollIntoView?: (arg?: ScrollIntoViewOptions) => void }) | null) : null;',
            '          if (stEl && typeof stEl.scrollIntoView === "function") stEl.scrollIntoView({ behavior: "smooth" });',
          ]
        : []),
      '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { mode: navMode, ...(stId ? { targetNodeId: stId } : {}) }));',
    ];
    const routeBlock = [
      '          const nextRoute = String(resolveIn(step.ig, n, "route", n.data.route ?? "", seen, ctx, "pipelineRef") ?? "").trim();',
      '          if (/^(?:https?:\\/\\/|mailto:|\\/(?!\\/)|#)/i.test(nextRoute)) {',
      '            logicRouteRef.current = nextRoute;',
      '            if (typeof document !== "undefined") document.documentElement.setAttribute("data-folio-route", nextRoute);',
      '            onNavigate?.(nextRoute);',
      '            enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { mode: navMode, route: nextRoute }));',
      '          }',
    ];
    if (flags.usesNavigateScrollTo && flags.usesNavigateRoute) {
      navBody.push(
        '        if (navMode === "scroll-to") {',
        ...scrollToBlock,
        '        } else if (navMode === "back" || navMode === "forward" || navMode === "reload" || navMode === "url-params") {',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { mode: navMode }));',
        '        } else {',
        ...routeBlock,
        '        }',
      );
    } else if (flags.usesNavigateScrollTo) {
      navBody.push(
        '        if (navMode === "scroll-to") {',
        ...scrollToBlock,
        '        } else {',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { mode: navMode }));',
        '        }',
      );
    } else if (flags.usesNavigateRoute) {
      navBody.push(
        '        if (navMode === "back" || navMode === "forward" || navMode === "reload" || navMode === "url-params") {',
        '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { mode: navMode }));',
        '        } else {',
        ...routeBlock,
        '        }',
      );
    } else {
      navBody.push(
        '        enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { mode: navMode }));',
      );
    }
    branches.push({ cond: 'n.type === "action.navigate"', body: navBody });
  }

  if (flags.usesActionAnimation) {
    const clipAnimBlock = [
      '        const animCmd = n.type === "action.media-animation" ? String(n.data.command ?? "play") : "play";',
      '        const explicitClip = String(n.data.clipId ?? "").trim();',
      '        let clipId = explicitClip || (n.data.targetMode === "pipeline" ? (ctx.origin?.animationIds[0] ?? "") : "");',
      '        if (clipId && step.ig.graph.instanceId && !logicAnimationClassById[clipId]) {',
      '          const scopedClipKey = `${step.ig.graph.instanceId}__${clipId}`;',
      '          if (logicAnimationClassById[scopedClipKey]) clipId = scopedClipKey;',
      '        }',
      '        const animClass = logicAnimationClassById[clipId];',
      '        if (animClass && typeof document !== "undefined" && document.documentElement?.classList) {',
      '          const docCl = document.documentElement.classList;',
      '          const pauseCls = `${animClass}--paused`;',
      '          const revCls = `${animClass}--reverse`;',
      '          const stopCls = `${animClass}--stopped`;',
      '          if (animCmd === "stop") {',
      '            docCl.remove(animClass);',
      '            docCl.remove(pauseCls);',
      '            docCl.remove(revCls);',
      '            docCl.add(stopCls);',
      '          } else if (animCmd === "pause") {',
      '            docCl.add(pauseCls);',
      '          } else if (animCmd === "reverse") {',
      '            docCl.remove(pauseCls);',
      '            docCl.remove(stopCls);',
      '            docCl.add(revCls);',
      '            docCl.remove(animClass);',
      '            void document.documentElement.offsetWidth;',
      '            docCl.add(animClass);',
      '          } else {',
      '            const wasPaused = typeof docCl.contains === "function" ? docCl.contains(pauseCls) : false;',
      '            docCl.remove(pauseCls);',
      '            docCl.remove(stopCls);',
      '            docCl.remove(revCls);',
      '            if (!wasPaused) {',
      '              docCl.remove(animClass);',
      '              void document.documentElement.offsetWidth;',
      '            }',
      '            docCl.add(animClass);',
      '          }',
      '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { command: animCmd, clipId }));',
      '        } else if (n.type === "action.media-animation") {',
      '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { command: animCmd }));',
      '        }',
    ];
    const animBody: string[] = flags.usesMediaStateMachine
      ? [
          '        if (n.type === "action.media-animation" && String(n.data.targetKind ?? "animation") === "state-machine") {',
          '          const smAction = String(n.data.stateMachineAction ?? "set-param");',
          '          const smMachineId = String(n.data.stateMachineId ?? "").trim();',
          '          const smParamId = String(n.data.stateMachineParameterId ?? "").trim();',
          '          const smInstId = step.ig.graph.instanceId || resolveTargetId(n, ctx) || "";',
          '          const smVal = smAction === "set-param" ? resolveIn(step.ig, n, "value", n.data.stateMachineValue, seen, ctx, "pipelineRef") : undefined;',
          '          const smHost = typeof window !== "undefined" ? (window as unknown as { __FOLIO_SM__?: { dispatch?: (cmd: Record<string, unknown>) => boolean } }).__FOLIO_SM__ : undefined;',
          '          smHost?.dispatch?.({ instanceId: smInstId || undefined, machineId: smMachineId, action: smAction, parameterId: smParamId || undefined, value: smVal });',
          '          enqueueOut(step.ig, n.id, "next", cloneCtx(ctx, n.id, { targetKind: "state-machine", machineId: smMachineId, action: smAction, parameterId: smParamId, value: smVal }));',
          '        } else {',
          ...clipAnimBlock,
          '        }',
        ]
      : clipAnimBlock;
    branches.push({
      cond: 'n.type === "action.play-animation" || n.type === "action.media-animation"',
      body: animBody,
    });
  }

  if (flags.usesDelay) {
    branches.push({
      cond: 'n.type === "flow.delay"',
      body: [
        '        const rawDur = Number(n.data.duration ?? 0);',
        '        const durMs = n.data.unit === "s" ? rawDur * 1000 : rawDur;',
        '        const safeDelay = Number.isFinite(durMs) ? Math.max(0, Math.min(30000, durMs)) : 0;',
        '        const delayCtx = cloneCtx(ctx, n.id, { duration: rawDur, unit: n.data.unit === "s" ? "s" : "ms", delayed: true });',
        '        if (safeDelay > 0 && typeof setTimeout === "function") {',
        '          const delayGraphId = step.ig.graph.id;',
        '          const delayNodeId = n.id;',
        '          const tid = setTimeout(() => {',
        '            logicTimeoutsRef.current.delete(tid);',
        '            if (logicMountedRef.current) runLogicTrigger("__resume__", undefined, undefined, { graphId: delayGraphId, nodeId: delayNodeId, outPortId: "next", ctx: delayCtx });',
        '          }, safeDelay);',
        '          logicTimeoutsRef.current.add(tid);',
        '        } else {',
        '          enqueueOut(step.ig, n.id, "next", delayCtx);',
        '        }',
      ],
    });
  }

  if (flags.usesLoopForEach || flags.usesLoopTimer) {
    const forEachLines = [
      '          const feList = parseListVal(resolveIn(step.ig, n, "list", [], seen, ctx, "pipelineRef"));',
      '          const feCap = Math.min(feList.length, Math.max(1, Number(n.data.maxIterations ?? 50)));',
      '          for (let fi = 0; fi < feCap; fi += 1) enqueueOut(step.ig, n.id, "tick", cloneCtx(ctx, n.id, { item: feList[fi], index: fi }));',
      '          enqueueOut(step.ig, n.id, "done", cloneCtx(ctx, n.id, { mode: ltMode, count: feCap }));',
    ];
    const timerLines = [
      '          const timerKey = `${step.ig.graph.id}:${String(n.data.timerId || n.id)}`;',
      '          const ltCtx = cloneCtx(ctx, n.id, { mode: ltMode, timerId: String(n.data.timerId || "timer") });',
      '          if (ltMode === "interval-stop") {',
      '            const existing = logicTimersRef.current[timerKey];',
      '            if (existing !== undefined && typeof clearInterval === "function") { clearInterval(existing); delete logicTimersRef.current[timerKey]; }',
      '            enqueueOut(step.ig, n.id, "done", ltCtx);',
      '          } else {',
      '            enqueueOut(step.ig, n.id, "tick", ltCtx);',
      '            if (typeof setInterval === "function") {',
      '              const existing = logicTimersRef.current[timerKey];',
      '              if (existing !== undefined && typeof clearInterval === "function") clearInterval(existing);',
      '              const intMs = Math.max(50, Math.min(60000, Number(n.data.intervalMs ?? 1000)));',
      '              const timerGraphId = step.ig.graph.id;',
      '              const timerNodeId = n.id;',
      '              logicTimersRef.current[timerKey] = setInterval(() => {',
      '                if (logicMountedRef.current) runLogicTrigger("__resume__", undefined, undefined, { graphId: timerGraphId, nodeId: timerNodeId, outPortId: "tick", ctx: ltCtx });',
      '              }, intMs);',
      '            }',
      '          }',
    ];
    const loopTimerBody: string[] = ['        const ltMode = String(n.data.mode ?? "for-each");'];
    if (flags.usesLoopForEach && flags.usesLoopTimer) {
      loopTimerBody.push(
        '        if (ltMode === "for-each") {',
        ...forEachLines,
        '        } else {',
        ...timerLines,
        '        }',
      );
    } else if (flags.usesLoopForEach) {
      loopTimerBody.push('        if (ltMode === "for-each") {', ...forEachLines, '        }');
    } else {
      loopTimerBody.push('        if (ltMode !== "for-each") {', ...timerLines, '        }');
    }
    branches.push({ cond: 'n.type === "flow.loop-timer"', body: loopTimerBody });
  }

  if (usedNodeTypes.has('flow.control')) {
    branches.push({
      cond: 'n.type === "flow.control"',
      body: [
        '        const fcMode = String(n.data.mode ?? "sequence");',
        '        const fcCtx = cloneCtx(ctx, n.id, { mode: fcMode });',
        '        const fcStep1 = collectOut(step.ig, n.id, "step1", fcCtx);',
        '        const fcStep2 = collectOut(step.ig, n.id, "step2", fcCtx);',
        '        if (fcMode === "parallel") {',
        '          if (fcStep1.length > 0 || fcStep2.length > 0) drainQueue([...fcStep1, ...fcStep2]);',
        '        } else {',
        '          if (fcStep1.length > 0) drainQueue([...fcStep1]);',
        '          if (fcStep2.length > 0) drainQueue([...fcStep2]);',
        '        }',
        '        enqueueOut(step.ig, n.id, "done", fcCtx);',
      ],
    });
  }

  if (flags.usesHttp) {
    branches.push({
      cond: 'n.type === "network.http"',
      body: usesLiveHttp
        ? [
            '        const hMethod = String(n.data.method ?? "GET").toUpperCase();',
            '        const hUrl = String(n.data.url ?? "/api/items");',
            '        if (n.data.executionMode === "live" && typeof fetch === "function") {',
            '          const netCfg = logicNetworkSettingsByGraphId[step.ig.graph.id] ?? {};',
            '          const fullUrl = /^https?:\\/\\//i.test(hUrl) ? hUrl : (netCfg.baseUrl ? `${netCfg.baseUrl.replace(/\\/+$/, "")}/${hUrl.replace(/^\\/+/, "")}` : hUrl);',
            '          const hBody = resolveIn(step.ig, n, "body", n.data.body ?? "", seen, ctx, "pipelineRef");',
            '          const loadCtx = cloneCtx(ctx, n.id, { loading: true, method: hMethod, url: fullUrl });',
            '          enqueueOut(step.ig, n.id, "loading", loadCtx);',
            '          const reqGraphId = step.ig.graph.id;',
            '          const reqNodeId = n.id;',
            '          void fetch("/api/logic/http-proxy", {',
            '            method: "POST",',
            '            headers: { "Content-Type": "application/json" },',
            '            body: JSON.stringify({ url: fullUrl, method: hMethod, headers: netCfg.globalHeaders, body: hMethod !== "GET" && hMethod !== "HEAD" ? (typeof hBody === "string" ? (hBody || undefined) : (hBody ? JSON.stringify(hBody) : undefined)) : undefined, authSecretRef: n.data.useAuth ? netCfg.authSecretRef : undefined }),',
            '          }).then((resp) => resp.text().then((txt) => { try { return JSON.parse(txt) as { ok?: boolean; data?: unknown; status?: number; error?: string; diagnostic?: string }; } catch { return { ok: false, data: txt, status: resp.status, error: `Proxy returned non-JSON HTTP ${resp.status}`, diagnostic: `Live HTTP requires a hosted /api/logic/http-proxy endpoint; received non-JSON HTTP ${resp.status}.` }; } })).then((resObj) => {',
            '            if (!logicMountedRef.current) return;',
            '            const ok = Boolean(resObj?.ok);',
            '            const outObj = { data: resObj?.data ?? null, status: resObj?.status ?? 0, ok, simulated: false, mode: "live" as const, error: resObj?.error, ...(resObj?.diagnostic ? { diagnostic: resObj.diagnostic } : !ok ? { diagnostic: `Live HTTP request returned HTTP ${resObj?.status ?? 0} via /api/logic/http-proxy.` } : {}) };',
            '            logicHttpResponsesRef.current[reqNodeId] = outObj;',
            '            const resCtx = cloneCtx(ctx, reqNodeId, outObj);',
            '            runLogicTrigger("__resume__", undefined, undefined, { graphId: reqGraphId, nodeId: reqNodeId, outPortId: ok ? "success" : "error", ctx: resCtx });',
            '          }).catch((err: unknown) => {',
            '            if (!logicMountedRef.current) return;',
            '            const errMsg = err instanceof Error ? err.message : "Network error";',
            '            const errObj = { data: null, status: 0, ok: false, simulated: false, mode: "live" as const, error: errMsg, diagnostic: `Live HTTP request failed via /api/logic/http-proxy: ${errMsg}` };',
            '            logicHttpResponsesRef.current[reqNodeId] = errObj;',
            '            const errCtx = cloneCtx(ctx, reqNodeId, errObj);',
            '            runLogicTrigger("__resume__", undefined, undefined, { graphId: reqGraphId, nodeId: reqNodeId, outPortId: "error", ctx: errCtx });',
            '          });',
            '        } else {',
            '          const simDiag = "Simulated HTTP response (executionMode is not \'live\'); no external server was contacted.";',
            '          const simPayload = { simulated: true, mode: "simulated" as const, ok: false, status: 0, method: hMethod, url: hUrl, data: { items: [] }, diagnostic: simDiag };',
            '          logicHttpResponsesRef.current[n.id] = { data: simPayload, status: 0, ok: false, simulated: true, mode: "simulated", diagnostic: simDiag };',
            '          const httpCtx = cloneCtx(ctx, n.id, { data: simPayload, status: 0, ok: false, simulated: true, mode: "simulated", diagnostic: simDiag });',
            '          enqueueOut(step.ig, n.id, "loading", httpCtx); enqueueOut(step.ig, n.id, "success", httpCtx);',
            '        }',
          ]
        : [
            '        const simDiag = "Simulated HTTP response (executionMode is not \'live\'); no external server was contacted.";',
            '        const simPayload = { simulated: true, mode: "simulated" as const, ok: false, status: 0, method: String(n.data.method ?? "GET").toUpperCase(), url: String(n.data.url ?? "/api/items"), data: { items: [] }, diagnostic: simDiag };',
            '        logicHttpResponsesRef.current[n.id] = { data: simPayload, status: 0, ok: false, simulated: true, mode: "simulated", diagnostic: simDiag };',
            '        const httpCtx = cloneCtx(ctx, n.id, { data: simPayload, status: 0, ok: false, simulated: true, mode: "simulated", diagnostic: simDiag });',
            '        enqueueOut(step.ig, n.id, "loading", httpCtx); enqueueOut(step.ig, n.id, "success", httpCtx);',
          ],
    });
  }

  if (flags.usesSocket) {
    branches.push({
      cond: 'n.type === "network.socket"',
      body: [
        '        const sockAct = String(n.data.action ?? "listen");',
        '        if (sockAct === "listen" || sockAct === "connect") enqueueOut(step.ig, n.id, "onMessage", cloneCtx(ctx, n.id, { action: sockAct, channel: String(n.data.channel ?? "updates"), connected: false, simulated: true, mode: "simulated", diagnostic: "Simulated WebSocket event; live WebSocket transport is not enabled in exported static runtime." }));',
      ],
    });
  }

  if (branches.length === 0) {
    return [
      '    const drainQueue = (q: typeof queue) => {',
      '      void q; void steps; void maxSteps;',
      '    };',
    ];
  }

  const branchLines: string[] = [];
  for (let i = 0; i < branches.length; i += 1) {
    const branch = branches[i];
    branchLines.push(i === 0 ? `      if (${branch.cond}) {` : `      } else if (${branch.cond}) {`);
    branchLines.push(...branch.body);
  }
  branchLines.push('      }');

  return [
    '    const drainQueue = (q: typeof queue) => {',
    '      const enqueueOut = (ig: (typeof indexedGraphs)[number], nodeId: string, outPortId: string, nextCtx: PipelineCtx) => {',
    '        const next = collectOut(ig, nodeId, outPortId, nextCtx);',
    '        if (next.length > 0) q.push(...next);',
    '      };',
    '      while (q.length > 0 && steps < maxSteps) {',
    '        const step = q.shift();',
    '        if (!step) break;',
    '        steps += 1;',
    '        const n = step.ig.graph.nodes.find((item) => item.id === step.nodeId);',
    '        if (!n) continue;',
    '        const ctx = step.ctx;',
    ...(hasEventScheduling ? [
      '        if (n.type.startsWith("event.") && step.eventScheduled !== true) {',
      '          const scheduleKey = `${step.ig.graph.id}:${step.ig.graph.instanceId ?? ""}:${n.id}`;',
      '          const scheduleResult = scheduleLogicEvent(logicEventSchedulerRef.current, scheduleKey, n.data, () => {',
      '            if (!logicMountedRef.current) return;',
      '            runLogicTrigger("__resume__", undefined, undefined, { graphId: step.ig.graph.id, nodeId: n.id, outPortId: "exec", ctx, eventScheduled: true, initPayload: step.initPayload });',
      '          });',
      '          if (scheduleResult !== "immediate") continue;',
      '        }',
    ] : []),
    ...(flags.usesOnceEvents
      ? [
          '        const isHoverRestore = n.type === "event.on-hover" && ctx.eventKind === "hover-leave" && (n.data.phase === "both" || (n.data.phase !== "enter" && n.data.phase !== "leave"));',
          '        if (n.type.startsWith("event.") && n.data.once === true && !isHoverRestore) {',
          '          const onceKey = `${step.ig.graph.id}:${n.id}`;',
          '          if (firedOnce[onceKey]) continue;',
          '          firedOnce[onceKey] = true;',
          '        }',
        ]
      : []),
    ...(flags.usesSetLayerLegacy || flags.usesSetLayerMulti
      ? ['        const hoverBothPayload = Object.values(ctx.steps).find((payload) => payload.hoverMode === "both" && typeof payload.isHovered === "boolean") as Record<string, unknown> | undefined;']
      : []),
    ...(flags.usesResolveIn ? ['        const seen = new Set<string>();'] : []),
    ...branchLines,
    '      }',
    '    };',
  ];
}
