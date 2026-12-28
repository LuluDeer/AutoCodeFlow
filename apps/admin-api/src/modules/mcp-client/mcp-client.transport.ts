import axios, { AxiosError } from "axios";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  MCP_CONNECT_TIMEOUT_MS,
  MCP_DEFAULT_TIMEOUT_MS,
  MCP_MAX_TIMEOUT_MS,
  MCP_PROTOCOL_VERSION,
} from "./mcp-client.constants";

/**
 * R40-W2：Streamable HTTP JSON-RPC 2.0 传输层（纯 axios，不引新依赖）。
 *
 * ## 协议要点
 *
 * - 握手：先 `initialize`（`protocolVersion` 优先 2025-03-26），响应若带
 *   `Mcp-Session-Id` 响应头则后续请求携带；随后发 `notifications/initialized`
 *   通知（无响应体，忽略 202 / 4xx，不影响后续工具调用——兼容容错）。
 * - 响应形态双兼容：`application/json` 直接是 JSON-RPC 消息；`text/event-stream`
 *   逐行取 `data:` 拼接 JSON.parse，跳过心跳 / 非 JSON 行。
 * - 出站不跟随重定向（`maxRedirects: 0`）；SSRF 校验在 service 层每次 connect/
 *   list/call 之前执行。
 *
 * 本层不碰 DB / DI，只做「发一条 JSON-RPC、回一条结果」，便于用本地临时 http server
 * 或 mock axios 做单测。
 */

/** 传输层附加的静态请求头（已由 service 层校验）。 */
export interface McpTransportHeaders {
  /** Bearer Token（secret，不落响应面）；省略不带 Authorization 头。 */
  bearerToken?: string | null;
  /** 已校验的自定义静态 Header（小写键）。 */
  staticHeaders?: Record<string, string>;
}

/** 一次 JSON-RPC 调用的入参。 */
export interface McpRequest {
  method: string;
  params?: Record<string, unknown>;
  sessionId?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** JSON-RPC 成功结果（已剥去外层包装）。 */
export interface McpTransportResult {
  result: unknown;
  sessionId?: string;
}

let nextRequestId = 1;

/** 从 SSE 文本里提取 JSON-RPC 消息（跳过心跳与非 JSON 行）。 */
export function extractJsonRpcMessages(body: string): unknown[] {
  const lines = body.split(/\r?\n/);
  const messages: unknown[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      messages.push(JSON.parse(payload));
    } catch {
      // 心跳 / 注释 / 非 JSON 数据行：按 Streamable HTTP 容错跳过。
    }
  }
  return messages;
}

/** 把响应体归一成 JSON-RPC 消息数组（JSON 单对象 / SSE 多帧）。 */
function messagesFromBody(body: unknown): unknown[] {
  if (body === null || body === undefined) return [];
  if (typeof body === "object") return [body];
  if (typeof body === "string") {
    const text = body.trim();
    if (!text) return [];
    try {
      return [JSON.parse(text)];
    } catch {
      return extractJsonRpcMessages(text);
    }
  }
  return [];
}

interface JsonRpcEnvelope {
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

/** 从多条消息里挑出匹配给定 id 的一条；找不到则取最后一条。 */
function pickEnvelope(
  messages: unknown[],
  id: number,
): JsonRpcEnvelope | undefined {
  const typed = messages.filter(
    (m): m is JsonRpcEnvelope =>
      typeof m === "object" && m !== null && !Array.isArray(m),
  );
  return typed.find((m) => m.id === id) ?? typed[typed.length - 1];
}

/** 错误信息脱敏（不含 token；transport 层不接触 secret 明文以外的敏感值）。 */
function safeNetworkMessage(err: unknown): string {
  if (err instanceof AxiosError) {
    if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") {
      return err.message;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

function mapRequestError(err: unknown, defaultCode: ErrorCode): never {
  if (err instanceof AppError) throw err;
  if (err instanceof AxiosError) {
    if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") {
      throw new AppError(ErrorCode.MCP_CLIENT_TIMEOUT, {
        message: safeNetworkMessage(err),
      });
    }
    if (err.response) {
      const status = err.response.status;
      throw new AppError(ErrorCode.MCP_CLIENT_PROTOCOL_ERROR, {
        message: `HTTP ${status}: ${safeNetworkMessage(err)}`,
      });
    }
    throw new AppError(ErrorCode.MCP_CLIENT_UNREACHABLE, {
      message: safeNetworkMessage(err),
    });
  }
  throw new AppError(defaultCode, {
    message: err instanceof Error ? err.message : String(err),
  });
}

/**
 * 向 MCP 服务器发一条 JSON-RPC 请求。
 *
 * 不在这里做 SSRF / 参数大小校验（service 层负责）；本方法只保证：统一的头、
 * 统一的超时、统一的响应解析、稳定的错误码。
 */
export async function postJsonRpc(
  url: string,
  headers: McpTransportHeaders,
  req: McpRequest,
): Promise<McpTransportResult> {
  const id = nextRequestId++;
  const timeoutMs = Math.min(
    Math.max(req.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS, MCP_CONNECT_TIMEOUT_MS),
    MCP_MAX_TIMEOUT_MS,
  );

  const requestHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(headers.staticHeaders ?? {}),
  };
  if (headers.bearerToken) {
    requestHeaders.Authorization = `Bearer ${headers.bearerToken}`;
  }
  if (req.sessionId) {
    requestHeaders["Mcp-Session-Id"] = req.sessionId;
  }

  let response;
  try {
    response = await axios.post(
      url,
      { jsonrpc: "2.0", id, method: req.method, params: req.params ?? {} },
      {
        headers: requestHeaders,
        timeout: timeoutMs,
        // R3：出站不跟随重定向，首跳即唯一一跳（SSRF 闸只校验首跳）。
        maxRedirects: 0,
        signal: req.signal,
        // 统一取字符串，SSE 与 JSON 都在解析层处理。
        responseType: "text",
        // 不抛默认校验错误；我们按 JSON-RPC 错误语义归一。
        validateStatus: () => true,
      },
    );
  } catch (err) {
    mapRequestError(err, ErrorCode.MCP_CLIENT_UNREACHABLE);
  }

  const sessionId =
    (response.headers?.["mcp-session-id"] as string | undefined) ??
    req.sessionId ??
    undefined;

  if (response.status >= 400) {
    throw new AppError(ErrorCode.MCP_CLIENT_PROTOCOL_ERROR, {
      message: `HTTP ${response.status}`,
    });
  }

  const messages = messagesFromBody(response.data);
  const envelope = pickEnvelope(messages, id);
  if (!envelope) {
    throw new AppError(ErrorCode.MCP_CLIENT_PROTOCOL_ERROR, {
      message: "empty JSON-RPC response",
    });
  }
  if (envelope.error) {
    throw new AppError(ErrorCode.MCP_CLIENT_PROTOCOL_ERROR, {
      message: envelope.error.message ?? `error ${envelope.error.code ?? ""}`,
    });
  }
  return { result: envelope.result, sessionId };
}

/**
 * 握手：`initialize` + `notifications/initialized`。
 *
 * 返回握手得到的 sessionId（可能为空，部分无状态服务器不分配）。
 */
export async function handshake(
  url: string,
  headers: McpTransportHeaders,
  timeoutMs?: number,
): Promise<{ sessionId?: string }> {
  const init = await postJsonRpc(url, headers, {
    method: "initialize",
    timeoutMs,
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "autocodeflow-admin", version: "1.0.0" },
    },
  });
  const sessionId = init.sessionId;

  // 通知无响应体；Streamable HTTP 下可能回 202 / 4xx，一律容错，不影响后续调用。
  try {
    await postJsonRpc(url, headers, {
      method: "notifications/initialized",
      sessionId,
      timeoutMs: Math.min(
        timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS,
        MCP_CONNECT_TIMEOUT_MS,
      ),
    });
  } catch {
    // 通知阶段失败不回滚握手；后续 tools/list 会再校验连通性。
  }
  return { sessionId };
}
