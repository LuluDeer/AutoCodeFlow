import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from "class-validator";

import { IsCalendarDate } from "../../../../common/decorators/is-calendar-date.constraint";
import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import { EmployeeCostEventDto } from "./work-item-budget-automation.dto";

/**
 * P3-C · 决策 D-39「先做成本可见」：`employee_cost_event` 只读报表面
 * （`GET /employee-cost-events` 与 `/employee-cost-events/summary`）。
 *
 * 口径：
 *   · 事件表是 reserve/settle 的**只追加事实日志**（迁移 242），本切片不写库、
 *     不建表、不加索引，只做读面；
 *   · 读面 `scope` 词表是 `work_item` / `run`，不是 `budget_allocation` 的四层
 *     scope。W39-6 已把**表上** CHECK 扩到 `node_run` / `assigned_employee`
 *     （迁移 1790000000371），但本读面词表**未跟随**（跟随会改 OpenAPI 的 query
 *     enum）——要查节点级事件，用 `scopeId=<nodeRunId>` 过滤即可；
 *   · `from` / `to` 复用 `employee-usage-window.util.ts` 的时间窗语义
 *     （ISO 8601 或 `YYYY-MM-DD`；缺省 `to`=现在、`from`=to-30d；跨度 ≤366 天），
 *     非法值一律 400 `VALIDATION_FAILED`（复用既有码，不新增错误码）；
 *   · `page` / `pageSize` 沿用仓库统一分页约定（默认 1 / 20，pageSize 上限 100，
 *     page 上限 10000 与 `PageQueryDto` 同口径）。
 *
 * 响应 DTO 一律 class + `@ApiProperty`：OpenAPI 才能生成完整 schema，
 * `check:response-schema` 要求新端点必须带可生成的响应类型。
 */

/** 读面 scope 闭集（迁移 242 的词表；表上 CHECK 已扩到四值，见迁移 1790000000371）。 */
export const COST_EVENT_SCOPES = ["work_item", "run"] as const;

export type CostEventScope = (typeof COST_EVENT_SCOPES)[number];

/** 列表默认页大小（与 `PageQueryDto` 一致）。 */
export const COST_EVENT_DEFAULT_PAGE_SIZE = 20;
/** 列表页大小上限（与 `PageQueryDto` 一致）。 */
export const COST_EVENT_MAX_PAGE_SIZE = 100;
/** 列表页码上限（深 OFFSET 防御，与 `PageQueryDto` 一致）。 */
export const COST_EVENT_MAX_PAGE = 10_000;

/** 成本事件 CSV 导出默认行上限（与员工使用情况导出一致）。 */
export const COST_EVENT_EXPORT_DEFAULT_LIMIT = 10_000;
/** 成本事件 CSV 导出硬上限（超过时服务层截断并追加有痕标记）。 */
export const COST_EVENT_EXPORT_MAX_LIMIT = 10_000;

/**
 * 过滤字段（列表与汇总共用一份声明）。
 *
 * 单独抽基类而不是让列表 DTO 继承 `PageQueryDto`、汇总 DTO 再复制过滤字段：
 * 两个端点必须**同一套过滤语义**，`PageQueryDto` 的 page/pageSize 不该出现在
 * 汇总端点的 OpenAPI 参数表上（`forbidNonWhitelisted` 下多余参数是 400，契约
 * 必须如实）。分页字段因此在列表 DTO 里显式声明。
 */
export class EmployeeCostEventFilterDto {
  @ApiPropertyOptional({
    enum: COST_EVENT_SCOPES,
    description: "记账层级（work_item / run）；缺省不过滤",
  })
  @IsOptional()
  @IsIn(COST_EVENT_SCOPES)
  scope?: CostEventScope;

  @ApiPropertyOptional({
    format: "uuid",
    description: "该层级对象的 id（工作项 id 或 run id）；缺省不过滤",
  })
  @IsOptional()
  @IsUuidShape()
  scopeId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "工作项 id（冗余列，仅 work_item 事件有值）；缺省不过滤",
  })
  @IsOptional()
  @IsUuidShape()
  workItemId?: string;

  @ApiPropertyOptional({
    description:
      "窗口起点（ISO 8601 时刻或 YYYY-MM-DD，含）；缺省 = to 往前 30 天",
  })
  @IsOptional()
  @IsString()
  @IsCalendarDate()
  from?: string;

  @ApiPropertyOptional({
    description:
      "窗口终点（ISO 8601 时刻或 YYYY-MM-DD，含；字面日期落到当天 23:59:59.999）；缺省 = 现在",
  })
  @IsOptional()
  @IsString()
  @IsCalendarDate()
  to?: string;
}

/** `GET /employee-cost-events` 查询参数（过滤 + 分页）。 */
export class EmployeeCostEventListQueryDto extends EmployeeCostEventFilterDto {
  @ApiPropertyOptional({ default: 1, maximum: COST_EVENT_MAX_PAGE, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COST_EVENT_MAX_PAGE)
  page?: number = 1;

  @ApiPropertyOptional({
    default: COST_EVENT_DEFAULT_PAGE_SIZE,
    maximum: COST_EVENT_MAX_PAGE_SIZE,
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COST_EVENT_MAX_PAGE_SIZE)
  pageSize?: number = COST_EVENT_DEFAULT_PAGE_SIZE;
}

/**
 * `GET /employee-cost-events/summary` 查询参数：过滤字段与列表逐字相同，
 * 刻意**不接受**分页参数（汇总永远覆盖整个过滤集合；传 page 会被
 * `forbidNonWhitelisted` 判 400，而不是静默忽略）。
 */
export class EmployeeCostEventSummaryQueryDto extends EmployeeCostEventFilterDto {}

/**
 * `GET /employee-cost-events/export` 查询参数：过滤条件与列表 / 汇总逐字相同，
 * 额外只接受 `limit`（导出行上限）。刻意**不接受** page / pageSize：导出永远
 * 从最新一条开始，不做分页；多余参数在 `forbidNonWhitelisted` 下判 400。
 */
export class EmployeeCostEventExportQueryDto extends EmployeeCostEventFilterDto {
  @ApiPropertyOptional({
    default: COST_EVENT_EXPORT_DEFAULT_LIMIT,
    maximum: COST_EVENT_EXPORT_MAX_LIMIT,
    minimum: 1,
    description: "导出行数上限（默认 10000，上限 10000；超出有痕截断）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COST_EVENT_EXPORT_MAX_LIMIT)
  limit?: number = COST_EVENT_EXPORT_DEFAULT_LIMIT;
}

/** 列表信封：data / total / page / pageSize（与其它分页端点同形）。 */
export class EmployeeCostEventListDto {
  @ApiProperty({ type: [EmployeeCostEventDto] })
  data: EmployeeCostEventDto[];

  @ApiProperty({ description: "过滤条件下的总条数（与分页无关）" })
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 按 scope 聚合的一行。 */
export class EmployeeCostEventScopeTotalDto {
  @ApiProperty({ enum: COST_EVENT_SCOPES })
  scope: CostEventScope;

  @ApiProperty({ type: Number, description: "该 scope 的金额合计（RU）" })
  totalRu: number;

  @ApiProperty({ description: "该 scope 的事件条数" })
  count: number;
}

/** 按天聚合的一个点（UTC 日键，与 metrics 的日桶口径一致）。 */
export class EmployeeCostEventDayTotalDto {
  @ApiProperty({
    type: String,
    example: "2026-12-14",
    description: "UTC 日键（YYYY-MM-DD）",
  })
  date: string;

  @ApiProperty({ type: Number, description: "当天金额合计（RU）" })
  totalRu: number;

  @ApiProperty({ description: "当天事件条数" })
  count: number;
}

/**
 * 汇总响应：过滤集合上的总额 / 条数 / 按 scope / 按天。
 *
 * `byDay` 的点数由窗口上限决定：时间窗跨度 ≤366 天 ⇒ 最多 367 个日桶
 * （服务层另有 SQL `LIMIT` 兜底，不做 N+1、不在应用层展开行）。
 * `from` / `to` 回显**实际生效**的窗口（缺省补齐后的值），避免前端把
 * 「未传 = 30 天默认窗」误读成「没有限制」。
 */
export class EmployeeCostEventSummaryDto {
  @ApiProperty({ type: Number, description: "过滤集合的金额合计（RU）" })
  totalRu: number;

  @ApiProperty({ description: "过滤集合的事件条数" })
  count: number;

  @ApiProperty({ type: [EmployeeCostEventScopeTotalDto] })
  byScope: EmployeeCostEventScopeTotalDto[];

  @ApiProperty({ type: [EmployeeCostEventDayTotalDto] })
  byDay: EmployeeCostEventDayTotalDto[];

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "实际生效窗口起点（含）",
  })
  from: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "实际生效窗口终点（含）",
  })
  to: string;
}
