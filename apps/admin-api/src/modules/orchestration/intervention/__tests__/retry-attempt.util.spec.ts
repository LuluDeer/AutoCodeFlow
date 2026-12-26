/**
 * P1-1 · 重跑策略纯函数单测（内存替身级别）。
 *
 * 钉住五类判据（任务书要求的边界逐条对应）：
 *   ① 未到上限允许；
 *   ② 到上限拒绝并给稳定理由（自动路径 ⇒ 死信语义）；
 *   ③ 人工重跑计数与自动 attempt 计数**分离**（互不侵蚀配额）；
 *   ④ 超人工配额必须带 `rationale`，缺失/过短都拒绝；
 *   ⑤ 死信判据与退避的边界（含抖动可重算、退避封顶）。
 */

import {
  AUTO_RETRY_BASE_DELAY_MS,
  AUTO_RETRY_CAP_DELAY_MS,
  AUTO_RETRY_FACTOR,
  RETRY_MAX_ATTEMPTS_MAX,
  RETRY_RATIONALE_MIN_LENGTH,
  autoRetryDueAtMs,
  describeRetryCounters,
  isDeadLettered,
  resolveRetryBackoffMs,
  resolveRetryPlan,
  stableJitterRatio,
} from "../retry-attempt.util";

const RATIONALE = "上游网关连续 503，已确认不是节点配置问题";

describe("P1-1 retry-attempt.util · resolveRetryPlan", () => {
  it("① 自动路径未到上限：允许，执行序号 +1，并带可计算退避", () => {
    const plan = resolveRetryPlan({
      attempt: 1,
      maxAttempts: 3,
      retriedByHuman: false,
    });
    expect(plan).toMatchObject({
      allowed: true,
      reason: "allowed",
      nextAttempt: 2,
      autoAttempts: 1,
      maxAttempts: 3,
      humanRetries: 0,
      autoExhausted: false,
      requiresRationale: false,
    });
    expect(plan.delayMs).toBeGreaterThan(0);
    expect(plan.delayMs).toBeLessThanOrEqual(AUTO_RETRY_CAP_DELAY_MS);
  });

  it("② 自动路径到上限：拒绝、进死信语义、不推进序号、不带延迟", () => {
    const plan = resolveRetryPlan({
      attempt: 3,
      maxAttempts: 3,
      retriedByHuman: false,
    });
    expect(plan).toMatchObject({
      allowed: false,
      reason: "auto_retry_exhausted",
      // 被拒 ⇒ 「不写就不动」：nextAttempt 必须等于原值，调用方不能顺手 +1。
      nextAttempt: 3,
      autoAttempts: 3,
      autoExhausted: true,
      delayMs: 0,
    });
    expect(isDeadLettered({ attempt: 3, maxAttempts: 3 })).toBe(true);
  });

  it("③ 人工计数与自动 attempt 计数分离：自动抖动不吃人的额度，人点也不吃自动的", () => {
    // 同一执行序号 4：其中 2 次是人工重跑 ⇒ 自动只跑了 2 次（首次 + 1 次自动）。
    const counters = describeRetryCounters({
      attempt: 4,
      maxAttempts: 3,
      humanRetries: 2,
    });
    expect(counters).toEqual({
      attempt: 4,
      humanRetries: 2,
      autoAttempts: 2,
      humanRetryAllowance: 3,
    });
    // 自动额度还没用完（2 < 3）——所以「网络抖动」这条线仍可再自动跑一次。
    expect(
      resolveRetryPlan({
        attempt: 4,
        maxAttempts: 3,
        retriedByHuman: false,
        humanRetries: 2,
      }).allowed,
    ).toBe(true);
    // 而人工配额还剩 1 次（2 < 3），这次人工重跑不需要理由。
    expect(
      resolveRetryPlan({
        attempt: 4,
        maxAttempts: 3,
        retriedByHuman: true,
        humanRetries: 2,
      }),
    ).toMatchObject({
      allowed: true,
      reason: "allowed",
      nextAttempt: 5,
      humanRetries: 3,
      requiresRationale: false,
    });

    // 反过来：自动重跑把 attempt 顶到上限，但人一次都没点 —— 人工配额仍满。
    const humanFirst = resolveRetryPlan({
      attempt: 3,
      maxAttempts: 3,
      retriedByHuman: true,
      humanRetries: 0,
    });
    expect(humanFirst).toMatchObject({
      allowed: true,
      reason: "allowed",
      nextAttempt: 4,
      humanRetries: 1,
      requiresRationale: false,
      autoAttempts: 3,
      autoExhausted: true,
    });
  });

  it("④ 超人工配额：无 rationale 拒绝，短 rationale 仍拒绝，带够了放行", () => {
    const overQuota = {
      // 执行序号 2 里已经有 1 次是人点的 ⇒ 人工配额（= max_attempts = 1）已用完，
      // 自动额度也见底（autoAttempts = 2 − 1 = 1 ≥ 1）。
      attempt: 2,
      maxAttempts: 1,
      retriedByHuman: true,
      humanRetries: 1,
    } as const;

    const rejected = resolveRetryPlan(overQuota);
    expect(rejected).toMatchObject({
      allowed: false,
      reason: "human_retry_rationale_required",
      nextAttempt: 2,
      requiresRationale: true,
      humanRetries: 1,
      autoExhausted: true,
    });

    // 空白 / 过短都不算「显式理由」。
    expect(resolveRetryPlan({ ...overQuota, rationale: "   " }).allowed).toBe(
      false,
    );
    expect(
      resolveRetryPlan({
        ...overQuota,
        rationale: "x".repeat(RETRY_RATIONALE_MIN_LENGTH - 1),
      }).allowed,
    ).toBe(false);
    expect(
      resolveRetryPlan({
        ...overQuota,
        rationale: "x".repeat(RETRY_RATIONALE_MIN_LENGTH),
      }).allowed,
    ).toBe(true);

    const allowed = resolveRetryPlan({ ...overQuota, rationale: RATIONALE });
    expect(allowed).toMatchObject({
      allowed: true,
      // 理由被用掉了 ⇒ 判据要能区分「配额内重跑」与「人主动放开额度」。
      reason: "allowed_with_rationale",
      nextAttempt: 3,
      humanRetries: 2,
      requiresRationale: true,
    });
    // 人工重跑永不死信：自动额度早就见底，但人还能再点。
    expect(allowed.autoExhausted).toBe(true);
    expect(allowed.delayMs).toBe(0);
  });

  it("④′ 配额内的人工重跑不要求理由（不能把普通重跑也拦下来）", () => {
    const plan = resolveRetryPlan({
      attempt: 1,
      maxAttempts: 3,
      retriedByHuman: true,
      humanRetries: 0,
    });
    expect(plan).toMatchObject({
      allowed: true,
      reason: "allowed",
      requiresRationale: false,
      delayMs: 0,
    });
  });

  it("⑤ 死信判据边界：自动额度差一就还没死信；人工次数夹在 [0, attempt-1]", () => {
    expect(isDeadLettered({ attempt: 2, maxAttempts: 3 })).toBe(false);
    expect(isDeadLettered({ attempt: 3, maxAttempts: 3 })).toBe(true);
    // 人工重跑把序号推到 4，但其中 2 次是人点的 ⇒ 自动只跑了 2 次，未死信。
    expect(
      isDeadLettered({ attempt: 4, maxAttempts: 3, humanRetries: 2 }),
    ).toBe(false);
    // 脏审计（人工次数 > attempt-1）不把自动计数压成 0。
    expect(
      describeRetryCounters({ attempt: 2, humanRetries: 9 }),
    ).toMatchObject({
      humanRetries: 1,
      autoAttempts: 1,
    });
    // 非法上限回落 DDL 下限 1，非法序号回落 1（不产生 NaN 数据）。
    expect(
      describeRetryCounters({ attempt: 0, maxAttempts: 99 }),
    ).toMatchObject({
      attempt: 1,
      humanRetryAllowance: RETRY_MAX_ATTEMPTS_MAX,
    });
  });

  it("⑤′ 管字符串列：PG 的 int/文本计数两种形状都归一化", () => {
    expect(
      describeRetryCounters({
        attempt: "3",
        maxAttempts: "2",
        humanRetries: "1",
      }),
    ).toEqual({
      attempt: 3,
      humanRetries: 1,
      autoAttempts: 2,
      humanRetryAllowance: 2,
    });
  });
});

describe("P1-1 retry-attempt.util · 退避", () => {
  it("按 autoAttempt 指数递增、封顶，且同种子可重算", () => {
    const seed = "22222222-2222-4222-8222-222222222222";
    const first = resolveRetryBackoffMs({ autoAttempt: 2, seed });
    const second = resolveRetryBackoffMs({ autoAttempt: 3, seed });
    const third = resolveRetryBackoffMs({ autoAttempt: 4, seed });

    assertWithinJitterBand(first, AUTO_RETRY_BASE_DELAY_MS);
    assertWithinJitterBand(
      second,
      AUTO_RETRY_BASE_DELAY_MS * AUTO_RETRY_FACTOR,
    );
    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
    // 同种子同输入 ⇒ 每次重算同一值（cron 每拍重扫不能抖出第二个延迟）。
    expect(resolveRetryBackoffMs({ autoAttempt: 3, seed })).toBe(second);
    // 封顶：再高的 attempt 也不会超过上限。
    expect(
      resolveRetryBackoffMs({ autoAttempt: 20, seed }),
    ).toBeLessThanOrEqual(AUTO_RETRY_CAP_DELAY_MS);
    expect(
      resolveRetryBackoffMs({ autoAttempt: 20, seed }),
    ).toBeGreaterThanOrEqual(1);
  });

  it("抖动由稳定种子决定：缺省种子无抖动，不同种子落在 ±抖动带内", () => {
    expect(stableJitterRatio(null)).toBe(0.5);
    expect(resolveRetryBackoffMs({ autoAttempt: 2, seed: null })).toBe(
      AUTO_RETRY_BASE_DELAY_MS,
    );
    const base = AUTO_RETRY_BASE_DELAY_MS * AUTO_RETRY_FACTOR;
    for (const seed of ["a", "b", "c", "d"]) {
      const value = resolveRetryBackoffMs({ autoAttempt: 3, seed });
      expect(value).toBeGreaterThanOrEqual(Math.floor(base * 0.8));
      expect(value).toBeLessThanOrEqual(Math.ceil(base * 1.2));
    }
  });

  it("到期时刻 = finished_at + 退避；finished_at 非法 ⇒ null（不许静默默认 now）", () => {
    const finishedAt = "2026-12-26T00:00:00.000Z";
    const dueAt = autoRetryDueAtMs({ finishedAt, delayMs: 45_000 });
    expect(dueAt).toBe(Date.parse(finishedAt) + 45_000);
    expect(autoRetryDueAtMs({ finishedAt: null, delayMs: 45_000 })).toBeNull();
    expect(
      autoRetryDueAtMs({ finishedAt: "not-a-date", delayMs: 1 }),
    ).toBeNull();
    expect(autoRetryDueAtMs({ finishedAt, delayMs: -5 })).toBe(
      Date.parse(finishedAt),
    );
  });
});

/** 抖动带断言：值必须落在 [base(1-jitter), base(1+jitter)] 的取整包络里。 */
function assertWithinJitterBand(value: number, base: number): void {
  expect(value).toBeGreaterThanOrEqual(Math.floor(base * 0.8));
  expect(value).toBeLessThanOrEqual(Math.ceil(base * 1.2));
}
