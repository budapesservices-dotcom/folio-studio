import { NumericInput } from '../../NumericInput';
import type { JSX } from 'preact';
import type { DesignNode } from '../../../../core/document/types';
import {
  resolveAstNodeById,
  type PipelineOriginChildRef,
} from '../../../../engines/prototype';
import { renderScopedDataPicker } from '../shared/sharedControls';
import type { NodeLogicFieldContext } from '../shared/types';
import { renderSetLayerActionFields } from './setLayerActionFields';

/**
 * Scoped Pipeline target selector: defaults to `Inherit from Pipeline`
 * (allowing Origin or any direct/nested Child of an upstream Group/Component)
 * with an explicit `Override Target` toggle for manual layer selection.
 */
function renderPipelineTargetField(
  ctx: NodeLogicFieldContext,
  label: string,
  overrideCandidates: readonly DesignNode[],
): JSX.Element {
  const { node, targetNodeId, targetMode, pipelineChildId, upstreamOrigins, onUpdateNodeData } = ctx;
  const primaryOrigin = upstreamOrigins[0] ?? null;
  const allChildren: PipelineOriginChildRef[] = [];
  const seenChildIds = new Set<string>();
  for (const origin of upstreamOrigins) {
    for (const child of origin.children ?? []) {
      if (seenChildIds.has(child.id)) continue;
      seenChildIds.add(child.id);
      allChildren.push(child);
    }
  }
  const missingSavedChild =
    pipelineChildId !== '' && !seenChildIds.has(pipelineChildId);

  return (
    <div class="nl-pipeline-target-box" data-testid="nl-pipeline-target-box">
      <div class="nl-field">
        <span>Target resolution</span>
        <div class="nl-target-mode-toggle" role="group" aria-label="Target resolution mode">
          <button
            type="button"
            class={`nl-target-mode-btn ${targetMode === 'pipeline' ? 'is-active' : ''}`}
            aria-pressed={targetMode === 'pipeline'}
            title="Inherit from Pipeline"
            onClick={() => onUpdateNodeData(node.id, { targetMode: 'pipeline' })}
          >
            Inherit Pipeline
          </button>
          <button
            type="button"
            class={`nl-target-mode-btn ${targetMode === 'override' ? 'is-active' : ''}`}
            aria-pressed={targetMode === 'override'}
            title="Override Target"
            onClick={() => onUpdateNodeData(node.id, { targetMode: 'override' })}
          >
            Override Target
          </button>
        </div>
      </div>

      {targetMode === 'pipeline' ? (
        primaryOrigin ? (
          <>
            <div class="nl-pipeline-origin-chip">
              <strong>Origin: {primaryOrigin.name}</strong>
              <span>
                {primaryOrigin.type}
                {allChildren.length > 0 ? ` · ${allChildren.length} children` : ''}
                {upstreamOrigins.length > 1 ? ` · +${upstreamOrigins.length - 1} more` : ''}
              </span>
            </div>
            <label class="nl-field">
              <span>Pipeline layer (Origin or Child)</span>
              <select
                class={`select-field ${missingSavedChild ? 'is-disconnected' : ''}`}
                aria-label="Pipeline target layer"
                value={pipelineChildId}
                onChange={(event) =>
                  onUpdateNodeData(node.id, { pipelineChildId: event.currentTarget.value })
                }
              >
                <option value="">
                  Origin · {primaryOrigin.name} ({primaryOrigin.type})
                </option>
                {allChildren.map((child) => (
                  <option key={child.id} value={child.id}>
                    Child · {child.name} ({child.type})
                  </option>
                ))}
                {missingSavedChild && (
                  <option value={pipelineChildId}>
                    ⚠ Missing child ({pipelineChildId})
                  </option>
                )}
              </select>
            </label>
          </>
        ) : (
          <div class="nl-pipeline-origin-chip is-disconnected">
            <strong>No upstream pipeline origin</strong>
            <span>
              Connect an upstream Event (e.g. On Click) or switch to Override Target.
            </span>
          </div>
        )
      ) : (
        <label class="nl-field">
          <span>{label}</span>
          <select
            class="select-field"
            value={targetNodeId}
            onChange={(event) => onUpdateNodeData(node.id, { targetNodeId: event.currentTarget.value })}
          >
            <option value="">Select layer…</option>
            {overrideCandidates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.type})
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

export function renderActionNodeFields(ctx: NodeLogicFieldContext): JSX.Element | null {
  const {
    node,
    graph,
    scopedAstNodes,
    components,
    pages,
    themes,
    animations,
    targetNodeId,
    targetMode,
    pipelineChildId,
    astNodesById,
    componentsById,
    upstreamOrigins,
    textNodes,
    fillableNodes,
    instanceNodes,
    onUpdateNodeData,
  } = ctx;

  switch (node.type) {
    case 'action.set-layer':
      return renderSetLayerActionFields(ctx);

    case 'action.set-variant': {
      const SELF_TARGET_OPTION = '__this_component__';
      const isComponentScope = graph?.scope === 'component';
      const ownerComponent = isComponentScope && graph?.targetId
        ? components.find((comp) => comp.id === graph.targetId)
        : undefined;
      const trimmedTargetId = targetNodeId.trim();
      const directResolved = trimmedTargetId
        ? resolveAstNodeById(trimmedTargetId, astNodesById, componentsById)
        : undefined;
      const directInstance =
        directResolved && directResolved.type === 'component-instance'
          ? directResolved
          : instanceNodes.find((item) => item.id === trimmedTargetId);

      // In Component Master graphs, default/empty target (or legacy pipeline from an internal non-instance layer)
      // resolves to This Component (Current Component Instance) rather than any plain shape.
      const isTargetingSelf = Boolean(
        isComponentScope
        && ownerComponent
        && (
          (targetMode !== 'pipeline' && (!trimmedTargetId || trimmedTargetId === ownerComponent.id))
          || (targetMode === 'pipeline' && !directInstance)
        ),
      );

      // In Page/Project graphs, only allow Component Instances (never plain shapes/groups).
      const upstreamInstanceId =
        targetMode === 'pipeline'
          ? (pipelineChildId || upstreamOrigins[0]?.layerId || '')
          : '';
      const upstreamResolved = upstreamInstanceId
        ? resolveAstNodeById(upstreamInstanceId, astNodesById, componentsById)
        : undefined;
      const upstreamInstance =
        upstreamResolved && upstreamResolved.type === 'component-instance'
          ? upstreamResolved
          : instanceNodes.find((item) => item.id === upstreamInstanceId);

      const targetInstance = isTargetingSelf
        ? undefined
        : directInstance ?? (!isComponentScope ? upstreamInstance : undefined);

      const master = isTargetingSelf
        ? ownerComponent
        : targetInstance
          ? components.find((comp) => comp.id === targetInstance.componentId)
          : undefined;

      const axes = master?.variants ?? [];
      const axisId = typeof node.data.axisId === 'string' ? node.data.axisId : '';
      const selectedAxis = axes.find((axis) => axis.id === axisId);
      const optionId = typeof node.data.optionId === 'string' ? node.data.optionId : '';

      const selectValue = isTargetingSelf
        ? SELF_TARGET_OPTION
        : targetInstance
          ? targetInstance.id
          : '';

      const eventOriginSummary = upstreamOrigins
        .map((origin) => origin.name)
        .filter((name, idx, arr) => Boolean(name) && arr.indexOf(name) === idx)
        .join(', ');

      return (
        <>
          <label class="nl-field">
            <span>Variant target (Component Instance)</span>
            <select
              class="select-field"
              aria-label="Variant target component instance"
              data-testid="nl-set-variant-target-select"
              value={selectValue}
              onChange={(event) => {
                const nextValue = event.currentTarget.value;
                if (nextValue === SELF_TARGET_OPTION) {
                  const firstAxis = ownerComponent?.variants?.find((a) => a.options.length > 0);
                  const keepAxis = ownerComponent?.variants?.find((a) => a.id === axisId);
                  onUpdateNodeData(node.id, {
                    targetMode: 'override',
                    targetNodeId: '',
                    pipelineChildId: '',
                    ...(keepAxis
                      ? {}
                      : {
                          axisId: firstAxis?.id ?? '',
                          optionId: firstAxis?.options[0]?.id ?? '',
                        }),
                  });
                  return;
                }
                const nextInst = instanceNodes.find((item) => item.id === nextValue);
                const nextComp = nextInst
                  ? components.find((comp) => comp.id === nextInst.componentId)
                  : undefined;
                const firstAxis = nextComp?.variants?.find((a) => a.options.length > 0);
                const keepAxis = nextComp?.variants?.find((a) => a.id === axisId);
                onUpdateNodeData(node.id, {
                  targetMode: 'override',
                  targetNodeId: nextValue,
                  pipelineChildId: '',
                  ...(keepAxis
                    ? {}
                    : {
                        axisId: firstAxis?.id ?? '',
                        optionId: firstAxis?.options[0]?.id ?? '',
                      }),
                });
              }}
            >
              {!isComponentScope && <option value="">Select component instance…</option>}
              {isComponentScope && ownerComponent && (
                <option value={SELF_TARGET_OPTION}>
                  This Component ({ownerComponent.name} — Current Instance)
                </option>
              )}
              {instanceNodes.map((inst) => {
                const instMaster = components.find((comp) => comp.id === inst.componentId);
                return (
                  <option key={inst.id} value={inst.id}>
                    {isComponentScope ? `Nested: ${inst.name}` : inst.name}
                    {instMaster ? ` (${instMaster.name})` : ' (Component)'}
                  </option>
                );
              })}
            </select>
          </label>
          {isComponentScope && ownerComponent && (
            <div class="nl-field-hint" data-testid="nl-set-variant-scope-hint">
              {eventOriginSummary
                ? `Event origin: ${eventOriginSummary}. Action target: ${
                    isTargetingSelf
                      ? `This Component (${ownerComponent.name} — Current Instance)`
                      : targetInstance?.name ?? 'Select component instance'
                  }.`
                : 'Targets the Component Instance executing this logic, or an explicit nested Component Instance.'}
            </div>
          )}
          <label class="nl-field">
            <span>Variant axis</span>
            <select
              class="select-field"
              aria-label="Variant axis"
              data-testid="nl-set-variant-axis-select"
              value={axisId}
              onChange={(event) => {
                const nextAxisId = event.currentTarget.value;
                const nextAxis = axes.find((a) => a.id === nextAxisId);
                onUpdateNodeData(node.id, {
                  axisId: nextAxisId,
                  optionId: nextAxis?.options[0]?.id ?? '',
                });
              }}
            >
              <option value="">Select axis…</option>
              {axes.map((axis) => (
                <option key={axis.id} value={axis.id}>{axis.name}</option>
              ))}
            </select>
          </label>
          <label class="nl-field">
            <span>Variant option</span>
            <select
              class="select-field"
              aria-label="Variant option"
              data-testid="nl-set-variant-option-select"
              value={optionId}
              onChange={(event) => onUpdateNodeData(node.id, { optionId: event.currentTarget.value })}
            >
              <option value="">Select option…</option>
              {(selectedAxis?.options ?? []).map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>
          </label>
        </>
      );
    }

    case 'action.media-animation': {
      const rawTargetKind = String(node.data.targetKind ?? 'animation');
      const targetKind =
        rawTargetKind === 'media' || rawTargetKind === 'state-machine' ? rawTargetKind : 'animation';
      const originClipIds = new Set(upstreamOrigins.flatMap((o) => o.animationIds));
      const attachedClips = animations.filter((clip) => originClipIds.has(clip.id));

      if (targetKind === 'state-machine') {
        const isComponentGraph = graph?.scope === 'component';
        const ownerComponent = isComponentGraph
          ? components.find((c) => c.id === graph?.targetId)
          : undefined;
        const ownerPage = graph?.scope === 'page'
          ? pages.find((p) => p.id === graph?.targetId)
          : pages[0];
        const pageStateMachines = (ctx.stateMachines ?? []).filter(
          (sm) => !ownerPage || !sm.pageId || sm.pageId === ownerPage.id,
        );
        const instancesWithSm = instanceNodes.filter((inst) => {
          const master = componentsById.get(inst.componentId);
          return Boolean(master?.stateMachines && master.stateMachines.length > 0);
        });
        const selectedInstance = !isComponentGraph && targetNodeId
          ? instancesWithSm.find((inst) => inst.id === targetNodeId)
          : undefined;
        const availableMachines = isComponentGraph
          ? (ownerComponent?.stateMachines ?? [])
          : selectedInstance
            ? (componentsById.get(selectedInstance.componentId)?.stateMachines ?? [])
            : pageStateMachines;
        const selectedMachineId =
          typeof node.data.stateMachineId === 'string' ? node.data.stateMachineId : '';
        const selectedMachine =
          availableMachines.find((m) => m.id === selectedMachineId) ?? availableMachines[0] ?? null;
        const smActionRaw = String(node.data.stateMachineAction ?? 'set-param');
        const smAction: 'set-param' | 'fire-trigger' | 'reset' =
          smActionRaw === 'fire-trigger' || smActionRaw === 'reset' ? smActionRaw : 'set-param';
        const candidateParams = (selectedMachine?.parameters ?? []).filter((p) =>
          smAction === 'fire-trigger' ? p.type === 'trigger' : p.type !== 'trigger',
        );
        const selectedParamId =
          typeof node.data.stateMachineParameterId === 'string' ? node.data.stateMachineParameterId : '';
        const selectedParam =
          candidateParams.find((p) => p.id === selectedParamId) ?? null;
        const rawSmValue = node.data.stateMachineValue;

        return (
          <>
            <label class="nl-field">
              <span>Target kind</span>
              <select
                class="select-field"
                data-testid="nl-media-anim-target-kind"
                value={targetKind}
                onChange={(event) => onUpdateNodeData(node.id, { targetKind: event.currentTarget.value })}
              >
                <option value="animation">Motion Timeline Clip</option>
                <option value="state-machine">Animation State Machine</option>
                <option value="media">Media Layer (Audio / Video)</option>
              </select>
            </label>

            {!isComponentGraph && (
              <label class="nl-field">
                <span>State Machine Owner</span>
                <select
                  class="select-field"
                  data-testid="nl-sm-owner-select"
                  value={selectedInstance ? selectedInstance.id : ''}
                  onChange={(event) => {
                    const nextInstanceId = event.currentTarget.value;
                    const nextMachines = nextInstanceId
                      ? (componentsById.get(
                          instancesWithSm.find((inst) => inst.id === nextInstanceId)?.componentId ?? '',
                        )?.stateMachines ?? [])
                      : pageStateMachines;
                    const firstMachine = nextMachines[0];
                    const firstParam = firstMachine?.parameters.find((p) =>
                      smAction === 'fire-trigger' ? p.type === 'trigger' : p.type !== 'trigger',
                    );
                    onUpdateNodeData(node.id, {
                      targetNodeId: nextInstanceId,
                      targetMode: nextInstanceId ? 'override' : 'pipeline',
                      stateMachineId: firstMachine?.id ?? '',
                      stateMachineParameterId: firstParam?.id ?? '',
                    });
                  }}
                >
                  <option value="">Active Page ({ownerPage?.name ?? 'Page'})</option>
                  {instancesWithSm.map((inst) => {
                    const master = componentsById.get(inst.componentId);
                    return (
                      <option key={inst.id} value={inst.id}>
                        Instance: {inst.name} ({master?.name ?? 'Component'})
                      </option>
                    );
                  })}
                </select>
              </label>
            )}

            <label class="nl-field">
              <span>State Machine</span>
              <select
                class="select-field"
                data-testid="nl-sm-machine-select"
                value={selectedMachineId}
                onChange={(event) => {
                  const nextId = event.currentTarget.value;
                  const nextMachine = availableMachines.find((m) => m.id === nextId);
                  const nextParam = nextMachine?.parameters.find((p) =>
                    smAction === 'fire-trigger' ? p.type === 'trigger' : p.type !== 'trigger',
                  );
                  onUpdateNodeData(node.id, {
                    stateMachineId: nextId,
                    stateMachineParameterId: nextParam?.id ?? '',
                  });
                }}
              >
                <option value="">
                  {availableMachines.length === 0
                    ? 'No State Machines in this scope'
                    : 'Select State Machine…'}
                </option>
                {availableMachines.map((machine) => (
                  <option key={machine.id} value={machine.id}>
                    {machine.name} ({machine.states.length} states)
                  </option>
                ))}
              </select>
            </label>

            <label class="nl-field">
              <span>State Machine Action</span>
              <select
                class="select-field"
                data-testid="nl-sm-action-select"
                value={smAction}
                onChange={(event) => {
                  const nextAction = event.currentTarget.value;
                  const nextParam = selectedMachine?.parameters.find((p) =>
                    nextAction === 'fire-trigger' ? p.type === 'trigger' : p.type !== 'trigger',
                  );
                  onUpdateNodeData(node.id, {
                    stateMachineAction: nextAction,
                    stateMachineParameterId: nextAction === 'reset' ? '' : (nextParam?.id ?? ''),
                  });
                }}
              >
                <option value="set-param">Set Parameter (Boolean / Number)</option>
                <option value="fire-trigger">Fire Trigger</option>
                <option value="reset">Reset to Default State</option>
              </select>
            </label>

            {smAction !== 'reset' && (
              <label class="nl-field">
                <span>{smAction === 'fire-trigger' ? 'Trigger Parameter' : 'Parameter'}</span>
                <select
                  class="select-field"
                  data-testid="nl-sm-param-select"
                  value={selectedParamId}
                  onChange={(event) => {
                    const nextParamId = event.currentTarget.value;
                    const p = candidateParams.find((item) => item.id === nextParamId);
                    onUpdateNodeData(node.id, {
                      stateMachineParameterId: nextParamId,
                      ...(p && p.type === 'boolean'
                        ? { stateMachineValue: 'true' }
                        : p && p.type === 'number'
                          ? { stateMachineValue: String(p.defaultValue) }
                          : {}),
                    });
                  }}
                >
                  <option value="">
                    {candidateParams.length === 0
                      ? smAction === 'fire-trigger'
                        ? 'No Trigger parameters'
                        : 'No Boolean / Number parameters'
                      : 'Select parameter…'}
                  </option>
                  {candidateParams.map((param) => (
                    <option key={param.id} value={param.id}>
                      {param.name} ({param.type})
                    </option>
                  ))}
                </select>
              </label>
            )}

            {smAction === 'set-param' && selectedParam?.type === 'boolean' && (
              <label class="nl-field">
                <span>Boolean Value</span>
                <select
                  class="select-field"
                  data-testid="nl-sm-bool-value"
                  value={String(rawSmValue ?? 'true')}
                  onChange={(event) =>
                    onUpdateNodeData(node.id, { stateMachineValue: event.currentTarget.value })
                  }
                >
                  <option value="true">True</option>
                  <option value="false">False</option>
                  <option value="toggle">Toggle</option>
                </select>
              </label>
            )}

            {smAction === 'set-param' && selectedParam?.type === 'number' && (
              <label class="nl-field">
                <span>Number Value</span>
                <NumericInput
                  step="any"
                  class="input-field"
                  data-testid="nl-sm-num-value"
                  value={String(rawSmValue ?? selectedParam.defaultValue)}
                  onInput={(event) =>
                    onUpdateNodeData(node.id, { stateMachineValue: event.currentTarget.value })
                  }
                />
              </label>
            )}

            {smAction === 'set-param' && renderScopedDataPicker(ctx, 'Value from Pipeline (optional)', 'pipelineRef')}
          </>
        );
      }

      return (
        <>
          <label class="nl-field">
            <span>Target kind</span>
            <select
              class="select-field"
              data-testid="nl-media-anim-target-kind"
              value={targetKind}
              onChange={(event) => onUpdateNodeData(node.id, { targetKind: event.currentTarget.value })}
            >
              <option value="animation">Motion Timeline Clip</option>
              <option value="state-machine">Animation State Machine</option>
              <option value="media">Media Layer (Audio / Video)</option>
            </select>
          </label>
          {targetKind === 'animation' ? (
            <>
              <div class="nl-field">
                <span>Clip source</span>
                <div class="nl-target-mode-toggle" role="group" aria-label="Clip resolution mode">
                  <button
                    type="button"
                    class={`nl-target-mode-btn ${targetMode === 'pipeline' ? 'is-active' : ''}`}
                    aria-pressed={targetMode === 'pipeline'}
                    title="Inherit from Pipeline"
                    onClick={() => onUpdateNodeData(node.id, { targetMode: 'pipeline' })}
                  >
                    Inherit Pipeline
                  </button>
                  <button
                    type="button"
                    class={`nl-target-mode-btn ${targetMode === 'override' ? 'is-active' : ''}`}
                    aria-pressed={targetMode === 'override'}
                    title="Override Clip"
                    onClick={() => onUpdateNodeData(node.id, { targetMode: 'override' })}
                  >
                    Override Clip
                  </button>
                </div>
              </div>
              <label class="nl-field">
                <span>Animation clip</span>
                <select
                  class="select-field"
                  value={typeof node.data.clipId === 'string' ? node.data.clipId : ''}
                  onChange={(event) => onUpdateNodeData(node.id, { clipId: event.currentTarget.value })}
                >
                  <option value="">
                    {targetMode === 'pipeline'
                      ? attachedClips.length > 0
                        ? `Auto · Origin clip (${attachedClips[0].name})`
                        : 'Auto · Origin attached clip'
                      : 'Select animation clip…'}
                  </option>
                  {animations.map((clip) => (
                    <option key={clip.id} value={clip.id}>
                      {clip.name} ({(clip.durationMs / 1000).toFixed(2)}s)
                      {originClipIds.has(clip.id) ? ' ★ Origin' : ''}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            renderPipelineTargetField(ctx, 'Media layer', scopedAstNodes)
          )}
          <label class="nl-field">
            <span>Playback command</span>
            <select
              class="select-field"
              value={typeof node.data.command === 'string' ? node.data.command : 'play'}
              onChange={(event) => onUpdateNodeData(node.id, { command: event.currentTarget.value })}
            >
              <option value="play">Play</option>
              <option value="pause">Pause</option>
              <option value="stop">Stop</option>
              <option value="reverse">Reverse</option>
            </select>
          </label>
        </>
      );
    }

    case 'action.navigate': {
      const mode = typeof node.data.mode === 'string' ? node.data.mode : 'internal';
      return (
        <>
          <label class="nl-field">
            <span>Navigation mode</span>
            <select
              class="select-field"
              value={mode}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="internal">Internal Page</option>
              <option value="external">External URL</option>
              <option value="scroll-to">Scroll To Layer</option>
              <option value="url-params">Update URL Params</option>
              <option value="back">Browser Back</option>
              <option value="forward">Browser Forward</option>
              <option value="reload">Reload Page</option>
            </select>
          </label>
          {mode === 'internal' && (
            <label class="nl-field">
              <span>Project page</span>
              <select
                class="select-field"
                value={pages.some((p) => p.route === node.data.route) ? String(node.data.route) : ''}
                onChange={(event) => {
                  if (event.currentTarget.value) {
                    onUpdateNodeData(node.id, { route: event.currentTarget.value });
                  }
                }}
              >
                <option value="">Custom route…</option>
                {pages.map((page) => (
                  <option key={page.id} value={page.route}>
                    {page.name} ({page.route})
                  </option>
                ))}
              </select>
            </label>
          )}
          {(mode === 'internal' || mode === 'external') && (
            <label class="nl-field">
              <span>{mode === 'external' ? 'External URL (https://…)' : 'Route path'}</span>
              <input
                class="nl-input"
                type="text"
                value={typeof node.data.route === 'string' ? node.data.route : '/'}
                onInput={(event) => onUpdateNodeData(node.id, { route: event.currentTarget.value })}
              />
            </label>
          )}
          {mode === 'scroll-to' && renderPipelineTargetField(ctx, 'Scroll target layer', scopedAstNodes)}
          {mode === 'url-params' && (
            <label class="nl-field">
              <span>Query params</span>
              <input
                class="nl-input"
                type="text"
                placeholder="e.g. tab=pricing&plan=pro"
                value={typeof node.data.params === 'string' ? node.data.params : ''}
                onInput={(event) => onUpdateNodeData(node.id, { params: event.currentTarget.value })}
              />
            </label>
          )}
        </>
      );
    }

    case 'action.overlay-toast': {
      const mode = typeof node.data.mode === 'string' ? node.data.mode : 'show-toast';
      return (
        <>
          <label class="nl-field">
            <span>Overlay / Toast mode</span>
            <select
              class="select-field"
              value={mode}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="show-toast">Show Toast</option>
              <option value="open-modal">Open Modal</option>
              <option value="close-modal">Close Modal</option>
              <option value="open-drawer">Open Drawer</option>
              <option value="close-drawer">Close Drawer</option>
            </select>
          </label>
          {mode === 'show-toast' ? (
            <>
              {renderScopedDataPicker(ctx, 'Message from Pipeline (optional)', 'pipelineRef')}
              <label class="nl-field">
                <span>Toast message (fallback if Pipeline &amp; Message port unset)</span>
                <input
                  class="nl-input"
                  type="text"
                  value={typeof node.data.message === 'string' ? node.data.message : ''}
                  onInput={(event) => onUpdateNodeData(node.id, { message: event.currentTarget.value })}
                />
              </label>
              <label class="nl-field">
                <span>Toast tone</span>
                <select
                  class="select-field"
                  value={typeof node.data.tone === 'string' ? node.data.tone : 'info'}
                  onChange={(event) => onUpdateNodeData(node.id, { tone: event.currentTarget.value })}
                >
                  <option value="info">Info</option>
                  <option value="success">Success</option>
                  <option value="warning">Warning</option>
                  <option value="error">Error</option>
                </select>
              </label>
            </>
          ) : (
            renderPipelineTargetField(ctx, 'Target modal / drawer layer', scopedAstNodes)
          )}
        </>
      );
    }

    case 'action.system-form': {
      const action = typeof node.data.action === 'string' ? node.data.action : 'set-theme';
      return (
        <>
          <label class="nl-field">
            <span>System / Form action</span>
            <select
              class="select-field"
              value={action}
              onChange={(event) => onUpdateNodeData(node.id, { action: event.currentTarget.value })}
            >
              <option value="set-theme">Set Theme</option>
              <option value="focus">Focus Input</option>
              <option value="blur">Blur Input</option>
              <option value="reset-form">Reset Form</option>
              <option value="clipboard">Copy to Clipboard</option>
              <option value="download">Download File</option>
              <option value="storage">Save to Web Storage</option>
              <option value="storage.get">Read from Web Storage</option>
              <option value="storage.remove">Remove from Web Storage</option>
              <option value="storage.clear">Clear Web Storage</option>
            </select>
          </label>
          {action === 'set-theme' && (
            <label class="nl-field">
              <span>Design Token theme</span>
              <select
                class="select-field"
                value={typeof node.data.themeId === 'string' ? node.data.themeId : ''}
                onChange={(event) => onUpdateNodeData(node.id, { themeId: event.currentTarget.value })}
              >
                <option value="">Select theme…</option>
                {themes.map((theme) => (
                  <option key={theme.id} value={theme.id}>{theme.name}</option>
                ))}
              </select>
            </label>
          )}
          {(action === 'focus' || action === 'blur' || action === 'reset-form') &&
            renderPipelineTargetField(ctx, 'Target form / input layer', scopedAstNodes)}
          {(action === 'clipboard' || action === 'download' || action === 'storage' || action === 'storage.set' || action === 'storage.get') && (
            <>
              {renderScopedDataPicker(ctx, 'Payload from Pipeline (optional)', 'pipelineRef')}
              <label class="nl-field">
                <span>{action === 'storage.get' ? 'Default fallback (if key not found)' : 'Payload fallback (if Pipeline & Value port unset)'}</span>
                <input
                  class="nl-input"
                  type="text"
                  value={typeof node.data.value === 'string' ? node.data.value : ''}
                  onInput={(event) => onUpdateNodeData(node.id, { value: event.currentTarget.value })}
                />
              </label>
            </>
          )}
          {action === 'download' && (
            <label class="nl-field">
              <span>Filename</span>
              <input
                class="nl-input"
                type="text"
                placeholder="export.json"
                value={typeof node.data.filename === 'string' ? node.data.filename : 'export.json'}
                onInput={(event) => onUpdateNodeData(node.id, { filename: event.currentTarget.value })}
              />
            </label>
          )}
          {(action === 'storage' || action.startsWith('storage.')) && (
            <div class="nl-field-grid nl-field-grid-2">
              {action !== 'storage.clear' && (
                <label class="nl-field">
                  <span>Storage key</span>
                  <input
                    class="nl-input"
                    type="text"
                    placeholder="folio_draft"
                    value={typeof node.data.storageKey === 'string' ? node.data.storageKey : ''}
                    onInput={(event) => onUpdateNodeData(node.id, { storageKey: event.currentTarget.value })}
                  />
                </label>
              )}
              <label class="nl-field">
                <span>Storage scope</span>
                <select
                  class="select-field"
                  value={node.data.storageScope === 'session' ? 'session' : 'local'}
                  onChange={(event) => onUpdateNodeData(node.id, { storageScope: event.currentTarget.value })}
                >
                  <option value="local">LocalStorage</option>
                  <option value="session">SessionStorage</option>
                </select>
              </label>
            </div>
          )}
        </>
      );
    }

    // Legacy v1 action nodes
    case 'action.set-visible':
      return (
        <>
          {renderPipelineTargetField(ctx, 'Target layer', scopedAstNodes)}
          {renderScopedDataPicker(ctx, 'Visibility from Pipeline (optional)', 'pipelineRef', ['boolean'])}
          <label class="nl-field">
            <span>Mode</span>
            <select
              class="select-field"
              value={String(node.data.mode ?? 'toggle')}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="toggle">Toggle</option>
              <option value="show">Show</option>
              <option value="hide">Hide</option>
            </select>
          </label>
        </>
      );

    case 'action.set-text':
      return (
        <>
          {renderPipelineTargetField(ctx, 'Target text layer', textNodes)}
          {renderScopedDataPicker(ctx, 'Text from Pipeline (optional)', 'pipelineRef')}
          <label class="nl-field">
            <span>Fallback text</span>
            <input
              class="nl-input"
              type="text"
              value={typeof node.data.text === 'string' ? node.data.text : ''}
              onInput={(event) => onUpdateNodeData(node.id, { text: event.currentTarget.value })}
            />
          </label>
        </>
      );

    case 'action.set-fill':
      return (
        <>
          {renderPipelineTargetField(ctx, 'Target fillable layer', fillableNodes)}
          {renderScopedDataPicker(ctx, 'Fill color from Pipeline (optional)', 'pipelineRef', ['string'])}
          <label class="nl-field">
            <span>Fill color</span>
            <input
              class="nl-input"
              type="text"
              value={typeof node.data.fill === 'string' ? node.data.fill : '#3B82F6'}
              onInput={(event) => onUpdateNodeData(node.id, { fill: event.currentTarget.value })}
            />
          </label>
        </>
      );

    case 'action.set-theme':
      return (
        <label class="nl-field">
          <span>Theme</span>
          <select
            class="select-field"
            value={typeof node.data.themeId === 'string' ? node.data.themeId : ''}
            onChange={(event) => onUpdateNodeData(node.id, { themeId: event.currentTarget.value })}
          >
            <option value="">Select theme…</option>
            {themes.map((theme) => (
              <option key={theme.id} value={theme.id}>{theme.name}</option>
            ))}
          </select>
        </label>
      );

    case 'action.play-animation':
      return (
        <>
          <div class="nl-field">
            <span>Clip source</span>
            <div class="nl-target-mode-toggle" role="group" aria-label="Clip resolution mode">
              <button
                type="button"
                class={`nl-target-mode-btn ${targetMode === 'pipeline' ? 'is-active' : ''}`}
                aria-pressed={targetMode === 'pipeline'}
                title="Inherit from Pipeline"
                onClick={() => onUpdateNodeData(node.id, { targetMode: 'pipeline' })}
              >
                Inherit Pipeline
              </button>
              <button
                type="button"
                class={`nl-target-mode-btn ${targetMode === 'override' ? 'is-active' : ''}`}
                aria-pressed={targetMode === 'override'}
                title="Override Clip"
                onClick={() => onUpdateNodeData(node.id, { targetMode: 'override' })}
              >
                Override Clip
              </button>
            </div>
          </div>
          <label class="nl-field">
            <span>Animation clip</span>
            <select
              class="select-field"
              value={typeof node.data.clipId === 'string' ? node.data.clipId : ''}
              onChange={(event) => onUpdateNodeData(node.id, { clipId: event.currentTarget.value })}
            >
              <option value="">
                {targetMode === 'pipeline' ? 'Auto · Origin attached clip' : 'Select clip…'}
              </option>
              {animations.map((clip) => (
                <option key={clip.id} value={clip.id}>{clip.name}</option>
              ))}
            </select>
          </label>
        </>
      );

    default:
      return null;
  }
}
