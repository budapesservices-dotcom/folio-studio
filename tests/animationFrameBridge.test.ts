import { describe, expect, it } from 'vitest';
import type { FolioDocument } from '../src/core/document/types';
import type { CanvasAnimationFrame } from '../src/engines/canvas/animationFrameBridge';
import { getCanvasAnimationFrameScopeKey, publishCanvasAnimationFrame, subscribeCanvasAnimationFrame } from '../src/engines/canvas/animationFrameBridge';
describe('Canvas animation frame bridge',()=>{
  it('delivers frame values without a component state update',()=>{
    const scope=getCanvasAnimationFrameScopeKey('main','doc-a'),frame={document:{id:'doc-a'} as FolioDocument,rigs:null},received:Array<CanvasAnimationFrame|null>=[];
    const stop=subscribeCanvasAnimationFrame(scope,value=>received.push(value));publishCanvasAnimationFrame(scope,'motion',frame);publishCanvasAnimationFrame(scope,'motion',null);stop();
    expect(received).toEqual([null,frame,null]);
  });
  it('gives State Machine frames priority and reveals Motion again when it stops',()=>{
    const scope=getCanvasAnimationFrameScopeKey('component','doc-b'),motion={document:{id:'doc-b'} as FolioDocument,rigs:null},stateMachine={document:{id:'doc-b'} as FolioDocument,rigs:null},received:Array<CanvasAnimationFrame|null>=[];
    const stop=subscribeCanvasAnimationFrame(scope,value=>received.push(value));publishCanvasAnimationFrame(scope,'motion',motion);publishCanvasAnimationFrame(scope,'state-machine',stateMachine);publishCanvasAnimationFrame(scope,'state-machine',null);stop();
    expect(received).toEqual([null,motion,stateMachine,motion]);
  });
  it('keeps embedded component frames below Motion and State Machine frames',()=> {
    const scope=getCanvasAnimationFrameScopeKey('main','doc-c'),component={document:{id:'doc-c'} as FolioDocument,rigs:null,animationTimeMs:32},motion={document:{id:'doc-c'} as FolioDocument,rigs:null},stateMachine={document:{id:'doc-c'} as FolioDocument,rigs:null},received:Array<CanvasAnimationFrame|null>=[];
    const stop=subscribeCanvasAnimationFrame(scope,value=>received.push(value));
    const componentNext={...component,animationTimeMs:48};
    publishCanvasAnimationFrame(scope,'component',component);
    publishCanvasAnimationFrame(scope,'motion',motion);
    publishCanvasAnimationFrame(scope,'state-machine',stateMachine);
    publishCanvasAnimationFrame(scope,'component',componentNext);
    publishCanvasAnimationFrame(scope,'motion',null);
    publishCanvasAnimationFrame(scope,'state-machine',null);
    publishCanvasAnimationFrame(scope,'component',null);
    stop();
    expect(received).toEqual([
      null,
      component,
      {...motion,animationTimeMs:32},
      {...stateMachine,animationTimeMs:32},
      {...stateMachine,animationTimeMs:48},
      {...stateMachine,animationTimeMs:48},
      componentNext,
      null,
    ]);
  });

});
