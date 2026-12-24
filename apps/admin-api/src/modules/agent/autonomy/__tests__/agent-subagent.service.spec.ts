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
    summary: null,
    createdAt: new Date(),
    ...overrides,
  } as AgentSession;
}

function buildSvc(
  sessions: Record<string, unknown>,
  stream: Record<string, unknown>,
) {
  return new AgentSubagentService(
    sessions as unknown as AgentSessionService,
    stream as unknown as AgentEventStreamService,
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
