/**
 * r272 切片 A：把「settle 已发出但终局写失败」这一事实落到**独立故障域**（Redis）。
 *
 * 为什么不写 PG：失败对象正是 PG 本身，长 outage 时同库 outbox / 增列 / 审计事件
 * 都会跟着写不进去，恰好漏掉目标场景（见 r271 设计 §3.7）。
 *
 * 契约（切片 B 的 sweep 逐字依赖）：
 *   · `DeferredSettleEntry { sessionId, toolCallId, signal, enqueuedAt }`；
 *   · `enqueue(sessionId, toolCallId, signal, now = Date.now())`；
 *   · `drain(now, settle) → {scanned, settled, acked, failed}`。
 *
 * 语义：key 固定 ZSET；member = 固定字段顺序 JSON（`enqueuedAt` 在 member 内，
 * drain 因此不必 WITHSCORES）；`ZADD NX score=now` + `PEXPIRE 7 天`；
 * drain 读 `ZRANGEBYSCORE key -inf now-1000 LIMIT 0 200`，回调 resolve（true/false）
 * 都 ZREM ack，抛错保留供下轮，畸形条目 warn 后直接 ack。服务自身 try/catch，
 * Redis 不可用只 warn 不抛（fail-open：退化为 r270 行为，不叠加异常）。
 */
import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import type { ToolCallSettleSignal } from "./agent-runtime.service";
import { sanitizeArgs } from "../tools/agent-sanitize.util";

/** 固定 key（与 r271 设计稿的 `agent:settle-deferred` 不同：以本契约为准）。 */
export const DEFERRED_SETTLE_KEY = "acf:agent:deferred-settle:v1";
/** 7 天，与 `AGENT_APPROVAL_TTL_MS` 对齐；超过 7 天的 outage 不在清扫范围。 */
export const DEFERRED_SETTLE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 宽限期：让 r269 的 [0,100,300]ms 快速路径先跑完，避免同刻竞速。 */
const DEFERRED_SETTLE_GRACE_MS = 1_000;
/** 有界批量：避免 10 分钟周期内扫不完。 */
const DEFERRED_SETTLE_BATCH = 200;

export interface DeferredSettleEntry {
  sessionId: string;
  toolCallId: string;
  signal: ToolCallSettleSignal;
  enqueuedAt: number;
}

export interface DeferredSettleDrainResult {
  scanned: number;
  /** 回调返回 true（命中并实质收敛）的条数；false 只 ack 不计 settled。 */
  settled: number;
  acked: number;
  failed: number;
}

/** 只取用得到的命令面，测试注入最小替身（仿 RedisLockService 的懒建 + 关闭）。 */
type DeferredSettleRedis = Pick<
  Redis,
  "zadd" | "pexpire" | "zrangebyscore" | "zrem" | "quit"
>;

function isEntry(value: unknown): value is DeferredSettleEntry {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.sessionId !== "string" || typeof v.toolCallId !== "string") {
    return false;
  }
  if (typeof v.enqueuedAt !== "number" || !Number.isFinite(v.enqueuedAt)) {
    return false;
  }
  const s = v.signal;
  if (!s || typeof s !== "object") return false;
  const sig = s as Record<string, unknown>;
  return (
    typeof sig.approvalKey === "string" &&
    typeof sig.toolName === "string" &&
    typeof sig.tier === "string" &&
    typeof sig.errorMessage === "string" &&
    typeof sig.durationMs === "number"
  );
}

@Injectable()
export class DeferredSettleOutbox implements OnModuleDestroy {
  private readonly logger = new Logger(DeferredSettleOutbox.name);
  private client: DeferredSettleRedis | null = null;

  constructor(private readonly configService: ConfigService) {}

  /**
   * test-only：注入最小 Redis 面。生产恒为 null ⇒ 首次使用时按 ConfigService
   * 懒建（与 RedisLockService.ensureClient 同款，避免生命周期顺序依赖）。
   */
  setClient(client: DeferredSettleRedis): void {
    this.client = client;
  }

  private ensureClient(): DeferredSettleRedis {
    if (!this.client) {
      const redis = new Redis({
        host: this.configService.get("redis.host"),
        port: this.configService.get<number>("redis.port"),
        password: this.configService.get("redis.password"),
        db: this.configService.get<number>("redis.db", 0),
        // 与 RedisLockService 同款：分区网络下 fail fast，不让命令挂死。
        commandTimeout: 3000,
        retryStrategy: (times) => Math.min(times * 100, 3000),
      });
      redis.on("error", (err: Error) => {
        // 防止 ioredis 自动重连期间的 error 事件变成 unhandled rejection。
        this.logger.error(
          `Deferred settle outbox Redis connection error: ${err.message}`,
        );
      });
      this.client = redis;
    }
    return this.client;
  }

  async enqueue(
    sessionId: string,
    toolCallId: string,
    signal: ToolCallSettleSignal,
    now: number = Date.now(),
  ): Promise<boolean> {
    try {
      // r274：上游 ToolExecutorService 已 sanitizeArgs，但 enqueue 是 Redis 落盘的
      // 最后一道契约边界——调用方多塞的凭据字段不能明文进 member。这里对
      // signal.args 做二次脱敏；其余五字段保持原文，字段顺序不变 ⇒ member 仍确定性。
      // sanitizeArgs 返回新对象，不改写调用方传入的 signal.args。
      const safeSignal: ToolCallSettleSignal = {
        ...signal,
        args: sanitizeArgs(signal.args),
      };
      // 固定字段顺序：同一 (sessionId, toolCallId, signal, now) 逐字同 member。
      const entry: DeferredSettleEntry = {
        sessionId,
        toolCallId,
        signal: safeSignal,
        enqueuedAt: now,
      };
      const member = JSON.stringify(entry);
      const client = this.ensureClient();
      await client.zadd(DEFERRED_SETTLE_KEY, "NX", now, member);
      await client.pexpire(DEFERRED_SETTLE_KEY, DEFERRED_SETTLE_TTL_MS);
      return true;
    } catch (err: unknown) {
      this.logger.warn(
        `Deferred settle outbox enqueue failed (session=${sessionId} ` +
          `tool=${toolCallId}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  async drain(
    now: number,
    settle: (entry: DeferredSettleEntry) => Promise<boolean | void>,
  ): Promise<DeferredSettleDrainResult> {
    const result: DeferredSettleDrainResult = {
      scanned: 0,
      settled: 0,
      acked: 0,
      failed: 0,
    };
    try {
      const client = this.ensureClient();
      const members = await client.zrangebyscore(
        DEFERRED_SETTLE_KEY,
        "-inf",
        now - DEFERRED_SETTLE_GRACE_MS,
        "LIMIT",
        0,
        DEFERRED_SETTLE_BATCH,
      );
      result.scanned = members.length;
      for (const member of members) {
        let entry: DeferredSettleEntry;
        try {
          const parsed: unknown = JSON.parse(member);
          if (!isEntry(parsed)) throw new Error("malformed entry");
          entry = parsed;
        } catch {
          // 畸形条目不阻塞同批其它记录：warn + 直接 ack。
          this.logger.warn(
            `Deferred settle outbox dropping malformed member: ${member.slice(0, 200)}`,
          );
          try {
            await client.zrem(DEFERRED_SETTLE_KEY, member);
            result.acked += 1;
          } catch (err: unknown) {
            this.logger.warn(
              `Deferred settle outbox malformed member ack failed: ` +
                `${err instanceof Error ? err.message : String(err)}`,
            );
          }
          continue;
        }
        try {
          const ok = await settle(entry);
          if (ok === true) result.settled += 1;
          // 回调 resolve（true/false）都是终局：先收敛后 ack，幂等复调得 0 行也 ack。
          await client.zrem(DEFERRED_SETTLE_KEY, member);
          result.acked += 1;
        } catch (err: unknown) {
          // 抛错保留成员供下一轮；单条失败不影响同批其它记录。
          result.failed += 1;
          this.logger.warn(
            `Deferred settle outbox item failed (kept for next round): ` +
              `session=${entry.sessionId} tool=${entry.toolCallId} ` +
              `approval=${entry.signal.approvalKey} — ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } catch (err: unknown) {
      // Redis 整体不可用：只 warn，返回全 0，绝不把异常抛给 cron 体。
      this.logger.warn(
        `Deferred settle outbox drain failed: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return result;
  }

  async onModuleDestroy(): Promise<void> {
    try {
      if (this.client) await this.client.quit();
    } catch (err: unknown) {
      this.logger.warn(
        `Deferred settle outbox quit failed: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
