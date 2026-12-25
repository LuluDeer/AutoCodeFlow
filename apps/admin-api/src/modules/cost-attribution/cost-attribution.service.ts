import { Injectable, Logger } from "@nestjs/common";
import { DataSource } from "typeorm";

import { isCalendarDate } from "../../common/decorators/is-calendar-date.constraint";
import { toCsvRow } from "../../common/utils/csv-export.util";
import { invalidGroupBy, invalidRange } from "./cost-attribution.errors";
import {
  computeCallCostMicroUsd,
  createPriceBook,
  DEFAULT_MODEL_PRICES,
  loadModelPriceRows,
  lookupModelPrice,
  mergeConfigPrices,
  MODEL_PRICES_CONFIG_KEYS,
  type PriceBook,
} from "./cost-attribution.pricing";
import {
  COST_ATTRIBUTION_GROUP_BY,
  COST_DEFAULT_PAGE_SIZE,
  COST_MAX_PAGE_SIZE,
  COST_WINDOW_DEFAULT_DAYS,
  COST_WINDOW_MAX_DAYS,
  UNASSIGNED_GROUP_LABEL,
  UNASSIGNED_KEY,
  UNASSIGNED_PROJECT_LABEL,
  type CostAttributionAccumulator,
  type CostAttributionGroupBy,
  type CostAttributionItem,
  type CostAttributionQuery,
  type CostAttributionResult,
  type CostAttributionSummary,
  type CostAttributionWindow,
} from "./cost-attribution.types";

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

interface CallLogRow {
  apiKeyId: number;
  modelResolved: string | null;
  promptTokens: number;
  completionTokens: number;
}

interface ApiKeyRow {
  id: number;
  userId: number | null;
  name?: string | null;
  agentRef?: string | null;
}

interface UserRow {
  id: number;
  username: string;
}

interface ProjectRow {
  id: string;
  name: string;
}

interface MemberRow {
  projectId: string;
  userId: number;
}

interface TaskOwnerRow {
  ownerUserId: number;
  projectId: string | null;
}

interface ConfigRow {
  key: string;
  value: string | null;
}

interface QueryResult<T> {
  rows: T[];
  ok: boolean;
}

const CSV_HEADER = [
  "key",
  "label",
  "calls",
  "promptTokens",
  "completionTokens",
  "costMicroUsd",
  "pricedCalls",
  "unpricedCalls",
] as const;

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function asInt(value: unknown): number {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : 0;
}

function parseBound(raw: string, side: "from" | "to"): Date {
  const trimmed = raw.trim();
  if (DATE_ONLY_RE.test(trimmed)) {
    if (!isCalendarDate(trimmed)) throw invalidRange(`非法日历日期：${raw}`);
    const dayStart = Date.parse(`${trimmed}T00:00:00.000Z`);
    if (Number.isNaN(dayStart)) throw invalidRange(`非法日期：${raw}`);
    return side === "to" ? new Date(dayStart + DAY_MS - 1) : new Date(dayStart);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime()))
    throw invalidRange(`不可解析的时间：${raw}`);
  return parsed;
}

export function parseCostAttributionWindow(
  rawFrom?: string | null,
  rawTo?: string | null,
  now: Date = new Date(),
): CostAttributionWindow {
  const to = rawTo && rawTo.trim() ? parseBound(rawTo, "to") : now;
  const from =
    rawFrom && rawFrom.trim()
      ? parseBound(rawFrom, "from")
      : new Date(to.getTime() - COST_WINDOW_DEFAULT_DAYS * DAY_MS);
  if (from.getTime() > to.getTime()) throw invalidRange("from 不能晚于 to");
  if (to.getTime() - from.getTime() > COST_WINDOW_MAX_DAYS * DAY_MS) {
    throw invalidRange(`时间窗跨度不能超过 ${COST_WINDOW_MAX_DAYS} 天`);
  }
  return { from, to };
}

export function assertCostGroupBy(raw?: string): CostAttributionGroupBy {
  const groupBy = raw ?? "project";
  if (!(COST_ATTRIBUTION_GROUP_BY as readonly string[]).includes(groupBy)) {
    invalidGroupBy(groupBy);
  }
  return groupBy as CostAttributionGroupBy;
}

/**
 * W16-10：查询时归因的成本分摊只读聚合（无迁移、零写入）。
 *
 * 关联链（全部基于既有列）：
 *   `llm_gateway_call_logs.apiKeyId` → `api_keys.id` → `api_keys.userId`
 *   → `users.id`（员工名）、`project_members.(projectId,userId)` /
 *   `tasks.(ownerUserId,projectId)` → `projects.id`（项目 / 团队）。
 *
 * 任何辅助表缺失或读取失败均安全降级（按 `apiKeyId` 分组或跳过该归因来源），
 * 不把基础设施异常暴露成 500；`model_prices` 缺失时回退系统配置 / 内置默认
 * 单价表，未命中单价的调用记 `priced=false`、cost=0，绝不编造金额。
 */
@Injectable()
export class CostAttributionService {
  private readonly logger = new Logger(CostAttributionService.name);

  constructor(private readonly dataSource: DataSource) {}

  /** `GET /api/cost-attribution`：分页归因结果 + 过滤集合汇总。 */
  async aggregate(query: CostAttributionQuery): Promise<CostAttributionResult> {
    const { items, summary } = await this.collect(query);
    const page = clampInt(query?.page, 1, 1, 100_000);
    const pageSize = clampInt(
      query?.pageSize,
      COST_DEFAULT_PAGE_SIZE,
      1,
      COST_MAX_PAGE_SIZE,
    );
    const start = (page - 1) * pageSize;
    return {
      items: items.slice(start, start + pageSize),
      total: items.length,
      page,
      pageSize,
      summary,
    };
  }

  /** `GET /api/cost-attribution/export`：同筛选的全量分组 CSV（UTF-8 BOM）。 */
  async exportCsv(query: CostAttributionQuery): Promise<string> {
    const { items } = await this.collect(query);
    const lines = [
      toCsvRow(CSV_HEADER),
      ...items.map((item) =>
        toCsvRow([
          item.key,
          item.label,
          item.calls,
          item.promptTokens,
          item.completionTokens,
          item.costMicroUsd,
          item.pricedCalls,
          item.unpricedCalls,
        ]),
      ),
    ];
    return `\uFEFF${lines.join("\n")}\n`;
  }

  private async tryQuery<T>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    try {
      const rows = (await this.dataSource.query(sql, [...params])) as T[];
      return { rows: Array.isArray(rows) ? rows : [], ok: true };
    } catch (err: unknown) {
      this.logger.warn(
        `[cost-attribution] read failed (degraded): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { rows: [], ok: false };
    }
  }

  private async loadPrices(): Promise<PriceBook> {
    const book = createPriceBook();
    // R6 口径：优先读 W16-2 的 model_prices（按 effectiveFrom DESC 供同名模型取最新价）；
    // 表不存在即降级到系统配置 / 内置默认单价表。
    const priceTable = await this.tryQuery<Record<string, unknown>>(
      'SELECT * FROM "model_prices" ORDER BY "effectiveFrom" DESC LIMIT 10000',
    );
    if (priceTable.ok) {
      loadModelPriceRows(priceTable.rows, book);
    }
    // 系统配置兜底：JSON 单价映射。
    const configRows = await this.tryQuery<ConfigRow>(
      'SELECT "key", "value" FROM "system_configs" WHERE "key" IN ($1, $2)',
      [...MODEL_PRICES_CONFIG_KEYS],
    );
    if (configRows.ok) {
      mergeConfigPrices(book, configRows.rows);
    }
    for (const [model, price] of Object.entries(DEFAULT_MODEL_PRICES)) {
      if (!book.byModel.has(model)) book.byModel.set(model, price);
    }
    return book;
  }

  private async collect(query: CostAttributionQuery): Promise<{
    items: CostAttributionItem[];
    summary: CostAttributionSummary;
  }> {
    const groupBy = assertCostGroupBy(query?.groupBy);
    const window = parseCostAttributionWindow(query?.from, query?.to);

    const logs = await this.tryQuery<CallLogRow>(
      'SELECT "apiKeyId", "modelResolved", "promptTokens", "completionTokens" ' +
        'FROM "llm_gateway_call_logs" ' +
        'WHERE status = $1 AND "createdAt" >= $2 AND "createdAt" <= $3',
      ["ok", window.from, window.to],
    );
    if (!logs.ok || logs.rows.length === 0) {
      return { items: [], summary: emptySummary() };
    }

    const [apiKeys, users, projects, members, tasks, prices] =
      await Promise.all([
        this.tryQuery<ApiKeyRow>(
          'SELECT "id", "userId", "name", "agentRef" FROM "api_keys"',
        ),
        this.tryQuery<UserRow>('SELECT "id", "username" FROM "users"'),
        this.tryQuery<ProjectRow>('SELECT "id", "name" FROM "projects"'),
        this.tryQuery<MemberRow>(
          'SELECT "projectId", "userId" FROM "project_members" ORDER BY "projectId" ASC',
        ),
        this.tryQuery<TaskOwnerRow>(
          'SELECT "ownerUserId", "projectId" FROM "tasks" ' +
            'WHERE "ownerUserId" IS NOT NULL AND "projectId" IS NOT NULL ' +
            'ORDER BY "projectId" ASC',
        ),
        this.loadPrices(),
      ]);

    const keyById = new Map<number, ApiKeyRow>();
    for (const row of apiKeys.rows) keyById.set(asInt(row.id), row);
    const usernameById = new Map<number, string>();
    for (const row of users.rows)
      usernameById.set(asInt(row.id), String(row.username));
    const projectNameById = new Map<string, string>();
    for (const row of projects.rows) {
      projectNameById.set(String(row.id), String(row.name));
    }
    // 同一用户属于多个项目时取字典序最小者，保证查询时归因稳定可复现。
    const projectByUserId = new Map<number, string>();
    for (const row of members.rows) {
      const uid = asInt(row.userId);
      if (!projectByUserId.has(uid) && row.projectId) {
        projectByUserId.set(uid, String(row.projectId));
      }
    }
    const projectByTaskOwner = new Map<number, string>();
    for (const row of tasks.rows) {
      const uid = asInt(row.ownerUserId);
      if (!projectByTaskOwner.has(uid) && row.projectId) {
        projectByTaskOwner.set(uid, String(row.projectId));
      }
    }

    const buckets = new Map<string, CostAttributionAccumulator>();
    for (const log of logs.rows) {
      const apiKeyId = asInt(log.apiKeyId);
      const apiKey = keyById.get(apiKeyId);
      const userId = apiKeys.ok && apiKey ? asInt(apiKey.userId) : 0;
      const projectId =
        (userId ? projectByUserId.get(userId) : undefined) ??
        (userId ? projectByTaskOwner.get(userId) : undefined) ??
        null;

      let key: string;
      let label: string;
      if (!apiKeys.ok) {
        // api_keys 缺失：所有维度安全降级为按 apiKeyId 分组。
        key = `apiKey:${apiKeyId}`;
        label = key;
      } else if (groupBy === "project") {
        key = projectId ?? UNASSIGNED_KEY;
        label =
          (projectId && projectNameById.get(projectId)) ||
          UNASSIGNED_PROJECT_LABEL;
      } else if (groupBy === "team") {
        // 本域的「团队」即项目 / 部门归属（与 memory_promotion_request.team_id 同口径）。
        key = `team:${projectId ?? UNASSIGNED_KEY}`;
        label =
          (projectId && projectNameById.get(projectId)) ||
          UNASSIGNED_GROUP_LABEL;
      } else {
        key = userId ? `user:${userId}` : `apiKey:${apiKeyId}`;
        label = (userId && usernameById.get(userId)) || UNASSIGNED_GROUP_LABEL;
      }

      const price = lookupModelPrice(prices, log.modelResolved);
      const cost = computeCallCostMicroUsd(
        asInt(log.promptTokens),
        asInt(log.completionTokens),
        price ?? undefined,
      );
      const priced = cost !== null;

      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          key,
          label,
          calls: 0,
          promptTokens: 0,
          completionTokens: 0,
          costMicroUsd: 0n,
          pricedCalls: 0,
          unpricedCalls: 0,
        };
        buckets.set(key, bucket);
      }
      bucket.calls += 1;
      bucket.promptTokens += asInt(log.promptTokens);
      bucket.completionTokens += asInt(log.completionTokens);
      bucket.costMicroUsd += cost ?? 0n;
      if (priced) bucket.pricedCalls += 1;
      else bucket.unpricedCalls += 1;
    }

    const items: CostAttributionItem[] = [...buckets.values()]
      .sort((a, b) =>
        a.costMicroUsd === b.costMicroUsd
          ? a.key.localeCompare(b.key)
          : a.costMicroUsd > b.costMicroUsd
            ? -1
            : 1,
      )
      .map((bucket) => ({
        key: bucket.key,
        label: bucket.label,
        calls: bucket.calls,
        promptTokens: bucket.promptTokens,
        completionTokens: bucket.completionTokens,
        costMicroUsd: bucket.costMicroUsd.toString(),
        pricedCalls: bucket.pricedCalls,
        unpricedCalls: bucket.unpricedCalls,
      }));

    let totalCost = 0n;
    let totalCalls = 0;
    let unpricedCalls = 0;
    for (const item of items) {
      totalCost += BigInt(item.costMicroUsd);
      totalCalls += item.calls;
      unpricedCalls += item.unpricedCalls;
    }
    return {
      items,
      summary: {
        totalCostMicroUsd: totalCost.toString(),
        totalCalls,
        unpricedCalls,
        unpricedCoverage:
          totalCalls > 0
            ? Math.round((unpricedCalls / totalCalls) * 1_000_000) / 1_000_000
            : 0,
      },
    };
  }
}

function emptySummary(): CostAttributionSummary {
  return {
    totalCostMicroUsd: "0",
    totalCalls: 0,
    unpricedCalls: 0,
    unpricedCoverage: 0,
  };
}
