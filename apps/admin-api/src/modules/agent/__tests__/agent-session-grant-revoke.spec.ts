import type { Repository } from "typeorm";

import { ConflictException, NotFoundException } from "@nestjs/common";

import { AgentController } from "../agent.controller";
import { AgentApprovalsService } from "../runtime/agent-approvals.service";
import type { AgentApproval } from "../entities/agent-approval.entity";
import { AppError } from "../../../common/errors/app-error";
import { computeApprovalPolicyFingerprint } from "../runtime/agent-approvals.service";

/**
 * R298-A · 会话级免审授权撤销闭环（后端 + 条件写）。
 *
 * 钉住 brief：
 *  ① 撤销 active session 行 → 落 status=revoked / revokedAt / revokedBy；随后
 *     `listActiveSessionGrants` 查不到、`findActiveSessionGrant` 同参返回 null；
 *  ② 二次撤销 → 409 `AGENT_APPROVAL_ALREADY_DECIDED`（params 带 status=revoked）；
 *  ③ `scope='once'` 的 granted 行 → 409（非会话级不可撤销）；
 *  ④ 不存在的 key → service 返回 null；
 *  ⑤ 控制器层归属不符 → 409 `AGENT_APPROVAL_SESSION_MISMATCH`；不存在 → 404；
 *  ⑥ grant / deny / consume 既有语义不在本片改动面（回归由既有 spec 覆盖）。
 *
 * 装配：真实 `AgentApprovalsService` + 内存假仓储（谓词逐键求值，识别 IsNull /
 * MoreThan FindOperator）；控制器层直调方法，不经 HTTP 框架 / 守卫 / 全局管道。
 */

const SESSION = "11111111-1111-1111-1111-111111111111";
const OTHER_SESSION = "22222222-2222-2222-2222-222222222222";
const KEY = "aprs-11111111-1111-1111-1111-111111111111-abcdef1234567890";
const DIGEST = "d".repeat(64);
const FP = computeApprovalPolicyFingerprint({
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
});
const EARLY = new Date("2026-12-10T00:00:00.000Z");
const LATE = new Date("2026-12-17T00:00:00.000Z");
const NOW = new Date("2026-12-10T08:00:00.000Z");

function sessionGrantRow(over: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: "row-1",
    approvalKey: KEY,
    sessionId: SESSION,
    toolName: "stop_deployment",
    reason: "会话级授权（派生自审批单 apr-x）：本会话内同参免审",
    argsDigest: DIGEST,
    preview: null,
    status: "granted",
    scope: "session",
    policyFingerprint: FP,
    expiresAt: LATE,
    decidedBy: "alice",
    decidedAt: EARLY,
    consumedAt: null,
    revokedAt: null,
    revokedBy: null,
    createdAt: EARLY,
    ...over,
  } as AgentApproval;
}

/** 判断 FindOperator（IsNull / MoreThan 等）还是裸值。 */
function matchValue(rowVal: unknown, whereVal: unknown): boolean {
  if (whereVal && typeof whereVal === "object" && "_type" in whereVal) {
    const op = whereVal as { _type: string; _value: unknown };
    if (op._type === "isNull") return rowVal == null;
    if (op._type === "moreThan") {
      const bound = op._value as Date;
      return rowVal instanceof Date && rowVal > bound;
    }
    return false;
  }
  return rowVal === whereVal;
}

function matches(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([k, v]) => matchValue(row[k], v));
}

/** 忠实模拟 TypeORM 的最小内存表（update 条件写返回 affected 行数）。 */
function makeRepo(initial: AgentApproval[]) {
  const table = initial.map((r) => ({ ...r }));
  const repo = {
    __table: table,
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      const hit = table.find((r) => matches(r, opts.where));
      return hit ? { ...hit } : null;
    }),
    find: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return table.filter((r) => matches(r, opts.where)).map((r) => ({ ...r }));
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        const hits = table.filter((r) => matches(r, criteria));
        for (const r of hits) Object.assign(r, patch);
        return { affected: hits.length };
      },
    ),
  };
  return repo;
}

function makeService(rows: AgentApproval[]) {
  const repo = makeRepo(rows);
  const svc = new AgentApprovalsService(
    repo as unknown as Repository<AgentApproval>,
  );
  return { repo, svc };
}

describe("R298-A · service 级：撤销会话级免审授权（真实 service + 内存仓储）", () => {
  it("① 撤销 active session 行 → revoked 落值；active 列表与同参命中均查不到", async () => {
    const { repo, svc } = makeService([sessionGrantRow()]);

    const out = await svc.revokeSessionGrant(KEY, "bob", NOW);

    expect(out).not.toBeNull();
    expect(out?.status).toBe("revoked");
    expect(out?.revokedAt).toBe(NOW);
    expect(out?.revokedBy).toBe("bob");

    // 撤销后只读面查不到该行。
    const active = await svc.listActiveSessionGrants(SESSION);
    expect(active).toHaveLength(0);

    // 同参准入命中返回 null（三项校验谓词 + revokedAt IsNull 双保险）。
    const hit = await svc.findActiveSessionGrant({
      sessionId: SESSION,
      toolName: "stop_deployment",
      argsDigest: DIGEST,
      policyFingerprint: FP,
    });
    expect(hit).toBeNull();

    // 落库行确实翻转。
    const stored = repo.__table[0];
    expect(stored.status).toBe("revoked");
    expect(stored.revokedAt).toBe(NOW);
    expect(stored.revokedBy).toBe("bob");
  });

  it("② 二次撤销 → 409 ALREADY_DECIDED，params.status 为 revoked", async () => {
    const { svc } = makeService([sessionGrantRow()]);
    await svc.revokeSessionGrant(KEY, "bob", NOW);

    const err = await svc.revokeSessionGrant(KEY, "carol", NOW).catch((e) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as AppError).errorCode).toBe("AGENT_APPROVAL_ALREADY_DECIDED");
    expect((err as AppError).params?.status).toBe("revoked");
    expect((err as AppError).params?.scope).toBe("session");
  });

  it("③ scope='once' 的 granted 行 → 409（非会话级授权不可撤销）", async () => {
    const onceRow = sessionGrantRow({ scope: "once" });
    const { svc } = makeService([onceRow]);

    const err = await svc.revokeSessionGrant(KEY, "bob", NOW).catch((e) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as AppError).errorCode).toBe("AGENT_APPROVAL_ALREADY_DECIDED");
    expect((err as AppError).params?.scope).toBe("once");
    expect(String((err as AppError).params?.detail)).toContain("非会话级");
  });

  it("④ 不存在的 key → 返回 null（不抛错）", async () => {
    const { svc } = makeService([sessionGrantRow()]);
    const out = await svc.revokeSessionGrant("aprs-missing", "bob", NOW);
    expect(out).toBeNull();
  });

  it("③-b 已 denied 的 session 行 → 409（非 granted 不可撤销）", async () => {
    const denied = sessionGrantRow({ status: "denied" });
    const { svc } = makeService([denied]);

    const err = await svc.revokeSessionGrant(KEY, "bob", NOW).catch((e) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as AppError).errorCode).toBe("AGENT_APPROVAL_ALREADY_DECIDED");
    expect((err as AppError).params?.status).toBe("denied");
  });
});

/** 控制器装配：service / sessions 为替身，直调方法不经守卫与管道。 */
function makeControllerHarness(opts: {
  approval?: Partial<AgentApproval> | null;
  revokeResult?: Partial<AgentApproval> | null;
}) {
  const sessions = {
    requireById: jest.fn(async () => ({ id: SESSION })),
  };
  const approvals = {
    findByKey: jest.fn(async () => opts.approval ?? null),
    revokeSessionGrant: jest.fn(async () => opts.revokeResult ?? null),
  };
  const ctl = new AgentController(
    sessions as never,
    {} as never,
    approvals as never,
    null as never,
    null,
  );
  return { ctl, sessions, approvals };
}

const admin = { id: 1, username: "alice", role: "admin" } as never;

describe("R298-A · 控制器装配层：归属 / 存在性 / 范围校验", () => {
  it("⑤ 归属不符 → 409 AGENT_APPROVAL_SESSION_MISMATCH，不调撤销", async () => {
    const { ctl, approvals } = makeControllerHarness({
      approval: {
        approvalKey: KEY,
        sessionId: OTHER_SESSION,
        scope: "session",
        status: "granted",
      },
    });

    const err = await ctl
      .revokeSessionGrant(SESSION, KEY, admin)
      .catch((e) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as AppError).errorCode).toBe("AGENT_APPROVAL_SESSION_MISMATCH");
    expect(approvals.revokeSessionGrant).not.toHaveBeenCalled();
  });

  it("⑤-b 审批单不存在 → 404 AGENT_APPROVAL_NOT_FOUND", async () => {
    const { ctl, approvals } = makeControllerHarness({ approval: null });

    const err = await ctl
      .revokeSessionGrant(SESSION, KEY, admin)
      .catch((e) => e);

    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as AppError).errorCode).toBe("AGENT_APPROVAL_NOT_FOUND");
    expect(approvals.revokeSessionGrant).not.toHaveBeenCalled();
  });

  it("⑤-c once 范围 → 409 ALREADY_DECIDED，不调 service 撤销", async () => {
    const { ctl, approvals } = makeControllerHarness({
      approval: {
        approvalKey: KEY,
        sessionId: SESSION,
        scope: "once",
        status: "granted",
      },
    });

    const err = await ctl
      .revokeSessionGrant(SESSION, KEY, admin)
      .catch((e) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as AppError).errorCode).toBe("AGENT_APPROVAL_ALREADY_DECIDED");
    expect(String((err as AppError).params?.detail)).toContain("非会话级");
    expect(approvals.revokeSessionGrant).not.toHaveBeenCalled();
  });

  it("⑤-d 成功路径 → { ok:true, grant:{ approvalKey,status,revokedBy,revokedAt } }", async () => {
    const revokedRow = {
      approvalKey: KEY,
      sessionId: SESSION,
      scope: "session" as const,
      status: "revoked" as const,
      revokedBy: "alice",
      revokedAt: NOW,
    };
    const { ctl, approvals } = makeControllerHarness({
      approval: {
        approvalKey: KEY,
        sessionId: SESSION,
        scope: "session",
        status: "granted",
      },
      revokeResult: revokedRow,
    });

    const out = await ctl.revokeSessionGrant(SESSION, KEY, admin);

    expect(out).toEqual({
      ok: true,
      grant: {
        approvalKey: KEY,
        status: "revoked",
        revokedBy: "alice",
        revokedAt: NOW,
      },
      // R300-A：harness 未装配 audit（定位参数末尾缺席）⇒ auditRecorded=false，
      // 撤销仍 2xx。
      auditRecorded: false,
    });
    expect(approvals.revokeSessionGrant).toHaveBeenCalledWith(KEY, "alice");
  });
});
