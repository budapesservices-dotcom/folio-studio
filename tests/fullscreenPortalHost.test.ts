import { afterEach, describe, expect, it } from 'vitest';
import { getStudioPortalContainer } from '../src/shared/ui/portalHost';
import toolOptionsBarSource from '../src/app/ToolOptionsBar.tsx?raw';
import inspectorInteractiveStateSource from '../src/app/workspace/InspectorInteractiveStateSection.tsx?raw';
import studioContextMenuSource from '../src/shared/ui/StudioContextMenu.tsx?raw';
import motionTimelinePanelSource from '../src/app/workspace/MotionTimelinePanel.tsx?raw';
import motionTimelineViewSource from '../src/app/workspace/MotionTimelineView.tsx?raw';
import motionGraphEditorSource from '../src/app/workspace/MotionGraphEditor.tsx?raw';
import motionExportModalSource from '../src/app/workspace/MotionExportModal.tsx?raw';
import canvasWindowsSource from '../src/app/workspace/CanvasWindows.tsx?raw';

describe('Fullscreen-safe Studio Portal Host', () => {
  const originalDocument = globalThis.document;
  const originalHTMLElement = globalThis.HTMLElement;

  afterEach(() => {
    Object.defineProperty(globalThis, 'document', {
      value: originalDocument,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'HTMLElement', {
      value: originalHTMLElement,
      configurable: true,
      writable: true,
    });
  });

  it('targets document.fullscreenElement when a subtree like .app-shell is fullscreen and falls back to document.body otherwise', () => {
    class MockHTMLElement {
      constructor(readonly tagName: string) {}
    }
    const mockHtml = new MockHTMLElement('HTML');
    const mockBody = new MockHTMLElement('BODY');
    const mockAppShell = new MockHTMLElement('DIV');

    Object.defineProperty(globalThis, 'HTMLElement', {
      value: MockHTMLElement,
      configurable: true,
      writable: true,
    });

    // Not fullscreen -> document.body
    Object.defineProperty(globalThis, 'document', {
      value: {
        fullscreenElement: null,
        documentElement: mockHtml,
        body: mockBody,
      },
      configurable: true,
      writable: true,
    });
    expect(getStudioPortalContainer()).toBe(mockBody);

    // .app-shell fullscreen -> .app-shell (stays inside browser Top Layer)
    Object.defineProperty(globalThis, 'document', {
      value: {
        fullscreenElement: mockAppShell,
        documentElement: mockHtml,
        body: mockBody,
      },
      configurable: true,
      writable: true,
    });
    expect(getStudioPortalContainer()).toBe(mockAppShell);

    // document.documentElement fullscreen -> document.body (body is already inside documentElement)
    Object.defineProperty(globalThis, 'document', {
      value: {
        fullscreenElement: mockHtml,
        documentElement: mockHtml,
        body: mockBody,
      },
      configurable: true,
      writable: true,
    });
    expect(getStudioPortalContainer()).toBe(mockBody);
  });

  it('routes every studio dropdown, popover, context menu, and modal portal through useStudioPortalContainer instead of raw document.body', () => {
    const portalModules: ReadonlyArray<[string, string]> = [
      ['ToolOptionsBar.tsx', toolOptionsBarSource],
      ['InspectorInteractiveStateSection.tsx', inspectorInteractiveStateSource],
      ['StudioContextMenu.tsx', studioContextMenuSource],
      ['MotionTimelinePanel.tsx', motionTimelinePanelSource],
      ['MotionGraphEditor.tsx', motionGraphEditorSource],
      ['MotionExportModal.tsx', motionExportModalSource],
      ['CanvasWindows.tsx', canvasWindowsSource],
    ];

    for (const [name, source] of portalModules) {
      expect(source, `${name} should use useStudioPortalContainer`).toContain('useStudioPortalContainer');
      expect(source, `${name} should not portal directly to document.body`).not.toMatch(
        /createPortal\([\s\S]*?,\s*document\.body\s*,?\s*\)/,
      );
    }

    // MotionTimelineView stays stateless/hook-free and receives portalHost from MotionTimelinePanel
    expect(motionTimelinePanelSource).toContain('portalHost={portalHost}');
    expect(motionTimelineViewSource).not.toContain('useStudioPortalContainer');
    expect(motionTimelineViewSource).toContain('portalHost ? createPortal(');
    expect(motionTimelineViewSource).not.toMatch(/createPortal\([\s\S]*?,\s*document\.body\s*,?\s*\)/);
  });
});
