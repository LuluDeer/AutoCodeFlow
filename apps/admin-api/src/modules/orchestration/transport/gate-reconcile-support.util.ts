/**
 * P4-E · 闸门节点（`human_approval` / `wait_event`）的「决定已落库、节点仍
 * running」自愈对账面。
 *
 * ## 为什么要一条**独立**候选集（而不是塞进 `SELECT_RUNNING_NODES_SQL`）
 *
 * 那条扫描认的是**载体在途**：`agent_run.session_id` 有没有绑定、`task_executions`
 * 还在不在跑。闸门节点按设计**没有**会话载体，已经被它显式排除（节点必须保持
 * running 等审批单 / 等事件键），节点类型一栏也刻意不在这里重复判断。
 *
 * 本文件认的是另一类事实：**收口的决定已经提交，而节点终态没写上**。两条收口路径
 * 都是「决定写」+「终态写」两段，中间失败（进程被杀、后一段 SQL 报错、决定来自
 * 通用裁决面而不是闸门自己的事务）就会留下 decided-but-running / delivered-but-running
 * 的僵尸节点——running 让它躲开所有终态扫描，而它其实已经没有任何人会来收口：
 *
 *   · `human_approval` ⇒ `employee_decision` 已 `decided`/`applied`（`chosen` ∈
 *     allow/deny），节点仍是 running。真实来源：`EmployeeDecisionService.resolve`
 *     这个**通用裁决面**可以直接把闸门的审批单判掉（它不知道编排节点的存在），
 *     审批单终态了而节点还在等；
 *   · `wait_event` ⇒ 事件投递回执（`node_run.result.gateDeliveryReceipt =
 *     'delivered'`）已落库，节点仍是 running。回执与终态是两段写，中间失败即僵尸。
 *
 * 判据与会话/执行/期限三条扫描**互不相交**，也不与 `sweepSlaBreaches` 重叠：
 * 升级只把 running 改成 escalated 且**不**结算不释租；自愈只在「决定已落库」时
 * 收口，escalated 之后状态不再是 running，因此不再进候选集。
 *
 * ## 为什么复用 `finalizeGateNode` 而不是再写一遍终态
 *
 * 人工路径的收口语义（allow ⇒ succeeded / deny ⇒ failed、`node_done`/`node_failed`
 * 检查点、`node.end` span、`graph.end` 收束、满额结算或退回、租约释放）全部在
 * `node-gate-support.util.ts` 的同名函数里。自愈补的只是「谁都没来收口」这个缺口，
 * 语义必须逐字等同，否则同一条节点会因为「谁收的」而有不同结果。故这里**只构造
 * 输入**，不新增第二条终态 SQL。
 *
 * ## 幂等 / 有界 / fail-safe
 *
 *   · 幂等：赢家判据仍是 `state = 'running'` 的条件写；收口后节点已是终态 ⇒
 *     下一拍不再进候选集，零新增（不二次结算、不二次写检查点/span）。重复扫描
 *     同一批僵尸节点只会有一条赢；
 *   · 有界：单轮 `GATE_RECONCILE_LIMIT_DEFAULT` 条，硬上限
 *     `GATE_RECONCILE_LIMIT_MAX`；每条节点各自一个事务；
 *   · fail-safe：单条抛错只进 `failed` 计数与日志，不影响同轮其余节点，
 *     也不中断 reconciler 的另外三条扫描。
 */
import type { DataSource, EntityManager } from "typeorm";

import { isObject, rowsOf } from "../join/orchestration-shared.util";
import { keyNames } from "../trace-writer.util";
import {
  APPLY_GATE_TICKET_SQL,
  GATE_SUBJECT_TYPE,
  finalizeGateNode,
  gateCheckpointAnchor,
  gateDecisionToNodeState,
  type GateFinalizeDeps,
  type GateNodeType,
} from "./node-gate-support.util";
import { asText } from "./transport-support.util";

/** 单轮自愈收口上限（有界扫描；僵尸节点是少数，不需要大窗口）。 */
export const GATE_RECONCILE_LIMIT_DEFAULT = 20;
export const GATE_RECONCILE_LIMIT_MAX = 100;

/** 回执标记：`node_run.result.gateDeliveryReceipt` 的唯一合法值。 */
export const WAIT_EVENT_DELIVERY_RECEIPT = "delivered";

/** 自愈写进 `node_run.result` 的归因（人工路径的 rationale 不能被伪造）。 */
export const GATE_RECONCILE_REASON = "gate_self_heal";

/**
 * 已 decided 却仍 running 的 `human_approval` 节点。
 *
 * `subject_id` 的形状与 `gateSubjectId()` **逐字一致**（`<node_run_id>:a<attempt>`）：
 * 审批单按 attempt 分区，旧轮次的单不能收口新一轮的节点。
 */
export const SELECT_DECIDED_HUMAN_APPROVAL_NODES_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."attempt" AS "attempt",
         n."budget_allocation_id" AS "budgetAllocationId",
         n."input_snapshot" AS "inputSnapshot",
         d."id" AS "decisionId",
         d."status" AS "ticketStatus",
         d."chosen" AS "chosen",
         d."rationale" AS "rationale",
         d."needs_human" AS "needsHuman"
    FROM "orchestration_node_run" n
    JOIN "orchestration_node" node ON node."id" = n."node_id"
    -- 同一 (node_run, attempt) 只取最新一张单：注册是幂等的，但历史脏数据里
    -- 可能留过多张，收口只认最新那份决定。
    JOIN LATERAL (
      SELECT "id", "status", "chosen", "rationale", "needs_human"
        FROM "employee_decision"
       WHERE "subject_type" = '${GATE_SUBJECT_TYPE}'
         AND "subject_id" = n."id"::text || ':a' || n."attempt"::text
       ORDER BY "created_at" DESC, "id" DESC
       LIMIT 1
    ) d ON TRUE
   WHERE n."state" = 'running'
     AND node."node_type" = 'human_approval'
     AND d."status" IN ('decided','applied')
     -- 只有 allow / deny 能映射成节点终态；其它取值（通用裁决面自由输入）留在
     -- 候选集外，交人工判断，绝不自愈成「猜出来的终态」。
     AND d."chosen" IN ('allow','deny')
   ORDER BY n."started_at" NULLS FIRST, n."id"
   LIMIT $1::int
`;

/**
 * 已投递事件却仍 running 的 `wait_event` 节点（回执在 `node_run.result`）。
 *
 * 回执形状由 `recordWaitEventDeliveryReceipt()` 写入；终态写会把 `result` 整体
 * 换成规范输出，故这条谓词在收口后自然不会命中。
 */
export const SELECT_DELIVERED_WAIT_EVENT_NODES_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."attempt" AS "attempt",
         n."budget_allocation_id" AS "budgetAllocationId",
         n."input_snapshot" AS "inputSnapshot",
         n."result" AS "result"
    FROM "orchestration_node_run" n
    JOIN "orchestration_node" node ON node."id" = n."node_id"
   WHERE n."state" = 'running'
     AND node."node_type" = 'wait_event'
     AND jsonb_typeof(n."result") = 'object'
     AND n."result"->>'gateDeliveryReceipt' = '${WAIT_EVENT_DELIVERY_RECEIPT}'
     AND COALESCE(n."result"->>'eventKey', '') <> ''
   ORDER BY n."started_at" NULLS FIRST, n."id"
   LIMIT $1::int
`;

/**
 * 回执写（幂等）：只在节点仍 running 时把投递事实并进 `result`。
 *
 * 为什么落 `node_run.result` 而不是新表：零迁移约束下，这是唯一「归节点所有、
 * 可被条件写、又不会被终态覆盖语义误读」的既有位置。终态写会用规范输出整体替换
 * `result`，回执随之消失——僵尸节点因此不会在收口后重复进入候选集。
 */
export const RECORD_WAIT_EVENT_DELIVERY_SQL = `
  UPDATE "orchestration_node_run"
     SET "result" =
           (CASE WHEN jsonb_typeof("result") = 'object' THEN "result"
                 ELSE '{}'::jsonb END) || $2::jsonb
   WHERE "id" = $1::uuid AND "state" = 'running'
  RETURNING "id"
`;

/** 候选行（两条 SQL 的并集形状；各自只填自己有的列）。 */
export interface DecidedGateNodeRow {
  nodeRunId: string;
  attempt: number | string;
  budgetAllocationId: string | null;
  inputSnapshot: Record<string, unknown> | null;
  decisionId: string;
  ticketStatus: string;
  chosen: string;
  rationale: string | null;
  needsHuman: boolean;
}

export interface DeliveredWaitEventNodeRow {
  nodeRunId: string;
  attempt: number | string;
  budgetAllocationId: string | null;
  inputSnapshot: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
}

/** 自愈依赖：与 `finalizeGateNode` 同一份（口径必须一致，不能另配一套预算/租约）。 */
export interface GateReconcileDeps extends GateFinalizeDeps {
  /** 测试注入用；生产恒为 `finalizeGateNode`。 */
  readonly finalizeNode?: typeof finalizeGateNode;
}

export interface GateReconcileOptions {
  limit?: number;
  now?: Date;
}

export interface GateReconcileHeal {
  nodeRunId: string;
  gate: GateNodeType;
  nodeState: string;
  checkpointSeq: number | null;
  budgetOp: "settle" | "release" | null;
  leaseReleased: boolean;
}

export interface GateReconcileSweepResult {
  scanned: number;
  healed: GateReconcileHeal[];
  /** 让位：本轮被并发赢家抢先收口（条件写 0 行）或决定不可映射。 */
  skipped: number;
  failed: Array<{ nodeRunId: string; gate: GateNodeType; reason: string }>;
}

/** 归一化扫描上限（override > 默认；任何来源都受硬上限约束）。 */
export function resolveGateReconcileLimit(
  options: GateReconcileOptions = {},
): number {
  const raw = options.limit;
  if (raw === undefined || raw === null) return GATE_RECONCILE_LIMIT_DEFAULT;
  if (!Number.isInteger(raw) || raw <= 0) return GATE_RECONCILE_LIMIT_DEFAULT;
  return Math.min(raw, GATE_RECONCILE_LIMIT_MAX);
}

/**
 * 事件投递回执：把「事件已到达」写成节点自己拥有的持久事实。
 *
 * 与终态写分两段是**刻意**的：回执先落库，终态写随后；中间失败就留下一张能被
 * `reconcileDecidedGates()` 收口的回执，而不是一条谁都不会再看的 running 节点。
 * 返回 `recorded:false` = 节点已不在 running（幂等重放 / 已终态），零写入。
 */
export async function recordWaitEventDeliveryReceipt(
  dataSource: DataSource,
  input: {
    nodeRunId: string;
    attempt: number;
    eventKey: string;
    eventPayload?: Record<string, unknown>;
    receivedAt?: Date;
  },
): Promise<{ recorded: boolean; receipt: Record<string, unknown> | null }> {
  const eventKey = asText(input.eventKey);
  if (!eventKey) {
    throw new Error("recordWaitEventDeliveryReceipt: eventKey 不能为空");
  }
  const receivedAt = input.receivedAt ?? new Date();
  const receipt: Record<string, unknown> = {
    gate: "wait_event",
    gateDeliveryReceipt: WAIT_EVENT_DELIVERY_RECEIPT,
    eventKey,
    receivedAt: receivedAt.toISOString(),
    eventPayload: isObject(input.eventPayload) ? input.eventPayload : {},
    attempt: input.attempt,
  };
  const recorded = await dataSource.transaction(
    async (manager: EntityManager) => {
      const won = rowsOf<{ id: string }>(
        await manager.query(RECORD_WAIT_EVENT_DELIVERY_SQL, [
          input.nodeRunId,
          JSON.stringify(receipt),
        ]),
      )[0];
      return Boolean(won);
    },
  );
  return { recorded, receipt: recorded ? receipt : null };
}

/**
 * 扫一轮「决定已落库、节点仍 running」的闸门节点并收口。
 *
 * 每条节点独立 try/catch（与 reconciler 其余三条扫描同一口径）：一条的 DB 错误
 * 不该让整轮停摆。收口本身走 `finalizeGateNode`，赢家判据与人工路径完全一致。
 */
export async function reconcileDecidedGates(
  deps: GateReconcileDeps,
  options: GateReconcileOptions = {},
): Promise<GateReconcileSweepResult> {
  const limit = resolveGateReconcileLimit(options);
  const now = options.now ?? new Date();
  const finalize = deps.finalizeNode ?? finalizeGateNode;
  const result: GateReconcileSweepResult = {
    scanned: 0,
    healed: [],
    skipped: 0,
    failed: [],
  };

  const decided = await scanOrFail<DecidedGateNodeRow>(
    deps,
    SELECT_DECIDED_HUMAN_APPROVAL_NODES_SQL,
    limit,
    "human_approval",
    result,
  );
  for (const row of decided) {
    const nodeRunId = String(row.nodeRunId);
    try {
      const decision = asText(row.chosen);
      if (decision !== "allow" && decision !== "deny") {
        // 谓词已排掉别的取值；这里只防御脏数据（不猜终态）。
        result.skipped += 1;
        continue;
      }
      const mapped = gateDecisionToNodeState(decision);
      const attempt = Number(row.attempt);
      const outcome = await finalize(deps, {
        nodeRunId,
        attempt,
        nodeState: mapped.nodeState,
        errorCode: mapped.errorCode,
        result: {
          gate: "human_approval",
          decision,
          decisionId: row.decisionId,
          rationale: row.rationale,
          decidedBy: "human",
          redGrade: Boolean(row.needsHuman),
          attempt,
          errorCode: mapped.errorCode,
          reconciled: true,
          reconcileReason: GATE_RECONCILE_REASON,
          reconciledAt: now.toISOString(),
        },
        cursor: {
          gate: "human_approval",
          decisionId: row.decisionId,
          approvalKey: gateCheckpointAnchor(
            "human_approval",
            nodeRunId,
            attempt,
          ),
          decision,
          reconciled: true,
        },
        payload: {
          gate: "human_approval",
          decision,
          decisionId: row.decisionId,
          attempt,
          redGrade: Boolean(row.needsHuman),
          reconciled: true,
          reconcileReason: GATE_RECONCILE_REASON,
        },
        reason: "human_approval_reconcile_" + decision,
        // 凭据缺省：终态即释放，`releaseGateLease` 会读 active 租约的 token。
        fencingToken: null,
        afterTerminal: async (manager: EntityManager) => {
          // 与人工路径同一步：裁决已真的落到节点上。
          await manager.query(APPLY_GATE_TICKET_SQL, [row.decisionId]);
        },
      });
      if (!outcome.won) {
        result.skipped += 1;
        continue;
      }
      result.healed.push({
        nodeRunId,
        gate: "human_approval",
        nodeState: outcome.nodeState ?? mapped.nodeState,
        checkpointSeq: outcome.checkpointSeq,
        budgetOp: outcome.budgetOp,
        leaseReleased: outcome.leaseReleased,
      });
    } catch (err: unknown) {
      result.failed.push({
        nodeRunId,
        gate: "human_approval",
        reason: err instanceof Error ? err.message : String(err),
      });
      deps.warn(
        `Orchestration gate self-heal skipped ${nodeRunId} (human_approval): ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const delivered = await scanOrFail<DeliveredWaitEventNodeRow>(
    deps,
    SELECT_DELIVERED_WAIT_EVENT_NODES_SQL,
    limit,
    "wait_event",
    result,
  );
  for (const row of delivered) {
    const nodeRunId = String(row.nodeRunId);
    try {
      const receipt = isObject(row.result) ? row.result : {};
      const eventKey = asText(receipt.eventKey);
      if (!eventKey) {
        // 回执谓词已要求非空键；防御脏数据：没有键就无法取出语义。
        result.skipped += 1;
        continue;
      }
      const attempt = Number(row.attempt);
      const receivedAt = asText(receipt.receivedAt) ?? now.toISOString();
      const eventPayload = isObject(receipt.eventPayload)
        ? receipt.eventPayload
        : {};
      const outcome = await finalize(deps, {
        nodeRunId,
        attempt,
        nodeState: "succeeded",
        errorCode: null,
        result: {
          gate: "wait_event",
          eventKey,
          eventPayload,
          receivedAt,
          attempt,
          reconciled: true,
          reconcileReason: GATE_RECONCILE_REASON,
          reconciledAt: now.toISOString(),
        },
        cursor: {
          gate: "wait_event",
          eventKey,
          approvalKey: gateCheckpointAnchor("wait_event", nodeRunId, attempt),
          receivedAt,
          reconciled: true,
        },
        payload: {
          gate: "wait_event",
          eventKey,
          attempt,
          receivedAt,
          payloadKeys: keyNames(eventPayload),
          reconciled: true,
          reconcileReason: GATE_RECONCILE_REASON,
        },
        reason: "wait_event_reconcile_delivered",
        fencingToken: null,
      });
      if (!outcome.won) {
        result.skipped += 1;
        continue;
      }
      result.healed.push({
        nodeRunId,
        gate: "wait_event",
        nodeState: outcome.nodeState ?? "succeeded",
        checkpointSeq: outcome.checkpointSeq,
        budgetOp: outcome.budgetOp,
        leaseReleased: outcome.leaseReleased,
      });
    } catch (err: unknown) {
      result.failed.push({
        nodeRunId,
        gate: "wait_event",
        reason: err instanceof Error ? err.message : String(err),
      });
      deps.warn(
        `Orchestration gate self-heal skipped ${nodeRunId} (wait_event): ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return result;
}

/** 扫描语句失败只记日志与计数：另一条候选集仍要跑完这一轮。 */
async function scanOrFail<T>(
  deps: GateReconcileDeps,
  sql: string,
  limit: number,
  gate: GateNodeType,
  result: GateReconcileSweepResult,
): Promise<T[]> {
  try {
    const rows = rowsOf<T>(await deps.dataSource.query(sql, [limit]));
    result.scanned += rows.length;
    return rows;
  } catch (err: unknown) {
    deps.warn(
      `Orchestration gate self-heal scan failed (${gate}): ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}
