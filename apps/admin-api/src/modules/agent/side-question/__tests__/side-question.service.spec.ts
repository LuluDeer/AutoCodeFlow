import { BadRequestException, NotFoundException } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource, Repository } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { SKIP_TIMEOUT_KEY } from "../../../../common/decorators/skip-timeout.decorator";
import {
  WRITE_GUARD_KEY,
  type WriteGuardMetadata,
} from "../../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import {
  AiService,
  type MultimodalRequest,
  type MultimodalResponse,
} from "../../../ai/ai.service";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentSession } from "../../entities/agent-session.entity";
import { AgentStep } from "../../entities/agent-step.entity";
import { AgentToolCall } from "../../entities/agent-tool-call.entity";
import { SideQuestionDto } from "../dto/side-question.dto";
import { SideQuestionController } from "../side-question.controller";
import {
  SIDE_QUESTION_SYSTEM_PROMPT,
  SideQuestionService,
} from "../side-question.service";

const ALICE: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@local",
  role: UserRole.USER,
  isActive: true,
};

const BOB: AuthUser = {
  id: 20,
  username: "bob",
  email: "bob@local",
  role: UserRole.USER,
  isActive: true,
};

const CHARLIE: AuthUser = {
  id: 30,
  username: "charlie",
  email: "charlie@local",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN: AuthUser = {
  id: 1,
  username: "root",
  email: "root@local",
  role: UserRole.ADMIN,
  isActive: true,
};

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESSION_ID,
    createdBy: "user:alice",
    assignedToUserId: null,
    kind: "incident",
    status: "running",
    title: "Investigate prod nginx 502 spike",
    titleSource: "auto",
    titleGeneratedAt: null,
    titleMessageSeqs: [],
    triggerSource: "manual",
    parentSessionId: null,
    contextJson: null,
    reviewKey: null,
    scopeJson: null,
    budgetJson: null,
    resultJson: null,
    summary: null,
    errorMessage: null,
    totalSteps: 4,
    totalTokensIn: 1200,
    totalTokensOut: 340,
    totalToolCalls: 2,
    autoResumeCount: 0,
    backlogReenqueueCount: 0,
    contextFoldStreak: 0,
    contextFoldLedger: null,
    waitingFor: null,
    subagentTimeoutAt: null,
    startedAt: new Date("2026-12-26T20:00:00.000Z"),
    finishedAt: null,
    createdAt: new Date("2026-12-26T20:00:00.000Z"),
    updatedAt: new Date("2026-12-26T20:05:00.000Z"),
    cancelledBy: null,
    cancelReason: null,
    cancelReasonDetail: null,
    ...overrides,
  };
}

function makeStep(overrides: Partial<AgentStep> = {}): AgentStep {
  return {
    id: "step-uuid-1",
    sessionId: SESSION_ID,
    seq: 1,
    role: "assistant",
    content: "Inspecting nginx error log on web-prod-02.",
    reasoning: null,
    toolCallsJson: null,
    toolCallId: null,
    tokensIn: 100,
    tokensOut: 50,
    latencyMs: 300,
    provider: "openai",
    model: "gpt-4o-mini",
    costMicroUsd: null,
    promptVersion: "unversioned",
    summary: null,
    clientMessageId: null,
    createdAt: new Date("2026-12-26T20:01:00.000Z"),
    ...overrides,
  };
}

function makeToolCall(overrides: Partial<AgentToolCall> = {}): AgentToolCall {
  return {
    id: "tc-uuid-1",
    sessionId: SESSION_ID,
    stepId: "step-uuid-3",
    toolCallId: "call_1",
    toolName: "read_nginx_log",
    tier: "read",
    argsJson: { host: "web-prod-02", lines: 50 },
    resultJson: {
      preview:
        "2026/12/26 20:02:11 [error] upstream timed out (110: Connection timed out) while connecting to upstream 10.0.4.18:8080",
    },
    resultTruncated: false,
    status: "ok",
    errorMessage: null,
    approvalId: null,
    durationMs: 145,
    stateChangedAt: new Date("2026-12-26T20:02:12.000Z"),
    createdAt: new Date("2026-12-26T20:02:11.000Z"),
    ...overrides,
  };
}

function createHarness(
  options: {
    session?: AgentSession | null;
    steps?: AgentStep[];
    toolCalls?: AgentToolCall[];
    aiService?: Partial<AiService>;
    moduleRefAi?: Partial<AiService> | "throw" | null;
    sqlOnlyDataSource?: boolean;
  } = {},
) {
  const session =
    options.session === undefined ? makeSession() : options.session;
  const steps = options.steps ?? [
    makeStep({
      id: "step-uuid-1",
      seq: 1,
      role: "user",
      content: "Check why prod checkout returns 502.",
    }),
    makeStep({
      id: "step-uuid-2",
      seq: 2,
      role: "assistant",
      content: "I will check web-prod-02 nginx error log first.",
      toolCallsJson: [{ id: "call_1", function: { name: "read_nginx_log" } }],
    }),
    makeStep({
      id: "step-uuid-3",
      seq: 3,
      role: "tool",
      content:
        "nginx error.log: upstream timed out (110: Connection timed out) connecting to 10.0.4.18:8080",
      toolCallId: "call_1",
    }),
    makeStep({
      id: "step-uuid-4",
      seq: 4,
      role: "assistant",
      content:
        "Step 3 confirmed upstream timeouts to 10.0.4.18:8080. Next I plan to inspect app-prod-04 pool health.",
    }),
  ];
  const toolCalls = options.toolCalls ?? [makeToolCall()];

  const sessionsRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) =>
      session && session.id === where.id ? session : null,
    ),
    save: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    upsert: jest.fn(),
    remove: jest.fn(),
  };

  const stepsRepo = {
    find: jest.fn(async ({ take }: { take?: number }) => {
      const desc = [...steps].sort((a, b) => b.seq - a.seq);
      return take !== undefined ? desc.slice(0, take) : desc;
    }),
    save: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };

  const toolCallsRepo = {
    find: jest.fn(async ({ take }: { take?: number }) => {
      const desc = [...toolCalls].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      );
      return take !== undefined ? desc.slice(0, take) : desc;
    }),
    save: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };

  const sqlQuerySpy = jest.fn(async (sql: string, params: unknown[]) => {
    const limit = Number(params[1] ?? 20);
    if (sql.includes("FROM agent_steps")) {
      return [...steps].sort((a, b) => b.seq - a.seq).slice(0, limit);
    }
    if (sql.includes("FROM agent_tool_calls")) {
      return [...toolCalls]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit);
    }
    return [];
  });

  const dataSource = (options.sqlOnlyDataSource
    ? {
        getRepository: jest.fn(() => {
          throw new Error("EntityMetadataNotFoundError");
        }),
        query: sqlQuerySpy,
      }
    : {
        getRepository: jest.fn((entity: unknown) => {
          if (entity === AgentStep) return stepsRepo;
          if (entity === AgentToolCall) return toolCallsRepo;
          throw new Error(`Unexpected repository request: ${String(entity)}`);
        }),
        query: sqlQuerySpy,
      }) as unknown as DataSource;

  const moduleRef =
    options.moduleRefAi !== undefined
      ? ({
          get: jest.fn(() => {
            if (options.moduleRefAi === "throw") {
              throw new Error("AiService not registered");
            }
            return options.moduleRefAi;
          }),
        } as unknown as ModuleRef)
      : undefined;

  const service = new SideQuestionService(
    sessionsRepo as unknown as Repository<AgentSession>,
    dataSource,
    options.aiService as AiService | undefined,
    moduleRef,
  );

  return {
    service,
    session,
    sessionsRepo,
    stepsRepo,
    toolCallsRepo,
    sqlQuerySpy,
    moduleRef,
  };
}

describe("SideQuestionService", () => {
  describe("access isolation (read-only ownership)", () => {
    it("returns uniform 404 (AGENT_SESSION_NOT_FOUND) for non-owner USER", async () => {
      const h = createHarness();
      await expect(
        h.service.askSideQuestion(
          SESSION_ID,
          { question: "What did step 3 find?" },
          BOB,
        ),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
      });
      await expect(
        h.service.askSideQuestion(
          SESSION_ID,
          { question: "What did step 3 find?" },
          BOB,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      // Must never load steps or tool calls for unauthorized viewers
      expect(h.stepsRepo.find).not.toHaveBeenCalled();
      expect(h.toolCallsRepo.find).not.toHaveBeenCalled();
    });

    it("returns uniform 404 when session does not exist", async () => {
      const h = createHarness({ session: null });
      await expect(
        h.service.askSideQuestion(
          SESSION_ID,
          { question: "What happened?" },
          ALICE,
        ),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
      });
    });

    it("returns uniform 404 when viewer is null (fail-closed)", async () => {
      const h = createHarness();
      await expect(
        h.service.askSideQuestion(
          SESSION_ID,
          { question: "What happened?" },
          null,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        h.service.askSideQuestion(
          SESSION_ID,
          { question: "What happened?" },
          null,
        ),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
      });
    });

    it("allows session owner, assigned handoff recipient, and ADMIN", async () => {
      const assignedSession = makeSession({ assignedToUserId: BOB.id });

      for (const viewer of [ALICE, BOB, ADMIN]) {
        const h = createHarness({ session: assignedSession });
        const res = await h.service.askSideQuestion(
          SESSION_ID,
          { question: "What did step 3 find in the nginx log?" },
          viewer,
        );
        expect(res.sessionId).toBe(SESSION_ID);
        expect(res.ephemeral).toBe(true);
      }

      // Unrelated third user Charlie is still denied with 404
      const h = createHarness({ session: assignedSession });
      await expect(
        h.service.askSideQuestion(
          SESSION_ID,
          { question: "What did step 3 find?" },
          CHARLIE,
        ),
      ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    });
  });

  describe("LLM answer path & strict zero-mutation / zero-tool guarantees", () => {
    it("calls AiService.chatMultimodal with tools=[], toolChoice='none', sessionId=null and makes zero DB writes", async () => {
      let capturedReq: MultimodalRequest | undefined;
      const aiMock: Partial<AiService> = {
        getActiveRoute: jest.fn(async () => ({
          provider: "openai",
          model: "gpt-4o-mini",
        })),
        chatMultimodal: jest.fn(async (req: MultimodalRequest) => {
          capturedReq = req;
          const res: MultimodalResponse = {
            content:
              "Step #3 found repeated nginx upstream timeouts (110: Connection timed out) to 10.0.4.18:8080.",
            // Even if an upstream model misbehaves and emits toolCalls, they must be ignored
            toolCalls: [
              {
                id: "bad_call_1",
                type: "function",
                function: { name: "restart_nginx", arguments: "{}" },
              },
            ],
            usage: { tokensIn: 240, tokensOut: 32 },
            provider: "openai",
            model: "gpt-4o-mini",
          };
          return res;
        }),
      };

      const h = createHarness({ aiService: aiMock });
      const res = await h.service.askSideQuestion(
        SESSION_ID,
        { question: "What did step 3 find in the nginx log?" },
        ALICE,
      );

      expect(res.sessionId).toBe(SESSION_ID);
      expect(res.question).toBe("What did step 3 find in the nginx log?");
      expect(res.answer).toContain("upstream timeouts");
      expect(res.contextStepCount).toBe(4);
      expect(res.modelUsed).toBe("openai/gpt-4o-mini");
      expect(res.fallbackUsed).toBe(false);
      expect(res.ephemeral).toBe(true);
      expect(res.latencyMs).toBeGreaterThanOrEqual(0);
      expect(Number.isNaN(Date.parse(res.answeredAt))).toBe(false);

      // Verify strict read-only LLM request isolation
      expect(capturedReq).toBeDefined();
      expect(capturedReq!.tools).toEqual([]);
      expect(capturedReq!.toolChoice).toBe("none");
      expect(capturedReq!.sessionId).toBeNull();
      expect(capturedReq!.stepSeq).toBeNull();
      expect(capturedReq!.messages[0]).toEqual({
        role: "system",
        content: SIDE_QUESTION_SYSTEM_PROMPT,
      });

      // Verify ZERO mutations to agent_sessions, agent_steps, agent_tool_calls
      expect(h.session!.status).toBe("running");
      expect(h.sessionsRepo.save).not.toHaveBeenCalled();
      expect(h.sessionsRepo.update).not.toHaveBeenCalled();
      expect(h.sessionsRepo.insert).not.toHaveBeenCalled();
      expect(h.sessionsRepo.delete).not.toHaveBeenCalled();
      expect(h.stepsRepo.save).not.toHaveBeenCalled();
      expect(h.stepsRepo.insert).not.toHaveBeenCalled();
      expect(h.stepsRepo.update).not.toHaveBeenCalled();
      expect(h.stepsRepo.delete).not.toHaveBeenCalled();
      expect(h.toolCallsRepo.save).not.toHaveBeenCalled();
      expect(h.toolCallsRepo.insert).not.toHaveBeenCalled();
      expect(h.toolCallsRepo.update).not.toHaveBeenCalled();
      expect(h.toolCallsRepo.delete).not.toHaveBeenCalled();
    });

    it("lazily resolves AiService via ModuleRef.get(AiService, { strict: false }) and honors maxContextSteps & modelRef", async () => {
      let capturedReq: MultimodalRequest | undefined;
      const lazyAi: Partial<AiService> = {
        chatMultimodal: jest.fn(async (req: MultimodalRequest) => {
          capturedReq = req;
          return {
            content: "Next step targets host app-prod-04.",
            usage: { tokensIn: 120, tokensOut: 15 },
            provider: "anthropic",
            model: "claude-sonnet-4-20250514",
          };
        }),
      };

      const sixSteps = Array.from({ length: 6 }, (_, i) =>
        makeStep({
          id: `step-${i + 1}`,
          seq: i + 1,
          content: `Log entry for step ${i + 1}`,
        }),
      );
      const h = createHarness({
        steps: sixSteps,
        moduleRefAi: lazyAi,
      });

      const res = await h.service.askSideQuestion(
        SESSION_ID,
        {
          question: "Which host will the next step touch?",
          maxContextSteps: 4,
          modelRef: "anthropic/claude-sonnet-4-20250514#low",
        },
        ALICE,
      );

      expect(h.moduleRef!.get).toHaveBeenCalledWith(AiService, {
        strict: false,
      });
      expect(res.contextStepCount).toBe(4);
      expect(res.fallbackUsed).toBe(false);
      expect(res.modelUsed).toBe("anthropic/claude-sonnet-4-20250514");
      expect(capturedReq!.provider).toBe(
        "anthropic/claude-sonnet-4-20250514#low",
      );
      // Context should include the latest 4 steps (3..6), not step 1..2
      const userContent = String(capturedReq!.messages[1].content);
      expect(userContent).toContain("Step #3");
      expect(userContent).toContain("Step #6");
      expect(userContent).not.toContain("Step #1");
    });
  });

  describe("secret scrubbing", () => {
    it("redacts tokens, API keys, and sensitive JSON fields before sending context to LLM and in fallback output", async () => {
      const secretBearer = "Bearer super-secret-bearer-token-9988776655";
      const secretApiKey = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456";
      const secretEnv = "AUTOFLOW_TOKEN=very_secret_env_value_12345";
      const secretPass = "MyProdDbPassw0rd!2026";

      const sensitiveSteps = [
        makeStep({
          id: "step-sec-1",
          seq: 1,
          role: "tool",
          content: `curl -H "Authorization: ${secretBearer}" failed; ${secretEnv}; key=${secretApiKey}`,
        }),
      ];
      const sensitiveToolCalls = [
        makeToolCall({
          id: "tc-sec-1",
          stepId: "step-sec-1",
          argsJson: {
            host: "web-prod-02",
            password: secretPass,
            apiKey: secretApiKey,
          },
          resultJson: {
            preview: `headers: Authorization: ${secretBearer}`,
          },
        }),
      ];

      let capturedPrompt = "";
      const aiMock: Partial<AiService> = {
        getActiveRoute: jest.fn(async () => ({
          provider: "openai",
          model: "gpt-4o-mini",
        })),
        chatMultimodal: jest.fn(async (req: MultimodalRequest) => {
          capturedPrompt = String(req.messages[1].content);
          return {
            // Even if model echoes a secret pattern, final answer is scrubbed
            content: `Host web-prod-02 failed with Authorization: ${secretBearer}`,
            usage: { tokensIn: 80, tokensOut: 20 },
            provider: "openai",
            model: "gpt-4o-mini",
          };
        }),
      };

      const hLlm = createHarness({
        steps: sensitiveSteps,
        toolCalls: sensitiveToolCalls,
        aiService: aiMock,
      });
      const llmRes = await hLlm.service.askSideQuestion(
        SESSION_ID,
        { question: "What failed on step 1?" },
        ALICE,
      );

      for (const secret of [
        "super-secret-bearer-token-9988776655",
        secretApiKey,
        "very_secret_env_value_12345",
        secretPass,
      ]) {
        expect(capturedPrompt).not.toContain(secret);
        expect(llmRes.answer).not.toContain(secret);
      }
      expect(capturedPrompt).toContain("[REDACTED]");
      expect(llmRes.answer).toContain("[REDACTED]");

      // Also verify deterministic fallback path scrubs all secrets
      const hFallback = createHarness({
        steps: sensitiveSteps,
        toolCalls: sensitiveToolCalls,
      });
      const fbRes = await hFallback.service.askSideQuestion(
        SESSION_ID,
        { question: "What failed on step 1?" },
        ALICE,
      );
      expect(fbRes.fallbackUsed).toBe(true);
      for (const secret of [
        "super-secret-bearer-token-9988776655",
        secretApiKey,
        "very_secret_env_value_12345",
        secretPass,
      ]) {
        expect(fbRes.answer).not.toContain(secret);
      }
      expect(fbRes.answer).toContain("[REDACTED]");
    });
  });

  describe("graceful deterministic fallback when no LLM is configured or LLM fails", () => {
    it("degrades cleanly to deterministic context excerpt when AiService is absent", async () => {
      const h = createHarness({ moduleRefAi: "throw" });
      const res = await h.service.askSideQuestion(
        SESSION_ID,
        { question: "What did step 3 find in the nginx log?" },
        ALICE,
      );

      expect(res.fallbackUsed).toBe(true);
      expect(res.modelUsed).toBeNull();
      expect(res.ephemeral).toBe(true);
      expect(res.contextStepCount).toBe(4);
      expect(res.answer).toContain("Step #3");
      expect(res.answer).toContain("upstream timed out");
      expect(res.answer).toContain("read_nginx_log");
    });

    it("degrades cleanly when active AI route is disabled without invoking chatMultimodal", async () => {
      const chatSpy = jest.fn();
      const h = createHarness({
        aiService: {
          getActiveRoute: jest.fn(async () => ({
            provider: "disabled",
            model: "",
          })),
          chatMultimodal: chatSpy,
        },
      });

      const res = await h.service.askSideQuestion(
        SESSION_ID,
        { question: "第 3 步发现了什么？" },
        ALICE,
      );

      expect(chatSpy).not.toHaveBeenCalled();
      expect(res.fallbackUsed).toBe(true);
      expect(res.modelUsed).toBeNull();
      expect(res.answer).toContain("只读上下文摘录兜底");
      expect(res.answer).toContain("Step #3");
    });

    it("degrades cleanly instead of 500-crashing when chatMultimodal throws", async () => {
      const h = createHarness({
        aiService: {
          getActiveRoute: jest.fn(async () => ({
            provider: "openai",
            model: "gpt-4o-mini",
          })),
          chatMultimodal: jest.fn(async () => {
            throw new Error("upstream 503 service unavailable");
          }),
        },
      });

      const res = await h.service.askSideQuestion(
        SESSION_ID,
        { question: "Which host is next?" },
        ALICE,
      );

      expect(res.fallbackUsed).toBe(true);
      expect(res.modelUsed).toBeNull();
      expect(res.ephemeral).toBe(true);
      expect(res.answer).toContain("app-prod-04");
    });

    it("supports parameterized read-only SQL fallback when entity repositories are not mounted", async () => {
      const h = createHarness({ sqlOnlyDataSource: true });
      const res = await h.service.askSideQuestion(
        SESSION_ID,
        { question: "What did step 3 find?" },
        ALICE,
      );

      expect(h.sqlQuerySpy).toHaveBeenCalledTimes(2);
      for (const [sql] of h.sqlQuerySpy.mock.calls) {
        expect(String(sql).trim().toUpperCase().startsWith("SELECT ")).toBe(
          true,
        );
      }
      expect(res.contextStepCount).toBe(4);
      expect(res.fallbackUsed).toBe(true);
      expect(res.answer).toContain("Step #3");
    });
  });

  describe("input validation & controller security metadata", () => {
    it("validates SideQuestionDto boundaries (question, maxContextSteps, modelRef)", async () => {
      const valid = plainToInstance(SideQuestionDto, {
        question: "  What did step 3 find?  ",
        maxContextSteps: 12,
        modelRef: "openai/gpt-4o-mini",
      });
      expect(await validate(valid)).toHaveLength(0);
      expect(valid.question).toBe("What did step 3 find?");

      const emptyQ = plainToInstance(SideQuestionDto, { question: "   " });
      expect((await validate(emptyQ)).length).toBeGreaterThan(0);

      const tooLongQ = plainToInstance(SideQuestionDto, {
        question: "a".repeat(2001),
      });
      expect((await validate(tooLongQ)).length).toBeGreaterThan(0);

      const badStepsLow = plainToInstance(SideQuestionDto, {
        question: "ok",
        maxContextSteps: 3,
      });
      expect((await validate(badStepsLow)).length).toBeGreaterThan(0);

      const badStepsHigh = plainToInstance(SideQuestionDto, {
        question: "ok",
        maxContextSteps: 41,
      });
      expect((await validate(badStepsHigh)).length).toBeGreaterThan(0);
    });

    it("rejects malformed modelRef in service defense-in-depth", async () => {
      const h = createHarness();
      await expect(
        h.service.askSideQuestion(
          SESSION_ID,
          { question: "What happened?", modelRef: "bad/ref/extra/slash" },
          ALICE,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("declares @WriteGuard('agent_session_side_question', { scope: 'authenticated' }), @SkipTimeout(), and no @Roles coexistence", async () => {
      const handler = SideQuestionController.prototype.askSideQuestion;
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler) as
        WriteGuardMetadata | undefined;
      expect(writeGuard).toEqual({
        resource: "agent_session_side_question",
        scope: "authenticated",
      });
      expect(
        Reflect.getMetadata(ROLES_KEY, SideQuestionController),
      ).toBeUndefined();
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
      expect(
        Reflect.getMetadata(SKIP_TIMEOUT_KEY, SideQuestionController),
      ).toBe(true);

      // Verify controller converts missing user to explicit null (fail-closed)
      const h = createHarness();
      const ctrl = new SideQuestionController(h.service);
      await expect(
        ctrl.askSideQuestion(SESSION_ID, { question: "hi" }, undefined),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
