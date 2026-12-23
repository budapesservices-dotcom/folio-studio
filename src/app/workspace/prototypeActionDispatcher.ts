import type { FolioPage, PrototypeAction } from '../../core/document/types';

export interface PrototypeActionDispatcherOptions {
  pages: readonly FolioPage[];
  openMainCanvas: () => void;
  setActiveEditorId: (editorId: 'main') => void;
  switchPage: (page: FolioPage) => void;
  setNotice: (message: string) => void;
}

/** Routes Prototype side effects through existing workspace navigation and the active Main Canvas. */
export function dispatchPrototypeAction(
  action: PrototypeAction,
  options: PrototypeActionDispatcherOptions,
): void {
  if (action.type === 'navigatePage') {
    const targetPage = options.pages.find((page) => page.id === action.targetPageId);
    if (!targetPage) {
      options.setNotice('Prototype navigation target page was not found.');
      return;
    }
    options.openMainCanvas();
    options.setActiveEditorId('main');
    options.switchPage(targetPage);
    return;
  }

  if (action.type === 'scrollToSection') {
    const target = Array.from(document.querySelectorAll<HTMLElement | SVGElement>('[data-node-id]'))
      .find((element) => element.getAttribute('data-node-id') === action.sectionId);
    if (!target) {
      options.setNotice('Prototype scroll target section was not found in the active Canvas.');
      return;
    }
    target.scrollIntoView({
      behavior: action.behavior === 'smooth' ? 'smooth' : 'auto',
      block: 'center',
      inline: 'center',
    });
    return;
  }

  if (action.type === 'externalUrl') {
    let target: URL;
    try {
      target = new URL(action.url, window.location.href);
    } catch {
      options.setNotice('Prototype external URL is invalid.');
      return;
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      options.setNotice('Prototype external URL must use HTTP or HTTPS.');
      return;
    }
    if (action.newTab) {
      const link = document.createElement('a');
      link.href = target.toString();
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.referrerPolicy = 'no-referrer';
      link.hidden = true;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } else {
      window.location.assign(target.toString());
    }
  }
}
