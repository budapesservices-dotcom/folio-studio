import type { AssetReference, AssetProvenance, FolioProject } from './types';

export const PROJECT_ASSET_LICENSE_REPORT_PATH = 'licenses/asset-licenses.json';
export const PROJECT_ASSET_CREDITS_PATH = 'CREDITS.md';
export const PROJECT_ASSET_CREDITS_HTML_PATH = 'licenses/credits.html';

export interface ProjectAssetLicenseRecord {
  readonly assetId: string;
  readonly assetName: string;
  readonly mediaKind: 'image' | 'video';
  readonly mimeType: string;
  readonly provenance: AssetProvenance;
}

export interface UnverifiedExternalMediaReference {
  readonly kind: 'image' | 'video';
  readonly reference: 'asset' | 'background-fill';
  readonly name?: string;
  readonly url: string;
}

export interface ProjectAssetLicenseReport {
  readonly schemaVersion: 1;
  readonly projectId: string;
  readonly projectName: string;
  readonly projectUpdatedAt: string;
  readonly records: readonly ProjectAssetLicenseRecord[];
  readonly unverifiedExternalReferences: readonly UnverifiedExternalMediaReference[];
  readonly notice: string;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function collectUnverifiedExternalReferences(project: FolioProject): UnverifiedExternalMediaReference[] {
  const found = new Map<string, UnverifiedExternalMediaReference>();

  for (const asset of project.assets) {
    if ((asset.kind === 'image' || asset.kind === 'video') && !asset.provenance && isHttpUrl(asset.source)) {
      found.set(`asset:${asset.id}`, {
        kind: asset.kind,
        reference: 'asset',
        name: asset.name,
        url: asset.source,
      });
    }
  }

  const visited = new Set<object>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== 'object' || value === null || visited.has(value)) return;
    visited.add(value);
    const record = value as Record<string, unknown>;
    if (
      (record.type === 'image' || record.type === 'video') &&
      typeof record.url === 'string' &&
      isHttpUrl(record.url) &&
      typeof record.assetId !== 'string'
    ) {
      found.set(`fill:${record.type}:${record.url}`, {
        kind: record.type,
        reference: 'background-fill',
        url: record.url,
      });
    }
    for (const child of Object.values(record)) visit(child);
  };

  for (const page of project.pages) visit(page.document.nodes);
  for (const component of project.components) visit(component.document.nodes);

  return Array.from(found.values()).sort((a, b) =>
    a.url < b.url ? -1 : a.url > b.url ? 1 : 0,
  );
}

export function createProjectAssetLicenseReport(project: FolioProject): ProjectAssetLicenseReport {
  const records = project.assets
    .filter((asset): asset is AssetReference & { provenance: AssetProvenance } =>
      (asset.kind === 'image' || asset.kind === 'video') && Boolean(asset.provenance),
    )
    .map((asset) => ({
      assetId: asset.id,
      assetName: asset.name,
      mediaKind: asset.kind === 'video' ? 'video' as const : 'image' as const,
      mimeType: asset.mimeType,
      provenance: asset.provenance,
    }));

  return {
    schemaVersion: 1,
    projectId: project.metadata.id,
    projectName: project.metadata.name,
    projectUpdatedAt: project.metadata.updatedAt,
    records,
    unverifiedExternalReferences: collectUnverifiedExternalReferences(project),
    notice: 'This report is an import-time provenance snapshot, not a legal opinion or a warranty of copyright, model, trademark, privacy, or other rights clearance. Verify the linked license and any additional rights before redistribution or commercial use.',
  };
}

export function serializeProjectAssetLicenseReport(project: FolioProject): string {
  return `${JSON.stringify(createProjectAssetLicenseReport(project), null, 2)}\n`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeMarkdown(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/([\\*_\[\]<>])/g, '\\$1');
}

function creditLine(provenance: AssetProvenance): string {
  if (provenance.attributionText.trim()) return provenance.attributionText.trim();
  return provenance.creatorName ? `Media by ${provenance.creatorName}` : `Media from ${provenance.provider}`;
}

export function buildProjectAssetCreditsMarkdown(project: FolioProject): string {
  const report = createProjectAssetLicenseReport(project);
  const lines = [
    '# Media Credits & License Provenance',
    '',
    `Project: **${escapeMarkdown(report.projectName)}** (${report.projectId})`,
    '',
    'This file records the source and license metadata captured when third-party media was imported into FOLIO. The same structured records are available in `licenses/asset-licenses.json` and on each asset in `project.json`.',
    '',
    '## Imported third-party media',
    '',
  ];

  if (report.records.length === 0) {
    lines.push('No third-party stock-media provenance records are attached to project assets.', '');
  } else {
    for (const record of report.records) {
      const p = record.provenance;
      lines.push(
        `### ${escapeMarkdown(record.assetName)}`,
        '',
        `- **Type:** ${record.mediaKind} (${record.mimeType})`,
        `- **Provider:** ${escapeMarkdown(p.provider)}`,
        `- **Creator:** ${escapeMarkdown(p.creatorName ?? 'Not stated by provider')}`,
        `- **Credit line:** ${escapeMarkdown(creditLine(p))}`,
        `- **Source page:** [Open source](${p.assetPageUrl})`,
        `- **Original media URL:** <${p.sourceUrl}>`,
        `- **License:** [${escapeMarkdown(p.licenseName)}](${p.licenseUrl})`,
        `- **Attribution required:** ${p.attributionRequired ? 'Yes' : 'No (credit retained when available)'}`,
        `- **Metadata captured:** ${p.retrievedAt}`,
        ...(p.creatorUrl ? [`- **Creator profile:** [${escapeMarkdown(p.creatorName ?? 'Creator')}](${p.creatorUrl})`] : []),
        ...(p.licenseVersion ? [`- **License version:** ${escapeMarkdown(p.licenseVersion)}`] : []),
        ...(p.apiGuidelinesUrl ? [`- **Provider API guidelines:** [Read guidelines](${p.apiGuidelinesUrl})`] : []),
        '',
      );
    }
  }

  lines.push('## External URLs without imported license metadata', '');
  if (report.unverifiedExternalReferences.length === 0) {
    lines.push('None detected.', '');
  } else {
    lines.push(
      'The following media references did not include a verified provider/license snapshot when this archive was created. They are intentionally not described as royalty-free or cleared for reuse. Confirm your rights and add the required credit/license terms before publishing.',
      '',
    );
    for (const item of report.unverifiedExternalReferences) {
      lines.push(
        `- **${item.kind} / ${item.reference}${item.name ? ` / ${escapeMarkdown(item.name)}` : ''}:** <${item.url}>`,
      );
    }
    lines.push('');
  }

  lines.push(
    '## Important rights notice',
    '',
    report.notice,
    '',
    'For Creative Commons works, follow the exact license linked above, including attribution, indication of changes, and ShareAlike requirements where applicable. For stock-media APIs, also follow the provider API guidelines. API search permission and a license label do not automatically clear model releases, trademarks, privacy/publicity rights, or other third-party rights.',
    '',
  );
  return `${lines.join('\n')}\n`;
}

export function buildProjectAssetCreditsHtml(project: FolioProject): string {
  const report = createProjectAssetLicenseReport(project);
  const records = report.records.map((record) => {
    const p = record.provenance;
    const creator = p.creatorUrl
      ? `<a href="${escapeHtml(p.creatorUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.creatorName ?? 'Creator')}</a>`
      : escapeHtml(p.creatorName ?? 'Creator not stated');
    const guidelines = p.apiGuidelinesUrl
      ? `<p>Provider API guidelines: <a href="${escapeHtml(p.apiGuidelinesUrl)}" target="_blank" rel="noopener noreferrer">Review guidelines</a></p>`
      : '';
    const version = p.licenseVersion ? `<p>License version: ${escapeHtml(p.licenseVersion)}</p>` : '';
    return `<li><strong>${escapeHtml(record.assetName)}</strong><p>${escapeHtml(creditLine(p))}</p><p>Creator: ${creator}</p><p>Source page: <a href="${escapeHtml(p.assetPageUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.provider)} media page</a></p><p>Original media URL: <a href="${escapeHtml(p.sourceUrl)}" target="_blank" rel="noopener noreferrer">Open original media</a></p><p>License: <a href="${escapeHtml(p.licenseUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.licenseName)}</a></p><p>Attribution required: ${p.attributionRequired ? 'Yes' : 'No (credit retained when available)'}</p>${version}${guidelines}<p>Metadata captured: ${escapeHtml(p.retrievedAt)}</p></li>`;
  });
  const unverified = report.unverifiedExternalReferences.map((item) =>
    `<li><strong>${escapeHtml(item.kind)} — unverified external URL</strong>: <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.url)}</a>. Confirm permission and attribution before publishing.</li>`,
  );
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Media credits and licenses</title>',
    '<style>body{font:16px/1.6 system-ui,sans-serif;max-width:860px;margin:40px auto;padding:0 20px;color:#242424}li{margin:20px 0}p{margin:4px 0}a{overflow-wrap:anywhere}small{color:#555}</style></head>',
    '<body>',
    `<h1>Media credits &amp; licenses</h1><p>Project: ${escapeHtml(report.projectName)}</p>`,
    '<h2>Imported third-party media</h2>',
    records.length > 0 ? `<ul>${records.join('')}</ul>` : '<p>No third-party stock-media provenance records are attached.</p>',
    '<h2>External URLs without license metadata</h2>',
    unverified.length > 0 ? `<ul>${unverified.join('')}</ul>` : '<p>None detected.</p>',
    `<h2>Rights notice</h2><p>${escapeHtml(report.notice)}</p>`,
    '<p><small>Follow the linked license and the provider API guidelines. API access does not automatically clear model releases, trademarks, privacy/publicity rights, or other third-party rights.</small></p>',
    '</body></html>',
  ].join('\n');
}
