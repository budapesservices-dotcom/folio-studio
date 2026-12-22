import { useCallback, useState } from 'preact/hooks';
import type { PrototypeNodeOverride, PrototypeRuntimeSnapshot } from '../../engines/prototype/runtime';

type RuntimeScope = 'page' | 'component' | 'project';

interface LogicRuntimeSnapshotState {
  readonly scope: RuntimeScope;
  readonly targetId?: string;
  readonly nodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
  readonly explicitNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
}

export function useWorkspaceLogicRuntimeSnapshot() {
  const [logicRuntimeState, setLogicRuntimeState] = useState<LogicRuntimeSnapshotState | null>(null);
  const handleLogicRuntimeSnapshotChange = useCallback((
    snapshot: PrototypeRuntimeSnapshot | null,
    scope: RuntimeScope,
    targetId?: string,
  ) => {
    if (!snapshot || Object.keys(snapshot.nodeOverrides).length === 0) {
      setLogicRuntimeState(null);
      return;
    }
    setLogicRuntimeState({
      scope,
      targetId,
      nodeOverrides: snapshot.nodeOverrides,
      explicitNodeOverrides: snapshot.explicitNodeOverrides,
    });
  }, []);
  return { logicRuntimeState, handleLogicRuntimeSnapshotChange };
}
