import { getProjectDesignTokens } from '../../../core/document/tokens';
import type {
  FolioPage,
  FolioProject,
  LogicGraph,
} from '../../../core/document/types';
import {
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
  createLogicVariable,
} from '../../../engines/prototype';
import { createLogicId } from './geometry';

export type LogicPresetId = 'click-counter' | 'toggle-visibility' | 'theme-switcher' | 'api-fetch-list' | 'character-controller';

export interface LogicPresetMeta {
  readonly id: LogicPresetId;
  readonly name: string;
  readonly description: string;
}

export const LOGIC_PRESETS: readonly LogicPresetMeta[] = Object.freeze([
  {
    id: 'click-counter',
    name: 'Click Counter & Live Caption',
    description: 'Uses On Click, Update State (Increment), Text, and Set Layer to update a live counter.',
  },
  {
    id: 'toggle-visibility',
    name: 'Toggle Layer Visibility',
    description: 'Uses On Click and Set Layer (Visible + Transition) to show or hide any target layer.',
  },
  {
    id: 'theme-switcher',
    name: 'Light / Dark Theme Switcher',
    description: 'Uses On Click, Toggle State, Branch, and System & Form (Set Theme) to switch themes.',
  },
  {
    id: 'api-fetch-list',
    name: 'API Fetch & List Flow',
    description: 'Uses On Lifecycle, HTTP Request, JSON Tool, List Processor, and Overlay & Toast.',
  },
  {
    id: 'character-controller',
    name: 'Character Controller · 2D',
    description: 'Creates Idle / Walk / Run left-right, Jump and Attack states, plus A/D, Shift, Space, F, G and local pointer tracking. Assign your own animation clips and rig constraints after insertion.',
  },
]);

/**
 * Generates a valid, ready-to-run LogicGraph preset bound to real layers and
 * themes in the active project page.
 */
export function createLogicPresetGraph(
  presetId: LogicPresetId,
  project: FolioProject,
  page: FolioPage,
): LogicGraph {
  if (presetId === 'character-controller') {
    throw new Error('Character Controller is a State Machine + Node Logic bundle; use createCharacterControllerPresetBundle.');
  }
  const firstInteractive =
    page.document.nodes.find((n) => n.type === 'rect' || n.type === 'frame' || n.type === 'ellipse')
    ?? page.document.nodes[0];
  const firstText = page.document.nodes.find((n) => n.type === 'text');
  const secondLayer =
    page.document.nodes.find((n) => n.id !== firstInteractive?.id)
    ?? firstInteractive;
  const tokens = getProjectDesignTokens(project);
  const lightTheme = tokens.themes[0]?.id ?? '';
  const darkTheme = tokens.themes[1]?.id ?? lightTheme;

  if (presetId === 'toggle-visibility') {
    const trigger = createLogicNode({
      id: createLogicId('lnode'),
      type: 'event.on-click',
      x: 48,
      y: 96,
      data: { targetNodeId: firstInteractive?.id ?? '', mode: 'click' },
    });
    const toggleVis = createLogicNode({
      id: createLogicId('lnode'),
      type: 'action.set-layer',
      x: 340,
      y: 96,
      data: { targetNodeId: secondLayer?.id ?? '', property: 'visible', visibleMode: 'toggle', transitionMs: 200 },
    });
    return createLogicGraph({
      id: createLogicId('lgraph'),
      name: 'Toggle Visibility',
      scope: 'page',
      targetId: page.id,
      nodes: [trigger, toggleVis],
      connections: [
        createLogicConnection({
          id: createLogicId('lconn'),
          sourceNodeId: trigger.id,
          sourcePortId: 'exec',
          targetNodeId: toggleVis.id,
          targetPortId: 'exec',
        }),
      ],
    });
  }

  if (presetId === 'theme-switcher') {
    const varDark = createLogicVariable({
      id: createLogicId('lvar'),
      name: 'isDarkTheme',
      valueType: 'boolean',
      initialValue: tokens.activeThemeId === darkTheme,
      scope: 'global',
      persist: 'local',
    });
    const trigger = createLogicNode({
      id: createLogicId('lnode'),
      type: 'event.on-click',
      x: 40,
      y: 88,
      data: { targetNodeId: firstInteractive?.id ?? '', mode: 'click' },
    });
    const toggle = createLogicNode({
      id: createLogicId('lnode'),
      type: 'state.toggle',
      x: 320,
      y: 88,
      data: { variableId: varDark.id },
    });
    const branch = createLogicNode({
      id: createLogicId('lnode'),
      type: 'logic.branch',
      x: 610,
      y: 88,
      data: { mode: 'if-else', condition: false },
    });
    const setDark = createLogicNode({
      id: createLogicId('lnode'),
      type: 'action.system-form',
      x: 900,
      y: 28,
      data: { action: 'set-theme', themeId: darkTheme },
    });
    const setLight = createLogicNode({
      id: createLogicId('lnode'),
      type: 'action.system-form',
      x: 900,
      y: 210,
      data: { action: 'set-theme', themeId: lightTheme },
    });
    return createLogicGraph({
      id: createLogicId('lgraph'),
      name: 'Theme Switcher',
      scope: 'page',
      targetId: page.id,
      variables: [varDark],
      nodes: [trigger, toggle, branch, setDark, setLight],
      connections: [
        createLogicConnection({
          id: createLogicId('lconn'),
          sourceNodeId: trigger.id,
          sourcePortId: 'exec',
          targetNodeId: toggle.id,
          targetPortId: 'exec',
        }),
        createLogicConnection({
          id: createLogicId('lconn'),
          sourceNodeId: toggle.id,
          sourcePortId: 'next',
          targetNodeId: branch.id,
          targetPortId: 'exec',
        }),
        createLogicConnection({
          id: createLogicId('lconn'),
          sourceNodeId: toggle.id,
          sourcePortId: 'result',
          targetNodeId: branch.id,
          targetPortId: 'condition',
        }),
        createLogicConnection({
          id: createLogicId('lconn'),
          sourceNodeId: branch.id,
          sourcePortId: 'true',
          targetNodeId: setDark.id,
          targetPortId: 'exec',
        }),
        createLogicConnection({
          id: createLogicId('lconn'),
          sourceNodeId: branch.id,
          sourcePortId: 'false',
          targetNodeId: setLight.id,
          targetPortId: 'exec',
        }),
      ],
    });
  }

  if (presetId === 'api-fetch-list') {
    const varItems = createLogicVariable({
      id: createLogicId('lvar'),
      name: 'items',
      valueType: 'list',
      initialValue: '[]',
      scope: 'local',
      persist: 'none',
    });
    const onLoad = createLogicNode({
      id: createLogicId('lnode'),
      type: 'event.on-lifecycle',
      x: 40,
      y: 96,
      data: { trigger: 'page-load', once: true },
    });
    const httpReq = createLogicNode({
      id: createLogicId('lnode'),
      type: 'network.http',
      x: 330,
      y: 72,
      data: { method: 'GET', url: '/items', useAuth: true, cache: 'default' },
    });
    const jsonPick = createLogicNode({
      id: createLogicId('lnode'),
      type: 'network.json',
      x: 630,
      y: 230,
      data: { mode: 'get-field', path: 'data.items' },
    });
    const saveState = createLogicNode({
      id: createLogicId('lnode'),
      type: 'state.update',
      x: 630,
      y: 44,
      data: { variableId: varItems.id, operation: 'set' },
    });
    const toast = createLogicNode({
      id: createLogicId('lnode'),
      type: 'action.overlay-toast',
      x: 930,
      y: 44,
      data: { mode: 'show-toast', message: 'Items synced!', tone: 'success' },
    });
    return createLogicGraph({
      id: createLogicId('lgraph'),
      name: 'API Fetch & Sync',
      scope: 'page',
      targetId: page.id,
      variables: [varItems],
      networkSettings: {
        baseUrl: 'https://api.example.com',
        globalHeaders: '{"Accept":"application/json"}',
        authSecretRef: '',
      },
      nodes: [onLoad, httpReq, jsonPick, saveState, toast],
      connections: [
        createLogicConnection({ id: createLogicId('lconn'), sourceNodeId: onLoad.id, sourcePortId: 'exec', targetNodeId: httpReq.id, targetPortId: 'exec' }),
        createLogicConnection({ id: createLogicId('lconn'), sourceNodeId: httpReq.id, sourcePortId: 'success', targetNodeId: saveState.id, targetPortId: 'exec' }),
        createLogicConnection({ id: createLogicId('lconn'), sourceNodeId: httpReq.id, sourcePortId: 'data', targetNodeId: jsonPick.id, targetPortId: 'input' }),
        createLogicConnection({ id: createLogicId('lconn'), sourceNodeId: jsonPick.id, sourcePortId: 'result', targetNodeId: saveState.id, targetPortId: 'value' }),
        createLogicConnection({ id: createLogicId('lconn'), sourceNodeId: saveState.id, sourcePortId: 'next', targetNodeId: toast.id, targetPortId: 'exec' }),
      ],
    });
  }

  // Default: click-counter
  const varCount = createLogicVariable({
    id: createLogicId('lvar'),
    name: 'counter',
    valueType: 'number',
    initialValue: 0,
    scope: 'local',
    persist: 'none',
  });
  const trigger = createLogicNode({
    id: createLogicId('lnode'),
    type: 'event.on-click',
    x: 40,
    y: 84,
    data: { targetNodeId: firstInteractive?.id ?? '', mode: 'click' },
  });
  const inc = createLogicNode({
    id: createLogicId('lnode'),
    type: 'state.update',
    x: 320,
    y: 64,
    data: { variableId: varCount.id, operation: 'increment', step: 1, min: 0, max: 999 },
  });
  const tpl = createLogicNode({
    id: createLogicId('lnode'),
    type: 'logic.text',
    x: 320,
    y: 236,
    data: { mode: 'template', template: 'Clicked {{counter}} times' },
  });
  const setText = createLogicNode({
    id: createLogicId('lnode'),
    type: 'action.set-layer',
    x: 620,
    y: 84,
    data: { targetNodeId: firstText?.id ?? '', property: 'text', text: '' },
  });
  return createLogicGraph({
    id: createLogicId('lgraph'),
    name: 'Click Counter',
    scope: 'page',
    targetId: page.id,
    variables: [varCount],
    nodes: [trigger, inc, tpl, setText],
    connections: [
      createLogicConnection({
        id: createLogicId('lconn'),
        sourceNodeId: trigger.id,
        sourcePortId: 'exec',
        targetNodeId: inc.id,
        targetPortId: 'exec',
      }),
      createLogicConnection({
        id: createLogicId('lconn'),
        sourceNodeId: inc.id,
        sourcePortId: 'next',
        targetNodeId: setText.id,
        targetPortId: 'exec',
      }),
      createLogicConnection({
        id: createLogicId('lconn'),
        sourceNodeId: tpl.id,
        sourcePortId: 'text',
        targetNodeId: setText.id,
        targetPortId: 'value',
      }),
    ],
  });
}
