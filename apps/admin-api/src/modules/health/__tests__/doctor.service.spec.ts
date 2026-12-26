import { createHash } from "node:crypto";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { ConfigService } from "@nestjs/config";
import type { DataSource } from "typeorm";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import { ControlPlaneDoctorService } from "../doctor.service";
import { HealthController } from "../health.controller";
import type { HealthService } from "../health.service";
import { DOCTOR_CHECK_IDS } from "../dto/doctor.dto";

const TEST_HEX_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function sha16(v: string): string {
  return createHash("sha256").update(v, "utf8").digest("hex").slice(0, 16);
}

interface MockFixtures {
  systemConfigs?: Array<{
    key: string;
    value: string | null;
    isSecret: boolean;
  }>;
  keyStates?: Array<{
    providerId: string;
    keyFingerprint: string;
    cooldownUntil: Date | string | null;
    consecutiveFailures: number;
  }>;
  ledgerModels?: Array<{ providerId: string; model: string }>;
  gatewayModels?: Array<{ model: string }>;
  modelPrices?: Array<{
    provider: string;
    model: string;
    inputMicroUsdPer1k: number;
    outputMicroUsdPer1k: number;
    effectiveFrom: Date;
  }>;
  credentialsSummary?: {
    activeCount: number;
    refreshFailedCount: number;
    expiredCount: number;
    expiringWithin7dCount: number;
  };
  mcpServers?: Array<{
    id: string;
    name: string;
    enabled: boolean;
    allowPrivateNetwork: boolean;
    status: string;
    lastError: string | null;
    credentialId: string | null;
    boundCredentialFoundId: string | null;
    boundCredentialRevokedAt: Date | null;
    boundCredentialRefreshState: string | null;
    boundCredentialExpiresAt: Date | null;
  }>;
  failOnTable?: string;
  failMessage?: string;
  secretsKey?: string;
  infraOverrides?: Partial<Record<string, unknown>>;
}

function createHarness(fixtures: MockFixtures = {}) {
  const defaultProviders = JSON.stringify([
    {
      id: "openai-main",
      label: "OpenAI Main",
      transport: "openai",
      baseUrl: "https://api.openai.com/v1/secret-path?token=supersecret123",
      model: "gpt-4o-mini",
      maxTokens: 4096,
      timeoutMs: 60000,
      supportsVideo: true,
      enabled: true,
    },
  ]);

  const systemConfigs = fixtures.systemConfigs ?? [
    { key: "ai.providers", value: defaultProviders, isSecret: false },
    { key: "ai.provider", value: "openai-main", isSecret: false },
    {
      key: "ai.providers.openai-main.apiKeys",
      value: JSON.stringify([
        "sk-live-secret-key-alpha-11111111",
        "sk-live-secret-key-beta-22222222",
      ]),
      isSecret: true,
    },
    {
      key: "llmGateway.aliases",
      value: JSON.stringify({
        fast: { providerId: "openai-main", model: "gpt-4o-mini" },
      }),
      isSecret: false,
    },
  ];

  const keyStates = fixtures.keyStates ?? [
    {
      providerId: "openai-main",
      keyFingerprint: sha16("sk-live-secret-key-alpha-11111111"),
      cooldownUntil: null,
      consecutiveFailures: 0,
    },
  ];

  const ledgerModels = fixtures.ledgerModels ?? [
    { providerId: "openai-main", model: "gpt-4o-mini" },
  ];
  const gatewayModels = fixtures.gatewayModels ?? [{ model: "gpt-4o-mini" }];
  const modelPrices = fixtures.modelPrices ?? [
    {
      provider: "openai-main",
      model: "gpt-4o-mini",
      inputMicroUsdPer1k: 150,
      outputMicroUsdPer1k: 600,
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    },
  ];
  const credentialsSummary = fixtures.credentialsSummary ?? {
    activeCount: 4,
    refreshFailedCount: 0,
    expiredCount: 0,
    expiringWithin7dCount: 0,
  };
  const mcpServers = fixtures.mcpServers ?? [
    {
      id: "mcp-1",
      name: "docs-mcp",
      enabled: true,
      allowPrivateNetwork: false,
      status: "connected",
      lastError: null,
      credentialId: null,
      boundCredentialFoundId: null,
      boundCredentialRevokedAt: null,
      boundCredentialRefreshState: null,
      boundCredentialExpiresAt: null,
    },
  ];

  const executedSql: string[] = [];
  const queryMock = jest.fn(async (sql: string) => {
    executedSql.push(sql);
    if (fixtures.failOnTable && sql.includes(fixtures.failOnTable)) {
      throw new Error(
        fixtures.failMessage ??
          `relation "${fixtures.failOnTable}" unavailable Bearer sk-secret-token-xyz`,
      );
    }
    if (sql.includes('"system_configs"')) return systemConfigs;
    if (sql.includes('"ai_provider_key_states"')) return keyStates;
    if (sql.includes('"ai_usage_ledger"')) return ledgerModels;
    if (sql.includes('"llm_gateway_call_logs"')) return gatewayModels;
    if (sql.includes('"model_prices"')) return modelPrices;
    if (sql.includes('"mcp_client_servers"')) return mcpServers;
    if (sql.includes('"user_credentials"')) return [credentialsSummary];
    return [];
  });

  const healthService = {
    checkDatabase: jest
      .fn()
      .mockResolvedValue(
        fixtures.infraOverrides?.database ?? { status: "healthy" },
      ),
    checkRedis: jest
      .fn()
      .mockResolvedValue(
        fixtures.infraOverrides?.redis ?? { status: "healthy" },
      ),
    checkQueue: jest
      .fn()
      .mockResolvedValue(
        fixtures.infraOverrides?.queue ?? { status: "healthy", size: 2 },
      ),
    checkExecutors: jest.fn().mockResolvedValue(
      fixtures.infraOverrides?.executors ?? {
        status: "healthy",
        onlineCount: 3,
        totalCount: 3,
      },
    ),
    checkScheduler: jest
      .fn()
      .mockResolvedValue(
        fixtures.infraOverrides?.scheduler ?? { status: "healthy" },
      ),
    checkDisk: jest
      .fn()
      .mockResolvedValue(
        fixtures.infraOverrides?.disk ?? { status: "healthy", usedPercent: 32 },
      ),
    checkMemory: jest.fn().mockReturnValue(
      fixtures.infraOverrides?.memory ?? {
        status: "healthy",
        heapUsedPercent: 41,
      },
    ),
  };

  const configMap: Record<string, unknown> = {
    "secrets.key":
      fixtures.secretsKey !== undefined ? fixtures.secretsKey : TEST_HEX_KEY,
    "ai.allowPrivateNetwork": false,
    "notification.allowPrivateNetwork": false,
  };
  const configService = {
    get: jest.fn((key: string, def?: unknown) =>
      key in configMap ? configMap[key] : def,
    ),
  };

  const service = new ControlPlaneDoctorService(
    healthService as unknown as HealthService,
    { query: queryMock } as unknown as DataSource,
    configService as unknown as ConfigService,
  );

  return { service, queryMock, executedSql, healthService };
}

describe("ControlPlaneDoctorService (W46-1 E6)", () => {
  it("全健康路径：7 项检查全部 ok、绝对只读、脱敏指纹与工单摘要不含敏感信息", async () => {
    const { service, executedSql } = createHarness();
    const report = await service.runDoctor();

    expect(report.readOnly).toBe(true);
    expect(report.overallState).toBe("ok");
    expect(report.checksExecuted).toEqual([...DOCTOR_CHECK_IDS]);
    expect(report.counts).toEqual({
      total: 7,
      ok: 7,
      warn: 0,
      problem: 0,
      unknown: 0,
    });
    expect(report.configFingerprint).toMatch(/^[0-9a-f]{16}$/);

    // 确认仅执行只读 SELECT，无写库、无查询 payloadEnc 或 mcp url
    for (const sql of executedSql) {
      expect(sql.trim().toUpperCase()).toMatch(/^SELECT\b/);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER)\b/i);
      expect(sql).not.toContain("payloadEnc");
      expect(sql).not.toContain('s."url"');
    }

    // 彻底脱敏校验：不得泄露密钥、Key 或敏感 URL 路径
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(TEST_HEX_KEY);
    expect(serialized).not.toContain("sk-live-secret-key");
    expect(serialized).not.toContain("supersecret123");
    expect(serialized).not.toContain("secret-path");
    expect(report.summaryMarkdown).toContain(report.configFingerprint);
  });

  it("支持 ?checks= 筛选子集，并对非法检查项名抛 400 VALIDATION_FAILED", async () => {
    const { service } = createHarness();

    const subset = await service.runDoctor({ checks: "encryption, infra" });
    expect(subset.checksExecuted).toEqual(["infra", "encryption"]);
    expect(subset.checks).toHaveLength(2);
    expect(subset.configFingerprint).toMatch(/^[0-9a-f]{16}$/);

    await expect(
      service.runDoctor({ checks: "infra,nonexistent_check" }),
    ).rejects.toThrow(/未知检查项/);
  });

  it("单项查询异常隔离为 unknown 且脱敏报错，不导致整条报告 500", async () => {
    const { service } = createHarness({
      failOnTable: "user_credentials",
      failMessage:
        "connection refused Bearer secret-token-999999999999 https://db.internal/admin?pwd=123",
    });

    const report = await service.runDoctor();
    const cred = report.checks.find((c) => c.id === "credentials");
    const mcp = report.checks.find((c) => c.id === "mcp");
    const enc = report.checks.find((c) => c.id === "encryption");

    expect(cred?.state).toBe("unknown");
    expect(mcp?.state).toBe("unknown");
    expect(enc?.state).toBe("ok");
    expect(report.overallState).toBe("unknown");
    expect(JSON.stringify(report)).not.toContain("secret-token-999999999999");
    expect(JSON.stringify(report)).not.toContain("pwd=123");
  });

  it("key_pools：部分冷却判 warn 并返回最早恢复时间；全部冷却无可用 Key 判 problem", async () => {
    const soon = new Date(Date.now() + 60_000);
    const later = new Date(Date.now() + 180_000);

    const partial = await createHarness({
      keyStates: [
        {
          providerId: "openai-main",
          keyFingerprint: sha16("sk-live-secret-key-alpha-11111111"),
          cooldownUntil: soon,
          consecutiveFailures: 2,
        },
      ],
    }).service.runDoctor({ checks: "key_pools" });

    expect(partial.checks[0].state).toBe("warn");
    expect(partial.checks[0].metrics.availableKeys).toBe(1);
    expect(partial.checks[0].metrics.coolingKeys).toBe(1);
    expect(partial.checks[0].metrics.earliestRecoveryAt).toBe(
      soon.toISOString(),
    );

    const exhausted = await createHarness({
      keyStates: [
        {
          providerId: "openai-main",
          keyFingerprint: sha16("sk-live-secret-key-alpha-11111111"),
          cooldownUntil: later,
          consecutiveFailures: 3,
        },
        {
          providerId: "openai-main",
          keyFingerprint: sha16("sk-live-secret-key-beta-22222222"),
          cooldownUntil: soon,
          consecutiveFailures: 1,
        },
      ],
    }).service.runDoctor({ checks: "key_pools" });

    expect(exhausted.checks[0].state).toBe("problem");
    expect(exhausted.checks[0].metrics.availableKeys).toBe(0);
    expect(exhausted.checks[0].metrics.coolingKeys).toBe(2);
    expect(exhausted.checks[0].metrics.earliestRecoveryAt).toBe(
      soon.toISOString(),
    );
  });

  it("pricing_coverage：识别近 7 天缺失单价的模型名，区分部分缺失(warn)与全缺失(problem)", async () => {
    const partial = await createHarness({
      ledgerModels: [
        { providerId: "openai-main", model: "gpt-4o-mini" },
        { providerId: "openai-main", model: "gpt-4.1-unpriced" },
      ],
      gatewayModels: [{ model: "claude-unpriced" }],
    }).service.runDoctor({ checks: "pricing_coverage" });

    expect(partial.checks[0].state).toBe("warn");
    expect(partial.checks[0].metrics.missingModels).toEqual([
      "claude-unpriced",
      "openai-main/gpt-4.1-unpriced",
    ]);

    const allMissing = await createHarness({
      ledgerModels: [{ providerId: "openai-main", model: "new-model-x" }],
      gatewayModels: [],
      modelPrices: [],
    }).service.runDoctor({ checks: "pricing_coverage" });

    expect(allMissing.checks[0].state).toBe("problem");
    expect(allMissing.checks[0].metrics.missingModelCount).toBe(1);
  });

  it("credentials / mcp / encryption / route_coverage 异常分支准确判定", async () => {
    const { service } = createHarness({
      secretsKey: "",
      credentialsSummary: {
        activeCount: 5,
        refreshFailedCount: 1,
        expiredCount: 0,
        expiringWithin7dCount: 2,
      },
      mcpServers: [
        {
          id: "mcp-auth",
          name: "jira-mcp",
          enabled: true,
          allowPrivateNetwork: false,
          status: "error",
          lastError: "HTTP 401: Unauthorized",
          credentialId: null,
          boundCredentialFoundId: null,
          boundCredentialRevokedAt: null,
          boundCredentialRefreshState: null,
          boundCredentialExpiresAt: null,
        },
        {
          id: "mcp-off",
          name: "disabled-mcp",
          enabled: false,
          allowPrivateNetwork: false,
          status: "error",
          lastError: "down",
          credentialId: null,
          boundCredentialFoundId: null,
          boundCredentialRevokedAt: null,
          boundCredentialRefreshState: null,
          boundCredentialExpiresAt: null,
        },
      ],
      systemConfigs: [
        {
          key: "ai.providers",
          value: JSON.stringify([
            {
              id: "p1",
              label: "P1",
              transport: "openai",
              baseUrl: "https://api.example.com/v1",
              model: "m1",
              maxTokens: 2048,
              timeoutMs: 30000,
              supportsVideo: false,
              enabled: true,
            },
          ]),
          isSecret: false,
        },
        { key: "ai.provider", value: "missing-provider", isSecret: false },
      ],
    });

    const report = await service.runDoctor({
      checks: "route_coverage,credentials,mcp,encryption",
    });

    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId.encryption.state).toBe("problem");
    expect(byId.encryption.metrics.configured).toBe(false);
    expect(byId.credentials.state).toBe("problem");
    expect(byId.credentials.metrics.refreshFailedCount).toBe(1);
    expect(byId.credentials.metrics.expiringWithin7dCount).toBe(2);
    expect(byId.mcp.state).toBe("problem");
    expect(byId.mcp.metrics.authRequiredCount).toBe(1);
    expect(byId.mcp.metrics.disabledCount).toBe(1);
    expect(byId.route_coverage.state).toBe("problem");
    expect(report.overallState).toBe("problem");
  });

  it("configFingerprint：跨 ?checks= 筛选保持稳定，配置漂移时确定性变化", async () => {
    const h1 = createHarness();
    const rFull = await h1.service.runDoctor();
    const rSub = await h1.service.runDoctor({ checks: "infra" });
    expect(rSub.configFingerprint).toBe(rFull.configFingerprint);

    const h2 = createHarness({ secretsKey: "" });
    const rDrift = await h2.service.runDoctor({ checks: "infra" });
    expect(rDrift.configFingerprint).not.toBe(rFull.configFingerprint);
  });

  it("HealthController.doctor：挂 JwtAuthGuard + Roles(ADMIN)、无 WriteGuard，正确委托执行", async () => {
    const handler = HealthController.prototype.doctor;
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[];
    const roles = Reflect.getMetadata(ROLES_KEY, handler) as unknown[];
    const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);

    expect(guards).toContain(JwtAuthGuard);
    expect(roles).toEqual([UserRole.ADMIN]);
    expect(writeGuard).toBeUndefined();

    const { service } = createHarness();
    const controller = new HealthController({} as HealthService, service);
    const report = await controller.doctor({ checks: "encryption" });
    expect(report.checksExecuted).toEqual(["encryption"]);
    expect(report.overallState).toBe("ok");
  });
});
