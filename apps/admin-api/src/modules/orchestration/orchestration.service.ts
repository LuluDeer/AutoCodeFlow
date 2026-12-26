import { randomUUID } from "node:crypto";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource, EntityManager, type Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { employeeBudgetRejectionParams } from "../../common/errors/budget-rejection";
import { ErrorCode } from "../../common/errors/error-codes";
import { PageQueryDto } from "../../common/dto/pagination.dto";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import {
  type CreateOrchestrationEdgeDto,
  type CreateOrchestrationGraphDto,
  type CreateOrchestrationNodeDto,
  type CreateOrchestrationNodeRunDto,
  type ListOrchestrationRunsQueryDto,
  type OrchestrationEdgeDto,
  type OrchestrationGraphDto,
  type OrchestrationGraphPageDto,
  type OrchestrationNodeDto,
  type OrchestrationNodeRunDto,
  type OrchestrationRunDto,
  type OrchestrationRunPageDto,
  type OrchestrationTraceSpanDto,
  type StartOrchestrationRunDto,
} from "./dto/orchestration.dto";
import { OrchestrationEdge } from "./entities/orchestration-edge.entity";
import { OrchestrationGraph } from "./entities/orchestration-graph.entity";
import {
  JOIN_POLICIES,
  ORCHESTRATION_NODE_TYPES,
  OrchestrationNode,
  type JoinPolicy,
  type OrchestrationNodeType,
} from "./entities/orchestration-node.entity";
import { OrchestrationNodeRun } from "./entities/orchestration-node-run.entity";
import { OrchestrationRun } from "./entities/orchestration-run.entity";
import { OrchestrationTraceSpan } from "./entities/orchestration-trace-span.entity";
import {
  assertRunAcceptsNodes,
  lockRunForNodeCreation,
} from "./run-state.util";
import {
  keyNames,
  traceSpanId,
  writeGraphEndIfComplete,
  writeTraceSpan,
} from "./trace-writer.util";
import {
  judgeRunBudget,
  RUN_BUDGET_GATE_SNAPSHOT_KEY,
  RUN_BUDGET_REASONS,
} from "./budget/run-budget-gate.util";
import {
  invalidLimitConfigWarning,
  limitUnavailableReason,
  resolveRunLimit,
  runLimitConfigReader,
} from "./budget/run-budget-limit.util";
import { SystemConfigService } from "../config/config.service";

/** 图级 advisory lock 的 key 前缀（与 ADR-050 口径一致）。 */
const GRAPH_LOCK_PREFIX = "orchgraph:";
const GRAPH_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext($1))";

function isArchivedOrchestrationNode(
  node: Pick<OrchestrationNode, "config"> | null | undefined,
): boolean {
  const cfg = node?.config;
  return (
    typeof cfg === "object" &&
    cfg !== null &&
    !Array.isArray(cfg) &&
    (cfg as Record<string, unknown>).__archived === true
  );
}

/**
 * P4-A 编排图定义与运行实例的服务面。
 *
 * 只注入 DataSource（仓储按调用时 `getRepository` 取）；构造参数 1 个必选 + 1 个
 * `@Optional` 尾参（`SystemConfigService`，仅用于读 run 级上限的可选配置键
 * `orchestration.run.budget_ru`；缺席时上限只剩「run-scope 分配行」一个来源，行为
 * 与今天一字不差）。
 * 严格边界：本服务写 graph / node / edge / run / node_run 五张表，并在同事务
 * 内补写 graph.start / graph.end 两个编排层 span；绝不写 employee_node /
 * agent_run / checkpoint，不入队，不调用 agent / employee / lease / budget 的
 * 任何服务。trace 读面只读既有 span。
 */
@Injectable()
export class OrchestrationService {
  private readonly logger = new Logger(OrchestrationService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional()
    private readonly systemConfig: SystemConfigService | null = null,
  ) {}

  private graphs(): Repository<OrchestrationGraph> {
    return this.dataSource.getRepository(OrchestrationGraph);
  }

  private nodes(manager?: EntityManager): Repository<OrchestrationNode> {
    return manager
      ? manager.getRepository(OrchestrationNode)
      : this.dataSource.getRepository(OrchestrationNode);
  }

  private edges(manager?: EntityManager): Repository<OrchestrationEdge> {
    return manager
      ? manager.getRepository(OrchestrationEdge)
      : this.dataSource.getRepository(OrchestrationEdge);
  }

  private runs(): Repository<OrchestrationRun> {
    return this.dataSource.getRepository(OrchestrationRun);
  }

  private nodeRuns(manager?: EntityManager): Repository<OrchestrationNodeRun> {
    return manager
      ? manager.getRepository(OrchestrationNodeRun)
      : this.dataSource.getRepository(OrchestrationNodeRun);
  }

  private traces(): Repository<OrchestrationTraceSpan> {
    return this.dataSource.getRepository(OrchestrationTraceSpan);
  }

  // ── 图定义 ──────────────────────────────────────────────────────────────

  /**
   * dedupeKey 命中 ⇒ 原样返回既有图详情（含 nodes/edges），零新增行；
   * 未命中 ⇒ 插一张 status=active、spec 默认 {} 的图。
   */
  async createGraph(
    dto: CreateOrchestrationGraphDto,
  ): Promise<OrchestrationGraphDto> {
    const repo = this.graphs();
    const existing = await repo.findOne({
      where: { dedupeKey: dto.dedupeKey },
    });
    if (existing) return this.getGraph(existing.id);

    // 显式主键 + insert（而非整行 save）：ADR-026 条件写入门禁的 D 判据要求
    // 新建行走 insert；不依赖 RETURNING identifiers，真 PG 与内存替身一致。
    const id = randomUUID();
    await repo.insert({
      id,
      name: dto.name,
      version: dto.version,
      ownerEmployeeId: dto.ownerEmployeeId,
      dedupeKey: dto.dedupeKey,
      spec: dto.spec ?? {},
      ...(dto.inputSchema !== undefined
        ? { inputSchema: dto.inputSchema }
        : {}),
      status: "active",
      ...(dto.createdBy !== undefined ? { createdBy: dto.createdBy } : {}),
    });
    return this.getGraph(id);
  }

  async getGraph(id: string): Promise<OrchestrationGraphDto> {
    const graph = await this.graphs().findOne({ where: { id } });
    if (!graph) {
      throw new AppError(ErrorCode.ORCH_GRAPH_NOT_FOUND, { graphId: id });
    }
    const [rawNodes, rawEdges] = await Promise.all([
      this.nodes().find({
        where: { graphId: id },
        order: { createdAt: "ASC", id: "ASC" },
      }),
      this.edges().find({
        where: { graphId: id },
        order: { createdAt: "ASC", id: "ASC" },
      }),
    ]);
    const nodes = rawNodes.filter((node) => !isArchivedOrchestrationNode(node));
    const archivedNodeIds = new Set(
      rawNodes.filter(isArchivedOrchestrationNode).map((node) => node.id),
    );
    const edges =
      archivedNodeIds.size === 0
        ? rawEdges
        : rawEdges.filter(
            (edge) =>
              !archivedNodeIds.has(edge.fromNodeId) &&
              !archivedNodeIds.has(edge.toNodeId),
          );
    return {
      id: graph.id,
      name: graph.name,
      version: graph.version,
      ownerEmployeeId: graph.ownerEmployeeId,
      spec: graph.spec,
      inputSchema: graph.inputSchema ?? null,
      status: graph.status,
      dedupeKey: graph.dedupeKey,
      createdAt: graph.createdAt,
      updatedAt: graph.updatedAt,
      nodes: nodes.map((node) => this.toNodeDto(node)),
      edges: edges.map((edge) => this.toEdgeDto(edge)),
    } as OrchestrationGraphDto;
  }

  /**
   * `GET /orchestration-graphs`：稳定分页（created_at DESC, id DESC），
   * 只投影列表列，不带 nodes/edges/spec（P4-C 只读列表面）。
   */
  async listGraphs(query: PageQueryDto): Promise<OrchestrationGraphPageDto> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const [rows, total] = await this.graphs().findAndCount({
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      data: rows.map((row) => ({
        id: row.id,
        name: row.name,
        version: row.version,
        status: row.status,
        dedupeKey: row.dedupeKey,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
      total,
      page,
      pageSize,
    };
  }

  private assertNodeType(value: unknown): OrchestrationNodeType {
    if (
      typeof value !== "string" ||
      !ORCHESTRATION_NODE_TYPES.includes(value as OrchestrationNodeType)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail:
          "nodeType 只能是 agent_run / employee_node / human_approval / script / sop / wait_event / merge_decision 之一",
      });
    }
    return value as OrchestrationNodeType;
  }

  private assertJoinPolicy(
    value: unknown,
    nodeType: OrchestrationNodeType,
  ): JoinPolicy | null {
    if (value === undefined || value === null) return null;
    if (
      typeof value !== "string" ||
      !JOIN_POLICIES.includes(value as JoinPolicy)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "joinPolicy 只能是 all / any / brain 之一",
      });
    }
    if (nodeType !== "employee_node" && nodeType !== "merge_decision") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "joinPolicy 仅 employee_node / merge_decision 节点可用",
      });
    }
    return value as JoinPolicy;
  }

  /** 图不存在 ⇒ 404；node_key 单图唯一 ⇒ 409；类型/joinPolicy 双重校验。 */
  async addNode(
    graphId: string,
    dto: CreateOrchestrationNodeDto,
  ): Promise<OrchestrationNodeDto> {
    const graphs = this.graphs();
    if (!(await graphs.findOne({ where: { id: graphId } }))) {
      throw new AppError(ErrorCode.ORCH_GRAPH_NOT_FOUND, { graphId });
    }

    const nodeType = this.assertNodeType(dto.nodeType);
    const joinPolicy = this.assertJoinPolicy(dto.joinPolicy, nodeType);
    const repo = this.nodes();
    if (await repo.findOne({ where: { graphId, nodeKey: dto.nodeKey } })) {
      throw new AppError(ErrorCode.ORCH_GRAPH_NODE_KEY_EXISTS, {
        graphId,
        nodeKey: dto.nodeKey,
      });
    }

    const id = randomUUID();
    const payload = {
      graphId,
      nodeKey: dto.nodeKey,
      nodeType,
      joinPolicy,
      config: dto.config ?? {},
      ...(dto.slaMs !== undefined ? { slaMs: dto.slaMs } : {}),
      ...(dto.maxAttempts !== undefined
        ? { maxAttempts: dto.maxAttempts }
        : {}),
    };
    await repo.insert({ id, ...payload });
    // insert 不回整行：回读一次带出 created_at / 列默认值。
    const saved =
      (await repo.findOne({ where: { id } })) ??
      ({ id, ...payload } as OrchestrationNode);
    return this.toNodeDto(saved);
  }

  /**
   * 同事务内：advisory lock → 端点归属校验 → 重复边 → 环检测 → INSERT。
   * 环检测用 BFS 判「to 能否回到 from」；成环按 lead 裁决报 409。
   */
  async addEdge(
    graphId: string,
    dto: CreateOrchestrationEdgeDto,
  ): Promise<OrchestrationEdgeDto> {
    const graphs = this.graphs();
    if (!(await graphs.findOne({ where: { id: graphId } }))) {
      throw new AppError(ErrorCode.ORCH_GRAPH_NOT_FOUND, { graphId });
    }
    if (dto.fromNodeId === dto.toNodeId) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "编排边不允许自环",
      });
    }

    return this.dataSource.transaction(async (manager) => {
      const nodes = this.nodes(manager);
      const edges = this.edges(manager);

      const [from, to] = await Promise.all([
        nodes.findOne({ where: { id: dto.fromNodeId, graphId } }),
        nodes.findOne({ where: { id: dto.toNodeId, graphId } }),
      ]);
      if (
        !from ||
        !to ||
        isArchivedOrchestrationNode(from) ||
        isArchivedOrchestrationNode(to)
      ) {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
          graphId,
          fromNodeId: dto.fromNodeId,
          toNodeId: dto.toNodeId,
        });
      }

      await manager.query(GRAPH_LOCK_SQL, [`${GRAPH_LOCK_PREFIX}${graphId}`]);

      const existing = await edges.find({ where: { graphId } });
      const duplicate = existing.some(
        (edge) =>
          edge.fromNodeId === dto.fromNodeId &&
          edge.toNodeId === dto.toNodeId &&
          (edge.branchKey ?? "") === (dto.branchKey ?? ""),
      );
      if (duplicate) {
        throw new AppError(ErrorCode.ORCH_GRAPH_EDGE_EXISTS, {
          graphId,
          fromNodeId: dto.fromNodeId,
          toNodeId: dto.toNodeId,
        });
      }
      if (this.hasPath(existing, dto.toNodeId, dto.fromNodeId)) {
        throw new AppError(ErrorCode.ORCH_GRAPH_CYCLE, { graphId });
      }

      const id = randomUUID();
      const payload = {
        graphId,
        fromNodeId: dto.fromNodeId,
        toNodeId: dto.toNodeId,
        branchKey: dto.branchKey ?? null,
        condition: dto.condition ?? {},
        ...(dto.inputMapping !== undefined
          ? { inputMapping: dto.inputMapping }
          : {}),
      };
      await manager.insert(OrchestrationEdge, { id, ...payload });
      const saved =
        (await edges.findOne({ where: { id } })) ??
        ({ id, ...payload } as OrchestrationEdge);
      return this.toEdgeDto(saved);
    });
  }

  /** 从 start 沿 from→to 能否走到 target（start===target 视为可达）。 */
  private hasPath(
    edges: ReadonlyArray<{ fromNodeId: string; toNodeId: string }>,
    start: string,
    target: string,
  ): boolean {
    if (start === target) return true;
    const adjacency = new Map<string, string[]>();
    for (const edge of edges) {
      const list = adjacency.get(edge.fromNodeId) ?? [];
      list.push(edge.toNodeId);
      adjacency.set(edge.fromNodeId, list);
    }
    const seen = new Set<string>([start]);
    const queue = [start];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      for (const next of adjacency.get(current) ?? []) {
        if (next === target) return true;
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  }

  // ── 运行实例 ────────────────────────────────────────────────────────────

  /**
   * 幂等键命中 ⇒ 原样返回既有 run（零新增 node_run）；版本不符 ⇒ 409；
   *
   * 上限来源按序解析（`budget/run-budget-limit.util.ts` 的 `resolveRunLimit`）：
   * ① `scope='run'` + `scope_id=runId` + `period @> now()` 的分配行；② 否则读可选
   * 配置键 `orchestration.run.budget_ru`；③ 都没有 ⇒ fail-open，但来源清单落快照。
   * 任何读取失败（旧 schema 无 `budget_allocation` / 缺键）都视同「没有这个来源」，
   * 绝不因读预算而阻断 startRun。
   * 否则先过 run 级预算闸（deny 不建 run），再建 run + **恰好一个**
   * state=created、attempt=1 的根 node_run。
   */
  async startRun(
    graphId: string,
    dto: StartOrchestrationRunDto,
  ): Promise<OrchestrationRunDto> {
    const runs = this.runs();
    const existing = await runs.findOne({
      where: { idempotencyKey: dto.idempotencyKey },
    });
    if (existing) return this.getRun(existing.id);

    const graph = await this.graphs().findOne({ where: { id: graphId } });
    if (!graph) {
      throw new AppError(ErrorCode.ORCH_GRAPH_NOT_FOUND, { graphId });
    }
    if (graph.version !== dto.graphVersion) {
      throw new AppError(ErrorCode.ORCH_GRAPH_VERSION_MISMATCH, {
        graphId,
        expected: graph.version,
        actual: dto.graphVersion,
      });
    }

    const [rawNodes, rawEdges] = await Promise.all([
      this.nodes().find({
        where: { graphId },
        order: { createdAt: "ASC", nodeKey: "ASC" },
      }),
      this.edges().find({ where: { graphId } }),
    ]);
    const nodes = rawNodes.filter((node) => !isArchivedOrchestrationNode(node));
    if (nodes.length === 0) {
      throw new AppError(ErrorCode.ORCH_GRAPH_NO_ROOT, { graphId });
    }
    const archivedNodeIds = new Set(
      rawNodes.filter(isArchivedOrchestrationNode).map((node) => node.id),
    );
    const edges =
      archivedNodeIds.size === 0
        ? rawEdges
        : rawEdges.filter(
            (edge) =>
              !archivedNodeIds.has(edge.fromNodeId) &&
              !archivedNodeIds.has(edge.toNodeId),
          );

    // 决定性：created_at ASC, node_key ASC；多根时恒取第一个。
    const ordered = [...nodes].sort((a, b) => {
      const ta = new Date(a.createdAt as string | Date).getTime();
      const tb = new Date(b.createdAt as string | Date).getTime();
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
        return ta - tb;
      }
      return String(a.nodeKey).localeCompare(String(b.nodeKey));
    });
    const indegree = new Map(ordered.map((node) => [node.id, 0]));
    for (const edge of edges) {
      if (indegree.has(edge.toNodeId)) {
        indegree.set(edge.toNodeId, (indegree.get(edge.toNodeId) ?? 0) + 1);
      }
    }
    const root =
      ordered.find((node) => indegree.get(node.id) === 0) ?? ordered[0];

    const runId = randomUUID();
    // P1-3 · run 级预算闸：事务之前只读上限来源并判定；deny ⇒ 不建 run（不开始事务）。
    // 上限来源按序解析：① run-scope 分配行 ② 可选键 orchestration.run.budget_ru
    // ③ 都没有 ⇒ fail-open（见 budget/run-budget-limit.util.ts）。
    // ⚠️ 本入口仍**不具备否决力**，只作并发 / 重放兜底与可观测：`runId` 就在本方法里
    // 才生成，此刻不可能存在 `scope_id=runId` 的分配行，`requested` 也只能传 0，而
    // `reserved + 0 > amount` 被 `chk_budget_not_over` 排除 ⇒ 即便配上键也永不 deny；
    // 配上键的收益是快照里能看出「上限是多少、来自哪一层」。真正会拦住「额度不够」
    // 的是 fork 预留前的 `judgeNodeReservation`（budget/run-budget-reservation.util.ts）。
    // requested 传 0：startRun 阶段还没有节点，图和节点定义也没有「节点预算金额」
    // 字段（node.config 无此约定），不臆造估算；本入口只判既有账本事实，不做任何
    // 预留（不 UPDATE reserved）。
    const runLimit = await resolveRunLimit(
      {
        query: (sql, params) => this.dataSource.query(sql, params),
        readConfig: runLimitConfigReader(this.systemConfig),
      },
      { runId },
    );
    // 配置写错不拦 run（fail-open），但必须点名键与值，否则「闸没生效」无从查起。
    const limitWarning = invalidLimitConfigWarning(runLimit, runId);
    if (limitWarning !== null) this.logger.warn(limitWarning);
    const budgetGate = judgeRunBudget({
      runReserved: runLimit.usedRu,
      runSettled: runLimit.settledRu,
      runLimit: runLimit.limitRu,
      requested: 0,
    });
    // 上限没生效时把「配错了」与「没配」分开记（与 fork 侧同一个 helper，不各写一份）。
    const gateReason =
      budgetGate.reason === RUN_BUDGET_REASONS.limitMissing
        ? limitUnavailableReason(runLimit)
        : budgetGate.reason;
    if (budgetGate.verdict === "deny") {
      // 复用既有预算耗尽码（409）：不新增错误码表条目。
      throw new AppError(
        ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED,
        employeeBudgetRejectionParams({
          scope: "run",
          scopeId: runId,
          availableRu: 0,
          requestedRu: 0,
          reason: gateReason,
        }),
      );
    }
    // degrade 在本入口没有对应的「派生」动作可拒：只把 verdict 记进 run 的
    // 可观测字段（contextSnapshot.runBudgetGate），不造新表 / 新列。
    // limitMissing / limitSource / checkedSources 是「这道闸今天为什么没上限」的
    // 唯一答案（既有故障排查要翻三处代码才能回答的问题）。
    const contextSnapshot: Record<string, unknown> = {
      ...(dto.contextSnapshot ?? {}),
      [RUN_BUDGET_GATE_SNAPSHOT_KEY]: {
        verdict: budgetGate.verdict,
        reason: gateReason,
        limitSource: runLimit.source,
        limitRu: runLimit.limitRu,
        limitMissing: runLimit.limitMissing,
        checkedSources: runLimit.checkedSources,
        ...(runLimit.configInvalid !== null
          ? { limitInvalid: runLimit.configInvalid }
          : {}),
      },
    };
    const traceId = dto.traceId || randomUUID();
    // 根 node_run 的 id 必须与 graph.start span 的 node_run_id 同源：span 表这一列
    // 记的是**节点实例**（与 node.start / node.end 同口径）。历史上这里直接写了
    // 节点定义 id（root.id），列是 uuid 且无 FK，于是静默存错——按 node_run_id
    // 读 trace 时 graph.start 永远查不到（2026-12-15 L4 真栈实测）。
    const rootNodeRunId = randomUUID();
    await this.dataSource.transaction(async (manager) => {
      await manager.insert(OrchestrationRun, {
        id: runId,
        graphId,
        graphVersion: dto.graphVersion,
        rootWorkItemId: dto.rootWorkItemId,
        traceId,
        state: "created",
        idempotencyKey: dto.idempotencyKey,
        contextSnapshot,
      });
      await manager.insert(OrchestrationNodeRun, {
        id: rootNodeRunId,
        runId,
        nodeId: root.id,
        state: "created",
        attempt: 1,
        joinPolicy: root.joinPolicy ?? null,
        dedupeKey: `${runId}:${root.id}`,
        inputSnapshot: {},
        checkpointSeq: 0,
      });
      // graph.start 与 run + 根 node_run 同事务；span_id 由 run/root 决定，幂等。
      await writeTraceSpan(manager, {
        traceId,
        spanId: traceSpanId("graph.start", runId, rootNodeRunId, 1),
        kind: "graph.start",
        runId,
        nodeRunId: rootNodeRunId,
        payload: {
          contextKeys: keyNames(dto.contextSnapshot ?? {}),
          graphVersion: dto.graphVersion,
        },
      });
    });
    return this.getRun(runId);
  }

  /**
   * `POST /orchestration-runs/:id/node-runs`：为**非根**节点建实例（第 3 级契约入口）。
   *
   * 幂等：同一 run + node + attempt 的既有行原样返回，零新增（DB 侧
   * `uq_orch_node_run_attempt` 兜底并发，唯一冲突转成幂等读）；关系统一 201 ——
   * 与 `startRun` 的幂等重放同口径，调用方不需要区分「新建 / 重放」。
   *
   * `node_run` 的 DDL 没有 `trace_id` 列，trace 由 `run_id` 继承（span 写者按 run
   * 取 traceId），故建行只落 run_id、不复写 trace。
   *
   * 边界：只 insert 一行 `state=created`，**不派生** agent_run / 租约 / 预算预留 /
   * span（那些由 claim/start 负责）；`budgetAllocationId` 仅作引用落列。
   */
  async createNodeRun(
    runId: string,
    dto: CreateOrchestrationNodeRunDto,
  ): Promise<OrchestrationNodeRunDto> {
    const run = await this.runs().findOne({ where: { id: runId } });
    if (!run) {
      throw new AppError(ErrorCode.ORCH_RUN_NOT_FOUND, { runId });
    }
    assertRunAcceptsNodes(runId, run.state);

    // node_key 只在单图内唯一：按 run 锁定的 graphId 查，跨 run / 跨图一律查不到。
    const node = await this.nodes().findOne({
      where: { graphId: run.graphId, nodeKey: dto.nodeKey },
    });
    if (!node) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        runId,
        graphId: run.graphId,
        nodeKey: dto.nodeKey,
      });
    }

    const attempt = dto.attempt ?? 1;
    if (attempt > node.maxAttempts) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        runId,
        nodeKey: dto.nodeKey,
        attempt,
        maxAttempts: node.maxAttempts,
      });
    }

    const nodeRuns = this.nodeRuns();
    const dedupeKey = dto.idempotencyKey ?? `${runId}:${node.id}:${attempt}`;
    if (dto.idempotencyKey) {
      const replayed = await nodeRuns.findOne({ where: { runId, dedupeKey } });
      if (replayed) {
        if (replayed.nodeId !== node.id || replayed.attempt !== attempt) {
          // 同一幂等键被用在另一个节点/尝试上：拒绝，不返回到别人的实例。
          throw new AppError(ErrorCode.ORCH_RUN_IDEMPOTENCY_CONFLICT, {
            runId,
            idempotencyKey: dto.idempotencyKey,
          });
        }
        return this.toNodeRunDto(replayed);
      }
    }
    const existing = await nodeRuns.findOne({
      where: { runId, nodeId: node.id, attempt },
    });
    if (existing) return this.toNodeRunDto(existing);

    const id = randomUUID();
    const payload = {
      runId,
      nodeId: node.id,
      state: "created" as const,
      attempt,
      joinPolicy: node.joinPolicy ?? null,
      assignedEmployeeId: dto.assignedEmployeeId ?? null,
      assignedCloneId: dto.assignedCloneId ?? null,
      budgetAllocationId: dto.budgetAllocationId ?? null,
      inputSnapshot: dto.inputSnapshot ?? {},
      checkpointSeq: 0,
      dedupeKey,
    };
    try {
      await this.dataSource.transaction(async (manager) => {
        await lockRunForNodeCreation(manager, runId);
        await this.nodeRuns(manager).insert({ id, ...payload });
      });
    } catch (error) {
      // 并发下两个请求同时通过前置检查：唯一索引兜底，这里转成幂等读。
      if (!isUniqueViolation(error)) throw error;
      const raced =
        (await nodeRuns.findOne({
          where: { runId, nodeId: node.id, attempt },
        })) ?? (await nodeRuns.findOne({ where: { runId, dedupeKey } }));
      if (!raced) throw error;
      if (raced.nodeId !== node.id || raced.attempt !== attempt) {
        throw new AppError(ErrorCode.ORCH_RUN_IDEMPOTENCY_CONFLICT, {
          runId,
          idempotencyKey: dedupeKey,
        });
      }
      return this.toNodeRunDto(raced);
    }
    // insert 不回整行：回读一次带出列默认值（与 addNode / addEdge 同款）。
    const saved =
      (await nodeRuns.findOne({ where: { id } })) ??
      ({ id, ...payload } as OrchestrationNodeRun);
    return this.toNodeRunDto(saved);
  }

  async getRun(id: string): Promise<OrchestrationRunDto> {
    const run = await this.runs().findOne({ where: { id } });
    if (!run) {
      throw new AppError(ErrorCode.ORCH_RUN_NOT_FOUND, { runId: id });
    }
    const nodeRuns = await this.nodeRuns().find({
      where: { runId: id },
      order: { id: "ASC" },
    });
    return {
      ...run,
      nodeRuns: nodeRuns.map((row) => this.toNodeRunDto(row)),
    } as OrchestrationRunDto;
  }

  /**
   * `GET /orchestration-runs`：稳定分页（created_at DESC, id DESC），
   * 可选 graphId 过滤；列表 `status` 来自 DDL 的 `state` 列。
   */
  async listRuns(
    query: ListOrchestrationRunsQueryDto,
  ): Promise<OrchestrationRunPageDto> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const [rows, total] = await this.runs().findAndCount({
      ...(query.graphId ? { where: { graphId: query.graphId } } : {}),
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      data: rows.map((row) => ({
        id: row.id,
        graphId: row.graphId,
        status: row.state,
        traceId: row.traceId,
        createdAt: row.createdAt,
      })),
      total,
      page,
      pageSize,
    };
  }

  /**
   * 先确认 run 存在，再按其 traceId 查 span。写者只覆盖 graph.start / fork /
   * decision / join / node.* / checkpoint.write / graph.end；没写过的 kind 就是空。
   */
  async getTrace(id: string): Promise<OrchestrationTraceSpanDto[]> {
    const run = await this.runs().findOne({ where: { id } });
    if (!run) {
      throw new AppError(ErrorCode.ORCH_RUN_NOT_FOUND, { runId: id });
    }
    const spans = await this.traces().find({
      where: { traceId: run.traceId },
      order: { startedAt: "ASC", id: "ASC" },
    });
    return spans.map((span) => ({ ...span }) as OrchestrationTraceSpanDto);
  }

  /**
   * 单独重验历史运行。与正常完成路径共用收束事务，补写 run 终态和 graph.end。
   */
  async finalizeRun(runId: string): Promise<boolean> {
    const run = await this.runs().findOne({ where: { id: runId } });
    if (!run) {
      throw new AppError(ErrorCode.ORCH_RUN_NOT_FOUND, { runId });
    }
    return this.dataSource.transaction(async (manager) =>
      writeGraphEndIfComplete(manager, {
        traceId: run.traceId,
        runId,
      }),
    );
  }

  // ── 行 → DTO 投影 ───────────────────────────────────────────────────────

  private toNodeDto(node: OrchestrationNode): OrchestrationNodeDto {
    return { ...node } as OrchestrationNodeDto;
  }

  private toEdgeDto(edge: OrchestrationEdge): OrchestrationEdgeDto {
    return { ...edge } as OrchestrationEdgeDto;
  }

  private toNodeRunDto(row: OrchestrationNodeRun): OrchestrationNodeRunDto {
    return { ...row } as OrchestrationNodeRunDto;
  }
}
