/**
 * W19 Token Meter 服务单测（内存 mock，无 DB）。
 */
import { AppError } from "../../../../common/errors/app-error";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { AgentBudgetService } from "../../runtime/agent-budget.service";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentTokenMeterService } from "../token-meter.service";
import { measureSessionTokens } from "../token-meter";

const SESSION = { id: "s-1", createdBy: "user:alice" };

function makeSessions(overrides: Record<string, unknown> = {}) {
  return {
    requireById: jest.fn(async (id: string) => ({ ...SESSION, id })),
    listSteps: jest.fn(async () => []),
    ...overrides,
  };
}

function makeBudget(maxTokens = 1000) {
  return {
    resolveContextWindow: () => ({
      maxTokens,
      minRecentMessages: 12,
      preemptUnrecoverable: false,
    }),
  };
}

function makeService(
  sessions: unknown,
  budget: unknown,
): AgentTokenMeterService {
  return new AgentTokenMeterService(
    sessions as AgentSessionService,
    budget as AgentBudgetService,
  );
}

const user = (username: string, role = UserRole.USER): AuthUser =>
  ({
    id: 1,
    username,
    email: `${username}@example.test`,
    role,
    isActive: true,
  }) as AuthUser;

describe("AgentTokenMeterService.getContextPressure", () => {
  it("读 session + listSteps，返回 measurement + usedRatio", async () => {
    const steps = [
      { seq: 1, role: "user", content: "hello" },
      {
        seq: 2,
        role: "assistant",
        content: "world",
        tokensIn: 100,
        tokensOut: 20,
      },
    ];
    const sessions = makeSessions({ listSteps: jest.fn(async () => steps) });
    const service = makeService(sessions, makeBudget(1000));

    const out = await service.getContextPressure("s-1");

    expect(sessions.requireById).toHaveBeenCalledWith("s-1");
    expect(sessions.listSteps).toHaveBeenCalledWith("s-1");
    expect(out.anchor).toBe("usage");
    expect(out.pressureTokens).toBe(100);
    expect(out.contextWindow).toBe(1000);
    expect(out.nodes).toEqual(
      measureSessionTokens({ steps, contextWindow: 1000 }).nodes,
    );
    expect(out.usedRatio).toBeCloseTo(out.projectedTokens / 1000);
    expect(out.pressureRatio).toBeCloseTo(100 / 1000);
    expect(out.remainingTokens).toBe(Math.max(0, 1000 - out.projectedTokens));
  });

  it("session 不存在 → AGENT_SESSION_NOT_FOUND，不再 listSteps", async () => {
    const notFound = new AppError("AGENT_SESSION_NOT_FOUND", {
      sessionId: "missing",
    });
    const sessions = makeSessions({
      requireById: jest.fn().mockRejectedValue(notFound),
    });
    const service = makeService(sessions, makeBudget());

    await expect(service.getContextPressure("missing")).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(sessions.listSteps).not.toHaveBeenCalled();
  });

  it("普通用户只能读本人会话；非本人与不存在同形 AGENT_SESSION_NOT_FOUND", async () => {
    const sessions = makeSessions({ listSteps: jest.fn(async () => []) });
    const service = makeService(sessions, makeBudget());

    await expect(
      service.getContextPressure("s-1", user("bob")),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(sessions.listSteps).not.toHaveBeenCalled();

    await expect(
      service.getContextPressure("s-1", user("alice")),
    ).resolves.toBeDefined();
    await expect(
      service.getContextPressure("s-1", user("root", UserRole.ADMIN)),
    ).resolves.toBeDefined();
  });

  it("contextWindow 取 AgentBudgetService.resolveContextWindow().maxTokens；抛错时回落默认 24000", async () => {
    const sessions = makeSessions();
    const custom = makeService(sessions, makeBudget(128_000));
    await expect(custom.getContextPressure("s-1")).resolves.toMatchObject({
      contextWindow: 128_000,
    });

    const broken = {
      resolveContextWindow: () => {
        throw new Error("config unavailable");
      },
    };
    const fallback = makeService(sessions, broken);
    await expect(fallback.getContextPressure("s-1")).resolves.toMatchObject({
      contextWindow: 24_000,
    });
  });
});
