import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import { randomBytes } from "crypto";

/**
 * N3: acquireLock 在 client 未 ready 时的有界等待窗口（毫秒）。
 * 启动竞态（SchedulerService.onModuleInit 先于 RedisLockService.onModuleInit
 * 执行）曾让首次 acquireLock 直接抛错并触发 ~15s 的 fail-open 假 Leader 窗口；
 * 现在首次调用会创建 client 并等待其 ready（Redis 可达时为毫秒级），超时仍
 * 抛错以保留"Redis 真不可用时 fail-open"语义。
 */
export const REDIS_READY_WAIT_MS = 3_000;

/**
 * 第四轮审计（A9）: watchdog 连续续期失败容忍上限。毫秒级 Redis 抖动（单次
 * commandTimeout/瞬断）不应立即放弃租约续期；连续 3 次（≥2 个完整续期周期）
 * 才判定为真不可用并停表。导出常量便于调用方与测试对齐语义。
 */
export const REDIS_LOCK_WATCHDOG_MAX_CONSECUTIVE_FAILURES = 3;

/**
 * 停机释放持锁的有界等待窗口（毫秒）。
 *
 * 优雅停机必须主动释放 Leader 租约，否则接管方要等整段 TTL（90s）过期才能抢锁——
 * "优雅停机也没换来快速接管"。但释放命令若卡在 Redis 不可达上，不能把停机拖回
 * ShutdownGuard 的 15s 强退；故每把锁 `Promise.race(release, 1s 超时)`，超时/失败
 * 仅 warn，进程照常退出（租约自然过期，接管延迟退化为 TTL 兜底，不卡死停机）。
 */
export const LOCK_SHUTDOWN_RELEASE_TIMEOUT_MS = 1_000;

@Injectable()
export class RedisLockService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisLockService.name);
  private client: Redis | null = null;

  /**
   * 本机当前持有的活动锁（key → 租约句柄）。停机时据此先停 watchdog、再有界释放，
   * 避免「释放后又被续一次」的竞态，也确保所有 Leader 租约在退出前被主动交还。
   */
  private activeLocks = new Map<
    string,
    { lockId: string; watchdog: { stop: () => void } | null }
  >();

  constructor(private configService: ConfigService) {}

  /**
   * N3: create the client lazily but idempotently. Provider instantiation /
   * lifecycle order is not guaranteed relative to consumers — the scheduler's
   * onModuleInit used to run before this service's, so its first acquireLock
   * hit an undefined client and degraded to a fail-open "fake leader" for a
   * full retry cycle. Callers must never depend on onModuleInit having run.
   */
  private ensureClient(): Redis {
    if (!this.client) {
      this.client = new Redis({
        host: this.configService.get("redis.host"),
        port: this.configService.get<number>("redis.port"),
        password: this.configService.get("redis.password"),
        db: this.configService.get<number>("redis.db", 0),
        // P2: bound every Redis call to fail fast instead of hanging on a
        // partitioned network. Without this, the lock watchdog can wedge.
        commandTimeout: 3000,
        retryStrategy: (times) => Math.min(times * 100, 3000),
      });
      this.client.on("error", (err: Error) => {
        // Prevent unhandled rejection — ioredis auto-reconnects on connection errors
        this.logger.error(`Redis connection error: ${err.message}`);
      });
    }
    return this.client;
  }

  /**
   * SEC-R3-4：原子「首次占用」（SET NX PX）。返回 true = 本次是第一次，
   * false = 键已存在（调用方据此做幂等/去重）。
   *
   * 与锁的区别：不做 watchdog 续期、不持有句柄——它只回答「这个键之前有人
   * 写过吗」，到点自动过期。Redis 不可达时抛错，由调用方决定 fail-open 还是
   * fail-closed（webhook 去重选择 fail-open：宁可重复执行，不可让集成全挂）。
   */
  async setIfAbsent(key: string, ttlMs: number, value = "1"): Promise<boolean> {
    const client = this.ensureClient();
    const res = await client.set(key, value, "PX", Math.max(1, ttlMs), "NX");
    return res === "OK";
  }

  /** 读取一个普通键（去重/幂等用；与锁无关）。Redis 不可达时抛错。 */
  async getValue(key: string): Promise<string | null> {
    return this.ensureClient().get(key);
  }

  /** 写入一个带 TTL 的普通键。 */
  async setValue(key: string, value: string, ttlMs: number): Promise<void> {
    await this.ensureClient().set(key, value, "PX", Math.max(1, ttlMs));
  }

  /** 删除键（幂等键在触发失败时释放，允许客户端重试）。 */
  async deleteKey(key: string): Promise<void> {
    await this.ensureClient().del(key);
  }

  async onModuleInit() {
    // Establish the connection eagerly in the normal lifecycle; acquireLock
    // would otherwise create it lazily on first use (N3 ordering fix).
    this.ensureClient();
  }

  async onModuleDestroy() {
    // ① 先停全部 watchdog，杜绝「先释放、又被旧续期定时器再续一次」的竞态。
    for (const entry of this.activeLocks.values()) {
      entry.watchdog?.stop();
    }
    // ② 再有界等待释放所有持锁；失败/超时仅 warn，不抛、不拖停机。
    const releases = [...this.activeLocks.entries()].map(
      async ([key, entry]) => {
        try {
          await this.boundedRelease(key, entry.lockId);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `Shutdown: release lock ${key} did not finish within ` +
              `${LOCK_SHUTDOWN_RELEASE_TIMEOUT_MS}ms: ${msg}`,
          );
        }
      },
    );
    await Promise.allSettled(releases);
    this.activeLocks.clear();

    // ③ 关闭连接：quit 竞态（已在重连/已 end）时 disconnect 兜底，绝不抛。
    if (this.client) {
      try {
        await this.client.quit();
      } catch {
        this.client.disconnect();
      }
    }
  }

  /**
   * 单把锁的有界释放：`race(release, 超时)`。超时不取消底层命令（ioredis 命令
   * 不可中途取消），但本调用方不再等待；超时定时器 unref，不阻止进程退出。
   */
  private async boundedRelease(key: string, lockId: string): Promise<void> {
    let timer: NodeJS.Timeout | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`release timeout`)),
        LOCK_SHUTDOWN_RELEASE_TIMEOUT_MS,
      );
      timer.unref();
    });
    try {
      await Promise.race([this.releaseLock(key, lockId), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * N3: wait (bounded) until the client reports ready before issuing any
   * command. ioredis would otherwise buffer commands in its offline queue and
   * resolve them long after the caller has given up — for the scheduler's
   * never-released dedup locks, a late SET NX would silently suppress the
   * NEXT trigger. If Redis is truly unavailable the wait times out and
   * throws, preserving the callers' fail-open / DB-claim fallback semantics.
   */
  private async readyClient(
    timeoutMs: number = REDIS_READY_WAIT_MS,
  ): Promise<Redis> {
    const client = this.ensureClient();
    if (client.status === "ready") return client;
    if (client.status === "end") {
      // Client was quit (shutdown) — it will never become ready.
      throw new Error("Redis 客户端已关闭（status=end）");
    }
    await new Promise<void>((resolve, reject) => {
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        reject(
          new Error(
            `Redis connection failed while waiting for ready: ${err.message}`,
          ),
        );
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `Redis client not ready after ${timeoutMs}ms (status=${client.status})`,
          ),
        );
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        client.off("ready", onReady);
        client.off("error", onError);
      };
      client.once("ready", onReady);
      client.once("error", onError);
    });
    return client;
  }

  async acquireLock(
    key: string,
    ttlMs: number,
    opts: AcquireLockOptions = {},
  ): Promise<Lock | null> {
    // R4-P0: the High-5.1 watchdog is correct for lease-style locks (leader
    // election, dispatch windows) but fatal for "TTL IS the dedup window"
    // locks such as task:trigger:* — those are deliberately never released,
    // so an auto-renewing watchdog would keep them alive forever and mute
    // every subsequent scheduled trigger. Default stays true so existing
    // lease callers keep their behaviour.
    const client = await this.readyClient();
    const renew = opts.renew !== false;
    const lockId = randomBytes(16).toString("hex");
    const result = await (client as any).set(
      `lock:${key}`,
      lockId,
      "NX",
      "PX",
      ttlMs,
    );

    if (result === "OK") {
      // High-5.1: spin up a watchdog that renews the lock at ttlMs/3 so long
      // business work (dispatch, callback ingest) does not lose the lock when
      // its TTL elapses. The watchdog is the only path that knows the lockId,
      // so a foreign release race is impossible.
      const watchdog = renew ? this.startWatchdog(key, lockId, ttlMs) : null;
      this.activeLocks.set(key, { lockId, watchdog });

      const lock: Lock = {
        key,
        lockId,
        ttlMs,
        released: false,
        release: async () => {
          if (lock.released) return false;
          watchdog?.stop();
          const ok = await this.releaseLock(key, lockId);
          if (ok) {
            lock.released = true;
            this.activeLocks.delete(key);
          }
          return ok;
        },
      };
      return lock;
    }

    return null;
  }

  /**
   * High-5.1 watchdog: renew the lock every ttlMs/3 (min 1s) until stopped
   * or renewal fails. Returns a handle so non-renewing locks (or release())
   * can stop it.
   *
   * 第四轮审计（A9）: 抖动容忍——旧实现单次续期失败（一次 Redis 命令超时/
   * 瞬断）就永久停表，长业务工作（dispatch、callback ingest）随之裸奔到
   * TTL 到期。现连续 WATCHDOG_MAX_RENEW_FAILURES 次失败才停止：单次失败仅
   * warn 并在下个周期重试（commandTimeout=3s < renewMs 下限 1s 未必成立，
   * 但 ttl/3 的余量 + 指数退避的 ioredis 重连足以覆盖毫秒级抖动）；连续
   * 多次失败说明 Redis 真不可用或锁已被他人接管，停止续期并保留 error 级
   * 日志（租约自然到期，持有方按锁丢失语义处理）。
   */
  private startWatchdog(
    key: string,
    lockId: string,
    ttlMs: number,
  ): { stop: () => void } {
    let stopped = false;
    let consecutiveFailures = 0;
    const renewMs = Math.max(1000, Math.floor(ttlMs / 3));
    const watchdog = setInterval(() => {
      if (stopped) return;
      this.extendLock(key, lockId, ttlMs)
        .then((renewed: boolean) => {
          if (renewed) {
            // 单次成功即复位计数——偶发失败后的正常续期不应累积成停止理由。
            consecutiveFailures = 0;
            return;
          }
          // false = 锁已不属于本持有方（过期被抢/已被释放）：续期再多次
          // 也无意义，视为终态失败计数（与异常同池，连续达阈值即停表）。
          consecutiveFailures += 1;
          this.logger.warn(
            `Lock watchdog for ${key} lost ownership during renewal (${consecutiveFailures}/${REDIS_LOCK_WATCHDOG_MAX_CONSECUTIVE_FAILURES})`,
          );
          if (
            consecutiveFailures >= REDIS_LOCK_WATCHDOG_MAX_CONSECUTIVE_FAILURES
          ) {
            stopped = true;
            clearInterval(watchdog);
          }
        })
        .catch((err: unknown) => {
          consecutiveFailures += 1;
          this.logger.warn(
            `Lock watchdog for ${key} failed to renew (${consecutiveFailures}/${REDIS_LOCK_WATCHDOG_MAX_CONSECUTIVE_FAILURES}): ${err instanceof Error ? err.message : String(err)}`,
          );
          if (
            consecutiveFailures >= REDIS_LOCK_WATCHDOG_MAX_CONSECUTIVE_FAILURES
          ) {
            stopped = true;
            clearInterval(watchdog);
            this.logger.error(
              `Lock watchdog for ${key} stopped after ${REDIS_LOCK_WATCHDOG_MAX_CONSECUTIVE_FAILURES} consecutive renewal failures — lease will expire naturally`,
            );
          }
        });
    }, renewMs);
    // Unref so a stuck watchdog does not block process exit.
    watchdog.unref();
    return {
      stop: () => {
        stopped = true;
        clearInterval(watchdog);
      },
    };
  }

  async extendLock(
    key: string,
    lockId: string,
    ttlMs: number,
  ): Promise<boolean> {
    // Only renew if the lock still belongs to us — protects against a slow
    // watchdog that fires after the lock already expired and was re-acquired
    // by another instance.
    const client = await this.readyClient();
    const script = `
      if redis.call("GET", KEYS[1]) == ARGV[1] then
        return redis.call("PEXPIRE", KEYS[1], ARGV[2])
      else
        return 0
      end
    `;
    const result = await client.eval(script, 1, `lock:${key}`, lockId, ttlMs);
    return result === 1;
  }

  async releaseLock(key: string, lockId: string): Promise<boolean> {
    const client = await this.readyClient();
    const script = `
      if redis.call("GET", KEYS[1]) == ARGV[1] then
        return redis.call("DEL", KEYS[1])
      else
        return 0
      end
    `;

    const result = await client.eval(script, 1, `lock:${key}`, lockId);
    return result === 1;
  }

  async tryLock(
    key: string,
    ttlMs: number,
    maxRetries: number = 3,
    retryDelayMs: number = 100,
  ): Promise<Lock | null> {
    for (let i = 0; i < maxRetries; i++) {
      const lock = await this.acquireLock(key, ttlMs);
      if (lock) {
        return lock;
      }
      if (i < maxRetries - 1) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
    return null;
  }
}

export interface AcquireLockOptions {
  /**
   * High-5.1 watchdog renewal (default true): renews the lock every ttl/3
   * until release(). Set to false for locks whose TTL itself is the semantic
   * window (e.g. the scheduler's task:trigger dedup lock, which is never
   * released) — renewing those would make them immortal and permanently
   * suppress every later trigger.
   */
  renew?: boolean;
}

export interface Lock {
  key: string;
  lockId: string;
  ttlMs: number;
  released: boolean;
  release: () => Promise<boolean>;
}
