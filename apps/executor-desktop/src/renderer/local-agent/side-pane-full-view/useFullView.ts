/**
 * 完整视图的 React 状态接线：按 owner 记忆进/出状态，进入时快照布局，退出时还原。
 * 纯逻辑在 state/workbenchSidePane.ts，这里只做 hook 副作用编排。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  readFullViewRecord,
  sidePaneOwnerKey,
  writeFullViewRecord,
  type FullViewRecord,
  type SidePaneOwner,
  type SidePaneTabId,
} from '../state/workbenchSidePane';

export type FullViewDrawer = 'none' | 'rail' | 'inspector';

export interface FullViewLayout {
  inspectorWidth: number;
  terminalOpen: boolean;
  sidebarCollapsed: boolean;
  drawer: FullViewDrawer;
}

export interface FullViewState {
  active: boolean;
  toggle: () => void;
  enter: () => void;
  exit: () => void;
}

export function useFullViewState(
  owner: SidePaneOwner | null,
  enabled: boolean,
  currentTab: SidePaneTabId,
  layout: FullViewLayout,
  applyLayout: (patch: Partial<FullViewLayout>) => void,
): FullViewState {
  const [active, setActive] = useState(false);
  const activeRef = useRef(false);
  const ownerKey = sidePaneOwnerKey(owner);
  const ownerRef = useRef(owner);
  const enabledRef = useRef(enabled);
  const tabRef = useRef(currentTab);
  const layoutRef = useRef(layout);
  const applyRef = useRef(applyLayout);
  ownerRef.current = owner;
  enabledRef.current = enabled;
  tabRef.current = currentTab;
  layoutRef.current = layout;
  applyRef.current = applyLayout;

  const setActiveState = useCallback((next: boolean): void => {
    activeRef.current = next;
    setActive(next);
  }, []);

  const enter = useCallback((): void => {
    const current = ownerRef.current;
    if (!enabledRef.current || !current?.sessionId || activeRef.current) return;
    const key = sidePaneOwnerKey(current);
    const record: FullViewRecord = {
      active: true,
      tab: tabRef.current,
      snapshot: {
        inspectorWidth: layoutRef.current.inspectorWidth,
        terminalOpen: layoutRef.current.terminalOpen,
        sidebarCollapsed: layoutRef.current.sidebarCollapsed,
        drawer: layoutRef.current.drawer,
      },
    };
    writeFullViewRecord(key, record);
    setActiveState(true);
    applyRef.current({ drawer: 'inspector', terminalOpen: false, sidebarCollapsed: false });
  }, [setActiveState]);

  const exit = useCallback((): void => {
    const current = ownerRef.current;
    if (!enabledRef.current || !current?.sessionId || !activeRef.current) return;
    const key = sidePaneOwnerKey(current);
    const record = readFullViewRecord(key);
    if (record?.snapshot) {
      applyRef.current({
        inspectorWidth: record.snapshot.inspectorWidth ?? undefined,
        terminalOpen: record.snapshot.terminalOpen,
        sidebarCollapsed: record.snapshot.sidebarCollapsed,
        drawer: record.snapshot.drawer,
      });
    }
    writeFullViewRecord(key, { active: false, tab: tabRef.current, snapshot: null });
    setActiveState(false);
  }, [setActiveState]);

  const toggle = useCallback((): void => {
    if (activeRef.current) exit();
    else enter();
  }, [enter, exit]);

  useEffect(() => {
    const current = ownerRef.current;
    if (!enabledRef.current || !current?.sessionId) {
      setActiveState(false);
      return;
    }
    const record = readFullViewRecord(ownerKey);
    if (record?.active) {
      setActiveState(true);
      applyRef.current({ drawer: 'inspector', terminalOpen: false, sidebarCollapsed: false });
    } else {
      setActiveState(false);
    }
  }, [ownerKey, setActiveState]);

  return { active, toggle, enter, exit };
}
