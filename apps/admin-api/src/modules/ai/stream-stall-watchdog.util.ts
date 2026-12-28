/**
 * 上游 LLM 流式响应块间空闲看门狗（Inter-Chunk Idle-Stall Watchdog）。
 *
 * 解决的问题：
 *  - 固定墙钟超时会在健康的长思考流（如长 reasoning / 大段代码生成）中途误杀连接；
 *  - 同时又对真正僵死的 TCP 半开连接（首字节迟迟不来或中途长时间无字节到达）检测过慢。
 *
 * 设计要点：
 *  - 每次 `touch()`（收到上游数据块/字节）重置空闲计时器并标记 `receivedFirstByte = true`；
 *  - 静默超过 `idleTimeoutMs` 时以结构化 `StreamStallError`（`code: 'LLM_STREAM_IDLE_STALL'`）
 *    中止联动 `AbortController`，便于上层在首块之前快速故障切换，首块之后干净止损；
 *  - `dispose()` 幂等清理 `clearTimeout` 与外部 `AbortSignal` 监听器，零定时器/监听泄漏。
 */

export const LLM_STREAM_IDLE_STALL_CODE = "LLM_STREAM_IDLE_STALL" as const;

/** 默认块间空闲看门狗超时（45 秒）。 */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 45_000;

export class StreamStallError extends Error {
  readonly code = LLM_STREAM_IDLE_STALL_CODE;
  readonly idleMs: number;
  readonly receivedFirstByte: boolean;

  constructor(idleMs: number, receivedFirstByte: boolean, message?: string) {
    const safeIdleMs = Number.isFinite(idleMs)
      ? Math.max(0, Math.floor(idleMs))
      : 0;
    super(
      message ??
        `LLM stream idle stall (ETIMEDOUT): no chunks received for ${safeIdleMs}ms (receivedFirstByte=${receivedFirstByte})`,
    );
    this.name = "StreamStallError";
    this.idleMs = safeIdleMs;
    this.receivedFirstByte = receivedFirstByte;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isStreamStallError(err: unknown): err is StreamStallError {
  if (err instanceof StreamStallError) return true;
  if (!err || typeof err !== "object") return false;
  const e = err as Record<string, unknown>;
  return (
    e.code === LLM_STREAM_IDLE_STALL_CODE &&
    typeof e.idleMs === "number" &&
    typeof e.receivedFirstByte === "boolean"
  );
}

export interface StreamStallWatchdogOptions {
  /**
   * 允许的最大静默时长（毫秒）。
   * 设为 `<= 0` 或非有限值时关闭空闲超时检测（仍透传外部 `signal`）。
   */
  idleTimeoutMs: number;
  /** 触发空闲僵死超时时的可选回调（异常会被安全隔离）。 */
  onStall?: (err: StreamStallError) => void;
  /** 可选外部中止信号；外部触发中止时立刻停止看门狗并透传中止原因。 */
  signal?: AbortSignal;
  /** 可选时钟源（默认 `Date.now`），便于确定性测试。 */
  now?: () => number;
}

export interface StreamStallWatchdog {
  /** 联动外部 `signal` 与空闲僵死超时的 `AbortSignal`。 */
  readonly signal: AbortSignal;
  /** 内部联动的 `AbortController`。 */
  readonly controller: AbortController;
  /** 是否已通过 `touch()` 收到至少一个数据块/字节。 */
  readonly receivedFirstByte: boolean;
  /** 是否因空闲超时触发过 stall。 */
  readonly stalled: boolean;
  /** 若已触发 stall，返回结构化 `StreamStallError`，否则为 `null`。 */
  readonly stallError: StreamStallError | null;
  /** 收到上游数据块/字节时调用：标记首字节到达并重置空闲计时器。 */
  touch(): void;
  /** 幂等清理计时器与外部信号监听，保证无资源泄漏。 */
  dispose(): void;
}

export function createStreamStallWatchdog(
  options: StreamStallWatchdogOptions,
): StreamStallWatchdog {
  const clock = options.now ?? Date.now;
  const externalSignal = options.signal;
  const enabled =
    typeof options.idleTimeoutMs === "number" &&
    Number.isFinite(options.idleTimeoutMs) &&
    options.idleTimeoutMs > 0;
  const normalizedTimeoutMs = enabled
    ? Math.max(1, Math.floor(options.idleTimeoutMs))
    : 0;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let receivedFirstByte = false;
  let stalled = false;
  let stallError: StreamStallError | null = null;
  let lastActivityAt = clock();

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const detachExternalListener = (): void => {
    externalSignal?.removeEventListener("abort", onExternalAbort);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearTimer();
    detachExternalListener();
  };

  const onExternalAbort = (): void => {
    dispose();
    if (!controller.signal.aborted) {
      controller.abort(externalSignal?.reason);
    }
  };

  const armTimer = (): void => {
    if (!enabled || disposed || stalled) return;
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      if (disposed || stalled) return;
      stalled = true;
      const elapsed = Math.max(0, clock() - lastActivityAt);
      const idleMs = Math.max(normalizedTimeoutMs, elapsed);
      const err = new StreamStallError(idleMs, receivedFirstByte);
      stallError = err;
      dispose();
      if (!controller.signal.aborted) {
        controller.abort(err);
      }
      if (options.onStall) {
        try {
          options.onStall(err);
        } catch {
          // 回调异常不得破坏看门狗收尾流程
        }
      }
    }, normalizedTimeoutMs);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      armTimer();
    }
  } else {
    armTimer();
  }

  return {
    get signal(): AbortSignal {
      return controller.signal;
    },
    get controller(): AbortController {
      return controller;
    },
    get receivedFirstByte(): boolean {
      return receivedFirstByte;
    },
    get stalled(): boolean {
      return stalled;
    },
    get stallError(): StreamStallError | null {
      return stallError;
    },
    touch(): void {
      if (disposed || stalled) return;
      receivedFirstByte = true;
      lastActivityAt = clock();
      armTimer();
    },
    dispose,
  };
}
