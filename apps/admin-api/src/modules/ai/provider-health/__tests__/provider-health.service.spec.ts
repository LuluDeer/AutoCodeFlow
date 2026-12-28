// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1055 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";
import {
  BadRequestException,
  NotFoundException,
  RequestMethod,
  ValidationPipe,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { ConfigService } from "@nestjs/config";
import type { Repository } from "typeorm";
import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import type { SystemConfigService } from "../../../config/config.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { AiKeyPoolService, AiKeyView } from "../../ai-key-pool.service";
import type {
  AiProviderBudgetService,
  ProviderBudgetStatus,
} from "../../ai-provider-budget.service";
import {
  AiProviderHealthService,
  type ProviderHealthView,
} from "../../ai-provider-health";
import type { AiProviderEntry } from "../../ai-providers";
import type { AiService } from "../../ai.service";
import type { AiUsageLedger } from "../../entities/ai-usage-ledger.entity";
import {
  QuotaBurnQueryDto,
  UpdateProviderCircuitDto,
} from "../dto/provider-health.dto";
import { ProviderHealthController } from "../provider-health.controller";
import { ProviderHealthBoardService } from "../provider-health.service";
import {
  AUDIT_ACTION_CIRCUIT,
  computeBurnMultiplier,
  computePercentile,
  computeProjectedExhaustionHours,
  deriveStatusLevel,
  sanitizeBaseUrlHost,
} from "../provider-health.types";

function makeProvider(
  overrides: Partial<AiProviderEntry> & { id: string },
): AiProviderEntry & {
  hasApiKey: boolean;
  legacy: boolean;
  deniedForUse: boolean;
} {
  return {
    id: overrides.id,
    label: overrides.label ?? overrides.id.toUpperCase(),
    transport: overrides.transport ?? "openai",
    baseUrl: overrides.baseUrl ?? `https://api.${overrides.id}.example/v1`,
    model: overrides.model ?? "gpt-4o-mini",
    maxTokens: overrides.maxTokens ?? 4096,
    timeoutMs: overrides.timeoutMs ?? 60_000,
    supportsVideo: overrides.supportsVideo ?? false,
    enabled: overrides.enabled ?? true,
    hasApiKey: true,
    legacy: false,
    deniedForUse: false,
  };
}

function makeKey(
  overrides: Partial<AiKeyView> & { fingerprint: string },
): AiKeyView {
  return {
    fingerprint: overrides.fingerprint,
    maskedPreview: overrides.maskedPreview ?? "sk-•••99",
    inPool: overrides.inPool ?? true,
    inCooldown:
      overrides.inCooldown ??
      (overrides.status === "cooldown" || overrides.status === "exhausted"),
    cooldownUntil: overrides.cooldownUntil ?? null,
    consecutiveFailures: overrides.consecutiveFailures ?? 0,
    totalCalls: overrides.totalCalls ?? 10,
    totalFailures: overrides.totalFailures ?? 0,
    lastSuccessAt: overrides.lastSuccessAt ?? null,
    lastFailureAt: overrides.lastFailureAt ?? null,
    status: overrides.status ?? "ok",
    weight: overrides.weight ?? 1,
    label: overrides.label ?? null,
    lastErrorKind: overrides.lastErrorKind ?? null,
    cooldownReason: overrides.cooldownReason ?? null,
  };
}

function makeBudgetStatus(
  overrides: Partial<ProviderBudgetStatus> & { providerId: string },
): ProviderBudgetStatus {
  return {
    providerId: overrides.providerId,
    enabled: overrides.enabled ?? true,
    dailyBudgetUsd: overrides.dailyBudgetUsd ?? null,
    monthlyBudgetUsd: overrides.monthlyBudgetUsd ?? null,
    warnThresholdPercent: overrides.warnThresholdPercent ?? 80,
    note: overrides.note ?? null,
    dailySpendUsd: overrides.dailySpendUsd ?? 0,
    monthlySpendUsd: overrides.monthlySpendUsd ?? 0,
    dailySpendMicroUsd: overrides.dailySpendMicroUsd ?? "0",
    monthlySpendMicroUsd: overrides.monthlySpendMicroUsd ?? "0",
    dailyTokens: overrides.dailyTokens ?? 0,
    monthlyTokens: overrides.monthlyTokens ?? 0,
    dailyCalls: overrides.dailyCalls ?? 0,
    monthlyCalls: overrides.monthlyCalls ?? 0,
    unpricedMonthlyCalls: overrides.unpricedMonthlyCalls ?? 0,
    dailyUtilizationPercent: overrides.dailyUtilizationPercent ?? null,
    monthlyUtilizationPercent: overrides.monthlyUtilizationPercent ?? null,
    overDailyBudget: overrides.overDailyBudget ?? false,
    overMonthlyBudget: overrides.overMonthlyBudget ?? false,
    overBudget: overrides.overBudget ?? false,
    status: overrides.status ?? "unlimited",
    dayWindowStart: overrides.dayWindowStart ?? "2026-12-25T16:00:00.000Z",
    monthWindowStart: overrides.monthWindowStart ?? "2026-11-30T16:00:00.000Z",
    evaluatedAt: overrides.evaluatedAt ?? "2026-12-26T04:00:00.000Z",
  };
}

function createHarness(opts?: {
  providers?: ReturnType<typeof makeProvider>[];
  keysByProvider?: Record<string, AiKeyView[]>;
  healthSnapshots?: ProviderHealthView[];
  cooledProviders?: Set<string>;
  budgetStatuses?: ProviderBudgetStatus[];
  responsivenessByKey?: Record<
    string,
    { ewmaTtftMs: number | null; ewmaTps: number | null }
  >;
  ledgerQueryImpl?: (sql: string, params?: unknown[]) => Promise<unknown[]>;
  configStore?: Record<string, string>;
  auditThrows?: boolean;
}) {
  const providers = opts?.providers ?? [
    makeProvider({
      id: "openai",
      label: "OpenAI Primary",
      baseUrl: "https://api.openai.com/v1",
    }),
    makeProvider({
      id: "qwen",
      label: "Qwen DashScope",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    }),
  ];

  const keysMap = new Map<string, AiKeyView[]>(
    Object.entries(opts?.keysByProvider ?? {}).map(([k, v]) => [
      k,
      v.map((item) => ({ ...item })),
    ]),
  );
  const cooledProviders = new Set<string>(opts?.cooledProviders ?? []);
  const healthSnapshots = [...(opts?.healthSnapshots ?? [])];
  const auditLogs: AuditLogPayload[] = [];
  const configStore = { ...(opts?.configStore ?? {}) };

  const aiService = {
    listProviderViews: jest.fn(async () => ({
      providers,
      errors: [],
    })),
  };

  const keyPool = {
    listKeyViews: jest.fn(async (providerId: string) =>
      (keysMap.get(providerId) ?? []).map((k) => ({ ...k })),
    ),
    reportFailure: jest.fn(
      async (
        providerId: string,
        fingerprint: string,
        errorKind: string,
        failOpts?: { reason?: string; retryAfterMs?: number | null },
      ) => {
        const list = keysMap.get(providerId) ?? [];
        const target = list.find((k) => k.fingerprint === fingerprint);
        if (target) {
          target.status = "cooldown";
          target.inCooldown = true;
          target.lastErrorKind = errorKind;
          target.cooldownReason = failOpts?.reason ?? errorKind;
          target.consecutiveFailures += 1;
          target.cooldownUntil = new Date(
            Date.now() + (failOpts?.retryAfterMs ?? 60_000),
          ).toISOString();
        }
      },
    ),
    resetCooldown: jest.fn(async (providerId: string, fingerprint?: string) => {
      const list = keysMap.get(providerId) ?? [];
      for (const k of list) {
        if (fingerprint && k.fingerprint !== fingerprint) continue;
        if (k.status !== "disabled") {
          k.status = "ok";
          k.inCooldown = false;
          k.cooldownUntil = null;
          k.consecutiveFailures = 0;
          k.cooldownReason = null;
          k.lastErrorKind = null;
        }
      }
    }),
    clearAffinity: jest.fn(),
    getKeyResponsiveness: jest.fn((providerId: string, fingerprint: string) => {
      const hit = opts?.responsivenessByKey?.[`${providerId}:${fingerprint}`];
      if (!hit) return null;
      return {
        providerId,
        fingerprint,
        ewmaTtftMs: hit.ewmaTtftMs,
        ewmaTps: hit.ewmaTps,
        sampleCount: 3,
        updatedAt: Date.now(),
      };
    }),
  };

  const providerHealth = {
    snapshot: jest.fn(async () => healthSnapshots),
    isInCooldown: jest.fn(async (providerId: string) =>
      cooledProviders.has(providerId),
    ),
    recordFailure: jest.fn(async (providerId: string) => {
      cooledProviders.add(providerId);
    }),
    recordSuccess: jest.fn(async (providerId: string) => {
      cooledProviders.delete(providerId);
    }),
  };

  const ledgerRepo = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (opts?.ledgerQueryImpl) {
        return opts.ledgerQueryImpl(sql, params);
      }
      return [];
    }),
  };

  const systemConfig = {
    findOne: jest.fn(async (key: string) => {
      if (!(key in configStore)) return null;
      return { key, value: configStore[key] };
    }),
  };

  const budgetService = {
    getProviderBudgetStatuses: jest.fn(async () => opts?.budgetStatuses ?? []),
  };

  const auditService = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (opts?.auditThrows) {
        throw new Error("audit store unavailable");
      }
      auditLogs.push(payload);
    }),
  };

  const service = new ProviderHealthBoardService(
    aiService as unknown as AiService,
    keyPool as unknown as AiKeyPoolService,
    providerHealth as unknown as AiProviderHealthService,
    ledgerRepo as unknown as Repository<AiUsageLedger>,
    systemConfig as unknown as SystemConfigService,
    budgetService as unknown as AiProviderBudgetService,
    auditService as unknown as AuditService,
  );

  return {
    service,
    aiService,
    keyPool,
    providerHealth,
    ledgerRepo,
    systemConfig,
    budgetService,
    auditService,
    auditLogs,
    keysMap,
    cooledProviders,
  };
}

describe("ProviderHealthBoardService & ProviderHealthController", () => {
  describe("pure helpers & secret stripping", () => {
    it("strips userinfo, query params, fragments, paths, and rejects bare secret tokens", () => {
      expect(
        sanitizeBaseUrlHost(
          "https://user:s3cr3t-pass@api.openai.com:443/v1/chat?api_key=sk-live-secret#frag",
        ),
      ).toBe("api.openai.com");
      expect(
        sanitizeBaseUrlHost(
          "http://admin:topsecret@10.0.0.5:11434/api/generate?token=xyz999",
        ),
      ).toBe("10.0.0.5:11434");
      expect(sanitizeBaseUrlHost("https://[::1]:8443/v1?key=secret-key")).toBe(
        "[::1]:8443",
      );
      expect(
        sanitizeBaseUrlHost("user:pw@proxy.internal:8080/v1?api_key=abc"),
      ).toBe("proxy.internal:8080");
      expect(sanitizeBaseUrlHost("sk-proj-rawSecretApiKeyValue12345")).toBe("");
      expect(sanitizeBaseUrlHost("   ")).toBe("");
      expect(sanitizeBaseUrlHost(null)).toBe("");
      expect(sanitizeBaseUrlHost(undefined)).toBe("");
    });

    it("computes percentiles, exhaustion ETA, burn multiplier, and status level accurately", () => {
      expect(computePercentile([], 0.5)).toBeNull();
      expect(computePercentile([100, 200, 300, 400, 500], 0.5)).toBe(300);
      expect(computePercentile([100, 200, 300, 400, 500], 0.95)).toBe(480);

      // Unlimited / zero budget -> null
      expect(
        computeProjectedExhaustionHours(null, 500_000, 100_000),
      ).toBeNull();
      expect(computeProjectedExhaustionHours(0, 500_000, 100_000)).toBeNull();
      // Already exhausted -> 0
      expect(computeProjectedExhaustionHours(1_000_000, 1_000_000, 0)).toBe(0);
      expect(
        computeProjectedExhaustionHours(1_000_000, 1_500_000, 50_000),
      ).toBe(0);
      // Zero burn -> null
      expect(computeProjectedExhaustionHours(1_000_000, 200_000, 0)).toBeNull();
      // Normal projection: remaining 800k / 200k/hr = 4h
      expect(computeProjectedExhaustionHours(1_000_000, 200_000, 200_000)).toBe(
        4,
      );

      expect(
        computeBurnMultiplier({
          recentHourlyBurnMicroUsd: 400_000,
          baselineHourlyBurnMicroUsd: 200_000,
          windowSpendMicroUsd: 5_000_000,
          recentHourlyTokens: 10_000,
          baselineHourlyTokens: 5_000,
        }),
      ).toBe(2);

      // Unpriced fallback to token burn ratio
      expect(
        computeBurnMultiplier({
          recentHourlyBurnMicroUsd: 0,
          baselineHourlyBurnMicroUsd: 0,
          windowSpendMicroUsd: 0,
          recentHourlyTokens: 30_000,
          baselineHourlyTokens: 10_000,
        }),
      ).toBe(3);

      // Zero baseline -> 0 (no false spike)
      expect(
        computeBurnMultiplier({
          recentHourlyBurnMicroUsd: 100_000,
          baselineHourlyBurnMicroUsd: 0,
          windowSpendMicroUsd: 100_000,
          recentHourlyTokens: 5_000,
          baselineHourlyTokens: 0,
        }),
      ).toBe(0);

      expect(
        deriveStatusLevel({
          circuitState: "open",
          activeKeys: 2,
          cooledDownKeys: 0,
          disabledKeys: 0,
          errorRate5m: 0,
          errorRate1h: 0,
          spendTodayMicroUsd: 0,
          dailyBudgetMicroUsd: null,
          projectedExhaustionHours: null,
        }),
      ).toBe("critical");

      expect(
        deriveStatusLevel({
          circuitState: "half_open",
          activeKeys: 1,
          cooledDownKeys: 0,
          disabledKeys: 0,
          errorRate5m: 0,
          errorRate1h: 0,
          spendTodayMicroUsd: 0,
          dailyBudgetMicroUsd: null,
          projectedExhaustionHours: null,
        }),
      ).toBe("degraded");

      expect(
        deriveStatusLevel({
          circuitState: "closed",
          activeKeys: 0,
          cooledDownKeys: 0,
          disabledKeys: 0,
          errorRate5m: 0,
          errorRate1h: 0,
          spendTodayMicroUsd: 0,
          dailyBudgetMicroUsd: null,
          projectedExhaustionHours: null,
        }),
      ).toBe("healthy");
    });
  });

  describe("circuit breaker state transitions & TTL auto-recovery", () => {
    it("transitions closed -> open -> half_open -> closed via bounded TTL auto-recovery", async () => {
      const t0 = Date.parse("2026-12-26T04:00:00.000Z");
      const h = createHarness({
        keysByProvider: {
          openai: [
            makeKey({ fingerprint: "aaaa1111bbbb2222", status: "ok" }),
            makeKey({ fingerprint: "cccc3333dddd4444", status: "ok" }),
            makeKey({ fingerprint: "eeee5555ffff6666", status: "disabled" }),
          ],
        },
      });

      // 1. Trip circuit with 60s TTL
      const tripped = await h.service.updateCircuit(
        "openai",
        {
          action: "trip",
          reason: "Upstream 503 outage\nconfirmed",
          ttlSeconds: 60,
        },
        { userId: 1, username: "ops-admin", ip: "10.1.2.3" },
        { nowMs: t0 },
      );

      expect(tripped).toMatchObject({
        providerId: "openai",
        action: "trip",
        previousState: "closed",
        circuitState: "open",
        reason: "Upstream 503 outage confirmed",
        ttlSeconds: 60,
        expiresAt: new Date(t0 + 60_000).toISOString(),
        affectedKeys: 2,
        updatedAt: new Date(t0).toISOString(),
      });
      expect(h.providerHealth.recordFailure).toHaveBeenCalledWith(
        "openai",
        "manual_circuit_trip",
        60,
      );
      expect(h.keyPool.reportFailure).toHaveBeenCalledTimes(2);
      expect(h.keyPool.clearAffinity).toHaveBeenCalledWith("openai");
      expect(h.auditLogs).toHaveLength(1);
      expect(h.auditLogs[0]).toMatchObject({
        userId: 1,
        username: "ops-admin",
        action: AUDIT_ACTION_CIRCUIT,
        resourceId: "openai",
        ip: "10.1.2.3",
        result: "success",
      });

      // 2. Halfway through TTL (t0 + 30s) -> still open
      expect(h.service.getCircuitRecord("openai", t0 + 30_000)?.state).toBe(
        "open",
      );

      // 3. TTL expires at t0 + 60s -> auto-transitions open -> half_open
      const autoHalfOpen = h.service.getCircuitRecord("openai", t0 + 60_000);
      expect(autoHalfOpen?.state).toBe("half_open");
      expect(autoHalfOpen?.source).toBe("auto");

      // Simulate provider/key cooldowns also expired by t0 + 120s
      h.cooledProviders.delete("openai");
      await h.keyPool.resetCooldown("openai");

      // 4. Probe window expires at t0 + 120s -> auto-recovers to closed
      expect(h.service.getCircuitRecord("openai", t0 + 120_000)).toBeNull();
      const boardRecovered = await h.service.getHealthBoard({
        nowMs: t0 + 120_000,
      });
      const openaiRow = boardRecovered.providers.find(
        (p) => p.providerId === "openai",
      );
      expect(openaiRow?.circuitState).toBe("closed");
      expect(openaiRow?.statusLevel).toBe("healthy");
    });

    it("supports manual half_open probe (releases single key) and manual reset (recovers keys, keeps disabled)", async () => {
      const t0 = Date.parse("2026-12-26T04:00:00.000Z");
      const h = createHarness({
        keysByProvider: {
          openai: [
            makeKey({
              fingerprint: "k1",
              status: "cooldown",
              consecutiveFailures: 5,
            }),
            makeKey({
              fingerprint: "k2",
              status: "cooldown",
              consecutiveFailures: 1,
            }),
            makeKey({
              fingerprint: "k3",
              status: "disabled",
              consecutiveFailures: 0,
            }),
          ],
        },
        cooledProviders: new Set(["openai"]),
      });

      // Transition open -> half_open with 45s TTL
      const probed = await h.service.updateCircuit(
        "openai",
        { action: "half_open", reason: "Canary probe", ttlSeconds: 45 },
        { userId: 2, username: "sre" },
        { nowMs: t0 },
      );

      expect(probed).toMatchObject({
        providerId: "openai",
        action: "half_open",
        previousState: "open",
        circuitState: "half_open",
        ttlSeconds: 45,
        affectedKeys: 1,
      });
      // Released the single candidate key with lowest consecutiveFailures (k2)
      expect(h.keyPool.resetCooldown).toHaveBeenCalledWith("openai", "k2");
      expect(h.providerHealth.recordSuccess).toHaveBeenCalledWith("openai");

      // Auto-recovers from half_open -> closed after 45s TTL
      expect(h.service.getCircuitRecord("openai", t0 + 44_999)?.state).toBe(
        "half_open",
      );
      expect(h.service.getCircuitRecord("openai", t0 + 45_000)).toBeNull();

      // Re-trip then manually reset
      await h.service.updateCircuit(
        "openai",
        { action: "trip", ttlSeconds: 300 },
        { userId: 2, username: "sre" },
        { nowMs: t0 + 50_000 },
      );
      const reset = await h.service.updateCircuit(
        "openai",
        { action: "reset", reason: "Upstream recovered" },
        { userId: 2, username: "sre" },
        { nowMs: t0 + 60_000 },
      );

      expect(reset).toMatchObject({
        providerId: "openai",
        action: "reset",
        previousState: "open",
        circuitState: "closed",
        ttlSeconds: null,
        expiresAt: null,
        affectedKeys: 2,
      });
      // Disabled key k3 remains disabled
      const remainingDisabled = (h.keysMap.get("openai") ?? []).filter(
        (k) => k.status === "disabled",
      );
      expect(remainingDisabled).toHaveLength(1);
      expect(remainingDisabled[0].fingerprint).toBe("k3");
    });

    it("rejects malformed or unknown providerId and tolerates audit errors", async () => {
      const h = createHarness({ auditThrows: true });

      await expect(
        h.service.updateCircuit("../evil", { action: "trip" }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        h.service.updateCircuit("nonexistent-provider", { action: "trip" }),
      ).rejects.toThrow(NotFoundException);

      // Even if audit store throws, circuit update still succeeds
      const res = await h.service.updateCircuit("openai", {
        action: "trip",
        ttlSeconds: 60,
      });
      expect(res.circuitState).toBe("open");
    });

    it("persists exact operator ttlSeconds (e.g. 1800s) into real AiProviderHealthService so isInCooldown stays true past 60s", async () => {
      const t0 = Date.parse("2026-12-26T04:00:00.000Z");
      const nowSpy = jest.spyOn(Date, "now").mockReturnValue(t0);
      try {
        const redisStore = new Map<string, string>();
        const redisSet = jest.fn(
          async (k: string, v: string, _mode: string, _ttl: number) => {
            redisStore.set(k, v);
            return "OK";
          },
        );
        const redisGet = jest.fn(
          async (k: string) => redisStore.get(k) ?? null,
        );
        const redisDel = jest.fn(async (k: string) =>
          Number(redisStore.delete(k)),
        );
        const realHealth = new AiProviderHealthService(
          new ConfigService({ AI_FALLBACK_COOLDOWN_SECONDS: "60" }),
        );
        // Inject in-memory Redis mock so we verify real Redis EX TTL without opening a TCP socket
        (
          realHealth as unknown as {
            client: {
              get: typeof redisGet;
              set: typeof redisSet;
              del: typeof redisDel;
              quit: jest.Mock;
            };
          }
        ).client = {
          get: redisGet,
          set: redisSet,
          del: redisDel,
          quit: jest.fn(async () => "OK"),
        };

        const h = createHarness({
          keysByProvider: {
            openai: [makeKey({ fingerprint: "k1", status: "ok" })],
          },
        });
        const wiredBoard = new ProviderHealthBoardService(
          h.aiService as unknown as AiService,
          h.keyPool as unknown as AiKeyPoolService,
          realHealth,
          h.ledgerRepo as unknown as Repository<AiUsageLedger>,
          h.systemConfig as unknown as SystemConfigService,
          h.budgetService as unknown as AiProviderBudgetService,
          h.auditService as unknown as AuditService,
        );

        const tripped = await wiredBoard.updateCircuit(
          "openai",
          {
            action: "trip",
            ttlSeconds: 1800,
            reason: "30m upstream maintenance",
          },
          { userId: 1, username: "ops-admin" },
          { nowMs: t0 },
        );
        expect(tripped.ttlSeconds).toBe(1800);
        expect(redisSet).toHaveBeenCalledWith(
          "ai:provider-cooldown:openai",
          expect.any(String),
          "EX",
          1800,
        );

        // 10 minutes (600s) later — far past the default 60s cooldown — provider is STILL in cooldown!
        expect(await realHealth.isInCooldown("openai", t0 + 600_000)).toBe(
          true,
        );
        expect(await realHealth.isInCooldown("openai", t0 + 1_799_999)).toBe(
          true,
        );
        expect(await realHealth.isInCooldown("openai", t0 + 1_800_000)).toBe(
          false,
        );
      } finally {
        nowSpy.mockRestore();
      }
    });
  });

  describe("GET /ai/provider-health/board aggregation & zero-leak", () => {
    it("aggregates telemetry, key pool counts, budget ETA, rollups, and strips URL secrets", async () => {
      // 12 hours into UTC+8 day (day start = 2026-12-25T16:00:00Z, now = 2026-12-26T04:00:00Z)
      const nowMs = Date.parse("2026-12-26T04:00:00.000Z");
      const h = createHarness({
        providers: [
          makeProvider({
            id: "openai",
            label: "OpenAI Prod",
            baseUrl:
              "https://svc:super-secret-pw@api.openai.com/v1?api_key=sk-live-secret123",
          }),
          makeProvider({
            id: "qwen",
            label: "Qwen Pool",
            baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          }),
          makeProvider({
            id: "ollama",
            label: "Local Ollama",
            transport: "ollama",
            baseUrl: "http://127.0.0.1:11434/api?token=local-secret",
          }),
        ],
        keysByProvider: {
          openai: [
            makeKey({
              fingerprint: "fp1",
              status: "ok",
              maskedPreview: "sk-•••11",
            }),
            makeKey({
              fingerprint: "fp2",
              status: "cooldown",
              maskedPreview: "sk-•••22",
            }),
            makeKey({
              fingerprint: "fp3",
              status: "disabled",
              maskedPreview: "sk-•••33",
            }),
          ],
          qwen: [makeKey({ fingerprint: "qf1", status: "exhausted" })],
          ollama: [],
        },
        responsivenessByKey: {
          "openai:fp1": { ewmaTtftMs: 420, ewmaTps: 65.5 },
        },
        budgetStatuses: [
          makeBudgetStatus({
            providerId: "openai",
            enabled: true,
            dailyBudgetUsd: 10,
            dailySpendMicroUsd: "6000000", // $6 spent in 12h => $0.50/hr => $4 left => 8h ETA
            dayWindowStart: "2026-12-25T16:00:00.000Z",
          }),
          makeBudgetStatus({
            providerId: "ollama",
            enabled: false,
            dailyBudgetUsd: null,
            dailySpendMicroUsd: "0",
          }),
        ],
        ledgerQueryImpl: async (sql: string) => {
          if (sql.includes("PERCENTILE_CONT")) {
            return [
              {
                providerId: "openai",
                calls5m: "20",
                failed5m: "3",
                calls1h: "100",
                failed1h: "5",
                p50TtftMs: "350.4",
                p95TtftMs: "910.6",
                genTokensOut: "50000",
                genDurationMs: "1000000", // 50 TPS
              },
              {
                providerId: "qwen",
                calls5m: "10",
                failed5m: "8",
                calls1h: "40",
                failed1h: "20",
                p50TtftMs: null,
                p95TtftMs: null,
                genTokensOut: "0",
                genDurationMs: "0",
              },
            ];
          }
          return [];
        },
      });

      const board = await h.service.getHealthBoard({ nowMs });

      expect(board.totalProviders).toBe(3);
      expect(board.healthyCount).toBe(1); // ollama (zero traffic, no keys required)
      expect(board.degradedCount).toBe(1); // openai (1 cooled key + 15% 5m error rate)
      expect(board.criticalCount).toBe(1); // qwen (all keys exhausted => open circuit)
      expect(board.openCircuitCount).toBe(1);
      expect(board.generatedAt).toBe("2026-12-26T04:00:00.000Z");

      const openai = board.providers.find((p) => p.providerId === "openai")!;
      expect(openai).toEqual({
        providerId: "openai",
        providerName: "OpenAI Prod",
        baseUrlHost: "api.openai.com",
        circuitState: "closed",
        activeKeys: 1,
        cooledDownKeys: 1,
        disabledKeys: 1,
        errorRate5m: 0.15,
        errorRate1h: 0.05,
        p50TtftMs: 350,
        p95TtftMs: 911,
        avgTps: 50,
        spendTodayMicroUsd: 6_000_000,
        dailyBudgetMicroUsd: 10_000_000,
        projectedExhaustionHours: 8,
        statusLevel: "degraded",
      });

      const qwen = board.providers.find((p) => p.providerId === "qwen")!;
      expect(qwen.circuitState).toBe("open");
      expect(qwen.statusLevel).toBe("critical");
      expect(qwen.errorRate5m).toBe(0.8);
      expect(qwen.p50TtftMs).toBeNull();
      expect(qwen.avgTps).toBeNull();

      const ollama = board.providers.find((p) => p.providerId === "ollama")!;
      expect(ollama.baseUrlHost).toBe("127.0.0.1:11434");
      expect(ollama.statusLevel).toBe("healthy");
      expect(ollama.dailyBudgetMicroUsd).toBeNull();
      expect(ollama.projectedExhaustionHours).toBeNull();

      // Zero-leak assertion across entire serialized response
      const rawJson = JSON.stringify(board);
      expect(rawJson).not.toContain("super-secret-pw");
      expect(rawJson).not.toContain("sk-live-secret123");
      expect(rawJson).not.toContain("local-secret");
      expect(rawJson).not.toContain("sk-•••11");
    });

    it("falls back to key responsiveness EWMA when ledger has no TTFT/TPS rows", async () => {
      const h = createHarness({
        providers: [makeProvider({ id: "openai" })],
        keysByProvider: {
          openai: [
            makeKey({ fingerprint: "fp1", status: "ok" }),
            makeKey({ fingerprint: "fp2", status: "ok" }),
          ],
        },
        responsivenessByKey: {
          "openai:fp1": { ewmaTtftMs: 200, ewmaTps: 40 },
          "openai:fp2": { ewmaTtftMs: 400, ewmaTps: 60 },
        },
        ledgerQueryImpl: async () => {
          throw new Error('relation "ai_usage_ledger" does not exist');
        },
      });

      const board = await h.service.getHealthBoard();
      expect(board.providers[0]).toMatchObject({
        errorRate5m: 0,
        errorRate1h: 0,
        p50TtftMs: 300,
        p95TtftMs: 390,
        avgTps: 50,
        statusLevel: "healthy",
      });
    });
  });

  describe("GET /ai/provider-health/quota-burn math, spikes & fail-open", () => {
    it("computes rolling hourly burn, projected exhaustion ETA, and burn-spike alerts (>= 2.0x)", async () => {
      const nowMs = Date.parse("2026-12-26T04:00:00.000Z");
      const h = createHarness({
        providers: [
          makeProvider({
            id: "openai",
            label: "OpenAI",
            baseUrl: "https://user:secret@api.openai.com/v1?key=leak",
          }),
          makeProvider({
            id: "qwen",
            label: "Qwen",
            baseUrl: "https://dashscope.aliyuncs.com/v1",
          }),
        ],
        budgetStatuses: [
          makeBudgetStatus({
            providerId: "openai",
            enabled: true,
            dailyBudgetUsd: 10, // 10_000_000 micro-USD
            monthlyBudgetUsd: 200, // 200_000_000 micro-USD
            dailySpendMicroUsd: "5000000", // 5_000_000 left today
            monthlySpendMicroUsd: "50000000", // 150_000_000 left this month
          }),
          makeBudgetStatus({
            providerId: "qwen",
            enabled: false,
            dailyBudgetUsd: null,
            monthlyBudgetUsd: null,
          }),
        ],
        ledgerQueryImpl: async (sql: string) => {
          if (sql.includes('FROM "model_prices"')) {
            return [
              {
                provider: "openai",
                model: "gpt-4o",
                inputMicroUsdPer1k: "1000", // 1_000 micro-USD per 1k input tokens
                outputMicroUsdPer1k: "2000", // 2_000 micro-USD per 1k output tokens
                effectiveFrom: "2026-01-01T00:00:00.000Z",
              },
              {
                provider: "qwen",
                model: "qwen-max",
                inputMicroUsdPer1k: "1000",
                outputMicroUsdPer1k: "1000",
                effectiveFrom: "2026-01-01T00:00:00.000Z",
              },
            ];
          }
          // windowHours = 11: recent = 1h, baseline = 10h
          // openai:
          //   baseline 10h: 1_000_000 in + 0 out = 1_000_000 micro-USD => 100_000/hr
          //   recent 1h: 500_000 in + 0 out = 500_000 micro-USD => 500_000/hr (5.0x spike -> critical!)
          //   total 11h: 1_500_000 micro-USD => 136_363.64/hr
          //   daily remaining 5_000_000 / 136_363.64 = 36.67h
          // qwen:
          //   baseline 10h: 1_000_000 in => 100_000/hr
          //   recent 1h: 150_000 in => 150_000/hr (1.5x -> no spike)
          return [
            {
              providerId: "openai",
              model: "gpt-4o",
              windowTokensIn: "1500000",
              windowTokensOut: "0",
              windowCachedTokens: "0",
              windowCalls: "150",
              recentTokensIn: "500000",
              recentTokensOut: "0",
              recentCachedTokens: "0",
              recentCalls: "50",
              baselineTokensIn: "1000000",
              baselineTokensOut: "0",
              baselineCachedTokens: "0",
              baselineCalls: "100",
            },
            {
              providerId: "qwen",
              model: "qwen-max",
              windowTokensIn: "1150000",
              windowTokensOut: "0",
              windowCachedTokens: "0",
              windowCalls: "115",
              recentTokensIn: "150000",
              recentTokensOut: "0",
              recentCachedTokens: "0",
              recentCalls: "15",
              baselineTokensIn: "1000000",
              baselineTokensOut: "0",
              baselineCachedTokens: "0",
              baselineCalls: "100",
            },
          ];
        },
      });

      const res = await h.service.getQuotaBurn(11, { nowMs });

      expect(res.windowHours).toBe(11);
      expect(res.spikeAlertCount).toBe(1);
      expect(res.alerts).toHaveLength(1);
      expect(res.alerts[0]).toMatchObject({
        providerId: "openai",
        severity: "critical",
        burnMultiplier: 5,
        recentHourlyBurnMicroUsd: 500_000,
        baselineHourlyBurnMicroUsd: 100_000,
      });

      const openai = res.providers.find((p) => p.providerId === "openai")!;
      expect(openai.baseUrlHost).toBe("api.openai.com");
      expect(openai.windowSpendMicroUsd).toBe(1_500_000);
      expect(openai.hourlyBurnMicroUsd).toBe(136_363.64);
      expect(openai.hourlyTokens).toBe(136_363.64);
      expect(openai.burnMultiplier).toBe(5);
      expect(openai.isBurnSpike).toBe(true);
      expect(openai.projectedDailyExhaustionHours).toBe(36.67);
      expect(openai.projectedExhaustionHours).toBe(36.67);
      expect(openai.projectedExhaustionAt).toBe(
        new Date(nowMs + 36.67 * 3_600_000).toISOString(),
      );

      const qwen = res.providers.find((p) => p.providerId === "qwen")!;
      expect(qwen.burnMultiplier).toBe(1.5);
      expect(qwen.isBurnSpike).toBe(false);
      expect(qwen.dailyBudgetMicroUsd).toBeNull();
      expect(qwen.projectedExhaustionHours).toBeNull();
      expect(qwen.projectedExhaustionAt).toBeNull();

      // Zero credential leakage
      const raw = JSON.stringify(res);
      expect(raw).not.toContain("secret");
      expect(raw).not.toContain("leak");
    });

    it("fails open with empty providers & alerts when ai_usage_ledger table is missing", async () => {
      const h = createHarness({
        ledgerQueryImpl: async () => {
          const err = new Error('relation "ai_usage_ledger" does not exist');
          (err as Error & { code?: string }).code = "42P01";
          throw err;
        },
      });

      const res = await h.service.getQuotaBurn(24);
      expect(res).toMatchObject({
        windowHours: 24,
        totalHourlyBurnMicroUsd: 0,
        totalHourlyTokens: 0,
        spikeAlertCount: 0,
        providers: [],
        alerts: [],
      });
    });

    it("handles zero traffic and 1-hour window edge cases without NaN or Infinity", async () => {
      const h = createHarness({
        providers: [makeProvider({ id: "openai" })],
        budgetStatuses: [
          makeBudgetStatus({
            providerId: "openai",
            enabled: true,
            dailyBudgetUsd: 5,
            dailySpendMicroUsd: "0",
          }),
        ],
        ledgerQueryImpl: async () => [],
      });

      const res = await h.service.getQuotaBurn(1);
      expect(res.windowHours).toBe(1);
      expect(res.totalHourlyBurnMicroUsd).toBe(0);
      expect(res.totalHourlyTokens).toBe(0);
      expect(res.spikeAlertCount).toBe(0);
      expect(res.providers).toHaveLength(1);
      expect(res.providers[0]).toMatchObject({
        providerId: "openai",
        hourlyBurnMicroUsd: 0,
        hourlyTokens: 0,
        burnMultiplier: 0,
        isBurnSpike: false,
        projectedDailyExhaustionHours: null,
        projectedExhaustionHours: null,
        projectedExhaustionAt: null,
      });
    });
  });

  describe("Controller routing order, guards, roles & DTO validation", () => {
    it("declares static routes before :providerId, enforces JwtAuthGuard + @Roles, and omits @Public/@WriteGuard", () => {
      expect(Reflect.getMetadata(PATH_METADATA, ProviderHealthController)).toBe(
        "ai/provider-health",
      );
      expect(
        Reflect.getMetadata(GUARDS_METADATA, ProviderHealthController),
      ).toEqual([JwtAuthGuard]);
      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, ProviderHealthController),
      ).toBeUndefined();

      const proto = ProviderHealthController.prototype;
      const methods = Object.getOwnPropertyNames(proto).filter(
        (name) =>
          name !== "constructor" &&
          Reflect.getMetadata(
            METHOD_METADATA,
            proto[name as keyof typeof proto],
          ) !== undefined,
      );

      const routeMeta = methods.map((name) => {
        const handler = proto[name as keyof typeof proto];
        return {
          name,
          method: Reflect.getMetadata(METHOD_METADATA, handler),
          path: Reflect.getMetadata(PATH_METADATA, handler),
          roles: Reflect.getMetadata(ROLES_KEY, handler),
          writeGuard: Reflect.getMetadata(WRITE_GUARD_KEY, handler),
          isPublic: Reflect.getMetadata(IS_PUBLIC_KEY, handler),
        };
      });

      expect(routeMeta.map((r) => `${r.method}:${r.path}`)).toEqual([
        `${RequestMethod.GET}:board`,
        `${RequestMethod.GET}:quota-burn`,
        `${RequestMethod.POST}::providerId/circuit`,
      ]);

      expect(routeMeta[0].roles).toEqual([UserRole.ADMIN, UserRole.USER]);
      expect(routeMeta[1].roles).toEqual([UserRole.ADMIN, UserRole.USER]);
      expect(routeMeta[2].roles).toEqual([UserRole.ADMIN]);

      for (const r of routeMeta) {
        expect(r.writeGuard).toBeUndefined();
        expect(r.isPublic).toBeUndefined();
      }
    });

    it("validates UpdateProviderCircuitDto and QuotaBurnQueryDto bounds", async () => {
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      const validCircuit = await pipe.transform(
        { action: "trip", reason: "Maintenance", ttlSeconds: 60 },
        { type: "body", metatype: UpdateProviderCircuitDto },
      );
      expect(validCircuit).toMatchObject({
        action: "trip",
        reason: "Maintenance",
        ttlSeconds: 60,
      });

      await expect(
        pipe.transform(
          { action: "invalid_action" },
          { type: "body", metatype: UpdateProviderCircuitDto },
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          { action: "trip", ttlSeconds: 10 }, // below min 30
          { type: "body", metatype: UpdateProviderCircuitDto },
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          { action: "trip", ttlSeconds: 90_000 }, // above max 86400
          { type: "body", metatype: UpdateProviderCircuitDto },
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          { action: "trip", reason: "x".repeat(301) }, // above max 300
          { type: "body", metatype: UpdateProviderCircuitDto },
        ),
      ).rejects.toThrow();

      const validQuery = await pipe.transform(
        { windowHours: "48" },
        { type: "query", metatype: QuotaBurnQueryDto },
      );
      expect(validQuery).toMatchObject({ windowHours: 48 });

      await expect(
        pipe.transform(
          { windowHours: "0" }, // below min 1
          { type: "query", metatype: QuotaBurnQueryDto },
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          { windowHours: "169" }, // above max 168
          { type: "query", metatype: QuotaBurnQueryDto },
        ),
      ).rejects.toThrow();
    });
  });
});
