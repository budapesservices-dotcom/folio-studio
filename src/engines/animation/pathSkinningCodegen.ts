import type { DesignNode, PathNode, RigDefinition, VectorAnchorPoint } from '../../core/document/types';
import { getPreparedRig } from '../rig/preparedRig';
import { preparePathSkinning } from '../rig/pathSkinningKernel';

export interface CompiledPathSkinContour {
  readonly pointCount: number;
  readonly closed: boolean;
}

export interface CompiledPathSkinBinding {
  readonly targetNodeId: string;
  readonly nodeX: number;
  readonly nodeY: number;
  readonly points: readonly VectorAnchorPoint[];
  readonly contours: readonly CompiledPathSkinContour[];
  readonly pointInfluenceOffsets: readonly number[];
  readonly influenceBoneIndices: readonly number[];
  readonly influenceWeights: readonly number[];
  readonly inverseBindMatrices: readonly number[];
  readonly usedBoneIndices: readonly number[];
  readonly usedBoneIds: readonly string[];
}

/**
 * Compiles a canonical .flop Path Skin Binding into an immutable JSON-safe
 * payload for the browser/React runtime. It reuses the native prepared kernel:
 * same validated CSR influence tables, inverse bind matrices and bone indices.
 */
export function compilePathSkinBindingsForRig(
  rig: RigDefinition,
  nodesById: ReadonlyMap<string, DesignNode>,
  rewriteNodeId?: (nodeId: string) => string,
): readonly CompiledPathSkinBinding[] {
  const sourceBindings = rig.pathSkinBindings ?? [];
  if (sourceBindings.length === 0) return [];

  const preparedRig = getPreparedRig(rig);
  if (!preparedRig.valid || preparedRig.evalCount === 0) return [];

  const compiled: CompiledPathSkinBinding[] = [];
  for (let i = 0; i < sourceBindings.length; i += 1) {
    const sourceBinding = sourceBindings[i];
    const node = nodesById.get(sourceBinding.targetNodeId);
    if (!node || node.type !== 'path' || node.visible === false || node.onCanvas === false) continue;

    // Arrowheads are generated from endpoints and need a matching polygon adapter.
    // Skip those targets instead of exporting a partially deformed arrow.
    const path = node as PathNode;
    if (path.style.arrowStart || path.style.arrowEnd) continue;

    const preparation = preparePathSkinning(rig, path);
    if (!preparation.valid || !preparation.prepared) continue;
    const prepared = preparation.prepared;
    const usedBoneIndices: number[] = [];
    let valid = true;
    for (let boneIndex = 0; boneIndex < prepared.usedBoneIds.length; boneIndex += 1) {
      const evalIndex = preparedRig.evalIndexByBoneId.get(prepared.usedBoneIds[boneIndex]);
      if (evalIndex === undefined) {
        valid = false;
        break;
      }
      usedBoneIndices.push(evalIndex);
    }
    if (!valid) continue;

    const points: VectorAnchorPoint[] = path.points.slice();
    const contours: CompiledPathSkinContour[] = [{
      pointCount: path.points.length,
      closed: path.closed,
    }];
    for (let subpathIndex = 0; subpathIndex < (path.subpaths?.length ?? 0); subpathIndex += 1) {
      const subpath = path.subpaths![subpathIndex];
      points.push(...subpath.points);
      contours.push({ pointCount: subpath.points.length, closed: subpath.closed });
    }
    if (points.length !== prepared.pointCount) continue;

    compiled.push({
      targetNodeId: rewriteNodeId ? rewriteNodeId(path.id) : path.id,
      nodeX: path.x,
      nodeY: path.y,
      points,
      contours,
      pointInfluenceOffsets: Array.from(prepared.pointInfluenceOffsets),
      influenceBoneIndices: Array.from(prepared.influenceBoneIndices),
      influenceWeights: Array.from(prepared.influenceWeights),
      inverseBindMatrices: Array.from(prepared.inverseBindMatrices),
      usedBoneIndices,
      usedBoneIds: prepared.usedBoneIds.slice(),
    });
  }
  return compiled;
}

export function emitPathSkinningRuntimeLines(indent: string, mode: 'js' | 'ts'): string[] {
  const isTs = mode === 'ts';
  const anyT = isTs ? ': any' : '';
  const numT = isTs ? ': number' : '';
  const boolT = isTs ? ': boolean' : '';
  const strT = isTs ? ': string' : '';
  const voidT = isTs ? ': void' : '';
  return [
    indent + 'function skinRound(value' + numT + ')' + numT + ' { return Math.round(value * 100) / 100; }',
    indent + 'var skinNodeElementCache = Object.create(null);',
    indent + 'function skinFindNodeElement(nodeId' + (isTs ? ': string' : '') + ')' + anyT + ' {',
    indent + '  if (typeof document === "undefined") return null;',
    indent + '  var cached = skinNodeElementCache[nodeId];',
    indent + '  if (cached && cached.isConnected && cached.getAttribute("data-folio-id") === nodeId) return cached;',
    indent + '  if (cached) delete skinNodeElementCache[nodeId];',
    indent + '  var nodes = document.querySelectorAll("[data-folio-id]");',
    indent + '  for (var i = 0; i < nodes.length; i++) {',
    indent + '    if (nodes[i].getAttribute("data-folio-id") !== nodeId) continue;',
    indent + '    skinNodeElementCache[nodeId] = nodes[i];',
    indent + '    return nodes[i];',
    indent + '  }',
    indent + '  return null;',
    indent + '}',
    indent + 'function skinFindOwningNode(element' + anyT + ')' + anyT + ' {',
    indent + '  var cursor = element;',
    indent + '  while (cursor && cursor !== document) {',
    indent + '    if (cursor.getAttribute && cursor.hasAttribute("data-folio-id")) return cursor;',
    indent + '    cursor = cursor.parentNode;',
    indent + '  }',
    indent + '  return null;',
    indent + '}',
    indent + 'function skinGetNodeWorldMatrix(binding' + anyT + ', wrapper' + anyT + ', mainPath' + anyT + ', pageMetricsCache' + anyT + ', out' + anyT + ')' + anyT + ' {',
    indent + '  if (!mainPath || typeof mainPath.getScreenCTM !== "function") return null;',
    indent + '  var ctm = mainPath.getScreenCTM();',
    indent + '  if (!ctm) return null;',
    indent + '  var page = wrapper.closest ? wrapper.closest("main[data-folio-page]") : null;',
    indent + '  if (!page && typeof document !== "undefined") page = document.querySelector("main[data-folio-page]");',
    indent + '  if (!page) return null;',
    indent + '  var pageMetrics = pageMetricsCache ? pageMetricsCache.get(page) : null;',
    indent + '  if (!pageMetrics) {',
    indent + '    var rect = page.getBoundingClientRect();',
    indent + '    var pageWidth = page.clientWidth || page.offsetWidth;',
    indent + '    var pageHeight = page.clientHeight || page.offsetHeight;',
    indent + '    if (!(rect.width > 0) || !(rect.height > 0) || !(pageWidth > 0) || !(pageHeight > 0)) return null;',
    indent + '    pageMetrics = { left: rect.left, top: rect.top, sx: rect.width / pageWidth, sy: rect.height / pageHeight };',
    indent + '    if (pageMetricsCache) pageMetricsCache.set(page, pageMetrics);',
    indent + '  }',
    indent + '  if (!(pageMetrics.sx > 0) || !(pageMetrics.sy > 0)) return null;',
    indent + '  var a = ctm.a / pageMetrics.sx, b = ctm.b / pageMetrics.sy, c = ctm.c / pageMetrics.sx, d = ctm.d / pageMetrics.sy;',
    indent + '  var tx = (ctm.e - pageMetrics.left) / pageMetrics.sx, ty = (ctm.f - pageMetrics.top) / pageMetrics.sy;',
    indent + '  out[0] = a; out[1] = b; out[2] = c; out[3] = d;',
    indent + '  out[4] = tx - a * binding.nodeX - c * binding.nodeY; out[5] = ty - b * binding.nodeX - d * binding.nodeY;',
    indent + '  return out;',
    indent + '}',
    indent + 'function skinInvertMatrix(matrix' + anyT + ', out' + anyT + ')' + anyT + ' {',
    indent + '  var a = matrix[0], b = matrix[1], c = matrix[2], d = matrix[3], tx = matrix[4], ty = matrix[5];',
    indent + '  var det = a * d - b * c;',
    indent + '  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) return null;',
    indent + '  var inv = 1 / det;',
    indent + '  out[0] = d * inv; out[1] = -b * inv; out[2] = -c * inv; out[3] = a * inv;',
    indent + '  out[4] = (c * ty - d * tx) * inv; out[5] = (b * tx - a * ty) * inv;',
    indent + '  return out;',
    indent + '}',
    indent + 'var skinRigBoneDeltaScratch = new WeakMap();',
    indent + 'function skinGetRigBoneDeltaScratch(rig' + anyT + ')' + anyT + ' {',
    indent + '  var boneCount = rig.bones.length;',
    indent + '  var scratch = skinRigBoneDeltaScratch.get(rig);',
    indent + '  if (!scratch || scratch.deltas.length < boneCount * 6) {',
    indent + '    scratch = { deltas: new Float64Array(boneCount * 6), ready: new Uint8Array(boneCount) };',
    indent + '    skinRigBoneDeltaScratch.set(rig, scratch);',
    indent + '  }',
    indent + '  scratch.ready.fill(0, 0, boneCount);',
    indent + '  return scratch;',
    indent + '}',
    indent + 'var skinBindingScratch = new WeakMap();',
    indent + 'function skinGetPathSkinScratch(binding' + anyT + ')' + anyT + ' {',
    indent + '  var scratch = skinBindingScratch.get(binding);',
    indent + '  if (scratch && scratch.sourcePoints === binding.points && scratch.sourceContours === binding.contours && scratch.sourceUsedBoneIndices === binding.usedBoneIndices) return scratch;',
    indent + '  var pointCount = binding.points.length, contourCount = binding.contours.length;',
    indent + '  scratch = { sourcePoints: binding.points, sourceContours: binding.contours, sourceUsedBoneIndices: binding.usedBoneIndices, wrapper: null, domTreeVersion: -2, skinTargets: [], contourPaths: [], nodeMatrix: new Float64Array(6), inverseNodeMatrix: new Float64Array(6), localBoneMatrices: new Float64Array(binding.usedBoneIndices.length * 6), points: new Array(pointCount), handleIns: new Array(pointCount), handleOuts: new Array(pointCount), contourPointBuffers: new Array(contourCount), contourDs: new Array(contourCount), firstContourDs: new Array(contourCount), roundedContours: new Uint8Array(contourCount), outputs: [] };',
    indent + '  for (var ci = 0; ci < contourCount; ci++) scratch.contourPointBuffers[ci] = new Array(binding.contours[ci].pointCount);',
    indent + '  skinBindingScratch.set(binding, scratch);',
    indent + '  return scratch;',
    indent + '}',
    indent + 'var skinDomTreeVersion = 0;',
    indent + 'var skinDomTreeObserver' + (isTs ? ': MutationObserver | null' : '') + ' = null;',
    indent + 'function skinGetDomTreeVersion()' + (isTs ? ': number' : '') + ' {',
    indent + '  if (!skinDomTreeObserver && typeof MutationObserver === "function" && typeof document !== "undefined" && document.documentElement) {',
    indent + '    skinDomTreeObserver = new MutationObserver(function(records) {',
    indent + '      for (var i = 0; i < records.length; i++) { if (records[i].type === "childList") { skinDomTreeVersion++; break; } }',
    indent + '    });',
    indent + '    skinDomTreeObserver.observe(document.documentElement, { childList: true, subtree: true });',
    indent + '  }',
    indent + '  return skinDomTreeObserver ? skinDomTreeVersion : -1;',
    indent + '}',
    indent + 'function skinResolvePathSkinDomTargets(wrapper' + anyT + ', scratch' + anyT + ')' + anyT + ' {',
    indent + '  var version = skinGetDomTreeVersion();',
    indent + '  var dirty = version < 0 || scratch.wrapper !== wrapper || scratch.domTreeVersion !== version;',
    indent + '  if (!dirty) {',
    indent + '    for (var i = 0; i < scratch.skinTargets.length; i++) {',
    indent + '      var target = scratch.skinTargets[i];',
    indent + '      if (!target.isConnected || !wrapper.contains(target)) { dirty = true; break; }',
    indent + '    }',
    indent + '  }',
    indent + '  if (!dirty) {',
    indent + '    for (var i = 0; i < scratch.contourPaths.length; i++) {',
    indent + '      var contourPath = scratch.contourPaths[i];',
    indent + '      if (!contourPath.isConnected || !wrapper.contains(contourPath)) { dirty = true; break; }',
    indent + '    }',
    indent + '  }',
    indent + '  if (!dirty) return scratch.skinTargets;',
    indent + '  scratch.wrapper = wrapper; scratch.domTreeVersion = version;',
    indent + '  var mainPaths = wrapper.querySelectorAll("[data-folio-path-skin-main]");',
    indent + '  var skinTargets = scratch.skinTargets; skinTargets.length = 0;',
    indent + '  for (var mp = 0; mp < mainPaths.length; mp++) {',
    indent + '    var candidate = mainPaths[mp];',
    indent + '    if (skinFindOwningNode(candidate) !== wrapper) continue;',
    indent + '    if (candidate.closest && (candidate.closest("defs") || candidate.closest("clipPath"))) continue;',
    indent + '    skinTargets.push(candidate);',
    indent + '  }',
    indent + '  var contourPaths = wrapper.querySelectorAll("[data-folio-path-skin-contour]");',
    indent + '  var cachedContourPaths = scratch.contourPaths; cachedContourPaths.length = 0;',
    indent + '  for (var cp = 0; cp < contourPaths.length; cp++) {',
    indent + '    if (skinFindOwningNode(contourPaths[cp]) === wrapper) cachedContourPaths.push(contourPaths[cp]);',
    indent + '  }',
    indent + '  return skinTargets;',
    indent + '}',
    indent + 'function skinPrepareBoneDeltas(binding' + anyT + ', rig' + anyT + ', frame' + anyT + ', poseWeight' + numT + ', allowedBoneIds' + anyT + ', scratch' + anyT + ')' + anyT + ' {',
    indent + '  var boneCount = binding.usedBoneIndices.length, deltas = scratch.deltas;',
    indent + '  var blend = Math.max(0, Math.min(1, poseWeight));',
    indent + '  for (var compactBone = 0; compactBone < boneCount; compactBone++) {',
    indent + '    var boneIndex = binding.usedBoneIndices[compactBone];',
    indent + '    if (scratch.ready[boneIndex]) continue;',
    indent + '    var bone = rig.bones[boneIndex];',
    indent + '    var allowed = !allowedBoneIds || (Array.isArray(allowedBoneIds) ? allowedBoneIds.indexOf(bone.id) >= 0 : allowedBoneIds[bone.id] === true);',
    indent + '    var inverseOffset = compactBone * 6;',
    indent + '    var ia = binding.inverseBindMatrices[inverseOffset], ib = binding.inverseBindMatrices[inverseOffset + 1], ic = binding.inverseBindMatrices[inverseOffset + 2], id = binding.inverseBindMatrices[inverseOffset + 3], itx = binding.inverseBindMatrices[inverseOffset + 4], ity = binding.inverseBindMatrices[inverseOffset + 5];',
    indent + '    var ca = allowed ? frame.worldA[boneIndex] : 1, cb = allowed ? frame.worldB[boneIndex] : 0, cc = allowed ? frame.worldC[boneIndex] : 0, cd = allowed ? frame.worldD[boneIndex] : 1, ctx = allowed ? frame.worldTx[boneIndex] : 0, cty = allowed ? frame.worldTy[boneIndex] : 0;',
    indent + '    var rawA = ca * ia + cc * ib, rawB = cb * ia + cd * ib;',
    indent + '    var rawC = ca * ic + cc * id, rawD = cb * ic + cd * id;',
    indent + '    var rawTx = ca * itx + cc * ity + ctx, rawTy = cb * itx + cd * ity + cty;',
    indent + '    var outOffset = boneIndex * 6;',
    indent + '    deltas[outOffset] = 1 + (rawA - 1) * blend; deltas[outOffset + 1] = rawB * blend;',
    indent + '    deltas[outOffset + 2] = rawC * blend; deltas[outOffset + 3] = 1 + (rawD - 1) * blend;',
    indent + '    deltas[outOffset + 4] = rawTx * blend; deltas[outOffset + 5] = rawTy * blend;',
    indent + '    scratch.ready[boneIndex] = 1;',
    indent + '  }',
    indent + '  return deltas;',
    indent + '}',
    indent + 'function skinPrepareLocalBoneMatrices(binding' + anyT + ', nodeMatrix' + anyT + ', inverseNodeMatrix' + anyT + ', boneDeltas' + anyT + ', out' + anyT + ')' + voidT + ' {',
    indent + '  var na = nodeMatrix[0], nb = nodeMatrix[1], nc = nodeMatrix[2], nd = nodeMatrix[3];',
    indent + '  var ntx = nodeMatrix[4] + na * binding.nodeX + nc * binding.nodeY;',
    indent + '  var nty = nodeMatrix[5] + nb * binding.nodeX + nd * binding.nodeY;',
    indent + '  var ia = inverseNodeMatrix[0], ib = inverseNodeMatrix[1], ic = inverseNodeMatrix[2], id = inverseNodeMatrix[3], itx = inverseNodeMatrix[4], ity = inverseNodeMatrix[5];',
    indent + '  for (var compactBone = 0; compactBone < binding.usedBoneIndices.length; compactBone++) {',
    indent + '    var boneIndex = binding.usedBoneIndices[compactBone];',
    indent + '    var deltaOffset = boneIndex * 6, outOffset = compactBone * 6;',
    indent + '    var da = boneDeltas[deltaOffset], db = boneDeltas[deltaOffset + 1], dc = boneDeltas[deltaOffset + 2], dd = boneDeltas[deltaOffset + 3], dtx = boneDeltas[deltaOffset + 4], dty = boneDeltas[deltaOffset + 5];',
    indent + '    var pa = da * na + dc * nb, pb = db * na + dd * nb;',
    indent + '    var pc = da * nc + dc * nd, pd = db * nc + dd * nd;',
    indent + '    var ptx = da * ntx + dc * nty + dtx, pty = db * ntx + dd * nty + dty;',
    indent + '    out[outOffset] = ia * pa + ic * pb; out[outOffset + 1] = ib * pa + id * pb;',
    indent + '    out[outOffset + 2] = ia * pc + ic * pd; out[outOffset + 3] = ib * pc + id * pd;',
    indent + '    out[outOffset + 4] = ia * ptx + ic * pty + itx - binding.nodeX;',
    indent + '    out[outOffset + 5] = ib * ptx + id * pty + ity - binding.nodeY;',
    indent + '  }',
    indent + '}',
    indent + 'function skinTransformPoint(x' + numT + ', y' + numT + ', pointIndex' + numT + ', binding' + anyT + ', localBoneMatrices' + anyT + ', out' + anyT + ')' + anyT + ' {',
    indent + '  var start = binding.pointInfluenceOffsets[pointIndex], end = binding.pointInfluenceOffsets[pointIndex + 1];',
    indent + '  if (start === end) { out.x = x; out.y = y; return out; }',
    indent + '  if (end === start + 1) {',
    indent + '    var singleBone = binding.influenceBoneIndices[start], singleOffset = singleBone * 6;',
    indent + '    var singleWeight = binding.influenceWeights[start];',
    indent + '    var singleA = localBoneMatrices[singleOffset], singleB = localBoneMatrices[singleOffset + 1], singleC = localBoneMatrices[singleOffset + 2], singleD = localBoneMatrices[singleOffset + 3], singleTx = localBoneMatrices[singleOffset + 4], singleTy = localBoneMatrices[singleOffset + 5];',
    indent + '    out.x = skinRound((singleA * x + singleC * y + singleTx) * singleWeight);',
    indent + '    out.y = skinRound((singleB * x + singleD * y + singleTy) * singleWeight);',
    indent + '    return out;',
    indent + '  }',
    indent + '  var outX = 0, outY = 0;',
    indent + '  for (var influence = start; influence < end; influence++) {',
    indent + '    var compactBone = binding.influenceBoneIndices[influence], matrixOffset = compactBone * 6;',
    indent + '    var weight = binding.influenceWeights[influence];',
    indent + '    var a = localBoneMatrices[matrixOffset], b = localBoneMatrices[matrixOffset + 1], c = localBoneMatrices[matrixOffset + 2], d = localBoneMatrices[matrixOffset + 3], tx = localBoneMatrices[matrixOffset + 4], ty = localBoneMatrices[matrixOffset + 5];',
    indent + '    outX += (a * x + c * y + tx) * weight;',
    indent + '    outY += (b * x + d * y + ty) * weight;',
    indent + '  }',
    indent + '  out.x = skinRound(outX); out.y = skinRound(outY); return out;',
    indent + '}',
    indent + 'function skinParsePathD(d' + strT + ', binding' + anyT + ')' + anyT + ' {',
    indent + '  if (typeof d !== "string" || !d) return null;',
    indent + '  var tokens = d.match(/[MLCZ]|[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?/g) || [];',
    indent + '  var contours' + (isTs ? ': any[]' : '') + ' = [], points' + (isTs ? ': any[]' : '') + ' = [], pointIndex = 0, command' + (isTs ? ': string | null' : '') + ' = null, cursor = 0, closed = false;',
    indent + '  function finishContour() {',
    indent + '    if (!points.length) return true;',
    indent + '    var expected = binding.contours[contours.length];',
    indent + '    if (!expected || points.length !== expected.pointCount || closed !== expected.closed) return false;',
    indent + '    contours.push(points); points = []; closed = false; return true;',
    indent + '  }',
    indent + '  function readPoint() { var x = Number(tokens[cursor++]), y = Number(tokens[cursor++]); return Number.isFinite(x) && Number.isFinite(y) ? { x: x, y: y } : null; }',
    indent + '  while (cursor < tokens.length) {',
    indent + '    var token = tokens[cursor++];',
    indent + '    if (/^[MLCZ]$/.test(token)) command = token; else if (!command) return null; else cursor--;',
    indent + '    if (command === "M") {',
    indent + '      if (points.length && !finishContour()) return null;',
    indent + '      var move = readPoint(); if (!move || pointIndex >= binding.points.length) return null;',
    indent + '      var movePoint = Object.assign({}, binding.points[pointIndex++], move);',
    indent + '      delete movePoint.handleIn; delete movePoint.handleOut; delete movePoint.cornerRadius;',
    indent + '      points = [movePoint]; command = null;',
    indent + '    } else if (command === "L" || command === "C") {',
    indent + '      if (!points.length) return null;',
    indent + '      var c1' + anyT + ' = null, c2' + anyT + ' = null, endpoint' + anyT + ' = null;',
    indent + '      if (command === "C") { c1 = readPoint(); c2 = readPoint(); endpoint = readPoint(); } else endpoint = readPoint();',
    indent + '      if (!endpoint || (command === "C" && (!c1 || !c2))) return null;',
    indent + '      var previous = points[points.length - 1];',
    indent + '      if (command === "C" && Math.hypot(c1.x - previous.x, c1.y - previous.y) > 0.02) previous.handleOut = c1;',
    indent + '      var expectedContour = binding.contours[contours.length];',
    indent + '      var closesToFirst = expectedContour && expectedContour.closed && points.length === expectedContour.pointCount && Math.hypot(endpoint.x - points[0].x, endpoint.y - points[0].y) < 0.02;',
    indent + '      if (closesToFirst) { if (command === "C" && Math.hypot(c2.x - points[0].x, c2.y - points[0].y) > 0.02) points[0].handleIn = c2; }',
    indent + '      else { if (pointIndex >= binding.points.length) return null; var nextPoint = Object.assign({}, binding.points[pointIndex++], endpoint); delete nextPoint.handleIn; delete nextPoint.handleOut; delete nextPoint.cornerRadius; if (command === "C" && Math.hypot(c2.x - endpoint.x, c2.y - endpoint.y) > 0.02) nextPoint.handleIn = c2; points.push(nextPoint); }',
    indent + '      command = null;',
    indent + '    } else if (command === "Z") { closed = true; command = null; if (!finishContour()) return null; }',
    indent + '    else return null;',
    indent + '  }',
    indent + '  if (points.length && !finishContour()) return null;',
    indent + '  if (contours.length !== binding.contours.length || pointIndex !== binding.points.length) return null;',
    indent + '  var flat = []; for (var ci = 0; ci < contours.length; ci++) for (var pi = 0; pi < contours[ci].length; pi++) flat.push(contours[ci][pi]);',
    indent + '  return flat;',
    indent + '}',
    indent + 'var skinMorphPathParseCache = new WeakMap();',
    indent + 'function skinGetMorphPathPoints(targetPath' + anyT + ', sourceD' + strT + ', binding' + anyT + ')' + anyT + ' {',
    indent + '  var cached = skinMorphPathParseCache.get(targetPath);',
    indent + '  if (cached && cached.sourceD === sourceD && cached.binding === binding && cached.sourcePoints === binding.points && cached.sourceContours === binding.contours) return cached.points;',
    indent + '  var points = skinParsePathD(sourceD, binding);',
    indent + '  skinMorphPathParseCache.set(targetPath, { sourceD: sourceD, binding: binding, sourcePoints: binding.points, sourceContours: binding.contours, points: points });',
    indent + '  return points;',
    indent + '}',
    indent + 'function skinRoundCorners(points' + anyT + ', closed' + boolT + ', hasRoundedCorners' + boolT + ')' + anyT + ' {',
    indent + '  var count = points.length;',
    indent + '  if (!closed || count < 3 || !hasRoundedCorners) return points;',
    indent + '  var expanded = [];',
    indent + '  for (var i = 0; i < count; i++) {',
    indent + '    var current = points[i];',
    indent + '    var radius = typeof current.cornerRadius === "number" && Number.isFinite(current.cornerRadius) ? current.cornerRadius : 0;',
    indent + '    if (radius <= 0.01 || (!closed && (i === 0 || i === count - 1)) || current.handleIn || current.handleOut || current.pointType !== "corner") { expanded.push(current); continue; }',
    indent + '    var previous = points[(i - 1 + count) % count], next = points[(i + 1) % count];',
    indent + '    var vx = previous.x - current.x, vy = previous.y - current.y, nx = next.x - current.x, ny = next.y - current.y;',
    indent + '    var previousLength = Math.hypot(vx, vy), nextLength = Math.hypot(nx, ny);',
    indent + '    if (previousLength < 0.1 || nextLength < 0.1) { expanded.push(current); continue; }',
    indent + '    var distance = Math.min(radius, previousLength * 0.48, nextLength * 0.48);',
    indent + '    if (distance <= 0.05) { expanded.push(current); continue; }',
    indent + '    var entryX = current.x + (vx / previousLength) * distance, entryY = current.y + (vy / previousLength) * distance;',
    indent + '    var exitX = current.x + (nx / nextLength) * distance, exitY = current.y + (ny / nextLength) * distance;',
    indent + '    var kappa = 0.5522847498307936;',
    indent + '    expanded.push({ id: current.id + "-r0", x: skinRound(entryX), y: skinRound(entryY), handleOut: { x: skinRound(entryX + (current.x - entryX) * kappa), y: skinRound(entryY + (current.y - entryY) * kappa) }, pointType: "corner" });',
    indent + '    expanded.push({ id: current.id + "-r1", x: skinRound(exitX), y: skinRound(exitY), handleIn: { x: skinRound(exitX + (current.x - exitX) * kappa), y: skinRound(exitY + (current.y - exitY) * kappa) }, pointType: "corner" });',
    indent + '  }',
    indent + '  return expanded;',
    indent + '}',
    indent + 'function skinSerializeContour(rawPoints' + anyT + ', closed' + boolT + ', hasRoundedCorners' + boolT + ')' + (isTs ? ': string' : '') + ' {',
    indent + '  var points = skinRoundCorners(rawPoints, closed, hasRoundedCorners);',
    indent + '  if (!points.length) return "";',
    indent + '  var first = points[0], d = "M " + skinRound(first.x) + " " + skinRound(first.y);',
    indent + '  var segments = closed ? points.length : points.length - 1;',
    indent + '  for (var i = 0; i < segments; i++) {',
    indent + '    var a = points[i], b = points[(i + 1) % points.length];',
    indent + '    if (a.handleOut || b.handleIn) {',
    indent + '      var c1 = a.handleOut || a, c2 = b.handleIn || b;',
    indent + '      d += " C " + skinRound(c1.x) + " " + skinRound(c1.y) + " " + skinRound(c2.x) + " " + skinRound(c2.y) + " " + skinRound(b.x) + " " + skinRound(b.y);',
    indent + '    } else d += " L " + skinRound(b.x) + " " + skinRound(b.y);',
    indent + '  }',
    indent + '  if (closed) d += " Z";',
    indent + '  return d;',
    indent + '}',
    indent + 'function applyCompiledRigPathSkinning(rig' + anyT + ', frame' + anyT + ', poseWeight' + numT + ', allowedBoneIds' + anyT + ')' + voidT + ' {',
    indent + '  if (!rig || !rig.pathSkinBindings || !rig.pathSkinBindings.length || !frame || !frame.worldA) return;',
    indent + '  var pageMetricsCache = new WeakMap();',
    indent + '  var boneDeltaScratch = skinGetRigBoneDeltaScratch(rig);',
    indent + '  for (var bi = 0; bi < rig.pathSkinBindings.length; bi++) {',
    indent + '    var binding = rig.pathSkinBindings[bi];',
    indent + '    var wrapper = skinFindNodeElement(binding.targetNodeId);',
    indent + '    if (!wrapper) continue;',
    indent + '    var bindingScratch = skinGetPathSkinScratch(binding);',
    indent + '    var skinTargets = skinResolvePathSkinDomTargets(wrapper, bindingScratch);',
    indent + '    if (!skinTargets.length) continue;',
    indent + '    var nodeMatrix = skinGetNodeWorldMatrix(binding, wrapper, skinTargets[0], pageMetricsCache, bindingScratch.nodeMatrix);',
    indent + '    if (!nodeMatrix) continue;',
    indent + '    var inverseNodeMatrix = skinInvertMatrix(nodeMatrix, bindingScratch.inverseNodeMatrix);',
    indent + '    if (!inverseNodeMatrix) continue;',
    indent + '    var boneDeltas = skinPrepareBoneDeltas(binding, rig, frame, poseWeight, allowedBoneIds, boneDeltaScratch);',
    indent + '    var localBoneMatrices = bindingScratch.localBoneMatrices;',
    indent + '    skinPrepareLocalBoneMatrices(binding, nodeMatrix, inverseNodeMatrix, boneDeltas, localBoneMatrices);',
    indent + '    var skinOutputs = bindingScratch.outputs, outputCount = 0, firstContourDs = bindingScratch.firstContourDs, invalidMorphTopology = false;',
    indent + '    for (var targetIndex = 0; targetIndex < skinTargets.length; targetIndex++) {',
    indent + '      var targetPath = skinTargets[targetIndex];',
    indent + '      var sourceD = targetPath.__folioPathSkinSourceD;',
    indent + '      var sourcePoints = sourceD ? skinGetMorphPathPoints(targetPath, sourceD, binding) : binding.points;',
    indent + '      if (!sourcePoints || sourcePoints.length !== binding.points.length) { if (sourceD) invalidMorphTopology = true; continue; }',
    indent + '      var points = bindingScratch.points, roundedContours = bindingScratch.roundedContours, pi = 0;',
    indent + '      roundedContours.fill(0);',
    indent + '      for (var pointContourIndex = 0; pointContourIndex < binding.contours.length; pointContourIndex++) {',
    indent + '        var pointContour = binding.contours[pointContourIndex];',
    indent + '        for (var contourPointIndex = 0; contourPointIndex < pointContour.pointCount; contourPointIndex++, pi++) {',
    indent + '          var source = sourcePoints[pi];',
    indent + '          var point = points[pi];',
    indent + '          if (!point) point = points[pi] = {};',
    indent + '          point.id = source.id; point.pointType = source.pointType;',
    indent + '          if (Object.prototype.hasOwnProperty.call(source, "cornerRadius")) {',
    indent + '            point.cornerRadius = source.cornerRadius;',
    indent + '            if (typeof source.cornerRadius === "number" && Number.isFinite(source.cornerRadius) && source.cornerRadius > 0.01) roundedContours[pointContourIndex] = 1;',
    indent + '          } else delete point.cornerRadius;',
    indent + '          skinTransformPoint(source.x, source.y, pi, binding, localBoneMatrices, point);',
    indent + '          if (source.handleIn) { var handleIn = bindingScratch.handleIns[pi]; if (!handleIn) handleIn = bindingScratch.handleIns[pi] = {}; skinTransformPoint(source.handleIn.x, source.handleIn.y, pi, binding, localBoneMatrices, handleIn); point.handleIn = handleIn; } else delete point.handleIn;',
    indent + '          if (source.handleOut) { var handleOut = bindingScratch.handleOuts[pi]; if (!handleOut) handleOut = bindingScratch.handleOuts[pi] = {}; skinTransformPoint(source.handleOut.x, source.handleOut.y, pi, binding, localBoneMatrices, handleOut); point.handleOut = handleOut; } else delete point.handleOut;',
    indent + '        }',
    indent + '      }',
    indent + '      var contourDs = bindingScratch.contourDs, pointOffset = 0;',
    indent + '      for (var ci = 0; ci < binding.contours.length; ci++) {',
    indent + '        var contour = binding.contours[ci];',
    indent + '        var contourPoints = bindingScratch.contourPointBuffers[ci];',
    indent + '        for (var cpi = 0; cpi < contour.pointCount; cpi++) contourPoints[cpi] = points[pointOffset + cpi];',
    indent + '        var contourD = skinSerializeContour(contourPoints, contour.closed, roundedContours[ci] === 1);',
    indent + '        contourDs[ci] = contourD;',
    indent + '        if (targetIndex === 0) firstContourDs[ci] = contourD;',
    indent + '        pointOffset += contour.pointCount;',
    indent + '      }',
    indent + '      var skinOutput = skinOutputs[outputCount];',
    indent + '      if (!skinOutput) skinOutput = skinOutputs[outputCount] = { path: null, d: "" };',
    indent + '      skinOutput.path = targetPath; skinOutput.d = contourDs.join(" "); outputCount++;',
    indent + '    }',
    indent + '    if (invalidMorphTopology) continue;',
    indent + '    for (var so = 0; so < outputCount; so++) skinOutputs[so].path.setAttribute("d", skinOutputs[so].d);',
    indent + '    var overlayContourDs = outputCount ? firstContourDs : [];',
    indent + '    var contourPaths = bindingScratch.contourPaths;',
    indent + '    for (var cp = 0; cp < contourPaths.length; cp++) {',
    indent + '      if (skinFindOwningNode(contourPaths[cp]) !== wrapper) continue;',
    indent + '      var contourIndex = Number(contourPaths[cp].getAttribute("data-folio-path-skin-contour"));',
    indent + '      if (Number.isInteger(contourIndex) && overlayContourDs[contourIndex] !== undefined) contourPaths[cp].setAttribute("d", overlayContourDs[contourIndex]);',
    indent + '    }',
    indent + '  }',
    indent + '}',
  ];
}
