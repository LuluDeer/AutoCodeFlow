/**
 * GAP-01（R4-S1）：本地会话「待审批 / 失败」的跨 Tab 信号。
 *
 * 从 App.tsx 的 MainWindow 原样提取（纯重构）：角标计数、等待/失败视觉区分、
 * 新事件重新点亮——均保留；REG-01 起「已读」的触发点从「切回工作台」改为
 * 「待处理会话真正被选中/带到视野」（角标点击直达，见 App.selectTab 与
 * LocalWorkbench 的 WORKBENCH_FOCUS_SESSION_EVENT 监听）。
 * CR10-06：首屏基线不再因「落点=工作台」把历史待处理项整批标已读——基线只同步
 * 角标；「已读」只由 markSeen（真正选中会话/角标直达）触发。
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
}

/** S1：选中会话后持久化清未读；旧桥缺方法时静默降级，不影响角标内存语义。 */
function markSessionReadIfAvailable(id: string): void {
  if (typeof window === 'undefined') return;
  const api = (window as {
    electronAPI?: { markSessionRead?: (sessionId: string) => Promise<unknown> };
  }).electronAPI;
  if (typeof api?.markSessionRead !== 'function') return;
  void Promise.resolve(api.markSessionRead(id)).catch(() => { /* 失败不打断选中 */ });
}

export function useWorkbenchAttention(_tab: string): WorkbenchAttention {
  // 「需要处理的会话」由会话状态 + 实时事件共同投影到 attentionRef；
  // 「已读」只在渲染层内存里记（会话被选中后），不落盘、不写配置——
  // 不引入第二条需要持久化的真相。
  const [badge, setBadge] = useState<WorkbenchAttentionBadge>({ count: 0, failed: false });
  const [firstNeedSessionId, setFirstNeedSessionId] = useState<string | null>(null);
  const attentionRef = useRef<Map<string, { need: boolean; failed: boolean }>>(new Map());
  const seenRef = useRef<Set<string>>(new Set());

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
    // R33 PERF：值相等时返回上一个状态对象。React 对同一个引用 bail out，App 级
    // 不再因为「每个事件都 set 一个全新 badge 对象」而在每个 step 事件上整树重渲染；
    // 计数/首次待处理会话 id 的语义完全不变（只有真的变化才换引用）。
    setBadge((prev) => (prev.count === count && prev.failed === failed ? prev : { count, failed }));
    setFirstNeedSessionId((prev) => (prev === firstNeed ? prev : firstNeed));
  }, []);

  /** REG-01：只标记真正被选中/看到的会话；其它待处理项继续保留角标。 */
  const markSeen = useCallback((id: string) => {
    if (typeof id !== 'string' || !id) return;
    seenRef.current.add(id);
    markSessionReadIfAvailable(id);
    syncBadge();
  }, [syncBadge]);

  useEffect(() => {
    const api = window.electronAPI;
    const project = (status: unknown): { need: boolean; failed: boolean } => {
      const need = status === 'waiting_approval' || status === 'failed';
      return { need, failed: status === 'failed' };
    };
    let disposed = false;

    // ① 首屏基线：从会话列表读当前待处理项（重启后仍看得到历史待审批 / 失败）。
    //    CR10-06：基线只同步角标，不再因「首屏落在工作台」把全部历史项标已读——
    //    那会让用户从未真正打开过的待审批/失败在首屏就从角标上消失。
    if (typeof api?.listSessions === 'function') {
      void api.listSessions()
        .then((res) => {
          if (disposed || !res || res.ok !== true || !Array.isArray(res.data)) return;
          for (const s of res.data) {
            if (typeof s?.id !== 'string' || s.deletedAt) continue;
            attentionRef.current.set(s.id, project(s.status));
          }
          syncBadge();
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
  }, [syncBadge]);

  return { badge, firstNeedSessionId, markSeen };
}
