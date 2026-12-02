import { describe, expect, it } from 'vitest';
import type { ComponentDefinition } from '../src/core/document/types';
import {
  createTemplatePackage,
  getLatestPublishedTemplateVersion,
  isTemplateDraftDirty,
  publishTemplateVersion,
  saveTemplateDraft,
  submitTemplateToShop,
  validateTemplatePackageRecord,
  type TemplatePackageContent,
  type TemplatePackageMetadata,
} from '../src/core/templates/templatePackage';

const metadata: TemplatePackageMetadata = {
  name: 'Aurora Component',
  author: 'FOLIO Admin',
  releaseDate: '2026-12-02',
  kind: 'component',
};

const content: TemplatePackageContent = {
  components: [{ id: 'component-1', name: 'Aurora', createdAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z', document: { nodes: [] } } as unknown as ComponentDefinition],
  animations: [{ id: 'animation-1' } as unknown as NonNullable<TemplatePackageContent['animations']>[number]],
};

describe('Universal Template Package', () => {
  it('creates a stable private admin template and derives detected contents', () => {
    const record = createTemplatePackage(
      { ownerType: 'admin', metadata, content },
      { id: 'template-1', now: '2026-12-02T10:00:00.000Z' },
    );

    expect(record.id).toBe('template-1');
    expect(record.publication).toBe('private');
    expect(record.currentVersion).toBeNull();
    expect(record.draft.manifest.componentCount).toBe(1);
    expect(record.draft.manifest.animationCount).toBe(1);
    expect(record.draft.revision).toBe(1);
    expect(validateTemplatePackageRecord(record)).toEqual([]);
  });

  it('saves edits under the same ID without changing published history', () => {
    const initial = createTemplatePackage(
      { ownerType: 'admin', metadata, content },
      { id: 'template-1', now: '2026-12-02T10:00:00.000Z' },
    );
    const published = publishTemplateVersion(initial, 'official', '2026-12-02T11:00:00.000Z');
    const updated = saveTemplateDraft(
      published,
      { ...metadata, name: 'Aurora Component Plus' },
      { ...content, nodes: [{ id: 'extra-node' } as unknown as NonNullable<TemplatePackageContent['nodes']>[number]] },
      '2026-12-02T12:00:00.000Z',
    );

    expect(updated.id).toBe(initial.id);
    expect(updated.currentVersion).toBe('1.0.0');
    expect(updated.versions).toHaveLength(1);
    expect(updated.versions[0].metadata.name).toBe('Aurora Component');
    expect(updated.draft.metadata.name).toBe('Aurora Component Plus');
    expect(isTemplateDraftDirty(updated)).toBe(true);

    const republished = publishTemplateVersion(updated, 'official', '2026-12-02T13:00:00.000Z');
    expect(republished.id).toBe(initial.id);
    expect(republished.currentVersion).toBe('1.0.1');
    expect(republished.versions).toHaveLength(2);
    expect(republished.publication).toBe('official');
    expect(isTemplateDraftDirty(republished)).toBe(false);
  });

  it('requires community templates to be submitted before Shop publication', () => {
    const community = createTemplatePackage(
      { ownerType: 'community', metadata, content },
      { id: 'community-template-1', now: '2026-12-02T10:00:00.000Z' },
    );

    expect(community.publication).toBe('shop-draft');
    expect(() => publishTemplateVersion(community, 'shop')).toThrow(/submitted and approved/i);
    const pending = submitTemplateToShop(community);
    const published = publishTemplateVersion(pending, 'shop', '2026-12-02T11:00:00.000Z');
    expect(published.publication).toBe('shop-published');
    expect(getLatestPublishedTemplateVersion(published)?.channel).toBe('shop');
  });

  it('does not let community-owned templates publish as official FOLIO templates', () => {
    const community = createTemplatePackage(
      { ownerType: 'community', metadata, content },
      { id: 'community-template-2', now: '2026-12-02T10:00:00.000Z' },
    );
    expect(() => publishTemplateVersion(community, 'official')).toThrow(/only admin-owned/i);
  });

  it('rejects metadata with invalid release dates and mismatched content kinds', () => {
    expect(() => createTemplatePackage(
      { ownerType: 'admin', metadata: { ...metadata, releaseDate: '2026-02-30' }, content },
    )).toThrow(/valid YYYY-MM-DD/i);
    expect(() => createTemplatePackage(
      { ownerType: 'admin', metadata: { ...metadata, kind: 'page' }, content },
    )).toThrow(/Page template must contain/i);
  });
});
