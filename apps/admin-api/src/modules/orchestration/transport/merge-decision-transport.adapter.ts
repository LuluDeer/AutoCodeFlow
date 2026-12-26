// ALLOW: P4-D 裁决节点真传输：分支聚合 + 三策略裁决 + brain 端口 + 短途取消 + 预算租约收口集中在一个事务（commit 366 行），拆开会让「裁决成立与副作用同事务」这条不变量跨文件；拆分属独立重构任务（2026-12-15 实测 1062 非注释行、分支密度 21.6）。
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource, type EntityManager } from "typeorm";

import type { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import {
  DOMAIN_EVENTS,
  type OrchestrationMergeDecidedEventPayload,
} from "../../../common/events/domain-events";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  ORCH_BUDGET_PORT,
  ORCH_LEASE_PORT,
  type OrchBudgetPort,
  type OrchLeasePort,
} from "../dispatch/employee-lease-budget.port";
import type { OrchestrationDispatchAgentNodeInput } from "../dispatch/orchestration-dispatch.port";
import {
  JOIN_POLICIES,
  type JoinPolicy,
} from "../entities/orchestration-node.entity";
import {
  CANCEL_AGENT_RUN_SQL,
  SELECT_LEASES_BY_HOLDER_SQL,
} from "../intervention/intervention-reclaim.util";
import {
  ORCH_BRAIN_DECISION_PORT,
  type BranchResultView,
  type OrchestrationBrainDecision,
  type OrchestrationBrainDecisionPort,
} from "../join/dto/join.dto";
import type { OrchestrationEscalationNotifierService } from "../intervention/orchestration-escalation-notifier.service";
import { evaluateJoinStrategy } from "../join/orchestration-join.service";
import {
  afterMinutes,
  idOf,
  isObject,
  rowsOf,
  tokenOf,
} from "../join/orchestration-shared.util";
import {
  traceSpanId,
  writeGraphEndIfComplete,
  writeTraceSpan,
} from "../trace-writer.util";
import { claimForkBudgetRelease } from "../sweep/fork-budget-release-claim.util";
import {
  parseMergeMode,
  synthesizeMergeBranches,
  type MergeMode,
  type MergeSynthesisResult,
} from "./merge-decision-modes.util";
import {
  planNodeBudgetSettlement,
  executeNodeBudgetSettlement,
  writeBudgetCompensation,
} from "./node-budget-settlement.util";
import type { OrchestrationNodeRoute } from "./script-sop-transport.adapter";
import {
  FINALIZE_NODE_RUN_SQL,
  INSERT_CHECKPOINT_SQL,
  INSERT_NODE_END_SPAN_SQL,
  LOCK_NODE_RUN_SQL,
  SELECT_ACTIVE_LEASE_SQL,
  SELECT_BUDGET_RESERVED_SQL,
  SELECT_RUN_TRACE_SQL,
  asText,
  checkpointKindFor,
  resolveNodeBudgetAmount,
  tokensEqual,
} from "./transport-support.util";

/**
 * P4-D · T3：`merge_decision`（多分支裁决）节点的真传输与终态。
 *
 * ## 只做「聚合 + 判定 + 落库」，不做「执行」
 * merge 节点没有会话、也没有 Task 载体：它的输入是**上游分支的产出**，输出是
 * 一条 `merge_decision` 事实 + 节点终态（或人工态）。故本适配器只做四件事：
 * 幂等建/复用 `merge_decision` 行 → 聚合分支结果 → 取判定（all/any 用 join 的
 * 纯判定面，brain 走 `ORCH_BRAIN_DECISION_PORT`）→ 条件写节点终态 + 检查点 +
 * span。**绝不复制裁决引擎**：三策略判定直接复用 `evaluateJoinStrategy`，
 * brain 只把分支事实交给既有端口。
 *
 * ## 分支结果契约（`merge_decision.branch_results`）
 * 元素形状（`MergeBranchResult`，是 join 的 `BranchResultView` 的超集，
 * 故同一数组可直接喂给 `evaluateJoinStrategy`）：
 *
 * | 字段 | 含义 |
 * |---|---|
 * | `nodeRunId` | 分支的 `orchestration_node_run.id`；未起跑的入边分支以 `nodeId` 占位 |
 * | `nodeId` / `nodeKey` / `branchKey` | 分支节点标识与边上的 `branch_key`（审计用） |
 * | `source` | `fork`（本 merge 节点的 fork 子节点）或 `edge`（入边前驱） |
 * | `state` | 分支 `node_run.state`；无 node_run 时为 `not_started` |
 * | `result` | 分支产出原文，**唯一致业务值的字段**；没有就是 `null`（不凭空造） |
 * | `budgetRu` | fork 子分支的预留额（`input_snapshot.forkBudgetRu`）；入边分支恒 `null` |
 *
 * 分支来源按可信度降序：① 本节点的 fork 子节点（`input_snapshot->>'forkParentNodeRunId'`
 * 指向本节点，与 `OrchestrationJoinService.reportResult` 同一寻址面）；② 入边前驱
 * （`orchestration_edge.to_node_id` = 本节点，取同 run 内每个前驱的**最新 attempt**）。
 * 两者都为空 ⇒ 分支集为空 ⇒ all/any 一律 pending（fail-closed，不假装成功）。
 *
 * `chosen` 取值域：any 胜出分支的 `nodeRunId`、all 成功的 `'all'`、失败的 `'none'`、
 * brain 由端口给出（`'none'` 视为失败）。
 *
 * ## 终态与 fail-closed
 * - 自动裁决成功 ⇒ 节点 `succeeded` + `merge_decision.status='decided'`（`chosen`/
 *   `rationale`/`decided_by`/`policy_version` 齐备以过 `chk_merge_decided_fields`）
 *   + `node_done` 检查点 + `join` span + 预算满额结算 + 租约释放。
 * - 判定失败 ⇒ 节点 `failed` + `decided/chosen='none'` + `node_failed` + 预算释放。
 * - 分支未齐备 ⇒ **节点保持 running**、`merge_decision` 停在 `proposed`（只刷新快照），
 *   零终态写入——「跑完」永远让位于「判定成立」。
 * - brain 端口返回 `null`（未注册 adapter / 红档需人工 / 异常）或 `needsHuman`
 *   ⇒ 节点 `escalated`（写 `sla_at`，满足 `chk_orch_node_run_sla`）+ `merge_decision`
 *   留在 `proposed`（**绝不自动 applied**），等人工。
 *
 * ## 等待期没有会话载体（重要，跨切片事实）
 * `merge_decision` 节点在「等分支聚合 / 等 brain 裁决」期间**保持 `running` 且
 * 不绑定任何 `agent_sessions` 行**：它的输入是上游 node_run 的产出，没有会话可开。
 * 因此它**不能留在 reconciler 的会话候选集里**——`SELECT_RUNNING_NODES_SQL` 会让
 * 「未绑定会话超 graceMs」把它按 `TRANSPORT_SETUP_FAILED(agent_session_not_bound)`
 * 判死，那是错误归因（节点没失联，是在等）。该 SQL 归 lead 所有，本文件不改；
 * 排除集需要补上 `merge_decision`（已写进汇报）。
 *
 * ## 自己负责的超时收口（不依赖 reconciler）
 * 等待期在 `sla_at`（start 按 `node.sla_ms` 写下）到期时由本适配器**自己**升级：
 * 节点 `escalated` + `sla_at` + `merge_decision` 留 `proposed` + `await_approval`
 * 检查点（reason=`merge_wait_timeout`）。节点没配 `sla_ms` 时，pending 这一拍会把
 * `started_at + 30min` 补进 `sla_at`（只补空值），于是既有本地判定、也有
 * `sweepSlaBreaches` 同一条事实兜底 —— 不会无限挂着。
 *
 * ## 幂等与失败面
 * - `uq_merge_node_run` + `ON CONFLICT DO NOTHING`：重复 dispatch 零新增行；
 * - 节点终态用 `state='running'` 条件写（与 `AgentNodeCompletionService` 同一赢家
 *   判据）：第二次裁决命中 0 行 ⇒ 让位，不写 span、不动预算、不放租约；
 * - 旧 fencing token ⇒ `ORCH_CHECKPOINT_FENCED`(409) 且零写入（事务内二次校验）；
 * - `merge_decision` 的 CHECK 违反（23514）**原样抛出**，事务回滚，绝不吞成成功。
 *
 * ## 在途兄弟分支的取消（`cancelledNodeRunIds`）
 * 裁决一旦成立（any 短路成功、all 失败短路、brain 给出成功/失败结论），其余仍在
 * `running`/`queued` 的 **fork 子分支**就再没有产出价值：它们会继续烧预算、占租约
 * 直到自己跑完或 SLA 到期。故在写终态的**同一事务**里把它们的 `node_run` 条件写成
 * `cancelled`，事务提交后释放各自的 fork 预算切片与租约（复用干预服务的同一套
 * release 与 SQL 事实源，见 `intervention-reclaim.util`）。分支归因落在各自的
 * `node.end` span 上（`reason=cancelled_by_merge_shortcircuit`），不伪造检查点
 * （`chk_checkpoint_kind` 只有五个值，没有「被上游取消」这一类）。
 *
 * 三条边界（单测 + 真 PG e2e 逐条钉住）：
 * - **只认 `running`/`queued`**：条件写的状态谓词就是唯一判据，0 行即零新增，
 *   故重复裁决幂等（第二拍节点已终态，本来也早退了）；
 * - **已终态分支一格不动**：`succeeded`/`failed`/`cancelled`/`taken_over` 不在谓词
 *   里——改写它们的终态等于篡改既有归因，而它们也不会再烧预算；
 * - **`escalated`/`blocked` 绝不自动取消**：两者都是「人工介入中」的状态
 *   （`escalated` 在等审批、`blocked` 在等 resume）。自动取消会把「等人」变成
 *   「已取消」，既丢掉人工接手的机会，也让审批面凭空少一行、让 `sla_at` 上的
 *   到期事实失去意义。它们只能由人工 resume/cancel 收敛。
 *
 * 取消面只覆盖 `fork` 子分支（`input_snapshot.forkParentNodeRunId` 指向本节点，
 * 由本 merge 独占）；与 `OrchestrationJoinService` 的 `cancelIds` 同一寻址面
 * （它也只从 `SELECT_BRANCHES_SQL` 的 fork 子行里取取消集）。入边前驱（`edge`
 * 分支）可能同时喂给别的下游 join，取消它超出本节点的裁决权，留给干预面。
 *
 * ## 为什么复用「语义」而不直接调用 `OrchestrationInterventionService.cancel`
 * 人工 cancel 是对节点的**人对节点**契约：要 actor 授权、幂等键、
 * `orchestration_intervention` 审计行，且对持有 active 租约的目标强制要求 holder
 * token（否则 409 FENCED）——机器在这条自动裁决路径上既没有 actor，也没有那些
 * token，硬调只会得到 401/409 而不是一次干净的收敛。故这里复用它的**事实源与补偿
 * 语义**，不另造状态机：同一份条件写判据（`state` 谓词）、同一组
 * `intervention-reclaim.util` 的 SQL 常量（`CANCEL_AGENT_RUN_SQL`、
 * `SELECT_LEASES_BY_HOLDER_SQL`）、同一套补偿顺序（按 holderRunId 释放租约 → 按
 * `forkBudgetRu` 退回切片）。
 */
const MERGE_NODE_TYPE = "merge_decision";
/** 与 `node-runtime.service` 的兜底同口径：保证 `policy_version` 非空以过 CHECK。 */
const DEFAULT_POLICY_VERSION = "p4b-1";
/** brain 红档/未注册时的人工兜窗（与 join 的 SLA 同值）。 */
const MERGE_SLA_MS = 30 * 60 * 1000;

const SELECT_NODE_RUN_SQL = `
  SELECT "id","run_id" AS "runId","node_id" AS "nodeId","state","attempt",
         "join_policy" AS "joinPolicy","input_snapshot" AS "inputSnapshot",
         "budget_allocation_id" AS "budgetAllocationId",
         "owner_user_id" AS "ownerUserId",
         "checkpoint_seq" AS "checkpointSeq",
         "started_at" AS "startedAt","sla_at" AS "slaAt"
    FROM "orchestration_node_run" WHERE "id" = $1::uuid
`;
const SELECT_NODE_SQL = `
  SELECT "id","node_type" AS "nodeType","node_key" AS "nodeKey",
         "join_policy" AS "joinPolicy","config"
    FROM "orchestration_node" WHERE "id" = $1::uuid
`;
const SELECT_FORK_BRANCHES_SQL = `
  SELECT "id","node_id" AS "nodeId","state","result",
         "input_snapshot" AS "inputSnapshot"
    FROM "orchestration_node_run"
   WHERE "input_snapshot"->>'forkParentNodeRunId' = $1
   ORDER BY "dedupe_key"
`;
const SELECT_EDGE_BRANCHES_SQL = `
  SELECT DISTINCT ON (edge."from_node_id")
         edge."from_node_id" AS "nodeId",
         edge."branch_key" AS "branchKey",
         node."node_key" AS "nodeKey",
         run."id" AS "nodeRunId",
         run."state" AS "state",
         run."result" AS "result"
    FROM "orchestration_edge" edge
    LEFT JOIN "orchestration_node" node ON node."id" = edge."from_node_id"
    LEFT JOIN "orchestration_node_run" run
      ON run."node_id" = edge."from_node_id" AND run."run_id" = $2::uuid
   WHERE edge."to_node_id" = $1::uuid
   ORDER BY edge."from_node_id", run."attempt" DESC NULLS LAST
`;
const SELECT_MERGE_SQL = `
  SELECT "id","status","chosen","rationale","decided_by" AS "decidedBy",
         "decision_id" AS "decisionId","policy_version" AS "policyVersion",
         "sla_at" AS "slaAt"
    FROM "merge_decision" WHERE "node_run_id" = $1::uuid
`;
const INSERT_MERGE_SQL = `
  INSERT INTO "merge_decision"
    ("id","run_id","node_run_id","join_policy","branch_results","decision_id",
     "chosen","rationale","decided_by","policy_version","sla_at","status",
     "created_at","decided_at")
  VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5::jsonb,$6::uuid,$7,$8,$9,$10,
          $11::timestamptz,$12,now(),$13::timestamptz)
  ON CONFLICT ("node_run_id") DO NOTHING
  RETURNING "id"
`;
const UPDATE_MERGE_SQL = `
  UPDATE "merge_decision"
     SET "branch_results" = $2::jsonb, "decision_id" = $3::uuid, "chosen" = $4,
         "rationale" = $5, "decided_by" = $6, "policy_version" = $7,
         "sla_at" = $8::timestamptz, "status" = $9, "decided_at" = $10::timestamptz
   WHERE "node_run_id" = $1::uuid AND "status" IN ('proposed','decided')
  RETURNING "id"
`;
/**
 * 人工态：`escalated` 必须带 `sla_at`（`chk_orch_node_run_sla`），且不改 `finished_at`。
 *
 * `result` 用 `||` **合并**而不是整体覆盖：这张表上的 `result` 是多方共写的共享事实
 * （完成回写、SLA 违约标记、升级通知占位 `escalationNotifiedAttempt`）。覆盖式写法会把
 * 「已经为这个 attempt 发过通知」的占位抹掉，让同一 attempt 的第二次升级重复打扰值班人。
 */
const ESCALATE_NODE_RUN_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'escalated', "sla_at" = $2::timestamptz,
         "result" = COALESCE("result", '{}'::jsonb) || $3::jsonb,
         "checkpoint_seq" = "checkpoint_seq" + 1
   WHERE "id" = $1::uuid AND "state" = 'running'
   RETURNING "checkpoint_seq" AS "checkpointSeq"
`;
/**
 * 等待窗口兜底：节点没配 `sla_ms` 时 `started_at` 上没有到期事实，这里补一条
 * 「等分支/等裁决」的到期时刻。**只补空值**（`sla_at IS NULL`）：既有到期时刻
 * 属于迁移/start 写下的事实，不能被一次重新派发改写；`state='running'` 谓词保证
 * 已升级/已终态的行一格不动。
 */
const SET_NODE_WAIT_SLA_SQL = `
  UPDATE "orchestration_node_run"
     SET "sla_at" = $2::timestamptz
   WHERE "id" = $1::uuid AND "state" = 'running' AND "sla_at" IS NULL
   RETURNING "id"
`;
const SELECT_AGENT_RUN_SQL = `
  SELECT "id","attempt","employee_id" AS "employeeId",
         "work_item_id" AS "workItemId","clone_id" AS "cloneId",
         "session_id" AS "sessionId"
    FROM "agent_run"
   WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int
   LIMIT 1
`;
/**
 * 在途分支的收敛写：**只认 `running`/`queued`**。
 *
 * 状态谓词就是「能不能被自动取消」的唯一判据，不靠调用方的 if：
 * - `succeeded`/`failed`/`cancelled`/`taken_over` 已终态 —— 改写它们等于篡改既有
 *   归因，且它们已经不再烧预算；
 * - `escalated`/`blocked` 是人工介入中的状态 —— 自动取消会把「等人」变成「已取消」，
 *   让审批面凭空少一行、让 `sla_at` 的到期事实失去意义（详见类注释）。
 * 条件写 0 行 ⇒ 已收敛/并发已取消/正在等人，调用方一律视为「零新增」跳过。
 */
const CANCEL_SHORT_CIRCUIT_BRANCH_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'cancelled', "finished_at" = now()
   WHERE "id" = $1::uuid AND "run_id" = $2::uuid
     AND "state" IN ('running','queued')
  RETURNING "id","attempt","budget_allocation_id" AS "budgetAllocationId",
            "input_snapshot" AS "inputSnapshot"
`;

interface NodeRunRow {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number | string;
  joinPolicy: string | null;
  inputSnapshot: Record<string, unknown> | null;
  budgetAllocationId: string | null;
  ownerUserId: number | null;
  checkpointSeq: number | string;
  startedAt: Date | string | null;
  slaAt: Date | string | null;
}

interface NodeRow {
  id: string;
  nodeType: string;
  nodeKey: string | null;
  joinPolicy: string | null;
  config: Record<string, unknown> | null;
}

interface ForkBranchRow {
  id: string;
  nodeId: string;
  state: string;
  result: Record<string, unknown> | null;
  inputSnapshot: Record<string, unknown> | null;
}

interface EdgeBranchRow {
  nodeId: string;
  branchKey: string | null;
  nodeKey: string | null;
  nodeRunId: string | null;
  state: string | null;
  result: Record<string, unknown> | null;
}

interface AgentRunRow {
  id: string;
  attempt: number | string;
  employeeId: string | null;
  workItemId: string | null;
  cloneId: string | null;
  sessionId: string | null;
}

interface MergeDecisionRow {
  id: string;
  status: string;
  chosen: string | null;
  rationale: string | null;
  decidedBy: string | null;
  decisionId: string | null;
  policyVersion: string | null;
  slaAt: Date | null;
}

/** 被收敛的在途分支（条件写命中行，带事务后释放预算/租约所需的列）。 */
interface CancelledBranchRow {
  id: string;
  attempt: number | string;
  budgetAllocationId: string | null;
  inputSnapshot: Record<string, unknown> | null;
}

/** 已提交取消的分支（事务提交后释放 fork 切片与租约的入参）。 */
interface CancelledBranch {
  nodeRunId: string;
  budgetAllocationId: string | null;
  inputSnapshot: Record<string, unknown> | null;
}

/** 分支结果元素（join 的 `BranchResultView` 超集；落 `merge_decision.branch_results`）。 */
export interface MergeBranchResult extends BranchResultView {
  nodeId: string;
  nodeKey: string | null;
  branchKey: string | null;
  source: "fork" | "edge";
}

type MergeOutcome = "success" | "failed" | "pending" | "needs_human";

interface MergePlan {
  outcome: MergeOutcome;
  /** 落 `merge_decision.status`：终局 decided；待判定/等人工 proposed。 */
  status: "proposed" | "decided";
  chosen: string | null;
  rationale: string;
  decidedBy: "brain" | "human" | "manager" | null;
  decisionId: string | null;
  brainVersion: string | null;
  policyVersion: string;
  slaAt: Date | null;
  /**
   * 等待窗口的到期时刻（仅 pending 有意义）：`sla_at` 为空时由本适配器补写，
   * 让「分支一直不齐备」既有自己的超时收口，也给 SLA sweep 留同一条事实。
   */
  waitSlaAt?: Date | null;
  /** 失败/升级归因（写 `node_run.result.reason` 与 span payload）。 */
  reason: string;
  /** 是否问过 brain 端口（决定是否补写 decision span）。 */
  brainConsulted: boolean;
  /** 汇合模式（缺省 select_branch 保持传统语义）。 */
  mergeMode?: MergeMode;
  /** 共识综合或对抗式复核的确定性产出（仅非 select_branch 模式存在）。 */
  synthesis?: MergeSynthesisResult | null;
}

@Injectable()
export class MergeDecisionTransportAdapter {
  private readonly logger = new Logger(MergeDecisionTransportAdapter.name);

  constructor(
    private readonly dataSource: DataSource,
    @Inject(ORCH_BUDGET_PORT)
    private readonly budget: OrchBudgetPort,
    @Inject(ORCH_LEASE_PORT)
    private readonly leases: OrchLeasePort,
    @Optional()
    @Inject(ORCH_BRAIN_DECISION_PORT)
    private readonly brain: OrchestrationBrainDecisionPort | null = null,
    /**
     * 升级通知（缺席即不通知）：本适配器把节点转 `escalated` 的地方与 SLA sweep /
     * checkpoint 走同一条判据（`result.escalationNotifiedAttempt`），所以「同一
     * attempt 被多处升级」不会重复打扰值班人。通知服务自身 fail-open，不抛。
     */
    @Optional()
    private readonly escalationNotifier: OrchestrationEscalationNotifierService | null = null,
    /**
     * A2A P0-2（W3-7）：领域事件总线（缺席即不发布，与 escalationNotifier 同款
     * fail-safe；事件是旁路，不影响裁决主链）。
     */
    @Optional()
    private readonly eventBus?: DomainEventBus,
  ) {}

  /**
   * 端口入口：判定并收敛一个已 `running` 的 `merge_decision` 节点。
   *
   * 抛错由 dispatch 记入 `failed`（不改节点终态）：本方法只在**已经决定**要写终态
   * 时才动节点；判定不成立时节点保持 `running` 等下一拍。
   */
  async dispatchMergeDecisionNode(
    input: OrchestrationDispatchAgentNodeInput,
    node: OrchestrationNodeRoute,
  ): Promise<void> {
    if (node?.nodeType && node.nodeType !== MERGE_NODE_TYPE) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: input.nodeRunId,
        nodeType: node.nodeType,
        reason: `unsupported_node_type:${node.nodeType}`,
      });
    }

    const nodeRun = await this.loadNodeRun(input.nodeRunId);
    if (!nodeRun) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        nodeRunId: input.nodeRunId,
      });
    }
    if (nodeRun.state !== "running") {
      // 已终态 / blocked / escalated / cancelled：没有可判的分支面，零写入。
      return;
    }
    const attempt = Number(nodeRun.attempt);
    if (Number.isInteger(attempt) && attempt !== input.attempt) {
      // 句柄属于旧 attempt：本 attempt 的判定由它自己的 dispatch 负责。
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: input.nodeRunId,
        attempt,
        requestedAttempt: input.attempt,
        reason: "attempt_mismatch",
      });
    }

    const fence = await this.resolveFence(
      nodeRun.id,
      input.lease?.fencingToken,
    );
    if (fence.state !== "ok") {
      throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
        nodeRunId: nodeRun.id,
        attempt,
        reason: fence.reason,
      });
    }

    const nodeRow = await this.loadNode(nodeRun.nodeId);
    if (!nodeRow || nodeRow.nodeType !== MERGE_NODE_TYPE) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: nodeRun.id,
        nodeType: nodeRow?.nodeType ?? null,
        reason: `unsupported_node_type:${nodeRow?.nodeType ?? "missing"}`,
      });
    }

    const policy = this.resolvePolicy(nodeRun, nodeRow);
    const mergeMode = this.resolveMergeMode(nodeRun, nodeRow);
    const policyVersion = this.resolvePolicyVersion(nodeRun, nodeRow);
    const branches = await this.collectBranches(nodeRun);
    const existing = await this.loadMergeDecision(nodeRun.id);
    // brain 端口调用发生在事务之外：AI/DB 往返不能占用行锁。
    const plan = await this.decide(
      nodeRun,
      policy,
      policyVersion,
      branches,
      existing,
      mergeMode,
      nodeRow.config,
    );

    await this.commit({
      input,
      nodeRun,
      attempt,
      fence,
      policy,
      branches,
      plan,
    });
  }

  // ── 判定 ────────────────────────────────────────────────────────────────

  /**
   * 纯判定 + （brain 时的）端口调用。**不做任何写入**，写入全部在 `commit` 的
   * 同一事务里，避免「先落一条 decided 再失败回滚不了」。
   */
  private async decide(
    nodeRun: NodeRunRow,
    policy: JoinPolicy,
    policyVersion: string,
    branches: MergeBranchResult[],
    existing: MergeDecisionRow | null,
    mergeMode: MergeMode = "select_branch",
    nodeConfig: Record<string, unknown> | null = null,
  ): Promise<MergePlan> {
    // ① 既有终局：只收敛节点状态，不重算、不改写既有裁决（幂等的读回面）。
    if (
      existing &&
      (existing.status === "decided" || existing.status === "applied")
    ) {
      const chosen = existing.chosen ?? null;
      const failed = chosen === null || chosen === "none";
      return {
        outcome: failed ? "failed" : "success",
        status: "decided",
        chosen,
        rationale:
          asText(existing.rationale) ?? `复用既有裁决（${existing.status}）`,
        decidedBy:
          (existing.decidedBy as MergePlan["decidedBy"] | null) ?? "brain",
        decisionId: existing.decisionId,
        brainVersion: null,
        policyVersion: asText(existing.policyVersion) ?? policyVersion,
        slaAt: existing.slaAt,
        reason: failed ? "existing_decision_rejected" : "existing_decision",
        brainConsulted: false,
      };
    }
    // ② 既有裁决已被取代/取消：节点判死，绝不按「无裁决」重跑一遍。
    if (
      existing &&
      (existing.status === "cancelled" || existing.status === "superseded")
    ) {
      return {
        outcome: "failed",
        status: "decided",
        chosen: "none",
        rationale: `既有裁决状态为 ${existing.status}，本节点不再自动通过`,
        decidedBy: "brain",
        decisionId: existing.decisionId,
        brainVersion: null,
        policyVersion: asText(existing.policyVersion) ?? policyVersion,
        slaAt: null,
        reason: `merge_decision_${existing.status}`,
        brainConsulted: false,
      };
    }

    // ③ 三策略判定：all/any 直接用 join 的纯判定面（不复制引擎）。
    const views: BranchResultView[] = branches;
    const strategy = evaluateJoinStrategy(policy, views);
    // `ready` 与 join 同口径：false ⇔ 还有分支非终态（brain 亦然）。
    const allTerminal = strategy.ready;
    // 等待窗口的到期时刻：节点自己的 sla_at 优先，其次 started_at + 兜底窗口。
    const waitSlaAt = this.waitDeadline(nodeRun);

    if (policy === "brain") {
      if (!allTerminal) {
        return this.pendingOrTimeout(
          strategy.rationale,
          policyVersion,
          waitSlaAt,
        );
      }
      if (mergeMode !== "select_branch") {
        return this.decideWithSynthesis(
          nodeRun,
          policy,
          policyVersion,
          branches,
          mergeMode,
          nodeConfig,
          "all",
        );
      }
      let decision: OrchestrationBrainDecision | null = null;
      try {
        decision =
          (await this.brain?.decide({
            runId: nodeRun.runId,
            nodeRunId: nodeRun.id,
            policyVersion,
            branchResults: views,
            options: [...branches.map((branch) => branch.nodeRunId), "none"],
          })) ?? null;
      } catch (err: unknown) {
        this.logger.warn(
          `Orchestration brain join port failed (fail-closed): nodeRun=${nodeRun.id} — ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        decision = null;
      }
      if (!decision) {
        return this.needsHumanPlan(
          "brain_port_unavailable",
          `brain 裁决端口未返回结论（未注册适配器或需人工），节点升级人工`,
          policyVersion,
          null,
          null,
        );
      }
      const rationale =
        asText(decision.rationale) ?? "brain 裁决引擎返回结论（未附理由）";
      if (decision.needsHuman) {
        return this.needsHumanPlan(
          "brain_decision_needs_human",
          rationale,
          asText(decision.policyVersion) ?? policyVersion,
          decision,
          this.dateOf(decision.slaAt) ?? afterMinutes(MERGE_SLA_MS),
        );
      }
      const chosen = asText(decision.chosen);
      if (!chosen || chosen === "none") {
        return {
          outcome: "failed",
          status: "decided",
          chosen: "none",
          rationale,
          decidedBy: "brain",
          decisionId: asText(decision.decisionId),
          brainVersion: asText(decision.brainVersion),
          policyVersion: asText(decision.policyVersion) ?? policyVersion,
          slaAt: null,
          reason: "brain_decision_rejected_all_branches",
          brainConsulted: true,
        };
      }
      return {
        outcome: "success",
        status: "decided",
        chosen,
        rationale,
        decidedBy: decision.decidedBy ?? "brain",
        decisionId: asText(decision.decisionId),
        brainVersion: asText(decision.brainVersion),
        policyVersion: asText(decision.policyVersion) ?? policyVersion,
        slaAt: null,
        reason: "brain_decision_applied",
        brainConsulted: true,
      };
    }

    // ③' all 的失败短路：任一分支已 failed ⇒ 结论已不可能成立，不再等其余在途分支
    // （它们会在终态事务里被收敛成 cancelled）。`evaluateJoinStrategy` 保持「齐备后
    // 判定」的共用面不动，短路事实由本适配器补，避免改 join 的判定语义。
    if (policy === "all" && !allTerminal) {
      const failedBranch = branches.find((branch) => branch.state === "failed");
      if (failedBranch) {
        const synthesis =
          mergeMode !== "select_branch"
            ? synthesizeMergeBranches(mergeMode, branches, {
                escalateOnConflict:
                  isObject(nodeConfig) &&
                  nodeConfig.escalateOnConflict === true,
              })
            : null;
        return {
          outcome: "failed",
          status: "decided",
          chosen: "none",
          rationale:
            `all 策略：分支 ${failedBranch.nodeRunId} 已失败，判定立即成立` +
            "（不等其余在途分支）",
          decidedBy: "brain",
          decisionId: null,
          brainVersion: null,
          policyVersion,
          slaAt: null,
          reason: "all_policy_failed_shortcircuit",
          brainConsulted: false,
          ...(synthesis ? { mergeMode, synthesis } : {}),
        };
      }
    }

    if (strategy.outcome === "success") {
      if (mergeMode !== "select_branch") {
        return this.decideWithSynthesis(
          nodeRun,
          policy,
          policyVersion,
          branches,
          mergeMode,
          nodeConfig,
          strategy.chosen ?? "all",
        );
      }
      return {
        outcome: "success",
        status: "decided",
        chosen: strategy.chosen,
        rationale: strategy.rationale,
        // 机器裁决一律 decided_by='brain'（与 join 同口径）；'human'/'manager' 只由
        // 人工干预面写入。
        decidedBy: "brain",
        decisionId: null,
        brainVersion: null,
        policyVersion,
        slaAt: null,
        reason: `${policy}_policy_satisfied`,
        brainConsulted: false,
      };
    }
    if (strategy.outcome === "failed") {
      const synthesis =
        mergeMode !== "select_branch"
          ? synthesizeMergeBranches(mergeMode, branches, {
              escalateOnConflict:
                isObject(nodeConfig) && nodeConfig.escalateOnConflict === true,
            })
          : null;
      return {
        outcome: "failed",
        status: "decided",
        chosen: "none",
        rationale: synthesis?.synthesizedSummary ?? strategy.rationale,
        decidedBy: "brain",
        decisionId: null,
        brainVersion: null,
        policyVersion,
        slaAt: null,
        reason: `${policy}_policy_rejected`,
        brainConsulted: false,
        ...(synthesis ? { mergeMode, synthesis } : {}),
      };
    }
    return this.pendingOrTimeout(strategy.rationale, policyVersion, waitSlaAt);
  }

  /**
   * 非 `select_branch` 模式（`synthesize_consensus` / `adversarial_review`）的确定性综合裁决：
   * - 全部失败 ⇒ `failed`；
   * - `adversarial_review` 检出高危阻断性冲突（或共识模式显式开启 `escalateOnConflict`）⇒
   *   `needs_human`（节点转 `escalated`，`merge_decision` 留 `proposed` 等人工）；
   * - 否则确定性综合通过，把 `synthesis` 写入节点结果供下游消费。
   */
  private async decideWithSynthesis(
    nodeRun: NodeRunRow,
    policy: JoinPolicy,
    policyVersion: string,
    branches: MergeBranchResult[],
    mergeMode: MergeMode,
    nodeConfig: Record<string, unknown> | null,
    defaultChosen: string,
  ): Promise<MergePlan> {
    const synthesis = synthesizeMergeBranches(mergeMode, branches, {
      escalateOnConflict:
        isObject(nodeConfig) && nodeConfig.escalateOnConflict === true,
    });

    const hasSucceeded = branches.some(
      (branch) => branch.state === "succeeded",
    );
    if (!hasSucceeded) {
      return {
        outcome: "failed",
        status: "decided",
        chosen: "none",
        rationale: synthesis.synthesizedSummary,
        decidedBy: "brain",
        decisionId: null,
        brainVersion: null,
        policyVersion,
        slaAt: null,
        reason: `${mergeMode}_all_branches_failed`,
        brainConsulted: false,
        mergeMode,
        synthesis,
      };
    }

    if (synthesis.requiresHumanEscalation) {
      return {
        outcome: "needs_human",
        status: "proposed",
        chosen: null,
        rationale: synthesis.synthesizedSummary,
        decidedBy: null,
        decisionId: null,
        brainVersion: null,
        policyVersion,
        slaAt: afterMinutes(MERGE_SLA_MS),
        reason: `${mergeMode}_conflict_escalation`,
        brainConsulted: false,
        mergeMode,
        synthesis,
      };
    }

    // 当策略为 brain 且外部 brain 端口已注册时，尊重 brain 明确的人工升级或拒绝结论；
    // 未注册 brain 端口时直接以确定性综合结论收敛，避免阻塞共识/对抗复核节点。
    if (policy === "brain" && this.brain) {
      try {
        const decision = await this.brain.decide({
          runId: nodeRun.runId,
          nodeRunId: nodeRun.id,
          policyVersion,
          branchResults: branches,
          options: [
            ...branches.map((branch) => branch.nodeRunId),
            "all",
            "none",
          ],
        });
        if (decision?.needsHuman) {
          return {
            ...this.needsHumanPlan(
              "brain_decision_needs_human",
              asText(decision.rationale) ?? synthesis.synthesizedSummary,
              asText(decision.policyVersion) ?? policyVersion,
              decision,
              this.dateOf(decision.slaAt) ?? afterMinutes(MERGE_SLA_MS),
            ),
            mergeMode,
            synthesis,
          };
        }
        const chosen = decision ? asText(decision.chosen) : null;
        if (chosen === "none") {
          return {
            outcome: "failed",
            status: "decided",
            chosen: "none",
            rationale:
              asText(decision?.rationale) ?? synthesis.synthesizedSummary,
            decidedBy: "brain",
            decisionId: decision ? asText(decision.decisionId) : null,
            brainVersion: decision ? asText(decision.brainVersion) : null,
            policyVersion:
              (decision ? asText(decision.policyVersion) : null) ??
              policyVersion,
            slaAt: null,
            reason: "brain_decision_rejected_all_branches",
            brainConsulted: true,
            mergeMode,
            synthesis,
          };
        }
      } catch (err: unknown) {
        this.logger.warn(
          `Orchestration brain port error during ${mergeMode} synthesis (falling back to deterministic synthesis): nodeRun=${nodeRun.id} — ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return {
      outcome: "success",
      status: "decided",
      chosen: defaultChosen,
      rationale: synthesis.synthesizedSummary,
      decidedBy: "brain",
      decisionId: null,
      brainVersion: null,
      policyVersion,
      slaAt: null,
      reason: `${mergeMode}_completed`,
      brainConsulted: false,
      mergeMode,
      synthesis,
    };
  }

  /**
   * 等待期：窗口内保持 `running`（节点无会话载体，不能「跑完」也不能挂死），
   * 越过窗口 ⇒ 升级人工。**不依赖 reconciler 误杀**：reconciler 的
   * `agent_session_not_bound` 判据会把「没有会话」的等待节点当传输失败，
   * 那是错的归因；本适配器自己按 `sla_at` 收口，且把到期时刻补进节点行，
   * 让 SLA sweep 与这里共用同一条事实。
   */
  private pendingOrTimeout(
    rationale: string,
    policyVersion: string,
    waitSlaAt: Date,
  ): MergePlan {
    if (Date.now() >= waitSlaAt.getTime()) {
      return {
        outcome: "needs_human",
        status: "proposed",
        chosen: null,
        rationale:
          `等待窗口已到期（${waitSlaAt.toISOString()}）仍未取得可判定结论：` +
          rationale,
        decidedBy: null,
        decisionId: null,
        brainVersion: null,
        policyVersion,
        slaAt: waitSlaAt,
        reason: "merge_wait_timeout",
        brainConsulted: false,
      };
    }
    return this.pendingPlan(rationale, policyVersion, waitSlaAt);
  }

  private pendingPlan(
    rationale: string,
    policyVersion: string,
    waitSlaAt: Date,
  ): MergePlan {
    return {
      outcome: "pending",
      status: "proposed",
      chosen: null,
      rationale,
      decidedBy: null,
      decisionId: null,
      brainVersion: null,
      policyVersion,
      slaAt: null,
      waitSlaAt,
      reason: "branches_pending",
      brainConsulted: false,
    };
  }

  /**
   * 等待窗口的到期时刻：`node_run.sla_at`（start 按 `node.sla_ms` 写下的事实）优先；
   * 没有就 `started_at + MERGE_SLA_MS`；连 `started_at` 都没有（手工造的行）才用
   * 「现在 + 窗口」，保证任何时候都有确定的收口时刻。
   */
  private waitDeadline(nodeRun: NodeRunRow): Date {
    const slaAt = this.dateOf(nodeRun.slaAt);
    if (slaAt) return slaAt;
    const startedAt = this.dateOf(nodeRun.startedAt);
    return new Date((startedAt?.getTime() ?? Date.now()) + MERGE_SLA_MS);
  }

  private needsHumanPlan(
    reason: string,
    rationale: string,
    policyVersion: string,
    decision: OrchestrationBrainDecision | null,
    slaAt: Date | null,
  ): MergePlan {
    return {
      outcome: "needs_human",
      status: "proposed",
      chosen: null,
      rationale,
      decidedBy: null,
      decisionId: decision ? asText(decision.decisionId) : null,
      brainVersion: decision ? asText(decision.brainVersion) : null,
      policyVersion,
      slaAt: slaAt ?? afterMinutes(MERGE_SLA_MS),
      reason,
      brainConsulted: true,
    };
  }

  // ── 落库（同一事务） ────────────────────────────────────────────────────

  private async commit(args: {
    input: OrchestrationDispatchAgentNodeInput;
    nodeRun: NodeRunRow;
    attempt: number;
    fence: { token: bigint; tokenText: string };
    policy: JoinPolicy;
    branches: MergeBranchResult[];
    plan: MergePlan;
  }): Promise<void> {
    const { nodeRun, attempt, fence, policy, branches, plan } = args;
    const branchPayload = JSON.stringify(branches);
    const terminal = plan.outcome === "success" || plan.outcome === "failed";
    const decidedAt = plan.status === "decided" ? new Date() : null;
    // 裁决成立后要被收敛的在途分支（纯判定，写入全在事务里）。
    const shortCircuit = terminal ? this.shortCircuitBranches(branches) : [];
    const nodeResultObj: Record<string, unknown> = {
      join: {
        policy,
        outcome: plan.outcome,
        chosen: plan.chosen,
        decidedBy: plan.decidedBy,
        policyVersion: plan.policyVersion,
        status: plan.status,
        ...(plan.mergeMode && plan.mergeMode !== "select_branch"
          ? { mergeMode: plan.mergeMode }
          : {}),
      },
      branchKeys: branches.map((branch) => branch.nodeRunId),
      reason: plan.reason,
    };
    if (plan.synthesis) {
      nodeResultObj.mergeMode = plan.synthesis.mergeMode;
      nodeResultObj.synthesis = plan.synthesis;
    }
    const nodeResult = JSON.stringify(nodeResultObj);

    const outcome = await this.dataSource.transaction(async (manager) => {
      const locked = rowsOf<NodeRunRow>(
        await manager.query(LOCK_NODE_RUN_SQL, [nodeRun.id]),
      )[0];
      if (!locked || locked.state !== "running") {
        // 并发第二写者已赢 / 人工暂停：一格不动，也不抢检查点序号。
        return { won: false as const, nodeState: locked?.state ?? null };
      }
      // 事务内二次 fencing：租约可能在「快速失败」与这里之间被接管。
      const lease = rowsOf<{ fencingToken: string }>(
        await manager.query(SELECT_ACTIVE_LEASE_SQL, [nodeRun.id]),
      )[0];
      if (
        !lease ||
        tokenOf(lease.fencingToken) === null ||
        !tokensEqual(lease.fencingToken, fence.token)
      ) {
        throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
          nodeRunId: nodeRun.id,
          attempt,
          reason: lease ? "token_mismatch" : "lease_missing",
        });
      }

      // ① merge_decision 幂等建行 + 刷新（uq_merge_node_run 保证零新增）。
      await manager.query(INSERT_MERGE_SQL, [
        idOf(),
        nodeRun.runId,
        nodeRun.id,
        policy,
        branchPayload,
        plan.decisionId,
        plan.status === "decided" ? plan.chosen : null,
        plan.rationale,
        plan.status === "decided" ? plan.decidedBy : null,
        plan.policyVersion,
        plan.slaAt,
        plan.status,
        decidedAt,
      ]);
      const merge = rowsOf<{ id: string }>(
        await manager.query(UPDATE_MERGE_SQL, [
          nodeRun.id,
          branchPayload,
          plan.decisionId,
          plan.status === "decided" ? plan.chosen : null,
          plan.rationale,
          plan.status === "decided" ? plan.decidedBy : null,
          plan.policyVersion,
          plan.slaAt,
          plan.status,
          decidedAt,
        ]),
      )[0];
      const mergeDecisionId =
        merge?.id ??
        (await this.loadMergeDecision(nodeRun.id, manager))?.id ??
        null;

      // ② 等待期兜底：把到期时刻补进节点行（`sla_at IS NULL` 才写），让 SLA sweep
      // 与本地判定共用同一条事实。pending 不改 state、不写检查点。
      if (plan.outcome === "pending" && plan.waitSlaAt) {
        await manager.query(SET_NODE_WAIT_SLA_SQL, [
          nodeRun.id,
          plan.waitSlaAt,
        ]);
      }

      // ③ 节点状态：pending 不动（等下一拍），终局/人工态条件写。
      let checkpointSeq: number | null = null;
      let checkpointKind:
        "node_done" | "node_failed" | "await_approval" | null = null;
      if (plan.outcome === "needs_human") {
        const escalated = rowsOf<{ checkpointSeq: number | string }>(
          await manager.query(ESCALATE_NODE_RUN_SQL, [
            nodeRun.id,
            plan.slaAt,
            nodeResult,
          ]),
        )[0];
        if (!escalated) {
          return { won: false as const, nodeState: "escalated" };
        }
        checkpointSeq = Number(escalated.checkpointSeq);
        // chk_checkpoint_kind 只认五个值；「等待人工裁决」归到 await_approval。
        checkpointKind = "await_approval";
      } else if (terminal) {
        const seq = Number(locked.checkpointSeq ?? 0) + 1;
        const finalized = rowsOf<{ checkpointSeq: number | string }>(
          await manager.query(FINALIZE_NODE_RUN_SQL, [
            nodeRun.id,
            plan.outcome === "success" ? "succeeded" : "failed",
            nodeResult,
            seq,
          ]),
        )[0];
        if (!finalized) {
          return { won: false as const, nodeState: plan.outcome };
        }
        checkpointSeq = Number(finalized.checkpointSeq ?? seq);
        checkpointKind = checkpointKindFor(
          plan.outcome === "success" ? "succeeded" : "failed",
        );
      }

      // ④ 在途兄弟分支收敛：裁决已定 ⇒ 其余 running/queued 的 fork 分支不再有产出
      // 价值（继续跑只会烧预算、占租约）。与节点终态同一事务：裁决成立与分支收敛
      // 不能一半一半。trace 事实源在这里取一次，⑤ 的 span 复用同一行。
      const traceId = await this.resolveTraceId(
        manager,
        nodeRun.runId,
        args.input.traceId,
      );
      const cancelledBranches: CancelledBranch[] = [];
      for (const branchNodeRunId of shortCircuit) {
        const branch = rowsOf<CancelledBranchRow>(
          await manager.query(CANCEL_SHORT_CIRCUIT_BRANCH_SQL, [
            branchNodeRunId,
            nodeRun.runId,
          ]),
        )[0];
        if (!branch) continue; // 0 行 ⇒ 已终态/人工态/并发已收敛：零新增
        const branchAttempt = Number(branch.attempt);
        // 分支自己的 agent_run 一并收敛，否则执行器仍会继续烧 token。
        await manager.query(CANCEL_AGENT_RUN_SQL, [branchNodeRunId]);
        const branchAgentRun = Number.isInteger(branchAttempt)
          ? await this.loadAgentRun(branchNodeRunId, branchAttempt, manager)
          : null;
        // 归因落在分支自己的 node.end span 上（不伪造检查点：chk_checkpoint_kind
        // 没有「被上游取消」这一类，硬塞进 await_approval 会让人以为在等人）。
        const spanAt = new Date();
        await manager.query(INSERT_NODE_END_SPAN_SQL, [
          idOf(),
          traceId,
          `node.end:${branchNodeRunId}:${branchAttempt}`,
          `node.start:${branchNodeRunId}:${branchAttempt}`,
          nodeRun.runId,
          branchNodeRunId,
          branchAgentRun?.id ?? null,
          null,
          branchAgentRun?.workItemId ?? null,
          branchAgentRun?.employeeId ?? null,
          branchAgentRun?.cloneId ?? null,
          // principal/owner 取分支自己的「未知」而不是拿 merge 节点的冒充：这条
          // span 记的是分支被取消，署名不该是别的节点的主人。
          null,
          null,
          null,
          null,
          "node.end",
          JSON.stringify({
            attempt: branchAttempt,
            state: "cancelled",
            errorCode: null,
            resultKeys: [],
            reason: "cancelled_by_merge_shortcircuit",
            mergeNodeRunId: nodeRun.id,
            policy,
          }),
          null,
          spanAt,
          spanAt,
        ]);
        cancelledBranches.push({
          nodeRunId: branchNodeRunId,
          budgetAllocationId: branch.budgetAllocationId,
          inputSnapshot: branch.inputSnapshot,
        });
      }

      // ⑤ 检查点 + span（pending 不写：节点还在跑，没有可写的事实）。
      if (checkpointKind && checkpointSeq !== null) {
        const agentRun = await this.loadAgentRun(nodeRun.id, attempt, manager);
        if (agentRun?.id) {
          // agent_checkpoint.run_id 的 FK 指向 agent_run(id)：没有绑定行就不写
          // 检查点（不伪造 id 去撞 FK），终态事实仍由 node_run/span 承载。
          const reserved = rowsOf<{ reserved: string }>(
            await manager.query(SELECT_BUDGET_RESERVED_SQL, [
              nodeRun.budgetAllocationId,
            ]),
          )[0];
          const budgetAmount = resolveNodeBudgetAmount(
            nodeRun.inputSnapshot,
            reserved?.reserved ?? null,
          );
          await manager.query(INSERT_CHECKPOINT_SQL, [
            idOf(),
            agentRun.id,
            nodeRun.id,
            checkpointSeq,
            attempt,
            checkpointKind,
            JSON.stringify({
              mergeDecisionId,
              policy,
              outcome: plan.outcome,
              chosen: plan.chosen,
              slaAt: plan.slaAt ? plan.slaAt.toISOString() : null,
            }),
            JSON.stringify({
              policy,
              status: plan.status,
              reason: plan.reason,
              decisionId: plan.decisionId,
              branchKeys: branches.map((branch) => branch.nodeRunId),
            }),
            null,
            fence.tokenText,
            budgetAmount,
          ]);
        }

        const spanBase = Date.now();
        if (plan.brainConsulted) {
          // decision span 先落（1ms 错开），getTrace 按 started_at 排序时恒在 join 前。
          await writeTraceSpan(manager, {
            traceId,
            spanId: traceSpanId("decision", nodeRun.runId, nodeRun.id, 2),
            kind: "decision",
            runId: nodeRun.runId,
            nodeRunId: nodeRun.id,
            parentSpanId: `node.start:${nodeRun.id}:${attempt}`,
            brainVersion: plan.brainVersion ?? plan.policyVersion,
            payload: {
              policy,
              needsHuman: plan.outcome === "needs_human",
              decidedBy: plan.decidedBy,
              reason: plan.reason,
            },
            startedAt: new Date(spanBase),
          });
        }
        await writeTraceSpan(manager, {
          traceId,
          spanId: traceSpanId("join", nodeRun.runId, nodeRun.id, 2),
          kind: "join",
          runId: nodeRun.runId,
          nodeRunId: nodeRun.id,
          parentSpanId: `node.start:${nodeRun.id}:${attempt}`,
          employeeId: agentRun?.employeeId ?? null,
          cloneId: agentRun?.cloneId ?? null,
          principalId: nodeRun.ownerUserId ?? null,
          brainVersion: plan.brainVersion ?? plan.policyVersion,
          humanOwnerUserId: nodeRun.ownerUserId ?? null,
          payload: {
            policy,
            outcome: plan.outcome,
            status: plan.status,
            chosen: plan.chosen,
            reason: plan.reason,
            mergeDecisionId,
            branchKeys: branches.map((branch) => branch.nodeRunId),
            // 短路取消的分支也记进 join span：一次裁决的两个面（谁赢、谁被收口）
            // 必须能在同一条 trace 上对上。
            cancelledBranches: cancelledBranches.map(
              (branch) => branch.nodeRunId,
            ),
            decisionKeys: plan.decisionId ? ["decisionId"] : [],
            ...(plan.synthesis
              ? {
                  mergeMode: plan.synthesis.mergeMode,
                  requiresHumanEscalation:
                    plan.synthesis.requiresHumanEscalation,
                  conflictCount: plan.synthesis.unresolvedConflicts.length,
                }
              : {}),
          },
          startedAt: new Date(spanBase + 1),
        });

        if (terminal) {
          const spanAt = new Date(spanBase + 2);
          await manager.query(INSERT_NODE_END_SPAN_SQL, [
            idOf(),
            traceId,
            `node.end:${nodeRun.id}:${attempt}`,
            `node.start:${nodeRun.id}:${attempt}`,
            nodeRun.runId,
            nodeRun.id,
            agentRun?.id ?? null,
            null,
            agentRun?.workItemId ?? null,
            agentRun?.employeeId ?? null,
            agentRun?.cloneId ?? null,
            nodeRun.ownerUserId,
            null,
            null,
            nodeRun.ownerUserId,
            "node.end",
            JSON.stringify({
              attempt,
              state: plan.outcome === "success" ? "succeeded" : "failed",
              errorCode: null,
              resultKeys: plan.synthesis
                ? ["join", "branchKeys", "reason", "mergeMode", "synthesis"]
                : ["join", "branchKeys", "reason"],
              reason: plan.reason,
            }),
            null,
            spanAt,
            spanAt,
          ]);
          await writeGraphEndIfComplete(manager, {
            traceId,
            runId: nodeRun.runId,
            startedAt: new Date(spanAt.getTime() + 1),
          });
        }
      }

      return {
        won: true as const,
        nodeState:
          plan.outcome === "success"
            ? "succeeded"
            : plan.outcome === "failed"
              ? "failed"
              : plan.outcome === "needs_human"
                ? "escalated"
                : "running",
        budgetAllocationId: nodeRun.budgetAllocationId,
        budgetSnapshot: nodeRun.inputSnapshot,
        cancelledBranches,
        mergeDecisionId,
      };
    });

    if (!outcome.won) {
      this.logger.log(
        `Orchestration merge node settled by another writer: nodeRun=${nodeRun.id} state=${outcome.nodeState}`,
      );
      return;
    }

    // A2A P0-2（W3-7）：裁决事实已提交 —— 先发布事件，再做预算/租约旁路收口。
    // pending（分支未齐备）不发：节点仍 running，等下一拍。
    if (plan.outcome !== "pending") {
      this.emitMergeDecided(
        nodeRun,
        attempt,
        policy,
        plan,
        outcome.mergeDecisionId,
      );
    }

    // 预算与租约在事务之后由赢家执行一次（与 AgentNodeCompletionService 同款：
    // 预算服务不接受外部事务，塞进事务会让「已被 sweep 回收」把终态回滚）。
    if (terminal) {
      await this.settleBudget(nodeRun, plan);
      await this.releaseLease(nodeRun.id, fence.tokenText);
      // 被取消分支的补偿：fork 预算切片 + 该分支持有的租约（与干预服务的
      // releaseSubtree 同一语义，失败只吞：取消事实已提交）。
      await this.releaseCancelledBranches(outcome.cancelledBranches);
    }

    // 升级通知：节点已条件写成 `escalated`（主流程事实已提交），通知只是旁路。
    // 与 sweep / checkpoint 的同一条判据（`result.escalationNotifiedAttempt`）
    // 保证「同一 attempt 被多处升级」只打扰一次；失败由服务内部 fail-open 吞掉。
    if (plan.outcome === "needs_human") {
      await this.notifyEscalation(nodeRun, attempt, plan);
    }

    this.logger.log(
      `Orchestration merge node decided: nodeRun=${nodeRun.id} policy=${policy} ` +
        `outcome=${plan.outcome} status=${plan.status} branches=${branches.length} ` +
        `cancelledBranches=${outcome.cancelledBranches.length}`,
    );
  }

  /**
   * 成功 = 按用量 / 零消耗结算并全额 release；失败 = 退回预留；待判定/人工态不动预算。
   * 口径与 agent / 闸门节点共用 `node-budget-settlement.util.ts`（QUEUE-02）；
   * 失败腿落可检索补偿记录（QUEUE-03）。
   */
  private async settleBudget(
    nodeRun: NodeRunRow,
    plan: MergePlan,
  ): Promise<void> {
    const allocationId = nodeRun.budgetAllocationId;
    if (!allocationId) return;
    const reserved = rowsOf<{ reserved: string }>(
      await this.dataSource.query(SELECT_BUDGET_RESERVED_SQL, [allocationId]),
    )[0];
    const amount = resolveNodeBudgetAmount(
      nodeRun.inputSnapshot,
      reserved?.reserved ?? null,
    );
    if (!amount) return;
    const budgetDeps = {
      dataSource: this.dataSource,
      budget: this.budget,
      warn: (message: string) => this.logger.warn(message),
    };

    if (plan.outcome !== "success") {
      try {
        await this.budget.release(allocationId, amount);
      } catch (err: unknown) {
        // sweep 可能已回收同一笔预留：退钱失败不撤销已提交的终态事实。
        this.logger.warn(
          `Orchestration merge node budget release failed (bypass — terminal ` +
            `facts committed): nodeRun=${nodeRun.id} allocation=${allocationId} — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
        await writeBudgetCompensation(budgetDeps, {
          nodeRunId: nodeRun.id,
          nodeKind: "merge",
          settleRu: "0.0000",
          releaseRu: amount,
          capRu: amount,
          usageRu: null,
          reason: null,
          settleSucceeded: true,
          releaseSucceeded: false,
        });
      }
      return;
    }

    const agentRun = await this.loadAgentRun(
      nodeRun.id,
      Number(nodeRun.attempt),
    );
    const decision = await planNodeBudgetSettlement(budgetDeps, {
      allocationId,
      capRu: amount,
      sessionId: agentRun?.sessionId ?? null,
      nodeRunId: nodeRun.id,
      nodeKind: "merge",
    });
    if (!decision) return;
    await executeNodeBudgetSettlement(budgetDeps, {
      allocationId,
      nodeRunId: nodeRun.id,
      nodeKind: "merge",
      decision,
    });
  }

  /**
   * A2A P0-2（W3-7）：发布汇合裁决事件（旁路，fail-open）。
   *
   * 只在条件写赢家分支调用（事务已提交）；总线缺席或 emit 抛错只告警，不回滚已提交
   * 的终态/升级事实。载荷只带标识与裁决事实，不带分支产出原文。
   */
  private emitMergeDecided(
    nodeRun: NodeRunRow,
    attempt: number,
    policy: JoinPolicy,
    plan: MergePlan,
    mergeDecisionId: string | null,
  ): void {
    const bus = this.eventBus;
    if (!bus) return;
    const payload: OrchestrationMergeDecidedEventPayload = {
      nodeRunId: nodeRun.id,
      runId: nodeRun.runId,
      ...(nodeRun.nodeId ? { nodeId: nodeRun.nodeId } : {}),
      mergeDecisionId,
      policy,
      outcome: plan.outcome as OrchestrationMergeDecidedEventPayload["outcome"],
      status: plan.status,
      chosen: plan.chosen,
      decidedBy: plan.decidedBy,
      ...(plan.decisionId ? { decisionId: plan.decisionId } : {}),
      attempt,
      reason: plan.reason,
      decidedAt: new Date().toISOString(),
    };
    try {
      bus.emit(DOMAIN_EVENTS.ORCH_MERGE_DECIDED, payload);
    } catch (err: unknown) {
      this.logger.warn(
        `orchestration.merge.decided emit failed (bypass): nodeRun=${nodeRun.id} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * 升级通知：节点已条件写成 `escalated`（主流程事实已提交），通知只是旁路。
   *
   * 不带事务：占位写 `result.escalationNotifiedAttempt` 走服务自己的连接，塞进本
   * 适配器的事务会让「已通知」标记跟着未提交的行一起消失。通知缺席（`@Optional`
   * 未注册）时静默跳过；通知服务自身 fail-open，不会把已提交的升级带回来。
   */
  private async notifyEscalation(
    nodeRun: NodeRunRow,
    attempt: number,
    plan: MergePlan,
  ): Promise<void> {
    const notifier = this.escalationNotifier;
    if (!notifier) return;
    await notifier.notifyEscalation({
      nodeRunId: nodeRun.id,
      runId: nodeRun.runId,
      attempt,
      slaAt: plan.slaAt,
      breachedAt: new Date(),
    });
  }

  /**
   * 裁决成立后应当收敛的在途分支：只认 **fork 子分支**（由本 merge 独占）且仍在
   * `running`/`queued`。
   *
   * 三处刻意排除（都对应上面的三条边界）：
   * - `succeeded`/`failed`/`cancelled`/`taken_over`：已终态，不改写既有归因；
   * - `escalated`/`blocked`：人工介入中，自动取消会把「等人」变成「已取消」；
   * - 入边前驱（`edge`）：一个前驱可能同时喂给多个下游 join，取消它超出本节点的
   *   裁决权。
   */
  private shortCircuitBranches(branches: MergeBranchResult[]): string[] {
    return branches
      .filter(
        (branch) =>
          branch.source === "fork" &&
          (branch.state === "running" || branch.state === "queued"),
      )
      .map((branch) => branch.nodeRunId);
  }

  /** run 的 trace 事实源（span 归属）：run 行 → 入参 → 兜底新键。 */
  private async resolveTraceId(
    manager: EntityManager,
    runId: string,
    fallback: string | null | undefined,
  ): Promise<string> {
    const trace = rowsOf<{ traceId: string }>(
      await manager.query(SELECT_RUN_TRACE_SQL, [runId]),
    )[0];
    return asText(trace?.traceId) ?? asText(fallback) ?? idOf();
  }

  /**
   * 被取消分支的旁路补偿：释放各自的 fork 预算切片与该分支持有的全部租约。
   *
   * 与 `InterventionSupport.releaseSubtree` 同一语义，只是作用面只有本 merge 独占的
   * fork 子分支：失败只吞（取消事实已提交，退钱/放租约靠对账与 TTL 收敛，绝不因为
   * 补偿失败把已取消的分支改回去）。预算只退分支自己的 `forkBudgetRu` 切片，**不碰
   * allocation 里其余节点的预留**——同一分配可能还有其他在途节点。
   */
  private async releaseCancelledBranches(
    branches: CancelledBranch[],
  ): Promise<void> {
    for (const branch of branches) {
      const amount = resolveNodeBudgetAmount(branch.inputSnapshot, null);
      if (branch.budgetAllocationId && amount) {
        try {
          await claimForkBudgetRelease(
            { dataSource: this.dataSource, budget: this.budget },
            {
              nodeRunId: branch.nodeRunId,
              allocationId: branch.budgetAllocationId,
              forkBudgetRu: amount,
            },
          );
        } catch (err: unknown) {
          this.logger.warn(
            `Orchestration merge short-circuit budget release failed (bypass — cancelled facts committed): ` +
              `nodeRun=${branch.nodeRunId} allocation=${branch.budgetAllocationId} — ${
                err instanceof Error ? err.message : String(err)
              }`,
          );
        }
      }
      const held = rowsOf<{ id: string; fencing_token: string }>(
        await this.dataSource.query(SELECT_LEASES_BY_HOLDER_SQL, [
          branch.nodeRunId,
        ]),
      );
      for (const lease of held) {
        try {
          await this.leases.release(lease.id, lease.fencing_token);
        } catch (err: unknown) {
          this.logger.warn(
            `Orchestration merge short-circuit lease release failed (bypass — TTL fallback): ` +
              `nodeRun=${branch.nodeRunId} lease=${lease.id} — ${
                err instanceof Error ? err.message : String(err)
              }`,
          );
        }
      }
    }
  }

  private async releaseLease(
    nodeRunId: string,
    tokenText: string,
  ): Promise<void> {
    const lease = rowsOf<{ id: string; fencingToken: string }>(
      await this.dataSource.query(SELECT_ACTIVE_LEASE_SQL, [nodeRunId]),
    )[0];
    if (!lease) return;
    try {
      await this.leases.release(lease.id, tokenText);
    } catch (err: unknown) {
      // TTL 兜底：释放失败不影响终态事实。
      this.logger.warn(
        `Orchestration merge node lease release failed (bypass — TTL fallback): ` +
          `nodeRun=${nodeRunId} lease=${lease.id} — ${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }

  // ── 读面 ────────────────────────────────────────────────────────────────

  private async loadNodeRun(nodeRunId: string): Promise<NodeRunRow | null> {
    const row = rowsOf<NodeRunRow>(
      await this.dataSource.query(SELECT_NODE_RUN_SQL, [nodeRunId]),
    )[0];
    return row ?? null;
  }

  private async loadNode(nodeId: string): Promise<NodeRow | null> {
    const row = rowsOf<NodeRow>(
      await this.dataSource.query(SELECT_NODE_SQL, [nodeId]),
    )[0];
    return row ?? null;
  }

  private async loadAgentRun(
    nodeRunId: string,
    attempt: number,
    manager?: EntityManager,
  ): Promise<AgentRunRow | null> {
    const runner = manager ?? this.dataSource.manager;
    const row = rowsOf<AgentRunRow>(
      await runner.query(SELECT_AGENT_RUN_SQL, [nodeRunId, attempt]),
    )[0];
    return row ?? null;
  }

  private async loadMergeDecision(
    nodeRunId: string,
    manager?: EntityManager,
  ): Promise<MergeDecisionRow | null> {
    const runner = manager ?? this.dataSource.manager;
    const row = rowsOf<MergeDecisionRow>(
      await runner.query(SELECT_MERGE_SQL, [nodeRunId]),
    )[0];
    return row ?? null;
  }

  /**
   * 分支聚合：fork 子节点优先（与 join 同一寻址面），其次入边前驱。
   * 两边都没有 ⇒ 空集；缺结果的条目 `result=null`，绝不凭空造产出。
   */
  private async collectBranches(
    nodeRun: NodeRunRow,
  ): Promise<MergeBranchResult[]> {
    const forked = rowsOf<ForkBranchRow>(
      await this.dataSource.query(SELECT_FORK_BRANCHES_SQL, [nodeRun.id]),
    );
    if (forked.length > 0) {
      return forked.map((row): MergeBranchResult => ({
        nodeRunId: row.id,
        nodeId: row.nodeId,
        nodeKey: null,
        branchKey: null,
        source: "fork" as const,
        state: row.state,
        result: isObject(row.result) ? row.result : null,
        budgetRu:
          isObject(row.inputSnapshot) &&
          typeof row.inputSnapshot.forkBudgetRu === "string"
            ? row.inputSnapshot.forkBudgetRu
            : null,
      }));
    }

    const edges = rowsOf<EdgeBranchRow>(
      await this.dataSource.query(SELECT_EDGE_BRANCHES_SQL, [
        nodeRun.nodeId,
        nodeRun.runId,
      ]),
    );
    return edges.map((row): MergeBranchResult => ({
      // 未起跑的前驱没有 node_run：用 node_id 占位，保证 chosen 的取值域稳定
      // （占位键永远不是 succeeded，不会被选中）。
      nodeRunId: row.nodeRunId ?? row.nodeId,
      nodeId: row.nodeId,
      nodeKey: row.nodeKey,
      branchKey: row.branchKey,
      source: "edge" as const,
      state: row.state ?? "not_started",
      result: isObject(row.result) ? row.result : null,
      budgetRu: null,
    }));
  }

  /** join_policy 先看实例（可被干预覆盖），再看节点定义；缺省 brain（最保守）。 */
  private resolvePolicy(nodeRun: NodeRunRow, node: NodeRow): JoinPolicy {
    const raw = nodeRun.joinPolicy ?? node.joinPolicy ?? null;
    if (raw === null) return "brain";
    if (!JOIN_POLICIES.includes(raw as JoinPolicy)) {
      throw new AppError(ErrorCode.ORCH_JOIN_STRATEGY_INVALID, {
        nodeRunId: nodeRun.id,
        joinPolicy: raw,
        nodeType: node.nodeType,
      });
    }
    return raw as JoinPolicy;
  }

  /** mergeMode 先看节点定义 config，再看实例 inputSnapshot；缺省 select_branch（100% 向后兼容）。 */
  private resolveMergeMode(nodeRun: NodeRunRow, node: NodeRow): MergeMode {
    const raw =
      (isObject(node.config) ? node.config.mergeMode : undefined) ??
      (isObject(nodeRun.inputSnapshot)
        ? nodeRun.inputSnapshot.mergeMode
        : undefined) ??
      null;
    const parsed = parseMergeMode(raw);
    if (!parsed) {
      throw new AppError(ErrorCode.ORCH_JOIN_STRATEGY_INVALID, {
        nodeRunId: nodeRun.id,
        mergeMode: raw,
        nodeType: node.nodeType,
      });
    }
    return parsed;
  }

  /**
   * `policy_version` 必须非空：`chk_merge_decided_fields` 要求 decided/applied 时
   * 齐备，缺值会让一次本该成功的裁决变成 23514。来源按可信度：实例快照 →
   * 节点 config → 与 node-runtime 同口径的兜底常量。
   */
  private resolvePolicyVersion(nodeRun: NodeRunRow, node: NodeRow): string {
    const fromSnapshot = isObject(nodeRun.inputSnapshot)
      ? asText(nodeRun.inputSnapshot.policyVersion)
      : null;
    if (fromSnapshot) return fromSnapshot;
    const fromConfig = isObject(node.config)
      ? asText(node.config.policyVersion)
      : null;
    return fromConfig ?? DEFAULT_POLICY_VERSION;
  }

  /** active 租约 = fencing 事实源（与 AgentNodeCompletionService 同口径）。 */
  private async resolveFence(
    nodeRunId: string,
    explicit: number | null | undefined,
  ): Promise<
    | { state: "ok"; token: bigint; tokenText: string }
    | { state: "fenced"; reason: string }
  > {
    const lease = rowsOf<{ fencingToken: string }>(
      await this.dataSource.query(SELECT_ACTIVE_LEASE_SQL, [nodeRunId]),
    )[0];
    if (!lease) return { state: "fenced", reason: "lease_missing" };
    const token = tokenOf(lease.fencingToken);
    if (token === null)
      return { state: "fenced", reason: "lease_token_invalid" };
    if (explicit !== undefined && explicit !== null) {
      if (!tokensEqual(explicit, token)) {
        return { state: "fenced", reason: "token_mismatch" };
      }
    }
    return { state: "ok", token, tokenText: token.toString() };
  }

  private dateOf(value: unknown): Date | null {
    if (value instanceof Date) return value;
    if (typeof value === "string" || typeof value === "number") {
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  }
}
