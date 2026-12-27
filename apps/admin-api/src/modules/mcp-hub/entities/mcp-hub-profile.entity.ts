import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const MCP_HUB_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

export const MCP_HUB_MAX_SLUG_LENGTH = 80;
export const MCP_HUB_MAX_NAME_LENGTH = 160;
export const MCP_HUB_MAX_DESCRIPTION_LENGTH = 2000;
export const MCP_HUB_MAX_ALLOWED_SERVERS = 200;
export const MCP_HUB_MAX_GLOBS = 100;
export const MCP_HUB_MAX_GLOB_LENGTH = 200;

export const MCP_HUB_DEFAULT_PROGRESSIVE_THRESHOLD = 40;
export const MCP_HUB_MIN_PROGRESSIVE_THRESHOLD = 1;
export const MCP_HUB_MAX_PROGRESSIVE_THRESHOLD = 5000;

export const MCP_HUB_DEFAULT_RPM_LIMIT = 60;
export const MCP_HUB_MIN_RPM_LIMIT = 1;
export const MCP_HUB_MAX_RPM_LIMIT = 60_000;

/**
 * 受控虚拟 MCP Hub Profile 实体（`mcp_hub_profiles`，迁移 1790000000443）。
 *
 * 约定：
 *  - 物理列名 snake_case，TS 属性 camelCase；
 *  - `created_by` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL）；
 *  - 全部唯一约束与索引只在迁移 DDL 声明，实体不挂 `@Index` / `@Unique`。
 *  - 本表仅存治理策略元数据，绝不存放下游 MCP 凭据明文或静态鉴权头。
 */
@Entity("mcp_hub_profiles")
export class McpHubProfile {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** URL 安全的全局唯一标识（小写字母/数字/连字符，1..80 字符）。 */
  @Column({ name: "slug", type: "varchar", length: 80 })
  slug: string;

  /** Profile 显示名称（1..160 字符）。 */
  @Column({ name: "name", type: "varchar", length: 160 })
  name: string;

  /** 可选用途说明。 */
  @Column({ name: "description", type: "text", nullable: true })
  description: string | null;

  /** 是否启用；停用后 Streamable-HTTP JSON-RPC 端点将拒绝调用。 */
  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** 允许聚合的 `mcp_client_servers.id`（UUID 数组，空数组表示 fail-closed 零暴露）。 */
  @Column({
    name: "allowed_server_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  allowedServerIds: string[];

  /** 允许暴露的工具 glob 列表（迭代匹配，默认 `["*"]`；空数组表示 fail-closed）。 */
  @Column({
    name: "tool_allow_globs",
    type: "jsonb",
    default: () => "'[\"*\"]'::jsonb",
  })
  toolAllowGlobs: string[];

  /** 拒绝暴露的工具 glob 列表（deny-first，优先级恒高于 allow）。 */
  @Column({
    name: "tool_deny_globs",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  toolDenyGlobs: string[];

  /** 是否仅允许只读工具（默认 true，仅保留 `readOnlyHint === true` 或只读动词工具）。 */
  @Column({ name: "read_only_only", type: "boolean", default: true })
  readOnlyOnly: boolean;

  /** 渐进发现切换阈值：可见工具数严格大于该值时，切换为 BM25 元工具模式（默认 40）。 */
  @Column({
    name: "progressive_discovery_threshold",
    type: "integer",
    default: MCP_HUB_DEFAULT_PROGRESSIVE_THRESHOLD,
  })
  progressiveDiscoveryThreshold: number;

  /** 单 Profile 60 秒滑动窗口请求上限（默认 60）。 */
  @Column({
    name: "rpm_limit",
    type: "integer",
    default: MCP_HUB_DEFAULT_RPM_LIMIT,
  })
  rpmLimit: number;

  /** 可选绑定的项目 UUID（用于项目级 Kill-Switch 联动与分组过滤）。 */
  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** 创建者（`users.id` 整型，可空；只留痕，无硬外键）。 */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
