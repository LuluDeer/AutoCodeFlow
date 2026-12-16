import { ErrorCode } from "../../../../common/errors/error-codes";
import type { OrchestrationDispatchAgentNodeInput } from "../../dispatch/orchestration-dispatch.port";
import {
  ORCH_TASK_ERROR_CODES,
  ORCH_TASK_PARAMS_KEY,
} from "../script-sop-support.util";
import {
  ScriptSopTransportAdapter,
  type OrchestrationNodeRoute,
} from "../script-sop-transport.adapter";

/**
 * P4-D T2 · script/sop 传输适配器单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 这里只钉**分支语义**：锚点复用 / 在途幂等 / 声明的任务缺失 fail-closed /
 * 触发上下文与参数形状 / personal 闸 403 后节点收敛 failed / 终态与 attempt
 * 不匹配的早退。真 PG + 真 Nest + 真队列的行为由
 * `test/orchestration-transport-script.e2e-spec.ts` 覆盖。
 */
const NODE_RUN_ID = "55555555-5555-5555-5555-555555555555";
const RUN_ID = "66666666-6666-6666-6666-666666666666";
const NODE_ID = "77777777-7777-7777-7777-777777777777";
const AGENT_RUN_ID = "11111111-1111-1111-1111-111111111111";
const TASK_ID = "12121212-1212-1212-1212-121212121212";
const CREATED_TASK_ID = "13131313-1313-1313-1313-131313131313";
const MISSING_TASK_ID = "14141414-1414-1414-1414-141414141414";
/** correlation_id 是 uuid 列：trace_id 必须是 UUID 形状才会被继承。 */
const TRACE_ID = "15151515-1515-4515-8515-151515151515";

interface HarnessOptions {
  nodeRunState?: string;
  nodeRunAttempt?: number;
  ownerUserId?: number | null;
  /** `node_run.input_snapshot`（锚点就在这里）。 */
  inputSnapshot?: Record<string, unknown>;
  /** `node_run.assigned_employee_id` 之类的其它列不在本切片的判定面内。 */
  routeConfig?: Record<string, unknown>;
  routeNodeType?: string;
  /** 已有 Task（config.taskId / 锚点指向的那一条）；null = 不存在。 */
  existingTask?: Record<string, unknown> | null;
  /** 已有在途执行（同 taskId + nodeRunId + attempt）。 */
  inflight?: boolean;
  /** `tasks.create` 是否抛错（模拟名字唯一索引冲突）。 */
  createFails?: boolean;
  /** 按名字能找回已被别人建好的同一行。 */
  taskByName?: Record<string, unknown> | null;
  /** `tasks.trigger` 的失败（如 personal 节点 403）。 */
  triggerError?: Error | null;
}

function baseTask(overrides: Record<string, unknown> = {}) {
  return {
    id: TASK_ID,
    name: "既有脚本任务",
    status: "paused",
    ownerUserId: null,
    executorId: null,
    params: { region: "cn" },
    runtime: "python",
    entrypoint: "main.py",
    timeout: 60,
    maxRetry: 1,
    ...overrides,
  };
}

function makeHarness(options: HarnessOptions = {}) {
  const writes: string[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const w = sql.replace(/\s+/g, " ").trim();
    writes.push(w.slice(0, 70));
    if (w.includes('FROM "orchestration_node_run"')) {
      return [
        {
          id: NODE_RUN_ID,
          runId: RUN_ID,
          nodeId: NODE_ID,
          state: options.nodeRunState ?? "running",
          attempt: options.nodeRunAttempt ?? 1,
          ownerUserId: options.ownerUserId ?? null,
          inputSnapshot: options.inputSnapshot ?? {},
        },
      ];
    }
    if (w.includes('FROM "tasks"') && w.includes('"name" = $1')) {
      return options.taskByName ? [{ ...options.taskByName }] : [];
    }
    if (w.includes('FROM "tasks"')) {
      return options.existingTask === null
        ? []
        : [{ ...baseTask(options.existingTask ?? {}) }];
    }
    if (w.includes('FROM "task_executions"')) {
      return options.inflight ? [{ id: "exec-1" }] : [];
    }
    if (w.includes('UPDATE "orchestration_node_run"')) {
      return [{ id: params[0] }];
    }
    if (w.includes('UPDATE "agent_run"')) {
      return [{ id: params[0] }];
    }
    throw new Error(`fake db: 未覆盖的 SQL → ${w.slice(0, 120)}`);
  });

  const tasks = {
    create: jest.fn(async (dto: Record<string, unknown>) => {
      if (options.createFails) {
        const err = new Error("duplicate key value violates unique constraint");
        (err as unknown as { errorCode?: string }).errorCode =
          "TASK_NAME_UNAVAILABLE";
        throw err;
      }
      return { id: CREATED_TASK_ID, ...dto };
    }),
    trigger: jest.fn(
      async (
        _taskId: string,
        _dto: { params?: Record<string, unknown> },
        _user?: unknown,
        _triggerType?: unknown,
        _triggerContext?: unknown,
      ) => {
        if (options.triggerError) throw options.triggerError;
        return { id: "exec-1" };
      },
    ),
  };
  const completion = {
    failTransport: jest.fn(async () => ({ won: true })),
  };

  const adapter = new ScriptSopTransportAdapter(
    { query } as never,
    tasks as never,
    completion as never,
  );
  const route: OrchestrationNodeRoute = {
    nodeType: options.routeNodeType ?? "script",
    config: options.routeConfig ?? {},
    nodeKey: "onboard",
  };
  return { adapter, tasks, completion, route, writes, query };
}

function portInput(
  overrides: Partial<OrchestrationDispatchAgentNodeInput> = {},
): OrchestrationDispatchAgentNodeInput {
  return {
    nodeRunId: NODE_RUN_ID,
    runId: RUN_ID,
    nodeId: NODE_ID,
    attempt: 1,
    agentRunId: AGENT_RUN_ID,
    workItemId: "99999999-9999-9999-9999-999999999999",
    employeeId: "88888888-8888-8888-8888-888888888888",
    cloneId: null,
    ownerUserId: null,
    budgetAllocationId: null,
    traceId: TRACE_ID,
    inputSnapshot: {},
    lease: { leaseId: "lease-1", fencingToken: 7 },
    correlationId: null,
    ...overrides,
  };
}

describe("ScriptSopTransportAdapter", () => {
  it("没有锚点也没有 config.taskId ⇒ 建 1 个 Task + 写两处锚点 + 触发 1 次执行", async () => {
    const h = makeHarness({ ownerUserId: 42 });
    await h.adapter.dispatchTaskNode(portInput({ ownerUserId: 42 }), h.route);

    expect(h.tasks.create).toHaveBeenCalledTimes(1);
    expect(h.tasks.create).toHaveBeenCalledWith(
      expect.objectContaining({ triggerType: "manual", status: "paused" }),
      { id: 42 },
    );
    // 锚点：node_run（跨 attempt）+ agent_run（本 attempt）各写一次
    const anchorWrites = h.query.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => sql.includes("jsonb_build_object"));
    expect(anchorWrites).toHaveLength(2);
    expect(anchorWrites[0]).toContain('UPDATE "orchestration_node_run"');
    expect(anchorWrites[1]).toContain('UPDATE "agent_run"');
    expect(h.tasks.trigger).toHaveBeenCalledTimes(1);
  });

  it("触发入参：system 来源 + correlationId=run.trace_id + _orchestration 谱系 + 任务默认参数保留", async () => {
    const h = makeHarness({ existingTask: { id: TASK_ID } });
    await h.adapter.dispatchTaskNode(
      portInput({ inputSnapshot: { taskId: TASK_ID } }),
      h.route,
    );

    expect(h.tasks.create).not.toHaveBeenCalled();
    const [taskId, dto, user, triggerType, triggerContext] =
      h.tasks.trigger.mock.calls[0];
    expect(taskId).toBe(TASK_ID);
    expect(triggerType).toBeUndefined();
    expect(user).toBeNull();
    expect(triggerContext).toEqual({
      source: "system",
      actorType: "orchestration_node",
      actorId: NODE_RUN_ID,
      actorLabel: "orchestration:node_run",
      client: "internal",
      correlationId: TRACE_ID,
    });
    expect(dto.params).toMatchObject({
      region: "cn",
      _dagRunId: RUN_ID,
    });
    expect(dto.params[ORCH_TASK_PARAMS_KEY]).toEqual({
      runId: RUN_ID,
      nodeRunId: NODE_RUN_ID,
      nodeId: NODE_ID,
      attempt: 1,
      traceId: TRACE_ID,
    });
  });

  it("锚点已存在 ⇒ 复用同一 Task：不 create、不再写锚点、只触发", async () => {
    const h = makeHarness({
      inputSnapshot: { taskId: TASK_ID },
      existingTask: { id: TASK_ID },
    });
    await h.adapter.dispatchTaskNode(portInput(), h.route);
    expect(h.tasks.create).not.toHaveBeenCalled();
    expect(h.tasks.trigger).toHaveBeenCalledTimes(1);
  });

  it("同 (taskId,nodeRunId,attempt) 已有在途执行 ⇒ 零新增（幂等）", async () => {
    const h = makeHarness({
      inputSnapshot: { taskId: TASK_ID },
      existingTask: { id: TASK_ID },
      inflight: true,
    });
    await h.adapter.dispatchTaskNode(portInput(), h.route);
    expect(h.tasks.create).not.toHaveBeenCalled();
    expect(h.tasks.trigger).not.toHaveBeenCalled();
  });

  it("config.taskId 指向不存在的任务 ⇒ fail-closed 收敛 failed，且不新建替身", async () => {
    const h = makeHarness({
      existingTask: null,
      routeConfig: { taskId: MISSING_TASK_ID },
    });
    await expect(
      h.adapter.dispatchTaskNode(portInput(), h.route),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
    expect(h.tasks.create).not.toHaveBeenCalled();
    expect(h.completion.failTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeRunId: NODE_RUN_ID,
        errorCode: ORCH_TASK_ERROR_CODES.taskSetupFailed,
        reason: "orchestration_task_missing",
        fencingToken: 7,
      }),
    );
  });

  it("config.taskId 形状非法 ⇒ fail-closed（脏 uuid 不查库）", async () => {
    const h = makeHarness({ routeConfig: { taskId: "not-a-uuid" } });
    await expect(
      h.adapter.dispatchTaskNode(portInput(), h.route),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
    expect(h.tasks.create).not.toHaveBeenCalled();
    expect(h.completion.failTransport).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "orchestration_task_id_invalid" }),
    );
  });

  it("personal 闸 403 ⇒ 节点收敛 failed（不是 skipped），原错误上抛", async () => {
    const err = new Error("任务不能派发到他人在个人节点上执行");
    (err as unknown as { errorCode?: string }).errorCode =
      "PERSONAL_NODE_TASK_FORBIDDEN";
    const h = makeHarness({
      existingTask: { id: TASK_ID },
      inputSnapshot: { taskId: TASK_ID },
      triggerError: err,
    });
    await expect(
      h.adapter.dispatchTaskNode(portInput({ ownerUserId: 991 }), h.route),
    ).rejects.toMatchObject({ errorCode: "PERSONAL_NODE_TASK_FORBIDDEN" });
    expect(h.completion.failTransport).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "personal_node_task_forbidden" }),
    );
  });

  it("节点已终态 ⇒ 零写入零触发", async () => {
    const h = makeHarness({ nodeRunState: "succeeded" });
    await h.adapter.dispatchTaskNode(portInput(), h.route);
    expect(h.tasks.create).not.toHaveBeenCalled();
    expect(h.tasks.trigger).not.toHaveBeenCalled();
    expect(h.completion.failTransport).not.toHaveBeenCalled();
  });

  it("旧 attempt 的句柄 ⇒ 抛 attempt_mismatch，零写入", async () => {
    const h = makeHarness({ nodeRunAttempt: 2 });
    await expect(
      h.adapter.dispatchTaskNode(portInput({ attempt: 1 }), h.route),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "attempt_mismatch" }),
    });
    expect(h.tasks.create).not.toHaveBeenCalled();
  });

  it("create 撞名字唯一索引 ⇒ 按名字复用同一行（自愈，不判死）", async () => {
    const h = makeHarness({
      createFails: true,
      taskByName: { id: TASK_ID },
    });
    await h.adapter.dispatchTaskNode(portInput(), h.route);
    expect(h.tasks.create).toHaveBeenCalledTimes(1);
    expect(h.tasks.trigger).toHaveBeenCalledTimes(1);
    expect(h.completion.failTransport).not.toHaveBeenCalled();
  });
});
