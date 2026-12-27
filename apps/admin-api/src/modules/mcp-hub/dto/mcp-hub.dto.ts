import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  MCP_HUB_DEFAULT_PROGRESSIVE_THRESHOLD,
  MCP_HUB_DEFAULT_RPM_LIMIT,
  MCP_HUB_MAX_ALLOWED_SERVERS,
  MCP_HUB_MAX_DESCRIPTION_LENGTH,
  MCP_HUB_MAX_GLOBS,
  MCP_HUB_MAX_GLOB_LENGTH,
  MCP_HUB_MAX_NAME_LENGTH,
  MCP_HUB_MAX_PROGRESSIVE_THRESHOLD,
  MCP_HUB_MAX_RPM_LIMIT,
  MCP_HUB_MAX_SLUG_LENGTH,
  MCP_HUB_MIN_PROGRESSIVE_THRESHOLD,
  MCP_HUB_MIN_RPM_LIMIT,
  MCP_HUB_SLUG_RE,
} from "../entities/mcp-hub-profile.entity";
import type { HubReadOnlySource } from "../mcp-hub.util";

function parseOptionalQueryBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value;
}

function normalizeSlugTransform({ value }: { value: unknown }): unknown {
  if (typeof value !== "string") return value;
  return value.trim().toLowerCase();
}

function trimStringTransform({ value }: { value: unknown }): unknown {
  if (typeof value !== "string") return value;
  return value.trim();
}

// ─── Query DTOs ───────────────────────────────────────────────────────────────

export class ListMcpHubProfilesQueryDto {
  @ApiPropertyOptional({
    description: "按启用状态过滤（true / false）",
  })
  @IsOptional()
  @Transform(parseOptionalQueryBoolean)
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按关联项目 UUID 精确过滤",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;
}

export class McpHubToolsPreviewQueryDto {
  @ApiPropertyOptional({
    maxLength: 200,
    description:
      "可选 BM25 试搜关键词（提供时同步返回 searchPreview 排序结果）",
  })
  @IsOptional()
  @Transform(trimStringTransform)
  @IsString()
  @MaxLength(200)
  q?: string;
}

// ─── Mutation DTOs ────────────────────────────────────────────────────────────

export class CreateMcpHubProfileDto {
  @ApiProperty({
    maxLength: MCP_HUB_MAX_SLUG_LENGTH,
    example: "readonly-ops",
    description:
      "Profile 全局唯一短标识（URL 安全，小写字母/数字/连字符，1..80 字符）",
  })
  @Transform(normalizeSlugTransform)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MCP_HUB_MAX_SLUG_LENGTH)
  @Matches(MCP_HUB_SLUG_RE, {
    message:
      "slug must be lowercase alphanumeric with optional inner hyphens (1..80 chars).",
  })
  slug: string;

  @ApiProperty({
    maxLength: MCP_HUB_MAX_NAME_LENGTH,
    example: "只读运维工具网关",
    description: "Profile 显示名称（1..160 字符）",
  })
  @Transform(trimStringTransform)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MCP_HUB_MAX_NAME_LENGTH)
  name: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MCP_HUB_MAX_DESCRIPTION_LENGTH,
    description: "可选用途说明（最长 2000 字符）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(MCP_HUB_MAX_DESCRIPTION_LENGTH)
  description?: string | null;

  @ApiPropertyOptional({
    default: true,
    description: "是否启用该虚拟 Hub Profile（默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    type: [String],
    default: [],
    description:
      "允许聚合的入站 mcp_client_servers UUID 列表（默认空数组，fail-closed）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MCP_HUB_MAX_ALLOWED_SERVERS)
  @IsUuidShape({ each: true })
  allowedServerIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    default: ["*"],
    example: ["*"],
    description:
      '允许暴露的工具 glob 白名单（支持 * 和 ?，默认 ["*"]；空数组表示 fail-closed）',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MCP_HUB_MAX_GLOBS)
  @IsString({ each: true })
  @MaxLength(MCP_HUB_MAX_GLOB_LENGTH, { each: true })
  toolAllowGlobs?: string[];

  @ApiPropertyOptional({
    type: [String],
    default: [],
    example: ["*__delete_*", "*__drop_*"],
    description: "拒绝暴露的工具 glob 黑名单（deny-first，优先级恒高于 allow）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MCP_HUB_MAX_GLOBS)
  @IsString({ each: true })
  @MaxLength(MCP_HUB_MAX_GLOB_LENGTH, { each: true })
  toolDenyGlobs?: string[];

  @ApiPropertyOptional({
    default: true,
    description:
      "是否强制仅保留只读工具（readOnlyHint === true 或只读动词工具，默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  readOnlyOnly?: boolean;

  @ApiPropertyOptional({
    default: MCP_HUB_DEFAULT_PROGRESSIVE_THRESHOLD,
    minimum: MCP_HUB_MIN_PROGRESSIVE_THRESHOLD,
    maximum: MCP_HUB_MAX_PROGRESSIVE_THRESHOLD,
    description:
      "渐进式发现阈值：可见工具数严格超过该值时切换为 search_hub_tools + call_hub_tool（默认 40）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MCP_HUB_MIN_PROGRESSIVE_THRESHOLD)
  @Max(MCP_HUB_MAX_PROGRESSIVE_THRESHOLD)
  progressiveDiscoveryThreshold?: number;

  @ApiPropertyOptional({
    default: MCP_HUB_DEFAULT_RPM_LIMIT,
    minimum: MCP_HUB_MIN_RPM_LIMIT,
    maximum: MCP_HUB_MAX_RPM_LIMIT,
    description: "单 Profile 每分钟滑动窗口最大 RPC 请求数（默认 60）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MCP_HUB_MIN_RPM_LIMIT)
  @Max(MCP_HUB_MAX_RPM_LIMIT)
  rpmLimit?: number;

  @ApiPropertyOptional({
    nullable: true,
    format: "uuid",
    description: "可选关联项目 UUID（联动项目级 Kill-Switch）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUuidShape()
  projectId?: string | null;
}

export class UpdateMcpHubProfileDto {
  @ApiPropertyOptional({
    maxLength: MCP_HUB_MAX_SLUG_LENGTH,
    description: "更新后的唯一短标识（1..80 字符，小写字母/数字/连字符）",
  })
  @IsOptional()
  @Transform(normalizeSlugTransform)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MCP_HUB_MAX_SLUG_LENGTH)
  @Matches(MCP_HUB_SLUG_RE, {
    message:
      "slug must be lowercase alphanumeric with optional inner hyphens (1..80 chars).",
  })
  slug?: string;

  @ApiPropertyOptional({
    maxLength: MCP_HUB_MAX_NAME_LENGTH,
    description: "更新后的显示名称（1..160 字符）",
  })
  @IsOptional()
  @Transform(trimStringTransform)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MCP_HUB_MAX_NAME_LENGTH)
  name?: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MCP_HUB_MAX_DESCRIPTION_LENGTH,
    description: "更新后的说明（传 null 清空）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(MCP_HUB_MAX_DESCRIPTION_LENGTH)
  description?: string | null;

  @ApiPropertyOptional({
    description: "启停开关",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    type: [String],
    description: "允许聚合的入站 mcp_client_servers UUID 列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MCP_HUB_MAX_ALLOWED_SERVERS)
  @IsUuidShape({ each: true })
  allowedServerIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "允许暴露的工具 glob 白名单",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MCP_HUB_MAX_GLOBS)
  @IsString({ each: true })
  @MaxLength(MCP_HUB_MAX_GLOB_LENGTH, { each: true })
  toolAllowGlobs?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "拒绝暴露的工具 glob 黑名单（deny-first）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MCP_HUB_MAX_GLOBS)
  @IsString({ each: true })
  @MaxLength(MCP_HUB_MAX_GLOB_LENGTH, { each: true })
  toolDenyGlobs?: string[];

  @ApiPropertyOptional({
    description: "是否仅允许只读工具",
  })
  @IsOptional()
  @IsBoolean()
  readOnlyOnly?: boolean;

  @ApiPropertyOptional({
    minimum: MCP_HUB_MIN_PROGRESSIVE_THRESHOLD,
    maximum: MCP_HUB_MAX_PROGRESSIVE_THRESHOLD,
    description: "渐进式发现阈值（1..5000）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MCP_HUB_MIN_PROGRESSIVE_THRESHOLD)
  @Max(MCP_HUB_MAX_PROGRESSIVE_THRESHOLD)
  progressiveDiscoveryThreshold?: number;

  @ApiPropertyOptional({
    minimum: MCP_HUB_MIN_RPM_LIMIT,
    maximum: MCP_HUB_MAX_RPM_LIMIT,
    description: "每分钟请求上限（1..60000）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MCP_HUB_MIN_RPM_LIMIT)
  @Max(MCP_HUB_MAX_RPM_LIMIT)
  rpmLimit?: number;

  @ApiPropertyOptional({
    nullable: true,
    format: "uuid",
    description: "关联项目 UUID（传 null 解除绑定）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUuidShape()
  projectId?: string | null;
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class McpHubProfileViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ type: [String] })
  allowedServerIds: string[];

  @ApiProperty({ type: [String] })
  toolAllowGlobs: string[];

  @ApiProperty({ type: [String] })
  toolDenyGlobs: string[];

  @ApiProperty()
  readOnlyOnly: boolean;

  @ApiProperty()
  progressiveDiscoveryThreshold: number;

  @ApiProperty()
  rpmLimit: number;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiPropertyOptional({ nullable: true })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;

  @ApiProperty({
    description: "经过服务器白名单、glob 与只读过滤后的可见工具数",
  })
  projectedToolCount: number;

  @ApiProperty({
    description: "实际经 tools/list 暴露的工具数（渐进模式下固定为 2）",
  })
  exposedToolCount: number;

  @ApiProperty({ description: "命中允许列表且处于启用态的入站 MCP 服务器数" })
  matchedServerCount: number;

  @ApiProperty({
    description: "是否已自动切换为渐进发现元工具模式（visible > threshold）",
  })
  progressiveMode: boolean;

  @ApiProperty({
    description: "该 Profile 对应的 Streamable-HTTP JSON-RPC 2.0 端点 URL",
  })
  endpointUrl: string;
}

export class McpHubProfileListResponseDto {
  @ApiProperty({ type: [McpHubProfileViewDto] })
  items: McpHubProfileViewDto[];

  @ApiProperty()
  total: number;
}

export class DeleteMcpHubProfileResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  slug: string;
}

export class ProjectedHubToolDto {
  @ApiProperty({ example: "github__list_issues" })
  namespacedName: string;

  @ApiProperty({ example: "list_issues" })
  toolName: string;

  @ApiProperty({ format: "uuid" })
  serverId: string;

  @ApiProperty()
  serverName: string;

  @ApiProperty()
  serverSlug: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty({ type: Object })
  inputSchema: Record<string, unknown>;

  @ApiProperty()
  readOnly: boolean;

  @ApiPropertyOptional({ nullable: true })
  readOnlyHint: boolean | null;

  @ApiProperty({ enum: ["hint", "verb", "none"] })
  readOnlySource: HubReadOnlySource;
}

export class McpWireToolAnnotationsDto {
  @ApiPropertyOptional()
  readOnlyHint?: boolean;
}

export class McpWireToolDefinitionDto {
  @ApiProperty()
  name: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ type: Object })
  inputSchema: Record<string, unknown>;

  @ApiPropertyOptional({ type: McpWireToolAnnotationsDto })
  annotations?: McpWireToolAnnotationsDto;
}

export class McpHubSearchMatchDto {
  @ApiProperty()
  name: string;

  @ApiProperty()
  serverId: string;

  @ApiProperty()
  score: number;

  @ApiProperty({ type: [String] })
  matchedTokens: string[];

  @ApiPropertyOptional({ nullable: true })
  description: string | null;
}

export class McpHubSearchPreviewDto {
  @ApiProperty()
  query: string;

  @ApiProperty()
  totalIndexed: number;

  @ApiProperty({ type: [McpHubSearchMatchDto] })
  matches: McpHubSearchMatchDto[];

  @ApiPropertyOptional({ nullable: true })
  nearestSuggestion: string | null;
}

export class McpHubToolsPreviewResponseDto {
  @ApiProperty({ type: McpHubProfileViewDto })
  profile: McpHubProfileViewDto;

  @ApiProperty()
  progressiveMode: boolean;

  @ApiProperty()
  progressiveDiscoveryThreshold: number;

  @ApiProperty()
  totalCandidateServers: number;

  @ApiProperty()
  matchedEnabledServers: number;

  @ApiProperty()
  totalUpstreamTools: number;

  @ApiProperty()
  filteredByDenyGlob: number;

  @ApiProperty()
  filteredByAllowGlob: number;

  @ApiProperty()
  filteredByReadOnly: number;

  @ApiProperty()
  projectedToolCount: number;

  @ApiProperty()
  exposedToolCount: number;

  @ApiProperty({ type: [String] })
  metaToolNames: string[];

  @ApiProperty({ type: [ProjectedHubToolDto] })
  tools: ProjectedHubToolDto[];

  @ApiProperty({ type: [McpWireToolDefinitionDto] })
  exposedTools: McpWireToolDefinitionDto[];

  @ApiProperty()
  endpointUrl: string;

  @ApiProperty({
    description:
      "可直接复制给外部 MCP 客户端的 Streamable-HTTP JSON 片段（使用 <YOUR_ACF_TOKEN> 占位符）",
  })
  clientConfigSnippet: string;

  @ApiProperty({ type: Object })
  clientConfig: {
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

  @ApiPropertyOptional({ type: McpHubSearchPreviewDto })
  searchPreview?: McpHubSearchPreviewDto;
}

export class McpHubJsonRpcRequestDto {
  @ApiProperty({ example: "2.0" })
  @IsString()
  jsonrpc: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  id?: string | number | null;

  @ApiProperty({
    example: "tools/list",
    description:
      "JSON-RPC 2.0 方法名（initialize | ping | tools/list | tools/call）",
  })
  @IsString()
  method: string;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;
}
