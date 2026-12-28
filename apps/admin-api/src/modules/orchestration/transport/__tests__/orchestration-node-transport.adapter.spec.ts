import { ErrorCode } from "../../../../common/errors/error-codes";
import type { OrchestrationDispatchAgentNodeInput } from "../../dispatch/orchestration-dispatch.port";
import { OrchestrationNodeTransportAdapter } from "../orchestration-node-transport.adapter";

/**
 * P4-D 传输适配器单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 真 PG/真队列的接线由 `test/orchestration-transport.e2e-spec.ts` 覆盖；这里只钉
 * **分支语义**：幂等早退、fail-closed 的三条拒绝、条件绑定落败后的孤儿清理、
 * 以及 S = 授权快照 ∩ 版本能力集的收窄。
 */
const AGENT_RUN_ID = "11111111-1111-1111-1111-111111111111";
const NODE_RUN_ID = "55555555-5555-5555-5555-555555555555";
const RUN_ID = "66666666-6666-6666-6666-666666666666";
const NODE_ID = "77777777-7777-7777-7777-777777777777";
const EMPLOYEE_ID = "88888888-8888-8888-8888-888888888888";
const VERSION_ID = "99999999-9999-9999-9999-999999999999";
const WORK_ITEM_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const SESSION_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const THREAD_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";

interface HarnessOptions {
  agentRun?: Record<string, unknown> | null;
  employee?: Record<string, unknown> | null;
  version?: Record<string, unknown> | null;
  /** `employee_node.grant_snapshot`（快照里没有 grant 时才查）。 */
  grantSnapshot?: unknown;
  /** 条件绑定是否命中（false = 已有 worker 赢）。 */
  bindWins?: boolean;
  threadFails?: boolean;
  /** 节点定义的 node_type（P4-D T2 起端口按它分流；缺省 agent_run）。 */
  nodeType?: string;
  nodeConfig?: Record<string, unknown> | null;
  /** P0-1：`orchestration_run.context_snapshot`（run 层指令来源）。 */
  runContextSnapshot?: Record<string, unknown>;
  /** P0-1：本节点入边前驱的 result 行（每前驱最新 attempt）。 */
  upstreamResults?: Array<Record<string, unknown>>;
}

function makeHarness(options: HarnessOptions = {}) {
  const writes: string[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const w = sql.replace(/\s+/g, " ").trim();
    writes.push(w.slice(0, 70));
    // P0-1：run 上下文快照 / 入边前驱结果。两条都必须排在最前面——run 快照的
    // SQL 里含子查询 `FROM "orchestration_node_run"`，会被下面的
    // `FROM "orchestration_node"` 分支误命中。
    if (w.includes('FROM "orchestration_run"')) {
      return [{ contextSnapshot: options.runContextSnapshot ?? {} }];
    }
    if (w.includes('FROM "orchestration_edge"')) {
      return options.upstreamResults ?? [];
    }
    if (w.includes('FROM "orchestration_node"')) {
      return [
        {
          nodeType: options.nodeType ?? "agent_run",
          config: options.nodeConfig ?? {},
          nodeKey: "n1",
        },
      ];
    }
    if (w.includes('FROM "agent_run"')) {
      return options.agentRun === undefined
        ? [{ ...baseAgentRun() }]
        : options.agentRun
          ? [{ ...options.agentRun }]
          : [];
    }
    if (w.includes('FROM "employee"')) {
      return options.employee === undefined
        ? [{ ...baseEmployee() }]
        : options.employee
          ? [{ ...options.employee }]
          : [];
    }
    if (w.includes("employee_version")) {
      return options.version === undefined
        ? [{ ...baseVersion() }]
        : options.version
          ? [{ ...options.version }]
          : [];
    }
    if (w.includes('FROM "employee_node"')) {
      return options.grantSnapshot === undefined
        ? []
        : [{ grantSnapshot: options.grantSnapshot }];
    }
    if (w.includes('UPDATE "agent_run"')) {
      return options.bindWins === false ? [] : [{ id: params[0] }];
    }
    throw new Error(`fake db: 未覆盖的 SQL → ${w.slice(0, 120)}`);
  });

  const sessions = {
    create: jest.fn(async (input: Record<string, unknown>) => ({
      id: SESSION_ID,
      ...input,
    })),
    finish: jest.fn(async () => undefined),
  };
  const threads = {
    createForSession: jest.fn(async () => {
      if (options.threadFails) throw new Error("thread anchor exploded");
      return { id: THREAD_ID };
    }),
    close: jest.fn(async () => true),
  };
  const events = {
    sendMessageAndResume: jest.fn(
      async (_sessionId: string, _message: Record<string, unknown>) => ({
        sessionId: SESSION_ID,
        status: "pending",
        stepSeq: 1,
        action: "enqueued",
      }),
    ),
  };
  const completion = { failTransport: jest.fn(async () => ({ won: true })) };
  // P4-D T2：端口新增 script/sop 分流，T1 用例只断言 agent 分支不被误用。
  const scriptSop = { dispatchTaskNode: jest.fn(async () => undefined) };

  const adapter = new OrchestrationNodeTransportAdapter(
    { query } as never,
    sessions as never,
    threads as never,
    events as never,
    completion as never,
    scriptSop as never,
  );
  return {
    adapter,
    sessions,
    threads,
    events,
    completion,
    scriptSop,
    writes,
    query,
  };
}

function baseAgentRun(): Record<string, unknown> {
  return {
    id: AGENT_RUN_ID,
    nodeRunId: NODE_RUN_ID,
    state: "running",
    sessionId: null,
    cloneId: null,
    inputSnapshot: {},
  };
}

function baseEmployee(): Record<string, unknown> {
  return {
    id: EMPLOYEE_ID,
    name: "编排员工",
    projectId: null,
    currentVersionId: VERSION_ID,
    status: "published",
  };
}

function baseVersion(): Record<string, unknown> {
  return {
    versionId: VERSION_ID,
    capabilitySet: ["notify.send", "task.read"],
    personaPrompt: null,
    status: "published",
  };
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
    workItemId: WORK_ITEM_ID,
    employeeId: EMPLOYEE_ID,
    cloneId: null,
    ownerUserId: null,
    budgetAllocationId: null,
    traceId: "trace-1",
    inputSnapshot: { employeeId: EMPLOYEE_ID, instruction: "开始吧" },
    lease: { leaseId: "lease-1", fencingToken: 7 },
    correlationId: null,
    ...overrides,
  };
}

describe("OrchestrationNodeTransportAdapter", () => {
  it("正常路径：建 session + thread + 条件绑定 + 入队（指令进 step）", async () => {
    const h = makeHarness();
    await h.adapter.dispatchAgentNode(portInput());

    expect(h.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "employee_run",
        triggerSource: "orchestration:agent_node",
        createdBy: "system:orchestration",
        context: expect.objectContaining({
          employeeId: EMPLOYEE_ID,
          versionId: VERSION_ID,
          instruction: "开始吧",
          nodeRunId: NODE_RUN_ID,
          runId: RUN_ID,
          attempt: 1,
        }),
      }),
    );
    expect(h.threads.createForSession).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: EMPLOYEE_ID,
        employeeVersionId: VERSION_ID,
        sessionId: SESSION_ID,
        principalKind: "system",
        sessionResourceScope: "global",
      }),
    );
    expect(h.events.sendMessageAndResume).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ content: "开始吧", mode: "followup" }),
    );
    expect(h.completion.failTransport).not.toHaveBeenCalled();
  });

  it("agent_run 已绑定会话 ⇒ 幂等早退：不建 session/thread，不入队", async () => {
    const h = makeHarness({
      agentRun: {
        ...baseAgentRun(),
        sessionId: "dddddddd-dddd-dddd-dddd-dddddddddddd",
      },
    });
    await h.adapter.dispatchAgentNode(portInput());
    expect(h.sessions.create).not.toHaveBeenCalled();
    expect(h.threads.createForSession).not.toHaveBeenCalled();
    expect(h.events.sendMessageAndResume).not.toHaveBeenCalled();
  });

  it("agent_run 已终态 ⇒ 不重开会话（交给对账）", async () => {
    const h = makeHarness({
      agentRun: { ...baseAgentRun(), state: "succeeded" },
    });
    await h.adapter.dispatchAgentNode(portInput());
    expect(h.sessions.create).not.toHaveBeenCalled();
    expect(h.events.sendMessageAndResume).not.toHaveBeenCalled();
  });

  it("agent_run 不存在 ⇒ ORCH_NODE_NOT_RUNNABLE，零会话", async () => {
    const h = makeHarness({ agentRun: null });
    await expect(
      h.adapter.dispatchAgentNode(portInput()),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
    });
    expect(h.sessions.create).not.toHaveBeenCalled();
  });

  it("clone 节点 ⇒ fail-closed：先收敛 failed 再抛（不绕过主体模型）", async () => {
    const h = makeHarness();
    await expect(
      h.adapter.dispatchAgentNode(
        portInput({ cloneId: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee" }),
      ),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
    expect(h.completion.failTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeRunId: NODE_RUN_ID,
        errorCode: "TRANSPORT_SETUP_FAILED",
        reason: "clone_node_pending_slice3",
      }),
    );
    expect(h.sessions.create).not.toHaveBeenCalled();
  });

  it("personal 节点（ownerUserId 非空）⇒ fail-closed", async () => {
    const h = makeHarness();
    await expect(
      h.adapter.dispatchAgentNode(portInput({ ownerUserId: 991 })),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
    expect(h.completion.failTransport).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "personal_node_pending_slice1" }),
    );
    expect(h.sessions.create).not.toHaveBeenCalled();
  });

  it("员工未发布 ⇒ fail-closed（不开一场无权属的会话）", async () => {
    const h = makeHarness({ employee: { ...baseEmployee(), status: "draft" } });
    await expect(
      h.adapter.dispatchAgentNode(portInput()),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
    });
    expect(h.sessions.create).not.toHaveBeenCalled();
    expect(h.completion.failTransport).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "employee_not_published" }),
    );
  });

  it("条件绑定落败（已有 worker 赢）⇒ 清理孤儿 session/thread，不入队", async () => {
    const h = makeHarness({ bindWins: false });
    await h.adapter.dispatchAgentNode(portInput());
    expect(h.sessions.finish).toHaveBeenCalledWith(
      SESSION_ID,
      "failed",
      expect.objectContaining({
        errorMessage: expect.stringContaining("条件绑定落败"),
      }),
    );
    expect(h.threads.close).toHaveBeenCalledWith(THREAD_ID);
    expect(h.events.sendMessageAndResume).not.toHaveBeenCalled();
  });

  it("thread 锚点创建失败 ⇒ fail-closed：会话置 failed、不建 job、向上抛", async () => {
    const h = makeHarness({ threadFails: true });
    await expect(h.adapter.dispatchAgentNode(portInput())).rejects.toThrow(
      /thread anchor exploded/,
    );
    expect(h.sessions.finish).toHaveBeenCalledWith(
      SESSION_ID,
      "failed",
      expect.objectContaining({
        errorMessage: expect.stringContaining("会话锚点创建失败"),
      }),
    );
    expect(h.events.sendMessageAndResume).not.toHaveBeenCalled();
    expect(h.completion.failTransport).toHaveBeenCalled();
  });

  it("S = 授权快照 ∩ 版本能力集：快照里的越界键被丢掉", async () => {
    const h = makeHarness({
      grantSnapshot: {
        capability_subset: ["notify.send", "deploy.application"],
      },
    });
    await h.adapter.dispatchAgentNode(portInput());
    expect(h.threads.createForSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionCapabilities: ["notify.send"] }),
    );
  });

  it("授权快照畸形 ⇒ 空会话集（fail-closed，绝不升格为全部能力）", async () => {
    const h = makeHarness({
      grantSnapshot: { capability_subset: "notify.send" },
    });
    await h.adapter.dispatchAgentNode(portInput());
    expect(h.threads.createForSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionCapabilities: [] }),
    );
  });

  it("没有授权快照 ⇒ 不收窄（S = 版本能力集）", async () => {
    const h = makeHarness();
    await h.adapter.dispatchAgentNode(portInput());
    expect(h.threads.createForSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionCapabilities: ["notify.send", "task.read"],
      }),
    );
  });

  it("快照里的 instruction 优先于兜底文案，且 projectId 决定资源区间", async () => {
    const h = makeHarness({
      employee: {
        ...baseEmployee(),
        projectId: "ffffffff-ffff-ffff-ffff-ffffffffffff",
      },
    });
    await h.adapter.dispatchAgentNode(
      portInput({
        inputSnapshot: { employeeId: EMPLOYEE_ID, goal: "整理日报" },
      }),
    );
    expect(h.threads.createForSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionResourceScope: "project:ffffffff-ffff-ffff-ffff-ffffffffffff",
      }),
    );
    expect(h.events.sendMessageAndResume).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ content: "整理日报" }),
    );
  });

  it("P0-1：run 上下文快照的指令进会话提示，来源标注一并进会话快照", async () => {
    const h = makeHarness({
      runContextSnapshot: { instruction: "核对昨天的对账差异" },
    });
    await h.adapter.dispatchAgentNode(
      portInput({ inputSnapshot: { employeeId: EMPLOYEE_ID } }),
    );

    expect(h.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          instruction: "核对昨天的对账差异",
          instructionSources: ["runContextSnapshot.instruction"],
        }),
      }),
    );
    expect(h.events.sendMessageAndResume).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ content: "核对昨天的对账差异" }),
    );
  });

  it("P0-1：委派写的 handoffNote 进提示（不再是兜底文案）", async () => {
    const h = makeHarness({
      runContextSnapshot: {
        handoffNote: "差异集中在 3 号仓。",
        expectedOutcome: "一份差异清单",
      },
    });
    await h.adapter.dispatchAgentNode(
      portInput({ inputSnapshot: { employeeId: EMPLOYEE_ID } }),
    );
    expect(h.events.sendMessageAndResume).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({
        content: expect.stringContaining("差异集中在 3 号仓。"),
      }),
    );
  });

  it("P0-1：入边前驱结论进提示，且只取结论字段（不 dump result 全文）", async () => {
    const h = makeHarness({
      upstreamResults: [
        {
          nodeId: "12341234-1234-1234-1234-123412341234",
          nodeKey: "collect",
          result: { summary: "今日新增 12 张工单。", notes: "y".repeat(5000) },
        },
      ],
    });
    await h.adapter.dispatchAgentNode(
      portInput({ inputSnapshot: { employeeId: EMPLOYEE_ID } }),
    );
    const [sessionId, message] = h.events.sendMessageAndResume.mock.calls[0];
    expect(sessionId).toBe(SESSION_ID);
    const content = String(message.content ?? "");
    expect(content).toContain("今日新增 12 张工单。");
    expect(content).not.toContain("y".repeat(50));
    expect(h.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          instructionSources: ["upstream:collect"],
        }),
      }),
    );
  });

  it("P0-1：四层全空时明确落兜底文案（带 nodeId）并标注 default", async () => {
    const h = makeHarness({ nodeConfig: { employeeId: EMPLOYEE_ID } });
    await h.adapter.dispatchAgentNode(
      portInput({ inputSnapshot: { employeeId: EMPLOYEE_ID } }),
    );
    expect(h.events.sendMessageAndResume).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({
        content: expect.stringContaining(`node=${NODE_ID}`),
      }),
    );
    expect(h.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({ instructionSources: ["default"] }),
      }),
    );
  });

  it("fail-closed 的收敛本身失败时不吞错：仍然抛 ORCH_NODE_NOT_RUNNABLE", async () => {
    const h = makeHarness({ employee: null });
    h.completion.failTransport.mockRejectedValueOnce(new Error("db down"));
    await expect(
      h.adapter.dispatchAgentNode(portInput()),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
    });
  });

  it("分流：script/sop 节点交给 Task 传输，不建会话、不入队", async () => {
    const h = makeHarness({ nodeType: "script" });
    await h.adapter.dispatchAgentNode(portInput());
    expect(h.scriptSop.dispatchTaskNode).toHaveBeenCalledWith(
      expect.objectContaining({ nodeRunId: NODE_RUN_ID, attempt: 1 }),
      expect.objectContaining({ nodeType: "script" }),
    );
    expect(h.sessions.create).not.toHaveBeenCalled();
    expect(h.events.sendMessageAndResume).not.toHaveBeenCalled();
  });

  it("分流：未知类型 fail-closed（抛错但零写入，节点终态不动）", async () => {
    const h = makeHarness({ nodeType: "human_approval" });
    await expect(
      h.adapter.dispatchAgentNode(portInput()),
    ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE });
    expect(h.sessions.create).not.toHaveBeenCalled();
    expect(h.scriptSop.dispatchTaskNode).not.toHaveBeenCalled();
    expect(h.completion.failTransport).not.toHaveBeenCalled();
  });
});
