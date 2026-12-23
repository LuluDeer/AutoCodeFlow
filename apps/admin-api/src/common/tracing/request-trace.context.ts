import { AsyncLocalStorage } from "async_hooks";

/**
 * F4：请求域日志关联上下文（`X-Trace-Id` / `req.traceId`）。
 *
 * 这是**请求关联 id**（UUID 或客户端入站头），与 `TracingService` 使用的
 * W3C traceparent traceId（32 位 hex）是两套标识——不得互相替代或混用。
 * 只由 TraceIdMiddleware 通过 runWithRequestTraceId 建立；无请求上下文时
 * getRequestTraceId() 返回 undefined，JSON logger 不输出 traceId 字段。
 */
const requestTraceStorage = new AsyncLocalStorage<string>();

/** 在 traceId 的异步上下文中执行 fn；同步返回值/异常原样透传。 */
export function runWithRequestTraceId<T>(traceId: string, fn: () => T): T {
  return requestTraceStorage.run(traceId, fn);
}

/** 当前异步链的请求关联 id；不在请求链内（或无值）时返回 undefined。 */
export function getRequestTraceId(): string | undefined {
  return requestTraceStorage.getStore();
}
