/**
 * GAP-01（R4-S1）：本地会话「待审批 / 失败」的跨 Tab 信号。
 *
 * 从 App.tsx 的 MainWindow 原样提取（纯重构）：角标计数、等待/失败视觉区分、
 * 切回工作台清零、新事件重新点亮——全部逻辑与副作用顺序逐字保留，仅换成 hook 接口。
 * 不引入第二条需要持久化的真相：「已读」只在渲染层内存里记。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export interface WorkbenchAttentionBadge {
  count: number;
  failed: boolean;
}

export interface WorkbenchAttention {
  badge: WorkbenchAttentionBadge;
  clearOnWorkbench: () => void;
}

export function useWorkbenchAttention(tab: string): WorkbenchAttention {
  // 「需要处理的会话」由会话状态 + 实时事件共同投影到 attentionRef；
  // 「已读」只在渲染层内存里记（切回工作台即视为看到），不落盘、不写配置——
  // 不引入第二条需要持久化的真相。
  const [badge, setBadge] = useState<WorkbenchAttentionBadge>({ count: 0, failed: false });
  const attentionRef = useRef<Map<string, { need: boolean; failed: boolean }>>(new Map());
  const seenRef = useRef<Set<string>>(new Set());
  const tabRef = useRef(tab);

  const syncBadge = useCallback(() => {
    let count = 0;
    let failed = false;
    for (const [id, value] of attentionRef.current) {
      if (!value.need || seenRef.current.has(id)) continue;
      count += 1;
      if (value.failed) failed = true;
    }
    setBadge({ count, failed });
  }, []);

  /** 切回工作台即视为已看到：把当前待处理会话标记为已读，角标清零/递减。 */
  const clearOnWorkbench = useCallback(() => {
    for (const [id, value] of attentionRef.current) {
      if (value.need) seenRef.current.add(id);
    }
    syncBadge();
  }, [syncBadge]);

  // 所有切 tab 路径都收敛到 tab state（按钮 / Ctrl+1..6 / 托盘 / tab-switch / 状态页入口），
  // 在这里统一「切到工作台 → 已读」；新事件到达时再由事件订阅把角标点亮。
  useEffect(() => {
    tabRef.current = tab;
    if (tab === 'workbench') clearOnWorkbench();
  }, [tab, clearOnWorkbench]);

  useEffect(() => {
    const api = window.electronAPI;
    const project = (status: unknown): { need: boolean; failed: boolean } => {
      const need = status === 'waiting_approval' || status === 'failed';
      return { need, failed: status === 'failed' };
    };
    let disposed = false;

    // ① 首屏基线：从会话列表读当前待处理项（重启后仍看得到历史待审批 / 失败）。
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

  return { badge, clearOnWorkbench };
}
