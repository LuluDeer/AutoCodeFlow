/**
 * 个人自动化规则级冷却的跨副本原子窗（Wave 13 / R50；Wave 14 / R51 支持 Sentinel / Cluster）。
 *
 * ## 为什么需要它
 *
 * 旧实现把 `(ownerUserId, rule.id)` 的冷却截止时刻存在进程内 Map：单副本下
 * 「首次立即执行 + 窗口内合并同 key 突发」成立，但多副本部署时各实例各存一份，
 * 同一条规则的突发会被每个副本各执行一次，去抖形同虚设。
 *
 * ## 语义
 *
 * - Redis 键：`acf:pa:cooldown:<sha256(ownerUserId + '\0' + ruleId)>`，
 *   哈希后作为单 key 便于 Cluster 槽位计算，且裸 id / 特殊字符不进入键空间；
 * - TTL：`PX <cooldownMs>`（毫秒），值写 `<now + cooldownMs>`（截止时刻 ms，便于排查）；
 * - 单 Lua 脚本原子执行 `SET KEYS[1] ARGV[1] PX ARGV[2] NX`：返回 1 表示拿到
 *   执行权（首次触发或窗口已过），返回 0 表示处于冷却（跳过），无 TOCTOU；
 * - `cooldownMs <= 0` 直接放行，不写 Redis。
 *
 * ## fail-open 与内存 fallback 边界
 *
 * - Redis 惰性建连（不依赖 onModuleInit 顺序），不可用 / EVAL 抛错一律
 *   **fail-open 返回 true**（不阻断事件主链），warn 日志有界节流避免刷屏；
 * - 进程内 Map **仅**用于无 Redis 的单测兜底：`configService` 缺席或显式注入
 *   `setRedisClientForTesting(null)` 时启用，有 Redis 时禁用，避免跨副本语义混淆。
 */
import { createHash } from "node:crypto";
import { Injectable, Logger, OnModuleDestroy, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis, { type ClusterOptions, type RedisOptions } from "ioredis";

import { PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX } from "./personal-automations.constants";

/** Redis 键前缀（单 key，TTL = 冷却窗毫秒数）。 */
export const PERSONAL_AUTOMATION_COOLDOWN_KEY_PREFIX = "acf:pa:cooldown:";

/** fail-open 告警的最小间隔（毫秒），避免 Redis 持续不可用时刷屏。 */
export const PERSONAL_AUTOMATION_COOLDOWN_WARN_INTERVAL_MS = 60_000;

/** Cluster 实例类型（ioredis 默认导出不把 `Cluster` 挂为同名 namespace 类型）。 */
type RedisClusterClient = InstanceType<typeof Redis.Cluster>;

/**
 * 冷却窗所需的 Redis 命令面（结构化类型：ioredis 天然满足，单测用内存替身）。
 */
export interface PersonalAutomationCooldownRedisClient {
  eval(
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): Promise<unknown>;
  quit?(): Promise<unknown>;
  disconnect?(): void;
}

/** 连接配置读取面（ConfigService 或普通对象 `get` 适配器均可满足）。 */
export interface CooldownRedisConfigReader {
  get<T = unknown>(key: string, defaultValue?: T): T | undefined;
}

export interface CooldownRedisEndpoint {
  host: string;
  port: number;
}

/** 冷却窗建连模式（优先级：cluster > sentinel > standalone）。 */
export type CooldownRedisConnectionPlan =
  | {
      mode: "cluster";
      nodes: CooldownRedisEndpoint[];
      clusterOptions: ClusterOptions;
    }
  | {
      mode: "sentinel";
      options: RedisOptions;
    }
  | {
      mode: "standalone";
      options: RedisOptions;
    };

/**
 * 逗号分隔 `host:port` 列表解析（兼容直接读 env 或 `redis.sentinelHosts` 数组）。
 * 非法条目逐条丢弃；结果为空视为未配置。
 */
function normalizeCooldownEndpoints(raw: unknown): CooldownRedisEndpoint[] {
  const items: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  const out: CooldownRedisEndpoint[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      const s = item.trim();
      if (!s) continue;
      const m = /^\[([0-9a-fA-F:.%]+)\]\s*:\s*(\d+)$|^([^:]+):(\d+)$/.exec(s);
      if (!m) continue;
      const host = (m[1] ?? m[3] ?? "").trim();
      const port = Number(m[2] ?? m[4]);
      if (host && Number.isInteger(port) && port >= 1 && port <= 65535) {
        out.push({ host, port });
      }
      continue;
    }
    if (item && typeof item === "object") {
      const rec = item as { host?: unknown; port?: unknown };
      const host = typeof rec.host === "string" ? rec.host.trim() : "";
      const port =
        typeof rec.port === "number"
          ? rec.port
          : typeof rec.port === "string" && rec.port.trim() !== ""
            ? Number(rec.port)
            : NaN;
      if (host && Number.isInteger(port) && port >= 1 && port <= 65535) {
        out.push({ host, port });
      }
    }
  }
  return out;
}

function normalizeCooldownSentinelName(raw: unknown): string {
  if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
  return "mymaster";
}

/**
 * 纯函数：从 `ConfigService` 形状的 `get(key)` 解析冷却窗建连计划。
 *
 * - 优先级：`redis.clusterNodes`（>0 合法节点）> `redis.sentinelHosts` > `redis.host/port`；
 * - 单 key EVAL 由 `KEYS[1]` 决定槽位；Cluster 模式强制 `db: 0`（Redis Cluster 仅支持 db 0）；
 * - 保留 `lazyConnect: true`、`commandTimeout: 3000`、`maxRetriesPerRequest: 1`、有界重连退避与 TLS 配置。
 */
export function resolveCooldownRedisConnection(
  config: CooldownRedisConfigReader,
): CooldownRedisConnectionPlan {
  const password = config.get<string>("redis.password") || undefined;
  const tlsOptions =
    config.get<boolean>("redis.tls") === true
      ? {
          tls: {
            rejectUnauthorized:
              config.get<boolean>("redis.tlsRejectUnauthorized") !== false,
          },
        }
      : {};
  const retryStrategy = (times: number) => Math.min(times * 100, 3000);

  const clusterNodes = normalizeCooldownEndpoints(
    config.get<unknown>("redis.clusterNodes"),
  );
  if (clusterNodes.length > 0) {
    const redisOptions: NonNullable<ClusterOptions["redisOptions"]> = {
      password,
      // Redis Cluster 只有 db 0；显式写 0 防止非 0 配置泄漏进节点连接。
      db: 0,
      commandTimeout: 3000,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
      ...tlsOptions,
    };
    return {
      mode: "cluster",
      nodes: clusterNodes,
      clusterOptions: {
        redisOptions,
        lazyConnect: true,
        // 有界拓扑重试；单节点连接重连默认关闭（Cluster 依赖 MOVED 刷新槽位）。
        clusterRetryStrategy: (times) => Math.min(times * 100, 3000),
        // 有界重定向与故障转移重试，避免单节点抖动时命令无界悬挂。
        maxRedirections: 16,
        retryDelayOnFailover: 200,
        retryDelayOnClusterDown: 200,
        retryDelayOnTryAgain: 200,
      },
    };
  }

  const sentinelHosts = normalizeCooldownEndpoints(
    config.get<unknown>("redis.sentinelHosts"),
  );
  const commonOptions: RedisOptions = {
    password,
    db: config.get<number>("redis.db", 0) ?? 0,
    commandTimeout: 3000,
    // 有界退避；命令在断连期排队，超时即如实失败走 fail-open。
    // 不设 enableOfflineQueue=false：惰性 connect() 是异步的，首条 EVAL 常
    // 落在 connect 完成前，关离线队列会让首次去抖必然 fail-open 而失效。
    retryStrategy,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    ...tlsOptions,
  };
  if (sentinelHosts.length > 0) {
    return {
      mode: "sentinel",
      options: {
        ...commonOptions,
        sentinels: sentinelHosts,
        name: normalizeCooldownSentinelName(
          config.get<unknown>("redis.sentinelName"),
        ),
      },
    };
  }
  return {
    mode: "standalone",
    options: {
      ...commonOptions,
      host: config.get<string>("redis.host") ?? undefined,
      port: config.get<number>("redis.port") ?? undefined,
    },
  };
}

/** `(ownerUserId, ruleId)` → 安全、定长的 Redis 键。 */
export function personalAutomationCooldownKey(
  ownerUserId: string,
  ruleId: string,
): string {
  const digest = createHash("sha256")
    .update(`${ownerUserId}\u0000${ruleId}`)
    .digest("hex");
  return `${PERSONAL_AUTOMATION_COOLDOWN_KEY_PREFIX}${digest}`;
}

@Injectable()
export class PersonalAutomationCooldownStore implements OnModuleDestroy {
  private readonly logger = new Logger(PersonalAutomationCooldownStore.name);
  private client: Redis | RedisClusterClient | null = null;
  private testClient: PersonalAutomationCooldownRedisClient | null = null;
  /** 显式注入 null client：强制走内存 fallback（即使 ConfigService 在场）。 */
  private explicitNullClient = false;
  /** 仅无 Redis 单测使用的有界后备 Map：key = 冷却 Redis 键，value = 截止时刻（ms）。 */
  private readonly fallbackUntilByKey = new Map<string, number>();
  private now: () => number = () => Date.now();
  private lastWarnAt = -Infinity;

  constructor(
    @Optional()
    private readonly configService?: ConfigService | null,
  ) {}

  /** 单测可注入时钟，稳定断言窗口边界与 warn 节流。 */
  setCooldownNow(fn: () => number): void {
    this.now = fn;
  }

  /**
   * 测试缝：注入外部客户端（或显式 null 触发内存 fallback）。
   * 替换前先断开既有真实连接，避免残留句柄。
   */
  setRedisClientForTesting(
    client: PersonalAutomationCooldownRedisClient | null,
  ): void {
    if (this.client) {
      this.client.disconnect();
      this.client = null;
    }
    this.testClient = client;
    this.explicitNullClient = client === null;
    this.fallbackUntilByKey.clear();
  }

  /**
   * 尝试获取 `(ownerUserId, ruleId)` 在 `cooldownMs` 内的执行权。
   * Redis 不可用 / Lua 执行失败时 fail-open 返回 true，绝不阻断事件主链。
   */
  async tryAcquire(
    ownerUserId: string,
    ruleId: string,
    cooldownMs: number,
  ): Promise<boolean> {
    if (!Number.isFinite(cooldownMs) || cooldownMs <= 0) return true;

    const key = personalAutomationCooldownKey(ownerUserId, ruleId);
    const client = this.rawClient();
    if (!client) {
      if (this.fallbackEnabled()) {
        return this.tryAcquireInMemory(key, cooldownMs);
      }
      // 有 ConfigService 但建连失败：fail-open，不切内存 Map（避免跨副本语义混淆）。
      this.warnThrottled(
        "personal automation cooldown redis unavailable; fail-open",
      );
      return true;
    }

    try {
      const result = await client.eval(
        PersonalAutomationCooldownStore.TRY_ACQUIRE_LUA,
        1,
        key,
        String(this.now() + cooldownMs),
        String(Math.ceil(cooldownMs)),
      );
      return Number(result) === 1;
    } catch (err: unknown) {
      this.warnThrottled(
        `personal automation cooldown eval failed; fail-open: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return true;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.fallbackUntilByKey.clear();
    if (this.testClient) {
      await this.testClient.quit?.().catch((): undefined => undefined);
      this.testClient.disconnect?.();
    }
    this.testClient = null;
    this.explicitNullClient = false;
    if (this.client) {
      await this.client.quit().catch((): undefined => undefined);
      this.client.disconnect();
      this.client = null;
    }
  }

  /**
   * 单 Lua 原子窗：`SET key <now+cooldownMs> PX <cooldownMs> NX`。
   * SET 成功返回 'OK'（→ 1），键已存在返回 nil/false（→ 0）。
   * 单 key 脚本，Redis Cluster 下由 KEYS[1] 决定槽位。
   */
  private static readonly TRY_ACQUIRE_LUA = `
local ok = redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2], 'NX')
if ok then return 1 end
return 0`;

  private rawClient(): PersonalAutomationCooldownRedisClient | null {
    if (this.explicitNullClient) return null;
    if (this.testClient) return this.testClient;
    if (!this.configService) return null;
    return this.ensureClient();
  }

  /** 仅无 ConfigService 或显式注入 null client 时启用内存 fallback。 */
  private fallbackEnabled(): boolean {
    return !this.configService || this.explicitNullClient;
  }

  /**
   * 惰性建连（与 notification-digest.service.ts 同口径）：不依赖 onModuleInit
   * 顺序；Redis 不可达时返回 null，不阻塞主链。
   * 拓扑选择（cluster > sentinel > 单节点）集中在 resolveCooldownRedisConnection。
   */
  private ensureClient(): PersonalAutomationCooldownRedisClient | null {
    if (this.client) return this.client;
    if (!this.configService) return null;
    try {
      const plan = resolveCooldownRedisConnection(this.configService);
      const client: Redis | RedisClusterClient =
        plan.mode === "cluster"
          ? new Redis.Cluster(plan.nodes, plan.clusterOptions)
          : new Redis(plan.options);
      this.client = client;
      // Cluster 在拓扑未就绪 / 槽位迁移期会抛未捕获异常风险较低，仍挂上 error 与 node error 监听防裸崩。
      client.on("error", (err: Error) => {
        this.warnThrottled(
          `personal automation cooldown redis error: ${err.message}`,
        );
      });
      if (plan.mode === "cluster") {
        (client as unknown as RedisClusterClient).on(
          "node error",
          (err: Error) => {
            this.warnThrottled(
              `personal automation cooldown redis node error: ${err.message}`,
            );
          },
        );
      }
      client.connect().catch((): undefined => undefined);
      return this.client;
    } catch (err: unknown) {
      this.warnThrottled(
        `personal automation cooldown redis unavailable: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private tryAcquireInMemory(key: string, cooldownMs: number): boolean {
    const now = this.now();
    const previous = this.fallbackUntilByKey.get(key);
    if (previous !== undefined && now < previous) return false;
    this.touchFallback(key, now + cooldownMs);
    return true;
  }

  /** 有界 Map：超过上限时淘汰最旧插入的键（Map 迭代顺序即插入顺序）。 */
  private touchFallback(key: string, until: number): void {
    if (this.fallbackUntilByKey.has(key)) {
      this.fallbackUntilByKey.delete(key);
    } else if (
      this.fallbackUntilByKey.size >= PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX
    ) {
      const oldest = this.fallbackUntilByKey.keys().next().value;
      if (oldest !== undefined) this.fallbackUntilByKey.delete(oldest);
    }
    this.fallbackUntilByKey.set(key, until);
  }

  private warnThrottled(message: string): void {
    const now = this.now();
    if (now - this.lastWarnAt < PERSONAL_AUTOMATION_COOLDOWN_WARN_INTERVAL_MS) {
      return;
    }
    this.lastWarnAt = now;
    this.logger.warn(message);
  }
}
