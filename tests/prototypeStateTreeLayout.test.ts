import { describe, expect, it } from 'vitest';
import type { PrototypeScopeAST } from '../src/core/document/types';
import { layoutPrototypeStateTree } from '../src/app/workspace/prototypeStateTreeLayout';
const state=(id:string,parentStateId:string|null,x:number,y:number)=>({id,name:id,layer:id==='root'?'base' as const:'modifier' as const,propertyOverrides:{},addedNodeIds:[],parentStateId,graphPosition:{x,y}});
describe('Prototype tree Map layout',()=>{
 it('positions parents before children and preserves sibling separation',()=>{
  const scope={states:{root:state('root',null,900,900),alpha:state('alpha','root',0,0),beta:state('beta','root',0,0),leaf:state('leaf','alpha',0,0)}} as unknown as Pick<PrototypeScopeAST, 'states'>;
  const layout=layoutPrototypeStateTree(scope);
  expect(layout.root.x).toBeLessThan(layout.alpha.x);expect(layout.alpha.x).toBe(layout.beta.x);
  expect(layout.alpha.y).not.toBe(layout.beta.y);expect(layout.leaf.x).toBeGreaterThan(layout.alpha.x);
  expect(Object.keys(layout)).toHaveLength(4);
 });
 it('does not mutate source graph positions',()=>{
  const scope={states:{root:state('root',null,44,66)}} as unknown as Pick<PrototypeScopeAST, 'states'>;
  expect(layoutPrototypeStateTree(scope).root).toEqual({x:24,y:24});
  expect(scope.states.root.graphPosition).toEqual({x:44,y:66});
 });
});
