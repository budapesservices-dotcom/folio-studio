import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { describe, expect, it } from 'vitest';
import { createBlankProject, createVectorPathNode } from '../src/core/document/factory';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const browserIt = chromium && typeof WebSocket !== 'undefined' ? it : it.skip;
const ARTBOARD = 'svg.artboard[data-workspace="main"]';
const SELECTED_ANCHORS = ARTBOARD + ' .canvas-vector-anchor[data-anchor-selected="true"][data-anchor-node-id]';

const ANCHOR_IDS = {
  left: ['left-a', 'left-b', 'left-c', 'left-d'],
  right: ['right-a', 'right-b', 'right-c', 'right-d'],
};
const TOP_ANCHORS = [
  ['path-left', 'left-a'],
  ['path-left', 'left-b'],
  ['path-right', 'right-a'],
  ['path-right', 'right-b'],
];
const BOTTOM_ANCHORS = [
  ['path-left', 'left-c'],
  ['path-left', 'left-d'],
  ['path-right', 'right-c'],
  ['path-right', 'right-d'],
];

function createAnchorPath(id, points) {
  return createVectorPathNode(
    points.map(([pointId, x, y]) => ({
      id: pointId,
      x,
      y,
      pointType: 'corner',
    })),
    {
      id,
      name: id === 'path-left' ? 'Left Anchor Fixture' : 'Right Anchor Fixture',
      closed: true,
      pathKind: 'pen',
      fill: 'none',
      stroke: '#182033',
      strokeWidth: 3,
    },
  );
}

function createAnchorFixtureProject() {
  const project = createBlankProject('Anchor Workflow Browser Fixture');
  const page = project.pages.find((item) => item.id === project.activePageId) ?? project.pages[0];
  page.document.background = '#ffffff';
  page.document.nodes = [
    createAnchorPath('path-left', [
      ['left-a', 300, 300],
      ['left-b', 460, 300],
      ['left-c', 460, 460],
      ['left-d', 300, 460],
    ]),
    createAnchorPath('path-right', [
      ['right-a', 710, 300],
      ['right-b', 870, 300],
      ['right-c', 870, 460],
      ['right-d', 710, 460],
    ]),
  ];
  return project;
}

async function startViteApp() {
  const server = await createViteServer({
    configFile: resolve(process.cwd(), 'vite.config.ts'),
    base: '/',
    mode: 'test',
    logLevel: 'error',
    clearScreen: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') {
    await server.close();
    throw new Error('Vite did not expose its HTTP server address.');
  }
  return {
    url: 'http://127.0.0.1:' + address.port + '/',
    close: () => server.close(),
  };
}

async function waitFor(browser, expression, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await browser.evaluate('Boolean(' + expression + ')')) return;
    } catch (error) {
      lastError = error;
    }
    await delay(50);
  }
  throw new Error(
    'Timed out waiting for ' + description +
    (lastError ? ': ' + String(lastError) : '') +
    '; console=' + JSON.stringify(browser.consoleErrors ?? []) +
    '; page=' + JSON.stringify(browser.pageErrors ?? []),
  );
}

async function key(browser, keyName, code, virtualKeyCode) {
  await browser.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: keyName,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  });
  await browser.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: keyName,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  });
}

async function seedProject(browser, project) {
  const serialized = JSON.stringify(project);
  return browser.evaluate(
    '(async()=>{const project=' + serialized + ';' +
    'const open=indexedDB.open("folio-studio",3);' +
    'open.onupgradeneeded=()=>{const db=open.result;' +
    'if(!db.objectStoreNames.contains("projects"))db.createObjectStore("projects",{keyPath:"metadata.id"});' +
    'if(!db.objectStoreNames.contains("app-state"))db.createObjectStore("app-state",{keyPath:"key"});' +
    'if(!db.objectStoreNames.contains("templates"))db.createObjectStore("templates",{keyPath:"id"});};' +
    'const db=await new Promise((resolve,reject)=>{' +
    'open.onsuccess=()=>resolve(open.result);' +
    'open.onerror=()=>reject(open.error||new Error("IndexedDB open failed while seeding anchor fixture"));' +
    'open.onblocked=()=>reject(new Error("IndexedDB blocked while seeding anchor fixture"));});' +
    'try{if(db.version!==3)throw new Error("Expected IndexedDB v3, got "+db.version);' +
    'const tx=db.transaction(["projects","app-state"],"readwrite");' +
    'tx.objectStore("projects").clear();tx.objectStore("projects").put(project);' +
    'tx.objectStore("app-state").clear();' +
    'tx.objectStore("app-state").put({key:"active-project",projectId:project.metadata.id});' +
    'await new Promise((resolve,reject)=>{tx.oncomplete=resolve;' +
    'tx.onerror=()=>reject(tx.error||new Error("Anchor fixture transaction failed"));' +
    'tx.onabort=()=>reject(tx.error||new Error("Anchor fixture transaction aborted"));});' +
    'return project.metadata.id;}finally{db.close();}})()',
  );
}

async function artboardPathStrokePoint(browser, nodeId, fraction = 0.15) {
  const sampleFraction = Math.max(0.05, Math.min(0.95, Number(fraction)));
  return browser.evaluate(
    '(() => {' +
    'const svg = document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
    'const wrapper = svg?.querySelector(' + JSON.stringify('[data-node-id="' + nodeId + '"]') + ');' +
    'const path = wrapper?.querySelector("path[data-folio-path-main-geometry=\\\"true\\\"]");' +
    'if (!(path instanceof SVGPathElement)) throw new Error("Visible Path geometry is missing for " + ' + JSON.stringify(nodeId) + ');' +
    'const total = path.getTotalLength();' +
    'if (!Number.isFinite(total) || total <= 0) throw new Error("Visible Path geometry has no length");' +
    'const local = path.getPointAtLength(' + sampleFraction + ' * total);' +
    'const point = svg.createSVGPoint(); point.x = local.x; point.y = local.y;' +
    'const matrix = path.getScreenCTM(); if (!matrix) throw new Error("Visible Path geometry has no screen CTM");' +
    'const screen = point.matrixTransform(matrix);' +
    'return { x: screen.x, y: screen.y, local: { x: local.x, y: local.y }, totalLength: total, path: path.outerHTML };' +
    '})()',
  );
}

async function waitForStableArtboard(browser, description, timeout = 5000) {
  await browser.evaluate(
    '(async()=>{' +
    'const svg=document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
    'if(!(svg instanceof SVGSVGElement))throw new Error("Main Canvas artboard is missing");' +
    'const read=()=>{const rect=svg.getBoundingClientRect();const matrix=svg.getScreenCTM();' +
    'if(!matrix)throw new Error("Artboard has no screen CTM");' +
    'return [rect.left,rect.top,rect.right,rect.bottom,rect.width,rect.height,matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f];};' +
    'const same=(a,b)=>a&&b&&a.every((value,index)=>Math.abs(value-b[index])<0.1);' +
    'await new Promise((resolve,reject)=>{let previous=null,stable=0;const deadline=performance.now()+' + Number(timeout) + ';' +
    'const step=()=>{if(!svg.isConnected){reject(new Error("Artboard unmounted while waiting for "+' + JSON.stringify(description) + '));return;}' +
    'const current=read();stable=same(previous,current)?stable+1:0;previous=current;' +
    'if(stable>=3){resolve();return;}if(performance.now()>=deadline){reject(new Error("Artboard transform did not stabilize: "+' + JSON.stringify(description) + '));return;}' +
    'requestAnimationFrame(step);};requestAnimationFrame(step);});})()',
  );
}

async function artboardPoint(browser, x, y) {
  return browser.evaluate('(() => {' +
    'const svg=document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
    'if(!(svg instanceof SVGSVGElement))throw new Error("Main Canvas artboard is missing");' +
    'const point=svg.createSVGPoint();point.x=' + Number(x) + ';point.y=' + Number(y) + ';' +
    'const matrix=svg.getScreenCTM();if(!matrix)throw new Error("Artboard has no screen CTM");' +
    'const screen=point.matrixTransform(matrix);return {x:screen.x,y:screen.y};})()');
}

async function anchorScreenPoint(browser, nodeId, pointId) {
  return browser.evaluate('(() => {' +
    'const svg=document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
    'const selector=' + JSON.stringify(
      '.canvas-vector-anchor[data-anchor-node-id="' + nodeId + '"][data-anchor-point-id="' + pointId + '"][data-anchor-part="anchor"]',
    ) + ';' +
    'const anchor=svg?.querySelector(selector);' +
    'if(!anchor)throw new Error("Interactive anchor marker is missing: "+selector);' +
    'const rect=anchor.getBoundingClientRect();' +
    'return {x:rect.left+rect.width/2,y:rect.top+rect.height/2};})()');
}

async function pointerClick(browser, point, modifiers = 0) {
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: point.x, y: point.y, modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1, modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1, modifiers,
  });
}

async function pointerDoubleClick(browser, point) {
  for (const clickCount of [1, 2]) {
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: point.x, y: point.y,
    });
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount,
    });
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount,
    });
    if (clickCount === 1) await delay(70);
  }
}

async function dragArtboardPath(browser, points) {
  const screenPoints = [];
  for (const point of points) screenPoints.push(await artboardPoint(browser, point.x, point.y));
  const first = screenPoints[0];
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: first.x, y: first.y,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: first.x, y: first.y, button: 'left', clickCount: 1,
  });
  for (const point of screenPoints.slice(1)) {
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: point.x, y: point.y, buttons: 1,
    });
  }
  const last = screenPoints[screenPoints.length - 1];
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: last.x, y: last.y, button: 'left', clickCount: 1,
  });
}

async function dragAnchor(browser, nodeId, pointId, destination, modifiers = 0) {
  const start = await anchorScreenPoint(browser, nodeId, pointId);
  const end = await artboardPoint(browser, destination.x, destination.y);
  const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: start.x, y: start.y, modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: start.x, y: start.y, button: 'left', clickCount: 1, modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: midpoint.x, y: midpoint.y, buttons: 1, modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: end.x, y: end.y, buttons: 1, modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: end.x, y: end.y, button: 'left', clickCount: 1, modifiers,
  });
}

async function chooseTool(browser, toolId) {
  const groupToolId = ['select', 'direct-selection', 'lasso-selection', 'magic-wand'].includes(toolId)
    ? 'select'
    : 'pen';
  await browser.click('[data-testid="tool-rack-btn-' + groupToolId + '"]');
  await waitFor(
    browser,
    'Boolean(document.querySelector(' + JSON.stringify('[data-testid="tool-rack-item-' + toolId + '"]') + '))',
    toolId + ' Tool Rack menu item',
  );
  await browser.click('[data-testid="tool-rack-item-' + toolId + '"]');
  await waitFor(
    browser,
    'document.querySelector(' + JSON.stringify(ARTBOARD) + ')?.getAttribute("data-tool") === ' + JSON.stringify(toolId) +
      ' && document.querySelector(' + JSON.stringify(ARTBOARD) + ')?.getAttribute("data-tool-ready") === "true"',
    toolId + ' becomes the active, ready Canvas tool',
  );
}

function selectedAnchorKeysExpression() {
  return 'Array.from(document.querySelectorAll(' + JSON.stringify(SELECTED_ANCHORS) + '))' +
    '.map((element)=>element.getAttribute("data-anchor-node-id")+":"+element.getAttribute("data-anchor-point-id")).sort()';
}

function expectedSelectionExpression(keys) {
  const expected = keys.map(([nodeId, pointId]) => nodeId + ':' + pointId).sort();
  return 'JSON.stringify(' + selectedAnchorKeysExpression() + ') === ' + JSON.stringify(JSON.stringify(expected));
}

async function beginAnchorPointerTrace(browser) {
  await browser.evaluate(
    '(() => {' +
    'const svg=document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
    'if(!(svg instanceof SVGSVGElement))throw new Error("Cannot trace Anchor marquee: artboard missing");' +
    'const matrix=svg.getScreenCTM();' +
    'const rect=svg.getBoundingClientRect();' +
    'const tracker={active:true,events:[],captureOps:[],mutations:[]};' +
    'const originalSet=svg.setPointerCapture.bind(svg);' +
    'const originalRelease=svg.releasePointerCapture.bind(svg);' +
    'svg.setPointerCapture=(id)=>{tracker.captureOps.push({op:"set",id});return originalSet(id);};' +
    'svg.releasePointerCapture=(id)=>{tracker.captureOps.push({op:"release",id,hasCapture:svg.hasPointerCapture(id)});return originalRelease(id);};' +
    'const observer=new MutationObserver((records)=>{for(const record of records){tracker.mutations.push({type:record.type,added:Array.from(record.addedNodes).map((node)=>node instanceof Element?node.tagName+":"+node.getAttribute("class"):node.nodeName),removed:Array.from(record.removedNodes).map((node)=>node instanceof Element?node.tagName+":"+node.getAttribute("class"):node.nodeName)});}});' +
    'observer.observe(svg.parentNode,{childList:true});' +
    'const nodeFor=(target)=>target instanceof Element?target.closest("[data-node-id]"):null;' +
    'const anchorFor=(target)=>target instanceof Element?target.closest(".canvas-vector-anchor"):null;' +
    'const describe=(target)=>{' +
      'const node=nodeFor(target);const anchor=anchorFor(target);' +
      'return {' +
        'tag:target instanceof Element?target.tagName:null,' +
        'nodeId:node?.getAttribute("data-node-id")??null,' +
        'anchorNodeId:anchor?.getAttribute("data-anchor-node-id")??null,' +
        'anchorPointId:anchor?.getAttribute("data-anchor-point-id")??null,' +
        'anchorPart:anchor?.getAttribute("data-anchor-part")??null' +
      '};' +
    '};' +
    'const record=(event)=>{' +
      'if(!tracker.active)return;' +
      'const hasCoordinates=Number.isFinite(event.clientX)&&Number.isFinite(event.clientY);' +
      'if(!hasCoordinates){tracker.events.push({type:event.type,hasFocus:document.hasFocus(),visibility:document.visibilityState,activeElement:document.activeElement?.tagName??null});' +
        'if(tracker.events.length>80)tracker.events.shift();return;}' +
      'const point=svg.createSVGPoint();point.x=event.clientX;point.y=event.clientY;' +
      'const local=matrix?point.matrixTransform(matrix.inverse()):null;' +
      'const hit=document.elementFromPoint(event.clientX,event.clientY);' +
      'tracker.events.push({' +
        'type:event.type,clientX:event.clientX,clientY:event.clientY,' +
        'localX:local?.x??null,localY:local?.y??null,' +
        'button:event.button,buttons:event.buttons,pointerId:event.pointerId??null,pointerType:event.pointerType??null,' +
        'target:describe(event.target),hit:describe(hit),' +
        'tool:svg.getAttribute("data-tool"),session:svg.getAttribute("data-tool-session-kind"),' +
        'pointerCaptured:svg.getAttribute("data-pointer-captured"),' +
        'svgConnected:svg.isConnected,sameCurrentSvg:svg===document.querySelector(' + JSON.stringify(ARTBOARD) + '),' +
        'hasPointerCapture:event.pointerId!==undefined?svg.hasPointerCapture(event.pointerId):null,' +
        'hasFocus:document.hasFocus(),visibility:document.visibilityState,activeElement:document.activeElement?.tagName??null' +
      '});' +
      'if(tracker.events.length>80)tracker.events.shift();' +
    '};' +
    'for(const type of ["gotpointercapture","pointerdown","pointermove","pointerup","pointercancel","lostpointercapture","pointerout","pointerleave","mousedown","mousemove","mouseup","blur","focus","visibilitychange"])window.addEventListener(type,record,true);' +
    'window.__folioAnchorPointerTrace=tracker;' +
    'window.__folioAnchorCoordinateSnapshot={' +
      'artboardRect:{left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height},' +
      'viewBox:{x:svg.viewBox.baseVal.x,y:svg.viewBox.baseVal.y,width:svg.viewBox.baseVal.width,height:svg.viewBox.baseVal.height},' +
      'screenMatrix:matrix?{a:matrix.a,b:matrix.b,c:matrix.c,d:matrix.d,e:matrix.e,f:matrix.f}:null,' +
      'paths:Array.from(svg.querySelectorAll("[data-node-id]")).map((node)=>{' +
        'const path=node.querySelector("path[data-folio-path-main-geometry=\\\"true\\\"]");' +
        'const bounds=node.getBoundingClientRect();' +
        'return {id:node.getAttribute("data-node-id"),left:bounds.left,top:bounds.top,right:bounds.right,bottom:bounds.bottom,' +
          'pathD:path?.getAttribute("d")??null,pathBox:path?(()=>{const b=path.getBBox();return {x:b.x,y:b.y,width:b.width,height:b.height};})():null};' +
      '}).slice(0,24)' +
    '};' +
    '})()',
  );
}

async function waitForAnchorSelection(browser, keys, description, timeout = 30000) {
  try {
    await waitFor(browser, expectedSelectionExpression(keys), description, timeout);
  } catch (error) {
    let liveState = null;
    try {
      liveState = await browser.evaluate(
        '(() => {' +
        'const svg=document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
        'if(!svg)return {artboard:"missing"};' +
        'const anchors=Array.from(svg.querySelectorAll(".canvas-vector-anchor"));' +
        'const toKey=(el)=>el.getAttribute("data-anchor-node-id")+":"+el.getAttribute("data-anchor-point-id");' +
        'return {' +
        'tool:svg.getAttribute("data-tool"),' +
        'session:svg.getAttribute("data-tool-session-kind"),' +
        'pointerCaptured:svg.getAttribute("data-pointer-captured"),' +
        'selected:anchors.filter((el)=>el.getAttribute("data-anchor-selected")==="true").map(toKey).sort(),' +
        'visibleMarkers:anchors.map((el)=>({key:toKey(el),selected:el.getAttribute("data-anchor-selected"),part:el.getAttribute("data-anchor-part")})).slice(0,32),' +
        'selectionContours:Array.from(svg.querySelectorAll("[data-selection-contour]")).map((el)=>el.getAttribute("data-selection-contour")),' +
        'coordinateSnapshot:window.__folioAnchorCoordinateSnapshot??null,' +
        'pointerTrace:window.__folioAnchorPointerTrace?.events??[],' +
        'captureOps:window.__folioAnchorPointerTrace?.captureOps??[],' +
        'domMutations:window.__folioAnchorPointerTrace?.mutations??[]' +
        '};})()',
      );
    } catch (diagnosticError) {
      liveState = { diagnosticError: String(diagnosticError) };
    }
    throw new Error(String(error) + '; live-anchor-state=' + JSON.stringify(liveState));
  }
}


async function waitForAnchorPointerRelease(browser, timeout = 5000) {
  const expression =
    '(() => {' +
    'const svg=document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
    'const trace=window.__folioAnchorPointerTrace;' +
    'if(!svg||!trace)return false;' +
    'const downs=trace.events.filter((event)=>event.type==="pointerdown"&&event.buttons===1);' +
    'const lastDown=downs[downs.length-1];' +
    'if(!lastDown||lastDown.pointerId===null)return false;' +
    'const pointerUp=trace.events.some((event)=>event.type==="pointerup"&&event.pointerId===lastDown.pointerId);' +
    'return pointerUp&&svg.getAttribute("data-tool-session-kind")==="idle"&&' +
      'svg.getAttribute("data-pointer-captured")==="false"&&!svg.hasPointerCapture(lastDown.pointerId);' +
    '})()';
  try {
    await waitFor(
      browser,
      expression,
      'Direct Selection marquee pointerup, idle session, and native/internal capture release',
      timeout,
    );
  } catch (error) {
    let releaseState = null;
    try {
      releaseState = await browser.evaluate(
        '(() => {' +
        'const svg=document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
        'const trace=window.__folioAnchorPointerTrace;' +
        'const events=trace?.events??[];' +
        'const downs=events.filter((event)=>event.type==="pointerdown"&&event.buttons===1);' +
        'const lastDown=downs[downs.length-1]??null;' +
        'const pointerId=lastDown?.pointerId??null;' +
        'return {' +
          'tool:svg?.getAttribute("data-tool")??null,' +
          'session:svg?.getAttribute("data-tool-session-kind")??null,' +
          'pointerCaptured:svg?.getAttribute("data-pointer-captured")??null,' +
          'pointerId,' +
          'nativeCapture:pointerId!==null&&svg?svg.hasPointerCapture(pointerId):null,' +
          'matchingEvents:pointerId===null?events.slice(-24):events.filter((event)=>event.pointerId===pointerId),' +
          'captureOps:trace?.captureOps??[],' +
          'domMutations:trace?.mutations??[]' +
        '};})()',
      );
    } catch (diagnosticError) {
      releaseState = { diagnosticError: String(diagnosticError) };
    }
    throw new Error(String(error) + '; anchor-pointer-release-state=' + JSON.stringify(releaseState));
  }

  return browser.evaluate(
    '(() => {' +
    'const svg=document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
    'const trace=window.__folioAnchorPointerTrace;' +
    'const events=trace?.events??[];' +
    'const downs=events.filter((event)=>event.type==="pointerdown"&&event.buttons===1);' +
    'const pointerId=downs[downs.length-1]?.pointerId??null;' +
    'const pointerEvents=pointerId===null?[]:events.filter((event)=>event.pointerId===pointerId);' +
    'const activeLosses=pointerEvents.map((event,index)=>({event,index})).filter(({event})=>event.type==="lostpointercapture"&&event.buttons>0);' +
    'const unrecoveredActiveLosses=activeLosses.filter(({index})=>{' +
      'const afterLoss=pointerEvents.slice(index+1);' +
      'const nextPointerUp=afterLoss.findIndex((event)=>event.type==="pointerup");' +
      'const beforePointerUp=nextPointerUp<0?afterLoss:afterLoss.slice(0,nextPointerUp);' +
      'return !beforePointerUp.some((event)=>event.type==="gotpointercapture");' +
    '}).length;' +
    'return {' +
      'session:svg?.getAttribute("data-tool-session-kind")??null,' +
      'pointerCaptured:svg?.getAttribute("data-pointer-captured")??null,' +
      'pointerId,' +
      'nativeCapture:pointerId!==null&&svg?svg.hasPointerCapture(pointerId):null,' +
      'pointerUpSeen:pointerId!==null&&events.some((event)=>event.type==="pointerup"&&event.pointerId===pointerId),' +
      'lostCaptureSeen:pointerId!==null&&events.some((event)=>event.type==="lostpointercapture"&&event.pointerId===pointerId),' +
      'activeCaptureLossCount:activeLosses.length,' +
      'unrecoveredActiveCaptureLossCount:unrecoveredActiveLosses' +
    '};})()',
  );
}

async function readLiveAnchorWorldPoint(browser, nodeId, pointId) {
  return browser.evaluate(
    `(() => {
      const selector = ${JSON.stringify(ARTBOARD)} +
        ' .canvas-vector-anchor[data-anchor-node-id="' + ${JSON.stringify(nodeId)} +
        '"][data-anchor-point-id="' + ${JSON.stringify(pointId)} + '"]';
      const marker = document.querySelector(selector);
      const artboard = document.querySelector(${JSON.stringify(ARTBOARD)});
      if (!marker || !artboard) return null;
      const isCircle = marker instanceof SVGCircleElement;
      const x = isCircle ? Number(marker.getAttribute('cx')) :
        Number(marker.getAttribute('x')) + Number(marker.getAttribute('width')) / 2;
      const y = isCircle ? Number(marker.getAttribute('cy')) :
        Number(marker.getAttribute('y')) + Number(marker.getAttribute('height')) / 2;
      const point = artboard.createSVGPoint();
      point.x = x;
      point.y = y;
      const screen = point.matrixTransform(marker.getScreenCTM());
      const local = screen.matrixTransform(artboard.getScreenCTM().inverse());
      return { x: local.x, y: local.y, marker: marker.outerHTML };
    })()`,
  );
}

async function waitForLiveAnchorWorldPoint(browser, nodeId, pointId, predicate, description, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await readLiveAnchorWorldPoint(browser, nodeId, pointId);
      if (last && predicate(last)) return last;
    } catch {
      // SVG markers may be briefly replaced during a Canvas render.
    }
    await delay(50);
  }
  throw new Error('Timed out waiting for ' + description + '; last live Anchor=' + JSON.stringify(last));
}

async function readFixturePathGeometry(browser, projectId) {
  return browser.evaluate(
    '(async()=>{const open=indexedDB.open("folio-studio");' +
    'const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);' +
    'open.onerror=()=>reject(open.error||new Error("Could not open project database"));});' +
    'try{const tx=db.transaction("projects","readonly");' +
    'const request=tx.objectStore("projects").get(' + JSON.stringify(projectId) + ');' +
    'const project=await new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);' +
    'request.onerror=()=>reject(request.error||new Error("Could not read anchor project snapshot"));});' +
    'const page=project?.pages?.find((item)=>item.id===project.activePageId)||project?.pages?.[0];' +
    'return (page?.document?.nodes||[]).filter((node)=>node.type==="path").map((node)=>({' +
    'id:node.id,x:node.x,y:node.y,points:(node.points||[]).map((point)=>({id:point.id,x:point.x,y:point.y,pointType:point.pointType}))}));' +
    '}finally{db.close();}})()',
  );
}

async function waitForStoredGeometry(browser, projectId, predicate, description, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let last = [];
  while (Date.now() < deadline) {
    try {
      last = await readFixturePathGeometry(browser, projectId);
      if (predicate(last)) return last;
    } catch {
      // IndexedDB can briefly be busy while the application is committing its save transaction.
    }
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + description + '; last snapshot=' + JSON.stringify(last));
}

function worldPoint(paths, nodeId, pointId) {
  const node = paths.find((item) => item.id === nodeId);
  const point = node?.points.find((item) => item.id === pointId);
  if (!node || !point) throw new Error('Missing anchor ' + nodeId + '/' + pointId);
  return { x: node.x + point.x, y: node.y + point.y };
}

function expectPointNear(actual, expected, description) {
  expect(actual.x, description + ' x').toBeCloseTo(expected.x, 1);
  expect(actual.y, description + ' y').toBeCloseTo(expected.y, 1);
}

describe('Real Chromium vector-anchor workflow', () => {
  browserIt(
    'selects anchors by Lasso and marquee, preserves the handoff, click/double-click edits, modifier-toggles, multi-drags, and verifies Undo/Redo',
    async () => {
      let vite;
      let browser;
      try {
        const project = createAnchorFixtureProject();
        vite = await startViteApp();
        browser = await launchChromiumSession(vite.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-anchor-workflow-chromium-',
          matchUrlPrefix: vite.url,
          waitForComplete: true,
          initialViewport: { width: 1680, height: 1080 },
          waitForStableClick: true,
          commandTimeoutMs: 30000,
        });
        await browser.send('Emulation.setDeviceMetricsOverride', {
          width: 1680, height: 1080, deviceScaleFactor: 1, mobile: false,
        });
        await browser.send('Storage.clearDataForOrigin', {
          origin: new URL(vite.url).origin,
          storageTypes: 'all',
        });
        await browser.navigateToSeedPage();
        const projectId = await seedProject(browser, project);
        await browser.navigate(vite.url);

        await waitFor(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("aria-busy") === "false"',
          'real Folio App hydration from the seeded IndexedDB project',
        );
        await waitFor(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("data-save-status") === "saved"',
          'initial fixture persistence settles',
        );
        await waitFor(
          browser,
          'Boolean(document.querySelector(' + JSON.stringify(ARTBOARD) + '))',
          'Main Canvas artboard mounts',
        );

        const baseline = await readFixturePathGeometry(browser, projectId);
        expect(baseline.map((node) => node.id).sort()).toEqual(['path-left', 'path-right']);
        const baselinePoints = new Map();
        for (const [nodeId, ids] of Object.entries(ANCHOR_IDS)) {
          const pathId = nodeId === 'left' ? 'path-left' : 'path-right';
          for (const pointId of ids) baselinePoints.set(pathId + ':' + pointId, worldPoint(baseline, pathId, pointId));
        }

        // Direct Selection: first-click an Anchor on an unselected Path and drag only that point.
        await chooseTool(browser, 'direct-selection');
        const firstAnchorBefore = worldPoint(baseline, 'path-left', 'left-a');
        const firstAnchorHover = await artboardPoint(browser, firstAnchorBefore.x, firstAnchorBefore.y);
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: firstAnchorHover.x, y: firstAnchorHover.y,
        });
        await waitFor(
          browser,
          'Boolean(document.querySelector(' + JSON.stringify(ARTBOARD + ' .canvas-vector-anchor[data-anchor-node-id="path-left"][data-anchor-point-id="left-a"]') + '))',
          'hovering an unselected Path reveals its interactive Anchor markers',
        );
        const liveAnchorBeforeClick = await readLiveAnchorWorldPoint(browser, 'path-left', 'left-a');
        expectPointNear(
          liveAnchorBeforeClick,
          firstAnchorBefore,
          'live unselected Anchor agrees with its seeded document geometry before any edit',
        );
        await pointerClick(browser, await anchorScreenPoint(browser, 'path-left', 'left-a'));
        await waitFor(
          browser,
          expectedSelectionExpression([['path-left', 'left-a']]),
          'a plain first click selects the Anchor directly without preselecting the Path',
        );
        await waitFor(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("data-save-status") === "saved"',
          'plain Anchor click leaves the document unchanged',
        );
        const geometryAfterFirstClick = await readFixturePathGeometry(browser, projectId);
        expectPointNear(
          worldPoint(geometryAfterFirstClick, 'path-left', 'left-a'),
          firstAnchorBefore,
          'plain first click does not persist a geometry edit',
        );
        const firstAnchorDelta = { x: 20, y: 14 };
        await dragAnchor(browser, 'path-left', 'left-a', {
          x: firstAnchorBefore.x + firstAnchorDelta.x,
          y: firstAnchorBefore.y + firstAnchorDelta.y,
        });
        const firstAnchorMoved = await waitForStoredGeometry(
          browser,
          projectId,
          (paths) => {
            const after = worldPoint(paths, 'path-left', 'left-a');
            return Math.abs(after.x - firstAnchorBefore.x - firstAnchorDelta.x) < 0.02 &&
              Math.abs(after.y - firstAnchorBefore.y - firstAnchorDelta.y) < 0.02;
          },
          'first-click Anchor drag to persist as a point edit, not a whole-Path transform',
        );
        expectPointNear(worldPoint(firstAnchorMoved, 'path-left', 'left-a'), {
          x: firstAnchorBefore.x + firstAnchorDelta.x,
          y: firstAnchorBefore.y + firstAnchorDelta.y,
        }, 'unselected Path Anchor moved');
        expectPointNear(worldPoint(firstAnchorMoved, 'path-left', 'left-b'), worldPoint(baseline, 'path-left', 'left-b'),
          'neighbor Anchor remains unchanged');
        const liveAnchorAfterDrag = await waitForLiveAnchorWorldPoint(
          browser,
          'path-left',
          'left-a',
          (point) => Math.abs(point.x - firstAnchorBefore.x - firstAnchorDelta.x) < 0.02 &&
            Math.abs(point.y - firstAnchorBefore.y - firstAnchorDelta.y) < 0.02,
          'live SVG Anchor geometry to match the committed drag before Undo',
        );
        expectPointNear(
          liveAnchorAfterDrag,
          { x: firstAnchorBefore.x + firstAnchorDelta.x, y: firstAnchorBefore.y + firstAnchorDelta.y },
          'live Anchor after drag',
        );
        await waitFor(
          browser,
          'document.querySelector("button[aria-label=\\\"Undo\\\"]")?.disabled === false',
          'Undo becomes enabled after editing an initially unselected Path Anchor',
        );
        await waitFor(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("data-save-status") === "saved"',
          'the first-click Anchor edit finishes autosaving before Undo',
        );
        const redoWasDisabledBeforeUndo = await browser.evaluate(
          'document.querySelector("button[aria-label=\\\"Redo\\\"]")?.disabled === true',
        );
        expect(redoWasDisabledBeforeUndo, 'Redo must be disabled before this Undo').toBe(true);
        await browser.click('button[aria-label="Undo"]');
        await waitFor(
          browser,
          'document.querySelector("button[aria-label=\\\"Redo\\\"]")?.disabled === false',
          'Redo becomes enabled after the visible Tool Rail Undo action',
        );
        const liveUndo = await waitForLiveAnchorWorldPoint(
          browser,
          'path-left',
          'left-a',
          (point) => Math.abs(point.x - firstAnchorBefore.x) < 0.02 &&
            Math.abs(point.y - firstAnchorBefore.y) < 0.02,
          'live SVG Anchor geometry to return to its pre-drag position after Undo',
        );
        expectPointNear(liveUndo, firstAnchorBefore, 'live Anchor restored by Undo');
        await waitFor(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("data-save-status") === "saved"',
          'Undo result finishes autosaving before the geometry assertion',
        );
        await waitForStoredGeometry(
          browser,
          projectId,
          (paths) => {
            const restored = worldPoint(paths, 'path-left', 'left-a');
            return Math.abs(restored.x - firstAnchorBefore.x) < 0.02 &&
              Math.abs(restored.y - firstAnchorBefore.y) < 0.02;
          },
          'Undo to restore the first-click Anchor edit',
        );

        // Direct Selection marquee works on Paths that were not preselected.
        await chooseTool(browser, 'select');
        await pointerClick(browser, await artboardPoint(browser, 1120, 700));
        await chooseTool(browser, 'direct-selection');
        await dragArtboardPath(browser, [
          { x: 260, y: 420 },
          { x: 910, y: 505 },
        ]);
        await waitFor(
          browser,
          expectedSelectionExpression(BOTTOM_ANCHORS),
          'Direct Selection marquee selects Anchors on unselected Paths without selecting whole shapes',
        );
        await chooseTool(browser, 'select');
        await pointerClick(browser, await artboardPoint(browser, 1120, 700));

        // Real Tool Rack interaction: switch to Lasso and change its target using the native select.
        await chooseTool(browser, 'lasso-selection');
        await browser.focus('select[aria-label="Lasso selection target"]');
        await key(browser, 'ArrowDown', 'ArrowDown', 40);
        await key(browser, 'Enter', 'Enter', 13);
        expect(await browser.evaluate(
          'document.querySelector("select[aria-label=\\"Lasso selection target\\"]")?.value',
        )).toBe('anchors');

        // Trace the whole Lasso → Direct Selection → Anchor marquee gesture chain.
        await beginAnchorPointerTrace(browser);
        await dragArtboardPath(browser, [
          { x: 260, y: 255 },
          { x: 910, y: 255 },
          { x: 910, y: 350 },
          { x: 260, y: 350 },
          { x: 260, y: 255 },
        ]);
        await waitFor(
          browser,
          'document.querySelector(' + JSON.stringify(ARTBOARD) + ')?.getAttribute("data-tool-session-kind") === "idle"',
          'Anchor Lasso pointer session completes',
        );

        // The handoff is verified in the mounted Canvas, not through the pure reconciliation helper.
        await chooseTool(browser, 'direct-selection');
        await waitForAnchorSelection(
          browser,
          TOP_ANCHORS,
          'the four Lasso-selected anchor markers survive the Direct Selection handoff',
        );
        expect(await browser.evaluate(selectedAnchorKeysExpression())).toEqual(
          TOP_ANCHORS.map(([nodeId, pointId]) => nodeId + ':' + pointId).sort(),
        );

        // Plain click on one selected anchor collapses the multi-selection to that point.
        const primaryAnchor = TOP_ANCHORS[0];
        const primaryAnchorScreenPoint = await anchorScreenPoint(browser, primaryAnchor[0], primaryAnchor[1]);
        await pointerClick(browser, primaryAnchorScreenPoint);
        await waitFor(
          browser,
          expectedSelectionExpression([primaryAnchor]),
          'plain click replaces the multi-anchor selection with exactly the clicked anchor',
        );

        // A real double-click on an anchor changes its point type, not the owning Path selection.
        await pointerDoubleClick(browser, primaryAnchorScreenPoint);
        const typedPaths = await waitForStoredGeometry(
          browser,
          projectId,
          (paths) => paths.find((node) => node.id === primaryAnchor[0])?.points
            .find((point) => point.id === primaryAnchor[1])?.pointType === 'smooth',
          'double-click to toggle the selected Corner anchor to Smooth',
        );
        expect(
          typedPaths.find((node) => node.id === primaryAnchor[0])?.points
            .find((point) => point.id === primaryAnchor[1])?.pointType,
        ).toBe('smooth');
        await waitFor(
          browser,
          expectedSelectionExpression([primaryAnchor]),
          'native double-click changes the point type without replacing Anchor selection with a Path selection',
        );

        // Continue the pointer trace captured before Lasso so tool handoff and marquee share one event timeline.
        await dragArtboardPath(browser, [
          { x: 260, y: 420 },
          { x: 910, y: 505 },
        ]);
        await waitForAnchorSelection(
          browser,
          BOTTOM_ANCHORS,
          'Direct Selection marquee replaces the current anchor set with the four lower anchors',
        );
        // Do not stop at selection output: wait for the native pointerup lifecycle and
        // the Canvas session/capture state to settle before recording the trace.
        const pointerReleaseState = await waitForAnchorPointerRelease(browser);
        expect(pointerReleaseState.session).toBe('idle');
        expect(pointerReleaseState.pointerCaptured).toBe('false');
        expect(pointerReleaseState.nativeCapture).toBe(false);
        expect(pointerReleaseState.pointerUpSeen).toBe(true);
        expect(pointerReleaseState.unrecoveredActiveCaptureLossCount).toBe(0);
        const pointerLifecycle = await browser.evaluate(
          '(() => {' +
          'const trace=window.__folioAnchorPointerTrace;' +
          'const svg=document.querySelector(' + JSON.stringify(ARTBOARD) + ');' +
          'if(trace)trace.active=false;' +
          'return trace?{' +
            'events:trace.events.filter((event)=>["gotpointercapture","pointerdown","pointermove","pointerup","pointercancel","lostpointercapture","blur","focus"].includes(event.type)),' +
            'captureOps:trace.captureOps,' +
            'domMutations:trace.mutations,' +
            'settled:{session:svg?.getAttribute("data-tool-session-kind")??null,pointerCaptured:svg?.getAttribute("data-pointer-captured")??null}' +
          '}:null;' +
          '})()',
        );
        console.log('[FOLIO_ANCHOR_POINTER_LIFECYCLE] '+JSON.stringify({
          ...pointerLifecycle,
          pointerReleaseState,
        }));

        // Shift-click is a real modifier gesture: first add, then remove the same anchor.
        await pointerClick(browser, await anchorScreenPoint(browser, 'path-left', 'left-a'), 8);
        const withShiftAdded = [...BOTTOM_ANCHORS, ['path-left', 'left-a']];
        await waitFor(
          browser,
          expectedSelectionExpression(withShiftAdded),
          'Shift-click adds one anchor without dropping the current multi-anchor selection',
        );
        await pointerClick(browser, await anchorScreenPoint(browser, 'path-left', 'left-a'), 8);
        await waitFor(
          browser,
          expectedSelectionExpression(BOTTOM_ANCHORS),
          'Shift-clicking the selected anchor removes only that anchor',
        );

        // Ctrl-click mirrors Shift-click so the modifier contract is consistent with Path selection.
        await pointerClick(browser, await anchorScreenPoint(browser, 'path-left', 'left-a'), 2);
        const withCtrlAdded = [...BOTTOM_ANCHORS, ['path-left', 'left-a']];
        await waitFor(
          browser,
          expectedSelectionExpression(withCtrlAdded),
          'Ctrl-click adds an anchor without replacing the existing selection',
        );
        await pointerClick(browser, await anchorScreenPoint(browser, 'path-left', 'left-a'), 2);
        await waitFor(
          browser,
          expectedSelectionExpression(BOTTOM_ANCHORS),
          'Ctrl-clicking the selected anchor removes only that anchor',
        );

        // Drag one selected anchor; all selected anchors across both paths must move by the same world delta.
        const delta = { x: 30, y: 24 };
        const start = worldPoint(baseline, 'path-left', 'left-d');
        await dragAnchor(browser, 'path-left', 'left-d', {
          x: start.x + delta.x,
          y: start.y + delta.y,
        }, 8);
        await waitFor(
          browser,
          'document.querySelector(' + JSON.stringify(ARTBOARD) + ')?.getAttribute("data-tool-session-kind") === "idle"',
          'Shift-drag selected multi-anchor group ends and commits its pointer session',
        );
        await waitFor(
          browser,
          expectedSelectionExpression(BOTTOM_ANCHORS),
          'Shift-drag moves the selected Anchor group instead of toggling the pressed point off',
        );

        const moved = await waitForStoredGeometry(
          browser,
          projectId,
          (paths) => {
            try {
              return BOTTOM_ANCHORS.every(([nodeId, pointId]) => {
                const before = worldPoint(baseline, nodeId, pointId);
                const after = worldPoint(paths, nodeId, pointId);
                return Math.abs(after.x - before.x - delta.x) < 0.02 &&
                  Math.abs(after.y - before.y - delta.y) < 0.02;
              });
            } catch {
              return false;
            }
          },
          'all four selected anchors to persist with one shared translation',
        );

        for (const [nodeId, pointId] of BOTTOM_ANCHORS) {
          const before = worldPoint(baseline, nodeId, pointId);
          expectPointNear(worldPoint(moved, nodeId, pointId), {
            x: before.x + delta.x,
            y: before.y + delta.y,
          }, nodeId + '/' + pointId + ' moved');
        }
        for (const [nodeId, pointId] of TOP_ANCHORS) {
          expectPointNear(worldPoint(moved, nodeId, pointId), baselinePoints.get(nodeId + ':' + pointId),
            nodeId + '/' + pointId + ' remained unchanged');
        }

        // Undo and Redo use the visible Tool Rack controls and verify durable project geometry.
        await waitFor(
          browser,
          'document.querySelector("button[aria-label=\\"Undo\\"]")?.disabled === false',
          'Undo becomes enabled after the committed anchor edit',
        );
        await browser.click('button[aria-label="Undo"]');
        const undone = await waitForStoredGeometry(
          browser,
          projectId,
          (paths) => BOTTOM_ANCHORS.every(([nodeId, pointId]) => {
            const before = worldPoint(baseline, nodeId, pointId);
            const after = worldPoint(paths, nodeId, pointId);
            return Math.abs(after.x - before.x) < 0.02 && Math.abs(after.y - before.y) < 0.02;
          }),
          'Undo to restore all original anchor coordinates',
        );
        for (const [nodeId, pointId] of BOTTOM_ANCHORS) {
          expectPointNear(worldPoint(undone, nodeId, pointId), worldPoint(baseline, nodeId, pointId),
            nodeId + '/' + pointId + ' restored by Undo');
        }

        await waitFor(
          browser,
          'document.querySelector("button[aria-label=\\"Redo\\"]")?.disabled === false',
          'Redo becomes enabled after Undo',
        );
        await browser.click('button[aria-label="Redo"]');
        const redone = await waitForStoredGeometry(
          browser,
          projectId,
          (paths) => BOTTOM_ANCHORS.every(([nodeId, pointId]) => {
            const before = worldPoint(baseline, nodeId, pointId);
            const after = worldPoint(paths, nodeId, pointId);
            return Math.abs(after.x - before.x - delta.x) < 0.02 &&
              Math.abs(after.y - before.y - delta.y) < 0.02;
          }),
          'Redo to restore the complete multi-anchor translation',
        );
        for (const [nodeId, pointId] of BOTTOM_ANCHORS) {
          const before = worldPoint(baseline, nodeId, pointId);
          expectPointNear(worldPoint(redone, nodeId, pointId), {
            x: before.x + delta.x,
            y: before.y + delta.y,
          }, nodeId + '/' + pointId + ' restored by Redo');
        }

        // Deselect the owners in Select, then re-enter Direct Selection and
        // select one Path again. A stale anchor set would visibly reappear here.
        await chooseTool(browser, 'select');
        const blank = await artboardPoint(browser, 1120, 700);
        await pointerClick(browser, blank);
        await chooseTool(browser, 'direct-selection');
        await waitForStableArtboard(browser, 'returning to Direct Selection after Undo/Redo');
        const ownerReselectPoint = await artboardPathStrokePoint(browser, 'path-left');
        await pointerClick(browser, ownerReselectPoint);
        await waitFor(
          browser,
          'Boolean(document.querySelector(' + JSON.stringify(ARTBOARD) + ')?.querySelector("[data-selection-contour=\\\"path-left\\\"]"))',
          'Direct Selection can select the Path owner again after a real deselection',
        );
        await waitFor(
          browser,
          'document.querySelectorAll(' + JSON.stringify(SELECTED_ANCHORS) + ').length === 0',
          'reselecting the Path owner does not resurrect stale anchor highlights',
        );

        expect(browser.pageErrors).toEqual([]);
      } finally {
        await browser?.close();
        await vite?.close();
      }
    },
    120000,
  );
});
