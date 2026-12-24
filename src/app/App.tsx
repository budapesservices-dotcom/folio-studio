import { lazy, Suspense } from 'preact/compat';
import { useWorkspaceApplicationController } from './WorkspaceApplicationController';

const WorkspaceApplicationView = lazy(() =>
  import('./workspace/WorkspaceApplicationView').then((module) => ({
    default: module.WorkspaceApplicationView,
  })),
);

export function App() {
  const workspace = useWorkspaceApplicationController();
  return (
    <Suspense fallback={<div class="app-shell is-hydrating" aria-busy="true" />}>
      <WorkspaceApplicationView workspace={workspace} />
    </Suspense>
  );
}
