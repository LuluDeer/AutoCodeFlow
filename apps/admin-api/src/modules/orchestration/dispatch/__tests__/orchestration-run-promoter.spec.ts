import {
  ORCH_PROMOTER_ENABLED_CONFIG_KEY,
  ORCH_PROMOTER_ENABLED_DEFAULT,
  ORCH_PROMOTER_LIMIT_DEFAULT,
  ORCH_PROMOTER_LIMIT_MAX,
  PROMOTE_ROOT_NODE_RUNS_SQL,
  OrchestrationRunPromoterService,
  parsePromoterFlag,
  resolveOrchestrationPromoterLimit,
} from "../orchestration-run-promoter.service";

/**
 * P0-3 · `OrchestrationRunPromoterService`（单测/内存替身，最高一级=单测）。
 *
 * 覆盖面按任务书五条：
 *   ① 条件写 affected=0 ⇒ 静默（不重试/不抛/不 warn）；
 *   ② 非 leader ⇒ 零查询零写入；
 *   ③ kill-switch 关闭 ⇒ 零查询零写入（含「缺 key 抛错」的默认关闭路径）；
 *   ④ 有界批处理上限（默认 50 / 硬上限 200 / 非法值回落）；
 *   ⑤ 根 node_run 状态不满足（非 created）⇒ 不推；且 SQL 的谓词逐字带住该条件。
 *
 * 替身不是「录放」：`simulatePromotion` 用内存世界复刻同一条 SQL 的谓词与
 * 排序/夹紧语义（入度 0、created_at/node_key 平手、LIMIT、WHERE state='created'），
 * 于是「条件写」「幂等」「批上限」能被**行为**断言，而不只是断言 SQL 字符串。
 */

interface WorldNodeRun {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
}

interface World {
  runs: { id: string; graphId: string; state: string; createdAt: string }[];
  graphs: { id: string; status: string }[];
  nodes: { id: string; graphId: string; nodeKey: string; createdAt: string }[];
  nodeRuns: WorldNodeRun[];
  edges: { graphId: string; toNodeId: string }[];
}

function emptyWorld(): World {
  return { runs: [], graphs: [], nodes: [], nodeRuns: [], edges: [] };
}

/** 复刻 PROMOTE_ROOT_NODE_RUNS_SQL 的三段语义（roots → batch → 条件写）。 */
function simulatePromotion(
  world: World,
  limit: number,
): { nodeRunId: string; runId: string }[] {
  const graphById = new Map(world.graphs.map((g) => [g.id, g]));
  const nodeById = new Map(world.nodes.map((n) => [n.id, n]));
  const roots: {
    runId: string;
    runCreatedAt: string;
    nodeRunId: string;
    nodeKey: string;
    nodeCreatedAt: string;
  }[] = [];
  for (const run of world.runs) {
    if (run.state !== "created") continue;
    if (graphById.get(run.graphId)?.status !== "active") continue;
    // DISTINCT ON (r.id)：同 run 只留排序后的第一条。
    const candidates = world.nodeRuns
      .filter((nr) => nr.runId === run.id && nr.state === "created")
      .map((nr) => ({ nr, node: nodeById.get(nr.nodeId) }))
      .filter((c) => {
        if (!c.node) return false;
        // 入度 0：图内无指向该节点的边。
        return !world.edges.some(
          (e) => e.graphId === run.graphId && e.toNodeId === c.node!.id,
        );
      })
      .map((c) => ({
        nodeRunId: c.nr.id,
        nodeCreatedAt: c.node!.createdAt,
        nodeKey: c.node!.nodeKey,
      }))
      .sort((a, b) => {
        if (a.nodeCreatedAt !== b.nodeCreatedAt) {
          return a.nodeCreatedAt < b.nodeCreatedAt ? -1 : 1;
        }
        if (a.nodeKey !== b.nodeKey) return a.nodeKey < b.nodeKey ? -1 : 1;
        return a.nodeRunId < b.nodeRunId ? -1 : 1;
      });
    if (!candidates.length) continue;
    roots.push({
      runId: run.id,
      runCreatedAt: run.createdAt,
      nodeRunId: candidates[0].nodeRunId,
      nodeKey: candidates[0].nodeKey,
      nodeCreatedAt: candidates[0].nodeCreatedAt,
    });
  }
  const batch = roots
    .sort((a, b) => {
      if (a.runCreatedAt !== b.runCreatedAt) {
        return a.runCreatedAt < b.runCreatedAt ? -1 : 1;
      }
      return a.runId < b.runId ? -1 : 1;
    })
    .slice(0, Math.max(0, limit));
  const promoted: { nodeRunId: string; runId: string }[] = [];
  for (const item of batch) {
    const row = world.nodeRuns.find((nr) => nr.id === item.nodeRunId);
    // 唯一写入谓词：WHERE t."state" = 'created'。
    if (!row || row.state !== "created") continue;
    row.state = "queued";
    promoted.push({ nodeRunId: row.id, runId: row.runId });
  }
  return promoted;
}

function makeHarness(over: {
  world?: World;
  leader?: boolean;
  configValue?: string | null;
  configThrows?: boolean;
  configAbsent?: boolean;
  queryThrows?: boolean;
}) {
  const world = over.world ?? emptyWorld();
  const queryCalls: { sql: string; params: unknown[] }[] = [];
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    if (over.queryThrows) throw new Error("pg down");
    queryCalls.push({ sql, params: params ?? [] });
    return simulatePromotion(world, Number(params?.[0] ?? 0));
  });
  const findOne = jest.fn(async (_key: string) => {
    if (over.configThrows) throw new Error("CONFIG_ITEM_NOT_FOUND");
    if (over.configValue === undefined || over.configValue === null) {
      throw new Error("CONFIG_ITEM_NOT_FOUND");
    }
    return { key: ORCH_PROMOTER_ENABLED_CONFIG_KEY, value: over.configValue };
  });
  const systemConfig = over.configAbsent
    ? null
    : ({ findOne } as unknown as never);
  const leaderGate =
    over.leader === undefined ? null : ({ isLeader: over.leader } as never);
  const logger = { warn: jest.fn(), log: jest.fn() };
  const svc = new OrchestrationRunPromoterService(
    { query } as never,
    leaderGate,
    systemConfig,
  );
  // 让被测服务用假 logger，便于断言「静默」= 不打 warn。
  (svc as unknown as { logger: typeof logger }).logger = logger;
  return { svc, query, queryCalls, findOne, logger, world };
}

/** 一个 run + 一个根节点 + 一张 active 图的最小世界。 */
function singleRunWorld(
  over: {
    runState?: string;
    graphStatus?: string;
    rootState?: string;
  } = {},
): World {
  const world = emptyWorld();
  world.graphs.push({ id: "g1", status: over.graphStatus ?? "active" });
  world.nodes.push({
    id: "n1",
    graphId: "g1",
    nodeKey: "root",
    createdAt: "2026-01-01T00:00:00Z",
  });
  world.runs.push({
    id: "r1",
    graphId: "g1",
    state: over.runState ?? "created",
    createdAt: "2026-01-01T00:00:00Z",
  });
  world.nodeRuns.push({
    id: "nr1",
    runId: "r1",
    nodeId: "n1",
    state: over.rootState ?? "created",
  });
  return world;
}

describe("P0-3 · OrchestrationRunPromoterService（单测/内存替身）", () => {
  describe("kill-switch（默认必须让今天的行为一字不变）", () => {
    it("开关关闭 ⇒ 零查询零写入（不是「查完再判断」）", async () => {
      const { svc, query } = makeHarness({
        world: singleRunWorld(),
        configValue: "false",
      });
      const result = await svc.promoteOnce();
      expect(result).toMatchObject({
        enabled: false,
        promoted: 0,
        promotedNodeRunIds: [],
      });
      expect(query).not.toHaveBeenCalled();
    });

    it("缺 key（findOne 抛 CONFIG_ITEM_NOT_FOUND）⇒ 默认关闭，零查询", async () => {
      const { svc, query, logger } = makeHarness({
        world: singleRunWorld(),
        configThrows: true,
      });
      expect(ORCH_PROMOTER_ENABLED_DEFAULT).toBe(false);
      const result = await svc.promoteOnce();
      expect(result.enabled).toBe(false);
      expect(query).not.toHaveBeenCalled();
      // 回落默认值不算异常：不打 warn。
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("SystemConfigService 缺席（@Optional 退化）⇒ 默认关闭，零查询", async () => {
      const { svc, query } = makeHarness({
        world: singleRunWorld(),
        configAbsent: true,
      });
      const result = await svc.promoteOnce();
      expect(result.enabled).toBe(false);
      expect(query).not.toHaveBeenCalled();
    });

    it("开关打开 ⇒ 走条件写，把根 node_run 推成 queued（run.state 不变）", async () => {
      const { svc, world, query } = makeHarness({
        world: singleRunWorld(),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result).toMatchObject({ enabled: true, promoted: 1 });
      expect(result.promotedNodeRunIds).toEqual(["nr1"]);
      expect(world.nodeRuns[0].state).toBe("queued");
      // run 停在 created 是**设计**：dispatch 接受 run.state IN ('created','running')。
      expect(world.runs[0].state).toBe("created");
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  describe("多副本门禁", () => {
    it("非 leader 的 @Cron 拍 ⇒ 零查询零写入", async () => {
      const { svc, query, findOne } = makeHarness({
        world: singleRunWorld(),
        leader: false,
        configValue: "true",
      });
      await svc.handleRunPromotionTick();
      expect(query).not.toHaveBeenCalled();
      // 连开关都不读：门禁在方法体最前面。
      expect(findOne).not.toHaveBeenCalled();
    });

    it("leader 拍 ⇒ 正常推进", async () => {
      const { svc, world } = makeHarness({
        world: singleRunWorld(),
        leader: true,
        configValue: "true",
      });
      await svc.handleRunPromotionTick();
      expect(world.nodeRuns[0].state).toBe("queued");
    });

    it("异常经 guardedCron 兜住：cron 体不 reject（不触发进程级 fatal）", async () => {
      const { svc, logger } = makeHarness({
        world: singleRunWorld(),
        leader: true,
        configValue: "true",
        queryThrows: true,
      });
      await expect(svc.handleRunPromotionTick()).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("orchestration.runPromotion"),
      );
    });
  });

  describe("条件写：affected=0 ⇒ 静默", () => {
    it("查询返回 0 行 ⇒ promoted=0，不重试、不抛、不 warn", async () => {
      const query = jest.fn(async () => [] as unknown[]);
      const logger = { warn: jest.fn(), log: jest.fn() };
      const svc = new OrchestrationRunPromoterService(
        { query } as never,
        null,
        null,
      );
      (svc as unknown as { logger: typeof logger }).logger = logger;

      const result = await svc.promoteOnce({ enabled: true });
      expect(result.promoted).toBe(0);
      expect(result.promotedNodeRunIds).toEqual([]);
      // 一拍只发一条语句：不退化成「逐行重试」。
      expect(query).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.log).not.toHaveBeenCalled();
    });

    it("并发者先推（世界已被别处改成 queued）⇒ 第二拍 affected=0 且静默", async () => {
      const { svc, world, logger } = makeHarness({
        world: singleRunWorld(),
        configValue: "true",
      });
      const first = await svc.promoteOnce();
      expect(first.promoted).toBe(1);
      // 模拟「别人先推了」：世界状态已离开 created。
      expect(world.nodeRuns[0].state).toBe("queued");
      const second = await svc.promoteOnce();
      expect(second.promoted).toBe(0);
      expect(logger.warn).not.toHaveBeenCalled();
      // 幂等：同一 run 被推多次只成功一次。
      expect(world.nodeRuns[0].state).toBe("queued");
    });
  });

  describe("根节点状态不满足 ⇒ 不推", () => {
    it("根 node_run 已是 queued ⇒ 不重复推", async () => {
      const { svc, world } = makeHarness({
        world: singleRunWorld({ rootState: "queued" }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result.promoted).toBe(0);
      expect(world.nodeRuns[0].state).toBe("queued");
    });

    it("根 node_run 已 running ⇒ 不推", async () => {
      const { svc, world } = makeHarness({
        world: singleRunWorld({ rootState: "running" }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result.promoted).toBe(0);
      expect(world.nodeRuns[0].state).toBe("running");
    });

    it("run 不是 created（已 running）⇒ 不推", async () => {
      const { svc, world } = makeHarness({
        world: singleRunWorld({ runState: "running" }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result.promoted).toBe(0);
      expect(world.nodeRuns[0].state).toBe("created");
    });

    it("图未发布（status 不是 active）⇒ 不推", async () => {
      const { svc, world } = makeHarness({
        world: singleRunWorld({ graphStatus: "archived" }),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result.promoted).toBe(0);
      expect(world.nodeRuns[0].state).toBe("created");
    });

    it("非根 node_run（有入边）⇒ 不推", async () => {
      const world = singleRunWorld();
      world.nodes.push({
        id: "n2",
        graphId: "g1",
        nodeKey: "child",
        createdAt: "2026-01-02T00:00:00Z",
      });
      world.edges.push({ graphId: "g1", toNodeId: "n2" });
      world.nodeRuns.push({
        id: "nr2",
        runId: "r1",
        nodeId: "n2",
        state: "created",
      });
      const { svc } = makeHarness({ world, configValue: "true" });
      const result = await svc.promoteOnce();
      expect(result.promotedNodeRunIds).toEqual(["nr1"]);
      expect(world.nodeRuns.find((nr) => nr.id === "nr2")?.state).toBe(
        "created",
      );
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
      });
      for (let i = 0; i < count; i += 1) {
        const runId = `r${String(i).padStart(3, "0")}`;
        world.runs.push({
          id: runId,
          graphId: "g1",
          state: "created",
          createdAt: `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`,
        });
        world.nodeRuns.push({
          id: `nr${String(i).padStart(3, "0")}`,
          runId,
          nodeId: "n1",
          state: "created",
        });
      }
      return world;
    }

    it("默认上限 50：100 个候选一拍只推 50，且 LIMIT 进 SQL 参数", async () => {
      const { svc, queryCalls, world } = makeHarness({
        world: manyRuns(100),
        configValue: "true",
      });
      const result = await svc.promoteOnce();
      expect(result.limit).toBe(ORCH_PROMOTER_LIMIT_DEFAULT);
      expect(result.promoted).toBe(ORCH_PROMOTER_LIMIT_DEFAULT);
      expect(queryCalls).toHaveLength(1);
      expect(queryCalls[0].params[0]).toBe(ORCH_PROMOTER_LIMIT_DEFAULT);
      // 只推最老的那 50 个（饥饿面朝老 run）。
      const promotedStates = world.nodeRuns.filter(
        (nr) => nr.state === "queued",
      );
      expect(promotedStates).toHaveLength(50);
    });

    it("override 超过硬上限 ⇒ 夹到 200 而不是照抄", () => {
      expect(resolveOrchestrationPromoterLimit(10_000)).toBe(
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
  });

  describe("SQL 契约（单语句、单表加锁、谓词逐字）", () => {
    it("一条语句：无 BEGIN/COMMIT，只 UPDATE 一张表", () => {
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).not.toMatch(/\bBEGIN\b/i);
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).not.toMatch(/\bCOMMIT\b/i);
      const updates = PROMOTE_ROOT_NODE_RUNS_SQL.match(/\bUPDATE\b/gi) ?? [];
      expect(updates).toHaveLength(1);
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).toMatch(
        /UPDATE "orchestration_node_run"/,
      );
    });

    it("三条选择谓词逐字在 SQL 里（run=created / 图=active / 根=created）", () => {
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).toContain(`r."state" = 'created'`);
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).toContain(`g."status" = 'active'`);
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).toContain(`n."state" = 'created'`);
      // 入度 0 = 根（与 startRun 同口径）。
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).toContain("NOT EXISTS");
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).toContain(`e."to_node_id" = nd."id"`);
    });

    it("唯一写入谓词是 WHERE state='created'（幂等的实现点）", () => {
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).toContain(`AND t."state" = 'created'`);
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).toContain(`SET "state" = 'queued'`);
      // 绝不写 run 的 state：chk_orch_run_state 没有 'queued'。
      expect(PROMOTE_ROOT_NODE_RUNS_SQL).not.toMatch(
        /UPDATE "orchestration_run"/,
      );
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
