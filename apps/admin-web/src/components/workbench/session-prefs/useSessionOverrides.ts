/**
 * R40-S8：会话覆盖态（置顶/归档/重命名）的本地状态钩子。
 *
 * 状态源 = localStorage；每次变更同步落盘（坏值容错由纯函数层负责）。
 * 不在此做列表过滤/排序，只暴露覆盖映射与变更动作，投影在 Rail 组件内完成。
 */
import { useCallback, useState } from 'react';
import {
  loadOverrides,
  saveOverrides,
  setCustomTitle,
  toggleArchived,
  togglePinned,
  type SessionOverrideMap,
} from './session-overrides';

export interface SessionOverridesController {
  overrides: SessionOverrideMap;
  showArchived: boolean;
  setShowArchived: (value: boolean) => void;
  togglePin: (sessionId: string) => void;
  toggleArchive: (sessionId: string) => void;
  rename: (sessionId: string, title: string | null) => void;
}

export function useSessionOverrides(): SessionOverridesController {
  const [overrides, setOverrides] = useState<SessionOverrideMap>(() =>
    loadOverrides(),
  );
  const [showArchived, setShowArchived] = useState(false);

  const persist = useCallback((next: SessionOverrideMap) => {
    setOverrides(next);
    saveOverrides(next);
  }, []);

  const togglePin = useCallback(
    (sessionId: string) => persist(togglePinned(overrides, sessionId)),
    [overrides, persist],
  );

  const toggleArchive = useCallback(
    (sessionId: string) => persist(toggleArchived(overrides, sessionId)),
    [overrides, persist],
  );

  const rename = useCallback(
    (sessionId: string, title: string | null) =>
      persist(setCustomTitle(overrides, sessionId, title)),
    [overrides, persist],
  );

  return {
    overrides,
    showArchived,
    setShowArchived,
    togglePin,
    toggleArchive,
    rename,
  };
}
