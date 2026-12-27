// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1927 > 900、getSummary@L449 函数体 393 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import type { EventSubscriptionDeadLetter } from "../event-subscriptions/entities/event-subscription-dead-letter.entity";
import type { EventSubscription } from "../event-subscriptions/entities/event-subscription.entity";
import { OutboundEventDispatcher } from "../event-subscriptions/outbound-event-dispatcher.service";
import {
  DELIVERY_DIAGNOSTICS_AUDIT_RESOURCE,
  DELIVERY_DIAGNOSTICS_REPLAY_AUDIT_ACTION,
  DELIVERY_SOURCES,
  MAX_ENDPOINT_ROWS_PER_SOURCE,
  MAX_FAILURE_FETCH_PER_SOURCE,
  MAX_NOTIFICATION_AUDIT_SCAN,
  MAX_REPLAY_BATCH_SIZE,
  MAX_TOP_FAILING_ENDPOINTS,
  MS_PER_HOUR,
  NOTIFICATION_FAILED_AUDIT_ACTION,
  REPLAY_CONCURRENCY,
  type DeliveryEndpointHealthStatus,
  type DeliveryLatencyBasis,
  type DeliverySource,
} from "./delivery-diagnostics.constants";
import {
  clampWindowHours,
  classifyDeliveryError,
  classifyEndpointHealth,
  computeSuccessRate,
  escapeLikePattern,
  extractHttpStatusCode,
  inferChannelFromUrl,
  sanitizeEndpointUrl,
  sanitizeErrorMessage,
  sanitizePayloadPreview,
} from "./delivery-diagnostics.sanitize";
import {
  DeliveryDiagnosticsEndpointScorecardDto,
  DeliveryDiagnosticsEndpointsQueryDto,
  DeliveryDiagnosticsEndpointsResponseDto,
  DeliveryDiagnosticsFailureItemDto,
  DeliveryDiagnosticsFailuresQueryDto,
  DeliveryDiagnosticsFailuresResponseDto,
  DeliveryDiagnosticsReplayDto,
  DeliveryDiagnosticsReplayItemDto,
  DeliveryDiagnosticsReplayResponseDto,
  DeliveryDiagnosticsSourceBreakdownDto,
  DeliveryDiagnosticsSourceLatencyDto,
  DeliveryDiagnosticsSummaryResponseDto,
  DeliveryDiagnosticsTopFailingDto,
} from "./dto/delivery-diagnostics.dto";

/** Structural subset of OutboundEventDispatcher used for targeted dead-letter replay. */
export interface ReplayDispatcherLike {
  replayDeadLetter(
    subscription: EventSubscription,
    deadLetter: EventSubscriptionDeadLetter,
  ): Promise<{ ok: boolean; error?: string }>;
}

// ── Raw PostgreSQL row shapes ────────────────────────────────────────────────

interface RawOutboxSummaryRow {
  dispatchedInWindow: string | number;
  deadLetteredInWindow: string | number;
  pendingTotal: string | number;
  retryingTotal: string | number;
  latencySamples: string | number;
  latencyP50: string | number | null;
  latencyP95: string | number | null;
}

interface RawCountOldestRow {
  total: string | number;
  inWindow: string | number;
  oldestAt: Date | string | null;
}

interface RawA2aSummaryRow {
  succeededInWindow: string | number;
  failedInWindow: string | number;
  pendingTotal: string | number;
  retryingTotal: string | number;
  deadTotal: string | number;
  oldestDeadAt: Date | string | null;
  latencySamples: string | number;
  latencyP50: string | number | null;
  latencyP95: string | number | null;
}

interface RawApprovalImSummaryRow {
  succeededInWindow: string | number;
  failedInWindow: string | number;
}

interface RawEventSubTopFailingRow {
  subscriptionId: string;
  url: string;
  consecutiveFailures: string | number;
  lastFailureAt: Date | string | null;
  lastFailureError: string | null;
  failureCount: string | number;
  latestDlError: string | null;
  latestDlAt: Date | string | null;
}

interface RawA2aTopFailingRow {
  callbackId: string;
  callbackUrl: string;
  failureCount: string | number;
  lastStatusCode: string | number | null;
  lastError: string | null;
  lastFailureAt: Date | string | null;
}

interface RawApprovalImTopFailingRow {
  channel: string;
  failureCount: string | number;
  lastError: string | null;
  lastFailureAt: Date | string | null;
}

interface RawNotificationAuditRow {
  id: string | number;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
  createdAt: Date | string;
}

interface RawSubFailureRow {
  id: string;
  subscriptionId: string;
  eventType: string;
  payload: Record<string, unknown> | null;
  error: string;
  attempts: string | number;
  createdAt: Date | string;
  url: string | null;
  subExists: boolean;
}

interface RawOutboxFailureRow {
  id: string;
  outboxId: string;
  eventType: string;
  payload: Record<string, unknown> | null;
  attempts: string | number;
  lastError: string;
  deadLetteredAt: Date | string;
}

interface RawA2aFailureRow {
  id: string;
  callbackId: string;
  taskId: string;
  event: string;
  payloadJson: Record<string, unknown> | null;
  status: string;
  attemptCount: string | number;
  lastStatusCode: string | number | null;
  lastError: string | null;
  lastDurationMs: string | number | null;
  failedAt: Date | string;
  callbackUrl: string | null;
}

interface RawApprovalImFailureRow {
  id: string;
  source: string;
  approvalId: string;
  channel: string;
  recipient: string | null;
  title: string;
  summary: string | null;
  status: string;
  decisionReason: string | null;
  delivery: Record<string, unknown> | null;
  failedAt: Date | string;
}

interface RawEventSubEndpointRow {
  id: string;
  url: string;
  enabled: boolean;
  eventTypes: string[] | null;
  consecutiveFailures: string | number;
  lastFailureAt: Date | string | null;
  lastFailureError: string | null;
  deadLetterCount: string | number;
  failedInWindow: string | number;
  lastDeadLetterAt: Date | string | null;
  latestDlError: string | null;
}

interface RawOutboxDispatchedByTypeRow {
  eventType: string;
  deliveredInWindow: string | number;
}

interface RawNotificationChannelConfigRow {
  key: string;
  enabled: boolean;
  configured: boolean;
  updatedAt: Date | string | null;
}

interface RawApprovalImEndpointRow {
  channel: string;
  deliveredInWindow: string | number;
  failedInWindow: string | number;
  lastFailureAt: Date | string | null;
  lastError: string | null;
}

interface RawApprovalImRecentStatusRow {
  channel: string;
  isFailed: boolean;
}

interface RawA2aEndpointRow {
  callbackId: string;
  callbackUrl: string;
  enabled: boolean;
  deliveredInWindow: string | number;
  failedInWindow: string | number;
  deadLetterCount: string | number;
  p95LatencyMs: string | number | null;
  lastFailureAt: Date | string | null;
  lastError: string | null;
  lastStatusCode: string | number | null;
  consecutiveFailures: string | number;
}

interface RawReplayDeadLetterRow {
  id: string;
  subscriptionId: string;
  eventType: string;
  payload: Record<string, unknown> | null;
  error: string;
  attempts: string | number;
  createdAt: Date | string;
  subId: string | null;
  subUserId: string | number | null;
  subEventTypes: string[] | null;
  subFilter: Record<string, unknown> | null;
  subUrl: string | null;
  subSecret?: string | null;
  subEnabled: boolean | null;
  subConsecutiveFailures: string | number | null;
  subLastFailureAt: Date | string | null;
  subLastFailureError: string | null;
  subCreatedAt: Date | string | null;
  subUpdatedAt: Date | string | null;
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

function toNonNegInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function toNullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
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

function toIso(value: Date | string | null | undefined): string | null {
  const d = toDate(value);
  return d ? d.toISOString() : null;
}

function minDate(dates: Array<Date | null>): Date | null {
  let oldest: Date | null = null;
  for (const d of dates) {
    if (!d) continue;
    if (!oldest || d.getTime() < oldest.getTime()) {
      oldest = d;
    }
  }
  return oldest;
}

function pickLatestErrorAndTime(
  aError: string | null | undefined,
  aTime: Date | null,
  bError: string | null | undefined,
  bTime: Date | null,
): { error: string | null; at: Date | null } {
  const aClean = sanitizeErrorMessage(aError);
  const bClean = sanitizeErrorMessage(bError);
  if (aClean && !bClean) return { error: aClean, at: aTime };
  if (!aClean && bClean) return { error: bClean, at: bTime };
  if (!aClean && !bClean) {
    if (aTime && bTime) {
      return {
        error: null,
        at: aTime.getTime() >= bTime.getTime() ? aTime : bTime,
      };
    }
    return { error: null, at: aTime ?? bTime };
  }
  if (aTime && bTime) {
    return aTime.getTime() >= bTime.getTime()
      ? { error: aClean, at: aTime }
      : { error: bClean, at: bTime };
  }
  if (aTime) return { error: aClean, at: aTime };
  return { error: bClean, at: bTime };
}

interface ParsedNotificationFailure {
  channels: string[];
  error: string;
  eventType: string;
  statusCode: number | null;
}

function parseNotificationAuditDetail(
  detail: Record<string, unknown> | null | undefined,
  resource: string | null | undefined,
): ParsedNotificationFailure {
  const rec = detail && typeof detail === "object" ? detail : {};
  const failedChannels: string[] = [];

  const results = rec.results;
  if (results && typeof results === "object" && !Array.isArray(results)) {
    for (const [k, v] of Object.entries(results as Record<string, unknown>)) {
      if (v === "failed" || v === "blocked") {
        failedChannels.push(k);
      }
    }
  }

  if (failedChannels.length === 0 && Array.isArray(rec.channels)) {
    for (const ch of rec.channels) {
      if (typeof ch === "string" && ch.trim()) {
        failedChannels.push(ch.trim());
      }
    }
  }

  if (failedChannels.length === 0 && Array.isArray(rec.requestedChannels)) {
    for (const ch of rec.requestedChannels) {
      if (typeof ch === "string" && ch.trim()) {
        failedChannels.push(ch.trim());
      }
    }
  }

  if (
    failedChannels.length === 0 &&
    typeof rec.channel === "string" &&
    rec.channel.trim()
  ) {
    failedChannels.push(rec.channel.trim());
  }

  if (failedChannels.length === 0) {
    failedChannels.push(
      resource === "notification_webhook" ? "webhook" : "notification",
    );
  }

  const dedupedChannels = Array.from(new Set(failedChannels));

  let rawError = "";
  if (Array.isArray(rec.failures) && rec.failures.length > 0) {
    rawError = rec.failures
      .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
      .join("; ");
  } else if (typeof rec.error === "string" && rec.error.trim()) {
    rawError = rec.error;
  } else if (typeof rec.message === "string" && rec.message.trim()) {
    rawError = rec.message;
  } else {
    rawError = "Notification delivery failed";
  }

  const sanitizedError =
    sanitizeErrorMessage(rawError) ?? "Notification delivery failed";
  const level =
    typeof rec.level === "string" && rec.level.trim() ? rec.level.trim() : null;
  const eventType = level
    ? `notification.${level}`
    : resource?.trim() || "notification_failed";

  return {
    channels: dedupedChannels,
    error: sanitizedError,
    eventType,
    statusCode: extractHttpStatusCode(rawError),
  };
}

function healthStatusRank(status: DeliveryEndpointHealthStatus): number {
  if (status === "failing") return 0;
  if (status === "degraded") return 1;
  return 2;
}

@Injectable()
export class DeliveryDiagnosticsService {
  private readonly logger = new Logger(DeliveryDiagnosticsService.name);
  private resolvedDispatcher?: ReplayDispatcherLike | null;

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly moduleRef?: ModuleRef | null,
    @Optional()
    private readonly auditService?: AuditService | null,
  ) {}

  // ── 1. Summary ───────────────────────────────────────────────────────────

  async getSummary(
    windowHours?: number,
    now: Date = new Date(),
  ): Promise<DeliveryDiagnosticsSummaryResponseDto> {
    const resolvedWindowHours = clampWindowHours(windowHours);
    const since = new Date(now.getTime() - resolvedWindowHours * MS_PER_HOUR);
    const degradedSources: string[] = [];

    const [
      outboxRes,
      outboxDlRes,
      subDlRes,
      subTopFailingRes,
      a2aRes,
      a2aTopFailingRes,
      approvalImRes,
      approvalImTopFailingRes,
      notificationRowsRes,
    ] = await Promise.all([
      this.runSourceQuery<RawOutboxSummaryRow>(
        "event_outbox",
        () => this.queryOutboxSummary(since),
        {
          dispatchedInWindow: 0,
          deadLetteredInWindow: 0,
          pendingTotal: 0,
          retryingTotal: 0,
          latencySamples: 0,
          latencyP50: null,
          latencyP95: null,
        },
        degradedSources,
      ),
      this.runSourceQuery<RawCountOldestRow>(
        "event_outbox",
        () => this.queryOutboxDeadLetterSummary(since),
        { total: 0, inWindow: 0, oldestAt: null },
        degradedSources,
      ),
      this.runSourceQuery<RawCountOldestRow>(
        "event_subscription",
        () => this.querySubDeadLetterSummary(since),
        { total: 0, inWindow: 0, oldestAt: null },
        degradedSources,
      ),
      this.runSourceQuery<RawEventSubTopFailingRow[]>(
        "event_subscription",
        () => this.queryEventSubTopFailing(since),
        [],
        degradedSources,
      ),
      this.runSourceQuery<RawA2aSummaryRow>(
        "a2a_callback",
        () => this.queryA2aSummary(since),
        {
          succeededInWindow: 0,
          failedInWindow: 0,
          pendingTotal: 0,
          retryingTotal: 0,
          deadTotal: 0,
          oldestDeadAt: null,
          latencySamples: 0,
          latencyP50: null,
          latencyP95: null,
        },
        degradedSources,
      ),
      this.runSourceQuery<RawA2aTopFailingRow[]>(
        "a2a_callback",
        () => this.queryA2aTopFailing(since),
        [],
        degradedSources,
      ),
      this.runSourceQuery<RawApprovalImSummaryRow>(
        "approval_im",
        () => this.queryApprovalImSummary(since),
        { succeededInWindow: 0, failedInWindow: 0 },
        degradedSources,
      ),
      this.runSourceQuery<RawApprovalImTopFailingRow[]>(
        "approval_im",
        () => this.queryApprovalImTopFailing(since),
        [],
        degradedSources,
      ),
      this.runSourceQuery<RawNotificationAuditRow[]>(
        "notification",
        () =>
          this.queryNotificationFailureAuditRows(
            since,
            now,
            MAX_NOTIFICATION_AUDIT_SCAN,
          ),
        [],
        degradedSources,
      ),
    ]);

    const outbox = outboxRes.value;
    const outboxDl = outboxDlRes.value;
    const subDl = subDlRes.value;
    const a2a = a2aRes.value;
    const approvalIm = approvalImRes.value;
    const notificationRows = notificationRowsRes.value;

    const outboxSucceeded = toNonNegInt(outbox.dispatchedInWindow);
    const outboxFailed = Math.max(
      toNonNegInt(outbox.deadLetteredInWindow),
      toNonNegInt(outboxDl.inWindow),
    );
    const outboxPending = toNonNegInt(outbox.pendingTotal);
    const outboxRetrying = toNonNegInt(outbox.retryingTotal);
    const outboxDeadTotal = toNonNegInt(outboxDl.total);

    const subFailedInWindow = toNonNegInt(subDl.inWindow);
    const subDeadTotal = toNonNegInt(subDl.total);

    const a2aSucceeded = toNonNegInt(a2a.succeededInWindow);
    const a2aFailed = toNonNegInt(a2a.failedInWindow);
    const a2aPending = toNonNegInt(a2a.pendingTotal);
    const a2aRetrying = toNonNegInt(a2a.retryingTotal);
    const a2aDeadTotal = toNonNegInt(a2a.deadTotal);

    const imSucceeded = toNonNegInt(approvalIm.succeededInWindow);
    const imFailed = toNonNegInt(approvalIm.failedInWindow);

    const notificationFailed = notificationRows.length;

    // Aggregate notification top failing channels from audit rows
    const notifChannelMap = new Map<
      string,
      {
        failureCount: number;
        lastError: string | null;
        lastStatusCode: number | null;
        lastFailureAt: Date | null;
      }
    >();
    for (const row of notificationRows) {
      const parsed = parseNotificationAuditDetail(row.detail, row.resource);
      const rowDate = toDate(row.createdAt);
      for (const ch of parsed.channels) {
        const existing = notifChannelMap.get(ch);
        if (!existing) {
          notifChannelMap.set(ch, {
            failureCount: 1,
            lastError: parsed.error,
            lastStatusCode: parsed.statusCode,
            lastFailureAt: rowDate,
          });
        } else {
          existing.failureCount += 1;
          if (
            rowDate &&
            (!existing.lastFailureAt ||
              rowDate.getTime() > existing.lastFailureAt.getTime())
          ) {
            existing.lastFailureAt = rowDate;
            existing.lastError = parsed.error;
            existing.lastStatusCode = parsed.statusCode;
          }
        }
      }
    }

    // Build unified per-source breakdown
    const degradedSet = new Set(degradedSources);
    const bySource: DeliveryDiagnosticsSourceBreakdownDto[] = [
      {
        source: "event_subscription",
        // Event subscription dispatches flow through event_outbox; per-subscription
        // dead letters capture terminal per-destination failures.
        succeeded: outboxSucceeded,
        failed: subFailedInWindow,
        pending: outboxPending,
        deadLetters: subDeadTotal,
        successRate: computeSuccessRate(outboxSucceeded, subFailedInWindow),
        degraded: degradedSet.has("event_subscription"),
      },
      {
        source: "event_outbox",
        succeeded: outboxSucceeded,
        failed: outboxFailed,
        pending: outboxPending,
        deadLetters: outboxDeadTotal,
        successRate: computeSuccessRate(outboxSucceeded, outboxFailed),
        degraded: degradedSet.has("event_outbox"),
      },
      {
        source: "notification",
        succeeded: 0,
        failed: notificationFailed,
        pending: 0,
        deadLetters: 0,
        successRate: notificationFailed > 0 ? 0 : null,
        degraded: degradedSet.has("notification"),
      },
      {
        source: "approval_im",
        succeeded: imSucceeded,
        failed: imFailed,
        pending: 0,
        deadLetters: 0,
        successRate: computeSuccessRate(imSucceeded, imFailed),
        degraded: degradedSet.has("approval_im"),
      },
      {
        source: "a2a_callback",
        succeeded: a2aSucceeded,
        failed: a2aFailed,
        pending: a2aPending,
        deadLetters: a2aDeadTotal,
        successRate: computeSuccessRate(a2aSucceeded, a2aFailed),
        degraded: degradedSet.has("a2a_callback"),
      },
    ];

    // Total counts avoid double-counting outbox + event_subscription successes:
    // use outbox dispatched + approval_im + a2a succeeded, and union of distinct failure streams.
    const totalSucceeded = outboxSucceeded + imSucceeded + a2aSucceeded;
    const totalFailed =
      Math.max(subFailedInWindow, outboxFailed) +
      notificationFailed +
      imFailed +
      a2aFailed;

    // Latency aggregation across A2A HTTP durations and outbox dispatch durations
    const a2aLatency: DeliveryDiagnosticsSourceLatencyDto = {
      p50: toNullableNumber(a2a.latencyP50),
      p95: toNullableNumber(a2a.latencyP95),
      sampleCount: toNonNegInt(a2a.latencySamples),
    };
    const outboxLatency: DeliveryDiagnosticsSourceLatencyDto = {
      p50: toNullableNumber(outbox.latencyP50),
      p95: toNullableNumber(outbox.latencyP95),
      sampleCount: toNonNegInt(outbox.latencySamples),
    };

    const latencySampleCount =
      a2aLatency.sampleCount + outboxLatency.sampleCount;
    let combinedP50: number | null = null;
    let combinedP95: number | null = null;
    let latencyBasis: DeliveryLatencyBasis = "unavailable";

    if (a2aLatency.sampleCount > 0 && outboxLatency.sampleCount > 0) {
      latencyBasis = "http_and_outbox";
      if (a2aLatency.p50 !== null && outboxLatency.p50 !== null) {
        combinedP50 =
          Math.round(
            ((a2aLatency.p50 * a2aLatency.sampleCount +
              outboxLatency.p50 * outboxLatency.sampleCount) /
              latencySampleCount) *
              100,
          ) / 100;
      } else {
        combinedP50 = a2aLatency.p50 ?? outboxLatency.p50;
      }
      if (a2aLatency.p95 !== null && outboxLatency.p95 !== null) {
        // Conservative upper-bound tail latency across both sources.
        combinedP95 = Math.max(a2aLatency.p95, outboxLatency.p95);
      } else {
        combinedP95 = a2aLatency.p95 ?? outboxLatency.p95;
      }
    } else if (a2aLatency.sampleCount > 0) {
      latencyBasis = "http_only";
      combinedP50 = a2aLatency.p50;
      combinedP95 = a2aLatency.p95;
    } else if (outboxLatency.sampleCount > 0) {
      latencyBasis = "outbox_only";
      combinedP50 = outboxLatency.p50;
      combinedP95 = outboxLatency.p95;
    }

    // Build top failing channels/endpoints across all sources
    const topCandidates: DeliveryDiagnosticsTopFailingDto[] = [];

    for (const row of subTopFailingRes.value) {
      const latest = pickLatestErrorAndTime(
        row.lastFailureError,
        toDate(row.lastFailureAt),
        row.latestDlError,
        toDate(row.latestDlAt),
      );
      topCandidates.push({
        source: "event_subscription",
        targetId: row.subscriptionId,
        channel: inferChannelFromUrl(row.url),
        endpoint: sanitizeEndpointUrl(row.url),
        failureCount: toNonNegInt(row.failureCount),
        consecutiveFailures: toNonNegInt(row.consecutiveFailures),
        lastStatusCode: extractHttpStatusCode(latest.error),
        lastError: latest.error,
        lastFailureAt: toIso(latest.at),
      });
    }

    for (const row of a2aTopFailingRes.value) {
      const sanitizedError = sanitizeErrorMessage(row.lastError);
      const statusCode =
        toNullableInt(row.lastStatusCode) ??
        extractHttpStatusCode(row.lastError);
      topCandidates.push({
        source: "a2a_callback",
        targetId: row.callbackId,
        channel: "a2a_callback",
        endpoint: sanitizeEndpointUrl(row.callbackUrl),
        failureCount: toNonNegInt(row.failureCount),
        consecutiveFailures: 0,
        lastStatusCode: statusCode,
        lastError: sanitizedError,
        lastFailureAt: toIso(row.lastFailureAt),
      });
    }

    for (const row of approvalImTopFailingRes.value) {
      const sanitizedError = sanitizeErrorMessage(row.lastError);
      topCandidates.push({
        source: "approval_im",
        targetId: `approval_im:${row.channel}`,
        channel: row.channel,
        endpoint: `im:${row.channel}`,
        failureCount: toNonNegInt(row.failureCount),
        consecutiveFailures: 0,
        lastStatusCode: extractHttpStatusCode(row.lastError),
        lastError: sanitizedError,
        lastFailureAt: toIso(row.lastFailureAt),
      });
    }

    for (const [channel, stats] of notifChannelMap.entries()) {
      topCandidates.push({
        source: "notification",
        targetId: `notification:${channel}`,
        channel,
        endpoint: channel,
        failureCount: stats.failureCount,
        consecutiveFailures: stats.failureCount,
        lastStatusCode: stats.lastStatusCode,
        lastError: stats.lastError,
        lastFailureAt: toIso(stats.lastFailureAt),
      });
    }

    topCandidates.sort((a, b) => {
      if (b.failureCount !== a.failureCount) {
        return b.failureCount - a.failureCount;
      }
      if (b.consecutiveFailures !== a.consecutiveFailures) {
        return b.consecutiveFailures - a.consecutiveFailures;
      }
      const aTime = a.lastFailureAt ? Date.parse(a.lastFailureAt) : 0;
      const bTime = b.lastFailureAt ? Date.parse(b.lastFailureAt) : 0;
      return bTime - aTime;
    });

    const oldestDeadLetter = minDate([
      toDate(subDl.oldestAt),
      toDate(outboxDl.oldestAt),
      toDate(a2a.oldestDeadAt),
    ]);

    return {
      generatedAt: now.toISOString(),
      windowHours: resolvedWindowHours,
      windowStart: since.toISOString(),
      degraded: degradedSources.length > 0,
      degradedSources,
      totals: {
        attempted: totalSucceeded + totalFailed,
        succeeded: totalSucceeded,
        failed: totalFailed,
        successRate: computeSuccessRate(totalSucceeded, totalFailed),
        inFlightPending: outboxPending + a2aPending,
        inFlightRetrying: outboxRetrying + a2aRetrying,
      },
      latencyMs: {
        p50: combinedP50,
        p95: combinedP95,
        sampleCount: latencySampleCount,
        basis: latencyBasis,
        bySource: {
          a2aCallback: a2aLatency,
          eventOutbox: outboxLatency,
        },
      },
      deadLetterBacklog: {
        total: subDeadTotal + outboxDeadTotal + a2aDeadTotal,
        eventSubscriptionDeadLetters: subDeadTotal,
        eventOutboxDeadLetters: outboxDeadTotal,
        a2aDeadDeliveries: a2aDeadTotal,
        oldestDeadLetterAt: toIso(oldestDeadLetter),
      },
      bySource,
      topFailingEndpoints: topCandidates.slice(0, MAX_TOP_FAILING_ENDPOINTS),
    };
  }

  // ── 2. Failures List ─────────────────────────────────────────────────────

  async listFailures(
    query: DeliveryDiagnosticsFailuresQueryDto = {},
    now: Date = new Date(),
  ): Promise<DeliveryDiagnosticsFailuresResponseDto> {
    const resolvedWindowHours = clampWindowHours(query.windowHours);
    const page = clampPage(query.page, 1);
    const pageSize = clampPageSize(query.pageSize, 20);

    const endTime = query.endTime ? (toDate(query.endTime) ?? now) : now;
    const startTime = query.startTime
      ? (toDate(query.startTime) ??
        new Date(endTime.getTime() - resolvedWindowHours * MS_PER_HOUR))
      : new Date(endTime.getTime() - resolvedWindowHours * MS_PER_HOUR);

    if (startTime.getTime() > endTime.getTime()) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "startTime must not be later than endTime",
      });
    }

    const activeSources: DeliverySource[] = query.source
      ? [query.source]
      : [...DELIVERY_SOURCES];

    const channelNeedle = query.channel?.trim().toLowerCase() || null;
    const endpointNeedle = query.endpoint?.trim().toLowerCase() || null;
    const statusCodeFilter =
      typeof query.statusCode === "number" && Number.isFinite(query.statusCode)
        ? Math.trunc(query.statusCode)
        : null;

    const degradedSources: string[] = [];
    const perSourceCap = MAX_FAILURE_FETCH_PER_SOURCE;

    const fetchers: Array<Promise<DeliveryDiagnosticsFailureItemDto[]>> = [];

    if (activeSources.includes("event_subscription")) {
      fetchers.push(
        this.runSourceQuery(
          "event_subscription",
          () =>
            this.querySubFailures(
              startTime,
              endTime,
              endpointNeedle,
              perSourceCap,
            ),
          [],
          degradedSources,
        ).then((r) => r.value),
      );
    }

    if (activeSources.includes("event_outbox")) {
      fetchers.push(
        this.runSourceQuery(
          "event_outbox",
          () => this.queryOutboxFailures(startTime, endTime, perSourceCap),
          [],
          degradedSources,
        ).then((r) => r.value),
      );
    }

    if (activeSources.includes("notification")) {
      fetchers.push(
        this.runSourceQuery(
          "notification",
          () =>
            this.queryNotificationFailures(startTime, endTime, perSourceCap),
          [],
          degradedSources,
        ).then((r) => r.value),
      );
    }

    if (activeSources.includes("approval_im")) {
      fetchers.push(
        this.runSourceQuery(
          "approval_im",
          () =>
            this.queryApprovalImFailures(
              startTime,
              endTime,
              channelNeedle,
              perSourceCap,
            ),
          [],
          degradedSources,
        ).then((r) => r.value),
      );
    }

    if (activeSources.includes("a2a_callback")) {
      fetchers.push(
        this.runSourceQuery(
          "a2a_callback",
          () =>
            this.queryA2aFailures(
              startTime,
              endTime,
              endpointNeedle,
              statusCodeFilter,
              perSourceCap,
            ),
          [],
          degradedSources,
        ).then((r) => r.value),
      );
    }

    const batches = await Promise.all(fetchers);
    let merged = batches.flat();

    if (channelNeedle) {
      merged = merged.filter(
        (item) =>
          item.channel.toLowerCase().includes(channelNeedle) ||
          (item.endpoint ?? "").toLowerCase().includes(channelNeedle),
      );
    }

    if (endpointNeedle) {
      merged = merged.filter(
        (item) =>
          (item.endpoint ?? "").toLowerCase().includes(endpointNeedle) ||
          (item.targetId ?? "").toLowerCase().includes(endpointNeedle) ||
          item.channel.toLowerCase().includes(endpointNeedle),
      );
    }

    if (statusCodeFilter !== null) {
      merged = merged.filter((item) => item.statusCode === statusCodeFilter);
    }

    merged.sort((a, b) => {
      const timeDiff = Date.parse(b.failedAt) - Date.parse(a.failedAt);
      if (timeDiff !== 0) return timeDiff;
      return b.id.localeCompare(a.id);
    });

    const total = merged.length;
    const offset = (page - 1) * pageSize;
    const items = merged.slice(offset, offset + pageSize);

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      windowHours: resolvedWindowHours,
      degraded: degradedSources.length > 0,
      degradedSources,
    };
  }

  // ── 3. Endpoints Health Scorecards ───────────────────────────────────────

  async listEndpoints(
    query: DeliveryDiagnosticsEndpointsQueryDto = {},
    now: Date = new Date(),
  ): Promise<DeliveryDiagnosticsEndpointsResponseDto> {
    const resolvedWindowHours = clampWindowHours(query.windowHours);
    const since = new Date(now.getTime() - resolvedWindowHours * MS_PER_HOUR);
    const degradedSources: string[] = [];

    const activeSources: DeliverySource[] = query.source
      ? [query.source]
      : ["event_subscription", "notification", "approval_im", "a2a_callback"];

    const fetchers: Array<Promise<DeliveryDiagnosticsEndpointScorecardDto[]>> =
      [];

    if (activeSources.includes("event_subscription")) {
      fetchers.push(
        this.runSourceQuery(
          "event_subscription",
          () => this.queryEventSubscriptionEndpoints(since),
          [],
          degradedSources,
        ).then((r) => r.value),
      );
    }

    if (activeSources.includes("notification")) {
      fetchers.push(
        this.runSourceQuery(
          "notification",
          () => this.queryNotificationEndpoints(since, now),
          [],
          degradedSources,
        ).then((r) => r.value),
      );
    }

    if (activeSources.includes("approval_im")) {
      fetchers.push(
        this.runSourceQuery(
          "approval_im",
          () => this.queryApprovalImEndpoints(since),
          [],
          degradedSources,
        ).then((r) => r.value),
      );
    }

    if (activeSources.includes("a2a_callback")) {
      fetchers.push(
        this.runSourceQuery(
          "a2a_callback",
          () => this.queryA2aEndpoints(since),
          [],
          degradedSources,
        ).then((r) => r.value),
      );
    }

    const batches = await Promise.all(fetchers);
    const allItems = batches.flat();

    allItems.sort((a, b) => {
      const rankDiff = healthStatusRank(a.status) - healthStatusRank(b.status);
      if (rankDiff !== 0) return rankDiff;
      if (b.consecutiveFailures !== a.consecutiveFailures) {
        return b.consecutiveFailures - a.consecutiveFailures;
      }
      if (b.failedInWindow !== a.failedInWindow) {
        return b.failedInWindow - a.failedInWindow;
      }
      if (b.deadLetterCount !== a.deadLetterCount) {
        return b.deadLetterCount - a.deadLetterCount;
      }
      return a.endpoint.localeCompare(b.endpoint);
    });

    let healthy = 0;
    let degraded = 0;
    let failing = 0;
    for (const item of allItems) {
      if (item.status === "failing") failing += 1;
      else if (item.status === "degraded") degraded += 1;
      else healthy += 1;
    }

    const filteredItems = query.status
      ? allItems.filter((item) => item.status === query.status)
      : allItems;

    return {
      generatedAt: now.toISOString(),
      windowHours: resolvedWindowHours,
      degraded: degradedSources.length > 0,
      degradedSources,
      summary: {
        total: allItems.length,
        healthy,
        degraded,
        failing,
      },
      items: filteredItems,
    };
  }

  // ── 4. Controlled Batch Replay ───────────────────────────────────────────

  async replayDeliveries(
    dto: DeliveryDiagnosticsReplayDto,
    user: AuthUser,
  ): Promise<DeliveryDiagnosticsReplayResponseDto> {
    if (!Array.isArray(dto.deliveryIds) || dto.deliveryIds.length === 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "deliveryIds must contain at least 1 delivery UUID",
      });
    }
    if (dto.deliveryIds.length > MAX_REPLAY_BATCH_SIZE) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `deliveryIds cannot exceed ${MAX_REPLAY_BATCH_SIZE} items per batch`,
      });
    }

    const dryRun = dto.dryRun === true;
    const uniqueIds = Array.from(new Set(dto.deliveryIds));
    const rows = await this.loadDeadLettersForReplay(uniqueIds, !dryRun);
    const byId = new Map<string, RawReplayDeadLetterRow>(
      rows.map((r) => [r.id, r]),
    );

    const results: DeliveryDiagnosticsReplayItemDto[] = new Array(
      uniqueIds.length,
    );
    let attempted = 0;
    let succeeded = 0;
    let failed = 0;
    let notFound = 0;
    let skipped = 0;

    if (dryRun) {
      uniqueIds.forEach((deliveryId, idx) => {
        const row = byId.get(deliveryId);
        if (!row) {
          notFound += 1;
          results[idx] = {
            deliveryId,
            subscriptionId: null,
            eventType: null,
            endpoint: null,
            subscriptionEnabled: null,
            status: "not_found",
            error: "Dead-letter delivery not found",
            warnings: [],
          };
          return;
        }
        if (!row.subId || !row.subUrl) {
          skipped += 1;
          results[idx] = {
            deliveryId,
            subscriptionId: row.subscriptionId,
            eventType: row.eventType,
            endpoint: null,
            subscriptionEnabled: null,
            status: "skipped",
            error: "Parent event subscription no longer exists",
            warnings: ["subscription_missing"],
            payloadPreview: sanitizePayloadPreview(row.payload),
          };
          return;
        }
        const warnings: string[] = [];
        if (row.subEnabled === false) {
          warnings.push("subscription_disabled");
        }
        results[idx] = {
          deliveryId,
          subscriptionId: row.subscriptionId,
          eventType: row.eventType,
          endpoint: sanitizeEndpointUrl(row.subUrl),
          subscriptionEnabled: row.subEnabled,
          status: "would_replay",
          error: null,
          warnings,
          payloadPreview: sanitizePayloadPreview(row.payload),
        };
      });
    } else {
      const dispatcher = this.resolveReplayDispatcher();
      let cursor = 0;
      const workerCount = Math.min(REPLAY_CONCURRENCY, uniqueIds.length);

      const worker = async (): Promise<void> => {
        while (true) {
          const idx = cursor;
          cursor += 1;
          if (idx >= uniqueIds.length) return;

          const deliveryId = uniqueIds[idx];
          const row = byId.get(deliveryId);
          if (!row) {
            notFound += 1;
            results[idx] = {
              deliveryId,
              subscriptionId: null,
              eventType: null,
              endpoint: null,
              subscriptionEnabled: null,
              status: "not_found",
              error: "Dead-letter delivery not found",
              warnings: [],
            };
            continue;
          }

          if (!row.subId || !row.subUrl) {
            skipped += 1;
            results[idx] = {
              deliveryId,
              subscriptionId: row.subscriptionId,
              eventType: row.eventType,
              endpoint: null,
              subscriptionEnabled: null,
              status: "skipped",
              error: "Parent event subscription no longer exists",
              warnings: ["subscription_missing"],
            };
            continue;
          }

          const warnings: string[] = [];
          if (row.subEnabled === false) {
            warnings.push("subscription_disabled");
          }
          const sanitizedEndpoint = sanitizeEndpointUrl(row.subUrl);

          if (!dispatcher) {
            failed += 1;
            attempted += 1;
            results[idx] = {
              deliveryId,
              subscriptionId: row.subscriptionId,
              eventType: row.eventType,
              endpoint: sanitizedEndpoint,
              subscriptionEnabled: row.subEnabled,
              status: "failed",
              error: "OutboundEventDispatcher unavailable in current runtime",
              warnings,
            };
            continue;
          }

          if (!row.subSecret) {
            failed += 1;
            attempted += 1;
            results[idx] = {
              deliveryId,
              subscriptionId: row.subscriptionId,
              eventType: row.eventType,
              endpoint: sanitizedEndpoint,
              subscriptionEnabled: row.subEnabled,
              status: "failed",
              error: "Subscription signing secret unavailable for replay",
              warnings,
            };
            continue;
          }

          attempted += 1;
          const subscription = this.toEventSubscriptionEntity(row);
          const deadLetter = this.toDeadLetterEntity(row);

          try {
            const outcome = await dispatcher.replayDeadLetter(
              subscription,
              deadLetter,
            );
            if (outcome.ok) {
              succeeded += 1;
              results[idx] = {
                deliveryId,
                subscriptionId: row.subscriptionId,
                eventType: row.eventType,
                endpoint: sanitizedEndpoint,
                subscriptionEnabled: row.subEnabled,
                status: "replayed",
                error: null,
                warnings,
              };
            } else {
              failed += 1;
              results[idx] = {
                deliveryId,
                subscriptionId: row.subscriptionId,
                eventType: row.eventType,
                endpoint: sanitizedEndpoint,
                subscriptionEnabled: row.subEnabled,
                status: "failed",
                error:
                  sanitizeErrorMessage(outcome.error) ??
                  "Replay delivery failed",
                warnings,
              };
            }
          } catch (err: unknown) {
            failed += 1;
            results[idx] = {
              deliveryId,
              subscriptionId: row.subscriptionId,
              eventType: row.eventType,
              endpoint: sanitizedEndpoint,
              subscriptionEnabled: row.subEnabled,
              status: "failed",
              error:
                sanitizeErrorMessage(
                  err instanceof Error ? err.message : String(err),
                ) ?? "Replay threw unexpected error",
              warnings,
            };
          }
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    }

    const response: DeliveryDiagnosticsReplayResponseDto = {
      dryRun,
      requested: uniqueIds.length,
      attempted,
      succeeded,
      failed,
      notFound,
      skipped,
      results,
    };

    await this.recordReplayAudit(user, uniqueIds, dto.reason, response);
    return response;
  }

  // ── Internal: replay dispatcher resolution & audit ───────────────────────

  private resolveReplayDispatcher(): ReplayDispatcherLike | null {
    if (this.resolvedDispatcher !== undefined) {
      return this.resolvedDispatcher;
    }
    try {
      this.resolvedDispatcher =
        this.moduleRef?.get(OutboundEventDispatcher, { strict: false }) ?? null;
    } catch {
      this.resolvedDispatcher = null;
    }
    return this.resolvedDispatcher;
  }

  private async recordReplayAudit(
    user: AuthUser,
    deliveryIds: readonly string[],
    reason: string | undefined,
    response: DeliveryDiagnosticsReplayResponseDto,
  ): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.log({
        userId: user?.id,
        username: user?.username,
        action: DELIVERY_DIAGNOSTICS_REPLAY_AUDIT_ACTION,
        resource: DELIVERY_DIAGNOSTICS_AUDIT_RESOURCE,
        resourceId: deliveryIds.length === 1 ? deliveryIds[0] : "batch",
        result:
          !response.dryRun && response.failed > 0 && response.succeeded === 0
            ? "failure"
            : "success",
        detail: {
          dryRun: response.dryRun,
          requested: response.requested,
          attempted: response.attempted,
          succeeded: response.succeeded,
          failed: response.failed,
          notFound: response.notFound,
          skipped: response.skipped,
          deliveryIds: [...deliveryIds],
          reason: sanitizeErrorMessage(reason, 256),
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `[delivery-diagnostics] replay audit write failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private toEventSubscriptionEntity(
    row: RawReplayDeadLetterRow,
  ): EventSubscription {
    return {
      id: row.subId!,
      userId: toNullableInt(row.subUserId),
      eventTypes: Array.isArray(row.subEventTypes) ? row.subEventTypes : [],
      filter: (row.subFilter ?? null) as unknown as EventSubscription["filter"],
      url: row.subUrl!,
      secret: row.subSecret ?? "",
      enabled: row.subEnabled === true,
      consecutiveFailures: toNonNegInt(row.subConsecutiveFailures),
      lastFailureAt: toDate(row.subLastFailureAt),
      lastFailureError: row.subLastFailureError ?? null,
      createdAt: toDate(row.subCreatedAt) ?? new Date(0),
      updatedAt: toDate(row.subUpdatedAt) ?? new Date(0),
    };
  }

  private toDeadLetterEntity(
    row: RawReplayDeadLetterRow,
  ): EventSubscriptionDeadLetter {
    return {
      id: row.id,
      subscriptionId: row.subscriptionId,
      eventType: row.eventType,
      payload: row.payload ?? {},
      error: row.error ?? "",
      attempts: toNonNegInt(row.attempts),
      createdAt: toDate(row.createdAt) ?? new Date(0),
    };
  }

  // ── Internal: fail-safe query execution ──────────────────────────────────

  private async runSourceQuery<T>(
    sourceKey: string,
    queryFn: () => Promise<T>,
    fallback: T,
    degradedSources: string[],
  ): Promise<{ value: T; degraded: boolean }> {
    try {
      const value = await queryFn();
      return { value, degraded: false };
    } catch (err: unknown) {
      const message =
        sanitizeErrorMessage(
          err instanceof Error ? err.message : String(err),
          240,
        ) ?? "unknown error";
      this.logger.warn(
        `[delivery-diagnostics] source=${sourceKey} degraded: ${message}`,
      );
      if (!degradedSources.includes(sourceKey)) {
        degradedSources.push(sourceKey);
      }
      return { value: fallback, degraded: true };
    }
  }

  private async runQuery<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const raw: unknown = await this.dataSource.query(sql, params);
    return Array.isArray(raw) ? (raw as T[]) : [];
  }

  // ── Internal: Summary SQL queries ────────────────────────────────────────

  private async queryOutboxSummary(since: Date): Promise<RawOutboxSummaryRow> {
    const rows = await this.runQuery<RawOutboxSummaryRow>(
      `SELECT
         COUNT(*) FILTER (WHERE "dispatchedAt" IS NOT NULL AND "dispatchedAt" >= $1)::int AS "dispatchedInWindow",
         COUNT(*) FILTER (WHERE "deadLettered" = true AND "createdAt" >= $1)::int AS "deadLetteredInWindow",
         COUNT(*) FILTER (WHERE "dispatchedAt" IS NULL AND "deadLettered" = false)::int AS "pendingTotal",
         COUNT(*) FILTER (WHERE "dispatchedAt" IS NULL AND "deadLettered" = false AND "attempts" > 0)::int AS "retryingTotal",
         COUNT(*) FILTER (WHERE "dispatchedAt" IS NOT NULL AND "dispatchedAt" >= $1)::int AS "latencySamples",
         PERCENTILE_CONT(0.5) WITHIN GROUP (
           ORDER BY GREATEST(0, EXTRACT(EPOCH FROM ("dispatchedAt" - "createdAt")) * 1000)
         ) FILTER (WHERE "dispatchedAt" IS NOT NULL AND "dispatchedAt" >= $1) AS "latencyP50",
         PERCENTILE_CONT(0.95) WITHIN GROUP (
           ORDER BY GREATEST(0, EXTRACT(EPOCH FROM ("dispatchedAt" - "createdAt")) * 1000)
         ) FILTER (WHERE "dispatchedAt" IS NOT NULL AND "dispatchedAt" >= $1) AS "latencyP95"
       FROM "event_outbox"`,
      [since],
    );
    return (
      rows[0] ?? {
        dispatchedInWindow: 0,
        deadLetteredInWindow: 0,
        pendingTotal: 0,
        retryingTotal: 0,
        latencySamples: 0,
        latencyP50: null,
        latencyP95: null,
      }
    );
  }

  private async queryOutboxDeadLetterSummary(
    since: Date,
  ): Promise<RawCountOldestRow> {
    const rows = await this.runQuery<RawCountOldestRow>(
      `SELECT
         COUNT(*)::int AS "total",
         COUNT(*) FILTER (WHERE "deadLetteredAt" >= $1)::int AS "inWindow",
         MIN("deadLetteredAt") AS "oldestAt"
       FROM "event_outbox_dead_letters"`,
      [since],
    );
    return rows[0] ?? { total: 0, inWindow: 0, oldestAt: null };
  }

  private async querySubDeadLetterSummary(
    since: Date,
  ): Promise<RawCountOldestRow> {
    const rows = await this.runQuery<RawCountOldestRow>(
      `SELECT
         COUNT(*)::int AS "total",
         COUNT(*) FILTER (WHERE "createdAt" >= $1)::int AS "inWindow",
         MIN("createdAt") AS "oldestAt"
       FROM "event_subscription_dead_letters"`,
      [since],
    );
    return rows[0] ?? { total: 0, inWindow: 0, oldestAt: null };
  }

  private async queryEventSubTopFailing(
    since: Date,
  ): Promise<RawEventSubTopFailingRow[]> {
    return this.runQuery<RawEventSubTopFailingRow>(
      `SELECT
         s."id" AS "subscriptionId",
         s."url" AS "url",
         s."consecutiveFailures" AS "consecutiveFailures",
         s."lastFailureAt" AS "lastFailureAt",
         s."lastFailureError" AS "lastFailureError",
         COUNT(dl."id")::int AS "failureCount",
         (
           SELECT dl2."error"
           FROM "event_subscription_dead_letters" dl2
           WHERE dl2."subscriptionId" = s."id"
           ORDER BY dl2."createdAt" DESC, dl2."id" DESC
           LIMIT 1
         ) AS "latestDlError",
         MAX(dl."createdAt") AS "latestDlAt"
       FROM "event_subscriptions" s
       INNER JOIN "event_subscription_dead_letters" dl
         ON dl."subscriptionId" = s."id"
        AND dl."createdAt" >= $1
       GROUP BY s."id", s."url", s."consecutiveFailures", s."lastFailureAt", s."lastFailureError"
       ORDER BY COUNT(dl."id") DESC, s."consecutiveFailures" DESC, MAX(dl."createdAt") DESC
       LIMIT $2`,
      [since, MAX_TOP_FAILING_ENDPOINTS],
    );
  }

  private async queryA2aSummary(since: Date): Promise<RawA2aSummaryRow> {
    const rows = await this.runQuery<RawA2aSummaryRow>(
      `SELECT
         COUNT(*) FILTER (
           WHERE "status" = 'succeeded'
             AND COALESCE("succeededAt", "updatedAt", "createdAt") >= $1
         )::int AS "succeededInWindow",
         COUNT(*) FILTER (
           WHERE (
             "status" = 'dead'
             OR ("status" = 'pending' AND "attemptCount" > 0 AND "lastError" IS NOT NULL)
           )
             AND COALESCE("updatedAt", "createdAt") >= $1
         )::int AS "failedInWindow",
         COUNT(*) FILTER (WHERE "status" IN ('pending', 'delivering'))::int AS "pendingTotal",
         COUNT(*) FILTER (WHERE "status" = 'pending' AND "attemptCount" > 0)::int AS "retryingTotal",
         COUNT(*) FILTER (WHERE "status" = 'dead')::int AS "deadTotal",
         MIN("createdAt") FILTER (WHERE "status" = 'dead') AS "oldestDeadAt",
         COUNT("lastDurationMs") FILTER (
           WHERE "lastDurationMs" IS NOT NULL
             AND "lastDurationMs" >= 0
             AND COALESCE("succeededAt", "updatedAt", "createdAt") >= $1
         )::int AS "latencySamples",
         PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY "lastDurationMs") FILTER (
           WHERE "lastDurationMs" IS NOT NULL
             AND "lastDurationMs" >= 0
             AND COALESCE("succeededAt", "updatedAt", "createdAt") >= $1
         ) AS "latencyP50",
         PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "lastDurationMs") FILTER (
           WHERE "lastDurationMs" IS NOT NULL
             AND "lastDurationMs" >= 0
             AND COALESCE("succeededAt", "updatedAt", "createdAt") >= $1
         ) AS "latencyP95"
       FROM "a2a_callback_deliveries"`,
      [since],
    );
    return (
      rows[0] ?? {
        succeededInWindow: 0,
        failedInWindow: 0,
        pendingTotal: 0,
        retryingTotal: 0,
        deadTotal: 0,
        oldestDeadAt: null,
        latencySamples: 0,
        latencyP50: null,
        latencyP95: null,
      }
    );
  }

  private async queryA2aTopFailing(
    since: Date,
  ): Promise<RawA2aTopFailingRow[]> {
    return this.runQuery<RawA2aTopFailingRow>(
      `SELECT
         cb."id" AS "callbackId",
         cb."callbackUrl" AS "callbackUrl",
         COUNT(d."id")::int AS "failureCount",
         (
           SELECT d2."lastStatusCode"
           FROM "a2a_callback_deliveries" d2
           WHERE d2."callbackId" = cb."id"
             AND (d2."status" = 'dead' OR (d2."status" = 'pending' AND d2."attemptCount" > 0 AND d2."lastError" IS NOT NULL))
           ORDER BY COALESCE(d2."updatedAt", d2."createdAt") DESC, d2."id" DESC
           LIMIT 1
         ) AS "lastStatusCode",
         (
           SELECT d2."lastError"
           FROM "a2a_callback_deliveries" d2
           WHERE d2."callbackId" = cb."id"
             AND (d2."status" = 'dead' OR (d2."status" = 'pending' AND d2."attemptCount" > 0 AND d2."lastError" IS NOT NULL))
           ORDER BY COALESCE(d2."updatedAt", d2."createdAt") DESC, d2."id" DESC
           LIMIT 1
         ) AS "lastError",
         MAX(COALESCE(d."updatedAt", d."createdAt")) AS "lastFailureAt"
       FROM "a2a_callback_deliveries" d
       INNER JOIN "a2a_task_callbacks" cb ON cb."id" = d."callbackId"
       WHERE (
         d."status" = 'dead'
         OR (d."status" = 'pending' AND d."attemptCount" > 0 AND d."lastError" IS NOT NULL)
       )
         AND COALESCE(d."updatedAt", d."createdAt") >= $1
       GROUP BY cb."id", cb."callbackUrl"
       ORDER BY COUNT(d."id") DESC, MAX(COALESCE(d."updatedAt", d."createdAt")) DESC
       LIMIT $2`,
      [since, MAX_TOP_FAILING_ENDPOINTS],
    );
  }

  private async queryApprovalImSummary(
    since: Date,
  ): Promise<RawApprovalImSummaryRow> {
    const rows = await this.runQuery<RawApprovalImSummaryRow>(
      `SELECT
         COUNT(*) FILTER (
           WHERE "status" <> 'failed'
             AND COALESCE("delivery" ->> "channel", 'sent') NOT IN ('failed', 'blocked')
         )::int AS "succeededInWindow",
         COUNT(*) FILTER (
           WHERE "status" = 'failed'
             OR COALESCE("delivery" ->> "channel", '') IN ('failed', 'blocked')
         )::int AS "failedInWindow"
       FROM "approval_im_cards"
       WHERE "createdAt" >= $1`,
      [since],
    );
    return rows[0] ?? { succeededInWindow: 0, failedInWindow: 0 };
  }

  private async queryApprovalImTopFailing(
    since: Date,
  ): Promise<RawApprovalImTopFailingRow[]> {
    return this.runQuery<RawApprovalImTopFailingRow>(
      `SELECT
         c."channel" AS "channel",
         COUNT(*)::int AS "failureCount",
         (
           SELECT COALESCE(
             NULLIF(c2."decisionReason", ''),
             'IM card delivery ' || COALESCE(c2."delivery" ->> c2."channel", c2."status")
           )
           FROM "approval_im_cards" c2
           WHERE c2."channel" = c."channel"
             AND (
               c2."status" = 'failed'
               OR COALESCE(c2."delivery" ->> c2."channel", '') IN ('failed', 'blocked')
             )
           ORDER BY COALESCE(c2."updatedAt", c2."createdAt") DESC, c2."id" DESC
           LIMIT 1
         ) AS "lastError",
         MAX(COALESCE(c."updatedAt", c."createdAt")) AS "lastFailureAt"
       FROM "approval_im_cards" c
       WHERE c."createdAt" >= $1
         AND (
           c."status" = 'failed'
           OR COALESCE(c."delivery" ->> c."channel", '') IN ('failed', 'blocked')
         )
       GROUP BY c."channel"
       ORDER BY COUNT(*) DESC, MAX(COALESCE(c."updatedAt", c."createdAt")) DESC
       LIMIT $2`,
      [since, MAX_TOP_FAILING_ENDPOINTS],
    );
  }

  private async queryNotificationFailureAuditRows(
    startTime: Date,
    endTime: Date,
    limit: number,
  ): Promise<RawNotificationAuditRow[]> {
    return this.runQuery<RawNotificationAuditRow>(
      `SELECT "id", "resource", "resourceId", "detail", "createdAt"
       FROM "audit_logs"
       WHERE "action" = $1
         AND "createdAt" >= $2
         AND "createdAt" <= $3
       ORDER BY "createdAt" DESC, "id" DESC
       LIMIT $4`,
      [NOTIFICATION_FAILED_AUDIT_ACTION, startTime, endTime, limit],
    );
  }

  // ── Internal: Failures SQL queries ───────────────────────────────────────

  private async querySubFailures(
    startTime: Date,
    endTime: Date,
    endpointNeedle: string | null,
    limit: number,
  ): Promise<DeliveryDiagnosticsFailureItemDto[]> {
    const params: unknown[] = [startTime, endTime];
    let filterSql = "";
    if (endpointNeedle) {
      params.push(`%${escapeLikePattern(endpointNeedle)}%`);
      filterSql = ` AND (COALESCE(s."url", '') ILIKE $3 OR dl."subscriptionId"::text ILIKE $3)`;
    }
    params.push(limit);
    const limitIdx = params.length;

    const rows = await this.runQuery<RawSubFailureRow>(
      `SELECT
         dl."id" AS "id",
         dl."subscriptionId" AS "subscriptionId",
         dl."eventType" AS "eventType",
         dl."payload" AS "payload",
         dl."error" AS "error",
         dl."attempts" AS "attempts",
         dl."createdAt" AS "createdAt",
         s."url" AS "url",
         (s."id" IS NOT NULL) AS "subExists"
       FROM "event_subscription_dead_letters" dl
       LEFT JOIN "event_subscriptions" s ON s."id" = dl."subscriptionId"
       WHERE dl."createdAt" >= $1
         AND dl."createdAt" <= $2${filterSql}
       ORDER BY dl."createdAt" DESC, dl."id" DESC
       LIMIT $${limitIdx}`,
      params,
    );

    return rows.map((row): DeliveryDiagnosticsFailureItemDto => {
      const error = sanitizeErrorMessage(row.error);
      const statusCode = extractHttpStatusCode(row.error);
      return {
        id: row.id,
        source: "event_subscription",
        replayable: Boolean(row.subExists),
        targetId: row.subscriptionId,
        channel: inferChannelFromUrl(row.url),
        endpoint: row.url ? sanitizeEndpointUrl(row.url) : null,
        eventType: row.eventType,
        statusCode,
        errorCategory: classifyDeliveryError(statusCode, error),
        error,
        attempts: toNonNegInt(row.attempts),
        durationMs: null,
        failedAt: toIso(row.createdAt) ?? new Date(0).toISOString(),
        payloadPreview: sanitizePayloadPreview(row.payload),
      };
    });
  }

  private async queryOutboxFailures(
    startTime: Date,
    endTime: Date,
    limit: number,
  ): Promise<DeliveryDiagnosticsFailureItemDto[]> {
    const rows = await this.runQuery<RawOutboxFailureRow>(
      `SELECT
         "id",
         "outboxId",
         "eventType",
         "payload",
         "attempts",
         "lastError",
         "deadLetteredAt"
       FROM "event_outbox_dead_letters"
       WHERE "deadLetteredAt" >= $1
         AND "deadLetteredAt" <= $2
       ORDER BY "deadLetteredAt" DESC, "id" DESC
       LIMIT $3`,
      [startTime, endTime, limit],
    );

    return rows.map((row): DeliveryDiagnosticsFailureItemDto => {
      const error = sanitizeErrorMessage(row.lastError);
      const statusCode = extractHttpStatusCode(row.lastError);
      return {
        id: row.id,
        source: "event_outbox",
        replayable: false,
        targetId: row.outboxId,
        channel: "event_outbox",
        endpoint: `outbox:${row.eventType}`,
        eventType: row.eventType,
        statusCode,
        errorCategory: classifyDeliveryError(statusCode, error),
        error,
        attempts: toNonNegInt(row.attempts),
        durationMs: null,
        failedAt: toIso(row.deadLetteredAt) ?? new Date(0).toISOString(),
        payloadPreview: sanitizePayloadPreview(row.payload),
      };
    });
  }

  private async queryNotificationFailures(
    startTime: Date,
    endTime: Date,
    limit: number,
  ): Promise<DeliveryDiagnosticsFailureItemDto[]> {
    const rows = await this.queryNotificationFailureAuditRows(
      startTime,
      endTime,
      limit,
    );

    return rows.map((row): DeliveryDiagnosticsFailureItemDto => {
      const parsed = parseNotificationAuditDetail(row.detail, row.resource);
      const channel = parsed.channels.join(",");
      return {
        id: `audit:${row.id}`,
        source: "notification",
        replayable: false,
        targetId: row.resourceId ?? parsed.channels[0] ?? "notification",
        channel,
        endpoint: channel,
        eventType: parsed.eventType,
        statusCode: parsed.statusCode,
        errorCategory: classifyDeliveryError(parsed.statusCode, parsed.error),
        error: parsed.error,
        attempts: 1,
        durationMs: null,
        failedAt: toIso(row.createdAt) ?? new Date(0).toISOString(),
        payloadPreview: sanitizePayloadPreview(row.detail),
      };
    });
  }

  private async queryApprovalImFailures(
    startTime: Date,
    endTime: Date,
    channelNeedle: string | null,
    limit: number,
  ): Promise<DeliveryDiagnosticsFailureItemDto[]> {
    const params: unknown[] = [startTime, endTime];
    let filterSql = "";
    if (channelNeedle) {
      params.push(`%${escapeLikePattern(channelNeedle)}%`);
      filterSql = ` AND (c."channel" ILIKE $3 OR COALESCE(c."recipient", '') ILIKE $3)`;
    }
    params.push(limit);
    const limitIdx = params.length;

    const rows = await this.runQuery<RawApprovalImFailureRow>(
      `SELECT
         c."id" AS "id",
         c."source" AS "source",
         c."approvalId" AS "approvalId",
         c."channel" AS "channel",
         c."recipient" AS "recipient",
         c."title" AS "title",
         c."summary" AS "summary",
         c."status" AS "status",
         c."decisionReason" AS "decisionReason",
         c."delivery" AS "delivery",
         COALESCE(c."updatedAt", c."createdAt") AS "failedAt"
       FROM "approval_im_cards" c
       WHERE c."createdAt" >= $1
         AND c."createdAt" <= $2
         AND (
           c."status" = 'failed'
           OR COALESCE(c."delivery" ->> c."channel", '') IN ('failed', 'blocked')
         )${filterSql}
       ORDER BY COALESCE(c."updatedAt", c."createdAt") DESC, c."id" DESC
       LIMIT $${limitIdx}`,
      params,
    );

    return rows.map((row): DeliveryDiagnosticsFailureItemDto => {
      const deliveryStatus =
        row.delivery && typeof row.delivery[row.channel] === "string"
          ? String(row.delivery[row.channel])
          : row.status;
      const rawError =
        row.decisionReason?.trim() ||
        `IM approval card delivery ${deliveryStatus} on channel ${row.channel}`;
      const error = sanitizeErrorMessage(rawError);
      const statusCode = extractHttpStatusCode(rawError);
      const endpointLabel = row.recipient
        ? `im:${row.channel}/${sanitizeErrorMessage(row.recipient, 64)}`
        : `im:${row.channel}`;

      return {
        id: row.id,
        source: "approval_im",
        replayable: false,
        targetId: row.approvalId,
        channel: row.channel,
        endpoint: endpointLabel,
        eventType: `approval_im.${row.source}`,
        statusCode,
        errorCategory: classifyDeliveryError(statusCode, error),
        error,
        attempts: 1,
        durationMs: null,
        failedAt: toIso(row.failedAt) ?? new Date(0).toISOString(),
        payloadPreview: sanitizePayloadPreview({
          source: row.source,
          approvalId: row.approvalId,
          title: row.title,
          summary: row.summary,
          delivery: row.delivery,
        }),
      };
    });
  }

  private async queryA2aFailures(
    startTime: Date,
    endTime: Date,
    endpointNeedle: string | null,
    statusCodeFilter: number | null,
    limit: number,
  ): Promise<DeliveryDiagnosticsFailureItemDto[]> {
    const params: unknown[] = [startTime, endTime];
    const clauses: string[] = [];

    if (endpointNeedle) {
      params.push(`%${escapeLikePattern(endpointNeedle)}%`);
      clauses.push(
        `(COALESCE(cb."callbackUrl", '') ILIKE $${params.length} OR d."callbackId"::text ILIKE $${params.length})`,
      );
    }
    if (statusCodeFilter !== null) {
      params.push(statusCodeFilter);
      clauses.push(`d."lastStatusCode" = $${params.length}`);
    }

    params.push(limit);
    const limitIdx = params.length;
    const extraWhere =
      clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : "";

    const rows = await this.runQuery<RawA2aFailureRow>(
      `SELECT
         d."id" AS "id",
         d."callbackId" AS "callbackId",
         d."taskId" AS "taskId",
         d."event" AS "event",
         d."payloadJson" AS "payloadJson",
         d."status" AS "status",
         d."attemptCount" AS "attemptCount",
         d."lastStatusCode" AS "lastStatusCode",
         d."lastError" AS "lastError",
         d."lastDurationMs" AS "lastDurationMs",
         COALESCE(d."updatedAt", d."createdAt") AS "failedAt",
         cb."callbackUrl" AS "callbackUrl"
       FROM "a2a_callback_deliveries" d
       LEFT JOIN "a2a_task_callbacks" cb ON cb."id" = d."callbackId"
       WHERE (
         d."status" = 'dead'
         OR (d."status" = 'pending' AND d."attemptCount" > 0 AND d."lastError" IS NOT NULL)
       )
         AND COALESCE(d."updatedAt", d."createdAt") >= $1
         AND COALESCE(d."updatedAt", d."createdAt") <= $2${extraWhere}
       ORDER BY COALESCE(d."updatedAt", d."createdAt") DESC, d."id" DESC
       LIMIT $${limitIdx}`,
      params,
    );

    return rows.map((row) => {
      const error = sanitizeErrorMessage(row.lastError);
      const statusCode =
        toNullableInt(row.lastStatusCode) ??
        extractHttpStatusCode(row.lastError);
      return {
        id: row.id,
        source: "a2a_callback",
        replayable: false,
        targetId: row.callbackId,
        channel: "a2a_callback",
        endpoint: row.callbackUrl ? sanitizeEndpointUrl(row.callbackUrl) : null,
        eventType: row.event,
        statusCode,
        errorCategory: classifyDeliveryError(statusCode, error),
        error,
        attempts: toNonNegInt(row.attemptCount),
        durationMs: toNullableInt(row.lastDurationMs),
        failedAt: toIso(row.failedAt) ?? new Date(0).toISOString(),
        payloadPreview: sanitizePayloadPreview(row.payloadJson),
      };
    });
  }

  // ── Internal: Endpoint scorecard SQL queries ─────────────────────────────

  private async queryEventSubscriptionEndpoints(
    since: Date,
  ): Promise<DeliveryDiagnosticsEndpointScorecardDto[]> {
    const [subRows, outboxByTypeRows] = await Promise.all([
      this.runQuery<RawEventSubEndpointRow>(
        `SELECT
           s."id" AS "id",
           s."url" AS "url",
           s."enabled" AS "enabled",
           s."eventTypes" AS "eventTypes",
           s."consecutiveFailures" AS "consecutiveFailures",
           s."lastFailureAt" AS "lastFailureAt",
           s."lastFailureError" AS "lastFailureError",
           COUNT(dl."id")::int AS "deadLetterCount",
           COUNT(dl."id") FILTER (WHERE dl."createdAt" >= $1)::int AS "failedInWindow",
           MAX(dl."createdAt") AS "lastDeadLetterAt",
           (
             SELECT dl2."error"
             FROM "event_subscription_dead_letters" dl2
             WHERE dl2."subscriptionId" = s."id"
             ORDER BY dl2."createdAt" DESC, dl2."id" DESC
             LIMIT 1
           ) AS "latestDlError"
         FROM "event_subscriptions" s
         LEFT JOIN "event_subscription_dead_letters" dl
           ON dl."subscriptionId" = s."id"
         GROUP BY s."id", s."url", s."enabled", s."eventTypes", s."consecutiveFailures", s."lastFailureAt", s."lastFailureError", s."createdAt"
         ORDER BY s."consecutiveFailures" DESC, COUNT(dl."id") DESC, s."createdAt" DESC
         LIMIT $2`,
        [since, MAX_ENDPOINT_ROWS_PER_SOURCE],
      ),
      this.runQuery<RawOutboxDispatchedByTypeRow>(
        `SELECT
           "eventType" AS "eventType",
           COUNT(*)::int AS "deliveredInWindow"
         FROM "event_outbox"
         WHERE "dispatchedAt" IS NOT NULL
           AND "dispatchedAt" >= $1
         GROUP BY "eventType"`,
        [since],
      ).catch((): RawOutboxDispatchedByTypeRow[] => []),
    ]);

    const deliveredByType = new Map<string, number>();
    for (const row of outboxByTypeRows) {
      deliveredByType.set(row.eventType, toNonNegInt(row.deliveredInWindow));
    }

    return subRows.map((row): DeliveryDiagnosticsEndpointScorecardDto => {
      const eventTypes = Array.isArray(row.eventTypes) ? row.eventTypes : [];
      let deliveredInWindow = 0;
      if (row.enabled) {
        for (const et of eventTypes) {
          deliveredInWindow += deliveredByType.get(et) ?? 0;
        }
      }
      const failedInWindow = toNonNegInt(row.failedInWindow);
      const deadLetterCount = toNonNegInt(row.deadLetterCount);
      const consecutiveFailures = toNonNegInt(row.consecutiveFailures);
      const latest = pickLatestErrorAndTime(
        row.lastFailureError,
        toDate(row.lastFailureAt),
        row.latestDlError,
        toDate(row.lastDeadLetterAt),
      );
      const statusCode = extractHttpStatusCode(latest.error);
      const lastErrorCategory = latest.error
        ? classifyDeliveryError(statusCode, latest.error)
        : null;
      const successRate = computeSuccessRate(deliveredInWindow, failedInWindow);
      const assessment = classifyEndpointHealth({
        deliveredInWindow,
        failedInWindow,
        deadLetterCount,
        consecutiveFailures,
        successRate,
        lastErrorCategory,
      });

      return {
        source: "event_subscription",
        targetId: row.id,
        channel: inferChannelFromUrl(row.url),
        endpoint: sanitizeEndpointUrl(row.url),
        enabled: Boolean(row.enabled),
        status: assessment.status,
        recommendedAction: assessment.recommendedAction,
        recommendation: assessment.recommendation,
        successRate,
        deliveredInWindow,
        failedInWindow,
        deadLetterCount,
        consecutiveFailures,
        p95LatencyMs: null,
        lastFailureAt: toIso(latest.at),
        lastError: latest.error,
        lastErrorCategory,
      };
    });
  }

  private async queryNotificationEndpoints(
    since: Date,
    now: Date,
  ): Promise<DeliveryDiagnosticsEndpointScorecardDto[]> {
    const [configRows, auditRows] = await Promise.all([
      this.runQuery<RawNotificationChannelConfigRow>(
        `SELECT
           "key",
           "enabled",
           ("config" IS NOT NULL AND "config"::text NOT IN ('{}', 'null')) AS "configured",
           "updatedAt"
         FROM "notification_channel_configs"
         ORDER BY "key" ASC`,
      ).catch((): RawNotificationChannelConfigRow[] => []),
      this.queryNotificationFailureAuditRows(
        since,
        now,
        MAX_NOTIFICATION_AUDIT_SCAN,
      ),
    ]);

    const channelMap = new Map<
      string,
      {
        enabled: boolean;
        failedInWindow: number;
        lastFailureAt: Date | null;
        lastError: string | null;
        lastStatusCode: number | null;
      }
    >();

    for (const cfg of configRows) {
      channelMap.set(cfg.key, {
        enabled: Boolean(cfg.enabled),
        failedInWindow: 0,
        lastFailureAt: null,
        lastError: null,
        lastStatusCode: null,
      });
    }

    for (const row of auditRows) {
      const parsed = parseNotificationAuditDetail(row.detail, row.resource);
      const rowDate = toDate(row.createdAt);
      for (const ch of parsed.channels) {
        const entry = channelMap.get(ch) ?? {
          enabled: true,
          failedInWindow: 0,
          lastFailureAt: null,
          lastError: null,
          lastStatusCode: null,
        };
        entry.failedInWindow += 1;
        if (
          rowDate &&
          (!entry.lastFailureAt ||
            rowDate.getTime() > entry.lastFailureAt.getTime())
        ) {
          entry.lastFailureAt = rowDate;
          entry.lastError = parsed.error;
          entry.lastStatusCode = parsed.statusCode;
        }
        channelMap.set(ch, entry);
      }
    }

    const scorecards: DeliveryDiagnosticsEndpointScorecardDto[] = [];
    for (const [key, entry] of channelMap.entries()) {
      const lastErrorCategory = entry.lastError
        ? classifyDeliveryError(entry.lastStatusCode, entry.lastError)
        : null;
      // Notification channels only persist terminal failure audits (successes are
      // tracked in Prometheus counters), so successRate is null when clean and 0
      // when failures occurred in window.
      const successRate = entry.failedInWindow > 0 ? 0 : null;
      const consecutiveFailures = entry.failedInWindow;
      const assessment = classifyEndpointHealth({
        deliveredInWindow: 0,
        failedInWindow: entry.failedInWindow,
        deadLetterCount: 0,
        consecutiveFailures,
        successRate: entry.failedInWindow >= 3 ? 0 : null,
        lastErrorCategory,
      });

      scorecards.push({
        source: "notification",
        targetId: `notification:${key}`,
        channel: key,
        endpoint: `channel:${key}`,
        enabled: entry.enabled,
        status: assessment.status,
        recommendedAction: assessment.recommendedAction,
        recommendation: assessment.recommendation,
        successRate,
        deliveredInWindow: 0,
        failedInWindow: entry.failedInWindow,
        deadLetterCount: 0,
        consecutiveFailures,
        p95LatencyMs: null,
        lastFailureAt: toIso(entry.lastFailureAt),
        lastError: entry.lastError,
        lastErrorCategory,
      });
    }

    return scorecards;
  }

  private async queryApprovalImEndpoints(
    since: Date,
  ): Promise<DeliveryDiagnosticsEndpointScorecardDto[]> {
    const [aggRows, recentRows] = await Promise.all([
      this.runQuery<RawApprovalImEndpointRow>(
        `SELECT
           c."channel" AS "channel",
           COUNT(*) FILTER (
             WHERE c."status" <> 'failed'
               AND COALESCE(c."delivery" ->> c."channel", 'sent') NOT IN ('failed', 'blocked')
           )::int AS "deliveredInWindow",
           COUNT(*) FILTER (
             WHERE c."status" = 'failed'
               OR COALESCE(c."delivery" ->> c."channel", '') IN ('failed', 'blocked')
           )::int AS "failedInWindow",
           MAX(COALESCE(c."updatedAt", c."createdAt")) FILTER (
             WHERE c."status" = 'failed'
               OR COALESCE(c."delivery" ->> c."channel", '') IN ('failed', 'blocked')
           ) AS "lastFailureAt",
           (
             SELECT COALESCE(
               NULLIF(c2."decisionReason", ''),
               'IM card delivery ' || COALESCE(c2."delivery" ->> c2."channel", c2."status")
             )
             FROM "approval_im_cards" c2
             WHERE c2."channel" = c."channel"
               AND (
                 c2."status" = 'failed'
                 OR COALESCE(c2."delivery" ->> c2."channel", '') IN ('failed', 'blocked')
               )
             ORDER BY COALESCE(c2."updatedAt", c2."createdAt") DESC, c2."id" DESC
             LIMIT 1
           ) AS "lastError"
         FROM "approval_im_cards" c
         WHERE c."createdAt" >= $1
         GROUP BY c."channel"
         ORDER BY c."channel" ASC`,
        [since],
      ),
      this.runQuery<RawApprovalImRecentStatusRow>(
        `SELECT
           "channel",
           ("status" = 'failed' OR COALESCE("delivery" ->> "channel", '') IN ('failed', 'blocked')) AS "isFailed"
         FROM (
           SELECT
             "channel",
             "status",
             "delivery",
             ROW_NUMBER() OVER (PARTITION BY "channel" ORDER BY "createdAt" DESC, "id" DESC) AS rn
           FROM "approval_im_cards"
         ) ranked
         WHERE rn <= 20
         ORDER BY "channel" ASC, rn ASC`,
      ).catch((): RawApprovalImRecentStatusRow[] => []),
    ]);

    const consecutiveByChannel = new Map<string, number>();
    const streakBroken = new Set<string>();
    for (const r of recentRows) {
      if (streakBroken.has(r.channel)) continue;
      if (r.isFailed) {
        consecutiveByChannel.set(
          r.channel,
          (consecutiveByChannel.get(r.channel) ?? 0) + 1,
        );
      } else {
        streakBroken.add(r.channel);
      }
    }

    return aggRows.map((row): DeliveryDiagnosticsEndpointScorecardDto => {
      const deliveredInWindow = toNonNegInt(row.deliveredInWindow);
      const failedInWindow = toNonNegInt(row.failedInWindow);
      const consecutiveFailures = consecutiveByChannel.get(row.channel) ?? 0;
      const lastError = sanitizeErrorMessage(row.lastError);
      const statusCode = extractHttpStatusCode(row.lastError);
      const lastErrorCategory = lastError
        ? classifyDeliveryError(statusCode, lastError)
        : null;
      const successRate = computeSuccessRate(deliveredInWindow, failedInWindow);
      const assessment = classifyEndpointHealth({
        deliveredInWindow,
        failedInWindow,
        deadLetterCount: 0,
        consecutiveFailures,
        successRate,
        lastErrorCategory,
      });

      return {
        source: "approval_im",
        targetId: `approval_im:${row.channel}`,
        channel: row.channel,
        endpoint: `im:${row.channel}`,
        enabled: true,
        status: assessment.status,
        recommendedAction: assessment.recommendedAction,
        recommendation: assessment.recommendation,
        successRate,
        deliveredInWindow,
        failedInWindow,
        deadLetterCount: 0,
        consecutiveFailures,
        p95LatencyMs: null,
        lastFailureAt: toIso(row.lastFailureAt),
        lastError,
        lastErrorCategory,
      };
    });
  }

  private async queryA2aEndpoints(
    since: Date,
  ): Promise<DeliveryDiagnosticsEndpointScorecardDto[]> {
    const rows = await this.runQuery<RawA2aEndpointRow>(
      `SELECT
         cb."id" AS "callbackId",
         cb."callbackUrl" AS "callbackUrl",
         cb."enabled" AS "enabled",
         COUNT(d."id") FILTER (
           WHERE d."status" = 'succeeded'
             AND COALESCE(d."succeededAt", d."updatedAt", d."createdAt") >= $1
         )::int AS "deliveredInWindow",
         COUNT(d."id") FILTER (
           WHERE (
             d."status" = 'dead'
             OR (d."status" = 'pending' AND d."attemptCount" > 0 AND d."lastError" IS NOT NULL)
           )
             AND COALESCE(d."updatedAt", d."createdAt") >= $1
         )::int AS "failedInWindow",
         COUNT(d."id") FILTER (WHERE d."status" = 'dead')::int AS "deadLetterCount",
         PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY d."lastDurationMs") FILTER (
           WHERE d."lastDurationMs" IS NOT NULL
             AND d."lastDurationMs" >= 0
             AND COALESCE(d."succeededAt", d."updatedAt", d."createdAt") >= $1
         ) AS "p95LatencyMs",
         MAX(COALESCE(d."updatedAt", d."createdAt")) FILTER (
           WHERE d."status" = 'dead'
             OR (d."status" = 'pending' AND d."attemptCount" > 0 AND d."lastError" IS NOT NULL)
         ) AS "lastFailureAt",
         (
           SELECT d2."lastError"
           FROM "a2a_callback_deliveries" d2
           WHERE d2."callbackId" = cb."id"
             AND (d2."status" = 'dead' OR (d2."status" = 'pending' AND d2."attemptCount" > 0 AND d2."lastError" IS NOT NULL))
           ORDER BY COALESCE(d2."updatedAt", d2."createdAt") DESC, d2."id" DESC
           LIMIT 1
         ) AS "lastError",
         (
           SELECT d2."lastStatusCode"
           FROM "a2a_callback_deliveries" d2
           WHERE d2."callbackId" = cb."id"
             AND (d2."status" = 'dead' OR (d2."status" = 'pending' AND d2."attemptCount" > 0 AND d2."lastError" IS NOT NULL))
           ORDER BY COALESCE(d2."updatedAt", d2."createdAt") DESC, d2."id" DESC
           LIMIT 1
         ) AS "lastStatusCode",
         (
           SELECT COUNT(*)::int
           FROM "a2a_callback_deliveries" d3
           WHERE d3."callbackId" = cb."id"
             AND (d3."status" = 'dead' OR (d3."status" = 'pending' AND d3."attemptCount" > 0 AND d3."lastError" IS NOT NULL))
             AND COALESCE(d3."updatedAt", d3."createdAt") > COALESCE(
               (
                 SELECT MAX(COALESCE(d4."succeededAt", d4."updatedAt", d4."createdAt"))
                 FROM "a2a_callback_deliveries" d4
                 WHERE d4."callbackId" = cb."id" AND d4."status" = 'succeeded'
               ),
               TO_TIMESTAMP(0)
             )
         ) AS "consecutiveFailures"
       FROM "a2a_task_callbacks" cb
       LEFT JOIN "a2a_callback_deliveries" d ON d."callbackId" = cb."id"
       GROUP BY cb."id", cb."callbackUrl", cb."enabled", cb."createdAt"
       ORDER BY COUNT(d."id") FILTER (WHERE d."status" = 'dead') DESC, cb."createdAt" DESC
       LIMIT $2`,
      [since, MAX_ENDPOINT_ROWS_PER_SOURCE],
    );

    return rows.map((row) => {
      const deliveredInWindow = toNonNegInt(row.deliveredInWindow);
      const failedInWindow = toNonNegInt(row.failedInWindow);
      const deadLetterCount = toNonNegInt(row.deadLetterCount);
      const consecutiveFailures = toNonNegInt(row.consecutiveFailures);
      const lastError = sanitizeErrorMessage(row.lastError);
      const statusCode =
        toNullableInt(row.lastStatusCode) ??
        extractHttpStatusCode(row.lastError);
      const lastErrorCategory = lastError
        ? classifyDeliveryError(statusCode, lastError)
        : null;
      const successRate = computeSuccessRate(deliveredInWindow, failedInWindow);
      const assessment = classifyEndpointHealth({
        deliveredInWindow,
        failedInWindow,
        deadLetterCount,
        consecutiveFailures,
        successRate,
        lastErrorCategory,
      });

      return {
        source: "a2a_callback",
        targetId: row.callbackId,
        channel: "a2a_callback",
        endpoint: sanitizeEndpointUrl(row.callbackUrl),
        enabled: Boolean(row.enabled),
        status: assessment.status,
        recommendedAction: assessment.recommendedAction,
        recommendation: assessment.recommendation,
        successRate,
        deliveredInWindow,
        failedInWindow,
        deadLetterCount,
        consecutiveFailures,
        p95LatencyMs: toNullableNumber(row.p95LatencyMs),
        lastFailureAt: toIso(row.lastFailureAt),
        lastError,
        lastErrorCategory,
      };
    });
  }

  // ── Internal: Replay dead-letter loader ──────────────────────────────────

  private async loadDeadLettersForReplay(
    deliveryIds: readonly string[],
    includeSigningSecret: boolean,
  ): Promise<RawReplayDeadLetterRow[]> {
    if (deliveryIds.length === 0) return [];
    const secretCol = includeSigningSecret ? `, s."secret" AS "subSecret"` : "";
    return this.runQuery<RawReplayDeadLetterRow>(
      `SELECT
         dl."id" AS "id",
         dl."subscriptionId" AS "subscriptionId",
         dl."eventType" AS "eventType",
         dl."payload" AS "payload",
         dl."error" AS "error",
         dl."attempts" AS "attempts",
         dl."createdAt" AS "createdAt",
         s."id" AS "subId",
         s."userId" AS "subUserId",
         s."eventTypes" AS "subEventTypes",
         s."filter" AS "subFilter",
         s."url" AS "subUrl",
         s."enabled" AS "subEnabled",
         s."consecutiveFailures" AS "subConsecutiveFailures",
         s."lastFailureAt" AS "subLastFailureAt",
         s."lastFailureError" AS "subLastFailureError",
         s."createdAt" AS "subCreatedAt",
         s."updatedAt" AS "subUpdatedAt"${secretCol}
       FROM "event_subscription_dead_letters" dl
       LEFT JOIN "event_subscriptions" s ON s."id" = dl."subscriptionId"
       WHERE dl."id" = ANY($1::uuid[])`,
      [deliveryIds],
    );
  }
}
