import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AI_PURPOSES } from "../../ai/ai-providers";
import { AuditService } from "../../audit/audit.service";
import {
  parseAiRegistry,
  type KeyStateRow,
  type SystemConfigRow,
} from "../doctor-ai.helper";
import { ControlPlaneDoctorService } from "../doctor.service";
import {
  classifySecretsKeyFormat,
  redactUrlToOrigin,
  sanitizeDoctorText,
} from "../doctor.util";
import { HealthService } from "../health.service";
import {
  DiagnosticAliasRedactor,
  computeBundleSha256,
  sha256Hex,
  sortKeysDeep,
} from "./diagnostic-alias-redactor.util";
import {
  DEFAULT_MAX_ITEMS_PER_SECTION,
  DIAGNOSTIC_BUNDLE_FORMAT,
  MAX_ITEMS_PER_SECTION_LIMIT,
  MIN_MAX_ITEMS_PER_SECTION,
  type DiagnosticBundleArchiveDto,
  type DiagnosticBundleFileDto,
  type DiagnosticBundleFilePath,
  type ExportDiagnosticBundleDto,
  type ValidateEgressProxyDto,
  type ValidateEgressProxyResponseDto,
} from "./dto/diagnostic-bundle.dto";
import { validateEgressProxyConfig } from "./egress-proxy-validator.util";

export const DIAGNOSTIC_BUNDLE_EXPORT_AUDIT_ACTION =
  "health.diagnostic_bundle.export";
export const DIAGNOSTIC_BUNDLE_AUDIT_RESOURCE = "health_diagnostic_bundle";

const DAY_MS = 24 * 60 * 60 * 1_000;
const SECRET_CONFIG_KEY_RE =
  /(?:apiKey|apiKeys|secret|password|passwd|token|credential|privateKey)/i;

export interface DiagnosticBundleActor {
  id?: number;
  username?: string;
}

interface SystemConfigPreviewRow {
  key: string;
  isSecret: boolean;
  configured: boolean;
  safePreview: string | null;
}

interface ExecutorSnapshotRow {
  id: string;
  appName: string | null;
  address: string | null;
  status: string | null;
  offlineReason: string | null;
  dispatchMode: string | null;
  groupName: string | null;
  runningTaskCount: number | null;
  maxConcurrentTasks: number | null;
  deadLetterCount: number | null;
  cpuUsage: number | null;
  memUsage: number | null;
  diskUsage: number | null;
  lastHeartbeat: Date | string | null;
}

interface ExecutionStatusCountRow {
  status: string | null;
  count: number | string;
}

interface McpServerHealthRow {
  id: string;
  name: string;
  enabled: boolean;
  allowPrivateNetwork: boolean;
  status: string;
  lastError: string | null;
  credentialId: string | null;
}

function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as {
    code?: unknown;
    message?: unknown;
    driverError?: { code?: unknown; message?: unknown };
  };
  if (candidate.code === "42P01" || candidate.driverError?.code === "42P01") {
    return true;
  }
  const msg = `${typeof candidate.message === "string" ? candidate.message : ""} ${typeof candidate.driverError?.message === "string" ? candidate.driverError.message : ""}`;
  return (
    /relation\s+["']?[^"']+["']?\s+does not exist/i.test(msg) ||
    /undefined_table/i.test(msg) ||
    /no such table/i.test(msg)
  );
}

function clampMaxItems(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_MAX_ITEMS_PER_SECTION;
  }
  return Math.min(
    MAX_ITEMS_PER_SECTION_LIMIT,
    Math.max(MIN_MAX_ITEMS_PER_SECTION, Math.trunc(raw)),
  );
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function toInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function extractPasswordFromDsn(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.password ? decodeURIComponent(parsed.password) : null;
  } catch {
    return null;
  }
}

/**
 * Redacted Diagnostic Archive builder & Pre-Deploy Egress Proxy Validator.
 *
 * Design invariants:
 * - Zero DB writes during export (strictly read-only SELECTs + in-memory probes;
 *   only metadata-only audit log written to `AuditService`).
 * - Single shared `DiagnosticAliasRedactor` across all bundle files guarantees
 *   identical secrets, IPs, internal hostnames, and emails map to the exact same
 *   alias (`[SECRET_01]`, `[IP_01]`, `[HOST_01]`, `[EMAIL_01]`) across every file.
 * - Fail-open cleanly when `ControlPlaneDoctorService`, `HealthService`,
 *   `DataSource`, Redis, or individual tables are unavailable.
 */
@Injectable()
export class DiagnosticBundleService {
  private readonly logger = new Logger(DiagnosticBundleService.name);

  constructor(
    @Optional()
    private readonly doctorService?: ControlPlaneDoctorService,
    @Optional()
    private readonly healthService?: HealthService,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    private readonly auditService?: AuditService,
  ) {}

  async exportBundle(
    dto?: ExportDiagnosticBundleDto,
    actor?: DiagnosticBundleActor,
  ): Promise<DiagnosticBundleArchiveDto> {
    const now = new Date();
    const generatedAt = now.toISOString();
    const maxItems = clampMaxItems(dto?.maxItemsPerSection);

    const redactor = new DiagnosticAliasRedactor();
    this.preRegisterKnownSecretsAndHosts(redactor, dto?.extraRedactSecrets);

    // Collect all 4 data sections independently (fail-open per section).
    const [rawDoctorReport, rawConfigShape, rawQueueExecutors, rawProviderMcp] =
      await Promise.all([
        this.collectDoctorReport(dto?.checks),
        this.collectConfigShape(maxItems),
        this.collectQueueExecutorsSnapshot(now, maxItems),
        this.collectProviderMcpHealth(maxItems),
      ]);

    // Redact sequentially through the single shared redactor in deterministic file order.
    const dataEntries: Array<{
      path: Exclude<DiagnosticBundleFilePath, "manifest.json">;
      raw: Record<string, unknown>;
    }> = [
      { path: "doctor-report.json", raw: rawDoctorReport },
      { path: "config-shape.json", raw: rawConfigShape },
      { path: "queue-executors-snapshot.json", raw: rawQueueExecutors },
      { path: "provider-mcp-health.json", raw: rawProviderMcp },
    ];

    const dataFiles: DiagnosticBundleFileDto[] = dataEntries.map((entry) => {
      const redacted = redactor.redactValue(entry.raw);
      return this.buildFileEntry(entry.path, redacted);
    });

    const aliasStats = redactor.getRedactionStats();

    const manifestContent: Record<string, unknown> = {
      format: DIAGNOSTIC_BUNDLE_FORMAT,
      generatedAt,
      aliasStats,
      files: dataFiles.map((file) => ({
        path: file.path,
        sha256: file.sha256,
        bytes: file.bytes,
      })),
    };
    const manifestFile = this.buildFileEntry("manifest.json", manifestContent);

    const files: DiagnosticBundleFileDto[] = [...dataFiles, manifestFile];
    const bundleSha256 = computeBundleSha256(files);

    const archive: DiagnosticBundleArchiveDto = {
      format: DIAGNOSTIC_BUNDLE_FORMAT,
      generatedAt,
      aliasStats,
      files,
      bundleSha256,
    };

    await this.writeExportAudit(archive, actor);
    return archive;
  }

  validateProxy(dto: ValidateEgressProxyDto): ValidateEgressProxyResponseDto {
    return validateEgressProxyConfig({
      proxyUrl: dto.proxyUrl,
      allowedUrls: dto.allowedUrls,
      deniedUrls: dto.deniedUrls,
      customCaPem: dto.customCaPem,
      allowPrivateNetwork: dto.allowPrivateNetwork,
      noProxyHosts: dto.noProxyHosts,
    });
  }

  private buildFileEntry(
    path: DiagnosticBundleFilePath,
    content: Record<string, unknown>,
  ): DiagnosticBundleFileDto {
    const sorted = sortKeysDeep(content);
    const serialized = JSON.stringify(sorted);
    return {
      path,
      sha256: sha256Hex(serialized),
      bytes: Buffer.byteLength(serialized, "utf8"),
      content: sorted,
    };
  }

  private preRegisterKnownSecretsAndHosts(
    redactor: DiagnosticAliasRedactor,
    extraSecrets?: readonly string[],
  ): void {
    if (extraSecrets && extraSecrets.length > 0) {
      redactor.registerSecrets(extraSecrets);
    }

    if (!this.configService) return;

    const secretConfigPaths = [
      "secrets.key",
      "database.password",
      "database.metricsScraperToken",
      "redis.password",
      "jwt.secret",
      "jwt.refreshSecret",
      "executor.secret",
      "executor.sharedToken",
      "ai.openaiApiKey",
      "ai.qwenApiKey",
      "ai.mediaUrlSecret",
    ];
    for (const cfgPath of secretConfigPaths) {
      const value = this.configService.get<string>(cfgPath);
      if (typeof value === "string" && value.trim().length > 0) {
        redactor.registerSecret(value);
      }
    }

    const replicaUrl = this.configService.get<string>(
      "database.readReplicaUrl",
    );
    const replicaPass = extractPasswordFromDsn(replicaUrl);
    if (replicaPass) {
      redactor.registerSecret(replicaPass);
    }

    const hostConfigPaths = ["database.host", "redis.host", "app.hostname"];
    for (const cfgPath of hostConfigPaths) {
      const host = this.configService.get<string>(cfgPath);
      if (typeof host === "string" && host.trim().length > 0) {
        redactor.registerHost(host);
      }
    }
  }

  private async collectDoctorReport(
    checks?: readonly string[],
  ): Promise<Record<string, unknown>> {
    if (!this.doctorService) {
      return {
        available: false,
        degradedReason: "ControlPlaneDoctorService not wired",
        checks: [],
      };
    }

    try {
      const report = await this.doctorService.runDoctor({ checks });
      return {
        available: true,
        ...report,
      };
    } catch (err: unknown) {
      // Preserve explicit 400 validation errors (e.g. invalid check IDs).
      if (err instanceof BadRequestException) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Diagnostic bundle doctor report degraded: ${sanitizeDoctorText(message, 200)}`,
      );
      return {
        available: false,
        degradedReason: message || "doctor execution failed",
        checks: [],
      };
    }
  }

  private async collectConfigShape(
    maxItems: number,
  ): Promise<Record<string, unknown>> {
    const cfg = this.configService;
    const rawSecretsKey = (cfg?.get<string>("secrets.key") ?? "").trim();
    const sentinelHosts = cfg?.get<Array<{ host: string; port: number }>>(
      "redis.sentinelHosts",
    );
    const clusterNodes =
      cfg?.get<Array<{ host: string; port: number }>>("redis.clusterNodes");
    const corsOrigins = cfg?.get<string[]>("cors.allowedOrigins") ?? [];

    const redisTopology =
      Array.isArray(clusterNodes) && clusterNodes.length > 0
        ? "cluster"
        : Array.isArray(sentinelHosts) && sentinelHosts.length > 0
          ? "sentinel"
          : "standalone";

    const systemConfigSnapshot = await this.collectSystemConfigKeys(maxItems);

    return {
      configServiceAvailable: Boolean(cfg),
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        uptimeSec: Math.floor(process.uptime()),
        nodeEnv: cfg?.get<string>("app.nodeEnv") ?? "unknown",
        logLevel: cfg?.get<string>("app.logLevel") ?? "unknown",
        trustProxy: cfg?.get<boolean>("app.trustProxy") === true,
        hostname: cfg?.get<string>("app.hostname") || null,
      },
      encryption: {
        configured: rawSecretsKey.length > 0,
        keyFormat: classifySecretsKeyFormat(rawSecretsKey),
      },
      database: {
        host: cfg?.get<string>("database.host") ?? null,
        port: cfg?.get<number>("database.port") ?? null,
        poolSize: cfg?.get<number>("database.poolSize") ?? null,
        synchronize: cfg?.get<boolean>("database.synchronize") === true,
        slowQueryMs: cfg?.get<number>("database.slowQueryMs") ?? null,
        hasReadReplica: Boolean(
          (cfg?.get<string>("database.readReplicaUrl") ?? "").trim(),
        ),
        passwordConfigured: Boolean(
          (cfg?.get<string>("database.password") ?? "").trim(),
        ),
      },
      redis: {
        host: cfg?.get<string>("redis.host") ?? null,
        port: cfg?.get<number>("redis.port") ?? null,
        db: cfg?.get<number>("redis.db") ?? 0,
        tls: cfg?.get<boolean>("redis.tls") === true,
        tlsRejectUnauthorized:
          cfg?.get<boolean>("redis.tlsRejectUnauthorized") !== false,
        passwordConfigured: Boolean(
          (cfg?.get<string>("redis.password") ?? "").trim(),
        ),
        topology: redisTopology,
        sentinelCount: Array.isArray(sentinelHosts) ? sentinelHosts.length : 0,
        clusterNodeCount: Array.isArray(clusterNodes) ? clusterNodes.length : 0,
      },
      networkPolicy: {
        aiAllowPrivateNetwork:
          cfg?.get<boolean>("ai.allowPrivateNetwork") === true,
        notificationAllowPrivateNetwork:
          cfg?.get<boolean>("notification.allowPrivateNetwork") === true,
        executorAllowPrivateNetwork:
          cfg?.get<boolean>("executor.allowPrivateNetwork") === true,
        oidcAllowPrivateNetwork:
          cfg?.get<boolean>("oidc.allowPrivateNetwork") === true,
        corsAllowedOriginsCount: Array.isArray(corsOrigins)
          ? corsOrigins.length
          : 0,
        corsAllowedOrigins: Array.isArray(corsOrigins)
          ? corsOrigins.slice(0, 20).map((origin) => redactUrlToOrigin(origin))
          : [],
      },
      ai: {
        globalProvider: cfg?.get<string>("ai.provider") ?? "disabled",
        openaiModel: cfg?.get<string>("ai.openaiModel") ?? null,
        qwenModel: cfg?.get<string>("ai.qwenModel") ?? null,
        ollamaModel: cfg?.get<string>("ai.ollamaModel") ?? null,
        ollamaHost: cfg?.get<string>("ai.ollamaHost") ?? null,
        qwenBaseUrl: redactUrlToOrigin(cfg?.get<string>("ai.qwenBaseUrl")),
        openaiKeyConfigured: Boolean(
          (cfg?.get<string>("ai.openaiApiKey") ?? "").trim(),
        ),
        qwenKeyConfigured: Boolean(
          (cfg?.get<string>("ai.qwenApiKey") ?? "").trim(),
        ),
      },
      systemConfigs: systemConfigSnapshot,
    };
  }

  private async collectSystemConfigKeys(
    maxItems: number,
  ): Promise<Record<string, unknown>> {
    if (!this.dataSource) {
      return {
        available: false,
        degradedReason: "DataSource not wired",
        items: [],
      };
    }

    try {
      const rows = await this.dataSource.query<SystemConfigPreviewRow[]>(
        `SELECT
           "key",
           "isSecret",
           ("value" IS NOT NULL AND TRIM("value") <> '') AS "configured",
           CASE WHEN "isSecret" THEN NULL ELSE LEFT("value", 256) END AS "safePreview"
         FROM "system_configs"
         ORDER BY "key" ASC
         LIMIT $1`,
        [maxItems],
      );

      const items = (rows ?? []).map((row) => {
        const treatAsSecret =
          row.isSecret === true || SECRET_CONFIG_KEY_RE.test(row.key ?? "");
        return {
          key: row.key,
          isSecret: treatAsSecret,
          configured: Boolean(row.configured),
          valueShape: treatAsSecret
            ? "redacted_secret"
            : row.safePreview
              ? row.safePreview
              : null,
        };
      });

      return {
        available: true,
        boundedLimit: maxItems,
        count: items.length,
        items,
      };
    } catch (err: unknown) {
      return {
        available: false,
        degradedReason: isMissingTableError(err)
          ? "table system_configs not migrated"
          : err instanceof Error
            ? err.message
            : String(err),
        items: [],
      };
    }
  }

  private async collectQueueExecutorsSnapshot(
    now: Date,
    maxItems: number,
  ): Promise<Record<string, unknown>> {
    const probes = await this.collectHealthProbes();
    const [executorsSection, recentExecutionsSection] = await Promise.all([
      this.collectExecutorsRows(maxItems),
      this.collectRecentExecutionCounts(now),
    ]);

    return {
      probes,
      executors: executorsSection,
      recentExecutions24h: recentExecutionsSection,
    };
  }

  private async collectHealthProbes(): Promise<Record<string, unknown>> {
    if (!this.healthService) {
      return {
        available: false,
        degradedReason: "HealthService not wired",
      };
    }

    const isolate = async <T>(
      name: string,
      fn: () => Promise<T> | T,
    ): Promise<Record<string, unknown>> => {
      try {
        const res = await fn();
        return {
          available: true,
          ...(res as Record<string, unknown>),
        };
      } catch (err: unknown) {
        return {
          available: false,
          status: "unhealthy",
          details: `${name} probe failed: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    };

    const [database, redis, queue, executors, tasks, scheduler, disk, memory] =
      await Promise.all([
        isolate("database", () => this.healthService!.checkDatabase()),
        isolate("redis", () => this.healthService!.checkRedis()),
        isolate("queue", () => this.healthService!.checkQueue()),
        isolate("executors", () => this.healthService!.checkExecutors()),
        isolate("tasks", () => this.healthService!.checkTasks()),
        isolate("scheduler", () => this.healthService!.checkScheduler()),
        isolate("disk", () => this.healthService!.checkDisk()),
        isolate("memory", () => this.healthService!.checkMemory()),
      ]);

    return {
      available: true,
      database,
      redis,
      queue,
      executors,
      tasks,
      scheduler,
      disk,
      memory,
    };
  }

  private async collectExecutorsRows(
    maxItems: number,
  ): Promise<Record<string, unknown>> {
    if (!this.dataSource) {
      return {
        available: false,
        degradedReason: "DataSource not wired",
        items: [],
      };
    }

    try {
      const rows = await this.dataSource.query<ExecutorSnapshotRow[]>(
        `SELECT
           "id",
           "appName",
           "address",
           "status",
           "offlineReason",
           "dispatchMode",
           "groupName",
           "runningTaskCount",
           "maxConcurrentTasks",
           "deadLetterCount",
           "cpuUsage",
           "memUsage",
           "diskUsage",
           "lastHeartbeat"
         FROM "executors"
         ORDER BY "status" ASC, "lastHeartbeat" DESC NULLS LAST, "id" ASC
         LIMIT $1`,
        [maxItems],
      );

      const items = (rows ?? []).map((row) => ({
        id: row.id,
        appName: row.appName ?? null,
        address: row.address ?? null,
        status: row.status ?? "unknown",
        offlineReason: row.offlineReason ?? null,
        dispatchMode: row.dispatchMode ?? "push",
        groupName: row.groupName ?? null,
        runningTaskCount: toInt(row.runningTaskCount),
        maxConcurrentTasks:
          row.maxConcurrentTasks === null ||
          row.maxConcurrentTasks === undefined
            ? null
            : toInt(row.maxConcurrentTasks),
        deadLetterCount:
          row.deadLetterCount === null || row.deadLetterCount === undefined
            ? null
            : toInt(row.deadLetterCount),
        cpuUsage: typeof row.cpuUsage === "number" ? row.cpuUsage : null,
        memUsage: typeof row.memUsage === "number" ? row.memUsage : null,
        diskUsage: typeof row.diskUsage === "number" ? row.diskUsage : null,
        lastHeartbeat: toIsoOrNull(row.lastHeartbeat),
      }));

      const onlineCount = items.filter((e) => e.status === "online").length;
      const offlineCount = items.length - onlineCount;

      return {
        available: true,
        boundedLimit: maxItems,
        count: items.length,
        onlineCount,
        offlineCount,
        items,
      };
    } catch (err: unknown) {
      return {
        available: false,
        degradedReason: isMissingTableError(err)
          ? "table executors not migrated"
          : err instanceof Error
            ? err.message
            : String(err),
        items: [],
      };
    }
  }

  private async collectRecentExecutionCounts(
    now: Date,
  ): Promise<Record<string, unknown>> {
    if (!this.dataSource) {
      return {
        available: false,
        degradedReason: "DataSource not wired",
        byStatus: {},
      };
    }

    const since = new Date(now.getTime() - DAY_MS);
    try {
      const rows = await this.dataSource.query<ExecutionStatusCountRow[]>(
        `SELECT "status", COUNT(*)::int AS "count"
         FROM "task_executions"
         WHERE "createdAt" >= $1
         GROUP BY "status"
         ORDER BY "status" ASC`,
        [since],
      );

      const byStatus: Record<string, number> = {};
      let total = 0;
      for (const row of rows ?? []) {
        const key = (row.status ?? "unknown").trim() || "unknown";
        const count = toInt(row.count);
        byStatus[key] = count;
        total += count;
      }

      return {
        available: true,
        windowHours: 24,
        total,
        byStatus,
      };
    } catch (err: unknown) {
      return {
        available: false,
        degradedReason: isMissingTableError(err)
          ? "table task_executions not migrated"
          : err instanceof Error
            ? err.message
            : String(err),
        byStatus: {},
      };
    }
  }

  private async collectProviderMcpHealth(
    maxItems: number,
  ): Promise<Record<string, unknown>> {
    const [providersSection, keyStatesSection, mcpSection] = await Promise.all([
      this.collectAiProviderShapes(maxItems),
      this.collectKeyPoolStates(maxItems),
      this.collectMcpServersHealth(maxItems),
    ]);

    return {
      providers: providersSection,
      keyPoolStates: keyStatesSection,
      mcpServers: mcpSection,
    };
  }

  private async collectAiProviderShapes(
    maxItems: number,
  ): Promise<Record<string, unknown>> {
    if (!this.dataSource) {
      return {
        available: false,
        degradedReason: "DataSource not wired",
        items: [],
      };
    }

    try {
      const rows = await this.dataSource.query<SystemConfigRow[]>(
        `SELECT "key", "value", "isSecret"
         FROM "system_configs"
         WHERE "key" IN (
           'ai.provider',
           'ai.providers',
           'ai.provider.use.denied',
           'ai.openaiBaseUrl',
           'ai.openaiModel',
           'ai.openaiMaxTokens',
           'ai.qwenBaseUrl',
           'ai.qwenModel',
           'ai.qwenMaxTokens',
           'ai.qwenTimeoutMs',
           'ai.ollamaHost',
           'ai.ollamaModel',
           'ai.gateway.aliases'
         )
         OR "key" LIKE 'ai.routes.%'`,
      );

      const cfgMap = new Map<string, SystemConfigRow>();
      for (const row of rows ?? []) {
        if (row && typeof row.key === "string") {
          cfgMap.set(row.key, row);
        }
      }

      const readConfig = (
        map: Map<string, SystemConfigRow>,
        dbKey: string,
        envKey?: string,
        fallback = "",
      ): string => {
        const dbVal = map.get(dbKey)?.value;
        if (typeof dbVal === "string" && dbVal.trim().length > 0) {
          return dbVal.trim();
        }
        if (envKey && this.configService) {
          const envVal = this.configService.get<string | number>(envKey);
          if (
            envVal !== undefined &&
            envVal !== null &&
            String(envVal).trim()
          ) {
            return String(envVal).trim();
          }
        }
        return fallback;
      };

      const registry = parseAiRegistry(cfgMap, readConfig);
      const routes: Record<string, { provider: string; model: string }> = {};
      for (const purpose of AI_PURPOSES) {
        routes[purpose] = {
          provider: readConfig(
            cfgMap,
            `ai.routes.${purpose}.provider`,
          ).toLowerCase(),
          model: readConfig(cfgMap, `ai.routes.${purpose}.model`),
        };
      }

      const items = [...registry.entries]
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, maxItems)
        .map((entry) => ({
          id: entry.id,
          transport: entry.transport,
          enabled: entry.enabled,
          model: entry.model,
          maxTokens: entry.maxTokens,
          timeoutMs: entry.timeoutMs,
          supportsVideo: entry.supportsVideo,
          endpointOrigin: redactUrlToOrigin(entry.baseUrl),
          allowedModelsCount: entry.allowedModels?.length ?? 0,
          deniedModelsCount: entry.deniedModels?.length ?? 0,
        }));

      return {
        available: true,
        configuredFromJson: registry.configuredFromJson,
        globalProvider: registry.globalProvider,
        deniedProviderIds: registry.deniedProviderIds,
        parseErrorCount: registry.parseErrors.length,
        routes,
        count: items.length,
        items,
      };
    } catch (err: unknown) {
      return {
        available: false,
        degradedReason: isMissingTableError(err)
          ? "table system_configs not migrated"
          : err instanceof Error
            ? err.message
            : String(err),
        items: [],
      };
    }
  }

  private async collectKeyPoolStates(
    maxItems: number,
  ): Promise<Record<string, unknown>> {
    if (!this.dataSource) {
      return {
        available: false,
        degradedReason: "DataSource not wired",
        items: [],
      };
    }

    try {
      const rows = await this.dataSource.query<KeyStateRow[]>(
        `SELECT "providerId", "keyFingerprint", "cooldownUntil", "consecutiveFailures"
         FROM "ai_provider_key_states"
         ORDER BY "providerId" ASC, "keyFingerprint" ASC
         LIMIT $1`,
        [maxItems],
      );

      const items = (rows ?? []).map((row) => ({
        providerId: row.providerId,
        keyFingerprint: row.keyFingerprint,
        cooldownUntil: toIsoOrNull(row.cooldownUntil),
        consecutiveFailures: toInt(row.consecutiveFailures),
      }));

      return {
        available: true,
        boundedLimit: maxItems,
        count: items.length,
        items,
      };
    } catch (err: unknown) {
      return {
        available: false,
        degradedReason: isMissingTableError(err)
          ? "table ai_provider_key_states not migrated"
          : err instanceof Error
            ? err.message
            : String(err),
        items: [],
      };
    }
  }

  private async collectMcpServersHealth(
    maxItems: number,
  ): Promise<Record<string, unknown>> {
    if (!this.dataSource) {
      return {
        available: false,
        degradedReason: "DataSource not wired",
        items: [],
      };
    }

    try {
      // Never query `mcp_client_servers.url` or `user_credentials.payloadEnc`.
      const rows = await this.dataSource.query<McpServerHealthRow[]>(
        `SELECT
           "id",
           "name",
           "enabled",
           "allowPrivateNetwork",
           "status",
           "lastError",
           "credentialId"
         FROM "mcp_client_servers"
         ORDER BY "name" ASC, "id" ASC
         LIMIT $1`,
        [maxItems],
      );

      const items = (rows ?? []).map((row) => ({
        id: row.id,
        name: row.name,
        enabled: Boolean(row.enabled),
        allowPrivateNetwork: Boolean(row.allowPrivateNetwork),
        status: row.status ?? "unknown",
        hasCredential: Boolean(row.credentialId),
        lastError: row.lastError ?? null,
      }));

      return {
        available: true,
        boundedLimit: maxItems,
        count: items.length,
        items,
      };
    } catch (err: unknown) {
      return {
        available: false,
        degradedReason: isMissingTableError(err)
          ? "table mcp_client_servers not migrated"
          : err instanceof Error
            ? err.message
            : String(err),
        items: [],
      };
    }
  }

  private async writeExportAudit(
    archive: DiagnosticBundleArchiveDto,
    actor?: DiagnosticBundleActor,
  ): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.log({
        userId: actor?.id,
        username: actor?.username,
        action: "health.diagnostic_bundle.export",
        resource: DIAGNOSTIC_BUNDLE_AUDIT_RESOURCE,
        resourceId: "control-plane",
        result: "success",
        detail: {
          format: archive.format,
          generatedAt: archive.generatedAt,
          bundleSha256: archive.bundleSha256,
          fileCount: archive.files.length,
          aliasStats: archive.aliasStats,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${DIAGNOSTIC_BUNDLE_EXPORT_AUDIT_ACTION}: ${sanitizeDoctorText(
          err instanceof Error ? err.message : String(err),
          200,
        )}`,
      );
    }
  }
}
