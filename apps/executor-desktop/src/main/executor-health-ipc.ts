/**
 * W31-C1/C2/C3：执行器健康面的**只读 IPC**（字面量 channel
 * `diagnostics:executor-health`）。
 *
 * ## 姿态（沿用 diagnostics-ipc.ts 的先例）
 *
 *   · **入参为空**：渲染层不能指定端口/路径/超时——这是「读本机执行器」，不是
 *     「让主进程替你去 GET 任意地址」（否则就成了一条 SSRF 面）。
 *   · **出参信封**：`{ok:true,data:<投影>} | {ok:false,code,error}`；失败**不抛**
 *     （抛出的 reject 会被渲染层当成"桥坏了"，而这里失败是常态：执行器没起、
 *     旧 bundle 没有 /health、Windows statfs 失败）。
 *   · **注册面**：调用方传入已包 sender 闸的 `ipcMain`（ipc-handlers.ts 里的
 *     `const ipcMain = createGuardedIpcMain(...)`），本模块**不自己** new 第二套
 *     裸注册面——与 ipc-sender-guard 的「单一注册入口」纪律一致。
 *
 * ## 为什么渲染层不许自己发 HTTP
 *
 * health-panel.ts 头注把「第二套真值源」列为禁止项。渲染层直接 `fetch('/health')`
 * 会带来三件事：CORS/端口自拼、超时无统一口径、失败文案散在各页。这里的投影是
 * **唯一出口**：面板（HealthPanelCard）与状态页（OverviewPage 的并发表/StatusBelt）
 * 共用同一个整型载荷。
 *
 * 接线（lead 在 ipc-handlers.ts 的 registerIpcHandlers 里加一行即可）：
 *   `registerExecutorHealthIpcHandlers(ipcMain, createExecutorHealthRuntimeDeps());`
 * （ipcMain 已是 GuardedIpcMain；runtime deps 用惰性 require 读 configStore /
 *   executorProcess，因此本模块**零 Electron 依赖**，selftest 能在裸 Node 下驱动。）
 */

import { sanitizeIpcError } from './ipc-error-sanitize';
import {
  EXECUTOR_HEALTH_TIMEOUT_MS,
  readExecutorHealth,
  type ExecutorHealthFailureCode,
  type ExecutorHealthProjection,
} from './executor-health-read';

/** 字面量 channel（invoke；无入参）。 */
export const EXECUTOR_HEALTH_CHANNEL = 'diagnostics:executor-health' as const;

export type ExecutorHealthInvokeResult =
  | { ok: true; data: ExecutorHealthProjection }
  | {
      ok: false;
      code: ExecutorHealthFailureCode | 'executor-not-running' | 'internal';
      error: string;
    };

/** 处理器依赖（全部可注入：selftest 不碰 Electron、不碰真 socket）。 */
export interface ExecutorHealthHandlerDeps {
  /** 本机执行器当前监听端口（非法/未配置 → null）。 */
  resolvePort(): unknown;
  /** 执行器进程/attached 实例是否在跑；不在跑就直接回结构化错误（不做无用的 TCP 连接）。 */
  isRunning(): boolean;
  /** 读取实现（默认回环 GET /health）。 */
  read(port: unknown, timeoutMs: number): Promise<
    { ok: true; data: ExecutorHealthProjection } | { ok: false; code: ExecutorHealthFailureCode; error: string }
  >;
  timeoutMs?: number;
  /** 日志注入（selftest 可省；运行时接 logger）。 */
  log?(message: string): void;
}

/**
 * 生成 handler。**永不抛**：任何异常都折成 `{ok:false}`（面板据此显示「指标不可用」，
 * 状态页据此回落近似口径）。
 */
export function createExecutorHealthHandler(
  deps: ExecutorHealthHandlerDeps,
): () => Promise<ExecutorHealthInvokeResult> {
  return async (): Promise<ExecutorHealthInvokeResult> => {
    try {
      if (!deps.isRunning()) {
        return { ok: false, code: 'executor-not-running', error: '执行器未运行' };
      }
      const timeoutMs =
        typeof deps.timeoutMs === 'number' && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
          ? deps.timeoutMs
          : EXECUTOR_HEALTH_TIMEOUT_MS;
      const result = await deps.read(deps.resolvePort(), timeoutMs);
      if (!result.ok) return { ok: false, code: result.code, error: result.error };
      return { ok: true, data: result.data };
    } catch (err: unknown) {
      const safe = sanitizeIpcError(err, '读取执行器健康状态失败');
      deps.log?.(`executor health read failed: ${safe}`);
      return { ok: false, code: 'internal', error: safe };
    }
  };
}

/** 注册面：只需 `handle(channel, listener)`（GuardedIpcMain 结构兼容）。 */
export interface ExecutorHealthIpcRegistrar {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export function registerExecutorHealthIpcHandlers(
  registrar: ExecutorHealthIpcRegistrar,
  deps: ExecutorHealthHandlerDeps,
): void {
  registrar.handle(EXECUTOR_HEALTH_CHANNEL, createExecutorHealthHandler(deps));
}

/**
 * 运行时依赖（**惰性** require）：主进程才有 configStore / executorProcess / logger，
 * 而本模块要能被 selftest 直接 import ⇒ 顶层不得碰 Electron。
 *
 * 端口归一复用 `heartbeat.ts` 的 `normalizeHeartbeatPort`（与 healthPoll 探测同一口径，
 * 含默认端口兜底），不在这里造第二套港口径。
 */
export function createExecutorHealthRuntimeDeps(): ExecutorHealthHandlerDeps {
  return {
    isRunning: () => {
      const main = require('./index') as typeof import('./index');
      return main.executorProcess.isRunning();
    },
    resolvePort: () => {
      const main = require('./index') as typeof import('./index');
      const { normalizeHeartbeatPort } = require('./heartbeat') as typeof import('./heartbeat');
      return normalizeHeartbeatPort(main.configStore.getAll().executorPort);
    },
    read: (port, timeoutMs) => readExecutorHealth({ port, timeoutMs }),
    log: (message) => {
      const loggerModule = require('./logger') as typeof import('./logger');
      loggerModule.default.warn(message);
    },
  };
}
