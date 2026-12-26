/**
 * R40-W2：入站 MCP 服务器管理面前端窄契约（与后端 `modules/mcp-client/dto` 逐字段对齐）。
 *
 * 读面纪律：Bearer Token 明文永不出现在响应；本类型因此不含 token 值字段，
 * 只有 `hasToken` 布尔。写面 `bearerToken` 省略 / 空串 / `***` 表示不改既有 secret。
 *
 * 后端端点（基址 `/api/mcp-servers`，全部 ADMIN）：
 * - `GET    /mcp-servers`              分页列表（query: page, pageSize, status?, name?）
 * - `GET    /mcp-servers/:id`          详情（脱敏读面）
 * - `POST   /mcp-servers`              登记服务器
 * - `PATCH  /mcp-servers/:id`          更新（URL / 名称 / 开关 / Token）
 * - `DELETE /mcp-servers/:id`          删除并清理对应 secret
 * - `POST   /mcp-servers/:id/connect`  测试连接 + 刷新工具清单缓存
 * - `POST   /mcp-servers/:id/invoke`   管理员手动试调工具
 */

/** 连接状态（后端 `MCP_CLIENT_STATUSES` 封闭枚举）。 */
export type McpClientStatus =
  'disconnected' | 'connecting' | 'connected' | 'error';

/** 单条缓存工具（对齐实体 `McpCachedTool`）。 */
export interface McpCachedTool {
  /** 工具名。 */
  name: string;
  /** 工具描述，可能为空。 */
  description: string | null;
  /** 参数 JSON Schema（对象；前端只读展示其 properties）。 */
  inputSchema: Record<string, unknown>;
  /** 远端工具声明的只读提示注解（可选）。 */
  readOnlyHint?: boolean;
  /** 远端工具声明的破坏性提示注解（可选）。 */
  destructiveHint?: boolean;
  /** 远端工具声明的外部世界交互注解（可选）。 */
  openWorldHint?: boolean;
  /** 远端工具声明的幂等性注解（可选）。 */
  idempotentHint?: boolean;
  /** MCP 协议嵌套注解对象（可选）。 */
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  } | null;
}

/** MCP 服务器脱敏读面（对齐后端 `McpClientViewDto`）。 */
export interface McpClientView {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  /** 是否允许私网 / 回环目标；云元数据地址恒拒。 */
  allowPrivateNetwork: boolean;
  status: McpClientStatus;
  /** 最近一次失败原因（脱敏截断）；成功为 null。 */
  lastError: string | null;
  /** 最近一次成功握手时间（ISO 字符串）。 */
  lastConnectedAt: string | null;
  toolCount: number;
  toolsHash: string | null;
  /** 是否已配置 Bearer Token（永不下发明文）。 */
  hasToken: boolean;
  /** 是否信任远端 readOnlyHint=true 注解（后端默认 false，可选兼容旧测试夹具）。 */
  trustReadOnlyAnnotations?: boolean;
  /** 是否检测到 401/403 需重新鉴权（可选）。 */
  authRequired?: boolean;
  /** 缓存工具清单（列表可省略，详情 / 抽屉场景填充）。 */
  toolsCache: McpCachedTool[];
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

/** 分页信封（与全仓 `paginate` 同形：`list` / `items` 双键并存）。 */
export interface McpClientPage {
  list: McpClientView[];
  items: McpClientView[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** `POST /mcp-servers` 请求体（对齐 `CreateMcpClientDto`）。 */
export interface CreateMcpClientBody {
  name: string;
  url: string;
  enabled?: boolean;
  allowPrivateNetwork?: boolean;
  /** Bearer Token（secret；只在请求体出现一次，不回显）。 */
  bearerToken?: string;
}

/** `PATCH /mcp-servers/:id` 请求体（全可选；未给字段保持原值）。 */
export interface UpdateMcpClientBody {
  name?: string;
  url?: string;
  enabled?: boolean;
  allowPrivateNetwork?: boolean;
  /** 空串 / `***` 表示不改动既有 secret。 */
  bearerToken?: string;
}

/** `POST /mcp-servers/:id/connect` 响应（对齐 `McpConnectResultDto`）。 */
export interface McpConnectResult {
  ok: boolean;
  status: McpClientStatus;
  tools: McpCachedTool[];
  toolCount: number;
  lastError: string | null;
}

/** `POST /mcp-servers/:id/invoke` 响应（对齐 `McpInvokeResultDto`）。 */
export interface McpInvokeResult {
  ok: boolean;
  /** 远端工具是否返回 isError。 */
  isError: boolean;
  /** 工具返回文本（已截断）。 */
  content: string;
  truncated: boolean;
}

/** 列表查询参数。 */
export interface McpClientListParams {
  page: number;
  pageSize: number;
  status?: McpClientStatus;
  name?: string;
}
