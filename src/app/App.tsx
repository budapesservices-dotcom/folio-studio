import { WorkspaceApplicationView } from './workspace/WorkspaceApplicationView';
import { useWorkspaceApplicationController } from './WorkspaceApplicationController';

export function App() {
  const workspace = useWorkspaceApplicationController();
  return <WorkspaceApplicationView workspace={workspace} />;
}
