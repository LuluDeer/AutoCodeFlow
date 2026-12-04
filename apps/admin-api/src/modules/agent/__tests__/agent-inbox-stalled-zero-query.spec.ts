/**
 * R3（api-runtime-round2）· 收件箱卡点行的判据**零额外查询**。
 *
 * 判据：
 *   a) N 行卡点 ⇒ `findByKey` / `findOne` 调用 **0 次**（修复前 = N 次：
 *      `pending()` 逐行调 `approvalsService.explainConsumeFailure()`，后者每行
 *      发一次 `findOne`）；
 *   b) `stalledItems` 查询必须带列投影（判定列 + 展示列），不取整实体。
 *
 * 反证口径：把收件箱的判据改回逐行调用服务方法（R3 修复前的形态），
 * 本文件的 a) 用例会红 —— 收到 N 次而非 0 次。
 */
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { AgentApproval } from "../entities/agent-approval.entity";
import {
  AgentApprovalsService,
  computeApprovalPolicyFingerprint,
} from "../runtime/agent-approvals.service";
import { AgentInboxService } from "../runtime/agent-inbox.service";

const S1 = "11111111-1111-4111-8111-111111111111";
const FP = computeApprovalPolicyFingerprint({
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
});
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.test",
  role: UserRole.ADMIN,
  isActive: true,
};

function approval(over: Partial<AgentApproval>): AgentApproval {
  return {
    id: `row-${over.approvalKey ?? "x"}`,
    approvalKey: "apr-x",
    sessionId: S1,
    toolName: "write_file",
    reason: "write requires approval",
    argsDigest: null,
    preview: null,
    status: "granted",
    scope: "once",
    policyFingerprint: FP,
    expiresAt: null,
    decidedBy: "admin",
    decidedAt: new Date("2026-12-01T00:00:00.000Z"),
    consumedAt: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    ...over,
  } as AgentApproval;
}

function idsOf(value: unknown): string[] | null {
  if (!value) return null;
  const op = value as { _value?: unknown; value?: unknown };
  const raw = op._value ?? op.value ?? value;
  return Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === "string")
    : [];
}

function harness(stalledCount: number) {
  const rows = Array.from({ length: stalledCount }, (_, i) =>
    approval({ approvalKey: `apr-stalled-${i}` }),
  );

  const filterRows = (where?: Record<string, unknown>) => {
    const status = where?.status as string | undefined;
    const scope = where?.scope as string | undefined;
    const ids = idsOf(where?.sessionId);
    return rows.filter(
      (r) =>
        (!status || r.status === status) &&
        (!scope || r.scope === scope) &&
        (!ids || ids.includes(r.sessionId)),
    );
  };

  const approvals = {
    find: jest.fn(
      async (args: {
        where?: Record<string, unknown>;
        order?: { decidedAt?: string; createdAt?: string };
        take?: number;
      }) => {
        let out = filterRows(args?.where);
        if (args?.order?.decidedAt === "ASC") {
          out = [...out].sort(
            (a, b) =>
              (a.decidedAt?.getTime() ?? 0) - (b.decidedAt?.getTime() ?? 0),
          );
        }
        if (args?.order?.createdAt === "ASC") {
          out = [...out].sort(
            (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
          );
        }
        return out.slice(0, args?.take ?? 100);
      },
    ),
    count: jest.fn(
      async (args: { where?: Record<string, unknown> }) =>
        filterRows(args?.where).length,
    ),
    createQueryBuilder: jest.fn(() => {
      const params: Record<string, unknown> = {};
      const qb = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn((_sql: string, p?: Record<string, unknown>) => {
          if (p) Object.assign(params, p);
          return qb;
        }),
        andWhere: jest.fn((_sql: string, p?: Record<string, unknown>) => {
          if (p) Object.assign(params, p);
          return qb;
        }),
        getRawOne: jest.fn(async () => ({ n: "0" })),
      };
      return qb;
    }),
    findOne: jest.fn(async (args: { where?: { approvalKey?: string } }) => {
      return (
        rows.find((r) => r.approvalKey === args?.where?.approvalKey) ?? null
      );
    }),
  };

  const sessionRepo = {
    find: jest.fn(async () => []),
    count: jest.fn(async () => 0),
  };
  const sessionService = {
    list: jest.fn(async () => ({ items: [], total: 0 })),
  };
  const backlog = {
    findBacklogged: jest.fn(async () => ({
      sessionIds: [],
      count: 0,
      probed: 0,
      truncated: false,
    })),
  };
  const queueStall = {
    inspect: jest.fn(async () => ({
      stalled: false,
      reason: null,
      pendingJobs: 0,
      degraded: false,
      degradedCounts: false,
      workersKnown: true,
      snapshot: {},
    })),
  };
  const deployments = {
    findAll: jest.fn(async () => ({ data: [], total: 0 })),
  };
  const config = { get: jest.fn(() => undefined) };
  const approvalsService = new AgentApprovalsService(approvals as never);
  const findByKeySpy = jest.spyOn(approvalsService, "findByKey");

  const svc = new AgentInboxService(
    approvals as never,
    sessionRepo as never,
    sessionService as never,
    backlog as never,
    queueStall as never,
    deployments as never,
    config as never,
    approvalsService,
  );
  return { svc, approvals, findByKeySpy };
}

describe("R3 · 收件箱 pending() 卡点行零额外查询", () => {
  it("a) N=5 行卡点 ⇒ findByKey / findOne 调用 0 次（修复前 = 5 次）", async () => {
    const { svc, approvals, findByKeySpy } = harness(5);

    const res = await svc.pending({ limit: 100, viewer: ADMIN });

    expect(res.stalled).toHaveLength(5);
    // 修复前：每行一次 explainConsumeFailure → findByKey → findOne（5 次）。
    expect(findByKeySpy).toHaveBeenCalledTimes(0);
    expect(approvals.findOne).toHaveBeenCalledTimes(0);
    expect(res.degraded).toBe(false);
  });

  it("b) stalledItems 查询按列投影：判定列 + 展示列（不取整实体）", async () => {
    const { svc, approvals } = harness(1);

    await svc.pending({ limit: 100, viewer: ADMIN });

    const stalledCall = (
      approvals.find.mock.calls as unknown as Array<
        [{ where?: Record<string, unknown>; select?: Record<string, boolean> }]
      >
    ).find(([args]) => args?.where?.status === "granted")?.[0];
    expect(stalledCall?.select).toEqual({
      approvalKey: true,
      sessionId: true,
      toolName: true,
      decidedAt: true,
      status: true,
      policyFingerprint: true,
    });
  });
});
