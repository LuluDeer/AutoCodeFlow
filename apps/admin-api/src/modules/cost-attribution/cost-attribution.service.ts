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
  microUsdToUsd,
  MODEL_PRICES_CONFIG_KEYS,
  type PriceBook,
} from "./cost-attribution.pricing";
import {
  collectAgentStepBuckets,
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

interface CallLogRow {
  apiKeyId: number;
  modelResolved: string | null;
  promptTokens: number;
  completionTokens: number;
  createdAt?: Date | string | null;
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
  buckets: Map<string, CostAttributionAccumulator>;
  totalCost: bigint;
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

  private async loadUsers(): Promise<QueryResult<UserRow>> {
    const withDept = await this.tryQuery<UserRow>(
      'SELECT "id", "username", "department" FROM "users"',
    );
    if (withDept.ok) return withDept;
    // 旧库尚未执行迁移 1790000000378 时降级读取用户名，不因缺 department 列丢失员工维。
    return this.tryQuery<UserRow>('SELECT "id", "username" FROM "users"');
  }

  private async loadRelations(): Promise<LoadedRelations> {
    const [apiKeys, users, projects, members, tasks] = await Promise.all([
      this.tryQuery<ApiKeyRow>(
        'SELECT "id", "userId", "name", "agentRef" FROM "api_keys"',
      ),
      this.loadUsers(),
      this.tryQuery<ProjectRow>('SELECT "id", "name" FROM "projects"'),
      this.tryQuery<MemberRow>(
        'SELECT "projectId", "userId" FROM "project_members" ORDER BY "projectId" ASC',
      ),
      this.tryQuery<TaskOwnerRow>(
        'SELECT "ownerUserId", "projectId" FROM "tasks" ' +
          'WHERE "ownerUserId" IS NOT NULL AND "projectId" IS NOT NULL ' +
          'ORDER BY "projectId" ASC',
      ),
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
    // 表不存在即降级到系统配置 / 内置默认单价表。
    const priceTable = await this.tryQuery<Record<string, unknown>>(
      'SELECT * FROM "model_prices" ORDER BY "effectiveFrom" DESC LIMIT 10000',
    );
    if (priceTable.ok) {
      loadModelPriceRows(priceTable.rows, book);
    }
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

  private aggregateGatewayLogs(
    logRows: readonly CallLogRow[],
    groupBy: CostAttributionGroupBy,
    relations: LoadedRelations,
    prices: PriceBook,
  ): GatewayCollectResult {
    const { apiKeysOk, keyById, lookup } = relations;
    const buckets = new Map<string, CostAttributionAccumulator>();
    let totalCost = 0n;
    let totalCalls = 0;
    let unpricedCalls = 0;

    const addBucket = (
      key: string,
      label: string,
      promptTokens: number,
      completionTokens: number,
      costMicroUsd: bigint,
      priced: boolean,
    ) => {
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
      bucket.promptTokens += promptTokens;
      bucket.completionTokens += completionTokens;
      bucket.costMicroUsd += costMicroUsd;
      if (priced) bucket.pricedCalls += 1;
      else bucket.unpricedCalls += 1;
    };

    for (const log of logRows) {
      const apiKeyId = asInt(log.apiKeyId);
      const apiKey = keyById.get(apiKeyId);
      const userId = apiKeysOk && apiKey ? asInt(apiKey.userId) : 0;
      const promptTokens = asInt(log.promptTokens);
      const completionTokens = asInt(log.completionTokens);
      const price = lookupModelPrice(prices, log.modelResolved, log.createdAt);
      const cost = computeCallCostMicroUsd(
        promptTokens,
        completionTokens,
        price ?? undefined,
      );
      const priced = cost !== null;
      const resolvedCost = cost ?? 0n;

      totalCalls += 1;
      if (!priced) unpricedCalls += 1;
      totalCost += resolvedCost;

      if (!apiKeysOk) {
        // api_keys 缺失：所有维度安全降级为按 apiKeyId 分组。
        const fallbackKey = `apiKey:${apiKeyId}`;
        addBucket(
          fallbackKey,
          fallbackKey,
          promptTokens,
          completionTokens,
          resolvedCost,
          priced,
        );
        continue;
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
            promptTokens,
            completionTokens,
            resolvedCost,
            priced,
          );
        } else if (projectIds.length === 1) {
          const pid = projectIds[0];
          addBucket(
            pid,
            lookup.projectNameById.get(pid) || UNASSIGNED_PROJECT_LABEL,
            promptTokens,
            completionTokens,
            resolvedCost,
            priced,
          );
        } else {
          // W41 D-1：用户属于 N > 1 个项目时，按 1/N 等额拆分成本与 token（总量严格守恒）。
          const costShares = splitBigIntEqually(
            resolvedCost,
            projectIds.length,
          );
          const promptShares = splitIntEqually(promptTokens, projectIds.length);
          const completionShares = splitIntEqually(
            completionTokens,
            projectIds.length,
          );
          for (let i = 0; i < projectIds.length; i++) {
            const pid = projectIds[i];
            addBucket(
              pid,
              lookup.projectNameById.get(pid) || UNASSIGNED_PROJECT_LABEL,
              promptShares[i],
              completionShares[i],
              costShares[i],
              priced,
            );
          }
        }
        continue;
      }

      if (groupBy === "team") {
        // W41 D-1：团队维度按 users.department 真实部门归因，缺省归未分组。
        const dept = userId ? lookup.departmentByUserId.get(userId) : undefined;
        addBucket(
          `team:${dept ?? UNASSIGNED_KEY}`,
          dept || UNASSIGNED_GROUP_LABEL,
          promptTokens,
          completionTokens,
          resolvedCost,
          priced,
        );
        continue;
      }

      addBucket(
        userId ? `user:${userId}` : `apiKey:${apiKeyId}`,
        (userId && lookup.usernameById.get(userId)) || UNASSIGNED_GROUP_LABEL,
        promptTokens,
        completionTokens,
        resolvedCost,
        priced,
      );
    }

    return { buckets, totalCost, totalCalls, unpricedCalls };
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
      const relations = await this.loadRelations();
      const stepResult = await collectAgentStepBuckets(
        this.dataSource,
        window,
        groupBy,
        relations.lookup,
        this.logger,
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

    const logs = await this.tryQuery<CallLogRow>(
      'SELECT "apiKeyId", "modelResolved", "promptTokens", "completionTokens", "createdAt" ' +
        'FROM "llm_gateway_call_logs" ' +
        'WHERE status = $1 AND "createdAt" >= $2 AND "createdAt" <= $3',
      ["ok", window.from, window.to],
    );

    if (source === "gateway" && (!logs.ok || logs.rows.length === 0)) {
      return { items: [], summary: emptySummary(false) };
    }

    const [relations, prices] = await Promise.all([
      this.loadRelations(),
      logs.ok && logs.rows.length > 0
        ? this.loadPrices()
        : Promise.resolve(createPriceBook()),
    ]);

    const gw =
      logs.ok && logs.rows.length > 0
        ? this.aggregateGatewayLogs(logs.rows, groupBy, relations, prices)
        : {
            buckets: new Map<string, CostAttributionAccumulator>(),
            totalCost: 0n,
            totalCalls: 0,
            unpricedCalls: 0,
          };

    if (source === "both") {
      const stepResult = await collectAgentStepBuckets(
        this.dataSource,
        window,
        groupBy,
        relations.lookup,
        this.logger,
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
      }));

    return {
      items,
      summary: {
        totalCostMicroUsd: gw.totalCost.toString(),
        totalCalls: gw.totalCalls,
        unpricedCalls: gw.unpricedCalls,
        unpricedCoverage: calcCoverage(gw.unpricedCalls, gw.totalCalls),
        amountIsLowerBound: gw.unpricedCalls > 0,
      },
    };
  }
}
