import {
  getProjectDesignTokens,
  resolveDesignTokenValue,
  toCssVariableName,
  toDesignTokenThemeSlug,
} from '../../../core/document/tokens';
import type {
  DesignTokenCategory,
  DesignTokenDefinition,
  FolioProject,
} from '../../../core/document/types';
import type { CompiledCodeFile } from '../types';

function toDtcgType(category: DesignTokenCategory): string {
  switch (category) {
    case 'color':
      return 'color';
    case 'spacing':
    case 'radius':
    case 'typography':
      return 'dimension';
  }
}

function normalizeTokenKey(token: DesignTokenDefinition): string {
  const cssVar = toCssVariableName(token.name).replace(/^--/, '').trim();
  if (cssVar) return cssVar;
  return token.id;
}

/**
 * Generates a W3C Design Tokens Community Group (DTCG) compatible JSON payload
 * containing all FOLIO design tokens, resolved values, CSS custom property names,
 * and multi-theme overrides (e.g. Light / Dark).
 */
export function generateW3cDesignTokensJson(project: FolioProject): string {
  const collection = getProjectDesignTokens(project);
  const activeTheme =
    collection.themes.find((theme) => theme.id === collection.activeThemeId)
    ?? collection.themes[0];

  const groups: Record<DesignTokenCategory, Record<string, unknown>> = {
    color: {},
    spacing: {},
    radius: {},
    typography: {},
  };

  for (const token of collection.tokens) {
    const activeResolution = resolveDesignTokenValue(
      collection,
      token.id,
      activeTheme?.id ?? collection.activeThemeId,
    );
    if (!activeResolution.ok) continue;

    const themesMap: Record<string, string> = {};
    for (const theme of collection.themes) {
      const themeResolution = resolveDesignTokenValue(collection, token.id, theme.id);
      if (!themeResolution.ok) continue;
      themesMap[toDesignTokenThemeSlug(theme.name)] = themeResolution.cssValue;
    }

    const cssVar = toCssVariableName(token.name);
    const tokenKey = normalizeTokenKey(token);
    groups[token.category][tokenKey] = {
      $type: toDtcgType(token.category),
      $value: activeResolution.cssValue,
      $description: token.description || `${token.name} (${cssVar})`,
      $extensions: {
        'com.folio.studio': {
          id: token.id,
          name: token.name,
          layer: token.layer,
          cssVar,
          themes: themesMap,
        },
      },
    };
  }

  const root: Record<string, unknown> = {
    $schema: 'https://tr.designtokens.org/format/',
    $description: `W3C Design Tokens exported from FOLIO Studio for "${project.metadata.name}".`,
    $extensions: {
      'com.folio.studio': {
        projectName: project.metadata.name,
        activeTheme: activeTheme ? toDesignTokenThemeSlug(activeTheme.name) : 'default',
        themes: collection.themes.map((theme) => ({
          id: theme.id,
          name: theme.name,
          slug: toDesignTokenThemeSlug(theme.name),
        })),
      },
    },
  };

  for (const category of ['color', 'spacing', 'radius', 'typography'] as const) {
    if (Object.keys(groups[category]).length > 0) {
      root[category] = groups[category];
    }
  }

  return `${JSON.stringify(root, null, 2)}\n`;
}

export function compileTokensJsonFile(project: FolioProject): CompiledCodeFile {
  return {
    id: 'handoff:tokens-json',
    path: 'tokens.json',
    language: 'json',
    category: 'generated',
    readOnly: true,
    content: generateW3cDesignTokensJson(project),
    description: 'W3C Design Tokens (DTCG) JSON export with Light/Dark theme mappings for Style Dictionary & Tailwind.',
    mappings: [],
  };
}
