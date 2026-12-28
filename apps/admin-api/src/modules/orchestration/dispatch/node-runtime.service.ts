import { randomUUID } from "node:crypto";

import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource, EntityManager, type Repository } from "typeorm";

// A2A P0-2：节点终态 / 整图收束进入对外订阅目录（DomainEventModule 是 @Global，
// 这里按 @Optional 注入；缺席即不发布，事件是旁路）。
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import {
  DOMAIN_EVENTS,
  type OrchestrationNodeRunCompletedEventPayload,
  type OrchestrationRunFinishedEventPayload,
} from "../../../common/events/domain-events";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  ORCH_LEASE_PORT,
  type OrchLeasePort,
} from "./employee-lease-budget.port";
import { AgentCheckpointService } from "../checkpoint/agent-checkpoint.service";
import { AgentRun } from "../entities/agent-run.entity";
import { OrchestrationNode } from "../entities/orchestration-node.entity";
import {
  OrchestrationNodeRun,
  type OrchestrationNodeRunState,
} from "../entities/orchestration-node-run.entity";
import { OrchestrationRun } from "../entities/orchestration-run.entity";
import { OrchestrationTraceSpan } from "../entities/orchestration-trace-span.entity";
import { writeGraphEndIfComplete } from "../trace-writer.util";
import { withStaleResultCleared } from "../intervention/stale-result.util";
import {
  type UpstreamNodeRunFact,
  resolveNodeStartParent,
} from "../transport/span-parent.util";
import {
  type CompleteNodeRunDto,
  type NodeClaimHandle,
  type NodeCompleteHandle,
  type NodeRecoverHandle,
  type NodeRuntimeActor,
  type NodeStartHandle,
  type StartNodeRunDto,
} from "./dto/dispatch.dto";

/** claim 时给 node_run 持有的资源租约 TTL（秒）。holderRunId 恒为 node_run.id。 */
const NODE_LEASE_TTL_SECONDS = 300;

/**
 * 节点资源键前缀。与检查点服务的 `leaseResourceKeys()` 口径一致
 * （`node:<node_run.id>`），否则 checkpoint.recover 按 key 查不到租约。
 */
const NODE_RESOURCE_KEY_PREFIX = "node:";

/** 节点定义未声明 policy_version 时的保守默认值（假传输层可复现）。 */
const DEFAULT_POLICY_VERSION = "p4b-1";

/** 不能再被 start / complete 改写的终态。 */
const TERMINAL_STATES: readonly OrchestrationNodeRunState[] = [
  "succeeded",
  "failed",
  "cancelled",
  "taken_over",
];

/** 当前仍有效的租约（holder 必须是本 node_run，且未过期）。 */
const ACTIVE_LEASE_SQL = `
  SELECT "id", "fencing_token" AS "fencingToken"
    FROM "resource_lease"
   WHERE "holder_run_id" = $1 AND "expires_at" > now()
   ORDER BY "created_at" DESC
   LIMIT 1
`;

/** 预算预留事实：allocation 存在且本层 reserved > 0。 */
const BUDGET_RESERVATION_SQL = `
  SELECT "id", "reserved"::text AS "reserved"
    FROM "budget_allocation"
   WHERE "id" = $1::uuid AND "reserved" > 0
`;

/** 收束判定命中后的 run 终态读取（只在 graph.end 刚写成功时走一次）。 */
const RUN_STATE_SQL = `
  SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid LIMIT 1
`;

/**
 * 员工绑定的**原子 upsert**（替代早已存在的 SELECT → UPDATE/INSERT 窗口）。
 *
 * 冲突目标必须与迁移 1790000000244 的 `uq_employee_node_binding` 逐字对齐：
 * `(node_id, employee_id, COALESCE(clone_id::text,''))` 是**表达式**唯一索引，
 * 所以第三个元素要写成带括号的表达式，否则 PG 找不到可用的仲裁索引。
 *
 * 冲突不动身份列（id / node_id / employee_id / clone_id）—— 只覆盖快照列，
 * 与 ADR-026 同口径：id 不变，且并发下不会把别人刚改过的绑定身份盖回去。
 * 跨 run 并发 start 同一绑定时因此不再有 23505 逃逸（回归见
 * `test/orchestration-lock-order` 的 B 组）。
 */
const UPSERT_EMPLOYEE_NODE_BINDING_SQL = `
  INSERT INTO "employee_node"
    ("node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
     "policy_version","manager_employee_id","human_owner_user_id")
  VALUES ($1::uuid,$2::uuid,$3::uuid,$4::int,$5::jsonb,$6,$7::uuid,$8::int)
  ON CONFLICT ("node_id","employee_id", (COALESCE("clone_id"::text, '')))
  DO UPDATE SET
    "owner_user_id" = EXCLUDED."owner_user_id",
    "grant_snapshot" = EXCLUDED."grant_snapshot",
    "policy_version" = EXCLUDED."policy_version",
    "manager_employee_id" = EXCLUDED."manager_employee_id",
    "human_owner_user_id" = EXCLUDED."human_owner_user_id"
  RETURNING "id"
`;

/** recover 成功后把节点重新置为可派发；终态节点不被覆盖（fail-closed）。 */
const RESUME_SQL = `
  UPDATE "orchestration_node_run"
     SET ${withStaleResultCleared(`"state" = 'queued',
         "checkpoint_seq" = GREATEST("checkpoint_seq", $2::int)`)}
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
`;

/** complete 条件写：只有非终态行能被改写，并发第二次写命中 0 行。 */
const COMPLETE_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = $2,
         "result" = $3::jsonb,
         "finished_at" = now()
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
  RETURNING "id", "state", "result", "attempt"
`;

interface RawRow {
  id: string;
  fencingToken?: string | number | bigint;
  reserved?: string;
  state?: OrchestrationNodeRunState;
  result?: Record<string, unknown> | null;
  attempt?: number;
}

/**
 * 对检查点侧返回值的**结构性最小依赖**：只读取 ok/reason/游标/序号，
 * 不拷贝检查点 DTO（并行切片契约变更时只需在这里对齐，不改状态机）。
 */
interface CheckpointRecoveryView {
  ok: boolean;
  reason?: string;
  state?: string;
  slaAt?: Date | string | null;
  checkpoint?: { seq?: number; cursor?: Record<string, unknown> } | null;
  checkpointSeq?: number;
  cursor?: Record<string, unknown>;
}

function asText(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  return value.trim();
}

function isTerminal(state: OrchestrationNodeRunState): boolean {
  return TERMINAL_STATES.includes(state);
}

function tokenNumber(
  value: string | number | bigint | undefined,
): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "bigint") {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

/**
 * SLA 到期时刻：`started_at + orchestration_node.sla_ms`。
 *
 * `sla_ms` 为 NULL / 0 / 非法 ⇒ `null`（**不设 SLA、永不因超时升级**）：
 * 「没声明工期」与「工期为零」在业务上都不该被解释成「立刻违约」。
 */
function slaDeadlineOf(
  node: Pick<OrchestrationNode, "slaMs"> | null | undefined,
  anchor: Date,
): Date | null {
  const slaMs = node?.slaMs ?? null;
  if (typeof slaMs !== "number" || !Number.isFinite(slaMs) || slaMs <= 0) {
    return null;
  }
  return new Date(anchor.getTime() + slaMs);
}

function rowsOf(value: unknown): RawRow[] {
  return Array.isArray(value) ? (value as RawRow[]) : [];
}

/**
 * P1-5 · 本节点的**入边上游**事实，每个上游节点只取一行。
 *
 * `orchestration_edge` 是「谁把输入交给本节点」的唯一真值；上游行必须按 `run_id`
 * 收窄——同一节点定义在别的 run 里的行不算因果。`orchestration_node_run` **没有
 * created_at 列**（见实体注释），所以“新近”只能靠 attempt 表达，并让已成功的 attempt 优先。
 */
const UPSTREAM_NODE_RUNS_SQL = `
  SELECT DISTINCT ON (up."node_id")
         up."id" AS "nodeRunId",
         up."node_id" AS "nodeId",
         up."attempt" AS "attempt"
    FROM "orchestration_edge" e
    JOIN "orchestration_node_run" up
      ON up."run_id" = $1 AND up."node_id" = e."from_node_id"
   WHERE e."graph_id" = $2 AND e."to_node_id" = $3
   ORDER BY up."node_id",
            (up."state" = 'succeeded') DESC,
            up."attempt" DESC,
            up."id" DESC
`;

/**
 * P1-5 · 本 run 的 `graph.start` span id（根节点的因果父）。
 *
 * 按 span 表实际写入的 id 读，而不是在本地用 `traceSpanId(...)` 复算：复算要求
 * 同时持有 rootNodeRunId，而 start 只拿到当前节点；读表让口径只有一个真值。
 */
const GRAPH_START_SPAN_SQL = `
  SELECT s."span_id" AS "spanId"
    FROM "orchestration_trace_span" s
   WHERE s."trace_id" = $1 AND s."run_id" = $2 AND s."kind" = 'graph.start'
   ORDER BY s."started_at" ASC
   LIMIT 1
`;

/**
 * P4-B · 节点运行时（节点派发/启动/恢复/完成）。
 *
 * 边界：只做「状态机 + 事实行 + span」，**不直接调 LLM**（模型/执行器由
 * 假传输层在 P4-D 接线）。所有写面带 conditional write：claim 只认
 * `created`，start 只认 `queued`，complete 只认非终态，recover 失败一律
 * fail-closed 且不自动重试。
 *
 * 依赖注入（由 orchestration.module 统一注册）：
 * - `DataSource`：条件写、事实行与 span 同事务；
 * - 租约端口（ORCH_LEASE_PORT）：claim 换发 fencing token（holder = node_run.id）；
 * - `AgentCheckpointService`：recover 的唯一入口，构造器注入以便单测用 mock。
 */
@Injectable()
export class NodeRuntimeService {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(ORCH_LEASE_PORT)
    private readonly leases: OrchLeasePort,
    private readonly checkpoints: AgentCheckpointService,
    /** A2A P0-2：领域事件总线（@Optional 且置末位——手工装配的单测按位置 new）。 */
    @Optional()
    private readonly eventBus: DomainEventBus | null = null,
  ) {}

  private readonly logger = new Logger(NodeRuntimeService.name);

  private repo<T extends object>(
    manager: EntityManager | undefined,
    entity: new () => T,
  ): Repository<T> {
    const runner = manager ?? this.dataSource.manager;
    return runner.getRepository(entity);
  }

  private nodeRuns(manager?: EntityManager): Repository<OrchestrationNodeRun> {
    return this.repo(manager, OrchestrationNodeRun);
  }

  private runs(manager?: EntityManager): Repository<OrchestrationRun> {
    return this.repo(manager, OrchestrationRun);
  }

  private resourceKey(nodeRunId: string): string {
    return `${NODE_RESOURCE_KEY_PREFIX}${nodeRunId}`;
  }

  /**
   * P1-5 取数：本节点的入边上游（每个上游节点一行，最新成功 attempt 优先）。
   *
   * 查询失败**不吞**：它跑在 start 的同一事务里，PG 一旦报错整个事务已中止，
   * 吞掉只会把「因果缺失」伪装成成功。宁可让 start 失败也不写一条假因果。
   */
  private async loadUpstreamNodeRuns(
    manager: EntityManager,
    nodeRun: OrchestrationNodeRun,
    graphId: string,
  ): Promise<UpstreamNodeRunFact[]> {
    const rows = await manager.query(UPSTREAM_NODE_RUNS_SQL, [
      nodeRun.runId,
      graphId,
      nodeRun.nodeId,
    ]);
    return Array.isArray(rows) ? (rows as UpstreamNodeRunFact[]) : [];
  }

  /** P1-5 取数：本 run 的 graph.start span id（不存在 ⇒ null，由 util 判 causalSource）。 */
  private async graphStartSpanId(
    manager: EntityManager,
    traceId: string,
    runId: string,
  ): Promise<string | null> {
    const rows = await manager.query(GRAPH_START_SPAN_SQL, [traceId, runId]);
    const row = Array.isArray(rows)
      ? (rows[0] as { spanId?: unknown } | undefined)
      : undefined;
    return asText(row?.spanId) ?? null;
  }

  private async requireNodeRun(
    nodeRunId: string,
    manager?: EntityManager,
  ): Promise<OrchestrationNodeRun> {
    const row = await this.nodeRuns(manager).findOne({
      where: { id: nodeRunId },
    });
    if (!row) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, { nodeRunId });
    }
    return row;
  }

  /**
   * claim：仅 `state='created'` 可抢；条件写 `created → queued`。
   * 并发下只有一个写者 affected=1（其余 409 ORCH_NODE_NOT_RUNNABLE）。
   * 成功者以 node_run.id 为 holder 取租约，返回 fencing 句柄。
   */
  async claim(
    nodeRunId: string,
    actor: NodeRuntimeActor = {},
  ): Promise<NodeClaimHandle> {
    const nodeRun = await this.requireNodeRun(nodeRunId);
    const claimed = await this.nodeRuns().update(
      { id: nodeRunId, state: "created" },
      { state: "queued" },
    );
    if ((claimed.affected ?? 0) === 0) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId,
        state: nodeRun.state,
      });
    }

    const key = this.resourceKey(nodeRunId);
    let leaseId: string;
    let fencingToken: number;
    try {
      const lease = await this.leases.acquire(
        key,
        nodeRunId,
        NODE_LEASE_TTL_SECONDS,
        "exclusive",
      );
      leaseId = lease.id;
      fencingToken = lease.fencingToken;
    } catch (err) {
      // 补偿：租约没拿到就把状态退回 created，避免留下「queued 但无租约」的半状态。
      await this.nodeRuns().update(
        { id: nodeRunId, state: "queued" },
        { state: "created" },
      );
      throw err;
    }

    const run = await this.runs().findOne({ where: { id: nodeRun.runId } });
    return {
      nodeRunId,
      runId: nodeRun.runId,
      attempt: nodeRun.attempt,
      state: "queued",
      resourceKey: key,
      leaseId,
      fencingToken,
      traceId: run?.traceId ?? null,
      actor,
    };
  }

  /**
   * start：校验租约与预算预留（缺任一即 409，且零 agent_run / 零 span），
   * 通过后在同一事务落 employee_node / agent_run 事实行、node_run 转
   * `running`，并写 `node.start` span。
   *
   * 幂等口径：
   * - `state='running'` 重入：读回既有 agent_run，返回 `idempotent: true`，
   *   不新增任何事实行/span；
   * - `state='queued'`（含 resume/recover/retry 后的重新派发）：按唯一键复用
   *   既有 employee_node（更新快照字段）与同 (nodeRunId, attempt) 的 agent_run
   *   （非 running 条件写回 running 并清终态标记），同 attempt 既有 node.start
   *   span 跳过 insert；该路成功仍返回 `idempotent: false`（真实 queued→running
   *   转换，dispatch worker 需要据此调用传输层）。
   */
  async start(
    nodeRunId: string,
    input: StartNodeRunDto,
  ): Promise<NodeStartHandle> {
    if (!asText(input?.workItemId)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "workItemId 必须是非空字符串",
      });
    }

    return this.dataSource.transaction(async (manager) => {
      const nodeRun = await this.requireNodeRun(nodeRunId, manager);
      if (isTerminal(nodeRun.state)) {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
          nodeRunId,
          state: nodeRun.state,
        });
      }

      if (nodeRun.state === "running") {
        // 幂等重入：进程重启/重复 POST 不得再插第二条 agent_run 或第二个 span。
        const existing = await this.repo(manager, AgentRun).findOne({
          where: { nodeRunId, attempt: nodeRun.attempt },
        });
        const run = await this.runs(manager).findOne({
          where: { id: nodeRun.runId },
        });
        const key = this.resourceKey(nodeRunId);
        const active = tokenNumber(
          rowsOf(await manager.query(ACTIVE_LEASE_SQL, [nodeRunId]))[0]
            ?.fencingToken,
        );
        if (!existing || active === null) {
          // 已 running 但事实行/租约缺失：fail-closed，不伪造句柄。
          throw new AppError(
            existing
              ? ErrorCode.ORCH_LEASE_REQUIRED
              : ErrorCode.ORCH_NODE_NOT_RUNNABLE,
            { nodeRunId, attempt: nodeRun.attempt },
          );
        }
        return {
          nodeRunId,
          runId: nodeRun.runId,
          attempt: nodeRun.attempt,
          state: "running",
          resourceKey: key,
          leaseId: rowsOf(await manager.query(ACTIVE_LEASE_SQL, [nodeRunId]))[0]
            .id,
          fencingToken: active,
          traceId: run?.traceId ?? null,
          actor: {},
          agentRunId: existing.id,
          spanId: `node.start:${nodeRunId}:${nodeRun.attempt}`,
          workItemId: existing.workItemId,
          employeeId: existing.employeeId,
          cloneId: existing.cloneId ?? null,
          inputSnapshot: existing.inputSnapshot ?? {},
          correlationId: null as string | null,
          idempotent: true,
        };
      }

      if (nodeRun.state !== "queued") {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
          nodeRunId,
          state: nodeRun.state,
        });
      }

      // ① 租约事实（holder = node_run.id 且未过期）。
      const leaseRow = rowsOf(
        await manager.query(ACTIVE_LEASE_SQL, [nodeRunId]),
      )[0];
      const fencingToken = tokenNumber(leaseRow?.fencingToken);
      if (!leaseRow || fencingToken === null) {
        throw new AppError(ErrorCode.ORCH_LEASE_REQUIRED, { nodeRunId });
      }
      if (
        input.fencingToken !== undefined &&
        input.fencingToken !== fencingToken
      ) {
        // 句柄过期（已被接管换发新 token）：拒绝旧写入。
        throw new AppError(ErrorCode.ORCH_LEASE_REQUIRED, {
          nodeRunId,
          expectedFencingToken: fencingToken,
          actualFencingToken: input.fencingToken,
        });
      }

      // ② 预算预留事实（node_run 必须绑定一条 reserved>0 的 allocation）。
      if (!nodeRun.budgetAllocationId) {
        throw new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, { nodeRunId });
      }
      const budgetRows = rowsOf(
        await manager.query(BUDGET_RESERVATION_SQL, [
          nodeRun.budgetAllocationId,
        ]),
      );
      if (budgetRows.length === 0) {
        throw new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, {
          nodeRunId,
          budgetAllocationId: nodeRun.budgetAllocationId,
        });
      }

      // ③ 员工/策略快照：入参优先，其次 node_run 分配，最后节点定义 config。
      const node = await this.repo(manager, OrchestrationNode).findOne({
        where: { id: nodeRun.nodeId },
      });
      const config = (node?.config ?? {}) as Record<string, unknown>;
      const employeeId =
        asText(input.employeeId) ??
        asText(nodeRun.assignedEmployeeId) ??
        asText(config.employeeId);
      if (!employeeId) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "缺少 employeeId：请传参或为节点/实例绑定员工",
        });
      }
      const cloneId = asText(input.cloneId);
      const policyVersion =
        asText(input.policyVersion) ??
        asText(config.policyVersion) ??
        DEFAULT_POLICY_VERSION;
      const workItemId = String(input.workItemId);
      const inputSnapshot = input.inputSnapshot ?? nodeRun.inputSnapshot ?? {};
      const correlationId = asText(input.correlationId);
      const startedAt = new Date();

      // ④ 条件状态写：只有 queued 能被拉起；并发第二个 start 在此 409。
      // SLA 到期时刻与 started_at 同锚点、同事务写；节点未配 sla_ms（NULL/0）
      // 时**不写这一列**（而不是写 NULL）——否则 resume/recover 路径上已有的
      // 到期事实会被一次重新派发静默抹掉。
      const slaAt = slaDeadlineOf(node, startedAt);
      const transition = await this.nodeRuns(manager).update(
        { id: nodeRunId, state: "queued" },
        {
          state: "running",
          startedAt,
          assignedEmployeeId: employeeId,
          assignedCloneId: cloneId,
          ...(slaAt ? { slaAt } : {}),
        },
      );
      if ((transition.affected ?? 0) === 0) {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
          nodeRunId,
          state: nodeRun.state,
        });
      }

      // ⑤ 事实行（与状态写同事务）。resume/recover/retry 会复用既有
      // (node_id, employee_id, coalesce(clone_id,'')) 绑定与 (node_run_id, attempt)
      // 的 agent_run：绑定走单条原子 upsert（冲突时只更新快照列、id 不变），
      // agent_run 走条件更新，都不会二次 insert 撞唯一索引。
      await manager.query(UPSERT_EMPLOYEE_NODE_BINDING_SQL, [
        nodeRun.nodeId,
        employeeId,
        cloneId,
        nodeRun.ownerUserId ?? null,
        JSON.stringify(input.grantSnapshot ?? {}),
        policyVersion,
        asText(config.managerEmployeeId),
        nodeRun.ownerUserId ?? null,
      ]);

      const existingAgentRun = await this.repo(manager, AgentRun).findOne({
        where: { nodeRunId, attempt: nodeRun.attempt },
      });
      let agentRunId: string;
      if (existingAgentRun) {
        agentRunId = existingAgentRun.id;
        if (existingAgentRun.state !== "running") {
          // 同 attempt 的 resume/recover：复用原行，条件写回 running 并清终态标记。
          await this.repo(manager, AgentRun).update(
            { id: existingAgentRun.id, state: existingAgentRun.state },
            { state: "running", finishedAt: null, errorCode: null },
          );
        }
      } else {
        agentRunId = randomUUID();
        const idempotencyKey =
          asText(input.idempotencyKey) ?? `${nodeRunId}:${nodeRun.attempt}`;
        await manager.insert(AgentRun, {
          id: agentRunId,
          nodeRunId,
          workItemId,
          employeeId,
          cloneId,
          sessionId: null,
          threadId: null,
          attempt: nodeRun.attempt,
          state: "running",
          idempotencyKey,
          inputSnapshot,
          checkpointSeq: nodeRun.checkpointSeq,
          errorCode: null,
          startedAt: new Date(),
          finishedAt: null,
        });
      }

      // ⑥ node.start span（payload 只写脱敏结构化事实，不写快照正文）。
      // 同 attempt 重入（resume/recover）复用既有 span，不重复 insert。
      const run = await this.runs(manager).findOne({
        where: { id: nodeRun.runId },
      });
      const spanId = `node.start:${nodeRunId}:${nodeRun.attempt}`;
      const traceId = run?.traceId ?? randomUUID();
      const existingSpan = await this.repo(
        manager,
        OrchestrationTraceSpan,
      ).findOne({
        where: { traceId, spanId },
      });
      if (!existingSpan) {
        // P1-5：parentSpanId 不再恒为 null。口径集中在 transport/span-parent.util.ts
        // （同一输入恒同输出：无时钟、无随机、无 locale）：
        //   · 有入边 ⇒ 挂**上游节点的 node.end**，回答「这次 start 是谁的产出触发的」；
        //   · 无入边（根节点）⇒ 回落 graph.start；
        //   · 两者皆无 ⇒ null + causalSource="none"，不编造父节点。
        // 刻意不把 graph.start 当通用父：它已用 node_run_id 锚定根节点，若所有
        // node.start 都挂它会令同 run 内节点成为并列兄弟，DAG 形状当场丢失。
        const parent = resolveNodeStartParent({
          nodeRunId,
          attempt: nodeRun.attempt,
          upstreamNodeRuns: run
            ? await this.loadUpstreamNodeRuns(manager, nodeRun, run.graphId)
            : [],
          graphStartSpanId: await this.graphStartSpanId(
            manager,
            traceId,
            nodeRun.runId,
          ),
        });
        await manager.insert(OrchestrationTraceSpan, {
          traceId,
          spanId,
          parentSpanId: parent.parentSpanId,
          runId: nodeRun.runId,
          nodeRunId,
          agentRunId,
          sessionId: null,
          workItemId,
          employeeId,
          cloneId,
          principalId: nodeRun.ownerUserId ?? null,
          brainVersion: policyVersion,
          managerEmployeeId: null,
          humanOwnerUserId: nodeRun.ownerUserId ?? null,
          kind: "node.start",
          payload: {
            attempt: nodeRun.attempt,
            state: "running",
            workItemId,
            inputSnapshotKeys: Object.keys(inputSnapshot),
            fencingToken,
            // 因果附言只放 id 与计数，不放正文（与 span payload 的脱敏纪律一致）。
            causal: parent.extras,
          },
          correlationId,
          startedAt: new Date(),
          endedAt: new Date(),
        });
      }

      return {
        nodeRunId,
        runId: nodeRun.runId,
        attempt: nodeRun.attempt,
        state: "running",
        resourceKey: this.resourceKey(nodeRunId),
        leaseId: leaseRow.id,
        fencingToken,
        traceId: run?.traceId ?? null,
        actor: {},
        agentRunId,
        spanId,
        workItemId,
        employeeId,
        cloneId,
        inputSnapshot,
        correlationId,
        idempotent: false,
      };
    });
  }

  /**
   * recover：唯一入口是 AgentCheckpointService.recover（失败返回 ok:false
   * 且由检查点侧完成 fail-closed 升级）。成功时只读 resume 句柄、把节点
   * 置回 queued 供后续显式派发；**不自动重试、不新建 agent_run**。
   */
  async recover(
    nodeRunId: string,
    actor: NodeRuntimeActor = {},
  ): Promise<NodeRecoverHandle> {
    const nodeRun = await this.requireNodeRun(nodeRunId);
    const leaseRow = rowsOf(
      await this.dataSource.query(ACTIVE_LEASE_SQL, [nodeRunId]),
    )[0];
    const expectedFencingToken = tokenNumber(leaseRow?.fencingToken) ?? 0;

    const result = (await this.checkpoints.recover({
      nodeRunId,
      attempt: nodeRun.attempt,
      expectedFencingToken,
    })) as unknown as CheckpointRecoveryView;

    if (!result.ok) {
      // 检查点侧已写 blocked/escalated + sla_at；这里只负责把 409 语义
      // 传到 HTTP，绝不调用 start() / 入队重试。
      throw new AppError(ErrorCode.ORCH_RECOVERY_FAILED, {
        nodeRunId,
        attempt: nodeRun.attempt,
        reason: result.reason,
        state: result.state,
        slaAt: result.slaAt,
      });
    }

    const checkpointSeq =
      result.checkpoint?.seq ?? result.checkpointSeq ?? nodeRun.checkpointSeq;
    const resumed = rowsOf(
      await this.dataSource.query(RESUME_SQL, [nodeRunId, checkpointSeq]),
    );
    if (resumed.length === 0) {
      // 终态节点不能被 resume 改写（fail-closed）。
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId,
        state: nodeRun.state,
      });
    }

    return {
      nodeRunId,
      runId: nodeRun.runId,
      attempt: nodeRun.attempt,
      state: "queued",
      checkpointSeq,
      cursor: result.checkpoint?.cursor ?? {},
      reason: result.reason ?? null,
      actor,
    };
  }

  /**
   * complete：条件写终态 + `node.end` span；重复完成幂等（第二次命中
   * 0 行 → 读回原终态，不再写 span）。
   */
  async complete(
    nodeRunId: string,
    input: CompleteNodeRunDto = {},
  ): Promise<NodeCompleteHandle> {
    // A2A P0-2：事务内只**收集**载荷，提交之后再发布。DomainEventBus 的时序契约是
    // 「事件即已提交事实」（listener 按 id 回查）；在事务里 emit，订阅方可能读到
    // 尚未提交的行。幂等短路分支（已是终态 / 并发输家）不产生事件。
    const pending: {
      node?: OrchestrationNodeRunCompletedEventPayload;
      run?: OrchestrationRunFinishedEventPayload;
    } = {};
    const handle = await this.dataSource.transaction(async (manager) => {
      const nodeRun = await this.requireNodeRun(nodeRunId, manager);
      const target = input.state ?? "succeeded";
      if (isTerminal(nodeRun.state)) {
        const existing = await this.repo(manager, AgentRun).findOne({
          where: { nodeRunId, attempt: nodeRun.attempt },
        });
        return {
          nodeRunId,
          state: nodeRun.state,
          agentRunId: existing?.id ?? null,
          result: nodeRun.result ?? null,
          idempotent: true,
          spanId: null as string | null,
        };
      }

      const updated = rowsOf(
        await manager.query(COMPLETE_SQL, [
          nodeRunId,
          target,
          JSON.stringify(input.result ?? {}),
        ]),
      )[0];
      if (!updated) {
        // 并发完成：另一个写者已赢，读回其终态，零新增副作用。
        const current = await this.requireNodeRun(nodeRunId, manager);
        const existing = await this.repo(manager, AgentRun).findOne({
          where: { nodeRunId, attempt: nodeRun.attempt },
        });
        return {
          nodeRunId,
          state: current.state,
          agentRunId: existing?.id ?? null,
          result: current.result ?? null,
          idempotent: true,
          spanId: null,
        };
      }

      const run = await this.runs(manager).findOne({
        where: { id: nodeRun.runId },
      });
      const agentRun = await this.repo(manager, AgentRun).findOne({
        where: { nodeRunId, attempt: nodeRun.attempt },
      });
      const spanId = `node.end:${nodeRunId}:${nodeRun.attempt}`;
      const traceId = run?.traceId ?? randomUUID();
      // 同一事务里两行 span 若共用同一毫秒，getTrace 的 (started_at,id) 排序会
      // 被随机 uuid 决定；显式错开 1ms 让 node.end 恒在 graph.end 之前。
      const spanAt = new Date();
      await manager.insert(OrchestrationTraceSpan, {
        traceId,
        spanId,
        parentSpanId: `node.start:${nodeRunId}:${nodeRun.attempt}`,
        runId: nodeRun.runId,
        nodeRunId,
        agentRunId: agentRun?.id ?? null,
        sessionId: null,
        workItemId: null,
        employeeId: agentRun?.employeeId ?? null,
        cloneId: agentRun?.cloneId ?? null,
        principalId: nodeRun.ownerUserId ?? null,
        brainVersion: null,
        managerEmployeeId: null,
        humanOwnerUserId: nodeRun.ownerUserId ?? null,
        kind: "node.end",
        payload: {
          attempt: nodeRun.attempt,
          state: target,
          errorCode: input.errorCode ?? null,
          resultKeys: Object.keys(input.result ?? {}),
        },
        correlationId: null,
        startedAt: spanAt,
        endedAt: spanAt,
      });

      // run 收束补写：本节点是全 run 最后一个终态时同事务写 graph.end。
      // 判定只读 node_run 状态；重复完成在上面走终态短路，不会二次触发。
      const graphEnded = await writeGraphEndIfComplete(manager, {
        traceId,
        runId: nodeRun.runId,
        startedAt: new Date(spanAt.getTime() + 1),
      });

      // A2A P0-2：节点级事件恒发（本分支是条件写赢家）；整图事件只在本次真的
      // 收束时发，并回读刚写入的 run 终态——run 状态是收束判定的产物，猜不得。
      pending.node = {
        nodeRunId,
        runId: nodeRun.runId,
        nodeId: nodeRun.nodeId,
        state: target,
        attempt: nodeRun.attempt,
        completedAt: spanAt.toISOString(),
        traceId,
        ...(agentRun?.workItemId ? { workItemId: agentRun.workItemId } : {}),
      };
      if (graphEnded) {
        // rowsOf 在本文件是非泛型投影（RawRow），其 state 已按节点/run 状态联合
        // 类型声明，不需要再套一层泛型实参。
        const closed = rowsOf(
          await manager.query(RUN_STATE_SQL, [nodeRun.runId]),
        )[0];
        if (closed?.state) {
          pending.run = {
            runId: nodeRun.runId,
            state: String(closed.state),
            finishedAt: new Date().toISOString(),
            traceId,
          };
        }
      }

      return {
        nodeRunId,
        state: target,
        agentRunId: agentRun?.id ?? null,
        result: input.result ?? {},
        idempotent: false,
        spanId,
      };
    });
    this.publishCompletion(pending);
    return handle;
  }

  /**
   * A2A P0-2：发布节点完成 / 整图收束事件（旁路，fail-open）。
   *
   * 每条独立 try/catch：一条事件坏掉不该吞掉另一条，也绝不回滚已提交的终态。
   * 复用既有 outbox（不起第二套队列）——事件量由订阅侧 MAX_EVENT_SUBSCRIPTIONS
   * 与逐订阅兜底控制，见 event-subscription.util.ts 的目录注释。
   */
  private publishCompletion(pending: {
    node?: OrchestrationNodeRunCompletedEventPayload;
    run?: OrchestrationRunFinishedEventPayload;
  }): void {
    const bus = this.eventBus;
    if (!bus) return;
    if (pending.node) {
      try {
        bus.emit(DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED, pending.node);
      } catch (err: unknown) {
        this.logger.warn(
          `orchestration.node.run.completed emit failed (bypass): nodeRun=${pending.node.nodeRunId} — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (pending.run) {
      try {
        bus.emit(DOMAIN_EVENTS.ORCH_RUN_FINISHED, pending.run);
      } catch (err: unknown) {
        this.logger.warn(
          `orchestration.run.finished emit failed (bypass): run=${pending.run.runId} — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
}
