import { Logger } from "@nestjs/common";

import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import type { NodeStartHandle, StartNodeRunDto } from "../dto/dispatch.dto";
import { OrchestrationDispatchService } from "../orchestration-dispatch.service";
import {
  ORCH_DISPATCH_LIMIT_CONFIG_KEY,
  ORCH_DISPATCH_LIMIT_DEFAULT,
  ORCH_DISPATCH_LIMIT_MAX,
  type DispatchCandidateRow,
  resolveOrchestrationDispatchLimit,
} from "../orchestration-dispatch.util";

/**
 * P4 · dispatch worker 单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 覆盖候选 SQL 过滤/排序/limit、字段派生、缺 workItem/employee 跳过、
 * start 抛错隔离（四类可恢复错误归 skipped、其它归 failed）、幂等 running
 * 句柄归 skipped、transport 端口调用/失败，以及 cron 的 LeaderGate +
 * guardedCron 闸。真实 PG 约束与并发副作用由 orchestration-dispatch.real-pg.spec.ts 覆盖。
 */
const RUN = "11111111-1111-4111-8111-111111111111";
const NODE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ALLOCATION = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const NODE_RUN_1 = "22222222-2222-4222-8222-222222222222";
const NODE_RUN_2 = "33333333-3333-4333-8333-333333333333";
const NODE_RUN_3 = "44444444-4444-4444-8444-444444444444";
const NODE_RUN_4 = "55555555-5555-4555-8555-555555555555";
const NODE_RUN_5 = "66666666-6666-4666-8666-666666666666";
const NODE_RUN_6 = "77777777-7777-4777-8777-777777777777";
const NODE_RUN_7 = "12121212-1212-4212-8212-121212121212";
const WORK_ITEM = "88888888-8888-4888-8888-888888888888";
const ROOT_WORK_ITEM = "99999999-9999-4999-8999-999999999999";
const EMPLOYEE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_EMPLOYEE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CLONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function candidate(
  overrides: Partial<DispatchCandidateRow> = {},
): DispatchCandidateRow {
  return {
    nodeRunId: NODE_RUN_1,
    runId: RUN,
    nodeId: NODE_ID,
    attempt: 1,
    state: "queued",
    assignedEmployeeId: EMPLOYEE,
    assignedCloneId: null,
    ownerUserId: 991,
    inputSnapshot: { workItemId: WORK_ITEM },
    budgetAllocationId: ALLOCATION,
    dedupeKey: "nr-1",
    rootWorkItemId: ROOT_WORK_ITEM,
    runState: "running",
    traceId: "trace-1",
    nodeConfig: { employeeId: OTHER_EMPLOYEE, policyVersion: "p4-pg" },
    hasIncomingEdge: true,
    ...overrides,
  };
}

function handleFor(
  nodeRunId: string,
  dto: StartNodeRunDto,
  overrides: Partial<NodeStartHandle> = {},
): NodeStartHandle {
  return {
    nodeRunId,
    runId: RUN,
    attempt: 1,
    state: "running",
    resourceKey: `node:${nodeRunId}`,
    leaseId: "lease-1",
    fencingToken: 7,
    traceId: "trace-1",
    actor: {},
    agentRunId: `agent-${nodeRunId}`,
    spanId: `node.start:${nodeRunId}:1`,
    workItemId: dto.workItemId,
    employeeId: dto.employeeId ?? EMPLOYEE,
    cloneId: dto.cloneId ?? null,
    inputSnapshot: dto.inputSnapshot ?? {},
    correlationId: null,
    idempotent: false,
    ...overrides,
  };
}

function makeHarness(
  opts: {
    rows?: DispatchCandidateRow[];
    start?: (
      nodeRunId: string,
      dto: StartNodeRunDto,
    ) => Promise<NodeStartHandle>;
    transport?: { dispatchAgentNode: jest.Mock };
    leaderGate?: { isLeader: boolean } | null;
    config?: { get: jest.Mock } | null;
    queryImpl?: (sql: string, params?: unknown[]) => Promise<unknown>;
  } = {},
) {
  const query = jest.fn(
    opts.queryImpl ??
      (async (_sql: string, _params?: unknown[]) => opts.rows ?? []),
  );
  const runtime = {
    start: jest.fn(
      opts.start ??
        (async (nodeRunId: string, dto: StartNodeRunDto) =>
          handleFor(nodeRunId, dto)),
    ),
  };
  const transport = opts.transport ?? {
    dispatchAgentNode: jest.fn(async () => undefined),
  };
  const service = new OrchestrationDispatchService(
    { query } as never,
    runtime as never,
    transport as never,
    (opts.leaderGate ?? null) as never,
    (opts.config ?? null) as never,
  );
  return { service, query, runtime, transport };
}

describe("OrchestrationDispatchService（单测/内存替身）", () => {
  it("候选 SQL：只取 queued + run created/running，确定排序，带 limit 参数", async () => {
    const { service, query } = makeHarness({ rows: [candidate()] });
    const result = await service.dispatchQueued(
      new Date("2026-12-15T00:00:00.000Z"),
      { limit: 2 },
    );
    expect(result.scanned).toBe(1);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain(`n."state" = 'queued'`);
    expect(sql).toContain(`r."state" IN ('created','running')`);
    expect(sql).toContain(
      'ORDER BY r."created_at" ASC, n."dedupe_key" ASC, n."id" ASC',
    );
    expect(sql).toContain("LIMIT $1::int");
    expect(sql).toContain('FROM "orchestration_edge" e');
    expect(sql).toContain('node."config" AS "nodeConfig"');
    expect(sql).not.toContain("paused");
    expect(params).toEqual([2]);
  });

  it("limit 解析：默认 50、ConfigService 可注入、override 优先、硬上限 200、非法回落", () => {
    expect(resolveOrchestrationDispatchLimit(null)).toBe(
      ORCH_DISPATCH_LIMIT_DEFAULT,
    );
    const config = {
      get: jest.fn((key: string) =>
        key === ORCH_DISPATCH_LIMIT_CONFIG_KEY ? "7" : undefined,
      ),
    };
    expect(resolveOrchestrationDispatchLimit(config as never)).toBe(7);
    expect(config.get).toHaveBeenCalledWith(ORCH_DISPATCH_LIMIT_CONFIG_KEY);
    expect(resolveOrchestrationDispatchLimit(config as never, 3)).toBe(3);
    expect(resolveOrchestrationDispatchLimit(config as never, 9999)).toBe(
      ORCH_DISPATCH_LIMIT_MAX,
    );
    expect(resolveOrchestrationDispatchLimit(config as never, 0)).toBe(
      ORCH_DISPATCH_LIMIT_DEFAULT,
    );
    expect(
      resolveOrchestrationDispatchLimit({
        get: () => "abc",
      } as never),
    ).toBe(ORCH_DISPATCH_LIMIT_DEFAULT);
    expect(
      resolveOrchestrationDispatchLimit({
        get: () => "2.5",
      } as never),
    ).toBe(ORCH_DISPATCH_LIMIT_DEFAULT);
  });

  it("ConfigService 注入的 limit 传给候选 SQL", async () => {
    const config = {
      get: jest.fn(() => "9"),
    };
    const { service, query } = makeHarness({ config });
    await service.dispatchQueued();
    expect(query.mock.calls[0][1]).toEqual([9]);
  });

  it("字段派生：snapshot workItemId / assignedEmployeeId 优先，clone/policy/snapshot 透传，不传 fencingToken", async () => {
    const snapshot = { workItemId: WORK_ITEM, context: { messageIds: ["m1"] } };
    const { service, runtime, transport } = makeHarness({
      rows: [
        candidate({
          inputSnapshot: snapshot,
          assignedEmployeeId: EMPLOYEE,
          assignedCloneId: CLONE,
          nodeConfig: {
            employeeId: OTHER_EMPLOYEE,
            policyVersion: "p4-pg",
          },
        }),
      ],
    });
    const result = await service.dispatchQueued();
    expect(runtime.start).toHaveBeenCalledWith(NODE_RUN_1, {
      workItemId: WORK_ITEM,
      employeeId: EMPLOYEE,
      cloneId: CLONE,
      policyVersion: "p4-pg",
      inputSnapshot: snapshot,
    });
    const dto = runtime.start.mock.calls[0][1] as unknown as Record<
      string,
      unknown
    >;
    expect(dto).not.toHaveProperty("fencingToken");
    expect(result.started).toHaveLength(1);
    expect(result.started[0]).toMatchObject({
      nodeRunId: NODE_RUN_1,
      workItemId: WORK_ITEM,
      employeeId: EMPLOYEE,
    });
    expect(transport.dispatchAgentNode).toHaveBeenCalledTimes(1);
    expect(transport.dispatchAgentNode).toHaveBeenCalledWith({
      nodeRunId: NODE_RUN_1,
      runId: RUN,
      nodeId: NODE_ID,
      attempt: 1,
      agentRunId: `agent-${NODE_RUN_1}`,
      workItemId: WORK_ITEM,
      employeeId: EMPLOYEE,
      cloneId: CLONE,
      ownerUserId: 991,
      budgetAllocationId: ALLOCATION,
      traceId: "trace-1",
      inputSnapshot: snapshot,
      lease: { leaseId: "lease-1", fencingToken: 7 },
      correlationId: null,
    });
  });

  it("employeeId 回退节点 config.employeeId；cloneId 缺失不传该键", async () => {
    const { service, runtime } = makeHarness({
      rows: [
        candidate({
          assignedEmployeeId: null,
          assignedCloneId: null,
          nodeConfig: { employeeId: OTHER_EMPLOYEE, policyVersion: "p4-pg" },
        }),
      ],
    });
    await service.dispatchQueued();
    expect(runtime.start).toHaveBeenCalledWith(
      NODE_RUN_1,
      expect.objectContaining({
        employeeId: OTHER_EMPLOYEE,
        policyVersion: "p4-pg",
      }),
    );
    const dto = runtime.start.mock.calls[0][1] as unknown as Record<
      string,
      unknown
    >;
    expect(dto).not.toHaveProperty("cloneId");
  });

  it("根节点回退 run.root_work_item_id；非根缺 workItemId 跳过 work_item_missing", async () => {
    const { service, runtime } = makeHarness({
      rows: [
        candidate({
          nodeRunId: NODE_RUN_1,
          dedupeKey: "root",
          inputSnapshot: {},
          hasIncomingEdge: false,
          rootWorkItemId: ROOT_WORK_ITEM,
        }),
        candidate({
          nodeRunId: NODE_RUN_2,
          dedupeKey: "child",
          inputSnapshot: {},
          hasIncomingEdge: true,
          rootWorkItemId: ROOT_WORK_ITEM,
        }),
        candidate({
          nodeRunId: NODE_RUN_3,
          dedupeKey: "bad-uuid",
          inputSnapshot: { workItemId: "not-a-uuid" },
          hasIncomingEdge: true,
          rootWorkItemId: ROOT_WORK_ITEM,
        }),
      ],
    });
    const result = await service.dispatchQueued();
    expect(result.scanned).toBe(3);
    expect(result.started).toHaveLength(1);
    expect(runtime.start).toHaveBeenCalledTimes(1);
    expect(runtime.start).toHaveBeenCalledWith(
      NODE_RUN_1,
      expect.objectContaining({ workItemId: ROOT_WORK_ITEM }),
    );
    expect(result.skipped).toEqual([
      { nodeRunId: NODE_RUN_2, reason: "work_item_missing" },
      { nodeRunId: NODE_RUN_3, reason: "work_item_missing" },
    ]);
    expect(result.failed).toEqual([]);
  });

  it("缺 employee（node_run 与 config 均无）跳过 employee_missing，零 start 调用", async () => {
    const { service, runtime, transport } = makeHarness({
      rows: [
        candidate({
          assignedEmployeeId: null,
          nodeConfig: { policyVersion: "p4-pg" },
        }),
      ],
    });
    const result = await service.dispatchQueued();
    expect(result).toMatchObject({
      scanned: 1,
      started: [],
      skipped: [{ nodeRunId: NODE_RUN_1, reason: "employee_missing" }],
      failed: [],
    });
    expect(runtime.start).not.toHaveBeenCalled();
    expect(transport.dispatchAgentNode).not.toHaveBeenCalled();
  });

  it("start 抛错隔离：四类可恢复 AppError 归 skipped，其它归 failed，批次继续", async () => {
    const ids = [
      NODE_RUN_1,
      NODE_RUN_2,
      NODE_RUN_3,
      NODE_RUN_4,
      NODE_RUN_5,
      NODE_RUN_6,
      NODE_RUN_7,
    ];
    const errors: Record<string, unknown> = {
      [NODE_RUN_2]: new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, {
        nodeRunId: NODE_RUN_2,
      }),
      [NODE_RUN_3]: new AppError(ErrorCode.ORCH_LEASE_REQUIRED, {
        nodeRunId: NODE_RUN_3,
      }),
      [NODE_RUN_4]: new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: NODE_RUN_4,
      }),
      [NODE_RUN_5]: new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "bad",
      }),
      [NODE_RUN_6]: new Error("db exploded"),
      [NODE_RUN_7]: new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        nodeRunId: NODE_RUN_7,
      }),
    };
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const { service, transport } = makeHarness({
        rows: ids.map((nodeRunId, index) =>
          candidate({ nodeRunId, dedupeKey: `nr-${index}` }),
        ),
        start: async (nodeRunId, dto) => {
          if (errors[nodeRunId]) throw errors[nodeRunId];
          return handleFor(nodeRunId, dto);
        },
      });
      const result = await service.dispatchQueued();
      expect(result.scanned).toBe(7);
      expect(result.started).toHaveLength(1);
      expect(result.started[0].nodeRunId).toBe(NODE_RUN_1);
      expect(result.skipped).toEqual([
        { nodeRunId: NODE_RUN_2, reason: "budget_required" },
        { nodeRunId: NODE_RUN_3, reason: "lease_required" },
        { nodeRunId: NODE_RUN_4, reason: "node_not_runnable" },
        { nodeRunId: NODE_RUN_5, reason: "validation_failed" },
      ]);
      expect(result.failed).toEqual([
        { nodeRunId: NODE_RUN_6, errorCode: "DISPATCH_FAILED" },
        { nodeRunId: NODE_RUN_7, errorCode: "ORCH_NODE_NOT_FOUND" },
      ]);
      expect(transport.dispatchAgentNode).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("start 抛 ORCH_BUDGET_REQUIRED 归 skipped budget_required", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const { service } = makeHarness({
        rows: [candidate({ nodeRunId: NODE_RUN_1 })],
        start: async () => {
          throw new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, {
            nodeRunId: NODE_RUN_1,
          });
        },
      });
      const result = await service.dispatchQueued();
      expect(result.skipped).toEqual([
        { nodeRunId: NODE_RUN_1, reason: "budget_required" },
      ]);
      expect(result.failed).toEqual([]);
      expect(result.started).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("start 返回 idempotent running 句柄：归 skipped idempotent_running，不调 transport", async () => {
    const { service, transport } = makeHarness({
      rows: [candidate({ nodeRunId: NODE_RUN_1 })],
      start: async (nodeRunId, dto) =>
        handleFor(nodeRunId, dto, { idempotent: true }),
    });
    const result = await service.dispatchQueued();
    expect(result).toMatchObject({
      scanned: 1,
      started: [],
      skipped: [{ nodeRunId: NODE_RUN_1, reason: "idempotent_running" }],
      failed: [],
    });
    expect(transport.dispatchAgentNode).not.toHaveBeenCalled();
  });

  it("transport 异常记入 failed，started 保留已提交句柄且不改节点终态", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const transport = {
        dispatchAgentNode: jest.fn(async () => {
          throw new Error("transport down");
        }),
      };
      const { service, runtime } = makeHarness({
        rows: [candidate({ nodeRunId: NODE_RUN_1 })],
        transport,
      });
      const result = await service.dispatchQueued();
      expect(result.started).toHaveLength(1);
      expect(result.failed).toEqual([
        { nodeRunId: NODE_RUN_1, errorCode: "TRANSPORT_FAILED" },
      ]);
      expect(transport.dispatchAgentNode).toHaveBeenCalledTimes(1);
      // 不调用 complete/cancel 等写面：只有 start 被调用。
      expect(Object.keys(runtime)).toEqual(["start"]);
      expect(runtime.start).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("未注册 transport 端口时照常完成 start，不报错", async () => {
    const runtime = {
      start: jest.fn(async (nodeRunId: string, dto: StartNodeRunDto) =>
        handleFor(nodeRunId, dto),
      ),
    };
    const bare = new OrchestrationDispatchService(
      {
        query: jest.fn(async () => [candidate({ nodeRunId: NODE_RUN_1 })]),
      } as never,
      runtime as never,
    );
    const result = await bare.dispatchQueued();
    expect(result.scanned).toBe(1);
    expect(result.started).toHaveLength(1);
    expect(result.failed).toEqual([]);
    expect(runtime.start).toHaveBeenCalledTimes(1);
  });

  it("cron 入口：非 leader 短路；leader 异常由 guardedCron 吞掉", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const nonLeader = makeHarness({
        leaderGate: { isLeader: false },
        rows: [candidate()],
      });
      await nonLeader.service.handleDispatchCron();
      expect(nonLeader.query).not.toHaveBeenCalled();

      const failing = makeHarness({
        leaderGate: { isLeader: true },
        queryImpl: async () => {
          throw new Error("db down");
        },
      });
      await expect(
        failing.service.handleDispatchCron(),
      ).resolves.toBeUndefined();
      expect(failing.query).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
