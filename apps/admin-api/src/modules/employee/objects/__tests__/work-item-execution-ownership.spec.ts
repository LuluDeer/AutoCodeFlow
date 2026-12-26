/**
 * Wave 38（W38-2）· work_item 执行归属（executedBySessionId / executedByRunId）。
 *
 * 只证明 service 的分支逻辑（内存仓储 + 假 dataSource，AGENTS §4.4 第 2 级）：
 * 终态迁移回填最近一条 agent_run；非终态不查；显式身份优先；查询失败 fail-open。
 */
import {
  WorkItemService,
  type WorkItemExecutionRef,
} from "../work-item.service";
import { makeFakeRepo } from "./fake-repository";

const EMP = "11111111-1111-4111-8111-111111111111";
const OBJ = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const RUN = "44444444-4444-4444-8444-444444444444";

function makeItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "wi-1",
    employeeId: EMP,
    cloneId: null,
    businessObjectId: OBJ,
    parentWorkItemId: null,
    employeeVersionId: null,
    policyVersion: null,
    source: "human",
    state: "running",
    acceptanceCriteria: {},
    priority: 0,
    dedupeKey: null,
    dueAt: null,
    slaAt: null,
    executedBySessionId: null,
    executedByRunId: null,
    createdAt: new Date("2026-12-14T00:00:00Z"),
    updatedAt: new Date("2026-12-14T00:00:00Z"),
    ...overrides,
  };
}

function build(
  options: {
    state?: string;
    agentRunRows?: unknown[];
    queryImpl?: jest.Mock;
  } = {},
) {
  const rows = [makeItem({ state: options.state ?? "running" })];
  const itemRepo = makeFakeRepo(rows);
  const objectRepo = { find: jest.fn(async () => []) };
  const employeeRepo = {
    find: jest.fn(async () => []),
    findOne: jest.fn(async () => ({ id: EMP })),
  };
  const query =
    options.queryImpl ??
    jest.fn(async (sql: string) =>
      sql.includes('FROM "agent_run"') ? (options.agentRunRows ?? []) : [],
    );
  const dataSource = {
    getRepository: jest.fn(() => objectRepo),
    query,
  };
  const bus = { emit: jest.fn() };
  const service = new WorkItemService(
    itemRepo as never,
    employeeRepo as never,
    {} as never,
    dataSource as never,
    bus as never,
  );
  return { service, rows, query, bus };
}

describe("WorkItemService.transition · 执行归属键", () => {
  it("终态迁移：读该工作项最近一条 agent_run，写 sessionId + runId（agent_run.id）", async () => {
    const { service, rows, query } = build({
      agentRunRows: [{ sessionId: SESSION, runId: RUN }],
    });
    const view = await service.transition("wi-1", { to: "done" });
    expect(view.state).toBe("done");
    expect(rows[0].executedBySessionId).toBe(SESSION);
    expect(rows[0].executedByRunId).toBe(RUN);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('FROM "agent_run"');
    expect(sql).toContain('WHERE "work_item_id" = $1::uuid');
    expect(sql).toContain('ORDER BY "created_at" DESC');
    expect(params).toEqual(["wi-1"]);
  });

  it("非终态迁移不查 agent_run（不白跑查询、也不填）", async () => {
    const { service, rows, query } = build();
    await service.transition("wi-1", {
      to: "blocked",
      slaAt: "2099-01-01T00:00:00.000Z",
    });
    expect(query).not.toHaveBeenCalled();
    expect(rows[0].executedBySessionId).toBeNull();
    expect(rows[0].executedByRunId).toBeNull();
  });

  it("显式 execution 优先（不查库）；只给一边就只写一边", async () => {
    const { service, rows, query } = build();
    const ref: WorkItemExecutionRef = { sessionId: SESSION, runId: RUN };
    await service.transition("wi-1", { to: "done" }, ref);
    expect(query).not.toHaveBeenCalled();
    expect(rows[0].executedBySessionId).toBe(SESSION);
    expect(rows[0].executedByRunId).toBe(RUN);

    const second = build();
    await second.service.transition(
      "wi-1",
      { to: "done" },
      { sessionId: SESSION },
    );
    expect(second.query).not.toHaveBeenCalled();
    expect(second.rows[0].executedBySessionId).toBe(SESSION);
    expect(second.rows[0].executedByRunId).toBeNull();
  });

  it("agent_run 只有 session_id 没有（NULL）时：只写 runId，session 留 NULL（不编造）", async () => {
    const { service, rows } = build({
      agentRunRows: [{ sessionId: null, runId: RUN }],
    });
    await service.transition("wi-1", { to: "failed" });
    expect(rows[0].executedBySessionId).toBeNull();
    expect(rows[0].executedByRunId).toBe(RUN);
  });

  it("查询失败 fail-open：状态迁移照常成功，归属留 NULL", async () => {
    const { service, rows } = build({
      queryImpl: jest.fn(async () => {
        throw new Error('relation "agent_run" does not exist');
      }),
    });
    await expect(
      service.transition("wi-1", { to: "done" }),
    ).resolves.toMatchObject({ state: "done" });
    expect(rows[0].state).toBe("done");
    expect(rows[0].executedBySessionId).toBeNull();
    expect(rows[0].executedByRunId).toBeNull();
  });

  it("同状态幂等短路：不写、不查 agent_run", async () => {
    const { service, rows, query } = build({ state: "done" });
    await service.transition("wi-1", { to: "done" });
    expect(query).not.toHaveBeenCalled();
    expect(rows[0].executedBySessionId).toBeNull();
  });
});
