import type { PrototypeScopeAST } from '../../core/document/types';
export interface PrototypeTreePosition { x: number; y: number }
export function layoutPrototypeStateTree(
  scope: Pick<PrototypeScopeAST, 'states'>,
  options: { columnGap?: number; rowGap?: number; originX?: number; originY?: number } = {},
): Record<string, PrototypeTreePosition> {
  const columnGap = Math.max(220, options.columnGap ?? 340);
  const rowGap = Math.max(100, options.rowGap ?? 150);
  const originX = options.originX ?? 24, originY = options.originY ?? 24;
  const ids = Object.keys(scope.states).sort((a,b)=>a.localeCompare(b));
  const children = new Map<string,string[]>(), roots:string[]=[];
  for(const id of ids){
    const parent=scope.states[id].parentStateId??null;
    if(parent&&Object.hasOwn(scope.states,parent)){const list=children.get(parent)??[];list.push(id);children.set(parent,list);}
    else roots.push(id);
  }
  for(const list of children.values())list.sort((a,b)=>a.localeCompare(b));
  const positions:Record<string,PrototypeTreePosition>={},visited=new Set<string>();
  let nextY=originY;
  const visit=(id:string,depth:number):number=>{
    if(visited.has(id))return nextY;
    visited.add(id);
    const childIds=children.get(id)??[];
    if(childIds.length===0){const y=nextY;nextY+=rowGap;positions[id]={x:originX+depth*columnGap,y};return y;}
    const ys=childIds.map(child=>visit(child,depth+1));
    const y=ys.reduce((sum,value)=>sum+value,0)/ys.length;
    positions[id]={x:originX+depth*columnGap,y};return y;
  };
  roots.forEach((id,index)=>{if(index>0)nextY+=rowGap*.35;visit(id,0);});
  for(const id of ids){if(!visited.has(id)){positions[id]={x:originX,y:nextY};nextY+=rowGap;}}
  return positions;
}
