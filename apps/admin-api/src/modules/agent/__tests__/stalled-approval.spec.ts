/**
 * 已批准但未消费（granted 未 consumed）的审批卡点读面。
 *
 * 这里用内存替身钉住四件事：卡点行与 pending 分列、原因两态（`missing` 在
 * 收件箱路径不可达——行来自本次查询；该分支由纯函数等价表单独覆盖）、
 * viewer scope、consumed 反证。所有原因文案均为固定短句，不拼审计细节。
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
const S2 = "22222222-2222-4222-8222-222222222222";
const FP = computeApprovalPolicyFingerprint({
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
});

const USER: AuthUser = {
  id: 7,
  username: "u1",
  email: "u1@example.test",
  role: UserRole.USER,
  isActive: true,
};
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
    status: "pending",
    scope: "once",
    policyFingerprint: FP,
    expiresAt: null,
    decidedBy: null,
    decidedAt: new Date("2026-11-29T00:00:00.000Z"),
    consumedAt: null,
    createdAt: new Date("2026-11-29T00:00:00.000Z"),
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

function harness(opts: {
  rows: AgentApproval[];
  sessionRows?: Array<{ id: string; title: string | null; createdBy: string }>;
  failStalledCount?: boolean;
}) {
  const rows = opts.rows;
  const sessionRows = opts.sessionRows ?? [
    { id: S1, title: "S1 title", createdBy: "user:u1" },
    { id: S2, title: "S2 title", createdBy: "user:u2" },
  ];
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
    count: jest.fn(async (args: { where?: Record<string, unknown> }) => {
      if (opts.failStalledCount && args?.where?.status === "granted") {
        throw new Error("stalled count down");
      }
      return filterRows(args?.where).length;
    }),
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
        getRawOne: jest.fn(async () => {
          const ids = params.sessionIds as string[] | undefined;
          const scoped = ids
            ? rows.filter(
                (r) =>
                  r.status === params.status &&
                  r.scope === params.scope &&
                  ids.includes(r.sessionId),
              )
            : filterRows({
                status: params.status,
                scope: params.scope,
              });
          return { n: String(new Set(scoped.map((r) => r.sessionId)).size) };
        }),
      };
      return qb;
    }),
    /** R3：真服务的 `findByKey` 会把查行落到这里；收件箱不应再触发它。 */
    findOne: jest.fn(async (args: { where?: { approvalKey?: string } }) => {
      return (
        rows.find((r) => r.approvalKey === args?.where?.approvalKey) ?? null
      );
    }),
  };

  const sessionRepo = {
    find: jest.fn(async (args: { where?: Record<string, unknown> }) => {
      const ids = idsOf(args?.where?.id) ?? idsOf(args?.where?.createdBy);
      return sessionRows
        .filter((s) => !ids || ids.includes(s.id) || ids.includes(s.createdBy))
        .map((s) => ({ id: s.id, title: s.title, createdBy: s.createdBy }));
    }),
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
  return { svc, approvals, approvalsService, findByKeySpy };
}

describe("stalled approvals · pending 响应卡点行", () => {
  it("granted 未 consumed 进 stalled；pending 口径不变；原因两态正确", async () => {
    const { svc, findByKeySpy } = harness({
      rows: [
        approval({ approvalKey: "apr-pending", status: "pending" }),
        approval({
          approvalKey: "apr-policy",
          status: "granted",
          policyFingerprint: "stale-fingerprint",
        }),
        approval({ approvalKey: "apr-not-granted", status: "granted" }),
        approval({
          approvalKey: "apr-null-fingerprint",
          status: "granted",
          policyFingerprint: null,
        }),
        approval({
          approvalKey: "apr-consumed",
          status: "consumed",
          consumedAt: new Date("2026-11-29T01:00:00.000Z"),
        }),
      ],
    });

    const res = await svc.pending({ limit: 100, viewer: ADMIN });

    expect(res.items.map((r) => r.approvalKey)).toEqual(["apr-pending"]);
    expect(res.total).toBe(1);
    expect(res.returned).toBe(1);
    expect(res.truncated).toBe(false);
    expect(res.stalled.map((r) => r.approvalKey).sort()).toEqual([
      "apr-not-granted",
      "apr-null-fingerprint",
      "apr-policy",
    ]);
    expect(res.stalledTotal).toBe(3);
    expect(res.degraded).toBe(false);

    const byKey = new Map(res.stalled.map((r) => [r.approvalKey, r]));
    expect(byKey.get("apr-policy")).toMatchObject({
      sessionId: S1,
      sessionTitle: "S1 title",
      toolName: "write_file",
      consumeFailure: "policy_changed",
      decidedAt: "2026-11-29T00:00:00.000Z",
    });
    expect(byKey.get("apr-not-granted")?.consumeFailure).toBe("not_granted");
    expect(byKey.get("apr-null-fingerprint")?.consumeFailure).toBe(
      "policy_changed",
    );
    expect(
      res.stalled.every(
        (r) => !!r.reason && !/token|secret|\/|\\/.test(r.reason),
      ),
    ).toBe(true);
    expect(
      [...res.items, ...res.stalled].some(
        (r) => r.approvalKey === "apr-consumed",
      ),
    ).toBe(false);

    // R3：卡点原因不再逐行查库（详见 agent-inbox-stalled-zero-query.spec.ts）。
    expect(findByKeySpy).not.toHaveBeenCalled();
  });

  it("viewer scope 生效：普通用户只见本人会话的卡点单，ADMIN 见全部", async () => {
    const { svc } = harness({
      rows: [
        approval({ approvalKey: "apr-u1", status: "granted", sessionId: S1 }),
        approval({ approvalKey: "apr-u2", status: "granted", sessionId: S2 }),
      ],
    });

    const userRes = await svc.pending({ viewer: USER });
    expect(userRes.stalled.map((r) => r.approvalKey)).toEqual(["apr-u1"]);
    expect(userRes.stalledTotal).toBe(1);

    const adminRes = await svc.pending({ viewer: ADMIN });
    expect(adminRes.stalled.map((r) => r.approvalKey).sort()).toEqual([
      "apr-u1",
      "apr-u2",
    ]);
    expect(adminRes.stalledTotal).toBe(2);
  });

  it("stalledTotal 读失败 ⇒ null + degraded，pending.total 保持原值", async () => {
    const { svc } = harness({
      rows: [
        approval({ approvalKey: "apr-pending", status: "pending" }),
        approval({ approvalKey: "apr-policy", status: "granted" }),
      ],
      failStalledCount: true,
    });

    const res = await svc.pending({ viewer: ADMIN });
    expect(res.total).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(res.stalledTotal).toBeNull();
    expect(res.stalled).toHaveLength(1);
    expect(res.degraded).toBe(true);
  });
});
