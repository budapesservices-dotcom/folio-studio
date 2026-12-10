import { useEffect, useState } from 'preact/hooks';

/**
 * Resolves the active DOM container for studio portals (dropdowns, popovers,
 * context menus, modals).
 *
 * When a subtree such as `.app-shell` enters browser Fullscreen, the browser
 * places that element into the Top Layer and hides anything mounted outside it
 * (including children of `document.body`). Mounting portals into
 * `document.fullscreenElement` when active keeps every dropdown and menu
 * visible in fullscreen while falling back to `document.body` otherwise.
 */
export function getStudioPortalContainer(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const fs = document.fullscreenElement;
  if (fs instanceof HTMLElement && fs !== document.documentElement) {
    return fs;
  }
  return document.body ?? (document.documentElement instanceof HTMLElement ? document.documentElement : null);
}

/**
 * Reactive hook returning the current studio portal host element.
 * Subscribes to `fullscreenchange` so already-open dropdowns, popovers, or
 * modals seamlessly re-host into or out of the fullscreen Top Layer.
 */
export function useStudioPortalContainer(): HTMLElement | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const [container, setContainer] = useState<HTMLElement | null>(() => getStudioPortalContainer());

  useEffect(() => {
    const syncContainer = () => {
      const next = getStudioPortalContainer();
      setContainer((prev) => (prev === next ? prev : next));
    };
    syncContainer();
    document.addEventListener('fullscreenchange', syncContainer);
    document.addEventListener('webkitfullscreenchange', syncContainer as EventListener);
    return () => {
      document.removeEventListener('fullscreenchange', syncContainer);
      document.removeEventListener('webkitfullscreenchange', syncContainer as EventListener);
    };
  }, []);

  return container;
}
