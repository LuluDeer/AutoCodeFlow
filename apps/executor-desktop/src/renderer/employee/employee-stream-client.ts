/**
 * C4 员工会话 SSE：渲染层订阅桥（只做 IPC 调用与帧校验，不含合并逻辑）。
 *
 * 主进程接线契约（employee-ipc.ts / preload）：
 *   invoke `acfConsole:employeeStreamStart` { sessionId, fromSeq? } → { ok:true, data:null }
 *   invoke `acfConsole:employeeStreamStop`  { sessionId }           → { ok:true, data:null }
 *   push   `acfConsole:employeeStreamFrame` { sessionId, frame }    （主进程 → 渲染层）
 *
 * 桥缺失 / 启动失败只回调一次 onStartError（调用方继续 3s 轮询兜底），绝不抛。
 */
import { normalizeEmployeeStreamFrame, type EmployeeStreamFrame } from './employee-stream-merge';

interface AcfEmployeeStreamBridge {
  employeeStreamStart?: (input: { sessionId: string; fromSeq?: number }) => Promise<unknown> | unknown;
  employeeStreamStop?: (input: { sessionId: string }) => Promise<unknown> | unknown;
  onEmployeeStreamFrame?: (cb: (payload: unknown) => void) => (() => void) | void;
}

function bridge(): AcfEmployeeStreamBridge | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as { electronAPI?: { acfConsole?: unknown } }).electronAPI;
  const acf = host?.acfConsole;
  return acf && typeof acf === 'object' ? (acf as AcfEmployeeStreamBridge) : null;
}

export interface EmployeeStreamClientOptions {
  onFrame: (frame: EmployeeStreamFrame) => void;
  /** 订阅启动失败（桥缺失 / invoke 拒绝 / 主进程返回 ok:false）。 */
  onStartError?: (message: string) => void;
  /** 起始游标（默认 0）；主进程内部重连会自己带 fromSeq 续传。 */
  fromSeq?: number;
}

export interface EmployeeStreamClientSubscription {
  stop(): void;
}

function startError(res: unknown): string | null {
  if (res && typeof res === 'object' && 'ok' in res) {
    const rec = res as { ok?: unknown; error?: unknown };
    if (rec.ok === true) return null;
    return typeof rec.error === 'string' && rec.error.trim()
      ? rec.error.slice(0, 300)
      : '实时会话流启动失败';
  }
  // 无包络（老桥 / 非标准返回）：视为已受理，等帧或后续 stop。
  return null;
}

/**
 * 订阅一个员工会话的实时帧。返回 `{stop()}`：停监听 + 通知主进程停订阅。
 * 只接受 `payload.sessionId === sessionId` 的帧；坏 shape 帧在边界丢弃。
 */
export function subscribeEmployeeSessionStream(
  sessionId: string,
  options: EmployeeStreamClientOptions,
): EmployeeStreamClientSubscription {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  let stopped = false;
  let unsubscribe: (() => void) | null = null;

  const fail = (message: string): void => {
    if (stopped) return;
    try {
      options.onStartError?.(message);
    } catch {
      // 回调异常不得外溢。
    }
  };

  if (!id) {
    fail('会话 ID 非法');
    return { stop() {} };
  }

  const b = bridge();
  if (!b || typeof b.onEmployeeStreamFrame !== 'function' || typeof b.employeeStreamStart !== 'function') {
    fail('当前版本不支持实时会话流');
    return { stop() {} };
  }

  try {
    const off = b.onEmployeeStreamFrame((payload) => {
      if (stopped || !payload || typeof payload !== 'object') return;
      const rec = payload as { sessionId?: unknown; frame?: unknown };
      if (rec.sessionId !== id) return;
      const frame = normalizeEmployeeStreamFrame(rec.frame);
      if (!frame) return;
      try {
        options.onFrame(frame);
      } catch {
        // 渲染回调异常不得掀翻 IPC 监听。
      }
    });
    if (typeof off === 'function') unsubscribe = off;
  } catch {
    fail('实时会话流订阅失败');
    return { stop() {} };
  }

  const fromSeq =
    typeof options.fromSeq === 'number' && Number.isFinite(options.fromSeq) && options.fromSeq > 0
      ? Math.trunc(options.fromSeq)
      : undefined;

  try {
    void Promise.resolve(
      b.employeeStreamStart({ sessionId: id, ...(fromSeq !== undefined ? { fromSeq } : {}) }),
    )
      .then((res) => {
        if (stopped) return;
        const error = startError(res);
        if (error) fail(error);
      })
      .catch(() => fail('实时会话流启动失败'));
  } catch {
    fail('实时会话流启动失败');
  }

  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        unsubscribe?.();
      } catch {
        // ignore
      }
      unsubscribe = null;
      try {
        const stopFn = b.employeeStreamStop;
        if (typeof stopFn === 'function') {
          void Promise.resolve(stopFn({ sessionId: id })).catch(() => undefined);
        }
      } catch {
        // ignore
      }
    },
  };
}
