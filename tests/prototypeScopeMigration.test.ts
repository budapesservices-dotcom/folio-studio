import { describe, expect, it } from 'vitest';
import type { PrototypeScopeAST } from '../src/core/document/types';
import { getPrototypeStateSubtreeIds, normalizePrototypeScopeV2 } from '../src/core/document/prototypeScopeMigration';

const state=(id:string)=>({id,name:id,layer:id==='root'?'base' as const:'modifier' as const,propertyOverrides:{},addedNodeIds:[],graphPosition:{x:0,y:0}});
const edge=(id:string,sourceStateId:string,targetStateId:string)=>({id,sourceStateId,targetStateId,trigger:{type:'click' as const},action:{type:'setState' as const,targetStateId},motion:{easing:'linear',durationMs:100}});

describe('Prototype Scope v1 → v2 read-time normalization',()=>{
 it('infers only a unique incoming setState source and leaves ambiguous targets at root',()=>{
  const scope={
   schemaVersion:1,scopeId:'page:home',scopeKind:'page',initialStateId:'root',
   states:{root:state('root'),other:state('other'),child:state('child'),ambiguous:state('ambiguous')},
   transitions:{
    edge1:edge('edge1','root','child'),
    edge2:edge('edge2','root','ambiguous'),
    edge3:edge('edge3','other','ambiguous'),
   },
  } as unknown as PrototypeScopeAST;
  const normalized=normalizePrototypeScopeV2(scope);
  expect(normalized.schemaVersion).toBe(2);
  expect(normalized.states.root.parentStateId).toBeNull();
  expect(normalized.states.child.parentStateId).toBe('root');
  expect(normalized.states.ambiguous.parentStateId).toBeNull();
  expect(normalized.transitions).toEqual(scope.transitions);
  expect(scope.schemaVersion).toBe(1);
  expect(Object.hasOwn(scope.states.child,'parentStateId')).toBe(false);
 });
 it('breaks cycles deterministically without changing transition records',()=>{
  const scope={
   schemaVersion:1,scopeId:'page:home',scopeKind:'page',initialStateId:'root',
   states:{root:state('root'),a:state('a'),b:state('b')},
   transitions:{ab:edge('ab','a','b'),ba:edge('ba','b','a')},
  } as unknown as PrototypeScopeAST;
  const normalized=normalizePrototypeScopeV2(scope);
  expect(normalized.states.a.parentStateId).toBeNull();
  expect(normalized.states.b.parentStateId).toBeNull();
  expect(normalized.transitions).toEqual(scope.transitions);
 });
 it('collects the structural subtree without following behavior edges',()=>{
  const scope={
   states:{
    root:{...state('root'),parentStateId:null},
    child:{...state('child'),parentStateId:'root'},
    leaf:{...state('leaf'),parentStateId:'child'},
    unrelated:{...state('unrelated'),parentStateId:null},
   },
  } as unknown as PrototypeScopeAST;
  expect(getPrototypeStateSubtreeIds(scope,'root')).toEqual(['root','child','leaf']);
  expect(getPrototypeStateSubtreeIds(scope,'unknown')).toEqual([]);
 });
});
