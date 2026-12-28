import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { Type } from "class-transformer";
import { IsCalendarDate } from "../../../common/decorators/is-calendar-date.constraint";
import { PaginationDto } from "../../../common/dto/pagination.dto";

/**
 * W11-4：`GET /audit/resource/:resource/:resourceId` 支持的受控资源类型白名单。
 *
 * 只列有明确归属判据的 8 类；其余 resource 一律 fail-closed（仅 ADMIN）。
 * 与 `AuditResourceOwnership` 的分支一一对应。
 */
export const AUDIT_SCOPED_RESOURCES = [
  "task",
  "task_execution",
  "project",
  "project_member",
  "employee",
  "employee_grant",
  "employee_grant_request",
] as const;
export type AuditScopedResource = (typeof AUDIT_SCOPED_RESOURCES)[number];

/**
 * 资源标识格式白名单（防注入 + 防误查）。
 *
 * 仓内上述 8 类资源的 audit_logs.resourceId 实际只可能是：
 *   · UUID（`tasks.id` / `task_executions.id` / `project.id` / `employee.id` /
 *     授权与申请行的 id）；
 *   · 十进制整数 id 串（部分历史员工/任务审计写整数 id）；
 *   · 带一个连字符的 UUID 组合（如 `employeeId-grantId` / `employeeId-requestId`）。
 * 故 `^[A-Za-z0-9][A-Za-z0-9-]{0,99}$` 既覆盖全部合法形态，又挡掉引号、
 * 空格、SQL 元字符、路径分隔符与超长串；所有值仍以绑定参数进 SQL。
 */
export const AUDIT_RESOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/;

/** `GET /audit/resource/:resource/:resourceId` 的查询参数（分页 + 可选过滤）。 */
export class AuditResourceQueryDto extends PaginationDto {
  @ApiPropertyOptional({
    description: "按操作动作精确过滤（枚举值，走索引快路径）",
  })
  @IsOptional()
  @IsString()
  action?: string;

  @ApiPropertyOptional({
    description: "按操作动作子串过滤（走全表扫描，仅自由输入时使用）",
  })
  @IsOptional()
  @IsString()
  actionLike?: string;

  @ApiPropertyOptional({
    enum: ["success", "failure"],
    description: "按操作结果过滤",
  })
  @IsOptional()
  @IsIn(["success", "failure"])
  result?: "success" | "failure";
}

/**
 * Query DTO for GET /audit.
 *
 * R4 P1-2: the audit page (apps/admin-web/src/pages/audit/index.tsx) sends
 * action/resource/username/startTime/endTime as query params. None of them
 * were declared on PaginationDto, so the global ValidationPipe
 * (whitelist + forbidNonWhitelisted) rejected every filtered request with
 * 400 ("property username should not exist", ...). All filter fields are
 * declared here so the whitelist accepts them and the service can apply them.
 */
export class AuditQueryDto extends PaginationDto {
  @ApiPropertyOptional({
    description: "按操作动作精确过滤（枚举值，走索引快路径）",
  })
  @IsOptional()
  @IsString()
  action?: string;

  /**
   * R6（api-runtime-round2）：子串匹配的显式入口。
   *
   * `action` 改为等值后，「敲片段命中 task.*」这条既有能力必须保留一个显式通道
   * ——否则审计页的自由输入会静默返回 0 行。两者同时给时 `actionLike` 优先
   * （service 侧已实现），调用方只需按意图选一个。
   */
  @ApiPropertyOptional({
    description: "按操作动作子串过滤（走全表扫描，仅自由输入时使用）",
  })
  @IsOptional()
  @IsString()
  actionLike?: string;

  @ApiPropertyOptional({ description: "按资源类型精确过滤" })
  @IsOptional()
  @IsString()
  resource?: string;

  /**
   * AUTH-05: exact-match filter on the resource identifier column. Together
   * with `resource` this forms the (resource, resourceId) pair filter — the
   * scoped-down replacement for the planned per-Project dimension filter
   * (the Project entity does not exist yet; AUTH-01 is unclaimed). Exact
   * match (no ILIKE) because resourceId values are opaque UUIDs/ids where a
   * partial match would be surprising; the service caps the bound value so a
   * hostile query string cannot carry arbitrary-length needles.
   */
  @ApiPropertyOptional({
    description: "按资源标识精确过滤（与 resource 组合使用）",
  })
  @IsOptional()
  @IsString()
  resourceId?: string;

  @ApiPropertyOptional({
    enum: ["success", "failure"],
    description: "按操作结果过滤",
  })
  @IsOptional()
  @IsIn(["success", "failure"])
  result?: "success" | "failure";

  @ApiPropertyOptional({
    type: Number,
    description: "按操作人用户 id 过滤",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  userId?: number;

  @ApiPropertyOptional({ description: "按操作人用户名过滤" })
  @IsOptional()
  @IsString()
  username?: string;

  /** ISO 8601 timestamp; admin-web sends dayjs .toISOString() values. */
  @ApiPropertyOptional({
    description: "仅返回在该时刻及之后创建的日志（ISO 8601）",
  })
  @IsOptional()
  @IsCalendarDate()
  startTime?: string;

  /** ISO 8601 timestamp; admin-web sends dayjs .toISOString() values. */
  @ApiPropertyOptional({
    description: "仅返回在该时刻及之前创建的日志（ISO 8601）",
  })
  @IsOptional()
  @IsCalendarDate()
  endTime?: string;

  /**
   * §2.1（推广到 `GET /audit`）：**可选**的不透明游标。
   *
   * 只做加性过渡——不传它时行为与引入本字段之前**逐字节不变**（走 OFFSET 分支，
   * 响应里连 `nextCursor` 这个键都不出现）。传了它才切到 keyset 分支。
   *
   * 与 `TaskExecutionsQueryDto#cursor` 同一套 400 语义，但**解码器不同**：
   * `audit_logs.id` 是 `integer`（实测 `information_schema`：`integer`，
   * `nextval('audit_logs_id_seq')`），不是 uuid，故走
   * `decodeNumericKeysetCursor`。时间段的校验与 task 域**共用同一份实现**
   * （`splitCursorPayload`），两个端点对同一串时间分量给出完全相同的结论。
   *
   * 这里**刻意不做格式校验**（不挂 `@Matches`）：游标的合法性判定全部集中在纯
   * 函数里，由它抛 `VALIDATION_FAILED`（400，带可翻译 detail）。理由与 task 域
   * 两处逐字相同——管道抛的是字段名数组，前端只能渲染成"参数校验失败：cursor
   * must be …"，既没有"游标坏了、请从第一页重来"这句可操作指引，也让"游标非法"
   * 在监控里与"任意别的参数写错"混在一起无法区分。
   *
   * 八个过滤器（action/resource/resourceId/username/startTime/endTime/userId/
   * result）全部与游标条件是 AND 关系，可以任意组合——本端点没有 sortBy 那类
   * 会与游标冲突的排序参数（排序恒为 `createdAt DESC, id DESC`）。
   */
  @ApiPropertyOptional({
    description:
      "不透明的 keyset 游标（上一页响应的 data.nextCursor）。省略时走原有的 OFFSET 分页，响应与之前完全一致；传入时走 keyset 分支并在响应中追加 nextCursor。首次进入 keyset 模式传空值（?cursor=）。可与全部过滤器（action/resource/resourceId/username/startTime/endTime/userId/result）组合——它们与游标条件取交集。非法游标返回 400（VALIDATION_FAILED），不会静默退回第一页。",
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}

/**
 * W11-4：`GET /audit/resource/:resource/:resourceId` 的路径参数白名单。
 *
 * 与 `AuditResourceQueryDto` 并列放在本文件（而非另建 dto 文件）：
 * 二者是同一个受控读面的入口契约，且 `AUDIT_SCOPED_RESOURCES` /
 * `AUDIT_RESOURCE_ID_PATTERN` 由控制器与归属校验共用。
 *
 * `resource` 允许**全部**受控资源以外的字符串通过（仅限制长度与字符集），
 * 由归属判定层 fail-closed 成「仅 ADMIN」——若在此用 @IsIn 拦截，未知
 * resource 会返回 400 而非「仅 ADMIN 可读」，与契约不符。
 */
export class AuditResourceParamsDto {
  @ApiProperty({ description: "资源类型（见归属规则；未知类型仅 ADMIN）" })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Matches(/^[a-z][a-z0-9_]*$/)
  resource: string;

  @ApiProperty({
    description: "资源标识（UUID / 十进制整数 id / 单连字符组合）",
  })
  @IsString()
  @Matches(AUDIT_RESOURCE_ID_PATTERN)
  resourceId: string;
}

/** W41-E（r77 E-1）：`GET /audit/verify-chain` 查询参数。 */
export class AuditVerifyChainQueryDto {
  @ApiPropertyOptional({
    description: "最多校验的链式审计日志条数（默认 10000，范围 1..50000）",
    minimum: 1,
    maximum: 50000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50000)
  limit?: number;
}
