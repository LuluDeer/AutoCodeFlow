import { ConsoleLogger } from "@nestjs/common";
import type { LogLevel } from "@nestjs/common";
import { getRequestTraceId } from "./request-trace.context";

/**
 * F4：保留 NestJS ConsoleLogger 的 JSON 形状与级别过滤，只在其上附加
 * 请求域关联字段。
 *
 * `getJsonLogObject` 是 protected 扩展点（NestJS 12 实测；11 同样存在）。
 * 无请求 ALS 上下文时完全沿用父类返回的对象，不新增 traceId 键；有上下文
 * 时顶层追加 `traceId`（来自 X-Trace-Id / req.traceId，绝不是 W3C OTEL
 * traceId；本 logger 不输出 W3C traceId，避免二者混淆）。
 */
export class TracingConsoleLogger extends ConsoleLogger {
  protected override getJsonLogObject(
    message: unknown,
    options: {
      context: string;
      logLevel: LogLevel;
      writeStreamType?: "stdout" | "stderr";
      errorStack?: unknown;
      params?: Record<string, any>;
      error?: Error;
    },
  ) {
    const logObject = super.getJsonLogObject(message, options);
    const traceId = getRequestTraceId();
    if (traceId) {
      logObject.traceId = traceId;
    }
    return logObject;
  }
}

/**
 * F4：`LOG_LEVEL` → Nest `ConsoleLogger` 的级别白名单。
 *
 * 放在本文件而不是 main.ts：`bootstrap()` 主体受 `check-size-caps` 的逐文件
 * 棘轮约束（main.ts 非注释行只减不增），把纯映射抽到已有 logger 文件即可；
 * 映射口径与 F-13 既有实现逐字一致，未知/空值回落 info。
 */
export function resolveLogLevels(raw: string | undefined): LogLevel[] {
  const logLevel = raw || "info";
  switch (logLevel) {
    case "verbose":
      return ["verbose", "debug", "log", "warn", "error", "fatal"];
    case "debug":
      return ["debug", "log", "warn", "error", "fatal"];
    case "warn":
      return ["warn", "error", "fatal"];
    case "error":
      return ["error", "fatal"];
    default:
      return ["log", "warn", "error", "fatal"];
  }
}
