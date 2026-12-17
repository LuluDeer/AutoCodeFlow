import { NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { AgentApproval } from "../entities/agent-approval.entity";
import { AgentController } from "../agent.controller";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";

/**
 * R303 · POST /agent/sessions/:id/grants/revoke-stale —— 批量撤销会话内 stale
 * 免审授权的装配层判据钉子。
 *
 * 钉住 brief：
 *  ① 策略快照缺席 → 503 `DEPENDENCY_UNAVAILABLE`，且**不调 service**（无法判定 stale
 *     绝不乱撤）；
 *  ② 正常路径：counts / keys / `auditRecorded` 与 service 归集一致；
 *  ③ 审计部分失败 → `auditRecorded=false` + `auditFailures` 含失败 key，**撤销仍成功
 *     返回**（best-effort，不回滚撤销）；
 *  ④ `requireById` 404 透传，不调 service；
 *  ⑤ 单行撤销端点重构后行为不变（响应形状逐字一致；audit 缺席仍 `auditRecorded=false`）。
 *
 * 装配：sessions / approvals / policySnapshot / audit 均为替身；控制器层直调方法，不经
 * HTTP 框架 / 守卫 / 全局管道。构造器位置：1 sessions、2 budget、3 approvals、4 queue、
 * 5..20 占位 null、21 policySnapshot、22 audit（既有 spec 定位参数纪律）。
 */

const SESSION = "11111111-1111-1111-1111-111111111111";
const KEY_A = "aprs-aaaaaaaa-0000-0000-0000-000000000001";
const KEY_B = "aprs-bbbbbbbb-0000-0000-0000-000000000002";
const KEY_C = "aprs-cccccccc-0000-0000-0000-000000000003";
const NOW = new Date("2026-12-17T00:00:00.000Z");

const POLICY = {
  writeRequiresApproval: false,
  dangerousRequiresApproval: true,
  allowDangerous: false,
};

interface AuditFake {
  log: jest.Mock;
}

function revokedRow(over: Partial<AgentApproval>): AgentApproval {
  return {
    approvalKey: KEY_A,
    sessionId: SESSION,
    scope: "session",
    status: "revoked",
    toolName: "stop_deployment",
    decidedBy: "carol",
    revokedBy: "alice",
    revokedAt: NOW,
    ...over,
  } as AgentApproval;
}

function makeHarness(opts: {
  snapshot?: { policy: typeof POLICY; executableSourceGate: boolean } | null;
  revoked?: AgentApproval[];
  skipped?: string[];
  truncated?: boolean;
  audit?: AuditFake | null;
  sessionNotFound?: boolean;
}) {
  const sessions = {
    requireById: jest.fn(async () => {
      if (opts.sessionNotFound) {
        throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: SESSION });
      }
      return { id: SESSION };
    }),
  };
  const approvals = {
    revokeStaleSessionGrants: jest.fn(async () => ({
      revoked: opts.revoked ?? [],
      skipped: opts.skipped ?? [],
      truncated: opts.truncated ?? false,
    })),
    // 单行撤销端点回归用。
    findByKey: jest.fn(),
    revokeSessionGrant: jest.fn(),
  };
  const policySnapshot = {
    getSnapshot: jest.fn(() => opts.snapshot ?? null),
  };
  const audit = opts.audit ?? null;
  const ctl = new AgentController(
    sessions as never,
    {} as never,
    approvals as never,
    null as never,
    ...Array(16).fill(null),
    policySnapshot as never,
    audit as never,
  );
  return { ctl, sessions, approvals, policySnapshot, audit };
}

const admin = { id: 1, username: "alice", role: "admin" } as never;

describe("R303 · 批量撤销 stale 授权端点", () => {
  it("① 快照缺席 → 503 DEPENDENCY_UNAVAILABLE，不调 service", async () => {
    const { ctl, approvals } = makeHarness({ snapshot: null });

    const err = await ctl
      .revokeStaleSessionGrants(SESSION, admin)
      .catch((e) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as AppError).errorCode).toBe(ErrorCode.DEPENDENCY_UNAVAILABLE);
    expect(approvals.revokeStaleSessionGrants).not.toHaveBeenCalled();
  });

  it("② 正常路径：counts / keys / auditRecorded 与 service 归集一致", async () => {
    const audit: AuditFake = { log: jest.fn(async () => undefined) };
    const rowA = revokedRow({
      approvalKey: KEY_A,
      toolName: "stop_deployment",
    });
    const rowB = revokedRow({
      approvalKey: KEY_B,
      toolName: "upgrade_deployment",
    });
    const { ctl, approvals } = makeHarness({
      snapshot: { policy: POLICY, executableSourceGate: true },
      revoked: [rowA, rowB],
      skipped: [KEY_C],
      audit,
    });

    const out = await ctl.revokeStaleSessionGrants(SESSION, admin);

    expect(approvals.revokeStaleSessionGrants).toHaveBeenCalledWith(
      SESSION,
      expect.any(String),
      "alice",
    );
    expect(out).toEqual({
      revokedCount: 2,
      skippedCount: 1,
      revoked: [
        {
          approvalKey: KEY_A,
          toolName: "stop_deployment",
          revokedBy: "alice",
          revokedAt: NOW,
        },
        {
          approvalKey: KEY_B,
          toolName: "upgrade_deployment",
          revokedBy: "alice",
          revokedAt: NOW,
        },
      ],
      skipped: [KEY_C],
      truncated: false,
      auditRecorded: true,
      auditFailures: [],
    });
    expect(audit.log).toHaveBeenCalledTimes(2);
  });

  it("③-a 审计部分失败：auditRecorded=false + auditFailures 含失败 key，撤销仍返回", async () => {
    const audit: AuditFake = {
      log: jest.fn(async (payload: { resourceId: string }) => {
        if (payload.resourceId === KEY_B) throw new Error("audit down");
      }),
    };
    const rowA = revokedRow({
      approvalKey: KEY_A,
      toolName: "stop_deployment",
    });
    const rowB = revokedRow({
      approvalKey: KEY_B,
      toolName: "upgrade_deployment",
    });
    const { ctl } = makeHarness({
      snapshot: { policy: POLICY, executableSourceGate: true },
      revoked: [rowA, rowB],
      skipped: [],
      audit,
    });

    const out = await ctl.revokeStaleSessionGrants(SESSION, admin);

    expect(out.revokedCount).toBe(2);
    expect(out.auditRecorded).toBe(false);
    expect(out.auditFailures).toEqual([KEY_B]);
    // 成功撤销的行仍在返回清单里，审计失败不回滚撤销。
    expect(out.revoked.map((r) => r.approvalKey)).toEqual([KEY_A, KEY_B]);
  });

  it("③-b 有界扫描截断：service 返回 truncated=true 时响应逐字透传", async () => {
    const audit: AuditFake = { log: jest.fn(async () => undefined) };
    const row = revokedRow({ approvalKey: KEY_A });
    const { ctl } = makeHarness({
      snapshot: { policy: POLICY, executableSourceGate: true },
      revoked: [row],
      skipped: [],
      truncated: true,
      audit,
    });

    const out = await ctl.revokeStaleSessionGrants(SESSION, admin);

    expect(out).toEqual({
      revokedCount: 1,
      skippedCount: 0,
      revoked: [
        {
          approvalKey: KEY_A,
          toolName: "stop_deployment",
          revokedBy: "alice",
          revokedAt: NOW,
        },
      ],
      skipped: [],
      truncated: true,
      auditRecorded: true,
      auditFailures: [],
    });
  });

  it("④ requireById 404 透传，不调 service", async () => {
    const { ctl, approvals } = makeHarness({
      snapshot: { policy: POLICY, executableSourceGate: true },
      sessionNotFound: true,
    });

    const err = await ctl
      .revokeStaleSessionGrants(SESSION, admin)
      .catch((e) => e);

    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as AppError).errorCode).toBe("AGENT_SESSION_NOT_FOUND");
    expect(approvals.revokeStaleSessionGrants).not.toHaveBeenCalled();
  });
});

describe("R303 · 单行撤销端点重构后回归", () => {
  it("⑤-a 响应形状逐字不变：{ ok, grant:{ approvalKey,status,revokedBy,revokedAt }, auditRecorded }", async () => {
    const audit: AuditFake = { log: jest.fn(async () => undefined) };
    const row = revokedRow({ approvalKey: KEY_A });
    const { ctl, approvals } = makeHarness({ audit });
    approvals.findByKey.mockResolvedValue({
      approvalKey: KEY_A,
      sessionId: SESSION,
      scope: "session",
      status: "granted",
    });
    approvals.revokeSessionGrant.mockResolvedValue(row);

    const out = await ctl.revokeSessionGrant(SESSION, KEY_A, admin);

    expect(out).toEqual({
      ok: true,
      grant: {
        approvalKey: KEY_A,
        status: "revoked",
        revokedBy: "alice",
        revokedAt: NOW,
      },
      auditRecorded: true,
    });
  });

  it("⑤-b audit 缺席（null）：单行端点仍 ok:true / auditRecorded:false，不抛", async () => {
    const row = revokedRow({ approvalKey: KEY_A });
    const { ctl, approvals } = makeHarness({ audit: null });
    approvals.findByKey.mockResolvedValue({
      approvalKey: KEY_A,
      sessionId: SESSION,
      scope: "session",
      status: "granted",
    });
    approvals.revokeSessionGrant.mockResolvedValue(row);

    const out = await ctl.revokeSessionGrant(SESSION, KEY_A, admin);

    expect(out.ok).toBe(true);
    expect(out.auditRecorded).toBe(false);
  });
});

describe("R307-A · 批量撤销的可选 reason", () => {
  function makeBatch(audit: AuditFake) {
    const rowA = revokedRow({
      approvalKey: KEY_A,
      toolName: "stop_deployment",
    });
    const rowB = revokedRow({
      approvalKey: KEY_B,
      toolName: "upgrade_deployment",
    });
    const { ctl } = makeHarness({
      snapshot: { policy: POLICY, executableSourceGate: true },
      revoked: [rowA, rowB],
      skipped: [],
      audit,
    });
    return { ctl, rows: [rowA, rowB] };
  }

  it("⑥ 批量带 reason：每一条被撤行的审计 detail 都带同一 reason；响应不回显", async () => {
    const audit: AuditFake = { log: jest.fn(async () => undefined) };
    const { ctl, rows } = makeBatch(audit);

    const out = await ctl.revokeStaleSessionGrants(SESSION, admin, {
      reason: "  策略已切换，批量收回  ",
    });

    expect(out.auditRecorded).toBe(true);
    for (const item of out.revoked) {
      expect(item).not.toHaveProperty("reason");
    }
    expect(audit.log).toHaveBeenCalledTimes(rows.length);
    for (const call of audit.log.mock.calls) {
      expect(call[0].detail.reason).toBe("策略已切换，批量收回");
    }
  });
});
