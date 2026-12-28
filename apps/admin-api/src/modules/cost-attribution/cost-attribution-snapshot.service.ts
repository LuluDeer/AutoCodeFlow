import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { invalidRange } from "./cost-attribution.errors";
import {
  assertCostGroupBy,
  CostAttributionService,
} from "./cost-attribution.service";
import {
  COST_ATTRIBUTION_GROUP_BY,
  type CostAttributionGroupBy,
  type CostAttributionSnapshotPayload,
  type CostAttributionSnapshotRecord,
} from "./cost-attribution.types";

const PERIOD_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DEFAULT_SNAPSHOT_LIMIT = 36;
const MAX_SNAPSHOT_LIMIT = 120;

interface SnapshotDbRow {
  id: string;
  periodMonth: string;
  groupBy: string;
  payload: unknown;
  amountIsLowerBound: boolean;
  createdAt: Date | string;
}

/** 校验并归一化月度账期字符串（严格 `YYYY-MM`）。 */
export function assertPeriodMonth(raw: string | undefined | null): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!PERIOD_MONTH_RE.test(trimmed)) {
    throw invalidRange(`非法月度账期（应为 YYYY-MM）：${String(raw ?? "")}`);
  }
  return trimmed;
}

/** 计算给定 `YYYY-MM` 自然月的 UTC 闭区间 `[月初 00:00:00.000Z, 月末 23:59:59.999Z]`。 */
export function periodMonthWindow(periodMonth: string): {
  from: string;
  to: string;
} {
  const valid = assertPeriodMonth(periodMonth);
  const match = PERIOD_MONTH_RE.exec(valid)!;
  const year = Number(match[1]);
  const month = Number(match[2]); // 1..12
  const start = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0) - 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

/** 计算给定时刻的前一个自然月（UTC），例如 `2026-01-01` → `2025-12`。 */
export function previousPeriodMonth(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth(); // 0..11
  if (month === 0) return `${year - 1}-12`;
  return `${year}-${String(month).padStart(2, "0")}`;
}

function normalizeSnapshotRow(
  row: SnapshotDbRow,
): CostAttributionSnapshotRecord {
  let payload: CostAttributionSnapshotPayload;
  if (typeof row.payload === "string") {
    payload = JSON.parse(row.payload) as CostAttributionSnapshotPayload;
  } else {
    payload = row.payload as CostAttributionSnapshotPayload;
  }
  const createdAt =
    row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : String(row.createdAt ?? "");
  return {
    id: String(row.id),
    periodMonth: String(row.periodMonth),
    groupBy: row.groupBy as CostAttributionGroupBy,
    payload,
    amountIsLowerBound: Boolean(row.amountIsLowerBound),
    createdAt,
  };
}

/**
 * W41 D-3：月度成本分摊冻结快照服务。
 *
 * - 每月 1 日 03:00（仅 cron Leader 实例执行）自动冻结上一自然月的 `project` /
 *   `team` / `employee` 三维度报表（含网关成本与 Agent 步骤对账数据）；
 * - 同时提供管理员手工按月生成 / 刷新快照与历史列表查询能力。
 */
@Injectable()
export class CostAttributionSnapshotService {
  private readonly logger = new Logger(CostAttributionSnapshotService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly attributionService: CostAttributionService,
    // ARCH-31 §5：多实例下 @Cron 维护任务仅 cron Leader 执行
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
  ) {}

  // 账期窗口与 previousPeriodMonth 均按 UTC 自然月定义，cron 显式钉 UTC，
  // 避免服务器本地时区（如 UTC+8 的 03:00 = 前一日 19:00 UTC）把上月算成上上月。
  @Cron("0 3 1 * *", { timeZone: "UTC" })
  async handleMonthlySnapshot(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    const periodMonth = previousPeriodMonth(new Date());
    try {
      const generated = await this.generateForMonth(periodMonth);
      this.logger.log(
        `[cost-attribution] monthly snapshots generated for ${periodMonth} (${generated.length} dimensions)`,
      );
    } catch (err: unknown) {
      this.logger.error(
        `[cost-attribution] monthly snapshot failed for ${periodMonth}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /** 计算并持久化指定月份（`YYYY-MM`）的冻结快照（支持全量三维度或单一维度）。 */
  async generateForMonth(
    rawPeriodMonth: string,
    rawGroupBy?: string,
  ): Promise<CostAttributionSnapshotRecord[]> {
    const periodMonth = assertPeriodMonth(rawPeriodMonth);
    const groups: readonly CostAttributionGroupBy[] = rawGroupBy
      ? [assertCostGroupBy(rawGroupBy)]
      : COST_ATTRIBUTION_GROUP_BY;
    const window = periodMonthWindow(periodMonth);

    const results: CostAttributionSnapshotRecord[] = [];
    for (const groupBy of groups) {
      const collected = await this.attributionService.collectAll({
        groupBy,
        from: window.from,
        to: window.to,
        source: "both",
      });
      const payload: CostAttributionSnapshotPayload = {
        periodMonth,
        groupBy,
        from: window.from,
        to: window.to,
        items: collected.items,
        total: collected.items.length,
        summary: collected.summary,
      };
      const amountIsLowerBound = Boolean(collected.summary.amountIsLowerBound);

      const rows = (await this.dataSource.query(
        'INSERT INTO "cost_attribution_snapshots" ' +
          '("periodMonth", "groupBy", "payload", "amountIsLowerBound") ' +
          "VALUES ($1, $2, $3::jsonb, $4) " +
          'ON CONFLICT ("periodMonth", "groupBy") ' +
          'DO UPDATE SET "payload" = EXCLUDED."payload", ' +
          '"amountIsLowerBound" = EXCLUDED."amountIsLowerBound", ' +
          '"createdAt" = now() ' +
          'RETURNING "id", "periodMonth", "groupBy", "payload", "amountIsLowerBound", "createdAt"',
        [periodMonth, groupBy, JSON.stringify(payload), amountIsLowerBound],
      )) as SnapshotDbRow[];

      if (Array.isArray(rows) && rows[0]) {
        results.push(normalizeSnapshotRow(rows[0]));
      }
    }
    return results;
  }

  /** 查询已冻结的月度快照列表（按账期倒序、维度升序）。 */
  async listSnapshots(query?: {
    periodMonth?: string;
    groupBy?: string;
    limit?: number;
  }): Promise<CostAttributionSnapshotRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (query?.periodMonth && query.periodMonth.trim()) {
      params.push(assertPeriodMonth(query.periodMonth));
      clauses.push(`"periodMonth" = $${params.length}`);
    }
    if (query?.groupBy && query.groupBy.trim()) {
      params.push(assertCostGroupBy(query.groupBy));
      clauses.push(`"groupBy" = $${params.length}`);
    }

    const rawLimit = query?.limit;
    const limit =
      rawLimit !== undefined && Number.isFinite(rawLimit)
        ? Math.min(MAX_SNAPSHOT_LIMIT, Math.max(1, Math.trunc(rawLimit)))
        : DEFAULT_SNAPSHOT_LIMIT;
    params.push(limit);

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")} ` : "";
    try {
      const rows = (await this.dataSource.query(
        'SELECT "id", "periodMonth", "groupBy", "payload", "amountIsLowerBound", "createdAt" ' +
          'FROM "cost_attribution_snapshots" ' +
          `${where}` +
          'ORDER BY "periodMonth" DESC, "groupBy" ASC ' +
          `LIMIT $${params.length}`,
        params,
      )) as SnapshotDbRow[];
      return Array.isArray(rows) ? rows.map(normalizeSnapshotRow) : [];
    } catch (err: unknown) {
      this.logger.warn(
        `[cost-attribution] snapshots read failed (degraded): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }
}
