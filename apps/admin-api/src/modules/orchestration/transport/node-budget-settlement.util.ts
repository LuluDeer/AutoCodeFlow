/**
 * 节点预算结算的**共享执行面**（QUEUE-02 / QUEUE-03）。
 *
 * 三条终态路径——agent 节点（`AgentNodeCompletionService`）、闸门节点
 * （`finalizeGateNode`）、merge 节点（`MergeDecisionTransportAdapter`）——共用同一套
 * 「读预留 → 用量换算夹上限 → settle 结算 → release 归还余量」的执行顺序与失败留痕，
 * 不再各自实现一份口径。纯函数决策留在 `node-usage-budget.util.ts`；本文件只承载
 * IO 与补偿记录。
 *
 * ## 失败口径（QUEUE-03）
 * settle 与 release 仍是两次独立事务（预算服务不接受外部事务，塞进事务会让
 * 「已被 sweep 回收」把终态回滚），但任一条腿失败都会在 `orchestration_node_run`
 * 的 `input_snapshot.budgetCompensation` 落一条**可检索**的补偿记录（结算/归还
 * 各是否成功、金额、退化原因、失败时刻）。sweep 按「节点已终态但余量未还」定向
 * 回收（见 `sweep/orchestration-budget-reclaim.util.ts` 的补偿候选 SQL），不再
 * 只靠 run 终态兜底。补偿记录写入失败只 `warn`（与既有退钱失败同口径），不回滚
 * 已提交的终态事实。
 */
import type { DataSource } from "typeorm";

import type { OrchBudgetPort } from "../dispatch/employee-lease-budget.port";
import {
  UNKNOWN_NODE_USAGE,
  decideNodeBudgetSettlement,
  parseNodeUsageFacts,
  resolveNodeUsagePricing,
  type NodeBudgetKind,
  type NodeBudgetSettlement,
  type NodeUsageFacts,
  type NodeUsagePricing,
} from "./node-usage-budget.util";
import { SELECT_BUDGET_RESERVED_SQL } from "./transport-support.util";

/** 真实用量事实的唯一读面（与 agent 路径同一张会话表、同一组计数列）。 */
export const SELECT_SESSION_USAGE_SQL = `
  SELECT "totalSteps" AS "totalSteps",
         "totalTokensIn" AS "totalTokensIn",
         "totalTokensOut" AS "totalTokensOut",
         "totalToolCalls" AS "totalToolCalls",
         "startedAt" AS "startedAt",
         "finishedAt" AS "finishedAt"
    FROM "agent_sessions" WHERE "id" = $1::uuid
   LIMIT 1
`;

/** 补偿记录写进节点快照的键（sweep 候选按此键检索）。 */
export const BUDGET_COMPENSATION_KEY = "budgetCompensation";

/** 一条可检索的补偿记录（节点终态后结算/归还未平的事实与重试凭据）。 */
export interface BudgetCompensationRecord {
  pending: true;
  nodeKind: NodeBudgetKind;
  /** 决策里应 settle 的金额（4 位小数字符串）。 */
  settleRu: string;
  /** 决策里应 release 归还的余量（4 位小数字符串）。 */
  releaseRu: string;
  /** 节点可结算上限（已与 reserved 取小）。 */
  capRu: string;
  /** 换算出的用量金额；无用量事实时为 null。 */
  usageRu: string | null;
  /** 退化原因（可观察性字段，非空即需告警）。 */
  reason: string | null;
  /** settle 腿是否已成功；false 表示重试时还要补结。 */
  settleSucceeded: boolean;
  /** release 腿是否已成功；false 表示余量仍占住。 */
  releaseSucceeded: boolean;
  /** 首次落补偿记录的时刻（ISO 字符串）。 */
  failedAt: string;
  /** 已重试次数（sweep 每成功推进一次 +1）。 */
  attempts: number;
}

const WRITE_BUDGET_COMPENSATION_SQL = `
  UPDATE "orchestration_node_run"
     SET "input_snapshot" = jsonb_set(
           COALESCE("input_snapshot", '{}'::jsonb),
           '{${BUDGET_COMPENSATION_KEY}}', $2::jsonb, true)
   WHERE "id" = $1::uuid
`;

const CLEAR_BUDGET_COMPENSATION_SQL = `
  UPDATE "orchestration_node_run"
     SET "input_snapshot" = "input_snapshot" - '${BUDGET_COMPENSATION_KEY}'
   WHERE "id" = $1::uuid
`;

/** 结算执行所需的最小依赖面。 */
export interface NodeBudgetSettlementDeps {
  dataSource: DataSource;
  budget: Pick<OrchBudgetPort, "settle" | "release">;
  warn: (message: string) => void;
}

/** 结算决策入参（调用方负责读预留与用量事实，纯函数夹上限）。 */
export interface NodeBudgetSettlementPlanArgs {
  allocationId: string | null;
  /** 节点可结算上限（`resolveNodeBudgetAmount` 的结果）。 */
  capRu: string | null;
  sessionId: string | null;
  nodeRunId: string;
  nodeKind: NodeBudgetKind;
  /** 定价解析；缺省走 `DEFAULT_NODE_USAGE_PRICING`（agent 路径注入 ConfigService getter）。 */
  pricing?: NodeUsagePricing;
  /** 定价 getter（与 pricing 二选一；agent 路径传 `(k) => this.config?.get(k)`）。 */
  resolvePricing?: (key: string) => unknown;
}

/** 结算执行结果：`op` 与既有三条路径的返回口径一致（settle / release / null）。 */
export interface NodeBudgetSettlementExecution {
  op: "settle" | "release" | null;
  settleSucceeded: boolean;
  releaseSucceeded: boolean;
  /** 落库的补偿记录；两条腿都成功时为 null。 */
  compensation: BudgetCompensationRecord | null;
}

/** 读会话用量事实；会话缺失/查询失败 ⇒ 全未知（调用方按节点类别走 fail-safe）。 */
export async function loadSessionUsageFacts(
  deps: Pick<NodeBudgetSettlementDeps, "dataSource" | "warn">,
  sessionId: string | null,
  nodeRunId: string,
): Promise<NodeUsageFacts> {
  if (!sessionId) return { ...UNKNOWN_NODE_USAGE };
  try {
    const row = (await deps.dataSource.query(SELECT_SESSION_USAGE_SQL, [
      sessionId,
    ])) as Record<string, unknown>[];
    return parseNodeUsageFacts(row[0] ?? null);
  } catch (err: unknown) {
    deps.warn(
      `Orchestration node usage read failed (treat as unavailable): ` +
        `nodeRun=${nodeRunId} session=${sessionId} — ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    return { ...UNKNOWN_NODE_USAGE };
  }
}

/**
 * 生成结算决策：读本层 `reserved` + 会话用量事实，交给纯函数夹上限。
 * 读不到 reserved 时仍用 cap 作上限（settle 会被预算服务二次校验）。
 * 退化决策（无用量事实）必须留 warn，不静默。
 */
export async function planNodeBudgetSettlement(
  deps: Pick<NodeBudgetSettlementDeps, "dataSource" | "warn">,
  args: NodeBudgetSettlementPlanArgs,
): Promise<NodeBudgetSettlement | null> {
  if (!args.allocationId || !args.capRu) return null;

  let reservedRu: string | null = null;
  try {
    const row = (await deps.dataSource.query(SELECT_BUDGET_RESERVED_SQL, [
      args.allocationId,
    ])) as { reserved: string }[];
    reservedRu = row[0]?.reserved ?? null;
  } catch (err: unknown) {
    deps.warn(
      `Orchestration node budget reserved read failed (fallback to cap): ` +
        `nodeRun=${args.nodeRunId} allocation=${args.allocationId} — ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const facts = await loadSessionUsageFacts(
    deps,
    args.sessionId,
    args.nodeRunId,
  );
  const pricing =
    args.pricing ??
    resolveNodeUsagePricing(args.resolvePricing ?? (() => undefined));
  const decision = decideNodeBudgetSettlement({
    capRu: args.capRu,
    reservedRu,
    facts,
    pricing,
    nodeKind: args.nodeKind,
  });
  if (decision?.degraded) {
    deps.warn(
      `Orchestration node budget usage unavailable → ` +
        `${args.nodeKind === "agent" ? "full-cap settle" : "zero-usage settle"} ` +
        `(fail-safe): nodeRun=${args.nodeRunId} session=${args.sessionId ?? "none"} ` +
        `reason=${decision.reason} capRu=${decision.capRu}`,
    );
  }
  return decision;
}

/**
 * 落一条可检索的补偿记录（节点快照 `budgetCompensation`）。sweep 按此键检索
 * 「节点已终态但余量未还」。写失败只 warn，不回滚已提交的终态事实。
 */
export async function writeBudgetCompensation(
  deps: Pick<NodeBudgetSettlementDeps, "dataSource" | "warn">,
  args: {
    nodeRunId: string;
    nodeKind: NodeBudgetKind;
    settleRu: string;
    releaseRu: string;
    capRu: string;
    usageRu: string | null;
    reason: string | null;
    settleSucceeded: boolean;
    releaseSucceeded: boolean;
  },
): Promise<BudgetCompensationRecord> {
  const compensation: BudgetCompensationRecord = {
    pending: true,
    nodeKind: args.nodeKind,
    settleRu: args.settleRu,
    releaseRu: args.releaseRu,
    capRu: args.capRu,
    usageRu: args.usageRu,
    reason: args.reason,
    settleSucceeded: args.settleSucceeded,
    releaseSucceeded: args.releaseSucceeded,
    failedAt: new Date().toISOString(),
    attempts: 1,
  };
  try {
    await deps.dataSource.query(WRITE_BUDGET_COMPENSATION_SQL, [
      args.nodeRunId,
      JSON.stringify(compensation),
    ]);
  } catch (err: unknown) {
    deps.warn(
      `Orchestration node budget compensation record write failed (sweep may not ` +
        `find this reservation): nodeRun=${args.nodeRunId} — ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return compensation;
}

/**
 * 执行结算决策：settle 结算额 → release 归还余量，两条腿独立 try/catch。
 * 任一条腿失败都在节点快照落可检索的补偿记录（QUEUE-03）；终态事实不随预算回滚。
 */
export async function executeNodeBudgetSettlement(
  deps: NodeBudgetSettlementDeps,
  args: {
    allocationId: string;
    nodeRunId: string;
    nodeKind: NodeBudgetKind;
    decision: NodeBudgetSettlement;
  },
): Promise<NodeBudgetSettlementExecution> {
  const { allocationId, nodeRunId, nodeKind, decision } = args;

  let settleSucceeded = false;
  if (decision.settleUnits > 0n) {
    try {
      // W39-6：归因到节点——事件的 scope_id 是 nodeRun 而不是分配层级，
      // 成本才到得了编排节点级。不传 manager ⇒ 归因由预算服务自己写进同一事务。
      await deps.budget.settle(allocationId, decision.settleRu, undefined, {
        scope: "node_run",
        nodeRunId,
      });
      settleSucceeded = true;
    } catch (err: unknown) {
      deps.warn(
        `Orchestration node budget settle failed (bypass — terminal facts already ` +
          `committed): nodeRun=${nodeRunId} allocation=${allocationId} ` +
          `settleRu=${decision.settleRu} capRu=${decision.capRu} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    settleSucceeded = true;
  }

  let releaseSucceeded = false;
  if (decision.releaseUnits > 0n) {
    try {
      await deps.budget.release(allocationId, decision.releaseRu);
      releaseSucceeded = true;
    } catch (err: unknown) {
      deps.warn(
        `Orchestration node budget leftover release failed (reservation stays held): ` +
          `nodeRun=${nodeRunId} allocation=${allocationId} ` +
          `releaseRu=${decision.releaseRu} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    releaseSucceeded = true;
  }

  const compensation =
    !settleSucceeded || !releaseSucceeded
      ? await writeBudgetCompensation(deps, {
          nodeRunId,
          nodeKind,
          settleRu: decision.settleRu,
          releaseRu: decision.releaseRu,
          capRu: decision.capRu,
          usageRu: decision.usageRu,
          reason: decision.reason,
          settleSucceeded,
          releaseSucceeded,
        })
      : null;

  // op 口径：settle 腿成功且有结算额 ⇒ settle；否则归还腿成功且有余量 ⇒ release
  // （含 settle 腿失败、release 腿兜底成功的降级情形）；两腿都未成 ⇒ null。
  const op: "settle" | "release" | null =
    decision.settleUnits > 0n && settleSucceeded
      ? "settle"
      : decision.releaseUnits > 0n && releaseSucceeded
        ? "release"
        : null;
  return { op, settleSucceeded, releaseSucceeded, compensation };
}

/** 补偿记录定向回收成功后清除快照标记（sweep 内部使用）。 */
export async function clearBudgetCompensation(
  dataSource: DataSource,
  nodeRunId: string,
): Promise<void> {
  await dataSource.query(CLEAR_BUDGET_COMPENSATION_SQL, [nodeRunId]);
}
