import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";

import { guardedCron } from "../../common/utils/cron-guard.util";
import { SchedulerService } from "../scheduler/scheduler.service";
import { UserNotificationService } from "../../modules/user-notification/user-notification.service";
import {
  NotificationDeferredItem,
  type NotificationSeverity,
} from "./entities/notification-deferred-item.entity";
import { NotificationUserPrefs } from "./entities/notification-user-prefs.entity";
import type {
  NotificationPrefsViewDto,
  UpdateNotificationPrefsDto,
} from "./dto/notification-prefs.dto";
import {
  evaluateDnd,
  isPushAllowed,
  type DndPrefsLike,
} from "./dnd-window.util";
import { isKindMuted, normalizeMutedKinds } from "./muted-kinds.util";

export { isKindMuted };

/** 摘要通知 kind（`user_notification.kind` 无 CHECK 词表，varchar 64）。 */
export const DIGEST_KIND = "notification.digest";

/** 摘要分组类别闭包。 */
export const DIGEST_CATEGORIES = [
  "approval",
  "alert",
  "recommendation",
  "other",
] as const;
export type DigestCategory = (typeof DIGEST_CATEGORIES)[number];

/** 缓冲条目落库入参。 */
export interface DeferredItemInput {
  userId: number;
  kind: string;
  payload: Record<string, unknown>;
  severity: NotificationSeverity;
  summary?: string | null;
}

const DEFAULT_TIMEZONE = "Asia/Shanghai";
const DIGEST_ITEM_PREVIEW_LIMIT = 5;

/**
 * 个人通知偏好 + DND/摘要缓冲服务（W3-6）。
 *
 * 依赖面刻意收敛，避免模块环：
 * - 只 `forFeature` 本模块两张表；不 import `UserNotificationModule`；
 * - `UserNotificationService` 经 `ModuleRef` 惰性解析（与 `EmployeeDigestModule`
 *   解析 `NotificationService` 同款先例），摘要落库时再取；测试 / 裁剪装配缺席时
 *   回落 null，摘要条目保留待下轮重试。
 *
 * 无偏好记录的用户：DND 不生效、摘要关闭，行为与 HEAD 一致。
 */
@Injectable()
export class NotificationPrefsService {
  private readonly logger = new Logger(NotificationPrefsService.name);

  constructor(
    @InjectRepository(NotificationUserPrefs)
    private readonly prefsRepo: Repository<NotificationUserPrefs>,
    @InjectRepository(NotificationDeferredItem)
    private readonly deferredRepo: Repository<NotificationDeferredItem>,
    @Optional()
    private readonly scheduler?: SchedulerService | null,
    @Optional()
    private readonly moduleRef?: ModuleRef | null,
  ) {}

  /** 每分钟扫描一次摘要到期用户；Leader 门禁 + 异常闸口径同 employee digest sweep。 */
  @Cron("* * * * *")
  async digestSweep(): Promise<void> {
    if (!this.isLeader()) {
      this.logger.debug("notification digest sweep skipped: not the leader");
      return;
    }
    await guardedCron("notification-prefs.digestSweep", this.logger, () =>
      this.processDigest(),
    );
  }

  private isLeader(): boolean {
    try {
      return this.scheduler?.getStats().isLeader === true;
    } catch {
      return false;
    }
  }

  // ── 偏好读写 ──────────────────────────────────────────────────────────────

  /** 取偏好行；无记录返回 null（调用方按「无偏好」处理）。 */
  async findPrefs(userId: number): Promise<NotificationUserPrefs | null> {
    return this.prefsRepo.findOne({ where: { userId } });
  }

  /** 读模型：无记录时返回默认值。 */
  async getPrefsView(userId: number): Promise<NotificationPrefsViewDto> {
    const row = await this.findPrefs(userId);
    return this.toView(row ?? this.defaults(userId));
  }

  /** 新建 / 更新偏好（仅本人；service 不收 userId 入参之外的身份字段）。 */
  async upsertPrefs(
    userId: number,
    dto: UpdateNotificationPrefsDto,
  ): Promise<NotificationPrefsViewDto> {
    const existing = await this.findPrefs(userId);
    const patch: Partial<NotificationUserPrefs> = {};

    if (dto.dndEnabled !== undefined) patch.dndEnabled = dto.dndEnabled;
    if (dto.dndStart !== undefined) patch.dndStart = dto.dndStart;
    if (dto.dndEnd !== undefined) patch.dndEnd = dto.dndEnd;
    if (dto.timezone !== undefined && dto.timezone.trim())
      patch.timezone = dto.timezone.trim();
    if (dto.allowCritical !== undefined)
      patch.allowCritical = dto.allowCritical;
    if (dto.digestEnabled !== undefined)
      patch.digestEnabled = dto.digestEnabled;
    if (dto.digestTime !== undefined) patch.digestTime = dto.digestTime;
    if (dto.dndUntil !== undefined) {
      patch.dndUntil = dto.dndUntil ? new Date(dto.dndUntil) : null;
    }
    if (dto.mutedKinds !== undefined) {
      patch.mutedKinds = normalizeMutedKinds(dto.mutedKinds);
    }

    let row: NotificationUserPrefs;
    if (existing) {
      await this.prefsRepo.update({ userId }, patch);
      row = (await this.findPrefs(userId))!;
    } else {
      row = this.prefsRepo.create({
        userId,
        ...this.defaults(userId),
        ...(patch as NotificationUserPrefs),
      });
      row = await this.prefsRepo.save(row);
    }
    return this.toView(row);
  }

  /** 清除手动免打扰（`dndUntil` 置 NULL），窗口规则不受影响。 */
  async clearManualDnd(userId: number): Promise<NotificationPrefsViewDto> {
    const existing = await this.findPrefs(userId);
    if (existing) {
      await this.prefsRepo.update({ userId }, { dndUntil: null });
      const row = (await this.findPrefs(userId))!;
      return this.toView(row);
    }
    return this.toView(this.defaults(userId));
  }

  // ── DND 判定（供推送方 / 收件箱挂钩查询）────────────────────────────────────

  /**
   * 某级别通知当前是否允许即时推送。无偏好记录 → true（HEAD 行为不变）。
   */
  async isPushAllowed(
    userId: number,
    severity: NotificationSeverity,
    now: Date = new Date(),
  ): Promise<boolean> {
    const prefs = await this.findPrefs(userId);
    return isPushAllowed(prefs, severity, now);
  }

  /**
   * 某通知 `kind` 是否命中该用户的个人静默类别/前缀列表（C-3）。
   * 无偏好记录或列表为空 → false。
   */
  async isKindMutedForUser(userId: number, kind: string): Promise<boolean> {
    const prefs = await this.findPrefs(userId);
    if (!prefs) return false;
    return isKindMuted(kind, prefs.mutedKinds);
  }

  /** DND 评估详情（service / 测试共用）。 */
  async evaluate(
    userId: number,
    now: Date = new Date(),
  ): Promise<{ prefs: DndPrefsLike | null; active: boolean }> {
    const prefs = await this.findPrefs(userId);
    if (!prefs) return { prefs: null, active: false };
    return { prefs, active: evaluateDnd(prefs, now).active };
  }

  // ── 延迟缓冲 ─────────────────────────────────────────────────────────────

  /** 记入摘要缓冲（DND 期被拦下的非 critical 项）。 */
  async recordDeferred(
    input: DeferredItemInput,
  ): Promise<NotificationDeferredItem> {
    const row = this.deferredRepo.create({
      userId: input.userId,
      kind: input.kind,
      payload: input.payload ?? {},
      severity: input.severity,
      summary: input.summary ?? null,
      digestedAt: null,
    });
    // adr-026-exempt: 新建实体 INSERT（新主键首次落库），不覆盖任何既有行状态
    return this.deferredRepo.save(row);
  }

  // ── 摘要任务 ──────────────────────────────────────────────────────────────

  /**
   * 摘要扫描体（与 `@Cron` 分开：可测 + 异常闸包裹）。
   *
   * 到点且有未汇总缓冲项的启用用户：原子认领当天桶 → 聚合一条 digest 站内通知 →
   * 成功回写 `digestedAt`；失败保留待下轮重试。
   */
  async processDigest(now: Date = new Date()): Promise<{ digested: number }> {
    const all = await this.prefsRepo.find({
      where: { digestEnabled: true },
    });
    let digested = 0;
    for (const prefs of all) {
      try {
        if (await this.processOne(prefs, now)) digested += 1;
      } catch (err: unknown) {
        this.logger.warn(
          `digest for user ${prefs.userId} failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return { digested };
  }

  /** 处理单个用户；返回是否本轮出了摘要。 */
  private async processOne(
    prefs: NotificationUserPrefs,
    now: Date,
  ): Promise<boolean> {
    const pending = await this.deferredRepo.find({
      where: { userId: prefs.userId, digestedAt: IsNull() },
      order: { createdAt: "ASC", id: "ASC" },
    });
    if (pending.length === 0) return false;
    if (!this.digestTimeReached(prefs, now)) return false;

    // 原子认领当天桶：WHERE 谓词保证 `lastDigestAt` 已在今天的行不会被重复认领；
    // 并发多副本只有一个 affected=1。
    const todayStart = this.localTodayStart(now, prefs.timezone);
    const claim = await this.prefsRepo
      .createQueryBuilder()
      .update(NotificationUserPrefs)
      .set({ lastDigestAt: now })
      .where("id = :id", { id: prefs.id })
      .andWhere('"lastDigestAt" IS NULL OR "lastDigestAt" < :todayStart', {
        todayStart,
      })
      .execute();
    if ((claim.affected ?? 0) !== 1) return false;

    const digestService = this.resolveUserNotificationService();
    if (!digestService) {
      // 通知服务缺席：撤销认领，条目保留待下轮。
      // adr-026-exempt: 上一行已用 affected=1 条件 UPDATE 原子认领本批次摘要，此处回滚 lastDigestAt 释放认领
      await this.prefsRepo.update({ id: prefs.id }, { lastDigestAt: null });
      return false;
    }

    const payload = this.buildDigestPayload(pending);
    await digestService.create({
      userId: prefs.userId,
      kind: DIGEST_KIND,
      payload,
    });

    await this.deferredRepo.update(
      { userId: prefs.userId, digestedAt: IsNull() },
      { digestedAt: now },
    );
    return true;
  }

  /** 当前本地时间是否已到该用户的摘要时间（分钟粒度）。 */
  private digestTimeReached(prefs: NotificationUserPrefs, now: Date): boolean {
    const [dh, dm] = prefs.digestTime.split(":").map(Number);
    const local = this.localParts(now, prefs.timezone);
    return local.hour > dh || (local.hour === dh && local.minute >= dm);
  }

  /** 聚合缓冲条目为 digest payload。 */
  private buildDigestPayload(
    items: NotificationDeferredItem[],
  ): Record<string, unknown> {
    const counts: Record<DigestCategory, number> = {
      approval: 0,
      alert: 0,
      recommendation: 0,
      other: 0,
    };
    for (const item of items) counts[categorize(item.kind)] += 1;
    const preview = items.slice(0, DIGEST_ITEM_PREVIEW_LIMIT).map((item) => ({
      id: item.id,
      kind: item.kind,
      summary: item.summary,
    }));
    return {
      digest: true,
      total: items.length,
      counts,
      items: preview,
    };
  }

  private resolveUserNotificationService(): UserNotificationService | null {
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(UserNotificationService, { strict: false });
    } catch {
      return null;
    }
  }

  private defaults(userId: number): NotificationUserPrefs {
    const row = this.prefsRepo.create({
      userId,
      dndEnabled: false,
      dndStart: null,
      dndEnd: null,
      timezone: DEFAULT_TIMEZONE,
      dndUntil: null,
      allowCritical: true,
      digestEnabled: false,
      digestTime: "09:00",
      lastDigestAt: null,
      mutedKinds: [],
    });
    return row;
  }

  private toView(row: NotificationUserPrefs): NotificationPrefsViewDto {
    return {
      userId: row.userId,
      dndEnabled: row.dndEnabled,
      dndStart: row.dndStart,
      dndEnd: row.dndEnd,
      timezone: row.timezone,
      dndUntil: row.dndUntil,
      allowCritical: row.allowCritical,
      digestEnabled: row.digestEnabled,
      digestTime: row.digestTime,
      lastDigestAt: row.lastDigestAt,
      mutedKinds: Array.isArray(row.mutedKinds) ? row.mutedKinds : [],
    };
  }

  private localParts(
    now: Date,
    timezone: string,
  ): { hour: number; minute: number } {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        hour12: false,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).formatToParts(now);
      const get = (type: string): number | null => {
        const p = parts.find((x) => x.type === type);
        if (!p) return null;
        const n = Number(p.value);
        return Number.isFinite(n) ? n : null;
      };
      const h = get("hour");
      const m = get("minute");
      if (h !== null && m !== null)
        return { hour: h === 24 ? 0 : h, minute: m };
    } catch {
      // 回落服务端本地时间
    }
    return { hour: now.getHours(), minute: now.getMinutes() };
  }

  /** 该时区本地今天 00:00 的近似 instant（UTC 当天零点，作为当天桶分界）。 */
  private localTodayStart(now: Date, timezone: string): Date {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const num = (type: string): number => {
      const p = parts.find((x) => x.type === type);
      return p ? Number(p.value) : 1;
    };
    return new Date(Date.UTC(num("year"), num("month") - 1, num("day")));
  }
}

/** 按 kind 归类摘要分组。 */
export function categorize(kind: string): DigestCategory {
  if (/approval|grant|delegation|approve|reject/i.test(kind)) return "approval";
  if (/alert|sla|warning|critical|incident|sla-alert/i.test(kind))
    return "alert";
  if (/recommend|upgrade|capability|skill|install/i.test(kind))
    return "recommendation";
  return "other";
}
