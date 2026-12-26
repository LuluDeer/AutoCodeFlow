import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";

import {
  parseUsageWindow,
  type UsageWindow,
} from "../employee-usage-window.util";
import { amountRuToNumber } from "./budget.util";
import { parseCostEventScope } from "./cost-event-scope";
import {
  csvTruncationMarker,
  toCsvRow,
} from "../../../common/utils/csv-export.util";
import {
  COST_EVENT_EXPORT_DEFAULT_LIMIT,
  COST_EVENT_EXPORT_MAX_LIMIT,
  COST_EVENT_DEFAULT_PAGE_SIZE,
  COST_EVENT_MAX_PAGE,
  COST_EVENT_MAX_PAGE_SIZE,
  type CostEventScope,
  type EmployeeCostEventDayTotalDto,
  type EmployeeCostEventExportQueryDto,
  type EmployeeCostEventListDto,
  type EmployeeCostEventListQueryDto,
  type EmployeeCostEventScopeTotalDto,
  type EmployeeCostEventSummaryDto,
  type EmployeeCostEventSummaryQueryDto,
} from "./dto/employee-cost-event.dto";
import type { EmployeeCostEventDto } from "./dto/work-item-budget-automation.dto";

/**
 * P3-C · 决策 D-39「先做成本可见」读面：`employee_cost_event` 只读报表。
 *
 * 为什么是「读面单独一个 service」而不是塞进 `WorkItemBudgetAutomationService`：
 * 写面（reserve/settle 同事务追加事件）与读面（聚合/分页）的变更节奏与验收口径
 * 完全不同，任务书也明确「写面不动」。两者共用同一张表与同一份金额口径
 * （`budget.util.ts`），但互不 import。
 *
 * ## 查询纪律
 *
 *   · **一条 SQL**：列表用 `count(*) OVER ()` 在同一条查询里取分页总条数；汇总用
 *     `WITH filtered AS (…)` 一次扫表，`byScope` / `byDay` 各一条 `GROUP BY`
 *     子聚合 + `json_agg`——不做 N+1，也不在应用层展开行后循环求和。
 *   · **金额走 bigint**：PG 的 `numeric` 以十进制字符串返回，先精确转成 1e-4 RU
 *     的整数单位，再用既有 `amountRuToNumber()` 输出，杜绝浮点累加误差放大。
 *   · **日桶按 UTC**：`("created_at" AT TIME ZONE 'UTC')::date` 与
 *     `metrics.service.getDailyTrend` 的 UTC 日键同口径，避免 UTC+8 浏览器
 *     把凌晨的事件算到前一天。
 *   · **有界**：时间窗复用 `parseUsageWindow`（默认 30 天、跨度上限 366 天 ⇒
 *     ≤367 个日桶），SQL 侧另有 `LIMIT MAX_BY_DAY_POINTS` 兜底，日桶查询不可能
 *     无界返回。
 */

/**
 * `byDay` 最多返回的日桶数。
 *
 * 时间窗跨度上限是 366 天（`USAGE_MAX_SPAN_DAYS`），因此一条合法请求最多产生
 * 367 个日桶；这个常量等于该上界 + 1 天余量，**实践上永不截断**，只是把
 * 「SQL 不可能无界返回」写成代码。
 */
const MAX_BY_DAY_POINTS = 367;

/** `amount_ru` 的固定小数位（`numeric(18,4)`，与 budget.util 的 AMOUNT_UNIT_SCALE 同值）。 */
const AMOUNT_UNIT_SCALE = 10_000n;

interface CostEventRow {
  id: string;
  scope: CostEventScope;
  scopeId: string;
  workItemId: string | null;
  amountRu: string;
  createdAt: string | Date;
  totalCount?: string;
}

interface ScopeTotalRow {
  scope: CostEventScope;
  totalRu: string;
  count: string;
}

interface DayTotalRow {
  date: string;
  totalRu: string;
  count: string;
}

interface SummaryRow {
  totalRu: string | null;
  count: string | null;
  byScope: ScopeTotalRow[] | null;
  byDay: DayTotalRow[] | null;
}

/** CSV 导出的固定列序（中文表头，与列表投影字段同口径）。 */
export const COST_EVENT_EXPORT_CSV_HEADER = [
  "记账ID",
  "记账时间",
  "记账层级",
  "层级对象ID",
  "工作项ID",
  "金额（RU）",
] as const;

/**
 * CSV 导出结果：文本 + 机器可读元数据（响应头 / 审计共用同一次截断判定）。
 * `amountRu` 用 SQL 的 `amount_ru::text` 原串，不经 Number 转换，避免精度漂移。
 */
export interface EmployeeCostEventExportCsvResult {
  csv: string;
  rowCount: number;
  limit: number;
  truncated: boolean;
  from: string;
  to: string;
}

/** 一行 → CSV 文本行（不含换行符）；每格都走 `toCsvRow` → `escapeCsvCell`。 */
function eventToCsvRow(row: CostEventRow): string {
  return toCsvRow([
    row.id,
    toIsoString(row.createdAt),
    row.scope,
    row.scopeId,
    row.workItemId ?? "",
    row.amountRu,
  ]);
}

/** 表头行（同样走转义——口径统一，不特殊化表头）。 */
function costEventCsvHeaderRow(): string {
  return toCsvRow(COST_EVENT_EXPORT_CSV_HEADER);
}

/**
 * 十进制字符串 → 1e-4 RU 的整数单位（bigint）。
 *
 * 与预算写入侧的 `amountRuToUnits()` 不同：这里**不设金额上限**——读面聚合的是
 * 一批已经过写入侧校验的事件之和，把「合计超过 1e12」当成 0 会让报表静默少报。
 * 非法形态返回 0n（PG 的 numeric 不会产出这种形态；兜底而非静默篡改）。
 */
function numericTextToUnits(raw: unknown): bigint {
  const text = typeof raw === "string" ? raw.trim() : String(raw ?? "");
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return 0n;
  const fraction = match[3] ?? "";
  // `numeric(18,4)` 的精确和最多 4 位小数；更多位时按第五节四舍五入（只可能来自
  // 表结构被改宽，不让它悄悄截断成另一种金额）。
  const padded = fraction.slice(0, 4).padEnd(4, "0");
  const roundUp = fraction.length > 4 && Number(fraction[4]) >= 5;
  const units =
    BigInt(match[2] || "0") * AMOUNT_UNIT_SCALE +
    BigInt(padded || "0") +
    (roundUp ? 1n : 0n);
  return match[1] === "-" ? -units : units;
}

/** bigint 单位 → JSON number（复用预算侧的展示口径）。 */
function unitsToNumber(units: bigint): number {
  return amountRuToNumber(units);
}

function toIsoString(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value ?? ""));
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

function clampInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** 过滤条件与参数（列表 / 汇总共用；$1 = from、$2 = to）。 */
interface FilterSql {
  clause: string;
  params: unknown[];
}

function buildFilterSql(
  filter: {
    scope?: CostEventScope;
    scopeId?: string;
    workItemId?: string;
  },
  window: UsageWindow,
): FilterSql {
  const params: unknown[] = [window.from, window.to];
  const clauses = [
    `"created_at" >= $1::timestamptz`,
    `"created_at" <= $2::timestamptz`,
  ];
  const scope = typeof filter.scope === "string" ? filter.scope.trim() : "";
  if (scope) {
    params.push(scope);
    clauses.push(`"scope" = $${params.length}`);
  }
  const scopeId =
    typeof filter.scopeId === "string" ? filter.scopeId.trim() : "";
  if (scopeId) {
    params.push(scopeId);
    clauses.push(`"scope_id" = $${params.length}::uuid`);
  }
  const workItemId =
    typeof filter.workItemId === "string" ? filter.workItemId.trim() : "";
  if (workItemId) {
    params.push(workItemId);
    clauses.push(`"work_item_id" = $${params.length}::uuid`);
  }
  return { clause: clauses.join(" AND "), params };
}

/** 列表：过滤 + 排序 + 分页 + 总条数，同一条 SQL。 */
function listSql(
  clause: string,
  limitParam: number,
  offsetParam: number,
): string {
  return `
    SELECT "id",
           "scope",
           "scope_id" AS "scopeId",
           "work_item_id" AS "workItemId",
           "amount_ru"::text AS "amountRu",
           "created_at" AS "createdAt",
           count(*) OVER () AS "totalCount"
      FROM "employee_cost_event"
     WHERE ${clause}
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT $${limitParam}::int OFFSET $${offsetParam}::int
  `;
}

/**
 * 导出：过滤 + 排序（新的在前）+ 上界 `limit + 1`。
 *
 * 不取 `count(*) OVER ()`、不带 OFFSET —— 多拉一行只为判截断；`amount_ru::text`
 * 保持 numeric 的原始十进制文本（不经 float）。
 */
function exportSql(clause: string, limitParam: number): string {
  return `
    SELECT "id",
           "scope",
           "scope_id" AS "scopeId",
           "work_item_id" AS "workItemId",
           "amount_ru"::text AS "amountRu",
           "created_at" AS "createdAt"
      FROM "employee_cost_event"
     WHERE ${clause}
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT $${limitParam}::int
  `;
}

/**
 * 汇总：过滤 + 总额 + 按 scope + 按天，同一条 SQL（`WITH filtered` 只扫一次表）。
 *
 * `json_agg(... ORDER BY ...)` 让输出顺序在 SQL 里确定，应用层不做二次排序。
 */
function summarySql(clause: string): string {
  return `
    WITH "filtered" AS (
      SELECT "scope",
             "amount_ru",
             ("created_at" AT TIME ZONE 'UTC')::date AS "day"
        FROM "employee_cost_event"
       WHERE ${clause}
    ),
    "by_scope" AS (
      SELECT "scope",
             sum("amount_ru")::text AS "totalRu",
             count(*) AS "count"
        FROM "filtered"
       GROUP BY "scope"
    ),
    "by_day" AS (
      SELECT to_char("day", 'YYYY-MM-DD') AS "date",
             sum("amount_ru")::text AS "totalRu",
             count(*) AS "count"
        FROM "filtered"
       GROUP BY "day"
       ORDER BY "day"
       LIMIT ${MAX_BY_DAY_POINTS}
    )
    SELECT (SELECT coalesce(sum("amount_ru"), 0)::text FROM "filtered") AS "totalRu",
           (SELECT count(*) FROM "filtered") AS "count",
           (SELECT coalesce(json_agg(s ORDER BY s."scope"), '[]'::json)
              FROM "by_scope" s) AS "byScope",
           (SELECT coalesce(json_agg(d ORDER BY d."date"), '[]'::json)
              FROM "by_day" d) AS "byDay"
  `;
}

function toEventDto(row: CostEventRow): EmployeeCostEventDto {
  return {
    id: row.id,
    scope: parseCostEventScope(row.scope),
    scopeId: row.scopeId,
    workItemId: row.workItemId ?? null,
    amountRu: unitsToNumber(numericTextToUnits(row.amountRu)),
    createdAt: toIsoString(row.createdAt),
  };
}

function toScopeTotal(row: ScopeTotalRow): EmployeeCostEventScopeTotalDto {
  return {
    scope: parseCostEventScope(row.scope),
    totalRu: unitsToNumber(numericTextToUnits(row.totalRu)),
    count: Number(row.count ?? 0),
  };
}

function toDayTotal(row: DayTotalRow): EmployeeCostEventDayTotalDto {
  return {
    date: String(row.date ?? ""),
    totalRu: unitsToNumber(numericTextToUnits(row.totalRu)),
    count: Number(row.count ?? 0),
  };
}

@Injectable()
export class EmployeeCostEventService {
  constructor(private readonly dataSource: DataSource) {}

  /** `GET /employee-cost-events`：分页列表（新的在前）。 */
  async list(
    query: EmployeeCostEventListQueryDto,
  ): Promise<EmployeeCostEventListDto> {
    const window = parseUsageWindow(query?.from, query?.to);
    const { clause, params } = buildFilterSql(query ?? {}, window);
    const page = clampInt(query?.page, 1, 1, COST_EVENT_MAX_PAGE);
    const pageSize = clampInt(
      query?.pageSize,
      COST_EVENT_DEFAULT_PAGE_SIZE,
      1,
      COST_EVENT_MAX_PAGE_SIZE,
    );
    const rows = (await this.dataSource.query(
      listSql(clause, params.length + 1, params.length + 2),
      [...params, pageSize, (page - 1) * pageSize],
    )) as CostEventRow[];

    // 空页但非第一页时 `count(*) OVER ()` 取不到行 —— 补一条 COUNT 让 total 如实
    // （否则前端会把「翻过头了」显示成「一共 0 条」）。第一页空集总条数必为 0。
    const total =
      rows.length > 0
        ? Number(rows[0].totalCount ?? rows.length)
        : page > 1
          ? await this.count(clause, params)
          : 0;

    return { data: rows.map(toEventDto), total, page, pageSize };
  }

  /** `GET /employee-cost-events/summary`：过滤集合上的聚合 + 实际生效窗口回显。 */
  async summary(
    query: EmployeeCostEventSummaryQueryDto,
  ): Promise<EmployeeCostEventSummaryDto> {
    const window = parseUsageWindow(query?.from, query?.to);
    const { clause, params } = buildFilterSql(query ?? {}, window);
    const rows = (await this.dataSource.query(summarySql(clause), params)) as
      SummaryRow[] | undefined;
    const row = rows?.[0];
    return {
      totalRu: unitsToNumber(numericTextToUnits(row?.totalRu ?? "0")),
      count: Number(row?.count ?? 0),
      byScope: (row?.byScope ?? []).map(toScopeTotal),
      byDay: (row?.byDay ?? []).map(toDayTotal),
      from: window.from.toISOString(),
      to: window.to.toISOString(),
    };
  }

  /**
   * `GET /employee-cost-events/export`：把与列表同一过滤条件的事件导出为 CSV。
   *
   * 复用 `parseUsageWindow` + `buildFilterSql`（同一套时间窗与谓词，$1=from、
   * $2=to，后续按 scope/scopeId/workItemId 依次追加）；SQL 取 `limit + 1` 行判
   * 是否截断，超过只保留前 `limit` 行并在 CSV 末尾追加有痕截断标记。每个单元格
   * 都走 `toCsvRow` → `escapeCsvCell`（公式注入防护 + RFC 4180 包裹）。
   */
  async exportCsv(
    query: EmployeeCostEventExportQueryDto = {},
  ): Promise<EmployeeCostEventExportCsvResult> {
    const window = parseUsageWindow(query?.from, query?.to);
    const { clause, params } = buildFilterSql(query ?? {}, window);
    const limit = clampInt(
      query?.limit,
      COST_EVENT_EXPORT_DEFAULT_LIMIT,
      1,
      COST_EVENT_EXPORT_MAX_LIMIT,
    );
    const rows = (await this.dataSource.query(
      exportSql(clause, params.length + 1),
      [...params, limit + 1],
    )) as CostEventRow[] | undefined;

    const fetched = rows ?? [];
    const truncated = fetched.length > limit;
    const visible = truncated ? fetched.slice(0, limit) : fetched;
    const lines = [
      costEventCsvHeaderRow(),
      ...visible.map(eventToCsvRow),
      ...(truncated ? [csvTruncationMarker(limit)] : []),
    ];
    return {
      csv: `\uFEFF${lines.join("\n")}\n`,
      rowCount: visible.length,
      limit,
      truncated,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
    };
  }

  /** 过滤条件下的总条数（只在「翻到空页」这一条路径上补查）。 */
  private async count(clause: string, params: unknown[]): Promise<number> {
    const rows = (await this.dataSource.query(
      `SELECT count(*) AS "total" FROM "employee_cost_event" WHERE ${clause}`,
      params,
    )) as { total: string }[] | undefined;
    return Number(rows?.[0]?.total ?? 0);
  }
}
