/**
 * W3-2：配额闸 / 台账单测（内存替身，不连真实 PG）。
 *
 * 覆盖：无规则零开销放行；条件更新原子预占超预算拒绝并记 rejected 台账；
 * 成功结算按实际用量修正；失败结算释放预占。
 */
import { AiQuotaService } from "../ai-quota.service";
import type { AiQuotaRule } from "../entities/ai-quota-rule.entity";
import type { AiUsageLedger } from "../entities/ai-usage-ledger.entity";

function makeRule(partial: Partial<AiQuotaRule>): AiQuotaRule {
  return {
    id: "rule-1",
    purpose: "agent",
    targetType: "purpose",
    targetId: null,
    period: "day",
    tokenBudget: "100",
    callBudget: null,
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...partial,
  } as AiQuotaRule;
}

function makeService(rules: AiQuotaRule[]) {
  const ledger: AiUsageLedger[] = [];
  const buckets = new Map<string, { usedTokens: number; usedCalls: number }>();

  const ruleRepo = {
    async find() {
      return rules.filter((r) => r.enabled);
    },
    async create(p: Partial<AiQuotaRule>) {
      return { ...makeRule({}), ...p } as AiQuotaRule;
    },
    async save(r: AiQuotaRule) {
      const i = rules.findIndex((x) => x.id === r.id);
      if (i >= 0) rules[i] = r;
      else rules.push(r);
      return r;
    },
    async findOneBy({ id }: { id: string }) {
      return rules.find((r) => r.id === id) ?? null;
    },
    async remove(r: AiQuotaRule) {
      const i = rules.findIndex((x) => x.id === r.id);
      if (i >= 0) rules.splice(i, 1);
    },
  };

  const bucketRepo = {
    async findOneBy({
      ruleId,
      periodBucket,
    }: {
      ruleId: string;
      periodBucket: string;
    }) {
      const cur = buckets.get(`${ruleId}:${periodBucket}`);
      return cur ? { ruleId, periodBucket, ...cur } : null;
    },
    async query(sql: string, params: unknown[] = []) {
      if (/INSERT INTO "ai_quota_buckets"/.test(sql)) {
        const [ruleId, bucket, estTokens, estCalls, tokenBudget, callBudget] =
          params as [string, string, number, number, number, number | null];
        const key = `${ruleId}:${bucket}`;
        const cur = buckets.get(key) ?? { usedTokens: 0, usedCalls: 0 };
        if (cur.usedTokens + estTokens > tokenBudget) return [];
        if (callBudget != null && cur.usedCalls + estCalls > callBudget)
          return [];
        buckets.set(key, {
          usedTokens: cur.usedTokens + estTokens,
          usedCalls: cur.usedCalls + estCalls,
        });
        return [{ id: "bucket-x" }];
      }
      if (/UPDATE "ai_quota_buckets"/.test(sql)) {
        const [ruleId, bucket, dTokens, dCalls] = params as [
          string,
          string,
          number,
          number,
        ];
        const key = `${ruleId}:${bucket}`;
        const cur = buckets.get(key) ?? { usedTokens: 0, usedCalls: 0 };
        buckets.set(key, {
          usedTokens: Math.max(0, cur.usedTokens + dTokens),
          usedCalls: Math.max(0, cur.usedCalls + dCalls),
        });
        return [];
      }
      return [];
    },
  };

  const ledgerRepo = {
    async insert(row: Partial<AiUsageLedger>) {
      ledger.push(row as AiUsageLedger);
    },
  };

  const service = new AiQuotaService(
    ruleRepo as never,
    bucketRepo as never,
    ledgerRepo as never,
  );
  return { service, ledger, buckets };
}

describe("AiQuotaService.preflight", () => {
  it("无规则命中时返回 null（零开销放行）", async () => {
    const { service } = makeService([]);
    const hold = await service.preflight({
      purpose: "agent",
      providerId: "p1",
      estTokens: 50,
    });
    expect(hold).toBeNull();
  });

  it("预算内预占成功；再抢超预算拒绝，记 rejected 台账", async () => {
    const { service, ledger } = makeService([makeRule({ tokenBudget: "100" })]);
    const hold = await service.preflight({
      purpose: "agent",
      providerId: "p1",
      estTokens: 60,
    });
    expect(hold?.entries).toHaveLength(1);

    await expect(
      service.preflight({ purpose: "agent", providerId: "p1", estTokens: 60 }),
    ).rejects.toMatchObject({ errorCode: "AI_QUOTA_EXCEEDED" });

    expect(ledger.some((l) => l.status === "quota_rejected")).toBe(true);
  });

  it("成功结算按实际用量修正预占桶", async () => {
    const { service, buckets } = makeService([
      makeRule({ tokenBudget: "100" }),
    ]);
    const hold = await service.preflight({
      purpose: "agent",
      providerId: "p1",
      estTokens: 60,
    });
    await service.settleSuccess(
      hold,
      { tokensIn: 10, tokensOut: 20 },
      { providerId: "p1", model: "m1", latencyMs: 12 },
    );
    const bucket = [...buckets.values()][0];
    expect(bucket.usedTokens).toBe(30);
  });

  it("失败结算释放全部预占", async () => {
    const { service, buckets } = makeService([
      makeRule({ tokenBudget: "100" }),
    ]);
    const hold = await service.preflight({
      purpose: "agent",
      providerId: "p1",
      estTokens: 60,
    });
    await service.settleFailure(hold, {
      providerId: "p1",
      model: "m1",
      latencyMs: 9,
      errorKind: "http_500",
    });
    const bucket = [...buckets.values()][0];
    expect(bucket.usedTokens).toBe(0);
    expect(bucket.usedCalls).toBe(0);
  });
});

/** W38-4（r74 P1-1）：token 台账必须带会话归属键。 */
describe("AiQuotaService 台账 sessionId 归属（W38-4）", () => {
  const SESSION_ID = "00000000-0000-4000-8000-0000000000aa";

  it("quota_rejected 行：preflight 的 ctx.sessionId 落到台账", async () => {
    const { service, ledger } = makeService([makeRule({ tokenBudget: "100" })]);
    await service.preflight({
      purpose: "agent",
      providerId: "p1",
      estTokens: 60,
      sessionId: SESSION_ID,
    });
    await expect(
      service.preflight({
        purpose: "agent",
        providerId: "p1",
        estTokens: 60,
        sessionId: SESSION_ID,
      }),
    ).rejects.toMatchObject({ errorCode: "AI_QUOTA_EXCEEDED" });

    const rejected = ledger.find((l) => l.status === "quota_rejected");
    expect(rejected?.sessionId).toBe(SESSION_ID);
  });

  it("succeeded 行：meta 未带时回落到 hold.ctx.sessionId", async () => {
    const { service, ledger } = makeService([makeRule({ tokenBudget: "100" })]);
    const hold = await service.preflight({
      purpose: "agent",
      providerId: "p1",
      estTokens: 60,
      sessionId: SESSION_ID,
    });
    await service.settleSuccess(
      hold,
      { tokensIn: 10, tokensOut: 20 },
      { providerId: "p1", model: "m1", latencyMs: 12 },
    );
    const succeeded = ledger.find((l) => l.status === "succeeded");
    expect(succeeded?.sessionId).toBe(SESSION_ID);
    expect(succeeded?.tokensIn).toBe("10");
    expect(succeeded?.tokensOut).toBe("20");
  });

  it("succeeded 行：无配额规则（hold=null）时用 meta.sessionId", async () => {
    const { service, ledger } = makeService([]);
    await service.settleSuccess(
      null,
      { tokensIn: 5, tokensOut: 6 },
      {
        providerId: "p1",
        model: "m1",
        latencyMs: 3,
        sessionId: SESSION_ID,
      },
    );
    expect(ledger[0]?.sessionId).toBe(SESSION_ID);
  });

  it("failed 行：sessionId 同样落到台账；无会话调用为 null", async () => {
    const { service, ledger } = makeService([makeRule({ tokenBudget: "100" })]);
    const hold = await service.preflight({
      purpose: "agent",
      providerId: "p1",
      estTokens: 10,
      sessionId: SESSION_ID,
    });
    await service.settleFailure(hold, {
      providerId: "p1",
      model: "m1",
      latencyMs: 9,
      errorKind: "http_500",
    });
    expect(ledger.find((l) => l.status === "failed")?.sessionId).toBe(
      SESSION_ID,
    );

    await service.settleSuccess(
      null,
      { tokensIn: 1, tokensOut: 1 },
      { providerId: "p1", model: "m1", latencyMs: 1 },
    );
    expect(ledger[ledger.length - 1]?.sessionId).toBeNull();
  });
});

/** BUG-BE-13（W47-6）：台账 Trace 6 列（stepSeq / ttftMs / generationDurationMs / attemptCount / fallbackHops / keyFingerprint）落库。 */
describe("AiQuotaService 台账 Trace 指标落库（W47-6 / BUG-BE-13）", () => {
  const SESSION_ID = "00000000-0000-4000-8000-0000000000bb";

  it("settleSuccess：透传全部 6 个 Trace 字段并规整指纹长度", async () => {
    const { service, ledger } = makeService([makeRule({ tokenBudget: "100" })]);
    const hold = await service.preflight({
      purpose: "agent",
      providerId: "p1",
      estTokens: 40,
      sessionId: SESSION_ID,
      stepSeq: 5,
    });
    await service.settleSuccess(
      hold,
      { tokensIn: 15, tokensOut: 30, cachedTokens: 5 },
      {
        providerId: "p2",
        model: "m2",
        latencyMs: 620,
        ttftMs: 120,
        generationDurationMs: 500,
        attemptCount: 3,
        fallbackHops: 1,
        keyFingerprint: "0123456789abcdef9999",
      },
    );

    const row = ledger.find((l) => l.status === "succeeded");
    expect(row).toMatchObject({
      sessionId: SESSION_ID,
      stepSeq: 5,
      latencyMs: 620,
      ttftMs: 120,
      generationDurationMs: 500,
      attemptCount: 3,
      fallbackHops: 1,
      keyFingerprint: "0123456789abcdef",
    });
  });

  it("settleSuccess：存量未传 Trace 字段时落安全默认值，不破坏兼容", async () => {
    const { service, ledger } = makeService([]);
    await service.settleSuccess(
      null,
      { tokensIn: 8, tokensOut: 12 },
      { providerId: "p1", model: "m1", latencyMs: 50 },
    );

    expect(ledger[0]).toMatchObject({
      stepSeq: null,
      ttftMs: null,
      generationDurationMs: null,
      attemptCount: 1,
      fallbackHops: 0,
      keyFingerprint: null,
    });
  });

  it("settleFailure 与 quota_rejected：同样正确持久化 Trace 字段", async () => {
    const { service, ledger } = makeService([makeRule({ tokenBudget: "50" })]);
    const hold = await service.preflight({
      purpose: "agent",
      providerId: "p1",
      estTokens: 40,
      sessionId: SESSION_ID,
      stepSeq: 9,
    });
    await expect(
      service.preflight({
        purpose: "agent",
        providerId: "p1",
        estTokens: 40,
        sessionId: SESSION_ID,
        stepSeq: 10,
      }),
    ).rejects.toMatchObject({ errorCode: "AI_QUOTA_EXCEEDED" });

    await service.settleFailure(hold, {
      providerId: "p1",
      model: "m1",
      latencyMs: 310,
      errorKind: "http_503",
      ttftMs: 90,
      generationDurationMs: 220,
      attemptCount: 2,
      fallbackHops: 1,
      keyFingerprint: "fedcba9876543210",
    });

    const rejected = ledger.find((l) => l.status === "quota_rejected");
    expect(rejected).toMatchObject({
      sessionId: SESSION_ID,
      stepSeq: 10,
      ttftMs: null,
      generationDurationMs: null,
      attemptCount: 1,
      fallbackHops: 0,
      keyFingerprint: null,
    });

    const failed = ledger.find((l) => l.status === "failed");
    expect(failed).toMatchObject({
      sessionId: SESSION_ID,
      stepSeq: 9,
      ttftMs: 90,
      generationDurationMs: 220,
      attemptCount: 2,
      fallbackHops: 1,
      keyFingerprint: "fedcba9876543210",
    });
  });
});
