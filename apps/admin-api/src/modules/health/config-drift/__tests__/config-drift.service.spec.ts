import { BadRequestException, HttpStatus, RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { ConfigService } from "@nestjs/config";
import type { Queue } from "bullmq";
import type { DataSource } from "typeorm";
import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { LeaderGateService } from "../../../../common/leader-gate/leader-gate.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { HealthService } from "../../health.service";
import { ConfigDriftController } from "../config-drift.controller";
import { ConfigDriftService } from "../config-drift.service";
import {
  CONFIG_DRIFT_DIMENSION_IDS,
  CONFIG_DRIFT_SCHEMA_VERSION,
  type ConfigDriftSnapshot,
} from "../config-drift.types";
import {
  analyzeControlPlaneDrift,
  compareConfigSnapshots,
  computeConfigShapeFingerprint,
  evaluateJwtSecretStrength,
  parseDriftSnapshotInput,
  sha256Hex,
} from "../config-drift.util";

function makeCleanSnapshot(
  overrides: Partial<ConfigDriftSnapshot> = {},
): ConfigDriftSnapshot {
  const securityPosture = overrides.securityPosture ?? {
    jwtSecretStrong: true,
    metricsAuthEnabled: true,
    ssrfStrict: true,
    allowPrivateNetworkDisabled: true,
    corsRestricted: true,
    secretsEncryptionConfigured: true,
    dbSynchronizeDisabled: true,
  };

  const base: ConfigDriftSnapshot = {
    schemaVersion: CONFIG_DRIFT_SCHEMA_VERSION,
    capturedAt: "2026-12-27T06:00:00.000Z",
    replicaId: "replica:aaaa1111bbbb",
    nodeEnv: "production",
    executors: {
      expectedProtocolVersion: 9,
      supportedMinProtocolVersion: 1,
      minRuntimeVersion: "2.0.0",
      heartbeatStaleThresholdMs: 90_000,
      totalCount: 2,
      onlineCount: 2,
      offlineCount: 0,
      nodes: [
        {
          id: "exec-1",
          appName: "executor-node-1",
          type: "node",
          status: "online",
          dispatchMode: "pull",
          executorVersion: "2.1.0",
          protocolVersion: 9,
          heartbeatAgeMs: 12_000,
          consecutiveHeartbeatMisses: 0,
          deadLetterCount: 0,
          taskSandbox: "bwrap",
        },
        {
          id: "exec-2",
          appName: "executor-node-2",
          type: "node",
          status: "online",
          dispatchMode: "pull",
          executorVersion: "2.1.0",
          protocolVersion: 9,
          heartbeatAgeMs: 18_000,
          consecutiveHeartbeatMisses: 0,
          deadLetterCount: 0,
          taskSandbox: "bwrap",
        },
      ],
    },
    migrations: {
      expectedCount: 2,
      expectedLatestTimestamp: 1790000000447,
      expectedNames: [
        "AddGoalControllerFields1790000000446",
        "AddInboundEmailTriggers1790000000447",
      ],
      appliedCount: 2,
      appliedLatestTimestamp: 1790000000447,
      appliedNames: [
        "AddGoalControllerFields1790000000446",
        "AddInboundEmailTriggers1790000000447",
      ],
    },
    mcpServers: {
      syncStaleThresholdMs: 30 * 60 * 1000,
      totalCount: 1,
      enabledCount: 1,
      servers: [
        {
          id: "mcp-1",
          name: "github-tools",
          enabled: true,
          allowPrivateNetwork: false,
          status: "connected",
          authRequired: false,
          toolCount: 14,
          previousToolCount: null,
          lastConnectedAt: "2026-12-27T05:55:00.000Z",
          lastProbeAt: "2026-12-27T05:58:00.000Z",
          lastSyncAgeMs: 120_000,
          hasSchemaDrift: false,
          removedToolCount: 0,
          schemaChangedCount: 0,
          hasError: false,
        },
      ],
    },
    cronAndQueue: {
      cronLeaderWired: true,
      isCronLeader: true,
      cronLeaderLockPresent: true,
      cronLeaderLockTtlMs: 75_000,
      redisHealthy: true,
      schedulerHealthy: true,
      queueWaiting: 2,
      queueActive: 1,
      queueDelayed: 0,
      queueFailed: 0,
      queueWaitingMax: 1_000,
      queueDelayedMax: 500,
      queueFailedMax: 100,
      outboxPending: 0,
      outboxDeadLetters: 0,
      subscriptionDeadLetters: 0,
      executorDeadLettersTotal: 0,
    },
    securityPosture,
    configShape: {
      nodeEnv: "production",
      logLevel: "info",
      trustProxy: true,
      dbPoolSize: 20,
      dbHasReadReplica: true,
      dbSynchronize: false,
      redisTopology: "sentinel",
      redisTls: true,
      throttleEnabled: true,
      prometheusEnabled: true,
      logStorageDriver: "s3",
      sodSelfApproval: "enforce",
      corsOriginCount: 2,
      securityPosture,
      executorMinVersion: "2.0.0",
      expectedProtocolVersion: 9,
      expectedMigrationCount: 2,
      expectedLatestMigrationTimestamp: 1790000000447,
      systemConfigKeyCount: 5,
      systemConfigKeysSha256: sha256Hex(
        '[{"configured":true,"isSecret":false,"key":"ai.provider"}]',
      ),
      enabledMcpServerNames: ["github-tools"],
    },
  };

  return {
    ...base,
    ...overrides,
  };
}

describe("config-drift.util — analyzeControlPlaneDrift", () => {
  it("evaluates a clean baseline with zero findings, clean severity, and 6 canonical dimensions", () => {
    const snapshot = makeCleanSnapshot();
    const report = analyzeControlPlaneDrift(snapshot);

    expect(report.schemaVersion).toBe(CONFIG_DRIFT_SCHEMA_VERSION);
    expect(report.severity).toBe("clean");
    expect(report.driftScore).toBe(0);
    expect(report.findings).toEqual([]);
    expect(report.remediationPlan).toEqual([]);
    expect(report.degradedSources).toEqual([]);
    expect(report.fingerprintSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(report.dimensions.map((d) => d.id)).toEqual([
      ...CONFIG_DRIFT_DIMENSION_IDS,
    ]);
    expect(report.dimensions.every((d) => d.status === "clean")).toBe(true);
    expect(report.counts.cleanDimensions).toBe(6);
  });

  it("detects executor protocol skew, runtime version skew, min-version violation, and stale heartbeats", () => {
    const base = makeCleanSnapshot();
    const snapshot = makeCleanSnapshot({
      executors: {
        ...base.executors,
        nodes: [
          {
            ...base.executors.nodes[0],
            protocolVersion: 9,
            executorVersion: "2.1.0",
            heartbeatAgeMs: 10_000,
          },
          {
            ...base.executors.nodes[1],
            appName: "executor-node-lagging",
            protocolVersion: 7,
            executorVersion: "1.9.0",
            heartbeatAgeMs: 210_000,
            consecutiveHeartbeatMisses: 2,
          },
        ],
      },
    });

    const report = analyzeControlPlaneDrift(snapshot);
    const codes = report.findings.map((f) => f.code);

    expect(codes).toContain("EXECUTOR_PROTOCOL_OUTDATED");
    expect(codes).toContain("EXECUTOR_PROTOCOL_MIXED");
    expect(codes).toContain("EXECUTOR_VERSION_BELOW_MIN");
    expect(codes).toContain("EXECUTOR_VERSION_SKEW");
    expect(codes).toContain("EXECUTOR_HEARTBEAT_STALE");

    const dim = report.dimensions.find((d) => d.id === "executor_skew")!;
    expect(dim.status).toBe("drifted");
    expect(dim.criticalCount).toBeGreaterThanOrEqual(2);
    expect(report.severity).toBe("drifted");
  });

  it("detects pending migrations and unknown extra applied migrations (rolling-upgrade skew)", () => {
    const base = makeCleanSnapshot();
    const snapshot = makeCleanSnapshot({
      migrations: {
        expectedCount: 3,
        expectedLatestTimestamp: 1790000000447,
        expectedNames: [
          "M1_1790000000445",
          "M2_1790000000446",
          "M3_1790000000447",
        ],
        appliedCount: 3,
        appliedLatestTimestamp: 1790000000448,
        appliedNames: [
          "M1_1790000000445",
          "M2_1790000000446",
          "M4_Future1790000000448",
        ],
      },
    });

    const report = analyzeControlPlaneDrift(snapshot);
    const codes = report.findings.map((f) => f.code);
    expect(codes).toContain("MIGRATION_PENDING");
    expect(codes).toContain("MIGRATION_UNKNOWN_APPLIED");

    const unknownFinding = report.findings.find(
      (f) => f.code === "MIGRATION_UNKNOWN_APPLIED",
    )!;
    // DB timestamp > expected timestamp => replica is older than DB => critical
    expect(unknownFinding.severity).toBe("critical");
    expect(unknownFinding.metadata.dbAheadOfApp).toBe(true);
    expect(base.migrations.expectedCount).toBe(2);
  });

  it("detects MCP server errors, auth_required, stale sync, tool-count drop, and schema drift", () => {
    const base = makeCleanSnapshot();
    const snapshot = makeCleanSnapshot({
      mcpServers: {
        ...base.mcpServers,
        totalCount: 2,
        enabledCount: 2,
        servers: [
          {
            id: "mcp-1",
            name: "crm-mcp",
            enabled: true,
            allowPrivateNetwork: false,
            status: "error",
            authRequired: true,
            toolCount: 0,
            previousToolCount: 12,
            lastConnectedAt: "2026-12-27T01:00:00.000Z",
            lastProbeAt: "2026-12-27T01:00:00.000Z",
            lastSyncAgeMs: 5 * 60 * 60 * 1000,
            hasSchemaDrift: true,
            removedToolCount: 12,
            schemaChangedCount: 2,
            hasError: true,
          },
          {
            id: "mcp-2",
            name: "docs-mcp",
            enabled: true,
            allowPrivateNetwork: false,
            status: "disconnected",
            authRequired: false,
            toolCount: 8,
            previousToolCount: 10,
            lastConnectedAt: "2026-12-27T05:55:00.000Z",
            lastProbeAt: "2026-12-27T05:55:00.000Z",
            lastSyncAgeMs: 300_000,
            hasSchemaDrift: false,
            removedToolCount: 2,
            schemaChangedCount: 0,
            hasError: false,
          },
        ],
      },
    });

    const report = analyzeControlPlaneDrift(snapshot);
    const codes = report.findings.map((f) => f.code);
    expect(codes).toContain("MCP_SERVER_ERROR");
    expect(codes).toContain("MCP_SERVER_AUTH_REQUIRED");
    expect(codes).toContain("MCP_SERVER_DISCONNECTED");
    expect(codes).toContain("MCP_SYNC_STALE");
    expect(codes).toContain("MCP_TOOL_COUNT_DROP");
    expect(codes).toContain("MCP_SCHEMA_DRIFT");

    const dropToZero = report.findings.find(
      (f) => f.code === "MCP_TOOL_COUNT_DROP" && f.target === "crm-mcp",
    )!;
    expect(dropToZero.severity).toBe("critical");
  });

  it("detects cron leader unavailability, fail-open split-brain, queue spikes, and dead-letter backlogs", () => {
    const base = makeCleanSnapshot();
    const failOpenReport = analyzeControlPlaneDrift(
      makeCleanSnapshot({
        cronAndQueue: {
          ...base.cronAndQueue,
          isCronLeader: true,
          redisHealthy: false,
          schedulerHealthy: false,
          queueFailed: 150,
          outboxPending: 120,
          outboxDeadLetters: 30,
          subscriptionDeadLetters: 25,
          executorDeadLettersTotal: 5,
        },
      }),
    );

    const codes = failOpenReport.findings.map((f) => f.code);
    expect(codes).toContain("CRON_LEADER_FAIL_OPEN");
    expect(codes).toContain("SCHEDULER_UNHEALTHY");
    expect(codes).toContain("QUEUE_BACKLOG_SPIKE");
    expect(codes).toContain("OUTBOX_RETRY_BACKLOG");
    expect(codes).toContain("DEAD_LETTER_BACKLOG_SPIKE");

    const missingLeaderReport = analyzeControlPlaneDrift(
      makeCleanSnapshot({
        cronAndQueue: {
          ...base.cronAndQueue,
          cronLeaderWired: true,
          isCronLeader: false,
          cronLeaderLockPresent: false,
          cronLeaderLockTtlMs: 0,
        },
      }),
    );
    expect(missingLeaderReport.findings.map((f) => f.code)).toContain(
      "CRON_LEADER_UNAVAILABLE",
    );
  });

  it("flags all 5 core security posture booleans cleanly without ever leaking raw values", () => {
    const weakPosture = {
      jwtSecretStrong: false,
      metricsAuthEnabled: false,
      ssrfStrict: false,
      allowPrivateNetworkDisabled: false,
      corsRestricted: false,
      secretsEncryptionConfigured: false,
      dbSynchronizeDisabled: false,
    };
    const snapshot = makeCleanSnapshot({
      nodeEnv: "production",
      securityPosture: weakPosture,
    });

    const report = analyzeControlPlaneDrift(snapshot);
    const codes = report.findings.map((f) => f.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "SECURITY_WEAK_JWT_SECRET",
        "SECURITY_METRICS_AUTH_DISABLED",
        "SECURITY_PRIVATE_NETWORK_ENABLED",
        "SECURITY_SSRF_RELAXED",
        "SECURITY_CORS_UNRESTRICTED",
        "SECURITY_SECRETS_KEY_MISSING",
        "SECURITY_DB_SYNCHRONIZE_ENABLED",
      ]),
    );
    expect(report.severity).toBe("drifted");
    expect(evaluateJwtSecretStrength("short")).toBe(false);
    expect(
      evaluateJwtSecretStrength("change-me-at-least-32-chars-in-production"),
    ).toBe(false);
    expect(evaluateJwtSecretStrength("a".repeat(48))).toBe(false);
    expect(
      evaluateJwtSecretStrength(
        "9f8e7d6c5b4a3210fedcba9876543210abcdef0123456789",
        "1234567890abcdef9876543210fedcba5566778899aabbcc",
      ),
    ).toBe(true);
  });

  it("produces identical SHA-256 fingerprint across two identical replicas regardless of array order or replicaId", () => {
    const replicaA = makeCleanSnapshot({
      replicaId: "replica:111111111111",
      capturedAt: "2026-12-27T06:00:00.000Z",
    });
    replicaA.configShape.enabledMcpServerNames = ["zeta", "alpha"];

    const replicaB = makeCleanSnapshot({
      replicaId: "replica:999999999999",
      capturedAt: "2026-12-27T06:05:00.000Z",
    });
    replicaB.configShape.enabledMcpServerNames = ["alpha", "zeta"];

    const fpA = computeConfigShapeFingerprint(replicaA.configShape);
    const fpB = computeConfigShapeFingerprint(replicaB.configShape);
    expect(fpA).toBe(fpB);
    expect(fpA).toMatch(/^[0-9a-f]{64}$/);

    // Mutate one non-secret field => fingerprint must change deterministically.
    replicaB.configShape.dbPoolSize = 40;
    expect(computeConfigShapeFingerprint(replicaB.configShape)).not.toBe(fpA);
  });
});

describe("config-drift.util — compareConfigSnapshots", () => {
  it("reports clean zero-diff comparison for two aligned replicas", () => {
    const a = makeCleanSnapshot({ replicaId: "replica:aaa" });
    const b = makeCleanSnapshot({ replicaId: "replica:bbb" });

    const diff = compareConfigSnapshots(a, b, {
      baselineLabel: "replica-a",
      currentLabel: "replica-b",
    });

    expect(diff.severity).toBe("clean");
    expect(diff.driftScore).toBe(0);
    expect(diff.fingerprintChanged).toBe(false);
    expect(diff.addedFindings).toEqual([]);
    expect(diff.removedFindings).toEqual([]);
    expect(diff.changedFindings).toEqual([]);
    expect(diff.configShapeDiffs).toEqual([]);
    expect(diff.remediationPlan).toEqual([]);
    expect(diff.dimensionDeltas).toHaveLength(6);
  });

  it("detects added, removed, and changed (regressed/improved) findings plus configShape divergence", () => {
    const baseline = makeCleanSnapshot();
    // Baseline has 1 warn finding (stale heartbeat) and 1 disconnected MCP server (to be resolved).
    baseline.executors.nodes[1].heartbeatAgeMs = 110_000;
    baseline.mcpServers.servers[0].status = "disconnected";

    const current = makeCleanSnapshot();
    // Stale heartbeat worsens from warn -> critical (regressed)
    current.executors.nodes[1].heartbeatAgeMs = 250_000;
    current.executors.nodes[1].consecutiveHeartbeatMisses = 2;
    // Disconnected MCP server recovered (removed finding)
    current.mcpServers.servers[0].status = "connected";
    // New pending migration added (added critical finding)
    current.migrations.appliedNames = ["AddGoalControllerFields1790000000446"];
    current.migrations.appliedCount = 1;
    // Config shape changed across replicas
    current.configShape.dbPoolSize = 50;

    const diff = compareConfigSnapshots(baseline, current, {
      baselineLabel: "pre-deploy",
      currentLabel: "live",
      comparedAgainstLive: true,
    });

    expect(diff.comparedAgainstLive).toBe(true);
    expect(diff.severity).toBe("drifted");
    expect(diff.driftScore).toBeGreaterThan(0);
    expect(diff.fingerprintChanged).toBe(true);
    expect(diff.addedFindings.map((f) => f.code)).toContain(
      "MIGRATION_PENDING",
    );
    expect(diff.removedFindings.map((f) => f.code)).toContain(
      "MCP_SERVER_DISCONNECTED",
    );
    expect(diff.changedFindings).toHaveLength(1);
    expect(diff.changedFindings[0].code).toBe("EXECUTOR_HEARTBEAT_STALE");
    expect(diff.changedFindings[0].direction).toBe("regressed");
    expect(diff.changedFindings[0].previousSeverity).toBe("warn");
    expect(diff.changedFindings[0].currentSeverity).toBe("critical");
    expect(diff.configShapeDiffs).toContainEqual({
      path: "dbPoolSize",
      baseline: 20,
      current: 50,
    });
    expect(diff.remediationPlan.length).toBeGreaterThan(0);
    expect(diff.remediationPlan[0].priority).toBe("p0");
  });

  it("flags replica configShape drift even when both snapshots have zero findings", () => {
    const replicaA = makeCleanSnapshot();
    const replicaB = makeCleanSnapshot();
    replicaB.configShape.redisTopology = "standalone";

    const diff = compareConfigSnapshots(replicaA, replicaB);
    expect(diff.fingerprintChanged).toBe(true);
    expect(diff.severity).toBe("watch");
    expect(diff.driftScore).toBeGreaterThan(0);
    expect(diff.configShapeDiffs).toContainEqual({
      path: "redisTopology",
      baseline: "sentinel",
      current: "standalone",
    });
  });

  it("parses both full ConfigDriftReportDto and raw ConfigDriftSnapshot and rejects invalid payloads", () => {
    const report = analyzeControlPlaneDrift(makeCleanSnapshot());
    const fromReport = parseDriftSnapshotInput(report);
    expect(fromReport.ok).toBe(true);

    const fromSnapshot = parseDriftSnapshotInput(report.snapshot);
    expect(fromSnapshot.ok).toBe(true);

    expect(parseDriftSnapshotInput({}).ok).toBe(false);
    expect(parseDriftSnapshotInput(null).ok).toBe(false);
    expect(parseDriftSnapshotInput({ foo: "bar" }).ok).toBe(false);
  });
});

describe("ConfigDriftService — live collection, secret hygiene & fail-open", () => {
  const SECRET_JWT = "jwt_super_secret_value_99887766554433221100aabbcc";
  const SECRET_REFRESH = "refresh_super_secret_value_11223344556677889900dd";
  const SECRET_METRICS = "metrics_scraper_token_super_secret_9876543210";
  const SECRET_DB_PASS = "PgProdPassword_UltraSecret_991122!";
  const SECRET_ENCRYPTION =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  function makeConfigMock(
    overrides: Record<string, unknown> = {},
  ): ConfigService {
    const store: Record<string, unknown> = {
      "app.nodeEnv": "production",
      "app.logLevel": "info",
      "app.hostname": "admin-api-pod-0",
      "app.trustProxy": true,
      "jwt.secret": SECRET_JWT,
      "jwt.refreshSecret": SECRET_REFRESH,
      "database.poolSize": 20,
      "database.password": SECRET_DB_PASS,
      "database.readReplicaUrl": `postgres://admin:${SECRET_DB_PASS}@replica.internal:5432/acf`,
      "database.metricsScraperToken": SECRET_METRICS,
      "database.synchronize": false,
      "secrets.key": SECRET_ENCRYPTION,
      "metrics.prometheus.enabled": true,
      "redis.tls": true,
      "redis.sentinelHosts": [{ host: "redis-s1", port: 26379 }],
      "throttle.enabled": true,
      "logStorage.driver": "s3",
      "sod.selfApproval": "enforce",
      "cors.allowedOrigins": ["https://console.example.com"],
      "ai.allowPrivateNetwork": false,
      "notification.allowPrivateNetwork": false,
      "eventWebhook.allowPrivateNetwork": false,
      "oidc.allowPrivateNetwork": false,
      "executor.allowPrivateNetwork": false,
      "executor.heartbeatInterval": 30_000,
      "executor.heartbeatTimeoutMultiplier": 3,
      "executor.minVersion": "2.0.0",
      "health.queueWaitingMax": 1_000,
      "health.queueDelayedMax": 500,
      "health.queueFailedMax": 100,
      ...overrides,
    };
    return {
      get: jest.fn((key: string) => store[key]),
    } as unknown as ConfigService;
  }

  function makeHealthyMocks() {
    const now = new Date("2026-12-27T06:00:00.000Z");
    const dataSource = {
      migrations: [
        { name: "MigrationA1790000000446" },
        { name: "MigrationB1790000000447" },
      ],
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM "executors"')) {
          return [
            {
              id: "exec-1",
              appName: "node-1",
              type: "node",
              status: "online",
              dispatchMode: "pull",
              executorVersion: "2.1.0",
              protocolVersion: 9,
              lastHeartbeat: new Date(now.getTime() - 10_000),
              consecutiveHeartbeatMisses: 0,
              deadLetterCount: 0,
              taskSandbox: "bwrap",
            },
          ];
        }
        if (sql.includes('FROM "migrations"')) {
          return [
            { timestamp: 1790000000446, name: "MigrationA1790000000446" },
            { timestamp: 1790000000447, name: "MigrationB1790000000447" },
          ];
        }
        if (sql.includes('FROM "mcp_client_servers"')) {
          return [
            {
              id: "mcp-1",
              name: "ops-mcp",
              enabled: true,
              allowPrivateNetwork: false,
              status: "connected",
              authRequired: false,
              toolCount: 10,
              lastConnectedAt: new Date(now.getTime() - 60_000),
              lastProbeAt: new Date(now.getTime() - 30_000),
              lastDriftSummary: null,
              hasError: false,
            },
          ];
        }
        if (sql.includes('FROM "system_configs"')) {
          return [
            { key: "ai.provider", isSecret: false, configured: true },
            { key: "ai.openaiApiKey", isSecret: true, configured: true },
          ];
        }
        if (sql.includes('FROM "event_outbox"')) {
          return [{ pending: 0 }];
        }
        return [{ count: 0 }];
      }),
    } as unknown as DataSource;

    const healthService = {
      checkRedis: jest.fn(async () => ({ status: "healthy" as const })),
      checkScheduler: jest.fn(async () => ({ status: "healthy" as const })),
      checkQueue: jest.fn(async () => ({
        status: "healthy" as const,
        size: 0,
      })),
    } as unknown as HealthService;

    const leaderGate = { isLeader: true } as unknown as LeaderGateService;

    const taskQueue = {
      getWaitingCount: jest.fn(async () => 0),
      getActiveCount: jest.fn(async () => 1),
      getDelayedCount: jest.fn(async () => 0),
      getFailedCount: jest.fn(async () => 0),
      client: Promise.resolve({
        pttl: jest.fn(async () => 72_000),
      }),
    } as unknown as Queue;

    return { now, dataSource, healthService, leaderGate, taskQueue };
  }

  it("collects live multi-source report cleanly and NEVER leaks raw secrets", async () => {
    const { now, dataSource, healthService, leaderGate, taskQueue } =
      makeHealthyMocks();
    const svc = new ConfigDriftService(
      dataSource,
      makeConfigMock(),
      healthService,
      leaderGate,
      taskQueue,
    );

    const report = await svc.getLiveReport(now);
    expect(report.severity).toBe("clean");
    expect(report.driftScore).toBe(0);
    expect(report.degradedSources).toEqual([]);
    expect(report.fingerprintSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(report.snapshot.securityPosture).toEqual({
      jwtSecretStrong: true,
      metricsAuthEnabled: true,
      ssrfStrict: true,
      allowPrivateNetworkDisabled: true,
      corsRestricted: true,
      secretsEncryptionConfigured: true,
      dbSynchronizeDisabled: true,
    });

    const serialized = JSON.stringify(report);
    for (const secret of [
      SECRET_JWT,
      SECRET_REFRESH,
      SECRET_METRICS,
      SECRET_DB_PASS,
      SECRET_ENCRYPTION,
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("degrades fail-open when backing queries throw errors containing credentials and scrubs them via sanitizeSecrets", async () => {
    const { now, healthService, leaderGate } = makeHealthyMocks();
    const leakedDsn = `postgres://admin:${SECRET_DB_PASS}@db.internal:5432/acf`;
    const leakedBearer = "Bearer sk-proj-supersecretkeyvalue1234567890abcdef";
    const failingDataSource = {
      migrations: [{ name: "MigrationA1790000000446" }],
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM "executors"')) {
          throw new Error(`Connection failed for ${leakedDsn}`);
        }
        if (sql.includes('FROM "mcp_client_servers"')) {
          throw new Error(`Upstream auth error: ${leakedBearer}`);
        }
        if (sql.includes('FROM "migrations"')) {
          return [
            { timestamp: 1790000000446, name: "MigrationA1790000000446" },
          ];
        }
        if (sql.includes('FROM "system_configs"')) {
          return [];
        }
        if (sql.includes('FROM "event_outbox"')) {
          return [{ pending: 0 }];
        }
        return [{ count: 0 }];
      }),
    } as unknown as DataSource;

    const svc = new ConfigDriftService(
      failingDataSource,
      makeConfigMock(),
      healthService,
      leaderGate,
    );

    const report = await svc.getLiveReport(now);
    expect(report.degradedSources).toEqual(
      expect.arrayContaining(["executors", "mcp_servers"]),
    );
    expect(report.severity).not.toBe("clean");

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(SECRET_DB_PASS);
    expect(serialized).not.toContain("sk-proj-supersecretkeyvalue");
    expect(serialized).toContain("[REDACTED");
  });

  it("compareSnapshots compares pasted baseline vs live when current is omitted and rejects invalid input", async () => {
    const { now, dataSource, healthService, leaderGate, taskQueue } =
      makeHealthyMocks();
    const svc = new ConfigDriftService(
      dataSource,
      makeConfigMock(),
      healthService,
      leaderGate,
      taskQueue,
    );

    const liveReport = await svc.getLiveReport(now);
    const sameResult = await svc.compareSnapshots(
      {
        baseline: liveReport as unknown as Record<string, unknown>,
        baselineLabel: "saved-baseline",
      },
      now,
    );

    expect(sameResult.comparedAgainstLive).toBe(true);
    expect(sameResult.baselineLabel).toBe("saved-baseline");
    expect(sameResult.currentLabel).toBe("live");
    expect(sameResult.severity).toBe("clean");
    expect(sameResult.fingerprintChanged).toBe(false);

    await expect(svc.compareSnapshots({ baseline: {} })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    await expect(
      svc.compareSnapshots({
        baseline: liveReport as unknown as Record<string, unknown>,
        current: { invalid: true },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe("ConfigDriftController — authz & route metadata invariants", () => {
  it("enforces @UseGuards(JwtAuthGuard) + @Roles(UserRole.ADMIN), zero @Public, zero @WriteGuard, and static routes", () => {
    expect(Reflect.getMetadata(PATH_METADATA, ConfigDriftController)).toBe(
      "health/config-drift",
    );
    expect(Reflect.getMetadata(ROLES_KEY, ConfigDriftController)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, ConfigDriftController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, ConfigDriftController),
    ).toBeUndefined();

    const guards = Reflect.getMetadata(GUARDS_METADATA, ConfigDriftController);
    expect(guards).toEqual([JwtAuthGuard]);

    const reportHandler = ConfigDriftController.prototype.getReport;
    expect(Reflect.getMetadata(PATH_METADATA, reportHandler)).toBe("report");
    expect(Reflect.getMetadata(METHOD_METADATA, reportHandler)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, reportHandler)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, reportHandler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, reportHandler)).toBeUndefined();

    const compareHandler = ConfigDriftController.prototype.compare;
    expect(Reflect.getMetadata(PATH_METADATA, compareHandler)).toBe("compare");
    expect(Reflect.getMetadata(METHOD_METADATA, compareHandler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, compareHandler)).toBe(
      HttpStatus.OK,
    );
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, compareHandler),
    ).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, compareHandler)).toBeUndefined();
  });
});
