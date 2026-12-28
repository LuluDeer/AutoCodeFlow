// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1176 > 900、replayDelivery@L664 函数体 328 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "crypto";
import { EventEmitter } from "events";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AuditService } from "../audit/audit.service";
import type {
  InboundTriggerLiveEventDto,
  InboundTriggerLiveHeartbeatEventDto,
  InboundTriggerReplayPayloadSource,
  InboundTriggerReplayResponseDto,
  ReplayInboundTriggerDeliveryDto,
} from "./dto/inbound-trigger-inspector.dto";
import { InboundTriggerDelivery } from "./entities/inbound-trigger-delivery.entity";
import { InboundTrigger } from "./entities/inbound-trigger.entity";
import {
  buildPayloadSummary,
  evaluateMatchRules,
  extractAlertmanagerDefaultDedupKey,
  renderTriggerPrompt,
  resolveDedupKey,
} from "./inbound-trigger-adapters";
import {
  INBOUND_TRIGGER_ACTIVE_SESSION_LOOKBACK_MS,
  INBOUND_TRIGGER_DISPATCH_PORT,
  type InboundTriggerDeliveryStatus,
  type InboundTriggerDispatchPort,
  type InboundTriggerSourceType,
} from "./inbound-trigger.types";
import { InboundTriggersService } from "./inbound-triggers.service";

export const INBOUND_TRIGGER_LIVE_EVENT_CHANNEL =
  "inbound_trigger.live_event" as const;
export const INBOUND_TRIGGER_LIVE_MAX_LISTENERS = 64;
export const INBOUND_TRIGGER_LIVE_DEFAULT_HEARTBEAT_MS = 15_000;
export const INBOUND_TRIGGER_LIVE_MIN_HEARTBEAT_MS = 50;
export const INBOUND_TRIGGER_LIVE_MAX_HEARTBEAT_MS = 120_000;
export const INBOUND_TRIGGER_LIVE_BUFFER_SIZE = 50;

export const REDACTED_VALUE = "[REDACTED]";

const MAX_HEADER_COUNT = 64;
const MAX_HEADER_VALUE_LENGTH = 512;
const MAX_REDACTION_DEPTH = 10;
const MAX_OBJECT_KEYS = 100;
const MAX_ARRAY_ITEMS = 100;
const MAX_STRING_LENGTH = 4096;
const MAX_REDACTED_PAYLOAD_BYTES = 32 * 1024;
const MAX_DELIVERY_ID_LENGTH = 128;
const MAX_ERROR_MESSAGE_LENGTH = 500;

const FORBIDDEN_OBJECT_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const SENSITIVE_HEADER_RE =
  /(?:authorization|cookie|signature|token|secret|password|passwd|api[-_]?key|credential|bearer|private[-_]?key)/i;

const SENSITIVE_PAYLOAD_KEY_RE =
  /(?:password|passwd|secret|token|api[_-]?key|apikey|authorization|credential|private[_-]?key|privatekey|cookie|bearer|signature|jwt|client[_-]?secret|access[_-]?key)/i;

/** 候选 PEM 护甲块；是否私钥由共享实现 sanitizeSecrets 裁决，不复制规则字面量。 */
const PEM_BLOCK_CANDIDATE_RE =
  /-----BEGIN [^-]*-----[\s\S]*?(?:-----END [^-]*-----|$)/g;

const INLINE_SECRET_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  replacement: string;
}> = [
  {
    pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}\b/gi,
    replacement: `$1 ${REDACTED_VALUE}`,
  },
  {
    pattern: /\bsha256=[0-9a-fA-F]{16,}\b/gi,
    replacement: `sha256=${REDACTED_VALUE}`,
  },
  {
    pattern: /\bacfit_[A-Za-z0-9_-]{8,}\b/g,
    replacement: REDACTED_VALUE,
  },
  {
    pattern: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
    replacement: REDACTED_VALUE,
  },
  {
    pattern: /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
    replacement: REDACTED_VALUE,
  },
  {
    pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g,
    replacement: REDACTED_VALUE,
  },
];

export function redactInlineSecrets(input: string): string {
  let out = input.replace(PEM_BLOCK_CANDIDATE_RE, (block) =>
    sanitizeSecrets(block).includes("[REDACTED_PEM]") ? REDACTED_VALUE : block,
  );
  for (const { pattern, replacement } of INLINE_SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * 脱敏入站 HTTP 请求头：
 * - 所有敏感头（授权、Cookie、签名、令牌、密钥等）值一律替换为 `[REDACTED]`；
 * - 其余头值同样执行内联密钥模式脱敏与长度截断，且限制最大头数量防内存膨胀。
 */
export function redactHeaders(
  headers: Record<string, unknown> | null | undefined,
): Record<string, string> | null {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) {
    return null;
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    if (count >= MAX_HEADER_COUNT) break;
    const key = rawKey.trim().toLowerCase();
    if (!key || FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    if (rawVal === undefined || rawVal === null) continue;

    if (SENSITIVE_HEADER_RE.test(key)) {
      out[key] = REDACTED_VALUE;
      count += 1;
      continue;
    }

    let text: string;
    if (Array.isArray(rawVal)) {
      text = rawVal.map((item) => String(item)).join(", ");
    } else if (typeof rawVal === "string") {
      text = rawVal;
    } else if (typeof rawVal === "number" || typeof rawVal === "boolean") {
      text = String(rawVal);
    } else {
      continue;
    }

    const sanitized = redactInlineSecrets(text.trim()).slice(
      0,
      MAX_HEADER_VALUE_LENGTH,
    );
    out[key] = sanitized;
    count += 1;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeJsonValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const cleaned = redactInlineSecrets(value);
    return cleaned.length > MAX_STRING_LENGTH
      ? `${cleaned.slice(0, MAX_STRING_LENGTH)}…`
      : cleaned;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return String(value).slice(0, 256);

  if (seen.has(value)) return "[CIRCULAR]";
  if (depth >= MAX_REDACTION_DEPTH) return "[MAX_DEPTH_TRUNCATED]";
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      const sliced = value.slice(0, MAX_ARRAY_ITEMS);
      return sliced.map((item) => sanitizeJsonValue(item, depth + 1, seen));
    }

    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    let count = 0;
    for (const [key, entryVal] of entries) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
      if (count >= MAX_OBJECT_KEYS) {
        out._truncatedKeys = true;
        break;
      }
      if (SENSITIVE_PAYLOAD_KEY_RE.test(key)) {
        out[key] = REDACTED_VALUE;
      } else {
        out[key] = sanitizeJsonValue(entryVal, depth + 1, seen);
      }
      count += 1;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * 深度脱敏并有界截断 JSON 载荷，防止明文凭据进入持久化列或 SSE 事件流。
 */
export function redactPayload(payload: unknown): unknown | null {
  if (payload === undefined || payload === null) return null;
  const sanitized = sanitizeJsonValue(payload, 0, new WeakSet<object>());
  try {
    const serialized = JSON.stringify(sanitized);
    if (!serialized) return null;
    const bytes = Buffer.byteLength(serialized, "utf8");
    if (bytes > MAX_REDACTED_PAYLOAD_BYTES) {
      return {
        _truncated: true,
        _originalBytes: bytes,
        preview: serialized.slice(0, 2048),
      };
    }
    return sanitized;
  } catch {
    return null;
  }
}

function redactSummaryRecord(
  summary: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) {
    return {};
  }
  const redacted = redactPayload(summary);
  if (redacted && typeof redacted === "object" && !Array.isArray(redacted)) {
    return redacted as Record<string, unknown>;
  }
  return {};
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function toIsoString(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.trim().length > 0) return value;
  return new Date().toISOString();
}

export interface InboundTriggerLiveFilter {
  triggerId?: string;
  sourceType?: InboundTriggerSourceType;
  status?: InboundTriggerDeliveryStatus;
}

export interface InboundTriggerLiveSubscription {
  subscriberId: string;
  unsubscribe: () => void;
  getBacklog: (limit: number) => InboundTriggerLiveEventDto[];
}

export interface InboundTriggerHeartbeatHandle {
  reset: () => void;
  stop: () => void;
}

export interface InboundTriggerLiveStreamConfig {
  maxListeners?: number;
  heartbeatIntervalMs?: number;
  bufferSize?: number;
}

export interface PublishInboundTriggerLiveEventInput {
  eventType?: "delivery" | "replay";
  deliveryRecordId: string;
  triggerId: string;
  triggerName?: string | null;
  sourceType?: InboundTriggerSourceType | null;
  deliveryId?: string | null;
  dedupKey?: string | null;
  status: InboundTriggerDeliveryStatus;
  signatureVerified?: boolean | null;
  replayedFromDeliveryId?: string | null;
  payloadSummary?: Record<string, unknown> | null;
  rawPayload?: unknown;
  headers?: Record<string, unknown> | null;
  sessionId?: string | null;
  errorMessage?: string | null;
  receivedAt?: Date | string;
}

export interface InboundTriggerReplayActor {
  id: number;
  username: string;
  ip?: string | null;
}

interface DeliveryRowRecord {
  id: string;
  triggerId: string;
  deliveryId: string | null;
  dedupKey: string | null;
  status: InboundTriggerDeliveryStatus;
  payloadSummary: Record<string, unknown>;
  rawPayloadRedacted: unknown | null;
  headersRedacted: Record<string, string> | null;
  signatureVerified: boolean | null;
  replayedFromDeliveryId: string | null;
  sessionId: string | null;
  errorMessage: string | null;
  receivedAt: string;
}

interface RawDeliverySqlRow {
  id: string;
  trigger_id: string;
  delivery_id: string | null;
  dedup_key: string | null;
  status: InboundTriggerDeliveryStatus;
  payload_summary: unknown;
  raw_payload_redacted: unknown;
  headers_redacted: unknown;
  signature_verified: boolean | null;
  replayed_from_delivery_id: string | null;
  session_id: string | null;
  error_message: string | null;
  received_at: Date | string;
}

interface SubscriberRecord {
  id: string;
  listener: (event: InboundTriggerLiveEventDto) => void;
}

function matchesLiveFilter(
  event: InboundTriggerLiveEventDto,
  filter: InboundTriggerLiveFilter,
): boolean {
  if (filter.triggerId && event.triggerId !== filter.triggerId) {
    return false;
  }
  if (filter.sourceType && event.sourceType !== filter.sourceType) {
    return false;
  }
  if (filter.status && event.status !== filter.status) {
    return false;
  }
  return true;
}

function isNonEmptyReplayablePayload(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") {
    return Object.keys(value as Record<string, unknown>).length > 0;
  }
  if (typeof value === "string") return value.trim().length > 0;
  return true;
}

/**
 * W49-6：入站触发器实时事件流（SSE）与投递重放核心服务。
 *
 * 职责划分：
 *  1. 有界进程内观察者总线：显式设置 `EventEmitter.setMaxListeners(maxListeners)` 并由
 *     `subscribers` 集合强限流（超限抛 503），杜绝 SSE 慢消费者/泄漏导致内存增长；
 *  2. 事件驱动心跳保活：`startHeartbeat()` 提供单定时器 `reset/stop` 句柄（`unref()`），
 *     空闲期周期发心跳帧穿透反代超时、有真实事件帧时自动顺延；
 *  3. 强制脱敏发布：`publishDeliveryEvent()` 对载荷、请求头与摘要执行深度脱敏与大小截断后
 *     再入环形缓冲与广播；
 *  4. 历史投递重放：`replayDelivery(triggerId, deliveryId, actor)` 优先读取
 *     `raw_payload_redacted`（缺失时回退 `payload_summary`），生成唯一重放投递键避免与
 *     `uq_agent_inbound_trigger_deliveries_first_delivery` 冲突，写入关联
 *     `replayed_from_delivery_id` 的新投递行、触发派发、广播实时事件并记录审计日志。
 */
@Injectable()
export class InboundTriggerLiveService implements OnModuleDestroy {
  private readonly logger = new Logger(InboundTriggerLiveService.name);
  private readonly emitter = new EventEmitter();
  private readonly subscribers = new Map<string, SubscriberRecord>();
  private readonly activeHeartbeats = new Set<InboundTriggerHeartbeatHandle>();
  private readonly recentEvents: InboundTriggerLiveEventDto[] = [];

  private maxListeners = INBOUND_TRIGGER_LIVE_MAX_LISTENERS;
  private heartbeatIntervalMs = INBOUND_TRIGGER_LIVE_DEFAULT_HEARTBEAT_MS;
  private bufferSize = INBOUND_TRIGGER_LIVE_BUFFER_SIZE;
  private dispatchPort: InboundTriggerDispatchPort | null;

  constructor(
    @InjectRepository(InboundTrigger)
    private readonly triggerRepo: Repository<InboundTrigger>,
    @InjectRepository(InboundTriggerDelivery)
    private readonly deliveryRepo: Repository<InboundTriggerDelivery>,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly auditService?: AuditService,
    @Optional()
    private readonly inboundTriggersService?: InboundTriggersService,
    @Optional()
    @Inject(INBOUND_TRIGGER_DISPATCH_PORT)
    dispatchPort?: InboundTriggerDispatchPort,
  ) {
    this.dispatchPort = dispatchPort ?? null;
    this.emitter.setMaxListeners(this.maxListeners);
  }

  /** 运行时调整实时流有界参数（供测试或宿主定制容量与心跳周期）。 */
  configureLiveStream(config: InboundTriggerLiveStreamConfig): void {
    if (
      typeof config.maxListeners === "number" &&
      Number.isInteger(config.maxListeners) &&
      config.maxListeners >= 1 &&
      config.maxListeners <= 1024
    ) {
      this.maxListeners = config.maxListeners;
      this.emitter.setMaxListeners(this.maxListeners);
    }
    if (
      typeof config.heartbeatIntervalMs === "number" &&
      Number.isFinite(config.heartbeatIntervalMs)
    ) {
      this.heartbeatIntervalMs = Math.min(
        INBOUND_TRIGGER_LIVE_MAX_HEARTBEAT_MS,
        Math.max(
          INBOUND_TRIGGER_LIVE_MIN_HEARTBEAT_MS,
          Math.floor(config.heartbeatIntervalMs),
        ),
      );
    }
    if (
      typeof config.bufferSize === "number" &&
      Number.isInteger(config.bufferSize) &&
      config.bufferSize >= 0 &&
      config.bufferSize <= 500
    ) {
      this.bufferSize = config.bufferSize;
      while (this.recentEvents.length > this.bufferSize) {
        this.recentEvents.shift();
      }
    }
  }

  setDispatchPort(port: InboundTriggerDispatchPort | null): void {
    this.dispatchPort = port;
  }

  getDispatchPort(): InboundTriggerDispatchPort | null {
    return (
      this.dispatchPort ??
      this.inboundTriggersService?.getDispatchPort() ??
      null
    );
  }

  getMaxListeners(): number {
    return this.maxListeners;
  }

  getHeartbeatIntervalMs(): number {
    return this.heartbeatIntervalMs;
  }

  getActiveSubscriberCount(): number {
    return this.subscribers.size;
  }

  onModuleDestroy(): void {
    for (const handle of Array.from(this.activeHeartbeats)) {
      handle.stop();
    }
    this.activeHeartbeats.clear();

    for (const record of Array.from(this.subscribers.values())) {
      this.emitter.off(INBOUND_TRIGGER_LIVE_EVENT_CHANNEL, record.listener);
    }
    this.subscribers.clear();
    this.emitter.removeAllListeners(INBOUND_TRIGGER_LIVE_EVENT_CHANNEL);
  }

  // ── 实时事件总线：订阅 / 发布 / 心跳 ────────────────────────────────────

  subscribe(
    filter: InboundTriggerLiveFilter,
    listener: (event: InboundTriggerLiveEventDto) => void,
  ): InboundTriggerLiveSubscription {
    if (this.subscribers.size >= this.maxListeners) {
      throw new AppError("STATUS_SERVICE_UNAVAILABLE", {
        detail: `Inbound trigger live stream subscriber limit (${this.maxListeners}) reached`,
      });
    }

    const subscriberId = randomUUID();
    const wrappedListener = (event: InboundTriggerLiveEventDto) => {
      if (!matchesLiveFilter(event, filter)) return;
      try {
        listener(event);
      } catch (err: unknown) {
        this.logger.warn(
          `Inbound trigger live stream subscriber ${subscriberId} threw: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    };

    this.subscribers.set(subscriberId, {
      id: subscriberId,
      listener: wrappedListener,
    });
    this.emitter.on(INBOUND_TRIGGER_LIVE_EVENT_CHANNEL, wrappedListener);

    let unsubscribed = false;
    const unsubscribe = () => {
      if (unsubscribed) return;
      unsubscribed = true;
      this.emitter.off(INBOUND_TRIGGER_LIVE_EVENT_CHANNEL, wrappedListener);
      this.subscribers.delete(subscriberId);
    };

    const getBacklog = (limit: number): InboundTriggerLiveEventDto[] => {
      if (!Number.isFinite(limit) || limit <= 0) return [];
      const capped = Math.min(Math.floor(limit), this.bufferSize);
      const matched = this.recentEvents.filter((evt) =>
        matchesLiveFilter(evt, filter),
      );
      return matched.slice(-capped);
    };

    return { subscriberId, unsubscribe, getBacklog };
  }

  startHeartbeat(
    onHeartbeat: (payload: InboundTriggerLiveHeartbeatEventDto) => void,
    intervalMs?: number,
  ): InboundTriggerHeartbeatHandle {
    const resolvedMs =
      typeof intervalMs === "number" && Number.isFinite(intervalMs)
        ? Math.min(
            INBOUND_TRIGGER_LIVE_MAX_HEARTBEAT_MS,
            Math.max(
              INBOUND_TRIGGER_LIVE_MIN_HEARTBEAT_MS,
              Math.floor(intervalMs),
            ),
          )
        : this.heartbeatIntervalMs;

    let timer: NodeJS.Timeout | null = null;
    let stopped = false;

    const arm = () => {
      if (stopped) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (stopped) return;
        try {
          onHeartbeat({
            ts: new Date().toISOString(),
            activeSubscribers: this.subscribers.size,
          });
        } catch (err: unknown) {
          this.logger.warn(
            `Inbound trigger live stream heartbeat callback failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
        arm();
      }, resolvedMs);
      timer.unref?.();
    };

    const handle: InboundTriggerHeartbeatHandle = {
      reset: () => {
        if (!stopped) arm();
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        this.activeHeartbeats.delete(handle);
      },
    };

    this.activeHeartbeats.add(handle);
    arm();
    return handle;
  }

  /**
   * 发布脱敏后的入站触发器实时事件到进程内总线与环形缓冲。
   */
  publishDeliveryEvent(
    input: PublishInboundTriggerLiveEventInput,
  ): InboundTriggerLiveEventDto {
    const event: InboundTriggerLiveEventDto = {
      eventId: randomUUID(),
      eventType:
        input.eventType ??
        (input.replayedFromDeliveryId ? "replay" : "delivery"),
      deliveryRecordId: input.deliveryRecordId,
      triggerId: input.triggerId,
      triggerName: input.triggerName ?? null,
      sourceType: input.sourceType ?? null,
      deliveryId: input.deliveryId ?? null,
      dedupKey: input.dedupKey ?? null,
      status: input.status,
      signatureVerified: input.signatureVerified ?? null,
      replayedFromDeliveryId: input.replayedFromDeliveryId ?? null,
      payloadSummary: redactSummaryRecord(input.payloadSummary),
      rawPayloadRedacted: redactPayload(input.rawPayload),
      headersRedacted: redactHeaders(input.headers),
      sessionId: input.sessionId ?? null,
      errorMessage:
        typeof input.errorMessage === "string"
          ? redactInlineSecrets(input.errorMessage).slice(
              0,
              MAX_ERROR_MESSAGE_LENGTH,
            )
          : null,
      receivedAt: toIsoString(input.receivedAt),
      emittedAt: new Date().toISOString(),
    };

    if (this.bufferSize > 0) {
      this.recentEvents.push(event);
      while (this.recentEvents.length > this.bufferSize) {
        this.recentEvents.shift();
      }
    }

    this.emitter.emit(INBOUND_TRIGGER_LIVE_EVENT_CHANNEL, event);
    return event;
  }

  // ── 历史投递重放 + 审计留痕 ──────────────────────────────────────────────

  async replayDelivery(
    triggerId: string,
    deliveryId: string,
    actor: InboundTriggerReplayActor,
    options?: ReplayInboundTriggerDeliveryDto,
  ): Promise<InboundTriggerReplayResponseDto> {
    const trigger = await this.triggerRepo.findOne({
      where: { id: triggerId },
    });
    if (!trigger) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound trigger not found: ${triggerId}`,
      });
    }
    if (!trigger.enabled) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "Inbound trigger is disabled; enable it before replaying deliveries",
      });
    }

    const source = await this.loadDeliveryRow(trigger.id, deliveryId);
    if (!source) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound trigger delivery not found: ${deliveryId}`,
      });
    }

    // 优先使用 raw_payload_redacted，缺失时回退 payload_summary
    let payloadSource: InboundTriggerReplayPayloadSource;
    let replayPayload: unknown;
    if (isNonEmptyReplayablePayload(source.rawPayloadRedacted)) {
      payloadSource = "raw_payload_redacted";
      replayPayload = redactPayload(source.rawPayloadRedacted);
    } else if (isNonEmptyReplayablePayload(source.payloadSummary)) {
      payloadSource = "payload_summary";
      replayPayload = redactPayload(source.payloadSummary);
    } else {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "Source delivery has neither raw_payload_redacted nor payload_summary to replay",
      });
    }

    const headersRedacted = redactHeaders(source.headersRedacted);
    const defaultDedupKey =
      trigger.sourceType === "alertmanager"
        ? extractAlertmanagerDefaultDedupKey(replayPayload)
        : null;
    const dedupKey =
      resolveDedupKey(replayPayload, trigger.dedupKeyPath, defaultDedupKey) ??
      source.dedupKey ??
      null;
    const eventType =
      typeof source.payloadSummary?.eventType === "string"
        ? source.payloadSummary.eventType
        : null;
    const computedSummary = buildPayloadSummary(
      trigger.sourceType,
      replayPayload,
      eventType,
    );
    const payloadSummary: Record<string, unknown> = {
      ...computedSummary,
      replayed: true,
      replayedFromDeliveryId: source.id,
      replayPayloadSource: payloadSource,
    };

    // 生成唯一重放投递键，避免触发首投部分唯一索引 uq_agent_inbound_trigger_deliveries_first_delivery 冲突
    const replayDeliveryId =
      `replay:${source.id.slice(0, 8)}:${randomUUID().slice(0, 12)}`.slice(
        0,
        MAX_DELIVERY_ID_LENGTH,
      );

    const bypassMatchRules = Boolean(options?.bypassMatchRules);
    const bypassCoalesce = options?.bypassCoalesce !== false;
    const reason =
      typeof options?.reason === "string" && options.reason.trim().length > 0
        ? options.reason.trim().slice(0, 240)
        : undefined;

    // ① 规则评估（未显式跳过时按当前 matchRules 评估）
    const evalResult = evaluateMatchRules(
      replayPayload,
      trigger.matchRules ?? [],
    );
    if (!bypassMatchRules && !evalResult.matched) {
      const filteredRow = await this.insertReplayDeliveryRow({
        triggerId: trigger.id,
        deliveryId: replayDeliveryId,
        dedupKey,
        status: "filtered",
        payloadSummary,
        rawPayloadRedacted: replayPayload,
        headersRedacted,
        signatureVerified: null,
        replayedFromDeliveryId: source.id,
        sessionId: null,
        errorMessage: null,
      });

      this.publishDeliveryEvent({
        eventType: "replay",
        deliveryRecordId: filteredRow.id,
        triggerId: trigger.id,
        triggerName: trigger.name,
        sourceType: trigger.sourceType,
        deliveryId: filteredRow.deliveryId,
        dedupKey: filteredRow.dedupKey,
        status: filteredRow.status,
        signatureVerified: null,
        replayedFromDeliveryId: source.id,
        payloadSummary: filteredRow.payloadSummary,
        rawPayload: filteredRow.rawPayloadRedacted,
        headers: filteredRow.headersRedacted,
        sessionId: null,
        errorMessage: null,
        receivedAt: filteredRow.receivedAt,
      });

      await this.safeRecordReplayAudit({
        actor,
        trigger,
        sourceDeliveryId: source.id,
        replayedDeliveryId: filteredRow.id,
        payloadSource,
        status: "filtered",
        sessionId: null,
        executionId: null,
        bypassMatchRules,
        bypassCoalesce,
        reason,
      });

      return this.buildReplayResponse(filteredRow, payloadSource, {
        steered: false,
        executionId: null,
        renderedPrompt: null,
      });
    }

    // ② 可选风暴合并检查（人工重放默认跳过，显式传 bypassCoalesce=false 时启用）
    if (!bypassCoalesce && trigger.coalesceWindowSec > 0 && dedupKey) {
      const recent = await this.findRecentCoalesceHit(
        trigger.id,
        dedupKey,
        trigger.coalesceWindowSec,
      );
      if (recent) {
        const coalescedRow = await this.insertReplayDeliveryRow({
          triggerId: trigger.id,
          deliveryId: replayDeliveryId,
          dedupKey,
          status: "coalesced",
          payloadSummary,
          rawPayloadRedacted: replayPayload,
          headersRedacted,
          signatureVerified: null,
          replayedFromDeliveryId: source.id,
          sessionId: recent.sessionId ?? null,
          errorMessage: null,
        });

        this.publishDeliveryEvent({
          eventType: "replay",
          deliveryRecordId: coalescedRow.id,
          triggerId: trigger.id,
          triggerName: trigger.name,
          sourceType: trigger.sourceType,
          deliveryId: coalescedRow.deliveryId,
          dedupKey: coalescedRow.dedupKey,
          status: coalescedRow.status,
          signatureVerified: null,
          replayedFromDeliveryId: source.id,
          payloadSummary: coalescedRow.payloadSummary,
          rawPayload: coalescedRow.rawPayloadRedacted,
          headers: coalescedRow.headersRedacted,
          sessionId: coalescedRow.sessionId,
          errorMessage: null,
          receivedAt: coalescedRow.receivedAt,
        });

        await this.safeRecordReplayAudit({
          actor,
          trigger,
          sourceDeliveryId: source.id,
          replayedDeliveryId: coalescedRow.id,
          payloadSource,
          status: "coalesced",
          sessionId: coalescedRow.sessionId,
          executionId: null,
          bypassMatchRules,
          bypassCoalesce,
          reason,
        });

        return this.buildReplayResponse(coalescedRow, payloadSource, {
          steered: false,
          executionId: null,
          renderedPrompt: null,
        });
      }
    }

    // ③ 活跃会话线索查找 + 渲染提示词 + 落库新投递行
    const activeSessionIdHint =
      trigger.sessionStrategy === "reuse_active_steer"
        ? await this.findActiveSessionIdHint(trigger.id, dedupKey)
        : null;

    const renderedPrompt = renderTriggerPrompt(
      trigger.promptTemplate,
      replayPayload,
    );

    const createdRow = await this.insertReplayDeliveryRow({
      triggerId: trigger.id,
      deliveryId: replayDeliveryId,
      dedupKey,
      status: "accepted",
      payloadSummary,
      rawPayloadRedacted: replayPayload,
      headersRedacted,
      signatureVerified: null,
      replayedFromDeliveryId: source.id,
      sessionId: null,
      errorMessage: null,
    });

    // ④ 派发（优先已显式注入端口，其次自动复用 InboundTriggersService 挂接端口）
    const port = this.getDispatchPort();
    let finalRow = createdRow;
    let steered = false;
    let executionId: string | null = null;

    if (port) {
      try {
        const dispatchResult = await port.dispatch({
          triggerId: trigger.id,
          triggerName: trigger.name,
          projectId: trigger.projectId ?? null,
          sourceType: trigger.sourceType,
          targetKind: trigger.targetKind,
          targetId: trigger.targetId,
          sessionStrategy: trigger.sessionStrategy,
          deliveryRecordId: createdRow.id,
          deliveryId: createdRow.deliveryId,
          dedupKey,
          activeSessionIdHint,
          renderedPrompt,
          payloadSummary,
          payload: replayPayload,
          createdBy:
            Number.isInteger(actor.id) && actor.id > 0
              ? actor.id
              : trigger.createdBy,
        });

        const resolvedSessionId = dispatchResult?.sessionId ?? null;
        executionId = dispatchResult?.executionId ?? null;
        steered = Boolean(dispatchResult?.steered);

        await this.updateDeliveryOutcome(createdRow.id, {
          status: "dispatched",
          sessionId: resolvedSessionId,
          errorMessage: null,
        });
        finalRow = {
          ...createdRow,
          status: "dispatched",
          sessionId: resolvedSessionId,
          errorMessage: null,
        };
      } catch (err: unknown) {
        const errorMessage = redactInlineSecrets(
          err instanceof Error ? err.message : String(err),
        ).slice(0, MAX_ERROR_MESSAGE_LENGTH);
        this.logger.warn(
          `Inbound trigger replay dispatch failed: triggerId=${trigger.id} sourceDeliveryId=${source.id} replayedDeliveryId=${createdRow.id} — ${errorMessage}`,
        );
        await this.updateDeliveryOutcome(createdRow.id, {
          status: "failed",
          sessionId: null,
          errorMessage,
        });
        finalRow = {
          ...createdRow,
          status: "failed",
          sessionId: null,
          errorMessage,
        };
      }
    }

    // ⑤ 发布脱敏实时事件 + 审计留痕
    this.publishDeliveryEvent({
      eventType: "replay",
      deliveryRecordId: finalRow.id,
      triggerId: trigger.id,
      triggerName: trigger.name,
      sourceType: trigger.sourceType,
      deliveryId: finalRow.deliveryId,
      dedupKey: finalRow.dedupKey,
      status: finalRow.status,
      signatureVerified: null,
      replayedFromDeliveryId: source.id,
      payloadSummary: finalRow.payloadSummary,
      rawPayload: finalRow.rawPayloadRedacted,
      headers: finalRow.headersRedacted,
      sessionId: finalRow.sessionId,
      errorMessage: finalRow.errorMessage,
      receivedAt: finalRow.receivedAt,
    });

    await this.safeRecordReplayAudit({
      actor,
      trigger,
      sourceDeliveryId: source.id,
      replayedDeliveryId: finalRow.id,
      payloadSource,
      status: finalRow.status,
      sessionId: finalRow.sessionId,
      executionId,
      bypassMatchRules,
      bypassCoalesce,
      reason,
      errorMessage: finalRow.errorMessage,
    });

    return this.buildReplayResponse(finalRow, payloadSource, {
      steered,
      executionId,
      renderedPrompt,
    });
  }

  // ── 内部存储读写（兼容 PG 迁移 413 扩展列与内存仓储单测替身） ─────────────

  private async loadDeliveryRow(
    triggerId: string,
    deliveryId: string,
  ): Promise<DeliveryRowRecord | null> {
    if (this.dataSource && typeof this.dataSource.query === "function") {
      const rows = (await this.dataSource.query(
        `SELECT
          "id",
          "trigger_id",
          "delivery_id",
          "dedup_key",
          "status",
          "payload_summary",
          "raw_payload_redacted",
          "headers_redacted",
          "signature_verified",
          "replayed_from_delivery_id",
          "session_id",
          "error_message",
          "received_at"
        FROM "agent_inbound_trigger_deliveries"
        WHERE "id" = $1 AND "trigger_id" = $2
        LIMIT 1`,
        [deliveryId, triggerId],
      )) as RawDeliverySqlRow[];

      const first = Array.isArray(rows) ? rows[0] : undefined;
      return first ? this.mapSqlRow(first) : null;
    }

    const entity = await this.deliveryRepo.findOne({
      where: { id: deliveryId, triggerId },
    });
    if (!entity) return null;
    return this.mapEntityRow(entity);
  }

  private async insertReplayDeliveryRow(input: {
    triggerId: string;
    deliveryId: string | null;
    dedupKey: string | null;
    status: InboundTriggerDeliveryStatus;
    payloadSummary: Record<string, unknown>;
    rawPayloadRedacted: unknown | null;
    headersRedacted: Record<string, string> | null;
    signatureVerified: boolean | null;
    replayedFromDeliveryId: string;
    sessionId: string | null;
    errorMessage: string | null;
  }): Promise<DeliveryRowRecord> {
    if (this.dataSource && typeof this.dataSource.query === "function") {
      const rows = (await this.dataSource.query(
        `INSERT INTO "agent_inbound_trigger_deliveries" (
          "trigger_id",
          "delivery_id",
          "dedup_key",
          "status",
          "payload_summary",
          "raw_payload_redacted",
          "headers_redacted",
          "signature_verified",
          "replayed_from_delivery_id",
          "session_id",
          "error_message"
        )
        VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9, $10, $11)
        RETURNING
          "id",
          "trigger_id",
          "delivery_id",
          "dedup_key",
          "status",
          "payload_summary",
          "raw_payload_redacted",
          "headers_redacted",
          "signature_verified",
          "replayed_from_delivery_id",
          "session_id",
          "error_message",
          "received_at"`,
        [
          input.triggerId,
          input.deliveryId,
          input.dedupKey,
          input.status,
          JSON.stringify(input.payloadSummary),
          input.rawPayloadRedacted === null ||
          input.rawPayloadRedacted === undefined
            ? null
            : JSON.stringify(input.rawPayloadRedacted),
          input.headersRedacted === null
            ? null
            : JSON.stringify(input.headersRedacted),
          input.signatureVerified,
          input.replayedFromDeliveryId,
          input.sessionId,
          input.errorMessage,
        ],
      )) as RawDeliverySqlRow[];

      const inserted = Array.isArray(rows) ? rows[0] : undefined;
      if (!inserted) {
        throw new Error("Failed to persist replayed inbound trigger delivery");
      }
      return this.mapSqlRow(inserted);
    }

    const created = this.deliveryRepo.create({
      triggerId: input.triggerId,
      deliveryId: input.deliveryId,
      dedupKey: input.dedupKey,
      status: input.status,
      payloadSummary: input.payloadSummary,
      sessionId: input.sessionId,
      errorMessage: input.errorMessage,
    });
    const extended = created as InboundTriggerDelivery & {
      rawPayloadRedacted?: unknown | null;
      headersRedacted?: Record<string, string> | null;
      signatureVerified?: boolean | null;
      replayedFromDeliveryId?: string | null;
    };
    extended.rawPayloadRedacted = input.rawPayloadRedacted;
    extended.headersRedacted = input.headersRedacted;
    extended.signatureVerified = input.signatureVerified;
    extended.replayedFromDeliveryId = input.replayedFromDeliveryId;

    const saved = await this.deliveryRepo.save(extended);
    return this.mapEntityRow(saved);
  }

  private async updateDeliveryOutcome(
    id: string,
    patch: {
      status: InboundTriggerDeliveryStatus;
      sessionId: string | null;
      errorMessage: string | null;
    },
  ): Promise<void> {
    if (this.dataSource && typeof this.dataSource.query === "function") {
      await this.dataSource.query(
        `UPDATE "agent_inbound_trigger_deliveries"
         SET "status" = $2, "session_id" = $3, "error_message" = $4
         WHERE "id" = $1`,
        [id, patch.status, patch.sessionId, patch.errorMessage],
      );
      return;
    }
    await this.deliveryRepo.update(
      { id },
      {
        status: patch.status,
        sessionId: patch.sessionId,
        errorMessage: patch.errorMessage,
      },
    );
  }

  private async findRecentCoalesceHit(
    triggerId: string,
    dedupKey: string,
    windowSec: number,
  ): Promise<{ sessionId: string | null } | null> {
    const cutoff = new Date(Date.now() - windowSec * 1000);
    const row = await this.deliveryRepo
      .createQueryBuilder("d")
      .where("d.triggerId = :triggerId", { triggerId })
      .andWhere("d.dedupKey = :dedupKey", { dedupKey })
      .andWhere("d.receivedAt >= :cutoff", { cutoff })
      .andWhere("d.status IN (:...statuses)", {
        statuses: ["accepted", "dispatched", "coalesced"],
      })
      .orderBy("d.receivedAt", "DESC")
      .limit(1)
      .getOne();
    return row ? { sessionId: row.sessionId ?? null } : null;
  }

  private async findActiveSessionIdHint(
    triggerId: string,
    dedupKey: string | null,
  ): Promise<string | null> {
    const cutoff = new Date(
      Date.now() - INBOUND_TRIGGER_ACTIVE_SESSION_LOOKBACK_MS,
    );
    const qb = this.deliveryRepo
      .createQueryBuilder("d")
      .where("d.triggerId = :triggerId", { triggerId })
      .andWhere("d.sessionId IS NOT NULL")
      .andWhere("d.receivedAt >= :cutoff", { cutoff })
      .andWhere("d.status IN (:...statuses)", {
        statuses: ["dispatched", "accepted"],
      })
      .orderBy("d.receivedAt", "DESC")
      .limit(1);

    if (dedupKey) {
      qb.andWhere("d.dedupKey = :dedupKey", { dedupKey });
    }

    const row = await qb.getOne();
    return row?.sessionId ?? null;
  }

  private mapSqlRow(row: RawDeliverySqlRow): DeliveryRowRecord {
    const parsedSummary = parseMaybeJson(row.payload_summary);
    const parsedHeaders = parseMaybeJson(row.headers_redacted);
    return {
      id: row.id,
      triggerId: row.trigger_id,
      deliveryId: row.delivery_id ?? null,
      dedupKey: row.dedup_key ?? null,
      status: row.status,
      payloadSummary:
        parsedSummary &&
        typeof parsedSummary === "object" &&
        !Array.isArray(parsedSummary)
          ? (parsedSummary as Record<string, unknown>)
          : {},
      rawPayloadRedacted:
        row.raw_payload_redacted === undefined ||
        row.raw_payload_redacted === null
          ? null
          : parseMaybeJson(row.raw_payload_redacted),
      headersRedacted:
        parsedHeaders &&
        typeof parsedHeaders === "object" &&
        !Array.isArray(parsedHeaders)
          ? redactHeaders(parsedHeaders as Record<string, unknown>)
          : null,
      signatureVerified:
        typeof row.signature_verified === "boolean"
          ? row.signature_verified
          : null,
      replayedFromDeliveryId: row.replayed_from_delivery_id ?? null,
      sessionId: row.session_id ?? null,
      errorMessage: row.error_message ?? null,
      receivedAt: toIsoString(row.received_at),
    };
  }

  private mapEntityRow(entity: InboundTriggerDelivery): DeliveryRowRecord {
    const extended = entity as InboundTriggerDelivery & {
      rawPayloadRedacted?: unknown;
      raw_payload_redacted?: unknown;
      headersRedacted?: Record<string, unknown> | null;
      headers_redacted?: Record<string, unknown> | null;
      signatureVerified?: boolean | null;
      signature_verified?: boolean | null;
      replayedFromDeliveryId?: string | null;
      replayed_from_delivery_id?: string | null;
    };
    const rawPayload =
      extended.rawPayloadRedacted !== undefined
        ? extended.rawPayloadRedacted
        : (extended.raw_payload_redacted ?? null);
    const rawHeaders =
      extended.headersRedacted !== undefined
        ? extended.headersRedacted
        : (extended.headers_redacted ?? null);
    const signatureVerified =
      extended.signatureVerified !== undefined
        ? extended.signatureVerified
        : (extended.signature_verified ?? null);
    const replayedFromDeliveryId =
      extended.replayedFromDeliveryId !== undefined
        ? extended.replayedFromDeliveryId
        : (extended.replayed_from_delivery_id ?? null);

    return {
      id: entity.id,
      triggerId: entity.triggerId,
      deliveryId: entity.deliveryId ?? null,
      dedupKey: entity.dedupKey ?? null,
      status: entity.status,
      payloadSummary: entity.payloadSummary ?? {},
      rawPayloadRedacted: rawPayload ?? null,
      headersRedacted: redactHeaders(rawHeaders),
      signatureVerified:
        typeof signatureVerified === "boolean" ? signatureVerified : null,
      replayedFromDeliveryId: replayedFromDeliveryId ?? null,
      sessionId: entity.sessionId ?? null,
      errorMessage: entity.errorMessage ?? null,
      receivedAt: toIsoString(entity.receivedAt),
    };
  }

  private buildReplayResponse(
    row: DeliveryRowRecord,
    payloadSource: InboundTriggerReplayPayloadSource,
    extra: {
      steered: boolean;
      executionId: string | null;
      renderedPrompt: string | null;
    },
  ): InboundTriggerReplayResponseDto {
    return {
      deliveryRecordId: row.id,
      replayedFromDeliveryId: row.replayedFromDeliveryId ?? "",
      triggerId: row.triggerId,
      deliveryId: row.deliveryId,
      dedupKey: row.dedupKey,
      status: row.status,
      payloadSource,
      signatureVerified: row.signatureVerified,
      payloadSummary: row.payloadSummary,
      rawPayloadRedacted: row.rawPayloadRedacted,
      headersRedacted: row.headersRedacted,
      sessionId: row.sessionId,
      steered: extra.steered,
      executionId: extra.executionId,
      renderedPrompt: extra.renderedPrompt,
      errorMessage: row.errorMessage,
      receivedAt: row.receivedAt,
    };
  }

  private async safeRecordReplayAudit(input: {
    actor: InboundTriggerReplayActor;
    trigger: InboundTrigger;
    sourceDeliveryId: string;
    replayedDeliveryId: string;
    payloadSource: InboundTriggerReplayPayloadSource;
    status: InboundTriggerDeliveryStatus;
    sessionId: string | null;
    executionId: string | null;
    bypassMatchRules: boolean;
    bypassCoalesce: boolean;
    reason?: string;
    errorMessage?: string | null;
  }): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.log({
        userId: input.actor.id,
        username: input.actor.username,
        action: "inbound_trigger.delivery.replay",
        resource: "inbound_trigger",
        resourceId: input.trigger.id,
        ip: input.actor.ip ?? undefined,
        result: input.status === "failed" ? "failure" : "success",
        detail: {
          triggerId: input.trigger.id,
          triggerName: input.trigger.name,
          sourceDeliveryId: input.sourceDeliveryId,
          replayedDeliveryId: input.replayedDeliveryId,
          payloadSource: input.payloadSource,
          status: input.status,
          sessionId: input.sessionId,
          executionId: input.executionId,
          bypassMatchRules: input.bypassMatchRules,
          bypassCoalesce: input.bypassCoalesce,
          ...(input.reason ? { reason: input.reason } : {}),
          ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to record inbound trigger replay audit log: triggerId=${input.trigger.id} sourceDeliveryId=${input.sourceDeliveryId} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
