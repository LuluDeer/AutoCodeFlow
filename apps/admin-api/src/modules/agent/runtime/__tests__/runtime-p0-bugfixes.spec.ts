// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1105 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentAskUserPrompt } from "../../ask-user/entities/agent-ask-user-prompt.entity";
import { AskUserService } from "../../ask-user/ask-user.service";
import {
  applyRebuildExtensions,
  checkKillSwitchGate,
  createEmptyRuntimeExtensionPorts,
  extractSessionProjectIds,
} from "../agent-runtime-extensions.helper";
import {
  AgentRuntimeService,
  type AgentToolExecutor,
  type RunOptions,
} from "../agent-runtime.service";
import { SteerInboxService } from "../steer-inbox.service";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";

type Any = any;

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const PROMPT_ID = "22222222-2222-4222-8222-222222222222";

const OWNER_USER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

function makeRuntimeHarness(
  opts: {
    status?: string;
    kind?: string;
    budgetJson?: Record<string, unknown> | null;
    startedAt?: Date | null;
    contextJson?: Record<string, unknown> | null;
    scopeJson?: Record<string, unknown> | null;
    steps?: Any[];
    llm?: Any[];
    budgetOk?: boolean;
    toolExecutor?: AgentToolExecutor;
  } = {},
) {
  const steps: Any[] = opts.steps
    ? [...opts.steps]
    : [
        {
          id: "s0",
          role: "user",
          content: "最初的任务目标",
          summary: null,
          toolCallId: null,
          toolCallsJson: null,
        },
      ];
  const appendedSteps: Any[] = [];
  const recordedToolCalls: Any[] = [];
  const finished: Array<{ status: string; patch: Any }> = [];
  const session: Any = {
    id: SESSION_ID,
    kind: opts.kind ?? "chat",
    status: opts.status ?? "pending",
    totalSteps: steps.length,
    budgetJson: opts.budgetJson ?? null,
    contextJson: opts.contextJson ?? null,
    scopeJson: opts.scopeJson ?? null,
    waitingFor: null,
    startedAt: opts.startedAt !== undefined ? opts.startedAt : new Date(),
    contextFoldStreak: 0,
    createdBy: "user:alice",
    assignedToUserId: null,
  };

  const sessionService = {
    requireById: jest.fn(async () => ({ ...session })),
    markRunning: jest.fn(async (_id: string, _o: RunOptions) => {
      session.status = "running";
      return true;
    }),
    listSteps: jest.fn(async () => [...steps]),
    getUsage: jest.fn(async () => ({
      steps: session.totalSteps,
      tokensIn: 0,
      tokensOut: 0,
      toolCalls: recordedToolCalls.length,
      startedAt: session.startedAt,
    })),
    appendStep: jest.fn(async (_id: string, input: Any) => {
      const row = {
        id: `s${steps.length + appendedSteps.length + 1}`,
        eventSeq: null,
        summary: null,
        toolCallId: null,
        toolCallsJson: null,
        ...input,
      };
      appendedSteps.push(row);
      steps.push(row);
      session.totalSteps += 1;
      return row;
    }),
    finish: jest.fn(async (_id: string, status: string, patch: Any = {}) => {
      finished.push({ status, patch });
      session.status = status;
    }),
    recordToolCall: jest.fn(async (input: Any) => {
      recordedToolCalls.push(input);
      return input;
    }),
    listToolCalls: jest.fn(async () => [...recordedToolCalls]),
    tryAppendEvent: jest.fn(async () => 1),
    claimAutoResume: jest.fn(async () => false),
    markWaiting: jest.fn(async (_id: string, waitingFor: string) => {
      session.status = "waiting_input";
      session.waitingFor = waitingFor;
    }),
    recordContextFold: jest.fn(async () => undefined),
  };

  const budgetService = {
    check: jest.fn(() =>
      opts.budgetOk === false
        ? { ok: false, kind: "max_steps", message: "步数预算已耗尽" }
        : { ok: true },
    ),
    resolveContextWindow: jest.fn(() => ({
      maxTokens: 24_000,
      minRecentMessages: 12,
      preemptUnrecoverable: false,
    })),
  };

  const llmQueue: Any[] = [...(opts.llm ?? [])];
  const chatMultimodal = jest.fn(async () => {
    const next = llmQueue.shift();
    if (next instanceof Error) throw next;
    return (
      next ?? {
        content: "任务已完成",
        usage: { tokensIn: 10, tokensOut: 10 },
        model: "stub-model",
      }
    );
  });

  const aiService = {
    chatMultimodal,
    getActiveRoute: jest.fn(async () => ({
      provider: "stub",
      model: "stub-model",
    })),
  };

  const service = new AgentRuntimeService(
    sessionService as never,
    budgetService as never,
    aiService as never,
  );
  service.llmRetryOptions = { sleep: async () => undefined, random: () => 0.5 };
  service.setApprovals({ listForSession: jest.fn(async () => []) } as never);
  if (opts.toolExecutor) {
    service.setToolExecutor(opts.toolExecutor);
  }

  return {
    service,
    session,
    sessionService,
    budgetService,
    chatMultimodal,
    appendedSteps,
    recordedToolCalls,
    finished,
    llmCall: (idx: number): Any =>
      (chatMultimodal.mock.calls as unknown as Any[][])[idx]?.[0],
  };
}

describe("BUG-BE-05: ask_user 建单置为 waiting_input 并优雅暂停运行循环", () => {
  it("AskUserService.createPromptFromTool 建单后调用 sessions.markWaiting(sessionId, 'ask_user')", async () => {
    const stored = new Map<string, AgentAskUserPrompt>();
    const promptRepo = {
      create: jest.fn((data: Partial<AgentAskUserPrompt>) => ({
        id: PROMPT_ID,
        createdAt: new Date("2026-12-26T19:00:00Z"),
        ...data,
      })),
      save: jest.fn(async (entity: AgentAskUserPrompt) => {
        stored.set(entity.id, { ...entity });
        return entity;
      }),
    };
    const sessions = {
      requireById: jest.fn(async (id: string) => ({
        id,
        status: "running",
        createdBy: "user:alice",
        assignedToUserId: null,
      })),
      markWaiting: jest.fn(async () => undefined),
    };
    const askUserService = new AskUserService(
      promptRepo as never,
      { query: jest.fn() } as never,
      sessions as never,
      null,
      null,
    );

    const view = await askUserService.createPromptFromTool({
      sessionId: SESSION_ID,
      toolCallId: "tc-ask-1",
      title: "确认发布环境",
      questions: [
        {
          key: "env",
          label: "目标环境",
          kind: "single_select",
          required: true,
          options: [
            { value: "staging", label: "预发" },
            { value: "prod", label: "生产" },
          ],
        },
      ],
    });

    expect(view.status).toBe("pending");
    expect(sessions.markWaiting).toHaveBeenCalledTimes(1);
    expect(sessions.markWaiting).toHaveBeenCalledWith(SESSION_ID, "ask_user");
  });

  it("AskUserService.createPromptFromTool 当 markWaiting 异常时 fail-open 仍返回已落库卡片", async () => {
    const promptRepo = {
      create: jest.fn((data: Partial<AgentAskUserPrompt>) => ({
        id: PROMPT_ID,
        createdAt: new Date("2026-12-26T19:00:00Z"),
        ...data,
      })),
      save: jest.fn(async (entity: AgentAskUserPrompt) => entity),
    };
    const sessions = {
      requireById: jest.fn(async (id: string) => ({
        id,
        status: "running",
        createdBy: "user:alice",
        assignedToUserId: null,
      })),
      markWaiting: jest.fn(async () => {
        throw new Error("transient db error");
      }),
    };
    const askUserService = new AskUserService(
      promptRepo as never,
      { query: jest.fn() } as never,
      sessions as never,
      null,
      null,
    );

    const view = await askUserService.createPromptFromTool({
      sessionId: SESSION_ID,
      toolCallId: "tc-ask-2",
      title: "确认范围",
      questions: [{ key: "ok", label: "继续？", kind: "boolean" }],
    });

    expect(view.id).toBe(PROMPT_ID);
    expect(sessions.markWaiting).toHaveBeenCalledWith(SESSION_ID, "ask_user");
  });

  it("单工具 ask_user 成功后确保 markWaiting 并立即返回 waiting_input（不再调下一轮 LLM、不误标 succeeded、不触发 Stop）", async () => {
    const runHooks = jest.fn(async (_event: string, _payload: unknown) => ({
      decision: "allow",
      results: [],
    }));
    const toolExecutor: AgentToolExecutor = {
      availableTools: jest.fn(async () => [
        {
          name: "ask_user",
          description: "ask user",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      execute: jest.fn(async () => ({
        content: JSON.stringify({
          promptId: PROMPT_ID,
          sessionId: SESSION_ID,
          status: "pending",
          waiting: true,
        }),
        truncated: false,
      })),
    };

    const h = makeRuntimeHarness({
      toolExecutor,
      llm: [
        {
          content: "我需要向您确认目标环境",
          toolCalls: [
            {
              id: "tc-ask-1",
              function: { name: "ask_user", arguments: '{"title":"确认环境"}' },
            },
          ],
          usage: { tokensIn: 20, tokensOut: 15 },
        },
        // 若未停轮，这里会被错误调用并把会话收敛成 succeeded
        {
          content: "请在界面提交",
          usage: { tokensIn: 30, tokensOut: 10 },
        },
      ],
    });
    h.service.setLifecycleHooks({ runHooks } as never);

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome).toEqual({
      status: "waiting_input",
      steps: 2,
      reason: "ask_user",
    });
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(h.sessionService.markWaiting).toHaveBeenCalledTimes(1);
    expect(h.sessionService.markWaiting).toHaveBeenCalledWith(
      SESSION_ID,
      "ask_user",
    );
    expect(h.session.status).toBe("waiting_input");
    expect(h.finished).toHaveLength(0);
    // 非终态不触发 Stop
    const hookEvents = runHooks.mock.calls.map((c: Any[]) => c[0]);
    expect(hookEvents).toEqual(["SessionStart"]);
  });

  it("ask_user 执行侧已先行置为 waiting_input(ask_user) 时，runtime 不重复调用 markWaiting 仍立即停轮", async () => {
    const h = makeRuntimeHarness({
      llm: [
        {
          content: "",
          toolCalls: [
            {
              id: "tc-ask-already",
              function: { name: "ask_user", arguments: "{}" },
            },
          ],
          usage: { tokensIn: 10, tokensOut: 10 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "ask_user",
          description: "",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      execute: jest.fn(async () => {
        h.session.status = "waiting_input";
        h.session.waitingFor = "ask_user";
        return {
          content: JSON.stringify({ promptId: PROMPT_ID, waiting: true }),
          truncated: false,
        };
      }),
    });

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome).toMatchObject({
      status: "waiting_input",
      reason: "ask_user",
    });
    expect(h.sessionService.markWaiting).not.toHaveBeenCalled();
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
  });

  it("allReadOnly 多工具批包含成功的 ask_user 时立即停轮返回 waiting_input", async () => {
    const toolExecutor: AgentToolExecutor = {
      availableTools: jest.fn(async () => [
        {
          name: "get_project",
          description: "",
          parameters: {},
          tier: "read" as const,
        },
        {
          name: "ask_user",
          description: "",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      execute: jest.fn(async (_s, call) => ({
        content:
          call.function?.name === "ask_user"
            ? JSON.stringify({ promptId: PROMPT_ID, waiting: true })
            : JSON.stringify({ id: "proj-1" }),
        truncated: false,
      })),
    };
    const h = makeRuntimeHarness({
      toolExecutor,
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "tc-1", function: { name: "get_project", arguments: "{}" } },
            { id: "tc-2", function: { name: "ask_user", arguments: "{}" } },
          ],
          usage: { tokensIn: 10, tokensOut: 10 },
        },
        { content: "不应被执行", usage: { tokensIn: 10, tokensOut: 10 } },
      ],
    });

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome).toMatchObject({
      status: "waiting_input",
      reason: "ask_user",
    });
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(h.session.status).toBe("waiting_input");
  });

  it("串行批 [ask_user, write_tool] 在 ask_user 成功后跳过后续写工具并停轮", async () => {
    const execute = jest.fn(async () => ({
      content: JSON.stringify({ promptId: PROMPT_ID, waiting: true }),
      truncated: false,
    }));
    const h = makeRuntimeHarness({
      toolExecutor: {
        availableTools: jest.fn(async () => [
          {
            name: "ask_user",
            description: "",
            parameters: {},
            tier: "read" as const,
          },
          {
            name: "deploy_app",
            description: "",
            parameters: {},
            tier: "write" as const,
          },
        ]),
        execute,
      },
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "tc-ask", function: { name: "ask_user", arguments: "{}" } },
            {
              id: "tc-write",
              function: { name: "deploy_app", arguments: "{}" },
            },
          ],
          usage: { tokensIn: 10, tokensOut: 10 },
        },
      ],
    });

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome).toMatchObject({
      status: "waiting_input",
      reason: "ask_user",
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(h.recordedToolCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          toolCallId: "tc-write",
          toolName: "deploy_app",
          status: "denied",
          errorMessage: "skipped: ask_user",
        }),
      ]),
    );
  });

  it("ask_user 返回失败（【调用失败】或 isError=true）时不挂起，允许模型在下一轮修正参数", async () => {
    const h = makeRuntimeHarness({
      toolExecutor: {
        availableTools: jest.fn(async () => [
          {
            name: "ask_user",
            description: "",
            parameters: {},
            tier: "read" as const,
          },
        ]),
        execute: jest.fn(async () => ({
          content: "【调用失败】ask_user: title 必须是 1..120 字符的非空字符串",
          truncated: false,
        })),
      },
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "tc-bad", function: { name: "ask_user", arguments: "{}" } },
          ],
          usage: { tokensIn: 10, tokensOut: 10 },
        },
        {
          content: "已修正并直接完成任务",
          usage: { tokensIn: 15, tokensOut: 15 },
        },
      ],
    });

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome).toMatchObject({ status: "succeeded" });
    expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
    expect(h.sessionService.markWaiting).not.toHaveBeenCalled();
  });

  it("闭环验证：ask_user 停轮保持 waiting_input 后，用户 answerPrompt 成功触发恢复而非 rejected_terminal", async () => {
    const stored = new Map<string, AgentAskUserPrompt>();
    const promptRepo = {
      create: jest.fn((data: Partial<AgentAskUserPrompt>) => ({
        id: PROMPT_ID,
        createdAt: new Date("2026-12-26T19:00:00Z"),
        ...data,
      })),
      save: jest.fn(async (entity: AgentAskUserPrompt) => {
        stored.set(entity.id, { ...entity });
        return entity;
      }),
      findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
        const hit = stored.get(where.id);
        return hit ? { ...hit } : null;
      }),
    };
    const dataSource = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        if (sql.includes(`SET "status" = 'answered'`)) {
          const [id, answersJson, answeredBy] = params as [
            string,
            string,
            number | null,
          ];
          const row = stored.get(id);
          if (!row || row.status !== "pending") return [[], 0];
          row.status = "answered";
          row.answers = JSON.parse(answersJson);
          row.answeredBy = answeredBy;
          row.answeredAt = new Date("2026-12-26T19:05:00Z");
          return [
            [
              {
                id: row.id,
                session_id: row.sessionId,
                tool_call_id: row.toolCallId,
                title: row.title,
                description: row.description,
                questions: row.questions,
                status: row.status,
                answers: row.answers,
                answered_by: row.answeredBy,
                answered_at: row.answeredAt,
                expires_at: row.expiresAt,
                created_at: row.createdAt,
              },
            ],
            1,
          ];
        }
        return [[], 0];
      }),
    };

    const h = makeRuntimeHarness({
      llm: [
        {
          content: "请确认环境",
          toolCalls: [
            {
              id: "tc-e2e-ask",
              function: { name: "ask_user", arguments: "{}" },
            },
          ],
          usage: { tokensIn: 12, tokensOut: 12 },
        },
      ],
    });
    const sendMessageAndResume = jest.fn(async () => {
      if (
        ["succeeded", "aborted", "budget_exceeded"].includes(h.session.status)
      ) {
        return {
          sessionId: SESSION_ID,
          status: h.session.status,
          stepSeq: 0,
          action: "rejected_terminal",
        };
      }
      h.session.status = "pending";
      return {
        sessionId: SESSION_ID,
        status: "pending",
        stepSeq: 3,
        action: "enqueued",
      };
    });
    const askUserService = new AskUserService(
      promptRepo as never,
      dataSource as never,
      h.sessionService as never,
      { sendMessageAndResume } as never,
      null,
    );

    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "ask_user",
          description: "",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      execute: jest.fn(async () => {
        const created = await askUserService.createPromptFromTool({
          sessionId: SESSION_ID,
          toolCallId: "tc-e2e-ask",
          title: "确认环境",
          questions: [
            {
              key: "env",
              label: "环境",
              kind: "single_select",
              required: true,
              options: [
                { value: "staging", label: "预发" },
                { value: "prod", label: "生产" },
              ],
            },
          ],
        });
        return {
          content: JSON.stringify({
            promptId: created.id,
            status: created.status,
            waiting: true,
          }),
          truncated: false,
        };
      }),
    });

    const outcome = await h.service.run(SESSION_ID);
    expect(outcome).toMatchObject({
      status: "waiting_input",
      reason: "ask_user",
    });
    expect(h.session.status).toBe("waiting_input");

    const answered = await askUserService.answerPrompt(
      SESSION_ID,
      PROMPT_ID,
      { answers: { env: "staging" } },
      OWNER_USER,
    );
    expect(answered.resumed).toBe(true);
    expect(answered.resumeAction).toBe("enqueued");
    expect(sendMessageAndResume).toHaveBeenCalledTimes(1);
  });
});

describe("BUG-BE-09: 自动上下文压缩 rebuildMessages 不丢弃本轮 steer 干预消息", () => {
  it("同轮触发 auto compaction rebuildMessages 时，SteerInbox 已 drain 消息仍无损送达 LLM", async () => {
    const steerText = "改用灰度发布，仅部署 staging";
    const inbox = new SteerInboxService();
    inbox.park(SESSION_ID, steerText, 1, "waiting_input");

    const h = makeRuntimeHarness({ status: "waiting_input" });
    h.service.setSteerInbox(inbox);
    const compaction = {
      shouldTriggerCompaction: jest.fn(() => true),
      runCompaction: jest.fn(async () => ({ status: "compacted" as const })),
      applyLatestCompactionToSteps: jest.fn(
        async (_sid: string, raw: AgentStep[]) => raw,
      ),
    };
    h.service.setCompactionService(compaction as never);

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome.status).toBe("succeeded");
    expect(compaction.runCompaction).toHaveBeenCalledTimes(1);
    const sentMessages = h.llmCall(0).messages as Array<{
      role: string;
      content: string;
    }>;
    expect(
      sentMessages.some((m) => m.role === "user" && m.content === steerText),
    ).toBe(true);
    expect(sentMessages[sentMessages.length - 1]).toEqual({
      role: "user",
      content: steerText,
    });
    expect(inbox.peek(SESSION_ID).intents).toEqual([]);
  });

  it("同轮触发 auto compaction rebuildMessages 时，跨副本 remote steer 亦不被覆盖丢失", async () => {
    const remoteSteer = "[用户补充（alice）] 先不要执行数据库迁移";
    const h = makeRuntimeHarness({ status: "waiting_input" });
    const compaction = {
      shouldTriggerCompaction: jest.fn(() => true),
      runCompaction: jest.fn(async () => ({ status: "compacted" as const })),
      applyLatestCompactionToSteps: jest.fn(
        async (_sid: string, raw: AgentStep[]) => raw,
      ),
    };
    h.service.setCompactionService(compaction as never);
    h.service.setEventStream({
      subscribeAbort: jest.fn(() => jest.fn()),
      drainSteers: jest.fn(async () => [remoteSteer]),
    } as never);

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome.status).toBe("succeeded");
    expect(compaction.runCompaction).toHaveBeenCalledTimes(1);
    const sentMessages = h.llmCall(0).messages as Array<{
      role: string;
      content: string;
    }>;
    expect(sentMessages[sentMessages.length - 1]).toEqual({
      role: "user",
      content: remoteSteer,
    });
  });
});

describe("BUG-BE-10: 项目级紧急停机闸检查 contextJson 与 scopeJson 全部候选 projectId", () => {
  it("extractSessionProjectIds 统一采集并去重多来源 projectId", () => {
    const ids = extractSessionProjectIds({
      contextJson: {
        projectId: "  proj-1 ",
        extra: { projectId: "proj-2" },
      },
      scopeJson: {
        projectId: "proj-3",
        projectIds: ["proj-2", " proj-4 ", "", 123],
        projects: ["proj-5", "proj-1"],
      },
    } as unknown as AgentSession);

    expect(ids).toEqual(["proj-1", "proj-2", "proj-3", "proj-4", "proj-5"]);
  });

  it("checkKillSwitchGate 无候选 projectId 时查全局闸 null；多候选任一命中即阻断", async () => {
    const ports = createEmptyRuntimeExtensionPorts();
    const checkRuntimeAllowed = jest.fn(async (projectId?: string | null) => {
      if (projectId === "proj-paused") {
        return {
          allowed: false,
          scope: "project:proj-paused",
          reason: "项目紧急维护停机",
        };
      }
      return { allowed: true };
    });
    ports.killSwitch = { checkRuntimeAllowed };

    // 无 projectId -> 查 null 全局闸
    const globalRes = await checkKillSwitchGate(ports, {
      contextJson: null,
      scopeJson: null,
    } as AgentSession);
    expect(globalRes).toEqual({ blocked: false });
    expect(checkRuntimeAllowed).toHaveBeenLastCalledWith(null);

    // scopeJson.projectId 命中
    const scopeSingleRes = await checkKillSwitchGate(ports, {
      contextJson: null,
      scopeJson: { projectId: "proj-paused" },
    } as unknown as AgentSession);
    expect(scopeSingleRes).toEqual({
      blocked: true,
      scope: "project:proj-paused",
      reason: "项目紧急维护停机",
    });

    // scopeJson.projectIds 第二个命中
    checkRuntimeAllowed.mockClear();
    const scopeMultiRes = await checkKillSwitchGate(ports, {
      contextJson: { extra: { projectId: "proj-ok" } },
      scopeJson: { projectIds: ["proj-ok", "proj-paused", "proj-never"] },
    } as unknown as AgentSession);
    expect(scopeMultiRes).toEqual({
      blocked: true,
      scope: "project:proj-paused",
      reason: "项目紧急维护停机",
    });
    expect(checkRuntimeAllowed.mock.calls.map((c) => c[0])).toEqual([
      "proj-ok",
      "proj-paused",
    ]);
  });

  it("AgentRuntimeService.run 对仅在 scopeJson.projectIds 声明的停机项目立即熔断为 aborted", async () => {
    const h = makeRuntimeHarness({
      contextJson: null,
      scopeJson: { projectIds: ["proj-healthy", "proj-stopped"] },
    });
    h.service.setKillSwitch({
      checkRuntimeAllowed: jest.fn(async (pid?: string | null) =>
        pid === "proj-stopped"
          ? { allowed: false, scope: "project:proj-stopped", reason: "停机中" }
          : { allowed: true },
      ),
    });

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome).toMatchObject({ status: "aborted", reason: "停机中" });
    expect(h.chatMultimodal).not.toHaveBeenCalled();
  });
});

describe("BUG-BE-11: SessionStart 单次触发（不被 compaction 重放）与 Stop 终态统一触发", () => {
  it("多轮执行含 compaction rebuildMessages 时 SessionStart 仅触发 1 次，succeeded 时触发 Stop 1 次", async () => {
    const runHooks = jest.fn(async (_event: string, _payload: unknown) => ({
      decision: "allow",
      results: [],
    }));
    const h = makeRuntimeHarness({
      toolExecutor: {
        availableTools: jest.fn(async () => [
          {
            name: "read_info",
            description: "",
            parameters: {},
            tier: "read" as const,
          },
        ]),
        execute: jest.fn(async () => ({ content: "ok", truncated: false })),
      },
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "tc-r1", function: { name: "read_info", arguments: "{}" } },
          ],
          usage: { tokensIn: 100, tokensOut: 20 },
        },
        {
          content: "最终结论",
          usage: { tokensIn: 120, tokensOut: 30 },
        },
      ],
    });
    h.service.setLifecycleHooks({ runHooks } as never);
    h.service.setCompactionService({
      shouldTriggerCompaction: jest.fn(() => true),
      runCompaction: jest.fn(async () => ({ status: "compacted" as const })),
      applyLatestCompactionToSteps: jest.fn(
        async (_sid: string, raw: AgentStep[]) => raw,
      ),
    } as never);

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome).toEqual({ status: "succeeded", steps: 3 });
    const startCalls = runHooks.mock.calls.filter(
      (c: Any[]) => c[0] === "SessionStart",
    );
    const stopCalls = runHooks.mock.calls.filter((c: Any[]) => c[0] === "Stop");
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0][1]).toMatchObject({
      sessionId: SESSION_ID,
      kind: "chat",
    });
    expect(stopCalls).toHaveLength(1);
    expect(stopCalls[0][1]).toEqual({
      sessionId: SESSION_ID,
      status: "succeeded",
      steps: 3,
      reason: undefined,
    });
  });

  it("failed / aborted / budget_exceeded 三类终态出口均触发 Stop 钩子", async () => {
    // 1. failed (LLM error)
    const hooksFailed = jest.fn(async () => ({
      decision: "allow",
      results: [],
    }));
    const hFail = makeRuntimeHarness({
      llm: [new Error("provider auth invalid")],
    });
    hFail.service.setLifecycleHooks({ runHooks: hooksFailed } as never);
    const resFail = await hFail.service.run(SESSION_ID);
    expect(resFail.status).toBe("failed");
    expect(hooksFailed).toHaveBeenCalledWith(
      "Stop",
      expect.objectContaining({
        sessionId: SESSION_ID,
        status: "failed",
        reason: "provider auth invalid",
      }),
      expect.anything(),
    );

    // 2. aborted (kill switch)
    const hooksAborted = jest.fn(async () => ({
      decision: "allow",
      results: [],
    }));
    const hAbort = makeRuntimeHarness();
    hAbort.service.setLifecycleHooks({ runHooks: hooksAborted } as never);
    hAbort.service.setKillSwitch({
      checkRuntimeAllowed: jest.fn(async () => ({
        allowed: false,
        scope: "global",
        reason: "全局停机",
      })),
    });
    const resAbort = await hAbort.service.run(SESSION_ID);
    expect(resAbort.status).toBe("aborted");
    expect(hooksAborted).toHaveBeenCalledWith(
      "Stop",
      expect.objectContaining({
        sessionId: SESSION_ID,
        status: "aborted",
        reason: "全局停机",
      }),
      expect.anything(),
    );

    // 3. budget_exceeded
    const hooksBudget = jest.fn(async () => ({
      decision: "allow",
      results: [],
    }));
    const hBudget = makeRuntimeHarness({ budgetOk: false });
    hBudget.service.setLifecycleHooks({ runHooks: hooksBudget } as never);
    const resBudget = await hBudget.service.run(SESSION_ID);
    expect(resBudget.status).toBe("budget_exceeded");
    expect(hooksBudget).toHaveBeenCalledWith(
      "Stop",
      expect.objectContaining({
        sessionId: SESSION_ID,
        status: "budget_exceeded",
        reason: "步数预算已耗尽",
      }),
      expect.anything(),
    );
  });

  it("SessionStart 或 Stop 钩子抛错严格 fail-open 不打断 run() 收口", async () => {
    const h = makeRuntimeHarness();
    h.service.setLifecycleHooks({
      runHooks: jest.fn(async () => {
        throw new Error("hook exploded");
      }),
    } as never);

    const outcome = await h.service.run(SESSION_ID);
    expect(outcome.status).toBe("succeeded");
  });
});

describe("BUG-BE-14: EmployeeEnvBindings 运行时 Prompt 摘要端口预留", () => {
  it("会话含 employeeId 时，applyRebuildExtensions 与 AgentRuntimeService 将受控摘要块追加至 system prompt", async () => {
    const promptBlock =
      "Available employee configuration keys (values are injected by runtime; never ask users to paste secrets):\n" +
      "- API_BASE_URL [plain_config]: 业务网关地址\n" +
      "- GITHUB_TOKEN [credential_ref]: 仓库只读凭据";
    const resolveSafeSummaryForPrompt = jest.fn(async () => ({ promptBlock }));

    const h = makeRuntimeHarness({
      contextJson: { employeeId: "emp-001" },
    });
    h.service.setEmployeeEnvSummaryResolver({ resolveSafeSummaryForPrompt });

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome.status).toBe("succeeded");
    expect(resolveSafeSummaryForPrompt).toHaveBeenCalledWith("emp-001");
    const systemMsg = (
      h.llmCall(0).messages as Array<{ role: string; content: string }>
    ).find((m) => m.role === "system");
    expect(systemMsg?.content).toContain(promptBlock);
  });

  it("支持 contextJson.extra.employeeId，且无 employeeId / 返回空 / 抛错均 fail-open", async () => {
    const ports = createEmptyRuntimeExtensionPorts();
    const resolveSafeSummaryForPrompt = jest.fn(async (id: string) => {
      if (id === "emp-extra") {
        return { promptBlock: "Available keys:\n- REGION [plain_config]" };
      }
      if (id === "emp-empty") {
        return { promptBlock: "   " };
      }
      throw new Error("resolver unavailable");
    });
    ports.employeeEnvSummaryResolver = { resolveSafeSummaryForPrompt };

    // extra.employeeId 命中
    const extraRes = await applyRebuildExtensions(
      ports,
      {
        id: SESSION_ID,
        contextJson: { extra: { employeeId: "emp-extra" } },
        scopeJson: null,
      } as unknown as AgentSession,
      [],
      "BASE_PROMPT",
    );
    expect(extraRes.systemContent).toBe(
      "BASE_PROMPT\n\nAvailable keys:\n- REGION [plain_config]",
    );

    // 空白 promptBlock 不追加多余空行
    const emptyRes = await applyRebuildExtensions(
      ports,
      {
        id: SESSION_ID,
        contextJson: { employeeId: "emp-empty" },
        scopeJson: null,
      } as unknown as AgentSession,
      [],
      "BASE_PROMPT",
    );
    expect(emptyRes.systemContent).toBe("BASE_PROMPT");

    // 抛错 fail-open
    const errRes = await applyRebuildExtensions(
      ports,
      {
        id: SESSION_ID,
        contextJson: { employeeId: "emp-boom" },
        scopeJson: null,
      } as unknown as AgentSession,
      [],
      "BASE_PROMPT",
    );
    expect(errRes.systemContent).toBe("BASE_PROMPT");

    // 无 employeeId 不调用解析器
    resolveSafeSummaryForPrompt.mockClear();
    const noEmpRes = await applyRebuildExtensions(
      ports,
      {
        id: SESSION_ID,
        contextJson: null,
        scopeJson: null,
      } as unknown as AgentSession,
      [],
      "BASE_PROMPT",
    );
    expect(noEmpRes.systemContent).toBe("BASE_PROMPT");
    expect(resolveSafeSummaryForPrompt).not.toHaveBeenCalled();
  });
});

describe("W58 P1-4: truncated_tool_call length recovery omits orphan tool_calls and honors budgets", () => {
  it("omits unexecuted truncated tool_calls from turn-2 messages when finishReason=length triggers truncated_tool_call recovery", async () => {
    const toolExecute = jest.fn(async () => ({
      status: "ok" as const,
      output: "should-not-run",
    }));
    const h = makeRuntimeHarness({
      toolExecutor: {
        execute: toolExecute,
        availableTools: () => [],
      } as unknown as AgentToolExecutor,
      llm: [
        {
          content: "准备拉取失败任务列表...",
          finishReason: "length",
          toolCalls: [
            {
              id: "tc_truncated_1",
              type: "function",
              function: {
                name: "list_tasks",
                arguments: '{"status":"failed',
              },
            },
          ],
          usage: { tokensIn: 120, tokensOut: 380 },
          model: "stub-model",
        },
        {
          content: "已确认所有任务正常，无待处理异常。",
          finishReason: "stop",
          usage: { tokensIn: 160, tokensOut: 40 },
          model: "stub-model",
        },
      ],
    });

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome.status).toBe("succeeded");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
    expect(toolExecute).not.toHaveBeenCalled();

    const turn2Messages = (h.llmCall(1)?.messages ?? []) as Array<{
      role: string;
      content: unknown;
      tool_calls?: unknown[];
      tool_call_id?: string;
    }>;
    const assistantMessages = turn2Messages.filter(
      (m) => m.role === "assistant",
    );
    expect(assistantMessages.length).toBeGreaterThanOrEqual(1);
    for (const msg of assistantMessages) {
      expect(msg.tool_calls).toBeUndefined();
    }

    const lastMessage = turn2Messages[turn2Messages.length - 1];
    expect(lastMessage.role).toBe("user");
    expect(String(lastMessage.content)).toContain("list_tasks");
  });

  it("stops length continuation when remainingTokenBudget falls below threshold", async () => {
    const h = makeRuntimeHarness({
      budgetJson: {
        maxSteps: 10,
        maxTokens: 500,
        wallClockMs: 60_000,
        maxToolCalls: 20,
      },
      llm: [
        {
          content: "预算仅剩不足 256 token 时的截断回复片段...",
          finishReason: "length",
          usage: { tokensIn: 150, tokensOut: 250 }, // 400 / 500 used -> 100 remaining (< 256)
          model: "stub-model",
        },
        {
          content: "不应触发第二轮",
          finishReason: "stop",
          usage: { tokensIn: 50, tokensOut: 20 },
          model: "stub-model",
        },
      ],
    });

    const outcome = await h.service.run(SESSION_ID);

    expect(outcome.status).toBe("succeeded");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
  });

  it("stops length continuation when remainingWallClockMs falls below threshold", async () => {
    const baseNow = 1_800_000_000_000;
    let fakeNow = baseNow;
    const nowSpy = jest.spyOn(Date, "now").mockImplementation(() => fakeNow);
    try {
      const h = makeRuntimeHarness({
        budgetJson: {
          maxSteps: 10,
          maxTokens: 200_000,
          wallClockMs: 30_000,
          maxToolCalls: 20,
        },
        startedAt: new Date(baseNow), // 30s left before Turn 1 (> 15s reserve)
        llm: [],
      });
      // Simulate Turn 1 taking 27.5s so remainingWallClockMs = 2.5s (< 5000ms)
      h.chatMultimodal.mockImplementationOnce(async () => {
        fakeNow = baseNow + 27_500;
        return {
          content: "墙钟即将耗尽时的截断回复片段...",
          finishReason: "length",
          usage: { tokensIn: 80, tokensOut: 120 },
          model: "stub-model",
        };
      });

      const outcome = await h.service.run(SESSION_ID);

      expect(outcome.status).toBe("succeeded");
      expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
