/* ALLOW: R74/R75 两轮累积（W35 建 22 例 → W36 先判再 claim + 半状态收敛 → W37 放宽到非根）后非注释行 944 > 900；夹具与 SQL 契约断言同源，拆文件会复制替身，属独立测试重构。 */
import {
  CONVERGE_STALLED_PROMOTION_SQL,
  ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS,
  PROMOTER_CONVERGED_REASON,
  PROMOTER_RESULT_KEY,
  PROMOTION_SKIP_REASONS,
  SELECT_PROMOTION_CANDIDATES_SQL,
  affectedRowsOf,
  derivePromotionVerdict,
} from "../orchestration-promoter-guard.util";
import {
  ORCH_PROMOTER_CRON_NAME,
  ORCH_PROMOTER_ENABLED_CONFIG_KEY,
  ORCH_PROMOTER_ENABLED_DEFAULT,
  ORCH_PROMOTER_LIMIT_DEFAULT,
  ORCH_PROMOTER_LIMIT_MAX,
  OrchestrationRunPromoterService,
  parsePromoterFlag,
  resolveOrchestrationPromoterLimit,
} from "../orchestration-run-promoter.service";

/**
 * P0 · OrchestrationRunPromoterService（单测/内存替身，最高一级=单测）。
 *
 * 覆盖面按任务书五条 + 两条 pass 的关键边：
 *   ① 派不出去的节点**不被 claim**（零状态改写、零租约，跳过可数且与 dispatch 同词）；
 *   ② 半状态被收敛成 blocked + sla_at + result.promoter.reason；
 *   ③ 条件写幂等（重复扫零改动、零日志）；
 *   ④ 批上限（默认 50 / 硬上限 200 / override 夹紧，两条 pass 共用）；
 *   ⑤ 非 leader 零查询（连开关都不读）。
 *
 * 替身不是「录放」：simulateCandidates / simulateConvergence 用内存世界复刻两条 SQL 的
 * 谓词、排序与夹紧语义（入度 0、created_at/node_key 平手、活跃租约、LIMIT），claim 替身
 * 复刻「只认 created 且同时落租约」。于是「不被 claim」「被收敛」「幂等」都是**行为**断言。
 */

interface WorldLease {
  holderRunId: string;
  expiresAtMs: number;
}

interface WorldNodeRun {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  assignedEmployeeId: string | null;
  inputSnapshot: Record<string, unknown>;
  result: Record<string, unknown> | null;
  slaAtMs: number | null;
}

interface World {
  nowMs: number;
  runs: {
    id: string;
    graphId: string;
    state: string;
    createdAt: string;
    rootWorkItemId: string | null;
  }[];
  graphs: { id: string; status: string }[];
  nodes: {
    id: string;
    graphId: string;
    nodeKey: string;
    createdAt: string;
    config: Record<string, unknown>;
    slaMs: number | null;
  }[];
  nodeRuns: WorldNodeRun[];
  edges: { graphId: string; toNodeId: string }[];
  leases: WorldLease[];
}

const WORLD_NOW_MS = Date.parse("2026-01-01T00:00:00Z");
const WORK_ITEM = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE = "22222222-2222-4222-8222-222222222222";
const EMPLOYEE_FROM_CONFIG = "33333333-3333-4333-8333-333333333333";
const CLAIM_LEASE_MS = 300 * 1000;

function emptyWorld(): World {
  return {
    nowMs: WORLD_NOW_MS,
    runs: [],
    graphs: [],
    nodes: [],
    nodeRuns: [],
    edges: [],
    leases: [],
  };
}

function nodeOf(world: World, nodeRun: WorldNodeRun) {
  return world.nodes.find((node) => node.id === nodeRun.nodeId);
}

function runOf(world: World, nodeRun: WorldNodeRun) {
  return world.runs.find((run) => run.id === nodeRun.runId);
}

/** 是否有活跃租约（复刻 expires_at > now()，holder 恒为 node_run.id）。 */
function hasLiveLease(world: World, nodeRunId: string): boolean {
  return world.leases.some(
    (lease) =>
      lease.holderRunId === nodeRunId && lease.expiresAtMs > world.nowMs,
  );
}

/** 复刻 SELECT_PROMOTION_CANDIDATES_SQL：run created + 图 active + 根 + node_run created。 */
function simulateCandidates(
  world: World,
  limit: number,
): Record<string, unknown>[] {
  const seeds: {
    runCreatedAt: string;
    runId: string;
    row: Record<string, unknown>;
  }[] = [];

  for (const run of world.runs) {
    if (run.state !== "created") continue;
    if (world.graphs.find((g) => g.id === run.graphId)?.status !== "active") {
      continue;
    }
    const candidates = world.nodeRuns
      .filter((nr) => nr.runId === run.id && nr.state === "created")
      .map((nr) => ({ nr, node: nodeOf(world, nr) }))
      .filter((c) => c.node !== undefined)
      .filter(
        (c) =>
          !world.edges.some(
            (e) => e.graphId === run.graphId && e.toNodeId === c.node!.id,
          ),
      )
      .sort((a, b) => {
        if (a.node!.createdAt !== b.node!.createdAt) {
          return a.node!.createdAt < b.node!.createdAt ? -1 : 1;
        }
        if (a.node!.nodeKey !== b.node!.nodeKey) {
          return a.node!.nodeKey < b.node!.nodeKey ? -1 : 1;
        }
        return a.nr.id < b.nr.id ? -1 : 1;
      });
    if (candidates.length === 0) continue;
    const picked = candidates[0];
    seeds.push({
      runCreatedAt: run.createdAt,
      runId: run.id,
      row: {
        runId: run.id,
        rootWorkItemId: run.rootWorkItemId,
        nodeRunId: picked.nr.id,
        assignedEmployeeId: picked.nr.assignedEmployeeId,
        inputSnapshot: picked.nr.inputSnapshot,
        nodeConfig: picked.node!.config,
        hasIncomingEdge: false,
      },
    });
  }

  return seeds
    .sort((a, b) => {
      if (a.runCreatedAt !== b.runCreatedAt) {
        return a.runCreatedAt < b.runCreatedAt ? -1 : 1;
      }
      return a.runId < b.runId ? -1 : 1;
    })
    .slice(0, Math.max(0, limit))
    .map((seed) => seed.row);
}

/**
 * 复刻 CONVERGE_STALLED_PROMOTION_SQL（queued + 无活租约 + run 仍 created/running）。
 *
 * **不判根**：与 SQL 同一口径（根由候选 SQL 判，收敛面对任何 queued 节点）。
 */
function simulateConvergence(
  world: World,
  limit: number,
  defaultSlaMs: number,
): { nodeRunId: string }[] {
  const stalled = world.nodeRuns
    .filter((nr) => nr.state === "queued")
    .filter((nr) => {
      const run = runOf(world, nr);
      return run !== undefined && ["created", "running"].includes(run.state);
    })
    .filter((nr) => !hasLiveLease(world, nr.id))
    .sort((a, b) => {
      const runA = runOf(world, a)!.createdAt;
      const runB = runOf(world, b)!.createdAt;
      if (runA !== runB) return runA < runB ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    })
    .slice(0, Math.max(0, limit));

  const written: { nodeRunId: string }[] = [];
  for (const nr of stalled) {
    // 唯一写入谓词：AND t."state" = 'queued'。
    if (nr.state !== "queued") continue;
    const node = nodeOf(world, nr);
    const slaMs = Number(node?.slaMs);
    const effective =
      Number.isFinite(slaMs) && slaMs > 0 ? slaMs : defaultSlaMs;
    nr.state = "blocked";
    nr.slaAtMs = world.nowMs + effective;
    const expiries = world.leases
      .filter((item) => item.holderRunId === nr.id)
      .map((item) => item.expiresAtMs);
    nr.result = {
      ...(nr.result ?? {}),
      [PROMOTER_RESULT_KEY]: {
        reason: PROMOTER_CONVERGED_REASON,
        convergedAtMs: world.nowMs,
        leaseExpiresAtMs: expiries.length > 0 ? Math.max(...expiries) : null,
      },
    };
    written.push({ nodeRunId: nr.id });
  }
  return written;
}

interface HarnessOptions {
  world?: World;
  leader?: boolean;
  configValue?: string | null;
  configThrows?: boolean;
  configAbsent?: boolean;
  runtimeAbsent?: boolean;
  candidateThrows?: boolean;
  claimError?: string;
}

function makeHarness(over: HarnessOptions = {}) {
  const world = over.world ?? emptyWorld();
  const queryCalls: { sql: string; params: unknown[] }[] = [];

  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    if (sql === SELECT_PROMOTION_CANDIDATES_SQL) {
      if (over.candidateThrows) throw new Error("pg down");
      queryCalls.push({ sql, params: params ?? [] });
      return simulateCandidates(world, Number(params?.[0] ?? 0));
    }
    if (sql === CONVERGE_STALLED_PROMOTION_SQL) {
      queryCalls.push({ sql, params: params ?? [] });
      const written = simulateConvergence(
        world,
        Number(params?.[0] ?? 0),
        Number(params?.[1] ?? ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS),
      );
      // 复刻 TypeORM 对 UPDATE ... RETURNING 的真实形状：[rows, affected]。
      return [written, written.length];
    }
    throw new Error("unexpected SQL: " + sql);
  });

  // claim 替身：只认 created，且**同时**落租约（本片修正的核心语义）。
  const claim = jest.fn(async (nodeRunId: string) => {
    if (over.claimError) {
      throw Object.assign(new Error("claim refused"), {
        errorCode: over.claimError,
      });
    }
    const nr = world.nodeRuns.find((item) => item.id === nodeRunId);
    if (!nr || nr.state !== "created") {
      throw Object.assign(new Error("not runnable"), {
        errorCode: "ORCH_NODE_NOT_RUNNABLE",
      });
    }
    nr.state = "queued";
    world.leases.push({
      holderRunId: nodeRunId,
      expiresAtMs: world.nowMs + CLAIM_LEASE_MS,
    });
    return { nodeRunId, state: "queued" };
  });

  const findOne = jest.fn(async (_key: string) => {
    if (over.configThrows) throw new Error("CONFIG_ITEM_NOT_FOUND");
    if (over.configValue === undefined || over.configValue === null) {
      throw new Error("CONFIG_ITEM_NOT_FOUND");
    }
    return { key: ORCH_PROMOTER_ENABLED_CONFIG_KEY, value: over.configValue };
  });

  const systemConfig = over.configAbsent ? null : ({ findOne } as never);
  const leaderGate =
    over.leader === undefined ? null : ({ isLeader: over.leader } as never);
  const runtime = over.runtimeAbsent ? null : ({ claim } as unknown as never);
  const logger = { warn: jest.fn(), log: jest.fn() };

  const svc = new OrchestrationRunPromoterService(
    { query } as never,
    leaderGate,
    systemConfig,
    runtime,
  );
  (svc as unknown as { logger: typeof logger }).logger = logger;
  return { svc, query, queryCalls, claim, findOne, logger, world };
}

/** 一个 run + 一个「派得出去」的根节点 + 一张 active 图。 */
function dispatchableWorld(
  over: {
    runState?: string;
    graphStatus?: string;
    rootState?: string;
    employee?: string | null;
    configEmployee?: string | null;
    workItemId?: string | null;
    rootWorkItemId?: string | null;
  } = {},
): World {
  const world = emptyWorld();
  world.graphs.push({ id: "g1", status: over.graphStatus ?? "active" });
  world.nodes.push({
    id: "n1",
    graphId: "g1",
    nodeKey: "root",
    createdAt: "2026-01-01T00:00:00Z",
    config: over.configEmployee ? { employeeId: over.configEmployee } : {},
    slaMs: null,
  });
  world.runs.push({
    id: "r1",
    graphId: "g1",
    state: over.runState ?? "created",
    createdAt: "2026-01-01T00:00:00Z",
    rootWorkItemId:
      over.rootWorkItemId === undefined ? WORK_ITEM : over.rootWorkItemId,
  });
  world.nodeRuns.push({
    id: "nr1",
    runId: "r1",
    nodeId: "n1",
    state: over.rootState ?? "created",
    assignedEmployeeId: over.employee === undefined ? EMPLOYEE : over.employee,
    inputSnapshot:
      over.workItemId === null
        ? {}
        : { workItemId: over.workItemId ?? WORK_ITEM },
    result: null,
    slaAtMs: null,
  });
  return world;
}

/** 半状态世界：根节点 queued，租约过期（或从来没有租约）。 */
function stalledWorld(
  over: { leaseExpiresAtMs?: number | null; slaMs?: number } = {},
): World {
  const world = dispatchableWorld({ rootState: "queued" });
  if (over.slaMs !== undefined) world.nodes[0].slaMs = over.slaMs;
  const expiry = over.leaseExpiresAtMs;
  if (expiry !== null && expiry !== undefined) {
    world.leases.push({ holderRunId: "nr1", expiresAtMs: expiry });
  }
  return world;
}

describe("P0 · OrchestrationRunPromoterService（单测/内存替身）", () => {
  describe("kill-switch（默认必须让今天的行为一字不变）", () => {
    it("开关关闭 ⇒ 零查询零 claim（不是「查完再判断」）", async () => {
      const { svc, query, claim } = makeHarness({
        world: dispatchableWorld(),
        configValue: "false",
      });
      const result = await svc.promoteOnce();
      expect(result).toMatchObject({
        enabled: false,
        promoted: 0,
        promotedNodeRunIds: [],
        converged: 0,
      });
      expect(query).not.toHaveBeenCalled();
      expect(claim).not.toHaveBeenCalled();
    });

    it("缺 key（findOne 抛 CONFIG_ITEM_NOT_FOUND）⇒ 默认关闭，零查询", async () => {
      const { svc, query, logger } = makeHarness({
        world: dispatchableWorld(),
        configThrows: true,
      });
      expect(ORCH_PROMOTER_ENABLED_DEFAULT).toBe(false);
      const result = await svc.promoteOnce();
      expect(result.enabled).toBe(false);
      expect(query).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("SystemConfigService 缺席（@Optional 退化）⇒ 默认关闭，零查询", async () => {
      const { svc, query } = makeHarness({
        world: dispatchableWorld(),
        configAbsent: true,
      });
      const result = await svc.promoteOnce();
      expect(result.enabled).toBe(false);
      expect(query).not.toHaveBeenCalled();
    });

    it("NodeRuntimeService 缺席 ⇒ 一条 SQL 都不发（不回落裸 UPDATE）", async () => {
      const { svc, query, logger, world } = makeHarness({
        world: dispatchableWorld(),
        configValue: "true",
        runtimeAbsent: true,
      });
      const result = await svc.promoteOnce();
      expect(result.promoted).toBe(0);
      expect(query).not.toHaveBeenCalled();
      expect(world.nodeRuns[0].state).toBe("created");
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("NodeRuntimeService"),
      );
    });

    it("开关打开 ⇒ 经 claim 推成 queued 并落下活跃租约（run.state 不变）", async () => {
      const { svc, world, claim } = makeHarness({
        world: dispatchableWorld(),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result).toMatchObject({
        enabled: true,
        promoted: 1,
        raced: 0,
        failed: 0,
      });
      expect(result.promotedNodeRunIds).toEqual(["nr1"]);
      expect(world.nodeRuns[0].state).toBe("queued");
      // 「queued 无租约」才是死状态：claim 必须同时把租约落下。
      expect(hasLiveLease(world, "nr1")).toBe(true);
      expect(claim).toHaveBeenCalledWith("nr1");
      // run 停在 created 是**设计**：dispatch 接受 run.state IN ('created','running')。
      expect(world.runs[0].state).toBe("created");
      // 同一拍刚 claim 出来的节点不会被本拍的收敛 pass 收掉。
      expect(result.converged).toBe(0);
    });
  });

  describe("派不出去的节点不被 claim", () => {
    it("缺 employee（node_run 与 config 都没有）⇒ 零 claim、零改写、可数跳过", async () => {
      const { svc, claim, logger, world } = makeHarness({
        world: dispatchableWorld({ employee: null }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(claim).not.toHaveBeenCalled();
      expect(result.promoted).toBe(0);
      expect(result.skipped).toBe(1);
      expect(result.skippedSummary).toBe("skipped=1 employee_missing=1");
      expect(world.nodeRuns[0].state).toBe("created");
      expect(world.leases).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("employee_missing=1"),
      );
    });

    it("缺 workItem ⇒ 零 claim，reason 与 dispatch 逐字同词", async () => {
      const { svc, claim, world } = makeHarness({
        world: dispatchableWorld({ workItemId: null, rootWorkItemId: null }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(claim).not.toHaveBeenCalled();
      expect(result.skippedSummary).toBe("skipped=1 work_item_missing=1");
      expect(world.nodeRuns[0].state).toBe("created");
    });

    it("根节点缺快照 workItemId ⇒ 回退 run.root_work_item_id，仍然 claim", async () => {
      const { svc, claim, world } = makeHarness({
        world: dispatchableWorld({ workItemId: null }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(claim).toHaveBeenCalledWith("nr1");
      expect(result.promoted).toBe(1);
      expect(world.nodeRuns[0].state).toBe("queued");
    });

    it("employee 只在 node.config 上 ⇒ 仍然 claim（与 dispatch 同顺位）", async () => {
      const { svc, claim } = makeHarness({
        world: dispatchableWorld({
          employee: null,
          configEmployee: EMPLOYEE_FROM_CONFIG,
        }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(claim).toHaveBeenCalledWith("nr1");
      expect(result.promoted).toBe(1);
    });

    it("claim 落败（并发者先推 ORCH_NODE_NOT_RUNNABLE）⇒ raced 计数、零写入、不打 warn", async () => {
      const { svc, logger, world } = makeHarness({
        world: dispatchableWorld(),
        configValue: "true",
        claimError: "ORCH_NODE_NOT_RUNNABLE",
      });
      const result = await svc.promoteOnce();
      expect(result.raced).toBe(1);
      expect(result.promoted).toBe(0);
      expect(world.nodeRuns[0].state).toBe("created");
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.log).not.toHaveBeenCalled();
    });

    it("claim 抛非竞态错误 ⇒ failed 计数 + 一条 warn（不重试）", async () => {
      const { svc, logger } = makeHarness({
        world: dispatchableWorld(),
        configValue: "true",
        claimError: "RESOURCE_LEASE_CONFLICT",
      });
      const result = await svc.promoteOnce();
      expect(result.failed).toBe(1);
      expect(result.promoted).toBe(0);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("claim failed for nr1"),
      );
    });
  });

  describe("半状态收敛（queued + 无活租约 ⇒ blocked + sla_at）", () => {
    it("租约已过期 ⇒ 条件写 blocked，并在同一语句落 sla_at", async () => {
      const { svc, world } = makeHarness({
        world: stalledWorld({ leaseExpiresAtMs: WORLD_NOW_MS - 1 }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result.converged).toBe(1);
      expect(result.convergedNodeRunIds).toEqual(["nr1"]);
      const nr = world.nodeRuns[0];
      expect(nr.state).toBe("blocked");
      // chk_orch_node_run_sla：blocked 必须带期限。
      expect(nr.slaAtMs).toBe(world.nowMs + ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS);
    });

    it("reason 写进既有 result 的 promoter 命名空间（带租约到期时刻）", async () => {
      const expiredAt = WORLD_NOW_MS - 5000;
      const { svc, world } = makeHarness({
        world: stalledWorld({ leaseExpiresAtMs: expiredAt }),
        configValue: "true",
      });
      await svc.promoteOnce();
      expect(world.nodeRuns[0].result).toEqual({
        [PROMOTER_RESULT_KEY]: {
          reason: PROMOTER_CONVERGED_REASON,
          convergedAtMs: world.nowMs,
          leaseExpiresAtMs: expiredAt,
        },
      });
    });

    it("租约从不存在（Wave 35 裸 UPDATE 的产物）⇒ 同样收敛，leaseExpiresAtMs=null", async () => {
      const { svc, world } = makeHarness({
        world: stalledWorld({ leaseExpiresAtMs: null }),
        configValue: "true",
      });
      await svc.promoteOnce();
      expect(world.nodeRuns[0].state).toBe("blocked");
      const patch = (world.nodeRuns[0].result ?? {})[
        PROMOTER_RESULT_KEY
      ] as Record<string, unknown>;
      expect(patch.leaseExpiresAtMs).toBeNull();
    });

    it("节点自己声明 sla_ms ⇒ 用它做期限，不用兜底值", async () => {
      const { svc, world } = makeHarness({
        world: stalledWorld({ leaseExpiresAtMs: null, slaMs: 5000 }),
        configValue: "true",
      });
      await svc.promoteOnce();
      expect(world.nodeRuns[0].slaAtMs).toBe(world.nowMs + 5000);
    });

    it("活租约仍在 ⇒ 不收（不夺走 dispatch 还能派的机会）", async () => {
      const { svc, world } = makeHarness({
        world: stalledWorld({ leaseExpiresAtMs: WORLD_NOW_MS + 60000 }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result.converged).toBe(0);
      expect(world.nodeRuns[0].state).toBe("queued");
      expect(world.nodeRuns[0].slaAtMs).toBeNull();
    });

    it("run 已 paused/终态 ⇒ 不收（那是干预面的世界）", async () => {
      const world = stalledWorld({ leaseExpiresAtMs: null });
      world.runs[0].state = "paused";
      const { svc } = makeHarness({ world, configValue: "true" });
      const result = await svc.promoteOnce();
      expect(result.converged).toBe(0);
      expect(world.nodeRuns[0].state).toBe("queued");
    });

    /**
     * 上一轮缺口：只收敛根 ⇒ 非根永久停在 queued。
     *
     * 非根恰恰是 `work_item_missing` 结构性成立的一类（有入边就不回退 root_work_item_id），
     * 而 `POST /claim` 不判根、run 级 resume 也不判根 ⇒ 必须由这里收。
     */
    it("非根节点（有入边）+ 无活租约 ⇒ 同样收敛（上一轮缺口）", async () => {
      const world = stalledWorld({ leaseExpiresAtMs: null });
      world.nodes.push({
        id: "n2",
        graphId: "g1",
        nodeKey: "child",
        createdAt: "2026-01-02T00:00:00Z",
        config: {},
        slaMs: null,
      });
      world.edges.push({ graphId: "g1", toNodeId: "n2" });
      world.nodeRuns.push({
        id: "nr2",
        runId: "r1",
        nodeId: "n2",
        state: "queued",
        // 缺 workItemId：非根不回退 root_work_item_id ⇒ dispatch 永远 work_item_missing。
        assignedEmployeeId: EMPLOYEE,
        inputSnapshot: {},
        result: null,
        slaAtMs: null,
      });
      const { svc } = makeHarness({ world, configValue: "true" });
      const result = await svc.promoteOnce();
      expect(result.convergedNodeRunIds).toEqual(["nr1", "nr2"]);
      const child = world.nodeRuns.find((nr) => nr.id === "nr2");
      expect(child?.state).toBe("blocked");
      expect(child?.slaAtMs).toBe(
        world.nowMs + ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS,
      );
      const patch = (child?.result ?? {})[PROMOTER_RESULT_KEY] as Record<
        string,
        unknown
      >;
      expect(patch.reason).toBe(PROMOTER_CONVERGED_REASON);
    });

    /**
     * 时间窗：合法「等 dispatch」的非根节点恒持活租约（claim/recover/resume 都是
     * 租约先行或同事务，TTL 300s = dispatch 5 拍）⇒ 绝不能被收走。
     */
    it("非根节点 + 活租约仍在 ⇒ 不收（不夺走 dispatch 还能派的机会）", async () => {
      // 同一拍里：根（无租约）收，非根（活租约）不收 —— 判据是租约事实，不是根否。
      const world = stalledWorld({ leaseExpiresAtMs: null });
      world.nodes.push({
        id: "n2",
        graphId: "g1",
        nodeKey: "child",
        createdAt: "2026-01-02T00:00:00Z",
        config: {},
        slaMs: null,
      });
      world.edges.push({ graphId: "g1", toNodeId: "n2" });
      world.nodeRuns.push({
        id: "nr2",
        runId: "r1",
        nodeId: "n2",
        state: "queued",
        assignedEmployeeId: EMPLOYEE,
        inputSnapshot: { workItemId: WORK_ITEM },
        result: null,
        slaAtMs: null,
      });
      world.leases.push({
        holderRunId: "nr2",
        expiresAtMs: WORLD_NOW_MS + CLAIM_LEASE_MS,
      });
      const { svc } = makeHarness({ world, configValue: "true" });
      const result = await svc.promoteOnce();
      expect(result.convergedNodeRunIds).toEqual(["nr1"]);
      expect(world.nodeRuns.find((nr) => nr.id === "nr2")?.state).toBe(
        "queued",
      );
    });

    it("条件写幂等：同一世界重复扫 ⇒ 第二拍零改动、零日志", async () => {
      const { svc, world, logger } = makeHarness({
        world: stalledWorld({ leaseExpiresAtMs: null }),
        configValue: "true",
      });
      const first = await svc.promoteOnce();
      expect(first.converged).toBe(1);
      const snapshot = JSON.parse(JSON.stringify(world.nodeRuns[0]));
      logger.log.mockClear();
      logger.warn.mockClear();

      const second = await svc.promoteOnce();
      expect(second.converged).toBe(0);
      expect(second.convergedNodeRunIds).toEqual([]);
      // 状态离开谓词 ⇒ 第二拍一行都不动。
      expect(world.nodeRuns[0]).toEqual(snapshot);
      expect(logger.log).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    /**
     * 与 intervention resume 并发：resume 也写 queued，但它**先换发租约**
     * （`rotateLease` / `acquireDispositionLease`，intervention.service:399,873,1318）。
     * 所以 resume 赢下来的那一行必然带活租约 ⇒ 本 pass 下一拍不会碰它。
     */
    it("与 resume 并发：resume 赢（queued + 新租约）⇒ 本拍 0 行、静默、不改状态", async () => {
      const { svc, world, logger } = makeHarness({
        world: stalledWorld({ leaseExpiresAtMs: WORLD_NOW_MS - 1000 }),
        configValue: "true",
      });
      expect((await svc.promoteOnce()).convergedNodeRunIds).toEqual(["nr1"]);

      // 人点了 resume：先换发租约，再把节点写回 queued。
      const nr = world.nodeRuns[0];
      world.leases.push({
        holderRunId: nr.id,
        expiresAtMs: WORLD_NOW_MS + CLAIM_LEASE_MS,
      });
      nr.state = "queued";
      nr.slaAtMs = null;
      logger.log.mockClear();
      logger.warn.mockClear();

      const second = await svc.promoteOnce();
      expect(second.convergedNodeRunIds).toEqual([]);
      expect(nr.state).toBe("queued");
      expect(nr.slaAtMs).toBeNull();
      expect(logger.log).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe("有界批处理", () => {
    function manyRuns(count: number): World {
      const world = emptyWorld();
      world.graphs.push({ id: "g1", status: "active" });
      world.nodes.push({
        id: "n1",
        graphId: "g1",
        nodeKey: "root",
        createdAt: "2026-01-01T00:00:00Z",
        config: {},
        slaMs: null,
      });
      for (let i = 0; i < count; i += 1) {
        const runId = "r" + String(i).padStart(3, "0");
        world.runs.push({
          id: runId,
          graphId: "g1",
          state: "created",
          createdAt: "2026-01-01T00:00:" + String(i).padStart(2, "0") + "Z",
          rootWorkItemId: WORK_ITEM,
        });
        world.nodeRuns.push({
          id: "nr" + String(i).padStart(3, "0"),
          runId,
          nodeId: "n1",
          state: "created",
          assignedEmployeeId: EMPLOYEE,
          inputSnapshot: { workItemId: WORK_ITEM },
          result: null,
          slaAtMs: null,
        });
      }
      return world;
    }

    it("默认上限 50：100 个候选一拍只推 50，两条 SQL 都带同一个 LIMIT", async () => {
      const { svc, queryCalls, world } = makeHarness({
        world: manyRuns(100),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result.limit).toBe(ORCH_PROMOTER_LIMIT_DEFAULT);
      expect(result.promoted).toBe(ORCH_PROMOTER_LIMIT_DEFAULT);
      // 两条 pass 各一条语句，参数里都是同一个夹紧后的 limit。
      expect(queryCalls).toHaveLength(2);
      for (const call of queryCalls) {
        expect(call.params[0]).toBe(ORCH_PROMOTER_LIMIT_DEFAULT);
      }
      expect(world.nodeRuns.filter((nr) => nr.state === "queued")).toHaveLength(
        50,
      );
    });

    it("override 超过硬上限 ⇒ 夹到 200 而不是照抄", () => {
      expect(resolveOrchestrationPromoterLimit(10000)).toBe(
        ORCH_PROMOTER_LIMIT_MAX,
      );
      expect(resolveOrchestrationPromoterLimit(7)).toBe(7);
      expect(resolveOrchestrationPromoterLimit(0)).toBe(
        ORCH_PROMOTER_LIMIT_DEFAULT,
      );
      expect(resolveOrchestrationPromoterLimit(1.5)).toBe(
        ORCH_PROMOTER_LIMIT_DEFAULT,
      );
      expect(resolveOrchestrationPromoterLimit(Number.NaN)).toBe(
        ORCH_PROMOTER_LIMIT_DEFAULT,
      );
    });

    it("override 生效：limit=3 ⇒ 一拍只推 3", async () => {
      const { svc, world } = makeHarness({
        world: manyRuns(10),
        configValue: "true",
      });
      const result = await svc.promoteOnce({ limit: 3 });
      expect(result.promoted).toBe(3);
      expect(world.nodeRuns.filter((nr) => nr.state === "queued")).toHaveLength(
        3,
      );
    });

    it("收敛 pass 同样受批上限约束：10 条半状态 limit=3 ⇒ 只收 3 条", async () => {
      const world = manyRuns(10);
      for (const nr of world.nodeRuns) nr.state = "queued";
      const { svc } = makeHarness({ world, configValue: "true" });
      const result = await svc.promoteOnce({ limit: 3 });
      expect(result.converged).toBe(3);
      expect(
        world.nodeRuns.filter((nr) => nr.state === "blocked"),
      ).toHaveLength(3);
      expect(world.nodeRuns.filter((nr) => nr.state === "queued")).toHaveLength(
        7,
      );
    });

    it("非根半状态也占批上限：给节点加入边后 10 条全非根，limit=3 ⇒ 只收 3 条", async () => {
      const world = manyRuns(10);
      for (const nr of world.nodeRuns) nr.state = "queued";
      // 同一张图里给 n1 加一条入边 ⇒ 10 个 run 的节点都变成「有入边」。
      world.edges.push({ graphId: "g1", toNodeId: "n1" });
      const { svc } = makeHarness({ world, configValue: "true" });
      const result = await svc.promoteOnce({ limit: 3 });
      expect(result.converged).toBe(3);
      expect(
        world.nodeRuns.filter((nr) => nr.state === "blocked"),
      ).toHaveLength(3);
      expect(world.nodeRuns.filter((nr) => nr.state === "queued")).toHaveLength(
        7,
      );
    });
  });

  describe("多副本门禁", () => {
    it("非 leader 的 @Cron 拍 ⇒ 零查询零 claim（连开关都不读）", async () => {
      const { svc, query, claim, findOne } = makeHarness({
        world: dispatchableWorld(),
        leader: false,
        configValue: "true",
      });
      await svc.handleRunPromotionTick();
      expect(query).not.toHaveBeenCalled();
      expect(claim).not.toHaveBeenCalled();
      expect(findOne).not.toHaveBeenCalled();
    });

    it("leader 拍 ⇒ 正常推进", async () => {
      const { svc, world } = makeHarness({
        world: dispatchableWorld(),
        leader: true,
        configValue: "true",
      });
      await svc.handleRunPromotionTick();
      expect(world.nodeRuns[0].state).toBe("queued");
    });

    it("异常经 guardedCron 兜住：cron 体不 reject（不触发进程级 fatal）", async () => {
      const { svc, logger } = makeHarness({
        world: dispatchableWorld(),
        leader: true,
        configValue: "true",
        candidateThrows: true,
      });
      await expect(svc.handleRunPromotionTick()).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(ORCH_PROMOTER_CRON_NAME),
      );
    });
  });

  describe("SQL 契约（谓词逐字、单语句、条件写）", () => {
    it("候选 SQL 只读：没有 UPDATE / INSERT，写入只发生在 claim", () => {
      expect(SELECT_PROMOTION_CANDIDATES_SQL).not.toMatch(/\bUPDATE\b/i);
      expect(SELECT_PROMOTION_CANDIDATES_SQL).not.toMatch(/\bINSERT\b/i);
      expect(SELECT_PROMOTION_CANDIDATES_SQL).toContain(
        "n.\"state\" = 'created'",
      );
      expect(SELECT_PROMOTION_CANDIDATES_SQL).toContain(
        "r.\"state\" = 'created'",
      );
      expect(SELECT_PROMOTION_CANDIDATES_SQL).toContain(
        "g.\"status\" = 'active'",
      );
      // 根 = 入度 0（与 startRun 同口径），平手按 node.created_at / node_key。
      expect(SELECT_PROMOTION_CANDIDATES_SQL).toContain("NOT EXISTS");
      expect(SELECT_PROMOTION_CANDIDATES_SQL).toContain(
        'e."to_node_id" = nd."id"',
      );
      expect(SELECT_PROMOTION_CANDIDATES_SQL).toContain('DISTINCT ON (r."id")');
      expect(SELECT_PROMOTION_CANDIDATES_SQL).toContain(
        'r."root_work_item_id"',
      );
      expect(SELECT_PROMOTION_CANDIDATES_SQL).toContain('nd."config"');
      expect(SELECT_PROMOTION_CANDIDATES_SQL).toContain("LIMIT $1::int");
    });

    it("收敛 SQL：单语句 UPDATE，唯一写入谓词是 queued", () => {
      expect(CONVERGE_STALLED_PROMOTION_SQL).not.toMatch(/\bBEGIN\b/i);
      expect(CONVERGE_STALLED_PROMOTION_SQL).not.toMatch(/\bCOMMIT\b/i);
      const updates =
        CONVERGE_STALLED_PROMOTION_SQL.match(/\bUPDATE\b/gi) ?? [];
      expect(updates).toHaveLength(1);
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain(
        'UPDATE "orchestration_node_run"',
      );
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain(
        "SET \"state\" = 'blocked'",
      );
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain('"sla_at" =');
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain(
        "AND t.\"state\" = 'queued'",
      );
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain(
        "n.\"state\" = 'queued'",
      );
      // 判据：没有活租约（holder=本节点且未过期）+ run 仍 created/running。
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain(
        'FROM "resource_lease" l',
      );
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain(
        'l."expires_at" > now()',
      );
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain(
        "r.\"state\" IN ('created','running')",
      );
      // 不再按入边收窄：非根恰恰是 work_item_missing 结构性成立的一类。
      expect(CONVERGE_STALLED_PROMOTION_SQL).not.toContain(
        "orchestration_edge",
      );
      expect(CONVERGE_STALLED_PROMOTION_SQL).not.toContain("NOT EXISTS");
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain("LIMIT $1::int");
      // reason 落既有 result 的 promoter 命名空间（不新增列）。
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain("'promoter'");
      expect(CONVERGE_STALLED_PROMOTION_SQL).toContain(
        PROMOTER_CONVERGED_REASON,
      );
      // 绝不改 run：chk_orch_run_state 没有 'queued'，run 也不该被这里碰。
      expect(CONVERGE_STALLED_PROMOTION_SQL).not.toMatch(
        /UPDATE "orchestration_run"/,
      );
    });
  });

  describe("derivePromotionVerdict（与 dispatch 同一口径）", () => {
    function row(
      over: Partial<Parameters<typeof derivePromotionVerdict>[0]> = {},
    ): Parameters<typeof derivePromotionVerdict>[0] {
      return {
        nodeRunId: "nr1",
        runId: "r1",
        assignedEmployeeId: EMPLOYEE,
        inputSnapshot: { workItemId: WORK_ITEM },
        rootWorkItemId: WORK_ITEM,
        hasIncomingEdge: false,
        nodeConfig: {},
        ...over,
      };
    }

    it("两家 id 都在 ⇒ 判得出去，返回 dispatch 会用的同一对 id", () => {
      expect(derivePromotionVerdict(row())).toEqual({
        ticket: { workItemId: WORK_ITEM, employeeId: EMPLOYEE },
        reason: null,
      });
    });

    it("根节点回退 rootWorkItemId；有入边则不回退 ⇒ work_item_missing", () => {
      expect(
        derivePromotionVerdict(
          row({ inputSnapshot: {}, hasIncomingEdge: false }),
        ),
      ).toEqual({
        ticket: { workItemId: WORK_ITEM, employeeId: EMPLOYEE },
        reason: null,
      });
      expect(
        derivePromotionVerdict(
          row({ inputSnapshot: {}, hasIncomingEdge: true }),
        ),
      ).toEqual({
        ticket: null,
        reason: PROMOTION_SKIP_REASONS.workItemMissing,
      });
    });

    it("employee 顺位：node_run 优先，其次 node.config；都缺 ⇒ employee_missing", () => {
      expect(
        derivePromotionVerdict(
          row({ nodeConfig: { employeeId: EMPLOYEE_FROM_CONFIG } }),
        ).ticket,
      ).toEqual({ workItemId: WORK_ITEM, employeeId: EMPLOYEE });
      expect(
        derivePromotionVerdict(
          row({
            assignedEmployeeId: null,
            nodeConfig: { employeeId: EMPLOYEE_FROM_CONFIG },
          }),
        ).ticket,
      ).toEqual({ workItemId: WORK_ITEM, employeeId: EMPLOYEE_FROM_CONFIG });
      expect(
        derivePromotionVerdict(
          row({ assignedEmployeeId: null, nodeConfig: {} }),
        ),
      ).toEqual({
        ticket: null,
        reason: PROMOTION_SKIP_REASONS.employeeMissing,
      });
    });

    it("workItem 先于 employee 判（两个都缺时与 dispatch 记同一个 reason）", () => {
      expect(
        derivePromotionVerdict(
          row({
            inputSnapshot: {},
            hasIncomingEdge: true,
            assignedEmployeeId: null,
            nodeConfig: {},
          }),
        ).reason,
      ).toBe(PROMOTION_SKIP_REASONS.workItemMissing);
    });
  });

  describe("affectedRowsOf（UPDATE ... RETURNING 的真实形状）", () => {
    it("SELECT 的 rows 数组原样透传", () => {
      const rows = [{ nodeRunId: "a" }, { nodeRunId: "b" }];
      expect(affectedRowsOf(rows)).toEqual(rows);
    });

    it("UPDATE ... RETURNING 的 [rows, affected] 元组取首元素（真实 TypeORM 形状）", () => {
      expect(affectedRowsOf([[{ nodeRunId: "a" }], 1])).toEqual([
        { nodeRunId: "a" },
      ]);
      // affected=0 ⇒ 空数组（「条件写没命中」必须真的读成 0 行）。
      expect(affectedRowsOf([[], 0])).toEqual([]);
    });

    it("非法形状 ⇒ 空数组（不抛）", () => {
      expect(affectedRowsOf(undefined)).toEqual([]);
      expect(affectedRowsOf(null)).toEqual([]);
      expect(affectedRowsOf("boom")).toEqual([]);
    });
  });

  describe("parsePromoterFlag", () => {
    it("识别的真/假字面量", () => {
      expect(parsePromoterFlag("true")).toBe(true);
      expect(parsePromoterFlag(" ON ")).toBe(true);
      expect(parsePromoterFlag("1")).toBe(true);
      expect(parsePromoterFlag("false")).toBe(false);
      expect(parsePromoterFlag("0")).toBe(false);
      expect(parsePromoterFlag("off")).toBe(false);
    });

    it("无法判定 ⇒ null（由调用方回落默认关闭）", () => {
      expect(parsePromoterFlag("maybe")).toBeNull();
      expect(parsePromoterFlag("")).toBeNull();
      expect(parsePromoterFlag(null)).toBeNull();
      expect(parsePromoterFlag(undefined)).toBeNull();
    });
  });
});
