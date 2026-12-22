/**
 * Inspector Advanced & Accessibility Section.
 *
 * Implements progressive disclosure: keeps Basic sections calm and focused while
 * preserving full power-user access to Semantic HTML, Accessibility (`aria-label`
 * + WCAG audit), HTML Attributes (`id`, `className`), Web Interaction (Cursor,
 * Pointer Events, User Select), CSS Positioning & Constraints (Position Type,
 * Insets, Pin Anchor, Min/Max Bounds, Z-Index), and Design Token Bindings.
 *
 * Strictly Zero-Typing compliant: uses NumericUnitInput and selects instead of raw numeric inputs or multiline textareas.
 */

import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  isSafeHtmlClassName,
  isSafeHtmlId,
  type CssUnitOption,
} from '../../core/document/cssUnits';
import { isShapeContainerNode } from '../../core/document/layers';
import type {
  DesignNode,
  DesignTokenCollection,
  FolioProject,
  StateMachineCharacterPhysicsKeyBindings,
  LayoutChildPosition,
  NodeCursorType,
  NodeInsetOffsets,
  NodeLayoutChildConfig,
  NodeTokenBindings,
  SemanticHtmlTag,
} from '../../core/document/types';
import { applyA11yQuickFixToNode, auditPageAccessibility } from '../../engines/codegen/a11yAudit';
import { resolveSemanticTag } from '../../engines/codegen/compilerSharedUtils';
import {
  countActiveBounds,
  detectActivePinPreset,
  PIN_PRESETS,
  resolveBound,
  toLengthUnit,
} from './InspectorSizePositionSection';
import { NumericUnitInput, type NumericUnitPreset } from './NumericUnitInput';

const DEFAULT_PHYSICS_TERRAIN_PROFILE = [
  { x: 0, y: 1 },
  { x: 0.5, y: 0.45 },
  { x: 1, y: 1 },
] as const;

function formatPhysicsTerrainProfile(
  points: readonly { x: number; y: number }[] | undefined,
): string {
  return points
    ? points.map((point) => `${Math.round(point.x * 1000) / 10},${Math.round(point.y * 1000) / 10}`).join('; ')
    : '';
}

function parsePhysicsTerrainProfile(value: string): { x: number; y: number }[] | null {
  const entries = value.split(';').map((part) => part.trim()).filter(Boolean);
  if (entries.length < 2 || entries.length > 16) return null;
  const points: { x: number; y: number }[] = [];
  let previousX = -1;
  for (const entry of entries) {
    const coordinates = entry.split(',').map((part) => Number(part.trim()));
    if (coordinates.length !== 2 || !coordinates.every(Number.isFinite)) return null;
    const [xPercent, yPercent] = coordinates;
    if (xPercent < 0 || xPercent > 100 || yPercent < 0 || yPercent > 100 || xPercent <= previousX) return null;
    previousX = xPercent;
    points.push({ x: xPercent / 100, y: yPercent / 100 });
  }
  return points[0].x === 0 && points[points.length - 1].x === 1 ? points : null;
}

export interface InspectorAdvancedSectionProps {
  selectedNode: DesignNode;
  parentNode: DesignNode | null;
  designTokens: DesignTokenCollection;
  project?: FolioProject;
  activePageId?: string;
  onUpdateSelected: (patch: Partial<DesignNode>) => void;
  onApplyAutoLayout: (containerId: string) => void;
  onSelectNode?: (nodeId: string) => void;
  onFocusImageAlt?: () => void;
  onCommitEdit: () => void;
}

const SEMANTIC_TAGS: ReadonlyArray<{ value: SemanticHtmlTag; label: string }> = [
  { value: 'div', label: '<div> Container' },
  { value: 'section', label: '<section> Section' },
  { value: 'header', label: '<header> Header' },
  { value: 'nav', label: '<nav> Navigation' },
  { value: 'main', label: '<main> Main' },
  { value: 'article', label: '<article> Article' },
  { value: 'aside', label: '<aside> Aside' },
  { value: 'footer', label: '<footer> Footer' },
  { value: 'button', label: '<button> Button' },
  { value: 'a', label: '<a> Link' },
  { value: 'h1', label: '<h1> Heading 1' },
  { value: 'h2', label: '<h2> Heading 2' },
  { value: 'h3', label: '<h3> Heading 3' },
  { value: 'h4', label: '<h4> Heading 4' },
  { value: 'h5', label: '<h5> Heading 5' },
  { value: 'h6', label: '<h6> Heading 6' },
  { value: 'p', label: '<p> Paragraph' },
  { value: 'span', label: '<span> Inline' },
  { value: 'ul', label: '<ul> List' },
  { value: 'li', label: '<li> List Item' },
  { value: 'form', label: '<form> Form' },
];

const CURSOR_OPTIONS: ReadonlyArray<{ value: NodeCursorType; label: string }> = [
  { value: 'default', label: 'Default' },
  { value: 'pointer', label: 'Pointer (Hand)' },
  { value: 'grab', label: 'Grab' },
  { value: 'text', label: 'Text (I-Beam)' },
  { value: 'not-allowed', label: 'Not Allowed' },
];

const BOUND_UNITS: readonly CssUnitOption[] = ['auto', 'px', '%', 'vw', 'vh', 'dvh', 'rem'];
const INSET_UNITS: readonly CssUnitOption[] = ['auto', 'px', '%', 'rem'];

const CONTAINER_MAX_WIDTH_PRESETS: readonly NumericUnitPreset[] = [
  { label: 'Auto (None)', value: 0, keyword: 'auto' },
  { label: 'SM (640px)', value: 640, unit: 'px' },
  { label: 'MD (768px)', value: 768, unit: 'px' },
  { label: 'LG (1024px)', value: 1024, unit: 'px' },
  { label: 'XL (1280px)', value: 1280, unit: 'px' },
  { label: '2XL (1440px)', value: 1440, unit: 'px' },
];

const BOUND_PRESETS: readonly NumericUnitPreset[] = [
  { label: 'Auto (None)', value: 0, keyword: 'auto' },
  { label: '160 px', value: 160, unit: 'px' },
  { label: '320 px', value: 320, unit: 'px' },
  { label: '640 px', value: 640, unit: 'px' },
  { label: '100 %', value: 100, unit: '%' },
  { label: '100 vh', value: 100, unit: 'vh' },
];

const Z_INDEX_PRESETS: readonly NumericUnitPreset[] = [
  { label: 'Base (0)', value: 0 },
  { label: 'Sticky (10)', value: 10 },
  { label: 'Dropdown (20)', value: 20 },
  { label: 'Modal (50)', value: 50 },
  { label: 'Top (100)', value: 100 },
];

export function countActiveAdvancedSettings(node: DesignNode): number {
  let count = 0;
  if (node.semanticTag) count += 1;
  if (node.htmlId) count += 1;
  if (node.className) count += 1;
  if (node.ariaLabel) count += 1;
  if (node.cursor && node.cursor !== 'default') count += 1;
  if (node.pointerEvents && node.pointerEvents !== 'auto') count += 1;
  if (node.userSelect && node.userSelect !== 'auto') count += 1;
  if (node.physicsCollider === true) count += 1;
  if (node.physicsColliderSensor === true) count += 1;
  if (node.physicsColliderOneWay === true) count += 1;
  if (node.physicsColliderMoving === true) count += 1;
  if (node.physicsColliderSlope) count += 1;
  if (node.physicsColliderTerrain) count += 1;
  if (node.physicsColliderTerrainMode === 'smooth') count += 1;
  if (node.physicsColliderMaterial && node.physicsColliderMaterial !== 'default') count += 1;
  if (node.type === 'component-instance' && node.characterPhysicsKeyBindings && Object.keys(node.characterPhysicsKeyBindings).length > 0) count += 1;
  if (node.layoutChild?.position && node.layoutChild.position !== 'relative') count += 1;
  if (node.layoutChild?.zIndex && node.layoutChild.zIndex !== 0) count += 1;
  if (node.layoutChild && countActiveBounds(node.layoutChild) > 0) count += 1;
  if (node.tokenBindings && Object.keys(node.tokenBindings).length > 0) count += 1;
  return count;
}

export function InspectorAdvancedSection({
  selectedNode,
  parentNode,
  designTokens,
  project,
  activePageId,
  onUpdateSelected,
  onApplyAutoLayout,
  onSelectNode,
  onFocusImageAlt,
  onCommitEdit,
}: InspectorAdvancedSectionProps) {
  const [idDraft, setIdDraft] = useState<string | null>(null);
  const [classDraft, setClassDraft] = useState<string | null>(null);
  const [hrefDraft, setHrefDraft] = useState<string | null>(null);
  const [ariaDraft, setAriaDraft] = useState<string | null>(null);
  const [terrainProfileDraft, setTerrainProfileDraft] = useState('');
  const [showMinMax, setShowMinMax] = useState(false);
  const [pageOverviewOpen, setPageOverviewOpen] = useState(false);

  useEffect(() => {
    setIdDraft(null);
    setClassDraft(null);
    setHrefDraft(null);
    setAriaDraft(null);
  }, [selectedNode.id]);

  useEffect(() => {
    setTerrainProfileDraft(formatPhysicsTerrainProfile(selectedNode.physicsColliderTerrain));
  }, [selectedNode.id, selectedNode.physicsColliderTerrain]);

  const effectiveTag = selectedNode.semanticTag ?? resolveSemanticTag(selectedNode);
  const isImage = selectedNode.type === 'image';
  const isText = selectedNode.type === 'text';
  const isSection = selectedNode.type === 'frame' && selectedNode.isSection === true;
  const isGroup = selectedNode.type === 'group';
  const isInstance = selectedNode.type === 'component-instance';
  const supportsCharacterPhysicsCollider = selectedNode.type === 'frame' || selectedNode.type === 'rect' || selectedNode.type === 'ellipse' || selectedNode.type === 'path';
  const isContainer =
    selectedNode.type === 'frame' || isGroup || isShapeContainerNode(selectedNode);
  const parentLayout = parentNode?.layout;
  const isInsideAutoLayout = Boolean(parentLayout && parentLayout.mode !== 'none');

  const pageA11yReport = useMemo(() => {
    if (!project || !activePageId) return null;
    const page = project.pages.find((p) => p.id === activePageId);
    if (!page) return null;
    return auditPageAccessibility(project, page);
  }, [project, activePageId]);

  const nodeA11yIssues = useMemo(
    () => (pageA11yReport ? pageA11yReport.issues.filter((issue) => issue.nodeId === selectedNode.id) : []),
    [pageA11yReport, selectedNode.id],
  );

  const nodeUndeterminedChecks = useMemo(
    () =>
      pageA11yReport
        ? pageA11yReport.undeterminedChecks.filter((entry) => entry.nodeId === selectedNode.id)
        : [],
    [pageA11yReport, selectedNode.id],
  );

  const nodeA11yStatus: 'not-checked' | 'issues' | 'partial' | 'passed' = !pageA11yReport
    ? 'not-checked'
    : nodeA11yIssues.some((issue) => issue.severity === 'error' || issue.severity === 'warning')
      ? 'issues'
      : nodeUndeterminedChecks.length > 0 || nodeA11yIssues.length > 0
        ? 'partial'
        : isText || isImage || effectiveTag === 'button' || effectiveTag === 'a' || /^h[1-6]$/.test(effectiveTag)
          ? 'passed'
          : 'partial';

  const layoutChild: NodeLayoutChildConfig = {
    widthMode: 'fixed',
    heightMode: 'fixed',
    flexGrow: 1,
    position: 'relative',
    alignSelf: 'auto',
    ...(selectedNode.layoutChild ?? {}),
  };

  const commitLayoutChild = (patch: Partial<NodeLayoutChildConfig>, commit = true) => {
    const nextChild: NodeLayoutChildConfig = { ...layoutChild, ...patch };
    onUpdateSelected({ layoutChild: nextChild });
    if (isContainer && selectedNode.layout?.mode && selectedNode.layout.mode !== 'none') {
      onApplyAutoLayout(selectedNode.id);
    }
    if (parentNode && isInsideAutoLayout) {
      onApplyAutoLayout(parentNode.id);
    }
    if (commit) onCommitEdit();
  };

  const applyBound = (
    key: 'minWidth' | 'maxWidth' | 'minHeight' | 'maxHeight',
    payload: { kind: 'numeric' | 'keyword'; value: number; unit: CssUnitOption },
    commit: boolean,
  ) => {
    const cssKey = `${key}Value` as const;
    if (payload.unit === 'auto' || payload.value <= 0) {
      commitLayoutChild({ [key]: undefined, [cssKey]: undefined }, commit);
      return;
    }
    const lenUnit = toLengthUnit(payload.unit, 'px');
    commitLayoutChild(
      {
        [key]: lenUnit === 'px' ? payload.value : layoutChild[key],
        [cssKey]: { value: payload.value, unit: lenUnit },
      },
      commit,
    );
  };

  const updateInset = (
    side: keyof NodeInsetOffsets,
    payload: { kind: 'numeric' | 'keyword'; value: number; unit: CssUnitOption },
    commit: boolean,
  ) => {
    const nextInset: NodeInsetOffsets = { ...(layoutChild.inset ?? {}) };
    if (payload.unit === 'auto') {
      delete nextInset[side];
    } else {
      nextInset[side] = { value: payload.value, unit: toLengthUnit(payload.unit, 'px') };
    }
    commitLayoutChild(
      { inset: Object.keys(nextInset).length > 0 ? nextInset : undefined },
      commit,
    );
  };

  const activeBoundsCount = countActiveBounds(layoutChild);
  const positionType: LayoutChildPosition = layoutChild.position ?? 'relative';
  const showInsets = positionType !== 'relative';
  const showPinPresets = !isInsideAutoLayout || positionType === 'absolute';
  const activePinPreset = detectActivePinPreset(layoutChild.constraints);
  const hasCustomPositioning =
    positionType !== 'relative' ||
    activeBoundsCount > 0 ||
    (layoutChild.zIndex !== undefined && layoutChild.zIndex !== 0) ||
    Boolean(layoutChild.inset && Object.keys(layoutChild.inset).length > 0) ||
    Boolean(
      layoutChild.constraints &&
        (layoutChild.constraints.horizontal !== 'left' ||
          layoutChild.constraints.vertical !== 'top'),
    );

  // Design Token Binding slots relevant to this object type
  const colorTokens = designTokens.tokens.filter((t) => t.category === 'color');
  const radiusTokens = designTokens.tokens.filter((t) => t.category === 'radius');
  const spacingTokens = designTokens.tokens.filter((t) => t.category === 'spacing');
  const typographyTokens = designTokens.tokens.filter((t) => t.category === 'typography');

  const supportsFillToken = !isGroup && !isInstance && !isImage;
  const supportsStrokeToken = !isGroup && !isInstance && !isText;
  const supportsRadiusToken =
    selectedNode.type === 'rect' || selectedNode.type === 'frame' || isImage;
  const supportsSpacingToken =
    isContainer && Boolean(selectedNode.layout && selectedNode.layout.mode !== 'none');
  const supportsFontSizeToken = isText;

  const hasAnyTokenSection =
    (supportsFillToken && colorTokens.length > 0) ||
    (supportsStrokeToken && colorTokens.length > 0) ||
    (supportsRadiusToken && radiusTokens.length > 0) ||
    (supportsSpacingToken && spacingTokens.length > 0) ||
    (supportsFontSizeToken && typographyTokens.length > 0);

  const updateTokenBinding = (key: keyof NodeTokenBindings, tokenId: string) => {
    const nextBindings: NodeTokenBindings = { ...(selectedNode.tokenBindings ?? {}) };
    if (tokenId) {
      nextBindings[key] = tokenId;
    } else {
      delete nextBindings[key];
    }
    onUpdateSelected({
      tokenBindings: Object.keys(nextBindings).length > 0 ? nextBindings : undefined,
    });
    onCommitEdit();
  };

  const hasWebInteractionOverrides =
    Boolean(selectedNode.cursor && selectedNode.cursor !== 'default') ||
    Boolean(selectedNode.pointerEvents && selectedNode.pointerEvents !== 'auto') ||
    Boolean(selectedNode.userSelect && selectedNode.userSelect !== 'auto');

  return (
    <div class="folio-responsive-semantic-stack" data-testid="inspector-advanced-section">
      {/* 1. ACCESSIBILITY & ARIA-LABEL (DISTINCT FROM IMAGE ALT) */}
      <div class="folio-prop-group">
        <div class="folio-prop-header-row">
          <span class="folio-prop-label">Accessibility (A11y)</span>
          {selectedNode.ariaLabel && (
            <button
              type="button"
              class="folio-chip-btn"
              onClick={() => {
                onUpdateSelected({ ariaLabel: undefined });
                onCommitEdit();
              }}
            >
              Clear
            </button>
          )}
        </div>
        <input
          class="folio-web-attr-input"
          type="text"
          data-testid="inspector-aria-label-input"
          aria-label="ARIA accessible label"
          placeholder={
            isImage
              ? 'aria-label (optional; use Alt Text above for <img> alt)'
              : 'aria-label (for screen readers)'
          }
          value={ariaDraft ?? selectedNode.ariaLabel ?? ''}
          onFocus={(e) => setAriaDraft(e.currentTarget.value)}
          onInput={(e) => setAriaDraft(e.currentTarget.value)}
          onBlur={(e) => {
            const val = e.currentTarget.value.trim();
            setAriaDraft(null);
            onUpdateSelected({ ariaLabel: val || undefined });
            onCommitEdit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <div
          class="folio-a11y-status-box"
          aria-label="Automated Accessibility Checks"
          data-testid="inspector-a11y-status-box"
          data-a11y-status={nodeA11yStatus}
        >
          <div class="folio-prop-header-row" style={{ marginBottom: '4px' }}>
            <span class="framer-mini-kicker">Automated Accessibility Checks</span>
            <span
              class={`folio-context-pill folio-a11y-pill is-${nodeA11yStatus}`}
              data-testid="inspector-a11y-status-badge"
            >
              {nodeA11yStatus === 'not-checked'
                ? 'Not Checked'
                : nodeA11yStatus === 'issues'
                  ? 'Issues Found'
                  : nodeA11yStatus === 'partial'
                    ? 'Partial'
                    : 'Passed'}
            </span>
          </div>

          {nodeA11yStatus === 'not-checked' ? (
            <div class="folio-a11y-pass" data-testid="inspector-a11y-not-checked">
              <span class="folio-a11y-dot is-neutral" aria-hidden="true" />
              <span>Not checked — page context unavailable.</span>
            </div>
          ) : nodeA11yIssues.length > 0 || nodeUndeterminedChecks.length > 0 ? (
            <div class="folio-a11y-issues-list">
              {nodeA11yIssues.map((issue) => (
                <div key={issue.id} class={`folio-a11y-issue-row is-${issue.severity}`}>
                  <div class="folio-a11y-issue-text">
                    <strong>{issue.title}</strong>
                    <span>{issue.message}</span>
                  </div>
                  <div class="folio-inline-actions">
                    {issue.code === 'IMAGE_MISSING_ALT' && onFocusImageAlt && (
                      <button
                        type="button"
                        class="folio-chip-btn"
                        data-testid="inspector-a11y-edit-alt-btn"
                        onClick={onFocusImageAlt}
                      >
                        Edit Alt Text
                      </button>
                    )}
                    {issue.fix && (
                      <button
                        type="button"
                        class="folio-chip-btn is-accent"
                        data-testid={`inspector-a11y-fix-${issue.code}`}
                        onClick={() => {
                          const fixed = applyA11yQuickFixToNode(selectedNode, issue.fix!);
                          onUpdateSelected(fixed);
                          onCommitEdit();
                        }}
                      >
                        {issue.fix.label}
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {nodeUndeterminedChecks.map((check) => (
                <div
                  key={check.id}
                  class="folio-a11y-issue-row is-info"
                  data-testid="inspector-a11y-undetermined-row"
                >
                  <div class="folio-a11y-issue-text">
                    <strong>Contrast unable to determine</strong>
                    <span>{check.message}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : nodeA11yStatus === 'partial' ? (
            <div class="folio-a11y-pass" data-testid="inspector-a11y-partial">
              <span class="folio-a11y-dot is-partial" aria-hidden="true" />
              <span>No automated rules apply to this layer — review semantics manually.</span>
            </div>
          ) : (
            <div class="folio-a11y-pass" data-testid="inspector-a11y-passed">
              <span class="folio-a11y-dot is-pass" aria-hidden="true" />
              <span>Automated checks passed (static checks only; manual review recommended).</span>
            </div>
          )}

          {/* PAGE ACCESSIBILITY OVERVIEW */}
          {pageA11yReport && (
            <div
              class="folio-a11y-page-overview"
              data-testid="inspector-a11y-page-overview"
              style={{ marginTop: '8px', paddingTop: '6px', borderTop: '1px solid var(--border-subtle, rgba(255,255,255,0.08))' }}
            >
              <div class="folio-prop-header-row">
                <span class="framer-mini-kicker">
                  Page Overview ({pageA11yReport.errorCount}E · {pageA11yReport.warningCount}W ·{' '}
                  {pageA11yReport.undeterminedCount}P · {pageA11yReport.passedChecks}✓)
                </span>
                <button
                  type="button"
                  class="folio-chip-btn"
                  data-testid="inspector-a11y-page-overview-toggle"
                  aria-expanded={pageOverviewOpen}
                  onClick={() => setPageOverviewOpen((prev) => !prev)}
                >
                  {pageOverviewOpen
                    ? 'Hide'
                    : pageA11yReport.issues.length + pageA11yReport.undeterminedCount > 0
                      ? `Inspect (${pageA11yReport.issues.length + pageA11yReport.undeterminedCount})`
                      : 'Details'}
                </button>
              </div>
              {pageOverviewOpen && (
                <div
                  class="folio-a11y-issues-list"
                  data-testid="inspector-a11y-page-issues-list"
                  style={{ marginTop: '6px' }}
                >
                  {pageA11yReport.issues.length === 0 && pageA11yReport.undeterminedCount === 0 ? (
                    <span class="folio-field-hint">
                      {pageA11yReport.passedChecks > 0
                        ? `${pageA11yReport.passedChecks} automated page checks passed.`
                        : 'No automated page issues detected.'}
                    </span>
                  ) : (
                    <>
                      {pageA11yReport.issues.map((issue) => (
                        <div key={`page-${issue.id}`} class={`folio-a11y-issue-row is-${issue.severity}`}>
                          <div class="folio-a11y-issue-text">
                            <strong>
                              {issue.nodeName ? `${issue.nodeName}: ` : 'Page: '}
                              {issue.title}
                            </strong>
                            <span>{issue.message}</span>
                          </div>
                          {issue.nodeId && onSelectNode && issue.nodeId !== selectedNode.id && (
                            <button
                              type="button"
                              class="folio-chip-btn"
                              data-testid={`inspector-a11y-jump-${issue.nodeId}`}
                              onClick={() => onSelectNode(issue.nodeId!)}
                            >
                              Focus
                            </button>
                          )}
                        </div>
                      ))}
                      {pageA11yReport.undeterminedChecks.map((check) => (
                        <div key={`page-${check.id}`} class="folio-a11y-issue-row is-info">
                          <div class="folio-a11y-issue-text">
                            <strong>{check.nodeName}: Contrast Partial</strong>
                            <span>{check.message}</span>
                          </div>
                          {onSelectNode && check.nodeId !== selectedNode.id && (
                            <button
                              type="button"
                              class="folio-chip-btn"
                              data-testid={`inspector-a11y-jump-${check.nodeId}`}
                              onClick={() => onSelectNode(check.nodeId)}
                            >
                              Focus
                            </button>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 2. SEMANTIC HTML & LINK DESTINATION */}
      {!isImage && (
        <div class="folio-prop-group">
          <div class="folio-prop-header-row">
            <span class="folio-prop-label">Semantic HTML Tag</span>
            {selectedNode.semanticTag && (
              <button
                type="button"
                class="folio-chip-btn"
                title="Reset to default semantic tag"
                onClick={() => {
                  onUpdateSelected({ semanticTag: undefined });
                  onCommitEdit();
                }}
              >
                Auto
              </button>
            )}
          </div>
          <select
            class="select-field"
            aria-label="Semantic HTML tag"
            value={effectiveTag}
            onChange={(e) => {
              onUpdateSelected({ semanticTag: e.currentTarget.value as SemanticHtmlTag });
              onCommitEdit();
            }}
          >
            {SEMANTIC_TAGS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>

          {effectiveTag === 'a' && (
            <>
              <input
                class="folio-web-attr-input"
                type="text"
                aria-label="Link href"
                placeholder="https://example.com or /about"
                value={hrefDraft ?? selectedNode.href ?? ''}
                onFocus={(e) => setHrefDraft(e.currentTarget.value)}
                onInput={(e) => setHrefDraft(e.currentTarget.value)}
                onBlur={(e) => {
                  const val = e.currentTarget.value.trim();
                  setHrefDraft(null);
                  onUpdateSelected({ href: val || undefined });
                  onCommitEdit();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
              <label class="folio-checkbox-row">
                <input
                  type="checkbox"
                  aria-label="Open link in new tab"
                  checked={selectedNode.linkTarget === '_blank'}
                  onChange={(e) => {
                    onUpdateSelected({ linkTarget: e.currentTarget.checked ? '_blank' : undefined });
                    onCommitEdit();
                  }}
                />
                <span>Open in New Tab (noopener noreferrer)</span>
              </label>
            </>
          )}
        </div>
      )}

      {/* 3. HTML ATTRIBUTES: id, className */}
      <div class="folio-prop-group">
        <div class="folio-prop-header-row">
          <span class="folio-prop-label">{isSection ? 'Section Anchor & HTML Attributes' : 'HTML Attributes'}</span>
          {(selectedNode.htmlId || selectedNode.className) && (
            <button
              type="button"
              class="folio-chip-btn"
              onClick={() => {
                onUpdateSelected({ htmlId: undefined, className: undefined });
                onCommitEdit();
              }}
            >
              Reset
            </button>
          )}
        </div>
        <div class="folio-two-col">
          <input
            class="folio-web-attr-input"
            type="text"
            aria-label={isSection ? 'Section anchor ID' : 'HTML id attribute'}
            placeholder={isSection ? 'anchor id (e.g. pricing)' : 'id (e.g. hero-cta)'}
            value={idDraft ?? selectedNode.htmlId ?? ''}
            onFocus={(e) => setIdDraft(e.currentTarget.value)}
            onInput={(e) => setIdDraft(e.currentTarget.value)}
            onBlur={(e) => {
              const val = e.currentTarget.value.trim();
              setIdDraft(null);
              if (isSafeHtmlId(val)) {
                onUpdateSelected({ htmlId: val || undefined });
                onCommitEdit();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
          <input
            class="folio-web-attr-input"
            type="text"
            aria-label="CSS className attribute"
            placeholder="className"
            value={classDraft ?? selectedNode.className ?? ''}
            onFocus={(e) => setClassDraft(e.currentTarget.value)}
            onInput={(e) => setClassDraft(e.currentTarget.value)}
            onBlur={(e) => {
              const val = e.currentTarget.value.trim();
              setClassDraft(null);
              if (isSafeHtmlClassName(val)) {
                onUpdateSelected({ className: val || undefined });
                onCommitEdit();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        </div>
        {isSection && (
          <span class="folio-field-hint" data-testid="inspector-section-anchor-hint">
            {selectedNode.htmlId
              ? `Link to this section with #${selectedNode.htmlId}`
              : 'Add a section ID to enable #anchor navigation.'}
          </span>
        )}
      </div>

      {/* 4. WEB INTERACTION (CURSOR, POINTER EVENTS, USER SELECT) */}
      <div class="folio-prop-group">
        <div class="folio-prop-header-row">
          <span class="folio-prop-label">Web Interaction</span>
          {hasWebInteractionOverrides && (
            <button
              type="button"
              class="folio-chip-btn"
              onClick={() => {
                onUpdateSelected({
                  cursor: undefined,
                  pointerEvents: undefined,
                  userSelect: undefined,
                });
                onCommitEdit();
              }}
            >
              Reset
            </button>
          )}
        </div>

        <label class="field-label">
          Cursor
          <select
            class="select-field"
            aria-label="CSS Cursor"
            value={selectedNode.cursor ?? 'default'}
            onChange={(event) => {
              const next = event.currentTarget.value as NodeCursorType;
              onUpdateSelected({ cursor: next === 'default' ? undefined : next });
              onCommitEdit();
            }}
          >
            {CURSOR_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <div class="folio-dual-grid">
          <div class="framer-subcontrol">
            <span class="framer-mini-kicker">Pointer Events</span>
            <div class="framer-seg-row cols-2" role="group" aria-label="Pointer events">
              {(
                [
                  { value: 'auto', label: 'Auto' },
                  { value: 'none', label: 'None' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  class={`framer-seg-btn${(selectedNode.pointerEvents ?? 'auto') === opt.value ? ' is-active' : ''}`}
                  aria-pressed={(selectedNode.pointerEvents ?? 'auto') === opt.value}
                  onClick={() => {
                    onUpdateSelected({
                      pointerEvents: opt.value === 'auto' ? undefined : opt.value,
                    });
                    onCommitEdit();
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div class="framer-subcontrol">
            <span class="framer-mini-kicker">User Select</span>
            <div class="framer-seg-row cols-2" role="group" aria-label="User select">
              {(
                [
                  { value: 'auto', label: 'Auto' },
                  { value: 'none', label: 'None' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  class={`framer-seg-btn${(selectedNode.userSelect ?? 'auto') === opt.value ? ' is-active' : ''}`}
                  aria-pressed={(selectedNode.userSelect ?? 'auto') === opt.value}
                  onClick={() => {
                    onUpdateSelected({
                      userSelect: opt.value === 'auto' ? undefined : opt.value,
                    });
                    onCommitEdit();
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>


      {supportsCharacterPhysicsCollider && (
        <div class="folio-prop-group" data-testid="inspector-character-physics-collider">
          <div class="folio-prop-header-row">
            <span class="folio-prop-label">Character Physics</span>
            <span class="folio-field-hint">{selectedNode.physicsColliderSensor ? 'Sensor volume enabled' : selectedNode.physicsCollider ? 'Solid collider enabled' : 'No physics collision'}</span>
          </div>
          <button
            type="button"
            class={`framer-seg-btn${selectedNode.physicsCollider ? ' is-active' : ''}`}
            aria-pressed={selectedNode.physicsCollider === true}
            onClick={() => {
              onUpdateSelected({
                physicsCollider: selectedNode.physicsCollider ? undefined : true,
                physicsColliderSensor: selectedNode.physicsCollider ? undefined : selectedNode.physicsColliderSensor,
                physicsColliderOneWay: selectedNode.physicsCollider ? undefined : selectedNode.physicsColliderOneWay,
                physicsColliderMoving: selectedNode.physicsCollider ? undefined : selectedNode.physicsColliderMoving,
                physicsColliderSlope: selectedNode.physicsCollider ? undefined : selectedNode.physicsColliderSlope,
                physicsColliderTerrain: selectedNode.physicsCollider ? undefined : selectedNode.physicsColliderTerrain,
                physicsColliderTerrainMode: selectedNode.physicsCollider ? undefined : selectedNode.physicsColliderTerrainMode,
                physicsColliderMaterial: selectedNode.physicsCollider ? undefined : selectedNode.physicsColliderMaterial,
              });
              onCommitEdit();
            }}
          >
            {selectedNode.physicsCollider ? 'Disable Physics Collider' : 'Enable Solid Collider'}
          </button>
          <span class="folio-field-hint">Uses this object’s visible bounds in Character Controller previews and exports.</span>
          {selectedNode.physicsCollider === true && (
            <button
              type="button"
              data-testid="inspector-physics-sensor-toggle"
              class={`framer-seg-btn${selectedNode.physicsColliderSensor ? ' is-active' : ''}`}
              aria-pressed={selectedNode.physicsColliderSensor === true}
              onClick={() => {
                const enablingSensor = selectedNode.physicsColliderSensor !== true;
                onUpdateSelected({
                  physicsColliderSensor: enablingSensor ? true : undefined,
                  physicsColliderOneWay: undefined,
                  physicsColliderMoving: undefined,
                  physicsColliderSlope: undefined,
                  physicsColliderTerrain: undefined,
                  physicsColliderTerrainMode: undefined,
                  physicsColliderMaterial: undefined,
                });
                onCommitEdit();
              }}
            >
              {selectedNode.physicsColliderSensor ? 'Use Solid Collider' : 'Make Sensor Volume'}
            </button>
          )}
          {selectedNode.physicsColliderSensor === true && (
            <span class="folio-field-hint">Detects character overlap without blocking movement. Runtime emits bubbling `folio:physics-sensor-enter` and `folio:physics-sensor-exit` events with controller/instance scope and sensor node IDs in `event.detail`.</span>
          )}
          {selectedNode.physicsCollider === true && selectedNode.physicsColliderSensor !== true && (
            <>
              <button
                type="button"
                class={`framer-seg-btn${selectedNode.physicsColliderMoving ? ' is-active' : ''}`}
                aria-pressed={selectedNode.physicsColliderMoving === true}
                onClick={() => {
                  onUpdateSelected({ physicsColliderMoving: selectedNode.physicsColliderMoving ? undefined : true });
                  onCommitEdit();
                }}
              >
                {selectedNode.physicsColliderMoving ? 'Use Static Platform' : 'Make Moving Platform'}
              </button>
              <span class="folio-field-hint">Automatically measures this layer’s movement and carries grounded characters with it. Use animated position or a CSS transform in the exported page.</span>
              <div class="folio-prop-header-row">
                <span class="folio-prop-label">Terrain Surface</span>
                <span class="folio-field-hint">{selectedNode.physicsColliderSlope ? 'Ramp collision active' : 'Flat platform'}</span>
              </div>
              <div class="folio-segmented-control">
                <button
                  type="button"
                  data-testid="inspector-physics-slope-rising-right"
                  class={`framer-seg-btn${selectedNode.physicsColliderSlope === 'rising-right' ? ' is-active' : ''}`}
                  aria-pressed={selectedNode.physicsColliderSlope === 'rising-right'}
                  onClick={() => {
                    onUpdateSelected({
                      physicsColliderSlope: selectedNode.physicsColliderSlope === 'rising-right' ? undefined : 'rising-right',
                      physicsColliderTerrain: undefined,
                      physicsColliderTerrainMode: undefined,
                    });
                    onCommitEdit();
                  }}
                >
                  Ramp ↗
                </button>
                <button
                  type="button"
                  data-testid="inspector-physics-slope-rising-left"
                  class={`framer-seg-btn${selectedNode.physicsColliderSlope === 'rising-left' ? ' is-active' : ''}`}
                  aria-pressed={selectedNode.physicsColliderSlope === 'rising-left'}
                  onClick={() => {
                    onUpdateSelected({
                      physicsColliderSlope: selectedNode.physicsColliderSlope === 'rising-left' ? undefined : 'rising-left',
                      physicsColliderTerrain: undefined,
                      physicsColliderTerrainMode: undefined,
                    });
                    onCommitEdit();
                  }}
                >
                  Ramp ↖
                </button>
              </div>
              <span class="folio-field-hint">Turns this layer’s bounds into a triangular walkable ramp. Choose the uphill direction; collider bounds define the ramp shape.</span>
              <div class="folio-prop-header-row">
                <span class="folio-prop-label">Custom Terrain Profile</span>
                <span class="folio-field-hint">{selectedNode.physicsColliderTerrain ? 'Polyline active' : 'Optional'}</span>
              </div>
              <button
                type="button"
                data-testid="inspector-physics-terrain-toggle"
                class={`framer-seg-btn${selectedNode.physicsColliderTerrain ? ' is-active' : ''}`}
                aria-pressed={Boolean(selectedNode.physicsColliderTerrain)}
                onClick={() => {
                  const nextProfile = selectedNode.physicsColliderTerrain
                    ? undefined
                    : DEFAULT_PHYSICS_TERRAIN_PROFILE.map((point) => ({ ...point }));
                  onUpdateSelected({
                    physicsColliderTerrain: nextProfile,
                    physicsColliderTerrainMode: undefined,
                    physicsColliderSlope: undefined,
                  });
                  setTerrainProfileDraft(formatPhysicsTerrainProfile(nextProfile));
                  onCommitEdit();
                }}
              >
                {selectedNode.physicsColliderTerrain ? 'Use Flat / Ramp Surface' : 'Edit Custom Terrain'}
              </button>
              {selectedNode.physicsColliderTerrain && (
                <label class="folio-field-label">
                  Surface points (% x, % y)
                  <input
                    class="folio-web-attr-input"
                    type="text"
                    aria-label="Custom terrain surface points"
                    data-testid="inspector-physics-terrain-profile"
                    value={terrainProfileDraft}
                    placeholder="0,100; 35,65; 70,75; 100,100"
                    onInput={(event) => {
                      setTerrainProfileDraft(event.currentTarget.value);
                    }}
                    onBlur={() => {
                      const parsed = parsePhysicsTerrainProfile(terrainProfileDraft);
                      if (parsed) {
                        onUpdateSelected({ physicsColliderTerrain: parsed, physicsColliderSlope: undefined });
                        setTerrainProfileDraft(formatPhysicsTerrainProfile(parsed));
                        onCommitEdit();
                      } else {
                        setTerrainProfileDraft(formatPhysicsTerrainProfile(selectedNode.physicsColliderTerrain));
                      }
                    }}
                  />
                  <span class="folio-field-hint">Use 2–16 points. X must increase from 0 to 100; Y runs from top (0) to bottom (100). Example: 0,100; 35,65; 70,75; 100,100.</span>
                </label>
              )}
              {selectedNode.physicsColliderTerrain && (
                <label class="folio-field-label">
                  Terrain Interpolation
                  <select
                    class="folio-web-attr-input"
                    aria-label="Terrain interpolation"
                    data-testid="inspector-physics-terrain-mode"
                    value={selectedNode.physicsColliderTerrainMode ?? 'linear'}
                    onChange={(event) => {
                      const mode = event.currentTarget.value as NonNullable<DesignNode['physicsColliderTerrainMode']>;
                      onUpdateSelected({ physicsColliderTerrainMode: mode === 'linear' ? undefined : mode });
                      onCommitEdit();
                    }}
                  >
                    <option value="linear">Linear — straight segments</option>
                    <option value="smooth">Smooth — cubic spline</option>
                  </select>
                  <span class="folio-field-hint">Smooth mode rounds joins between authored points. Collision, normals, and exported shape use the same curve.</span>
                </label>
              )}
              <label class="folio-field-label">
                Surface Material
                <select
                  class="folio-web-attr-input"
                  aria-label="Physics surface material"
                  data-testid="inspector-physics-surface-material"
                  value={selectedNode.physicsColliderMaterial ?? 'default'}
                  onChange={(event) => {
                    const material = event.currentTarget.value as NonNullable<DesignNode['physicsColliderMaterial']>;
                    onUpdateSelected({ physicsColliderMaterial: material === 'default' ? undefined : material });
                    onCommitEdit();
                  }}
                >
                  <option value="default">Default — normal traction</option>
                  <option value="ice">Ice — low traction, keeps momentum</option>
                  <option value="mud">Mud — slower movement, strong grip</option>
                  <option value="rubber">Rubber — higher grip, slightly slower</option>
                </select>
                <span class="folio-field-hint">Changes grounded acceleration and braking. Material settings are preserved in preview and exports.</span>
              </label>
              <button
                type="button"
                class={`framer-seg-btn${selectedNode.physicsColliderOneWay ? ' is-active' : ''}`}
                aria-pressed={selectedNode.physicsColliderOneWay === true}
                onClick={() => {
                  onUpdateSelected({ physicsColliderOneWay: selectedNode.physicsColliderOneWay ? undefined : true });
                  onCommitEdit();
                }}
              >
                {selectedNode.physicsColliderOneWay ? 'Use Full Solid Collision' : 'Make One-way Platform'}
              </button>
              <span class="folio-field-hint">One-way platforms catch characters landing from above, but allow jumping through from below and passing through the sides. Hold Down and press Jump to drop through.</span>
            </>
          )}
        </div>
      )}

      {isInstance && selectedNode.type === 'component-instance' && (
        <div class="folio-prop-group" data-testid="inspector-component-physics-keybindings">
          <div class="folio-prop-header-row">
            <span class="folio-prop-label">Character Physics Controls</span>
            <span class="folio-field-hint">Per instance</span>
          </div>
          <span class="folio-field-hint">Overrides the component controller keys for this instance only. Empty fields inherit the component defaults.</span>
          {([
            ['left', 'Move Left'],
            ['right', 'Move Right'],
            ['run', 'Run'],
            ['jump', 'Jump'],
            ['crouch', 'Crouch'],
            ['attack', 'Attack'],
            ['dash', 'Dash'],
            ['hurt', 'Hurt'],
            ['die', 'Die'],
          ] as const satisfies readonly [keyof StateMachineCharacterPhysicsKeyBindings, string][]).map(([action, label]) => (
            <label class="folio-field-label" key={action}>
              {label}
              <input
                class="folio-web-attr-input"
                type="text"
                maxLength={32}
                aria-label={`Component Character Physics ${label} key`}
                data-testid={`inspector-component-physics-key-${action}`}
                placeholder="Inherit"
                value={selectedNode.characterPhysicsKeyBindings?.[action] ?? ''}
                onInput={(event) => {
                  const next: Partial<StateMachineCharacterPhysicsKeyBindings> = { ...(selectedNode.characterPhysicsKeyBindings ?? {}) };
                  const value = event.currentTarget.value.trim().toLowerCase();
                  if (value) next[action] = value;
                  else delete next[action];
                  onUpdateSelected({ characterPhysicsKeyBindings: Object.keys(next).length > 0 ? next : undefined });
                }}
                onBlur={onCommitEdit}
              />
            </label>
          ))}
        </div>
      )}

      {/* 5. POSITIONING, CONSTRAINTS, MIN/MAX BOUNDS & Z-INDEX */}
      <div class="folio-prop-group">
        <div class="folio-prop-header-row">
          <span class="folio-prop-label">Positioning &amp; Constraints</span>
          {hasCustomPositioning && (
            <button
              type="button"
              class="folio-chip-btn"
              onClick={() => {
                commitLayoutChild({
                  position: 'relative',
                  inset: undefined,
                  constraints: undefined,
                  zIndex: undefined,
                  minWidth: undefined,
                  maxWidth: undefined,
                  minHeight: undefined,
                  maxHeight: undefined,
                  minWidthValue: undefined,
                  maxWidthValue: undefined,
                  minHeightValue: undefined,
                  maxHeightValue: undefined,
                });
              }}
            >
              Reset
            </button>
          )}
        </div>

        <div class="framer-seg-row cols-4" role="group" aria-label="CSS Position Type">
          {(
            [
              { value: 'relative', label: 'Relative' },
              { value: 'absolute', label: 'Absolute' },
              { value: 'fixed', label: 'Fixed' },
              { value: 'sticky', label: 'Sticky' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              class={`framer-seg-btn${positionType === opt.value ? ' is-active' : ''}`}
              aria-pressed={positionType === opt.value}
              onClick={() =>
                commitLayoutChild({
                  position: opt.value as LayoutChildPosition,
                  ...(opt.value === 'sticky' && !layoutChild.inset?.top
                    ? { inset: { ...(layoutChild.inset ?? {}), top: { value: 0, unit: 'px' } } }
                    : {}),
                })
              }
            >
              {opt.label}
            </button>
          ))}
        </div>

        {showInsets && (
          <div class="folio-dual-grid">
            {(
              [
                { side: 'top', label: 'Top' },
                { side: 'right', label: 'Right' },
                { side: 'bottom', label: 'Bot' },
                { side: 'left', label: 'Left' },
              ] as const
            ).map((item) => {
              const current = layoutChild.inset?.[item.side];
              return (
                <NumericUnitInput
                  key={item.side}
                  label={item.label}
                  ariaLabel={`Inset ${item.side}`}
                  value={current?.value ?? 0}
                  unit={current?.unit ?? 'auto'}
                  units={INSET_UNITS}
                  min={-2000}
                  max={2000}
                  step={2}
                  allowNegative
                  onChange={(p) => updateInset(item.side, p, true)}
                />
              );
            })}
          </div>
        )}

        {showPinPresets && (
          <div class="framer-subcontrol">
            <span class="framer-mini-kicker">Pin Anchor</span>
            <div class="framer-pin-grid" role="group" aria-label="Pin anchor constraints">
              {PIN_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  class={`framer-seg-btn${activePinPreset === preset.id ? ' is-active' : ''}`}
                  title={preset.title}
                  aria-pressed={activePinPreset === preset.id}
                  onClick={() => commitLayoutChild({ constraints: preset.constraints })}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <NumericUnitInput
          label="Z"
          ariaLabel="Z-Index"
          value={Math.round(layoutChild.zIndex ?? 0)}
          unit=""
          units={['']}
          presets={Z_INDEX_PRESETS}
          min={-100}
          max={9999}
          step={1}
          precision={0}
          allowNegative
          onChange={(p) => commitLayoutChild({ zIndex: Math.round(p.value) })}
        />

        <div class="framer-minmax-wrap">
          <button
            type="button"
            class={`framer-minmax-toggle${showMinMax || activeBoundsCount > 0 ? ' is-active' : ''}`}
            aria-expanded={showMinMax}
            onClick={() => setShowMinMax((prev) => !prev)}
          >
            <span>Min / Max Bounds</span>
            <span class="framer-minmax-meta">
              {activeBoundsCount > 0 ? `${activeBoundsCount} active` : showMinMax ? 'Hide' : 'Set'}
            </span>
          </button>
          {showMinMax && (
            <div class="framer-minmax-panel">
              <div class="folio-dual-grid">
                <NumericUnitInput
                  label="MinW"
                  ariaLabel="Min Width"
                  value={resolveBound(layoutChild, 'minWidth').value}
                  unit={resolveBound(layoutChild, 'minWidth').unit}
                  units={BOUND_UNITS}
                  presets={BOUND_PRESETS}
                  min={0}
                  max={4000}
                  step={8}
                  onChange={(p) => applyBound('minWidth', p, true)}
                />
                <NumericUnitInput
                  label="MaxW"
                  ariaLabel="Max Width"
                  value={resolveBound(layoutChild, 'maxWidth').value}
                  unit={resolveBound(layoutChild, 'maxWidth').unit}
                  units={BOUND_UNITS}
                  presets={CONTAINER_MAX_WIDTH_PRESETS}
                  min={0}
                  max={4000}
                  step={8}
                  onChange={(p) => applyBound('maxWidth', p, true)}
                />
                <NumericUnitInput
                  label="MinH"
                  ariaLabel="Min Height"
                  value={resolveBound(layoutChild, 'minHeight').value}
                  unit={resolveBound(layoutChild, 'minHeight').unit}
                  units={BOUND_UNITS}
                  presets={BOUND_PRESETS}
                  min={0}
                  max={4000}
                  step={8}
                  onChange={(p) => applyBound('minHeight', p, true)}
                />
                <NumericUnitInput
                  label="MaxH"
                  ariaLabel="Max Height"
                  value={resolveBound(layoutChild, 'maxHeight').value}
                  unit={resolveBound(layoutChild, 'maxHeight').unit}
                  units={BOUND_UNITS}
                  presets={BOUND_PRESETS}
                  min={0}
                  max={4000}
                  step={8}
                  onChange={(p) => applyBound('maxHeight', p, true)}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 6. DESIGN TOKEN BINDINGS (CONTEXTUAL PER NODE TYPE) */}
      {hasAnyTokenSection && (
        <div class="folio-prop-group" data-testid="inspector-token-bindings">
          <div class="folio-prop-header-row">
            <span class="folio-prop-label">Design Token Bindings</span>
            {selectedNode.tokenBindings && Object.keys(selectedNode.tokenBindings).length > 0 && (
              <button
                type="button"
                class="folio-chip-btn"
                onClick={() => {
                  onUpdateSelected({ tokenBindings: undefined });
                  onCommitEdit();
                }}
              >
                Unbind All
              </button>
            )}
          </div>

          {supportsFillToken && colorTokens.length > 0 && (
            <select
              class="select-field folio-token-select"
              aria-label="Fill design token"
              value={selectedNode.tokenBindings?.fill ?? ''}
              onChange={(e) => updateTokenBinding('fill', e.currentTarget.value)}
            >
              <option value="">{isText ? 'Text Color: Custom' : 'Fill: Custom'}</option>
              {colorTokens.map((t) => (
                <option key={t.id} value={t.id}>
                  {isText ? 'Text Color' : 'Fill'}: {t.name}
                </option>
              ))}
            </select>
          )}

          {supportsStrokeToken && colorTokens.length > 0 && (
            <select
              class="select-field folio-token-select"
              aria-label="Stroke design token"
              value={selectedNode.tokenBindings?.stroke ?? ''}
              onChange={(e) => updateTokenBinding('stroke', e.currentTarget.value)}
            >
              <option value="">Border / Stroke: Custom</option>
              {colorTokens.map((t) => (
                <option key={t.id} value={t.id}>
                  Border / Stroke: {t.name}
                </option>
              ))}
            </select>
          )}

          {supportsRadiusToken && radiusTokens.length > 0 && (
            <select
              class="select-field folio-token-select"
              aria-label="Radius design token"
              value={selectedNode.tokenBindings?.radius ?? ''}
              onChange={(e) => updateTokenBinding('radius', e.currentTarget.value)}
            >
              <option value="">Corner Radius: Custom</option>
              {radiusTokens.map((t) => (
                <option key={t.id} value={t.id}>
                  Corner Radius: {t.name}
                </option>
              ))}
            </select>
          )}

          {supportsSpacingToken && spacingTokens.length > 0 && (
            <div class="folio-two-col">
              <select
                class="select-field folio-token-select"
                aria-label="Gap design token"
                value={selectedNode.tokenBindings?.gap ?? ''}
                onChange={(e) => updateTokenBinding('gap', e.currentTarget.value)}
              >
                <option value="">Gap: Custom</option>
                {spacingTokens.map((t) => (
                  <option key={t.id} value={t.id}>
                    Gap: {t.name}
                  </option>
                ))}
              </select>
              <select
                class="select-field folio-token-select"
                aria-label="Padding design token"
                value={selectedNode.tokenBindings?.padding ?? ''}
                onChange={(e) => updateTokenBinding('padding', e.currentTarget.value)}
              >
                <option value="">Padding: Custom</option>
                {spacingTokens.map((t) => (
                  <option key={t.id} value={t.id}>
                    Padding: {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {supportsFontSizeToken && typographyTokens.length > 0 && (
            <select
              class="select-field folio-token-select"
              aria-label="Font size design token"
              value={selectedNode.tokenBindings?.fontSize ?? ''}
              onChange={(e) => updateTokenBinding('fontSize', e.currentTarget.value)}
            >
              <option value="">Font Size: Custom</option>
              {typographyTokens.map((t) => (
                <option key={t.id} value={t.id}>
                  Font Size: {t.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
    </div>
  );
}
