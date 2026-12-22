/**
 * R24：工作台会话定位的冷启动补发缓冲。
 *
 * 主进程把「通知点击」转成 switch-tab 载荷 `{ tab: 'workbench', workbenchSessionId }`。
 * 新窗场景里 switch-tab 可能早于 React 挂载，LocalWorkbenchShell 的
 * WORKBENCH_FOCUS_SESSION_EVENT 监听尚未注册；直接 dispatch 会丢。本模块把
 * 请求变成一份**单次消费**的 pending 队列，由 App 在挂载后 drain：
 *  - 每次请求只保留最近一次 sessionId，重复点击不把用户带回旧会话；
 *  - drain 在 App 的 tab-switch effect 中排到下一帧，React 已提交 workbench
 *    面板，shell 监听也已注册，冷启动与热路径走同一条补发通道；
 *  - 不新增 IPC / 事件名，复用 WORKBENCH_FOCUS_SESSION_EVENT 既有 detail 形状。
 */
import { WORKBENCH_FOCUS_SESSION_EVENT, type WorkbenchFocusSessionDetail } from './useWorkbenchAttention';

let pendingSessionId: string | null = null;

/** 规范化载荷：只接受非空 sessionId，绝不把路径/凭据原样带进事件。 */
export function normalizeWorkbenchFocusTarget(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed && trimmed.length <= 256 ? trimmed : null;
}

/** 请求定位到某会话（只入队，等 App 在挂载后补发）。 */
export function requestWorkbenchFocus(sessionId: unknown): void {
  const target = normalizeWorkbenchFocusTarget(sessionId);
  if (target) pendingSessionId = target;
}

function dispatchFocus(sessionId: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.dispatchEvent(
      new CustomEvent<WorkbenchFocusSessionDetail>(WORKBENCH_FOCUS_SESSION_EVENT, {
        detail: { sessionId },
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 冷启动补发：由 App 在 switch-tab 收到后、下一帧调用（React 已提交挂载）。
 * 队列按单次消费语义清空——即便此刻监听者仍未就绪，也不无限重投。
 */
export function drainPendingWorkbenchFocus(): boolean {
  const target = pendingSessionId;
  if (!target) return false;
  pendingSessionId = null;
  return dispatchFocus(target);
}

/** 仅供 selftest 隔离用例：清空模块级 pending 状态。 */
export function resetPendingWorkbenchFocus(): void {
  pendingSessionId = null;
}
