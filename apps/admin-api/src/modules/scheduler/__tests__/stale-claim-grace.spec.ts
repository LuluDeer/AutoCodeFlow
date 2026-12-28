import {
  CLAIMED_ORPHAN_GRACE_MULTIPLIER,
  claimedOrphanErrorMessageSql,
  claimedRetryGate,
  isPullClaimedExecution,
  isTimeoutBucketCandidate,
  staleThresholdForExecution,
} from "../stale-claim-grace.util";

/**
 * W38-3 · stale sweep 的两档判据（已领取回执）。
 *
 * 已 ack 的 execution 不再被重投（否则 ack 白做），但也不能无限 RUNNING：
 * 超过 2× 宽限只收敛、不重投。这些是纯函数，直接钉边界。
 */
const staleMs = 60_000;

describe("stale-claim-grace · 两档判据", () => {
  it("有回执且世代相符 ⇒ 已领取", () => {
    expect(
      isPullClaimedExecution({
        claimedAt: new Date("2026-12-26T00:00:00Z"),
        claimedAttemptSeq: 3,
        attemptSeq: 3,
      }),
    ).toBe(true);
  });

  it("没有回执 / 世代不符 / 回执世代缺失 ⇒ 未领取", () => {
    expect(
      isPullClaimedExecution({
        claimedAt: null,
        claimedAttemptSeq: 3,
        attemptSeq: 3,
      }),
    ).toBe(false);
    expect(
      isPullClaimedExecution({
        claimedAt: new Date("2026-12-26T00:00:00Z"),
        claimedAttemptSeq: 2,
        attemptSeq: 3,
      }),
    ).toBe(false);
    expect(
      isPullClaimedExecution({
        claimedAt: new Date("2026-12-26T00:00:00Z"),
        claimedAttemptSeq: null,
        attemptSeq: 3,
      }),
    ).toBe(false);
  });

  it("阈值：未 ack 用原阈值，已 ack 用 2× 孤儿宽限", () => {
    const unacked = {
      claimedAt: null,
      claimedAttemptSeq: null,
      attemptSeq: 1,
    };
    const acked = {
      claimedAt: new Date("2026-12-26T00:00:00Z"),
      claimedAttemptSeq: 1,
      attemptSeq: 1,
    };
    expect(staleThresholdForExecution(unacked, staleMs)).toBe(staleMs);
    expect(staleThresholdForExecution(acked, staleMs)).toBe(
      staleMs * CLAIMED_ORPHAN_GRACE_MULTIPLIER,
    );
  });

  it("超时桶：已 ack 的孤儿行不进（进 stale 桶），未 ack 且带正 timeout 才进", () => {
    const acked = {
      exec: {
        claimedAt: new Date("2026-12-26T00:00:00Z"),
        claimedAttemptSeq: 1,
        attemptSeq: 1,
      },
      taskTimeoutSec: 30,
    };
    const unacked = {
      exec: { claimedAt: null, claimedAttemptSeq: null, attemptSeq: 1 },
      taskTimeoutSec: 30,
    };
    expect(isTimeoutBucketCandidate(acked)).toBe(false);
    expect(isTimeoutBucketCandidate(unacked)).toBe(true);
    expect(
      isTimeoutBucketCandidate({
        exec: { claimedAt: null, claimedAttemptSeq: null, attemptSeq: 1 },
        taskTimeoutSec: 0,
      }),
    ).toBe(false);
  });

  it("重试门：已 ack ⇒ 不重试（即使预算还有）；未 ack ⇒ 走既有预算判据", () => {
    const acked = {
      claimedAt: new Date("2026-12-26T00:00:00Z"),
      claimedAttemptSeq: 1,
      attemptSeq: 1,
    } as never;
    const unacked = {
      claimedAt: null,
      claimedAttemptSeq: null,
      attemptSeq: 1,
    } as never;
    const svc = { hasRetryBudget: jest.fn(() => true) };
    expect(claimedRetryGate(acked, svc as never, {} as never)).toBe(false);
    expect(svc.hasRetryBudget).not.toHaveBeenCalled();
    expect(claimedRetryGate(unacked, svc as never, {} as never)).toBe(true);
    expect(svc.hasRetryBudget).toHaveBeenCalledTimes(1);
  });

  it("errorMessage SQL 按库内世代选文案（已 ack 可区分，未 ack 原文不变）", () => {
    const sql = claimedOrphanErrorMessageSql();
    expect(sql).toContain('"claimedAttemptSeq" = "attemptSeq"');
    expect(sql).toContain("claimed_but_never_completed");
    expect(sql).toContain(
      "Execution did not complete (recovered by stale sweep)",
    );
  });
});
