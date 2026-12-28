import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  ORCH_BUDGET_PORT,
  ORCH_LEASE_PORT,
  type OrchBudgetPort,
  type OrchLeasePort,
} from "../dispatch/employee-lease-budget.port";
import {
  JOIN_POLICIES,
  type JoinPolicy,
} from "../entities/orchestration-node.entity";
import {
  FORK_BUDGET_GATE_PAYLOAD_KEY,
  isBudgetExhaustedError,
  judgeNodeReservation,
  nodeReservationDeniedError,
  summarizeNodeReservationChecks,
  type NodeReservationCheck,
} from "../budget/run-budget-reservation.util";
import {
  invalidLimitConfigWarning,
  resolveRunLimit,
  runLimitConfigReader,
} from "../budget/run-budget-limit.util";
import { SystemConfigService } from "../../config/config.service";
import { CANCEL_AGENT_RUN_SQL } from "../intervention/intervention-reclaim.util";
import { claimForkBudgetRelease } from "../sweep/fork-budget-release-claim.util";
import {
  ORCH_BRAIN_DECISION_PORT,
  type BranchResultView,
  type ForkChildInput,
  type ForkHandle,
  type JoinHandle,
  type OrchestrationBrainDecision,
  type OrchestrationBrainDecisionPort,
} from "./dto/join.dto";
import { lockRunForNodeCreation } from "../run-state.util";
import {
  keyNames,
  traceSpanId,
  writeGraphEndIfComplete,
  writeTraceSpan,
} from "../trace-writer.util";
import {
  afterMinutes,
  idOf,
  isDeepSubset,
  isObject,
  isUniqueViolation,
  isUuid,
  requireText,
  requireUuid,
  rowsOf,
  ruToText,
  tokenOf,
} from "./orchestration-shared.util";
import {
  SHORT_CIRCUIT_CANCELLABLE_STATES,
  isShortCircuitCancellableState,
} from "../transport/transport-support.util";

/** ADR-051 / 任务书 §3.3–3.4：快照继承、预算先留、join 三策略的唯一判定面。 */

const SLA_MS = 30 * 60 * 1000;
const DEFAULT_FANOUT = 16;
/** 分支已收敛、不再产出结果的终态（策略判定的「成功」面）。 */
const SUCCESS_TERMINAL = ["succeeded", "failed", "cancelled", "taken_over"];
/**
 * 判定「分支齐备」的终态面：多出 `blocked`/`escalated`（人工介入中，结果不会再变）。
 * 只用于「能否判定」，**不是**取消判据——取消面见
 * `SHORT_CIRCUIT_CANCELLABLE_STATES`（transport-support.util），两者刻意不同。
 */
const ALL_TERMINAL = [...SUCCESS_TERMINAL, "blocked", "escalated"];
const JOINABLE_TYPES = ["employee_node", "merge_decision"];

const SELECT_NODE_RUN_SQL = `
  SELECT "id","run_id","node_id","state","join_policy","assigned_employee_id",
         "assigned_clone_id","owner_user_id","input_snapshot","result",
         "budget_allocation_id","dedupe_key"
    FROM "orchestration_node_run" WHERE "id" = $1::uuid
`;
const SELECT_NODE_SQL = `
  SELECT "id","node_type","join_policy","config"
    FROM "orchestration_node" WHERE "id" = $1::uuid
`;
const SELECT_BINDING_SQL = `
  SELECT "employee_id","clone_id","owner_user_id","grant_snapshot","policy_version",
         "manager_employee_id","human_owner_user_id"
    FROM "employee_node" WHERE "node_id" = $1::uuid LIMIT 1
`;
const SELECT_TRACE_SQL = `
  SELECT "trace_id" FROM "orchestration_run" WHERE "id" = $1::uuid
`;
const SELECT_BRANCHES_SQL = `
  SELECT "id","state","result","input_snapshot","budget_allocation_id"
    FROM "orchestration_node_run"
   WHERE "input_snapshot"->>'forkParentNodeRunId' = $1 AND "run_id" = $2::uuid
   ORDER BY "dedupe_key"
`;
const SELECT_SPAN_SQL = `
  SELECT "span_id","payload" FROM "orchestration_trace_span"
   WHERE "trace_id" = $1 AND "span_id" = $2
`;
const SELECT_MERGE_SQL = `
  SELECT "id","status","chosen","rationale","decision_id","policy_version","branch_results"
    FROM "merge_decision" WHERE "node_run_id" = $1::uuid
`;
const INSERT_WORK_ITEM_SQL = `
  INSERT INTO "work_item"
    ("id","employee_id","clone_id","business_object_id","parent_work_item_id",
     "policy_version","source","state","acceptance_criteria","dedupe_key","created_at","updated_at")
  VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,'parent','created',
          $7::jsonb,$8,now(),now())
`;
const INSERT_NODE_RUN_SQL = `
  INSERT INTO "orchestration_node_run"
    ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
     "assigned_clone_id","owner_user_id","input_snapshot","budget_allocation_id","dedupe_key")
  VALUES ($1::uuid,$2::uuid,$3::uuid,'created',1,$4,$5::uuid,$6::uuid,$7,$8::jsonb,$9::uuid,$10)
`;
const INSERT_MERGE_SQL = `
  INSERT INTO "merge_decision"
    ("id","run_id","node_run_id","join_policy","branch_results","decision_id",
     "chosen","rationale","decided_by","policy_version","sla_at","status","created_at","decided_at")
  VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5::jsonb,$6::uuid,$7,$8,$9,$10,$11::timestamptz,$12,now(),$13::timestamptz)
`;
const UPDATE_MERGE_SQL = `
  UPDATE "merge_decision"
     SET "branch_results" = $2::jsonb, "decision_id" = $3::uuid, "chosen" = $4,
         "rationale" = $5, "decided_by" = $6, "policy_version" = $7,
         "sla_at" = $8::timestamptz, "status" = $9, "decided_at" = $10::timestamptz
   WHERE "id" = $1::uuid AND "status" IN ('proposed','decided')
  RETURNING "id"
`;
const UPDATE_PARENT_RESULT_SQL = `
  UPDATE "orchestration_node_run"
     SET "result" = $2::jsonb, "finished_at" = now()
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
  RETURNING "id"
`;
const CANCEL_BRANCH_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'cancelled', "finished_at" = now()
   WHERE "id" = $1::uuid
     AND "state" = ANY($2::text[])
  RETURNING "id"
`;
const SELECT_LEASE_SQL = `
  SELECT "id","fencing_token" FROM "resource_lease" WHERE "resource_key" = $1
`;

interface NodeRunRow {
  id: string;
  run_id: string;
  node_id: string;
  state: string;
  join_policy: JoinPolicy | null;
  assigned_employee_id: string | null;
  assigned_clone_id: string | null;
  owner_user_id: number | null;
  input_snapshot: Record<string, unknown>;
  budget_allocation_id: string | null;
}

interface NodeRow {
  id: string;
  node_type: string;
  join_policy: JoinPolicy | null;
  config: Record<string, unknown>;
}

interface BindingRow {
  employee_id: string;
  clone_id: string | null;
  owner_user_id: number | null;
  grant_snapshot: Record<string, unknown>;
  policy_version: string;
  manager_employee_id: string | null;
  human_owner_user_id: number | null;
}

interface BranchRow {
  id: string;
  state: string;
  result: Record<string, unknown> | null;
  input_snapshot: Record<string, unknown>;
  budget_allocation_id: string | null;
}

interface CheckedChild {
  input: ForkChildInput;
  budgetRu: string;
  dedupeKey: string;
  snapshot: Record<string, unknown>;
}

interface StrategyView {
  outcome: "success" | "failed" | "pending";
  chosen: string | null;
  rationale: string;
  ready: boolean;
}

/** 纯判定面：可被单测直接钉死，不做任何 DB 写入。 */
export function evaluateJoinStrategy(
  policy: JoinPolicy,
  branches: BranchResultView[],
): StrategyView {
  const allTerminal =
    branches.length > 0 &&
    branches.every((b) => ALL_TERMINAL.includes(b.state));
  const succeeded = branches.filter((b) => b.state === "succeeded");
  if (policy === "any" && succeeded.length > 0) {
    return {
      outcome: "success",
      chosen: succeeded[0].nodeRunId,
      rationale: "any 策略：首个成功分支胜出，其余分支显式取消",
      ready: true,
    };
  }
  if (!allTerminal) {
    return {
      outcome: "pending",
      chosen: null,
      rationale: "等待全部分支终态后再判定",
      ready: false,
    };
  }
  if (policy === "all") {
    return succeeded.length === branches.length
      ? {
          outcome: "success",
          chosen: "all",
          rationale: "all 策略：全部分支成功",
          ready: true,
        }
      : {
          outcome: "failed",
          chosen: "none",
          rationale: "all 策略：存在失败分支",
          ready: true,
        };
  }
  if (policy === "any") {
    return {
      outcome: "failed",
      chosen: "none",
      rationale: "any 策略：全部分支失败",
      ready: true,
    };
  }
  return {
    outcome: "pending",
    chosen: null,
    rationale: "brain 策略：分支齐备后待既有裁决引擎判定",
    ready: true,
  };
}

export function isJoinableNodeType(nodeType: string): boolean {
  return JOINABLE_TYPES.includes(nodeType);
}

@Injectable()
export class OrchestrationJoinService {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(ORCH_BUDGET_PORT)
    private readonly budget: OrchBudgetPort,
    @Inject(ORCH_LEASE_PORT)
    private readonly leases: OrchLeasePort,
    @Optional()
    @Inject(ORCH_BRAIN_DECISION_PORT)
    private readonly brain: OrchestrationBrainDecisionPort | null = null,
    // P0 · run 级上限的可选配置键读面（`orchestration.run.budget_ru`）。
    // @Optional 与 `OrchestrationRunPromoterService` 同一姿态：既有单测按位置构造、
    // 不提供该 provider 时为 null ⇒ 上限只剩「run-scope 分配行」这一个来源，
    // 不装配也不改变今天的断言。
    @Optional()
    private readonly systemConfig: SystemConfigService | null = null,
  ) {}

  private readonly logger = new Logger(OrchestrationJoinService.name);

  /** fork：四层快照校验 + 逐子预留 + 整批回滚 + fork span。 */
  async fork(
    runId: string,
    nodeRunId: string,
    children: ForkChildInput[],
  ): Promise<ForkHandle> {
    const run = requireUuid(runId, "runId");
    const parentId = requireUuid(nodeRunId, "nodeRunId");
    if (!Array.isArray(children) || children.length === 0) {
      throw this.snapshotError(parentId, "children");
    }

    const parent = this.one<NodeRunRow>(
      await this.dataSource.query(SELECT_NODE_RUN_SQL, [parentId]),
    );
    if (!parent) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        nodeRunId: parentId,
      });
    }
    if (parent.run_id !== run) {
      throw this.snapshotError(parentId, "context", { runId });
    }
    const node = this.one<NodeRow>(
      await this.dataSource.query(SELECT_NODE_SQL, [parent.node_id]),
    );
    const binding = this.one<BindingRow>(
      await this.dataSource.query(SELECT_BINDING_SQL, [parent.node_id]),
    );
    const trace = this.one<{ trace_id: string }>(
      await this.dataSource.query(SELECT_TRACE_SQL, [run]),
    );
    const traceId = trace?.trace_id ?? idOf();
    const checked = this.checkChildren(parent, node, binding, children);
    const allocationId = parent.budget_allocation_id;
    // checkChildren 已校验过（缺 id 在更早的 verify 抛 422）；这里显式收窄，
    // 让下方「预留前判定」拿到非空 allocation id。
    if (!isUuid(allocationId)) throw this.snapshotError(parentId, "budget");
    // P0 · run 级上限一次解析（一轮 fork 共用，不按子放大）：① run-scope 分配行
    // （scope='run' AND scope_id=<runId> AND period @> now()）、② 可选配置键
    // orchestration.run.budget_ru、③ 都没有 ⇒ fail-open，但「查过哪些来源」会随
    // budgetGate 落 fork span。
    // 刻意在事务**之外**：上面四层快照读同款（都是事务前只读），且配置读走的是
    // 另一条连接——放进事务里会在持锁期间再借一条连接，没必要冒这个风险；判定
    // 本身是旁路，权威仍是账本的条件 UPDATE。
    const runLimit = await resolveRunLimit(
      {
        query: (sql, params) => this.dataSource.query(sql, params),
        readConfig: runLimitConfigReader(this.systemConfig),
      },
      { runId: run },
    );
    const limitWarning = invalidLimitConfigWarning(runLimit, run);
    if (limitWarning !== null) this.logger.warn(limitWarning);

    try {
      return await this.dataSource.transaction(async (manager) => {
        await lockRunForNodeCreation(manager, run);
        const forked: ForkHandle["children"] = [];
        const reservationChecks: NodeReservationCheck[] = [];
        for (const child of checked) {
          // P0 · 预留前判定：requested 就是这次真正要扣的金额（不是估算、不是 0）。
          // deny ⇒ 在写之前抛出 ⇒ 事务回滚：既不预留，也不留任何节点事实行。
          const check = await judgeNodeReservation(
            { query: (sql, params) => manager.query(sql, params) },
            { allocationId, requestedRu: child.budgetRu, runId: run, runLimit },
          );
          if (check.verdict === "deny") {
            throw nodeReservationDeniedError(check);
          }
          reservationChecks.push(check);
          try {
            await this.budget.reserve(allocationId, child.budgetRu, manager);
          } catch (err) {
            // 账本自己给出的预算耗尽码原样上抛：改写成「快照非法」会让「额度
            // 不够」看起来像「系统出错」，而祖先层不足只有账本看得见。
            if (isBudgetExhaustedError(err)) throw err;
            throw this.snapshotError(parentId, "budget", {
              childNodeId: child.input.nodeId,
            });
          }
        }
        for (const child of checked) {
          const workItemId = idOf();
          const childNodeRunId = idOf();
          await manager.query(INSERT_WORK_ITEM_SQL, [
            workItemId,
            child.input.employeeId,
            child.input.cloneId ?? null,
            child.input.businessObjectId,
            run === parent.run_id
              ? await this.rootWorkItemId(parent, manager)
              : null,
            child.input.policyVersion,
            JSON.stringify({
              messageIds: child.input.messageIds,
              memoryVersion: child.input.memoryVersion,
              grantSnapshot: child.input.grantSnapshot,
              budgetRu: child.budgetRu,
            }),
            child.dedupeKey,
          ]);
          await manager.query(INSERT_NODE_RUN_SQL, [
            childNodeRunId,
            run,
            child.input.nodeId,
            node?.join_policy ?? null,
            child.input.employeeId,
            child.input.cloneId ?? null,
            binding?.owner_user_id ?? parent.owner_user_id ?? null,
            // dispatch worker 从 input_snapshot.workItemId 取执行工作项；
            // fork 子节点有入边，不能靠根节点回退，故把刚生成的 child
            // work item id 追加进快照（additive JSON 键，不改 DDL）。
            JSON.stringify({ ...child.snapshot, workItemId }),
            parent.budget_allocation_id,
            `fork:${parentId}:${child.dedupeKey}`,
          ]);
          forked.push({
            nodeRunId: childNodeRunId,
            workItemId,
            budgetRu: child.budgetRu,
            dedupeKey: child.dedupeKey,
          });
        }
        const spanId = traceSpanId("fork", run, parentId, 1);
        await writeTraceSpan(manager, {
          traceId,
          spanId,
          runId: run,
          nodeRunId: parentId,
          kind: "fork",
          payload: {
            childCount: forked.length,
            childKeys: keyNames(forked),
            layers: ["context", "grant", "policy", "budget"],
            // degrade 不拦（允许收尾类动作），但必须可观测：落既有 fork span。
            [FORK_BUDGET_GATE_PAYLOAD_KEY]: summarizeNodeReservationChecks(
              allocationId,
              reservationChecks,
            ),
          },
          employeeId: binding?.employee_id ?? null,
          cloneId: binding?.clone_id ?? null,
          principalId: binding?.owner_user_id ?? parent.owner_user_id ?? null,
          brainVersion: binding?.policy_version ?? null,
          managerEmployeeId: binding?.manager_employee_id ?? null,
          humanOwnerUserId: binding?.human_owner_user_id ?? null,
        });
        return {
          runId: run,
          parentNodeRunId: parentId,
          spanId,
          children: forked,
        };
      });
    } catch (err) {
      // AppError 会把原型改成对应 Nest 异常，不能用 instanceof 判自己的码。
      const code = (err as { errorCode?: string } | null)?.errorCode;
      const budgetDenied = isBudgetExhaustedError(err);
      if (code === ErrorCode.ORCH_FORK_SNAPSHOT_INVALID || budgetDenied) {
        await this.writeFailureSpan(
          traceId,
          run,
          parentId,
          // 预算拒绝在 fork span 的层名里仍记 budget（params.layer 记的是账本
          // scope，如 run），两处语义各自成立、互不覆盖。
          budgetDenied
            ? "budget"
            : (err as { params?: Record<string, unknown> } | null)?.params
                ?.layer,
          binding,
        );
      }
      throw err;
    }
  }

  /** reportResult：幂等判定 + 三策略 join + merge_decision + join span。 */
  async reportResult(
    nodeRunId: string,
    result: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<JoinHandle> {
    const id = requireUuid(nodeRunId, "nodeRunId");
    if (!isObject(result)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "result 必须是对象",
      });
    }
    // 幂等键仍必须校验，但 span_id 由 node run 决定，不再参与寻址。
    requireText(idempotencyKey, "idempotencyKey");
    const parent = this.one<NodeRunRow>(
      await this.dataSource.query(SELECT_NODE_RUN_SQL, [id]),
    );
    if (!parent) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, { nodeRunId: id });
    }
    const node = this.one<NodeRow>(
      await this.dataSource.query(SELECT_NODE_SQL, [parent.node_id]),
    );
    const trace = this.one<{ trace_id: string }>(
      await this.dataSource.query(SELECT_TRACE_SQL, [parent.run_id]),
    );
    const traceId = trace?.trace_id ?? idOf();
    const spanId = traceSpanId("join", parent.run_id, id, 1);

    const duplicate = this.one<{ payload: Record<string, unknown> }>(
      await this.dataSource.query(SELECT_SPAN_SQL, [traceId, spanId]),
    );
    if (duplicate) {
      const stored = this.storedHandle(duplicate.payload);
      if (stored) return { ...stored, idempotent: true };
    }

    const policy = this.resolvePolicy(node, parent);
    const branchRows = rowsOf<BranchRow>(
      await this.dataSource.query(SELECT_BRANCHES_SQL, [id, parent.run_id]),
    );
    const branchResults = branchRows.map((row) => this.toBranchView(row));
    const strategy = evaluateJoinStrategy(policy, branchResults);
    const binding = this.one<BindingRow>(
      await this.dataSource.query(SELECT_BINDING_SQL, [parent.node_id]),
    );
    const policyVersion =
      (typeof parent.input_snapshot?.policyVersion === "string"
        ? parent.input_snapshot.policyVersion
        : null) ??
      binding?.policy_version ??
      null;

    let decision: OrchestrationBrainDecision | null = null;
    if (policy === "brain" && strategy.ready) {
      try {
        decision =
          (await this.brain?.decide({
            runId: parent.run_id,
            nodeRunId: id,
            policyVersion,
            branchResults,
            options: [...branchResults.map((b) => b.nodeRunId), "none"],
          })) ?? null;
      } catch {
        decision = null;
      }
      if (!decision) {
        throw new AppError(ErrorCode.ORCH_BRAIN_DECISION_REQUIRED, {
          nodeRunId: id,
        });
      }
    }

    const chosen =
      policy === "brain"
        ? (decision?.chosen ?? strategy.chosen)
        : strategy.chosen;
    const rationale =
      policy === "brain" && decision?.rationale
        ? decision.rationale
        : strategy.rationale;
    const outcome: JoinHandle["outcome"] =
      policy === "brain" && decision
        ? decision.needsHuman
          ? "needs_human"
          : chosen === "none" || chosen === null
            ? "failed"
            : "success"
        : strategy.outcome;
    const final = outcome === "success" || outcome === "failed";

    const existing = this.one<{
      id: string;
      status: string;
      chosen: string | null;
      rationale: string | null;
      decision_id: string | null;
    }>(await this.dataSource.query(SELECT_MERGE_SQL, [id]));
    if (existing && existing.status !== "proposed") {
      return this.existingHandle(
        id,
        parent.run_id,
        policy,
        existing,
        branchResults,
        spanId,
      );
    }

    const mergeDecisionId = existing?.id ?? idOf();
    const decidedBy =
      policy === "brain" ? (decision?.decidedBy ?? "brain") : "brain";
    const decidedAt = final ? new Date() : null;
    const status = final ? "decided" : "proposed";
    const slaAt =
      policy === "brain" && decision?.needsHuman
        ? (this.dateOf(decision.slaAt) ?? afterMinutes(SLA_MS))
        : null;
    /**
     * 在途分支的取消面：与 merge 侧 `CANCEL_SHORT_CIRCUIT_BRANCH_SQL` 同一语义——
     * **只取消 running/queued**。`escalated`/`blocked` 是人工介入中的状态，留给
     * takeover/cancel/resume 收敛；已终态一格不动。本服务的 TS 判据与
     * `CANCEL_BRANCH_SQL` 都引用 `SHORT_CIRCUIT_CANCELLABLE_STATES`；merge 适配器
     * 目前以同一字面集合内联（并行切片持有该文件，本切片不改），语义以该导出为准。
     *
     * 触发时机只有一种：`any` 策略已经有成功分支，其余在途分支再产出也没有意义。
     * 其余路径不需要也不允许取消：
     * - `strategy.outcome === "failed"` 只会在全部分支进入 `ALL_TERMINAL` 后成立
     *   （含 escalated/blocked），此时没有 running/queued 可取消。旧实现在这里用
     *   `!SUCCESS_TERMINAL` 把 escalated/blocked 一并 cancel——正是与 merge 相反、
     *   把「等人」变成「已取消」的那处；
     * - `pending` / `needs_human` 说明裁决尚未成立，取消等于提前处死仍在产出的分支。
     *
     * 若将来出现「不立刻收敛 run 就永远不前进」的场景，正确做法是把 join 节点标成
     * `blocked` 等人工，而不是自动 cancel 人工态：自动取消会让审批面与 `sla_at`
     * 到期事实同时失真（取舍理由与 merge 适配器类注释一致）。
     */
    const candidates =
      policy === "any" && strategy.outcome === "success"
        ? branchResults
            .filter(
              (b) =>
                b.nodeRunId !== chosen &&
                isShortCircuitCancellableState(b.state),
            )
            .map((b) => b.nodeRunId)
        : [];

    let handle: JoinHandle;
    try {
      handle = await this.dataSource.transaction(async (manager) => {
        // 同一事务内先记 brain/needsHuman 裁决事实，再记 join 判定；1ms 的
        // 时间戳差保证 getTrace 按 started_at 排序时 decision 恒在 join 前。
        const spanBase = Date.now();
        const spanStartedAt = new Date(spanBase);
        if (decision) {
          await writeTraceSpan(manager, {
            traceId,
            spanId: traceSpanId("decision", parent.run_id, id, 1),
            kind: "decision",
            runId: parent.run_id,
            nodeRunId: id,
            parentSpanId: traceSpanId("fork", parent.run_id, id, 1),
            payload: {
              decisionKeys: keyNames(decision),
              needsHuman: Boolean(decision.needsHuman),
              decidedBy: decision.decidedBy ?? null,
              policy,
            },
            brainVersion:
              decision.brainVersion ?? binding?.policy_version ?? null,
            startedAt: spanStartedAt,
          });
        }
        if (existing) {
          await manager.query(UPDATE_MERGE_SQL, [
            mergeDecisionId,
            JSON.stringify(branchResults),
            decision?.decisionId ?? null,
            final ? chosen : null,
            rationale,
            final ? decidedBy : null,
            final ? policyVersion : policyVersion,
            slaAt,
            status,
            decidedAt,
          ]);
        } else {
          await manager.query(INSERT_MERGE_SQL, [
            mergeDecisionId,
            parent.run_id,
            id,
            policy,
            JSON.stringify(branchResults),
            decision?.decisionId ?? null,
            final ? chosen : null,
            rationale,
            final ? decidedBy : null,
            policyVersion,
            slaAt,
            status,
            decidedAt,
          ]);
        }
        if (final) {
          await manager.query(UPDATE_PARENT_RESULT_SQL, [
            id,
            JSON.stringify({
              ...result,
              join: {
                policy,
                outcome,
                chosen,
                mergeDecisionId,
                decidedBy,
                policyVersion,
              },
            }),
          ]);
        }
        // 以条件写实际命中的分支为准，避免把并发人工取消误记为 any 短路。
        const cancelledNodeRunIds = await this.cancelBranches(
          manager,
          candidates,
        );
        const next: JoinHandle = {
          nodeRunId: id,
          runId: parent.run_id,
          joinPolicy: policy,
          outcome,
          chosen,
          rationale,
          mergeDecisionId,
          decisionId: decision?.decisionId ?? null,
          branchResults,
          cancelledNodeRunIds,
          idempotent: false,
          spanId,
        };
        await writeTraceSpan(manager, {
          traceId,
          spanId,
          runId: parent.run_id,
          nodeRunId: id,
          kind: "join",
          payload: {
            // 幂等读回依赖 result 的句柄形状；自由文本（brain rationale）与分支
            // 结果正文是唯一可能带业务值的字段，落 span 前统一置 null（脱敏）。
            // 它们的持久副本分别是 merge_decision.rationale 与该分支 node_run.result。
            result: this.joinTraceResult(next),
            resultKeys: keyNames(result),
            policy,
            branchKeys: branchResults.map((b) => b.nodeRunId),
            decisionKeys: decision ? keyNames(decision) : [],
          },
          employeeId: binding?.employee_id ?? null,
          cloneId: binding?.clone_id ?? null,
          principalId: binding?.owner_user_id ?? parent.owner_user_id ?? null,
          brainVersion:
            decision?.brainVersion ?? binding?.policy_version ?? null,
          managerEmployeeId: binding?.manager_employee_id ?? null,
          humanOwnerUserId: binding?.human_owner_user_id ?? null,
          parentSpanId: traceSpanId("fork", parent.run_id, id, 1),
          startedAt: new Date(spanBase + 1),
        });
        if (cancelledNodeRunIds.length) {
          await writeGraphEndIfComplete(manager, {
            traceId,
            runId: parent.run_id,
            startedAt: new Date(spanBase + 2),
          });
        }
        return next;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const raced = this.one<{ payload: Record<string, unknown> }>(
          await this.dataSource.query(SELECT_SPAN_SQL, [traceId, spanId]),
        );
        const stored = this.storedHandle(raced?.payload);
        if (stored) return { ...stored, idempotent: true };
      }
      throw err;
    }

    for (const branchId of handle.cancelledNodeRunIds) {
      const branch = branchRows.find((row) => row.id === branchId);
      if (branch) await this.releaseCancelledBranch(branch);
    }
    return handle;
  }

  /**
   * 从 join span 的 payload 读回已提交句柄。payload 有意不含自由文本
   * （rationale 落 null），这里补回空串保持 JoinHandle 形状；权威文本在
   * merge_decision.rationale。
   */
  private storedHandle(
    payload: Record<string, unknown> | undefined,
  ): JoinHandle | null {
    const stored = payload?.result as
      | (Omit<JoinHandle, "rationale"> & { rationale?: string | null })
      | undefined;
    if (!stored) return null;
    return { ...stored, rationale: stored.rationale ?? "" };
  }

  /** 落 span 前脱敏投影：rationale / 分支结果正文置 null，只留结构键。 */
  private joinTraceResult(next: JoinHandle): Record<string, unknown> {
    return {
      ...next,
      rationale: null,
      branchResults: next.branchResults.map((branch): BranchResultView => ({
        ...branch,
        result: null,
      })),
    };
  }

  private snapshotError(
    nodeRunId: string,
    layer: string,
    extra: Record<string, unknown> = {},
  ): AppError {
    return new AppError(ErrorCode.ORCH_FORK_SNAPSHOT_INVALID, {
      nodeRunId,
      layer,
      ...extra,
    });
  }

  private checkChildren(
    parent: NodeRunRow,
    node: NodeRow | null,
    binding: BindingRow | null,
    children: ForkChildInput[],
  ): CheckedChild[] {
    const limit =
      typeof node?.config?.maxFanout === "number" && node.config.maxFanout > 0
        ? node.config.maxFanout
        : DEFAULT_FANOUT;
    if (children.length > limit) {
      throw this.snapshotError(parent.id, "fanout", { limit });
    }
    if (!isUuid(parent.budget_allocation_id)) {
      throw this.snapshotError(parent.id, "budget");
    }
    const parentVersion =
      (typeof parent.input_snapshot?.policyVersion === "string"
        ? parent.input_snapshot.policyVersion
        : null) ??
      binding?.policy_version ??
      null;
    if (!parentVersion) throw this.snapshotError(parent.id, "policy");
    if (!binding || !isObject(binding.grant_snapshot)) {
      throw this.snapshotError(parent.id, "grant");
    }
    const rootSnapshot = parent.input_snapshot ?? {};
    return children.map((child) => {
      if (
        !isUuid(child?.nodeId) ||
        !isUuid(child?.employeeId) ||
        !isUuid(child?.businessObjectId) ||
        !Array.isArray(child?.messageIds) ||
        child.messageIds.length === 0 ||
        !child.messageIds.every((m) => typeof m === "string" && m.length > 0) ||
        typeof child?.memoryVersion !== "string" ||
        !child.memoryVersion.trim()
      ) {
        throw this.snapshotError(parent.id, "context", {
          childNodeId: typeof child?.nodeId === "string" ? child.nodeId : null,
        });
      }
      if (
        typeof child.policyVersion !== "string" ||
        child.policyVersion.trim() !== parentVersion
      ) {
        throw this.snapshotError(parent.id, "policy", {
          childNodeId: child.nodeId,
        });
      }
      if (
        !isObject(child.grantSnapshot) ||
        !isDeepSubset(child.grantSnapshot, binding.grant_snapshot)
      ) {
        throw this.snapshotError(parent.id, "grant", {
          childNodeId: child.nodeId,
        });
      }
      const budgetRu = ruToText(child.budgetRu);
      if (!budgetRu) {
        throw this.snapshotError(parent.id, "budget", {
          childNodeId: child.nodeId,
        });
      }
      return {
        input: child,
        budgetRu,
        dedupeKey: child.dedupeKey?.trim() || idOf(),
        snapshot: {
          context: {
            messageIds: child.messageIds,
            memoryVersion: child.memoryVersion,
          },
          policy: child.policyVersion,
          grant: child.grantSnapshot,
          budget: {
            allocationId: parent.budget_allocation_id,
            reservedRu: budgetRu,
          },
          forkParentNodeRunId: parent.id,
          forkBudgetRu: budgetRu,
          businessObjectId: child.businessObjectId,
          ...(isObject(rootSnapshot) &&
          typeof rootSnapshot.correlationId === "string"
            ? { correlationId: rootSnapshot.correlationId }
            : {}),
        },
      };
    });
  }

  private async rootWorkItemId(
    parent: NodeRunRow,
    manager: EntityManager,
  ): Promise<string | null> {
    const rows = rowsOf<{ root_work_item_id: string }>(
      await manager.query(
        `SELECT "root_work_item_id" FROM "orchestration_run" WHERE "id" = $1::uuid`,
        [parent.run_id],
      ),
    );
    return rows[0]?.root_work_item_id ?? null;
  }

  private resolvePolicy(node: NodeRow | null, parent: NodeRunRow): JoinPolicy {
    const raw = parent.join_policy ?? node?.join_policy ?? null;
    if (!node || !isJoinableNodeType(node.node_type)) {
      throw new AppError(ErrorCode.ORCH_JOIN_STRATEGY_INVALID, {
        nodeRunId: parent.id,
        joinPolicy: raw,
        nodeType: node?.node_type ?? null,
      });
    }
    if (raw === null) return "brain";
    if (!JOIN_POLICIES.includes(raw)) {
      throw new AppError(ErrorCode.ORCH_JOIN_STRATEGY_INVALID, {
        nodeRunId: parent.id,
        joinPolicy: raw,
        nodeType: node.node_type,
      });
    }
    return raw;
  }

  private toBranchView(row: BranchRow): BranchResultView {
    const snapshot = isObject(row.input_snapshot) ? row.input_snapshot : {};
    return {
      nodeRunId: row.id,
      state: row.state,
      result: isObject(row.result) ? row.result : null,
      budgetRu:
        typeof snapshot.forkBudgetRu === "string"
          ? snapshot.forkBudgetRu
          : null,
    };
  }

  private one<T>(value: unknown): T | null {
    return rowsOf<T>(value)[0] ?? null;
  }

  private dateOf(value: unknown): Date | null {
    if (value instanceof Date) return value;
    if (typeof value === "string" || typeof value === "number") {
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  }

  private existingHandle(
    nodeRunId: string,
    runId: string,
    policy: JoinPolicy,
    existing: {
      id: string;
      chosen: string | null;
      rationale: string | null;
      decision_id: string | null;
    },
    branchResults: BranchResultView[],
    spanId: string,
  ): JoinHandle {
    return {
      nodeRunId,
      runId,
      joinPolicy: policy,
      outcome: existing.chosen ? "success" : "pending",
      chosen: existing.chosen,
      rationale: existing.rationale ?? "既有 join 判定",
      mergeDecisionId: existing.id,
      decisionId: existing.decision_id,
      branchResults,
      cancelledNodeRunIds: [],
      idempotent: true,
      spanId,
    };
  }

  private async cancelBranches(
    manager: EntityManager,
    candidates: string[],
  ): Promise<string[]> {
    const cancelled: string[] = [];
    for (const id of candidates) {
      const updated = rowsOf(
        await manager.query(CANCEL_BRANCH_SQL, [
          id,
          [...SHORT_CIRCUIT_CANCELLABLE_STATES],
        ]),
      );
      if (!updated.length) continue;
      await manager.query(CANCEL_AGENT_RUN_SQL, [id]);
      cancelled.push(id);
    }
    return cancelled;
  }

  /** 仅在 join、分支终态和追踪事务提交后释放外部资源。 */
  private async releaseCancelledBranch(branch: BranchRow): Promise<void> {
    try {
      const lease = this.one<{ id: string; fencing_token: string | number }>(
        await this.dataSource.query(SELECT_LEASE_SQL, [`node:${branch.id}`]),
      );
      if (lease && tokenOf(lease.fencing_token) !== null) {
        await this.leases.release(lease.id, lease.fencing_token);
      }
    } catch {
      // 租约可能自然过期；取消状态已落库，不能被补偿失败回滚。
    }
    if (branch.budget_allocation_id && branch.input_snapshot?.forkBudgetRu) {
      try {
        await claimForkBudgetRelease(
          { dataSource: this.dataSource, budget: this.budget },
          {
            nodeRunId: branch.id,
            allocationId: branch.budget_allocation_id,
            forkBudgetRu: String(branch.input_snapshot.forkBudgetRu),
          },
        );
      } catch {
        // 同上：释放失败只记入 span/后续对账，不撤销已提交的取消事实。
      }
    }
  }

  private async writeFailureSpan(
    traceId: string,
    runId: string,
    nodeRunId: string,
    layer: unknown,
    binding: BindingRow | null,
  ): Promise<void> {
    try {
      await this.dataSource.transaction(async (manager) => {
        await writeTraceSpan(manager, {
          traceId,
          spanId: traceSpanId("fork", runId, nodeRunId, 0),
          runId,
          nodeRunId,
          kind: "fork",
          payload: { ok: false, layer: layer ?? "unknown" },
          employeeId: binding?.employee_id ?? null,
          cloneId: binding?.clone_id ?? null,
          principalId: binding?.owner_user_id ?? null,
          brainVersion: binding?.policy_version ?? null,
          managerEmployeeId: binding?.manager_employee_id ?? null,
          humanOwnerUserId: binding?.human_owner_user_id ?? null,
        });
      });
    } catch {
      // trace 写入是审计旁路；不能把 422 变成 500。
    }
  }
}
