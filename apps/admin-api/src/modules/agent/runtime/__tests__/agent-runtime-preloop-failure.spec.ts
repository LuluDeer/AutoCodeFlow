/**
 * Round 259：pre-loop（循环 try 之前）的 DB 异常不能把会话永久留在 running；
 * 同时钉住主循环外层 catch 的同一脱敏口径（DB 异常不得把 SQL/参数写进永久
 * 会话行与通知正文）。
 *
 * 背景：`run()` 先 `markRunning`，再执行 `replayApprovedToolCalls` /
 * `rebuildMessages`。这两步在循环 try 之外，若 `listSteps` / `listToolCalls` /
 * `listApprovals` 抛错，异常会逃到 `AgentProcessor.process`——它明确**不重抛**
 * （防 BullMQ 重试已发生的副作用），于是会话没有终态、没有 worker，只能等
 * 30 分钟陈旧清扫，且清扫 errorMessage 会误报「进程崩溃」。
 *
 * 本文件只钉异常失败语义与恢复边界，不和既有 `agent-runtime.service.spec.ts`
 * 的巨型 harness 纠缠（该文件也在 size-caps 基线顶格）。
 */
import { AgentRuntimeService } from "../agent-runtime.service";
import type { AgentStep } from "../../entities/agent-step.entity";

type Any = Record<string, any>;

const step = (over: Partial<AgentStep> & Any): Any => ({
  id: "st",
  role: "user",
  content: "hi",
  summary: null,
  toolCallId: null,
  toolCallsJson: null,
  ...over,
});

function harness(
  opts: {
    steps?: Any[];
    toolCallRows?: Any[];
    listSteps?: jest.Mock;
    listToolCalls?: jest.Mock;
    appendStep?: jest.Mock;
    approvals?: { listForSession: jest.Mock };
    toolExecutor?: Any;
  } = {},
) {
  const session: Any = {
    id: "sess-preloop",
    status: "pending",
    totalSteps: (opts.steps ?? []).length,
    budgetJson: null,
    contextJson: null,
    waitingFor: null,
    startedAt: new Date(),
    contextFoldStreak: 0,
  };
  const finished: Array<{ status: string; patch: Any }> = [];
  const appended: Any[] = [];
  const sessionService = {
    requireById: jest.fn(async () => session),
    markRunning: jest.fn(async () => {
      session.status = "running";
      return true;
    }),
    listSteps: opts.listSteps ?? jest.fn(async () => opts.steps ?? []),
    listToolCalls:
      opts.listToolCalls ?? jest.fn(async () => opts.toolCallRows ?? []),
    getUsage: jest.fn(async () => ({
      steps: 0,
      tokensIn: 0,
      tokensOut: 0,
      wallClockMs: 0,
    })),
    appendStep:
      opts.appendStep ??
      jest.fn(async (_id: string, input: Any) => {
        appended.push(input);
        return {
          id: `step-${appended.length}`,
          eventSeq: appended.length,
          ...input,
        };
      }),
    finish: jest.fn(async (_id: string, status: string, patch: Any = {}) => {
      finished.push({ status, patch });
      session.status = status;
    }),
    recordToolCall: jest.fn(async (input: Any) => input),
    tryAppendEvent: jest.fn(async () => 1),
    markWaiting: jest.fn(async (_id: string, waitingFor: string) => {
      session.status = "waiting_input";
      session.waitingFor = waitingFor;
    }),
    claimAutoResume: jest.fn(async () => true),
    recordContextFold: jest.fn(async () => undefined),
    updateToolCallByToolCallId: jest.fn(async () => true),
  };
  const budgetService = {
    check: jest.fn(() => ({ ok: true })),
    resolveContextWindow: jest.fn(() => ({
      maxTokens: 24_000,
      minRecentMessages: 12,
      preemptUnrecoverable: false,
    })),
  };
  const chatMultimodal = jest.fn(async () => ({
    content: "结论",
    toolCalls: [],
    usage: { tokensIn: 1, tokensOut: 1 },
    model: "qwen-vl-max",
  }));
  const aiService = {
    chatMultimodal,
    getActiveRoute: jest.fn(async () => ({
      provider: "qwen",
      model: "qwen-vl-max",
    })),
  };
  const runtime = new AgentRuntimeService(
    sessionService as never,
    budgetService as never,
    aiService as never,
  );
  runtime.llmRetryOptions = {
    sleep: async () => undefined,
    random: () => 0.5,
  };
  if (opts.approvals) {
    runtime.setApprovals(opts.approvals as never);
  }
  if (opts.toolExecutor) {
    runtime.setToolExecutor(opts.toolExecutor as never);
  }
  const llmCall = (n: number): Any =>
    (chatMultimodal.mock.calls[n] as Any[])?.[0] as Any;
  return {
    runtime,
    session,
    sessionService,
    finished,
    chatMultimodal,
    llmCall,
  };
}

describe("AgentRuntimeService.run · 异常兜底（pre-loop / 主循环）", () => {
  it("listSteps 抛 QueryFailedError ⇒ 会话落 failed、不进 LLM 循环、正文不含 SQL", async () => {
    const sqlMessage =
      'SELECT "s"."id", "s"."content" FROM "agent_steps" "s" ' +
      'WHERE "s"."sessionId" = \'sess-preloop\'';
    const sqlError = Object.assign(new Error(sqlMessage), {
      name: "QueryFailedError",
      code: "42P01",
    });
    const h = harness({
      listSteps: jest.fn(async () => {
        throw sqlError;
      }),
    });
    const log = jest
      .spyOn((h.runtime as Any).logger, "error")
      .mockImplementation(() => undefined);

    const out = await h.runtime.run("sess-preloop");

    // 1) 明确终态：不是 running，也不把异常交给 processor 吞掉
    expect(out).toMatchObject({ status: "failed", steps: 0 });
    expect(h.session.status).toBe("failed");
    expect(h.sessionService.markRunning).toHaveBeenCalledTimes(1);
    expect(h.finished).toHaveLength(1);
    expect(h.finished[0].status).toBe("failed");

    // 2) 可读、且不泄漏 SQL / 原始 message
    const patch = h.finished[0].patch;
    expect(String(patch.errorMessage)).toContain("pre-loop");
    expect(String(patch.errorMessage)).toContain("数据库读写失败");
    expect(String(patch.errorMessage)).toContain("42P01");
    expect(String(patch.errorMessage)).not.toContain("SELECT");
    expect(String(patch.errorMessage)).not.toContain("agent_steps");
    expect(String(patch.errorMessage)).not.toContain(sqlMessage);
    expect(String(patch.summary)).toContain("未进入 LLM 循环");

    // 3) 不进循环：没有 LLM、没有预算读取、没有自动续跑
    expect(h.chatMultimodal).not.toHaveBeenCalled();
    expect(h.sessionService.getUsage).not.toHaveBeenCalled();
    expect(h.sessionService.claimAutoResume).not.toHaveBeenCalled();

    // 4) 原始异常 stack 只进日志（服务端可归因）
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toContain("pre-loop");
    expect(String(log.mock.calls[0]?.[1])).toContain("QueryFailedError");
    log.mockRestore();
  });

  it("listApprovals 抛错（重放已批准调用时）⇒ 同样落 failed、不执行工具", async () => {
    const h = harness({
      toolCallRows: [
        {
          status: "awaiting_approval",
          approvalId: "apr-1",
          toolCallId: "c1",
          stepId: "s1",
          toolName: "update_task",
          tier: "write",
        },
      ],
      approvals: {
        listForSession: jest.fn(async () => {
          throw Object.assign(new Error("connection terminated"), {
            code: "08006",
          });
        }),
      },
      toolExecutor: {
        availableTools: jest.fn(async () => []),
        execute: jest.fn(async () => ({ content: "ok", truncated: false })),
      },
    });
    const log = jest
      .spyOn((h.runtime as Any).logger, "error")
      .mockImplementation(() => undefined);

    const out = await h.runtime.run("sess-preloop");

    expect(out).toMatchObject({ status: "failed" });
    expect(h.session.status).toBe("failed");
    expect(h.finished).toHaveLength(1);
    expect(h.finished[0].status).toBe("failed");
    expect(String(h.finished[0].patch.errorMessage)).toContain("08006");
    expect(h.sessionService.listSteps).not.toHaveBeenCalled();
    expect(h.sessionService.getUsage).not.toHaveBeenCalled();
    expect(h.chatMultimodal).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("正常 pre-loop 不变：重建历史后进入 LLM，成功收敛", async () => {
    const h = harness({
      steps: [step({ id: "s1", role: "user", content: "历史消息" })],
    });

    const out = await h.runtime.run("sess-preloop");

    expect(out).toMatchObject({ status: "succeeded" });
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    const messages = h.llmCall(0).messages as Any[];
    expect(messages[1]).toMatchObject({ role: "user", content: "历史消息" });
    expect(h.finished.filter((f) => f.status === "failed")).toHaveLength(0);
    expect(h.finished[h.finished.length - 1]?.status).toBe("succeeded");
  });

  it("失败后重复入队（未经人工 reopen）⇒ 直接短路，不重复 markRunning/读库", async () => {
    const h = harness({
      listSteps: jest
        .fn()
        .mockRejectedValueOnce(new Error("db down"))
        .mockResolvedValue([]),
    });
    await h.runtime.run("sess-preloop");
    expect(h.session.status).toBe("failed");
    expect(h.finished).toHaveLength(1);
    const listStepsCalls = h.sessionService.listSteps.mock.calls.length;
    const markRunningCalls = h.sessionService.markRunning.mock.calls.length;

    const out = await h.runtime.run("sess-preloop");

    expect(out).toMatchObject({ status: "failed" });
    expect(h.sessionService.markRunning).toHaveBeenCalledTimes(
      markRunningCalls,
    );
    expect(h.sessionService.listSteps).toHaveBeenCalledTimes(listStepsCalls);
    expect(h.chatMultimodal).not.toHaveBeenCalled();
    expect(h.finished).toHaveLength(1);
  });

  it("显式 resume（controller reopenForResume 回 pending）后可重新进入并成功", async () => {
    const h = harness({
      listSteps: jest
        .fn()
        .mockRejectedValueOnce(new Error("transient db error"))
        .mockResolvedValue([]),
    });
    await h.runtime.run("sess-preloop");
    expect(h.session.status).toBe("failed");

    // AgentController.resume 对 failed 会话先走 reopenForResume（条件写回
    // pending），再入队同一条 run()。这里只模拟它的结果状态。
    h.session.status = "pending";
    const out = await h.runtime.run("sess-preloop");

    expect(out).toMatchObject({ status: "succeeded" });
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(h.finished.map((f) => f.status)).toEqual(["failed", "succeeded"]);
  });

  it("循环内 appendStep 抛 QueryFailedError ⇒ errorMessage 不含 SQL/参数", async () => {
    const sqlMessage =
      'INSERT INTO "agent_steps" ("sessionId", "content") VALUES ($1, $2)';
    const sqlError = Object.assign(new Error(sqlMessage), {
      name: "QueryFailedError",
      code: "23502",
    });
    const h = harness({
      appendStep: jest.fn().mockRejectedValue(sqlError),
    });
    const log = jest
      .spyOn((h.runtime as Any).logger, "error")
      .mockImplementation(() => undefined);

    const out = await h.runtime.run("sess-preloop");

    expect(out).toMatchObject({ status: "failed" });
    expect(h.session.status).toBe("failed");
    expect(h.finished).toHaveLength(1);
    const patch = h.finished[0].patch;
    expect(String(patch.errorMessage)).toContain("runtime error");
    expect(String(patch.errorMessage)).toContain("数据库读写失败");
    expect(String(patch.errorMessage)).toContain("23502");
    expect(String(patch.errorMessage)).not.toContain("INSERT");
    expect(String(patch.errorMessage)).not.toContain("agent_steps");
    expect(String(patch.errorMessage)).not.toContain("$1");
    expect(String(patch.errorMessage)).not.toContain(sqlMessage);
    // 原始 stack 仍只进日志
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[1])).toContain("QueryFailedError");
    log.mockRestore();
  });
});
