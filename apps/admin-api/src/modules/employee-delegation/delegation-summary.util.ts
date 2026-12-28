import { In, type Repository, type SelectQueryBuilder } from "typeorm";

import type {
  DelegationStatus,
  EmployeeDelegation,
} from "./entities/employee-delegation.entity";

/**
 * 委派汇总（X-6 fan-in 只读聚合）形状，与 DTO `DelegationSummaryDto` 同构。
 * 无新表：汇总值由既有委派行实时计算。
 */
export interface DelegationSummary {
  total: number;
  statusCounts: Record<DelegationStatus, number>;
  lastCompletedAt: Date | null;
}

/** 五态计数空壳：无条目时各状态键为 0。 */
export function emptyDelegationSummary(): DelegationSummary {
  return {
    total: 0,
    statusCounts: {
      pending: 0,
      accepted: 0,
      completed: 0,
      rejected: 0,
      cancelled: 0,
    },
    lastCompletedAt: null,
  };
}

/** 从一组委派行计算汇总：总数 / 五态计数 / 最近完成时间。 */
export function summarizeDelegations(
  rows: Pick<EmployeeDelegation, "status" | "decidedAt">[],
): DelegationSummary {
  const summary = emptyDelegationSummary();
  for (const row of rows) {
    summary.statusCounts[row.status] += 1;
    if (row.status === "completed" && row.decidedAt) {
      if (!summary.lastCompletedAt || row.decidedAt > summary.lastCompletedAt) {
        summary.lastCompletedAt = row.decidedAt;
      }
    }
  }
  summary.total = rows.length;
  return summary;
}

/**
 * 按列表同一 WHERE（过滤 + 可见性）聚合顶层汇总：总数 / 五态计数 / 最近完成时间。
 * 克隆 QB 做分组查询，避免把分页 skip/take 带进聚合。
 */
export async function summarizeList(
  qb: SelectQueryBuilder<EmployeeDelegation>,
): Promise<DelegationSummary> {
  const agg = await qb
    .clone()
    .select("d.status", "status")
    .addSelect("COUNT(*)", "total")
    .addSelect(
      "MAX(CASE WHEN d.status = 'completed' THEN d.decidedAt END)",
      "lastCompletedAt",
    )
    .groupBy("d.status")
    .getRawMany<{
      status: DelegationStatus;
      total: string;
      lastCompletedAt: Date | null;
    }>();

  const summary = emptyDelegationSummary();
  for (const row of agg) {
    const count = Number(row.total) || 0;
    summary.statusCounts[row.status] = count;
    summary.total += count;
    if (row.status === "completed" && row.lastCompletedAt) {
      if (
        !summary.lastCompletedAt ||
        row.lastCompletedAt > summary.lastCompletedAt
      ) {
        summary.lastCompletedAt = row.lastCompletedAt;
      }
    }
  }
  return summary;
}

/** 列表行挂载点：带 id 与子单汇总字段。 */
export interface SummarizableRow {
  id: string;
  childSummary: DelegationSummary | null;
}

/**
 * 为当前页每一行挂上其直接子单汇总（X-6）；无子单的行 childSummary 为 null。
 * 子单查询按页内行 id 批量取一次，避免逐行 N+1。
 */
export async function attachChildSummaries(
  repo: Repository<EmployeeDelegation>,
  rows: SummarizableRow[],
): Promise<void> {
  const parentIds = [...new Set(rows.map((r) => r.id))];
  if (parentIds.length === 0) return;
  const children = await repo.find({
    where: { parentDelegationId: In(parentIds) },
  });
  const byParent = new Map<string, EmployeeDelegation[]>();
  for (const child of children) {
    if (!child.parentDelegationId) continue;
    const list = byParent.get(child.parentDelegationId) ?? [];
    list.push(child);
    byParent.set(child.parentDelegationId, list);
  }
  for (const row of rows) {
    const kids = byParent.get(row.id) ?? [];
    row.childSummary = kids.length > 0 ? summarizeDelegations(kids) : null;
  }
}
