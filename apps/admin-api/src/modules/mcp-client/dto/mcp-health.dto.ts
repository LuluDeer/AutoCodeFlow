import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import {
  MCP_CLIENT_STATUSES,
  type McpClientStatus,
  type McpDriftSummary,
  type McpOAuthConfig,
  type McpToolSchemaChange,
} from "../entities/mcp-client-server.entity";
import {
  MCP_TOOL_SEARCH_DEFAULT_LIMIT,
  MCP_TOOL_SEARCH_MAX_LIMIT,
} from "../mcp-health.util";

/**
 * W45-8（F5）：入站 MCP 健康探活、工具漂移报告、渐进式工具发现与 OAuth 2.1 元数据 DTO。
 */

/** 非密 OAuth 2.1 发现元数据（严禁包含 clientSecret / token）。 */
export class McpOAuthConfigDto implements McpOAuthConfig {
  @ApiPropertyOptional({
    description: "OAuth 2.1 授权端点 URL（仅 http/https，≤500 字符）",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  authorizationEndpoint?: string;

  @ApiPropertyOptional({
    description: "OAuth 2.1 令牌端点 URL（仅 http/https，≤500 字符）",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  tokenEndpoint?: string;

  @ApiPropertyOptional({
    description: "OAuth 2.1 令牌撤销端点 URL（可选，RFC 7009，≤500 字符）",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  revocationEndpoint?: string;

  @ApiPropertyOptional({
    description: "默认 OAuth 回调地址（可选，≤500 字符）",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  redirectUri?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "OAuth 2.1 权限范围列表（非密元数据）",
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  scopes?: string[];

  @ApiPropertyOptional({
    description: "OAuth 2.1 公开 clientId（非密元数据，≤200 字符）",
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  clientId?: string;
}

/** 单条工具的 inputSchema 变更项。 */
export class McpToolSchemaChangeDto implements McpToolSchemaChange {
  @ApiProperty({ description: "发生 schema 变更的工具名" })
  name: string;

  @ApiProperty({ description: "变更前 inputSchema 短指纹" })
  previousHash: string;

  @ApiProperty({ description: "变更后 inputSchema 短指纹" })
  currentHash: string;
}

/** 最近一次探活计算出的工具漂移摘要。 */
export class McpDriftSummaryDto implements McpDriftSummary {
  @ApiProperty({ description: "本次探活检测时间（ISO 8601）" })
  detectedAt: string;

  @ApiProperty({ description: "是否检测到工具新增、移除或 schema 变更" })
  hasDrift: boolean;

  @ApiProperty({ type: [String], description: "本次新增的工具名列表" })
  added: string[];

  @ApiProperty({ type: [String], description: "本次移除的工具名列表" })
  removed: string[];

  @ApiProperty({
    type: [McpToolSchemaChangeDto],
    description: "参数 schema 发生变化的工具列表",
  })
  schemaChanged: McpToolSchemaChangeDto[];

  @ApiProperty({ description: "探活前的缓存工具总数" })
  previousCount: number;

  @ApiProperty({ description: "探活后的远端工具总数" })
  currentCount: number;

  @ApiProperty({ nullable: true, description: "探活前的工具集合指纹" })
  previousHash: string | null;

  @ApiProperty({ nullable: true, description: "探活后的工具集合指纹" })
  currentHash: string | null;
}

/** POST /api/mcp-servers/:id/probe 单台探活结果。 */
export class McpProbeResultDto {
  @ApiProperty({ description: "MCP 服务器 UUID" })
  serverId: string;

  @ApiProperty({ description: "MCP 服务器名称" })
  serverName: string;

  @ApiProperty({ description: "本次探活是否成功" })
  ok: boolean;

  @ApiProperty({
    enum: [...MCP_CLIENT_STATUSES],
    description: "更新后的连接状态",
  })
  status: McpClientStatus;

  @ApiProperty({ description: "本次探活时间（ISO 8601）" })
  probedAt: string;

  @ApiProperty({ description: "本次探活耗时（毫秒）" })
  latencyMs: number;

  @ApiProperty({ description: "是否检测到 401/403 需重新鉴权" })
  authRequired: boolean;

  @ApiProperty({ description: "当前缓存的工具数" })
  toolCount: number;

  @ApiProperty({
    type: McpDriftSummaryDto,
    nullable: true,
    description: "工具漂移摘要（探活失败时沿用上次记录或 null）",
  })
  drift: McpDriftSummaryDto | null;

  @ApiProperty({
    nullable: true,
    description: "失败原因（脱敏截断）；成功时为 null",
  })
  lastError: string | null;
}

/** POST /api/mcp-servers/probe-all 全局巡检汇总报告。 */
export class McpProbeAllResultDto {
  @ApiProperty({ description: "本次全局巡检完成时间（ISO 8601）" })
  probedAt: string;

  @ApiProperty({ description: "已启用并参与探活的 MCP 服务器总数" })
  total: number;

  @ApiProperty({ description: "探活健康的服务器数量" })
  healthy: number;

  @ApiProperty({ description: "探活异常的服务器数量" })
  unhealthy: number;

  @ApiProperty({ description: "检测到 401/403 需重新鉴权的服务器数量" })
  authRequiredCount: number;

  @ApiProperty({ description: "本次探活检测到工具漂移的服务器数量" })
  driftedCount: number;

  @ApiProperty({
    type: [McpProbeResultDto],
    description: "每台启用服务器的探活明细",
  })
  results: McpProbeResultDto[];
}

/** GET /api/mcp-servers/:id/drift 工具漂移报告响应。 */
export class McpDriftReportDto {
  @ApiProperty({ description: "MCP 服务器 UUID" })
  serverId: string;

  @ApiProperty({ description: "MCP 服务器名称" })
  serverName: string;

  @ApiProperty({ enum: [...MCP_CLIENT_STATUSES], description: "当前连接状态" })
  status: McpClientStatus;

  @ApiProperty({ description: "是否启用" })
  enabled: boolean;

  @ApiProperty({ description: "是否存在未消除的 401/403 鉴权告警" })
  authRequired: boolean;

  @ApiProperty({ nullable: true, description: "最近一次探活时间" })
  lastProbeAt: Date | null;

  @ApiProperty({ nullable: true, description: "最近一次探活耗时（毫秒）" })
  lastProbeLatencyMs: number | null;

  @ApiProperty({ description: "当前缓存工具总数" })
  toolCount: number;

  @ApiProperty({ nullable: true, description: "当前工具集合指纹" })
  toolsHash: string | null;

  @ApiProperty({
    type: McpDriftSummaryDto,
    nullable: true,
    description: "最近一次探活的工具漂移摘要（尚未探活过则为 null）",
  })
  drift: McpDriftSummaryDto | null;
}

/** 解析 URL Query 中的布尔字符串（"true"/"1" → true，"false"/"0" → false）。 */
function parseOptionalQueryBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}

/** GET /api/mcp-servers/tools/search 查询参数。 */
export class McpToolSearchQueryDto {
  @ApiPropertyOptional({
    description: "按工具名、描述或服务器名检索关键词（空格分词，大小写不敏感）",
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({
    description: "限定到单台 MCP 服务器 UUID（可选）",
    format: "uuid",
  })
  @IsOptional()
  @IsUUID()
  serverId?: string;

  @ApiPropertyOptional({
    description: "仅返回远端声明 readOnlyHint=true 的工具（可选）",
    type: Boolean,
  })
  @IsOptional()
  @Transform(parseOptionalQueryBoolean)
  @IsBoolean()
  readOnlyOnly?: boolean;

  @ApiPropertyOptional({
    description: `最多返回条数（默认 ${MCP_TOOL_SEARCH_DEFAULT_LIMIT}，最大 ${MCP_TOOL_SEARCH_MAX_LIMIT}）`,
    default: MCP_TOOL_SEARCH_DEFAULT_LIMIT,
    minimum: 1,
    maximum: MCP_TOOL_SEARCH_MAX_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MCP_TOOL_SEARCH_MAX_LIMIT)
  limit?: number;
}

/** 渐进式工具搜索的紧凑条目（不含冗长 inputSchema，节省上下文）。 */
export class McpCompactToolItemDto {
  @ApiProperty({ description: "所属 MCP 服务器 UUID" })
  serverId: string;

  @ApiProperty({ description: "所属 MCP 服务器名称" })
  serverName: string;

  @ApiProperty({ description: "工具名" })
  name: string;

  @ApiProperty({ nullable: true, description: "单行紧凑描述摘要" })
  description: string | null;

  @ApiProperty({ description: "远端工具是否声明 readOnlyHint=true" })
  readOnlyHint: boolean;

  @ApiProperty({
    description:
      "结合服务器 trustReadOnlyAnnotations 与工具 readOnlyHint 判定的可信只读标识",
  })
  trustedReadOnly: boolean;
}

/** GET /api/mcp-servers/tools/search 响应体。 */
export class McpToolSearchResultDto {
  @ApiProperty({
    type: [McpCompactToolItemDto],
    description: "命中的紧凑工具列表（不含完整 inputSchema）",
  })
  items: McpCompactToolItemDto[];

  @ApiProperty({ description: "命中总数（截断前）" })
  total: number;

  @ApiProperty({ description: "是否因 limit 限制而截断" })
  truncated: boolean;
}

/** 渐进式按需展开的单个工具完整定义（含完整 inputSchema）。 */
export class McpToolDescriptionDto {
  @ApiProperty({ description: "所属 MCP 服务器 UUID" })
  serverId: string;

  @ApiProperty({ description: "所属 MCP 服务器名称" })
  serverName: string;

  @ApiProperty({
    enum: [...MCP_CLIENT_STATUSES],
    description: "服务器连接状态",
  })
  status: McpClientStatus;

  @ApiProperty({ description: "服务器是否信任远端只读注解" })
  trustReadOnlyAnnotations: boolean;

  @ApiProperty({ description: "工具名" })
  name: string;

  @ApiProperty({ nullable: true, description: "完整工具描述" })
  description: string | null;

  @ApiProperty({ type: Object, description: "完整 JSON Schema 参数定义" })
  inputSchema: Record<string, unknown>;

  @ApiProperty({ description: "远端是否声明 readOnlyHint=true" })
  readOnlyHint: boolean;

  @ApiProperty({ description: "是否可判定为可信只读调用" })
  trustedReadOnly: boolean;
}
