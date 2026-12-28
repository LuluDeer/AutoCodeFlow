import "reflect-metadata";
import { type ExecutionContext, HttpStatus } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  AnalyzePromptPrefixRequestDto,
  PromptCacheReportQueryDto,
} from "../dto/prompt-cache-advisor.dto";
import { PromptCacheAdvisorController } from "../prompt-cache-advisor.controller";
import { PromptCacheAdvisorService } from "../prompt-cache-advisor.service";
import {
  analyzePromptPrefixStability,
  CACHE_MIN_TOKENS_THRESHOLD,
  clampWindowDays,
  computeCacheSavingsAndMissedMicroUsd,
  EPHEMERAL_CACHE_TTL_SEC,
  estimatePromptTokens,
} from "../prompt-cache-advisor.util";

function buildLongStaticRules(repeat = 45): string {
  const paragraph =
    "Always verify deterministic schema contracts, maintain strict parameterized SQL queries, avoid mutable prefix injections, preserve auditability, and emit concise structured diagnostics.";
  return `## Policy & Guardrails\n${Array.from({ length: repeat }, (_, i) => `${i + 1}. ${paragraph}`).join("\n")}`;
}

function buildCleanLongPrompt(): string {
  return [
    "## Persona\nYou are AutoCodeFlow's senior platform engineering assistant specializing in deterministic automation pipelines.",
    buildLongStaticRules(50),
  ].join("\n\n");
}

function makeMockDataSource(
  handler: (sql: string, params?: unknown[]) => Promise<unknown[]>,
): { dataSource: DataSource; queryMock: jest.Mock } {
  const queryMock = jest.fn(handler);
  return {
    dataSource: { query: queryMock } as unknown as DataSource,
    queryMock,
  };
}

describe("PromptCacheAdvisor — pure analyzer (6 anti-patterns, score, layout & savings)", () => {
  it("scores a clean >=1024-token prompt with sorted tools and short interval at 100 (excellent)", () => {
    const prompt = buildCleanLongPrompt();
    const res = analyzePromptPrefixStability({
      systemPrompt: prompt,
      toolNames: ["apply_patch", "read_file", "search_code"],
      requestIntervalSec: 120,
      monthlyRequests: 10_000,
      now: new Date("2026-12-27T04:00:00.000Z"),
    });

    expect(res.estimatedPrefixTokens).toBeGreaterThanOrEqual(
      CACHE_MIN_TOKENS_THRESHOLD,
    );
    expect(res.findings).toEqual([]);
    expect(res.stabilityScore).toBe(100);
    expect(res.grade).toBe("excellent");
    expect(res.baselineHitRatePct).toBe(res.projectedHitRatePct);
    expect(res.projectedHitRateLiftPct).toBe(0);
    expect(res.projectedMonthlySavingsMicroUsd).toBe(0);
    expect(res.projectedMonthlySavingsUsd).toBe(0);
    expect(res.reorderedPrefixPlan.sortedToolNames).toEqual([
      "apply_patch",
      "read_file",
      "search_code",
    ]);
  });

  it("detects volatile_timestamp_in_prefix in top 70% and ignores timestamps safely placed in bottom 30% tail", () => {
    const longRules = buildLongStaticRules(50);

    const busted = analyzePromptPrefixStability({
      systemPrompt: `Current time: 2026-12-27T03:47:52Z\n\n${longRules}`,
      requestIntervalSec: 60,
    });
    const tsFinding = busted.findings.find(
      (f) => f.code === "volatile_timestamp_in_prefix",
    );
    expect(tsFinding).toBeDefined();
    expect(tsFinding?.severity).toBe("high");
    expect(tsFinding?.relativePosition).not.toBeNull();
    expect(tsFinding!.relativePosition!).toBeLessThan(0.7);
    expect(busted.stabilityScore).toBe(100 - 26);

    // Date.now() expression early in prompt also triggers
    const bustedExpr = analyzePromptPrefixStability({
      systemPrompt: `System clock: Date.now()\n\n${longRules}`,
    });
    expect(
      bustedExpr.findings.some(
        (f) => f.code === "volatile_timestamp_in_prefix",
      ),
    ).toBe(true);

    // Same timestamp moved to bottom tail (>= 70%) does NOT trigger volatile_timestamp_in_prefix
    const safeTail = analyzePromptPrefixStability({
      systemPrompt: `${longRules}\n\nCurrent time: 2026-12-27T03:47:52Z`,
    });
    expect(
      safeTail.findings.some((f) => f.code === "volatile_timestamp_in_prefix"),
    ).toBe(false);
  });

  it("detects volatile_id_in_prefix (UUID / requestId / nonce) in top 70% and allows tail placement", () => {
    const longRules = buildLongStaticRules(50);

    const withUuid = analyzePromptPrefixStability({
      systemPrompt: `You are an assistant.\nRequest ID: 550e8400-e29b-41d4-a716-446655440000\n\n${longRules}`,
    });
    const idFinding = withUuid.findings.find(
      (f) => f.code === "volatile_id_in_prefix",
    );
    expect(idFinding).toBeDefined();
    expect(idFinding?.severity).toBe("high");
    expect(idFinding?.relativePosition).toBeLessThan(0.7);

    const withNonce = analyzePromptPrefixStability({
      systemPrompt: `nonce=abc998877\n\n${longRules}`,
    });
    expect(
      withNonce.findings.some((f) => f.code === "volatile_id_in_prefix"),
    ).toBe(true);

    // Tail placement does not trigger
    const safeTail = analyzePromptPrefixStability({
      systemPrompt: `${longRules}\n\nrequest_id=req-99887766`,
    });
    expect(
      safeTail.findings.some((f) => f.code === "volatile_id_in_prefix"),
    ).toBe(false);
  });

  it("detects unsorted_or_unstable_tools for unsorted, duplicated, or volatile tool names", () => {
    const longPrompt = buildCleanLongPrompt();

    const unsorted = analyzePromptPrefixStability({
      systemPrompt: longPrompt,
      toolNames: ["write_file", "apply_patch", "read_file", "read_file"],
    });
    const finding = unsorted.findings.find(
      (f) => f.code === "unsorted_or_unstable_tools",
    );
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe("medium");
    expect(unsorted.reorderedPrefixPlan.sortedToolNames).toEqual([
      "apply_patch",
      "read_file",
      "write_file",
    ]);
    const toolDiff = unsorted.reorderedPrefixPlan.layoutDiff.find(
      (d) => d.segmentKind === "sorted_tools",
    );
    expect(toolDiff?.moved).toBe(true);

    // Volatile epoch suffix in a single tool name also triggers
    const volatileTool = analyzePromptPrefixStability({
      systemPrompt: longPrompt,
      toolNames: ["mcp_query_1735271234"],
    });
    expect(
      volatileTool.findings.some(
        (f) => f.code === "unsorted_or_unstable_tools",
      ),
    ).toBe(true);
  });

  it("detects dynamic_rag_before_static_rules in systemPrompt and across system messages", () => {
    const ragBlock = [
      "## Retrieved Context",
      "- [Doc 1] Recent incident ticket #8841 showed elevated latency on worker pool B during peak rollout.",
      "- [Doc 2] Customer notes indicate custom webhook timeout was raised from 15s to 45s yesterday.",
      "- [Doc 3] Memory excerpt: user prefers concise bullet summaries with exact command flags.",
    ].join("\n");
    const rulesBlock = buildLongStaticRules(45);

    const misplaced = analyzePromptPrefixStability({
      systemPrompt: `## Persona\nYou are an SRE copilot.\n\n${ragBlock}\n\n${rulesBlock}`,
    });
    const ragFinding = misplaced.findings.find(
      (f) => f.code === "dynamic_rag_before_static_rules",
    );
    expect(ragFinding).toBeDefined();
    expect(ragFinding?.severity).toBe("high");

    // Recommended plan must put static_persona -> policy_rules BEFORE dynamic_memory_rag
    const segmentKinds = misplaced.reorderedPrefixPlan.segments.map(
      (s) => s.kind,
    );
    expect(segmentKinds.indexOf("static_persona")).toBeLessThan(
      segmentKinds.indexOf("policy_rules"),
    );
    expect(segmentKinds.indexOf("policy_rules")).toBeLessThan(
      segmentKinds.indexOf("dynamic_memory_rag"),
    );

    // Proper order (static rules BEFORE dynamic RAG) should NOT trigger
    const properOrder = analyzePromptPrefixStability({
      systemPrompt: `## Persona\nYou are an SRE copilot.\n\n${rulesBlock}\n\n${ragBlock}`,
    });
    expect(
      properOrder.findings.some(
        (f) => f.code === "dynamic_rag_before_static_rules",
      ),
    ).toBe(false);

    // Misplaced across multiple system messages also triggers
    const viaMessages = analyzePromptPrefixStability({
      systemPrompt: buildCleanLongPrompt(),
      messages: [
        { role: "system", content: ragBlock },
        {
          role: "system",
          content: "## System Rules\nYou must never leak credentials.",
        },
        { role: "user", content: "Check status" },
      ],
    });
    expect(
      viaMessages.findings.some(
        (f) => f.code === "dynamic_rag_before_static_rules",
      ),
    ).toBe(true);
  });

  it("detects ttl_gap_exceeded only when requestIntervalSec strictly exceeds 300s", () => {
    const longPrompt = buildCleanLongPrompt();

    const exceeded = analyzePromptPrefixStability({
      systemPrompt: longPrompt,
      requestIntervalSec: EPHEMERAL_CACHE_TTL_SEC + 1,
    });
    expect(exceeded.findings.some((f) => f.code === "ttl_gap_exceeded")).toBe(
      true,
    );

    const exactBoundary = analyzePromptPrefixStability({
      systemPrompt: longPrompt,
      requestIntervalSec: EPHEMERAL_CACHE_TTL_SEC,
    });
    expect(
      exactBoundary.findings.some((f) => f.code === "ttl_gap_exceeded"),
    ).toBe(false);
  });

  it("detects below_cache_min_tokens when prefix tokens < 1024", () => {
    const shortPrompt = "You are a helpful assistant. Answer briefly.";
    expect(estimatePromptTokens(shortPrompt)).toBeLessThan(
      CACHE_MIN_TOKENS_THRESHOLD,
    );

    const res = analyzePromptPrefixStability({
      systemPrompt: shortPrompt,
    });
    const finding = res.findings.find(
      (f) => f.code === "below_cache_min_tokens",
    );
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe("low");
    expect(res.stabilityScore).toBe(90);
    expect(res.baselineHitRatePct).toBe(0);
    expect(res.projectedHitRatePct).toBe(0);
    expect(res.projectedMonthlySavingsMicroUsd).toBe(0);
  });

  it("computes exact stabilityScore, canonical 5-segment reorder plan, and BigInt monthly savings when multiple anti-patterns co-occur", () => {
    const ragBlock = [
      "## Retrieved Context",
      "- Chunk A: dynamic vector search result with detailed user workspace notes and recent sprint deliverables.",
      "- Chunk B: dynamic episodic memory summary retrieved for the active user session and current repository.",
    ].join("\n");
    const prompt = [
      "## Persona\nYou are an enterprise DevOps assistant.",
      "Current time: 2026-12-27T03:47:52Z\nrequest_id=550e8400-e29b-41d4-a716-446655440000",
      ragBlock,
      buildLongStaticRules(48),
    ].join("\n\n");

    const res = analyzePromptPrefixStability({
      systemPrompt: prompt,
      toolNames: ["zeta_tool", "alpha_tool", "mid_tool"],
      requestIntervalSec: 600,
      monthlyRequests: 20_000,
      pricing: {
        pricingSource: "model_price_table",
        model: "anthropic/claude-sonnet-4",
        inputMicroUsdPer1k: 3_000n,
        cacheReadMicroUsdPer1k: 300n,
      },
    });

    const codes = res.findings.map((f) => f.code);
    expect(codes).toEqual([
      "volatile_timestamp_in_prefix",
      "volatile_id_in_prefix",
      "unsorted_or_unstable_tools",
      "dynamic_rag_before_static_rules",
      "ttl_gap_exceeded",
    ]);
    // 100 - (26 + 22 + 16 + 20 + 14) = 2
    expect(res.stabilityScore).toBe(2);
    expect(res.grade).toBe("poor");

    // Exact canonical segment order
    expect(res.reorderedPrefixPlan.segments.map((s) => s.kind)).toEqual([
      "static_persona",
      "sorted_tools",
      "policy_rules",
      "dynamic_memory_rag",
      "volatile_runtime_tail",
    ]);

    expect(res.projectedHitRatePct).toBeGreaterThan(res.baselineHitRatePct);
    expect(res.projectedHitRateLiftPct).toBeGreaterThan(50);

    // Cross-check exact BigInt savings formula
    const liftBps = BigInt(Math.round(res.projectedHitRateLiftPct * 100));
    const expectedMicroUsd = Number(
      (20_000n *
        BigInt(res.reorderedPrefixPlan.cacheablePrefixTokens) *
        liftBps *
        2_700n) /
        10_000_000n,
    );
    expect(res.projectedMonthlySavingsMicroUsd).toBe(expectedMicroUsd);
    expect(res.projectedMonthlySavingsUsd).toBeCloseTo(
      expectedMicroUsd / 1_000_000,
      6,
    );
  });

  it("scrubs secrets via sanitizeSecrets before echoing any snippet, preview, or outline", () => {
    const fakeOpenAiKey = "sk-proj-TestSecretKey1234567890abcdef";
    const fakeJwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SuperSecretSig987654321";
    const fakeDsn = "postgres://admin:UltraSecretPass99@db.internal:5432/acf";
    const fakeApiKeyAssign = "api_key=my_top_secret_token_value_12345";

    const prompt = [
      `## Persona\nCurrent time: 2026-12-27T03:47:52Z Bearer ${fakeJwt}`,
      `request_id=550e8400-e29b-41d4-a716-446655440000 ${fakeOpenAiKey} ${fakeApiKeyAssign}`,
      `## Retrieved Context\nConnected via ${fakeDsn} with key ${fakeOpenAiKey} and extra dynamic RAG context exceeding 160 characters for realistic testing of secret redaction inside retrieved blocks.`,
      buildLongStaticRules(45),
    ].join("\n\n");

    const res = analyzePromptPrefixStability({
      systemPrompt: prompt,
      toolNames: ["z_tool", "a_tool"],
    });

    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain(fakeOpenAiKey);
    expect(serialized).not.toContain(fakeJwt);
    expect(serialized).not.toContain("UltraSecretPass99");
    expect(serialized).not.toContain("my_top_secret_token_value_12345");
    expect(serialized).toContain("[REDACTED");
  });

  it("computes exact cacheSavingsMicroUsd and missedSavingsMicroUsd math", () => {
    // 10M input tokens, 2M cached (20% hit rate), input=$3/1M (3000/1k), cacheRead=$0.30/1M (300/1k)
    const lowHit = computeCacheSavingsAndMissedMicroUsd({
      totalInputTokens: 10_000_000,
      cacheReadTokens: 2_000_000,
      inputMicroUsdPer1k: 3_000n,
      cacheReadMicroUsdPer1k: 300n,
      promptCacheSupported: true,
      targetCacheHitRatio: 0.75,
    });
    // Realized: 2M * (3000 - 300) / 1000 = 5_400_000 micro-USD ($5.40)
    expect(lowHit.cacheSavingsMicroUsd).toBe(5_400_000n);
    // Missed: (7.5M - 2M) = 5.5M * 2700 / 1000 = 14_850_000 micro-USD ($14.85)
    expect(lowHit.missedSavingsMicroUsd).toBe(14_850_000n);

    // Already above 75% target (80% hit rate) -> missedSavings = 0
    const highHit = computeCacheSavingsAndMissedMicroUsd({
      totalInputTokens: 10_000_000,
      cacheReadTokens: 8_000_000,
      inputMicroUsdPer1k: 3_000n,
      cacheReadMicroUsdPer1k: 300n,
      promptCacheSupported: true,
      targetCacheHitRatio: 0.75,
    });
    expect(highHit.cacheSavingsMicroUsd).toBe(21_600_000n);
    expect(highHit.missedSavingsMicroUsd).toBe(0n);

    // Clamps cachedTokens > totalInputTokens cleanly
    const overReported = computeCacheSavingsAndMissedMicroUsd({
      totalInputTokens: 1_000_000,
      cacheReadTokens: 5_000_000,
      inputMicroUsdPer1k: 2_000n,
      cacheReadMicroUsdPer1k: 1_000n,
      promptCacheSupported: true,
    });
    expect(overReported.cacheSavingsMicroUsd).toBe(1_000_000n);
    expect(overReported.missedSavingsMicroUsd).toBe(0n);
  });
});

describe("PromptCacheAdvisorService — SQL aggregation, pricing & fail-open", () => {
  it("aggregates ai_usage_ledger by provider & model with exact parameterized SQL and price-book + bundled fallback", async () => {
    const nowMs = Date.parse("2026-12-27T04:00:00.000Z");
    const { dataSource, queryMock } = makeMockDataSource(async (sql) => {
      if (sql.includes('FROM "ai_usage_ledger"')) {
        return [
          {
            providerId: "anthropic",
            model: "claude-sonnet-4",
            totalCalls: "120",
            totalInputTokens: "10000000",
            totalOutputTokens: "500000",
            cacheReadTokens: "2000000",
          },
          {
            providerId: "openai",
            model: "gpt-4o",
            totalCalls: "80",
            totalInputTokens: "4000000",
            totalOutputTokens: "300000",
            cacheReadTokens: "3200000",
          },
          {
            providerId: "local-vllm",
            model: "custom-internal-7b",
            totalCalls: "10",
            totalInputTokens: "200000",
            totalOutputTokens: "50000",
            cacheReadTokens: "0",
          },
        ];
      }
      if (sql.includes('FROM "model_prices"')) {
        return [
          {
            provider: "anthropic",
            model: "claude-sonnet-4",
            inputMicroUsdPer1k: "3000",
            outputMicroUsdPer1k: "15000",
            cacheReadMicroUsdPer1k: "300",
            cacheWriteMicroUsdPer1k: "3750",
            tieredPricing: null,
            effectiveFrom: "2026-01-01T00:00:00.000Z",
          },
        ];
      }
      if (sql.includes('FROM "system_configs"')) {
        return [];
      }
      return [];
    });

    const service = new PromptCacheAdvisorService(dataSource);
    const report = await service.getReport(14, { nowMs });

    // Verify parameterized SQL query on exact ai_usage_ledger columns
    const ledgerCall = queryMock.mock.calls.find(
      ([sql]) => typeof sql === "string" && sql.includes('"ai_usage_ledger"'),
    );
    expect(ledgerCall).toBeDefined();
    expect(ledgerCall![0]).toContain('"cachedTokens"');
    expect(ledgerCall![0]).toContain('"tokensIn"');
    expect(ledgerCall![0]).toContain('"providerId"');
    expect(ledgerCall![1]).toEqual([
      "2026-12-13T04:00:00.000Z",
      "2026-12-27T04:00:00.000Z",
    ]);

    expect(report.degraded).toBe(false);
    expect(report.degradedReason).toBeNull();
    expect(report.windowDays).toBe(14);

    // Total calls = 120 + 80 + 10 = 210
    // Total input = 14_200_000, cached = 5_200_000
    expect(report.summary.totalCalls).toBe(210);
    expect(report.summary.totalInputTokens).toBe(14_200_000);
    expect(report.summary.cacheReadTokens).toBe(5_200_000);
    expect(report.summary.uncachedInputTokens).toBe(9_000_000);
    expect(report.summary.cacheHitRatio).toBeCloseTo(5_200_000 / 14_200_000, 5);
    expect(report.summary.unpricedModelCount).toBe(1);

    // Anthropic: model_price_table -> realized $5.40 (5_400_000), missed $14.85 (14_850_000)
    // OpenAI gpt-4o: bundled_catalog ($2.50/1M in, $1.25/1M cached -> $1.25/1M discount),
    //   80% hit rate (3.2M / 4M) -> realized 3.2M * 1250 / 1000 = 4_000_000, missed = 0
    // Local custom-internal-7b: unpriced -> 0 realized, 0 missed
    expect(report.summary.cacheSavingsMicroUsd).toBe(9_400_000);
    expect(report.summary.cacheSavingsUsd).toBe(9.4);
    expect(report.summary.missedSavingsMicroUsd).toBe(14_850_000);
    expect(report.summary.missedSavingsUsd).toBe(14.85);
    expect(report.summary.estimatedMonthlyMissedSavingsMicroUsd).toBe(
      Math.floor((14_850_000 * 30) / 14),
    );

    expect(report.byProvider).toHaveLength(3);
    expect(report.byProvider[0].providerId).toBe("anthropic");
    expect(report.byModel).toHaveLength(3);

    const claudeRow = report.byModel.find((m) => m.model === "claude-sonnet-4");
    expect(claudeRow).toMatchObject({
      providerId: "anthropic",
      pricingSource: "model_price_table",
      cacheHitRatePct: 20,
      cacheSavingsMicroUsd: 5_400_000,
      missedSavingsMicroUsd: 14_850_000,
      healthGrade: "low",
    });

    const gptRow = report.byModel.find((m) => m.model === "gpt-4o");
    expect(gptRow).toMatchObject({
      providerId: "openai",
      pricingSource: "bundled_catalog",
      cacheHitRatePct: 80,
      cacheSavingsMicroUsd: 4_000_000,
      missedSavingsMicroUsd: 0,
      healthGrade: "optimal",
    });

    const localRow = report.byModel.find(
      (m) => m.model === "custom-internal-7b",
    );
    expect(localRow).toMatchObject({
      pricingSource: "unpriced",
      cacheSavingsMicroUsd: 0,
      missedSavingsMicroUsd: 0,
    });

    expect(report.recommendations.length).toBeGreaterThanOrEqual(2);
  });

  it("fails open to clean empty summary when ai_usage_ledger is empty", async () => {
    const { dataSource } = makeMockDataSource(async () => []);
    const service = new PromptCacheAdvisorService(dataSource);

    const report = await service.getReport(undefined);
    expect(report.degraded).toBe(false);
    expect(report.windowDays).toBe(14);
    expect(report.summary.totalCalls).toBe(0);
    expect(report.summary.cacheHitRatio).toBe(0);
    expect(report.summary.cacheSavingsMicroUsd).toBe(0);
    expect(report.byProvider).toEqual([]);
    expect(report.byModel).toEqual([]);
  });

  it("fails open with scrubbed degradedReason when DB query throws or DataSource is absent", async () => {
    const { dataSource } = makeMockDataSource(async (sql) => {
      if (sql.includes('"ai_usage_ledger"')) {
        throw new Error(
          "connection refused to postgres://app:SuperSecretDbPass@10.0.0.5:5432/acf",
        );
      }
      return [];
    });
    const service = new PromptCacheAdvisorService(dataSource);
    const report = await service.getReport(7);

    expect(report.degraded).toBe(true);
    expect(report.degradedReason).toBeTruthy();
    expect(report.degradedReason).not.toContain("SuperSecretDbPass");
    expect(report.degradedReason).toContain("[REDACTED]");
    expect(report.summary.totalCalls).toBe(0);
    expect(report.byProvider).toEqual([]);
    expect(report.byModel).toEqual([]);

    // No DataSource injected at all
    const offlineService = new PromptCacheAdvisorService(undefined);
    const offlineReport = await offlineService.getReport(30);
    expect(offlineReport.degraded).toBe(true);
    expect(offlineReport.windowDays).toBe(30);
    expect(offlineReport.summary.totalInputTokens).toBe(0);
  });

  it("falls back to legacy SQL when PG reports 42703 undefined column", async () => {
    let ledgerAttempts = 0;
    const { dataSource } = makeMockDataSource(async (sql) => {
      if (sql.includes('"ai_usage_ledger"')) {
        ledgerAttempts += 1;
        if (ledgerAttempts === 1) {
          const err = new Error('column "cachedTokens" does not exist');
          (err as { code?: string }).code = "42703";
          throw err;
        }
        return [
          {
            providerId: "openai",
            model: "gpt-4o",
            totalCalls: "5",
            totalInputTokens: "100000",
            totalOutputTokens: "10000",
            cacheReadTokens: "0",
          },
        ];
      }
      return [];
    });

    const service = new PromptCacheAdvisorService(dataSource);
    const report = await service.getReport(14);

    expect(ledgerAttempts).toBe(2);
    expect(report.degraded).toBe(false);
    expect(report.summary.totalCalls).toBe(5);
    expect(report.summary.cacheReadTokens).toBe(0);
  });

  it("resolves model pricing from bundled catalog in analyzePrefix even without DB", async () => {
    const service = new PromptCacheAdvisorService(undefined);
    const res = await service.analyzePrefix({
      systemPrompt: `Current time: 2026-12-27T03:47:52Z\n\n${buildLongStaticRules(50)}`,
      model: "gpt-4o",
      monthlyRequests: 5_000,
    });

    expect(res.savingsAssumptions.pricingSource).toBe("bundled_catalog");
    expect(res.savingsAssumptions.inputMicroUsdPer1k).toBe(2_500);
    expect(res.savingsAssumptions.cacheReadMicroUsdPer1k).toBe(1_250);
    expect(res.projectedMonthlySavingsMicroUsd).toBeGreaterThan(0);
  });

  it("clamps out-of-range windowDays safely", () => {
    expect(clampWindowDays(undefined)).toBe(14);
    expect(clampWindowDays(0)).toBe(1);
    expect(clampWindowDays(-5)).toBe(1);
    expect(clampWindowDays(365)).toBe(90);
    expect(clampWindowDays(30.9)).toBe(30);
  });
});

describe("PromptCacheAdvisorController — AuthZ metadata, HTTP codes & DTO validation", () => {
  const ADMIN_USER: AuthUser = {
    id: 1,
    username: "admin",
    email: "admin@example.com",
    role: UserRole.ADMIN,
    isActive: true,
  };
  const REGULAR_USER: AuthUser = {
    id: 42,
    username: "alice",
    email: "alice@example.com",
    role: UserRole.USER,
    isActive: true,
  };

  function makeRoleContext(
    handler: (...args: never[]) => unknown,
    role: UserRole,
  ): ExecutionContext {
    return {
      getHandler: () => handler,
      getClass: () => PromptCacheAdvisorController,
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 1, role } }),
      }),
    } as unknown as ExecutionContext;
  }

  it("enforces JwtAuthGuard, ADMIN-only GET /report (403 for USER), ADMIN+USER on POST /analyze-prefix, HTTP 200 on POST, and zero @WriteGuard decorators", () => {
    const proto = PromptCacheAdvisorController.prototype;

    expect(
      Reflect.getMetadata(PATH_METADATA, PromptCacheAdvisorController),
    ).toBe("admin/llm-gateway/prompt-cache-advisor");

    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      PromptCacheAdvisorController,
    );
    expect(guards).toContain(JwtAuthGuard);

    expect(
      Reflect.getMetadata(ROLES_KEY, PromptCacheAdvisorController),
    ).toEqual([UserRole.ADMIN]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.getReport)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.analyzePrefix)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);

    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.analyzePrefix)).toBe(
      HttpStatus.OK,
    );

    // Strictly zero @WriteGuard anywhere on controller or handlers
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, PromptCacheAdvisorController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, proto.getReport),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, proto.analyzePrefix),
    ).toBeUndefined();

    // RolesGuard denies USER (HTTP 403) on GET /report, allows ADMIN on GET /report,
    // and allows both ADMIN and USER on POST /analyze-prefix
    const rolesGuard = new RolesGuard(new Reflector());
    expect(
      rolesGuard.canActivate(makeRoleContext(proto.getReport, UserRole.USER)),
    ).toBe(false);
    expect(
      rolesGuard.canActivate(makeRoleContext(proto.getReport, UserRole.ADMIN)),
    ).toBe(true);
    expect(
      rolesGuard.canActivate(
        makeRoleContext(proto.analyzePrefix, UserRole.USER),
      ),
    ).toBe(true);
    expect(
      rolesGuard.canActivate(
        makeRoleContext(proto.analyzePrefix, UserRole.ADMIN),
      ),
    ).toBe(true);
  });

  it("skips org custom model_prices/system_configs lookups for non-ADMIN on analyzePrefix while allowing ADMIN to use org price overrides", async () => {
    const { dataSource, queryMock } = makeMockDataSource(async (sql) => {
      if (sql.includes('FROM "model_prices"')) {
        return [
          {
            provider: "anthropic",
            model: "claude-sonnet-4",
            inputMicroUsdPer1k: "9999",
            outputMicroUsdPer1k: "19999",
            cacheReadMicroUsdPer1k: "111",
            cacheWriteMicroUsdPer1k: null,
            tieredPricing: null,
            effectiveFrom: "2026-01-01T00:00:00.000Z",
          },
          {
            provider: "private-cluster",
            model: "org-secret-model-v9",
            inputMicroUsdPer1k: "7777",
            outputMicroUsdPer1k: "15555",
            cacheReadMicroUsdPer1k: "777",
            cacheWriteMicroUsdPer1k: null,
            tieredPricing: null,
            effectiveFrom: "2026-01-01T00:00:00.000Z",
          },
        ];
      }
      if (sql.includes('FROM "system_configs"')) {
        return [];
      }
      return [];
    });

    const service = new PromptCacheAdvisorService(dataSource);
    const controller = new PromptCacheAdvisorController(service);

    // Non-ADMIN calling analyzePrefix for a custom org model -> ZERO DB queries, falls back to default_benchmark
    const userCustomRes = await controller.analyzePrefix(
      {
        systemPrompt: `Current time: 2026-12-27T03:47:52Z\n\n${buildLongStaticRules(50)}`,
        providerId: "private-cluster",
        model: "org-secret-model-v9",
      },
      REGULAR_USER,
    );
    expect(queryMock).not.toHaveBeenCalled();
    expect(userCustomRes.savingsAssumptions.pricingSource).toBe(
      "default_benchmark",
    );
    expect(userCustomRes.savingsAssumptions.inputMicroUsdPer1k).not.toBe(7777);

    // Non-ADMIN calling analyzePrefix for a bundled model -> ZERO DB queries, uses bundled_catalog instead of custom org rate 9999
    const userBundledRes = await controller.analyzePrefix(
      {
        systemPrompt: `Current time: 2026-12-27T03:47:52Z\n\n${buildLongStaticRules(50)}`,
        providerId: "anthropic",
        model: "claude-sonnet-4",
      },
      REGULAR_USER,
    );
    expect(queryMock).not.toHaveBeenCalled();
    expect(userBundledRes.savingsAssumptions.pricingSource).toBe(
      "bundled_catalog",
    );
    expect(userBundledRes.savingsAssumptions.inputMicroUsdPer1k).not.toBe(9999);

    // ADMIN calling analyzePrefix DOES read org model_prices override
    const adminRes = await controller.analyzePrefix(
      {
        systemPrompt: `Current time: 2026-12-27T03:47:52Z\n\n${buildLongStaticRules(50)}`,
        providerId: "anthropic",
        model: "claude-sonnet-4",
      },
      ADMIN_USER,
    );
    expect(queryMock).toHaveBeenCalled();
    expect(adminRes.savingsAssumptions.pricingSource).toBe("model_price_table");
    expect(adminRes.savingsAssumptions.inputMicroUsdPer1k).toBe(9999);
    expect(adminRes.savingsAssumptions.cacheReadMicroUsdPer1k).toBe(111);
  });

  it("delegates controller endpoints cleanly to PromptCacheAdvisorService", async () => {
    const service = new PromptCacheAdvisorService(undefined);
    const controller = new PromptCacheAdvisorController(service);

    const report = await controller.getReport({ windowDays: 14 });
    expect(report.windowDays).toBe(14);
    expect(report.degraded).toBe(true);

    const analysis = await controller.analyzePrefix(
      {
        systemPrompt: "Short prompt",
        toolNames: ["b_tool", "a_tool"],
      },
      REGULAR_USER,
    );
    expect(analysis.findings.map((f) => f.code)).toEqual([
      "unsorted_or_unstable_tools",
      "below_cache_min_tokens",
    ]);
  });

  it("validates query and request DTOs via class-validator", async () => {
    const okQuery = plainToInstance(PromptCacheReportQueryDto, {
      windowDays: "14",
    });
    expect(await validate(okQuery)).toHaveLength(0);
    expect(okQuery.windowDays).toBe(14);

    const badQuery = plainToInstance(PromptCacheReportQueryDto, {
      windowDays: "180",
    });
    expect((await validate(badQuery)).length).toBeGreaterThan(0);

    const okBody = plainToInstance(AnalyzePromptPrefixRequestDto, {
      systemPrompt: "You are a helpful assistant.",
      toolNames: ["read_file"],
      messages: [{ role: "user", content: "Hello" }],
      requestIntervalSec: 120,
      monthlyRequests: 5_000,
    });
    expect(await validate(okBody)).toHaveLength(0);

    const badBody = plainToInstance(AnalyzePromptPrefixRequestDto, {
      systemPrompt: "You are a helpful assistant.",
      requestIntervalSec: -10,
      monthlyRequests: 0,
    });
    expect((await validate(badBody)).length).toBeGreaterThan(0);
  });
});
