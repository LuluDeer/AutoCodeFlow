// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 970 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import {
  getMetadataArgsStorage,
  type FindOperator,
  type QueryRunner,
  type Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AddLlmShadowRules1790000000434 } from "../../../../migrations/1790000000434-AddLlmShadowRules";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import {
  DEFAULT_LLM_SHADOW_MAX_DAILY_COST_MICRO_USD,
  DEFAULT_LLM_SHADOW_SAMPLE_RATE_PCT,
  LlmShadowRule,
} from "../entities/llm-shadow-rule.entity";
import { LlmShadowSample } from "../entities/llm-shadow-sample.entity";
import { LlmShadowController } from "../llm-shadow.controller";
import {
  LLM_SHADOW_AUDIT_ACTIONS,
  LLM_SHADOW_AUDIT_RESOURCE,
  LlmShadowService,
  MAX_SHADOW_REPORT_SAMPLES,
} from "../llm-shadow.service";
import {
  aggregateShadowRuleSamples,
  computeEstimatedSavingsPct,
  computePercentile,
  evaluateShadowRuleEligibility,
  scrubShadowDiffPreview,
  shouldSampleShadowRule,
} from "../llm-shadow.util";

const ADMIN_USER: AuthUser = {
  id: 42,
  username: "alice-admin",
  email: "alice@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 99,
  username: "bob-user",
  email: "bob@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

function makeUuid(seq: number): string {
  const hex = seq.toString(16).padStart(12, "0");
  return `44444444-4444-4444-8444-${hex}`;
}

function isFindOperator(value: unknown): value is FindOperator<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "@instanceof" in value &&
    "type" in value &&
    "value" in value
  );
}

function matchesWhere(
  row: Record<string, unknown>,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, expected]) => {
    if (expected === undefined) return true;
    const actual = row[key];
    if (isFindOperator(expected)) {
      if (expected.type === "in" && Array.isArray(expected.value)) {
        return expected.value.includes(actual);
      }
      if (expected.type === "moreThanOrEqual") {
        const aTime =
          actual instanceof Date
            ? actual.getTime()
            : new Date(String(actual)).getTime();
        const eTime =
          expected.value instanceof Date
            ? expected.value.getTime()
            : new Date(String(expected.value)).getTime();
        return aTime >= eTime;
      }
      return true;
    }
    return actual === expected;
  });
}

function createHarness() {
  const rules: LlmShadowRule[] = [];
  const samples: LlmShadowSample[] = [];
  const auditLogs: AuditLogPayload[] = [];
  let idSeq = 1;

  const ruleRepo = {
    create: jest.fn((partial: Partial<LlmShadowRule>) => {
      const now = new Date();
      return {
        id: makeUuid(idSeq++),
        sampleRatePct: DEFAULT_LLM_SHADOW_SAMPLE_RATE_PCT,
        maxDailyCostMicroUsd: DEFAULT_LLM_SHADOW_MAX_DAILY_COST_MICRO_USD,
        spentTodayMicroUsd: 0,
        spentDayKey: null,
        enabled: true,
        expiresAt: null,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
        ...partial,
      } as LlmShadowRule;
    }),
    save: jest.fn(async (entity: LlmShadowRule) => {
      const idx = rules.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rules[idx] = { ...entity, updatedAt: new Date() };
        return { ...rules[idx] };
      }
      rules.push({ ...entity });
      return { ...entity };
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      const found = rules.find((row) =>
        matchesWhere(row as unknown as Record<string, unknown>, opts.where),
      );
      return found ? { ...found } : null;
    }),
    find: jest.fn(async (opts: { where?: Record<string, unknown> }) => {
      return rules
        .filter((row) =>
          matchesWhere(row as unknown as Record<string, unknown>, opts.where),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row }));
    }),
    findAndCount: jest.fn(
      async (opts: {
        where?: Record<string, unknown>;
        skip?: number;
        take?: number;
      }) => {
        const filtered = rules
          .filter((row) =>
            matchesWhere(row as unknown as Record<string, unknown>, opts.where),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        const skip = opts.skip ?? 0;
        const take = opts.take ?? filtered.length;
        return [
          filtered.slice(skip, skip + take).map((row) => ({ ...row })),
          filtered.length,
        ] as [LlmShadowRule[], number];
      },
    ),
    update: jest.fn(
      async (criteria: { id: string }, partial: Partial<LlmShadowRule>) => {
        const idx = rules.findIndex((r) => r.id === criteria.id);
        if (idx < 0) return { affected: 0 };
        rules[idx] = { ...rules[idx], ...partial };
        return { affected: 1 };
      },
    ),
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (
        sql.includes('UPDATE "llm_gateway_shadow_rules"') &&
        sql.includes("RETURNING")
      ) {
        const [id, todayKey, costDelta, nowVal] = params as [
          string,
          string,
          number,
          Date,
        ];
        const idx = rules.findIndex((r) => r.id === id);
        if (idx < 0) return [[], 0];
        const rule = rules[idx];
        const nowMs = nowVal instanceof Date ? nowVal.getTime() : Date.now();
        const expired =
          rule.expiresAt !== null && rule.expiresAt.getTime() <= nowMs;
        const effectiveSpent =
          rule.spentDayKey === todayKey ? Number(rule.spentTodayMicroUsd) : 0;
        const maxDaily = Number(rule.maxDailyCostMicroUsd);
        if (
          !rule.enabled ||
          expired ||
          maxDaily <= 0 ||
          effectiveSpent >= maxDaily
        ) {
          // Return real PG [rows, count] tuple shape
          return [[], 0];
        }
        const nextSpent = effectiveSpent + Number(costDelta);
        const nextEnabled = nextSpent >= maxDaily ? false : rule.enabled;
        rules[idx] = {
          ...rule,
          spentTodayMicroUsd: nextSpent,
          spentDayKey: todayKey,
          enabled: nextEnabled,
          updatedAt: nowVal,
        };
        const updated = rules[idx];
        // Return real PG [rows, count] tuple with bigint columns as strings
        return [
          [
            {
              id: updated.id,
              name: updated.name,
              sourceAlias: updated.sourceAlias,
              shadowTargetModel: updated.shadowTargetModel,
              sampleRatePct: updated.sampleRatePct,
              maxDailyCostMicroUsd: String(updated.maxDailyCostMicroUsd),
              spentTodayMicroUsd: String(updated.spentTodayMicroUsd),
              spentDayKey: updated.spentDayKey,
              enabled: updated.enabled,
              expiresAt: updated.expiresAt,
              createdBy: updated.createdBy,
              createdAt: updated.createdAt,
              updatedAt: updated.updatedAt,
            },
          ],
          1,
        ];
      }
      return [[], 0];
    }),
    delete: jest.fn(async (criteria: { id: string }) => {
      const idx = rules.findIndex((r) => r.id === criteria.id);
      if (idx >= 0) {
        rules.splice(idx, 1);
        // Cascade-delete child samples mirroring FK ON DELETE CASCADE
        for (let i = samples.length - 1; i >= 0; i -= 1) {
          if (samples[i].ruleId === criteria.id) {
            samples.splice(i, 1);
          }
        }
        return { affected: 1 };
      }
      return { affected: 0 };
    }),
  } as unknown as Repository<LlmShadowRule>;

  const sampleRepo = {
    create: jest.fn((partial: Partial<LlmShadowSample>) => {
      return {
        id: makeUuid(idSeq++),
        primaryCostMicroUsd: 0,
        shadowCostMicroUsd: 0,
        finishReasonMatch: true,
        schemaValid: true,
        maskedDiffPreview: null,
        status: "ok",
        createdAt: new Date(),
        ...partial,
      } as LlmShadowSample;
    }),
    save: jest.fn(async (entity: LlmShadowSample) => {
      const idx = samples.findIndex((s) => s.id === entity.id);
      if (idx >= 0) {
        samples[idx] = { ...entity };
        return { ...samples[idx] };
      }
      samples.push({ ...entity });
      return { ...entity };
    }),
    find: jest.fn(
      async (opts: { where?: Record<string, unknown>; take?: number }) => {
        const sorted = samples
          .filter((row) =>
            matchesWhere(row as unknown as Record<string, unknown>, opts.where),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        const limited =
          typeof opts.take === "number" ? sorted.slice(0, opts.take) : sorted;
        return limited.map((row) => ({ ...row }));
      },
    ),
  } as unknown as Repository<LlmShadowSample>;

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new LlmShadowService(ruleRepo, sampleRepo, audit);

  return {
    service,
    rules,
    samples,
    auditLogs,
    ruleRepo,
    sampleRepo,
    audit,
  };
}

describe("AddLlmShadowRules1790000000434 migration & entity hygiene", () => {
  it("executes symmetric idempotent up() and down() DDL with integer created_by and ON DELETE CASCADE", async () => {
    const migration = new AddLlmShadowRules1790000000434();
    const upQueries: string[] = [];
    const downQueries: string[] = [];

    const upRunner = {
      query: jest.fn(async (sql: string) => {
        upQueries.push(sql);
      }),
    } as unknown as QueryRunner;
    const downRunner = {
      query: jest.fn(async (sql: string) => {
        downQueries.push(sql);
      }),
    } as unknown as QueryRunner;

    await migration.up(upRunner);
    await migration.down(downRunner);

    const upText = upQueries.join("\n");
    const downText = downQueries.join("\n");

    expect(upText).toContain(
      'CREATE TABLE IF NOT EXISTS "llm_gateway_shadow_rules"',
    );
    expect(upText).toContain(
      'CREATE TABLE IF NOT EXISTS "llm_gateway_shadow_samples"',
    );
    expect(upText).toContain('"created_by" integer NULL');
    expect(upText).not.toMatch(/"created_by"\s+uuid/i);
    expect(upText).toContain("ON DELETE CASCADE");
    expect(upText).toContain("DEFAULT 5000000");
    expect(upText).not.toMatch(/CONCURRENTLY/i);

    expect(downText).toContain(
      'DROP TABLE IF EXISTS "llm_gateway_shadow_samples"',
    );
    expect(downText).toContain(
      'DROP TABLE IF EXISTS "llm_gateway_shadow_rules"',
    );
    expect(downText.indexOf('"llm_gateway_shadow_samples"')).toBeLessThan(
      downText.indexOf('"llm_gateway_shadow_rules"'),
    );
    expect(downQueries.length).toBe(upQueries.length);
  });

  it("declares zero @Index decorators on LlmShadowRule and LlmShadowSample entities", () => {
    const storage = getMetadataArgsStorage();
    const ruleIndexes = storage.indices.filter(
      (idx) => idx.target === LlmShadowRule,
    );
    const sampleIndexes = storage.indices.filter(
      (idx) => idx.target === LlmShadowSample,
    );
    expect(ruleIndexes).toHaveLength(0);
    expect(sampleIndexes).toHaveLength(0);
  });
});

describe("shouldSampleShadowRule & eligibility checks", () => {
  const baseNow = new Date("2026-12-27T10:00:00.000Z");

  const activeRule = {
    enabled: true,
    sampleRatePct: 25,
    maxDailyCostMicroUsd: 5_000_000,
    spentTodayMicroUsd: 1_000_000,
    spentDayKey: "2026-12-27",
    expiresAt: new Date("2026-12-31T00:00:00.000Z"),
  };

  it("samples deterministically according to sampleRatePct with numeric or function rand", () => {
    expect(shouldSampleShadowRule(activeRule, baseNow, 0)).toBe(true);
    expect(shouldSampleShadowRule(activeRule, baseNow, 0.249)).toBe(true);
    expect(shouldSampleShadowRule(activeRule, baseNow, 0.25)).toBe(false);
    expect(shouldSampleShadowRule(activeRule, baseNow, () => 0.1)).toBe(true);
    expect(shouldSampleShadowRule(activeRule, baseNow, () => 0.9)).toBe(false);
    expect(
      shouldSampleShadowRule(
        { ...activeRule, sampleRatePct: 100 },
        baseNow,
        0.9999,
      ),
    ).toBe(true);
  });

  it("rejects disabled, expired, and budget-exhausted rules", () => {
    expect(
      evaluateShadowRuleEligibility(
        { ...activeRule, enabled: false },
        baseNow,
        0,
      ),
    ).toEqual({ shouldSample: false, reason: "disabled" });

    expect(
      evaluateShadowRuleEligibility(
        { ...activeRule, expiresAt: new Date("2026-12-27T10:00:00.000Z") },
        baseNow,
        0,
      ),
    ).toEqual({ shouldSample: false, reason: "expired" });

    expect(
      evaluateShadowRuleEligibility(
        { ...activeRule, spentTodayMicroUsd: 5_000_000 },
        baseNow,
        0,
      ),
    ).toEqual({ shouldSample: false, reason: "budget_exhausted" });
  });

  it("rolls over daily budget automatically on a new UTC day", () => {
    const exhaustedYesterday = {
      ...activeRule,
      spentTodayMicroUsd: 5_000_000,
      spentDayKey: "2026-12-26",
    };
    expect(shouldSampleShadowRule(exhaustedYesterday, baseNow, 0.1)).toBe(true);
  });
});

describe("scrubShadowDiffPreview secret redaction", () => {
  it("strips API keys, bearer tokens, passwords, DSNs, JWTs, and PEM keys before storage", () => {
    const rawDiff = [
      "- primary: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890",
      "+ shadow: key=sk-live-abcdef1234567890 gh=ghp_1234567890abcdefghij1234",
      "aws=AKIAIOSFODNN7EXAMPLE password=superSecretPass99",
      "dsn=postgres://app:topsecretpass@db.internal:5432/prod",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234567890\n-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const scrubbed = scrubShadowDiffPreview(rawDiff);
    expect(scrubbed).not.toBeNull();
    expect(scrubbed).not.toContain("sk-live-abcdef1234567890");
    expect(scrubbed).not.toContain("ghp_1234567890abcdefghij1234");
    expect(scrubbed).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(scrubbed).not.toContain("superSecretPass99");
    expect(scrubbed).not.toContain("topsecretpass");
    expect(scrubbed).not.toContain("MIIEowIBAAKCAQEA1234567890");
    expect(scrubbed).not.toContain("abcDEF1234567890");
    expect(scrubbed).toContain("[REDACTED");
  });

  it("redacts before truncating so secrets spanning maxLength never leak fragments", () => {
    const prefix = `${"diff-summary: ".padEnd(35, "x")} `;
    const secret = "sk-proj-secretValue1234567890ABCDEF";
    const scrubbed = scrubShadowDiffPreview(`${prefix}${secret}`, 48);
    expect(scrubbed).not.toBeNull();
    expect((scrubbed ?? "").length).toBeLessThanOrEqual(48);
    expect(scrubbed).not.toContain("sk-proj-");
    expect(scrubbed).not.toContain("secretValue");
    expect(scrubbed).toContain("[REDACTED]");
  });

  it("returns null for empty or whitespace-only previews", () => {
    expect(scrubShadowDiffPreview(null)).toBeNull();
    expect(scrubShadowDiffPreview(undefined)).toBeNull();
    expect(scrubShadowDiffPreview("   \n\t  ")).toBeNull();
  });
});

describe("P50 / P95 latency, savings %, and aggregation math", () => {
  it("computes exact nearest-rank percentiles and savings percentages", () => {
    expect(computePercentile([], 50)).toBe(0);
    expect(computePercentile([500, 100, 300, 200, 400], 50)).toBe(300);
    expect(computePercentile([500, 100, 300, 200, 400], 95)).toBe(500);

    const twenty = Array.from({ length: 20 }, (_, i) => (i + 1) * 10);
    expect(computePercentile(twenty, 50)).toBe(100);
    expect(computePercentile(twenty, 95)).toBe(190);

    expect(computeEstimatedSavingsPct(10_000, 4_000)).toBe(60);
    expect(computeEstimatedSavingsPct(10_000, 12_500)).toBe(-25);
    expect(computeEstimatedSavingsPct(0, 500)).toBe(0);
  });

  it("aggregates latencies, savings, schema pass rate, finish parity, and error rate accurately", () => {
    const baseTime = new Date("2026-12-27T12:00:00.000Z").getTime();
    const samples: LlmShadowSample[] = [
      {
        id: makeUuid(101),
        ruleId: makeUuid(1),
        primaryModel: "gpt-4.1",
        shadowModel: "candidate-mini",
        primaryLatencyMs: 200,
        shadowLatencyMs: 120,
        primaryCostMicroUsd: 4000,
        shadowCostMicroUsd: 1000,
        finishReasonMatch: true,
        schemaValid: true,
        maskedDiffPreview: "minor phrasing diff",
        status: "ok",
        createdAt: new Date(baseTime - 30_000),
      },
      {
        id: makeUuid(102),
        ruleId: makeUuid(1),
        primaryModel: "gpt-4.1",
        shadowModel: "candidate-mini",
        primaryLatencyMs: 400,
        shadowLatencyMs: 180,
        primaryCostMicroUsd: 4000,
        shadowCostMicroUsd: 1500,
        finishReasonMatch: true,
        schemaValid: true,
        maskedDiffPreview: null,
        status: "ok",
        createdAt: new Date(baseTime - 20_000),
      },
      {
        id: makeUuid(103),
        ruleId: makeUuid(1),
        primaryModel: "gpt-4.1",
        shadowModel: "candidate-mini",
        primaryLatencyMs: 600,
        shadowLatencyMs: 350,
        primaryCostMicroUsd: 2000,
        shadowCostMicroUsd: 1000,
        finishReasonMatch: false,
        schemaValid: true,
        maskedDiffPreview: "length truncation",
        status: "timeout",
        createdAt: new Date(baseTime - 10_000),
      },
      {
        id: makeUuid(104),
        ruleId: makeUuid(1),
        primaryModel: "gpt-4.1",
        shadowModel: "candidate-mini",
        primaryLatencyMs: 800,
        shadowLatencyMs: 500,
        primaryCostMicroUsd: 0,
        shadowCostMicroUsd: 500,
        finishReasonMatch: false,
        schemaValid: false,
        maskedDiffPreview: "invalid json",
        status: "error",
        createdAt: new Date(baseTime),
      },
    ];

    const agg = aggregateShadowRuleSamples(samples);
    expect(agg.sampleCount).toBe(4);
    expect(agg.primaryP50Ms).toBe(400);
    expect(agg.primaryP95Ms).toBe(800);
    expect(agg.shadowP50Ms).toBe(180);
    expect(agg.shadowP95Ms).toBe(500);
    // primary total = 10_000, shadow total = 4_000 -> +60% savings
    expect(agg.estimatedSavingsPct).toBe(60);
    expect(agg.primaryTotalCostMicroUsd).toBe(10_000);
    expect(agg.shadowTotalCostMicroUsd).toBe(4_000);
    expect(agg.schemaPassRatePct).toBe(75);
    expect(agg.finishParityPct).toBe(50);
    expect(agg.errorRatePct).toBe(50);
    expect(agg.recentSamples[0].id).toBe(makeUuid(104));
  });
});

describe("LlmShadowService CRUD, audit, budget auto-pause, and reports", () => {
  it("supports full CRUD lifecycle with AuditService logging and validation", async () => {
    const { service, auditLogs } = createHarness();
    const now = new Date("2026-12-27T08:00:00.000Z");

    const created = await service.createRule(
      {
        name: "  fast-canary  ",
        sourceAlias: " fast ",
        shadowTargetModel: " deepseek-v3 ",
        sampleRatePct: 20,
        maxDailyCostMicroUsd: 2_000_000,
      },
      ADMIN_USER,
      now,
    );
    expect(created.name).toBe("fast-canary");
    expect(created.sourceAlias).toBe("fast");
    expect(created.shadowTargetModel).toBe("deepseek-v3");
    expect(created.sampleRatePct).toBe(20);
    expect(created.maxDailyCostMicroUsd).toBe(2_000_000);
    expect(created.createdBy).toBe(42);
    expect(created.enabled).toBe(true);

    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      action: LLM_SHADOW_AUDIT_ACTIONS.create,
      resource: LLM_SHADOW_AUDIT_RESOURCE,
      resourceId: created.id,
      userId: 42,
      username: "alice-admin",
    });

    const listed = await service.listRules(
      { sourceAlias: "fast", enabled: true },
      now,
    );
    expect(listed.total).toBe(1);
    expect(listed.items[0].id).toBe(created.id);

    const updated = await service.updateRule(
      created.id,
      {
        sampleRatePct: 35,
        enabled: false,
        expiresAt: "2027-01-01T00:00:00.000Z",
      },
      ADMIN_USER,
      now,
    );
    expect(updated.sampleRatePct).toBe(35);
    expect(updated.enabled).toBe(false);
    expect(updated.expiresAt).toBe("2027-01-01T00:00:00.000Z");
    expect(auditLogs[1]).toMatchObject({
      action: LLM_SHADOW_AUDIT_ACTIONS.update,
      resource: LLM_SHADOW_AUDIT_RESOURCE,
      resourceId: created.id,
    });

    // Explicitly clearing expiresAt with null
    const cleared = await service.updateRule(
      created.id,
      { expiresAt: null, enabled: true },
      ADMIN_USER,
      now,
    );
    expect(cleared.expiresAt).toBeNull();
    expect(cleared.enabled).toBe(true);

    const deleted = await service.deleteRule(created.id, ADMIN_USER);
    expect(deleted).toEqual({ deleted: true, id: created.id });
    expect(auditLogs[3]).toMatchObject({
      action: LLM_SHADOW_AUDIT_ACTIONS.delete,
      resource: LLM_SHADOW_AUDIT_RESOURCE,
      resourceId: created.id,
    });

    await expect(
      service.deleteRule(created.id, ADMIN_USER),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      service.createRule(
        {
          name: "bad-rate",
          sourceAlias: "fast",
          shadowTargetModel: "m1",
          sampleRatePct: 101,
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("records scrubbed samples, enforces daily budget cap, and auto-pauses when budget exhausted or expired", async () => {
    const { service, rules } = createHarness();
    const day1 = new Date("2026-12-27T09:00:00.000Z");

    const rule = await service.createRule(
      {
        name: "budget-guard-rule",
        sourceAlias: "balanced",
        shadowTargetModel: "candidate-fast",
        sampleRatePct: 50,
        maxDailyCostMicroUsd: 1_000,
      },
      ADMIN_USER,
      day1,
    );

    const first = await service.recordSample(
      rule.id,
      {
        primaryModel: "gpt-4.1",
        primaryLatencyMs: 320,
        shadowLatencyMs: 180,
        primaryCostMicroUsd: 2_000,
        shadowCostMicroUsd: 600,
        finishReasonMatch: true,
        schemaValid: true,
        maskedDiffPreview: "header Authorization: Bearer secretToken1234567890",
        status: "ok",
      },
      day1,
    );

    expect(first.autoPaused).toBe(false);
    expect(first.autoPauseReason).toBeNull();
    expect(first.rule.enabled).toBe(true);
    expect(first.rule.spentTodayMicroUsd).toBe(600);
    expect(first.rule.spentDayKey).toBe("2026-12-27");
    expect(first.sample.shadowModel).toBe("candidate-fast");
    expect(first.sample.maskedDiffPreview).not.toContain(
      "secretToken1234567890",
    );
    expect(first.sample.maskedDiffPreview).toContain("[REDACTED]");

    // Second sample pushes spend from 600 -> 1000 (>= maxDailyCostMicroUsd), triggering auto-pause
    const second = await service.recordSample(
      rule.id,
      {
        primaryModel: "gpt-4.1",
        primaryLatencyMs: 400,
        shadowLatencyMs: 210,
        primaryCostMicroUsd: 2_000,
        shadowCostMicroUsd: 400,
        finishReasonMatch: false,
        schemaValid: true,
        status: "ok",
      },
      day1,
    );

    expect(second.autoPaused).toBe(true);
    expect(second.autoPauseReason).toBe("daily_budget_exhausted");
    expect(second.rule.enabled).toBe(false);
    expect(second.rule.spentTodayMicroUsd).toBe(1_000);

    // Subsequent sample is rejected because rule was auto-paused
    await expect(
      service.recordSample(
        rule.id,
        {
          primaryModel: "gpt-4.1",
          primaryLatencyMs: 200,
          shadowLatencyMs: 100,
          shadowCostMicroUsd: 100,
        },
        day1,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // Next UTC day: once re-enabled, daily spend resets cleanly
    const day2 = new Date("2026-12-28T01:00:00.000Z");
    await service.updateRule(rule.id, { enabled: true }, ADMIN_USER, day2);
    const nextDaySample = await service.recordSample(
      rule.id,
      {
        primaryModel: "gpt-4.1",
        primaryLatencyMs: 250,
        shadowLatencyMs: 120,
        primaryCostMicroUsd: 1_500,
        shadowCostMicroUsd: 300,
      },
      day2,
    );
    expect(nextDaySample.autoPaused).toBe(false);
    expect(nextDaySample.rule.spentTodayMicroUsd).toBe(300);
    expect(nextDaySample.rule.spentDayKey).toBe("2026-12-28");

    // Expired rule auto-pauses and rejects with 409 ConflictException
    const expRule = await service.createRule(
      {
        name: "expiring-rule",
        sourceAlias: "reasoning",
        shadowTargetModel: "candidate-reasoner",
        expiresAt: "2026-12-27T08:00:00.000Z",
      },
      ADMIN_USER,
      day1,
    );
    await expect(
      service.recordSample(
        expRule.id,
        {
          primaryModel: "o3",
          primaryLatencyMs: 900,
          shadowLatencyMs: 700,
        },
        day1,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    const storedExp = rules.find((r) => r.id === expRule.id);
    expect(storedExp?.enabled).toBe(false);
  });

  it("generates side-by-side reports filtered by ruleId, sourceAlias, and windowHours", async () => {
    const { service, samples } = createHarness();
    const now = new Date("2026-12-27T18:00:00.000Z");

    const ruleA = await service.createRule(
      {
        name: "rule-a",
        sourceAlias: "balanced",
        shadowTargetModel: "cand-a",
        maxDailyCostMicroUsd: 10_000_000,
      },
      ADMIN_USER,
      now,
    );
    const ruleB = await service.createRule(
      {
        name: "rule-b",
        sourceAlias: "fast",
        shadowTargetModel: "cand-b",
        maxDailyCostMicroUsd: 10_000_000,
      },
      ADMIN_USER,
      now,
    );

    // Recent sample within 24h window
    await service.recordSample(
      ruleA.id,
      {
        primaryModel: "gpt-4.1",
        primaryLatencyMs: 500,
        shadowLatencyMs: 250,
        primaryCostMicroUsd: 10_000,
        shadowCostMicroUsd: 4_000,
        finishReasonMatch: true,
        schemaValid: true,
        status: "ok",
      },
      now,
    );
    // Adjust saved sample timestamp explicitly to 2h ago, plus insert 1 stale sample 48h ago
    samples[0].createdAt = new Date(now.getTime() - 2 * 3_600_000);
    samples.push({
      id: makeUuid(999),
      ruleId: ruleA.id,
      primaryModel: "gpt-4.1",
      shadowModel: "cand-a",
      primaryLatencyMs: 9_999,
      shadowLatencyMs: 9_999,
      primaryCostMicroUsd: 100_000,
      shadowCostMicroUsd: 100_000,
      finishReasonMatch: false,
      schemaValid: false,
      maskedDiffPreview: "old sample",
      status: "error",
      createdAt: new Date(now.getTime() - 48 * 3_600_000),
    });

    const report24h = await service.getReports(
      { ruleId: ruleA.id, windowHours: 24 },
      now,
    );
    expect(report24h.windowHours).toBe(24);
    expect(report24h.rulesSummary).toHaveLength(1);
    const summaryA = report24h.rulesSummary[0];
    expect(summaryA.ruleId).toBe(ruleA.id);
    expect(summaryA.sampleCount).toBe(1);
    expect(summaryA.primaryP50Ms).toBe(500);
    expect(summaryA.shadowP50Ms).toBe(250);
    expect(summaryA.estimatedSavingsPct).toBe(60);
    expect(summaryA.schemaPassRatePct).toBe(100);
    expect(summaryA.finishParityPct).toBe(100);
    expect(summaryA.errorRatePct).toBe(0);

    // Widening window to 72h includes the stale sample
    const report72h = await service.getReports(
      { sourceAlias: "balanced", windowHours: 72 },
      now,
    );
    expect(report72h.rulesSummary[0].sampleCount).toBe(2);
    expect(report72h.rulesSummary[0].errorRatePct).toBe(50);

    // Filtering by another alias returns ruleB with zero samples cleanly
    const reportFast = await service.getReports({ sourceAlias: "fast" }, now);
    expect(reportFast.rulesSummary).toHaveLength(1);
    expect(reportFast.rulesSummary[0].ruleId).toBe(ruleB.id);
    expect(reportFast.rulesSummary[0].sampleCount).toBe(0);
    expect(reportFast.rulesSummary[0].estimatedSavingsPct).toBe(0);
  });

  it("enforces atomic SQL budget accounting (unwrapping PG [rows, count]), preserves concurrent PATCH edits, caps report samples at 5000, and strips recentSamples/maskedDiffPreview for non-ADMIN users", async () => {
    const { service, rules, ruleRepo, sampleRepo } = createHarness();
    const now = new Date("2026-12-27T14:00:00.000Z");

    const created = await service.createRule(
      {
        name: "atomic-budget-rule",
        sourceAlias: "balanced",
        shadowTargetModel: "candidate-mini",
        sampleRatePct: 10,
        maxDailyCostMicroUsd: 1_000,
      },
      ADMIN_USER,
      now,
    );

    (ruleRepo.save as jest.Mock).mockClear();

    // Concurrent samples competing for $1000 cap (600 + 600):
    // First succeeds (spent=600), second pushes spent to 1200 & auto-pauses,
    // third is rejected with ConflictException — zero lost spend and ZERO ruleRepo.save calls!
    const [res1, res2] = await Promise.all([
      service.recordSample(
        created.id,
        {
          primaryModel: "gpt-4.1",
          primaryLatencyMs: 300,
          shadowLatencyMs: 150,
          primaryCostMicroUsd: 2_000,
          shadowCostMicroUsd: 600,
          maskedDiffPreview: "Sensitive user excerpt from Alice",
        },
        now,
      ),
      service.recordSample(
        created.id,
        {
          primaryModel: "gpt-4.1",
          primaryLatencyMs: 320,
          shadowLatencyMs: 160,
          primaryCostMicroUsd: 2_000,
          shadowCostMicroUsd: 600,
          maskedDiffPreview: "Sensitive user excerpt from Bob",
        },
        now,
      ),
    ]);

    expect(res1.rule.spentTodayMicroUsd).toBe(600);
    expect(res1.autoPaused).toBe(false);
    expect(res2.rule.spentTodayMicroUsd).toBe(1_200);
    expect(res2.autoPaused).toBe(true);
    expect(res2.rule.enabled).toBe(false);
    expect(ruleRepo.save).not.toHaveBeenCalled();

    // Third sample hits 0-row RETURNING [[], 0] and throws ConflictException cleanly
    await expect(
      service.recordSample(
        created.id,
        {
          primaryModel: "gpt-4.1",
          primaryLatencyMs: 250,
          shadowLatencyMs: 120,
          shadowCostMicroUsd: 100,
        },
        now,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // Concurrent PATCH preservation: re-enable & raise cap, then verify an in-flight
    // PATCH to name/sampleRatePct is never clobbered by recordSample's SQL UPDATE.
    await service.updateRule(
      created.id,
      { enabled: true, maxDailyCostMicroUsd: 10_000 },
      ADMIN_USER,
      now,
    );
    (ruleRepo.save as jest.Mock).mockClear();
    const origQuery = (ruleRepo.query as jest.Mock).getMockImplementation()!;
    (ruleRepo.query as jest.Mock).mockImplementationOnce(
      async (sql: string, params?: unknown[]) => {
        const idx = rules.findIndex((r) => r.id === created.id);
        rules[idx] = {
          ...rules[idx],
          name: "renamed-concurrently",
          sampleRatePct: 75,
        };
        return origQuery(sql, params);
      },
    );

    const afterPatch = await service.recordSample(
      created.id,
      {
        primaryModel: "gpt-4.1",
        primaryLatencyMs: 200,
        shadowLatencyMs: 100,
        shadowCostMicroUsd: 500,
        maskedDiffPreview: "Another private snippet",
      },
      now,
    );
    expect(ruleRepo.save).not.toHaveBeenCalled();
    expect(afterPatch.rule.name).toBe("renamed-concurrently");
    expect(afterPatch.rule.sampleRatePct).toBe(75);
    expect(afterPatch.rule.spentTodayMicroUsd).toBe(1_700);

    // Report sample fetch enforces take: 5000 cap
    const controller = new LlmShadowController(service);
    (sampleRepo.find as jest.Mock).mockClear();
    const userReport = await controller.getReports(
      { ruleId: created.id, windowHours: 24 },
      REGULAR_USER,
    );
    expect(sampleRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({ take: MAX_SHADOW_REPORT_SAMPLES }),
    );
    expect(userReport.rulesSummary).toHaveLength(1);
    // Aggregate metrics remain visible to USER without 403
    expect(userReport.rulesSummary[0].sampleCount).toBe(3);
    expect(userReport.rulesSummary[0].primaryP50Ms).toBeGreaterThan(0);
    // Individual samples & maskedDiffPreview are completely omitted for non-ADMIN USER
    expect(userReport.rulesSummary[0].recentSamples).toEqual([]);

    // ADMIN caller continues to receive recentSamples with maskedDiffPreview
    const adminReport = await controller.getReports(
      { ruleId: created.id, windowHours: 24 },
      ADMIN_USER,
    );
    expect(adminReport.rulesSummary[0].recentSamples.length).toBe(3);
    expect(
      adminReport.rulesSummary[0].recentSamples.some(
        (s) => s.maskedDiffPreview !== null,
      ),
    ).toBe(true);
  });
});

describe("LlmShadowController RBAC & route hygiene", () => {
  it("uses JwtAuthGuard, strict @Roles on every handler, zero @WriteGuard, and static routes before :id routes", () => {
    expect(Reflect.getMetadata(PATH_METADATA, LlmShadowController)).toBe(
      "admin/llm-gateway/shadow",
    );

    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      LlmShadowController,
    ) as unknown[];
    expect(guards).toContain(JwtAuthGuard);

    const proto = LlmShadowController.prototype;
    const expectedRoles: Record<string, UserRole[]> = {
      listRules: [UserRole.ADMIN, UserRole.USER],
      getReports: [UserRole.ADMIN, UserRole.USER],
      createRule: [UserRole.ADMIN],
      updateRule: [UserRole.ADMIN],
      deleteRule: [UserRole.ADMIN],
      recordSample: [UserRole.ADMIN],
    };

    const methodOrder = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor",
    );
    expect(methodOrder.indexOf("listRules")).toBeLessThan(
      methodOrder.indexOf("updateRule"),
    );
    expect(methodOrder.indexOf("getReports")).toBeLessThan(
      methodOrder.indexOf("updateRule"),
    );
    expect(methodOrder.indexOf("createRule")).toBeLessThan(
      methodOrder.indexOf("updateRule"),
    );
    expect(methodOrder.indexOf("createRule")).toBeLessThan(
      methodOrder.indexOf("deleteRule"),
    );
    expect(methodOrder.indexOf("createRule")).toBeLessThan(
      methodOrder.indexOf("recordSample"),
    );

    for (const [method, roles] of Object.entries(expectedRoles)) {
      const handler = proto[method as keyof LlmShadowController];
      const declaredRoles = Reflect.getMetadata(ROLES_KEY, handler);
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      expect(declaredRoles).toEqual(roles);
      expect(writeGuard).toBeUndefined();
    }
  });
});
