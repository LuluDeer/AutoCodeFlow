import { client } from './client';

/**
 * W44-3 / UI-12：事件订阅投递健康、24h 成功率、在途积压与死信批量重放前端 API 封装。
 *
 * 与后端 `apps/admin-api/src/modules/event-subscriptions` 契约逐字段对齐：
 * - `GET /api/event-subscriptions/health?status=&enabled=&eventType=`
 * - `GET /api/event-subscriptions/:id/health`
 * - `POST /api/event-subscriptions/:id/dead-letters/replay-all`
 *
 * 注意：`client` 实例的 `baseURL` 已包含 `/api`，本模块统一使用相对路径。
 */

export const EVENT_SUBSCRIPTION_HEALTH_STATUSES = [
  'healthy',
  'degraded',
  'failing',
  'idle',
] as const;

export type EventSubscriptionHealthStatus =
  (typeof EVENT_SUBSCRIPTION_HEALTH_STATUSES)[number];

export const EVENT_SUBSCRIPTION_SAMPLE_OUTCOMES = [
  'delivered',
  'pending',
  'retrying',
  'dead_letter',
] as const;

export type EventSubscriptionSampleOutcome =
  (typeof EVENT_SUBSCRIPTION_SAMPLE_OUTCOMES)[number];

export type EventSubscriptionSampleSource = 'outbox' | 'dead_letter';

/** `GET /api/event-subscriptions/health` 查询参数。 */
export interface ListEventSubscriptionHealthParams {
  status?: EventSubscriptionHealthStatus;
  enabled?: boolean;
  eventType?: string;
}

/** 当前用户可见订阅列表的健康汇总摘要。 */
export interface EventSubscriptionHealthSummaryDto {
  totalSubscriptions: number;
  enabledSubscriptions: number;
  healthyCount: number;
  degradedCount: number;
  failingCount: number;
  idleCount: number;
  totalPendingCount: number;
  totalRetryingCount: number;
  totalDeadLetterCount: number;
}

/** 单条出站事件订阅的投递健康快照（不含明文 secret，错误摘要已脱敏）。 */
export interface EventSubscriptionHealthItemDto {
  subscriptionId: string;
  url: string;
  enabled: boolean;
  eventTypes: string[];
  status: EventSubscriptionHealthStatus;
  lastDeliveredAt: string | null;
  lastFailedAt: string | null;
  lastError: string | null;
  pendingCount: number;
  retryingCount: number;
  deadLetterCount: number;
  delivered24h: number;
  failed24h: number;
  successRate24h: number | null;
  consecutiveFailures: number;
}

/** `GET /api/event-subscriptions/health` 响应结构。 */
export interface EventSubscriptionHealthListResponseDto {
  summary: EventSubscriptionHealthSummaryDto;
  items: EventSubscriptionHealthItemDto[];
}

/** 单条订阅健康详情中的近期投递 / 死信事件样本。 */
export interface EventSubscriptionHealthSampleDto {
  id: string;
  source: EventSubscriptionSampleSource;
  eventType: string;
  eventId: string | null;
  outcome: EventSubscriptionSampleOutcome;
  attempts: number;
  occurredAt: string;
  nextAttemptAt: string | null;
  error: string | null;
}

/** `GET /api/event-subscriptions/:id/health` 响应结构（详情 + 最近 10 条样本）。 */
export interface EventSubscriptionHealthDetailResponseDto
  extends EventSubscriptionHealthItemDto {
  recentEvents: EventSubscriptionHealthSampleDto[];
}

/** `POST /api/event-subscriptions/:id/dead-letters/replay-all` 响应结构。 */
export interface ReplayAllDeadLettersResponseDto {
  attempted: number;
  succeeded: number;
  failed: number;
}

/**
 * 过滤掉 `undefined` 与空字符串查询参数，避免触发后端 `@IsIn` 校验返回 400。
 */
function buildHealthQueryParams(
  params?: ListEventSubscriptionHealthParams,
): Record<string, string | boolean> | undefined {
  if (!params) return undefined;
  const cleaned: Record<string, string | boolean> = {};
  if (params.status) {
    cleaned.status = params.status;
  }
  if (typeof params.enabled === 'boolean') {
    cleaned.enabled = params.enabled;
  }
  if (params.eventType && params.eventType.trim().length > 0) {
    cleaned.eventType = params.eventType.trim();
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

export const eventSubscriptionHealthApi = {
  /** 获取当前用户可见订阅的健康总览与逐订阅健康快照。 */
  list: (
    params?: ListEventSubscriptionHealthParams,
    signal?: AbortSignal,
  ): Promise<EventSubscriptionHealthListResponseDto> => {
    const queryParams = buildHealthQueryParams(params);
    if (queryParams || signal) {
      return client.get<EventSubscriptionHealthListResponseDto>(
        '/event-subscriptions/health',
        {
          ...(queryParams ? { params: queryParams } : {}),
          ...(signal ? { signal } : {}),
        },
      );
    }
    return client.get<EventSubscriptionHealthListResponseDto>(
      '/event-subscriptions/health',
    );
  },

  /** 获取单条订阅的健康详情与最近最多 10 条投递 / 死信样本。 */
  detail: (
    id: string,
    signal?: AbortSignal,
  ): Promise<EventSubscriptionHealthDetailResponseDto> => {
    const url = `/event-subscriptions/${encodeURIComponent(id)}/health`;
    return signal
      ? client.get<EventSubscriptionHealthDetailResponseDto>(url, { signal })
      : client.get<EventSubscriptionHealthDetailResponseDto>(url);
  },

  /** 一键批量重放该订阅最近最多 50 条死信。 */
  replayAllDeadLetters: (
    id: string,
  ): Promise<ReplayAllDeadLettersResponseDto> =>
    client.post<ReplayAllDeadLettersResponseDto>(
      `/event-subscriptions/${encodeURIComponent(id)}/dead-letters/replay-all`,
    ),
};
