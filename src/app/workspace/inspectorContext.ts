/**
 * Pure Contextual Inspector Resolver.
 *
 * Drives a single unified Inspector system whose visible sections, ordering,
 * labels, default expansion, and progressive disclosure (Basic vs Advanced)
 * adapt cleanly to the selected object type and its parent layout context.
 *
 * Keep this module strictly Preact-free and side-effect-free for fast unit testing.
 */

import {
  canNodeOwnAutoLayout,
  isAutoLayoutContainerNode,
  isShapeContainerNode,
} from '../../core/document/layers';
import type { ComponentDefinition, DesignNode } from '../../core/document/types';
import type { InspectorAccordionSectionId } from './inspectorPanelTypes';

export type InspectorObjectCategory =
  | 'text'
  | 'frame'
  | 'image'
  | 'shape'
  | 'path'
  | 'group'
  | 'component-instance';

export interface InspectorContextInput {
  readonly selectedNode: DesignNode;
  readonly parentNode: DesignNode | null;
  readonly editingMasterComponent?: ComponentDefinition | null;
  readonly hasQuickInteractions?: boolean;
  readonly hasOpenNodeLogic?: boolean;
}

export interface InspectorSectionDescriptor {
  readonly id: InspectorAccordionSectionId;
  readonly title: string;
  readonly tier: 'basic' | 'advanced';
}

export interface ResolvedInspectorContext {
  readonly category: InspectorObjectCategory;
  readonly typeTag: string;
  readonly isContainer: boolean;
  readonly isShapeContainer: boolean;
  readonly isInsideAutoLayout: boolean;
  readonly parentLayoutMode: 'none' | 'flex' | 'grid';
  readonly showAppearanceSection: boolean;
  readonly showTypographySection: boolean;
  readonly showLayoutSection: boolean;
  readonly showEffectsSection: boolean;
  readonly showVectorMasking: boolean;
  readonly showRotation: boolean;
  readonly showTrimPath: boolean;
  readonly showComponentLogicSection: boolean;
  readonly visibleSectionIds: readonly InspectorAccordionSectionId[];
  readonly sectionMeta: Readonly<Record<InspectorAccordionSectionId, InspectorSectionDescriptor>>;
}

export function resolveInspectorObjectCategory(node: DesignNode): InspectorObjectCategory {
  switch (node.type) {
    case 'text':
      return 'text';
    case 'frame':
      return 'frame';
    case 'image':
      return 'image';
    case 'path':
      return 'path';
    case 'group':
      return 'group';
    case 'component-instance':
      return 'component-instance';
    case 'rect':
    case 'ellipse':
      return 'shape';
  }
}

export function resolveInspectorTypeTag(node: DesignNode): string {
  if (node.type === 'component-instance') return 'COMPONENT';
  if (node.type === 'frame' && node.isSection) return 'SECTION';
  if (isShapeContainerNode(node)) return 'SHAPE CONTAINER';
  return node.type.toUpperCase();
}

export function resolveInspectorContext(input: InspectorContextInput): ResolvedInspectorContext {
  const {
    selectedNode,
    parentNode,
    editingMasterComponent = null,
    hasQuickInteractions = false,
    hasOpenNodeLogic = false,
  } = input;

  const category = resolveInspectorObjectCategory(selectedNode);
  const isShapeContainer = isShapeContainerNode(selectedNode);
  // Only Frame (and Shape Container) own Stack/Grid layout; Group is plain layer grouping.
  const isContainer = canNodeOwnAutoLayout(selectedNode);
  const parentLayoutMode: 'none' | 'flex' | 'grid' = isAutoLayoutContainerNode(parentNode)
    ? parentNode.layout.mode === 'flex'
      ? 'flex'
      : 'grid'
    : 'none';
  const isInsideAutoLayout = parentLayoutMode !== 'none';

  const isConvertibleVector =
    selectedNode.type === 'rect' || selectedNode.type === 'ellipse' || selectedNode.type === 'frame';

  // Section visibility rules — never show irrelevant or empty sections
  const showTypographySection = category === 'text';
  // Text color lives inside Typography; Group and Component Instance have no direct surface fill/border
  const showAppearanceSection =
    category === 'frame' || category === 'image' || category === 'shape' || category === 'path';
  // Layout is shown ONLY for containers (Frame, Group, Shape Container) or children of Flex/Grid parents
  const showLayoutSection = isContainer || isInsideAutoLayout;
  // Pure structural Group nodes do not render drop-shadow/blur/filter effects in Canvas or Codegen
  const showEffectsSection = category !== 'group';
  const showVectorMasking =
    category === 'frame' || category === 'shape' || category === 'path' || category === 'image';
  // Pure structural Group nodes do not rotate directly in Canvas or Codegen
  const showRotation = category !== 'group';
  const showTrimPath = category === 'path';

  const showComponentLogicSection =
    category === 'component-instance' ||
    Boolean(editingMasterComponent) ||
    category === 'path' ||
    isConvertibleVector ||
    hasQuickInteractions ||
    hasOpenNodeLogic;

  const appearanceTitle =
    category === 'image'
      ? 'Image & Style'
      : category === 'path'
        ? 'Fill, Stroke & Trim'
        : selectedNode.type === 'ellipse'
          ? 'Fill & Border'
          : 'Fill, Border & Radius';

  const layoutTitle = isContainer
    ? selectedNode.type === 'frame'
      ? selectedNode.isSection
        ? 'Section Layout'
        : 'Auto-Layout & Frame'
      : 'Container Layout'
    : parentLayoutMode === 'grid'
      ? 'Grid Item'
      : 'Flex Item';

  const effectsTitle = showVectorMasking ? 'Effects & Masking' : 'Effects';

  const advancedTitle =
    category === 'text' || category === 'image' || category === 'frame'
      ? 'Accessibility & Advanced'
      : 'Advanced';

  const componentLogicTitle =
    category === 'component-instance'
      ? 'Component & Overrides'
      : category === 'path' || category === 'shape'
        ? 'Vector & Logic'
        : 'Interactions & Logic';

  const sectionMeta: Record<InspectorAccordionSectionId, InspectorSectionDescriptor> = {
    'size-position': { id: 'size-position', title: 'Size & Position', tier: 'basic' },
    text: { id: 'text', title: 'Typography', tier: 'basic' },
    appearance: { id: 'appearance', title: appearanceTitle, tier: 'basic' },
    'layout-frame': { id: 'layout-frame', title: layoutTitle, tier: 'basic' },
    'modern-effects': { id: 'modern-effects', title: effectsTitle, tier: 'basic' },
    'responsive-semantic': { id: 'responsive-semantic', title: 'Responsive', tier: 'basic' },
    advanced: { id: 'advanced', title: advancedTitle, tier: 'advanced' },
    'component-logic': { id: 'component-logic', title: componentLogicTitle, tier: 'basic' },
  };

  let visibleSectionIds: InspectorAccordionSectionId[];

  if (category === 'component-instance') {
    // Component Instances lead with Variant/Slot/Overrides, then Size & Position
    visibleSectionIds = [
      'component-logic',
      'size-position',
      ...(showLayoutSection ? (['layout-frame'] as const) : []),
      'modern-effects',
      'responsive-semantic',
      'advanced',
    ];
  } else if (category === 'frame') {
    // Frame / Container leads with Size & Position -> Layout -> Appearance
    visibleSectionIds = [
      'size-position',
      'layout-frame',
      'appearance',
      'modern-effects',
      'responsive-semantic',
      'advanced',
      ...(showComponentLogicSection ? (['component-logic'] as const) : []),
    ];
  } else if (category === 'text') {
    // Text leads with Size & Position -> Typography (incl. Text Color & Wrap)
    visibleSectionIds = [
      'size-position',
      'text',
      ...(showLayoutSection ? (['layout-frame'] as const) : []),
      'modern-effects',
      'responsive-semantic',
      'advanced',
      ...(showComponentLogicSection ? (['component-logic'] as const) : []),
    ];
  } else if (category === 'group') {
    // Group: Size & Position -> Flex/Grid Item (ONLY when inside Auto-Layout) -> Responsive -> Advanced -> Logic
    visibleSectionIds = [
      'size-position',
      ...(showLayoutSection ? (['layout-frame'] as const) : []),
      'responsive-semantic',
      'advanced',
      ...(showComponentLogicSection ? (['component-logic'] as const) : []),
    ];
  } else {
    // Image, Shape (Rect/Ellipse), Path: Size & Position -> Appearance -> Layout (if container/child) -> Effects -> Responsive -> Advanced -> Vector/Logic
    visibleSectionIds = [
      'size-position',
      ...(showAppearanceSection ? (['appearance'] as const) : []),
      ...(showLayoutSection ? (['layout-frame'] as const) : []),
      ...(showEffectsSection ? (['modern-effects'] as const) : []),
      'responsive-semantic',
      'advanced',
      ...(showComponentLogicSection ? (['component-logic'] as const) : []),
    ];
  }

  return {
    category,
    typeTag: resolveInspectorTypeTag(selectedNode),
    isContainer,
    isShapeContainer,
    isInsideAutoLayout,
    parentLayoutMode,
    showAppearanceSection,
    showTypographySection,
    showLayoutSection,
    showEffectsSection,
    showVectorMasking,
    showRotation,
    showTrimPath,
    showComponentLogicSection,
    visibleSectionIds,
    sectionMeta,
  };
}
