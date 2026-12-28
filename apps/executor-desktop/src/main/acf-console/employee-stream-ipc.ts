/**
 * C4（Wave 22）：员工会话 SSE 的字面量 IPC 注册段。
 *
 * 独立成文件的原因：employee-ipc.ts 在本轮由其它切片独占；本段与其它
 * acfConsole:* 共用同一个 sender-guarded acfIpc（在 ipc.ts 中传入）。
 * channel：
 *  - acfConsole:employeeStreamStart（invoke）{sessionId, fromSeq?}
 *  - acfConsole:employeeStreamStop （invoke）{sessionId}
 *  - acfConsole:employeeStreamFrame（main → renderer push）{sessionId, frame}
 *
 * 生命周期纪律（多窗口引用计数 + 防泄漏）：
 *  - 按 `sessionId -> Set<webContentsId>` 引用计数，多窗共享同一会话 SSE 流，
 *    仅在最后一个订阅窗口退出/停止时关闭底层 SSE；
 *  - 对每个订阅 `event.sender` 仅挂一次 `destroyed` / `render-process-gone` /
 *    主 frame 非页内 `did-start-navigation` 清理钩子，窗口关/崩/重载后自动释放；
 *  - `app.once('before-quit', ...)` 与登出总闸同步清理订阅表与全部 SSE 流。
 */
import { app, BrowserWindow } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  hasActiveEmployeeStreamSubscription,
  onAllEmployeeStreamsStopped,
  startEmployeeStreamSubscription,
  stopAllEmployeeStreamSubscriptions,
  stopEmployeeStreamSubscription,
  type EmployeeStreamFrame,
} from './employee-stream';

interface SenderWebContentsLike {
  id: number;
  isDestroyed?: () => boolean;
  once?: (event: string, listener: (...args: never[]) => void) => unknown;
  on?: (event: string, listener: (...args: never[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: never[]) => void) => unknown;
}

export interface EmployeeStreamIpcDeps {
  startStream?: typeof startEmployeeStreamSubscription;
  stopStream?: typeof stopEmployeeStreamSubscription;
  stopAllStreams?: typeof stopAllEmployeeStreamSubscriptions;
  hasActiveStream?: typeof hasActiveEmployeeStreamSubscription;
  getAllWindows?: () => Array<{
    isDestroyed: () => boolean;
    webContents: { id?: number; send: (channel: string, payload: unknown) => void };
  }>;
  onBeforeQuit?: (listener: () => void) => void;
}

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isSenderWebContents(raw: unknown): raw is SenderWebContentsLike {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    typeof (raw as { id?: unknown }).id === 'number' &&
    Number.isFinite((raw as { id: number }).id)
  );
}

export function registerEmployeeStreamIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeStreamIpcDeps = {},
): void {
  const startStream = deps.startStream ?? startEmployeeStreamSubscription;
  const stopStream = deps.stopStream ?? stopEmployeeStreamSubscription;
  const stopAllStreams = deps.stopAllStreams ?? stopAllEmployeeStreamSubscriptions;
  const hasActiveStream = deps.hasActiveStream ?? hasActiveEmployeeStreamSubscription;
  const getAllWindows = deps.getAllWindows ?? (() => BrowserWindow.getAllWindows());
  const onBeforeQuit =
    deps.onBeforeQuit ??
    ((listener: () => void) => {
      if (typeof app?.once === 'function') app.once('before-quit', listener);
    });

  /** sessionId -> 正在订阅该会话流的 webContents.id 集合。 */
  const sessionSubscribers = new Map<string, Set<number>>();
  /** webContents.id -> 卸载其事件监听器的清理函数（每个渲染进程仅挂一次）。 */
  const senderUnhookers = new Map<number, () => void>();

  const broadcastFrame = (sessionId: string, frame: EmployeeStreamFrame): void => {
    const subscribers = sessionSubscribers.get(sessionId);
    for (const win of getAllWindows()) {
      if (win.isDestroyed()) continue;
      const wcId = win.webContents?.id;
      if (subscribers && subscribers.size > 0 && typeof wcId === 'number' && !subscribers.has(wcId)) {
        continue;
      }
      try {
        win.webContents.send('acfConsole:employeeStreamFrame', { sessionId, frame });
      } catch {
        /* 窗口销毁竞态：忽略 */
      }
    }
  };

  const detachSender = (wcId: number): void => {
    const unhook = senderUnhookers.get(wcId);
    if (!unhook) return;
    senderUnhookers.delete(wcId);
    try {
      unhook();
    } catch {
      /* 窗口销毁竞态 */
    }
  };

  const releaseSubscriberFromSession = (sessionId: string, wcId: number): void => {
    const subs = sessionSubscribers.get(sessionId);
    if (!subs) return;
    subs.delete(wcId);
    if (subs.size === 0) {
      sessionSubscribers.delete(sessionId);
      stopStream(sessionId);
    }
  };

  const releaseSubscriberAll = (wcId: number): void => {
    detachSender(wcId);
    for (const [sessionId, subs] of [...sessionSubscribers.entries()]) {
      if (!subs.has(wcId)) continue;
      subs.delete(wcId);
      if (subs.size === 0) {
        sessionSubscribers.delete(sessionId);
        stopStream(sessionId);
      }
    }
  };

  const clearAllSubscriberState = (): void => {
    for (const wcId of [...senderUnhookers.keys()]) {
      detachSender(wcId);
    }
    sessionSubscribers.clear();
  };

  const ensureSenderCleanupHook = (sender: SenderWebContentsLike): void => {
    const wcId = sender.id;
    if (senderUnhookers.has(wcId)) return;
    let cleaned = false;
    const onLifecycleEnd = (): void => {
      if (cleaned) return;
      cleaned = true;
      releaseSubscriberAll(wcId);
    };
    const onDidStartNavigation = (
      details?: { isInPlace?: boolean; isMainFrame?: boolean },
      _url?: string,
      legacyIsInPlace?: boolean,
      legacyIsMainFrame?: boolean,
    ): void => {
      const isInPlace =
        typeof details?.isInPlace === 'boolean' ? details.isInPlace : legacyIsInPlace === true;
      const isMainFrame =
        typeof details?.isMainFrame === 'boolean' ? details.isMainFrame : legacyIsMainFrame !== false;
      // 忽略页内 hash 切换与子 frame 导航；主 frame 刷新/换页后渲染上下文重建，必须释放订阅。
      if (isInPlace || !isMainFrame) return;
      onLifecycleEnd();
    };
    sender.once?.('destroyed', onLifecycleEnd);
    sender.once?.('render-process-gone', onLifecycleEnd);
    sender.on?.('did-start-navigation', onDidStartNavigation);
    senderUnhookers.set(wcId, () => {
      sender.removeListener?.('destroyed', onLifecycleEnd);
      sender.removeListener?.('render-process-gone', onLifecycleEnd);
      sender.removeListener?.('did-start-navigation', onDidStartNavigation);
    });
  };

  onAllEmployeeStreamsStopped(() => {
    clearAllSubscriberState();
  });

  onBeforeQuit(() => {
    clearAllSubscriberState();
    stopAllStreams();
  });

  acfIpc.handle('acfConsole:employeeStreamStart', async (event, input: unknown) => {
    const value =
      input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    const sessionId = boundedText(value.sessionId, 120);
    if (!sessionId) return { ok: false, error: 'invalid session id' };
    const raw = value.fromSeq;
    const fromSeq =
      typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : undefined;

    const sender = isSenderWebContents(event?.sender) ? event.sender : null;
    const wcId = sender ? sender.id : null;
    if (sender && sender.isDestroyed?.()) {
      return { ok: false, error: 'sender destroyed' };
    }

    let addedSubscriber = false;
    if (sender && wcId !== null) {
      let subs = sessionSubscribers.get(sessionId);
      if (!subs) {
        subs = new Set<number>();
        sessionSubscribers.set(sessionId, subs);
      }
      if (!subs.has(wcId)) {
        subs.add(wcId);
        addedSubscriber = true;
      }
      ensureSenderCleanupHook(sender);
    }

    if (hasActiveStream(sessionId)) {
      return { ok: true, data: null };
    }

    const result = startStream(sessionId, fromSeq, (frame: EmployeeStreamFrame) => {
      broadcastFrame(sessionId, frame);
    });
    if (!result.ok && addedSubscriber && wcId !== null) {
      const subs = sessionSubscribers.get(sessionId);
      if (subs) {
        subs.delete(wcId);
        if (subs.size === 0) sessionSubscribers.delete(sessionId);
      }
    }
    return result;
  });

  acfIpc.handle('acfConsole:employeeStreamStop', async (event, input: unknown) => {
    const value =
      input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    const sessionId = boundedText(value.sessionId, 120);
    if (!sessionId) return { ok: false, error: 'invalid session id' };

    const sender = isSenderWebContents(event?.sender) ? event.sender : null;
    if (sender) {
      if (sessionSubscribers.has(sessionId)) {
        releaseSubscriberFromSession(sessionId, sender.id);
      } else {
        stopStream(sessionId);
      }
    } else {
      sessionSubscribers.delete(sessionId);
      stopStream(sessionId);
    }
    return { ok: true, data: null };
  });
}
