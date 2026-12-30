/**
 * Agent 会话实时事件流：Redis Pub/Sub 跨实例扇出 + agent_events 表 seq 重放 + SSE 推送。
 *
 * ## 为什么重放 + 订阅缺一不可
 * Redis Pub/Sub 是「此时此刻」的，断线/重连/跨副本建连时此前产生的帧不会重来；
 * `agent_events` 是持久事实。因此每个订阅者先按 `seq > fromSeq` 从表里补齐历史，
 * 再实时转发 Pub/Sub 帧，中间用一条 `synced` 事件标明「重放到哪、当前状态、是否
 * 有活跃 worker」——客户端据此去重（按 seq）与决定是否继续等待。
 *
 * ## 队列上限与 resync_required
 * 每个订阅者有界队列（默认 512 帧）。消费慢于生产时溢出不是「丢几帧了事」：
 * 客户端拿到 `resync_required` 并主动断开，重连时带上最后已见 seq 重新走重放，
 * 这样任何丢失都能被检出、补齐，而不是静默产生一个缺口。
 *
 * ## fail-open 纪律
 * Redis 不可用不影响主链：发布/订阅失败只 warn，SSE 侧仍有 DB 重放与 15s ping。
 * 事件写入失败也不影响推理——本服务只做转发，不决定会话状态。
 */
import { Inject, Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import type { DataSource } from "typeorm";
import type { Response } from "express";
import Redis from "ioredis";
import { EventEmitter } from "node:events";
import { CancelReason } from "../../../common/utils/cancel-attribution";
import { randomBytes } from "node:crypto";
import type {
  AgentSession,
  AgentSessionStatus,
} from "../entities/agent-session.entity";
import type { AgentStep } from "../entities/agent-step.entity";
import { normalizeClientMessageId } from "../client-message-id";
import {
  AGENT_UNIQUE_CONSTRAINTS,
  isOwnUniqueViolation,
} from "./agent-unique-violation.util";
import {
  AgentSessionService,
  redactForStorage,
  type AppendedStep,
} from "./agent-session.service";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { assertAgentSessionAccess } from "./agent-session-ownership";
import type {
  AgentStreamLostPayload,
  AgentStreamReplayMeta,
  AgentStreamReplayResult,
  StreamSnapshotPayload,
} from "./agent-event-stream.contract";
import {
  AGENT_STREAM_CAPABILITY,
  normalizeStreamLostPayload,
  streamCapabilityAllows,
  streamLostSyncedFields,
} from "./agent-stream-lost";
import {
  STREAM_TERMINAL_STATUSES,
  createStreamAuthRecheck,
} from "./agent-stream-authz-recheck";
import {
  AGENT_STREAM_SESSION_CACHE_LIMIT,
  ActiveStreamAccumulator,
  BoundedSessionMap,
} from "./agent-stream-state";
import { loadStreamCursor, prepareStreamCursor } from "./agent-stream-cursor";
import {
  ackSessionReadCursor,
  getSessionReadCursor,
  loadStreamReadCursorValue,
  type AgentReadCursorView,
  type ReadCursorSessionDeps,
} from "./agent-read-cursor";
import {
  MutationIdempotencyCache,
  mutationScope,
  runIdempotentMutation,
} from "./agent-mutation-idempotency";

/** 单次重放最多取多少条（多取 1 条用于判定 hasMore，发送仍只发 5000 条）。 */
const REPLAY_BATCH_LIMIT = 5000;

/** 跨实例事件中转频道（全局唯一；载荷自带 sessionId，订阅端按会话过滤）。 */
export const AGENT_EVENT_RELAY_CHANNEL = "acf:agent-events:relay";
/** 中断信号 key（DB CAS 之外的高频通知通道）。 */
export const agentAbortKey = (sessionId: string): string =>
  `acf:agent-abort:${sessionId}`;
/** 运行中 steer 意图列表（跨副本，runtime 在步边界 drain）。 */
export const agentSteerKey = (sessionId: string): string =>
  `acf:agent-steer:${sessionId}`;
/** 本地中断频道前缀（EventEmitter 事件名）。 */
const abortChannel = (sessionId: string): string => `abort:${sessionId}`;

export interface DurableAgentEvent {
  seq: number;
  kind: string;
  payload: Record<string, unknown>;
  createdAt?: string | Date;
}

export type AgentDeltaFrame =
  | { type: "token_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_call_delta"; name: string; args?: unknown }
  | { type: "phase_changed"; phase: string }
  | { type: "status_changed"; status: AgentSessionStatus };

export interface StreamSessionOptions {
  fromSeq?: number;
  res: Response;
  signal?: AbortSignal;
  /** 切片 C：HTTP 面传入的登录用户；非 ADMIN 仅可订阅本人会话。缺席=内部可信调用。 */
  viewer?: AuthUser | null;
  /** R16：客户端上次见到的流世代（`synced` 下发）；缺省=老客户端，不校验。 */
  generation?: string;
  /** R16：客户端上次见到的可回放窗口起点（`synced` 下发）；缺省=不校验。 */
  baseSequence?: number;
  /**
   * R16：客户端声明的流能力（read_cursor / dual_cursor）。显式声明时只下发
   * 声明过的增强字段；缺省=旧客户端兼容口径（可选字段照常下发，忽略即可）。
   */
  capabilities?: string[];
}

export interface AgentAbortResult {
  sessionId: string;
  status: AgentSessionStatus;
  aborted: boolean;
  cancelledBy?: string | null; cancelReason?: CancelReason | null; // Wave 100 结构化取消归因
}

export interface SendMessageOptions {
  content: string;
  mode?: "followup" | "steer";
  actor: string;
  /** 切片 C：HTTP 面传入的登录用户；非 ADMIN 仅可向本人会话追加。缺席=内部可信调用。 */
  viewer?: AuthUser | null;
  /**
   * C6：客户端幂等键（缺省 = 不做幂等，行为逐字不变）。
   *
   * 同 `(sessionId, clientMessageId)` 的第二次请求**不写第二条 user 步、不重复
   * steer/入队**，而是返回首次落库那条（`deduplicated: true`）。
   */
  clientMessageId?: string;
  /**
   * R16：写操作幂等键（缺省 = 不做 mutation 级缓存，行为逐字不变）。
   * 同 (operation, subject, sessionId, mutationId) 并发/重试只执行一次写逻辑，
   * 返回同一结果（进程内 TTL/LRU 缓存，不持久化、不替代数据库 CAS）。
   */
  mutationId?: string;
}

export interface SendMessageResult {
  sessionId: string;
  status: AgentSessionStatus;
  stepSeq: number;
  /** 终态会话返回 rejected_terminal；旧调用方仍只消费 steered/enqueued 两值。 */
  action: "steered" | "enqueued" | "rejected_terminal";
  /** 仅 rejected_terminal 携带：拒绝原因（简短、可直接展示）。 */
  reason?: string;
  /**
   * C6：本次是否被幂等去重（**可选**，缺省 undefined = 本次确实新写入）。
   *
   * `true` 时 `stepSeq` 是首次落库那条的序号，`action` 是依据**当前**会话状态
   * 重算的旁路判定（首次动作未持久化）——调用方应只按「已送达」处理，绝不能再
   * 触发一次续跑。
   */
  deduplicated?: boolean;
}

type RelayEnvelope =
  | {
      instanceId: string;
      sessionId: string;
      event: DurableAgentEvent;
      delta?: undefined;
      abort?: undefined;
      lost?: undefined;
    }
  | {
      instanceId: string;
      sessionId: string;
      delta: AgentDeltaFrame;
      event?: undefined;
      abort?: undefined;
      lost?: undefined;
    }
  | {
      instanceId: string;
      sessionId: string;
      abort: true;
      event?: undefined;
      delta?: undefined;
      lost?: undefined;
    }
  | {
      instanceId: string;
      sessionId: string;
      lost: AgentStreamLostPayload;
      event?: undefined;
      delta?: undefined;
      abort?: undefined;
    };

/** relay 载荷（去掉 instanceId；显式保留判别字段，避免联合被 Omit 折叠）。 */
type RelayPayload =
  | { sessionId: string; event: DurableAgentEvent }
  | { sessionId: string; delta: AgentDeltaFrame }
  | { sessionId: string; abort: true }
  | { sessionId: string; lost: AgentStreamLostPayload };

interface Subscriber {
  sessionId: string;
  queue: Array<{ event: string; payload: unknown }>;
  overflowed: boolean;
  wake: () => void;
}

const DEFAULT_QUEUE_LIMIT = 512;
const PING_INTERVAL_MS = 15_000;
const PUBLISH_TIMEOUT_MS = 3_000;
const STEER_TTL_SECONDS = 60 * 60 * 24;
// 终态集与流内鉴权复核共用同一份定义（agent-stream-authz-recheck.ts），避免两处漂移。
const TERMINAL_STATUSES: readonly string[] = STREAM_TERMINAL_STATUSES;

export {
  AGENT_STREAM_SESSION_CACHE_LIMIT,
  ActiveStreamAccumulator,
  BoundedSessionMap,
} from "./agent-stream-state";

@Injectable()
export class AgentEventStreamService implements OnModuleDestroy {
  private readonly logger = new Logger(AgentEventStreamService.name);
  private readonly instanceId = randomBytes(12).toString("hex");
  private readonly emitter = new EventEmitter();
  private readonly subscribers = new Set<Subscriber>();
  private readonly steers: BoundedSessionMap<string[]>;
  /**
   * 本进程已见到的终态事件 seq（sessionId → terminal seq）。
   *
   * 用 seq 而非单纯 Set 是为了支持新世代：failed → reopenForResume → running
   * 后，运行帧的 seq 必然大于终态 seq，应当放行；单纯 Set 只增不减会永久吞帧。
   * DB 重放只发历史帧，**不写这里**，避免历史终态污染当前世代。
   *
   * 有界（C8）：一个进程见过的历史会话数随运行时长增长，裸 Map 会永久滞留；
   * 这里按最近写入序淘汰，淘汰只可能让「已收尾会话的迟到 running 帧」少挡一次，
   * 不会吞掉合法帧（恢复路径另有显式 clearTerminalForResume）。
   */
  private readonly terminalKinds: BoundedSessionMap<number>;
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;
  private destroyed = false;
  /** 活跃流快照（供 mid-stream 刷新；与 Pub/Sub 是两个正交的通道）。 */
  readonly accumulator: ActiveStreamAccumulator;
  /** R16：写操作 mutationId 幂等缓存（send/abort 写面共用；进程内、有界）。 */
  private readonly mutations = new MutationIdempotencyCache();
  /** R16：lost 中间态（非终态）：会话 → 最近一次 lost 载荷；有界，终态落库后清空。 */
  private readonly lostStreams =
    new BoundedSessionMap<AgentStreamLostPayload>();

  /**
   * 同步终态询问：本进程是否已从本地发布或跨副本 relay 中见过终态。
   * 不读库、不 await；供 runtime 在写 running/started 前做同段守卫。
   * DB 重放的历史终态不写此标记，避免旧世代污染当前世代。
   */
  hasTerminalEvent(sessionId: string): boolean {
    return this.terminalKinds.has(sessionId);
  }

  /**
   * 恢复成功后清理终态屏障：显式调用本方法即代表调用方已确认 reopen/markRunning
   * 成功，无条件放行，不再比较 atSeq 与终态 event.seq。
   *
   * 原因：stepSeq（totalSteps+1）与 event.seq 是两个独立计数器，跨命名空间比较
   * 会误拒合法恢复；宁可少挡一个过期 running 帧，也不能让合法恢复永久吞帧。
   * atSeq 仅作可选诊断提示保留，不参与判定。
   */
  clearTerminalForResume(sessionId: string, _atSeq?: number): void {
    this.terminalKinds.delete(sessionId);
    this.lostStreams.delete(sessionId);
  }

  /**
   * 装配点（AgentModule.onModuleInit）：把消息续跑接到 agent-jobs。
   * 不直接 @InjectQueue，避免把 BullMQ 拖进纯逻辑单测与 workbench 的惰性解析。
   */
  enqueueResume:
    | ((
        sessionId: string,
        expectedStep: number,
        mode: "followup" | "steer",
      ) => Promise<void>)
    | null = null;

  /** 有未处置审批单时不自动恢复（由 AgentModule 注入 approvals.hasPendingForSession）。 */
  hasPendingApprovals: ((sessionId: string) => Promise<boolean>) | null = null;

  constructor(
    private readonly config: ConfigService,
    @Inject(AgentSessionService)
    private readonly sessions: AgentSessionService,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {
    // 本进程内事件不经过 Redis（避免回声环）；远端帧由订阅端走同一条派发链。
    this.emitter.setMaxListeners(0);
    // 两张会话级进程内表都必须有界（审计 C8）。上限读法与同文件的 queueLimit()
    // 一致：`agent.streamSessionCacheLimit` 登记进 configuration.ts 后才生效，
    // 未登记/非法值一律回落到导出常量 512（接入配置是独立改动，不在本次写域内）。
    const limit = this.sessionCacheLimit();
    this.accumulator = new ActiveStreamAccumulator(limit, (sessionId) =>
      this.hasLocalSubscriber(sessionId),
    );
    this.terminalKinds = new BoundedSessionMap<number>(limit);
    this.steers = new BoundedSessionMap<string[]>(limit);
  }

  /** 会话级进程内缓存上限（正整数，非法/缺省回落到默认常量）。 */
  private sessionCacheLimit(): number {
    const configured = this.config.get<number>("agent.streamSessionCacheLimit");
    return Number.isFinite(configured) && Number(configured) > 0
      ? Math.trunc(Number(configured))
      : AGENT_STREAM_SESSION_CACHE_LIMIT;
  }

  /** 本实例上是否有该会话的在线 SSE 订阅者（用于否决淘汰，保护 mid-stream 续传）。 */
  private hasLocalSubscriber(sessionId: string): boolean {
    for (const sub of this.subscribers) {
      if (sub.sessionId === sessionId) return true;
    }
    return false;
  }

  // ── 生命周期 ────────────────────────────────────────────────────────────

  private redisOptions(): Record<string, unknown> {
    return {
      host: this.config.get("redis.host"),
      port: this.config.get<number>("redis.port"),
      password: this.config.get("redis.password"),
      db: this.config.get<number>("redis.db", 0),
      retryStrategy: (times: number) => Math.min(times * 100, 3_000),
      ...(this.config.get("redis.tls") === true
        ? {
            tls: {
              rejectUnauthorized:
                this.config.get("redis.tlsRejectUnauthorized") !== false,
            },
          }
        : {}),
    };
  }

  private getPublisher(): Redis {
    if (!this.publisher || this.publisher.status === "end") {
      this.publisher = new Redis({
        ...this.redisOptions(),
        commandTimeout: PUBLISH_TIMEOUT_MS,
        enableOfflineQueue: false,
      });
      this.publisher.on("error", (err: Error) => {
        this.logger.warn(
          `agent 事件流发布连接错误（fail-open）: ${err.message}`,
        );
      });
    }
    return this.publisher;
  }

  private ensureSubscriber(): void {
    if (this.subscriber || this.destroyed) return;
    this.subscriber = new Redis(this.redisOptions());
    this.subscriber.on("error", (err: Error) => {
      this.logger.warn(
        `agent 事件流订阅连接错误（fail-open，退化为单实例）: ${err.message}`,
      );
    });
    this.subscriber.on("message", (channel: string, raw: string) => {
      if (channel !== AGENT_EVENT_RELAY_CHANNEL) return;
      this.handleRemote(raw);
    });
    void this.subscriber
      .subscribe(AGENT_EVENT_RELAY_CHANNEL)
      .catch((err: Error) => {
        this.logger.warn(`agent 事件流订阅失败（fail-open）: ${err.message}`);
      });
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    for (const sub of this.subscribers) sub.wake();
    this.subscribers.clear();
    // 进程内会话级状态显式清空：模块销毁后不再持有任何会话内容（审计 C8）。
    this.accumulator.clearAll();
    this.terminalKinds.clear();
    this.steers.clear();
    this.lostStreams.clear();
    for (const client of [this.publisher, this.subscriber]) {
      if (!client) continue;
      try {
        void client.quit().catch(() => client.disconnect());
      } catch {
        client.disconnect();
      }
    }
    this.publisher = null;
    this.subscriber = null;
  }

  // ── 发布 ────────────────────────────────────────────────────────────────

  /** 持久化事件落库后调用：本进程直接派发 + 远端通过 Redis 扇出。 */
  publishDurableEvent(sessionId: string, event: DurableAgentEvent): void {
    // 终态竞态防护：如果终态 durable 事件已经先到达（快速完成会话常见），
    // 后到的 running/started 事件不得再投影成「正在运行」；否则前端会永久卡在
    // 运行中。读终态与 running 判定放在同一同步段，中间不 await。
    const kind = String(event.kind ?? "");
    const payload = event.payload as Record<string, unknown> | undefined;
    const isRunningStart =
      kind === "session_started" ||
      kind === "session_running" ||
      ((kind === "status_changed" || kind === "session_status_changed") &&
        ["running", "started"].includes(String(payload?.status ?? "")));
    if (isRunningStart && this.terminalKinds.has(sessionId)) return;

    this.dispatch(sessionId, "event", event);
    if (
      TERMINAL_STATUSES.includes(kind) ||
      TERMINAL_STATUSES.includes(String(payload?.status ?? ""))
    ) {
      // 记录终态 seq，作为后续恢复清理的 epoch 基准。
      this.terminalKinds.set(sessionId, Number(event.seq ?? 0));
      this.lostStreams.delete(sessionId);
    }
    const phase = payload?.phase;
    if (typeof phase === "string") {
      this.accumulator.append(
        sessionId,
        { type: "phase_changed", phase },
        event.seq,
      );
    }
    this.relay({ sessionId, event });
  }

  /** LLM 增量帧：只有实时通道，不写库（正文由 step 事件承载）。 */
  publishDelta(sessionId: string, frame: AgentDeltaFrame): void {
    this.accumulator.append(sessionId, frame);
    this.dispatch(sessionId, "delta", frame);
    this.relay({ sessionId, delta: frame });
  }

  /**
   * R16：标记某会话的流丢失（非终态）并向订阅者发 lost 帧。
   * 不写 DB 终态；重连时 synced 会带回 lostReason/exitCode/signal。
   */
  markStreamLost(
    sessionId: string,
    info: Partial<AgentStreamLostPayload> & { reason?: string },
  ): AgentStreamLostPayload {
    const payload = normalizeStreamLostPayload(sessionId, info);
    this.lostStreams.set(sessionId, payload);
    this.dispatch(sessionId, "lost", payload);
    this.relay({ sessionId, lost: payload });
    return payload;
  }

  private relay(payload: RelayPayload): void {
    if (this.destroyed) return;
    try {
      const envelope: RelayEnvelope = {
        instanceId: this.instanceId,
        ...payload,
      };
      const raw = JSON.stringify(envelope);
      void this.getPublisher()
        .publish(AGENT_EVENT_RELAY_CHANNEL, raw)
        .catch((err: Error) => {
          this.logger.warn(
            `agent 事件流广播失败（本实例仍可见）: ${err.message}`,
          );
        });
    } catch (err: unknown) {
      this.logger.warn(
        `agent 事件流广播序列化失败（本实例仍可见）: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private handleRemote(raw: string): void {
    try {
      const envelope = JSON.parse(raw) as RelayEnvelope;
      if (envelope.instanceId === this.instanceId) return;
      if (envelope.abort) {
        this.emitter.emit(abortChannel(envelope.sessionId));
        return;
      }
      if ("event" in envelope) {
        const kind = String(envelope.event.kind ?? "");
        const payload = envelope.event.payload as
          Record<string, unknown> | undefined;
        const status = String(payload?.status ?? "");
        const isRunningStart =
          kind === "session_started" ||
          kind === "session_running" ||
          ((kind === "status_changed" || kind === "session_status_changed") &&
            ["running", "started"].includes(status));
        if (isRunningStart && this.terminalKinds.has(envelope.sessionId))
          return;
        if (
          TERMINAL_STATUSES.includes(kind) ||
          TERMINAL_STATUSES.includes(status)
        ) {
          this.terminalKinds.set(
            envelope.sessionId,
            Number(envelope.event.seq ?? 0),
          );
          this.lostStreams.delete(envelope.sessionId);
        }
        this.dispatch(envelope.sessionId, "event", envelope.event);
      } else if ("delta" in envelope) {
        // 跨副本 delta 也要进本实例快照，否则远端产生的内容在本地 mid-stream
        // 刷新时补不回来；本地 publishDelta 已 append，这里不会重复计数（实例自身帧被过滤）。
        this.accumulator.append(envelope.sessionId, envelope.delta);
        this.dispatch(envelope.sessionId, "delta", envelope.delta);
      } else if ("lost" in envelope && envelope.lost) {
        this.lostStreams.set(envelope.sessionId, envelope.lost);
        this.dispatch(envelope.sessionId, "lost", envelope.lost);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `agent 事件流消息解析失败（忽略）: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private dispatch(sessionId: string, event: string, payload: unknown): void {
    for (const sub of this.subscribers) {
      if (sub.sessionId !== sessionId) continue;
      if (sub.queue.length >= this.queueLimit()) {
        if (!sub.overflowed) {
          sub.overflowed = true;
          sub.queue.push({
            event: "resync_required",
            payload: { sessionId, reason: "subscriber_queue_overflow" },
          });
        }
        sub.wake();
        continue;
      }
      sub.queue.push({ event, payload });
      sub.wake();
    }
  }

  private queueLimit(): number {
    const configured = this.config.get<number>("agent.streamQueueLimit");
    return Number.isFinite(configured) && configured > 0
      ? Math.min(configured, 4096)
      : DEFAULT_QUEUE_LIMIT;
  }

  subscribeAbort(sessionId: string, cb: () => void): () => void {
    // runtime worker 副本可能没有任何 SSE 连接；订阅 abort 时也要建立 relay，
    // 否则 handleRemote 的跨副本 abort 信号永远到不了这里。
    this.ensureSubscriber();
    const channel = abortChannel(sessionId);
    this.emitter.on(channel, cb);
    return () => this.emitter.off(channel, cb);
  }

  // ── R16：会话级 read-cursor（逻辑在 agent-read-cursor.ts，服务保留薄入口） ──

  private readCursorSessionDeps(): ReadCursorSessionDeps {
    return {
      dataSource: this.dataSource,
      requireSession: async (sessionId, viewer) => {
        const session = await this.sessions.requireById(sessionId);
        assertAgentSessionAccess(viewer, session);
      },
    };
  }

  async getReadCursor(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentReadCursorView> {
    return getSessionReadCursor(
      this.readCursorSessionDeps(),
      sessionId,
      viewer,
    );
  }

  async ackReadCursor(
    sessionId: string,
    viewer: AuthUser | null | undefined,
    seq: number,
  ): Promise<AgentReadCursorView> {
    return ackSessionReadCursor(
      this.readCursorSessionDeps(),
      sessionId,
      viewer,
      seq,
    );
  }

  // ── SSE ─────────────────────────────────────────────────────────────────

  async streamSession(
    sessionId: string,
    options: StreamSessionOptions,
  ): Promise<void> {
    const {
      fromSeq,
      res,
      signal,
      viewer,
      generation,
      baseSequence,
      capabilities,
    } = options;
    const session = await this.sessions.requireById(sessionId);
    // 归属校验必须在写任何响应头/帧之前：非本人与不存在同形 404。
    assertAgentSessionAccess(viewer, session);
    this.ensureSubscriber();

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const write = (chunk: string): void => {
      if (res.writableEnded) return;
      res.write(chunk);
      const flush = (res as unknown as { flush?: () => void }).flush;
      if (typeof flush === "function") flush.call(res);
    };
    const sendEvent = (event: string, payload: unknown): void => {
      write(`event: ${event}\n`);
      write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    const ping = (): void => {
      if (res.writableEnded) return;
      // R82-X5：保活注释行保留（代理/老客户端兼容）；同时写一条命名 `heartbeat`
      // 事件 —— EventSource 看不见注释，客户端只有看到命名帧才能确认流还活着，
      // 否则空闲超过陈旧阈值会被误判成「连接降级」。
      write(": ping\n\n");
      sendEvent("heartbeat", { ts: Date.now() });
    };

    let wake: () => void = () => undefined;
    const sub: Subscriber = {
      sessionId,
      queue: [],
      overflowed: false,
      wake: () => wake(),
    };
    this.subscribers.add(sub);
    let timer: ReturnType<typeof setInterval> | null = null;
    const onAbort = (): void => wake();
    // 本流的最终状态：收尾时据此判定「终态会话可以立刻释放进程内快照」。
    let latestStatus: string | undefined;
    const allowDualCursor = streamCapabilityAllows(
      capabilities,
      AGENT_STREAM_CAPABILITY.dualCursor,
    );
    const allowReadCursor = streamCapabilityAllows(
      capabilities,
      AGENT_STREAM_CAPABILITY.readCursor,
    );
    // R79-H：流内鉴权复核（心跳 tick 驱动，不新增定时器；周期缺省 30s）。
    const authRecheck = createStreamAuthRecheck({
      sessionId,
      viewer,
      configuredMs: this.config.get<number>("agent.streamAuthRecheckMs"),
      findById: (id) => this.sessions.findById(id),
      onWarn: (message) => this.logger.warn(message),
      onEnd: () => wake(),
    });

    try {
      // R16：双游标。声明了 generation/baseSequence 的客户端先算可回放窗口起点：
      // 世代不符或 baseSequence 落后于窗口 ⇒ 显式 resync，并从窗口起点重放；
      // 老客户端（未声明）不校验、重放起点逐字不变。
      const prepared =
        allowDualCursor &&
        (generation !== undefined || baseSequence !== undefined)
          ? await prepareStreamCursor(this.dataSource, sessionId, {
              generation,
              baseSequence,
            })
          : null;
      const resync = prepared?.resync ?? null;
      if (resync) sendEvent("resync", { sessionId, ...resync });
      // 先重放持久事件，再发 synced 边界；重放期间的实时帧进有界队列。
      const replayMeta: AgentStreamReplayMeta = {
        hasMore: false,
        truncated: false,
        count: 0,
      };
      const replayed = await this.replay(
        sessionId,
        resync ? resync.baseSequence - 1 : (fromSeq ?? 0),
        sendEvent,
        replayMeta,
      );
      const cursor = allowDualCursor
        ? (prepared?.cursor ??
          (await loadStreamCursor(this.dataSource, sessionId)))
        : null;
      // 终态竞态：重放若已包含终态事件，后续队列中的 running/started 帧必须丢弃；
      // 扫描与标记放在同一同步段，避免跨 await 的竞态窗口。
      for (const queued of sub.queue) {
        if (queued.event !== "event") continue;
        const ev = queued.payload as Partial<DurableAgentEvent> | undefined;
        const kind = String(ev?.kind ?? "");
        const status = String(
          (ev?.payload as Record<string, unknown> | undefined)?.status ?? "",
        );
        if (
          TERMINAL_STATUSES.includes(kind) ||
          TERMINAL_STATUSES.includes(status)
        ) {
          this.terminalKinds.set(sessionId, Number(ev?.seq ?? 0));
        }
      }
      const snapshotRecord = this.accumulator.snapshot(sessionId);
      const activeStream = snapshotRecord?.active ?? false;
      // 快照按契约只暴露 content/reasoning/phase；lastSeq/active 仍由帧顶层承载。
      let snapshot: StreamSnapshotPayload | undefined;
      if (snapshotRecord) {
        snapshot = {
          content: snapshotRecord.content,
          reasoning: snapshotRecord.reasoning,
          ...(snapshotRecord.phase !== null
            ? { phase: snapshotRecord.phase }
            : {}),
        };
      }
      // status 必须取重放之后的最新快照：重放前的 session 可能仍是 running，
      // 而 REST/终态写入已在重放期间完成，旧快照会盖掉真实终态。
      const fresh = await this.sessions
        .findById(sessionId)
        .catch((): null => null);
      latestStatus = fresh?.status ?? session.status;
      // R16：会话级 read-cursor（可选）。viewer 缺省（内部调用）/查询失败一律
      // fail-open（null），老客户端忽略该字段即可；不改变重放与 synced 既有字段。
      const readCursor = allowReadCursor
        ? await loadStreamReadCursorValue(this.dataSource, sessionId, viewer)
        : null;
      sendEvent("synced", {
        sessionId,
        lastSeq: replayed,
        status: latestStatus,
        activeStream,
        ...(snapshot ? { snapshot } : {}),
        ...(cursor ?? {}),
        ...(readCursor !== null ? { readCursor } : {}),
        ...streamLostSyncedFields(this.lostStreams.get(sessionId)),
        hasMore: replayMeta.hasMore,
        truncated: replayMeta.truncated,
      });

      timer = setInterval(() => {
        ping();
        authRecheck.tick();
      }, PING_INTERVAL_MS);
      timer.unref?.();
      if (signal) signal.addEventListener("abort", onAbort);

      for (;;) {
        if (signal?.aborted || res.writableEnded) break;
        // R79-H：复核结论先于队列消费生效 —— 权限失效/终态后不再推送任何事件。
        if (authRecheck.ended) {
          const authError = authRecheck.error;
          if (authError) sendEvent("error", { sessionId, ...authError });
          break;
        }
        if (sub.queue.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = () => undefined;
          continue;
        }
        const frame = sub.queue.shift();
        if (!frame) continue;
        if (frame.event === "event") {
          const ev = frame.payload as Partial<DurableAgentEvent> | undefined;
          const kind = String(ev?.kind ?? "");
          const status = String(
            (ev?.payload as Record<string, unknown> | undefined)?.status ?? "",
          );
          const isRunningStart =
            kind === "session_started" ||
            kind === "session_running" ||
            ((kind === "status_changed" || kind === "session_status_changed") &&
              ["running", "started"].includes(status));
          if (isRunningStart && this.terminalKinds.has(sessionId)) continue;
          if (
            TERMINAL_STATUSES.includes(kind) ||
            TERMINAL_STATUSES.includes(status)
          ) {
            this.terminalKinds.set(sessionId, Number(ev?.seq ?? 0));
            if (TERMINAL_STATUSES.includes(status)) latestStatus = status;
          }
        }
        sendEvent(frame.event, frame.payload);
        if (frame.event === "resync_required") break;
      }
    } catch (err: unknown) {
      this.logger.warn(
        `agent 事件流中断: session=${sessionId} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      sendEvent("error", { sessionId, message: "事件流读取失败" });
    } finally {
      this.subscribers.delete(sub);
      if (timer) clearInterval(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      // 终态会话的流已经收尾：进程内快照与终态标记不再有任何读者（重放走 DB）。
      this.retireTerminalSession(sessionId, latestStatus);
      if (!res.writableEnded) res.end();
    }
  }

  /**
   * 终态会话收尾时清账（审计 C8）：`accumulator` 与 `terminalKinds` 两处都不再需要，
   * 关掉这条流就立刻删，不等进程重启。
   *
   * 两条边界：
   * - **只清终态**。running 会话的流结束（客户端断线/换页）时快照必须留着，它是
   *   mid-stream 刷新的续传来源；清早了前端重连会看不到正在生成的尾巴。
   * - **清 terminalKinds 不吞合法帧**。它的作用是挡「终态已到、后到的 running 帧」
   *   这类同一次收尾内的乱序；恢复路径另有 `clearTerminalForResume` 显式放行，
   *   与这里的删除互不依赖。删掉之后若仍有迟到的 running 帧被派发，前端以
   *   `synced.status`（取自重放后的 DB 状态）为准，不会永久卡在运行中。
   */
  private retireTerminalSession(
    sessionId: string,
    status: string | undefined,
  ): void {
    const terminal =
      this.terminalKinds.has(sessionId) ||
      TERMINAL_STATUSES.includes(String(status ?? ""));
    if (!terminal) return;
    this.accumulator.clear(sessionId);
    this.terminalKinds.delete(sessionId);
    this.steers.delete(sessionId);
  }

  /**
   * 从 agent_events 表按 seq 递增重放。只投影 SSE 需要的四列，payload 原样透传
   * （写入侧已 sanitize/redact，不在这里二次改写历史事实）。
   */
  private async replay(
    sessionId: string,
    fromSeq: number,
    sendEvent: (event: string, payload: unknown) => void,
    meta?: AgentStreamReplayMeta,
  ): Promise<number> {
    // 生产为 PG DataSource；查询失败如实上抛，由 streamSession 发 error 帧，
    // 绝不伪造空历史。多取 1 条判定是否还有历史；发送仍严格不超过 5000 条。
    const rows = (await this.dataSource.query(
      `SELECT "seq", "kind", "payload", "createdAt" FROM "agent_events"
       WHERE "sessionId" = $1::uuid AND "seq" > $2 ORDER BY "seq" ASC LIMIT $3`,
      [sessionId, Math.max(0, Math.trunc(fromSeq)), REPLAY_BATCH_LIMIT + 1],
    )) as DurableAgentEvent[];
    const hasMore = rows.length > REPLAY_BATCH_LIMIT;
    const visible = hasMore ? rows.slice(0, REPLAY_BATCH_LIMIT) : rows;
    for (const row of visible) {
      // DB 重放是历史事实：只发给客户端补历史，**不写 terminalKinds**。
      // 旧世代的终态事件不得污染当前世代的 running 放行判定。
      sendEvent("event", {
        seq: Number(row.seq),
        kind: row.kind,
        payload: row.payload,
        createdAt: row.createdAt,
      });
    }
    const result: AgentStreamReplayResult = {
      lastSeq: visible.length
        ? Number(visible[visible.length - 1].seq)
        : fromSeq,
      hasMore,
      truncated: hasMore,
      count: visible.length,
    };
    if (meta) {
      meta.hasMore = result.hasMore;
      meta.truncated = result.truncated;
      meta.count = result.count;
    }
    return result.lastSeq;
  }

  // ── 中断 ────────────────────────────────────────────────────────────────

  /** DB 条件写置 aborted（幂等），并广播 Redis + 本地 EventEmitter。 */
  async requestAbort(
    sessionId: string,
    actor = "admin",
    viewer?: AuthUser | null,
    mutationId?: string,
  ): Promise<AgentAbortResult> {
    const session = await this.sessions.requireById(sessionId);
    // Wave 41（r77 B-1）：中止是写操作，交接接收人只读不可中止。
    assertAgentSessionAccess(viewer, session, { mode: "write" });
    return runIdempotentMutation(
      this.mutations,
      mutationScope("abort_session", sessionId, viewer, actor),
      mutationId,
      () => this.requestAbortAfterAuth(sessionId, session, actor),
    );
  }

  private async requestAbortAfterAuth(
    sessionId: string,
    session: Pick<AgentSession, "status">,
    actor: string,
  ): Promise<AgentAbortResult> {
    const attempted = !TERMINAL_STATUSES.includes(session.status);
    if (attempted) {
      // finish() 是 void 的幂等条件写：并发终态只有一个赢家，输家 affected=0。
      // 不靠返回值（它不返回），改为写入后重读状态判定本次是否真的赢了。
      await this.sessions.finish(sessionId, "aborted", {
        errorMessage: `已被 ${redactForStorage(actor)} 人工中止`, abortedBy: actor,
        cancelReason: "user_cancel", cancelledBy: actor === "unknown" ? null : redactForStorage(actor),
      });
    }
    try {
      await this.getPublisher().set(agentAbortKey(sessionId), "1", "EX", 600);
    } catch (err: unknown) {
      this.logger.warn(
        `agent abort Redis 广播失败（DB 状态已落）: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    this.emitter.emit(abortChannel(sessionId));
    this.relay({ sessionId, abort: true });
    this.steers.delete(sessionId);
    const fresh = await this.sessions.findById(sessionId);
    // R33 P1：中止收口的幂等重放。finish(aborted) 命中时已经收口过；这里再跑
    // 一次是为了覆盖「原本已 aborted」或「上次收口失败」留下的 pending 幽灵单
    // （历史数据 / 旁路失败）。条件写保证重复命中 0 行，不改变已 granted/denied
    // 的审批；任何异常只 warn，不影响本次 abort 的结果与广播。
    if (fresh?.status === "aborted") {
      try {
        await this.sessions.settleApprovalsForAbortedSession?.(
          sessionId,
          actor,
        );
      } catch (err: unknown) {
        this.logger.warn(
          `abort approval cleanup failed (bypass — session already aborted): ` +
            `session=${sessionId} — ${
              err instanceof Error ? err.message : String(err)
            }`,
        );
      }
    }
    // attempted 防止「原本已 aborted」被算成本次成功；fresh 状态确认并发赢家。
    const aborted = attempted && fresh?.status === "aborted";
    return {
      sessionId,
      status: fresh?.status ?? (aborted ? "aborted" : session.status),
      aborted,
      cancelledBy: aborted ? (actor === "unknown" ? null : redactForStorage(actor)) : null, cancelReason: aborted ? ("user_cancel" as CancelReason) : null,
    };
  }

  // ── 消息追加 / 续跑 ─────────────────────────────────────────────────────

  async sendMessageAndResume(
    sessionId: string,
    options: SendMessageOptions,
  ): Promise<SendMessageResult> {
    const { actor, viewer, mutationId } = options;
    const session = await this.sessions.requireById(sessionId);
    // 归属校验在任何写入之前：非本人零副作用（零 step/事件/steer/队列）。
    // Wave 41（r77 B-1）：追加消息/续跑是写操作，交接接收人只读不可操控。
    assertAgentSessionAccess(viewer, session, { mode: "write" });
    return runIdempotentMutation(
      this.mutations,
      mutationScope("send_message", sessionId, viewer, actor),
      mutationId,
      () => this.sendMessageAfterAuth(sessionId, session, options),
    );
  }

  private async sendMessageAfterAuth(
    sessionId: string,
    session: AgentSession,
    { content, mode = "followup", actor, clientMessageId }: SendMessageOptions,
  ): Promise<SendMessageResult> {
    const actorText = redactForStorage(actor);
    const clean = redactForStorage(content);
    // C6：幂等键在任何读判定之前归一化一次（非法/空 = 未提供，绝不静默改写内容）。
    const idempotencyKey = normalizeClientMessageId(clientMessageId);
    // C6 幂等早退：同 (sessionId, clientMessageId) 已落库 ⇒ 返回首次那条，零写入零续跑。
    //
    // 为什么放在**终态判定之前**：首次请求可能已经把会话跑到终态（甚至就是它触发的
    // 那一轮），此时若按 rejected_terminal 回「消息未写入」，客户端会认为没送达、把
    // 条目留在待发送队列里永久重试——而事实是它早已落库。终态拒绝只对「这条消息确实
    // 没写进去」成立，幂等命中时前提不成立。
    if (idempotencyKey) {
      const existing = await this.findReplayStep(sessionId, idempotencyKey);
      if (existing) return this.replayedMessageResult(session, existing);
    }
    // 终态拒绝必须前移到 appendStep 之前：生产 appendStep 虽自带终态守卫，
    // 内存替身/旁路装配仍会先写 step。先判后写才能保证「拒绝即零副作用」
    // （零 step、零 step_appended 事件、零 steer/队列）。stepSeq=0 表示未写入。
    if (["succeeded", "aborted", "budget_exceeded"].includes(session.status)) {
      return {
        sessionId,
        status: session.status,
        stepSeq: 0,
        action: "rejected_terminal",
        reason: `会话已处于终态（${session.status}），不能继续追加消息`,
      };
    }
    // 先持久化 user step（workbench 侧不重复写），再决定 steer 还是入队。
    //
    // C6：并发重放会撞上 `uq_agent_steps_client_message`（23505）——那是**唯一索引在
    // 替我们做去重**，不是错误。此时回读首次落库行按幂等成功返回；回读不到说明冲突
    // 来自别的索引 ⇒ 原样外抛（绝不把别人的冲突吞成一次「成功」）。
    let step: AppendedStep;
    try {
      step = await this.sessions.appendStep(sessionId, {
        role: "user",
        content: `[${actorText}] ${clean}`,
        clientMessageId: idempotencyKey ?? undefined,
      });
    } catch (err: unknown) {
      if (
        idempotencyKey &&
        isOwnUniqueViolation(err, AGENT_UNIQUE_CONSTRAINTS.stepClientMessageId)
      ) {
        const existing = await this.findReplayStep(sessionId, idempotencyKey);
        if (existing) {
          this.logger.log(
            `agent message deduplicated after unique conflict: session=${sessionId} seq=${existing.seq}`,
          );
          return this.replayedMessageResult(session, existing);
        }
      }
      throw err;
    }
    const stepSeq = Number(step.seq ?? 0);
    // appendStep 自身已写 step_appended 事件（并在 eventSeq 带回 seq），这里只做
    // 实时转发——绝不写第二条事件：事件流里同一事实出现两次会让按 seq 去重的
    // 客户端把一次用户消息读成两次输入。
    this.publishDurableEvent(sessionId, {
      seq: step.eventSeq ?? 0,
      kind: "step_appended",
      payload: { role: "user", stepSeq },
      createdAt: new Date().toISOString(),
    });

    // 运行中或仍有未处置审批单：不能入第二个 worker，走跨副本 steer 列表。
    const pending =
      session.status === "waiting_input" &&
      this.hasPendingApprovals !== null &&
      (await this.hasPendingApprovals(sessionId).catch(() => true));
    if (session.status === "running" || pending) {
      const steer = `[用户补充（${actorText}）] ${clean}`;
      try {
        const key = agentSteerKey(sessionId);
        await this.getPublisher().rpush(key, steer);
        await this.getPublisher().expire(key, STEER_TTL_SECONDS);
        return {
          sessionId,
          status: session.status,
          stepSeq,
          action: "steered",
        };
      } catch (err: unknown) {
        this.logger.warn(
          `agent steer Redis 写入失败（内存兜底仍生效）: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      this.steers.set(sessionId, [
        ...(this.steers.get(sessionId) ?? []),
        steer,
      ]);
      return { sessionId, status: session.status, stepSeq, action: "steered" };
    }

    if (session.status === "failed") {
      const reopened = await this.sessions.reopenForResume(sessionId);
      // 恢复成功后按新世代 seq 清理终态屏障，避免后到 running 帧被永久吞掉。
      // reopenForResume 返回 false（状态已变/不可重开）时保持屏障不动。
      if (reopened) this.clearTerminalForResume(sessionId, stepSeq);
    }
    if (this.enqueueResume) {
      await this.enqueueResume(sessionId, stepSeq, mode);
    }
    return { sessionId, status: "pending", stepSeq, action: "enqueued" };
  }

  /**
   * C6：读首次落库的 user 步（幂等重放面）。
   *
   * 为什么用可选调用（`?.`）：`sessions` 在生产里是 `AgentSessionService`，但本仓有大量
   * 直接 `new AgentEventStreamService(config, sessions 替身, ...)` 的单元装配——替身没有
   * 这个新方法。缺席按「没有可命中的键」处理（等价于未启用幂等），主链行为逐字节不变；
   * 先例同 `settleApprovalsForAbortedSession?.()`。
   */
  private async findReplayStep(
    sessionId: string,
    clientMessageId: string,
  ): Promise<AgentStep | null> {
    const find = this.sessions.findStepByClientMessageId?.bind(this.sessions);
    if (!find) return null;
    return (await find(sessionId, clientMessageId)) ?? null;
  }

  /**
   * C6：幂等重放的响应（与 `AgentMessageResponseDto` 同形）。
   *
   * `action` 的诚实边界：**首次动作没有持久化**（step 行里只有 seq 与正文），所以重放
   * 时它是按**当前**会话状态重算的旁路判定，不是「本次触发了什么」的事实：
   *   · running ⇒ steered（消息只可能以 steer 形式进运行中的会话）；
   *   · 其余（含 waiting_input）⇒ enqueued。waiting_input 且有未处置审批单的首次请求
   *     其实也走了 steer，但重放**故意不重跑审批探针**——一次纯读的重放不该因为审批
   *     读面抖动而失败，也不该多一次 DB 往返。
   * 可依赖的事实是 `deduplicated: true` 与 `stepSeq`（首次落库那条的序号）。
   */
  private replayedMessageResult(
    session: { id: string; status: AgentSessionStatus },
    step: Pick<AgentStep, "seq">,
  ): SendMessageResult {
    return {
      sessionId: session.id,
      status: session.status,
      stepSeq: Number(step.seq ?? 0),
      action: session.status === "running" ? "steered" : "enqueued",
      deduplicated: true,
    };
  }

  /** runtime 步边界调用：优先 Redis 持久 steer，失败回落本进程内存。 */
  async drainSteers(sessionId: string): Promise<string[]> {
    let remote: string[] = [];
    try {
      const key = agentSteerKey(sessionId);
      remote = await this.getPublisher().lrange(key, 0, -1);
      if (remote.length) await this.getPublisher().del(key);
    } catch (err: unknown) {
      this.logger.warn(
        `agent steer Redis 读取失败（回落内存）: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    const local = this.steers.get(sessionId) ?? [];
    this.steers.delete(sessionId);
    // Redis 与内存可能各有一份（同进程写入时两处都写了），按内容去重。
    return [...new Set([...remote, ...local])];
  }
}
