import { createLogger as createWinstonLogger, format, transports, type Logger } from 'winston';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createOplogWritableStream } from './oplog';

// LOG_LEVEL 透传：compose（docker-compose.yml 的 LOG_LEVEL: ${LOG_LEVEL:-info}）
// 与桌面端（buildExecutorChildEnv 把设置页 logLevel 下发为 LOG_LEVEL）共用这一
// 个键。此前本文件把 level 硬编码为 'info'，导致桌面端 config.logLevel 是个
// 没有消费者的死字段、.env.example 里的 LOG_LEVEL 也不生效。白名单校验：
// 非法值静默回落 info，绝不因为一个拼错的级别让日志子系统在启动路径上抛错。
const ALLOWED_LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'] as const;
export type ExecutorLogLevel = (typeof ALLOWED_LEVELS)[number];

/** 纯解析（大小写/首尾空白容错）：非法或缺失的 LOG_LEVEL 静默回落 info。 */
export function resolveLogLevel(raw: string | undefined): ExecutorLogLevel {
  const requested = (raw || '').trim().toLowerCase();
  return (ALLOWED_LEVELS as readonly string[]).includes(requested)
    ? (requested as ExecutorLogLevel)
    : 'info';
}

/**
 * 8-1（audit-r4）：trace context 注入——AsyncLocalStorage 承载当前执行链的
 * traceId，日志格式化时自动附加（文本格式 `[trace=...]`，JSON 格式独立字段）。
 *
 * 使用：执行链起点（execute.ts runTask 包装器）以 `runWithTrace({ traceId },
 * fn)` 包裹，链内所有 logger.* 调用自动带 traceId——执行器内部日志可按 trace
 * 关联，与回调回传的 traceparent 头（callback.ts OBS-01）同源。
 */
export const traceContext = new AsyncLocalStorage<{ traceId?: string }>();

export function runWithTrace<T>(ctx: { traceId?: string }, fn: () => T): T {
  return traceContext.run(ctx, fn);
}

export function currentTraceId(): string | undefined {
  return traceContext.getStore()?.traceId;
}

/**
 * 8-3（audit-r4）：结构化日志。LOG_FORMAT=json 时输出单行 JSON
 * （timestamp/level/message/traceId），ELK/Loki 可直接解析。
 * F8（R34）：compose 与 .env.example 的默认值改为 json；本模块在 LOG_FORMAT
 * 未设置时仍回落 text，保持裸机/桌面端既有文本输出（显式 text 仍可 opt-out）。
 */
export type LogOutputFormat = 'text' | 'json';

/** 只有显式 json（大小写/首尾空白容错）启用结构化输出，其余一律 text。 */
export function resolveLogFormat(raw: string | undefined): LogOutputFormat {
  return (raw || '').trim().toLowerCase() === 'json' ? 'json' : 'text';
}

const attachTraceId = format((info) => {
  const traceId = currentTraceId();
  if (traceId) {
    (info as { traceId?: string }).traceId = traceId;
  }
  return info;
})();

export function createLogFormat(outputFormat: LogOutputFormat) {
  const baseFormat = format.combine(format.timestamp(), attachTraceId, format.errors({ stack: true }));

  if (outputFormat === 'json') {
    return format.combine(baseFormat, format.json());
  }

  return format.combine(
    baseFormat,
    format.printf(({ timestamp, level, message, traceId }) => {
      const traceSegment = traceId ? ` [trace=${traceId}]` : '';
      return `${timestamp} [${String(level).toUpperCase()}]${traceSegment} ${String(message)}`;
    }),
  );
}

/**
 * 可注入 env 的 logger 工厂：生产 `logger` 用它读 process.env；单测传假 env
 * 即可验证 json/text/level 分支，无需改 process.env 或清模块缓存。
 * options.stream 仅供测试/嵌入方替换 Console transport（默认 stdout）。
 */
export interface CreateExecutorLoggerOptions {
  stream?: NodeJS.WritableStream;
  /** Capture formatted lines into the in-memory sanitized oplog ring buffer. */
  captureOplog?: boolean;
}

export function createExecutorLogger(
  env: NodeJS.ProcessEnv = process.env,
  options: CreateExecutorLoggerOptions = {},
): Logger {
  const transport = options.stream
    ? new transports.Stream({ stream: options.stream })
    : new transports.Console();
  const loggerTransports = options.captureOplog
    ? [transport, new transports.Stream({ stream: createOplogWritableStream() })]
    : [transport];
  return createWinstonLogger({
    level: resolveLogLevel(env.LOG_LEVEL),
    format: createLogFormat(resolveLogFormat(env.LOG_FORMAT)),
    transports: loggerTransports,
  });
}

export const logger = createExecutorLogger(process.env, { captureOplog: true });
