/**
 * GAP-01（R4-S1）：本地会话「待审批 / 失败」的跨 Tab 信号。
 *
 * 从 App.tsx 的 MainWindow 原样提取（纯重构）：角标计数、等待/失败视觉区分、
 * 新事件重新点亮——均保留；REG-01 起「已读」的触发点从「切回工作台」改为
 * 「待处理会话真正被选中/带到视野」（角标点击直达，见 App.selectTab 与
 * LocalWorkbench 的 WORKBENCH_FOCUS_SESSION_EVENT 监听）。
 * 不引入第二条需要持久化的真相：「已读」只在渲染层内存里记。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

/** REG-01：角标点击后把目标会话交给工作台的自定义事件（detail 为 { sessionId }）。 */
export const WORKBENCH_FOCUS_SESSION_EVENT = 'acf:workbench-focus-session';

export interface WorkbenchFocusSessionDetail {
  sessionId: string;
}

export interface WorkbenchAttentionBadge {
  count: number;
  failed: boolean;
}

export interface WorkbenchAttention {
  badge: WorkbenchAttentionBadge;
  /** attentionRef 中第一个 need && !seen 的会话 id；角标点击直达的目标。 */
  firstNeedSessionId: string | null;
  /** 标记单个会话已读：会话真正被选中/带到视野后调用（角标递减/清零）。 */
  markSeen: (id: string) => void;
  /** 标记全部待处理项已读（仅保留给「工作台首屏已在看」的基线场景）。 */
  clearOnWorkbench: () => void;
}

export function useWorkbenchAttention(tab: string): WorkbenchAttention {
  // 「需要处理的会话」由会话状态 + 实时事件共同投影到 attentionRef；
  // 「已读」只在渲染层内存里记（会话被选中后），不落盘、不写配置——
  // 不引入第二条需要持久化的真相。
  const [badge, setBadge] = useState<WorkbenchAttentionBadge>({ count: 0, failed: false });
  const [firstNeedSessionId, setFirstNeedSessionId] = useState<string | null>(null);
  const attentionRef = useRef<Map<string, { need: boolean; failed: boolean }>>(new Map());
  const seenRef = useRef<Set<string>>(new Set());
  const tabRef = useRef(tab);

  const syncBadge = useCallback(() => {
    let count = 0;
    let failed = false;
    let firstNeed: string | null = null;
    for (const [id, value] of attentionRef.current) {
      if (!value.need || seenRef.current.has(id)) continue;
      if (firstNeed === null) firstNeed = id;
      count += 1;
      if (value.failed) failed = true;
    }
    setBadge({ count, failed });
    setFirstNeedSessionId(firstNeed);
  }, []);

  /** REG-01：只标记真正被选中/看到的会话；其它待处理项继续保留角标。 */
  const markSeen = useCallback((id: string) => {
    if (typeof id !== 'string' || !id) return;
    seenRef.current.add(id);
    syncBadge();
  }, [syncBadge]);

  /** 兼容旧语义：把当前全部待处理会话标记为已读（首屏工作台基线用）。 */
  const clearOnWorkbench = useCallback(() => {
    for (const [id, value] of attentionRef.current) {
      if (value.need) seenRef.current.add(id);
    }
    syncBadge();
  }, [syncBadge]);

  // 所有切 tab 路径都收敛到 tab state（按钮 / Ctrl+1..6 / 托盘 / tab-switch / 状态页入口）。
  // REG-01：这里不再「切到工作台即已读」——否则角标会在目标会话真正选中前被清掉；
  // 已读改由 App.selectTab → WORKBENCH_FOCUS_SESSION_EVENT → LocalWorkbench 选中后 markSeen。
  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  useEffect(() => {
    const api = window.electronAPI;
    const project = (status: unknown): { need: boolean; failed: boolean } => {
      const need = status === 'waiting_approval' || status === 'failed';
      return { need, failed: status === 'failed' };
    };
    let disposed = false;

    // ① 首屏基线：从会话列表读当前待处理项（重启后仍看得到历史待审批 / 失败）。
    //    若首屏就停在已挂载的工作台，视为用户已在看工作台（保留原有「不误报」口径）；
    //    之后新到的 approval/error 事件仍会重新点亮。
    if (typeof api?.listSessions === 'function') {
      void api.listSessions()
        .then((res) => {
          if (disposed || !res || res.ok !== true || !Array.isArray(res.data)) return;
          for (const s of res.data) {
            if (typeof s?.id !== 'string' || s.deletedAt) continue;
            attentionRef.current.set(s.id, project(s.status));
          }
          if (tabRef.current === 'workbench') clearOnWorkbench();
          else syncBadge();
        })
        .catch(() => { /* 基线读取失败不阻断实时事件 */ });
    }

    // ② 实时事件：新的 approval/error（或状态进入待审批/失败）重新点亮角标；
    //    会话转为其它状态则熄灭，避免已解决会话继续占位。
    //    重复的状态/步骤事件不撤销「已读」，只有真正新进入待处理才重新提醒。
    const off = typeof api?.onLocalAgentEvent === 'function'
      ? api.onLocalAgentEvent((event) => {
          if (!event || typeof event.sessionId !== 'string') return;
          let next = project(event.session?.status);
          if (event.type === 'approval') next = { need: true, failed: false };
          else if (event.type === 'error') next = { need: true, failed: true };
          const wasNeed = attentionRef.current.get(event.sessionId)?.need === true;
          attentionRef.current.set(event.sessionId, next);
          const newlyNeed = next.need
            && (!wasNeed || event.type === 'approval' || event.type === 'error');
          if (newlyNeed || !next.need) seenRef.current.delete(event.sessionId);
          syncBadge();
        })
      : null;
    return () => { disposed = true; if (typeof off === 'function') off(); };
  }, [syncBadge, clearOnWorkbench]);

  return { badge, firstNeedSessionId, markSeen, clearOnWorkbench };
}
