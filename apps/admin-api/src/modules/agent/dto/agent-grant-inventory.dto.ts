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
    description: "页码，从 1 开始。",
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
    description: "每页条数（每页条目数）。",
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
      "按会话属主过滤。匹配 agent_sessions.createdBy = 'user:' + username；输入若带 'user:' 前缀会先剥离再重新拼接。",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Length(1, USERNAME_MAX)
  username?: string;

  @ApiPropertyOptional({
    maxLength: TOOL_NAME_MAX,
    description: "按已批准的工具名精确匹配。",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Length(1, TOOL_NAME_MAX)
  toolName?: string;

  @ApiPropertyOptional({
    enum: ["current", "stale", "unknown"],
    description:
      "按推导出的策略状态过滤条目。仅条目与未分页总数遵循此过滤；汇总块始终统计完整活跃集合（仅按属主/工具名）。",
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
      "按会话属主过滤。匹配 agent_sessions.createdBy = 'user:' + username；输入若带 'user:' 前缀会先剥离再重新拼接。",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Length(1, USERNAME_MAX)
  username?: string;

  @ApiPropertyOptional({
    maxLength: TOOL_NAME_MAX,
    description: "按已批准的工具名精确匹配。",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Length(1, TOOL_NAME_MAX)
  toolName?: string;

  @ApiPropertyOptional({
    enum: ["current", "stale", "unknown"],
    description:
      "按推导出的策略状态过滤导出条目。导出的仍是同一份活跃会话级授权白名单；不应用分页。",
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsIn(["current", "stale", "unknown"])
  policyState?: "current" | "stale" | "unknown";
}

/** One active session grant, whitelist-projected. */
export class AgentGrantInventoryItemDto {
  @ApiProperty({
    description: "会话 ID（内连接；孤立授权被排除）。",
  })
  sessionId: string;

  @ApiProperty({
    nullable: true,
    description: "会话标题，未设置时为 null。",
  })
  sessionTitle: string | null;

  @ApiProperty({
    nullable: true,
    description: "按存储原样返回的会话属主，例如 'user:alice'（不截断）。",
  })
  sessionCreatedBy: string | null;

  @ApiProperty({
    description: "确定性的审批键（aprs-... 派生的会话级授权）。",
  })
  approvalKey: string;

  @ApiProperty({ description: "已批准的工具名。" })
  toolName: string;

  @ApiProperty({
    nullable: true,
    description: "审批该授权的操作者（JWT sub / 用户名）。",
  })
  decidedBy: string | null;

  @ApiProperty({
    nullable: true,
    description: "审批时间戳（ISO-8601），存量行可为 null。",
  })
  decidedAt: Date | null;

  @ApiProperty({
    nullable: true,
    description: "授权过期时间戳（ISO-8601）。",
  })
  expiresAt: Date | null;

  @ApiProperty({ description: "行创建时间戳（ISO-8601）。" })
  createdAt: Date;

  @ApiProperty({
    enum: ["current", "stale", "unknown"],
    description: "由行指纹与当前策略指纹对比推导出的策略状态。",
  })
  policyState: "current" | "stale" | "unknown";

  @ApiProperty({
    nullable: true,
    description: "可用标记；策略快照不可用时为 null。",
  })
  usable: boolean | null;
}

/** Policy-state totals over the same filter conditions, independent of pagination. */
export class AgentGrantInventorySummaryDto {
  @ApiProperty({
    description: "匹配过滤条件的活跃会话级授权总数。",
  })
  total: number;

  @ApiProperty({
    description: "指纹与当前策略一致的授权数。",
  })
  current: number;

  @ApiProperty({
    description: "指纹与当前策略不一致（或早于当前策略）的授权数。",
  })
  stale: number;

  @ApiProperty({
    description: "无法归类的授权数（快照不可用）；否则为 0。",
  })
  unknown: number;

  @ApiProperty({ description: "未来 24 小时内到期的活跃授权数。" })
  expiringSoon: number;
}

/** `GET /agent/grants` response envelope payload. */
export class AgentGrantInventoryResponseDto {
  @ApiProperty({ type: [AgentGrantInventoryItemDto] })
  items: AgentGrantInventoryItemDto[];

  @ApiProperty({
    description:
      "过滤后的总数（未分页）；遵循 policyState 过滤，因此可能不同于 summary.total。",
  })
  total: number;

  @ApiProperty({ description: "回显的页码。" })
  page: number;

  @ApiProperty({ description: "回显的每页条数。" })
  pageSize: number;

  @ApiProperty({ type: AgentGrantInventorySummaryDto })
  summary: AgentGrantInventorySummaryDto;
}
