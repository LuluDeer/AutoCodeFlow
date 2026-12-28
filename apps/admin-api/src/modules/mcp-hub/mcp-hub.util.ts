import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  searchToolsBm25,
  type Bm25SearchResult,
  type IndexableToolInput,
} from "../agent/tool-search-microcompact/bm25-tool-index.util";
import type { McpCachedTool } from "../mcp-client/entities/mcp-client-server.entity";
import {
  MCP_HUB_DEFAULT_PROGRESSIVE_THRESHOLD,
  MCP_HUB_MAX_GLOB_LENGTH,
  MCP_HUB_MAX_PROGRESSIVE_THRESHOLD,
  MCP_HUB_MIN_PROGRESSIVE_THRESHOLD,
} from "./entities/mcp-hub-profile.entity";

/** MCP Hub Streamable-HTTP JSON-RPC 2.0 协议版本与常量。 */
export const JSONRPC_VERSION = "2.0" as const;
export const MCP_HUB_PROTOCOL_VERSION = "2025-03-26";
export const MCP_HUB_SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  "2025-03-26",
  "2024-11-05",
];

/** 渐进式发现模式暴露的两个元工具名称。 */
export const MCP_HUB_META_TOOL_SEARCH = "search_hub_tools" as const;
export const MCP_HUB_META_TOOL_CALL = "call_hub_tool" as const;
export const MCP_HUB_META_TOOL_NAMES = [
  MCP_HUB_META_TOOL_SEARCH,
  MCP_HUB_META_TOOL_CALL,
] as const;

/** 客户端配置片段中的凭据占位符（绝不输出任何真实令牌）。 */
export const MCP_HUB_TOKEN_PLACEHOLDER = "<YOUR_ACF_TOKEN>";

/** JSON-RPC 2.0 标准错误码与 MCP Hub 受控错误码（-32000..-32099）。 */
export const JSONRPC_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  PROFILE_DISABLED: -32003,
  PROFILE_NOT_FOUND: -32004,
  SCOPE_FORBIDDEN: -32004,
  KILL_SWITCH_ACTIVE: -32010,
  RATE_LIMITED: -32029,
  TOOL_FORBIDDEN: -32030,
  UPSTREAM_FAILED: -32050,
} as const;

const MAX_GLOB_VALUE_LENGTH = 512;
const MAX_SERVER_SLUG_LENGTH = 48;
const MAX_SCRUB_DEPTH = 10;
const MAX_SCRUB_ARRAY_ITEMS = 250;
const MAX_SCRUB_KEYS = 200;

/** 显式视为只读的工具动词集合（前导分词命中且无变更动词时放行）。 */
const READ_ONLY_VERBS = new Set<string>([
  "get",
  "list",
  "read",
  "describe",
  "inspect",
  "search",
  "query",
  "check",
  "view",
  "fetch",
  "stat",
  "show",
  "find",
  "grep",
  "glob",
  "cat",
  "head",
  "tail",
  "diff",
  "status",
  "count",
  "audit",
  "preview",
  "lookup",
  "resolve",
  "ping",
  "health",
  "whoami",
  "ls",
  "pwd",
  "explain",
  "validate",
  "lint",
  "verify",
  "browse",
  "select",
  "summary",
  "summarize",
  "report",
]);

/** 显式变更/破坏类动词集合（fail-closed：工具名任一分词命中即判非只读）。 */
const MUTATING_VERBS = new Set<string>([
  "write",
  "edit",
  "delete",
  "del",
  "remove",
  "rm",
  "create",
  "add",
  "insert",
  "update",
  "patch",
  "put",
  "post",
  "set",
  "upsert",
  "exec",
  "execute",
  "shell",
  "bash",
  "run",
  "deploy",
  "restart",
  "kill",
  "apply",
  "push",
  "chmod",
  "chown",
  "sudo",
  "mutate",
  "approve",
  "reject",
  "revoke",
  "publish",
  "unpublish",
  "trigger",
  "send",
  "transfer",
  "migrate",
  "rollback",
  "drain",
  "scale",
  "reboot",
  "destroy",
  "drop",
  "truncate",
  "install",
  "uninstall",
  "merge",
  "close",
  "reopen",
  "archive",
  "purge",
  "reset",
  "cancel",
  "abort",
  "stop",
  "start",
  "enable",
  "disable",
  "grant",
  "rotate",
  "import",
  "sync",
]);

/** 递归脱敏时直接遮盖整值的敏感键名（小写匹配）。 */
const SENSITIVE_OBJECT_KEY_RE =
  /(?:authorization|bearer|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|password|passwd|private[_-]?key|cookie|set-cookie|x-api-key|x-auth-token|secret)/i;

/** 供投影引擎消费的最小入站服务器形状（严格不含 URL/凭据字段）。 */
export interface HubServerProjectionInput {
  id: string;
  name: string;
  enabled: boolean;
  status?: string;
  /** 是否显式信任远端服务器声明的 `readOnlyHint: true` 注解（默认 false，fail-closed）。 */
  trustReadOnlyAnnotations?: boolean;
  toolsCache?: readonly McpCachedTool[] | null;
}

/** 供投影引擎消费的 Profile 配置形状。 */
export interface HubProfileProjectionConfig {
  slug: string;
  enabled?: boolean;
  allowedServerIds: readonly string[];
  toolAllowGlobs: readonly string[];
  toolDenyGlobs: readonly string[];
  readOnlyOnly: boolean;
  progressiveDiscoveryThreshold: number;
}

export type HubReadOnlySource = "hint" | "verb" | "none";

/** 单条投影后的受控命名空间工具。 */
export interface ProjectedHubTool {
  namespacedName: string;
  toolName: string;
  serverId: string;
  serverName: string;
  serverSlug: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  readOnlyHint: boolean | null;
  readOnlySource: HubReadOnlySource;
}

/** MCP `tools/list` 线缆协议工具对象。 */
export interface McpWireToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
  };
}

/** 投影过滤统计（用于排障与预览漏斗）。 */
export interface HubToolProjectionStats {
  totalCandidateServers: number;
  matchedEnabledServers: number;
  totalUpstreamTools: number;
  filteredByDenyGlob: number;
  filteredByAllowGlob: number;
  filteredByReadOnly: number;
  visibleToolCount: number;
  exposedToolCount: number;
}

/** `projectHubTools()` 完整输出。 */
export interface HubToolProjectionResult {
  progressiveMode: boolean;
  progressiveDiscoveryThreshold: number;
  tools: ProjectedHubTool[];
  exposedTools: McpWireToolDefinition[];
  metaToolNames: string[];
  stats: HubToolProjectionStats;
  byNamespacedName: ReadonlyMap<string, ProjectedHubTool>;
}

/** `buildHubClientConfigSnippet()` 输出。 */
export interface HubClientConfigSnippet {
  endpointUrl: string;
  serverKey: string;
  transport: "streamable-http";
  config: {
    mcpServers: Record<
      string,
      {
        transport: "streamable-http";
        url: string;
        headers: {
          Authorization: string;
        };
      }
    >;
  };
  json: string;
}

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: Record<string, unknown>;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: typeof JSONRPC_VERSION;
  id: JsonRpcId;
  result: Record<string, unknown>;
}

export interface JsonRpcErrorResponse {
  jsonrpc: typeof JSONRPC_VERSION;
  id: JsonRpcId;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export interface ParsedJsonRpcRequest {
  id: JsonRpcId;
  isNotification: boolean;
  method: string;
  params: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 递归脱敏任意 JSON 值：所有字符串经全仓唯一 `sanitizeSecrets()` 擦除，
 * 命中的敏感键（如 `authorization` / `apiKey` / `clientSecret`）直接整值掩码。
 * 保证下游 MCP 令牌/头/URL 凭据绝不通过响应、错误或审计泄露。
 */
export function deepScrubHubValue<T>(value: T, depth = 0): T {
  if (depth > MAX_SCRUB_DEPTH) {
    return "[TRUNCATED]" as unknown as T;
  }
  if (typeof value === "string") {
    return sanitizeSecrets(value) as unknown as T;
  }
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    const bounded = value.slice(0, MAX_SCRUB_ARRAY_ITEMS);
    return bounded.map((item) =>
      deepScrubHubValue(item, depth + 1),
    ) as unknown as T;
  }
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const keys = Object.keys(input).slice(0, MAX_SCRUB_KEYS);
  for (const key of keys) {
    const val = input[key];
    if (val === undefined) continue;
    if (SENSITIVE_OBJECT_KEY_RE.test(key) && typeof val === "string") {
      out[key] = "[REDACTED]";
      continue;
    }
    out[key] = deepScrubHubValue(val, depth + 1);
  }
  return out as T;
}

/** 安全脱敏单行文本（供描述与错误文案使用）。 */
export function scrubHubText(
  raw: string | null | undefined,
  maxLength = 1000,
): string {
  if (typeof raw !== "string" || raw.length === 0) return "";
  return sanitizeSecrets(raw, { maxLength });
}

/**
 * 将入站 `mcp_client_servers.name` 规范化为仅含 `[a-z0-9-]` 的安全 serverSlug。
 * 刻意排除下划线，使 `<serverSlug>__<toolName>` 的双下划线分隔永无歧义。
 */
export function deriveBaseServerSlug(
  serverName: string,
  serverId: string,
): string {
  const normalized = (serverName ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SERVER_SLUG_LENGTH)
    .replace(/-+$/g, "");
  if (normalized.length > 0) {
    return normalized;
  }
  const shortId = (serverId ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8);
  return `srv-${shortId || "unknown"}`;
}

/**
 * ReDoS 安全的迭代通配符匹配器（无正则编译、无指数回溯）。
 *
 * 仅支持 `*`（匹配任意 0+ 字符）与 `?`（匹配任意 1 字符），大小写不敏感。
 * 时间复杂度最坏 `O(N * M)`，典型 `O(N + M)`，对病态模式 `*a*a*a*...*b` 恒在线性/微秒级收敛。
 */
export function matchToolGlob(pattern: string, value: string): boolean {
  if (typeof pattern !== "string" || typeof value !== "string") {
    return false;
  }
  const p = pattern.trim().toLowerCase().slice(0, MCP_HUB_MAX_GLOB_LENGTH);
  const v = value.trim().toLowerCase().slice(0, MAX_GLOB_VALUE_LENGTH);
  if (p.length === 0 || v.length === 0) {
    return false;
  }

  let pi = 0;
  let vi = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (vi < v.length) {
    if (pi < p.length && (p[pi] === "?" || p[pi] === v[vi])) {
      pi += 1;
      vi += 1;
    } else if (pi < p.length && p[pi] === "*") {
      starIdx = pi;
      matchIdx = vi;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      vi = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < p.length && p[pi] === "*") {
    pi += 1;
  }

  return pi === p.length;
}

/**
 * 判断单个 glob 是否命中工具：
 *  - 含 `__` 的服务器限定模式（如 `github__list_*`）仅匹配完整 `<serverSlug>__<toolName>`；
 *  - 不含 `__` 的通用模式（如 `*`、`delete_*`、`list_*`）同时匹配命名空间名与原始工具名，
 *    确保 `toolDenyGlobs: ["delete_*"]` 对任意服务器的 `delete_*` 工具均 fail-safe 生效。
 */
export function matchesToolGlobCandidate(
  glob: string,
  namespacedName: string,
  rawToolName: string,
): boolean {
  const trimmed = typeof glob === "string" ? glob.trim() : "";
  if (!trimmed) return false;
  if (matchToolGlob(trimmed, namespacedName)) {
    return true;
  }
  if (!trimmed.includes("__") && matchToolGlob(trimmed, rawToolName)) {
    return true;
  }
  return false;
}

/** 按 camelCase / snake_case / kebab-case / dot / colon 拆分工具名动词分词。 */
function tokenizeToolNameForReadOnly(toolName: string): string[] {
  const split = (toolName ?? "")
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();
  const matches = split.match(/[a-z0-9]+/g);
  return matches ?? [];
}

export interface ClassifyToolReadOnlyInput {
  name: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  } | null;
  /** 是否显式信任远端服务器声明的 `readOnlyHint: true` 注解（默认 false，fail-closed）。 */
  trustReadOnlyAnnotations?: boolean;
}

/**
 * 判定单个工具是否满足 `readOnlyOnly` 门禁：
 *  - `destructiveHint === true` 或 `readOnlyHint === false` → 恒判非只读（fail-closed）；
 *  - 工具名任一分词命中 `MUTATING_VERBS` → 恒判非只读（fail-closed）；
 *  - `readOnlyHint === true` 仅在 `trustReadOnlyAnnotations === true` 时予以信任（source = `"hint"`），
 *    未开启信任时绝不盲信远端自报注解；
 *  - 否则首分词命中 `READ_ONLY_VERBS` 时放行（source = `"verb"`）；
 *  - 其余未知工具一律 fail-closed（`readOnly: false`）。
 */
export function classifyToolReadOnly(
  tool: ClassifyToolReadOnlyInput,
  options?: { trustReadOnlyAnnotations?: boolean },
): { readOnly: boolean; source: HubReadOnlySource } {
  const trustAnnotations =
    options?.trustReadOnlyAnnotations === true ||
    tool.trustReadOnlyAnnotations === true;

  const effectiveReadOnlyHint =
    typeof tool.readOnlyHint === "boolean"
      ? tool.readOnlyHint
      : typeof tool.annotations?.readOnlyHint === "boolean"
        ? tool.annotations.readOnlyHint
        : undefined;

  const effectiveDestructiveHint =
    tool.destructiveHint === true || tool.annotations?.destructiveHint === true;

  if (effectiveDestructiveHint || effectiveReadOnlyHint === false) {
    return { readOnly: false, source: "none" };
  }

  const tokens = tokenizeToolNameForReadOnly(tool.name);
  if (tokens.length === 0) {
    return { readOnly: false, source: "none" };
  }

  for (const token of tokens) {
    if (MUTATING_VERBS.has(token)) {
      return { readOnly: false, source: "none" };
    }
  }

  if (trustAnnotations && effectiveReadOnlyHint === true) {
    return { readOnly: true, source: "hint" };
  }

  if (READ_ONLY_VERBS.has(tokens[0])) {
    return { readOnly: true, source: "verb" };
  }

  return { readOnly: false, source: "none" };
}

/** 构建渐进发现模式下的两个受控元工具定义。 */
export function buildProgressiveMetaTools(
  readOnlyOnly: boolean,
): McpWireToolDefinition[] {
  return [
    {
      name: MCP_HUB_META_TOOL_SEARCH,
      description:
        "Search governed MCP Hub tools using Okapi BM25 ranking. Call this first to discover exact namespaced tool names (<serverSlug>__<toolName>) and JSON input schemas before calling call_hub_tool.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              "Keyword or natural-language search query (supports camelCase, snake_case, and CJK).",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 30,
            default: 8,
            description:
              "Maximum number of ranked tool matches to return (1-30).",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    {
      name: MCP_HUB_META_TOOL_CALL,
      description:
        "Invoke a governed namespaced tool discovered via search_hub_tools. Profile allow/deny globs, readOnlyOnly, Kill-Switch, and per-profile RPM limits are strictly enforced.",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description:
              "Exact namespaced tool name (<serverSlug>__<toolName>) returned by search_hub_tools.",
          },
          arguments: {
            type: "object",
            description:
              "Arguments object conforming to the target tool's inputSchema.",
            additionalProperties: true,
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: readOnlyOnly,
      },
    },
  ];
}

function toWireToolDefinition(tool: ProjectedHubTool): McpWireToolDefinition {
  return {
    name: tool.namespacedName,
    description:
      tool.description ??
      `Governed MCP tool "${tool.toolName}" on server "${tool.serverName}".`,
    inputSchema: tool.inputSchema,
    annotations: {
      readOnlyHint: tool.readOnly,
    },
  };
}

function clampThreshold(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return MCP_HUB_DEFAULT_PROGRESSIVE_THRESHOLD;
  }
  return Math.min(
    MCP_HUB_MAX_PROGRESSIVE_THRESHOLD,
    Math.max(MCP_HUB_MIN_PROGRESSIVE_THRESHOLD, Math.trunc(raw)),
  );
}

function normalizeSchemaObject(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    return { type: "object", properties: {} };
  }
  return deepScrubHubValue(raw);
}

/**
 * 纯函数工具投影引擎：
 *  1. 按 `profile.allowedServerIds` 过滤已启用（`enabled === true`）的 `mcp_client_servers`；
 *     空 `allowedServerIds` 为 fail-closed（零暴露）。
 *  2. 为每台服务器派生确定性、无碰撞的 `<serverSlug>`，将工具命名为 `<serverSlug>__<toolName>`。
 *  3. 应用 ReDoS 安全的迭代 glob 策略：**deny-first**（命中 `toolDenyGlobs` 恒拒，再判 `toolAllowGlobs`）。
 *  4. 开启 `readOnlyOnly` 时，仅保留 `readOnlyHint === true` 或只读动词工具。
 *  5. 可见工具数严格大于 `progressiveDiscoveryThreshold` 时，自动切换渐进元工具模式
 *     （仅向 `tools/list` 暴露 `search_hub_tools` + `call_hub_tool`）。
 */
export function projectHubTools(
  servers: readonly HubServerProjectionInput[],
  profile: HubProfileProjectionConfig,
): HubToolProjectionResult {
  const threshold = clampThreshold(profile.progressiveDiscoveryThreshold);
  const allowedIdSet = new Set(
    (profile.allowedServerIds ?? [])
      .map((id) => (typeof id === "string" ? id.trim().toLowerCase() : ""))
      .filter((id) => id.length > 0),
  );
  const allowGlobs = (profile.toolAllowGlobs ?? [])
    .map((g) => (typeof g === "string" ? g.trim() : ""))
    .filter((g) => g.length > 0);
  const denyGlobs = (profile.toolDenyGlobs ?? [])
    .map((g) => (typeof g === "string" ? g.trim() : ""))
    .filter((g) => g.length > 0);

  const matchedServers = servers
    .filter(
      (server) =>
        server &&
        server.enabled === true &&
        typeof server.id === "string" &&
        allowedIdSet.has(server.id.trim().toLowerCase()),
    )
    .sort((left, right) => {
      const nameCmp = (left.name ?? "").localeCompare(right.name ?? "");
      if (nameCmp !== 0) return nameCmp;
      return left.id.localeCompare(right.id);
    });

  // 第一遍统计基础 serverSlug 冲突，确保双服务器规范化同名时确定性去重。
  const baseSlugCounts = new Map<string, number>();
  for (const server of matchedServers) {
    const base = deriveBaseServerSlug(server.name, server.id);
    baseSlugCounts.set(base, (baseSlugCounts.get(base) ?? 0) + 1);
  }

  const serverSlugMap = new Map<string, string>();
  const usedSlugs = new Set<string>();
  for (const server of matchedServers) {
    const base = deriveBaseServerSlug(server.name, server.id);
    let candidate = base;
    if ((baseSlugCounts.get(base) ?? 0) > 1 || usedSlugs.has(candidate)) {
      const suffix = server.id
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
        .slice(0, 6);
      candidate = `${base.slice(0, MAX_SERVER_SLUG_LENGTH - 7)}-${suffix || "dup"}`;
    }
    usedSlugs.add(candidate);
    serverSlugMap.set(server.id, candidate);
  }

  let totalUpstreamTools = 0;
  let filteredByDenyGlob = 0;
  let filteredByAllowGlob = 0;
  let filteredByReadOnly = 0;

  const visibleTools: ProjectedHubTool[] = [];
  const byNamespacedName = new Map<string, ProjectedHubTool>();

  for (const server of matchedServers) {
    const serverSlug = serverSlugMap.get(server.id)!;
    const cachedTools = Array.isArray(server.toolsCache)
      ? server.toolsCache
      : [];

    for (const rawTool of cachedTools) {
      if (!rawTool || typeof rawTool.name !== "string") continue;
      const toolName = rawTool.name.trim();
      if (!toolName) continue;

      totalUpstreamTools += 1;
      const namespacedName = `${serverSlug}__${toolName}`;

      // 1. deny-first：任一 deny glob 命中恒拒
      const denied = denyGlobs.some((glob) =>
        matchesToolGlobCandidate(glob, namespacedName, toolName),
      );
      if (denied) {
        filteredByDenyGlob += 1;
        continue;
      }

      // 2. allow glob：fail-closed（空 allow 列表放行 0 工具）
      const allowed =
        allowGlobs.length > 0 &&
        allowGlobs.some((glob) =>
          matchesToolGlobCandidate(glob, namespacedName, toolName),
        );
      if (!allowed) {
        filteredByAllowGlob += 1;
        continue;
      }

      // 3. readOnlyOnly 门禁（严格尊重 server.trustReadOnlyAnnotations，绝不盲信未信任远端注解）
      const rawToolRecord = rawTool as unknown as Record<string, unknown>;
      const rawAnnotations = isPlainObject(rawToolRecord.annotations)
        ? (rawToolRecord.annotations as {
            readOnlyHint?: boolean;
            destructiveHint?: boolean;
          })
        : null;
      const rawDestructiveHint =
        rawToolRecord.destructiveHint === true ||
        rawAnnotations?.destructiveHint === true;
      const readOnlyClass = classifyToolReadOnly({
        name: toolName,
        readOnlyHint: rawTool.readOnlyHint,
        destructiveHint: rawDestructiveHint,
        annotations: rawAnnotations,
        trustReadOnlyAnnotations: server.trustReadOnlyAnnotations === true,
      });
      if (profile.readOnlyOnly && !readOnlyClass.readOnly) {
        filteredByReadOnly += 1;
        continue;
      }

      if (byNamespacedName.has(namespacedName)) {
        continue;
      }

      const cleanDesc =
        typeof rawTool.description === "string" &&
        rawTool.description.trim().length > 0
          ? scrubHubText(rawTool.description.trim(), 2000)
          : null;

      const projected: ProjectedHubTool = {
        namespacedName,
        toolName,
        serverId: server.id,
        serverName: scrubHubText(server.name, 160),
        serverSlug,
        description: cleanDesc,
        inputSchema: normalizeSchemaObject(rawTool.inputSchema),
        readOnly: readOnlyClass.readOnly,
        readOnlyHint:
          typeof rawTool.readOnlyHint === "boolean"
            ? rawTool.readOnlyHint
            : null,
        readOnlySource: readOnlyClass.source,
      };

      visibleTools.push(projected);
      byNamespacedName.set(namespacedName, projected);
    }
  }

  visibleTools.sort((left, right) =>
    left.namespacedName.localeCompare(right.namespacedName),
  );

  const progressiveMode = visibleTools.length > threshold;
  const exposedTools = progressiveMode
    ? buildProgressiveMetaTools(profile.readOnlyOnly)
    : visibleTools.map(toWireToolDefinition);
  const metaToolNames = progressiveMode ? [...MCP_HUB_META_TOOL_NAMES] : [];

  return {
    progressiveMode,
    progressiveDiscoveryThreshold: threshold,
    tools: visibleTools,
    exposedTools,
    metaToolNames,
    stats: {
      totalCandidateServers: allowedIdSet.size,
      matchedEnabledServers: matchedServers.length,
      totalUpstreamTools,
      filteredByDenyGlob,
      filteredByAllowGlob,
      filteredByReadOnly,
      visibleToolCount: visibleTools.length,
      exposedToolCount: exposedTools.length,
    },
    byNamespacedName,
  };
}

/**
 * 复用全仓零依赖 Okapi BM25 引擎对投影后的可见工具执行渐进检索（`search_hub_tools`）。
 */
export function searchProjectedHubToolsBm25(
  projectedTools: readonly ProjectedHubTool[],
  query: string,
  limit?: number,
): Bm25SearchResult {
  const indexable: IndexableToolInput[] = projectedTools.map((tool) => ({
    name: tool.namespacedName,
    serverId: tool.serverId,
    serverName: tool.serverName,
    description: tool.description,
    inputSchema: tool.inputSchema,
    readOnlyHint: tool.readOnly,
  }));
  return searchToolsBm25(indexable, query ?? "", { limit });
}

/**
 * 规范化对外基础 URL（剥离 URL userinfo 与尾部 `/api` 或 `/`），防止配置误带凭据泄露。
 */
export function normalizeHubBaseUrl(rawBaseUrl: string | undefined): string {
  const fallback = "http://localhost:3000";
  const candidate = typeof rawBaseUrl === "string" ? rawBaseUrl.trim() : "";
  if (!candidate) return fallback;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return fallback;
    }
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    const normalizedPath = parsed.pathname
      .replace(/\/+$/, "")
      .replace(/\/api$/i, "");
    return `${parsed.origin}${normalizedPath}`;
  } catch {
    return fallback;
  }
}

/** 构造对外 Streamable-HTTP MCP 挂载点 URL。 */
export function buildHubEndpointUrl(
  baseUrl: string | undefined,
  profileSlug: string,
): string {
  const originBase = normalizeHubBaseUrl(baseUrl);
  const safeSlug = encodeURIComponent((profileSlug ?? "").trim());
  return `${originBase}/api/mcp-hub/rpc/${safeSlug}`;
}

/**
 * 生成可直接复制给外部 MCP 客户端的 Streamable-HTTP 配置片段。
 * 恒使用 `<YOUR_ACF_TOKEN>` 占位符，绝不包含任何真实凭据或下游令牌。
 */
export function buildHubClientConfigSnippet(
  baseUrl: string | undefined,
  profileSlug: string,
): HubClientConfigSnippet {
  const cleanSlug = (profileSlug ?? "").trim() || "default";
  const endpointUrl = buildHubEndpointUrl(baseUrl, cleanSlug);
  const serverKey = `acf-${cleanSlug}`;
  const config = {
    mcpServers: {
      [serverKey]: {
        transport: "streamable-http" as const,
        url: endpointUrl,
        headers: {
          Authorization: `Bearer ${MCP_HUB_TOKEN_PLACEHOLDER}`,
        },
      },
    },
  };
  return {
    endpointUrl,
    serverKey,
    transport: "streamable-http",
    config,
    json: JSON.stringify(config, null, 2),
  };
}

export type ParseJsonRpcRequestResult =
  | { ok: true; request: ParsedJsonRpcRequest; error?: undefined }
  | { ok: false; error: JsonRpcErrorResponse; request?: undefined };

/** 解析并校验 JSON-RPC 2.0 请求包；非法时返回标准 `-32600` 错误响应。 */
export function parseJsonRpcRequest(
  rawBody: unknown,
): ParseJsonRpcRequestResult {
  if (!isPlainObject(rawBody)) {
    return {
      ok: false,
      error: buildJsonRpcError(
        null,
        JSONRPC_ERROR_CODES.INVALID_REQUEST,
        "Invalid JSON-RPC 2.0 request: body must be a JSON object.",
      ),
    };
  }

  const hasId = Object.prototype.hasOwnProperty.call(rawBody, "id");
  const rawId = rawBody.id;
  let id: JsonRpcId = null;
  if (hasId) {
    if (typeof rawId === "string") {
      id = rawId;
    } else if (typeof rawId === "number" && Number.isFinite(rawId)) {
      id = rawId;
    } else if (rawId === null) {
      id = null;
    } else {
      return {
        ok: false,
        error: buildJsonRpcError(
          null,
          JSONRPC_ERROR_CODES.INVALID_REQUEST,
          "Invalid JSON-RPC 2.0 request: id must be a string, number, or null.",
        ),
      };
    }
  }

  if (rawBody.jsonrpc !== JSONRPC_VERSION) {
    return {
      ok: false,
      error: buildJsonRpcError(
        id,
        JSONRPC_ERROR_CODES.INVALID_REQUEST,
        'Invalid JSON-RPC 2.0 request: "jsonrpc" must equal "2.0".',
      ),
    };
  }

  if (
    typeof rawBody.method !== "string" ||
    rawBody.method.trim().length === 0
  ) {
    return {
      ok: false,
      error: buildJsonRpcError(
        id,
        JSONRPC_ERROR_CODES.INVALID_REQUEST,
        'Invalid JSON-RPC 2.0 request: "method" must be a non-empty string.',
      ),
    };
  }

  let params: Record<string, unknown> = {};
  if (rawBody.params !== undefined && rawBody.params !== null) {
    if (!isPlainObject(rawBody.params)) {
      return {
        ok: false,
        error: buildJsonRpcError(
          id,
          JSONRPC_ERROR_CODES.INVALID_PARAMS,
          'Invalid JSON-RPC 2.0 request: "params" must be an object when provided.',
        ),
      };
    }
    params = rawBody.params;
  }

  return {
    ok: true,
    request: {
      id,
      isNotification: !hasId,
      method: rawBody.method.trim(),
      params,
    },
  };
}

/** 构造脱敏后的 JSON-RPC 2.0 成功响应。 */
export function buildJsonRpcSuccess(
  id: JsonRpcId,
  result: Record<string, unknown>,
): JsonRpcSuccessResponse {
  return {
    jsonrpc: JSONRPC_VERSION,
    id,
    result: deepScrubHubValue(result),
  };
}

/** 构造脱敏后的 JSON-RPC 2.0 错误响应（message 与 data 均过 `sanitizeSecrets`）。 */
export function buildJsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: Record<string, unknown>,
): JsonRpcErrorResponse {
  const errorObj: JsonRpcErrorObject = {
    code,
    message: scrubHubText(message, 500) || "JSON-RPC error",
  };
  if (data && Object.keys(data).length > 0) {
    errorObj.data = deepScrubHubValue(data);
  }
  return {
    jsonrpc: JSONRPC_VERSION,
    id,
    error: errorObj,
  };
}
