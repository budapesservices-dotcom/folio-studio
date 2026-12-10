import { getPageApplicationId, getProjectApplications } from '../../../core/document/applications';
import { collectProjectGoogleFonts } from '../../../core/document/fonts';
import {
  getProjectDesignTokens,
  resolveDesignTokenValue,
  toCssVariableName,
} from '../../../core/document/tokens';
import type { FolioProject } from '../../../core/document/types';
import { toPageFileSlug, toPascalCase } from '../sanitize';
import type { CodeOutputTarget, CompiledCodeFile } from '../types';
import type { ExportCodeProfile } from './types';

function escapeMdCell(raw: string): string {
  return raw.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '—';
}

/**
 * Generates a structured Developer Handoff specification (`HANDOFF.md`) covering:
 * - Export target & cleanliness profile
 * - Applications & page route map
 * - Design Tokens table across themes (linked to `tokens.json`)
 * - Master Component props, variants, and slots contracts
 * - Fonts & asset inventory
 * - Runtime & integration notes
 */
export function generateDeveloperHandoffMarkdown(
  project: FolioProject,
  options: {
    target?: CodeOutputTarget;
    exportProfile?: ExportCodeProfile;
  } = {},
): string {
  const target: CodeOutputTarget = options.target ?? 'html-css';
  const exportProfile: ExportCodeProfile = options.exportProfile ?? 'studio-synced';
  const applications = getProjectApplications(project);
  const tokens = getProjectDesignTokens(project);
  const googleFonts = collectProjectGoogleFonts(project);

  const lines: string[] = [
    `# ${project.metadata.name} — Developer Handoff Guide`,
    '',
    'Generated deterministically from **FOLIO Studio** to accelerate engineering integration.',
    '',
    '## Export Summary',
    '',
    `- **Output Target**: ${target === 'react' ? 'React + TypeScript + Vite (`src/`)' : 'Static HTML5 + CSS (`pages/`, `styles/`)'}`,
    `- **Code Cleanliness Profile**: ${exportProfile === 'clean-production' ? 'Clean Production (unused `data-folio-id` attributes stripped from static nodes)' : 'Studio-Synced (`data-folio-id` preserved on all mapped nodes for Code ↔ Canvas sync)'}`,
    `- **Applications / Pages**: ${applications.length} app${applications.length === 1 ? '' : 's'} · ${project.pages.length} page${project.pages.length === 1 ? '' : 's'}`,
    `- **Master Components**: ${project.components.length}`,
    `- **Design Tokens**: ${tokens.tokens.length} tokens across ${tokens.themes.length} theme${tokens.themes.length === 1 ? '' : 's'} (machine-readable copy in \`tokens.json\`)`,
    '',
    '## Pages & Routes',
    '',
    '| Application | Page | Route | Output File | Breakpoints |',
    '| :--- | :--- | :--- | :--- | :--- |',
  ];

  for (const page of project.pages) {
    const appId = getPageApplicationId(project, page);
    const app = applications.find((item) => item.id === appId);
    const slug = toPageFileSlug(page.route, page.name);
    const outputFile = target === 'react'
      ? `src/pages/${toPascalCase(page.name, 'Page')}Page.tsx`
      : `pages/${slug}.html`;
    const bpLabel = `Desktop ${page.document.width}px · Tablet ≤1024px · Mobile ≤640px`;
    lines.push(
      `| ${escapeMdCell(app?.name ?? 'Main App')} | ${escapeMdCell(page.name)} | \`${escapeMdCell(page.route)}\` | \`${outputFile}\` | ${bpLabel} |`,
    );
  }
  lines.push('');

  // Design Tokens section
  lines.push('## Design Tokens (`tokens.json`)');
  lines.push('');
  if (tokens.tokens.length === 0) {
    lines.push('No project design tokens are defined yet.');
    lines.push('');
  } else {
    const themeHeaders = tokens.themes.map((theme) => escapeMdCell(theme.name));
    lines.push(`| Token | CSS Variable | Category | ${themeHeaders.join(' | ')} |`);
    lines.push(`| :--- | :--- | :--- | ${themeHeaders.map(() => ':---').join(' | ')} |`);
    for (const token of tokens.tokens) {
      const cssVar = toCssVariableName(token.name);
      const themeCols = tokens.themes.map((theme) => {
        const res = resolveDesignTokenValue(tokens, token.id, theme.id);
        return res.ok ? `\`${res.cssValue}\`` : '—';
      });
      lines.push(
        `| ${escapeMdCell(token.name)} | \`${escapeMdCell(cssVar)}\` | ${token.category} | ${themeCols.join(' | ')} |`,
      );
    }
    lines.push('');
  }

  // Master Components Contract section
  lines.push('## Component Contracts');
  lines.push('');
  if (project.components.length === 0) {
    lines.push('No Master Components are defined in this project.');
    lines.push('');
  } else {
    for (const component of project.components) {
      const compName = toPascalCase(component.name, 'Component');
      lines.push(`### \`${compName}\` (${component.name})`);
      lines.push('');
      const variants = component.variants ?? [];
      const slots = component.slots ?? [];
      if (variants.length > 0) {
        lines.push('**Variant Props:**');
        for (const axis of variants) {
          const opts = axis.options.map((opt) => `\`"${opt.label}"\``).join(' | ');
          const defaultOpt = axis.options.find((opt) => opt.id === axis.defaultOptionId)?.label;
          lines.push(`- \`${axis.name}\`: ${opts}${defaultOpt ? ` (default: \`"${defaultOpt}"\`)` : ''}`);
        }
        lines.push('');
      }
      if (slots.length > 0) {
        lines.push('**Content Slots:**');
        for (const slot of slots) {
          lines.push(
            `- \`${slot.name}\`${slot.description ? ` — ${slot.description}` : ''}${slot.defaultText ? ` (default: \`"${slot.defaultText}"\`)` : ''}`,
          );
        }
        lines.push('');
      }
      if (component.nodeLogicEnabled) {
        lines.push('- **Node Logic**: Scoped component logic enabled.');
        lines.push('');
      }
      if (variants.length === 0 && slots.length === 0 && !component.nodeLogicEnabled) {
        lines.push('Static reusable component with no custom variants or slots.');
        lines.push('');
      }
    }
  }

  // Typography & Assets
  lines.push('## Fonts & Assets');
  lines.push('');
  const customFonts = project.assets.filter((asset) => asset.kind === 'font');
  if (googleFonts.length > 0) {
    lines.push(`- **Google Fonts**: ${googleFonts.map((f) => `\`${f}\``).join(', ')}`);
  }
  if (customFonts.length > 0) {
    lines.push(`- **Custom Uploaded Fonts**: ${customFonts.map((f) => `\`${f.name}\``).join(', ')}`);
  }
  if (googleFonts.length === 0 && customFonts.length === 0) {
    lines.push('- **Fonts**: System / web-safe font stack only.');
  }
  lines.push(`- **Project Assets**: ${project.assets.length} asset${project.assets.length === 1 ? '' : 's'}`);
  if (project.assets.length > 0) {
    lines.push('');
    lines.push('| Asset Name | MIME Type | Dimensions |');
    lines.push('| :--- | :--- | :--- |');
    for (const asset of project.assets) {
      const dims = asset.width && asset.height ? `${asset.width}×${asset.height}px` : '—';
      lines.push(`| ${escapeMdCell(asset.name)} | \`${escapeMdCell(asset.mimeType)}\` | ${dims} |`);
    }
  }
  lines.push('');

  // Runtime & Integration Notes
  const logicGraphCount = project.logicGraphs.length;
  const customModules = project.codeModules ?? [];
  lines.push('## Runtime & Integration Notes');
  lines.push('');
  lines.push(`- **Node Logic Graphs**: ${logicGraphCount}`);
  lines.push(`- **Preserved Custom / Extension Modules**: ${customModules.length}`);
  if (customModules.length > 0) {
    for (const mod of customModules) {
      lines.push(`  - \`${mod.path}\` (${mod.mapping})`);
    }
  }
  lines.push('- **Tokens Integration**: Import `tokens.json` into Style Dictionary, Tailwind config, or reference CSS custom properties directly from `styles/tokens.css`.');
  lines.push('');

  return lines.join('\n');
}

export function compileHandoffMarkdownFile(
  project: FolioProject,
  options: {
    target?: CodeOutputTarget;
    exportProfile?: ExportCodeProfile;
  } = {},
): CompiledCodeFile {
  return {
    id: 'handoff:markdown-spec',
    path: 'HANDOFF.md',
    language: 'markdown',
    category: 'generated',
    readOnly: true,
    content: generateDeveloperHandoffMarkdown(project, options),
    description: 'Auto-generated Developer Handoff specification covering routes, Design Tokens, component contracts, fonts, and assets.',
    mappings: [],
  };
}
