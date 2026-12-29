import {
  describeApprovalRecheckFailure,
  evaluateApprovalRecheck,
  type ApprovalRecheckInput,
} from "../approval-execution-recheck";

const FP = "a".repeat(64);
const NOW = new Date("2026-12-29T12:00:00.000Z");

function base(over: Partial<ApprovalRecheckInput> = {}): ApprovalRecheckInput {
  return {
    approval: {
      status: "granted",
      scope: "once",
      policyFingerprint: FP,
      argsDigest: null,
      expiresAt: null,
      revokedAt: null,
    },
    currentPolicyFingerprint: FP,
    now: NOW,
    claimedByThisCall: false,
    ...over,
  };
}

describe("approval-execution-recheck · 纯判定", () => {
  it("permit：granted + 指纹一致 + 未过期", () => {
    const r = evaluateApprovalRecheck(base());
    expect(r).toMatchObject({ decision: "permit", reason: "ok", permit: true });
    expect(r.message).toBe("");
  });

  it("permit：consumed + claimedByThisCall（一次性单已由本次调用领取）", () => {
    const r = evaluateApprovalRecheck(
      base({
        approval: {
          status: "consumed",
          scope: "once",
          policyFingerprint: FP,
          revokedAt: null,
          expiresAt: null,
        },
        claimedByThisCall: true,
      }),
    );
    expect(r.decision).toBe("permit");
  });

  it("revoked：revokedAt 非空（即使 status 还是 granted 的脏行）", () => {
    const r = evaluateApprovalRecheck(
      base({
        approval: {
          status: "granted",
          policyFingerprint: FP,
          revokedAt: new Date(NOW.getTime() - 1000),
        },
      }),
    );
    expect(r).toMatchObject({
      decision: "revoked",
      reason: "revoked",
      permit: false,
    });
    expect(r.message).toContain("撤销");
  });

  it("revoked：status=revoked / denied", () => {
    expect(
      evaluateApprovalRecheck(
        base({ approval: { status: "revoked", policyFingerprint: FP } }),
      ).decision,
    ).toBe("revoked");
    expect(
      evaluateApprovalRecheck(
        base({ approval: { status: "denied", policyFingerprint: FP } }),
      ),
    ).toMatchObject({ decision: "revoked", reason: "denied" });
  });

  it("expired：expiresAt <= now（边界等号即过期）", () => {
    const r = evaluateApprovalRecheck(
      base({
        approval: {
          status: "granted",
          policyFingerprint: FP,
          expiresAt: new Date(NOW.getTime()),
        },
      }),
    );
    expect(r).toMatchObject({
      decision: "expired",
      reason: "expired",
      permit: false,
    });
  });

  it("expired：status=expired", () => {
    const r = evaluateApprovalRecheck(
      base({ approval: { status: "expired", policyFingerprint: FP } }),
    );
    expect(r).toMatchObject({ decision: "expired", reason: "expired_status" });
  });

  it("fingerprint_changed：批准时指纹 ≠ 当前", () => {
    const r = evaluateApprovalRecheck(
      base({ currentPolicyFingerprint: "b".repeat(64) }),
    );
    expect(r).toMatchObject({
      decision: "fingerprint_changed",
      reason: "policy_fingerprint_changed",
      permit: false,
    });
    expect(r.message).toContain("策略");
  });

  it("uncertain：当前策略指纹读不到（null / 空串）", () => {
    for (const cur of [null, "", "   "]) {
      const r = evaluateApprovalRecheck(
        base({ currentPolicyFingerprint: cur }),
      );
      expect(r).toMatchObject({
        decision: "uncertain",
        reason: "policy_fingerprint_unreadable",
        permit: false,
      });
    }
  });

  it("uncertain：单据显式记录 fingerprint=null（缺指纹，fail-closed）", () => {
    const r = evaluateApprovalRecheck(
      base({ approval: { status: "granted", policyFingerprint: null } }),
    );
    expect(r).toMatchObject({
      decision: "uncertain",
      reason: "policy_fingerprint_missing",
    });
  });

  it("uncertain：审批单缺失", () => {
    const r = evaluateApprovalRecheck(base({ approval: null }));
    expect(r).toMatchObject({
      decision: "uncertain",
      reason: "approval_missing",
    });
  });

  it("uncertain：consumed 但非本次调用领取（已被别处用掉）", () => {
    const r = evaluateApprovalRecheck(
      base({
        approval: { status: "consumed", policyFingerprint: FP },
        claimedByThisCall: false,
      }),
    );
    expect(r).toMatchObject({
      decision: "uncertain",
      reason: "consumed_elsewhere",
    });
  });

  it("uncertain：状态不是已批准（pending）", () => {
    const r = evaluateApprovalRecheck(
      base({ approval: { status: "pending", policyFingerprint: FP } }),
    );
    expect(r).toMatchObject({ decision: "uncertain", reason: "not_granted" });
  });

  it("uncertain：参数摘要与本次调用不一致", () => {
    const r = evaluateApprovalRecheck(
      base({
        approval: {
          status: "granted",
          policyFingerprint: FP,
          argsDigest: "c".repeat(64),
        },
        expectedArgsDigest: "d".repeat(64),
      }),
    );
    expect(r).toMatchObject({
      decision: "uncertain",
      reason: "args_digest_mismatch",
    });
  });

  it("permit：expectedArgsDigest 与记录一致 / 记录缺失时不做摘要判定", () => {
    const same = evaluateApprovalRecheck(
      base({
        approval: {
          status: "granted",
          policyFingerprint: FP,
          argsDigest: "c".repeat(64),
        },
        expectedArgsDigest: "c".repeat(64),
      }),
    );
    expect(same.decision).toBe("permit");
    const noRecorded = evaluateApprovalRecheck(
      base({
        approval: {
          status: "granted",
          policyFingerprint: FP,
          argsDigest: null,
        },
        expectedArgsDigest: "d".repeat(64),
      }),
    );
    expect(noRecorded.decision).toBe("permit");
  });

  it("说明文案：pre_execution 与 mid_execution 区分（且 permit 返回空串）", () => {
    const failed = evaluateApprovalRecheck(
      base({ currentPolicyFingerprint: "b".repeat(64) }),
    );
    const pre = describeApprovalRecheckFailure(
      failed,
      "apr-1",
      "pre_execution",
    );
    const mid = describeApprovalRecheckFailure(
      failed,
      "apr-1",
      "mid_execution",
    );
    expect(pre).toContain("apr-1");
    expect(pre).toContain("未执行任何副作用");
    expect(mid).toContain("执行期间");
    expect(mid).toContain("已请求中止");
    expect(
      describeApprovalRecheckFailure(evaluateApprovalRecheck(base()), "apr-1"),
    ).toBe("");
  });
});
