import { lazy, Suspense } from 'preact/compat';
import type { InspectorPanelProps } from './inspectorPanelTypes';

const BoneInspectorSection = lazy(() =>
  import('./BoneInspectorSection').then((module) => ({ default: module.BoneInspectorSection })),
);
const InstanceRigPreviewSection = lazy(() =>
  import('./BoneInspectorSection').then((module) => ({ default: module.InstanceRigPreviewSection })),
);

export function InspectorLazyBoneSection({
  rigInspector,
}: {
  rigInspector: NonNullable<InspectorPanelProps['rigInspector']>;
}) {
  return (
    <Suspense fallback={<div class="panel-loading" role="status" aria-live="polite">Loading Rig inspector…</div>}>
      <BoneInspectorSection {...rigInspector} />
    </Suspense>
  );
}

export function InspectorLazyInstanceRigPreview({
  instanceRigPreview,
}: {
  instanceRigPreview: NonNullable<InspectorPanelProps['instanceRigPreview']>;
}) {
  return (
    <Suspense fallback={null}>
      <InstanceRigPreviewSection {...instanceRigPreview} />
    </Suspense>
  );
}
