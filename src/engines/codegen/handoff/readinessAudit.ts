import { TOKEN_BINDING_ALLOWED_NODE_TYPES } from '../../../core/document/tokens';
import type {
  DesignNode,
  FolioPage,
  FolioProject,
  NodeTokenBindings,
} from '../../../core/document/types';
import { extractAssetBinaryBytesSync } from '../../../core/persistence/assetStore';
import { resolveBoneAnimationExportWarning } from '../../animation/videoExport';
import { auditPageAccessibility } from '../a11yAudit';
import { toCssClassName } from '../sanitize';
import type {
  ExportReadinessAuditOptions,
  ExportReadinessCategorySummary,
  ExportReadinessItem,
  ExportReadinessReport,
  ReadinessCategory,
} from './types';

const GENERIC_LAYER_NAME_PATTERN =
  /^(?:frame|rectangle|rect|ellipse|circle|text|group|path|vector|image|layer|component|shape|line|polygon|star|box)(?:\s*[-_#]?\s*\d+)?$/i;

const LARGE_ASSET_WARN_BYTES = 500 * 1024;

const CATEGORY_LABELS: Record<ReadinessCategory, string> = {
  accessibility: 'Accessibility',
  naming: 'Layer Naming',
  assets: 'Assets & Fonts',
  runtime: 'Runtime & Logic',
  tokens: 'Design Tokens',
};

const BINDABLE_PROPS: readonly (keyof NodeTokenBindings)[] = [
  'fill',
  'stroke',
  'radius',
  'gap',
  'padding',
  'fontSize',
];

function isNodeBindableForProp(node: DesignNode, prop: keyof NodeTokenBindings): boolean {
  if (!TOKEN_BINDING_ALLOWED_NODE_TYPES[prop].has(node.type)) return false;
  switch (prop) {
    case 'fill': {
      if (!('style' in node) || !node.style || !('fill' in node.style)) return false;
      const fill = node.style.fill;
      return Boolean(fill && fill !== 'transparent' && fill !== 'none');
    }
    case 'stroke': {
      if (!('style' in node) || !node.style || !('stroke' in node.style)) return false;
      return Boolean(node.style.stroke && (node.style.strokeWidth ?? 0) > 0);
    }
    case 'radius': {
      if (!('style' in node) || !node.style || !('radius' in node.style)) return false;
      return (node.style.radius ?? 0) > 0;
    }
    case 'gap':
      return (node.type === 'frame' || node.type === 'group') && Boolean(node.layout && node.layout.mode !== 'none' && node.layout.gap > 0);
    case 'padding':
      return (node.type === 'frame' || node.type === 'group') && Boolean(
        node.layout && node.layout.mode !== 'none' && (
          node.layout.padding.top > 0
          || node.layout.padding.right > 0
          || node.layout.padding.bottom > 0
          || node.layout.padding.left > 0
        ),
      );
    case 'fontSize':
      return node.type === 'text';
  }
}

function auditPageNamingHygiene(page: FolioPage, items: ExportReadinessItem[]): number {
  let genericCount = 0;
  let duplicateSlugCount = 0;
  const seenSlugs = new Map<string, DesignNode>();
  const visibleNodes = page.document.nodes.filter((n) => n.visible && n.onCanvas !== false);

  for (const node of visibleNodes) {
    const trimmed = node.name.trim();
    if (!trimmed || GENERIC_LAYER_NAME_PATTERN.test(trimmed)) {
      genericCount += 1;
      items.push({
        id: `naming-generic:${page.id}:${node.id}`,
        category: 'naming',
        severity: 'warning',
        pageId: page.id,
        pageName: page.name,
        nodeId: node.id,
        nodeName: node.name,
        title: `Generic layer name "${node.name || 'Unnamed'}"`,
        message: `Exports as CSS class ".${toCssClassName('f', node.name, node.id)}". Rename semantically (e.g. "Hero Title", "Pricing Card") for cleaner handoff code.`,
      });
    }

    const normalizedSlug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (normalizedSlug && !GENERIC_LAYER_NAME_PATTERN.test(trimmed)) {
      const existing = seenSlugs.get(normalizedSlug);
      if (existing && existing.id !== node.id && existing.parentId === node.parentId) {
        duplicateSlugCount += 1;
        items.push({
          id: `naming-dup:${page.id}:${node.id}`,
          category: 'naming',
          severity: 'info',
          pageId: page.id,
          pageName: page.name,
          nodeId: node.id,
          nodeName: node.name,
          title: `Duplicate sibling name "${node.name}"`,
          message: `Shares the same name as another sibling on "${page.name}", requiring hashed class suffixes in exported CSS.`,
        });
      } else if (!existing) {
        seenSlugs.set(normalizedSlug, node);
      }
    }
  }

  return genericCount === 0 && duplicateSlugCount === 0 ? 1 : 0;
}

/**
 * Performs a multi-page, framework-independent Export Readiness Audit across 5 categories:
 * 1. Accessibility (WCAG 2.1 AA across all pages)
 * 2. Layer & Component Naming Hygiene
 * 3. Asset & Font Integrity
 * 4. Interactive Runtime Transparency (Node Logic HTTP modes, Bone Rig caveats, custom scripts)
 * 5. Design System Token Coverage
 */
export function auditProjectExportReadiness(
  project: FolioProject,
  options: ExportReadinessAuditOptions = {},
): ExportReadinessReport {
  const items: ExportReadinessItem[] = [];
  const passedByCategory: Record<ReadinessCategory, number> = {
    accessibility: 0,
    naming: 0,
    assets: 0,
    runtime: 0,
    tokens: 0,
  };

  // 1. Accessibility across all pages
  for (const page of project.pages) {
    const a11y = auditPageAccessibility(project, page, options.themeId);
    passedByCategory.accessibility += a11y.passedChecks;
    for (const issue of a11y.issues) {
      items.push({
        id: `a11y:${page.id}:${issue.id}`,
        category: 'accessibility',
        severity: issue.severity === 'error' ? 'blocker' : issue.severity === 'warning' ? 'warning' : 'info',
        pageId: page.id,
        pageName: page.name,
        nodeId: issue.nodeId,
        nodeName: issue.nodeName,
        title: issue.title,
        message: issue.message,
        detail: issue.detail,
        a11yFix: issue.fix,
      });
    }
  }

  // 2. Naming Hygiene across all pages + master components
  for (const page of project.pages) {
    passedByCategory.naming += auditPageNamingHygiene(page, items);
  }
  let genericComponentCount = 0;
  for (const comp of project.components) {
    const trimmed = comp.name.trim();
    if (!trimmed || GENERIC_LAYER_NAME_PATTERN.test(trimmed)) {
      genericComponentCount += 1;
      items.push({
        id: `naming-comp:${comp.id}`,
        category: 'naming',
        severity: 'warning',
        title: `Generic component name "${comp.name}"`,
        message: 'Master Component name is generic; rename it to a descriptive PascalCase component name before React handoff.',
      });
    }
  }
  if (project.components.length > 0 && genericComponentCount === 0) {
    passedByCategory.naming += 1;
  }

  // 3. Asset & Font Integrity
  const assetsById = new Map(project.assets.map((asset) => [asset.id, asset]));
  let assetIssues = 0;
  for (const page of project.pages) {
    for (const node of page.document.nodes) {
      if (node.type !== 'image' || !node.visible || node.onCanvas === false) continue;
      const asset = assetsById.get(node.assetId);
      if (!asset) {
        assetIssues += 1;
        items.push({
          id: `asset-missing:${page.id}:${node.id}`,
          category: 'assets',
          severity: 'blocker',
          pageId: page.id,
          pageName: page.name,
          nodeId: node.id,
          nodeName: node.name,
          title: `Missing image asset on "${node.name}"`,
          message: `References asset "${node.assetId}" which is missing from the project library. Re-attach an image before exporting.`,
        });
        continue;
      }
      const bytes = extractAssetBinaryBytesSync(asset);
      const hasUrlFallback = Boolean(asset.source?.trim() || asset.sha256);
      if (!bytes && !hasUrlFallback) {
        assetIssues += 1;
        items.push({
          id: `asset-empty:${page.id}:${node.id}`,
          category: 'assets',
          severity: 'blocker',
          pageId: page.id,
          pageName: page.name,
          nodeId: node.id,
          nodeName: node.name,
          title: `Unresolved binary for "${asset.name}"`,
          message: 'Asset binary data is not materialized in memory or local storage; exported bundle may have a broken image.',
        });
      } else if (bytes && bytes.byteLength > LARGE_ASSET_WARN_BYTES) {
        assetIssues += 1;
        const sizeKb = Math.round(bytes.byteLength / 1024);
        items.push({
          id: `asset-large:${page.id}:${node.id}`,
          category: 'assets',
          severity: 'warning',
          pageId: page.id,
          pageName: page.name,
          nodeId: node.id,
          nodeName: node.name,
          title: `Large image asset "${asset.name}" (${sizeKb} KB)`,
          message: 'Consider compressing or resizing above 500 KB images for faster static page loads.',
        });
      }
    }
  }
  if (assetIssues === 0) {
    passedByCategory.assets += 1;
  }

  // 4. Runtime & Logic Transparency
  let simHttpCount = 0;
  let liveHttpCount = 0;
  let simSocketCount = 0;
  for (const graph of project.logicGraphs) {
    for (const logicNode of graph.nodes) {
      if (logicNode.type === 'network.http' || logicNode.type === 'source.external') {
        if (logicNode.data.executionMode === 'live') liveHttpCount += 1;
        else simHttpCount += 1;
      } else if (logicNode.type === 'network.socket') {
        simSocketCount += 1;
      }
    }
  }
  if (simHttpCount > 0) {
    items.push({
      id: 'runtime:sim-http',
      category: 'runtime',
      severity: 'info',
      title: `${simHttpCount} simulated HTTP / External Data node${simHttpCount === 1 ? '' : 's'}`,
      message: 'Runs in offline simulation mode in exported bundles. Switch to Live HTTP mode and configure the proxy endpoint for production API calls.',
    });
  }
  if (liveHttpCount > 0) {
    items.push({
      id: 'runtime:live-http',
      category: 'runtime',
      severity: 'warning',
      title: `${liveHttpCount} live HTTP node${liveHttpCount === 1 ? '' : 's'} require proxy`,
      message: 'Exported code calls POST /api/logic/http-proxy with zero client secrets. Ensure your host serves the compatible proxy route.',
    });
  }
  if (simSocketCount > 0) {
    items.push({
      id: 'runtime:sim-socket',
      category: 'runtime',
      severity: 'warning',
      title: `${simSocketCount} WebSocket node${simSocketCount === 1 ? '' : 's'} (simulation only)`,
      message: 'Live WebSocket transport is not enabled in static export bundles; developers should wire a real WebSocket client.',
    });
  }
  for (const page of project.pages) {
    const boneWarning = resolveBoneAnimationExportWarning(
      project,
      page,
      null,
      options.target === 'react' ? 'react-tsx' : 'html5',
    );
    if (boneWarning) {
      items.push({
        id: `runtime:bone:${page.id}`,
        category: 'runtime',
        severity: 'warning',
        pageId: page.id,
        pageName: page.name,
        title: `Bone animation note on "${page.name}"`,
        message: boneWarning.message,
      });
    }
  }
  if (liveHttpCount === 0 && simSocketCount === 0) {
    passedByCategory.runtime += 1;
  }

  // 5. Design System Token Coverage
  let bindablePropertyCount = 0;
  let boundPropertyCount = 0;
  for (const page of project.pages) {
    for (const node of page.document.nodes) {
      if (!node.visible || node.onCanvas === false) continue;
      for (const prop of BINDABLE_PROPS) {
        if (!isNodeBindableForProp(node, prop)) continue;
        bindablePropertyCount += 1;
        if (node.tokenBindings?.[prop]) {
          boundPropertyCount += 1;
        }
      }
    }
  }
  const tokenCoveragePercent =
    bindablePropertyCount === 0
      ? 100
      : Math.round((boundPropertyCount / bindablePropertyCount) * 100);

  if (bindablePropertyCount > 0 && tokenCoveragePercent < 40) {
    items.push({
      id: 'tokens:low-coverage',
      category: 'tokens',
      severity: 'info',
      title: `Design token coverage is ${tokenCoveragePercent}% (${boundPropertyCount}/${bindablePropertyCount})`,
      message: 'Binding more colors, radii, spacing, and font sizes to Design Tokens makes Light/Dark theming and developer CSS variables cleaner.',
    });
  } else {
    passedByCategory.tokens += 1;
  }

  // Aggregate counts
  const categoryOrder: ReadinessCategory[] = [
    'accessibility',
    'naming',
    'assets',
    'runtime',
    'tokens',
  ];

  let blockerCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  let fixableA11yCount = 0;

  const catCounters = new Map<
    ReadinessCategory,
    { blocker: number; warning: number; info: number }
  >(categoryOrder.map((cat) => [cat, { blocker: 0, warning: 0, info: 0 }]));

  for (const item of items) {
    const c = catCounters.get(item.category)!;
    if (item.severity === 'blocker') {
      blockerCount += 1;
      c.blocker += 1;
    } else if (item.severity === 'warning') {
      warningCount += 1;
      c.warning += 1;
    } else if (item.severity === 'info') {
      infoCount += 1;
      c.info += 1;
    }
    if (item.a11yFix) {
      fixableA11yCount += 1;
    }
  }

  const passedCount = categoryOrder.reduce((sum, cat) => sum + passedByCategory[cat], 0);
  const categories: ExportReadinessCategorySummary[] = categoryOrder.map((category) => {
    const c = catCounters.get(category)!;
    return {
      category,
      label: CATEGORY_LABELS[category],
      blockerCount: c.blocker,
      warningCount: c.warning,
      infoCount: c.info,
      passedCount: passedByCategory[category],
    };
  });

  const status: ExportReadinessReport['status'] =
    blockerCount > 0 ? 'needs-attention' : warningCount > 0 ? 'warnings' : 'ready';

  return {
    status,
    pageCount: project.pages.length,
    componentCount: project.components.length,
    blockerCount,
    warningCount,
    infoCount,
    passedCount,
    fixableA11yCount,
    tokenCoveragePercent,
    boundPropertyCount,
    bindablePropertyCount,
    categories,
    items,
  };
}
