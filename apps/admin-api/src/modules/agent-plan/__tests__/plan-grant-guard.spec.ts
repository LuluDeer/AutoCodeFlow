import {
  assertWithinPlanGrant,
  checkWithinPlanGrant,
  computeGrantHash,
  type PlanGrantSnapshot,
} from "../plan-grant-guard";
import { AgentPlanError } from "../agent-plan.errors";
import type { AgentPlanScope } from "../entities/agent-plan-card.entity";

const SECRET = "unit-test-secret";
const SESSION_ID = "session-1";

function makeGrant(
  scope: AgentPlanScope,
  overrides: Partial<PlanGrantSnapshot> = {},
): PlanGrantSnapshot {
  const grant: PlanGrantSnapshot = {
    cardId: "card-1",
    digest: "0123456789abcdef",
    version: 1,
    allowedScope: scope,
    approvedBy: "user:1",
    approvedAt: "2026-12-24T00:00:00.000Z",
    grantHash: "",
    ...overrides,
  };
  grant.grantHash = computeGrantHash(grant, SESSION_ID, SECRET);
  return grant;
}

function contextWith(grant: PlanGrantSnapshot | null): Record<string, unknown> {
  return grant ? { planGrant: grant, keepMe: true } : { keepMe: true };
}

const baseInput = {
  sessionId: SESSION_ID,
  toolName: "filesystem.write",
  tier: "write" as const,
  args: {},
  secret: SECRET,
  sessionKind: "plan",
};

describe("plan-grant-guard", () => {
  describe("非计划身份（闸门缺席）", () => {
    it("写工具原样放行，既有行为逐字不变", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: { keepMe: true },
        sessionKind: "build",
      });
      expect(verdict.allowed).toBe(true);
    });
  });

  describe("计划模式但无批准授权", () => {
    it("只读工具放行", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(null),
        tier: "read",
      });
      expect(verdict.allowed).toBe(true);
    });

    it("写工具拒绝，判据 PLAN_GRANT_REQUIRED", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(null),
      });
      expect(verdict.allowed).toBe(false);
      expect(verdict.reasonCode).toBe("PLAN_GRANT_REQUIRED");
    });

    it("危险工具同样拒绝", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(null),
        tier: "dangerous",
      });
      expect(verdict.reasonCode).toBe("PLAN_GRANT_REQUIRED");
    });
  });

  describe("持有批准授权", () => {
    const scope: AgentPlanScope = {
      tools: ["filesystem.write", "notes.create"],
      pathPrefixes: ["/tmp/plan"],
    };

    it("只读工具放行", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(makeGrant(scope)),
        tier: "read",
      });
      expect(verdict.allowed).toBe(true);
    });

    it("白名单内工具 + 允许路径放行", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(makeGrant(scope)),
        args: { path: "/tmp/plan/a.txt" },
      });
      expect(verdict.allowed).toBe(true);
    });

    it("白名单外工具拒绝，判据 PLAN_GRANT_SCOPE_DENIED", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(makeGrant(scope)),
        toolName: "shell.exec",
      });
      expect(verdict.allowed).toBe(false);
      expect(verdict.reasonCode).toBe("PLAN_GRANT_SCOPE_DENIED");
    });

    it("允许路径的子路径放行", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(makeGrant(scope)),
        args: { filePath: "/tmp/plan/sub/dir/b.md" },
      });
      expect(verdict.allowed).toBe(true);
    });

    it("前缀外路径拒绝", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(makeGrant(scope)),
        args: { path: "/tmp/other/c.txt" },
      });
      expect(verdict.reasonCode).toBe("PLAN_GRANT_SCOPE_DENIED");
    });

    it("相对路径逃逸前缀拒绝", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(makeGrant(scope)),
        args: { path: "/tmp/plan/../escape.txt" },
      });
      expect(verdict.allowed).toBe(false);
      expect(verdict.reasonCode).toBe("PLAN_GRANT_SCOPE_DENIED");
    });

    it("危险工具拒绝", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(makeGrant(scope)),
        tier: "dangerous",
      });
      expect(verdict.reasonCode).toBe("PLAN_GRANT_SCOPE_DENIED");
    });
  });

  describe("防篡改", () => {
    const scope: AgentPlanScope = {
      tools: ["notes.create"],
      pathPrefixes: ["/tmp/plan"],
    };

    it("授权范围被直接改库扩权但签名未更新 → PLAN_GRANT_TAMPERED", () => {
      const grant = makeGrant(scope);
      // 模拟直接改库：扩工具白名单，grantHash 仍是旧签名
      grant.allowedScope = {
        tools: ["notes.create", "shell.exec"],
        pathPrefixes: ["/"],
      };
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: { planGrant: grant },
      });
      expect(verdict.reasonCode).toBe("PLAN_GRANT_TAMPERED");
    });

    it("摘要指纹被改但签名未更新 → PLAN_GRANT_TAMPERED", () => {
      const grant = makeGrant(scope);
      grant.digest = "deadbeef";
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: { planGrant: grant },
      });
      expect(verdict.reasonCode).toBe("PLAN_GRANT_TAMPERED");
    });

    it("密钥不一致 → 判篡改", () => {
      const verdict = checkWithinPlanGrant({
        ...baseInput,
        contextJson: contextWith(makeGrant(scope)),
        secret: "another-secret",
      });
      expect(verdict.reasonCode).toBe("PLAN_GRANT_TAMPERED");
    });
  });

  describe("assertWithinPlanGrant 抛错版", () => {
    it("拒绝时抛 AgentPlanError 且带 errorCode", () => {
      expect.assertions(2);
      try {
        assertWithinPlanGrant({
          ...baseInput,
          contextJson: contextWith(null),
        });
      } catch (err) {
        expect(err).toBeInstanceOf(AgentPlanError);
        expect((err as AgentPlanError).errorCode).toBe(
          "AGENT_PLAN_GRANT_REQUIRED",
        );
      }
    });

    it("放行时不抛错", () => {
      expect(() =>
        assertWithinPlanGrant({
          ...baseInput,
          contextJson: contextWith(null),
          tier: "read",
        }),
      ).not.toThrow();
    });
  });
});
