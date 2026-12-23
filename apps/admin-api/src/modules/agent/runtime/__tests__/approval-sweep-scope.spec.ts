import { FindOperator } from "typeorm";

import { AgentApprovalsService } from "../agent-approvals.service";
import { AgentSessionService } from "../agent-session.service";

/**
 * waiting_input sweep 的跳过判据只允许看「需要人工处置」的一次性审批单。
 * 这里用内存仓储逐键求值 TypeORM where（含 In 操作符），让 scope 过滤缺失
 * 在 service 层就能稳定复现，而不依赖真实 PG。
 */
function makeRepo(initial: Array<Record<string, unknown>>) {
  const table = initial.map((row) => ({ ...row }));
  const matches = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ): boolean =>
    Object.entries(where).every(([key, expected]) => {
      if (!(expected instanceof FindOperator)) return row[key] === expected;
      if (expected.type === "in") {
        return (expected.value as unknown[]).includes(row[key]);
      }
      throw new Error(`unexpected FindOperator: ${String(expected.type)}`);
    });

  return {
    find: jest.fn(
      async (options: { where: Record<string, unknown>; take?: number }) =>
        table
          .filter((row) => matches(row, options.where))
          .slice(0, options.take),
    ),
  };
}

const derivedGrant = (expiresAt: Date): Record<string, unknown> => ({
  approvalKey: "aprs-s-1-0123456789abcdef",
  sessionId: "s-1",
  toolName: "stop_deployment",
  reason: "会话级授权（派生）",
  argsDigest: "a".repeat(64),
  preview: null,
  policyFingerprint: "f".repeat(64),
  status: "granted",
  scope: "session",
  decidedBy: "alice",
  decidedAt: new Date("2026-01-01T00:00:00Z"),
  expiresAt,
});

const onceApproval = (
  status: "pending" | "granted",
): Record<string, unknown> => ({
  approvalKey: "apr-s-1-0123456789abcdef",
  sessionId: "s-1",
  toolName: "stop_deployment",
  reason: "人工审批",
  argsDigest: "a".repeat(64),
  preview: null,
  policyFingerprint: "f".repeat(64),
  status,
  scope: "once",
  decidedBy: status === "granted" ? "alice" : null,
  decidedAt: status === "granted" ? new Date("2026-01-01T00:00:00Z") : null,
  expiresAt: null,
});

describe("AgentApprovalsService · hasPendingOrGrantedForSession 的 scope 口径", () => {
  it("只有未过期的 scope:session granted 派生行且无 once 单 → false", async () => {
    const repo = makeRepo([
      derivedGrant(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)),
    ]);
    const svc = new AgentApprovalsService(repo as never);

    await expect(svc.hasPendingOrGrantedForSession("s-1")).resolves.toBe(false);
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ sessionId: "s-1", scope: "once" }),
      }),
    );
  });

  it("scope:once + pending → true", async () => {
    const repo = makeRepo([onceApproval("pending")]);
    const svc = new AgentApprovalsService(repo as never);

    await expect(svc.hasPendingOrGrantedForSession("s-1")).resolves.toBe(true);
  });

  it("scope:once + granted（尚未 consume）→ true", async () => {
    const repo = makeRepo([onceApproval("granted")]);
    const svc = new AgentApprovalsService(repo as never);

    await expect(svc.hasPendingOrGrantedForSession("s-1")).resolves.toBe(true);
  });
});

/** waiting_input sweep 的**实际副作用**：派生行不算人工待处置，必须收敛。 */
describe("AgentSessionService · sweepAbandonedWaitingInput 的审批跳过口径", () => {
  it("只有 scope:session 派生授权（无 once 单）→ 收敛 failed", async () => {
    const sessions = {
      find: jest.fn(async () => [
        { id: "s-derived", waitingFor: "等待审批 aprs-derived" },
      ]),
      findOne: jest.fn(async () => ({
        id: "s-derived",
        kind: "ops_watch",
        status: "waiting_input",
        waitingFor: "等待审批 aprs-derived",
        totalSteps: 1,
        totalTokensIn: 1,
        totalTokensOut: 1,
        resultJson: null,
        summary: null,
      })),
      update: jest.fn(async () => ({ affected: 1 })),
    };
    const approvals = new AgentApprovalsService(
      makeRepo([derivedGrant(new Date(Date.now() + 60_000))]) as never,
    );
    const svc = new AgentSessionService(
      sessions as never,
      { find: jest.fn(async () => []) } as never,
      {
        create: jest.fn(),
        save: jest.fn(),
        find: jest.fn(),
        update: jest.fn(),
      } as never,
      { resolveBudget: jest.fn() } as never,
      { sessionFinished: jest.fn() } as never,
      null,
      approvals as never,
    );

    await expect(svc.sweepAbandonedWaitingInput()).resolves.toBe(1);
    expect(sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s-derived" }),
      expect.objectContaining({
        status: "failed",
        errorMessage: expect.stringContaining("等待输入超时"),
      }),
    );
  });
});
