import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  MCP_CLIENT_STATUSES,
  type McpCachedTool,
  type McpClientStatus,
  type McpDriftSummary,
  type McpOAuthConfig,
} from "../entities/mcp-client-server.entity";
import { McpDriftSummaryDto, McpOAuthConfigDto } from "./mcp-health.dto";

/**
 * R40-W2：入站 MCP 服务器管理面 DTO。
 *
 * 安全口径：Bearer Token 明文**不出现在任何响应 DTO**；写面 `bearerToken`
 * 省略 / 空串 / `***` 表示不改动既有 secret。自定义静态 Header 由 service 层
 * 经 `validateStaticHeaders` 校验（禁 Authorization/Cookie/Host）。
 */

/** POST /api/mcp-servers 请求体。 */
export class CreateMcpClientDto {
  @ApiProperty({
    description: "人类可读名（全局限唯一，≤100 字符）",
    maxLength: 100,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @ApiProperty({
    description: "流式 MCP 传输端点 URL（仅支持 HTTP/HTTPS，不超过 500 字符）",
    maxLength: 500,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  url: string;

  @ApiPropertyOptional({ description: "是否启用（默认 true）", default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "是否允许私网/回环目标（仅 ADMIN 可开启；云元数据地址恒拒）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  allowPrivateNetwork?: boolean;

  @ApiPropertyOptional({
    description:
      "Bearer Token（secret；省略 = 不存凭据）。与 credentialId 互斥",
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  bearerToken?: string;

  @ApiPropertyOptional({
    description:
      "绑定的用户凭据 UUID；出站 Bearer 由凭据受控代取。与静态 bearerToken 互斥",
    format: "uuid",
  })
  @IsOptional()
  @IsUUID()
  credentialId?: string;

  @ApiPropertyOptional({
    description:
      "自定义静态请求头键值对（键限字母数字与短横线，禁传 Authorization/Cookie/Host）",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  headers?: Record<string, string>;

  @ApiPropertyOptional({
    description:
      "是否信任远端 MCP Server 声明的 readOnlyHint=true 注解（默认 false，开启后只读工具可豁免人工审批）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  trustReadOnlyAnnotations?: boolean;

  @ApiPropertyOptional({
    description:
      "非密 OAuth 2.1 发现元数据（authorizationEndpoint / tokenEndpoint / scopes / clientId；禁止传 secret）",
    type: McpOAuthConfigDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => McpOAuthConfigDto)
  oauthConfigJson?: McpOAuthConfigDto | null;
}

/** PATCH /api/mcp-servers/:id 请求体（全可选；未给字段保持原值）。 */
export class UpdateMcpClientDto {
  @ApiPropertyOptional({
    description: "人类可读名（全局限唯一，≤100 字符）",
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    description: "流式 MCP 传输端点 URL（仅支持 HTTP/HTTPS）",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  url?: string;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ description: "是否允许私网/回环目标" })
  @IsOptional()
  @IsBoolean()
  allowPrivateNetwork?: boolean;

  @ApiPropertyOptional({
    description:
      "Bearer Token；空串 / '***' 表示不改动既有 secret，省略 = 不提交该字段。与 credentialId 互斥",
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  bearerToken?: string;

  @ApiPropertyOptional({
    description:
      "绑定的用户凭据 UUID；传 null 解除绑定。与静态 bearerToken 互斥",
    format: "uuid",
    nullable: true,
  })
  @IsOptional()
  credentialId?: string | null;

  @ApiPropertyOptional({
    description: "整份替换自定义静态请求头（传 null 或省略表示保持原值）",
    type: Object,
  })
  @IsOptional()
  @IsObject()
  headers?: Record<string, string>;

  @ApiPropertyOptional({
    description: "是否信任远端 MCP Server 声明的 readOnlyHint=true 注解",
  })
  @IsOptional()
  @IsBoolean()
  trustReadOnlyAnnotations?: boolean;

  @ApiPropertyOptional({
    description:
      "非密 OAuth 2.1 发现元数据（传 null 清空，省略表示保持原值；禁止传 secret）",
    type: McpOAuthConfigDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => McpOAuthConfigDto)
  oauthConfigJson?: McpOAuthConfigDto | null;
}

/** GET /api/mcp-servers 查询参数。 */
export class McpClientListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...MCP_CLIENT_STATUSES],
    description: "按连接状态精确过滤",
  })
  @IsOptional()
  @IsString()
  status?: McpClientStatus;

  @ApiPropertyOptional({ description: "按名称模糊搜索" })
  @IsOptional()
  @IsString()
  name?: string;
}

/** 单条缓存工具的读面（对齐实体 `McpCachedTool`）。 */
export class McpToolViewDto {
  @ApiProperty({ description: "工具名" })
  name: string;

  @ApiProperty({ nullable: true, description: "工具描述" })
  description: string | null;

  @ApiProperty({ type: Object, description: "参数 JSON 结构定义" })
  inputSchema: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "远端工具声明的只读提示注解（annotations.readOnlyHint）",
  })
  readOnlyHint?: boolean;
}

/** MCP 服务器视图（脱敏读面：不含 token 明文）。 */
export class McpClientViewDto {
  @ApiProperty({ description: "uuid 主键" })
  id: string;

  @ApiProperty({ description: "名称" })
  name: string;

  @ApiProperty({ description: "流式 MCP 传输端点 URL" })
  url: string;

  @ApiProperty({ description: "是否启用" })
  enabled: boolean;

  @ApiProperty({ description: "是否允许私网/回环目标" })
  allowPrivateNetwork: boolean;

  @ApiProperty({ enum: [...MCP_CLIENT_STATUSES], description: "连接状态" })
  status: McpClientStatus;

  @ApiProperty({ nullable: true, description: "最近一次失败原因（脱敏截断）" })
  lastError: string | null;

  @ApiProperty({ nullable: true, description: "最近一次成功握手时间" })
  lastConnectedAt: Date | null;

  @ApiProperty({ description: "缓存工具数" })
  toolCount: number;

  @ApiProperty({ nullable: true, description: "工具集合指纹" })
  toolsHash: string | null;

  @ApiProperty({ description: "是否已配置 Bearer Token（永不下发明文）" })
  hasToken: boolean;

  @ApiProperty({
    nullable: true,
    description: "绑定的用户凭据 UUID（可空；响应不回传任何令牌）",
  })
  credentialId: string | null;

  @ApiProperty({
    description: "是否信任远端 readOnlyHint=true 注解（默认 false）",
  })
  trustReadOnlyAnnotations: boolean;

  @ApiProperty({ nullable: true, description: "最近一次探活时间" })
  lastProbeAt: Date | null;

  @ApiProperty({ nullable: true, description: "最近一次探活耗时（毫秒）" })
  lastProbeLatencyMs: number | null;

  @ApiProperty({
    type: McpDriftSummaryDto,
    nullable: true,
    description: "最近一次探活检测到的工具漂移摘要",
  })
  lastDriftSummary: McpDriftSummary | null;

  @ApiProperty({ description: "是否检测到 401/403 需重新鉴权" })
  authRequired: boolean;

  @ApiProperty({
    type: McpOAuthConfigDto,
    nullable: true,
    description: "非密 OAuth 2.1 发现元数据",
  })
  oauthConfigJson: McpOAuthConfig | null;

  @ApiProperty({
    type: [McpToolViewDto],
    description: "缓存的工具清单（列表可省略）",
  })
  toolsCache: McpCachedTool[];

  @ApiProperty({ nullable: true, description: "创建者（users.id）" })
  createdBy: number | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 分页信封（与全仓 `paginate` 同形：list / items 双键并存）。 */
export class McpClientPageDto {
  @ApiProperty({ type: [McpClientViewDto] })
  list: McpClientViewDto[];

  @ApiProperty({ type: [McpClientViewDto] })
  items: McpClientViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** POST /api/mcp-servers/:id/connect 响应（结构化连接结果，便于 UI 展示）。 */
export class McpConnectResultDto {
  @ApiProperty({ description: "握手 + 拉取工具是否成功" })
  ok: boolean;

  @ApiProperty({
    enum: [...MCP_CLIENT_STATUSES],
    description: "更新后的连接状态",
  })
  status: McpClientStatus;

  @ApiProperty({ type: [McpToolViewDto], description: "本次拉取到的工具清单" })
  tools: McpCachedTool[];

  @ApiProperty({ description: "工具数" })
  toolCount: number;

  @ApiProperty({
    nullable: true,
    description: "失败原因（脱敏截断）；成功为 null",
  })
  lastError: string | null;
}

/** POST /api/mcp-servers/:id/invoke 请求体（管理员手动试调）。 */
export class InvokeMcpToolDto {
  @ApiProperty({ description: "要调用的工具名" })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  toolName: string;

  @ApiProperty({ type: Object, description: "工具入参（JSON 对象）" })
  @IsOptional()
  @IsObject()
  args?: Record<string, unknown>;
}

/** POST /api/mcp-servers/:id/invoke 响应。 */
export class McpInvokeResultDto {
  @ApiProperty({ description: "HTTP 调用是否成功到达远端" })
  ok: boolean;

  @ApiProperty({ description: "远端工具是否返回 isError" })
  isError: boolean;

  @ApiProperty({ description: "工具返回文本（已截断）" })
  content: string;

  @ApiProperty({ description: "返回文本是否被截断" })
  truncated: boolean;
}

/** 分页查询参数里 page/pageSize 的内部类型（service 用）。 */
export interface McpClientListInput {
  page: number;
  pageSize: number;
  status?: McpClientStatus;
  name?: string;
}

/** 审计操作者（管理员面）。 */
export interface McpClientActor {
  userId: number;
  username?: string | null;
  ip?: string | null;
}
