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
/** 默认冷却 60s。 */
export const DEFAULT_COOLDOWN_SECONDS = 60;

const REDIS_KEY_PREFIX = "ai:provider-cooldown:";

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

function clampCooldownSeconds(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_COOLDOWN_SECONDS;
  return Math.min(
    MAX_COOLDOWN_SECONDS,
    Math.max(MIN_COOLDOWN_SECONDS, Math.floor(n)),
  );
}

@Injectable()
export class AiProviderHealthService implements OnModuleDestroy {
  private readonly logger = new Logger(AiProviderHealthService.name);
  private client: Redis | null = null;
  /** Redis 不可用时的进程内兜底镜像（不跨实例）。 */
  private readonly local = new Map<string, ProviderHealthRecord>();
  private readonly cooldownSeconds: number;

  constructor(private readonly config: ConfigService) {
    this.cooldownSeconds = clampCooldownSeconds(
      this.config.get("AI_FALLBACK_COOLDOWN_SECONDS"),
    );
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
   * 记一次失败：进入冷却 `cooldownSeconds`，连续失败计数 +1。
   * 失败记账本身失败（Redis 写不进）不抛——调用链继续走备选。
   */
  async recordFailure(providerId: string, errorKind: string): Promise<void> {
    const now = Date.now();
    const prev = await this.readRecord(providerId).catch(
      (): ProviderHealthRecord | null => null,
    );
    const record: ProviderHealthRecord = {
      consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
      cooldownUntilMs: now + this.cooldownSeconds * 1_000,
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
        this.cooldownSeconds,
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
}
