/**
 * W43-D（X-21）· run overview 聚合 service 单测。
 *
 * 只证明分支逻辑（内存仓储 + 假 dataSource，AGENTS §4.4 第 2 级）：
 *  · run 本体不存在 → 404；
 *  · 各分段独立降级：单段无源 / 查询失败不拖垮整请求，其它段照常返回；
 *  · 归属校验沿用会话读面口径（read）；
 *  · 工具调用计数 / 成本聚合投影正确。
 */
import { RunOverviewService } from "../run-overview.service";
import { AgentRun } from "../../entities/agent-run.entity";
import { AgentSession } from "../../../agent/entities/agent-session.entity";
import { AgentToolCall } from "../../../agent/entities/agent-tool-call.entity";
import { AgentStep } from "../../../agent/entities/agent-step.entity";
import { AgentTurnDeliverable } from "../../../agent/deliverables/entities/agent-turn-deliverable.entity";
import { WorkItem } from "../../../employee/objects/entities/work-item.entity";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";

const RUN_ID = "44444444-4444-4444-8444-444444444444";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const WORK_ITEM_ID = "55555555-5555-4555-8555-555555555555";
const EMP_ID = "11111111-1111-4111-8111-111111111111";

function makeRun(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_ID,
    nodeRunId: "66666666-6666-4666-8666-666666666666",
    workItemId: WORK_ITEM_ID,
    employeeId: EMP_ID,
    cloneId: null,
    sessionId: SESSION_ID,
    threadId: null,
    attempt: 1,
    state: "running",
    errorCode: null,
    startedAt: new Date("2026-12-26T07:00:00.000Z"),
    finishedAt: null,
    createdAt: new Date("2026-12-26T06:59:00.000Z"),
    ...overrides,
  };
}

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    title: "排查 executor-03 离线",
    status: "running",
    kind: "incident",
    createdAt: new Date("2026-12-26T06:59:00.000Z"),
    finishedAt: null,
    createdBy: "user:alice",
    assignedToUserId: null,
    ...overrides,
  };
}

interface RepoOpts {
  count?: number;
  rawMany?: unknown[][];
  rawOne?: unknown;
  throwOn?: "find" | "findOne" | "count" | "qb";
}

function makeRepo(rows: unknown[] = [], opts: RepoOpts = {}) {
  let qbCall = 0;
  const qb = {
    select: jest.fn(() => qb),
    addSelect: jest.fn(() => qb),
    groupBy: jest.fn(() => qb),
    where: jest.fn(() => qb),
    getRawMany: jest.fn(async () => (opts.rawMany ?? [[]])[qbCall++] ?? []),
    getRawOne: jest.fn(async () => opts.rawOne ?? null),
  };
  return {
    findOne: jest.fn(async () => {
      if (opts.throwOn === "findOne") throw new Error("boom");
      return rows[0] ?? null;
    }),
    find: jest.fn(async () => {
      if (opts.throwOn === "find") throw new Error("boom");
      return rows;
    }),
    count: jest.fn(async () => {
      if (opts.throwOn === "count") throw new Error("boom");
      return opts.count ?? rows.length;
    }),
    createQueryBuilder: jest.fn(() => {
      if (opts.throwOn === "qb") throw new Error("boom");
      return qb;
    }),
  };
}

function build(
  options: {
    run?: unknown;
    session?: unknown;
    sessionRows?: unknown[];
    toolCount?: number;
    toolStatusRows?: unknown[];
    toolTierRows?: unknown[];
    workItems?: unknown[];
    artifacts?: unknown[];
    costRawOne?: unknown;
    failRepo?: Record<string, RepoOpts["throwOn"]>;
  } = {},
) {
  const fail = options.failRepo ?? {};
  const repos = {
    [AgentRun.name]: makeRepo(options.run ? [options.run] : [], {
      throwOn: fail.run,
    }),
    [AgentSession.name]: makeRepo(
      options.session !== undefined
        ? [options.session]
        : (options.sessionRows ?? []),
      {
        throwOn: fail.session,
      },
    ),
    [AgentToolCall.name]: makeRepo([], {
      count: options.toolCount ?? 0,
      rawMany: [options.toolStatusRows ?? [], options.toolTierRows ?? []],
      throwOn: fail.toolCalls,
    }),
    [WorkItem.name]: makeRepo(options.workItems ?? [], {
      throwOn: fail.workItems,
    }),
    [AgentTurnDeliverable.name]: makeRepo(options.artifacts ?? [], {
      throwOn: fail.artifacts,
    }),
    [AgentStep.name]: makeRepo([], {
      rawOne: options.costRawOne,
      throwOn: fail.cost,
    }),
  };
  const dataSource = {
    getRepository: jest.fn((entity: { name: string }) => repos[entity.name]),
  };
  const service = new RunOverviewService(dataSource as never);
  return { service, repos, dataSource };
}

const ALICE: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

describe("RunOverviewService · 聚合概览", () => {
  it("run 不存在 → 抛 ORCH_AGENT_RUN_NOT_FOUND（404）", async () => {
    const { service } = build({ run: null });
    await expect(service.getRunOverview(RUN_ID, ALICE)).rejects.toMatchObject({
      errorCode: "ORCH_AGENT_RUN_NOT_FOUND",
    });
  });

  it("全段成功：返回 run 本体 + 五个 ok 分段，计数 / 成本投影正确", async () => {
    const workItem = {
      id: WORK_ITEM_ID,
      state: "running",
      source: "trigger",
      priority: 2,
      employeeId: EMP_ID,
      cloneId: null,
      createdAt: new Date("2026-12-26T06:58:00.000Z"),
      updatedAt: new Date("2026-12-26T07:00:00.000Z"),
    };
    const artifact = {
      id: "art-1",
      path: "src/index.ts",
      display: "index.ts",
      source: "declared",
      added: 10,
      deleted: 2,
      binary: false,
      turnSeq: 3,
      createdAt: new Date("2026-12-26T07:01:00.000Z"),
    };
    const costRawOne = {
      stepCount: "5",
      tokensIn: "1200",
      tokensOut: "300",
      pricedStepCount: "4",
      costMicroUsd: "1520",
    };
    const { service } = build({
      run: makeRun(),
      session: makeSession(),
      toolCount: 7,
      toolStatusRows: [
        { status: "ok", n: "5" },
        { status: "error", n: "2" },
      ],
      toolTierRows: [{ tier: "read", n: "7" }],
      workItems: [workItem],
      artifacts: [artifact],
      costRawOne,
    });

    const overview = await service.getRunOverview(RUN_ID, ALICE);

    expect(overview.run.id).toBe(RUN_ID);
    expect(overview.run.sessionId).toBe(SESSION_ID);
    expect(overview.session.status).toBe("ok");
    expect(overview.session.data?.title).toBe("排查 executor-03 离线");
    expect(overview.toolCalls.status).toBe("ok");
    expect(overview.toolCalls.data?.total).toBe(7);
    expect(overview.toolCalls.data?.byStatus).toEqual({ ok: 5, error: 2 });
    expect(overview.toolCalls.data?.byTier).toEqual({ read: 7 });
    expect(overview.workItems.status).toBe("ok");
    expect(overview.workItems.data?.[0].primary).toBe(true);
    expect(overview.artifacts.status).toBe("ok");
    expect(overview.artifacts.data?.length).toBe(1);
    expect(overview.cost.status).toBe("ok");
    expect(overview.cost.data?.stepCount).toBe(5);
    expect(overview.cost.data?.tokensIn).toBe(1200);
    expect(overview.cost.data?.costMicroUsd).toBe("1520");
    expect(overview.cost.data?.pricedStepCount).toBe(4);
    expect(overview.cost.data?.unpricedStepCount).toBe(1);
  });

  it("run 未挂会话：会话 / 工具调用 / 产物 / 成本段降级 no_session，工作项段照常", async () => {
    const { service } = build({
      run: makeRun({ sessionId: null }),
      workItems: [
        {
          id: WORK_ITEM_ID,
          state: "done",
          source: "human",
          priority: 0,
          employeeId: EMP_ID,
          cloneId: null,
          createdAt: new Date("2026-12-26T06:58:00.000Z"),
          updatedAt: new Date("2026-12-26T07:00:00.000Z"),
        },
      ],
    });

    const overview = await service.getRunOverview(RUN_ID, ALICE);

    expect(overview.session).toMatchObject({
      status: "degraded",
      reason: "no_session",
      data: null,
    });
    expect(overview.toolCalls).toMatchObject({
      status: "degraded",
      reason: "no_session",
      data: null,
    });
    expect(overview.artifacts).toMatchObject({
      status: "degraded",
      reason: "no_session",
      data: null,
    });
    expect(overview.cost).toMatchObject({
      status: "degraded",
      reason: "no_session",
      data: null,
    });
    expect(overview.workItems.status).toBe("ok");
  });

  it("会话行缺失：会话段降级 session_missing，其余段不受影响", async () => {
    const { service } = build({
      run: makeRun(),
      session: null,
      toolCount: 1,
      workItems: [],
    });

    const overview = await service.getRunOverview(RUN_ID, ALICE);

    expect(overview.session).toMatchObject({
      status: "degraded",
      reason: "session_missing",
      data: null,
    });
    expect(overview.toolCalls.status).toBe("ok");
    expect(overview.workItems.status).toBe("ok");
  });

  it("单段查询失败：该段降级 query_failed，其它段照常返回（不整请求 500）", async () => {
    const { service } = build({
      run: makeRun(),
      session: makeSession(),
      toolCount: 3,
      costRawOne: {
        stepCount: "2",
        tokensIn: "100",
        tokensOut: "20",
        pricedStepCount: "2",
        costMicroUsd: "400",
      },
      failRepo: { artifacts: "find" },
    });

    const overview = await service.getRunOverview(RUN_ID, ALICE);

    expect(overview.artifacts).toMatchObject({
      status: "degraded",
      reason: "query_failed",
      data: null,
    });
    expect(overview.session.status).toBe("ok");
    expect(overview.toolCalls.status).toBe("ok");
    expect(overview.cost.status).toBe("ok");
  });

  it("归属校验：非本人且未交接的会话 → AGENT_SESSION_NOT_FOUND（404，不泄露存在性）", async () => {
    const { service } = build({
      run: makeRun(),
      session: makeSession({ createdBy: "user:bob", assignedToUserId: 999 }),
    });

    await expect(service.getRunOverview(RUN_ID, ALICE)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
  });

  it("ADMIN 可访问任意会话；交接接收人可只读访问", async () => {
    const admin: AuthUser = { ...ALICE, role: UserRole.ADMIN };
    const { service: adminSvc } = build({
      run: makeRun(),
      session: makeSession({ createdBy: "user:bob" }),
    });
    const adminOverview = await adminSvc.getRunOverview(RUN_ID, admin);
    expect(adminOverview.session.status).toBe("ok");

    const assignee: AuthUser = { ...ALICE, id: 1, username: "alice" };
    const { service: assignedSvc } = build({
      run: makeRun(),
      session: makeSession({ createdBy: "user:bob", assignedToUserId: 1 }),
    });
    const assignedOverview = await assignedSvc.getRunOverview(RUN_ID, assignee);
    expect(assignedOverview.session.status).toBe("ok");
  });
});
