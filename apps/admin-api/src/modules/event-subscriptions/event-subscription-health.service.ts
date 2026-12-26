import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { MoreThan, Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { EventSubscription } from "./entities/event-subscription.entity";
import { EventOutbox } from "./entities/event-outbox.entity";
import { EventSubscriptionDeadLetter } from "./entities/event-subscription-dead-letter.entity";
import {
  subscriptionMatches,
  type OutboundEventEnvelope,
} from "./event-subscription.util";
import {
  EventSubscriptionHealthDetailResponseDto,
  EventSubscriptionHealthItemDto,
  EventSubscriptionHealthListResponseDto,
  EventSubscriptionHealthSampleDto,
  EventSubscriptionHealthStatus,
  EventSubscriptionHealthSummaryDto,
  ListEventSubscriptionHealthQueryDto,
} from "./dto/event-subscription-health.dto";

/** 单条错误摘要脱敏后的最大字符数。 */
export const MAX_HEALTH_ERROR_LENGTH = 300;
/** 单订阅详情返回的近期事件样本上限。 */
export const RECENT_HEALTH_SAMPLE_LIMIT = 10;
/** 统计窗口（24 小时）。 */
export const HEALTH_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 连续失败达到该阈值直接判定为 failing。 */
export const FAILING_CONSECUTIVE_FAILURE_THRESHOLD = 3;
/** 24 小时死信新增达到该阈值判定为 failing。 */
export const FAILING_DEAD_LETTER_24H_THRESHOLD = 3;
/** 24 小时成功率低于该百分比判定为 failing。 */
export const FAILING_SUCCESS_RATE_THRESHOLD = 50;
/** 24 小时成功率低于该百分比判定为 degraded。 */
export const DEGRADED_SUCCESS_RATE_THRESHOLD = 95;

const MAX_VISIBLE_SUBSCRIPTIONS = 500;
const MAX_FILTERED_OUTBOX_SCAN = 2000;
const MAX_FILTERED_OLDER_OUTBOX_SCAN = 100;
const MAX_SAMPLE_OUTBOX_UNFILTERED_SCAN = 20;
const MAX_SAMPLE_OUTBOX_FILTERED_SCAN = 100;

export interface SubscriptionHealthStatusInput {
  delivered24h: number;
  failed24h: number;
  pendingCount: number;
  retryingCount: number;
  consecutiveFailures: number;
  successRate24h: number | null;
}

interface OutboxAggregateBucket {
  pendingCount: number;
  retryingCount: number;
  delivered24h: number;
  lastDeliveredAt: Date | null;
}

interface DeadLetterAggregateBucket {
  deadLetterCount: number;
  failed24h: number;
  lastDeadLetterAt: Date | null;
  latestError: string | null;
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function maxDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

function toNonNegInt(value: string | number | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function extractDeliveryId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const deliveryId = (payload as Record<string, unknown>).deliveryId;
  return typeof deliveryId === "string" && deliveryId.trim().length > 0
    ? deliveryId.trim().slice(0, 64)
    : null;
}

/**
 * 脱敏并截断错误摘要（≤ 300 字符）。
 * 先走全仓唯一脱敏实现 `sanitizeSecrets`（保留多行 PEM/env 规则），再压成单行并截断。
 */
export function sanitizeHealthError(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const redacted = sanitizeSecrets(trimmed);
  const compact = redacted.replace(/[\r\n\t]+/g, " ").trim();
  if (!compact) return null;
  return compact.length > MAX_HEALTH_ERROR_LENGTH
    ? compact.slice(0, MAX_HEALTH_ERROR_LENGTH)
    : compact;
}

/**
 * 计算 24 小时投递成功率（0–100，保留至多两位小数；无样本返回 null）。
 */
export function computeSuccessRate24h(
  delivered24h: number,
  failed24h: number,
): number | null {
  const total = delivered24h + failed24h;
  if (total <= 0) return null;
  return Math.round((delivered24h / total) * 10_000) / 100;
}

/**
 * 订阅健康状态判定（纯函数，口径固定）：
 * - `idle`：24h 无投递与死信样本、无在途积压且当前连续失败为 0；
 * - `failing`：连续失败 ≥ 3，或 24h 新增死信 ≥ 3，或 24h 成功率 < 50%；
 * - `degraded`：存在在途重试（retryingCount > 0），或 24h 成功率 < 95%，或 24h 有新增死信，或存在未恢复连续失败（1–2 次）；
 * - `healthy`：其余情况。
 */
export function classifySubscriptionHealthStatus(
  input: SubscriptionHealthStatusInput,
): EventSubscriptionHealthStatus {
  const total24h = input.delivered24h + input.failed24h;
  if (
    total24h === 0 &&
    input.pendingCount === 0 &&
    input.consecutiveFailures === 0
  ) {
    return "idle";
  }
  if (
    input.consecutiveFailures >= FAILING_CONSECUTIVE_FAILURE_THRESHOLD ||
    input.failed24h >= FAILING_DEAD_LETTER_24H_THRESHOLD ||
    (input.successRate24h !== null &&
      input.successRate24h < FAILING_SUCCESS_RATE_THRESHOLD)
  ) {
    return "failing";
  }
  if (
    input.retryingCount > 0 ||
    input.failed24h > 0 ||
    input.consecutiveFailures > 0 ||
    (input.successRate24h !== null &&
      input.successRate24h < DEGRADED_SUCCESS_RATE_THRESHOLD)
  ) {
    return "degraded";
  }
  return "healthy";
}

/** 汇总可见订阅健康列表的全局摘要。 */
export function buildHealthSummary(
  items: readonly EventSubscriptionHealthItemDto[],
): EventSubscriptionHealthSummaryDto {
  let enabledSubscriptions = 0;
  let healthyCount = 0;
  let degradedCount = 0;
  let failingCount = 0;
  let idleCount = 0;
  let totalPendingCount = 0;
  let totalRetryingCount = 0;
  let totalDeadLetterCount = 0;

  for (const item of items) {
    if (item.enabled) enabledSubscriptions += 1;
    if (item.status === "healthy") healthyCount += 1;
    else if (item.status === "degraded") degradedCount += 1;
    else if (item.status === "failing") failingCount += 1;
    else idleCount += 1;
    totalPendingCount += item.pendingCount;
    totalRetryingCount += item.retryingCount;
    totalDeadLetterCount += item.deadLetterCount;
  }

  return {
    totalSubscriptions: items.length,
    enabledSubscriptions,
    healthyCount,
    degradedCount,
    failingCount,
    idleCount,
    totalPendingCount,
    totalRetryingCount,
    totalDeadLetterCount,
  };
}

/**
 * 事件订阅投递健康、24 小时成功率与在途积压读面协作者。
 *
 * 权限口径：
 * - 管理员可查看全部订阅（支持按 enabled / eventType / status 筛选）；
 * - 普通用户仅可查看本人拥有的订阅（`userId = user.id`）；
 * - 单订阅详情跨人/系统级访问抛 `EVENT_SUBSCRIPTION_NOT_OWNER`（403），
 *   不存在抛 `EVENT_SUBSCRIPTION_NOT_FOUND`（404），与既有 controller 保持一致。
 *
 * 凭据防线：本服务全程不 `addSelect("sub.secret")`，`EventSubscription.secret`
 * （`select: false`）绝不进入查询与内存；错误信息统一走 `sanitizeSecrets` 脱敏截断。
 */
@Injectable()
export class EventSubscriptionHealthService {
  constructor(
    @InjectRepository(EventSubscription)
    private readonly subRepo: Repository<EventSubscription>,
    @InjectRepository(EventOutbox)
    private readonly outboxRepo: Repository<EventOutbox>,
    @InjectRepository(EventSubscriptionDeadLetter)
    private readonly deadLetterRepo: Repository<EventSubscriptionDeadLetter>,
  ) {}

  private isAdmin(user: AuthUser): boolean {
    return user.role === "admin";
  }

  private assertCanRead(sub: EventSubscription, user: AuthUser): void {
    if (this.isAdmin(user)) return;
    if (sub.userId !== null && sub.userId === user.id) return;
    throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_NOT_OWNER);
  }

  async getHealthList(
    user: AuthUser,
    query?: ListEventSubscriptionHealthQueryDto,
    now: Date = new Date(),
  ): Promise<EventSubscriptionHealthListResponseDto> {
    const enabledFilter =
      query?.enabled !== undefined ? { enabled: query.enabled } : {};
    const where = this.isAdmin(user)
      ? enabledFilter
      : { userId: user.id, ...enabledFilter };

    let subs = await this.subRepo.find({
      where,
      order: { createdAt: "DESC" },
      take: MAX_VISIBLE_SUBSCRIPTIONS,
    });

    if (query?.eventType) {
      const targetEventType = query.eventType;
      subs = subs.filter(
        (s) =>
          Array.isArray(s.eventTypes) && s.eventTypes.includes(targetEventType),
      );
    }

    const allItems = await this.buildHealthItems(subs, now);
    const summary = buildHealthSummary(allItems);
    const items = query?.status
      ? allItems.filter((item) => item.status === query.status)
      : allItems;

    return { summary, items };
  }

  async getSubscriptionHealth(
    id: string,
    user: AuthUser,
    now: Date = new Date(),
  ): Promise<EventSubscriptionHealthDetailResponseDto> {
    const sub = await this.subRepo.findOne({ where: { id } });
    if (!sub) {
      throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_NOT_FOUND, { id });
    }
    this.assertCanRead(sub, user);

    const [items, recentEvents] = await Promise.all([
      this.buildHealthItems([sub], now),
      this.loadRecentSamples(sub),
    ]);
    return {
      ...items[0],
      recentEvents,
    };
  }

  private async buildHealthItems(
    subs: readonly EventSubscription[],
    now: Date,
  ): Promise<EventSubscriptionHealthItemDto[]> {
    if (subs.length === 0) return [];
    const since24h = new Date(now.getTime() - HEALTH_WINDOW_MS);
    const subscriptionIds = subs.map((s) => s.id);

    const [deadLetterMap, outboxMap] = await Promise.all([
      this.aggregateDeadLetters(subscriptionIds, since24h),
      this.aggregateOutbox(subs, since24h),
    ]);

    const items: EventSubscriptionHealthItemDto[] = [];
    for (const sub of subs) {
      const dl = deadLetterMap.get(sub.id) ?? {
        deadLetterCount: 0,
        failed24h: 0,
        lastDeadLetterAt: null,
        latestError: null,
      };
      const ob = outboxMap.get(sub.id) ?? {
        pendingCount: 0,
        retryingCount: 0,
        delivered24h: 0,
        lastDeliveredAt: null,
      };

      const pendingCount = sub.enabled ? ob.pendingCount : 0;
      const retryingCount = sub.enabled ? ob.retryingCount : 0;
      const delivered24h = ob.delivered24h;
      const failed24h = dl.failed24h;
      const successRate24h = computeSuccessRate24h(delivered24h, failed24h);

      const subLastFailureAt = toDate(sub.lastFailureAt);
      const lastFailedAt = maxDate(subLastFailureAt, dl.lastDeadLetterAt);
      const rawLastError = this.pickLatestError(
        sub.lastFailureError,
        subLastFailureAt,
        dl.latestError,
        dl.lastDeadLetterAt,
      );
      const lastError = sanitizeHealthError(rawLastError);

      const consecutiveFailures = await this.estimateConsecutiveFailures(
        sub,
        ob.lastDeliveredAt,
        dl,
      );

      const status = classifySubscriptionHealthStatus({
        delivered24h,
        failed24h,
        pendingCount,
        retryingCount,
        consecutiveFailures,
        successRate24h,
      });

      items.push({
        subscriptionId: sub.id,
        url: sub.url,
        enabled: sub.enabled,
        eventTypes: Array.isArray(sub.eventTypes) ? [...sub.eventTypes] : [],
        status,
        lastDeliveredAt: toIso(ob.lastDeliveredAt),
        lastFailedAt: toIso(lastFailedAt),
        lastError,
        pendingCount,
        retryingCount,
        deadLetterCount: dl.deadLetterCount,
        delivered24h,
        failed24h,
        successRate24h,
        consecutiveFailures,
      });
    }

    return items;
  }

  private pickLatestError(
    subError: string | null | undefined,
    subFailureAt: Date | null,
    dlError: string | null,
    dlAt: Date | null,
  ): string | null {
    const hasSubError =
      typeof subError === "string" && subError.trim().length > 0;
    const hasDlError = typeof dlError === "string" && dlError.trim().length > 0;
    if (hasSubError && !hasDlError) return subError;
    if (!hasSubError && hasDlError) return dlError;
    if (!hasSubError && !hasDlError) return null;
    if (subFailureAt && dlAt) {
      return subFailureAt.getTime() >= dlAt.getTime() ? subError : dlError;
    }
    if (subFailureAt && !dlAt) return subError;
    return dlError;
  }

  private async estimateConsecutiveFailures(
    sub: EventSubscription,
    lastDeliveredAt: Date | null,
    dl: DeadLetterAggregateBucket,
  ): Promise<number> {
    const recorded = toNonNegInt(sub.consecutiveFailures);
    if (recorded > 0) return recorded;
    if (!dl.lastDeadLetterAt || dl.deadLetterCount === 0) return 0;
    if (
      lastDeliveredAt &&
      lastDeliveredAt.getTime() >= dl.lastDeadLetterAt.getTime()
    ) {
      return 0;
    }
    if (!lastDeliveredAt) {
      return dl.failed24h > 0 ? dl.failed24h : 0;
    }
    const sinceLastDelivery = await this.deadLetterRepo.count({
      where: {
        subscriptionId: sub.id,
        createdAt: MoreThan(lastDeliveredAt),
      },
    });
    return toNonNegInt(sinceLastDelivery);
  }

  private async aggregateDeadLetters(
    subscriptionIds: readonly string[],
    since24h: Date,
  ): Promise<Map<string, DeadLetterAggregateBucket>> {
    const result = new Map<string, DeadLetterAggregateBucket>();
    if (subscriptionIds.length === 0) return result;

    const [statsRows, latestRows] = await Promise.all([
      this.deadLetterRepo
        .createQueryBuilder("dl")
        .select("dl.subscriptionId", "subscriptionId")
        .addSelect("COUNT(*)", "deadLetterCount")
        .addSelect(
          'SUM(CASE WHEN "dl"."createdAt" >= :since24h THEN 1 ELSE 0 END)',
          "failed24h",
        )
        .addSelect('MAX("dl"."createdAt")', "lastDeadLetterAt")
        .where("dl.subscriptionId IN (:...subscriptionIds)", {
          subscriptionIds: [...subscriptionIds],
        })
        .setParameter("since24h", since24h)
        .groupBy("dl.subscriptionId")
        .getRawMany<{
          subscriptionId: string;
          deadLetterCount: string | number;
          failed24h: string | number;
          lastDeadLetterAt: Date | string | null;
        }>(),
      this.deadLetterRepo
        .createQueryBuilder("dl")
        .select("dl.subscriptionId", "subscriptionId")
        .addSelect("dl.error", "error")
        .distinctOn(["dl.subscriptionId"])
        .where("dl.subscriptionId IN (:...subscriptionIds)", {
          subscriptionIds: [...subscriptionIds],
        })
        .orderBy("dl.subscriptionId", "ASC")
        .addOrderBy("dl.createdAt", "DESC")
        .addOrderBy("dl.id", "DESC")
        .getRawMany<{
          subscriptionId: string;
          error: string | null;
        }>(),
    ]);

    const latestErrorBySub = new Map<string, string | null>();
    for (const row of latestRows) {
      latestErrorBySub.set(row.subscriptionId, row.error ?? null);
    }

    for (const row of statsRows) {
      result.set(row.subscriptionId, {
        deadLetterCount: toNonNegInt(row.deadLetterCount),
        failed24h: toNonNegInt(row.failed24h),
        lastDeadLetterAt: toDate(row.lastDeadLetterAt),
        latestError: latestErrorBySub.get(row.subscriptionId) ?? null,
      });
    }
    return result;
  }

  private async aggregateOutbox(
    subs: readonly EventSubscription[],
    since24h: Date,
  ): Promise<Map<string, OutboxAggregateBucket>> {
    const result = new Map<string, OutboxAggregateBucket>();
    const unfilteredSubs: EventSubscription[] = [];
    const filteredSubs: EventSubscription[] = [];

    for (const sub of subs) {
      if (sub.filter !== null && sub.filter !== undefined) {
        filteredSubs.push(sub);
      } else {
        unfilteredSubs.push(sub);
      }
    }

    await Promise.all([
      this.aggregateUnfilteredOutbox(unfilteredSubs, since24h, result),
      this.aggregateFilteredOutbox(filteredSubs, since24h, result),
    ]);

    return result;
  }

  private async aggregateUnfilteredOutbox(
    subs: readonly EventSubscription[],
    since24h: Date,
    out: Map<string, OutboxAggregateBucket>,
  ): Promise<void> {
    if (subs.length === 0) return;
    const eventTypes = [
      ...new Set(
        subs.flatMap((s) => (Array.isArray(s.eventTypes) ? s.eventTypes : [])),
      ),
    ];
    if (eventTypes.length === 0) return;

    const [pendingRows, dispatchedRows] = await Promise.all([
      this.outboxRepo
        .createQueryBuilder("ob")
        .select("ob.eventType", "eventType")
        .addSelect("COUNT(*)", "pendingCount")
        .addSelect(
          'SUM(CASE WHEN "ob"."attempts" >= 1 THEN 1 ELSE 0 END)',
          "retryingCount",
        )
        .where("ob.dispatchedAt IS NULL")
        .andWhere("ob.deadLettered = false")
        .andWhere("ob.eventType IN (:...eventTypes)", { eventTypes })
        .groupBy("ob.eventType")
        .getRawMany<{
          eventType: string;
          pendingCount: string | number;
          retryingCount: string | number;
        }>(),
      this.outboxRepo
        .createQueryBuilder("ob")
        .select("ob.eventType", "eventType")
        .addSelect(
          'SUM(CASE WHEN "ob"."dispatchedAt" >= :since24h THEN 1 ELSE 0 END)',
          "delivered24h",
        )
        .addSelect('MAX("ob"."dispatchedAt")', "lastDeliveredAt")
        .where("ob.dispatchedAt IS NOT NULL")
        .andWhere("ob.eventType IN (:...eventTypes)", { eventTypes })
        .setParameter("since24h", since24h)
        .groupBy("ob.eventType")
        .getRawMany<{
          eventType: string;
          delivered24h: string | number;
          lastDeliveredAt: Date | string | null;
        }>(),
    ]);

    const pendingByType = new Map<
      string,
      { pendingCount: number; retryingCount: number }
    >();
    for (const row of pendingRows) {
      pendingByType.set(row.eventType, {
        pendingCount: toNonNegInt(row.pendingCount),
        retryingCount: toNonNegInt(row.retryingCount),
      });
    }

    const dispatchedByType = new Map<
      string,
      { delivered24h: number; lastDeliveredAt: Date | null }
    >();
    for (const row of dispatchedRows) {
      dispatchedByType.set(row.eventType, {
        delivered24h: toNonNegInt(row.delivered24h),
        lastDeliveredAt: toDate(row.lastDeliveredAt),
      });
    }

    for (const sub of subs) {
      const uniqueTypes = new Set(
        Array.isArray(sub.eventTypes) ? sub.eventTypes : [],
      );
      let pendingCount = 0;
      let retryingCount = 0;
      let delivered24h = 0;
      let lastDeliveredAt: Date | null = null;

      for (const eventType of uniqueTypes) {
        const p = pendingByType.get(eventType);
        if (p) {
          pendingCount += p.pendingCount;
          retryingCount += p.retryingCount;
        }
        const d = dispatchedByType.get(eventType);
        if (d) {
          delivered24h += d.delivered24h;
          lastDeliveredAt = maxDate(lastDeliveredAt, d.lastDeliveredAt);
        }
      }

      out.set(sub.id, {
        pendingCount,
        retryingCount,
        delivered24h,
        lastDeliveredAt,
      });
    }
  }

  private async aggregateFilteredOutbox(
    subs: readonly EventSubscription[],
    since24h: Date,
    out: Map<string, OutboxAggregateBucket>,
  ): Promise<void> {
    if (subs.length === 0) return;
    const eventTypes = [
      ...new Set(
        subs.flatMap((s) => (Array.isArray(s.eventTypes) ? s.eventTypes : [])),
      ),
    ];
    if (eventTypes.length === 0) return;

    const [pendingRows, dispatched24hRows] = await Promise.all([
      this.outboxRepo
        .createQueryBuilder("ob")
        .where("ob.dispatchedAt IS NULL")
        .andWhere("ob.deadLettered = false")
        .andWhere("ob.eventType IN (:...eventTypes)", { eventTypes })
        .orderBy("ob.createdAt", "DESC")
        .take(MAX_FILTERED_OUTBOX_SCAN)
        .getMany(),
      this.outboxRepo
        .createQueryBuilder("ob")
        .where("ob.dispatchedAt IS NOT NULL")
        .andWhere("ob.dispatchedAt >= :since24h", { since24h })
        .andWhere("ob.eventType IN (:...eventTypes)", { eventTypes })
        .orderBy("ob.dispatchedAt", "DESC")
        .take(MAX_FILTERED_OUTBOX_SCAN)
        .getMany(),
    ]);

    const missingLastDeliveredSubs: EventSubscription[] = [];

    for (const sub of subs) {
      let pendingCount = 0;
      let retryingCount = 0;
      let delivered24h = 0;
      let lastDeliveredAt: Date | null = null;

      if (sub.enabled) {
        for (const row of pendingRows) {
          if (
            subscriptionMatches(
              sub.eventTypes,
              row.eventType,
              sub.filter,
              row.payload as unknown as OutboundEventEnvelope,
            )
          ) {
            pendingCount += 1;
            if (row.attempts >= 1) retryingCount += 1;
          }
        }
      }

      for (const row of dispatched24hRows) {
        if (
          subscriptionMatches(
            sub.eventTypes,
            row.eventType,
            sub.filter,
            row.payload as unknown as OutboundEventEnvelope,
          )
        ) {
          delivered24h += 1;
          lastDeliveredAt = maxDate(lastDeliveredAt, toDate(row.dispatchedAt));
        }
      }

      if (!lastDeliveredAt) {
        missingLastDeliveredSubs.push(sub);
      }

      out.set(sub.id, {
        pendingCount,
        retryingCount,
        delivered24h,
        lastDeliveredAt,
      });
    }

    if (missingLastDeliveredSubs.length > 0) {
      const olderEventTypes = [
        ...new Set(
          missingLastDeliveredSubs.flatMap((s) =>
            Array.isArray(s.eventTypes) ? s.eventTypes : [],
          ),
        ),
      ];
      if (olderEventTypes.length > 0) {
        const olderDispatchedRows = await this.outboxRepo
          .createQueryBuilder("ob")
          .where("ob.dispatchedAt IS NOT NULL")
          .andWhere("ob.dispatchedAt < :since24h", { since24h })
          .andWhere("ob.eventType IN (:...eventTypes)", {
            eventTypes: olderEventTypes,
          })
          .orderBy("ob.dispatchedAt", "DESC")
          .take(MAX_FILTERED_OLDER_OUTBOX_SCAN)
          .getMany();

        for (const sub of missingLastDeliveredSubs) {
          const bucket = out.get(sub.id);
          if (!bucket) continue;
          for (const row of olderDispatchedRows) {
            if (
              subscriptionMatches(
                sub.eventTypes,
                row.eventType,
                sub.filter,
                row.payload as unknown as OutboundEventEnvelope,
              )
            ) {
              bucket.lastDeliveredAt = toDate(row.dispatchedAt);
              break;
            }
          }
        }
      }
    }
  }

  private async loadRecentSamples(
    sub: EventSubscription,
  ): Promise<EventSubscriptionHealthSampleDto[]> {
    const eventTypes = Array.isArray(sub.eventTypes)
      ? [...new Set(sub.eventTypes)]
      : [];

    const deadLettersPromise = this.deadLetterRepo.find({
      where: { subscriptionId: sub.id },
      order: { createdAt: "DESC" },
      take: RECENT_HEALTH_SAMPLE_LIMIT,
    });

    const outboxPromise: Promise<EventOutbox[]> =
      eventTypes.length === 0
        ? Promise.resolve([])
        : (() => {
            const qb = this.outboxRepo
              .createQueryBuilder("ob")
              .where("ob.eventType IN (:...eventTypes)", { eventTypes })
              .andWhere("ob.deadLettered = false");
            if (!sub.enabled) {
              qb.andWhere("ob.dispatchedAt IS NOT NULL");
            }
            return qb
              .orderBy("ob.createdAt", "DESC")
              .addOrderBy("ob.id", "DESC")
              .take(
                sub.filter
                  ? MAX_SAMPLE_OUTBOX_FILTERED_SCAN
                  : MAX_SAMPLE_OUTBOX_UNFILTERED_SCAN,
              )
              .getMany();
          })();

    const [deadLetters, rawOutboxRows] = await Promise.all([
      deadLettersPromise,
      outboxPromise,
    ]);

    const samples: Array<{
      ts: number;
      dto: EventSubscriptionHealthSampleDto;
    }> = [];

    for (const dl of deadLetters) {
      const occurred = toDate(dl.createdAt) ?? new Date(0);
      samples.push({
        ts: occurred.getTime(),
        dto: {
          id: dl.id,
          source: "dead_letter",
          eventType: dl.eventType,
          eventId: extractDeliveryId(dl.payload),
          outcome: "dead_letter",
          attempts: toNonNegInt(dl.attempts),
          occurredAt: occurred.toISOString(),
          nextAttemptAt: null,
          error: sanitizeHealthError(dl.error),
        },
      });
    }

    let matchedOutboxCount = 0;
    for (const row of rawOutboxRows) {
      if (
        sub.filter !== null &&
        sub.filter !== undefined &&
        !subscriptionMatches(
          sub.eventTypes,
          row.eventType,
          sub.filter,
          row.payload as unknown as OutboundEventEnvelope,
        )
      ) {
        continue;
      }
      const dispatchedAt = toDate(row.dispatchedAt);
      const createdAt = toDate(row.createdAt) ?? new Date(0);
      const occurred = dispatchedAt ?? createdAt;
      const outcome =
        dispatchedAt !== null
          ? "delivered"
          : row.attempts >= 1
            ? "retrying"
            : "pending";
      const nextAttemptAt =
        dispatchedAt === null ? toIso(toDate(row.nextAttemptAt)) : null;

      samples.push({
        ts: occurred.getTime(),
        dto: {
          id: row.id,
          source: "outbox",
          eventType: row.eventType,
          eventId: row.eventId ?? null,
          outcome,
          attempts: toNonNegInt(row.attempts),
          occurredAt: occurred.toISOString(),
          nextAttemptAt,
          error: null,
        },
      });

      matchedOutboxCount += 1;
      if (matchedOutboxCount >= RECENT_HEALTH_SAMPLE_LIMIT) break;
    }

    samples.sort((a, b) => {
      if (b.ts !== a.ts) return b.ts - a.ts;
      return b.dto.id.localeCompare(a.dto.id);
    });

    return samples.slice(0, RECENT_HEALTH_SAMPLE_LIMIT).map((s) => s.dto);
  }
}
