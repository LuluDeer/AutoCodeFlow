import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { ApiKey } from "../api-keys/entities/api-key.entity";
import { LlmGatewayKeyPolicy } from "./entities/llm-gateway-key-policy.entity";
import { LlmGatewayCallLog } from "./entities/llm-gateway-call-log.entity";
import { LlmGatewayRateBucket } from "./entities/llm-gateway-rate-bucket.entity";
import type { LlmGatewayLogStatus } from "./entities/llm-gateway-call-log.entity";
import type { LlmBudgetPeriod } from "./dto/llm-gateway.dto";
import type { LlmGatewayRoutingReason } from "./llm-gateway-routing-variants";

/** 策略写载荷（管理面 DTO 收敛后传入）。 */
export interface LlmGatewayPolicyPayload {
  allowedModels: string[] | null;
  requestsPerMinute: number | null;
  maxConcurrentRequests: number | null;
  enabled: boolean;
  /** 可选预算窗口（向后兼容既有单测）。 */
  spendCapPeriod?: LlmBudgetPeriod | null;
  /** 可选预算上限（微美元，向后兼容既有单测）。 */
  spendCapMicroUsd?: number | null;
}

/** 管理面策略视图：带上凭据展示信息（不含明文 / 哈希）。 */
export interface LlmGatewayPolicyView extends LlmGatewayPolicyPayload {
  apiKeyId: number;
  name: string;
  keyPrefix: string;
  scope: string;
  /** 凭据本体有效期（来自 `api_keys.expiresAt`）；NULL = 长期有效。 */
  expiresAt: string | null;
}

/** 台账写入条目（不含请求 / 响应正文与密钥）。 */
export interface LlmGatewayLogEntry {
  apiKeyId: number;
  modelRequested: string;
  modelResolved: string | null;
  status: LlmGatewayLogStatus;
  promptTokens: number;
  completionTokens: number;
  /** W47-2 Prompt Cache 命中输入 token 数（缺省 0）。 */
  cachedInputTokens?: number | null;
  /** W47-2 Prompt Cache 写入输入 token 数（缺省 0）。 */
  cacheWriteTokens?: number | null;
  /** W47-2 推理/思考 token 数（缺省 0）。 */
  reasoningTokens?: number | null;
  latencyMs: number;
  errorCode: string | null;
  /** 可选成本估算（微美元；由预算服务在调用成功后传入）。 */
  costMicroUsd?: number | null;
  /** W47-2 Prompt Cache 节省金额（微美元；缺省 0）。 */
  cacheSavingsMicroUsd?: number | null;
  pricingVersion?: string | null;
  /** W17-4 路由决策：命中的变体 model（无变体路由 / 回落时为 null）。 */
  routingVariant?: string | null;
  /** W17-4 / W46-2 路由决策原因：weighted / cheapest / fastest / context_fit / explicit / fallback / single。 */
  routingReason?: LlmGatewayRoutingReason | null;
  /** W46-2 最终命中的 Provider 注册表标识。 */
  providerId?: string | null;
  /** W46-2 API Key 脱敏指纹（前缀，≤16 字符）。 */
  keyFingerprint?: string | null;
  /** W46-2 路由与准入决策结构化轨迹摘要（不含请求/响应正文）。 */
  decisionTrace?: Record<string, unknown> | null;
}

/** 分页结果。 */
export interface LlmGatewayLogPage {
  rows: LlmGatewayCallLog[];
  total: number;
}

/** 并发计数桶键：在途并发计数复用速率桶，`windowKey` 固定为该值。 */
const CONCURRENCY_WINDOW_KEY = "concurrency";

/** PERF-04：Key 策略热路径短 TTL 缓存（5 秒），平衡查库开销与管理面改配生效时效。 */
const POLICY_CACHE_TTL_MS = 5_000;
/** PERF-04：Key 策略缓存条目上限，防海量 Key 导致内存无界增长。 */
const POLICY_CACHE_MAX_SIZE = 1_000;

interface PolicyCacheEntry {
  value: LlmGatewayKeyPolicy | null;
  expiresAt: number;
}

/** 分钟桶键（UTC+8 `YYYY-MM-DD HH:mm`，与 ai-quota 周期桶同口径）。 */
function minuteBucketKey(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 3_600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

/**
 * W4-1：Key 策略 CRUD + 每分钟原子速率闸 + 调用台账。
 *
 * 速率闸走 PG 单行条件 UPDATE（防多副本超卖），不依赖 Redis 存活；台账只记
 * 归因字段，不记正文。
 */
@Injectable()
export class LlmGatewayPolicyService {
  private readonly logger = new Logger(LlmGatewayPolicyService.name);
  private readonly policyCache = new Map<number, PolicyCacheEntry>();
  private readonly policyInflight = new Map<
    number,
    Promise<LlmGatewayKeyPolicy | null>
  >();
  private policyCacheEpoch = 0;

  constructor(
    @InjectRepository(LlmGatewayKeyPolicy)
    private readonly policyRepo: Repository<LlmGatewayKeyPolicy>,
    @InjectRepository(LlmGatewayCallLog)
    private readonly logRepo: Repository<LlmGatewayCallLog>,
    @InjectRepository(LlmGatewayRateBucket)
    private readonly bucketRepo: Repository<LlmGatewayRateBucket>,
    @InjectRepository(ApiKey)
    private readonly apiKeyRepo: Repository<ApiKey>,
  ) {}

  /**
   * 读取策略行；无行返回 null（视为不限模型 / 不限速 / 启用）。
   *
   * PERF-04：5s 短 TTL 有界缓存（maxSize=1000）+ in-flight 合流；
   * `upsertPolicy` / `deletePolicy` 立即精准失效。
   */
  async getPolicy(apiKeyId: number): Promise<LlmGatewayKeyPolicy | null> {
    const now = Date.now();
    const cached = this.policyCache.get(apiKeyId);
    if (cached) {
      if (cached.expiresAt > now) {
        this.policyCache.delete(apiKeyId);
        this.policyCache.set(apiKeyId, cached);
        return cached.value;
      }
      this.policyCache.delete(apiKeyId);
    }

    const inflight = this.policyInflight.get(apiKeyId);
    if (inflight) return inflight;

    const epochBefore = this.policyCacheEpoch;
    const promise = this.policyRepo
      .findOneBy({ apiKeyId })
      .then((row) => {
        if (this.policyCacheEpoch === epochBefore) {
          this.writePolicyCache(
            apiKeyId,
            row,
            Date.now() + POLICY_CACHE_TTL_MS,
          );
        }
        return row;
      })
      .finally(() => {
        if (this.policyInflight.get(apiKeyId) === promise) {
          this.policyInflight.delete(apiKeyId);
        }
      });
    this.policyInflight.set(apiKeyId, promise);
    return promise;
  }

  /** 测试 / 运维清空策略缓存钩子；传 `apiKeyId` 时仅精准逐出该键，缺省清空全部。 */
  clearPolicyCache(apiKeyId?: number): void {
    this.policyCacheEpoch += 1;
    if (apiKeyId !== undefined) {
      this.policyCache.delete(apiKeyId);
      this.policyInflight.delete(apiKeyId);
      return;
    }
    this.policyCache.clear();
    this.policyInflight.clear();
  }

  private writePolicyCache(
    apiKeyId: number,
    value: LlmGatewayKeyPolicy | null,
    expiresAt: number,
  ): void {
    if (this.policyCache.has(apiKeyId)) {
      this.policyCache.delete(apiKeyId);
    } else if (this.policyCache.size >= POLICY_CACHE_MAX_SIZE) {
      const now = Date.now();
      for (const [key, entry] of this.policyCache.entries()) {
        if (entry.expiresAt <= now) {
          this.policyCache.delete(key);
        }
      }
      while (this.policyCache.size >= POLICY_CACHE_MAX_SIZE) {
        const oldestKey = this.policyCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.policyCache.delete(oldestKey);
      }
    }
    this.policyCache.set(apiKeyId, { value, expiresAt });
  }

  /** 管理面：策略列表（拼接凭据展示信息，不含明文 / 哈希）。 */
  async listPolicies(): Promise<LlmGatewayPolicyView[]> {
    const rows = await this.policyRepo.find({ order: { createdAt: "DESC" } });
    const keys = await this.apiKeyRepo.find();
    const keyById = new Map(keys.map((k) => [k.id, k]));
    return rows.map((r) => {
      const key = keyById.get(r.apiKeyId);
      return {
        apiKeyId: r.apiKeyId,
        name: key?.name ?? "",
        keyPrefix: key?.keyPrefix ?? "",
        scope: key?.scope ?? "",
        allowedModels: r.allowedModels,
        requestsPerMinute: r.requestsPerMinute,
        maxConcurrentRequests: r.maxConcurrentRequests,
        enabled: r.enabled,
        expiresAt: key?.expiresAt ? key.expiresAt.toISOString() : null,
        spendCapPeriod: r.spendCapPeriod,
        spendCapMicroUsd: r.spendCapMicroUsd,
      };
    });
  }

  /** 新建 / 全量更新策略行。 */
  async upsertPolicy(
    apiKeyId: number,
    dto: LlmGatewayPolicyPayload,
  ): Promise<LlmGatewayPolicyView> {
    const existing = await this.policyRepo.findOneBy({ apiKeyId });
    if (!existing) {
      // adr-026-exempt: 新建策略行首次落库 INSERT（新主键，不覆盖既有行状态）
      const row = this.policyRepo.create({
        apiKeyId,
        allowedModels: dto.allowedModels,
        requestsPerMinute: dto.requestsPerMinute,
        maxConcurrentRequests: dto.maxConcurrentRequests,
        enabled: dto.enabled,
        spendCapPeriod: dto.spendCapPeriod ?? null,
        spendCapMicroUsd: dto.spendCapMicroUsd ?? null,
      });
      await this.policyRepo.save(row);
      this.clearPolicyCache(apiKeyId);
      return this.toView(row);
    }
    // adr-026-exempt: 策略配置行写（白名单 / 限额 / 启用位为管理员配置，非并发状态流转；无其它写者竞争同一状态迁移）
    await this.policyRepo.update(
      { id: existing.id },
      {
        allowedModels: dto.allowedModels,
        requestsPerMinute: dto.requestsPerMinute,
        maxConcurrentRequests: dto.maxConcurrentRequests,
        enabled: dto.enabled,
        spendCapPeriod: dto.spendCapPeriod ?? null,
        spendCapMicroUsd: dto.spendCapMicroUsd ?? null,
      },
    );
    this.clearPolicyCache(apiKeyId);
    const updated = await this.policyRepo.findOneByOrFail({ id: existing.id });
    return this.toView(updated);
  }

  /** 删除策略行（回落默认放行；Key 本体仍由凭据面管控）。 */
  async deletePolicy(apiKeyId: number): Promise<void> {
    await this.policyRepo.delete({ apiKeyId });
    this.clearPolicyCache(apiKeyId);
  }

  /**
   * 每分钟速率闸：原子预占一次调用。限额 NULL / ≤0 = 不限速，直接放行。
   * 返回 true 放行；false 本桶已超限额（不扣减）。
   */
  async reserveCall(apiKeyId: number, limit: number | null): Promise<boolean> {
    if (limit == null || limit <= 0) return true;
    const windowKey = minuteBucketKey();
    const rows = await this.bucketRepo.query(
      `INSERT INTO "llm_gateway_rate_buckets"
         ("apiKeyId", "windowKey", "usedCalls", "updatedAt")
       VALUES ($1, $2, 1, now())
       ON CONFLICT ("apiKeyId", "windowKey") DO UPDATE SET
         "usedCalls" = "llm_gateway_rate_buckets"."usedCalls" + 1,
         "updatedAt" = now()
       WHERE "llm_gateway_rate_buckets"."usedCalls" < $3
       RETURNING "id"`,
      [apiKeyId, windowKey, Math.floor(limit)],
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  /** 写一条调用台账；台账写失败不回滚主调用（fail-open，仅 warn）。 */
  async recordLog(entry: LlmGatewayLogEntry): Promise<void> {
    try {
      await this.logRepo.insert({
        apiKeyId: entry.apiKeyId,
        modelRequested: entry.modelRequested,
        modelResolved: entry.modelResolved,
        status: entry.status,
        promptTokens: Math.max(0, Math.floor(entry.promptTokens)),
        completionTokens: Math.max(0, Math.floor(entry.completionTokens)),
        cachedInputTokens: Math.max(
          0,
          Math.floor(entry.cachedInputTokens ?? 0),
        ),
        cacheWriteTokens: Math.max(0, Math.floor(entry.cacheWriteTokens ?? 0)),
        reasoningTokens: Math.max(0, Math.floor(entry.reasoningTokens ?? 0)),
        latencyMs: Math.max(0, Math.floor(entry.latencyMs)),
        errorCode: entry.errorCode,
        routingVariant: entry.routingVariant ?? null,
        routingReason: entry.routingReason ?? null,
        costMicroUsd: Math.max(0, Math.floor(entry.costMicroUsd ?? 0)),
        cacheSavingsMicroUsd: Math.max(
          0,
          Math.floor(entry.cacheSavingsMicroUsd ?? 0),
        ),
        pricingVersion: entry.pricingVersion ?? null,
        providerId: entry.providerId ? entry.providerId.slice(0, 64) : null,
        keyFingerprint: entry.keyFingerprint
          ? entry.keyFingerprint.slice(0, 16)
          : null,
        decisionTrace: entry.decisionTrace ?? null,
      });
    } catch (err) {
      this.logger.warn(
        `网关台账写入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 管理面：最近台账分页（可按状态过滤）。 */
  async recentLogs(
    page: number,
    limit: number,
    status?: string | null,
  ): Promise<LlmGatewayLogPage> {
    const take = Math.min(200, Math.max(1, Math.floor(limit)));
    const skip = Math.max(0, (Math.max(1, Math.floor(page)) - 1) * take);
    const where =
      status && status.length > 0
        ? { status: status as LlmGatewayLogStatus }
        : {};
    const [rows, total] = await this.logRepo.findAndCount({
      where,
      order: { createdAt: "DESC" },
      take,
      skip,
    });
    return { rows, total };
  }

  private async toView(
    row: LlmGatewayKeyPolicy,
  ): Promise<LlmGatewayPolicyView> {
    const key = await this.apiKeyRepo.findOneBy({ id: row.apiKeyId });
    return {
      apiKeyId: row.apiKeyId,
      name: key?.name ?? "",
      keyPrefix: key?.keyPrefix ?? "",
      scope: key?.scope ?? "",
      allowedModels: row.allowedModels,
      requestsPerMinute: row.requestsPerMinute,
      maxConcurrentRequests: row.maxConcurrentRequests,
      enabled: row.enabled,
      expiresAt: key?.expiresAt ? key.expiresAt.toISOString() : null,
      spendCapPeriod: row.spendCapPeriod,
      spendCapMicroUsd: row.spendCapMicroUsd,
    };
  }

  /**
   * 在途并发闸：原子认领一个并发名额。限额 NULL / ≤0 = 不限并发，直接放行。
   * 返回 true 认领成功；false 已达在途上限（不扣减）。
   *
   * 与速率桶同一张计数表：`windowKey='concurrency'`，单行 `ON CONFLICT` +
   * `WHERE usedCalls < limit` 条件更新，多副本下不会超卖。
   */
  async claimConcurrency(
    apiKeyId: number,
    limit: number | null,
  ): Promise<boolean> {
    if (limit == null || limit <= 0) return true;
    const rows = await this.bucketRepo.query(
      `INSERT INTO "llm_gateway_rate_buckets"
         ("apiKeyId", "windowKey", "usedCalls", "updatedAt")
       VALUES ($1, $2, 1, now())
       ON CONFLICT ("apiKeyId", "windowKey") DO UPDATE SET
         "usedCalls" = "llm_gateway_rate_buckets"."usedCalls" + 1,
         "updatedAt" = now()
       WHERE "llm_gateway_rate_buckets"."usedCalls" < $3
       RETURNING "id"`,
      [apiKeyId, CONCURRENCY_WINDOW_KEY, Math.floor(limit)],
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  /**
   * 释放一个在途并发名额（请求结束 / 失败 finally 调用）。
   * 计数不允许为负；表不存在该行时静默幂等。
   */
  async releaseConcurrency(apiKeyId: number): Promise<void> {
    await this.bucketRepo.query(
      `UPDATE "llm_gateway_rate_buckets"
         SET "usedCalls" = GREATEST(0, "usedCalls" - 1),
             "updatedAt" = now()
       WHERE "apiKeyId" = $1 AND "windowKey" = $2 AND "usedCalls" > 0`,
      [apiKeyId, CONCURRENCY_WINDOW_KEY],
    );
  }
}
