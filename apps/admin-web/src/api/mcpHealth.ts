import { client } from './client';

/**
 * W45-8（UI-22）：入站 MCP 生产健康探活、工具漂移 Diff 与渐进式工具检索 API 客户端。
 *
 * 对接后端 `McpClientController`（`/api/mcp-servers/*`，全部 ADMIN）：
 * - `GET  /api/mcp-servers`                 分页列表（含最近探活快照、authRequired、lastDriftSummary）
 * - `POST /api/mcp-servers/probe-all`       全局批量探活与汇总健康报告
 * - `POST /api/mcp-servers/:id/probe`       单台安全探活（耗时、authRequired、工具漂移）
 * - `GET  /api/mcp-servers/:id/drift`       最近一次探活的工具漂移报告（added / removed / schemaChanged）
 * - `GET  /api/mcp-servers/tools/search`    跨服务器渐进式工具检索（紧凑单行摘要 + 只读/可信只读标识）
 */

/** 渐进式工具搜索默认与上限条数（与后端 `mcp-health.util.ts` 严格对齐）。 */
export const MCP_TOOL_SEARCH_DEFAULT_LIMIT = 20;
export const MCP_TOOL_SEARCH_MAX_LIMIT = 100;

/** 全局批量探活超时（毫秒）：多台远端服务器分批并发握手需留出冗余。 */
const PROBE_ALL_TIMEOUT_MS = 60_000;

/** 连接状态（与后端 `MCP_CLIENT_STATUSES` 封闭枚举对齐）。 */
export type McpClientStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

/** 单条工具的 inputSchema 变更项（对齐 `McpToolSchemaChangeDto`）。 */
export interface McpToolSchemaChange {
  /** 发生 schema 变更的工具名。 */
  name: string;
  /** 变更前 inputSchema 短指纹。 */
  previousHash: string;
  /** 变更后 inputSchema 短指纹。 */
  currentHash: string;
}

/** 最近一次探活计算出的工具漂移摘要（对齐 `McpDriftSummaryDto`）。 */
export interface McpDriftSummary {
  /** 本次探活检测时间（ISO 8601）。 */
  detectedAt: string;
  /** 是否检测到工具新增、移除或 schema 变更。 */
  hasDrift: boolean;
  /** 本次新增的工具名列表。 */
  added: string[];
  /** 本次移除的工具名列表。 */
  removed: string[];
  /** 参数 schema 发生变化的工具列表。 */
  schemaChanged: McpToolSchemaChange[];
  /** 探活前的缓存工具总数。 */
  previousCount: number;
  /** 探活后的远端工具总数。 */
  currentCount: number;
  /** 探活前的工具集合指纹。 */
  previousHash: string | null;
  /** 探活后的工具集合指纹。 */
  currentHash: string | null;
}

/** `POST /api/mcp-servers/:id/probe` 单台探活结果（对齐 `McpProbeResultDto`）。 */
export interface McpProbeResult {
  serverId: string;
  serverName: string;
  ok: boolean;
  status: McpClientStatus;
  probedAt: string;
  latencyMs: number;
  authRequired: boolean;
  toolCount: number;
  drift: McpDriftSummary | null;
  lastError: string | null;
}

/** `POST /api/mcp-servers/probe-all` 全局巡检汇总报告（对齐 `McpProbeAllResultDto`）。 */
export interface McpProbeAllResult {
  probedAt: string;
  total: number;
  healthy: number;
  unhealthy: number;
  authRequiredCount: number;
  driftedCount: number;
  results: McpProbeResult[];
}

/** `GET /api/mcp-servers/:id/drift` 工具漂移报告响应（对齐 `McpDriftReportDto`）。 */
export interface McpDriftReport {
  serverId: string;
  serverName: string;
  status: McpClientStatus;
  enabled: boolean;
  authRequired: boolean;
  lastProbeAt: string | null;
  lastProbeLatencyMs: number | null;
  toolCount: number;
  toolsHash: string | null;
  drift: McpDriftSummary | null;
}

/** `GET /api/mcp-servers/tools/search` 查询参数（对齐 `McpToolSearchQueryDto`）。 */
export interface McpToolSearchParams {
  /** 关键词（空格分词，大小写不敏感，匹配工具名/描述/服务器名）。 */
  q?: string;
  /** 限定到单台 MCP 服务器 UUID。 */
  serverId?: string;
  /** 仅返回远端声明 readOnlyHint=true 的工具。 */
  readOnlyOnly?: boolean;
  /** 返回上限（1..100，默认 20）。 */
  limit?: number;
}

/** 渐进式工具搜索的紧凑条目（对齐 `McpCompactToolItemDto`）。 */
export interface McpCompactToolItem {
  serverId: string;
  serverName: string;
  name: string;
  description: string | null;
  readOnlyHint: boolean;
  trustedReadOnly: boolean;
}

/** `GET /api/mcp-servers/tools/search` 响应体（对齐 `McpToolSearchResultDto`）。 */
export interface McpToolSearchResult {
  items: McpCompactToolItem[];
  total: number;
  truncated: boolean;
}

/**
 * 服务器列表脱敏视图中与健康探活相关的字段子集（兼容既有 `McpClientView` 与后端 `McpClientViewDto`）。
 * W45-8 新增字段保留可选，便于直接承接父页面传入的 `McpClientView[]` 而无需修改既有类型文件。
 */
export interface McpServerHealthSnapshot {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  status: McpClientStatus;
  lastError: string | null;
  lastConnectedAt: string | null;
  toolCount: number;
  toolsHash: string | null;
  hasToken: boolean;
  trustReadOnlyAnnotations?: boolean;
  lastProbeAt?: string | null;
  lastProbeLatencyMs?: number | null;
  lastDriftSummary?: McpDriftSummary | null;
  authRequired?: boolean;
}

/** `GET /api/mcp-servers` 分页响应。 */
export interface McpServerHealthSnapshotPage {
  list: McpServerHealthSnapshot[];
  items: McpServerHealthSnapshot[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

function buildToolSearchQuery(
  params?: McpToolSearchParams,
): Record<string, string | number | boolean> | undefined {
  if (!params) return undefined;
  const query: Record<string, string | number | boolean> = {};
  const trimmedQ = params.q?.trim();
  if (trimmedQ) {
    query.q = trimmedQ;
  }
  const trimmedServerId = params.serverId?.trim();
  if (trimmedServerId) {
    query.serverId = trimmedServerId;
  }
  if (typeof params.readOnlyOnly === 'boolean') {
    query.readOnlyOnly = params.readOnlyOnly;
  }
  if (typeof params.limit === 'number' && Number.isFinite(params.limit)) {
    const clamped = Math.max(
      1,
      Math.min(MCP_TOOL_SEARCH_MAX_LIMIT, Math.trunc(params.limit)),
    );
    query.limit = clamped;
  }
  return Object.keys(query).length > 0 ? query : undefined;
}

export const mcpHealthApi = {
  /** 获取服务器健康快照列表（默认一次拉取最多 100 台）。 */
  listServers(
    params?: {
      page?: number;
      pageSize?: number;
      status?: McpClientStatus;
      name?: string;
    },
    signal?: AbortSignal,
  ): Promise<McpServerHealthSnapshotPage> {
    const query: Record<string, string | number> = {
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 100,
    };
    if (params?.status) query.status = params.status;
    if (params?.name?.trim()) query.name = params.name.trim();
    return client.get<McpServerHealthSnapshotPage>('/mcp-servers', {
      params: query,
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    });
  },

  /** 全局健康巡检：批量探活全部已启用 MCP 服务器并返回汇总报告。 */
  probeAll(): Promise<McpProbeAllResult> {
    return client.post<McpProbeAllResult>('/mcp-servers/probe-all', undefined, {
      timeout: PROBE_ALL_TIMEOUT_MS,
    });
  },

  /** 单台安全探活（返回耗时、401/403 authRequired 标记与工具漂移摘要）。 */
  probeServer(id: string): Promise<McpProbeResult> {
    return client.post<McpProbeResult>(
      `/mcp-servers/${encodeURIComponent(id)}/probe`,
    );
  },

  /** 查看单台 MCP 服务器最近一次探活的工具漂移报告。 */
  getDrift(id: string, signal?: AbortSignal): Promise<McpDriftReport> {
    return client.get<McpDriftReport>(
      `/mcp-servers/${encodeURIComponent(id)}/drift`,
      {
        ...(signal ? { signal } : {}),
        skipGlobalToast: true,
      },
    );
  },

  /** 跨服务器渐进式工具检索（紧凑单行摘要 + readOnlyHint / trustedReadOnly）。 */
  searchTools(
    params?: McpToolSearchParams,
    signal?: AbortSignal,
  ): Promise<McpToolSearchResult> {
    const query = buildToolSearchQuery(params);
    return client.get<McpToolSearchResult>('/mcp-servers/tools/search', {
      ...(query ? { params: query } : {}),
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    });
  },
};
