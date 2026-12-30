import type { RefObject } from 'preact';
import { createPortal, lazy, memo, Suspense } from 'preact/compat';
import { useRef } from 'preact/hooks';
import type {
  AssetReference,
  ComponentDefinition,
  DesignTokenCollection,
} from '../../core/document/types';
import type { TemplateApplyMode } from '../../core/templates/templateApply';
import type { TemplatePackageRecord } from '../../core/templates/templatePackage';
import type { CanvasToolId, WorkspaceToolMode } from '../../core/tools/operationContract';
import type { EditorTarget } from '../editorContext';
import { StudioIcon } from './StudioIcon';
import { useStudioPortalContainer } from '../../shared/ui/portalHost';
import type { TemplateApplyActionResult } from './TemplateStudioModal';

const LazyTemplateLibraryPopover = lazy(() =>
  import('../TemplateLibraryPopover').then((module) => ({ default: module.TemplateLibraryPopover })),
);

export interface ToolRailToolDescriptor {
  id: CanvasToolId;
  label: string;
  description: string;
  icon: string;
  shortcut?: string;
}

export interface ToolRailGroupDescriptor {
  id: string;
  label: string;
  description: string;
  icon: string;
  tools: readonly CanvasToolId[];
}

export interface ToolRailColorSwatchProps {
  fillColor: string;
  strokeColor: string;
  strokeWidth: number;
  onChangeFill: (color: string) => void;
  onChangeStroke: (color: string) => void;
  onSwap: () => void;
  onResetDefault: () => void;
}

export interface ToolRailProps {
  toolRailRef: RefObject<HTMLElement>;
  activeEditorId: EditorTarget;
  workspaceMode?: WorkspaceToolMode;
  activeCanvasToolId: CanvasToolId;
  toolGroups: readonly ToolRailGroupDescriptor[];
  resolveTool: (toolId: CanvasToolId) => ToolRailToolDescriptor;
  toolRackOpen: string | null;
  canUndo: boolean;
  canRedo: boolean;
  disabledToolIds?: ReadonlySet<CanvasToolId>;
  disabledToolReasons?: Readonly<Partial<Record<CanvasToolId, string>>>;
  colorSwatch?: ToolRailColorSwatchProps;
  projectComponents?: readonly ComponentDefinition[];
  projectAssets?: readonly AssetReference[];
  designTokens?: DesignTokenCollection;
  onCloseTopMenus: () => void;
  onToggleToolRack: (groupId: string | null) => void;
  onChooseTool: (toolId: CanvasToolId) => void;
  onApplyTemplate?: (
    record: TemplatePackageRecord,
    mode: TemplateApplyMode,
  ) => TemplateApplyActionResult;
  onOpenCreateTemplate?: () => void;
  onOpenManageTemplates?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onUpdateToolbarHint: (panel: string, description: string, shortcuts?: string[]) => void;
}

interface ToolRailInnerProps {
  toolRailRef: RefObject<HTMLElement>;
  activeEditorId: EditorTarget;
  workspaceMode: WorkspaceToolMode;
  activeCanvasToolId: CanvasToolId;
  toolGroups: readonly ToolRailGroupDescriptor[];
  toolRackOpen: string | null;
  canUndo: boolean;
  canRedo: boolean;
  disabledToolKey: string;
  hasColorSwatch: boolean;
  swatchFillColor: string;
  swatchStrokeColor: string;
  swatchStrokeWidth: number;
  propsRef: { current: ToolRailProps };
}

const ToolRailInner = memo(function ToolRailInner({
  toolRailRef,
  activeEditorId,
  workspaceMode,
  activeCanvasToolId,
  toolGroups,
  toolRackOpen,
  canUndo,
  canRedo,
  disabledToolKey: _disabledToolKey,
  hasColorSwatch,
  swatchFillColor,
  swatchStrokeColor,
  swatchStrokeWidth,
  propsRef,
}: ToolRailInnerProps) {
  const portalHost = useStudioPortalContainer();
  const isAnimationMode = workspaceMode === 'animation';
  const disabledToolIds = propsRef.current.disabledToolIds;
  const disabledToolReasons = propsRef.current.disabledToolReasons;
  const resolveTool = (toolId: CanvasToolId) => propsRef.current.resolveTool(toolId);
  const onCloseTopMenus = () => propsRef.current.onCloseTopMenus();
  const onToggleToolRack = (groupId: string | null) => propsRef.current.onToggleToolRack(groupId);
  const onChooseTool = (toolId: CanvasToolId) => propsRef.current.onChooseTool(toolId);
  const onApplyTemplate = propsRef.current.onApplyTemplate;
  const onOpenCreateTemplate = propsRef.current.onOpenCreateTemplate;
  const onOpenManageTemplates = propsRef.current.onOpenManageTemplates;
  const onUndo = () => propsRef.current.onUndo();
  const onRedo = () => propsRef.current.onRedo();
  const onUpdateToolbarHint = (panel: string, description: string, shortcuts?: string[]) =>
    propsRef.current.onUpdateToolbarHint(panel, description, shortcuts);
  const activeToolMenuGroup = toolGroups.find((group) => group.id === toolRackOpen) ?? null;
  const activeToolMenuAnchor = activeToolMenuGroup && typeof document !== 'undefined'
    ? Array.from(document.querySelectorAll<HTMLElement>('.tool-rack-group-trigger[data-tool-group]'))
        .find((element) => element.getAttribute('data-tool-group') === activeToolMenuGroup.id) ?? null
    : null;
  const activeToolMenuRect = activeToolMenuAnchor?.getBoundingClientRect() ?? null;
  // Native Fullscreen promotes .app-shell into the browser Top Layer.
  // Keep Tool Rack menus inside that tree so they remain visible and interactive.
  const activeToolMenuPortal = activeToolMenuGroup && activeToolMenuRect && portalHost
    ? createPortal(
        <div
          class="tool-rack-menu"
          role="menu"
          aria-label={activeToolMenuGroup.label + ' tools'}
          style={{
            position: 'fixed',
            left: Math.min(activeToolMenuRect.right + 5, Math.max(8, window.innerWidth - 232)),
            top: Math.max(
              8,
              Math.min(activeToolMenuRect.top, window.innerHeight - Math.min(260, activeToolMenuGroup.tools.length * 38 + 16) - 8),
            ),
            zIndex: 1400,
            maxHeight: Math.max(120, window.innerHeight - activeToolMenuRect.top - 16) + 'px',
            overflowY: 'auto',
          }}
        >
          {activeToolMenuGroup.tools.map((id) => {
            const tool = resolveTool(id);
            return (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeCanvasToolId === id}
                data-testid={`tool-rack-item-${id}`}
                data-tool-id={id}
                class={'tool-rack-item ' + (activeCanvasToolId === id ? 'active' : '')}
                key={id}
                onClick={() => onChooseTool(id)}
                onMouseEnter={() => onUpdateToolbarHint(
                  tool.label.toUpperCase(),
                  tool.description,
                  tool.shortcut ? [`KEY: ${tool.shortcut.toUpperCase()}`] : [],
                )}
              >
                <span class="tool-rack-item-icon"><StudioIcon name={tool.icon} /></span>
                <span class="tool-rack-item-name">{tool.label}</span>
                {tool.shortcut && <kbd class="tool-rack-shortcut">{tool.shortcut}</kbd>}
                {activeCanvasToolId === id && <span class="tool-rack-active-mark">●</span>}
              </button>
            );
          })}
        </div>,
        portalHost,
      )
    : null;

  const colorSwatch = !isAnimationMode && hasColorSwatch
    ? {
        fillColor: swatchFillColor,
        strokeColor: swatchStrokeColor,
        strokeWidth: swatchStrokeWidth,
        onChangeFill: (color: string) => propsRef.current.colorSwatch?.onChangeFill(color),
        onChangeStroke: (color: string) => propsRef.current.colorSwatch?.onChangeStroke(color),
        onSwap: () => propsRef.current.colorSwatch?.onSwap(),
        onResetDefault: () => propsRef.current.colorSwatch?.onResetDefault(),
      }
    : undefined;

  return (
    <nav
      ref={toolRailRef}
      class={
        'tool-rail'
        + (isAnimationMode ? ' is-animation-studio' : activeEditorId === 'component' ? ' is-component-studio' : '')
      }
      data-workspace={activeEditorId}
      data-tool-mode={workspaceMode}
      data-active-tool={activeCanvasToolId}
      data-testid="studio-tool-rail"
      aria-label={isAnimationMode ? 'Animation Tool Rack' : 'Tool Rack'}
      onMouseEnter={() => onUpdateToolbarHint(
        isAnimationMode
          ? 'ANIMATION & RIG TOOLS'
          : activeEditorId === 'component'
            ? 'VECTOR STUDIO'
            : 'TOOL RACK',
        isAnimationMode
          ? 'Native Rig & Animation Tool Rack: Create bones, edit rest skeleton, configure joints, reparent hierarchy, bind objects, pose FK, and solve IK.'
          : activeEditorId === 'component'
            ? 'Adobe Illustrator-grade Vector Craft Studio for Component Canvas: Pen, Curvature, Anchor Point, Pencil, Smooth, Scissors, Shapes, and Pathfinder.'
            : 'Figma-grade Layout & Design Studio for Main Canvas: Selection, Frame, Shapes, Pen, Text, Eyedropper, Measure, and Navigation.',
      )}
    >
      <div
        class={
          'tool-rack-caption'
          + (isAnimationMode ? ' is-animation' : activeEditorId === 'component' ? ' is-component' : '')
        }
        data-testid="tool-rack-mode-caption"
      >
        {isAnimationMode ? 'RIG' : activeEditorId === 'component' ? 'VECTOR' : 'PAGE'}
      </div>
      {toolGroups.map((group) => {
        const activeInGroup = group.tools.includes(activeCanvasToolId);
        const activeTool = activeInGroup ? resolveTool(activeCanvasToolId) : null;
        const isSingleTool = group.tools.length === 1;
        const primaryTool = resolveTool(group.tools[0]);
        const isPrimaryDisabled = isSingleTool && Boolean(disabledToolIds?.has(group.tools[0]));
        const disabledReason = isPrimaryDisabled ? disabledToolReasons?.[group.tools[0]] : undefined;
        return (
          <div class="tool-rack-group" key={group.id}>
            <button
              type="button"
              class={
                'tool-rack-group-trigger '
                + (activeInGroup ? 'active' : '')
                + (toolRackOpen === group.id ? ' open' : '')
                + (isPrimaryDisabled ? ' is-disabled' : '')
              }
              disabled={isPrimaryDisabled}
              aria-disabled={isPrimaryDisabled ? 'true' : undefined}
              data-testid={`tool-rack-btn-${group.tools[0]}`}
              data-tool-id={group.tools[0]}
              data-tool-group={group.id}
              title={
                disabledReason
                  ? `${primaryTool.label} — ${disabledReason}`
                  : isAnimationMode && isSingleTool
                    ? `${primaryTool.label}${primaryTool.shortcut ? ` (${primaryTool.shortcut})` : ''}`
                    : group.label + ' tools'
              }
              aria-label={isAnimationMode && isSingleTool ? primaryTool.label : group.label + ' tools'}
              aria-pressed={isSingleTool ? activeInGroup : undefined}
              aria-expanded={isSingleTool ? undefined : toolRackOpen === group.id}
              onClick={() => {
                if (isPrimaryDisabled) return;
                onCloseTopMenus();
                if (isSingleTool) {
                  onChooseTool(group.tools[0]);
                } else {
                  onToggleToolRack(toolRackOpen === group.id ? null : group.id);
                }
              }}
              onMouseEnter={() => onUpdateToolbarHint(
                (activeTool ?? primaryTool ?? group).label.toUpperCase(),
                disabledReason ?? (activeTool ? activeTool.description : isSingleTool ? primaryTool.description : group.description),
                (activeTool ?? (isSingleTool ? primaryTool : null))?.shortcut
                  ? [`KEY: ${(activeTool ?? primaryTool).shortcut!.toUpperCase()}`]
                  : [],
              )}
            >
              <StudioIcon name={activeTool?.icon ?? group.icon} />
              <span>{group.label}</span>
              {!isSingleTool && <span class="tool-rack-corner-tick" aria-hidden="true" />}
            </button>

          </div>
        );
      })}
      {!isAnimationMode && (
        <>
          <div class="rail-separator" />
          <div class="tool-rack-group">
            <button
              type="button"
              class={'tool-rack-group-trigger ' + (toolRackOpen === 'templates' ? 'active open' : '')}
              data-testid="tool-rack-btn-templates"
              title="My Templates — Custom Template Library"
              aria-label="Template library"
              aria-expanded={toolRackOpen === 'templates'}
              onClick={() => {
                onCloseTopMenus();
                onToggleToolRack(toolRackOpen === 'templates' ? null : 'templates');
              }}
              onMouseEnter={() => onUpdateToolbarHint(
                'MY TEMPLATES',
                'Browse and apply your own saved templates, or save a new native template in Template Studio.',
              )}
            >
              <StudioIcon name="templates" />
              <span>Templates</span>
              <span class="tool-rack-corner-tick" aria-hidden="true" />
            </button>
            {toolRackOpen === 'templates' && (
              <Suspense
                fallback={(
                  <div class="tool-rack-menu template-library-popover" role="status">
                    Loading templates…
                  </div>
                )}
              >
                <LazyTemplateLibraryPopover
                  workspace={activeEditorId}
                  projectComponents={propsRef.current.projectComponents}
                  projectAssets={propsRef.current.projectAssets}
                  designTokens={propsRef.current.designTokens}
                  onApplyTemplate={onApplyTemplate}
                  onOpenCreateTemplate={onOpenCreateTemplate}
                  onOpenManageTemplates={onOpenManageTemplates}
                  onHoverHint={onUpdateToolbarHint}
                  onClose={() => onToggleToolRack(null)}
                />
              </Suspense>
            )}
          </div>
        </>
      )}
      {colorSwatch && (
        <div
          class="tool-rail-swatch-dock"
          data-testid="tool-rail-swatch-dock"
          aria-label="Fill and Stroke swatches"
          onMouseEnter={() => onUpdateToolbarHint(
            'FILL & STROKE SWATCHES',
            'Illustrator / CorelDRAW color dock: pick Fill or Stroke color, swap Fill & Stroke, or reset to default White/Ink.',
          )}
        >
          <div class="rail-swatch-stage">
            <label
              class="rail-swatch-stroke"
              style={{
                borderColor: colorSwatch.strokeColor.startsWith('#') ? colorSwatch.strokeColor.slice(0, 7) : '#20212a',
              }}
              title={`Stroke color (${colorSwatch.strokeColor.toUpperCase()} · ${colorSwatch.strokeWidth}px)`}
            >
              <input
                type="color"
                aria-label="Active stroke color"
                value={colorSwatch.strokeColor.startsWith('#') && colorSwatch.strokeColor.length >= 7 ? colorSwatch.strokeColor.slice(0, 7) : '#20212a'}
                onInput={(event) => colorSwatch.onChangeStroke(event.currentTarget.value)}
              />
            </label>
            <label
              class="rail-swatch-fill"
              style={{
                backgroundColor: colorSwatch.fillColor.startsWith('#') ? colorSwatch.fillColor.slice(0, 7) : '#8b7cf6',
              }}
              title={`Fill color (${colorSwatch.fillColor.toUpperCase()})`}
            >
              <input
                type="color"
                aria-label="Active fill color"
                value={colorSwatch.fillColor.startsWith('#') && colorSwatch.fillColor.length >= 7 ? colorSwatch.fillColor.slice(0, 7) : '#8b7cf6'}
                onInput={(event) => colorSwatch.onChangeFill(event.currentTarget.value)}
              />
            </label>
          </div>
          <div class="rail-swatch-controls">
            <button
              type="button"
              class="rail-swatch-mini-btn"
              title="Swap Fill & Stroke"
              aria-label="Swap Fill and Stroke"
              onClick={colorSwatch.onSwap}
            >
              ⇄
            </button>
            <button
              type="button"
              class="rail-swatch-mini-btn"
              title="Default Fill (White) & Stroke (Ink)"
              aria-label="Reset default Fill and Stroke"
              onClick={colorSwatch.onResetDefault}
            >
              ◧
            </button>
          </div>
        </div>
      )}
      {activeToolMenuPortal}
      <div class="rail-bottom">
        <button class="tool-button" title="Undo" aria-label="Undo" disabled={!canUndo} onClick={onUndo}>
          <StudioIcon name="undo" />
        </button>
        <button class="tool-button" title="Redo" aria-label="Redo" disabled={!canRedo} onClick={onRedo}>
          <StudioIcon name="redo" />
        </button>
      </div>
    </nav>
  );
});

export function ToolRail(props: ToolRailProps) {
  const propsRef = useRef(props);
  propsRef.current = props;
  const disabledToolKey = props.disabledToolIds ? Array.from(props.disabledToolIds).sort().join(',') : '';
  return (
    <ToolRailInner
      toolRailRef={props.toolRailRef}
      activeEditorId={props.activeEditorId}
      workspaceMode={props.workspaceMode ?? 'design'}
      activeCanvasToolId={props.activeCanvasToolId}
      toolGroups={props.toolGroups}
      toolRackOpen={props.toolRackOpen}
      canUndo={props.canUndo}
      canRedo={props.canRedo}
      disabledToolKey={disabledToolKey}
      hasColorSwatch={Boolean(props.colorSwatch)}
      swatchFillColor={props.colorSwatch?.fillColor ?? ''}
      swatchStrokeColor={props.colorSwatch?.strokeColor ?? ''}
      swatchStrokeWidth={props.colorSwatch?.strokeWidth ?? 0}
      propsRef={propsRef}
    />
  );
}
