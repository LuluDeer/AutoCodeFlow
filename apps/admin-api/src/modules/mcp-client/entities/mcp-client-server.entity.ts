import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from "typeorm";

/**
 * R40-W2：入站 MCP 客户端登记的外部 MCP 服务器。
 *
 * 主仓既有出站面是 `packages/mcp-server`（把 ACF 工具暴露给外部 MCP 客户端）；
 * 本实体是反方向：把**外部团队**的 MCP 服务器登记进来，中台 Agent 经两个静态
 * 桥接工具（`list_mcp_tools` / `call_mcp_tool`）调用其工具。
 *
 * ## 安全不变量
 *
 * - 凭据（bearerToken）不落本表：存 `system_configs`（键 `mcp.client.<id>.token`，
 *   `isSecret: true`），本表只留 `toolsCache` / `toolsHash` 等元数据。
 * - `toolsCache` 是 `tools/list` 的缓存（name / description / inputSchema），
 *   服务端在 connect 时刷新；Agent 侧 `call_mcp_tool` 先核对缓存里存在该工具。
 * - URL 出站走既有 SSRF 闸（`common/utils/safe-http.util.ts` 的分类表）；
 *   `allowPrivateNetwork` 只解锁私网/回环，云元数据段在任何开关状态下恒拒。
 */

/** 服务器连接状态（封闭枚举，varchar + CHECK，不用 PG enum——同 employee 系列）。 */
export const MCP_CLIENT_STATUSES = [
  "disconnected",
  "connecting",
  "connected",
  "error",
] as const;

/** 连接状态类型。 */
export type McpClientStatus = (typeof MCP_CLIENT_STATUSES)[number];

/** `toolsCache` 里单条工具的缓存形状（与 MCP `tools/list` result 对齐）。 */
export interface McpCachedTool {
  /** 工具名（MCP server 内唯一）。 */
  name: string;
  /** 工具描述（可空）。 */
  description: string | null;
  /** JSON Schema 形态的参数表（LLM function-calling 用）。 */
  inputSchema: Record<string, unknown>;
  /**
   * 远端工具声明的只读提示注解（对应 MCP 协议 `annotations.readOnlyHint`）。
   * 仅在远端显式声明布尔值时落库；未声明时省略（按非只读处理）。
   */
  readOnlyHint?: boolean;
}

/** 单条工具的 inputSchema 变更摘要。 */
export interface McpToolSchemaChange {
  name: string;
  previousHash: string;
  currentHash: string;
}

/** 最近一次探活计算得到的工具清单漂移摘要（`lastDriftSummary` jsonb 形状）。 */
export interface McpDriftSummary {
  detectedAt: string;
  hasDrift: boolean;
  added: string[];
  removed: string[];
  schemaChanged: McpToolSchemaChange[];
  previousCount: number;
  currentCount: number;
  previousHash: string | null;
  currentHash: string | null;
}

/** 非密 OAuth 2.1 发现元数据（`oauthConfigJson` jsonb 形状，禁止存放任何 secret）。 */
export interface McpOAuthConfig {
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  revocationEndpoint?: string;
  redirectUri?: string;
  scopes?: string[];
  clientId?: string;
}

/**
 * 一条缓存工具的上限保护：`toolsCache` 里的描述/schema 在落库前按此截断，
 * 防止单个大 schema 把整表 jsonb 撑爆。截断在 service 层执行，实体只做形状声明。
 */
export const MCP_CACHED_TOOL_LIMIT = 200;

@Entity("mcp_client_servers")
@Index("idx_mcp_client_servers_status", ["status"])
// 部分索引（迁移 275 的 `WHERE "credentialId" IS NOT NULL`）：只收录已绑定凭据的行。
@Index("idx_mcp_client_servers_credential_id", ["credentialId"])
export class McpClientServer {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 人类可读名（全局限唯一，DDL 约束 `uq_mcp_client_servers_name`）。 */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /** 流式 MCP 传输端点 URL（varchar 500；只接受 http/https，出站过 SSRF 闸）。 */
  @Column({ type: "varchar", length: 500 })
  url: string;

  /** 是否启用；禁用服务器不参与 Agent 调用与自动刷新。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /**
   * 是否允许目标落在私网/回环地址。仅 ADMIN 可开启；即使为 true，云元数据
   * 地址段（169.254.0.0/16 及契约恒拒表）仍恒拒。
   */
  @Column({ type: "boolean", default: false })
  allowPrivateNetwork: boolean;

  @Column({ type: "varchar", length: 16, default: "disconnected" })
  status: McpClientStatus;

  /** 最近一次失败原因（脱敏截断 500 字；成功后清空）。 */
  @Column({ type: "text", nullable: true })
  lastError: string | null;

  /** 最近一次成功握手时间。 */
  @Column({ type: "timestamptz", nullable: true })
  lastConnectedAt: Date | null;

  /** 缓存里的工具数（冗余字段，便于列表不读 jsonb 即可展示）。 */
  @Column({ type: "integer", default: 0 })
  toolCount: number;

  /** 工具集合指纹（工具名 + 描述 + schema 的 hash；用于判断缓存是否过期）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  toolsHash: string | null;

  /** `tools/list` 结果缓存（jsonb，默认空数组）。 */
  @Column({ type: "jsonb", default: () => "'[]'" })
  toolsCache: McpCachedTool[];

  /**
   * 绑定的用户凭据（`user_credentials.id`，可空；只留引用，存在性/授权在服务层校验）。
   * 绑定后出站 `Authorization: Bearer` 由 `resolveForSubject` 受控代取，不再用静态
   * bearerToken（二者互斥，DTO 层拒绝同时配置；迁移 275）。
   */
  @Column({ type: "uuid", nullable: true })
  credentialId: string | null;

  /**
   * 是否信任远端 MCP 服务器声明的 `readOnlyHint: true` 注解（默认关闭，fail-closed）。
   * 显式开启后，标明只读的工具可在运行时豁免多余人工审批（迁移 396）。
   */
  @Column({ type: "boolean", default: false })
  trustReadOnlyAnnotations: boolean;

  /** 最近一次后台或手动探活时间（迁移 396）。 */
  @Column({ type: "timestamptz", nullable: true })
  lastProbeAt: Date | null;

  /** 最近一次探活耗时（毫秒；迁移 396）。 */
  @Column({ type: "integer", nullable: true })
  lastProbeLatencyMs: number | null;

  /** 最近一次探活检测到的工具清单漂移摘要（新增/移除/schema 变更；迁移 396）。 */
  @Column({ type: "jsonb", nullable: true })
  lastDriftSummary: McpDriftSummary | null;

  /** 探活或连接检测到 401/403 鉴权失效时置 true；成功后重置为 false（迁移 396）。 */
  @Column({ type: "boolean", default: false })
  authRequired: boolean;

  /** 非密 OAuth 2.1 发现元数据（authorizationEndpoint / tokenEndpoint / scopes / clientId；迁移 396）。 */
  @Column({ type: "jsonb", nullable: true })
  oauthConfigJson: McpOAuthConfig | null;

  /** 创建者（users.id，可空；只留痕，无外键）。 */
  @Column({ type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
