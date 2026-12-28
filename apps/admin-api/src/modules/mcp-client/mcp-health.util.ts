import { createHash } from "node:crypto";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type {
  McpCachedTool,
  McpDriftSummary,
  McpOAuthConfig,
  McpToolSchemaChange,
} from "./entities/mcp-client-server.entity";

/** 渐进式工具搜索默认与上限条数（与控制器 Query DTO / CLI 契约严格对齐）。 */
export const MCP_TOOL_SEARCH_DEFAULT_LIMIT = 20;
export const MCP_TOOL_SEARCH_MAX_LIMIT = 100;

/** 单行工具摘要最大字符数。 */
export const MCP_TOOL_SUMMARY_MAX_CHARS = 160;

/** `oauthConfigJson` 允许存放的非密 OAuth 2.1 字段白名单。 */
const OAUTH_ALLOWED_KEYS = new Set([
  "authorizationEndpoint",
  "tokenEndpoint",
  "revocationEndpoint",
  "redirectUri",
  "scopes",
  "clientId",
]);

/** 严禁混入 `oauthConfigJson` 的凭据敏感键名。 */
const OAUTH_FORBIDDEN_SECRET_KEYS = new Set([
  "clientsecret",
  "client_secret",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "password",
  "secret",
  "bearertoken",
  "bearer_token",
]);

const HTTP_AUTH_STATUS_RE = /\bHTTP\s+(401|403)\b/i;
const AUTH_PHRASE_RE = /\b(401\s+unauthorized|403\s+forbidden)\b/i;

/**
 * 识别远端 MCP 响应是否因 401/403 鉴权失效（需重新授权或刷新凭据）。
 * 覆盖：Axios response.status、传输层 `AppError(MCP_CLIENT_PROTOCOL_ERROR, { message: "HTTP 401/403" })`、
 * 以及通用错误文本。网络不可达 / 超时 / SSRF 拒绝均返回 `false`。
 */
export function isMcpAuthRequiredError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === "object") {
    const obj = err as Record<string, unknown>;
    const resp = obj.response as Record<string, unknown> | undefined;
    if (resp && (resp.status === 401 || resp.status === 403)) {
      return true;
    }
    if (obj.httpStatus === 401 || obj.httpStatus === 403) {
      return true;
    }
    const params = obj.params as Record<string, unknown> | undefined;
    if (typeof params?.message === "string") {
      if (
        HTTP_AUTH_STATUS_RE.test(params.message) ||
        AUTH_PHRASE_RE.test(params.message)
      ) {
        return true;
      }
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  return HTTP_AUTH_STATUS_RE.test(message) || AUTH_PHRASE_RE.test(message);
}

/** 递归按键名排序的确定性 JSON 序列化，消除对象键序抖动导致的 schema 误报漂移。 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const v = record[key];
    if (v === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalJsonStringify(v)}`);
  }
  return `{${pairs.join(",")}}`;
}

/** 对单条工具的 `inputSchema` 生成稳定短指纹（sha256 前 16 位）。 */
export function hashToolInputSchema(
  inputSchema: Record<string, unknown> | null | undefined,
): string {
  return createHash("sha256")
    .update(canonicalJsonStringify(inputSchema ?? {}))
    .digest("hex")
    .slice(0, 16);
}

/**
 * 计算新旧 MCP 工具清单的结构化漂移 diff（added / removed / schemaChanged）。
 * 纯函数，输出数组均按名称字典序稳定排序。
 */
export function computeToolDrift(input: {
  previousTools: readonly McpCachedTool[];
  nextTools: readonly McpCachedTool[];
  previousHash: string | null;
  currentHash: string | null;
  detectedAt?: Date;
}): McpDriftSummary {
  const prevMap = new Map<string, McpCachedTool>();
  for (const tool of input.previousTools) {
    if (tool?.name) prevMap.set(tool.name, tool);
  }
  const nextMap = new Map<string, McpCachedTool>();
  for (const tool of input.nextTools) {
    if (tool?.name) nextMap.set(tool.name, tool);
  }

  const added: string[] = [];
  const removed: string[] = [];
  const schemaChanged: McpToolSchemaChange[] = [];

  for (const [name, nextTool] of nextMap.entries()) {
    const prevTool = prevMap.get(name);
    if (!prevTool) {
      added.push(name);
      continue;
    }
    const previousSchemaHash = hashToolInputSchema(prevTool.inputSchema);
    const currentSchemaHash = hashToolInputSchema(nextTool.inputSchema);
    if (previousSchemaHash !== currentSchemaHash) {
      schemaChanged.push({
        name,
        previousHash: previousSchemaHash,
        currentHash: currentSchemaHash,
      });
    }
  }

  for (const name of prevMap.keys()) {
    if (!nextMap.has(name)) {
      removed.push(name);
    }
  }

  added.sort();
  removed.sort();
  schemaChanged.sort((a, b) => a.name.localeCompare(b.name));

  return {
    detectedAt: (input.detectedAt ?? new Date()).toISOString(),
    hasDrift:
      added.length > 0 || removed.length > 0 || schemaChanged.length > 0,
    added,
    removed,
    schemaChanged,
    previousCount: prevMap.size,
    currentCount: nextMap.size,
    previousHash: input.previousHash,
    currentHash: input.currentHash,
  };
}

/** 把工具多行描述折叠为紧凑单行摘要，防止渐进式搜索把大段说明塞爆上下文。 */
export function summarizeToolDescription(
  description: string | null | undefined,
  maxChars: number = MCP_TOOL_SUMMARY_MAX_CHARS,
): string | null {
  if (typeof description !== "string") return null;
  const oneLine = description.replace(/\s+/g, " ").trim();
  if (!oneLine) return null;
  if (oneLine.length <= maxChars) return oneLine;
  return `${oneLine.slice(0, Math.max(1, maxChars - 1))}…`;
}

/** 切分搜索关键词（小写、空白分词、去空项）。 */
export function tokenizeSearchQuery(query?: string): string[] {
  if (typeof query !== "string") return [];
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/** 判定缓存工具是否命中全部搜索词（匹配工具名 / 工具描述 / 所属服务器名）。 */
export function matchesToolQuery(
  tokens: readonly string[],
  serverName: string,
  tool: McpCachedTool,
): boolean {
  if (tokens.length === 0) return true;
  const haystack =
    `${tool.name} ${tool.description ?? ""} ${serverName}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/** 钳制工具搜索返回条数（默认 20，区间 1..100）。 */
export function clampToolSearchLimit(raw: unknown): number {
  const parsed =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.trunc(raw)
      : MCP_TOOL_SEARCH_DEFAULT_LIMIT;
  return Math.min(MCP_TOOL_SEARCH_MAX_LIMIT, Math.max(1, parsed));
}

function validateOAuthEndpointUrl(field: string, raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `oauthConfigJson.${field} 必须为字符串 URL`,
    });
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `oauthConfigJson.${field} 长度必须在 1~500 字符之间`,
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `oauthConfigJson.${field} 不是合法 URL`,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `oauthConfigJson.${field} 仅支持 http/https 协议`,
    });
  }
  if (parsed.username || parsed.password) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `oauthConfigJson.${field} 不允许内嵌用户名或密码`,
    });
  }
  return trimmed;
}

/**
 * 校验并清洗非密 OAuth 2.1 发现元数据（仅保留白名单四字段，显式拒绝任何 secret 键）。
 */
export function sanitizeOAuthConfig(
  raw: McpOAuthConfig | Record<string, unknown> | null | undefined,
): McpOAuthConfig | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "oauthConfigJson 必须为 JSON 对象",
    });
  }
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (OAUTH_FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `oauthConfigJson 禁止存放敏感凭据字段 "${key}"，凭据请改用用户凭据绑定`,
      });
    }
    if (!OAUTH_ALLOWED_KEYS.has(key)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `oauthConfigJson 包含未允许的字段 "${key}"`,
      });
    }
  }

  const out: McpOAuthConfig = {};
  if (
    record.authorizationEndpoint !== undefined &&
    record.authorizationEndpoint !== null &&
    record.authorizationEndpoint !== ""
  ) {
    out.authorizationEndpoint = validateOAuthEndpointUrl(
      "authorizationEndpoint",
      record.authorizationEndpoint,
    );
  }
  if (
    record.tokenEndpoint !== undefined &&
    record.tokenEndpoint !== null &&
    record.tokenEndpoint !== ""
  ) {
    out.tokenEndpoint = validateOAuthEndpointUrl(
      "tokenEndpoint",
      record.tokenEndpoint,
    );
  }
  if (
    record.revocationEndpoint !== undefined &&
    record.revocationEndpoint !== null &&
    record.revocationEndpoint !== ""
  ) {
    out.revocationEndpoint = validateOAuthEndpointUrl(
      "revocationEndpoint",
      record.revocationEndpoint,
    );
  }
  if (
    record.redirectUri !== undefined &&
    record.redirectUri !== null &&
    record.redirectUri !== ""
  ) {
    out.redirectUri = validateOAuthEndpointUrl(
      "redirectUri",
      record.redirectUri,
    );
  }
  if (
    record.clientId !== undefined &&
    record.clientId !== null &&
    record.clientId !== ""
  ) {
    if (
      typeof record.clientId !== "string" ||
      record.clientId.trim().length > 200
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "oauthConfigJson.clientId 必须为不超过 200 字符的字符串",
      });
    }
    out.clientId = record.clientId.trim();
  }
  if (record.scopes !== undefined && record.scopes !== null) {
    if (!Array.isArray(record.scopes) || record.scopes.length > 50) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "oauthConfigJson.scopes 必须为不超过 50 项的字符串数组",
      });
    }
    const scopes: string[] = [];
    const seen = new Set<string>();
    for (const s of record.scopes) {
      if (typeof s !== "string") {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "oauthConfigJson.scopes 每一项必须为字符串",
        });
      }
      const trimmed = s.trim();
      if (!trimmed) continue;
      if (trimmed.length > 128) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "oauthConfigJson.scopes 单项不得超过 128 字符",
        });
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        scopes.push(trimmed);
      }
    }
    if (scopes.length > 0) {
      out.scopes = scopes;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}
