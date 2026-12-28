/**
 * W3-3 · AgentSubagentService 单测（内存替身，不连 PG/Redis）。
 *
 * 钉住安全不变量：
 *  ① 父子归属：control 只允许操作挂在当前父会话下的子会话，跨树拒绝；
 *  ② 嵌套深度封顶 2 层，第三层拒绝；
 *  ③ 终态父会话不能再派生；
 *  ④ 派生 / 追加指令复用既有消息入口（stream.sendMessageAndResume），
 *     不直写 run()；子会话继承父会话 createdBy / scope / 预算快照。
 */
import { ErrorCode } from "../../../../common/errors/error-codes";
import { UserRole } from "../../../users/entities/user.entity";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AgentSubagentService } from "../agent-subagent.service";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentEventStreamService } from "../../runtime/agent-event-stream.service";
import type { AgentSession } from "../../entities/agent-session.entity";

const OWNER = {
  id: 11,
  username: "u1",
  email: "u1@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    status: "pending",
    kind: "chat",
    title: "parent",
    parentSessionId: null,
    createdBy: "user:11",
    budgetJson: {
      maxSteps: 20,
      maxTokens: 120_000,
      wallClockMs: 600_000,
      maxToolCalls: 40,
    },
    scopeJson: { tasks: [], applications: [] },
    totalSteps: 0,
    totalToolCalls: 0,
    totalTokensIn: 0,
    totalTokensOut: 0,
    waitingFor: null,
    subagentTimeoutAt: null,
    summary: null,
    createdAt: new Date(),
    ...overrides,
  } as AgentSession;
}

function buildSvc(
  sessions: Record<string, unknown>,
  stream: Record<string, unknown>,
  config?: Record<string, unknown> | null,
) {
  const withDefaults = {
    findChildren: jest.fn(async () => []),
    ...sessions,
  };
  return new AgentSubagentService(
    withDefaults as unknown as AgentSessionService,
    stream as unknown as AgentEventStreamService,
    config as never,
  );
}

describe("AgentSubagentService · spawn", () => {
  it("派生成功：子会话挂父会话、继承 owner/scope/预算，首条任务走消息入口", async () => {
    const parent = makeSession();
    const child = makeSession({
      id: "22222222-2222-4111-8222-222222222222",
      parentSessionId: parent.id,
    });
    const sessions = {
      requireById: jest.fn(async () => parent),
      findById: jest.fn(async () => null),
      create: jest.fn(async (_input: Record<string, unknown>) => child),
    };
    const stream = {
      sendMessageAndResume: jest.fn(async () => ({
        sessionId: child.id,
        status: "pending",
        stepSeq: 1,
        action: "enqueued",
      })),
    };
    const svc = buildSvc(sessions, stream);

    const out = await svc.spawn(parent.id, { task: "调研一下定时任务" }, OWNER);

    expect(sessions.create).toHaveBeenCalledTimes(1);
    const payload = sessions.create.mock.calls[0][0] as Record<string, any>;
    expect(payload.parentSessionId).toBe(parent.id);
    expect(payload.createdBy).toBe(parent.createdBy);
    expect(payload.scope).toEqual(parent.scopeJson);
    expect(payload.budget).toEqual(parent.budgetJson);
    expect(payload.context.instruction).toBe("调研一下定时任务");
    expect(stream.sendMessageAndResume).toHaveBeenCalledWith(child.id, {
      content: "调研一下定时任务",
      actor: `agent:${parent.id}`,
      viewer: undefined,
    });
    expect(out).toEqual({
      childSessionId: child.id,
      status: child.status,
      kind: child.kind,
    });
  });

  it("任务指令为空拒绝", async () => {
    const sessions = { requireById: jest.fn(async () => makeSession()) };
    const svc = buildSvc(sessions, {});
    await expect(svc.spawn("x", { task: "   " }, OWNER)).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
    });
  });

  it("终态父会话拒绝派生", async () => {
    const parent = makeSession({ status: "succeeded" });
    const sessions = { requireById: jest.fn(async () => parent) };
    const svc = buildSvc(sessions, {});
    await expect(
      svc.spawn(parent.id, { task: "t" }, OWNER),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
    });
  });

  it("嵌套深度达上限（第 2 层）拒绝再派生", async () => {
    const grandchild = makeSession({ id: "g", parentSessionId: "p1" });
    const p1 = makeSession({ id: "p1", parentSessionId: "p2" });
    const p2 = makeSession({ id: "p2", parentSessionId: null });
    const sessions = {
      requireById: jest.fn(async () => grandchild),
      findById: jest.fn(async (id: string) =>
        id === "g" ? grandchild : id === "p1" ? p1 : p2,
      ),
    };
    const svc = buildSvc(sessions, {});
    await expect(
      svc.spawn(grandchild.id, { task: "t" }, OWNER),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
    });
  });

  it("非本人会话派生拒绝（404，不泄露存在性）", async () => {
    const parent = makeSession({ createdBy: "user:99" });
    const sessions = { requireById: jest.fn(async () => parent) };
    const svc = buildSvc(sessions, {});
    await expect(
      svc.spawn(parent.id, { task: "t" }, OWNER),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.AGENT_SESSION_NOT_FOUND,
    });
  });
});

describe("AgentSubagentService · control 归属隔离", () => {
  const parentId = "11111111-1111-4111-8111-111111111111";
  const otherId = "99999999-9999-4111-8999-999999999999";

  it("status：跨父会话的子代理不可见（404），不读其内容", async () => {
    const child = makeSession({ id: otherId, parentSessionId: "other-parent" });
    const sessions = { requireById: jest.fn(async () => child) };
    const stream = { sendMessageAndResume: jest.fn(), requestAbort: jest.fn() };
    const svc = buildSvc(sessions, stream);

    await expect(
      svc.getStatus(otherId, undefined, parentId),
    ).rejects.toMatchObject({ errorCode: ErrorCode.AGENT_SESSION_NOT_FOUND });
    expect(stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(stream.requestAbort).not.toHaveBeenCalled();
  });

  it("send_message：跨树拒绝", async () => {
    const child = makeSession({ id: otherId, parentSessionId: "other" });
    const sessions = { requireById: jest.fn(async () => child) };
    const stream = { sendMessageAndResume: jest.fn() };
    const svc = buildSvc(sessions, stream);
    await expect(
      svc.sendInstruction(otherId, "继续", undefined, parentId),
    ).rejects.toMatchObject({ errorCode: ErrorCode.AGENT_SESSION_NOT_FOUND });
    expect(stream.sendMessageAndResume).not.toHaveBeenCalled();
  });

  it("stop：跨树拒绝", async () => {
    const child = makeSession({ id: otherId, parentSessionId: "other" });
    const sessions = { requireById: jest.fn(async () => child) };
    const stream = { requestAbort: jest.fn() };
    const svc = buildSvc(sessions, stream);
    await expect(svc.stop(otherId, undefined, parentId)).rejects.toMatchObject({
      errorCode: ErrorCode.AGENT_SESSION_NOT_FOUND,
    });
    expect(stream.requestAbort).not.toHaveBeenCalled();
  });

  it("read_result：跨树拒绝", async () => {
    const child = makeSession({ id: otherId, parentSessionId: "other" });
    const sessions = {
      requireById: jest.fn(async () => child),
      listSteps: jest.fn(),
    };
    const svc = buildSvc(sessions, {});
    await expect(
      svc.readResult(otherId, undefined, parentId),
    ).rejects.toMatchObject({ errorCode: ErrorCode.AGENT_SESSION_NOT_FOUND });
  });

  it("同父子代理 send_message 走既有消息入口", async () => {
    const child = makeSession({
      id: otherId,
      parentSessionId: parentId,
      status: "running",
    });
    const sessions = { requireById: jest.fn(async () => child) };
    const stream = {
      sendMessageAndResume: jest.fn(async () => ({
        sessionId: child.id,
        status: "running",
        stepSeq: 3,
        action: "steered",
      })),
    };
    const svc = buildSvc(sessions, stream);
    const out = await svc.sendInstruction(
      child.id,
      "继续",
      undefined,
      parentId,
    );
    expect(stream.sendMessageAndResume).toHaveBeenCalledWith(child.id, {
      content: "继续",
      actor: `agent:${parentId}`,
      viewer: undefined,
    });
    expect(out.action).toBe("steered");
  });

  it("read_result 返回最后一条 assistant 步与摘要", async () => {
    const child = makeSession({
      id: otherId,
      parentSessionId: parentId,
      summary: "完成",
    });
    const sessions = {
      requireById: jest.fn(async () => child),
      listSteps: jest.fn(async () => [
        { seq: 1, role: "user", content: "t" },
        { seq: 2, role: "assistant", content: "第一步结果" },
        { seq: 3, role: "assistant", content: "最终结论" },
      ]),
    };
    const svc = buildSvc(sessions, {});
    const out = await svc.readResult(child.id, undefined, parentId);
    expect(out.lastAssistant?.content).toBe("最终结论");
    expect(out.summary).toBe("完成");
  });
});

function configOf(values: Record<string, unknown>): Record<string, unknown> {
  return { get: jest.fn((key: string) => values[key]) };
}

describe("AgentSubagentService · 并发闸门（W18）", () => {
  it("达到 policy.maxConcurrent：抛 SUBAGENT_CONCURRENCY_LIMIT，{{current}}/{{limit}} 真渲染", async () => {
    const parent = makeSession();
    const children = Array.from({ length: 5 }, (_, i) => ({
      id: `child-${i}`,
      status: "running",
    }));
    const sessions = {
      requireById: jest.fn(async () => parent),
      findById: jest.fn(async () => null),
      findChildren: jest.fn(async () => children),
      create: jest.fn(),
    };
    const svc = buildSvc(sessions, {});
    const err = (await svc
      .spawn(parent.id, { task: "t" }, OWNER)
      .catch((e: unknown) => e)) as {
      errorCode?: string;
      params?: unknown;
      message?: string;
    };

    expect(err.errorCode).toBe(ErrorCode.SUBAGENT_CONCURRENCY_LIMIT);
    expect(err.params).toEqual({ current: 5, limit: 5 });
    expect(err.message).toContain("当前 5 个");
    expect(err.message).toContain("上限 5 个");
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("终态子代理不计入并发数", async () => {
    const parent = makeSession();
    const children = [
      { id: "t1", status: "succeeded" },
      { id: "t2", status: "failed" },
      { id: "t3", status: "aborted" },
      { id: "t4", status: "budget_exceeded" },
      { id: "t5", status: "pending" },
    ];
    const child = makeSession({ id: "new-child", parentSessionId: parent.id });
    const sessions = {
      requireById: jest.fn(async () => parent),
      findById: jest.fn(async () => null),
      findChildren: jest.fn(async () => children),
      create: jest.fn(async () => child),
    };
    const stream = {
      sendMessageAndResume: jest.fn(async () => ({
        sessionId: child.id,
        status: "pending",
        stepSeq: 1,
        action: "enqueued",
      })),
    };
    const svc = buildSvc(sessions, stream);
    await expect(
      svc.spawn(parent.id, { task: "t" }, OWNER),
    ).resolves.toMatchObject({
      childSessionId: child.id,
    });
    expect(sessions.create).toHaveBeenCalledTimes(1);
  });

  it("未达上限放行，并写 subagentTimeoutAt = now + policy.timeoutMs", async () => {
    const parent = makeSession();
    const child = makeSession({ id: "new-child", parentSessionId: parent.id });
    const sessions = {
      requireById: jest.fn(async () => parent),
      findById: jest.fn(async () => null),
      findChildren: jest.fn(async () => [{ id: "one", status: "running" }]),
      create: jest.fn(async () => child),
    };
    const stream = {
      sendMessageAndResume: jest.fn(async () => ({
        sessionId: child.id,
        status: "pending",
        stepSeq: 1,
        action: "enqueued",
      })),
    };
    const svc = buildSvc(
      sessions,
      stream,
      configOf({
        "agent.subagent.maxConcurrent": 2,
        "agent.subagent.timeoutMs": 1234,
      }),
    );
    const before = Date.now();
    await svc.spawn(parent.id, { task: "t" }, OWNER);
    const createCalls = sessions.create.mock.calls as unknown as Array<
      [Record<string, unknown>]
    >;
    const payload = createCalls[0][0];
    expect(payload.subagentTimeoutAt).toBeInstanceOf(Date);
    const at = (payload.subagentTimeoutAt as Date).getTime();
    expect(at).toBeGreaterThanOrEqual(before + 1234);
    expect(at).toBeLessThanOrEqual(Date.now() + 1234);
  });

  it("getPolicy：无 ConfigService 用默认，注入了按配置解析", () => {
    expect(buildSvc({}, {}).getPolicy()).toEqual({
      maxConcurrent: 5,
      timeoutMs: 900000,
    });
    expect(
      buildSvc(
        {},
        {},
        configOf({ "agent.subagent.maxConcurrent": 3 }),
      ).getPolicy(),
    ).toEqual({ maxConcurrent: 3, timeoutMs: 900000 });
  });
});

describe("AgentSubagentService · wait（W18）", () => {
  const parentId = "11111111-1111-4111-8111-111111111111";
  const childId = "22222222-2222-4111-8222-222222222222";

  it("waitForResult：已是终态立即 done=true，不轮询", async () => {
    const child = makeSession({
      id: childId,
      parentSessionId: parentId,
      status: "succeeded",
      summary: "完成",
      totalSteps: 3,
    });
    const sessions = {
      requireById: jest.fn(async () => child),
      findById: jest.fn(async () => child),
      listSteps: jest.fn(async () => [
        { seq: 1, role: "user", content: "t" },
        { seq: 2, role: "assistant", content: "最终结论" },
      ]),
    };
    const svc = buildSvc(sessions, {});
    const out = await svc.waitForResult(
      childId,
      { timeoutMs: 50, pollIntervalMs: 5 },
      undefined,
      parentId,
    );
    expect(out.sessionId).toBe(childId);
    expect(out.status).toBe("succeeded");
    expect(out.done).toBe(true);
    expect(out.timedOut).toBe(false);
    expect(out.summary).toBe("完成");
    expect(out.lastAssistant).toEqual({ seq: 2, content: "最终结论" });
    expect(out.totalSteps).toBe(3);
    expect(out.waitedMs).toBeGreaterThanOrEqual(0);
    expect(sessions.findById).not.toHaveBeenCalled();
  });

  it("waitForResult：未终态超过小 timeout 返回 timedOut=true（实测时钟）", async () => {
    const child = makeSession({
      id: childId,
      parentSessionId: parentId,
      status: "running",
    });
    const sessions = {
      requireById: jest.fn(async () => child),
      findById: jest.fn(async () => child),
      listSteps: jest.fn(async () => []),
    };
    const svc = buildSvc(sessions, {});
    const started = Date.now();
    const out = await svc.waitForResult(
      childId,
      // 30ms 在 CI 高负载下单次 setTimeout(5) 就可能越过 deadline，
      // 导致 findById 只轮询 1 次（waitedMs 仍 ≥20，但 >1 断言假红）。
      // 放宽到 120ms 保持「超时前多次轮询」的契约，不削弱 timedOut 断言。
      { timeoutMs: 120, pollIntervalMs: 5 },
      undefined,
      parentId,
    );
    expect(out.done).toBe(false);
    expect(out.timedOut).toBe(true);
    expect(out.status).toBe("running");
    expect(out.waitedMs).toBeGreaterThanOrEqual(20);
    expect(Date.now() - started).toBeGreaterThanOrEqual(20);
    expect(sessions.findById.mock.calls.length).toBeGreaterThan(1);
  });

  it("waitForResult：轮询中转为终态即 done=true", async () => {
    const running = makeSession({
      id: childId,
      parentSessionId: parentId,
      status: "running",
    });
    const done = makeSession({
      id: childId,
      parentSessionId: parentId,
      status: "succeeded",
      summary: "done",
    });
    let polls = 0;
    const sessions = {
      requireById: jest.fn(async () => running),
      findById: jest.fn(async () => (++polls >= 2 ? done : running)),
      listSteps: jest.fn(async () => []),
    };
    const svc = buildSvc(sessions, {});
    const out = await svc.waitForResult(
      childId,
      { timeoutMs: 200, pollIntervalMs: 5 },
      undefined,
      parentId,
    );
    expect(out.done).toBe(true);
    expect(out.timedOut).toBe(false);
    expect(out.status).toBe("succeeded");
  });

  it("waitForAllChildren：聚合 total/done/pending/timedOut 与 items", async () => {
    const parent = makeSession({ id: parentId, parentSessionId: null });
    const doneChild = makeSession({
      id: "33333333-3333-4333-8333-333333333333",
      parentSessionId: parentId,
      status: "succeeded",
    });
    const slowChild = makeSession({
      id: "44444444-4444-4444-8444-444444444444",
      parentSessionId: parentId,
      status: "running",
    });
    const byId: Record<string, AgentSession> = {
      [parentId]: parent,
      [doneChild.id]: doneChild,
      [slowChild.id]: slowChild,
    };
    const sessions = {
      requireById: jest.fn(async (id: string) => byId[id]),
      findById: jest.fn(async (id: string) => byId[id] ?? null),
      findChildren: jest.fn(async () => [doneChild, slowChild]),
      listSteps: jest.fn(async () => []),
    };
    const svc = buildSvc(sessions, {});
    const out = await svc.waitForAllChildren(
      parentId,
      { timeoutMs: 25, pollIntervalMs: 5 },
      OWNER,
    );
    expect(out.total).toBe(2);
    expect(out.done).toBe(1);
    expect(out.pending).toBe(1);
    expect(out.timedOut).toBe(1);
    expect(out.items).toHaveLength(2);
    expect(out.items[0].done).toBe(true);
    expect(out.items[1].timedOut).toBe(true);
    expect(out.waitedMs).toBeGreaterThanOrEqual(0);
  });

  it("waitForResult：跨树拒绝（requireOwned 先行）", async () => {
    const child = makeSession({ id: childId, parentSessionId: "other" });
    const sessions = {
      requireById: jest.fn(async () => child),
      findById: jest.fn(async () => child),
      listSteps: jest.fn(async () => []),
    };
    const svc = buildSvc(sessions, {});
    await expect(
      svc.waitForResult(childId, { timeoutMs: 10 }, undefined, parentId),
    ).rejects.toMatchObject({ errorCode: ErrorCode.AGENT_SESSION_NOT_FOUND });
    expect(sessions.findById).not.toHaveBeenCalled();
  });
});
