/**
 * R40-S12：Provider 失败冷却（熔断记账）。
 *
 * ## 存储机制
 * 优先 Redis（跨实例共享 TTL 冷却）：key `ai:provider-cooldown:<id>`，
 * value 为健康记录 JSON，`EX` = 冷却秒数；Redis 不可用时**降级为进程内 Map**，
 * 不阻塞调用路径。所有 Redis 命令都包在 try/catch 内——缓存/熔断记账失败不得
 * 反过来打挂一次 AI 调用。
 *
 * ## 多副本一致性边界（务必在交付说明里写明）
 *  · Redis 可用：冷却态跨实例共享（GET 即判冷却）；本地 Map 仅作 Redis 不可用时
 *    的兜底镜像；
 *  · Redis 不可用：冷却态是**进程内**的，多副本下各实例各自记账（可能 A 实例
 *    仍向坏 provider 发一轮），与未引入熔断前的行为等价，不劣化；
 *  · 冷却计时只影响**后续请求**的候选选择，不回滚当前请求内已确定的顺序。
 *
 * 不在这里做重试退避：退避仍由 agent 层 `agent-llm-retry.ts` 负责；本层只
 * 标记「这个端点短期别再优先撞」。
 */
import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";

/** 冷却秒数下限（env `AI_FALLBACK_COOLDOWN_SECONDS` 不得低于此值）。 */
export const MIN_COOLDOWN_SECONDS = 10;
/** 冷却秒数上限。 */
export const MAX_COOLDOWN_SECONDS = 600;
/** 单次显式覆写冷却秒数上限（24 小时，对齐手动熔断板最大 TTL）。 */
export const MAX_FAILURE_TTL_OVERRIDE_SECONDS = 86_400;
/** 默认冷却 60s。 */
export const DEFAULT_COOLDOWN_SECONDS = 60;

/** 模型级隔离冷却毫秒数下限 / 上限 / 默认（2 分钟）。 */
export const MIN_MODEL_COOLDOWN_MS = 1_000;
export const MAX_MODEL_COOLDOWN_MS = 86_400_000;
export const DEFAULT_MODEL_COOLDOWN_MS = 120_000;

const REDIS_KEY_PREFIX = "ai:provider-cooldown:";
const MODEL_REDIS_KEY_PREFIX = "ai:model-cooldown:";
const MODEL_REDIS_INDEX_KEY = "ai:model-cooldown:index";
const MAX_LOCAL_MODEL_COOLDOWNS = 10_000;

/** 一条健康记录（持久化到 Redis / 镜像到本地 Map）。 */
export interface ProviderHealthRecord {
  consecutiveFailures: number;
  /** 冷却截止时间（epoch ms）；null = 当前不在冷却。 */
  cooldownUntilMs: number | null;
  lastErrorKind: string | null;
  updatedAt: string;
}

/** 对外视图（不含任何凭据 / 请求正文）。 */
export interface ProviderHealthView {
  providerId: string;
  inCooldown: boolean;
  cooldownUntil: string | null;
  lastErrorKind: string | null;
  consecutiveFailures: number;
  updatedAt: string | null;
}

/** 模型级隔离冷却记录（持久化到 Redis / 镜像到本地 Map）。 */
export interface ModelCooldownRecord {
  providerId: string;
  model: string;
  keyFingerprint: string | null;
  cooldownUntilMs: number;
  ttlMs: number;
  reason: string;
  refusalCount: number;
  updatedAt: string;
}

/** 模型级隔离冷却对外视图。 */
export interface ModelCooldownView {
  providerId: string;
  model: string;
  keyFingerprint: string | null;
  cooldownUntil: string;
  remainingMs: number;
  reason: string;
  refusalCount: number;
  updatedAt: string;
}

function clampCooldownSeconds(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_COOLDOWN_SECONDS;
  return Math.min(
    MAX_COOLDOWN_SECONDS,
    Math.max(MIN_COOLDOWN_SECONDS, Math.floor(n)),
  );
}

function clampModelCooldownMs(raw: unknown, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(
    MAX_MODEL_COOLDOWN_MS,
    Math.max(MIN_MODEL_COOLDOWN_MS, Math.floor(n)),
  );
}

function normalizeScopePart(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function modelScopeKey(
  providerId: string,
  model: string,
  keyFp?: string | null,
): string {
  const fp = normalizeScopePart(keyFp);
  return fp
    ? `${providerId}\u0000${model}\u0000${fp}`
    : `${providerId}\u0000${model}`;
}

function modelRedisMember(
  providerId: string,
  model: string,
  keyFp?: string | null,
): string {
  const fp = normalizeScopePart(keyFp);
  return fp
    ? `${encodeURIComponent(providerId)}:${encodeURIComponent(model)}:${encodeURIComponent(fp)}`
    : `${encodeURIComponent(providerId)}:${encodeURIComponent(model)}`;
}

function toModelCooldownView(
  rec: ModelCooldownRecord,
  now: number,
): ModelCooldownView {
  return {
    providerId: rec.providerId,
    model: rec.model,
    keyFingerprint: rec.keyFingerprint,
    cooldownUntil: new Date(rec.cooldownUntilMs).toISOString(),
    remainingMs: Math.max(0, rec.cooldownUntilMs - now),
    reason: rec.reason,
    refusalCount: rec.refusalCount,
    updatedAt: rec.updatedAt,
  };
}

@Injectable()
export class AiProviderHealthService implements OnModuleDestroy {
  private readonly logger = new Logger(AiProviderHealthService.name);
  private client: Redis | null = null;
  /** Redis 不可用时的进程内兜底镜像（不跨实例）。 */
  private readonly local = new Map<string, ProviderHealthRecord>();
  /** 模型级隔离冷却的进程内兜底镜像（scopeKey -> ModelCooldownRecord）。 */
  private readonly localModelCooldowns = new Map<string, ModelCooldownRecord>();
  private readonly cooldownSeconds: number;
  private readonly defaultModelCooldownMs: number;

  constructor(private readonly config: ConfigService) {
    this.cooldownSeconds = clampCooldownSeconds(
      this.config.get("AI_FALLBACK_COOLDOWN_SECONDS"),
    );
    const rawModelSec = Number(this.config.get("AI_MODEL_COOLDOWN_SECONDS"));
    this.defaultModelCooldownMs =
      Number.isFinite(rawModelSec) && rawModelSec > 0
        ? clampModelCooldownMs(rawModelSec * 1_000, DEFAULT_MODEL_COOLDOWN_MS)
        : DEFAULT_MODEL_COOLDOWN_MS;
  }

  private ensureRedis(): Redis | null {
    if (this.client) return this.client;
    try {
      this.client = new Redis({
        host: this.config.get("redis.host"),
        port: this.config.get<number>("redis.port"),
        password: this.config.get("redis.password"),
        db: this.config.get<number>("redis.db", 0),
        commandTimeout: 3_000,
        retryStrategy: (times) => Math.min(times * 100, 3_000),
        enableOfflineQueue: false,
      });
      this.client.on("error", (err: Error) => {
        this.logger.error(`provider 冷却 Redis 连接错误：${err.message}`);
      });
    } catch {
      this.client = null;
    }
    return this.client;
  }

  onModuleDestroy(): void {
    if (this.client) {
      void this.client.quit().catch((): void => undefined);
      this.client = null;
    }
  }

  private redisKey(providerId: string): string {
    return `${REDIS_KEY_PREFIX}${providerId}`;
  }

  /** 读取一条健康记录（Redis 优先，失败回落本地镜像）。 */
  private async readRecord(
    providerId: string,
  ): Promise<ProviderHealthRecord | null> {
    const redis = this.ensureRedis();
    if (redis) {
      try {
        const raw = await redis.get(this.redisKey(providerId));
        if (raw) return JSON.parse(raw) as ProviderHealthRecord;
        // Redis 有记录但已过期 ⇒ 本地镜像同步清掉，避免旧冷却残留
        this.local.delete(providerId);
        return null;
      } catch {
        // Redis 不可用 → 回落本地
      }
    }
    return this.local.get(providerId) ?? null;
  }

  /** 单条冷却判定（热路径逐条调用，Redis 未过期记录即冷却中）。 */
  async isInCooldown(
    providerId: string,
    now: number = Date.now(),
  ): Promise<boolean> {
    const rec = await this.readRecord(providerId).catch(
      (): ProviderHealthRecord | null => null,
    );
    return !!(rec?.cooldownUntilMs && rec.cooldownUntilMs > now);
  }

  /**
   * 把一批候选 id 过滤为「处于冷却中」的集合（供候选规划）。
   * 只对调用方给出的显式 id 逐条查 Redis——不做 KEYS 枚举。
   */
  async cooledDownIds(ids: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    await Promise.all(
      ids.map(async (id) => {
        if (await this.isInCooldown(id)) out.add(id);
      }),
    );
    return out;
  }

  /**
   * 记一次失败：进入冷却（默认 `cooldownSeconds`，支持显式 `ttlSecondsOverride` 覆写），连续失败计数 +1。
   * 当显式传入 `ttlSecondsOverride`（如手动熔断 `trip`）时，以该 TTL 为准写入 Redis 与本地镜像，跨副本生效；
   * 缺省时保留已存在的更长冷却窗口，避免常规失败缩短运维手动拉闸的 TTL。
   * 失败记账本身失败（Redis 写不进）不抛——调用链继续走备选。
   */
  async recordFailure(
    providerId: string,
    errorKind: string,
    ttlSecondsOverride?: number,
  ): Promise<void> {
    const now = Date.now();
    const hasExplicitOverride =
      typeof ttlSecondsOverride === "number" &&
      Number.isFinite(ttlSecondsOverride) &&
      ttlSecondsOverride > 0;
    const baseTtlSeconds = hasExplicitOverride
      ? Math.min(
          MAX_FAILURE_TTL_OVERRIDE_SECONDS,
          Math.max(1, Math.floor(ttlSecondsOverride)),
        )
      : this.cooldownSeconds;
    const prev = await this.readRecord(providerId).catch(
      (): ProviderHealthRecord | null => null,
    );
    const candidateUntilMs = now + baseTtlSeconds * 1_000;
    const cooldownUntilMs =
      !hasExplicitOverride &&
      prev?.cooldownUntilMs &&
      prev.cooldownUntilMs > candidateUntilMs
        ? prev.cooldownUntilMs
        : candidateUntilMs;
    const redisTtlSeconds = hasExplicitOverride
      ? baseTtlSeconds
      : Math.max(1, Math.ceil((cooldownUntilMs - now) / 1_000));
    const record: ProviderHealthRecord = {
      consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
      cooldownUntilMs,
      lastErrorKind: errorKind,
      updatedAt: new Date(now).toISOString(),
    };
    this.local.set(providerId, record);

    const redis = this.ensureRedis();
    if (!redis) return;
    try {
      await redis.set(
        this.redisKey(providerId),
        JSON.stringify(record),
        "EX",
        redisTtlSeconds,
      );
    } catch {
      // 保留本地镜像；Redis 写失败不影响调用
    }
  }

  /** 记一次成功：清除该 provider 的冷却态。 */
  async recordSuccess(providerId: string): Promise<void> {
    this.local.delete(providerId);
    const redis = this.ensureRedis();
    if (!redis) return;
    try {
      await redis.del(this.redisKey(providerId));
    } catch {
      // 本地已清；Redis 清理失败不影响调用
    }
  }

  /** 管理面快照：本地镜像可见的全部健康记录（best-effort，见文件头一致性边界）。 */
  async snapshot(now: number = Date.now()): Promise<ProviderHealthView[]> {
    const views: ProviderHealthView[] = [];
    for (const [providerId, rec] of this.local) {
      const inCooldown = !!(rec.cooldownUntilMs && rec.cooldownUntilMs > now);
      views.push({
        providerId,
        inCooldown,
        cooldownUntil: rec.cooldownUntilMs
          ? new Date(rec.cooldownUntilMs).toISOString()
          : null,
        lastErrorKind: rec.lastErrorKind,
        consecutiveFailures: rec.consecutiveFailures,
        updatedAt: rec.updatedAt,
      });
    }
    return views.sort((a, b) => a.providerId.localeCompare(b.providerId));
  }

  // ── W47-1：模型级隔离冷却（避免单模型 404/429 误杀整把 Key 或整个 Provider）──

  private modelRedisKey(member: string): string {
    return `${MODEL_REDIS_KEY_PREFIX}${member}`;
  }

  private pruneLocalModelCooldowns(now: number): void {
    for (const [k, rec] of this.localModelCooldowns) {
      if (rec.cooldownUntilMs <= now) {
        this.localModelCooldowns.delete(k);
      }
    }
    if (this.localModelCooldowns.size > MAX_LOCAL_MODEL_COOLDOWNS) {
      const overflow =
        this.localModelCooldowns.size - MAX_LOCAL_MODEL_COOLDOWNS;
      let removed = 0;
      for (const k of this.localModelCooldowns.keys()) {
        this.localModelCooldowns.delete(k);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  private async readModelCooldownRecord(
    providerId: string,
    model: string,
    keyFp?: string | null,
  ): Promise<ModelCooldownRecord | null> {
    const scopeKey = modelScopeKey(providerId, model, keyFp);
    const member = modelRedisMember(providerId, model, keyFp);
    const redis = this.ensureRedis();
    if (redis) {
      try {
        const raw = await redis.get(this.modelRedisKey(member));
        if (raw) {
          const parsed = JSON.parse(raw) as ModelCooldownRecord;
          if (
            parsed &&
            typeof parsed.cooldownUntilMs === "number" &&
            typeof parsed.providerId === "string" &&
            typeof parsed.model === "string"
          ) {
            return parsed;
          }
        }
        this.localModelCooldowns.delete(scopeKey);
        return null;
      } catch {
        // Redis 不可用或缓存损坏 → 回落本地镜像
      }
    }
    return this.localModelCooldowns.get(scopeKey) ?? null;
  }

  /**
   * 记录单模型拒绝 / 限流：仅冷却 `(providerId, model[, keyFp])` 维度，
   * 不触发整把 Key 或整个 Provider 熔断。
   */
  async recordModelRefusal(
    providerId: string,
    model: string,
    keyFp?: string | null,
    ttlMs?: number,
    reason = "model_refusal",
  ): Promise<ModelCooldownView | null> {
    const pid = normalizeScopePart(providerId);
    const mdl = normalizeScopePart(model);
    if (!pid || !mdl) return null;
    const fp = normalizeScopePart(keyFp) || null;
    const now = Date.now();
    const effectiveTtlMs = clampModelCooldownMs(
      ttlMs,
      this.defaultModelCooldownMs,
    );
    const ttlSeconds = Math.max(1, Math.ceil(effectiveTtlMs / 1_000));
    const scopeKey = modelScopeKey(pid, mdl, fp);
    const member = modelRedisMember(pid, mdl, fp);

    const prev = await this.readModelCooldownRecord(pid, mdl, fp).catch(
      (): ModelCooldownRecord | null => null,
    );
    const prevCount =
      prev && prev.cooldownUntilMs > now ? prev.refusalCount : 0;

    const record: ModelCooldownRecord = {
      providerId: pid,
      model: mdl,
      keyFingerprint: fp,
      cooldownUntilMs: now + effectiveTtlMs,
      ttlMs: effectiveTtlMs,
      reason: (reason || "model_refusal").slice(0, 128),
      refusalCount: prevCount + 1,
      updatedAt: new Date(now).toISOString(),
    };

    this.pruneLocalModelCooldowns(now);
    this.localModelCooldowns.set(scopeKey, record);

    const redis = this.ensureRedis();
    if (redis) {
      try {
        await redis.set(
          this.modelRedisKey(member),
          JSON.stringify(record),
          "EX",
          ttlSeconds,
        );
        if (typeof redis.sadd === "function") {
          await redis.sadd(MODEL_REDIS_INDEX_KEY, member);
        }
      } catch {
        // 保留本地镜像；Redis 写失败不阻塞主调用
      }
    }

    return toModelCooldownView(record, now);
  }

  /**
   * 判定 `(providerId, model[, keyFp])` 当前是否处于模型级隔离冷却。
   * 传入 `keyFp` 时：若该 Key+Model 被冷却，或整个 Provider+Model 被冷却，均返回 true。
   */
  async isModelCoolingDown(
    providerId: string,
    model: string,
    keyFp?: string | null,
    now: number = Date.now(),
  ): Promise<boolean> {
    const pid = normalizeScopePart(providerId);
    const mdl = normalizeScopePart(model);
    if (!pid || !mdl) return false;
    const fp = normalizeScopePart(keyFp) || null;

    if (fp) {
      const keyRec = await this.readModelCooldownRecord(pid, mdl, fp).catch(
        (): ModelCooldownRecord | null => null,
      );
      if (keyRec && keyRec.cooldownUntilMs > now) return true;
    }

    const modelRec = await this.readModelCooldownRecord(pid, mdl, null).catch(
      (): ModelCooldownRecord | null => null,
    );
    return !!(modelRec && modelRec.cooldownUntilMs > now);
  }

  /**
   * 解除模型级隔离冷却（支持按 providerId / model / keyFp 精确或批量清除；
   * 全部缺省则清除所有模型级冷却）。返回实际清除条数。
   */
  async clearModelCooldown(
    providerId?: string | null,
    model?: string | null,
    keyFp?: string | null,
  ): Promise<number> {
    const pid = normalizeScopePart(providerId) || null;
    const mdl = normalizeScopePart(model) || null;
    const fp = normalizeScopePart(keyFp) || null;

    const matches = (rec: {
      providerId: string;
      model: string;
      keyFingerprint: string | null;
    }): boolean => {
      if (pid && rec.providerId !== pid) return false;
      if (mdl && rec.model !== mdl) return false;
      if (fp && rec.keyFingerprint !== fp) return false;
      return true;
    };

    const membersToClear = new Set<string>();
    const localKeysToDelete = new Set<string>();

    // 若给出了 providerId + model，显式加入精确目标成员（即便本地镜像尚未缓存）
    if (pid && mdl) {
      membersToClear.add(modelRedisMember(pid, mdl, fp));
      localKeysToDelete.add(modelScopeKey(pid, mdl, fp));
    }

    for (const [scopeKey, rec] of this.localModelCooldowns) {
      if (matches(rec)) {
        localKeysToDelete.add(scopeKey);
        membersToClear.add(
          modelRedisMember(rec.providerId, rec.model, rec.keyFingerprint),
        );
      }
    }

    const redis = this.ensureRedis();
    let redisCleared = 0;
    if (redis) {
      try {
        if (typeof redis.smembers === "function") {
          const indexed = await redis.smembers(MODEL_REDIS_INDEX_KEY);
          for (const member of indexed) {
            const raw = await redis.get(this.modelRedisKey(member));
            if (!raw) {
              if (typeof redis.srem === "function") {
                await redis.srem(MODEL_REDIS_INDEX_KEY, member);
              }
              continue;
            }
            try {
              const rec = JSON.parse(raw) as ModelCooldownRecord;
              if (matches(rec)) {
                membersToClear.add(member);
                localKeysToDelete.add(
                  modelScopeKey(rec.providerId, rec.model, rec.keyFingerprint),
                );
              }
            } catch {
              membersToClear.add(member);
            }
          }
        }
        for (const member of membersToClear) {
          const deleted = await redis.del(this.modelRedisKey(member));
          if (deleted > 0) redisCleared += deleted;
          if (typeof redis.srem === "function") {
            await redis.srem(MODEL_REDIS_INDEX_KEY, member);
          }
        }
      } catch {
        // Redis 清理失败不阻塞本地清理
      }
    }

    let localCleared = 0;
    for (const scopeKey of localKeysToDelete) {
      if (this.localModelCooldowns.delete(scopeKey)) {
        localCleared += 1;
      }
    }

    return Math.max(redisCleared, localCleared);
  }

  /**
   * 列出当前生效的模型级隔离冷却（优先合并 Redis 索引与本地镜像，剔除已过期项）。
   */
  async listActiveModelCooldowns(
    optionsOrNow?:
      | number
      | { providerId?: string | null; model?: string | null; now?: number },
  ): Promise<ModelCooldownView[]> {
    const now =
      typeof optionsOrNow === "number"
        ? optionsOrNow
        : (optionsOrNow?.now ?? Date.now());
    const filterProvider =
      typeof optionsOrNow === "object"
        ? normalizeScopePart(optionsOrNow?.providerId)
        : "";
    const filterModel =
      typeof optionsOrNow === "object"
        ? normalizeScopePart(optionsOrNow?.model)
        : "";

    this.pruneLocalModelCooldowns(now);
    const merged = new Map<string, ModelCooldownRecord>();

    for (const [scopeKey, rec] of this.localModelCooldowns) {
      if (rec.cooldownUntilMs > now) {
        merged.set(scopeKey, rec);
      }
    }

    const redis = this.ensureRedis();
    if (redis && typeof redis.smembers === "function") {
      try {
        const members = await redis.smembers(MODEL_REDIS_INDEX_KEY);
        for (const member of members) {
          const raw = await redis.get(this.modelRedisKey(member));
          if (!raw) {
            if (typeof redis.srem === "function") {
              await redis.srem(MODEL_REDIS_INDEX_KEY, member);
            }
            continue;
          }
          try {
            const rec = JSON.parse(raw) as ModelCooldownRecord;
            if (!rec || rec.cooldownUntilMs <= now) {
              if (typeof redis.srem === "function") {
                await redis.srem(MODEL_REDIS_INDEX_KEY, member);
              }
              continue;
            }
            const scopeKey = modelScopeKey(
              rec.providerId,
              rec.model,
              rec.keyFingerprint,
            );
            const prev = merged.get(scopeKey);
            if (!prev || rec.cooldownUntilMs >= prev.cooldownUntilMs) {
              merged.set(scopeKey, rec);
            }
          } catch {
            // 忽略损坏条目
          }
        }
      } catch {
        // Redis 不可用 → 退回本地镜像
      }
    }

    const views: ModelCooldownView[] = [];
    for (const rec of merged.values()) {
      if (filterProvider && rec.providerId !== filterProvider) continue;
      if (filterModel && rec.model !== filterModel) continue;
      views.push(toModelCooldownView(rec, now));
    }

    return views.sort((a, b) => {
      const p = a.providerId.localeCompare(b.providerId);
      if (p !== 0) return p;
      const m = a.model.localeCompare(b.model);
      if (m !== 0) return m;
      return (a.keyFingerprint ?? "").localeCompare(b.keyFingerprint ?? "");
    });
  }
}
