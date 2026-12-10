import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type, Transform } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from "class-validator";

/**
 * R309 · `GET /agent/grants` —— 全局会话级免审授权只读清单 + 策略态汇总。
 *
 * 投影是**白名单式**：`preview` / `argsDigest` / `policyFingerprint` / `reason` /
 * 原始参数 / `detail` 一律不出域（DON'T spread entity row）。
 *
 * OpenAPI 描述全部用内联英文：本切片不新增待译中文节点（check:api-i18n 口径）。
 */

const PAGE_MIN = 1;
const PAGE_MAX = 10_000;
const PAGE_SIZE_MIN = 1;
const PAGE_SIZE_MAX = 100;
const USERNAME_MAX = 64;
const TOOL_NAME_MAX = 128;

/** Query 参数（非法值 400，不静默吞；全局 ValidationPipe whitelist + transform）。 */
export class AgentGrantInventoryQueryDto {
  @ApiPropertyOptional({
    default: 1,
    minimum: PAGE_MIN,
    maximum: PAGE_MAX,
    description: "Page number, 1-based.",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PAGE_MIN)
  @Max(PAGE_MAX)
  page?: number = 1;

  @ApiPropertyOptional({
    default: 20,
    minimum: PAGE_SIZE_MIN,
    maximum: PAGE_SIZE_MAX,
    description: "Page size (items per page).",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PAGE_SIZE_MIN)
  @Max(PAGE_SIZE_MAX)
  pageSize?: number = 20;

  @ApiPropertyOptional({
    maxLength: USERNAME_MAX,
    description:
      "Filter by session owner. Matches agent_sessions.createdBy = 'user:' + username; a leading 'user:' prefix on the input is stripped before re-prefixing.",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Length(1, USERNAME_MAX)
  username?: string;

  @ApiPropertyOptional({
    maxLength: TOOL_NAME_MAX,
    description: "Exact match on the approved tool name.",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Length(1, TOOL_NAME_MAX)
  toolName?: string;

  @ApiPropertyOptional({
    enum: ["current", "stale", "unknown"],
    description:
      "Filter items by derived policy state. Only items and the unpaged total follow this filter; the summary block always counts the full active set (owner/toolName only).",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsIn(["current", "stale", "unknown"])
  policyState?: "current" | "stale" | "unknown";
}

/**
 * R314 · `GET /agent/grants/export` Query 参数。
 *
 * 只接受与列表相同的三个过滤条件（username / toolName / policyState），**刻意不含**
 * page / pageSize：导出是当前筛选下的全量，全局 ValidationPipe 是
 * whitelist + forbidNonWhitelisted，传 `page` 会直接 400（不兜底吃掉）。
 * 校验口径（trim / 长度 / `@IsIn`）与 `AgentGrantInventoryQueryDto` 逐条一致。
 */
export class AgentGrantInventoryExportQueryDto {
  @ApiPropertyOptional({
    maxLength: USERNAME_MAX,
    description:
      "Filter by session owner. Matches agent_sessions.createdBy = 'user:' + username; a leading 'user:' prefix on the input is stripped before re-prefixing.",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Length(1, USERNAME_MAX)
  username?: string;

  @ApiPropertyOptional({
    maxLength: TOOL_NAME_MAX,
    description: "Exact match on the approved tool name.",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Length(1, TOOL_NAME_MAX)
  toolName?: string;

  @ApiPropertyOptional({
    enum: ["current", "stale", "unknown"],
    description:
      "Filter exported items by derived policy state. The same whitelist of active session grants is exported; no pagination applies.",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsIn(["current", "stale", "unknown"])
  policyState?: "current" | "stale" | "unknown";
}

/** One active session grant, whitelist-projected. */
export class AgentGrantInventoryItemDto {
  @ApiProperty({
    description: "Session id (inner-joined; orphan grants are excluded).",
  })
  sessionId: string;

  @ApiProperty({
    nullable: true,
    description: "Session title, nullable when unset.",
  })
  sessionTitle: string | null;

  @ApiProperty({
    nullable: true,
    description: "Session owner as stored, e.g. 'user:alice' (not truncated).",
  })
  sessionCreatedBy: string | null;

  @ApiProperty({
    description: "Deterministic approval key (aprs-... derived session grant).",
  })
  approvalKey: string;

  @ApiProperty({ description: "Approved tool name." })
  toolName: string;

  @ApiProperty({
    nullable: true,
    description: "Who decided the grant (JWT sub / username).",
  })
  decidedBy: string | null;

  @ApiProperty({
    nullable: true,
    description: "Decision timestamp (ISO-8601), nullable for legacy rows.",
  })
  decidedAt: Date | null;

  @ApiProperty({
    nullable: true,
    description: "Grant expiry timestamp (ISO-8601).",
  })
  expiresAt: Date | null;

  @ApiProperty({ description: "Row creation timestamp (ISO-8601)." })
  createdAt: Date;

  @ApiProperty({
    enum: ["current", "stale", "unknown"],
    description:
      "Policy state derived from row fingerprint vs current policy fingerprint.",
  })
  policyState: "current" | "stale" | "unknown";

  @ApiProperty({
    nullable: true,
    description: "Usable flag; null when the policy snapshot is unavailable.",
  })
  usable: boolean | null;
}

/** Policy-state totals over the same filter conditions, independent of pagination. */
export class AgentGrantInventorySummaryDto {
  @ApiProperty({
    description: "Total active session grants matching the filters.",
  })
  total: number;

  @ApiProperty({
    description: "Grants whose fingerprint matches the current policy.",
  })
  current: number;

  @ApiProperty({
    description:
      "Grants whose fingerprint differs from (or predates) the current policy.",
  })
  stale: number;

  @ApiProperty({
    description:
      "Grants that cannot be classified (snapshot unavailable); otherwise 0.",
  })
  unknown: number;

  @ApiProperty({ description: "Active grants expiring within the next 24h." })
  expiringSoon: number;
}

/** `GET /agent/grants` response envelope payload. */
export class AgentGrantInventoryResponseDto {
  @ApiProperty({ type: [AgentGrantInventoryItemDto] })
  items: AgentGrantInventoryItemDto[];

  @ApiProperty({
    description:
      "Filtered total (unpaged); follows the policyState filter, so it can differ from summary.total.",
  })
  total: number;

  @ApiProperty({ description: "Echoed page number." })
  page: number;

  @ApiProperty({ description: "Echoed page size." })
  pageSize: number;

  @ApiProperty({ type: AgentGrantInventorySummaryDto })
  summary: AgentGrantInventorySummaryDto;
}
