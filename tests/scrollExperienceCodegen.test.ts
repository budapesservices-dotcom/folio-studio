
import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { createMorphPresetSnapshot } from '../src/core/document/pathMorph';
import { getActivePage } from '../src/core/document/project';
import type { AnimationClip, RectNode, ScrollTriggerConfig } from '../src/core/document/types';
import {
  buildLivePreviewMorphScript,
  buildLivePreviewScrollScript,
  compilePageAnimationsCss,
} from '../src/engines/animation/codegen';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler';

const trigger: ScrollTriggerConfig = {
  enabled: true,
  axis: 'vertical',
  triggerNodeId: 'scroll-section',
  start: { triggerEdge: 'start', viewportEdge: 'end' },
  end: { triggerEdge: 'end', viewportEdge: 'start' },
};

function makeScrollClip(targetNodeId: string, scrollTrigger = trigger): AnimationClip {
  return {
    id: 'scroll-reveal',
    name: 'Scroll reveal',
    pageId: 'page-main',
    durationMs: 1000,
    loop: true,
    autoplay: true,
    scrollTrigger,
    tracks: [{
      id: 'track-scroll-reveal',
      targetNodeId,
      property: 'x',
      keyframes: [
        { id: 'kf-scroll-0', timeMs: 0, value: 120, easing: 'linear' },
        { id: 'kf-scroll-1', timeMs: 1000, value: 0, easing: 'linear' },
      ],
    }],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function fixture() {
  const project = createInitialProject('Scroll Runtime Codegen');
  const page = getActivePage(project);
  const target = { ...createRectNode(), id: 'scroll-target', x: 120, y: 300 } as RectNode;
  const section = { ...createRectNode(), id: 'scroll-section', x: 0, y: 800, width: 900, height: 600 } as RectNode;
  page.document.nodes = [section, target];
  project.animations = [makeScrollClip(target.id)];
  return { project, page };
}

describe('Scroll Experience Engine codegen', () => {
  it('compiles scroll clips to paused keyframes without ambient autoplay', () => {
    const { project, page } = fixture();
    const css = compilePageAnimationsCss(project, page);
    expect(css).toContain('@keyframes folio-kf-scroll-reveal-scroll-target');
    expect(css).toContain('.folio-anim-play-scroll-reveal [data-folio-id="scroll-target"]');
    expect(css).not.toContain('animation: folio-kf-scroll-reveal-scroll-target 1000ms linear infinite');
  });

  it('serializes root Frame pinning and release spacing into the runtime', () => {
    const { project, page } = fixture();
    project.animations = [{
      ...makeScrollClip('scroll-target'),
      scrollTrigger: {
        ...trigger,
        start: { triggerEdge: 'start', viewportEdge: 'start' },
        end: { triggerEdge: 'end', viewportEdge: 'start' },
        pin: { enabled: true, targetNodeId: 'scroll-section', topPx: 28, releaseSpacing: true },
      },
    }];
    const runtime = buildLivePreviewScrollScript(project, page);
    expect(runtime).toContain('data-folio-pin-state');
    expect(runtime).toContain('style.position="fixed"');
    expect(runtime).toContain('pin.releaseSpacing!==false');
    expect(runtime).toContain('pageRect.width/page.offsetWidth');
    expect(runtime).toContain('pageRect.height/page.offsetHeight');
    expect(runtime).toContain('(rectOrigin-pageRectOrigin)/axisScale');
    expect(runtime).toContain('d.offset+pageRectOrigin');
    expect(runtime).not.toContain('d.offset+pageRectOrigin/axisScale');
    expect(runtime).toContain('(isHorizontal?rect.width:rect.height)/axisScale');
    expect(runtime).toContain('travel=(railRect.width-rect.width)/axisScale');
    expect(runtime).not.toContain('travel=(railRect.width-rect.width)/railScale');
    expect(runtime).toContain('distance:releaseDistance');
    expect(runtime).toContain('pageStates[pageId].extra+=releaseDistance');
    expect(runtime).not.toContain('releaseDistance/parentScaleY');
    expect(runtime).not.toContain('releaseDistance/pageScaleY');
    expect(runtime).toContain('page.scrollHeight||0');
    expect(runtime).toContain('sceneBoundsByClip');
    expect(runtime).toContain('(railRect.width-rect.width)/axisScale');
    expect(runtime).toContain('scene.type==="horizontal-rail"');
    expect(runtime).toContain('scroll-section');
  });

  it('serializes individual element pinning without adding section release spacing', () => {
    const { project, page } = fixture();
    project.animations = [{
      ...makeScrollClip('scroll-target'),
      scrollTrigger: {
        ...trigger,
        start: { triggerEdge: 'start', viewportEdge: 'start' },
        end: { triggerEdge: 'end', viewportEdge: 'start' },
        pin: {
          enabled: true,
          scope: 'element',
          targetNodeId: 'scroll-target',
          topPx: 32,
          releaseSpacing: false,
        },
      },
    }];
    const runtime = buildLivePreviewScrollScript(project, page);
    expect(runtime).toContain('pin.scope==="element"?"element":"section"');
    expect(runtime).toContain('pinScope==="element"||target.parentElement===page');
    expect(runtime).toContain('releaseOffset=pinScope==="element"||releaseSpacing');
    expect(runtime).toContain('originalParent.insertBefore(state.el,state.originalNextSibling');
    expect(runtime).toContain('document.body.appendChild(el)');
    expect(runtime).toContain('preservePinInheritedStyles(state)');

    expect(runtime).toContain('data-folio-pin-scope');
    expect(runtime).toContain('if(releaseSpacing){');
  });

  it('binds a clip to a nested Frame scroller and measures trigger geometry in its content space', () => {
    const { project, page } = fixture();
    project.animations = [{
      ...makeScrollClip('scroll-target'),
      scrollTrigger: { ...trigger, scrollContainerNodeId: 'nested-scroll-container' },
    }];
    const runtime = buildLivePreviewScrollScript(project, page);
    expect(runtime).toContain('customScroller.scrollTop');
    expect(runtime).toContain('customScroller.scrollLeft');
    expect(runtime).toContain('d.scroller.contains(el)');
    expect(runtime).toContain('addEventListener("scroll",schedule,{passive:true})');
    expect(runtime).toContain('axisData(c.scrollTrigger.axis,c.scrollTrigger.scrollContainerNodeId)');
  });

  it('serializes trigger settings into a CSP-safe scroll driver runtime', () => {
    const { project, page } = fixture();
    const runtime = buildLivePreviewScrollScript(project, page);
    expect(runtime).toContain('folio-scroll-progress');
    expect(runtime).toContain('scroll-section');
    expect(runtime).toContain('folio-kf-scroll-reveal-');
    expect(runtime).toContain('window.addEventListener("scroll"');
    expect(runtime).toContain('new window.ResizeObserver');
    expect(runtime).toContain('isActivelyPinnedSectionNode(entries[i].target)');
    expect(runtime).toContain('state.el.style.position==="fixed"');
    expect(runtime).toContain('pinTarget.children.length');
    expect(runtime).toContain('new window.MutationObserver');
    expect(runtime).toContain('document.fonts.ready');
    expect(runtime).toContain('orientationchange');
    expect(runtime).not.toContain('eval(');
  });

  it('forwards scroll progress to Shape Morph without starting its ambient clock', () => {
    const { project, page } = fixture();
    project.animations = [{
      ...makeScrollClip('scroll-target'),
      tracks: [{
        id: 'morph-track',
        targetNodeId: 'scroll-target',
        property: 'pathMorph',
        keyframes: [
          { id: 'morph-kf-0', timeMs: 0, value: createMorphPresetSnapshot('star', 100, 100), easing: 'linear' },
          { id: 'morph-kf-1', timeMs: 1000, value: createMorphPresetSnapshot('star', 120, 100), easing: 'linear' },
        ],
      }],
    }];
    const morph = buildLivePreviewMorphScript(project, page);
    expect(morph).toContain('folio-scroll-progress');
    expect(morph).toContain('st.elapsed=detail.timeMs');
  });

  it('embeds the scroll driver in a complete Live Preview document', () => {
    const { project } = fixture();
    const html = buildLivePreviewHtml(project);
    expect(html).toContain('folio-scroll-progress');
    expect(html).toContain('scroll-section');
  });
});
