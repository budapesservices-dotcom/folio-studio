import { describe, expect, it } from 'vitest';
import type { FolioDocument } from '../src/core/document/types';
import type { CanvasAnimationFrame } from '../src/engines/canvas/animationFrameBridge';
import { clearCanvasAnimationFrameInstanceOverrides, getCanvasAnimationFrameScopeKey, publishCanvasAnimationFrame, publishCanvasAnimationFrameForInstance, subscribeCanvasAnimationFrame } from '../src/engines/canvas/animationFrameBridge';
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
  it('composes Node Logic overrides over the active scene frame without replacing its document or rigs', () => {
    const scope = getCanvasAnimationFrameScopeKey('main', 'doc-node-logic');
    const motion = { document: { id: 'doc-node-logic' } as FolioDocument, rigs: null };
    const stateMachine = { document: { id: 'doc-node-logic' } as FolioDocument, rigs: null };
    const nodeOverrides = {
      'node-a': {
        transformChannels: {
          translateX: 18,
          translateY: 0,
          rotate: 0,
          scaleX: 1,
          scaleY: 1,
          uniformScale: true,
        },
      },
    };
    const nodeLogic = {
      document: { id: 'doc-node-logic' } as FolioDocument,
      rigs: null,
      animationTimeMs: 0,
      nodeOverrides,
      nodeLogicActive: true,
    };
    const received: Array<CanvasAnimationFrame | null> = [];
    const stop = subscribeCanvasAnimationFrame(scope, (value) => received.push(value));
    publishCanvasAnimationFrame(scope, 'motion', motion);
    publishCanvasAnimationFrame(scope, 'state-machine', stateMachine);
    publishCanvasAnimationFrame(scope, 'node-logic', nodeLogic);
    publishCanvasAnimationFrame(scope, 'node-logic', null);
    stop();

    expect(received[3]).toMatchObject({
      document: stateMachine.document,
      rigs: stateMachine.rigs,
      nodeOverrides,
      nodeLogicActive: true,
    });
    expect(received[4]).toBe(stateMachine);
  });

  it('composes Prototype transition overrides over active scene and Node Logic frames without replacing document or rigs', () => {
    const scope = getCanvasAnimationFrameScopeKey('main', 'doc-prototype-overlay');
    const motion = {
      document: { id: 'doc-prototype-overlay' } as FolioDocument,
      rigs: null,
      nodeOverrides: { 'motion-node': { opacity: 0.7 } },
    };
    const nodeLogic = {
      document: { id: 'doc-prototype-overlay' } as FolioDocument,
      rigs: null,
      nodeOverrides: { 'logic-node': { opacity: 0.4 } },
      nodeLogicActive: true,
    };
    const prototype = {
      document: { id: 'doc-prototype-overlay' } as FolioDocument,
      rigs: null,
      nodeOverrides: {
        'logic-node': { opacity: 0.9 },
        'prototype-node': { opacity: 0.6 },
      },
    };
    const received: Array<CanvasAnimationFrame | null> = [];
    const stop = subscribeCanvasAnimationFrame(scope, (value) => received.push(value));
    publishCanvasAnimationFrame(scope, 'motion', motion);
    publishCanvasAnimationFrame(scope, 'node-logic', nodeLogic);
    publishCanvasAnimationFrame(scope, 'prototype', prototype);
    publishCanvasAnimationFrame(scope, 'prototype', null);
    stop();

    expect(received[3]).toMatchObject({
      document: motion.document,
      rigs: motion.rigs,
      nodeLogicActive: true,
      nodeOverrides: {
        'logic-node': { opacity: 0.9 },
        'prototype-node': { opacity: 0.6 },
      },
    });
    expect(received[4]).toMatchObject({
      document: motion.document,
      nodeOverrides: {
        'logic-node': { opacity: 0.4 },
      },
    });
  });

  it('delivers Node Logic override frames when no scene animation owns the scope', () => {
    const scope = getCanvasAnimationFrameScopeKey('component', 'doc-node-logic-only');
    const frame = {
      document: { id: 'doc-node-logic-only' } as FolioDocument,
      rigs: null,
      animationTimeMs: 0,
      nodeOverrides: { 'node-a': { opacity: 0.4 } },
      nodeLogicActive: true,
    };
    const received: Array<CanvasAnimationFrame | null> = [];
    const stop = subscribeCanvasAnimationFrame(scope, (value) => received.push(value));
    publishCanvasAnimationFrame(scope, 'node-logic', frame);
    publishCanvasAnimationFrame(scope, 'node-logic', null);
    stop();
    expect(received).toEqual([null, frame, null]);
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


describe('Canvas animation frame bridge — Component Instance isolation', () => {
  it('updates and clears one Prototype follower without replacing sibling instances', () => {
    const scope = getCanvasAnimationFrameScopeKey('main', 'doc-prototype-follow');
    const document = { id: 'doc-prototype-follow' } as FolioDocument;
    const received: Array<CanvasAnimationFrame | null> = [];
    const stop = subscribeCanvasAnimationFrame(scope, (frame) => received.push(frame));
    const publish = (instancePath: string, x: number) => {
      publishCanvasAnimationFrameForInstance(
        scope,
        instancePath,
        {
          document,
          rigs: null,
          nodeOverrides: {
            [instancePath + '__indicator']: { visible: true, x, y: 0, width: 20, height: 10 },
          },
        },
        'prototype-follow',
      );
    };

    publish('page:home/hero-a', 10);
    publish('page:home/hero-b', 30);
    expect(received.at(-1)?.nodeOverrides).toMatchObject({
      'page:home/hero-a__indicator': { x: 10 },
      'page:home/hero-b__indicator': { x: 30 },
    });

    publish('page:home/hero-a', 15);
    expect(received.at(-1)?.nodeOverrides).toMatchObject({
      'page:home/hero-a__indicator': { x: 15 },
      'page:home/hero-b__indicator': { x: 30 },
    });

    clearCanvasAnimationFrameInstanceOverrides(scope, 'page:home/hero-a', 'prototype-follow');
    expect(received.at(-1)?.nodeOverrides).toEqual({
      'page:home/hero-b__indicator': { visible: true, x: 30, y: 0, width: 20, height: 10 },
    });
    clearCanvasAnimationFrameInstanceOverrides(scope, 'page:home/hero-b', 'prototype-follow');
    expect(received.at(-1)).toBeNull();
    stop();
  });
  
  it('preserves nested child slices when a parent or the root follower updates and clears', () => {
    const scope = getCanvasAnimationFrameScopeKey('main', 'doc-prototype-follow-nested');
    const document = { id: 'doc-prototype-follow-nested' } as FolioDocument;
    const received: Array<CanvasAnimationFrame | null> = [];
    const stop = subscribeCanvasAnimationFrame(scope, (frame) => received.push(frame));
    const parentPath = 'page:home/hero';
    const childPath = parentPath + '__nested';

    const publishInstance = (instancePath: string, x: number) => {
      publishCanvasAnimationFrameForInstance(
        scope,
        instancePath,
        {
          document,
          rigs: null,
          nodeOverrides: {
            [instancePath + '__indicator']: { visible: true, x, y: 0, width: 20, height: 10 },
          },
        },
        'prototype-follow',
      );
    };

    const rootFrame = (x: number): CanvasAnimationFrame => ({
      document,
      rigs: null,
      nodeOverrides: {
        'page-indicator': { visible: true, x, y: 0, width: 24, height: 12 },
      },
    });

    publishCanvasAnimationFrame(scope, 'prototype-follow', rootFrame(5));
    publishInstance(parentPath, 10);
    publishInstance(childPath, 30);
    expect(received.at(-1)?.nodeOverrides).toMatchObject({
      'page-indicator': { x: 5 },
      [parentPath + '__indicator']: { x: 10 },
      [childPath + '__indicator']: { x: 30 },
    });

    publishInstance(parentPath, 15);
    expect(received.at(-1)?.nodeOverrides).toMatchObject({
      'page-indicator': { x: 5 },
      [parentPath + '__indicator']: { x: 15 },
      [childPath + '__indicator']: { x: 30 },
    });

    clearCanvasAnimationFrameInstanceOverrides(scope, parentPath, 'prototype-follow');
    expect(received.at(-1)?.nodeOverrides).toMatchObject({
      'page-indicator': { x: 5 },
      [childPath + '__indicator']: { x: 30 },
    });

    publishCanvasAnimationFrame(scope, 'prototype-follow', null);
    expect(received.at(-1)?.nodeOverrides).toEqual({
      [childPath + '__indicator']: { visible: true, x: 30, y: 0, width: 20, height: 10 },
    });

    clearCanvasAnimationFrameInstanceOverrides(scope, childPath, 'prototype-follow');
    expect(received.at(-1)).toBeNull();
    stop();
  });

});
