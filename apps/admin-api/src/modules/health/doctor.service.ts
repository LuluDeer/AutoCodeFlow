import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AI_PURPOSES } from "../ai/ai-providers";
import { parseSecretsKey } from "../../common/utils/secret-crypto.util";
import { HealthService } from "./health.service";
import {
  type DoctorCheckId,
  type DoctorCheckItemDto,
  type DoctorReportDto,
} from "./dto/doctor.dto";
import {
  aggregateOverallState,
  classifySecretsKeyFormat,
  computeConfigFingerprint,
  countDoctorStates,
  parseRequestedChecks,
  redactUrlToOrigin,
  renderDoctorSummaryMarkdown,
  sanitizeDoctorText,
} from "./doctor.util";
import {
  evaluateKeyPoolsCheck,
  evaluateRouteCoverageCheck,
  parseAiRegistry,
  type DoctorCheckResultPayload,
  type KeyStateRow,
  type SystemConfigRow,
} from "./doctor-ai.helper";
import {
  evaluateCredentialsCheck,
  evaluateEncryptionCheck,
  evaluateInfraCheck,
  evaluateMcpCheck,
  evaluatePricingCoverageCheck,
  type CredentialsSummaryRow,
  type GatewayModelRow,
  type LedgerModelRow,
  type McpServerDoctorRow,
  type ModelPriceRow,
} from "./doctor-domain.helper";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1_000;

const CHECK_TITLES: Record<DoctorCheckId, string> = {
  infra: "基础设施健康（DB / Redis / 队列 / 执行器 / 调度器 / 磁盘 / 内存）",
  key_pools: "AI Provider Key 池可用性与冷却状态",
  route_coverage: "AI Provider 与别名/默认路由覆盖校验",
  pricing_coverage: "近 7 天活跃模型与单价表覆盖核对",
  credentials: "活跃用户凭据刷新状态与 7 天临期检查",
  mcp: "已启用 MCP Server 连通性与认证状态",
  encryption: "静态加密主密钥（SEC_SECRETS_KEY）配置校验",
};

interface DoctorRunCache {
  systemConfigs?: Promise<Map<string, SystemConfigRow>>;
  modelPrices?: Promise<ModelPriceRow[]>;
  mcpServers?: Promise<McpServerDoctorRow[]>;
}

/**
 * W46-1 (E6)：零消耗控制面自检服务（`GET /api/health/doctor`）。
 *
 * ## 不变量
 * - **绝对只读**：仅执行 `SELECT` 与内存态健康读取；绝不写库、绝不改动 Key 冷却、
 *   绝不触发远端 LLM / MCP 网络调用、零 Token 消耗。
 * - **单项容错隔离**：7 项检查彼此独立 `try/catch`，单项查询失败记为 `unknown`，
 *   绝不让整份体检报告返回 HTTP 500。
 * - **彻底脱敏**：绝不查询 `user_credentials.payloadEnc` 与 `mcp_client_servers.url`，
 *   对外输出与配置指纹绝不含密钥、密码、原始凭据或完整敏感 URL。
 */
@Injectable()
export class ControlPlaneDoctorService {
  private readonly logger = new Logger(ControlPlaneDoctorService.name);

  constructor(
    private readonly healthService: HealthService,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
  ) {}

  async runDoctor(options?: {
    checks?: string | readonly string[] | null;
  }): Promise<DoctorReportDto> {
    const requested = parseRequestedChecks(options?.checks);
    const now = new Date();
    const cache: DoctorRunCache = {};

    const [checks, configFingerprint] = await Promise.all([
      Promise.all(requested.map((id) => this.executeCheck(id, now, cache))),
      this.buildConfigFingerprint(cache),
    ]);

    const generatedAt = now.toISOString();
    const overallState = aggregateOverallState(checks);
    const counts = countDoctorStates(checks);
    const summaryMarkdown = renderDoctorSummaryMarkdown({
      generatedAt,
      overallState,
      configFingerprint,
      counts,
      checks,
    });

    return {
      generatedAt,
      overallState,
      readOnly: true,
      configFingerprint,
      checksExecuted: requested,
      counts,
      checks,
      summaryMarkdown,
    };
  }

  private async executeCheck(
    id: DoctorCheckId,
    now: Date,
    cache: DoctorRunCache,
  ): Promise<DoctorCheckItemDto> {
    const startedAt = Date.now();
    const title = CHECK_TITLES[id];
    try {
      const result = await this.dispatchCheck(id, now, cache);
      return {
        id,
        title,
        state: result.state,
        summary: sanitizeDoctorText(result.summary, 400),
        ...(result.remediation
          ? { remediation: sanitizeDoctorText(result.remediation, 400) }
          : {}),
        durationMs: Math.max(0, Date.now() - startedAt),
        metrics: result.metrics,
      };
    } catch (err: unknown) {
      const message = sanitizeDoctorText(
        err instanceof Error ? err.message : String(err),
        200,
      );
      this.logger.warn(
        `Doctor check "${id}" failed (isolated as unknown): ${message}`,
      );
      return {
        id,
        title,
        state: "unknown",
        summary: `检查执行异常，已降级为 unknown：${message || "未知错误"}`,
        remediation: "请检查控制面数据库连接与只读查询权限后重试。",
        durationMs: Math.max(0, Date.now() - startedAt),
        metrics: { error: true },
      };
    }
  }

  private async dispatchCheck(
    id: DoctorCheckId,
    now: Date,
    cache: DoctorRunCache,
  ): Promise<DoctorCheckResultPayload> {
    switch (id) {
      case "infra": {
        const [db, redis, queue, executors, scheduler, disk, memory] =
          await Promise.all([
            this.healthService.checkDatabase(),
            this.healthService.checkRedis(),
            this.healthService.checkQueue(),
            this.healthService.checkExecutors(),
            this.healthService.checkScheduler(),
            this.healthService.checkDisk(),
            Promise.resolve(this.healthService.checkMemory()),
          ]);
        return evaluateInfraCheck({
          db,
          redis,
          queue,
          executors,
          scheduler,
          disk,
          memory,
        });
      }

      case "key_pools": {
        const [cfgMap, stateRows] = await Promise.all([
          this.loadSystemConfigMap(cache),
          this.dataSource.query<KeyStateRow[]>(
            `SELECT "providerId", "keyFingerprint", "cooldownUntil", "consecutiveFailures"
             FROM "ai_provider_key_states"
             ORDER BY "providerId" ASC, "keyFingerprint" ASC`,
          ),
        ]);
        return evaluateKeyPoolsCheck({
          now,
          cfgMap,
          stateRows: stateRows ?? [],
          readConfig: this.readConfigValue,
          secretsKey: this.resolveSecretsKeyBuffer(),
        });
      }

      case "route_coverage": {
        const cfgMap = await this.loadSystemConfigMap(cache);
        return evaluateRouteCoverageCheck({
          cfgMap,
          readConfig: this.readConfigValue,
        });
      }

      case "pricing_coverage": {
        const since = new Date(now.getTime() - SEVEN_DAYS_MS);
        const [ledgerRows, gatewayRows, priceRows] = await Promise.all([
          this.dataSource.query<LedgerModelRow[]>(
            `SELECT DISTINCT TRIM("providerId") AS "providerId", TRIM("model") AS "model"
             FROM "ai_usage_ledger"
             WHERE "createdAt" >= $1
               AND "status" <> 'quota_rejected'
               AND TRIM("model") <> ''`,
            [since],
          ),
          this.dataSource.query<GatewayModelRow[]>(
            `SELECT DISTINCT
               TRIM(COALESCE(NULLIF(TRIM("modelResolved"), ''), "modelRequested")) AS "model"
             FROM "llm_gateway_call_logs"
             WHERE "createdAt" >= $1
               AND "status" IN ('ok', 'error')
               AND TRIM(COALESCE(NULLIF(TRIM("modelResolved"), ''), "modelRequested")) <> ''`,
            [since],
          ),
          this.loadModelPrices(cache),
        ]);
        return evaluatePricingCoverageCheck({
          ledgerRows: ledgerRows ?? [],
          gatewayRows: gatewayRows ?? [],
          priceRows,
        });
      }

      case "credentials": {
        const horizon = new Date(now.getTime() + SEVEN_DAYS_MS);
        const rows = await this.dataSource.query<CredentialsSummaryRow[]>(
          `SELECT
             COUNT(*)::int AS "activeCount",
             COUNT(*) FILTER (WHERE "refreshState" = 'failed')::int AS "refreshFailedCount",
             COUNT(*) FILTER (
               WHERE "expiresAt" IS NOT NULL AND "expiresAt" <= $1
             )::int AS "expiredCount",
             COUNT(*) FILTER (
               WHERE "expiresAt" IS NOT NULL AND "expiresAt" > $1 AND "expiresAt" <= $2
             )::int AS "expiringWithin7dCount"
           FROM "user_credentials"
           WHERE "revokedAt" IS NULL`,
          [now, horizon],
        );
        return evaluateCredentialsCheck(rows?.[0]);
      }

      case "mcp": {
        const rows = await this.loadMcpServers(cache);
        return evaluateMcpCheck(now, rows);
      }

      case "encryption":
        return evaluateEncryptionCheck(
          this.configService.get<string>("secrets.key"),
        );
    }
  }

  private readonly readConfigValue = (
    cfgMap: Map<string, SystemConfigRow>,
    dbKey: string,
    envKey?: string,
    fallback = "",
  ): string => {
    const dbVal = cfgMap.get(dbKey)?.value;
    if (typeof dbVal === "string" && dbVal.trim().length > 0) {
      return dbVal.trim();
    }
    if (envKey) {
      const envVal = this.configService.get<string | number>(envKey);
      if (envVal !== undefined && envVal !== null && String(envVal).trim()) {
        return String(envVal).trim();
      }
    }
    return fallback;
  };

  private resolveSecretsKeyBuffer(): Buffer | null {
    const raw = (this.configService.get<string>("secrets.key") ?? "").trim();
    if (!raw) return null;
    try {
      return parseSecretsKey(raw);
    } catch {
      return null;
    }
  }

  private loadSystemConfigMap(
    cache: DoctorRunCache,
  ): Promise<Map<string, SystemConfigRow>> {
    if (!cache.systemConfigs) {
      cache.systemConfigs = this.dataSource
        .query<SystemConfigRow[]>(
          `SELECT "key", "value", "isSecret"
           FROM "system_configs"
           WHERE "key" IN (
             'ai.provider',
             'ai.providers',
             'ai.provider.use.denied',
             'ai.openaiBaseUrl',
             'ai.openaiModel',
             'ai.openaiMaxTokens',
             'ai.openaiApiKey',
             'ai.qwenBaseUrl',
             'ai.qwenModel',
             'ai.qwenMaxTokens',
             'ai.qwenTimeoutMs',
             'ai.qwenApiKey',
             'ai.ollamaHost',
             'ai.ollamaModel',
             'llmGateway.aliases'
           )
           OR "key" LIKE 'ai.providers.%.apiKeys'
           OR "key" LIKE 'ai.providers.%.apiKey'
           OR "key" LIKE 'ai.routes.%'`,
        )
        .then((rows) => {
          const map = new Map<string, SystemConfigRow>();
          for (const row of rows ?? []) {
            if (row && typeof row.key === "string") map.set(row.key, row);
          }
          return map;
        });
    }
    return cache.systemConfigs;
  }

  private loadModelPrices(cache: DoctorRunCache): Promise<ModelPriceRow[]> {
    if (!cache.modelPrices) {
      cache.modelPrices = this.dataSource
        .query<ModelPriceRow[]>(
          `SELECT "provider", "model", "inputMicroUsdPer1k", "outputMicroUsdPer1k", "effectiveFrom"
           FROM "model_prices"
           ORDER BY "provider" ASC, "model" ASC`,
        )
        .then((rows) => rows ?? []);
    }
    return cache.modelPrices;
  }

  private loadMcpServers(cache: DoctorRunCache): Promise<McpServerDoctorRow[]> {
    if (!cache.mcpServers) {
      cache.mcpServers = this.dataSource
        .query<McpServerDoctorRow[]>(
          `SELECT
             s."id",
             s."name",
             s."enabled",
             s."allowPrivateNetwork",
             s."status",
             s."lastError",
             s."credentialId",
             c."id" AS "boundCredentialFoundId",
             c."revokedAt" AS "boundCredentialRevokedAt",
             c."refreshState" AS "boundCredentialRefreshState",
             c."expiresAt" AS "boundCredentialExpiresAt"
           FROM "mcp_client_servers" s
           LEFT JOIN "user_credentials" c ON c."id" = s."credentialId"
           ORDER BY s."name" ASC`,
        )
        .then((rows) => rows ?? []);
    }
    return cache.mcpServers;
  }

  private async buildConfigFingerprint(cache: DoctorRunCache): Promise<string> {
    const rawKey = (this.configService.get<string>("secrets.key") ?? "").trim();
    const snapshot: Record<string, unknown> = {
      schemaVersion: 1,
      encryption: {
        configured: rawKey.length > 0,
        keyFormat: classifySecretsKeyFormat(rawKey),
      },
      networkPolicy: {
        aiAllowPrivateNetwork:
          this.configService.get<boolean>("ai.allowPrivateNetwork") === true,
        notificationAllowPrivateNetwork:
          this.configService.get<boolean>(
            "notification.allowPrivateNetwork",
          ) === true,
      },
    };

    try {
      const cfgMap = await this.loadSystemConfigMap(cache);
      const registry = parseAiRegistry(cfgMap, this.readConfigValue);
      const routes: Record<string, { provider: string; model: string }> = {};
      for (const purpose of AI_PURPOSES) {
        routes[purpose] = {
          provider: this.readConfigValue(
            cfgMap,
            `ai.routes.${purpose}.provider`,
          ).toLowerCase(),
          model: this.readConfigValue(cfgMap, `ai.routes.${purpose}.model`),
        };
      }
      snapshot.ai = {
        configuredFromJson: registry.configuredFromJson,
        globalProvider: registry.globalProvider,
        deniedProviderIds: registry.deniedProviderIds,
        providers: [...registry.entries]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((e) => ({
            id: e.id,
            transport: e.transport,
            enabled: e.enabled,
            model: e.model,
            maxTokens: e.maxTokens,
            timeoutMs: e.timeoutMs,
            supportsVideo: e.supportsVideo,
            endpointOrigin: redactUrlToOrigin(e.baseUrl),
            allowedModels: [...(e.allowedModels ?? [])].sort(),
            deniedModels: [...(e.deniedModels ?? [])].sort(),
            modelEnabled: e.modelEnabled ?? {},
          })),
        routes,
        aliases: registry.aliases,
      };
    } catch {
      snapshot.ai = { unavailable: true };
    }

    try {
      const prices = await this.loadModelPrices(cache);
      snapshot.pricing = prices
        .map(
          (p) =>
            `${p.provider}/${p.model}:${String(p.inputMicroUsdPer1k)}:${String(p.outputMicroUsdPer1k)}`,
        )
        .sort();
    } catch {
      snapshot.pricing = { unavailable: true };
    }

    try {
      const servers = await this.loadMcpServers(cache);
      snapshot.mcp = servers
        .map((s) => ({
          name: s.name,
          enabled: s.enabled,
          allowPrivateNetwork: s.allowPrivateNetwork,
          hasCredentialBinding: Boolean(s.credentialId),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      snapshot.mcp = { unavailable: true };
    }

    return computeConfigFingerprint(snapshot);
  }
}
