import { Logger } from "@nestjs/common";

import { OrchestrationRunController } from "../orchestration-run.controller";

/**
 * P1-4 · run 详情读面的等待投影（controller，单测级：内存假 service / 假仓储）。
 * 仓储缺席 / 查询失败时降级为只依据 node_run 自身列，仍必须能给出非 null waitingOn。
 */

describe("OrchestrationRunController · run 详情追加只读等待面", () => {
  const RUN_ID = "11111111-1111-1111-1111-111111111111";
  const NODE_ID = "22222222-2222-2222-2222-222222222222";
  const NODE_RUN_ID = "33333333-3333-3333-3333-333333333333";
  const T0 = new Date("2026-12-26T07:30:00.000Z");
  // 不注入时钟的用例按真实墙上时钟判 overdue：FUTURE 必须离当前足够远，
  // 写死近期时刻会随日期推移过期，把 overdue=false 变成定时炸弹。
  const FUTURE = new Date("2099-01-01T00:00:00.000Z");
  const PAST = new Date("2026-12-26T07:59:59.999Z");

  /** controller 用例走真实系统时钟（不注入 now），逾期判定用足够早的绝对时刻。 */
  const LONG_PAST = new Date("2020-01-01T00:00:00.000Z");

  function runWith(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      id: RUN_ID,
      graphId: "44444444-4444-4444-4444-444444444444",
      state: "running",
      nodeRuns: [
        {
          id: NODE_RUN_ID,
          runId: RUN_ID,
          nodeId: NODE_ID,
          state: "running",
          attempt: 1,
          checkpointSeq: 2,
          dedupeKey: "k",
          inputSnapshot: {},
          result: null,
          slaAt: FUTURE,
          startedAt: T0,
          finishedAt: null,
        },
      ],
      ...overrides,
    };
  }

  function repo(rows: unknown[]) {
    return { find: jest.fn(async () => rows) };
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("有 await_approval 检查点 ⇒ waitingOn/waitingNodes 可查询，原字段一字不改", async () => {
    const run = runWith();
    const service = { getRun: jest.fn(async () => run) };
    const checkpoints = repo([
      {
        nodeRunId: NODE_RUN_ID,
        attempt: 1,
        kind: "await_approval",
        seq: 2,
        cursor: { approvalKey: "approval-1" },
        createdAt: T0,
      },
    ]);
    const controller = new OrchestrationRunController(
      service as never,
      checkpoints as never,
      repo([]) as never,
      repo([]) as never,
    );
    const out = await controller.getRun(RUN_ID);
    expect(service.getRun).toHaveBeenCalledWith(RUN_ID);
    expect(out.id).toBe(RUN_ID);
    expect(out.state).toBe("running");
    expect(out.nodeRuns).toBe(run.nodeRuns);
    expect(out.waitingNodes).toEqual([
      {
        nodeRunId: NODE_RUN_ID,
        nodeId: NODE_ID,
        waitingOnKind: "approval",
        since: T0,
        slaAt: FUTURE,
        overdue: false,
      },
    ]);
    expect(out.waitingOn).toMatchObject({
      nodeRunId: NODE_RUN_ID,
      nodeId: NODE_ID,
      waitingOnKind: "approval",
      since: T0,
      slaAt: FUTURE,
      overdue: false,
      waitingNodeCount: 1,
    });
  });

  it("两个仓储（及 merge 仓储）都缺席：node_run.state='escalated' + sla_at 仍返回非 null waitingOn，overdue 正确", async () => {
    const run = runWith({
      nodeRuns: [
        {
          id: NODE_RUN_ID,
          nodeId: NODE_ID,
          state: "escalated",
          attempt: 1,
          result: null,
          slaAt: LONG_PAST,
        },
      ],
    });
    const service = { getRun: jest.fn(async () => run) };
    // 两个仓储（乃至第三个）都缺席：单测直接 new，只给 service。
    const controller = new OrchestrationRunController(service as never);
    const out = await controller.getRun(RUN_ID);
    expect(out.waitingOn).not.toBeNull();
    // 既定映射：escalated = 等人工裁决 ⇒ human_decision（不是 null）；逾期按 sla_at 严格比较。
    expect(out.waitingOn).toMatchObject({
      nodeRunId: NODE_RUN_ID,
      nodeId: NODE_ID,
      waitingOnKind: "human_decision",
      slaAt: LONG_PAST,
      overdue: true,
      waitingNodeCount: 1,
    });
    expect(out.waitingNodes).toHaveLength(1);
    expect(out.waitingNodes?.[0]).toMatchObject({
      waitingOnKind: "human_decision",
      slaAt: LONG_PAST,
      overdue: true,
    });
  });

  it("降级路径：blocked + sla_at、running 已过 sla_at 也能只从 node_run 自身列判出", async () => {
    const run = runWith({
      nodeRuns: [
        {
          id: "node-run-blocked",
          nodeId: "node-blocked",
          state: "blocked",
          attempt: 1,
          result: null,
          slaAt: LONG_PAST,
        },
        {
          id: "node-run-running-overdue",
          nodeId: "node-running-overdue",
          state: "running",
          attempt: 1,
          result: null,
          slaAt: LONG_PAST,
        },
      ],
    });
    const service = { getRun: jest.fn(async () => run) };
    const controller = new OrchestrationRunController(service as never);
    const out = await controller.getRun(RUN_ID);
    expect(out.waitingNodes).toHaveLength(2);
    expect(
      out.waitingNodes?.map((node) => [
        node.nodeRunId,
        node.waitingOnKind,
        node.overdue,
      ]),
    ).toEqual([
      ["node-run-blocked", "human_decision", true],
      ["node-run-running-overdue", "sla", true],
    ]);
    expect(out.waitingOn).not.toBeNull();
    expect(out.waitingOn?.waitingNodeCount).toBe(2);
    expect(out.waitingOn?.overdue).toBe(true);
  });

  it("没有等待节点 ⇒ waitingOn=null、waitingNodes=[]", async () => {
    const run = runWith({
      nodeRuns: [
        {
          id: NODE_RUN_ID,
          nodeId: NODE_ID,
          state: "running",
          attempt: 1,
          result: null,
          slaAt: FUTURE,
        },
      ],
    });
    const service = { getRun: jest.fn(async () => run) };
    const controller = new OrchestrationRunController(
      service as never,
      repo([]) as never,
      repo([]) as never,
      repo([]) as never,
    );
    const out = await controller.getRun(RUN_ID);
    expect(out.waitingOn).toBeNull();
    expect(out.waitingNodes).toEqual([]);
  });

  it("等待事实查询失败 ⇒ 详情仍可返回（降级为只读 nodeRuns 列），escalated 仍可见", async () => {
    const run = runWith({
      nodeRuns: [
        {
          id: NODE_RUN_ID,
          nodeId: NODE_ID,
          state: "escalated",
          attempt: 1,
          result: null,
          slaAt: PAST,
        },
      ],
    });
    const service = { getRun: jest.fn(async () => run) };
    const failing = {
      find: jest.fn(async () => {
        throw new Error("db down");
      }),
    };
    const controller = new OrchestrationRunController(
      service as never,
      failing as never,
      repo([]) as never,
      repo([]) as never,
    );
    const out = await controller.getRun(RUN_ID);
    expect(out.waitingNodes).toHaveLength(1);
    expect(out.waitingNodes?.[0].waitingOnKind).toBe("human_decision");
    expect(out.waitingOn).not.toBeNull();
  });

  it("run 已终态 ⇒ waitingOn=null 且 waitingNodes=[]（即使残留非终态节点）", async () => {
    const run = runWith({
      state: "cancelled",
      nodeRuns: [
        {
          id: NODE_RUN_ID,
          nodeId: NODE_ID,
          state: "escalated",
          attempt: 1,
          result: null,
          slaAt: PAST,
        },
      ],
    });
    const service = { getRun: jest.fn(async () => run) };
    const controller = new OrchestrationRunController(service as never);
    const out = await controller.getRun(RUN_ID);
    expect(out.waitingOn).toBeNull();
    expect(out.waitingNodes).toEqual([]);
  });
});
