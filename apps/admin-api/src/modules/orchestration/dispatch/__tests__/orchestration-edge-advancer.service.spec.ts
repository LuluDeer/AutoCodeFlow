import { DOMAIN_EVENTS } from "../../../../common/events/domain-events";
import { DomainEventBus } from "../../../../common/services/domain-event-bus.service";
import { OrchestrationEdgeAdvancerService } from "../orchestration-edge-advancer.service";

const RUN_ID = "11111111-1111-1111-1111-111111111111";
const GRAPH_ID = "22222222-2222-2222-2222-222222222222";
const ROOT_WORK_ITEM_ID = "33333333-3333-3333-3333-333333333333";
const EMP_B = "44444444-4444-4444-4444-444444444444";
const NODE_A = "aaaa1111-1111-1111-1111-111111111111";
const NODE_B = "bbbb2222-2222-2222-2222-222222222222";
const NODE_C = "cccc3333-3333-3333-3333-333333333333";
const NODE_D = "dddd4444-4444-4444-4444-444444444444";
const NR_A = "aaaa9999-1111-1111-1111-111111111111";
const NR_B = "bbbb9999-2222-2222-2222-222222222222";

interface Seed {
  run?: Record<string, unknown> | null;
  nodes?: Array<Record<string, unknown>>;
  edges?: Array<Record<string, unknown>>;
  nodeRuns?: Array<Record<string, unknown>>;
}

function makeHarness(seed: Seed, opts: { withRuntime?: boolean } = {}) {
  const runs = seed.run ? [seed.run] : [];
  const nodes = seed.nodes ?? [];
  const edges = seed.edges ?? [];
  const nodeRuns = seed.nodeRuns ?? [];

  const matches = (
    row: Record<string, unknown>,
    where?: Record<string, unknown>,
  ) => !where || Object.entries(where).every(([k, v]) => row[k] === v);

  const repoFor = (rows: Array<Record<string, unknown>>) => ({
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((r) => matches(r, where)) ?? null,
    ),
    find: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
      rows.filter((r) => matches(r, where)),
    ),
  });

  const repos: Record<string, ReturnType<typeof repoFor>> = {
    OrchestrationRun: repoFor(runs),
    OrchestrationNode: repoFor(nodes),
    OrchestrationEdge: repoFor(edges),
    OrchestrationNodeRun: repoFor(nodeRuns),
  };

  const dataSource = {
    getRepository: jest.fn((entity: { name: string }) => {
      const repo = repos[entity.name];
      if (!repo) throw new Error(`unexpected repo ${entity.name}`);
      return repo;
    }),
  };

  let createdSeq = 1;
  const orchestration = {
    createNodeRun: jest.fn(
      async (runId: string, dto: Record<string, unknown>) => {
        const node = nodes.find((n) => n.nodeKey === dto.nodeKey);
        return {
          id: `00000000-0000-0000-0000-00000000000${createdSeq++}`,
          runId,
          nodeId: node?.id ?? "unknown",
          state: "created" as string,
          attempt: dto.attempt ?? 1,
          assignedEmployeeId: dto.assignedEmployeeId ?? null,
          inputSnapshot: dto.inputSnapshot ?? {},
          dedupeKey: dto.idempotencyKey,
        };
      },
    ),
  };

  const runtime = opts.withRuntime
    ? {
        claim: jest.fn(async (nodeRunId: string) => ({
          nodeRunId,
          state: "queued" as const,
        })),
      }
    : null;

  const bus = new DomainEventBus();
  const service = new OrchestrationEdgeAdvancerService(
    dataSource as never,
    orchestration as never,
    bus,
    runtime as never,
  );
  return { service, orchestration, runtime, bus, repos };
}

describe("OrchestrationEdgeAdvancerService（MA-F2 出边自动推进引擎）", () => {
  it("按条件出边创建下游节点、映射 inputSnapshot、继承 rootWorkItemId 并自动 claim 入队", async () => {
    const { service, orchestration, runtime } = makeHarness(
      {
        run: {
          id: RUN_ID,
          graphId: GRAPH_ID,
          state: "running",
          rootWorkItemId: ROOT_WORK_ITEM_ID,
          contextSnapshot: { repo: "demo-repo" },
        },
        nodes: [
          {
            id: NODE_A,
            graphId: GRAPH_ID,
            nodeKey: "analyst",
            nodeType: "employee_node",
            joinPolicy: null,
            config: {},
          },
          {
            id: NODE_B,
            graphId: GRAPH_ID,
            nodeKey: "reviewer",
            nodeType: "employee_node",
            joinPolicy: null,
            config: { employeeId: EMP_B },
          },
          {
            id: NODE_C,
            graphId: GRAPH_ID,
            nodeKey: "fallback",
            nodeType: "employee_node",
            joinPolicy: null,
            config: {},
          },
        ],
        edges: [
          {
            id: "edge-1",
            graphId: GRAPH_ID,
            fromNodeId: NODE_A,
            toNodeId: NODE_B,
            branchKey: "approve",
            condition: { verdict: "allow" },
            inputMapping: {
              instruction: "summary",
              repoName: "$run.repo",
            },
          },
          {
            id: "edge-2",
            graphId: GRAPH_ID,
            fromNodeId: NODE_A,
            toNodeId: NODE_C,
            branchKey: "reject",
            condition: { verdict: "deny" },
            inputMapping: {},
          },
        ],
        nodeRuns: [
          {
            id: NR_A,
            runId: RUN_ID,
            nodeId: NODE_A,
            state: "succeeded",
            attempt: 1,
            result: { verdict: "allow", summary: "代码审计通过" },
          },
        ],
      },
      { withRuntime: true },
    );

    const res = await service.advanceFromCompletedNode(RUN_ID, NR_A);

    expect(res.created).toHaveLength(1);
    expect(res.created[0]).toMatchObject({
      toNodeId: NODE_B,
      toNodeKey: "reviewer",
      state: "queued",
      idempotencyKey: `edge:${RUN_ID}:${NODE_B}:${NR_A}`,
      matchedBranchKey: "approve",
    });
    expect(res.skipped).toEqual([
      {
        toNodeId: NODE_C,
        toNodeKey: "fallback",
        reason: "condition_not_matched",
      },
    ]);

    expect(orchestration.createNodeRun).toHaveBeenCalledWith(RUN_ID, {
      nodeKey: "reviewer",
      attempt: 1,
      assignedEmployeeId: EMP_B,
      idempotencyKey: `edge:${RUN_ID}:${NODE_B}:${NR_A}`,
      inputSnapshot: expect.objectContaining({
        instruction: "代码审计通过",
        repoName: "demo-repo",
        workItemId: ROOT_WORK_ITEM_ID,
        upstreamResults: expect.objectContaining({
          analyst: expect.objectContaining({
            nodeId: NODE_A,
            nodeRunId: NR_A,
            result: { verdict: "allow", summary: "代码审计通过" },
          }),
        }),
      }),
    });
    expect(runtime!.claim).toHaveBeenCalledTimes(1);
  });

  it("多入边汇合（默认/all）等所有前置上游均终态成功才推进，any 策略首条命中即推进", async () => {
    const baseSeed: Seed = {
      run: {
        id: RUN_ID,
        graphId: GRAPH_ID,
        state: "running",
        rootWorkItemId: ROOT_WORK_ITEM_ID,
        contextSnapshot: {},
      },
      nodes: [
        {
          id: NODE_A,
          graphId: GRAPH_ID,
          nodeKey: "a",
          nodeType: "employee_node",
          joinPolicy: null,
          config: {},
        },
        {
          id: NODE_B,
          graphId: GRAPH_ID,
          nodeKey: "b",
          nodeType: "employee_node",
          joinPolicy: null,
          config: {},
        },
        {
          id: NODE_C,
          graphId: GRAPH_ID,
          nodeKey: "join_all",
          nodeType: "employee_node",
          joinPolicy: "all",
          config: {},
        },
        {
          id: NODE_D,
          graphId: GRAPH_ID,
          nodeKey: "join_any",
          nodeType: "employee_node",
          joinPolicy: "any",
          config: {},
        },
      ],
      edges: [
        {
          id: "e1",
          graphId: GRAPH_ID,
          fromNodeId: NODE_A,
          toNodeId: NODE_C,
          branchKey: null,
          condition: {},
          inputMapping: { fromA: "out" },
        },
        {
          id: "e2",
          graphId: GRAPH_ID,
          fromNodeId: NODE_B,
          toNodeId: NODE_C,
          branchKey: null,
          condition: {},
          inputMapping: { fromB: "out" },
        },
        {
          id: "e3",
          graphId: GRAPH_ID,
          fromNodeId: NODE_A,
          toNodeId: NODE_D,
          branchKey: null,
          condition: {},
          inputMapping: {},
        },
        {
          id: "e4",
          graphId: GRAPH_ID,
          fromNodeId: NODE_B,
          toNodeId: NODE_D,
          branchKey: null,
          condition: {},
          inputMapping: {},
        },
      ],
      nodeRuns: [
        {
          id: NR_A,
          runId: RUN_ID,
          nodeId: NODE_A,
          state: "succeeded",
          attempt: 1,
          result: { out: "A" },
        },
        {
          id: NR_B,
          runId: RUN_ID,
          nodeId: NODE_B,
          state: "running",
          attempt: 1,
          result: null,
        },
      ],
    };

    const first = makeHarness(baseSeed);
    const r1 = await first.service.advanceFromCompletedNode(RUN_ID, NR_A);
    expect(r1.created.map((c) => c.toNodeKey)).toEqual(["join_any"]);
    expect(r1.skipped).toContainEqual({
      toNodeId: NODE_C,
      toNodeKey: "join_all",
      reason: "prerequisites_not_ready",
    });

    // B 也完成后再触发：join_all 满足前置，同时汇总 A 与 B 映射字段
    const second = makeHarness({
      ...baseSeed,
      nodeRuns: [
        {
          id: NR_A,
          runId: RUN_ID,
          nodeId: NODE_A,
          state: "succeeded",
          attempt: 1,
          result: { out: "A" },
        },
        {
          id: NR_B,
          runId: RUN_ID,
          nodeId: NODE_B,
          state: "succeeded",
          attempt: 1,
          result: { out: "B" },
        },
      ],
    });
    const r2 = await second.service.advanceFromCompletedNode(RUN_ID, NR_B);
    expect(r2.created.map((c) => c.toNodeKey)).toEqual([
      "join_all",
      "join_any",
    ]);
    expect(second.orchestration.createNodeRun).toHaveBeenCalledWith(
      RUN_ID,
      expect.objectContaining({
        nodeKey: "join_all",
        inputSnapshot: expect.objectContaining({
          fromA: "A",
          fromB: "B",
        }),
      }),
    );
  });

  it("监听 ORCH_NODE_RUN_COMPLETED：仅响应 succeeded，非成功态忽略，销毁后解绑", async () => {
    const { service, bus, orchestration } = makeHarness({
      run: {
        id: RUN_ID,
        graphId: GRAPH_ID,
        state: "running",
        rootWorkItemId: ROOT_WORK_ITEM_ID,
        contextSnapshot: {},
      },
      nodes: [
        {
          id: NODE_A,
          graphId: GRAPH_ID,
          nodeKey: "a",
          nodeType: "employee_node",
          joinPolicy: null,
          config: {},
        },
        {
          id: NODE_B,
          graphId: GRAPH_ID,
          nodeKey: "b",
          nodeType: "employee_node",
          joinPolicy: null,
          config: {},
        },
      ],
      edges: [
        {
          id: "e1",
          graphId: GRAPH_ID,
          fromNodeId: NODE_A,
          toNodeId: NODE_B,
          branchKey: null,
          condition: {},
          inputMapping: {},
        },
      ],
      nodeRuns: [
        {
          id: NR_A,
          runId: RUN_ID,
          nodeId: NODE_A,
          state: "succeeded",
          attempt: 1,
          result: {},
        },
      ],
    });

    service.onModuleInit();
    bus.emit(DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED, {
      runId: RUN_ID,
      nodeRunId: NR_A,
      state: "failed",
      attempt: 1,
      completedAt: new Date().toISOString(),
    });
    await new Promise((r) => setImmediate(r));
    expect(orchestration.createNodeRun).not.toHaveBeenCalled();

    bus.emit(DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED, {
      runId: RUN_ID,
      nodeRunId: NR_A,
      state: "succeeded",
      attempt: 1,
      completedAt: new Date().toISOString(),
    });
    await new Promise((r) => setImmediate(r));
    expect(orchestration.createNodeRun).toHaveBeenCalledTimes(1);

    service.onModuleDestroy();
    expect(bus.listenerCount(DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED)).toBe(0);
  });

  it("单分支建行抛错不影响兄弟分支，并发重复建行按 already_exists 跳过", async () => {
    const { service, orchestration } = makeHarness({
      run: {
        id: RUN_ID,
        graphId: GRAPH_ID,
        state: "running",
        rootWorkItemId: ROOT_WORK_ITEM_ID,
        contextSnapshot: {},
      },
      nodes: [
        {
          id: NODE_A,
          graphId: GRAPH_ID,
          nodeKey: "a",
          nodeType: "employee_node",
          joinPolicy: null,
          config: {},
        },
        {
          id: NODE_B,
          graphId: GRAPH_ID,
          nodeKey: "b_fail",
          nodeType: "employee_node",
          joinPolicy: null,
          config: {},
        },
        {
          id: NODE_C,
          graphId: GRAPH_ID,
          nodeKey: "c_ok",
          nodeType: "employee_node",
          joinPolicy: null,
          config: {},
        },
        {
          id: NODE_D,
          graphId: GRAPH_ID,
          nodeKey: "d_raced",
          nodeType: "employee_node",
          joinPolicy: null,
          config: {},
        },
      ],
      edges: [
        {
          id: "e1",
          graphId: GRAPH_ID,
          fromNodeId: NODE_A,
          toNodeId: NODE_B,
          branchKey: null,
          condition: {},
          inputMapping: {},
        },
        {
          id: "e2",
          graphId: GRAPH_ID,
          fromNodeId: NODE_A,
          toNodeId: NODE_C,
          branchKey: null,
          condition: {},
          inputMapping: {},
        },
        {
          id: "e3",
          graphId: GRAPH_ID,
          fromNodeId: NODE_A,
          toNodeId: NODE_D,
          branchKey: null,
          condition: {},
          inputMapping: {},
        },
      ],
      nodeRuns: [
        {
          id: NR_A,
          runId: RUN_ID,
          nodeId: NODE_A,
          state: "succeeded",
          attempt: 1,
          result: {},
        },
      ],
    });

    orchestration.createNodeRun.mockImplementation(
      async (runId: string, dto: Record<string, unknown>) => {
        if (dto.nodeKey === "b_fail") throw new Error("boom");
        if (dto.nodeKey === "d_raced") {
          return {
            id: "raced-id",
            runId,
            nodeId: NODE_D,
            state: "queued",
            attempt: 1,
            assignedEmployeeId: null,
            inputSnapshot: {},
            dedupeKey: "edge:other-winner",
          };
        }
        return {
          id: "c-new-id",
          runId,
          nodeId: NODE_C,
          state: "created",
          attempt: 1,
          assignedEmployeeId: null,
          inputSnapshot: dto.inputSnapshot ?? {},
          dedupeKey: dto.idempotencyKey,
        };
      },
    );

    const res = await service.advanceFromCompletedNode(RUN_ID, NR_A);
    expect(res.errors).toEqual([{ toNodeId: NODE_B, message: "boom" }]);
    expect(res.created.map((c) => c.toNodeKey)).toEqual(["c_ok"]);
    expect(res.skipped).toContainEqual({
      toNodeId: NODE_D,
      toNodeKey: "d_raced",
      reason: "already_exists",
    });
  });
});
