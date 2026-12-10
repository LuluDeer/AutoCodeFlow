import { randomUUID } from "node:crypto";

import { AgentController } from "../agent.controller";

/**
 * R283-C：`POST /agent/sessions/:id/resume` 对 `status='running'` 的分支。
 *
 * 目标：把「running 绝不允许恢复」改成「无 live 租约可接管」，
 * 同时保住既有响应契约：live job 仍 409；CAS 0 行仍软失败 {ok:false,reason}。
 */
function fixture(reclaim?: {
  resumePrecheck: (
    session: unknown,
  ) => Promise<{ ok: false; reason: string } | null>;
}) {
  const id = randomUUID();
  const session = { id, status: "running", totalSteps: 3 };
  const sessions = {
    requireById: jest.fn(async () => ({ ...session })),
    listSteps: jest.fn(async () => [{}]),
    reopenForResume: jest.fn(async () => true),
  };
  const approvals = { hasPendingForSession: jest.fn(async () => false) };
  const queue = { add: jest.fn(async (..._args: unknown[]) => ({})) };
  const controller = new AgentController(
    sessions as never,
    {} as never,
    approvals as never,
    queue as never,
  );
  if (reclaim) {
    // 构造器按定位参数装配，reclaim 是末尾 @Optional；单测直接挂到实例上。
    (controller as unknown as { reclaim: unknown }).reclaim = reclaim;
  }
  return { controller, id, session, sessions, approvals, queue };
}

describe("R283-C · AgentController.resume running 分支", () => {
  it("无 live job：接管后继续既有 resume 入队路径（ok:true + resume:manual job）", async () => {
    const reclaim = { resumePrecheck: jest.fn(async () => null) };
    const { controller, id, session, queue } = fixture(reclaim);

    await expect(controller.resume(id)).resolves.toEqual({ ok: true });
    expect(reclaim.resumePrecheck).toHaveBeenCalledWith(
      expect.objectContaining({ id, status: "running" }),
    );
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add.mock.calls[0]?.[1]).toMatchObject({
      sessionId: id,
      reason: "resume:manual",
      expectTotalSteps: session.totalSteps,
    });
  });

  it("有 live job：仍 409 AGENT_SESSION_ALREADY_RUNNING，且不入队", async () => {
    const error = Object.assign(new Error("already running"), {
      errorCode: "AGENT_SESSION_ALREADY_RUNNING",
      status: 409,
    });
    const reclaim = {
      resumePrecheck: jest.fn(async () => {
        throw error;
      }),
    };
    const { controller, id, queue } = fixture(reclaim);

    await expect(controller.resume(id)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_ALREADY_RUNNING",
    });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("CAS 0 行（状态已变化）：返回软失败「请刷新」，不入队", async () => {
    const reclaim = {
      resumePrecheck: jest.fn(async () => ({
        ok: false as const,
        reason: "会话状态已变化或上下文已被清理，请刷新后重试",
      })),
    };
    const { controller, id, queue } = fixture(reclaim);

    await expect(controller.resume(id)).resolves.toEqual({
      ok: false,
      reason: "会话状态已变化或上下文已被清理，请刷新后重试",
    });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("服务缺席（既有定位参数单测装配）：running 维持既有 409 语义", async () => {
    const { controller, id, queue } = fixture();

    await expect(controller.resume(id)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_ALREADY_RUNNING",
    });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("非 running（failed）路径不受影响：仍走 reopenForResume + 入队", async () => {
    const { controller, id, session, sessions, queue } = fixture();
    session.status = "failed";
    sessions.requireById.mockResolvedValue({ ...session });

    await expect(controller.resume(id)).resolves.toEqual({ ok: true });
    expect(sessions.reopenForResume).toHaveBeenCalledWith(id);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});
