import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, IsNull, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import {
  NotificationService,
  AlertChannel,
  AlertLevel,
} from "../notification/notification.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { UsersService } from "../users/users.service";
import {
  ALERT_INBOX_KIND,
  type AlertLogStatus,
  type AlertRouteChannel,
} from "./oncall.constants";
import {
  computeFingerprint,
  computeOncallUserAt,
  findActiveOverride,
  matchAlertRule,
  nextRotationAt,
  type OncallScheduleRotation,
} from "./oncall.rotation";
import type { RotationPeriod } from "./oncall.constants";
import { OncallSchedule } from "./entities/oncall-schedule.entity";
import { OncallMember } from "./entities/oncall-member.entity";
import { OncallOverride } from "./entities/oncall-override.entity";
import { AlertRouteRule } from "./entities/alert-route-rule.entity";
import { AlertRouteLog } from "./entities/alert-route-log.entity";
import {
  CreateAlertRuleDto,
  CreateOncallScheduleDto,
  CreateOverrideDto,
  RouteAlertDto,
  UpdateAlertRuleDto,
  UpdateOncallScheduleDto,
} from "./dto/oncall.dto";

/** 单轮升级扫描拾取上限（防积压一轮打爆通知面）。 */
const ESCALATION_SCAN_LIMIT = 100;

/** 冷却窗口内视为「同一活跃告警」的状态。 */
const ACTIVE_LOG_STATUSES: AlertLogStatus[] = [
  "routed",
  "escalated",
  "acknowledged",
  "deduped",
];

/**
 * W3-5 值班表 + 告警路由服务。
 *
 * 边界：
 * - 本服务只做值班解析、告警路由、确认与升级通知；不审批、不改业务告警状态；
 * - 升级由 `@Cron` 扫描 + LeaderGate 门禁 + 条件 UPDATE 原子推进，多副本并发只升级一次；
 * - 渠道投递失败 fail-open（记日志与 delivery 快照，不阻断路由主链）。
 */
@Injectable()
export class OncallService {
  private readonly logger = new Logger(OncallService.name);

  constructor(
    @InjectRepository(OncallSchedule)
    private readonly scheduleRepo: Repository<OncallSchedule>,
    @InjectRepository(OncallMember)
    private readonly memberRepo: Repository<OncallMember>,
    @InjectRepository(OncallOverride)
    private readonly overrideRepo: Repository<OncallOverride>,
    @InjectRepository(AlertRouteRule)
    private readonly ruleRepo: Repository<AlertRouteRule>,
    @InjectRepository(AlertRouteLog)
    private readonly logRepo: Repository<AlertRouteLog>,
    private readonly dataSource: DataSource,
    private readonly usersService: UsersService,
    @Optional()
    private readonly notificationService?: NotificationService | null,
    @Optional()
    private readonly userNotification?: UserNotificationService | null,
    @Optional()
    private readonly leaderGate?: LeaderGateService | null,
  ) {}

  // ── 值班表 CRUD ──────────────────────────────────────────────────────────

  async createSchedule(dto: CreateOncallScheduleDto): Promise<OncallSchedule> {
    await this.validateMembers(dto.members);
    const schedule = await this.scheduleRepo.save({
      name: dto.name.trim(),
      timezone: dto.timezone?.trim() || "Asia/Shanghai",
      rotationPeriod: dto.rotationPeriod,
      anchorAt: new Date(dto.anchorAt),
      enabled: dto.enabled ?? true,
    });
    await this.replaceMembers(schedule.id, dto.members);
    return this.getSchedule(schedule.id);
  }

  async listSchedules(): Promise<
    Array<OncallSchedule & { members: OncallMember[] }>
  > {
    const schedules = await this.scheduleRepo.find({
      order: { createdAt: "DESC" },
    });
    const members = await this.memberRepo.find({ order: { position: "ASC" } });
    return schedules.map((s) => ({
      ...s,
      members: members.filter((m) => m.scheduleId === s.id),
    }));
  }

  async getSchedule(
    id: string,
  ): Promise<
    OncallSchedule & { members: OncallMember[]; overrides: OncallOverride[] }
  > {
    const schedule = await this.scheduleRepo.findOne({ where: { id } });
    if (!schedule) {
      throw new AppError(ErrorCode.ONCALL_SCHEDULE_NOT_FOUND, { id });
    }
    const [members, overrides] = await Promise.all([
      this.memberRepo.find({
        where: { scheduleId: id },
        order: { position: "ASC" },
      }),
      this.overrideRepo.find({
        where: { scheduleId: id },
        order: { startsAt: "ASC" },
      }),
    ]);
    return { ...schedule, members, overrides };
  }

  async updateSchedule(
    id: string,
    dto: UpdateOncallScheduleDto,
  ): Promise<OncallSchedule> {
    await this.getSchedule(id);
    const patch: Partial<OncallSchedule> = {};
    if (dto.name !== undefined) patch.name = dto.name.trim();
    if (dto.timezone !== undefined)
      patch.timezone = dto.timezone.trim() || "Asia/Shanghai";
    if (dto.rotationPeriod !== undefined)
      patch.rotationPeriod = dto.rotationPeriod;
    if (dto.anchorAt !== undefined) patch.anchorAt = new Date(dto.anchorAt);
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    if (dto.members !== undefined) await this.validateMembers(dto.members);
    // adr-026-exempt: ADMIN 值班表配置字段 PATCH 部分更新，按主键覆盖表单提交字段，非状态机迁移
    await this.scheduleRepo.update({ id }, patch);
    if (dto.members !== undefined) await this.replaceMembers(id, dto.members);
    return this.getSchedule(id);
  }

  async deleteSchedule(id: string): Promise<void> {
    await this.getSchedule(id);
    await this.memberRepo.delete({ scheduleId: id });
    await this.overrideRepo.delete({ scheduleId: id });
    await this.scheduleRepo.delete({ id });
  }

  // ── 覆盖窗口 ────────────────────────────────────────────────────────────

  async listOverrides(scheduleId: string): Promise<OncallOverride[]> {
    await this.getSchedule(scheduleId);
    return this.overrideRepo.find({
      where: { scheduleId },
      order: { startsAt: "ASC" },
    });
  }

  async createOverride(dto: CreateOverrideDto): Promise<OncallOverride> {
    await this.getSchedule(dto.scheduleId);
    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    if (!(endsAt.getTime() > startsAt.getTime())) {
      throw new AppError(ErrorCode.ONCALL_OVERRIDE_INVALID_WINDOW);
    }
    await this.validateMembers([dto.userId]);
    return this.overrideRepo.save({
      scheduleId: dto.scheduleId,
      userId: dto.userId,
      startsAt,
      endsAt,
      reason: dto.reason?.trim() || null,
    });
  }

  // ── 告警路由规则 CRUD ────────────────────────────────────────────────────

  async listRules(): Promise<AlertRouteRule[]> {
    return this.ruleRepo.find({
      order: { priority: "DESC", createdAt: "ASC" },
    });
  }

  async createRule(dto: CreateAlertRuleDto): Promise<AlertRouteRule> {
    if (dto.scheduleId) await this.getSchedule(dto.scheduleId);
    return this.ruleRepo.save({
      name: dto.name.trim(),
      minSeverity: dto.minSeverity ?? "info",
      keywords: dto.keywords ?? [],
      sourcePrefixes: dto.sourcePrefixes ?? [],
      channels: dto.channels,
      escalateAfterMinutes: dto.escalateAfterMinutes ?? 30,
      cooldownMinutes: dto.cooldownMinutes ?? 15,
      priority: dto.priority ?? 0,
      escalateToUserId: dto.escalateToUserId ?? null,
      scheduleId: dto.scheduleId ?? null,
      enabled: dto.enabled ?? true,
    });
  }

  async getRule(id: string): Promise<AlertRouteRule> {
    const rule = await this.ruleRepo.findOne({ where: { id } });
    if (!rule) throw new AppError(ErrorCode.ALERT_RULE_NOT_FOUND, { id });
    return rule;
  }

  async updateRule(
    id: string,
    dto: UpdateAlertRuleDto,
  ): Promise<AlertRouteRule> {
    await this.getRule(id);
    if (dto.scheduleId) await this.getSchedule(dto.scheduleId);
    const patch: Partial<AlertRouteRule> = {};
    if (dto.name !== undefined) patch.name = dto.name.trim();
    if (dto.minSeverity !== undefined) patch.minSeverity = dto.minSeverity;
    if (dto.keywords !== undefined) patch.keywords = dto.keywords;
    if (dto.sourcePrefixes !== undefined)
      patch.sourcePrefixes = dto.sourcePrefixes;
    if (dto.channels !== undefined) patch.channels = dto.channels;
    if (dto.escalateAfterMinutes !== undefined)
      patch.escalateAfterMinutes = dto.escalateAfterMinutes;
    if (dto.cooldownMinutes !== undefined)
      patch.cooldownMinutes = dto.cooldownMinutes;
    if (dto.priority !== undefined) patch.priority = dto.priority;
    if (dto.escalateToUserId !== undefined)
      patch.escalateToUserId = dto.escalateToUserId;
    if (dto.scheduleId !== undefined) patch.scheduleId = dto.scheduleId;
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    // adr-026-exempt: ADMIN 告警路由规则配置字段 PATCH 部分更新，按主键覆盖表单字段
    await this.ruleRepo.update({ id }, patch);
    return this.getRule(id);
  }

  async deleteRule(id: string): Promise<void> {
    await this.getRule(id);
    await this.ruleRepo.delete({ id });
  }

  // ── 当前值班解析 ─────────────────────────────────────────────────────────

  /** 解析某值班表在 `at` 时刻的值班人：覆盖窗口优先，否则按周期轮换。 */
  resolveOncall(
    schedule: OncallSchedule & {
      members: OncallMember[];
      overrides?: OncallOverride[];
    },
    at: Date,
  ): {
    userId: number | null;
    nextRotationAt: Date | null;
    via: "override" | "rotation" | "none";
  } {
    const overrides = schedule.overrides ?? [];
    const active = findActiveOverride(overrides, at);
    if (active) {
      return { userId: active.userId, nextRotationAt: null, via: "override" };
    }
    const rotationRef: OncallScheduleRotation = {
      rotationPeriod: schedule.rotationPeriod as RotationPeriod,
      anchorAt: schedule.anchorAt,
    };
    const userId = computeOncallUserAt(rotationRef, schedule.members, at);
    if (userId === null)
      return { userId: null, nextRotationAt: null, via: "none" };
    return {
      userId,
      nextRotationAt: nextRotationAt(rotationRef, schedule.members, at),
      via: "rotation",
    };
  }

  /** GET /current：按 id 查单表，或返回全部启用表的当前值班。 */
  async getCurrent(scheduleId?: string): Promise<
    Array<{
      scheduleId: string;
      name: string;
      userId: number | null;
      nextRotationAt: Date | null;
      via: "override" | "rotation" | "none";
    }>
  > {
    const at = new Date();
    if (scheduleId) {
      const s = await this.getSchedule(scheduleId);
      const r = this.resolveOncall(s, at);
      return [{ scheduleId: s.id, name: s.name, ...r }];
    }
    const schedules = await this.listSchedules();
    return schedules
      .filter((s) => s.enabled)
      .map((s) => ({
        scheduleId: s.id,
        name: s.name,
        ...this.resolveOncall(s, at),
      }));
  }

  // ── 告警路由 ────────────────────────────────────────────────────────────

  /** 告警上报入口：规则匹配 → 冷却去重 → 落路由日志 → 事务提交后站内信 + 渠道扇出。 */
  async routeAlert(input: RouteAlertDto): Promise<{
    log: AlertRouteLog;
    deduped: boolean;
    routed: boolean;
  }> {
    const fingerprint = computeFingerprint(input);
    const now = new Date();

    // 事务内只做账本决策与并发串行化（SELECT … FOR UPDATE）；通知投递在提交后执行，
    // 避免外部扇出挂在 DB 事务上，也避免投递失败回滚事实账本。
    const settled = await this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(AlertRouteLog, {
        where: { fingerprint },
        order: { createdAt: "DESC" },
        lock: { mode: "pessimistic_write" },
      });

      if (existing && (await this.inCooldown(existing, now))) {
        await manager.update(
          AlertRouteLog,
          { id: existing.id },
          { dedupCount: existing.dedupCount + 1, status: "deduped" },
        );
        const refreshed = await manager.findOne(AlertRouteLog, {
          where: { id: existing.id },
        });
        return {
          log: refreshed ?? existing,
          deduped: true,
          routed: false,
          rule: null,
          oncallUserId: null as number | null,
        };
      }

      const rule = await this.matchRule(input);
      let oncallUserId: number | null = null;
      if (rule) {
        const schedule = await this.resolveRuleSchedule(rule);
        if (schedule) {
          oncallUserId = this.resolveOncall(schedule, now).userId;
        }
      }

      const row = manager.create(AlertRouteLog, {
        fingerprint,
        ruleId: rule?.id ?? null,
        ruleName: rule?.name ?? null,
        severity: input.severity,
        source: input.source ?? null,
        title: input.title,
        oncallUserId,
        delivery: {},
        status: rule ? "routed" : "unmatched",
        dedupCount: 0,
        ackedAt: null,
        escalatedAt: null,
      });
      // adr-026-exempt: 新建实体 INSERT（新主键首次落库），不覆盖任何既有行状态
      const saved = await manager.save(row);
      return { log: saved, deduped: false, routed: !!rule, rule, oncallUserId };
    });

    // 事务提交后投递：站内信 + 规则渠道扇出；结果回写账本 delivery 快照。
    let delivery: Record<string, string> = {};
    if (settled.rule) {
      delivery = await this.dispatch(settled.rule, input, settled.oncallUserId);
      // adr-026-exempt: 事务提交后的外发投递回执 delivery JSON 快照回写日志行，非业务状态列
      await this.logRepo.update({ id: settled.log.id }, { delivery });
      settled.log.delivery = delivery;
    }
    return {
      log: settled.log,
      deduped: settled.deduped,
      routed: settled.routed,
    };
  }

  /** 确认告警：条件 UPDATE 防并发重复 ack；已关闭记录返回 409。 */
  async ackAlert(logId: string): Promise<AlertRouteLog> {
    const existing = await this.logRepo.findOne({ where: { id: logId } });
    if (!existing)
      throw new AppError(ErrorCode.ALERT_LOG_NOT_FOUND, { id: logId });
    if (existing.ackedAt) {
      throw new AppError(ErrorCode.ALERT_LOG_ALREADY_CLOSED, { id: logId });
    }
    const res = await this.logRepo.update(
      { id: logId, ackedAt: IsNull(), status: In(["routed", "escalated"]) },
      { status: "acknowledged", ackedAt: new Date() },
    );
    if ((res.affected ?? 0) === 0) {
      throw new AppError(ErrorCode.ALERT_LOG_ALREADY_CLOSED, { id: logId });
    }
    const refreshed = await this.logRepo.findOne({ where: { id: logId } });
    return refreshed ?? existing;
  }

  // ── 升级扫描（Leader 门禁 + 条件 UPDATE 原子推进）────────────────────────

  /** 每分钟一轮：Leader 门禁 + 异常闸；轮次内不抛未处理 rejection。 */
  @Cron("*/1 * * * * *")
  async escalationTick(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug("oncall escalation skipped: not the cron leader");
      return;
    }
    await guardedCron("oncall.escalation", this.logger, () =>
      this.runEscalation(new Date()),
    );
  }

  /** 扫描主体（抽离便于单测；永不向上抛业务异常）。 */
  async runEscalation(now: Date = new Date()): Promise<number> {
    const rows = await this.logRepo.find({
      where: {
        status: In(["routed", "escalated"]),
        ackedAt: IsNull(),
        escalatedAt: IsNull(),
      },
      order: { createdAt: "ASC" },
      take: ESCALATION_SCAN_LIMIT,
    });

    let escalated = 0;
    for (const row of rows) {
      const rule = row.ruleId
        ? await this.ruleRepo.findOne({ where: { id: row.ruleId } })
        : null;
      const thresholdMs = (rule?.escalateAfterMinutes ?? 30) * 60_000;
      if (now.getTime() - new Date(row.createdAt).getTime() < thresholdMs)
        continue;

      // 条件 UPDATE 原子认领：并发副本只有 affected=1 的一方发升级通知。
      const res = await this.logRepo.update(
        {
          id: row.id,
          ackedAt: IsNull(),
          escalatedAt: IsNull(),
          status: In(["routed", "escalated"]),
        },
        { status: "escalated", escalatedAt: now },
      );
      if ((res.affected ?? 0) !== 1) continue;
      await this.notifyEscalation(row);
      escalated += 1;
    }
    return escalated;
  }

  // ── 内部辅助 ────────────────────────────────────────────────────────────

  private async validateMembers(userIds: number[]): Promise<void> {
    if (!Array.isArray(userIds) || userIds.length === 0) {
      throw new AppError(ErrorCode.ONCALL_SCHEDULE_INVALID_MEMBERS);
    }
    const seen = new Set<number>();
    for (const uid of userIds) {
      if (!Number.isInteger(uid) || uid <= 0) {
        throw new AppError(ErrorCode.ONCALL_SCHEDULE_INVALID_MEMBERS);
      }
      seen.add(uid);
      const user = await this.usersService.findByIdOrNull(uid);
      if (!user || !user.isActive) {
        throw new AppError(ErrorCode.ONCALL_SCHEDULE_INVALID_MEMBERS, { uid });
      }
    }
    if (seen.size !== userIds.length) {
      throw new AppError(ErrorCode.ONCALL_SCHEDULE_INVALID_MEMBERS);
    }
  }

  private async replaceMembers(
    scheduleId: string,
    userIds: number[],
  ): Promise<void> {
    await this.memberRepo.delete({ scheduleId });
    const rows = userIds.map((userId, position) => ({
      scheduleId,
      userId,
      position,
    }));
    await this.memberRepo.save(rows);
  }

  private async matchRule(
    input: RouteAlertDto,
  ): Promise<AlertRouteRule | null> {
    const rules = await this.ruleRepo.find({ where: { enabled: true } });
    const sorted = [...rules].sort(
      (a, b) =>
        b.priority - a.priority ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    );
    for (const rule of sorted) {
      if (matchAlertRule(rule, input)) return rule;
    }
    return null;
  }

  private async resolveRuleSchedule(
    rule: AlertRouteRule,
  ): Promise<(OncallSchedule & { members: OncallMember[] }) | null> {
    if (rule.scheduleId) {
      try {
        return await this.getSchedule(rule.scheduleId);
      } catch {
        return null;
      }
    }
    const schedules = await this.listSchedules();
    const enabled = schedules.filter((s) => s.enabled);
    return enabled[0] ?? null;
  }

  private async inCooldown(log: AlertRouteLog, now: Date): Promise<boolean> {
    if (!ACTIVE_LOG_STATUSES.includes(log.status as AlertLogStatus))
      return false;
    let cooldownMinutes = 15;
    if (log.ruleId) {
      const rule = await this.ruleRepo.findOne({ where: { id: log.ruleId } });
      if (rule) cooldownMinutes = rule.cooldownMinutes;
    }
    const cooldownMs = cooldownMinutes * 60_000;
    const createdAt = new Date(log.createdAt).getTime();
    return now.getTime() - createdAt < cooldownMs;
  }

  /** 投递：站内信走 UserNotificationService；其余渠道走 NotificationService 扇出。 */
  private async dispatch(
    rule: AlertRouteRule,
    alert: RouteAlertDto,
    oncallUserId: number | null,
  ): Promise<Record<string, string>> {
    const delivery: Record<string, string> = {};
    const channels = rule.channels as AlertRouteChannel[];

    if (channels.includes("inbox")) {
      if (oncallUserId !== null && this.userNotification) {
        try {
          await this.userNotification.create({
            userId: oncallUserId,
            kind: ALERT_INBOX_KIND,
            payload: {
              ruleId: rule.id,
              ruleName: rule.name,
              severity: alert.severity,
              source: alert.source ?? null,
              title: alert.title,
            },
          });
          delivery.inbox = "sent";
        } catch (err: unknown) {
          delivery.inbox = "failed";
          this.logger.warn(
            `oncall inbox notify failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else {
        delivery.inbox = "skipped";
      }
    }

    const fanOut = channels
      .filter((c) => c !== "inbox")
      .map((c) => c as AlertChannel)
      .filter((c) => Object.values(AlertChannel).includes(c));
    if (fanOut.length > 0 && this.notificationService) {
      try {
        const results = await this.notificationService.sendToChannels(
          {
            title: `【告警·${rule.name}】${alert.title}`,
            content: `级别：${alert.severity}${alert.source ? `\n来源：${alert.source}` : ""}`,
            level: this.mapLevel(alert.severity),
          },
          fanOut,
        );
        for (const [channel, status] of Object.entries(results)) {
          delivery[channel] = status;
        }
      } catch (err: unknown) {
        this.logger.warn(
          `oncall fan-out failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return delivery;
  }

  private async notifyEscalation(row: AlertRouteLog): Promise<void> {
    const rule = row.ruleId
      ? await this.ruleRepo.findOne({ where: { id: row.ruleId } })
      : null;
    const targetUserId = rule?.escalateToUserId ?? row.oncallUserId;
    const title = `【告警升级】${row.title}`;
    const content = `告警 ${row.severity} 级别超时未确认${rule ? `，规则：${rule.name}` : ""}，请立即处置。`;

    if (targetUserId !== null && this.userNotification) {
      try {
        await this.userNotification.create({
          userId: targetUserId,
          kind: ALERT_INBOX_KIND,
          payload: { alertLogId: row.id, escalated: true, title: row.title },
        });
      } catch (err: unknown) {
        this.logger.warn(
          `oncall escalation inbox failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (rule && this.notificationService) {
      const fanOut = (rule.channels as AlertRouteChannel[])
        .filter((c) => c !== "inbox")
        .map((c) => c as AlertChannel)
        .filter((c) => Object.values(AlertChannel).includes(c));
      if (fanOut.length > 0) {
        try {
          await this.notificationService.sendToChannels(
            { title, content, level: AlertLevel.CRITICAL },
            fanOut,
          );
        } catch (err: unknown) {
          this.logger.warn(
            `oncall escalation fan-out failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  private mapLevel(
    severity: string,
  ): "info" | "warning" | "error" | "critical" {
    if (severity === "critical") return "critical";
    if (severity === "warning") return "warning";
    return "info";
  }
}
