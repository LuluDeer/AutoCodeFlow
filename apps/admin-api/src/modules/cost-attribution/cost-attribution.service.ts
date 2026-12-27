// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1319 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger } from "@nestjs/common";
import { DataSource } from "typeorm";

import { isCalendarDate } from "../../common/decorators/is-calendar-date.constraint";
import { toCsvRow } from "../../common/utils/csv-export.util";
import { invalidGroupBy, invalidRange } from "./cost-attribution.errors";
import {
  computeDetailedCallCostMicroUsd,
  createPriceBook,
  DEFAULT_MODEL_PRICES,
  loadModelPriceRows,
  lookupModelPrice,
  mergeConfigPrices,
  microUsdToUsd,
  MODEL_PRICES_CONFIG_KEYS,
  type DatedModelPrice,
  type ModelPrice,
  type PriceBook,
} from "./cost-attribution.pricing";
import { calcCacheHitRate } from "./detailed-pricing.util";
import {
  aggregateAgentStepRows,
  queryAgentStepSessionRows,
  splitBigIntEqually,
  splitIntEqually,
  type AgentStepBucket,
  type AttributionLookupContext,
} from "./cost-attribution-steps.util";
import {
  COST_ATTRIBUTION_GROUP_BY,
  COST_ATTRIBUTION_SOURCES,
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
  type CostAttributionSource,
  type CostAttributionSummary,
  type CostAttributionWindow,
} from "./cost-attribution.types";

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SQL_PRICE_SLICES = 16;
const CALL_LOG_STREAM_BATCH_SIZE = 10_000;

interface CallLogRow {
  id?: string;
  apiKeyId: number;
  modelResolved: string | null;
  promptTokens: number;
  completionTokens: number;
  cachedInputTokens?: number | null;
  cacheWriteTokens?: number | null;
  reasoningTokens?: number | null;
  cacheSavingsMicroUsd?: number | string | null;
  createdAt?: Date | string | null;
}

interface AggregatedCallLogRow {
  apiKeyId: number | string;
  callCount: number | string;
  pricedCalls: number | string;
  unpricedCalls: number | string;
  promptTokens: number | string;
  completionTokens: number | string;
  cachedInputTokens?: number | string | null;
  cacheWriteTokens?: number | string | null;
  costMicroUsd: string | number | bigint;
  cacheSavingsMicroUsd?: string | number | bigint | null;
}

interface PriceSlice {
  readonly idx: number;
  readonly fromIso: string;
  readonly toIso: string;
  readonly toInc: boolean;
  readonly refMs: number;
}

interface SerializedSlicePrice {
  readonly slice_idx: number;
  readonly k: string;
  readonly ri: string;
  readonly ro: string;
  readonly rcr: string;
  readonly rcw: string;
}

type SqlPricePlan =
  | {
      readonly canAggregateInSql: true;
      readonly slices: readonly PriceSlice[];
      readonly exactPrices: readonly SerializedSlicePrice[];
      readonly modelPrices: readonly SerializedSlicePrice[];
    }
  | {
      readonly canAggregateInSql: false;
      readonly reason: "tiered_pricing" | "too_many_slices";
    };

interface ApiKeyRow {
  id: number;
  userId: number | null;
  name?: string | null;
  agentRef?: string | null;
}

interface UserRow {
  id: number;
  username: string;
  department?: string | null;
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

interface LoadedRelations {
  apiKeysOk: boolean;
  keyById: Map<number, ApiKeyRow>;
  lookup: AttributionLookupContext;
}

interface GatewayCollectResult {
  ok: boolean;
  buckets: Map<string, CostAttributionAccumulator>;
  totalCost: bigint;
  totalCacheSavings: bigint;
  totalPromptTokens: number;
  totalCachedInputTokens: number;
  totalCacheWriteTokens: number;
  totalCalls: number;
  unpricedCalls: number;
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

const CSV_HEADER_RECONCILE = [
  ...CSV_HEADER,
  "agentStepCostMicroUsd",
  "agentStepCostUsd",
  "reconciliationDeltaMicroUsd",
  "reconciliationDeltaUsd",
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

function parseNonNegativeBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value >= 0n ? value : 0n;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : 0n;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
  }
  return 0n;
}

function isAggregatedCallLogRow(
  row: CallLogRow | AggregatedCallLogRow,
): row is AggregatedCallLogRow {
  const candidate = row as Partial<AggregatedCallLogRow>;
  return (
    (typeof candidate.callCount === "number" ||
      typeof candidate.callCount === "string") &&
    (typeof candidate.pricedCalls === "number" ||
      typeof candidate.pricedCalls === "string") &&
    (typeof candidate.unpricedCalls === "number" ||
      typeof candidate.unpricedCalls === "string")
  );
}

function selectDatedPriceAt(
  entries: readonly DatedModelPrice[] | undefined,
  atMs: number,
): ModelPrice | undefined {
  if (!entries || entries.length === 0) return undefined;
  for (const entry of entries) {
    if (entry.effectiveFromMs === null || entry.effectiveFromMs <= atMs) {
      return entry.price;
    }
  }
  return entries[entries.length - 1].price;
}

function hasTieredPricing(price: ModelPrice | undefined): boolean {
  return Boolean(
    price &&
    Array.isArray(price.tieredPricing) &&
    price.tieredPricing.length > 0,
  );
}

function collectHistoryCutPoints(
  histories: ReadonlyMap<string, DatedModelPrice[]> | undefined,
  fromMs: number,
  toMs: number,
  out: Set<number>,
): void {
  if (!histories) return;
  for (const list of histories.values()) {
    for (const entry of list) {
      const ms = entry.effectiveFromMs;
      if (ms !== null && ms > fromMs && ms <= toMs) {
        out.add(ms);
      }
    }
  }
}

/**
 * PERF-01：检查时间窗内生效单价是否含 `tieredPricing` 并切分单价时间版本区间。
 * - 无阶梯价且时间切片数可控时，可将逐行精确向上取整计价与按 apiKeyId 聚合安全下推到 PG；
 * - 任一窗内生效单价含阶梯价或版本切换过多时，自动回落有界分批流式扫描，保证零 OOM 与逐微美元精确一致。
 */
function buildSqlPricePlan(
  book: PriceBook,
  window: CostAttributionWindow,
): SqlPricePlan {
  const fromMs = window.from.getTime();
  const toMs = window.to.getTime();
  const cutSet = new Set<number>();
  collectHistoryCutPoints(book.historyByProviderModel, fromMs, toMs, cutSet);
  collectHistoryCutPoints(book.historyByModel, fromMs, toMs, cutSet);
  const cuts = [...cutSet].sort((a, b) => a - b);

  if (cuts.length + 1 > MAX_SQL_PRICE_SLICES) {
    return { canAggregateInSql: false, reason: "too_many_slices" };
  }

  const slices: PriceSlice[] = [];
  if (cuts.length === 0) {
    slices.push({
      idx: 0,
      fromIso: window.from.toISOString(),
      toIso: window.to.toISOString(),
      toInc: true,
      refMs: fromMs,
    });
  } else {
    for (let i = 0; i <= cuts.length; i++) {
      const startMs = i === 0 ? fromMs : cuts[i - 1];
      const endMs = i === cuts.length ? toMs : cuts[i];
      slices.push({
        idx: i,
        fromIso: new Date(startMs).toISOString(),
        toIso: new Date(endMs).toISOString(),
        toInc: i === cuts.length,
        refMs: startMs,
      });
    }
  }

  const exactKeys = new Set<string>([
    ...book.byProviderModel.keys(),
    ...(book.historyByProviderModel?.keys() ?? []),
  ]);
  const modelKeys = new Set<string>([
    ...book.byModel.keys(),
    ...(book.historyByModel?.keys() ?? []),
  ]);

  const exactPrices: SerializedSlicePrice[] = [];
  const modelPrices: SerializedSlicePrice[] = [];

  for (const slice of slices) {
    for (const composite of exactKeys) {
      const sep = composite.indexOf("\u0000");
      if (sep <= 0) continue;
      const provider = composite.slice(0, sep);
      const model = composite.slice(sep + 1);
      if (!provider || !model || provider.includes("/")) continue;
      const price =
        selectDatedPriceAt(
          book.historyByProviderModel?.get(composite),
          slice.refMs,
        ) ?? book.byProviderModel.get(composite);
      if (!price) continue;
      if (hasTieredPricing(price)) {
        return { canAggregateInSql: false, reason: "tiered_pricing" };
      }
      exactPrices.push({
        slice_idx: slice.idx,
        k: `${provider}/${model}`,
        ri: price.inputMicroUsdPer1k.toString(),
        ro: price.outputMicroUsdPer1k.toString(),
        rcr: (
          price.cacheReadMicroUsdPer1k ?? price.inputMicroUsdPer1k
        ).toString(),
        rcw: (
          price.cacheWriteMicroUsdPer1k ?? price.inputMicroUsdPer1k
        ).toString(),
      });
    }

    for (const model of modelKeys) {
      if (!model) continue;
      const price =
        selectDatedPriceAt(book.historyByModel?.get(model), slice.refMs) ??
        book.byModel.get(model);
      if (!price) continue;
      if (hasTieredPricing(price)) {
        return { canAggregateInSql: false, reason: "tiered_pricing" };
      }
      modelPrices.push({
        slice_idx: slice.idx,
        k: model,
        ri: price.inputMicroUsdPer1k.toString(),
        ro: price.outputMicroUsdPer1k.toString(),
        rcr: (
          price.cacheReadMicroUsdPer1k ?? price.inputMicroUsdPer1k
        ).toString(),
        rcw: (
          price.cacheWriteMicroUsdPer1k ?? price.inputMicroUsdPer1k
        ).toString(),
      });
    }
  }

  return {
    canAggregateInSql: true,
    slices,
    exactPrices,
    modelPrices,
  };
}

function buildAggregatedCallLogsSql(
  multiSlice: boolean,
  withCacheColumns: boolean,
): string {
  const exactParam = multiSlice ? "$5" : "$4";
  const modelParam = multiSlice ? "$6" : "$5";
  const cacheExprs = withCacheColumns
    ? 'GREATEST(COALESCE(l."cachedInputTokens", 0), 0)::numeric AS cr, ' +
      'GREATEST(COALESCE(l."cacheWriteTokens", 0), 0)::numeric AS cw'
    : "0::numeric AS cr, 0::numeric AS cw";

  const slicesCte = multiSlice
    ? "slices(slice_idx, from_ts, to_ts, to_inc) AS (" +
      "SELECT slice_idx::int, from_ts::timestamptz, to_ts::timestamptz, to_inc::boolean " +
      "FROM jsonb_to_recordset($4::jsonb) AS x(slice_idx int, from_ts text, to_ts text, to_inc boolean)" +
      "), "
    : "";

  const sliceSelect = multiSlice ? "s.slice_idx AS slice_idx, " : "";
  const sliceJoin = multiSlice
    ? 'INNER JOIN slices s ON l."createdAt" >= s.from_ts ' +
      'AND (CASE WHEN s.to_inc THEN l."createdAt" <= s.to_ts ELSE l."createdAt" < s.to_ts END) '
    : "";
  const peSliceCond = multiSlice ? "pe.slice_idx = b.slice_idx AND " : "";
  const pmSliceCond = multiSlice ? "pm.slice_idx = b.slice_idx AND " : "";

  return (
    "WITH " +
    slicesCte +
    "price_exact(slice_idx, k, ri, ro, rcr, rcw) AS (" +
    "SELECT slice_idx::int, k, ri::numeric, ro::numeric, rcr::numeric, rcw::numeric " +
    `FROM jsonb_to_recordset(${exactParam}::jsonb) AS x(slice_idx int, k text, ri text, ro text, rcr text, rcw text)` +
    "), " +
    "price_model(slice_idx, k, ri, ro, rcr, rcw) AS (" +
    "SELECT slice_idx::int, k, ri::numeric, ro::numeric, rcr::numeric, rcw::numeric " +
    `FROM jsonb_to_recordset(${modelParam}::jsonb) AS x(slice_idx int, k text, ri text, ro text, rcr text, rcw text)` +
    "), " +
    "base_logs AS (" +
    `SELECT ${sliceSelect}l."apiKeyId" AS "apiKeyId", ` +
    `btrim(COALESCE(l."modelResolved", ''), E' \\t\\r\\n') AS raw_model, ` +
    'GREATEST(COALESCE(l."promptTokens", 0), 0)::numeric AS p, ' +
    'GREATEST(COALESCE(l."completionTokens", 0), 0)::numeric AS c, ' +
    `${cacheExprs} ` +
    'FROM "llm_gateway_call_logs" l ' +
    sliceJoin +
    'WHERE l.status = $1 AND l."createdAt" >= $2 AND l."createdAt" <= $3' +
    "), " +
    "priced_logs AS (" +
    'SELECT b."apiKeyId", b.p, b.c, b.cr, b.cw, ' +
    "GREATEST(0::numeric, b.p - b.cr - b.cw) AS u, " +
    "COALESCE(pe.ri, pm.ri) AS ri, " +
    "COALESCE(pe.ro, pm.ro) AS ro, " +
    "COALESCE(pe.rcr, pm.rcr) AS rcr, " +
    "COALESCE(pe.rcw, pm.rcw) AS rcw, " +
    "(pe.ri IS NOT NULL OR pm.ri IS NOT NULL) AS priced " +
    "FROM base_logs b " +
    `LEFT JOIN price_exact pe ON ${peSliceCond}strpos(b.raw_model, '/') > 1 AND pe.k = b.raw_model ` +
    `LEFT JOIN price_model pm ON ${pmSliceCond}pe.ri IS NULL AND b.raw_model <> '' AND pm.k = CASE ` +
    "WHEN strpos(b.raw_model, '/') > 1 THEN substr(b.raw_model, strpos(b.raw_model, '/') + 1) " +
    "ELSE b.raw_model END" +
    "), " +
    "calc AS (" +
    'SELECT "apiKeyId", priced, p, c, cr, cw, ' +
    "CASE WHEN priced AND (u * ri + cr * rcr + cw * rcw) > 0 " +
    "THEN DIV(u * ri + cr * rcr + cw * rcw + 999, 1000) ELSE 0::numeric END AS actual_in, " +
    "CASE WHEN priced AND ((u + cr + cw) * ri) > 0 " +
    "THEN DIV((u + cr + cw) * ri + 999, 1000) ELSE 0::numeric END AS base_in, " +
    "CASE WHEN priced AND (c * ro) > 0 " +
    "THEN DIV(c * ro + 999, 1000) ELSE 0::numeric END AS out_cost " +
    "FROM priced_logs" +
    ") " +
    'SELECT "apiKeyId" AS "apiKeyId", ' +
    'COUNT(*)::int AS "callCount", ' +
    'COUNT(*) FILTER (WHERE priced)::int AS "pricedCalls", ' +
    'COUNT(*) FILTER (WHERE NOT priced)::int AS "unpricedCalls", ' +
    'SUM(p)::bigint AS "promptTokens", ' +
    'SUM(c)::bigint AS "completionTokens", ' +
    'SUM(cr)::bigint AS "cachedInputTokens", ' +
    'SUM(cw)::bigint AS "cacheWriteTokens", ' +
    'TRUNC(SUM(actual_in + out_cost))::text AS "costMicroUsd", ' +
    'TRUNC(SUM(GREATEST(0::numeric, base_in - actual_in)))::text AS "cacheSavingsMicroUsd" ' +
    'FROM calc GROUP BY "apiKeyId"'
  );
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

export function assertCostSource(raw?: string): CostAttributionSource {
  const source = raw ?? "gateway";
  if (!(COST_ATTRIBUTION_SOURCES as readonly string[]).includes(source)) {
    invalidRange(`不支持的数据来源：${source}`);
  }
  return source as CostAttributionSource;
}

function addProjectForUser(
  map: Map<number, string[]>,
  uid: number,
  projectId: string | null | undefined,
): void {
  if (!uid || !projectId) return;
  const pid = String(projectId);
  const existing = map.get(uid);
  if (!existing) {
    map.set(uid, [pid]);
    return;
  }
  if (!existing.includes(pid)) {
    existing.push(pid);
  }
}

function calcCoverage(unpricedCalls: number, totalCalls: number): number {
  return totalCalls > 0
    ? Math.round((unpricedCalls / totalCalls) * 1_000_000) / 1_000_000
    : 0;
}

/** 仅当存在 Prompt Cache 命中、写入或节省时在 summary 透出缓存汇总字段（与既有 summary 零破坏兼容）。 */
function buildCacheSummaryFields(gw: GatewayCollectResult): {
  cachedInputTokens?: number;
  cacheHitRate?: number;
  cacheSavingsMicroUsd?: string;
} {
  if (
    gw.totalCachedInputTokens <= 0 &&
    gw.totalCacheWriteTokens <= 0 &&
    gw.totalCacheSavings <= 0n
  ) {
    return {};
  }
  return {
    cachedInputTokens: gw.totalCachedInputTokens,
    cacheHitRate: calcCacheHitRate(
      gw.totalCachedInputTokens,
      gw.totalPromptTokens,
    ),
    cacheSavingsMicroUsd: gw.totalCacheSavings.toString(),
  };
}

function emptySummary(includeReconcile = false): CostAttributionSummary {
  return {
    totalCostMicroUsd: "0",
    totalCalls: 0,
    unpricedCalls: 0,
    unpricedCoverage: 0,
    amountIsLowerBound: false,
    ...(includeReconcile
      ? {
          totalAgentStepCostMicroUsd: "0",
          agentStepCostUsd: 0,
          reconciliationDeltaMicroUsd: "0",
          reconciliationDeltaUsd: 0,
        }
      : {}),
  };
}

/**
 * W16-10 / W41 Slice D：查询时归因的企业级成本分摊聚合。
 *
 * 关联链与分摊规则：
 *   · `llm_gateway_call_logs.apiKeyId` → `api_keys.id` → `api_keys.userId` → `users`；
 *   · `groupBy=team`：按 `users.department`（trim 后非空串，缺失归 `unassigned` / 「未分组」）归因；
 *   · `groupBy=project`：用户属于 N > 1 个项目时按 `1 / N` 等额拆分成本与 token（余数确定性分配，
 *     总量零漂移），未加入项目时回退 `tasks.ownerUserId` 关联项目；
 *   · 点时定价：按每条调用的 `createdAt` 选取 `effectiveFrom <= createdAt` 的最新单价；
 *   · `source=both | agent_step`：与 `agent_steps.costMicroUsd` 并排对账。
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

  /** 全量（不分页）归因结果，供月度快照服务持久化复用。 */
  async collectAll(query: CostAttributionQuery): Promise<{
    items: CostAttributionItem[];
    summary: CostAttributionSummary;
  }> {
    return this.collect(query);
  }

  /** `GET /api/cost-attribution/export`：同筛选的全量分组 CSV（UTF-8 BOM）。 */
  async exportCsv(query: CostAttributionQuery): Promise<string> {
    const source = assertCostSource(query?.source);
    const { items } = await this.collect(query);
    const withReconcile = source !== "gateway";
    const lines = [
      toCsvRow(withReconcile ? CSV_HEADER_RECONCILE : CSV_HEADER),
      ...items.map((item) =>
        toCsvRow(
          withReconcile
            ? [
                item.key,
                item.label,
                item.calls,
                item.promptTokens,
                item.completionTokens,
                item.costMicroUsd,
                item.pricedCalls,
                item.unpricedCalls,
                item.agentStepCostMicroUsd ?? "0",
                item.agentStepCostUsd ?? 0,
                item.reconciliationDeltaMicroUsd ?? "0",
                item.reconciliationDeltaUsd ?? 0,
              ]
            : [
                item.key,
                item.label,
                item.calls,
                item.promptTokens,
                item.completionTokens,
                item.costMicroUsd,
                item.pricedCalls,
                item.unpricedCalls,
              ],
        ),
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

  private async loadCallLogs(
    window: CostAttributionWindow,
    prices: PriceBook,
  ): Promise<{
    ok: boolean;
    mode: "aggregated" | "batched";
    rows: Array<CallLogRow | AggregatedCallLogRow>;
    useCacheColumns?: boolean;
  }> {
    const plan = buildSqlPricePlan(prices, window);
    if (plan.canAggregateInSql) {
      const multiSlice = plan.slices.length > 1;
      const baseParams: unknown[] = ["ok", window.from, window.to];
      if (multiSlice) {
        baseParams.push(
          JSON.stringify(
            plan.slices.map((s) => ({
              slice_idx: s.idx,
              from_ts: s.fromIso,
              to_ts: s.toIso,
              to_inc: s.toInc,
            })),
          ),
        );
      }
      baseParams.push(
        JSON.stringify(plan.exactPrices),
        JSON.stringify(plan.modelPrices),
      );

      const withCache = await this.tryQuery<CallLogRow | AggregatedCallLogRow>(
        buildAggregatedCallLogsSql(multiSlice, true),
        baseParams,
      );
      if (withCache.ok) {
        return { ok: true, mode: "aggregated", rows: withCache.rows };
      }
      // 旧库尚未执行迁移 1790000000408 时降级跳过缓存列，仍保留 SQL 聚合与精确计价。
      const legacy = await this.tryQuery<CallLogRow | AggregatedCallLogRow>(
        buildAggregatedCallLogsSql(multiSlice, false),
        baseParams,
      );
      return { ok: legacy.ok, mode: "aggregated", rows: legacy.rows };
    }

    // 阶梯定价或超多版本切分场景：按 (createdAt, id) 有界分批拉取，去掉无用列，避免一次性撑爆堆内存。
    const firstBatch = await this.loadCallLogsBatch(window, null, true);
    if (firstBatch.ok) {
      return {
        ok: true,
        mode: "batched",
        rows: firstBatch.rows,
        useCacheColumns: true,
      };
    }
    const legacyBatch = await this.loadCallLogsBatch(window, null, false);
    return {
      ok: legacyBatch.ok,
      mode: "batched",
      rows: legacyBatch.rows,
      useCacheColumns: false,
    };
  }

  private async loadCallLogsBatch(
    window: CostAttributionWindow,
    cursor: { createdAt: Date | string; id: string } | null,
    withCacheColumns: boolean,
  ): Promise<QueryResult<CallLogRow>> {
    const columns = withCacheColumns
      ? '"id", "apiKeyId", "modelResolved", "promptTokens", "completionTokens", ' +
        '"cachedInputTokens", "cacheWriteTokens", "createdAt"'
      : '"id", "apiKeyId", "modelResolved", "promptTokens", "completionTokens", "createdAt"';

    if (!cursor) {
      return this.tryQuery<CallLogRow>(
        `SELECT ${columns} FROM "llm_gateway_call_logs" ` +
          'WHERE status = $1 AND "createdAt" >= $2 AND "createdAt" <= $3 ' +
          'ORDER BY "createdAt" ASC, "id" ASC LIMIT $4',
        ["ok", window.from, window.to, CALL_LOG_STREAM_BATCH_SIZE],
      );
    }

    return this.tryQuery<CallLogRow>(
      `SELECT ${columns} FROM "llm_gateway_call_logs" ` +
        'WHERE status = $1 AND ("createdAt" > $2 OR ("createdAt" = $2 AND "id" > $3)) ' +
        'AND "createdAt" <= $4 ' +
        'ORDER BY "createdAt" ASC, "id" ASC LIMIT $5',
      [
        "ok",
        cursor.createdAt,
        cursor.id,
        window.to,
        CALL_LOG_STREAM_BATCH_SIZE,
      ],
    );
  }

  private async loadUsers(
    needDepartment: boolean,
  ): Promise<QueryResult<UserRow>> {
    if (!needDepartment) {
      return this.tryQuery<UserRow>('SELECT "id", "username" FROM "users"');
    }
    const withDept = await this.tryQuery<UserRow>(
      'SELECT "id", "username", "department" FROM "users"',
    );
    if (withDept.ok) return withDept;
    // 旧库尚未执行迁移 1790000000378 时降级读取用户名，不因缺 department 列丢失员工维。
    return this.tryQuery<UserRow>('SELECT "id", "username" FROM "users"');
  }

  private async loadRelations(
    groupBy: CostAttributionGroupBy,
    needApiKeys = true,
  ): Promise<LoadedRelations> {
    // PERF-01：仅 groupBy=project 扫描 projects / project_members / tasks；
    // tasks 使用 SELECT DISTINCT 去重并移除数据库排序，改在内存仅对多项目用户排序。
    const needProjects = groupBy === "project";
    const needDepartment = groupBy === "team";

    const [apiKeys, users, projects, members, tasks] = await Promise.all([
      needApiKeys
        ? this.tryQuery<ApiKeyRow>('SELECT "id", "userId" FROM "api_keys"')
        : Promise.resolve<QueryResult<ApiKeyRow>>({ rows: [], ok: true }),
      this.loadUsers(needDepartment),
      needProjects
        ? this.tryQuery<ProjectRow>('SELECT "id", "name" FROM "projects"')
        : Promise.resolve<QueryResult<ProjectRow>>({ rows: [], ok: true }),
      needProjects
        ? this.tryQuery<MemberRow>(
            'SELECT "projectId", "userId" FROM "project_members" ORDER BY "projectId" ASC',
          )
        : Promise.resolve<QueryResult<MemberRow>>({ rows: [], ok: true }),
      needProjects
        ? this.tryQuery<TaskOwnerRow>(
            'SELECT DISTINCT "ownerUserId", "projectId" FROM "tasks" ' +
              'WHERE "ownerUserId" IS NOT NULL AND "projectId" IS NOT NULL',
          )
        : Promise.resolve<QueryResult<TaskOwnerRow>>({ rows: [], ok: true }),
    ]);

    const keyById = new Map<number, ApiKeyRow>();
    for (const row of apiKeys.rows) keyById.set(asInt(row.id), row);

    const usernameById = new Map<number, string>();
    const userIdByUsername = new Map<string, number>();
    const departmentByUserId = new Map<number, string>();
    for (const row of users.rows) {
      const uid = asInt(row.id);
      const uname = String(row.username);
      usernameById.set(uid, uname);
      if (uname) userIdByUsername.set(uname, uid);
      if (typeof row.department === "string" && row.department.trim()) {
        departmentByUserId.set(uid, row.department.trim());
      }
    }

    const projectNameById = new Map<string, string>();
    for (const row of projects.rows) {
      projectNameById.set(String(row.id), String(row.name));
    }

    const projectsByUserId = new Map<number, string[]>();
    for (const row of members.rows) {
      addProjectForUser(projectsByUserId, asInt(row.userId), row.projectId);
    }

    const taskProjectsByUserId = new Map<number, string[]>();
    for (const row of tasks.rows) {
      addProjectForUser(
        taskProjectsByUserId,
        asInt(row.ownerUserId),
        row.projectId,
      );
    }
    for (const pids of taskProjectsByUserId.values()) {
      if (pids.length > 1) {
        pids.sort((a, b) => a.localeCompare(b));
      }
    }

    return {
      apiKeysOk: apiKeys.ok,
      keyById,
      lookup: {
        usernameById,
        userIdByUsername,
        departmentByUserId,
        projectNameById,
        projectsByUserId,
        taskProjectsByUserId,
      },
    };
  }

  private async loadPrices(): Promise<PriceBook> {
    const book = createPriceBook();
    // 优先读 model_prices（保留完整 effectiveFrom 历史版本以支持点时查价）；
    // 与 system_configs 并行查询，合并时严格保持 model_prices > system_configs > DEFAULT_MODEL_PRICES 优先级。
    const [priceTable, configRows] = await Promise.all([
      this.tryQuery<Record<string, unknown>>(
        'SELECT * FROM "model_prices" ORDER BY "effectiveFrom" DESC LIMIT 10000',
      ),
      this.tryQuery<ConfigRow>(
        'SELECT "key", "value" FROM "system_configs" WHERE "key" IN ($1, $2)',
        [...MODEL_PRICES_CONFIG_KEYS],
      ),
    ]);
    if (priceTable.ok) {
      loadModelPriceRows(priceTable.rows, book);
    }
    if (configRows.ok) {
      mergeConfigPrices(book, configRows.rows);
    }
    for (const [model, price] of Object.entries(DEFAULT_MODEL_PRICES)) {
      if (!book.byModel.has(model)) book.byModel.set(model, price);
    }
    return book;
  }

  private createGatewayAccumulator(
    groupBy: CostAttributionGroupBy,
    relations: LoadedRelations,
    prices: PriceBook,
  ) {
    const { apiKeysOk, keyById, lookup } = relations;
    const buckets = new Map<string, CostAttributionAccumulator>();
    let totalCost = 0n;
    let totalCacheSavings = 0n;
    let totalPromptTokens = 0;
    let totalCachedInputTokens = 0;
    let totalCacheWriteTokens = 0;
    let totalCalls = 0;
    let totalUnpricedCalls = 0;

    const addBucket = (
      key: string,
      label: string,
      callCount: number,
      pricedCalls: number,
      unpricedCalls: number,
      promptTokens: number,
      completionTokens: number,
      cachedInputTokens: number,
      cacheWriteTokens: number,
      costMicroUsd: bigint,
      cacheSavingsMicroUsd: bigint,
    ) => {
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          key,
          label,
          calls: 0,
          promptTokens: 0,
          completionTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          costMicroUsd: 0n,
          cacheSavingsMicroUsd: 0n,
          pricedCalls: 0,
          unpricedCalls: 0,
        };
        buckets.set(key, bucket);
      }
      bucket.calls += callCount;
      bucket.promptTokens += promptTokens;
      bucket.completionTokens += completionTokens;
      bucket.cachedInputTokens += cachedInputTokens;
      bucket.cacheWriteTokens += cacheWriteTokens;
      bucket.costMicroUsd += costMicroUsd;
      bucket.cacheSavingsMicroUsd += cacheSavingsMicroUsd;
      bucket.pricedCalls += pricedCalls;
      bucket.unpricedCalls += unpricedCalls;
    };

    const recordContribution = (
      apiKeyId: number,
      callCount: number,
      pricedCalls: number,
      unpricedCalls: number,
      promptTokens: number,
      completionTokens: number,
      cachedInputTokens: number,
      cacheWriteTokens: number,
      costMicroUsd: bigint,
      cacheSavingsMicroUsd: bigint,
    ) => {
      if (callCount <= 0) return;
      const apiKey = keyById.get(apiKeyId);
      const userId = apiKeysOk && apiKey ? asInt(apiKey.userId) : 0;

      totalCalls += callCount;
      totalUnpricedCalls += unpricedCalls;
      totalCost += costMicroUsd;
      totalCacheSavings += cacheSavingsMicroUsd;
      totalPromptTokens += promptTokens;
      totalCachedInputTokens += cachedInputTokens;
      totalCacheWriteTokens += cacheWriteTokens;

      if (!apiKeysOk) {
        // api_keys 缺失：所有维度安全降级为按 apiKeyId 分组。
        const fallbackKey = `apiKey:${apiKeyId}`;
        addBucket(
          fallbackKey,
          fallbackKey,
          callCount,
          pricedCalls,
          unpricedCalls,
          promptTokens,
          completionTokens,
          cachedInputTokens,
          cacheWriteTokens,
          costMicroUsd,
          cacheSavingsMicroUsd,
        );
        return;
      }

      if (groupBy === "project") {
        const projectIds =
          (userId ? lookup.projectsByUserId.get(userId) : undefined) ??
          (userId ? lookup.taskProjectsByUserId.get(userId) : undefined) ??
          [];
        if (projectIds.length === 0) {
          addBucket(
            UNASSIGNED_KEY,
            UNASSIGNED_PROJECT_LABEL,
            callCount,
            pricedCalls,
            unpricedCalls,
            promptTokens,
            completionTokens,
            cachedInputTokens,
            cacheWriteTokens,
            costMicroUsd,
            cacheSavingsMicroUsd,
          );
        } else if (projectIds.length === 1) {
          const pid = projectIds[0];
          addBucket(
            pid,
            lookup.projectNameById.get(pid) || UNASSIGNED_PROJECT_LABEL,
            callCount,
            pricedCalls,
            unpricedCalls,
            promptTokens,
            completionTokens,
            cachedInputTokens,
            cacheWriteTokens,
            costMicroUsd,
            cacheSavingsMicroUsd,
          );
        } else {
          // W41 D-1 / W47-2：用户属于 N > 1 个项目时，按 1/N 等额拆分成本、缓存节省与 token（总量严格守恒）。
          const costShares = splitBigIntEqually(
            costMicroUsd,
            projectIds.length,
          );
          const savingsShares = splitBigIntEqually(
            cacheSavingsMicroUsd,
            projectIds.length,
          );
          const promptShares = splitIntEqually(promptTokens, projectIds.length);
          const completionShares = splitIntEqually(
            completionTokens,
            projectIds.length,
          );
          const cachedShares = splitIntEqually(
            cachedInputTokens,
            projectIds.length,
          );
          const cacheWriteShares = splitIntEqually(
            cacheWriteTokens,
            projectIds.length,
          );
          for (let i = 0; i < projectIds.length; i++) {
            const pid = projectIds[i];
            addBucket(
              pid,
              lookup.projectNameById.get(pid) || UNASSIGNED_PROJECT_LABEL,
              callCount,
              pricedCalls,
              unpricedCalls,
              promptShares[i],
              completionShares[i],
              cachedShares[i],
              cacheWriteShares[i],
              costShares[i],
              savingsShares[i],
            );
          }
        }
        return;
      }

      if (groupBy === "team") {
        // W41 D-1：团队维度按 users.department 真实部门归因，缺省归未分组。
        const dept = userId ? lookup.departmentByUserId.get(userId) : undefined;
        addBucket(
          `team:${dept ?? UNASSIGNED_KEY}`,
          dept || UNASSIGNED_GROUP_LABEL,
          callCount,
          pricedCalls,
          unpricedCalls,
          promptTokens,
          completionTokens,
          cachedInputTokens,
          cacheWriteTokens,
          costMicroUsd,
          cacheSavingsMicroUsd,
        );
        return;
      }

      addBucket(
        userId ? `user:${userId}` : `apiKey:${apiKeyId}`,
        (userId && lookup.usernameById.get(userId)) || UNASSIGNED_GROUP_LABEL,
        callCount,
        pricedCalls,
        unpricedCalls,
        promptTokens,
        completionTokens,
        cachedInputTokens,
        cacheWriteTokens,
        costMicroUsd,
        cacheSavingsMicroUsd,
      );
    };

    const ingestRows = (
      rows: readonly (CallLogRow | AggregatedCallLogRow)[],
    ) => {
      for (const row of rows) {
        if (isAggregatedCallLogRow(row)) {
          recordContribution(
            asInt(row.apiKeyId),
            Math.max(0, asInt(row.callCount)),
            Math.max(0, asInt(row.pricedCalls)),
            Math.max(0, asInt(row.unpricedCalls)),
            Math.max(0, asInt(row.promptTokens)),
            Math.max(0, asInt(row.completionTokens)),
            Math.max(0, asInt(row.cachedInputTokens)),
            Math.max(0, asInt(row.cacheWriteTokens)),
            parseNonNegativeBigInt(row.costMicroUsd),
            parseNonNegativeBigInt(row.cacheSavingsMicroUsd),
          );
          continue;
        }

        const apiKeyId = asInt(row.apiKeyId);
        const promptTokens = asInt(row.promptTokens);
        const completionTokens = asInt(row.completionTokens);
        const cachedInputTokens = Math.max(0, asInt(row.cachedInputTokens));
        const cacheWriteTokens = Math.max(0, asInt(row.cacheWriteTokens));
        const reasoningTokens = Math.max(0, asInt(row.reasoningTokens));
        const price = lookupModelPrice(
          prices,
          row.modelResolved,
          row.createdAt,
        );
        const detailed = computeDetailedCallCostMicroUsd(
          {
            promptTokens,
            completionTokens,
            cachedInputTokens,
            cacheWriteTokens,
            reasoningTokens,
          },
          price ?? undefined,
        );
        const priced = detailed !== null;
        recordContribution(
          apiKeyId,
          1,
          priced ? 1 : 0,
          priced ? 0 : 1,
          promptTokens,
          completionTokens,
          cachedInputTokens,
          cacheWriteTokens,
          detailed?.costMicroUsd ?? 0n,
          detailed?.cacheSavingsMicroUsd ?? 0n,
        );
      }
    };

    const finish = (ok: boolean): GatewayCollectResult => ({
      ok,
      buckets,
      totalCost,
      totalCacheSavings,
      totalPromptTokens,
      totalCachedInputTokens,
      totalCacheWriteTokens,
      totalCalls,
      unpricedCalls: totalUnpricedCalls,
    });

    return { ingestRows, finish };
  }

  private async collectGatewayLogs(
    window: CostAttributionWindow,
    groupBy: CostAttributionGroupBy,
    relations: LoadedRelations,
    prices: PriceBook,
  ): Promise<GatewayCollectResult> {
    const acc = this.createGatewayAccumulator(groupBy, relations, prices);
    const loaded = await this.loadCallLogs(window, prices);
    if (!loaded.ok) {
      return acc.finish(false);
    }

    acc.ingestRows(loaded.rows);

    if (
      loaded.mode === "batched" &&
      loaded.rows.length === CALL_LOG_STREAM_BATCH_SIZE
    ) {
      let currentBatch = loaded.rows as CallLogRow[];
      const useCacheCols = loaded.useCacheColumns ?? true;
      while (currentBatch.length === CALL_LOG_STREAM_BATCH_SIZE) {
        const last = currentBatch[currentBatch.length - 1];
        if (!last?.id || !last.createdAt) break;
        const next = await this.loadCallLogsBatch(
          window,
          { createdAt: last.createdAt, id: last.id },
          useCacheCols,
        );
        if (!next.ok || next.rows.length === 0) break;
        acc.ingestRows(next.rows);
        currentBatch = next.rows;
      }
    }

    return acc.finish(true);
  }

  private buildAgentStepOnlyResult(
    stepBuckets: ReadonlyMap<string, AgentStepBucket>,
    totalCostMicroUsd: bigint,
    totalSteps: number,
  ): { items: CostAttributionItem[]; summary: CostAttributionSummary } {
    const items: CostAttributionItem[] = [...stepBuckets.values()]
      .sort((a, b) =>
        a.costMicroUsd === b.costMicroUsd
          ? a.key.localeCompare(b.key)
          : a.costMicroUsd > b.costMicroUsd
            ? -1
            : 1,
      )
      .map((b) => ({
        key: b.key,
        label: b.label,
        calls: b.stepCount,
        promptTokens: b.tokensIn,
        completionTokens: b.tokensOut,
        costMicroUsd: b.costMicroUsd.toString(),
        pricedCalls: b.stepCount,
        unpricedCalls: 0,
        agentStepCostMicroUsd: b.costMicroUsd.toString(),
        agentStepCostUsd: microUsdToUsd(b.costMicroUsd),
        reconciliationDeltaMicroUsd: "0",
        reconciliationDeltaUsd: 0,
        agentStepCount: b.stepCount,
      }));

    return {
      items,
      summary: {
        totalCostMicroUsd: totalCostMicroUsd.toString(),
        totalCalls: totalSteps,
        unpricedCalls: 0,
        unpricedCoverage: 0,
        amountIsLowerBound: false,
        totalAgentStepCostMicroUsd: totalCostMicroUsd.toString(),
        agentStepCostUsd: microUsdToUsd(totalCostMicroUsd),
        reconciliationDeltaMicroUsd: "0",
        reconciliationDeltaUsd: 0,
      },
    };
  }

  private mergeGatewayAndAgentSteps(
    gw: GatewayCollectResult,
    stepBuckets: ReadonlyMap<string, AgentStepBucket>,
    totalStepCost: bigint,
  ): { items: CostAttributionItem[]; summary: CostAttributionSummary } {
    const keys = new Set<string>([...gw.buckets.keys(), ...stepBuckets.keys()]);
    const rows: Array<{
      item: CostAttributionItem;
      gwCost: bigint;
      stepCost: bigint;
    }> = [];

    for (const key of keys) {
      const g = gw.buckets.get(key);
      const s = stepBuckets.get(key);
      const gwCost = g ? g.costMicroUsd : 0n;
      const stepCost = s ? s.costMicroUsd : 0n;
      const delta = gwCost - stepCost;
      rows.push({
        gwCost,
        stepCost,
        item: {
          key,
          label: g?.label ?? s?.label ?? UNASSIGNED_GROUP_LABEL,
          calls: g?.calls ?? 0,
          promptTokens: g?.promptTokens ?? 0,
          completionTokens: g?.completionTokens ?? 0,
          costMicroUsd: gwCost.toString(),
          pricedCalls: g?.pricedCalls ?? 0,
          unpricedCalls: g?.unpricedCalls ?? 0,
          cachedInputTokens: g?.cachedInputTokens ?? 0,
          cacheHitRate: calcCacheHitRate(
            g?.cachedInputTokens ?? 0,
            g?.promptTokens ?? 0,
          ),
          cacheSavingsMicroUsd: (g?.cacheSavingsMicroUsd ?? 0n).toString(),
          agentStepCostMicroUsd: stepCost.toString(),
          agentStepCostUsd: microUsdToUsd(stepCost),
          reconciliationDeltaMicroUsd: delta.toString(),
          reconciliationDeltaUsd: microUsdToUsd(delta),
          agentStepCount: s?.stepCount ?? 0,
        },
      });
    }

    rows.sort((a, b) => {
      if (a.gwCost !== b.gwCost) return a.gwCost > b.gwCost ? -1 : 1;
      if (a.stepCost !== b.stepCost) return a.stepCost > b.stepCost ? -1 : 1;
      return a.item.key.localeCompare(b.item.key);
    });

    const totalDelta = gw.totalCost - totalStepCost;
    return {
      items: rows.map((r) => r.item),
      summary: {
        totalCostMicroUsd: gw.totalCost.toString(),
        totalCalls: gw.totalCalls,
        unpricedCalls: gw.unpricedCalls,
        unpricedCoverage: calcCoverage(gw.unpricedCalls, gw.totalCalls),
        amountIsLowerBound: gw.unpricedCalls > 0,
        ...buildCacheSummaryFields(gw),
        totalAgentStepCostMicroUsd: totalStepCost.toString(),
        agentStepCostUsd: microUsdToUsd(totalStepCost),
        reconciliationDeltaMicroUsd: totalDelta.toString(),
        reconciliationDeltaUsd: microUsdToUsd(totalDelta),
      },
    };
  }

  private async collect(query: CostAttributionQuery): Promise<{
    items: CostAttributionItem[];
    summary: CostAttributionSummary;
  }> {
    const groupBy = assertCostGroupBy(query?.groupBy);
    const source = assertCostSource(query?.source);
    const window = parseCostAttributionWindow(query?.from, query?.to);

    if (source === "agent_step") {
      // PERF-01：关系查询与 agent_steps 会话聚合查询并行执行。
      const [relations, stepRaw] = await Promise.all([
        this.loadRelations(groupBy, false),
        queryAgentStepSessionRows(
          this.dataSource,
          window,
          groupBy,
          this.logger,
        ),
      ]);
      const stepResult = aggregateAgentStepRows(
        stepRaw,
        groupBy,
        relations.lookup,
      );
      if (stepResult.buckets.size === 0) {
        return { items: [], summary: emptySummary(true) };
      }
      return this.buildAgentStepOnlyResult(
        stepResult.buckets,
        stepResult.totalCostMicroUsd,
        stepResult.totalSteps,
      );
    }

    // PERF-01：source=both 时立即启动 agent_steps 聚合查询，与关系/价目及网关日志查询全并行。
    const stepRawPromise =
      source === "both"
        ? queryAgentStepSessionRows(
            this.dataSource,
            window,
            groupBy,
            this.logger,
          )
        : null;

    const [relations, prices] = await Promise.all([
      this.loadRelations(groupBy, true),
      this.loadPrices(),
    ]);

    if (source === "both" && stepRawPromise) {
      const [gw, stepRaw] = await Promise.all([
        this.collectGatewayLogs(window, groupBy, relations, prices),
        stepRawPromise,
      ]);
      const stepResult = aggregateAgentStepRows(
        stepRaw,
        groupBy,
        relations.lookup,
      );
      if (gw.buckets.size === 0 && stepResult.buckets.size === 0) {
        return { items: [], summary: emptySummary(true) };
      }
      return this.mergeGatewayAndAgentSteps(
        gw,
        stepResult.buckets,
        stepResult.totalCostMicroUsd,
      );
    }

    const gw = await this.collectGatewayLogs(
      window,
      groupBy,
      relations,
      prices,
    );
    if (!gw.ok || gw.totalCalls === 0) {
      return { items: [], summary: emptySummary(false) };
    }

    const items: CostAttributionItem[] = [...gw.buckets.values()]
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
        cachedInputTokens: bucket.cachedInputTokens,
        cacheHitRate: calcCacheHitRate(
          bucket.cachedInputTokens,
          bucket.promptTokens,
        ),
        cacheSavingsMicroUsd: bucket.cacheSavingsMicroUsd.toString(),
      }));

    return {
      items,
      summary: {
        totalCostMicroUsd: gw.totalCost.toString(),
        totalCalls: gw.totalCalls,
        unpricedCalls: gw.unpricedCalls,
        unpricedCoverage: calcCoverage(gw.unpricedCalls, gw.totalCalls),
        amountIsLowerBound: gw.unpricedCalls > 0,
        ...buildCacheSummaryFields(gw),
      },
    };
  }
}
