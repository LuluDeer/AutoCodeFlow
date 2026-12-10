import type { AgentApproval } from "../entities/agent-approval.entity";
import { AgentController } from "../agent.controller";
import { AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION } from "../runtime/agent-approvals.service";

/**
 * R300-A · 撤销会话级免审授权 → 通用 append-only `audit_logs` 落证（best-effort）。
 *
 * 钉住 brief：
 *  ① 正常路径：`audit.log` 恰好一次，payload action/resource/resourceId 正确，
 *     detail 只含脱敏核对字段；响应 `auditRecorded === true`；
 *  ② `audit.log` reject → 撤销仍 `ok:true`、`auditRecorded === false`，记
 *     `logger.error`，不回滚撤销；
 *  ③ `audit` 缺席（null）→ `ok:true` / `auditRecorded:false`，不抛，同样记
 *     `logger.error`（审计静默缺失必须留痕）；
 *  ④ 撤销失败（once 行 409 / 不存在 404）→ `audit.log` 零次调用。
 *
 * 装配：sessions / approvals 为替身，audit 为手写 fake；控制器层直调方法，不经
 * HTTP 框架 / 守卫 / 全局管道。控制器构造器末尾追加 `@Optional` audit（第 22 参），
 * 中间 5..21 位全部 null 占位（既有 spec 定位参数装配不受影响）。
 */

const SESSION = "11111111-1111-1111-1111-111111111111";
const OTHER_SESSION = "22222222-2222-2222-2222-222222222222";
const KEY = "aprs-11111111-1111-1111-1111-111111111111-abcdef1234567890";
const NOW = new Date("2026-12-17T00:00:00.000Z");

/** 敏感字段哨兵：只要被拷进 detail 就会被反序列化断言抓住。 */
const SECRET_PREVIEW = "secret-preview-content-leak-guard";
const SECRET_DIGEST = "digest-sha256-sentinel-leak-guard";
const SECRET_FINGERPRINT = "policy-fingerprint-sentinel-leak-guard";

interface AuditFake {
  log: jest.Mock;
}

function makeHarness(opts: {
  approval?: Partial<AgentApproval> | null;
  revokeResult?: Partial<AgentApproval> | null;
  audit?: AuditFake | null;
}) {
  const sessions = {
    requireById: jest.fn(async () => ({ id: SESSION })),
  };
  const approvals = {
    findByKey: jest.fn(async () => opts.approval ?? null),
    revokeSessionGrant: jest.fn(async () => opts.revokeResult ?? null),
  };
  const audit = opts.audit ?? null;
  // 第 1..4 位：sessions / budget / approvals / queue；第 5..21 位占位 null；
  // 第 22 位（末尾）：audit。
  const ctl = new AgentController(
    sessions as never,
    {} as never,
    approvals as never,
    null as never,
    ...Array(17).fill(null),
    audit as never,
  );
  return { ctl, sessions, approvals, audit };
}

const admin = { id: 1, username: "alice", role: "admin" } as never;

const revokedRow: Partial<AgentApproval> = {
  approvalKey: KEY,
  sessionId: SESSION,
  scope: "session",
  status: "revoked",
  toolName: "stop_deployment",
  decidedBy: "carol",
  revokedBy: "alice",
  revokedAt: NOW,
  // 以下敏感字段仅用于反哺「不出现在 detail」的断言：
  preview: SECRET_PREVIEW,
  argsDigest: SECRET_DIGEST,
  policyFingerprint: SECRET_FINGERPRINT,
};

describe("R300-A · 撤销会话级授权的审计落证", () => {
  it("① 正常路径：audit.log 恰好一次，payload 字段正确且 detail 无敏感字段", async () => {
    const audit: AuditFake = { log: jest.fn(async () => undefined) };
    const { ctl } = makeHarness({
      approval: {
        approvalKey: KEY,
        sessionId: SESSION,
        scope: "session",
        status: "granted",
      },
      revokeResult: revokedRow,
      audit,
    });

    const out = await ctl.revokeSessionGrant(SESSION, KEY, admin);

    expect(out.ok).toBe(true);
    expect(out.auditRecorded).toBe(true);
    expect(audit.log).toHaveBeenCalledTimes(1);

    const payload = audit.log.mock.calls[0][0];
    expect(payload.action).toBe(AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION);
    expect(payload.resource).toBe("agent_session_grant");
    expect(payload.resourceId).toBe(KEY);
    expect(payload.userId).toBe(1);
    expect(payload.username).toBe("alice");
    expect(payload.result).toBe("success");

    const detail = payload.detail;
    expect(detail.sessionId).toBe(SESSION);
    expect(detail.toolName).toBe("stop_deployment");
    expect(detail.approvalKey).toBe(KEY);
    expect(detail.originalDecidedBy).toBe("carol");
    expect(detail.revokedBy).toBe("alice");
    expect(detail.revokedAt).toBe(NOW.toISOString());

    const detailJson = JSON.stringify(detail);
    expect(detailJson).not.toContain(SECRET_PREVIEW);
    expect(detailJson).not.toContain(SECRET_DIGEST);
    expect(detailJson).not.toContain(SECRET_FINGERPRINT);
    expect(detailJson).not.toContain("preview");
    expect(detailJson).not.toContain("argsDigest");
    expect(detailJson).not.toContain("policyFingerprint");
  });

  it("② audit.log reject：撤销仍 ok:true / auditRecorded:false，记 logger.error", async () => {
    const audit: AuditFake = {
      log: jest.fn(async () => {
        throw new Error("audit down");
      }),
    };
    const { ctl } = makeHarness({
      approval: {
        approvalKey: KEY,
        sessionId: SESSION,
        scope: "session",
        status: "granted",
      },
      revokeResult: revokedRow,
      audit,
    });
    const errorSpy = jest
      .spyOn(
        (ctl as unknown as { logger: { error: jest.Mock } }).logger,
        "error",
      )
      .mockImplementation(() => undefined);

    const out = await ctl.revokeSessionGrant(SESSION, KEY, admin);

    expect(out.ok).toBe(true);
    expect(out.auditRecorded).toBe(false);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(`approval=${KEY}`),
    );
    errorSpy.mockRestore();
  });

  it("③ audit 缺席（null）：ok:true / auditRecorded:false，不抛、不调 log，留 error 日志", async () => {
    const { ctl, audit } = makeHarness({
      approval: {
        approvalKey: KEY,
        sessionId: SESSION,
        scope: "session",
        status: "granted",
      },
      revokeResult: revokedRow,
      audit: null,
    });
    const errorSpy = jest
      .spyOn(
        (ctl as unknown as { logger: { error: jest.Mock } }).logger,
        "error",
      )
      .mockImplementation(() => undefined);

    const out = await ctl.revokeSessionGrant(SESSION, KEY, admin);

    expect(out.ok).toBe(true);
    expect(out.auditRecorded).toBe(false);
    expect(audit).toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("AuditService unavailable"),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(`approval=${KEY}`),
    );
    errorSpy.mockRestore();
  });

  it("④-a once 行撤销失败（409）：audit.log 零次调用", async () => {
    const audit: AuditFake = { log: jest.fn(async () => undefined) };
    const { ctl } = makeHarness({
      approval: {
        approvalKey: KEY,
        sessionId: SESSION,
        scope: "once",
        status: "granted",
      },
      audit,
    });

    await ctl.revokeSessionGrant(SESSION, KEY, admin).catch(() => undefined);

    expect(audit.log).not.toHaveBeenCalled();
  });

  it("④-b 审批单不存在（404）：audit.log 零次调用", async () => {
    const audit: AuditFake = { log: jest.fn(async () => undefined) };
    const { ctl } = makeHarness({ approval: null, audit });

    await ctl.revokeSessionGrant(SESSION, KEY, admin).catch(() => undefined);

    expect(audit.log).not.toHaveBeenCalled();
  });

  it("④-c 归属不符（409 SESSION_MISMATCH）：audit.log 零次调用", async () => {
    const audit: AuditFake = { log: jest.fn(async () => undefined) };
    const { ctl } = makeHarness({
      approval: {
        approvalKey: KEY,
        sessionId: OTHER_SESSION,
        scope: "session",
        status: "granted",
      },
      audit,
    });

    await ctl.revokeSessionGrant(SESSION, KEY, admin).catch(() => undefined);

    expect(audit.log).not.toHaveBeenCalled();
  });
});

describe("R307-A · 撤销原因（可选 reason）落审计", () => {
  function makeWithAudit() {
    const audit: AuditFake = { log: jest.fn(async () => undefined) };
    const { ctl } = makeHarness({
      approval: {
        approvalKey: KEY,
        sessionId: SESSION,
        scope: "session",
        status: "granted",
      },
      revokeResult: revokedRow,
      audit,
    });
    return { ctl, audit };
  }

  it("① 正常中文 reason：detail.reason 逐字保留，首尾空白被 trim；响应不回显 reason", async () => {
    const { ctl, audit } = makeWithAudit();

    const out = await ctl.revokeSessionGrant(SESSION, KEY, admin, {
      reason: "  策略收紧，主动收回  ",
    });

    expect(out.ok).toBe(true);
    // 响应形状不含 reason（不回显）。
    expect(out).not.toHaveProperty("reason");
    const detail = audit.log.mock.calls[0][0].detail;
    expect(detail.reason).toBe("策略收紧，主动收回");
    expect("reason" in detail).toBe(true);
  });

  it("③ 无 body / 空对象（旧请求兼容）：detail 不出现 reason 键（不是 null）", async () => {
    const cases: Array<Record<string, unknown> | undefined> = [undefined, {}];
    for (const body of cases) {
      const audit: AuditFake = { log: jest.fn(async () => undefined) };
      const { ctl } = makeHarness({
        approval: {
          approvalKey: KEY,
          sessionId: SESSION,
          scope: "session",
          status: "granted",
        },
        revokeResult: revokedRow,
        audit,
      });

      await ctl.revokeSessionGrant(SESSION, KEY, admin, body);

      const detail = audit.log.mock.calls[0][0].detail;
      expect("reason" in detail).toBe(false);
      expect(detail.reason).toBeUndefined();
    }
  });
});
