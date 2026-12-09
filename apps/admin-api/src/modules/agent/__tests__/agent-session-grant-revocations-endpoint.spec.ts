/**
 * R302 · GET /agent/sessions/:id/grant-revocations —— 会话内撤销历史 HTTP 读面
 * 控制器判据钉子（单测级）。
 *
 * 钉住 brief §六：
 *  ① 正常投影 7 字段逐字段透出；序列化体**不含** `sessionId` / `detail` /
 *     `ip` / `username` / `preview` / `argsDigest` / `policyFingerprint`；
 *  ② audit 服务缺席 ⇒ 503 `DEPENDENCY_UNAVAILABLE`，绝不回 200 空数组伪装
 *     「无撤销」；
 *  ③ audit 查询抛错 ⇒ 同样转 503（错误原因记日志留痕）；
 *  ④ `sessions.requireById` 的 404 透传，不被改写成 503 / 200；
 *  ⑤ `limit` 非法不 400：解析失败交给 service 钳制（NaN → 20）。
 */
import { ServiceUnavailableException } from "@nestjs/common";
import { AgentController } from "../agent.controller";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";

interface FakeAuditRow {
  id: number;
  userId: number | null;
  username: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
  ip: string | null;
  result: string;
  createdAt: Date;
}

const ROW_A: FakeAuditRow = {
  id: 42,
  userId: 7,
  username: "alice",
  action: "agent.session_grant.revoke",
  resource: "agent_session_grant",
  resourceId: "aprs-sess-aaa111",
  detail: {
    sessionId: "sess-001",
    toolName: "run_shell",
    approvalKey: "aprs-sess-aaa111",
    originalDecidedBy: "bob",
    revokedBy: "alice",
    revokedAt: "2026-12-10T03:00:00.000Z",
    preview: "secret preview",
    argsDigest: "digest-aaa",
    policyFingerprint: "fp-aaa",
  },
  ip: "10.0.0.1",
  result: "success",
  createdAt: new Date("2026-12-10T03:00:00.000Z"),
};

const ROW_B: FakeAuditRow = {
  id: 43,
  userId: 8,
  username: "ghost",
  action: "agent.session_grant.revoke",
  resource: "agent_session_grant",
  resourceId: null,
  detail: {
    sessionId: "sess-001",
    approvalKey: "aprs-sess-bbb222",
    toolName: null,
    originalDecidedBy: null,
    revokedBy: null,
    revokedAt: null,
  },
  ip: "10.0.0.2",
  result: "success",
  createdAt: new Date("2026-12-10T02:00:00.000Z"),
};

/** 不得出现在响应体里的键（白名单外字段）。 */
const BANNED_KEYS = [
  "sessionId",
  "detail",
  "ip",
  "username",
  "preview",
  "argsDigest",
  "policyFingerprint",
];

/**
 * AgentController 构造参数全部 @Optional 尾参：前 4 个必需位，之后按声明顺序
 * 补齐占位（R202/R205/R207/R278/R308/R325/R327/N8/R300-A 教训——新参只能
 * 接在末尾）。audit 是第 22 个尾部参（R300-A 加）。
 */
function harness(opts: {
  audit?: { listAgentSessionGrantRevocations: jest.Mock } | null;
  requireById?: jest.Mock;
}) {
  const requireById =
    opts.requireById ?? jest.fn(async () => ({ id: "sess-001" }));
  const audit = opts.audit === undefined ? null : opts.audit;
  const ctl = new AgentController(
    { requireById } as never, // sessions (1)
    {} as never, // budget (2)
    {} as never, // approvals (3)
    {} as never, // queue (4)
    null, // config (5)
    null, // backlog (6)
    null, // queueStall (7)
    null, // queueIdle (8)
    null, // inbox (9)
    null, // systemConfig (10)
    null, // telemetryOptin (11)
    null, // secretsCrypto (12)
    null, // executors (13)
    null, // optinRows (14)
    null, // confirmation (15)
    null, // moduleRef (16)
    null, // northStarMetrics (17)
    null, // steerInbox (18)
    null, // eventStream (19)
    null, // reclaim (20)
    null, // policySnapshot (21)
    audit as never, // audit (22, R300-A)
  );
  return { ctl, requireById };
}

describe("AgentController · GET /agent/sessions/:id/grant-revocations（R302）", () => {
  it("① 正常投影：7 字段逐字段透出，且不含白名单外键", async () => {
    const list = jest.fn(async () => [ROW_A, ROW_B]);
    const { ctl } = harness({
      audit: { listAgentSessionGrantRevocations: list },
    });

    const out = await ctl.listSessionGrantRevocations("sess-001");

    expect(out).toEqual([
      {
        auditId: 42,
        approvalKey: "aprs-sess-aaa111",
        toolName: "run_shell",
        originalDecidedBy: "bob",
        revokedBy: "alice",
        revokedAt: "2026-12-10T03:00:00.000Z",
        recordedAt: "2026-12-10T03:00:00.000Z",
        reason: null,
      },
      {
        auditId: 43,
        approvalKey: "aprs-sess-bbb222",
        toolName: null,
        originalDecidedBy: null,
        revokedBy: "ghost",
        revokedAt: null,
        recordedAt: "2026-12-10T02:00:00.000Z",
        reason: null,
      },
    ]);

    // 投影键集合必须恰好是这 8 个。
    for (const row of out) {
      expect(Object.keys(row).sort()).toEqual(
        [
          "auditId",
          "approvalKey",
          "toolName",
          "originalDecidedBy",
          "revokedBy",
          "revokedAt",
          "recordedAt",
          "reason",
        ].sort(),
      );
    }
    const serialized = JSON.stringify(out);
    for (const banned of BANNED_KEYS) {
      expect(serialized).not.toContain(banned);
    }
  });

  it("①b 回退口径：resourceId 空 → detail.approvalKey；detail.revokedBy 空 → row.username；缺失 → null", async () => {
    const list = jest.fn(async () => [ROW_B]);
    const { ctl } = harness({
      audit: { listAgentSessionGrantRevocations: list },
    });

    const out = await ctl.listSessionGrantRevocations("sess-001");

    expect(out[0].approvalKey).toBe("aprs-sess-bbb222");
    expect(out[0].revokedBy).toBe("ghost");
    expect(out[0].toolName).toBeNull();
    expect(out[0].originalDecidedBy).toBeNull();
    expect(out[0].revokedAt).toBeNull();
  });

  it("② audit 缺席 ⇒ 503 + DEPENDENCY_UNAVAILABLE，不回 200 空数组", async () => {
    const { ctl } = harness({ audit: null });

    const err = await ctl
      .listSessionGrantRevocations("sess-001")
      .catch((e) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as AppError).errorCode).toBe(ErrorCode.DEPENDENCY_UNAVAILABLE);
    expect((err as AppError).getStatus()).toBe(503);
  });

  it("③ audit 查询抛错 ⇒ 同样转 503 DEPENDENCY_UNAVAILABLE（不把错误原始外抛）", async () => {
    const list = jest.fn(async () => {
      throw new Error("connection reset");
    });
    const { ctl } = harness({
      audit: { listAgentSessionGrantRevocations: list },
    });

    const err = await ctl
      .listSessionGrantRevocations("sess-001")
      .catch((e) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as AppError).errorCode).toBe(ErrorCode.DEPENDENCY_UNAVAILABLE);
    expect((err as AppError).getStatus()).toBe(503);
  });

  it("④ sessions.requireById 的 404 透传：不改写成 503 / 200，且不触达审计读面", async () => {
    const notFound = new AppError("AGENT_SESSION_NOT_FOUND", {
      sessionId: "sess-001",
    });
    const requireById = jest.fn(async () => {
      throw notFound;
    });
    const list = jest.fn();
    const { ctl } = harness({
      audit: { listAgentSessionGrantRevocations: list },
      requireById,
    });

    const err = await ctl
      .listSessionGrantRevocations("sess-001")
      .catch((e) => e);

    expect(err).toBe(notFound);
    expect((err as AppError).errorCode).toBe("AGENT_SESSION_NOT_FOUND");
    expect(list).not.toHaveBeenCalled();
  });

  it("⑤ limit 非法不 400：解析失败交 service 钳制（NaN → 20），仍返回投影", async () => {
    const list = jest.fn(async () => [ROW_A]);
    const { ctl } = harness({
      audit: { listAgentSessionGrantRevocations: list },
    });

    const out = await ctl.listSessionGrantRevocations("sess-001", "abc");

    expect(out).toHaveLength(1);
    expect(list).toHaveBeenCalledWith("sess-001", NaN);
    expect(out[0].auditId).toBe(42);
  });
});

describe("R307-A · 历史投影透出 reason（集成；回落边界由 util spec 覆盖）", () => {
  it("⑥ detail.reason 为字符串时投影透出（trim 后）", async () => {
    const rowWithReason: FakeAuditRow = {
      ...ROW_A,
      id: 50,
      detail: { ...ROW_A.detail, reason: "  主动收回，策略已切换  " },
    };
    const list = jest.fn(async () => [rowWithReason]);
    const { ctl } = harness({
      audit: { listAgentSessionGrantRevocations: list },
    });

    const out = await ctl.listSessionGrantRevocations("sess-001");

    expect(out[0].reason).toBe("主动收回，策略已切换");
  });
});
