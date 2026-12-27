// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 947 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHmac, randomBytes } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { SecretsCryptoService } from "../../../common/secrets/secrets-crypto.service";
import {
  decryptSecretValue,
  encryptSecretValue,
  isEncryptedSecret,
  parseSecretsKey,
} from "../../../common/utils/secret-crypto.util";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import {
  CreatePoolKeyDto,
  DeletePoolKeyResponseDto,
  ListPoolKeysQueryDto,
  ListPoolKeysResponseDto,
  LlmPoolKeyViewDto,
  ResetPoolKeyCircuitResponseDto,
  SimulatePoolRouteDto,
  SimulatePoolRouteResponseDto,
  UpdatePoolKeyDto,
  buildProviderAndGlobalSummaries,
  toLlmPoolKeyView,
  toSimulatePoolRouteResponse,
} from "./dto/credential-pool.dto";
import {
  DEFAULT_POOL_ACCOUNT_TIER,
  DEFAULT_POOL_CIRCUIT_STATE,
  DEFAULT_POOL_PRIORITY,
  DEFAULT_POOL_RPM_LIMIT,
  DEFAULT_POOL_TPM_LIMIT,
  DEFAULT_POOL_WEIGHT,
  LLM_POOL_ACCOUNT_TIERS,
  LLM_POOL_ROUTING_STRATEGIES,
  LlmProviderPoolKey,
  MAX_POOL_API_KEY_LENGTH,
  MAX_POOL_DAILY_BUDGET_MICRO_USD,
  MAX_POOL_LABEL_LENGTH,
  MAX_POOL_PRIORITY,
  MAX_POOL_RPM_LIMIT,
  MAX_POOL_TPM_LIMIT,
  MAX_POOL_WEIGHT,
  MIN_POOL_API_KEY_LENGTH,
  MIN_POOL_PRIORITY,
  MIN_POOL_RPM_LIMIT,
  MIN_POOL_TPM_LIMIT,
  MIN_POOL_WEIGHT,
  type LlmPoolAccountTier,
  type LlmPoolCircuitState,
  type LlmPoolRoutingStrategy,
} from "./entities/llm-provider-pool-key.entity";
import {
  getUtcDayKey,
  isValidProviderId,
  looksLikeMaskedApiKey,
  maskProviderApiKey,
  selectPoolKey,
  validateBaseUrlOverride,
  type PoolKeyRuntimeStats,
} from "./credential-pool.util";

export const LLM_CREDENTIAL_POOL_AUDIT_RESOURCE = "llm_provider_pool_key";

export const LLM_CREDENTIAL_POOL_AUDIT_ACTIONS = {
  create: "llm_credential_pool.create",
  update: "llm_credential_pool.update",
  delete: "llm_credential_pool.delete",
  resetCircuit: "llm_credential_pool.reset_circuit",
} as const;

const SLIDING_WINDOW_MS = 60_000;
const MAX_RUNTIME_TRACKED_KEYS = 2_000;
const MAX_SAMPLES_PER_KEY = 2_048;
const DEFAULT_FAILURE_THRESHOLD = 3;
const BASE_COOLDOWN_MS = 30_000;
const MAX_COOLDOWN_MS = 30 * 60_000;
const IMMEDIATE_OPEN_ERROR_CODES: ReadonlySet<string> = new Set([
  "401",
  "403",
  "429",
  "unauthorized",
  "forbidden",
  "rate_limited",
  "quota_exceeded",
  "insufficient_quota",
]);

interface UsageWindowSample {
  ts: number;
  tokens: number;
}

interface RuntimeKeyBucket {
  samples: UsageWindowSample[];
  dayKey: string;
  dailySpentMicroUsd: number;
  dispatchCount: number;
}

export interface RecordPoolKeyUsageInput {
  tokens?: number;
  costMicroUsd?: number;
  now?: Date;
}

export interface RecordPoolKeyFailureOptions {
  cooldownMs?: number;
  failureThreshold?: number;
  now?: Date;
}

/** 内部运行时解析结果（仅限服务端网关调度链路，严禁直接返回 HTTP 响应）。 */
export interface ResolvedPoolKeyRuntimeMaterial {
  id: string;
  providerId: string;
  label: string;
  keyMask: string;
  keyFingerprint: string;
  apiKey: string;
  baseUrlOverride: string | null;
}

function resolveActorUserId(user?: RequestUser | null): number | null {
  if (!user) return null;
  if (isApiKeyUser(user)) {
    return Number.isInteger(user.userId) && user.userId > 0
      ? user.userId
      : null;
  }
  return Number.isInteger(user.id) && user.id > 0 ? user.id : null;
}

function resolveAuditActor(user?: RequestUser | null): {
  userId?: number;
  username?: string;
} {
  if (!user) return {};
  if (isApiKeyUser(user)) {
    return {
      userId: user.userId,
      username: `apiKey:${user.keyPrefix}`,
    };
  }
  return {
    userId: user.id,
    username: user.username,
  };
}

function normalizeBoundedInt(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${field} 必须为 ${min}..${max} 之间的整数`,
    });
  }
  return num;
}

function normalizeNullableBudget(
  value: number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const num = typeof value === "number" ? value : Number(value);
  if (
    !Number.isInteger(num) ||
    num < 0 ||
    num > MAX_POOL_DAILY_BUDGET_MICRO_USD
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `dailyBudgetMicroUsd 必须为 0..${MAX_POOL_DAILY_BUDGET_MICRO_USD} 之间的整数或 null`,
    });
  }
  return num;
}

function normalizeAccountTier(
  raw: unknown,
  fallback: LlmPoolAccountTier = DEFAULT_POOL_ACCOUNT_TIER,
): LlmPoolAccountTier {
  if (raw === undefined) return fallback;
  if (
    typeof raw === "string" &&
    (LLM_POOL_ACCOUNT_TIERS as readonly string[]).includes(raw)
  ) {
    return raw as LlmPoolAccountTier;
  }
  throw new AppError("STATUS_BAD_REQUEST", {
    detail: `accountTier 必须为 ${LLM_POOL_ACCOUNT_TIERS.join(" / ")} 之一`,
  });
}

function normalizeRoutingStrategy(
  raw: unknown,
  fallback: LlmPoolRoutingStrategy = "sticky_cache_affinity",
): LlmPoolRoutingStrategy {
  if (raw === undefined) return fallback;
  if (
    typeof raw === "string" &&
    (LLM_POOL_ROUTING_STRATEGIES as readonly string[]).includes(raw)
  ) {
    return raw as LlmPoolRoutingStrategy;
  }
  throw new AppError("STATUS_BAD_REQUEST", {
    detail: `strategy 必须为 ${LLM_POOL_ROUTING_STRATEGIES.join(" / ")} 之一`,
  });
}

function normalizeProviderId(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "providerId 必须为非空字符串",
    });
  }
  const trimmed = raw.trim();
  if (!isValidProviderId(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail:
        "providerId 格式非法（仅允许 1..80 位字母、数字、点号、下划线、冒号或短横线）",
    });
  }
  return trimmed;
}

function normalizeLabel(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "label 必须为非空字符串",
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_POOL_LABEL_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `label 长度必须为 1..${MAX_POOL_LABEL_LENGTH} 字符`,
    });
  }
  return trimmed;
}

function sanitizeErrorCode(raw: string): string {
  const cleaned = (raw ?? "")
    .trim()
    .replace(/[^A-Za-z0-9._:-]/g, "_")
    .slice(0, 64);
  return cleaned || "upstream_error";
}

function deriveFallbackAesKey(seed: string): Buffer {
  return createHmac("sha256", seed)
    .update("autoflow:llm-credential-pool:aes256gcm:v1")
    .digest();
}

/**
 * LLM Provider 凭据池与订阅配额路由服务（受 R3 + R13 启发）。
 *
 * 职责与安全红线：
 *  1. 凭据加密落库：优先使用 `SecretsCryptoService`（`SEC_SECRETS_KEY`），降级时从
 *     `ConfigService` 派生域分离 32 字节 AES-256-GCM 密钥；生产环境无主密钥时 fail-closed；
 *     绝不以明文落库、绝不在任何响应/日志/错误/审计中回显原始或密文密钥；
 *  2. 有界内存滑窗（60s RPM/TPM + UTC 自然日微美元支出）驱动实时配额可视化与熔断保护；
 *  3. 确定性 dry-run 路由模拟器（`simulateRoute`）复现 `sticky_cache_affinity` /
 *     `least_utilized` / `priority_failover` / `weighted_round_robin` 策略及跳过原因。
 */
@Injectable()
export class CredentialPoolService {
  private readonly logger = new Logger(CredentialPoolService.name);
  private readonly runtimeBuckets = new Map<string, RuntimeKeyBucket>();
  private readonly roundRobinCursors = new Map<string, number>();
  private fallbackKeyCache: Buffer | null = null;
  private warnedEphemeralKey = false;

  constructor(
    @InjectRepository(LlmProviderPoolKey)
    private readonly keyRepo: Repository<LlmProviderPoolKey>,
    @Optional() private readonly secretsCrypto?: SecretsCryptoService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ── 加密与 SSRF 配置边界 ─────────────────────────────────────────────────

  private allowPrivateNetwork(): boolean {
    const raw = this.configService?.get<unknown>("ai.allowPrivateNetwork");
    return raw === true || raw === "true" || raw === "1";
  }

  private resolveFallbackEncryptionKey(): Buffer {
    if (this.fallbackKeyCache) return this.fallbackKeyCache;

    const secretsRaw =
      this.configService?.get<string>("secrets.key")?.trim() ?? "";
    if (secretsRaw.length > 0) {
      this.fallbackKeyCache = parseSecretsKey(secretsRaw);
      return this.fallbackKeyCache;
    }

    const jwtSecret =
      this.configService?.get<string>("jwt.secret")?.trim() ?? "";
    if (jwtSecret.length > 0) {
      this.fallbackKeyCache = deriveFallbackAesKey(jwtSecret);
      return this.fallbackKeyCache;
    }

    const nodeEnv =
      this.configService?.get<string>("nodeEnv")?.trim().toLowerCase() ?? "";
    if (nodeEnv === "production") {
      throw new AppError("STATUS_INTERNAL_ERROR", {
        detail:
          "LLM 凭据池未配置加密主密钥（SEC_SECRETS_KEY），已拒绝执行凭据加密操作",
      });
    }

    // 非生产环境 / 独立单测无 ConfigService 时生成实例级随机 32 字节密钥，仍保证 AES-256-GCM 密文落库
    if (!this.warnedEphemeralKey) {
      this.warnedEphemeralKey = true;
      this.logger.warn(
        "SEC_SECRETS_KEY / JWT_SECRET 未配置，凭据池使用进程级临时 AES-256-GCM 密钥（重启后密文将不可解密）",
      );
    }
    this.fallbackKeyCache = randomBytes(32);
    return this.fallbackKeyCache;
  }

  private encryptApiKey(rawApiKey: string): string {
    if (this.secretsCrypto?.encryptionEnabled) {
      return this.secretsCrypto.encryptValue(rawApiKey);
    }
    const key = this.resolveFallbackEncryptionKey();
    return encryptSecretValue(rawApiKey, key);
  }

  private decryptApiKey(encryptedEnvelope: string): string {
    if (!isEncryptedSecret(encryptedEnvelope)) {
      throw new AppError("STATUS_INTERNAL_ERROR", {
        detail: "凭据池密文信封格式异常，拒绝按明文使用",
      });
    }
    if (this.secretsCrypto?.encryptionEnabled) {
      return this.secretsCrypto.decryptValue(encryptedEnvelope);
    }
    const key = this.resolveFallbackEncryptionKey();
    return decryptSecretValue(encryptedEnvelope, key);
  }

  private validateIncomingRawApiKey(rawKey: unknown): {
    trimmed: string;
    keyMask: string;
    keySha256Prefix: string;
  } {
    if (typeof rawKey !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "apiKey 必须为非空字符串",
      });
    }
    const trimmed = rawKey.trim();
    if (looksLikeMaskedApiKey(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "检测到脱敏占位掩码，请提供新的完整 API Key（不会覆盖为掩码串）",
      });
    }
    if (
      trimmed.length < MIN_POOL_API_KEY_LENGTH ||
      trimmed.length > MAX_POOL_API_KEY_LENGTH
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `apiKey 长度必须为 ${MIN_POOL_API_KEY_LENGTH}..${MAX_POOL_API_KEY_LENGTH} 字符`,
      });
    }
    try {
      const masked = maskProviderApiKey(trimmed);
      return {
        trimmed,
        keyMask: masked.keyMask,
        keySha256Prefix: masked.keySha256Prefix,
      };
    } catch {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "apiKey 包含非法空白或控制字符",
      });
    }
  }

  private validateAndNormalizeBaseUrl(
    rawUrl: string | null | undefined,
  ): string | null {
    const verdict = validateBaseUrlOverride(rawUrl, {
      allowPrivateNetwork: this.allowPrivateNetwork(),
    });
    if ("reason" in verdict) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: verdict.reason });
    }
    return verdict.normalizedUrl;
  }

  // ── 实时内存配额滑窗 ─────────────────────────────────────────────────────

  private pruneBucket(bucket: RuntimeKeyBucket, nowMs: number): void {
    const cutoff = nowMs - SLIDING_WINDOW_MS;
    if (bucket.samples.length > 0 && bucket.samples[0].ts <= cutoff) {
      let firstKeep = 0;
      while (
        firstKeep < bucket.samples.length &&
        bucket.samples[firstKeep].ts <= cutoff
      ) {
        firstKeep += 1;
      }
      bucket.samples.splice(0, firstKeep);
    }
    const todayKey = getUtcDayKey(nowMs);
    if (bucket.dayKey !== todayKey) {
      bucket.dayKey = todayKey;
      bucket.dailySpentMicroUsd = 0;
    }
  }

  private readKeyRuntimeStats(
    keyId: string,
    nowMs: number,
  ): PoolKeyRuntimeStats {
    const bucket = this.runtimeBuckets.get(keyId);
    if (!bucket) {
      return {
        rpmUsed: 0,
        tpmUsed: 0,
        dailySpentMicroUsd: 0,
        dayKey: getUtcDayKey(nowMs),
        dispatchCount: 0,
      };
    }
    this.pruneBucket(bucket, nowMs);
    let tpmUsed = 0;
    for (const s of bucket.samples) {
      tpmUsed += s.tokens;
    }
    return {
      rpmUsed: bucket.samples.length,
      tpmUsed,
      dailySpentMicroUsd: bucket.dailySpentMicroUsd,
      dayKey: bucket.dayKey,
      dispatchCount: bucket.dispatchCount,
    };
  }

  /** 获取当前全量实时滑窗快照（供 `listKeys` 与 `simulateRoute` 使用）。 */
  getRuntimeStatsSnapshot(
    now: Date = new Date(),
  ): Map<string, PoolKeyRuntimeStats> {
    const nowMs = now.getTime();
    const out = new Map<string, PoolKeyRuntimeStats>();
    for (const keyId of this.runtimeBuckets.keys()) {
      out.set(keyId, this.readKeyRuntimeStats(keyId, nowMs));
    }
    return out;
  }

  /**
   * 仅更新单把凭据的内存滑窗使用量（供实时请求记账与单测验证）。
   * 若内存桶达容量上限，按 FIFO 淘汰最旧键，保证内存严格有界。
   */
  recordInMemoryUsage(
    keyId: string,
    input: RecordPoolKeyUsageInput = {},
  ): PoolKeyRuntimeStats {
    const nowMs = (input.now ?? new Date()).getTime();
    const todayKey = getUtcDayKey(nowMs);
    const tokens = Math.max(
      0,
      Number.isFinite(input.tokens ?? 0) ? Math.trunc(input.tokens ?? 0) : 0,
    );
    const costMicroUsd = Math.max(
      0,
      Number.isFinite(input.costMicroUsd ?? 0)
        ? Math.trunc(input.costMicroUsd ?? 0)
        : 0,
    );

    let bucket = this.runtimeBuckets.get(keyId);
    if (!bucket) {
      if (this.runtimeBuckets.size >= MAX_RUNTIME_TRACKED_KEYS) {
        const oldestKey = this.runtimeBuckets.keys().next().value;
        if (oldestKey !== undefined) {
          this.runtimeBuckets.delete(oldestKey);
        }
      }
      bucket = {
        samples: [],
        dayKey: todayKey,
        dailySpentMicroUsd: 0,
        dispatchCount: 0,
      };
      this.runtimeBuckets.set(keyId, bucket);
    }

    this.pruneBucket(bucket, nowMs);
    bucket.samples.push({ ts: nowMs, tokens });
    if (bucket.samples.length > MAX_SAMPLES_PER_KEY) {
      bucket.samples.splice(0, bucket.samples.length - MAX_SAMPLES_PER_KEY);
    }
    bucket.dailySpentMicroUsd += costMicroUsd;
    bucket.dispatchCount += 1;
    return this.readKeyRuntimeStats(keyId, nowMs);
  }

  /**
   * 记录一次成功调用：更新内存 60s RPM/TPM 与日消耗，并持久化 `lastUsedAt`（若原为
   * `half_open` / 存在失败计数则自动闭合熔断器并清零连续失败次数）。
   */
  async recordUsage(
    keyId: string,
    input: RecordPoolKeyUsageInput = {},
  ): Promise<PoolKeyRuntimeStats> {
    const now = input.now ?? new Date();
    const stats = this.recordInMemoryUsage(keyId, { ...input, now });
    const existing = await this.keyRepo.findOne({ where: { id: keyId } });
    if (existing) {
      const patch: Partial<LlmProviderPoolKey> = {
        lastUsedAt: now,
      };
      if (
        existing.circuitState !== "closed" ||
        existing.consecutiveFailures > 0 ||
        existing.cooldownUntil !== null ||
        existing.lastErrorCode !== null
      ) {
        patch.circuitState = "closed";
        patch.cooldownUntil = null;
        patch.consecutiveFailures = 0;
        patch.lastErrorCode = null;
      }
      await this.keyRepo.update({ id: existing.id }, patch);
    }
    return stats;
  }

  /**
   * 记录一次上游调用失败：累加 `consecutiveFailures`；命中 401/403/429 或达到失败阈值后
   * 自动打开熔断器并计算指数退避冷却截止时间（上限 30 分钟）。
   */
  async recordFailure(
    keyId: string,
    errorCode: string,
    options: RecordPoolKeyFailureOptions = {},
  ): Promise<LlmPoolKeyViewDto | null> {
    const existing = await this.keyRepo.findOne({ where: { id: keyId } });
    if (!existing) return null;

    const now = options.now ?? new Date();
    const nowMs = now.getTime();
    const safeCode = sanitizeErrorCode(errorCode);
    const threshold = Math.max(
      1,
      options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD,
    );
    const nextFailures = Math.max(0, existing.consecutiveFailures) + 1;
    const immediateOpen = IMMEDIATE_OPEN_ERROR_CODES.has(
      safeCode.toLowerCase(),
    );

    let nextCircuitState: LlmPoolCircuitState = existing.circuitState;
    let nextCooldownUntil: Date | null = existing.cooldownUntil;

    if (immediateOpen || nextFailures >= threshold) {
      const exponent = Math.max(0, nextFailures - threshold);
      const computedCooldownMs =
        options.cooldownMs !== undefined
          ? Math.max(1_000, Math.min(MAX_COOLDOWN_MS, options.cooldownMs))
          : Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * 2 ** exponent);
      nextCircuitState = "open";
      nextCooldownUntil = new Date(nowMs + computedCooldownMs);
    }

    await this.keyRepo.update(
      { id: existing.id },
      {
        consecutiveFailures: nextFailures,
        lastErrorCode: safeCode,
        circuitState: nextCircuitState,
        cooldownUntil: nextCooldownUntil,
      },
    );

    const updated: LlmProviderPoolKey = {
      ...existing,
      consecutiveFailures: nextFailures,
      lastErrorCode: safeCode,
      circuitState: nextCircuitState,
      cooldownUntil: nextCooldownUntil,
      updatedAt: now,
    };
    return toLlmPoolKeyView(
      updated,
      this.readKeyRuntimeStats(existing.id, nowMs),
      nowMs,
    );
  }

  /**
   * 仅限内部网关执行链路调用：按 ID 解密取出运行时上游调用凭据。
   * 严禁任何 HTTP 控制器暴露此方法。
   */
  async resolveDecryptedKeyForRuntime(
    keyId: string,
  ): Promise<ResolvedPoolKeyRuntimeMaterial> {
    const entity = await this.requireKey(keyId);
    const apiKey = this.decryptApiKey(entity.encryptedApiKey);
    return {
      id: entity.id,
      providerId: entity.providerId,
      label: entity.label,
      keyMask: entity.keyMask,
      keyFingerprint: entity.keySha256Prefix,
      apiKey,
      baseUrlOverride: entity.baseUrlOverride ?? null,
    };
  }

  // ── 管理面 CRUD 与模拟路由 ───────────────────────────────────────────────

  async listKeys(
    query: ListPoolKeysQueryDto = {},
    now: Date = new Date(),
  ): Promise<ListPoolKeysResponseDto> {
    const nowMs = now.getTime();
    const where: FindOptionsWhere<LlmProviderPoolKey> = {};

    if (query.providerId !== undefined && query.providerId.trim().length > 0) {
      where.providerId = normalizeProviderId(query.providerId);
    }

    const rows = await this.keyRepo.find({
      where,
      order: {
        providerId: "ASC",
        priority: "ASC",
        weight: "DESC",
        createdAt: "DESC",
      },
    });

    const statsSnapshot = this.getRuntimeStatsSnapshot(now);
    const allProviderScopedViews = rows.map((row) =>
      toLlmPoolKeyView(row, statsSnapshot.get(row.id), nowMs),
    );

    const filteredItems = allProviderScopedViews.filter((view) => {
      if (query.accountTier && view.accountTier !== query.accountTier) {
        return false;
      }
      if (query.enabled !== undefined && view.enabled !== query.enabled) {
        return false;
      }
      if (
        query.circuitState &&
        view.effectiveCircuitState !== query.circuitState
      ) {
        return false;
      }
      return true;
    });

    const { providers, summary } = buildProviderAndGlobalSummaries(
      allProviderScopedViews,
    );

    return {
      items: filteredItems,
      providers,
      summary,
      generatedAt: now.toISOString(),
    };
  }

  async createKey(
    dto: CreatePoolKeyDto,
    user?: RequestUser,
    now: Date = new Date(),
  ): Promise<LlmPoolKeyViewDto> {
    const providerId = normalizeProviderId(dto.providerId);
    const label = normalizeLabel(dto.label);
    const {
      trimmed: rawApiKey,
      keyMask,
      keySha256Prefix,
    } = this.validateIncomingRawApiKey(dto.apiKey);
    const accountTier = normalizeAccountTier(
      dto.accountTier,
      DEFAULT_POOL_ACCOUNT_TIER,
    );
    const baseUrlOverride = this.validateAndNormalizeBaseUrl(
      dto.baseUrlOverride,
    );
    const weight = normalizeBoundedInt(
      dto.weight,
      "weight",
      MIN_POOL_WEIGHT,
      MAX_POOL_WEIGHT,
      DEFAULT_POOL_WEIGHT,
    );
    const priority = normalizeBoundedInt(
      dto.priority,
      "priority",
      MIN_POOL_PRIORITY,
      MAX_POOL_PRIORITY,
      DEFAULT_POOL_PRIORITY,
    );
    const rpmLimit = normalizeBoundedInt(
      dto.rpmLimit,
      "rpmLimit",
      MIN_POOL_RPM_LIMIT,
      MAX_POOL_RPM_LIMIT,
      DEFAULT_POOL_RPM_LIMIT,
    );
    const tpmLimit = normalizeBoundedInt(
      dto.tpmLimit,
      "tpmLimit",
      MIN_POOL_TPM_LIMIT,
      MAX_POOL_TPM_LIMIT,
      DEFAULT_POOL_TPM_LIMIT,
    );
    const dailyBudgetMicroUsd = normalizeNullableBudget(
      dto.dailyBudgetMicroUsd,
    );
    const enabled = dto.enabled ?? true;
    const encryptedApiKey = this.encryptApiKey(rawApiKey);

    const entity = this.keyRepo.create({
      providerId,
      label,
      accountTier,
      encryptedApiKey,
      keyMask,
      keySha256Prefix,
      baseUrlOverride,
      weight,
      priority,
      rpmLimit,
      tpmLimit,
      dailyBudgetMicroUsd,
      enabled,
      circuitState: DEFAULT_POOL_CIRCUIT_STATE,
      cooldownUntil: null,
      consecutiveFailures: 0,
      lastErrorCode: null,
      lastUsedAt: null,
      createdBy: resolveActorUserId(user),
    });

    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    const saved = await this.keyRepo.save(entity);

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: LLM_CREDENTIAL_POOL_AUDIT_ACTIONS.create,
      resource: LLM_CREDENTIAL_POOL_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        providerId: saved.providerId,
        label: saved.label,
        accountTier: saved.accountTier,
        keyMask: saved.keyMask,
        keyFingerprint: saved.keySha256Prefix,
        hasBaseUrlOverride: saved.baseUrlOverride !== null,
        weight: saved.weight,
        priority: saved.priority,
        rpmLimit: saved.rpmLimit,
        tpmLimit: saved.tpmLimit,
        dailyBudgetMicroUsd: saved.dailyBudgetMicroUsd,
        enabled: saved.enabled,
      },
    });

    return toLlmPoolKeyView(saved, undefined, now.getTime());
  }

  async updateKey(
    id: string,
    dto: UpdatePoolKeyDto,
    user?: RequestUser,
    now: Date = new Date(),
  ): Promise<LlmPoolKeyViewDto> {
    const existing = await this.requireKey(id);
    const patch: Partial<LlmProviderPoolKey> = {};
    const changedFields: string[] = [];
    let rotatedKey = false;

    if (dto.label !== undefined) {
      patch.label = normalizeLabel(dto.label);
      changedFields.push("label");
    }

    if (dto.accountTier !== undefined) {
      patch.accountTier = normalizeAccountTier(
        dto.accountTier,
        existing.accountTier,
      );
      changedFields.push("accountTier");
    }

    if (dto.apiKey !== undefined) {
      const {
        trimmed: rawApiKey,
        keyMask,
        keySha256Prefix,
      } = this.validateIncomingRawApiKey(dto.apiKey);
      patch.encryptedApiKey = this.encryptApiKey(rawApiKey);
      patch.keyMask = keyMask;
      patch.keySha256Prefix = keySha256Prefix;
      rotatedKey = true;
      changedFields.push("apiKey");
    }

    if (dto.baseUrlOverride !== undefined) {
      patch.baseUrlOverride = this.validateAndNormalizeBaseUrl(
        dto.baseUrlOverride,
      );
      changedFields.push("baseUrlOverride");
    }

    if (dto.weight !== undefined) {
      patch.weight = normalizeBoundedInt(
        dto.weight,
        "weight",
        MIN_POOL_WEIGHT,
        MAX_POOL_WEIGHT,
        existing.weight,
      );
      changedFields.push("weight");
    }

    if (dto.priority !== undefined) {
      patch.priority = normalizeBoundedInt(
        dto.priority,
        "priority",
        MIN_POOL_PRIORITY,
        MAX_POOL_PRIORITY,
        existing.priority,
      );
      changedFields.push("priority");
    }

    if (dto.rpmLimit !== undefined) {
      patch.rpmLimit = normalizeBoundedInt(
        dto.rpmLimit,
        "rpmLimit",
        MIN_POOL_RPM_LIMIT,
        MAX_POOL_RPM_LIMIT,
        existing.rpmLimit,
      );
      changedFields.push("rpmLimit");
    }

    if (dto.tpmLimit !== undefined) {
      patch.tpmLimit = normalizeBoundedInt(
        dto.tpmLimit,
        "tpmLimit",
        MIN_POOL_TPM_LIMIT,
        MAX_POOL_TPM_LIMIT,
        existing.tpmLimit,
      );
      changedFields.push("tpmLimit");
    }

    if (dto.dailyBudgetMicroUsd !== undefined) {
      patch.dailyBudgetMicroUsd = normalizeNullableBudget(
        dto.dailyBudgetMicroUsd,
      );
      changedFields.push("dailyBudgetMicroUsd");
    }

    if (dto.enabled !== undefined) {
      patch.enabled = Boolean(dto.enabled);
      changedFields.push("enabled");
    }

    if (changedFields.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "至少提供一个需要更新的字段",
      });
    }

    await this.keyRepo.update({ id: existing.id }, patch);

    const updated: LlmProviderPoolKey = {
      ...existing,
      ...patch,
      updatedAt: now,
    };

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: LLM_CREDENTIAL_POOL_AUDIT_ACTIONS.update,
      resource: LLM_CREDENTIAL_POOL_AUDIT_RESOURCE,
      resourceId: existing.id,
      detail: {
        providerId: updated.providerId,
        label: updated.label,
        keyMask: updated.keyMask,
        keyFingerprint: updated.keySha256Prefix,
        changedFields,
        rotatedKey,
        enabled: updated.enabled,
      },
    });

    const nowMs = now.getTime();
    return toLlmPoolKeyView(
      updated,
      this.readKeyRuntimeStats(existing.id, nowMs),
      nowMs,
    );
  }

  async deleteKey(
    id: string,
    user?: RequestUser,
  ): Promise<DeletePoolKeyResponseDto> {
    const existing = await this.requireKey(id);
    await this.keyRepo.delete({ id: existing.id });
    this.runtimeBuckets.delete(existing.id);

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: LLM_CREDENTIAL_POOL_AUDIT_ACTIONS.delete,
      resource: LLM_CREDENTIAL_POOL_AUDIT_RESOURCE,
      resourceId: existing.id,
      detail: {
        providerId: existing.providerId,
        label: existing.label,
        keyMask: existing.keyMask,
        keyFingerprint: existing.keySha256Prefix,
      },
    });

    return {
      deleted: true,
      id: existing.id,
      providerId: existing.providerId,
      keyMask: existing.keyMask,
      keyFingerprint: existing.keySha256Prefix,
    };
  }

  async resetCircuit(
    id: string,
    user?: RequestUser,
    now: Date = new Date(),
  ): Promise<ResetPoolKeyCircuitResponseDto> {
    const existing = await this.requireKey(id);
    const previousCircuitState = existing.circuitState;
    const previousConsecutiveFailures = existing.consecutiveFailures;

    const patch: Partial<LlmProviderPoolKey> = {
      circuitState: "closed",
      cooldownUntil: null,
      consecutiveFailures: 0,
      lastErrorCode: null,
    };

    await this.keyRepo.update({ id: existing.id }, patch);

    const updated: LlmProviderPoolKey = {
      ...existing,
      ...patch,
      updatedAt: now,
    };

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: LLM_CREDENTIAL_POOL_AUDIT_ACTIONS.resetCircuit,
      resource: LLM_CREDENTIAL_POOL_AUDIT_RESOURCE,
      resourceId: existing.id,
      detail: {
        providerId: existing.providerId,
        label: existing.label,
        keyMask: existing.keyMask,
        keyFingerprint: existing.keySha256Prefix,
        previousCircuitState,
        previousConsecutiveFailures,
      },
    });

    const nowMs = now.getTime();
    return {
      reset: true,
      previousCircuitState,
      previousConsecutiveFailures,
      key: toLlmPoolKeyView(
        updated,
        this.readKeyRuntimeStats(existing.id, nowMs),
        nowMs,
      ),
    };
  }

  /**
   * 干跑路由模拟（只读，不修改数据库也不累加实时 RPM/TPM/RR 计数器）。
   */
  async simulateRoute(
    dto: SimulatePoolRouteDto,
    now: Date = new Date(),
  ): Promise<SimulatePoolRouteResponseDto> {
    const providerId = normalizeProviderId(dto.providerId);
    const strategy = normalizeRoutingStrategy(
      dto.strategy,
      "sticky_cache_affinity",
    );
    const estimatedTokens = normalizeBoundedInt(
      dto.estimatedTokens,
      "estimatedTokens",
      0,
      10_000_000,
      0,
    );

    const providerKeys = await this.keyRepo.find({
      where: { providerId },
      order: { priority: "ASC", weight: "DESC", createdAt: "DESC" },
    });

    const statsSnapshot = this.getRuntimeStatsSnapshot(now);
    const roundRobinCounter = this.roundRobinCursors.get(providerId) ?? 0;

    const result = selectPoolKey(providerKeys, statsSnapshot, {
      providerId,
      strategy,
      stickyKey: dto.stickyKey ?? null,
      estimatedTokens,
      excludeKeyIds: dto.simulatedDownKeyIds ?? [],
      now,
      roundRobinCounter,
    });

    return toSimulatePoolRouteResponse(result);
  }

  /** 推进某 Provider 的 `weighted_round_robin` 游标（供生产真实路由调用）。 */
  advanceRoundRobinCursor(providerId: string): number {
    const normalized = providerId.trim();
    const current = this.roundRobinCursors.get(normalized) ?? 0;
    const next = (current + 1) % 1_000_000_000;
    this.roundRobinCursors.set(normalized, next);
    return current;
  }

  private async requireKey(id: string): Promise<LlmProviderPoolKey> {
    const found = await this.keyRepo.findOne({ where: { id } });
    if (!found) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "LLM 凭据池条目不存在",
      });
    }
    return found;
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.log(payload);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`凭据池审计写入失败（已降级忽略）：${msg}`);
    }
  }
}
