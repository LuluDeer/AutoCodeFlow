/**
 * R35 D1：R33 IA 后工作台入口是 ModeSwitch（不再是 sidebar 的 workbench tab）。
 * 把 App.tsx 的 useTabSelector 原样抽出，行为与 R33/R34 完全一致：
 *  - 切到工作台且角标仍有未读待处理项时，下一帧发 WORKBENCH_FOCUS_SESSION_EVENT，
 *    让工作台选中首个待处理会话（角标点击直达）；
 *  - 选中后由工作台 onFocusSessionSeen → useWorkbenchAttention.markSeen 标已读。
 * 独立成模块是为了让自检能直接执行真实实现（不复制逻辑），无新增 IPC。
 */
import { useRef } from 'react';
import { NAV_ITEMS, type Tab } from '../components/shell/nav';
import {
  WORKBENCH_FOCUS_SESSION_EVENT,
  type WorkbenchAttentionBadge,
  type WorkbenchFocusSessionDetail,
} from './useWorkbenchAttention';

export function useTabSelector(
  setTab: (tab: Tab) => void,
  badge: WorkbenchAttentionBadge,
  firstNeedSessionId: string | null,
): (next: Tab, focus?: boolean) => void {
  const badgeRef = useRef(badge);
  badgeRef.current = badge;
  const firstNeedSessionIdRef = useRef(firstNeedSessionId);
  firstNeedSessionIdRef.current = firstNeedSessionId;
  return (next: Tab, focus = false): void => {
    setTab(next);
    if (next === 'workbench') {
      const badgeCount = badgeRef.current.count;
      const sessionId = firstNeedSessionIdRef.current;
      if (badgeCount > 0 && sessionId) {
        window.requestAnimationFrame(() => {
          try {
            window.dispatchEvent(
              new CustomEvent<WorkbenchFocusSessionDetail>(WORKBENCH_FOCUS_SESSION_EVENT, {
                detail: { sessionId },
              }),
            );
          } catch {
            /* ignore */
          }
        });
      }
    }
    if (focus) {
      const meta = NAV_ITEMS.find((t) => t.key === next);
      if (meta) document.getElementById(meta.id)?.focus();
    }
  };
}
