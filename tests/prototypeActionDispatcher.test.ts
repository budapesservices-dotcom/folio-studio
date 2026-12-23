import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolioPage } from '../src/core/document/types';
import { dispatchPrototypeAction } from '../src/app/workspace/prototypeActionDispatcher';

const pageA = { id: 'page-home', name: 'Home' } as FolioPage;
const pageB = { id: 'page-about', name: 'About' } as FolioPage;

describe('Prototype Main Canvas action dispatcher', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('navigates through the existing Main Canvas workspace and selected page', () => {
    const calls: string[] = [];
    dispatchPrototypeAction({ type: 'navigatePage', targetPageId: 'page-about' }, {
      pages: [pageA, pageB],
      openMainCanvas: () => calls.push('open-main'),
      setActiveEditorId: (id) => calls.push(`editor:${id}`),
      switchPage: (page) => calls.push(`page:${page.id}`),
      setNotice: (message) => calls.push(`notice:${message}`),
    });
    expect(calls).toEqual(['open-main', 'editor:main', 'page:page-about']);
  });

  it('fails closed when a navigation target does not exist', () => {
    const calls: string[] = [];
    dispatchPrototypeAction({ type: 'navigatePage', targetPageId: 'missing' }, {
      pages: [pageA],
      openMainCanvas: () => calls.push('open-main'),
      setActiveEditorId: () => calls.push('editor'),
      switchPage: () => calls.push('switch-page'),
      setNotice: (message) => calls.push(message),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('target page was not found');
  });

  it('scrolls the Main Canvas to an existing section without installing a scroll observer', () => {
    const scrollIntoView = vi.fn();
    const section = { getAttribute: (name: string) => name === 'data-node-id' ? 'section-hero' : null, scrollIntoView };
    vi.stubGlobal('document', { querySelectorAll: () => [section] });
    dispatchPrototypeAction({ type: 'scrollToSection', sectionId: 'section-hero', behavior: 'instant' }, {
      pages: [pageA],
      openMainCanvas: vi.fn(),
      setActiveEditorId: vi.fn(),
      switchPage: vi.fn(),
      setNotice: vi.fn(),
    });
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'center', inline: 'center' });
  });

  it('rejects unsafe external URL schemes and uses noopener for validated new tabs', () => {
    const calls: string[] = [];
    const click = vi.fn(() => calls.push('click'));
    const createElement = vi.fn(() => {
      anchor = { click, remove: vi.fn(() => calls.push('remove')) };
      return anchor;
    });
    let anchor: Record<string, unknown> = {};
    const createElement = vi.fn(() => {
      anchor = { click, remove: vi.fn(() => calls.push('remove')) };
      return anchor;
    });
    const body = {
      appendChild: vi.fn(() => calls.push('append')),
    };
    vi.stubGlobal('document', {
      body,
      createElement,
    });
    vi.stubGlobal('window', { location: { href: 'https://folio.example/app', assign: vi.fn() } });
    const notice = vi.fn();
    const options = {
      pages: [pageA],
      openMainCanvas: vi.fn(),
      setActiveEditorId: vi.fn(),
      switchPage: vi.fn(),
      setNotice: notice,
    };

    dispatchPrototypeAction({ type: 'externalUrl', url: 'javascript:alert(1)', newTab: true }, options);
    expect(notice).toHaveBeenCalledWith('Prototype external URL must use HTTP or HTTPS.');
    expect(createElement).not.toHaveBeenCalled();

    dispatchPrototypeAction({ type: 'externalUrl', url: 'https://example.test/path', newTab: true }, options);
    expect(createElement).toHaveBeenCalledOnce();
    expect(anchor.href).toBe('https://example.test/path');
    expect(anchor.target).toBe('_blank');
    expect(anchor.rel).toBe('noopener noreferrer');
    expect(anchor.referrerPolicy).toBe('no-referrer');
    expect(click).toHaveBeenCalledOnce();
    expect(body.appendChild).toHaveBeenCalledOnce();
  });
});
