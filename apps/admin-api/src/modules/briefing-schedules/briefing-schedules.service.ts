// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1652 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { randomUUID } from "node:crypto";

import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ModuleRef } from "@nestjs/core";
import { Cron } from "@nestjs/schedule";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import axios from "axios";
import { DataSource, type FindOptionsWhere, Repository } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { sanitizeLogText } from "../../common/utils/execution-summary.util";
import {
  assertAndPinHttpUrl,
  assertSafeHttpUrl,
  pinnedAxiosConfig,
  type PinnedHttpTarget,
} from "../../common/utils/safe-http.util";
import { AuditService } from "../audit/audit.service";
import {
  AlertChannel,
  NotificationService,
} from "../notification/notification.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { BriefingScheduleErrors } from "./briefing-schedules.errors";
import type {
  BriefingDigestPreviewResponseDto,
  BriefingScheduleListResponseDto,
  BriefingScheduleRunNowResponseDto,
  BriefingScheduleViewDto,
  CreateBriefingScheduleDto,
  DeleteBriefingScheduleResponseDto,
  ListBriefingSchedulesQueryDto,
  UpdateBriefingScheduleDto,
} from "./dto/briefing-schedules.dto";
import {
  BRIEFING_DEFAULT_TIMEZONE,
  BRIEFING_DEFAULT_WINDOW_HOURS,
  BRIEFING_MAX_WINDOW_HOURS,
  BRIEFING_MIN_WINDOW_HOURS,
  BriefingSchedule,
  type BriefingDeliveryChannel,
  type BriefingRunStatus,
} from "./entities/briefing-schedule.entity";
import {
  computeNextBriefingRuns,
  hashDeliveryTarget,
  isValidBriefingTimezone,
  matchesBriefingCronAt,
  parseBriefingCron,
  redactDeliveryTarget,
  renderCostAnomalyDigest,
  renderDutySummaryDigest,
  renderFailureParetoDigest,
  renderOpsBriefingDigest,
  scrubDigestText,
  validateNonWebhookTarget,
  type CostAnomalyModelItem,
  type DutyFailingTriggerItem,
  type DutyPendingToolItem,
  type FailureParetoReasonItem,
  type FailureParetoTaskItem,
  type RenderedBriefingDigest,
} from "./renderer.util";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const MAX_NEXT_RUNS_PREVIEW = 3;
const MAX_SUMMARY_CHARS = 500;
const WEBHOOK_TIMEOUT_MS = 10_000;
const AUDIT_RESOURCE = "briefing_schedules";
const QUIET_SKIP_REASON = "NO_ANOMALIES";
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

interface ActorInfo {
  userId?: number;
  username?: string;
}

interface RawCountRow {
  count?: number | string | null;
}

interface RawExecOverviewRow {
  total?: number | string | null;
  succeeded?: number | string | null;
  failed?: number | string | null;
  timeout?: number | string | null;
  running?: number | string | null;
}

interface RawApprovalsRow {
  pendingCount?: number | string | null;
  oldestCreatedAt?: Date | string | null;
}

interface RawSessionsRow {
  totalInWindow?: number | string | null;
  runningCount?: number | string | null;
  waitingInputCount?: number | string | null;
  failedCount?: number | string | null;
  budgetExceededCount?: number | string | null;
  succeededCount?: number | string | null;
}

interface RawTriggersRow {
  totalRuns?: number | string | null;
  succeededRuns?: number | string | null;
  failedRuns?: number | string | null;
  skippedRuns?: number | string | null;
  runningRuns?: number | string | null;
  avgDurationMs?: number | string | null;
}

interface RawUsageWindowRow {
  totalCalls?: number | string | null;
  failedCalls?: number | string | null;
  quotaRejectedCalls?: number | string | null;
  tokensIn?: number | string | null;
  tokensOut?: number | string | null;
  cachedTokens?: number | string | null;
  avgLatencyMs?: number | string | null;
  fallbackHopsTotal?: number | string | null;
}

interface RawUsageModelRow {
  providerId?: string | null;
  model?: string | null;
  calls?: number | string | null;
  failedCalls?: number | string | null;
  quotaRejectedCalls?: number | string | null;
  tokensIn?: number | string | null;
  tokensOut?: number | string | null;
  cachedTokens?: number | string | null;
}

interface RawTopFailingTaskRow {
  taskId?: string | null;
  taskName?: string | null;
  failCount?: number | string | null;
  lastError?: string | null;
}

interface RawFailureReasonRow {
  reason?: string | null;
  count?: number | string | null;
}

interface RawFailingTriggerRow {
  triggerId?: string | null;
  employeeId?: string | null;
  status?: string | null;
  errorSummary?: string | null;
  skipReason?: string | null;
}

interface RawPendingToolRow {
  toolName?: string | null;
  pendingCount?: number | string | null;
}

interface RawChannelRouteRow {
  id?: string;
  platform?: string;
  reply_webhook_url?: string | null;
  enabled?: boolean;
}

interface RawUserIdRow {
  id?: number | string;
}

function toNonNegInt(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.trunc(num);
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function toIso(value: Date | string): string {
  const parsed = toDate(value);
  return parsed ? parsed.toISOString() : String(value);
}

function resolveActor(user?: RequestUser | null): ActorInfo {
  if (!user) return {};
  if (isApiKeyUser(user)) {
    return {
      userId: user.userId,
      username: user.keyPrefix,
    };
  }
  return {
    userId: user.id,
    username: user.username,
  };
}

function normalizeWindowHours(raw?: number): number {
  const value = raw ?? BRIEFING_DEFAULT_WINDOW_HOURS;
  if (
    !Number.isInteger(value) ||
    value < BRIEFING_MIN_WINDOW_HOURS ||
    value > BRIEFING_MAX_WINDOW_HOURS
  ) {
    throw BriefingScheduleErrors.invalidInput(
      `windowHours 必须是 ${BRIEFING_MIN_WINDOW_HOURS}–${BRIEFING_MAX_WINDOW_HOURS} 之间的整数`,
    );
  }
  return value;
}

function normalizeOptionalProjectId(
  raw: string | null | undefined,
): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isUuidShape(trimmed)) {
    throw BriefingScheduleErrors.invalidInput("projectId 必须是合法的 UUID");
  }
  return trimmed;
}

function normalizeScheduleName(raw: string): string {
  const cleaned = sanitizeLogText(raw).trim();
  if (!cleaned || cleaned.length > 120) {
    throw BriefingScheduleErrors.invalidInput(
      "name 不能为空且长度不得超过 120 个字符",
    );
  }
  return cleaned;
}

function truncateSummary(text: string): string {
  const scrubbed = scrubDigestText(text, MAX_SUMMARY_CHARS);
  return scrubbed ?? "";
}

function mapPlatformToAlertChannel(platform: string): AlertChannel | null {
  switch (platform.toLowerCase()) {
    case "wecom":
      return AlertChannel.WECOM;
    case "dingtalk":
      return AlertChannel.DINGTALK;
    case "feishu":
      return AlertChannel.FEISHU;
    case "slack":
      return AlertChannel.SLACK;
    default:
      return null;
  }
}

/**
 * 定时主动运维简报与订阅投递引擎服务。
 *
 * 职责边界：
 * - 管理 `briefing_schedules` 订阅规则（严格 5 字段 Cron + IANA 时区 + 渠道目标校验 + Webhook SSRF 防护）；
 * - 按需（`preview` / `run-now`）或定时（`@Cron` + Leader 门禁 + 异常闸）从已验证运行态表聚合四类简报；
 * - 支持 `onlyIfAnomalies` 静默降噪（无异常记 `skipped_quiet` / `NO_ANOMALIES`，零垃圾轰炸）；
 * - 全链路凭据脱敏：API 读面、日志、审计落证与错误摘要均不暴露 Webhook Token/Secret。
 */
@Injectable()
export class BriefingSchedulesService {
  private readonly logger = new Logger(BriefingSchedulesService.name);

  constructor(
    @InjectRepository(BriefingSchedule)
    private readonly repo: Repository<BriefingSchedule>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly config?: ConfigService | null,
    @Optional()
    private readonly audit?: AuditService | null,
    @Optional()
    private readonly leaderGate?: LeaderGateService | null,
    @Optional()
    @Inject(ModuleRef)
    private readonly moduleRef?: ModuleRef | null,
  ) {}

  // ── 定时扫描引擎 ────────────────────────────────────────────────────────

  /**
   * 每分钟扫描到期启用的简报订阅：Leader 门禁 + 顶层异常闸（防多副本重复投递与未捕获拒绝）。
   */
  @Cron("*/1 * * * *")
  async sweepDueSchedules(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      return;
    }
    await guardedCron("briefing_schedules.sweepDueSchedules", this.logger, () =>
      this.sweepDueSchedulesBody(),
    );
  }

  /** 定时扫描主逻辑（独立于 `@Cron` 便于单测直接驱动）。 */
  async sweepDueSchedulesBody(now: Date = new Date()): Promise<number> {
    const schedules = await this.repo.find({
      where: { enabled: true },
    });
    if (schedules.length === 0) return 0;

    const currentMinuteStart = new Date(
      Math.floor(now.getTime() / MS_PER_MINUTE) * MS_PER_MINUTE,
    );
    let executedCount = 0;

    for (const schedule of schedules) {
      if (!matchesBriefingCronAt(schedule.cronExpr, schedule.timezone, now)) {
        continue;
      }
      if (
        schedule.lastRunAt &&
        schedule.lastRunAt.getTime() >= currentMinuteStart.getTime()
      ) {
        continue;
      }

      // CAS 占位：确保同分钟内最多只有一个执行者领取本条订阅
      const claimed = await this.claimScheduleSlot(
        schedule.id,
        currentMinuteStart,
        now,
      );
      if (!claimed) continue;

      try {
        await this.executeDeliveryForSchedule(schedule, undefined, now);
        executedCount += 1;
      } catch (err: unknown) {
        const safeErr =
          scrubDigestText(
            err instanceof Error ? err.message : String(err),
            200,
          ) ?? "unexpected_error";
        this.logger.warn(
          `[briefing-schedules] scheduled execution failed for ${schedule.id}: ${safeErr}`,
        );
      }
    }

    return executedCount;
  }

  private async claimScheduleSlot(
    id: string,
    minuteStart: Date,
    now: Date,
  ): Promise<boolean> {
    if (typeof this.repo.createQueryBuilder !== "function") {
      return true;
    }
    const res = await this.repo
      .createQueryBuilder()
      .update(BriefingSchedule)
      .set({
        lastRunAt: now,
        updatedAt: now,
      })
      .where("id = :id", { id })
      .andWhere("enabled = true")
      .andWhere("(last_run_at IS NULL OR last_run_at < :minuteStart)", {
        minuteStart,
      })
      .execute();
    return (res.affected ?? 0) > 0;
  }

  // ── 订阅 CRUD 接口 ──────────────────────────────────────────────────────

  /** 分页列出简报订阅规则（响应内 `deliveryTarget` 已脱敏并附带下次触发时间预览）。 */
  async list(
    query: ListBriefingSchedulesQueryDto = {},
    now: Date = new Date(),
  ): Promise<BriefingScheduleListResponseDto> {
    const where: FindOptionsWhere<BriefingSchedule> = {};
    if (query.digestKind !== undefined) {
      where.digestKind = query.digestKind;
    }
    if (query.deliveryChannel !== undefined) {
      where.deliveryChannel = query.deliveryChannel;
    }
    if (query.enabled !== undefined) {
      where.enabled = query.enabled;
    }
    if (query.projectId !== undefined) {
      where.projectId =
        normalizeOptionalProjectId(query.projectId) ?? undefined;
    }

    const limit = Math.min(
      MAX_LIST_LIMIT,
      Math.max(1, Math.trunc(query.limit ?? DEFAULT_LIST_LIMIT)),
    );
    const offset = Math.max(0, Math.trunc(query.offset ?? 0));

    const [rows, total] = await this.repo.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      take: limit,
      skip: offset,
    });

    return {
      items: rows.map((row) => this.toView(row, now)),
      total,
    };
  }

  /** 创建简报订阅规则（强校验 Cron/时区/SSRF 并落审计）。 */
  async create(
    dto: CreateBriefingScheduleDto,
    user?: RequestUser,
    now: Date = new Date(),
  ): Promise<BriefingScheduleViewDto> {
    const name = normalizeScheduleName(dto.name);
    const parsedCron = parseBriefingCron(dto.cronExpr);
    if (!parsedCron) {
      throw BriefingScheduleErrors.invalidCron(
        `表达式 "${sanitizeLogText(dto.cronExpr)}" 不是合法的标准 5 字段 Cron`,
      );
    }

    const timezone =
      (dto.timezone ?? BRIEFING_DEFAULT_TIMEZONE).trim() ||
      BRIEFING_DEFAULT_TIMEZONE;
    if (!isValidBriefingTimezone(timezone)) {
      throw BriefingScheduleErrors.invalidTimezone(
        `"${sanitizeLogText(timezone)}" 不是合法的 IANA 时区`,
      );
    }

    const windowHours = normalizeWindowHours(dto.windowHours);
    const projectId = normalizeOptionalProjectId(dto.projectId);
    const normalizedTarget = await this.validateDeliveryTarget(
      dto.deliveryChannel,
      dto.deliveryTarget,
    );

    const actor = resolveActor(user);
    const entity = this.repo.create({
      name,
      digestKind: dto.digestKind,
      enabled: dto.enabled ?? true,
      cronExpr: parsedCron.canonical,
      timezone,
      windowHours,
      projectId,
      deliveryChannel: dto.deliveryChannel,
      deliveryTarget: normalizedTarget,
      onlyIfAnomalies: dto.onlyIfAnomalies ?? false,
      lastRunAt: null,
      lastStatus: null,
      lastSummary: null,
      createdBy: actor.userId ?? null,
    });

    const saved = await this.repo.save(entity);
    const maskedTarget = redactDeliveryTarget(
      saved.deliveryChannel,
      saved.deliveryTarget,
    ).masked;

    await this.safeAudit(async () => {
      await this.audit?.log({
        userId: actor.userId,
        username: actor.username,
        action: "briefing_schedules.create",
        resource: AUDIT_RESOURCE,
        resourceId: saved.id,
        detail: {
          name: saved.name,
          digestKind: saved.digestKind,
          enabled: saved.enabled,
          cronExpr: saved.cronExpr,
          timezone: saved.timezone,
          windowHours: saved.windowHours,
          projectId: saved.projectId,
          deliveryChannel: saved.deliveryChannel,
          deliveryTarget: maskedTarget,
          deliveryTargetHash: hashDeliveryTarget(saved.deliveryTarget),
          onlyIfAnomalies: saved.onlyIfAnomalies,
        },
      });
    }, "briefing_schedules.create");

    return this.toView(saved, now);
  }

  /** 局部更新简报订阅规则（渠道或目标变更均重新执行校验与 SSRF 防护，并落审计）。 */
  async update(
    id: string,
    dto: UpdateBriefingScheduleDto,
    user?: RequestUser,
    now: Date = new Date(),
  ): Promise<BriefingScheduleViewDto> {
    const existing = await this.requireById(id);
    const changedFields: string[] = [];

    if (dto.name !== undefined) {
      existing.name = normalizeScheduleName(dto.name);
      changedFields.push("name");
    }
    if (dto.digestKind !== undefined) {
      existing.digestKind = dto.digestKind;
      changedFields.push("digestKind");
    }
    if (dto.enabled !== undefined) {
      existing.enabled = dto.enabled;
      changedFields.push("enabled");
    }
    if (dto.cronExpr !== undefined) {
      const parsedCron = parseBriefingCron(dto.cronExpr);
      if (!parsedCron) {
        throw BriefingScheduleErrors.invalidCron(
          `表达式 "${sanitizeLogText(dto.cronExpr)}" 不是合法的标准 5 字段 Cron`,
        );
      }
      existing.cronExpr = parsedCron.canonical;
      changedFields.push("cronExpr");
    }
    if (dto.timezone !== undefined) {
      const tz = dto.timezone.trim();
      if (!isValidBriefingTimezone(tz)) {
        throw BriefingScheduleErrors.invalidTimezone(
          `"${sanitizeLogText(tz)}" 不是合法的 IANA 时区`,
        );
      }
      existing.timezone = tz;
      changedFields.push("timezone");
    }
    if (dto.windowHours !== undefined) {
      existing.windowHours = normalizeWindowHours(dto.windowHours);
      changedFields.push("windowHours");
    }
    if (dto.projectId !== undefined) {
      existing.projectId = normalizeOptionalProjectId(dto.projectId);
      changedFields.push("projectId");
    }
    if (dto.onlyIfAnomalies !== undefined) {
      existing.onlyIfAnomalies = dto.onlyIfAnomalies;
      changedFields.push("onlyIfAnomalies");
    }

    const channelChanged = dto.deliveryChannel !== undefined;
    const targetChanged = dto.deliveryTarget !== undefined;
    if (channelChanged || targetChanged) {
      const effectiveChannel = dto.deliveryChannel ?? existing.deliveryChannel;
      const effectiveTarget = dto.deliveryTarget ?? existing.deliveryTarget;
      const validatedTarget = await this.validateDeliveryTarget(
        effectiveChannel,
        effectiveTarget,
      );
      existing.deliveryChannel = effectiveChannel;
      existing.deliveryTarget = validatedTarget;
      if (channelChanged) changedFields.push("deliveryChannel");
      if (targetChanged) changedFields.push("deliveryTarget");
    }

    const saved = await this.repo.save(existing);
    const actor = resolveActor(user);
    const maskedTarget = redactDeliveryTarget(
      saved.deliveryChannel,
      saved.deliveryTarget,
    ).masked;

    await this.safeAudit(async () => {
      await this.audit?.log({
        userId: actor.userId,
        username: actor.username,
        action: "briefing_schedules.update",
        resource: AUDIT_RESOURCE,
        resourceId: saved.id,
        detail: {
          changedFields,
          enabled: saved.enabled,
          digestKind: saved.digestKind,
          cronExpr: saved.cronExpr,
          timezone: saved.timezone,
          deliveryChannel: saved.deliveryChannel,
          deliveryTarget: maskedTarget,
          deliveryTargetHash: hashDeliveryTarget(saved.deliveryTarget),
          onlyIfAnomalies: saved.onlyIfAnomalies,
        },
      });
    }, "briefing_schedules.update");

    return this.toView(saved, now);
  }

  /** 删除简报订阅规则并落审计。 */
  async remove(
    id: string,
    user?: RequestUser,
  ): Promise<DeleteBriefingScheduleResponseDto> {
    const existing = await this.requireById(id);
    await this.repo.delete(existing.id);

    const actor = resolveActor(user);
    await this.safeAudit(async () => {
      await this.audit?.log({
        userId: actor.userId,
        username: actor.username,
        action: "briefing_schedules.delete",
        resource: AUDIT_RESOURCE,
        resourceId: existing.id,
        detail: {
          name: existing.name,
          digestKind: existing.digestKind,
          deliveryChannel: existing.deliveryChannel,
        },
      });
    }, "briefing_schedules.delete");

    return {
      deleted: true,
      id: existing.id,
    };
  }

  // ── 预览（零副作用）与一键执行投递 ──────────────────────────────────────

  /**
   * 试渲染简报预览（严格零副作用：不外发通知、不写 `last_run_at/last_status/last_summary`）。
   */
  async preview(
    id: string,
    now: Date = new Date(),
  ): Promise<BriefingDigestPreviewResponseDto> {
    const schedule = await this.requireById(id);
    const digest = await this.assembleDigest(schedule, now);
    const wouldSkipQuiet = Boolean(
      schedule.onlyIfAnomalies && !digest.hasAnomalies,
    );

    return {
      scheduleId: schedule.id,
      digestKind: schedule.digestKind,
      windowHours: schedule.windowHours,
      hasAnomalies: digest.hasAnomalies,
      wouldSkipQuiet,
      headline: digest.headline,
      markdown: digest.markdown,
      metrics: digest.metrics,
      generatedAt: digest.generatedAt,
    };
  }

  /**
   * 一键立即执行投递（命中 `onlyIfAnomalies && !hasAnomalies` 时静默跳过并记 `skipped_quiet`），
   * 持久化 `last_run_at` / `last_status` / `last_summary` 并写入审计日志。
   */
  async runNow(
    id: string,
    user?: RequestUser,
    now: Date = new Date(),
  ): Promise<BriefingScheduleRunNowResponseDto> {
    const schedule = await this.requireById(id);
    return this.executeDeliveryForSchedule(schedule, user, now);
  }

  private async executeDeliveryForSchedule(
    schedule: BriefingSchedule,
    user: RequestUser | undefined,
    now: Date,
  ): Promise<BriefingScheduleRunNowResponseDto> {
    const digest = await this.assembleDigest(schedule, now);
    const actor = resolveActor(user);
    const maskedTarget = redactDeliveryTarget(
      schedule.deliveryChannel,
      schedule.deliveryTarget,
    ).masked;

    let status: BriefingRunStatus;
    let delivered = false;
    let reason: string | null = null;
    let errorMessage: string | null = null;
    let summaryToPersist: string;

    if (schedule.onlyIfAnomalies && !digest.hasAnomalies) {
      status = "skipped_quiet";
      delivered = false;
      reason = QUIET_SKIP_REASON;
      summaryToPersist = truncateSummary(
        `${QUIET_SKIP_REASON}: ${digest.headline}`,
      );
    } else {
      try {
        await this.deliverDigest(schedule, digest, actor.userId ?? null);
        status = "sent";
        delivered = true;
        summaryToPersist = truncateSummary(digest.headline);
      } catch (err: unknown) {
        status = "failed";
        delivered = false;
        const rawErr =
          err instanceof Error ? err.message : String(err ?? "delivery_failed");
        errorMessage = scrubDigestText(rawErr, 240) ?? "delivery_failed";
        reason = "DELIVERY_FAILED";
        summaryToPersist = truncateSummary(
          `FAILED (${schedule.deliveryChannel}): ${errorMessage}`,
        );
        this.logger.warn(
          `[briefing-schedules] delivery failed schedule=${schedule.id} channel=${schedule.deliveryChannel} target=${maskedTarget}: ${errorMessage}`,
        );
      }
    }

    // adr-026-exempt: 仅回写本次投递的运行态列（lastRunAt/lastStatus/lastSummary/updatedAt），避免陈旧实体 save 覆盖并发 PATCH 或复活已删记录
    await this.repo.update(
      { id: schedule.id },
      {
        lastRunAt: now,
        lastStatus: status,
        lastSummary: summaryToPersist,
        updatedAt: now,
      },
    );

    await this.safeAudit(async () => {
      await this.audit?.log({
        userId: actor.userId,
        username: actor.username,
        action: "briefing_schedules.run",
        resource: AUDIT_RESOURCE,
        resourceId: schedule.id,
        detail: {
          digestKind: schedule.digestKind,
          windowHours: schedule.windowHours,
          deliveryChannel: schedule.deliveryChannel,
          deliveryTarget: maskedTarget,
          deliveryTargetHash: hashDeliveryTarget(schedule.deliveryTarget),
          status,
          delivered,
          hasAnomalies: digest.hasAnomalies,
          reason,
          error: errorMessage,
        },
      });
    }, "briefing_schedules.run");

    return {
      scheduleId: schedule.id,
      digestKind: schedule.digestKind,
      windowHours: schedule.windowHours,
      deliveryChannel: schedule.deliveryChannel,
      deliveryTarget: maskedTarget,
      status,
      delivered,
      hasAnomalies: digest.hasAnomalies,
      reason,
      headline: digest.headline,
      markdown: digest.markdown,
      metrics: digest.metrics,
      executedAt: now.toISOString(),
      error: errorMessage,
    };
  }

  // ── 渠道投递执行层 ──────────────────────────────────────────────────────

  private async deliverDigest(
    schedule: BriefingSchedule,
    digest: RenderedBriefingDigest,
    actorUserId: number | null,
  ): Promise<void> {
    switch (schedule.deliveryChannel) {
      case "webhook":
        await this.deliverViaWebhook(schedule.deliveryTarget, schedule, digest);
        return;
      case "inbox":
        await this.deliverViaInbox(schedule, digest, actorUserId);
        return;
      case "im_route":
        await this.deliverViaImRoute(schedule, digest);
        return;
      case "email":
        await this.deliverViaEmail(schedule, digest);
        return;
    }
  }

  /** Webhook 投递：出站复核 SSRF + DNS Pinning + 禁止 3xx 重定向跳转。 */
  private async deliverViaWebhook(
    rawUrl: string,
    schedule: BriefingSchedule,
    digest: RenderedBriefingDigest,
  ): Promise<void> {
    let pinned: PinnedHttpTarget;
    try {
      pinned = await assertAndPinHttpUrl(rawUrl, {
        allowPrivateNetwork: this.allowPrivateNetwork(),
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "SSRF policy rejected webhook URL";
      throw BriefingScheduleErrors.ssrfBlocked(
        scrubDigestText(msg, 180) ?? "SSRF policy rejected webhook URL",
      );
    }

    const payload = {
      event: "briefing.digest",
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      digestKind: digest.digestKind,
      windowHours: digest.windowHours,
      hasAnomalies: digest.hasAnomalies,
      headline: digest.headline,
      markdown: digest.markdown,
      metrics: digest.metrics,
      generatedAt: digest.generatedAt,
    };

    const pinCfg = pinnedAxiosConfig(pinned);
    await axios.post(rawUrl, payload, {
      timeout: WEBHOOK_TIMEOUT_MS,
      maxRedirects: 0,
      headers: { "Content-Type": "application/json" },
      ...pinCfg,
    });
  }

  /** 站内收件箱投递：优先经 ModuleRef 惰性调用 UserNotificationService，降级直写 user_notification。 */
  private async deliverViaInbox(
    schedule: BriefingSchedule,
    digest: RenderedBriefingDigest,
    actorUserId: number | null,
  ): Promise<void> {
    const userIds = await this.resolveInboxRecipients(
      schedule.deliveryTarget,
      schedule.createdBy ?? actorUserId,
    );
    if (userIds.length === 0) {
      throw new Error("no eligible inbox recipient resolved for target");
    }

    const userNotifService = this.resolveLazyProvider(UserNotificationService);
    const payload: Record<string, unknown> = {
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      digestKind: digest.digestKind,
      windowHours: digest.windowHours,
      hasAnomalies: digest.hasAnomalies,
      headline: digest.headline,
      markdown: digest.markdown,
      metrics: digest.metrics,
      generatedAt: digest.generatedAt,
    };

    for (const userId of userIds) {
      if (userNotifService && typeof userNotifService.create === "function") {
        await userNotifService.create({
          userId,
          kind: "briefing_digest",
          severity: digest.hasAnomalies ? "warning" : "info",
          summary: digest.headline,
          payload,
        });
      } else {
        await this.dataSource.query(
          `INSERT INTO "user_notification" ("id", "user_id", "kind", "payload", "read_at", "created_at")
           VALUES ($1, $2, $3, $4::jsonb, NULL, now())`,
          [randomUUID(), userId, "briefing_digest", JSON.stringify(payload)],
        );
      }
    }
  }

  private async resolveInboxRecipients(
    target: string,
    fallbackUserId: number | null,
  ): Promise<number[]> {
    const trimmed = target.trim();
    if (trimmed === "self") {
      return fallbackUserId && fallbackUserId > 0 ? [fallbackUserId] : [];
    }
    const single = /^user:(\d+)$/.exec(trimmed);
    if (single) {
      return [Number(single[1])];
    }
    const multi = /^users:(\d+(?:,\d+)*)$/.exec(trimmed);
    if (multi) {
      return Array.from(
        new Set(
          multi[1]
            .split(",")
            .map((v) => Number(v))
            .filter((v) => Number.isSafeInteger(v) && v > 0),
        ),
      );
    }
    if (trimmed === "admins") {
      const rows = await this.runQuery<RawUserIdRow>(
        `SELECT "id" FROM "users" WHERE "role" = 'admin' AND "isActive" = true ORDER BY "id" ASC LIMIT 50`,
      );
      return rows
        .map((r) => Number(r.id))
        .filter((id) => Number.isSafeInteger(id) && id > 0);
    }
    return [];
  }

  /** IM 路由投递：优先命中 channel_route_rules 的定向 reply_webhook_url，否则回落对应平台通知渠道。 */
  private async deliverViaImRoute(
    schedule: BriefingSchedule,
    digest: RenderedBriefingDigest,
  ): Promise<void> {
    const target = schedule.deliveryTarget.trim();
    let matchedPlatform: string | null = null;
    let routeWebhookUrl: string | null = null;

    if (isUuidShape(target)) {
      const rows = await this.runQuery<RawChannelRouteRow>(
        `SELECT "id", "platform", "reply_webhook_url", "enabled"
         FROM "channel_route_rules"
         WHERE "id" = $1
         LIMIT 1`,
        [target],
      );
      const rule = rows[0];
      if (!rule || rule.enabled === false) {
        throw new Error(`IM route rule "${target}" not found or disabled`);
      }
      matchedPlatform = rule.platform ?? null;
      routeWebhookUrl = rule.reply_webhook_url ?? null;
    } else if (target.includes(":")) {
      const idx = target.indexOf(":");
      const platform = target.slice(0, idx).toLowerCase();
      const chatId = target.slice(idx + 1);
      matchedPlatform = platform;
      try {
        const rows = await this.runQuery<RawChannelRouteRow>(
          `SELECT "id", "platform", "reply_webhook_url", "enabled"
           FROM "channel_route_rules"
           WHERE "platform" = $1 AND "external_chat_id" = $2 AND "enabled" = true
           LIMIT 1`,
          [platform, chatId],
        );
        routeWebhookUrl = rows[0]?.reply_webhook_url ?? null;
      } catch {
        // channel_route_rules 不可用时继续回落 NotificationService 平台渠道
      }
    } else {
      matchedPlatform = target.toLowerCase();
    }

    if (routeWebhookUrl && routeWebhookUrl.trim().length > 0) {
      await this.deliverViaWebhook(routeWebhookUrl.trim(), schedule, digest);
      return;
    }

    const alertChannel = matchedPlatform
      ? mapPlatformToAlertChannel(matchedPlatform)
      : null;
    if (!alertChannel) {
      throw new Error(
        `unsupported IM route platform "${sanitizeLogText(matchedPlatform ?? target)}"`,
      );
    }

    const notif = this.resolveLazyProvider(NotificationService);
    if (!notif || typeof notif.sendToChannels !== "function") {
      throw new Error(
        `NotificationService unavailable for im_route channel "${alertChannel}"`,
      );
    }
    const results = await notif.sendToChannels(
      {
        title: digest.headline,
        content: digest.markdown,
        level: digest.hasAnomalies ? "warning" : "info",
      },
      [alertChannel],
    );
    const deliveryStatus = results?.[alertChannel];
    if (deliveryStatus !== "sent") {
      throw new Error(
        `IM channel "${alertChannel}" delivery returned status "${String(deliveryStatus ?? "unknown")}"`,
      );
    }
  }

  /** Email 投递：经 NotificationService 邮件渠道发送。 */
  private async deliverViaEmail(
    schedule: BriefingSchedule,
    digest: RenderedBriefingDigest,
  ): Promise<void> {
    const notif = this.resolveLazyProvider(NotificationService);
    if (!notif || typeof notif.sendToChannels !== "function") {
      throw new Error("NotificationService unavailable for email delivery");
    }
    const recipient = schedule.deliveryTarget.trim();
    const results = await notif.sendToChannels(
      {
        title: digest.headline,
        content: digest.markdown,
        level: digest.hasAnomalies ? "warning" : "info",
        vars: {
          recipient,
          digestKind: digest.digestKind,
          scheduleId: schedule.id,
        },
      },
      [AlertChannel.EMAIL],
      undefined,
      { emailTo: recipient },
    );
    const deliveryStatus = results?.[AlertChannel.EMAIL];
    if (deliveryStatus !== "sent") {
      throw new Error(
        `email channel delivery returned status "${String(deliveryStatus ?? "unknown")}"`,
      );
    }
  }

  // ── 四类实时简报数据装配（各分节独立 fail-open 降级） ────────────────────

  async assembleDigest(
    schedule: Pick<
      BriefingSchedule,
      "name" | "digestKind" | "windowHours" | "projectId"
    >,
    now: Date = new Date(),
  ): Promise<RenderedBriefingDigest> {
    const since = new Date(now.getTime() - schedule.windowHours * MS_PER_HOUR);
    const meta = {
      scheduleName: schedule.name,
      windowHours: schedule.windowHours,
      projectId: schedule.projectId ?? null,
      generatedAt: now.toISOString(),
    };
    const degradedSections: string[] = [];

    switch (schedule.digestKind) {
      case "ops_briefing": {
        const [executions, approvals, sessions, triggers] = await Promise.all([
          this.runSectionQuery(
            "task_executions",
            () => this.queryExecutionsOverview(since, meta.projectId),
            { total: 0, succeeded: 0, failed: 0, timeout: 0, running: 0 },
            degradedSections,
          ),
          this.runSectionQuery(
            "agent_approvals",
            () => this.queryPendingApprovals(now, meta.projectId),
            { pendingCount: 0, oldestPendingMinutes: null },
            degradedSections,
          ),
          this.runSectionQuery(
            "agent_sessions",
            () => this.querySessionsOverview(since, meta.projectId, false),
            {
              totalInWindow: 0,
              runningCount: 0,
              waitingInputCount: 0,
              succeededCount: 0,
              failedCount: 0,
              budgetExceededCount: 0,
            },
            degradedSections,
          ),
          this.runSectionQuery(
            "employee_trigger_runs",
            () => this.queryTriggerRunsOverview(since, meta.projectId),
            {
              total: 0,
              succeeded: 0,
              failed: 0,
              skipped: 0,
              running: 0,
              avgDurationMs: 0,
            },
            degradedSections,
          ),
        ]);

        return renderOpsBriefingDigest(
          {
            executions,
            approvals,
            sessions: {
              totalInWindow: sessions.totalInWindow,
              runningCount: sessions.runningCount,
              waitingInputCount: sessions.waitingInputCount,
              failedCount: sessions.failedCount,
              budgetExceededCount: sessions.budgetExceededCount,
            },
            triggers: {
              totalRuns: triggers.total,
              succeededRuns: triggers.succeeded,
              failedRuns: triggers.failed,
              skippedRuns: triggers.skipped,
            },
            degradedSections,
          },
          meta,
        );
      }

      case "cost_anomaly": {
        const baselineSince = new Date(
          since.getTime() - schedule.windowHours * MS_PER_HOUR,
        );
        const [currentWindow, baselineWindow, topModels, budgetBreaches] =
          await Promise.all([
            this.runSectionQuery(
              "ai_usage_ledger_current",
              () => this.queryUsageWindow(since, now, meta.projectId),
              {
                totalCalls: 0,
                failedCalls: 0,
                quotaRejectedCalls: 0,
                tokensIn: 0,
                tokensOut: 0,
                cachedTokens: 0,
                totalTokens: 0,
                avgLatencyMs: 0,
                fallbackHopsTotal: 0,
              },
              degradedSections,
            ),
            this.runSectionQuery(
              "ai_usage_ledger_baseline",
              () => this.queryUsageWindow(baselineSince, since, meta.projectId),
              {
                totalCalls: 0,
                failedCalls: 0,
                quotaRejectedCalls: 0,
                tokensIn: 0,
                tokensOut: 0,
                cachedTokens: 0,
                totalTokens: 0,
                avgLatencyMs: 0,
                fallbackHopsTotal: 0,
              },
              degradedSections,
            ),
            this.runSectionQuery(
              "ai_usage_ledger_models",
              () => this.queryTopUsageModels(since, now, meta.projectId),
              [] as CostAnomalyModelItem[],
              degradedSections,
            ),
            this.runSectionQuery(
              "agent_sessions_budget",
              () => this.queryBudgetBreachedSessions(since, meta.projectId),
              0,
              degradedSections,
            ),
          ]);

        return renderCostAnomalyDigest(
          {
            currentWindow,
            baselineWindow: {
              totalCalls: baselineWindow.totalCalls,
              totalTokens: baselineWindow.totalTokens,
            },
            budgetBreachedSessions: budgetBreaches,
            topModels,
            degradedSections,
          },
          meta,
        );
      }

      case "failure_pareto": {
        const [executionOverview, topFailingTasks, failureReasons, sessions] =
          await Promise.all([
            this.runSectionQuery(
              "task_executions_overview",
              () => this.queryExecutionsOverview(since, meta.projectId),
              { total: 0, succeeded: 0, failed: 0, timeout: 0, running: 0 },
              degradedSections,
            ),
            this.runSectionQuery(
              "task_executions_top_failing",
              () => this.queryTopFailingTasks(since, meta.projectId),
              [] as FailureParetoTaskItem[],
              degradedSections,
            ),
            this.runSectionQuery(
              "task_executions_failure_reasons",
              () => this.queryFailureReasons(since, meta.projectId),
              [] as FailureParetoReasonItem[],
              degradedSections,
            ),
            this.runSectionQuery(
              "agent_sessions_failures",
              () => this.querySessionsOverview(since, meta.projectId, false),
              {
                totalInWindow: 0,
                runningCount: 0,
                waitingInputCount: 0,
                succeededCount: 0,
                failedCount: 0,
                budgetExceededCount: 0,
              },
              degradedSections,
            ),
          ]);

        return renderFailureParetoDigest(
          {
            executionOverview: {
              total: executionOverview.total,
              failed: executionOverview.failed,
            },
            topFailingTasks,
            failureReasons,
            failingSessions: {
              failedCount: sessions.failedCount,
              budgetExceededCount: sessions.budgetExceededCount,
            },
            degradedSections,
          },
          meta,
        );
      }

      case "duty_summary": {
        const [
          triggerRuns,
          topFailingTriggers,
          approvals,
          topPendingTools,
          dutySessions,
        ] = await Promise.all([
          this.runSectionQuery(
            "employee_trigger_runs",
            () => this.queryTriggerRunsOverview(since, meta.projectId),
            {
              total: 0,
              succeeded: 0,
              failed: 0,
              skipped: 0,
              running: 0,
              avgDurationMs: 0,
            },
            degradedSections,
          ),
          this.runSectionQuery(
            "employee_trigger_runs_failing",
            () => this.queryTopFailingTriggers(since, meta.projectId),
            [] as DutyFailingTriggerItem[],
            degradedSections,
          ),
          this.runSectionQuery(
            "agent_approvals",
            () => this.queryPendingApprovals(now, meta.projectId),
            { pendingCount: 0, oldestPendingMinutes: null },
            degradedSections,
          ),
          this.runSectionQuery(
            "agent_approvals_tools",
            () => this.queryPendingApprovalTools(now, meta.projectId),
            [] as DutyPendingToolItem[],
            degradedSections,
          ),
          this.runSectionQuery(
            "agent_sessions_duty",
            () => this.querySessionsOverview(since, meta.projectId, true),
            {
              totalInWindow: 0,
              runningCount: 0,
              waitingInputCount: 0,
              succeededCount: 0,
              failedCount: 0,
              budgetExceededCount: 0,
            },
            degradedSections,
          ),
        ]);

        return renderDutySummaryDigest(
          {
            triggerRuns,
            topFailingTriggers,
            approvals: {
              ...approvals,
              topPendingTools,
            },
            dutySessions: {
              totalInWindow: dutySessions.totalInWindow,
              runningCount: dutySessions.runningCount,
              waitingInputCount: dutySessions.waitingInputCount,
              succeededCount: dutySessions.succeededCount,
              failedCount: dutySessions.failedCount,
            },
            degradedSections,
          },
          meta,
        );
      }
    }
  }

  // ── 参数化 SQL 聚合查询（已核验表名与列名） ─────────────────────────────

  private async runSectionQuery<T>(
    section: string,
    fn: () => Promise<T>,
    fallback: T,
    degradedSections: string[],
  ): Promise<T> {
    try {
      return await fn();
    } catch (err: unknown) {
      const safeErr =
        scrubDigestText(
          err instanceof Error ? err.message : String(err ?? "query_failed"),
          160,
        ) ?? "query_failed";
      this.logger.warn(
        `[briefing-schedules] section "${section}" degraded (fail-open): ${safeErr}`,
      );
      if (!degradedSections.includes(section)) {
        degradedSections.push(section);
      }
      return fallback;
    }
  }

  private async runQuery<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const rows = await this.dataSource.query(sql, params);
    return Array.isArray(rows) ? (rows as T[]) : [];
  }

  private async queryExecutionsOverview(
    since: Date,
    projectId: string | null,
  ): Promise<{
    total: number;
    succeeded: number;
    failed: number;
    timeout: number;
    running: number;
  }> {
    const joinClause = projectId
      ? `INNER JOIN "tasks" t ON t."id" = e."taskId"`
      : "";
    const projectPredicate = projectId ? ` AND t."projectId" = $2` : "";
    const params: unknown[] = projectId ? [since, projectId] : [since];

    const rows = await this.runQuery<RawExecOverviewRow>(
      `SELECT
         COUNT(*)::int AS "total",
         COUNT(*) FILTER (WHERE e."status" = 'success')::int AS "succeeded",
         COUNT(*) FILTER (WHERE e."status" IN ('failed', 'timeout'))::int AS "failed",
         COUNT(*) FILTER (WHERE e."status" = 'timeout')::int AS "timeout",
         COUNT(*) FILTER (WHERE e."status" = 'running')::int AS "running"
       FROM "task_executions" e
       ${joinClause}
       WHERE e."createdAt" >= $1
         AND e."synthetic" = false${projectPredicate}`,
      params,
    );
    const row = rows[0];
    return {
      total: toNonNegInt(row?.total),
      succeeded: toNonNegInt(row?.succeeded),
      failed: toNonNegInt(row?.failed),
      timeout: toNonNegInt(row?.timeout),
      running: toNonNegInt(row?.running),
    };
  }

  private async queryTopFailingTasks(
    since: Date,
    projectId: string | null,
  ): Promise<FailureParetoTaskItem[]> {
    const joinClause = projectId
      ? `INNER JOIN "tasks" t ON t."id" = e."taskId"`
      : "";
    const projectPredicate = projectId ? ` AND t."projectId" = $2` : "";
    const params: unknown[] = projectId ? [since, projectId, 8] : [since, 8];
    const limitParam = projectId ? "$3" : "$2";

    const rows = await this.runQuery<RawTopFailingTaskRow>(
      `WITH ranked AS (
         SELECT
           e."taskId" AS "taskId",
           e."taskName" AS "taskName",
           COALESCE(NULLIF(TRIM(e."errorMessage"), ''), e."failureReason") AS "errorText",
           e."createdAt" AS "createdAt",
           COUNT(*) OVER (PARTITION BY e."taskId")::int AS "failCount",
           ROW_NUMBER() OVER (PARTITION BY e."taskId" ORDER BY e."createdAt" DESC, e."id" DESC) AS "rn"
         FROM "task_executions" e
         ${joinClause}
         WHERE e."createdAt" >= $1
           AND e."synthetic" = false
           AND e."status" IN ('failed', 'timeout')${projectPredicate}
       )
       SELECT
         r."taskId",
         r."taskName",
         r."failCount",
         r."errorText" AS "lastError"
       FROM ranked r
       WHERE r."rn" = 1
       ORDER BY r."failCount" DESC, r."createdAt" DESC
       LIMIT ${limitParam}`,
      params,
    );

    return rows
      .filter((r) => Boolean(r?.taskId))
      .map((r) => ({
        taskId: String(r.taskId),
        taskName:
          typeof r.taskName === "string" && r.taskName.trim().length > 0
            ? r.taskName.trim()
            : String(r.taskId),
        failCount: toNonNegInt(r.failCount),
        lastError: scrubDigestText(r.lastError, 160),
      }));
  }

  private async queryFailureReasons(
    since: Date,
    projectId: string | null,
  ): Promise<FailureParetoReasonItem[]> {
    const joinClause = projectId
      ? `INNER JOIN "tasks" t ON t."id" = e."taskId"`
      : "";
    const projectPredicate = projectId ? ` AND t."projectId" = $2` : "";
    const params: unknown[] = projectId ? [since, projectId, 8] : [since, 8];
    const limitParam = projectId ? "$3" : "$2";

    const rows = await this.runQuery<RawFailureReasonRow>(
      `SELECT
         COALESCE(NULLIF(TRIM(e."failureReason"), ''), e."status") AS "reason",
         COUNT(*)::int AS "count"
       FROM "task_executions" e
       ${joinClause}
       WHERE e."createdAt" >= $1
         AND e."synthetic" = false
         AND e."status" IN ('failed', 'timeout')${projectPredicate}
       GROUP BY 1
       ORDER BY "count" DESC, "reason" ASC
       LIMIT ${limitParam}`,
      params,
    );

    return rows
      .filter((r) => Boolean(r?.reason))
      .map((r) => ({
        reason: String(r.reason),
        count: toNonNegInt(r.count),
      }));
  }

  private async queryPendingApprovals(
    now: Date,
    projectId: string | null,
  ): Promise<{ pendingCount: number; oldestPendingMinutes: number | null }> {
    const joinClause = projectId
      ? `INNER JOIN "agent_sessions" s ON s."id" = a."sessionId"`
      : "";
    const projectPredicate = projectId
      ? ` AND s."scopeJson"->>'projectId' = $2`
      : "";
    const params: unknown[] = projectId ? [now, projectId] : [now];

    const rows = await this.runQuery<RawApprovalsRow>(
      `SELECT
         COUNT(*)::int AS "pendingCount",
         MIN(a."createdAt") AS "oldestCreatedAt"
       FROM "agent_approvals" a
       ${joinClause}
       WHERE a."status" = 'pending'
         AND (a."expiresAt" IS NULL OR a."expiresAt" > $1)${projectPredicate}`,
      params,
    );
    const row = rows[0];
    const pendingCount = toNonNegInt(row?.pendingCount);
    const oldest = pendingCount > 0 ? toDate(row?.oldestCreatedAt) : null;
    const oldestPendingMinutes = oldest
      ? Math.max(
          0,
          Math.floor((now.getTime() - oldest.getTime()) / MS_PER_MINUTE),
        )
      : null;
    return { pendingCount, oldestPendingMinutes };
  }

  private async queryPendingApprovalTools(
    now: Date,
    projectId: string | null,
  ): Promise<DutyPendingToolItem[]> {
    const joinClause = projectId
      ? `INNER JOIN "agent_sessions" s ON s."id" = a."sessionId"`
      : "";
    const projectPredicate = projectId
      ? ` AND s."scopeJson"->>'projectId' = $2`
      : "";
    const params: unknown[] = projectId ? [now, projectId, 5] : [now, 5];
    const limitParam = projectId ? "$3" : "$2";

    const rows = await this.runQuery<RawPendingToolRow>(
      `SELECT
         a."toolName" AS "toolName",
         COUNT(*)::int AS "pendingCount"
       FROM "agent_approvals" a
       ${joinClause}
       WHERE a."status" = 'pending'
         AND (a."expiresAt" IS NULL OR a."expiresAt" > $1)${projectPredicate}
       GROUP BY a."toolName"
       ORDER BY "pendingCount" DESC, a."toolName" ASC
       LIMIT ${limitParam}`,
      params,
    );
    return rows
      .filter((r) => Boolean(r?.toolName))
      .map((r) => ({
        toolName: String(r.toolName),
        pendingCount: toNonNegInt(r.pendingCount),
      }));
  }

  private async querySessionsOverview(
    since: Date,
    projectId: string | null,
    dutyKindsOnly: boolean,
  ): Promise<{
    totalInWindow: number;
    runningCount: number;
    waitingInputCount: number;
    succeededCount: number;
    failedCount: number;
    budgetExceededCount: number;
  }> {
    const kindPredicate = dutyKindsOnly
      ? ` AND s."kind" IN ('ops_watch', 'incident', 'employee_run', 'employee_chat')`
      : "";
    const projectPredicate = projectId
      ? ` AND s."scopeJson"->>'projectId' = $2`
      : "";
    const params: unknown[] = projectId ? [since, projectId] : [since];

    const rows = await this.runQuery<RawSessionsRow>(
      `SELECT
         COUNT(*) FILTER (WHERE s."createdAt" >= $1)::int AS "totalInWindow",
         COUNT(*) FILTER (WHERE s."status" = 'running')::int AS "runningCount",
         COUNT(*) FILTER (WHERE s."status" = 'waiting_input')::int AS "waitingInputCount",
         COUNT(*) FILTER (
           WHERE s."status" = 'succeeded'
             AND COALESCE(s."finishedAt", s."updatedAt", s."createdAt") >= $1
         )::int AS "succeededCount",
         COUNT(*) FILTER (
           WHERE s."status" IN ('failed', 'budget_exceeded')
             AND COALESCE(s."finishedAt", s."updatedAt", s."createdAt") >= $1
         )::int AS "failedCount",
         COUNT(*) FILTER (
           WHERE s."status" = 'budget_exceeded'
             AND COALESCE(s."finishedAt", s."updatedAt", s."createdAt") >= $1
         )::int AS "budgetExceededCount"
       FROM "agent_sessions" s
       WHERE (
         s."createdAt" >= $1
         OR s."status" IN ('running', 'waiting_input')
         OR (
           s."status" IN ('succeeded', 'failed', 'budget_exceeded')
           AND COALESCE(s."finishedAt", s."updatedAt") >= $1
         )
       )${kindPredicate}${projectPredicate}`,
      params,
    );
    const row = rows[0];
    return {
      totalInWindow: toNonNegInt(row?.totalInWindow),
      runningCount: toNonNegInt(row?.runningCount),
      waitingInputCount: toNonNegInt(row?.waitingInputCount),
      succeededCount: toNonNegInt(row?.succeededCount),
      failedCount: toNonNegInt(row?.failedCount),
      budgetExceededCount: toNonNegInt(row?.budgetExceededCount),
    };
  }

  private async queryBudgetBreachedSessions(
    since: Date,
    projectId: string | null,
  ): Promise<number> {
    const projectPredicate = projectId
      ? ` AND s."scopeJson"->>'projectId' = $2`
      : "";
    const params: unknown[] = projectId ? [since, projectId] : [since];

    const rows = await this.runQuery<RawCountRow>(
      `SELECT COUNT(*)::int AS "count"
       FROM "agent_sessions" s
       WHERE s."status" = 'budget_exceeded'
         AND COALESCE(s."finishedAt", s."updatedAt", s."createdAt") >= $1${projectPredicate}`,
      params,
    );
    return toNonNegInt(rows[0]?.count);
  }

  private async queryTriggerRunsOverview(
    since: Date,
    projectId: string | null,
  ): Promise<{
    total: number;
    succeeded: number;
    failed: number;
    skipped: number;
    running: number;
    avgDurationMs: number;
  }> {
    const joinClause = projectId
      ? `INNER JOIN "employee" emp ON emp."id" = r."employeeId"`
      : "";
    const projectPredicate = projectId ? ` AND emp."project_id" = $2` : "";
    const params: unknown[] = projectId ? [since, projectId] : [since];

    const rows = await this.runQuery<RawTriggersRow>(
      `SELECT
         COUNT(*)::int AS "totalRuns",
         COUNT(*) FILTER (WHERE r."status" = 'succeeded')::int AS "succeededRuns",
         COUNT(*) FILTER (WHERE r."status" = 'failed')::int AS "failedRuns",
         COUNT(*) FILTER (WHERE r."status" = 'skipped')::int AS "skippedRuns",
         COUNT(*) FILTER (WHERE r."status" = 'running')::int AS "runningRuns",
         COALESCE(ROUND(AVG(r."durationMs")), 0)::int AS "avgDurationMs"
       FROM "employee_trigger_runs" r
       ${joinClause}
       WHERE r."createdAt" >= $1${projectPredicate}`,
      params,
    );
    const row = rows[0];
    return {
      total: toNonNegInt(row?.totalRuns),
      succeeded: toNonNegInt(row?.succeededRuns),
      failed: toNonNegInt(row?.failedRuns),
      skipped: toNonNegInt(row?.skippedRuns),
      running: toNonNegInt(row?.runningRuns),
      avgDurationMs: toNonNegInt(row?.avgDurationMs),
    };
  }

  private async queryTopFailingTriggers(
    since: Date,
    projectId: string | null,
  ): Promise<DutyFailingTriggerItem[]> {
    const joinClause = projectId
      ? `INNER JOIN "employee" emp ON emp."id" = r."employeeId"`
      : "";
    const projectPredicate = projectId ? ` AND emp."project_id" = $2` : "";
    const params: unknown[] = projectId ? [since, projectId, 5] : [since, 5];
    const limitParam = projectId ? "$3" : "$2";

    const rows = await this.runQuery<RawFailingTriggerRow>(
      `SELECT
         r."triggerId" AS "triggerId",
         r."employeeId" AS "employeeId",
         r."status" AS "status",
         r."errorSummary" AS "errorSummary",
         r."skipReason" AS "skipReason"
       FROM "employee_trigger_runs" r
       ${joinClause}
       WHERE r."createdAt" >= $1
         AND r."status" IN ('failed', 'skipped')${projectPredicate}
       ORDER BY r."createdAt" DESC
       LIMIT ${limitParam}`,
      params,
    );
    return rows
      .filter((r) => Boolean(r?.triggerId))
      .map((r) => ({
        triggerId: String(r.triggerId),
        employeeId: String(r.employeeId ?? ""),
        status: String(r.status ?? "failed"),
        summary: scrubDigestText(r.errorSummary ?? r.skipReason, 160),
      }));
  }

  private async queryUsageWindow(
    from: Date,
    to: Date,
    projectId: string | null,
  ): Promise<{
    totalCalls: number;
    failedCalls: number;
    quotaRejectedCalls: number;
    tokensIn: number;
    tokensOut: number;
    cachedTokens: number;
    totalTokens: number;
    avgLatencyMs: number;
    fallbackHopsTotal: number;
  }> {
    const joinClause = projectId
      ? `INNER JOIN "agent_sessions" s ON s."id" = l."sessionId"`
      : "";
    const projectPredicate = projectId
      ? ` AND s."scopeJson"->>'projectId' = $3`
      : "";
    const params: unknown[] = projectId ? [from, to, projectId] : [from, to];

    const rows = await this.runQuery<RawUsageWindowRow>(
      `SELECT
         COALESCE(SUM(l."callCount"), 0)::bigint AS "totalCalls",
         COALESCE(SUM(l."callCount") FILTER (WHERE l."status" = 'failed'), 0)::bigint AS "failedCalls",
         COALESCE(SUM(l."callCount") FILTER (WHERE l."status" = 'quota_rejected'), 0)::bigint AS "quotaRejectedCalls",
         COALESCE(SUM(l."tokensIn"), 0)::bigint AS "tokensIn",
         COALESCE(SUM(l."tokensOut"), 0)::bigint AS "tokensOut",
         COALESCE(SUM(l."cachedTokens"), 0)::bigint AS "cachedTokens",
         COALESCE(ROUND(AVG(l."latencyMs")), 0)::int AS "avgLatencyMs",
         COALESCE(SUM(l."fallbackHops"), 0)::bigint AS "fallbackHopsTotal"
       FROM "ai_usage_ledger" l
       ${joinClause}
       WHERE l."createdAt" >= $1
         AND l."createdAt" < $2${projectPredicate}`,
      params,
    );
    const row = rows[0];
    const tokensIn = toNonNegInt(row?.tokensIn);
    const tokensOut = toNonNegInt(row?.tokensOut);
    return {
      totalCalls: toNonNegInt(row?.totalCalls),
      failedCalls: toNonNegInt(row?.failedCalls),
      quotaRejectedCalls: toNonNegInt(row?.quotaRejectedCalls),
      tokensIn,
      tokensOut,
      cachedTokens: toNonNegInt(row?.cachedTokens),
      totalTokens: tokensIn + tokensOut,
      avgLatencyMs: toNonNegInt(row?.avgLatencyMs),
      fallbackHopsTotal: toNonNegInt(row?.fallbackHopsTotal),
    };
  }

  private async queryTopUsageModels(
    from: Date,
    to: Date,
    projectId: string | null,
  ): Promise<CostAnomalyModelItem[]> {
    const joinClause = projectId
      ? `INNER JOIN "agent_sessions" s ON s."id" = l."sessionId"`
      : "";
    const projectPredicate = projectId
      ? ` AND s."scopeJson"->>'projectId' = $3`
      : "";
    const params: unknown[] = projectId
      ? [from, to, projectId, 5]
      : [from, to, 5];
    const limitParam = projectId ? "$4" : "$3";

    const rows = await this.runQuery<RawUsageModelRow>(
      `SELECT
         l."providerId" AS "providerId",
         l."model" AS "model",
         COALESCE(SUM(l."callCount"), 0)::bigint AS "calls",
         COALESCE(SUM(l."callCount") FILTER (WHERE l."status" = 'failed'), 0)::bigint AS "failedCalls",
         COALESCE(SUM(l."callCount") FILTER (WHERE l."status" = 'quota_rejected'), 0)::bigint AS "quotaRejectedCalls",
         COALESCE(SUM(l."tokensIn"), 0)::bigint AS "tokensIn",
         COALESCE(SUM(l."tokensOut"), 0)::bigint AS "tokensOut",
         COALESCE(SUM(l."cachedTokens"), 0)::bigint AS "cachedTokens"
       FROM "ai_usage_ledger" l
       ${joinClause}
       WHERE l."createdAt" >= $1
         AND l."createdAt" < $2${projectPredicate}
       GROUP BY l."providerId", l."model"
       ORDER BY (COALESCE(SUM(l."tokensIn"), 0) + COALESCE(SUM(l."tokensOut"), 0)) DESC
       LIMIT ${limitParam}`,
      params,
    );

    return rows.map((r) => {
      const tokensIn = toNonNegInt(r.tokensIn);
      const tokensOut = toNonNegInt(r.tokensOut);
      return {
        providerId: String(r.providerId ?? "unknown"),
        model: String(r.model ?? ""),
        calls: toNonNegInt(r.calls),
        failedCalls: toNonNegInt(r.failedCalls),
        quotaRejectedCalls: toNonNegInt(r.quotaRejectedCalls),
        tokensIn,
        tokensOut,
        cachedTokens: toNonNegInt(r.cachedTokens),
        totalTokens: tokensIn + tokensOut,
      };
    });
  }

  // ── 内部工具：目标校验、视图转换、审计降级 ──────────────────────────────

  private allowPrivateNetwork(): boolean {
    return (
      this.config?.get<boolean>("notification.allowPrivateNetwork") === true ||
      this.config?.get<boolean>("eventWebhook.allowPrivateNetwork") === true
    );
  }

  private async validateDeliveryTarget(
    channel: BriefingDeliveryChannel,
    rawTarget: string,
  ): Promise<string> {
    if (channel !== "webhook") {
      const check = validateNonWebhookTarget(channel, rawTarget);
      if ("reason" in check) {
        throw BriefingScheduleErrors.invalidTarget(check.reason);
      }
      return check.normalized;
    }

    const trimmed = typeof rawTarget === "string" ? rawTarget.trim() : "";
    if (!trimmed) {
      throw BriefingScheduleErrors.invalidTarget("Webhook URL 不能为空");
    }
    if (trimmed.length > 512) {
      throw BriefingScheduleErrors.invalidTarget(
        "Webhook URL 长度不能超过 512 个字符",
      );
    }
    if (CONTROL_CHARS_RE.test(trimmed)) {
      throw BriefingScheduleErrors.invalidTarget(
        "Webhook URL 不允许包含控制字符",
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw BriefingScheduleErrors.invalidTarget("Webhook URL 格式无效");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw BriefingScheduleErrors.invalidTarget(
        `Webhook 仅允许 http/https 协议（当前为 ${parsed.protocol}）`,
      );
    }
    if (parsed.username || parsed.password) {
      throw BriefingScheduleErrors.invalidTarget(
        "Webhook URL 不允许包含明文 userinfo 凭据",
      );
    }

    try {
      await assertSafeHttpUrl(trimmed, {
        allowPrivateNetwork: this.allowPrivateNetwork(),
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "blocked by SSRF network policy";
      throw BriefingScheduleErrors.ssrfBlocked(
        scrubDigestText(msg, 180) ?? "blocked by SSRF network policy",
      );
    }

    return trimmed;
  }

  private async requireById(id: string): Promise<BriefingSchedule> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) {
      throw BriefingScheduleErrors.notFound();
    }
    return row;
  }

  private toView(
    row: BriefingSchedule,
    now: Date = new Date(),
  ): BriefingScheduleViewDto {
    const redacted = redactDeliveryTarget(
      row.deliveryChannel,
      row.deliveryTarget,
    );
    const upcoming = row.enabled
      ? computeNextBriefingRuns(
          row.cronExpr,
          row.timezone,
          now,
          MAX_NEXT_RUNS_PREVIEW,
        ).map((d) => d.toISOString())
      : [];

    return {
      id: row.id,
      name: row.name,
      digestKind: row.digestKind,
      enabled: row.enabled,
      cronExpr: row.cronExpr,
      timezone: row.timezone,
      windowHours: row.windowHours,
      projectId: row.projectId ?? null,
      deliveryChannel: row.deliveryChannel,
      deliveryTarget: redacted.masked,
      deliveryTargetMasked: redacted.wasMasked,
      onlyIfAnomalies: row.onlyIfAnomalies,
      lastRunAt: row.lastRunAt ? toIso(row.lastRunAt) : null,
      lastStatus: row.lastStatus ?? null,
      lastSummary: row.lastSummary ?? null,
      createdBy: row.createdBy ?? null,
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt),
      nextRunAt: upcoming[0] ?? null,
      nextRunsPreview: upcoming,
    };
  }

  private resolveLazyProvider<T>(token: new (...args: never[]) => T): T | null {
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(token, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  private async safeAudit(
    fn: () => Promise<void>,
    actionName: string,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await fn();
    } catch (err: unknown) {
      this.logger.warn(
        `[briefing-schedules] audit write failed for ${actionName}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
