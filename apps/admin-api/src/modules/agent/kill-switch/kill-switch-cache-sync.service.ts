import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";

/**
 * Agent 紧急停机闸本地 TTL 缓存的跨实例失效广播通道（Redis Pub/Sub）。
 *
 * 设计对齐 ConfigCacheSyncService / ExecutorTokenCacheSyncService：
 * - 热路径只读本地 2s TTL 内存缓存（零 DB、零 Redis 网络往返）；
 * - 写路径（pause / resume / setSwitch）落库后立即清本地缓存并 PUBLISH 一条驱逐消息；
 * - 订阅端收到消息后毫秒级逐出对应键（`global` 或 `project:<id>`）；
 * - 订阅连接首连/重连（`ready`）或载荷异常时全量清空本地缓存自愈；
 * - Redis 未配置或不可用时彻底 fail-open，退化为 2s TTL 兜底，绝不影响停机闸写入。
 */
export const KILL_SWITCH_EVICT_CHANNEL = "acf:agent:kill-switch:evict";

export interface KillSwitchCacheSyncHandlers {
  /** 远端广播带有效 key 时：逐出本实例对应缓存键（`global` 或 `project:<id>`）。 */
  onEvict: (key: string) => void;
  /** 远端广播缺 key / 载荷异常 / 订阅连接（重）连就绪时：全量清空本地缓存。 */
  onFlush: () => void;
}

@Injectable()
export class KillSwitchCacheSyncService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(KillSwitchCacheSyncService.name);
  private subscriber: Redis | null = null;
  private publisher: Redis | null = null;
  private handlers: KillSwitchCacheSyncHandlers | null = null;
  private destroyed = false;

  /** 发布连接就绪等待上限（ms）：超时放弃本次广播走 2s TTL 兜底，绝不悬挂写路径。 */
  protected readonly publisherReadyTimeoutMs: number = 1500;

  constructor(
    @Optional()
    private readonly config: ConfigService | null = null,
  ) {}

  /** 测试缝：注入替代发布客户端；未配置 Redis 时返回 null（静默退化）。 */
  protected createPublisherClient(): Redis | null {
    if (!this.config) return null;
    const host = this.config.get<string>("redis.host");
    const port = this.config.get<number>("redis.port");
    if (!host && !port) return null;
    return new Redis({
      host,
      port,
      password: this.config.get<string>("redis.password"),
      db: this.config.get<number>("redis.db", 0),
      commandTimeout: 3000,
      retryStrategy: (times) => Math.min(times * 100, 3000),
      enableOfflineQueue: false,
    });
  }

  /** 测试缝：注入替代订阅客户端（subscribe 模式下须独立连接）。 */
  protected createSubscriberClient(): Redis | null {
    if (!this.config) return null;
    const host = this.config.get<string>("redis.host");
    const port = this.config.get<number>("redis.port");
    if (!host && !port) return null;
    return new Redis({
      host,
      port,
      password: this.config.get<string>("redis.password"),
      db: this.config.get<number>("redis.db", 0),
      retryStrategy: (times) => Math.min(times * 100, 3000),
    });
  }

  /** 测试缝：对发布连接的 `ready` 事件与超时竞速，不悬挂写路径。 */
  protected waitPublisherReady(client: Redis): Promise<boolean> {
    return new Promise((resolve) => {
      const status = (client as unknown as { status?: string }).status;
      if (status === "ready") {
        resolve(true);
        return;
      }
      if (status === "end") {
        resolve(false);
        return;
      }
      let done = false;
      const onReady = () => {
        if (done) return;
        done = true;
        cleanup();
        resolve(true);
      };
      const onEnd = () => {
        if (done) return;
        done = true;
        cleanup();
        resolve(false);
      };
      const cleanup = () => {
        client.removeListener("ready", onReady);
        client.removeListener("end", onEnd);
        clearTimeout(timer);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        resolve(false);
      }, this.publisherReadyTimeoutMs);
      timer.unref?.();
      client.once("ready", onReady);
      client.once("end", onEnd);
    });
  }

  /** 由 AgentKillSwitchService.onModuleInit 绑定本地缓存清理回调。 */
  bindHandlers(handlers: KillSwitchCacheSyncHandlers): void {
    this.handlers = handlers;
  }

  onModuleInit(): void {
    try {
      this.subscriber = this.createSubscriberClient();
      if (this.subscriber) {
        this.subscriber.on("error", (err: Error) => {
          this.logger.warn(
            `kill-switch 缓存订阅连接错误（退化 TTL 兜底）: ${err.message}`,
          );
        });
        this.subscriber.on("ready", () => {
          this.safeFlush();
        });
        this.subscriber.on("message", (channel: string, payload: string) => {
          if (channel !== KILL_SWITCH_EVICT_CHANNEL) return;
          this.handleMessage(payload);
        });
        void this.subscriber
          .subscribe(KILL_SWITCH_EVICT_CHANNEL)
          .catch((err: Error) => {
            this.logger.warn(
              `kill-switch 缓存订阅失败（退化 TTL 兜底）: ${err.message}`,
            );
          });
      }
    } catch (err) {
      this.logger.warn(
        `kill-switch 缓存订阅端初始化失败（退化 TTL 兜底）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    try {
      this.publisher = this.createPublisherClient();
      if (this.publisher) {
        this.publisher.on("error", (err: Error) => {
          this.logger.warn(
            `kill-switch 缓存发布连接错误（退化 TTL 兜底）: ${err.message}`,
          );
        });
      }
    } catch (err) {
      this.logger.warn(
        `kill-switch 缓存发布端初始化失败（退化 TTL 兜底）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 广播缓存失效消息。`key` 省略时要求远端全量清空。
   * 任何 Redis 失败一律吞掉并记录 debug，退化为 2s TTL 兜底。
   */
  async publishInvalidate(key?: string): Promise<void> {
    if (this.destroyed) return;
    try {
      if (!this.publisher) {
        this.publisher = this.createPublisherClient();
      }
      const publisher = this.publisher;
      if (!publisher) return;

      const ready = await this.waitPublisherReady(publisher);
      if (this.destroyed || !ready) {
        if (!this.destroyed && !ready) {
          this.logger.debug(
            `kill-switch 缓存发布端未在 ${this.publisherReadyTimeoutMs}ms 内就绪（其他实例走 TTL 兜底）`,
          );
        }
        return;
      }

      const payload: { key?: string } =
        typeof key === "string" && key.trim().length > 0
          ? { key: key.trim() }
          : {};
      await publisher.publish(
        KILL_SWITCH_EVICT_CHANNEL,
        JSON.stringify(payload),
      );
    } catch (err) {
      this.logger.debug(
        `kill-switch 缓存失效广播失败（其他实例走 TTL 兜底）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    for (const client of [this.publisher, this.subscriber]) {
      if (client) {
        try {
          await client.quit();
        } catch {
          client.disconnect();
        }
      }
    }
    this.publisher = null;
    this.subscriber = null;
  }

  private handleMessage(payload: string): void {
    try {
      const parsed = JSON.parse(payload) as { key?: unknown };
      if (typeof parsed?.key === "string" && parsed.key.trim().length > 0) {
        this.handlers?.onEvict(parsed.key.trim());
        return;
      }
      this.safeFlush();
    } catch (err) {
      this.logger.warn(
        `kill-switch 驱逐消息解析失败（按全量清空处理）: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.safeFlush();
    }
  }

  private safeFlush(): void {
    try {
      this.handlers?.onFlush();
    } catch (err) {
      this.logger.warn(
        `kill-switch 缓存 flush 回调失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
