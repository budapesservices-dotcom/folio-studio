import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import type { FolioProject, PrototypeStateDef } from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import {
  isPrototypeActiveTargetBinding,
  isPrototypeFollowActiveTargetConfig,
  isPrototypeMouseTrackingConfig,
  isPrototypeParentScopeInheritance,
} from '../src/core/document/validation/prototype';

const timestamp = '2026-12-24T00:00:00.000Z';

function state(id: string, layer: 'base' | 'modifier' = 'base'): PrototypeStateDef {
  return {
    id,
    name: id,
    layer,
    propertyOverrides: {},
    addedNodeIds: [],
    graphPosition: { x: 0, y: 0 },
  };
}

function fixture(): FolioProject {
  const project = createInitialProject('Prototype Canvas Phase 3 AST');
  const target = { ...createRectNode(), id: 'nav-home' };
  const indicator = { ...createRectNode(), id: 'nav-indicator' };
  const page = project.pages[0];
  project.pages = [{
    ...page,
    id: 'page-phase3',
    route: '/',
    document: { ...page.document, id: 'page-phase3-document', nodes: [target, indicator] },
    prototypeScope: {
      schemaVersion: 1,
      scopeId: 'page:page-phase3',
      scopeKind: 'page',
      initialStateId: 'idle',
      states: {
        idle: state('idle'),
        active: { ...state('active', 'modifier'), activeTargetNodeId: 'nav-home' },
      },
      transitions: {},
      followActiveTarget: {
        fallbackTargetNodeId: 'nav-home',
        motion: { easing: 'ease-out', durationMs: 180 },
      },
      mouseTracking: {
        coordinateSpace: 'container',
        normalization: 'signed',
        deadzone: 0.04,
        hysteresis: { enter: 0.18, exit: 0.09 },
        idleTimeoutMs: 800,
        idleDecayMs: 320,
        smoothing: 0.22,
      },
    },
  }];
  project.activePageId = 'page-phase3';
  const componentNode = { ...createRectNode(), id: 'component-master-node' };
  project.components = [{
    id: 'component-child',
    name: 'Child',
    createdAt: timestamp,
    updatedAt: timestamp,
    document: { ...page.document, id: 'component-child-document', nodes: [componentNode] },
    prototypeScope: {
      schemaVersion: 1,
      scopeId: 'component:component-child',
      scopeKind: 'component',
      initialStateId: 'idle',
      states: { idle: state('idle'), active: state('active', 'modifier') },
      transitions: {},
      parentInheritance: {
        source: 'immediate-parent',
        inheritActiveState: true,
        stateMap: { expanded: 'active' },
        channels: ['pointer.nx'],
        precedence: 'local-wins',
      },
    },
  }];
  return project;
}

describe('Prototype Canvas Phase 3 AST contracts', () => {
  it('accepts optional Follow Active Target and mouse channels while preserving pill-less mode', () => {
    const project = fixture();
    expect(validateProject(project).ok).toBe(true);

    const scope = project.pages[0].prototypeScope!;
    expect(scope.followActiveTarget?.indicatorNodeId).toBeUndefined();
    expect(scope.states.active.activeTargetNodeId).toBe('nav-home');
    expect(project.pages[0].document.nodes).toHaveLength(2);
  });

  it('rejects dangling active target, follower indicator, and fallback node references', () => {
    const project = fixture();
    const scope = project.pages[0].prototypeScope!;
    project.pages[0].prototypeScope = {
      ...scope,
      states: { ...scope.states, active: { ...scope.states.active, activeTargetNodeId: 'deleted-node' } },
    };
    expect(validateProject(project).ok).toBe(false);

    project.pages[0].prototypeScope = {
      ...scope,
      followActiveTarget: {
        indicatorNodeId: 'deleted-indicator',
        motion: { easing: 'linear', durationMs: 120 },
      },
    };
    expect(validateProject(project).ok).toBe(false);

    project.pages[0].prototypeScope = {
      ...scope,
      followActiveTarget: {
        fallbackTargetNodeId: 'deleted-fallback',
        motion: { easing: 'linear', durationMs: 120 },
      },
    };
    expect(validateProject(project).ok).toBe(false);
  });

  it('accepts universal follower geometry while keeping legacy matchBounds configs valid', () => {
    const legacy = {
      fallbackTargetNodeId: 'nav-home',
      motion: { easing: 'ease-out', durationMs: 180 },
    };
    expect(isPrototypeFollowActiveTargetConfig(legacy)).toBe(true);
    expect(isPrototypeFollowActiveTargetConfig({
      indicatorNodeId: 'nav-indicator',
      fallbackTargetNodeId: 'nav-home',
      followAxis: 'x',
      anchorX: 'center',
      anchorY: 'end',
      widthMode: 'fixed',
      heightMode: 'fixed',
      fixedWidth: 24,
      fixedHeight: 20,
      offsetX: 3,
      offsetY: -2,
      matchBorderRadius: false,
      motion: { easing: 'ease-out', durationMs: 180 },
    })).toBe(true);
    expect(isPrototypeFollowActiveTargetConfig({
      followAxis: 'diagonal',
      motion: { easing: 'linear', durationMs: 100 },
    })).toBe(false);
    expect(isPrototypeFollowActiveTargetConfig({
      widthMode: 'fixed',
      fixedWidth: Number.POSITIVE_INFINITY,
      motion: { easing: 'linear', durationMs: 100 },
    })).toBe(false);
  });

  it('validates item-to-state bindings and rejects missing or duplicate references', () => {
    const project = fixture();
    const page = project.pages[0];
    const scope = page.prototypeScope!;
    const binding = { itemNodeId: 'nav-home', targetStateId: 'active', trigger: 'click' as const };
    expect(isPrototypeActiveTargetBinding(binding)).toBe(true);
    page.prototypeScope = { ...scope, activeTargetBindings: [binding] };
    expect(validateProject(project).ok).toBe(true);

    page.prototypeScope = { ...scope, activeTargetBindings: [binding, binding] };
    expect(validateProject(project).ok).toBe(false);

    page.prototypeScope = {
      ...scope,
      activeTargetBindings: [{ itemNodeId: 'missing-item', targetStateId: 'active' }],
    };
    expect(validateProject(project).ok).toBe(false);

    page.prototypeScope = {
      ...scope,
      activeTargetBindings: [{ itemNodeId: 'nav-home', targetStateId: 'missing-state' }],
    };
    expect(validateProject(project).ok).toBe(false);
  });

  it('requires a bounded mouse configuration with a real hysteresis band and deadzone', () => {
    const valid = {
      coordinateSpace: 'container',
      normalization: 'signed',
      deadzone: 0.04,
      hysteresis: { enter: 0.18, exit: 0.09 },
      idleTimeoutMs: 800,
      idleDecayMs: 320,
      smoothing: 0.22,
    };
    expect(isPrototypeMouseTrackingConfig(valid)).toBe(true);
    expect(isPrototypeMouseTrackingConfig({
      ...valid, hysteresis: { enter: 0.12, exit: 0.12 },
    })).toBe(false);
    expect(isPrototypeMouseTrackingConfig({
      ...valid, deadzone: 0.2, hysteresis: { enter: 0.18, exit: 0.09 },
    })).toBe(false);
    expect(isPrototypeMouseTrackingConfig({
      ...valid, idleDecayMs: Number.POSITIVE_INFINITY,
    })).toBe(false);
  });

  it('accepts explicit immediate-parent inheritance only for component scopes', () => {
    const project = fixture();
    expect(isPrototypeParentScopeInheritance(project.components[0].prototypeScope?.parentInheritance)).toBe(true);
    expect(validateProject(project).ok).toBe(true);

    const pageScope = project.pages[0].prototypeScope!;
    project.pages[0].prototypeScope = {
      ...pageScope,
      parentInheritance: {
        source: 'immediate-parent',
        inheritActiveState: true,
        channels: [],
        precedence: 'local-wins',
      },
    };
    expect(validateProject(project).ok).toBe(false);
  });

  it('rejects an inheritance state map that points to a missing child state', () => {
    const project = fixture();
    const component = project.components[0];
    component.prototypeScope = {
      ...component.prototypeScope!,
      parentInheritance: {
        source: 'immediate-parent',
        inheritActiveState: true,
        stateMap: { expanded: 'missing-child-state' },
        channels: ['pointer.nx'],
        precedence: 'local-wins',
      },
    };
    expect(validateProject(project).ok).toBe(false);
  });

  it('rejects animation bindings whose State Machine reference is missing in the .flop project', () => {
    const project = fixture();
    const scope = project.pages[0].prototypeScope!;
    project.pages[0].prototypeScope = {
      ...scope,
      animationBindings: {
        missing: {
          id: 'missing',
          stateMachineId: 'missing-machine',
          facial: { expression: 'happy', channels: { eyeLookX: 0.5 } },
          rigId: 'missing-rig',
        },
      },
    };
    expect(validateProject(project)).toMatchObject({ ok: false });
  });
});
