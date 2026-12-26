import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, LessThan, Repository } from "typeorm";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { AccessReviewCampaign } from "./entities/access-review-campaign.entity";

/** 逾期复核活动升级通知类型（长度 30 ≤ varchar(64)）。 */
export const ACCESS_REVIEW_OVERDUE_NOTIFICATION_KIND =
  "access_review.campaign.overdue";

/** 单次巡检最多处理的逾期活动数（防全表无界扇出）。 */
const OVERDUE_SWEEP_BATCH_LIMIT = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 判断授权复核活动是否已逾期：仅进行中（`status === "active"`）且 `dueAt < now` 为真。
 * 草稿 / 已完成 / 已取消活动即使曾设置过期时间也不计作逾期。
 */
export function isAccessReviewCampaignOverdue(
  campaign: { status: string; dueAt?: Date | string | null },
  now: Date = new Date(),
): boolean {
  if (campaign.status !== "active" || !campaign.dueAt) return false;
  const due =
    campaign.dueAt instanceof Date ? campaign.dueAt : new Date(campaign.dueAt);
  if (Number.isNaN(due.getTime())) return false;
  return due.getTime() < now.getTime();
}

const PENDING_COUNT_BY_CAMPAIGNS_SQL = `
  SELECT "campaignId", COUNT(*)::int AS "pendingCount"
    FROM "access_review_items"
   WHERE "campaignId" = ANY($1::uuid[])
     AND "decision" = 'pending'
   GROUP BY "campaignId"
`;

const ALREADY_NOTIFIED_TODAY_SQL = `
  SELECT DISTINCT payload->>'campaignId' AS "campaignId"
    FROM "user_notification"
   WHERE "kind" = $1
     AND "created_at" >= $2
     AND payload->>'campaignId' = ANY($3::text[])
`;

function toUtcDayBucket(now: Date): { dayBucket: string; dayStart: Date } {
  const dayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const dayBucket = dayStart.toISOString().slice(0, 10);
  return { dayBucket, dayStart };
}

/**
 * W41-E（r77 E-3）：逾期授权复核活动每日升级提醒服务。
 *
 * - 每日 09:00（Leader-only + `guardedCron` 异常闸）扫描 `status = 'active'` 且
 *   `dueAt < now` 的复核活动；
 * - 一次分组 SQL 统计每个活动的 `pending` 项数量（无 N+1）；
 * - 向活动创建人（`createdByUserId`）发送 `warning` 级别站内通知
 *   （`kind: "access_review.campaign.overdue"`）；
 * - 按「UTC 自然日 + campaignId」做双层幂等去重（DB 查当天已发通知 + 进程内缓存），
 *   重启或主节点切换不会在同日重复刷屏；单条失败 fail-open 只 warn。
 */
@Injectable()
export class AccessReviewOverdueService {
  private readonly logger = new Logger(AccessReviewOverdueService.name);
  private lastDayBucket: string | null = null;
  private readonly notifiedKeys = new Set<string>();

  constructor(
    @InjectRepository(AccessReviewCampaign)
    private readonly campaigns: Repository<AccessReviewCampaign>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly userNotification: UserNotificationService | null = null,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
  ) {}

  /** 每天 09:00：仅 Cron Leader 执行，外裹 guardedCron 顶层异常闸。 */
  @Cron("0 9 * * *")
  async dailyOverdueEscalationTick(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug(
        "access review overdue escalation skipped: not the cron leader",
      );
      return;
    }
    await guardedCron("access-review.dailyOverdueEscalation", this.logger, () =>
      this.escalateOverdueCampaigns(new Date()),
    );
  }

  /** 扫描并发送逾期升级提醒（抽离便于单测；返回本轮新发送通知条数）。 */
  async escalateOverdueCampaigns(now: Date = new Date()): Promise<number> {
    const overdueCampaigns = await this.campaigns.find({
      where: {
        status: "active",
        dueAt: LessThan(now),
      },
      order: { dueAt: "ASC", id: "ASC" },
      take: OVERDUE_SWEEP_BATCH_LIMIT,
    });
    if (overdueCampaigns.length === 0) return 0;

    if (!this.userNotification) {
      this.logger.warn(
        `access review overdue escalation skipped (notification service absent): ${overdueCampaigns.length} overdue`,
      );
      return 0;
    }

    const { dayBucket, dayStart } = toUtcDayBucket(now);
    if (this.lastDayBucket !== dayBucket) {
      this.notifiedKeys.clear();
      this.lastDayBucket = dayBucket;
    }

    const campaignIds = overdueCampaigns.map((c) => c.id);
    const [pendingByCampaign, alreadyNotifiedToday] = await Promise.all([
      this.loadPendingCounts(campaignIds),
      this.loadAlreadyNotifiedToday(dayStart, campaignIds),
    ]);

    let notified = 0;
    for (const campaign of overdueCampaigns) {
      const memKey = `${campaign.id}:${dayBucket}`;
      if (
        this.notifiedKeys.has(memKey) ||
        alreadyNotifiedToday.has(campaign.id)
      ) {
        this.notifiedKeys.add(memKey);
        continue;
      }

      const ownerId = Number(campaign.createdByUserId);
      if (!Number.isInteger(ownerId) || ownerId <= 0) {
        this.logger.warn(
          `access review overdue escalation skipped (invalid createdByUserId=${campaign.createdByUserId}): campaign ${campaign.id}`,
        );
        continue;
      }

      const pendingCount = pendingByCampaign.get(campaign.id) ?? 0;
      const dueMs = campaign.dueAt ? campaign.dueAt.getTime() : now.getTime();
      const overdueDays = Math.max(
        1,
        Math.floor((now.getTime() - dueMs) / DAY_MS),
      );

      try {
        await this.userNotification.create({
          userId: ownerId,
          kind: ACCESS_REVIEW_OVERDUE_NOTIFICATION_KIND,
          severity: "warning",
          summary: `${campaign.name} (${pendingCount} pending)`,
          payload: {
            campaignId: campaign.id,
            campaignName: campaign.name,
            dueAt: campaign.dueAt ? campaign.dueAt.toISOString() : null,
            pendingCount,
            overdueDays,
            dayBucket,
          },
        });
        this.notifiedKeys.add(memKey);
        notified += 1;
      } catch (err: unknown) {
        this.logger.warn(
          `access review overdue escalation failed for ${campaign.id} (fail-open): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (notified > 0) {
      this.logger.log(
        `Access review overdue escalation: sent ${notified} warning notification(s) for ${dayBucket}`,
      );
    }
    return notified;
  }

  private async loadPendingCounts(
    campaignIds: string[],
  ): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (campaignIds.length === 0) return map;
    try {
      const rows = (await this.dataSource.query(
        PENDING_COUNT_BY_CAMPAIGNS_SQL,
        [campaignIds],
      )) as Array<{ campaignId?: string; pendingCount?: number | string }>;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (typeof row?.campaignId === "string") {
            map.set(row.campaignId, Number(row.pendingCount) || 0);
          }
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `access review overdue pending-count query failed (defaulting to 0): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return map;
  }

  private async loadAlreadyNotifiedToday(
    dayStart: Date,
    campaignIds: string[],
  ): Promise<Set<string>> {
    const sent = new Set<string>();
    if (campaignIds.length === 0) return sent;
    try {
      const rows = (await this.dataSource.query(ALREADY_NOTIFIED_TODAY_SQL, [
        ACCESS_REVIEW_OVERDUE_NOTIFICATION_KIND,
        dayStart,
        campaignIds,
      ])) as Array<{ campaignId?: string }>;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (typeof row?.campaignId === "string" && row.campaignId) {
            sent.add(row.campaignId);
          }
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `access review overdue dedupe query failed (falling back to in-memory dedupe): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return sent;
  }
}
