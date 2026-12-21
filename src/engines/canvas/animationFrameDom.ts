import type { DesignNode, FolioDocument } from '../../core/document/types';
import type { DocumentRigsEvaluationResult } from '../rig';
import { computeCanvasTiltTransformProps } from '../effects3d';
import { createPathPointsSvgSerializationScratch, serializePathPointsToSvgDCompactWithScratch } from '../../core/document/vector';
import { resolveNodeEffectiveSvgTransform, resolveNodeRuntimeSvgTransform } from './transformUtils';
import type { PrototypeNodeOverride } from '../prototype/runtime';
import type { CanvasAnimationFrame } from './animationFrameBridge';
function fmt(value: number): string { const rounded=Math.round(value*10000)/10000;return String(Object.is(rounded,-0)?0:rounded); }
function getGeometryAdjustment(base: DesignNode,next: DesignNode):string|undefined {
  const sx=Math.abs(base.width)>1e-5?next.width/base.width:1,sy=Math.abs(base.height)>1e-5?next.height/base.height:1;
  const tx=next.x-base.x*sx,ty=next.y-base.y*sy;
  if(Math.abs(sx-1)<1e-5&&Math.abs(sy-1)<1e-5&&Math.abs(tx)<1e-5&&Math.abs(ty)<1e-5)return undefined;
  return `matrix(${fmt(sx)} 0 0 ${fmt(sy)} ${fmt(tx)} ${fmt(ty)})`;
}
function isSimplePathGeometryUpdate(base:DesignNode,next:DesignNode):boolean {
  if(base.type!=='path'||next.type!=='path'||base.style!==next.style)return false;
  const style=next.style;
  if(style.arrowStart||style.arrowEnd||(style.strokeAlign!==undefined&&style.strokeAlign!=='center'))return false;
  if(Math.abs(style.trimStart??0)>0.001||Math.abs((style.trimEnd??100)-100)>0.001||Math.abs(style.trimOffset??0)>0.001)return false;
  return (style.fills?.length??0)<=1&&!style.fills?.some((paint)=>paint.type==='image'||paint.type==='video');
}
function setPathGeometry(wrapper:SVGGElement,node:Extract<DesignNode,{type:'path'}>):void {
  const main=wrapper.querySelectorAll<SVGPathElement>('[data-folio-path-main-geometry="true"]'),hit=wrapper.querySelectorAll<SVGPathElement>('[data-folio-path-hit-geometry="true"]');
  for(let i=0;i<main.length;i++)main[i].setAttribute('d',serializePathPointsToSvgDCompactWithScratch(node.points,node.closed,node.subpaths,createPathPointsSvgSerializationScratch()));
  for(let i=0;i<hit.length;i++)hit[i].setAttribute('d',serializePathPointsToSvgDCompactWithScratch(node.points,node.closed,node.subpaths,createPathPointsSvgSerializationScratch()));
}
function applyAncestorTransforms(svg:SVGSVGElement,map:ReadonlyMap<string,DesignNode>,overrides?:Readonly<Record<string,PrototypeNodeOverride>>):void {
  const groups=svg.querySelectorAll<SVGGElement>('[data-folio-ancestor-transform-id]');
  for(let i=0;i<groups.length;i++){
    const group=groups[i],id=group.getAttribute('data-folio-ancestor-transform-id'),part=group.getAttribute('data-folio-ancestor-transform-part');
    if(!id||!part)continue;const node=map.get(id);if(!node)continue;let transform:string|undefined;
    if(part==='runtime')transform=resolveNodeRuntimeSvgTransform(node,overrides);
    else if(part==='tilt'&&node.type==='group'&&node.surface3d)transform=computeCanvasTiltTransformProps(node.surface3d,node.x+node.width/2,node.y+node.height/2)?.svgTransform;
    if(transform)group.setAttribute('transform',transform);else group.removeAttribute('transform');
  }
}
function bonePolygon(head:{x:number;y:number},tail:{x:number;y:number},invZoom:number):string {
  const dx=tail.x-head.x,dy=tail.y-head.y,len=Math.hypot(dx,dy);
  if(len<0.5){const r=4*invZoom;return `${head.x-r},${head.y} ${head.x},${head.y-r} ${head.x+r},${head.y} ${head.x},${head.y+r}`;}
  const ux=dx/len,uy=dy/len,nx=-uy,ny=ux,collar=Math.min(len*.24,Math.max(8*invZoom,len*.16)),half=Math.min(Math.max(4.5*invZoom,len*.085),11*invZoom),cx=head.x+ux*collar,cy=head.y+uy*collar;
  return `${head.x.toFixed(2)},${head.y.toFixed(2)} ${(cx+nx*half).toFixed(2)},${(cy+ny*half).toFixed(2)} ${tail.x.toFixed(2)},${tail.y.toFixed(2)} ${(cx-nx*half).toFixed(2)},${(cy-ny*half).toFixed(2)}`;
}
function applyRigFrame(svg:SVGSVGElement,doc:FolioDocument,rigs:DocumentRigsEvaluationResult|null):void {
  if(!rigs)return;const overlay=svg.querySelector<SVGGElement>('.canvas-bone-rig-overlay');if(!overlay)return;
  const invZoom=Math.max(.001,Number(overlay.getAttribute('data-folio-inv-zoom')??1)),rigById=new Map((doc.rigs??[]).map(rig=>[rig.id,rig])),byRig=new Map<string,Map<string,SVGElement>>();
  overlay.querySelectorAll<SVGElement>('[data-rig-id][data-bone-id]').forEach(el=>{
    const rigId=el.getAttribute('data-rig-id')!,boneId=el.getAttribute('data-bone-id')!,marker=el.matches('[data-bone-body="true"]')?'polygon':el.matches('[data-folio-bone-spine="true"]')?'spine':el.matches('[data-folio-bone-head="true"]')?'head':el.matches('[data-folio-bone-tail="true"]')?'tail':el.matches('[data-folio-bone-rotate="true"]')?'rotate':el.matches('[data-folio-bone-label="true"]')?'label':'';
    if(!marker)return;let map=byRig.get(rigId);if(!map){map=new Map();byRig.set(rigId,map);}map.set(`${boneId}:${marker}`,el);
  });
  for(const result of rigs.results){const rig=rigById.get(result.rigId),map=byRig.get(result.rigId);if(!rig||!map)continue;
    for(const bone of rig.bones){const evaluated=result.bonesById[bone.id];if(!evaluated)continue;const get=(p:string)=>map.get(`${bone.id}:${p}`),head={x:evaluated.headX,y:evaluated.headY},tail={x:evaluated.tailX,y:evaluated.tailY};
      const poly=get('polygon') as SVGPolygonElement|undefined;if(poly)poly.setAttribute('points',bonePolygon(head,tail,invZoom));
      const spine=get('spine') as SVGLineElement|undefined;if(spine){spine.setAttribute('x1',fmt(head.x));spine.setAttribute('y1',fmt(head.y));spine.setAttribute('x2',fmt(tail.x));spine.setAttribute('y2',fmt(tail.y));}
      get('head')?.setAttribute('transform',`translate(${fmt(head.x)}, ${fmt(head.y)})`);get('tail')?.setAttribute('transform',`translate(${fmt(tail.x)}, ${fmt(tail.y)})`);
      const rotate=get('rotate');if(rotate){const angle=evaluated.worldRotationDeg*Math.PI/180,offset=14*invZoom,hx=tail.x+Math.cos(angle)*offset,hy=tail.y+Math.sin(angle)*offset,line=rotate.querySelector('line');if(line){line.setAttribute('x1',fmt(tail.x));line.setAttribute('y1',fmt(tail.y));line.setAttribute('x2',fmt(hx));line.setAttribute('y2',fmt(hy));}const knob=rotate.querySelector<SVGCircleElement>('.canvas-bone-rotate-knob');if(knob){knob.setAttribute('cx',fmt(hx));knob.setAttribute('cy',fmt(hy));}}
      const label=get('label');if(label){label.setAttribute('transform',`translate(${fmt((head.x+tail.x)/2)}, ${fmt(Math.min(head.y,tail.y)-10*invZoom)})`);const text=label.querySelector('text');if(text)text.textContent=`${bone.name} · ${Math.round(evaluated.effectiveLength)}px · ${Math.round(evaluated.worldRotationDeg)}°`;}
      if(bone.parentBoneId){const parent=result.bonesById[bone.parentBoneId],connector=overlay.querySelector<SVGLineElement>(`[data-folio-bone-connector="${bone.id}"][data-rig-id="${rig.id}"]`);if(parent&&connector){const ratio=bone.attachRatio??1;connector.setAttribute('x1',fmt(parent.headX+(parent.tailX-parent.headX)*ratio));connector.setAttribute('y1',fmt(parent.headY+(parent.tailY-parent.headY)*ratio));connector.setAttribute('x2',fmt(evaluated.headX));connector.setAttribute('y2',fmt(evaluated.headY));}}
    }
  }
}
export function applyCanvasAnimationFrameToSvg(svg:SVGSVGElement|null,baseDocument:FolioDocument,frame:CanvasAnimationFrame,nodeOverrides?:Readonly<Record<string,PrototypeNodeOverride>>):void {
  if(!svg||frame.document.id!==baseDocument.id)return;
  const base=new Map(baseDocument.nodes.map(node=>[node.id,node])),evaluated=new Map(frame.document.nodes.map(node=>[node.id,node]));
  applyAncestorTransforms(svg,evaluated,nodeOverrides);
  const wrappers=new Map<string,SVGGElement>();svg.querySelectorAll<SVGGElement>('[data-node-id]').forEach(el=>{const id=el.getAttribute('data-node-id');if(id)wrappers.set(id,el);});
  for(const [id,next] of evaluated){const previous=base.get(id),wrapper=wrappers.get(id);if(!previous||!wrapper||previous.type!==next.type)continue;
    const visual=wrapper.classList.contains('canvas-node')?wrapper:wrapper.querySelector<SVGGElement>(':scope > .canvas-node')??wrapper.querySelector<SVGGElement>('.canvas-node');if(!visual)continue;
    const tilt=next.surface3d?computeCanvasTiltTransformProps(next.surface3d,next.x+next.width/2,next.y+next.height/2)?.svgTransform:undefined,effective=resolveNodeEffectiveSvgTransform(next,nodeOverrides,'',evaluated).svgTransform,adjustment=getGeometryAdjustment(previous,next),transform=[tilt,effective,adjustment].filter(Boolean).join(' ');
    if(transform)visual.setAttribute('transform',transform);else visual.removeAttribute('transform');
    if(next.opacity!==previous.opacity){if(Number.isFinite(next.opacity))visual.setAttribute('opacity',String(next.opacity));else visual.removeAttribute('opacity');}
    if(previous.type==='path'&&next.type==='path'&&isSimplePathGeometryUpdate(previous,next)&&(previous.points!==next.points||previous.subpaths!==next.subpaths||previous.closed!==next.closed))setPathGeometry(wrapper,next);
  }
  applyRigFrame(svg,frame.document,frame.rigs);
}
