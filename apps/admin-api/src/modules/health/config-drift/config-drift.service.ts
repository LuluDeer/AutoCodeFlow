import * as os from "node:os";
import { InjectQueue } from "@nestjs/bullmq";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import type { Queue } from "bullmq";
import type { DataSource } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { HealthService } from "../health.service";
import {
  collectCronLeaderLock,
  collectExecutorsSnapshot,
  collectMcpServersSnapshot,
  collectMigrationsSnapshot,
  collectOutboxAndDeadLetters,
  collectQueueAndProbes,
  collectSystemConfigKeyShape,
  resolveExpectedProtocolVersion,
  toNullableInt,
  type RecordDegradedFn,
} from "./config-drift.collectors";
import {
  CONFIG_DRIFT_SCHEMA_VERSION,
  DEFAULT_EXECUTOR_HEARTBEAT_STALE_MS,
  type ConfigDriftConfigShape,
  type ConfigDriftCronQueueSnapshot,
  type ConfigDriftMcpServersSnapshot,
  type ConfigDriftMigrationsSnapshot,
  type ConfigDriftSecurityPosture,
  type ConfigDriftSnapshot,
} from "./config-drift.types";
import {
  analyzeControlPlaneDrift,
  compareConfigSnapshots,
  computeReplicaId,
  evaluateJwtSecretStrength,
  normalizeConfigShape,
  parseDriftSnapshotInput,
  scrubDriftText,
} from "./config-drift.util";
import type {
  CompareConfigDriftDto,
  ConfigDriftCompareResponseDto,
  ConfigDriftReportDto,
} from "./dto/config-drift.dto";

/**
 * Control-Plane Config Drift & Multi-Replica / Executor Skew Auditor Service.
 *
 * Strictly read-only, zero DB migration, fail-open per source, and zero raw
 * secret exposure (all errors scrubbed via `sanitizeSecrets` through
 * `scrubDriftText`).
 */
@Injectable()
export class ConfigDriftService {
  private readonly logger = new Logger(ConfigDriftService.name);

  constructor(
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    private readonly healthService?: HealthService,
    @Optional()
    private readonly leaderGate?: LeaderGateService,
    @Optional()
    @InjectQueue("task-queue")
    private readonly taskQueue?: Queue,
  ) {}

  /** Live fail-open multi-source drift report across all 6 dimensions. */
  async getLiveReport(now: Date = new Date()): Promise<ConfigDriftReportDto> {
    const { snapshot, degradedSources } = await this.collectLiveSnapshot(now);
    return analyzeControlPlaneDrift(snapshot, {
      degradedSources,
      generatedAt: now.toISOString(),
    });
  }

  /**
   * Compare two pasted/saved config-drift snapshots (`baseline` vs `current`),
   * or compare `baseline` against live control-plane state when `current` is omitted.
   */
  async compareSnapshots(
    dto: CompareConfigDriftDto,
    now: Date = new Date(),
  ): Promise<ConfigDriftCompareResponseDto> {
    const parsedBaseline = parseDriftSnapshotInput(dto?.baseline);
    if (!parsedBaseline.ok || !parsedBaseline.snapshot) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Invalid baseline snapshot: ${parsedBaseline.error ?? "malformed payload"}`,
      });
    }

    const comparedAt = now.toISOString();

    if (dto?.current !== undefined && dto.current !== null) {
      const parsedCurrent = parseDriftSnapshotInput(dto.current);
      if (!parsedCurrent.ok || !parsedCurrent.snapshot) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Invalid current snapshot: ${parsedCurrent.error ?? "malformed payload"}`,
        });
      }

      return compareConfigSnapshots(
        parsedBaseline.snapshot,
        parsedCurrent.snapshot,
        {
          comparedAt,
          comparedAgainstLive: false,
          baselineLabel: dto.baselineLabel,
          currentLabel: dto.currentLabel,
          baselineGeneratedAt: parsedBaseline.generatedAt,
          currentGeneratedAt: parsedCurrent.generatedAt ?? comparedAt,
        },
      );
    }

    const live = await this.collectLiveSnapshot(now);
    return compareConfigSnapshots(parsedBaseline.snapshot, live.snapshot, {
      comparedAt,
      comparedAgainstLive: true,
      baselineLabel: dto.baselineLabel,
      currentLabel: dto.currentLabel ?? "live",
      baselineGeneratedAt: parsedBaseline.generatedAt,
      currentGeneratedAt: comparedAt,
      currentDegradedSources: live.degradedSources,
    });
  }

  private async collectLiveSnapshot(now: Date): Promise<{
    snapshot: ConfigDriftSnapshot;
    degradedSources: Record<string, string>;
  }> {
    const degradedSources: Record<string, string> = {};
    const recordDegraded: RecordDegradedFn = (source, err) => {
      const raw = err instanceof Error ? err.message : String(err);
      const safe = scrubDriftText(raw || "source unavailable", 180);
      degradedSources[source] = safe;
      this.logger.warn(`Config drift source "${source}" degraded: ${safe}`);
    };

    const expectedProtocolVersion = resolveExpectedProtocolVersion();
    const nodeEnv = this.readString("app.nodeEnv", "development");
    const replicaId = computeReplicaId(
      this.readString("app.hostname", os.hostname()),
      process.pid,
    );
    const heartbeatInterval = this.readInt(
      "executor.heartbeatInterval",
      30_000,
    );
    const heartbeatMultiplier = this.readInt(
      "executor.heartbeatTimeoutMultiplier",
      3,
    );
    const heartbeatStaleThresholdMs = Math.max(
      10_000,
      heartbeatInterval * heartbeatMultiplier ||
        DEFAULT_EXECUTOR_HEARTBEAT_STALE_MS,
    );
    const minRuntimeVersion =
      this.readString("executor.minVersion", "").trim() || null;

    const [
      executors,
      migrations,
      mcpServers,
      systemConfigSummary,
      queueAndHealth,
      outboxAndDeadLetters,
      cronLeaderLock,
    ] = await Promise.all([
      collectExecutorsSnapshot({
        dataSource: this.dataSource,
        now,
        expectedProtocolVersion,
        minRuntimeVersion,
        heartbeatStaleThresholdMs,
        recordDegraded,
      }),
      collectMigrationsSnapshot({
        dataSource: this.dataSource,
        recordDegraded,
      }),
      collectMcpServersSnapshot({
        dataSource: this.dataSource,
        now,
        recordDegraded,
      }),
      collectSystemConfigKeyShape({
        dataSource: this.dataSource,
        recordDegraded,
      }),
      collectQueueAndProbes({
        healthService: this.healthService,
        taskQueue: this.taskQueue,
        recordDegraded,
      }),
      collectOutboxAndDeadLetters({
        dataSource: this.dataSource,
        recordDegraded,
      }),
      collectCronLeaderLock({
        taskQueue: this.taskQueue,
        recordDegraded,
      }),
    ]);

    const enabledMcpPrivateNetworkCount = mcpServers.servers.filter(
      (s) => s.enabled && s.allowPrivateNetwork,
    ).length;

    const securityPosture = this.evaluateRuntimeSecurityPosture(
      enabledMcpPrivateNetworkCount,
      recordDegraded,
    );

    const executorDeadLettersTotal = executors.nodes.reduce(
      (sum, node) =>
        sum +
        (typeof node.deadLetterCount === "number" && node.deadLetterCount > 0
          ? node.deadLetterCount
          : 0),
      0,
    );

    const cronAndQueue: ConfigDriftCronQueueSnapshot = {
      cronLeaderWired: Boolean(this.leaderGate),
      isCronLeader: this.leaderGate ? this.leaderGate.isLeader === true : false,
      cronLeaderLockPresent: cronLeaderLock.present,
      cronLeaderLockTtlMs: cronLeaderLock.ttlMs,
      redisHealthy: queueAndHealth.redisHealthy,
      schedulerHealthy: queueAndHealth.schedulerHealthy,
      queueWaiting: queueAndHealth.waiting,
      queueActive: queueAndHealth.active,
      queueDelayed: queueAndHealth.delayed,
      queueFailed: queueAndHealth.failed,
      queueWaitingMax: this.readInt("health.queueWaitingMax", 1_000),
      queueDelayedMax: this.readInt("health.queueDelayedMax", 500),
      queueFailedMax: this.readInt("health.queueFailedMax", 100),
      outboxPending: outboxAndDeadLetters.outboxPending,
      outboxDeadLetters: outboxAndDeadLetters.outboxDeadLetters,
      subscriptionDeadLetters: outboxAndDeadLetters.subscriptionDeadLetters,
      executorDeadLettersTotal,
    };

    const configShape = this.buildConfigShape({
      nodeEnv,
      securityPosture,
      expectedProtocolVersion,
      migrations,
      systemConfigKeyCount: systemConfigSummary.keyCount,
      systemConfigKeysSha256: systemConfigSummary.keysSha256,
      mcpServers,
    });

    return {
      snapshot: {
        schemaVersion: CONFIG_DRIFT_SCHEMA_VERSION,
        capturedAt: now.toISOString(),
        replicaId,
        nodeEnv,
        executors,
        migrations,
        mcpServers,
        cronAndQueue,
        securityPosture,
        configShape,
      },
      degradedSources,
    };
  }

  private evaluateRuntimeSecurityPosture(
    enabledMcpPrivateNetworkCount: number,
    recordDegraded: RecordDegradedFn,
  ): ConfigDriftSecurityPosture {
    const cfg = this.configService;
    if (!cfg) {
      recordDegraded("config_service", "ConfigService not wired");
      return {
        jwtSecretStrong: false,
        metricsAuthEnabled: false,
        ssrfStrict: false,
        allowPrivateNetworkDisabled: false,
        corsRestricted: false,
        secretsEncryptionConfigured: false,
        dbSynchronizeDisabled: true,
      };
    }

    const jwtSecretStrong = evaluateJwtSecretStrength(
      cfg.get<string>("jwt.secret"),
      cfg.get<string>("jwt.refreshSecret"),
    );

    const prometheusEnabled =
      cfg.get<boolean>("metrics.prometheus.enabled") !== false;
    const scraperToken = (
      cfg.get<string>("database.metricsScraperToken") ?? ""
    ).trim();
    const metricsAuthEnabled = !prometheusEnabled || scraperToken.length >= 16;

    const anyPrivateNetworkEnabled =
      cfg.get<boolean>("ai.allowPrivateNetwork") === true ||
      cfg.get<boolean>("notification.allowPrivateNetwork") === true ||
      cfg.get<boolean>("eventWebhook.allowPrivateNetwork") === true ||
      cfg.get<boolean>("oidc.allowPrivateNetwork") === true ||
      cfg.get<boolean>("executor.allowPrivateNetwork") === true ||
      cfg.get<string>("EXECUTOR_ALLOW_PRIVATE_NETWORK") === "true" ||
      cfg.get<string>("A2A_CALLBACK_ALLOW_PRIVATE") === "true" ||
      cfg.get<string>("REGISTRY_ALLOW_PRIVATE_NETWORK") === "true";

    const allowPrivateNetworkDisabled = !anyPrivateNetworkEnabled;
    const ssrfStrict =
      allowPrivateNetworkDisabled && enabledMcpPrivateNetworkCount === 0;

    const corsOrigins = cfg.get<string[]>("cors.allowedOrigins") ?? [];
    const allowLoopbackCors = cfg.get<string>("ALLOW_LOOPBACK_CORS") === "true";
    const hasWildcard = corsOrigins.some((o) => o.trim() === "*");
    const hasLoopback = corsOrigins.some(
      (o) => o.includes("localhost") || o.includes("127.0.0.1"),
    );
    const isProd =
      (cfg.get<string>("app.nodeEnv") ?? "").toLowerCase() === "production";
    const corsRestricted =
      Array.isArray(corsOrigins) &&
      corsOrigins.length > 0 &&
      !hasWildcard &&
      !allowLoopbackCors &&
      !(isProd && hasLoopback);

    return {
      jwtSecretStrong,
      metricsAuthEnabled,
      ssrfStrict,
      allowPrivateNetworkDisabled,
      corsRestricted,
      secretsEncryptionConfigured:
        (cfg.get<string>("secrets.key") ?? "").trim().length > 0,
      dbSynchronizeDisabled: cfg.get<boolean>("database.synchronize") !== true,
    };
  }

  private buildConfigShape(input: {
    nodeEnv: string;
    securityPosture: ConfigDriftSecurityPosture;
    expectedProtocolVersion: number;
    migrations: ConfigDriftMigrationsSnapshot;
    systemConfigKeyCount: number;
    systemConfigKeysSha256: string;
    mcpServers: ConfigDriftMcpServersSnapshot;
  }): ConfigDriftConfigShape {
    const cfg = this.configService;
    const sentinelHosts = cfg?.get<unknown[]>("redis.sentinelHosts");
    const clusterNodes = cfg?.get<unknown[]>("redis.clusterNodes");
    const redisTopology: "standalone" | "sentinel" | "cluster" =
      Array.isArray(clusterNodes) && clusterNodes.length > 0
        ? "cluster"
        : Array.isArray(sentinelHosts) && sentinelHosts.length > 0
          ? "sentinel"
          : "standalone";
    const corsOrigins = cfg?.get<string[]>("cors.allowedOrigins") ?? [];

    return normalizeConfigShape({
      nodeEnv: input.nodeEnv,
      logLevel: this.readString("app.logLevel", "info"),
      trustProxy: cfg?.get<boolean>("app.trustProxy") === true,
      dbPoolSize: toNullableInt(cfg?.get<number>("database.poolSize")),
      dbHasReadReplica:
        (cfg?.get<string>("database.readReplicaUrl") ?? "").trim().length > 0,
      dbSynchronize: cfg?.get<boolean>("database.synchronize") === true,
      redisTopology,
      redisTls: cfg?.get<boolean>("redis.tls") === true,
      throttleEnabled: cfg?.get<boolean>("throttle.enabled") !== false,
      prometheusEnabled:
        cfg?.get<boolean>("metrics.prometheus.enabled") !== false,
      logStorageDriver: this.readString("logStorage.driver", "db"),
      sodSelfApproval: this.readString("sod.selfApproval", "enforce"),
      corsOriginCount: Array.isArray(corsOrigins) ? corsOrigins.length : 0,
      securityPosture: input.securityPosture,
      executorMinVersion:
        this.readString("executor.minVersion", "").trim() || null,
      expectedProtocolVersion: input.expectedProtocolVersion,
      expectedMigrationCount: input.migrations.expectedCount,
      expectedLatestMigrationTimestamp:
        input.migrations.expectedLatestTimestamp,
      systemConfigKeyCount: input.systemConfigKeyCount,
      systemConfigKeysSha256: input.systemConfigKeysSha256,
      enabledMcpServerNames: input.mcpServers.servers
        .filter((s) => s.enabled)
        .map((s) => s.name),
    });
  }

  private readString(key: string, fallback: string): string {
    const val = this.configService?.get<string>(key);
    return typeof val === "string" && val.length > 0 ? val : fallback;
  }

  private readInt(key: string, fallback: number): number {
    const val = this.configService?.get<number>(key);
    if (typeof val === "number" && Number.isFinite(val)) {
      return Math.trunc(val);
    }
    return fallback;
  }
}
