import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { guardedCron } from "../../common/utils/cron-guard.util";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { SchedulerService } from "../scheduler/scheduler.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import {
  RecommendationItemDto,
  RecommendationListDto,
  ReasonCode,
  UpgradeItemDto,
  CheckUpgradesResultDto,
} from "./dto/skill-recommend.dto";
import { SkillRecommendDelivery } from "./entities/skill-recommend-delivery.entity";
import { isNewerVersion } from "./version.util";

/** 评价数门槛：少于该条数不参与「高评分」理由。 */
const REVIEW_MIN_COUNT = 2;
/** 高评分均分门槛（5 分制）。 */
const RATING_MIN_AVG = 4;

/** 升级提醒通知 kind / 级别。 */
const UPGRADE_KIND = "capability.upgrade.available";

/**
 * 团队技能推荐 + 升级主动提醒服务（W3-6）。
 *
 * 团队口径：与当前用户同属一个或多个项目的其他成员（`project_members`）。
 * 信号：团队成员安装数（user 范围 active 安装）、团队收藏数、团队评价均分 / 评价数。
 *
 * 只读复用既有能力 / 社交 / 安装表（不改动那些模块文件）；投递去重落
 * `skill_recommend_deliveries`，唯一键保证同用户同技能同版本同 kind 只投一次。
 */
@Injectable()
export class SkillRecommendService {
  private readonly logger = new Logger(SkillRecommendService.name);

  constructor(
    @InjectRepository(SkillRecommendDelivery)
    private readonly deliveryRepo: Repository<SkillRecommendDelivery>,
    private readonly dataSource: DataSource,
    private readonly userNotifications: UserNotificationService,
    @Optional()
    private readonly scheduler?: SchedulerService | null,
  ) {}

  // ── 团队推荐 ──────────────────────────────────────────────────────────────

  /** 当前用户视角的团队推荐列表（SQL 层聚合 + 分页，不全表拉内存排序）。 */
  async listRecommendations(
    userId: number,
    page: number,
    pageSize: number,
  ): Promise<RecommendationListDto> {
    const safePage = clampPage(page);
    const safePageSize = clampPageSize(pageSize, 20);
    const teamIds = await this.teamMemberIds(userId);
    if (teamIds.length === 0) {
      return { data: [], total: 0, page: safePage, pageSize: safePageSize };
    }

    const whereSignals = `
      AND (COALESCE(inst.team_install, 0) > 0
        OR COALESCE(fav.team_fav, 0) > 0
        OR COALESCE(rev.review_count, 0) > 0)
    `;
    const fromBase = `
      FROM capabilities c
      LEFT JOIN (
        SELECT "capabilityId", COUNT(*) AS team_install
        FROM capability_installations
        WHERE "scopeType" = 'user' AND "uninstalledAt" IS NULL
          AND "scopeId" = ANY($1::text[])
        GROUP BY "capabilityId"
      ) inst ON inst."capabilityId" = c.id
      LEFT JOIN (
        SELECT capability_id, COUNT(*) AS team_fav
        FROM capability_favorite
        WHERE user_id::text = ANY($1::text[])
        GROUP BY capability_id
      ) fav ON fav.capability_id = c.id
      LEFT JOIN (
        SELECT capability_id, AVG(rating)::float AS rating_avg,
          COUNT(*) AS review_count
        FROM capability_review
        WHERE user_id::text = ANY($1::text[])
        GROUP BY capability_id
      ) rev ON rev.capability_id = c.id
      WHERE c.enabled = true AND c.visibility = 'global'
        AND c.id NOT IN (
          SELECT "capabilityId" FROM capability_installations
          WHERE "scopeType" = 'user' AND "uninstalledAt" IS NULL AND "scopeId" = $2::text
        )
        AND c.id NOT IN (
          SELECT capability_id FROM capability_favorite WHERE user_id = $2::int
        )
        ${whereSignals}
    `;

    const [countRows] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS total ${fromBase}`,
      [teamIds.map(String), userId],
    );
    const total = countRows?.total ?? 0;

    const rows = await this.dataSource.query(
      `
      SELECT c.id, c.key, c.label, c.kind, c.version,
        COALESCE(inst.team_install, 0) AS team_install,
        COALESCE(fav.team_fav, 0) AS team_fav,
        rev.rating_avg, COALESCE(rev.review_count, 0) AS review_count
      ${fromBase}
      ORDER BY (COALESCE(inst.team_install, 0) + COALESCE(fav.team_fav, 0)) DESC,
        COALESCE(rev.rating_avg, 0) DESC,
        COALESCE(rev.review_count, 0) DESC, c.key ASC
      LIMIT $3 OFFSET $4
      `,
      [
        teamIds.map(String),
        userId,
        safePageSize,
        (safePage - 1) * safePageSize,
      ],
    );

    const data: RecommendationItemDto[] = rows.map(
      (row: Record<string, unknown>) => this.toRecommendation(row),
    );
    return { data, total, page: safePage, pageSize: safePageSize };
  }

  // ── 升级提醒 ──────────────────────────────────────────────────────────────

  /** 当前用户可升级的安装（已安装版本落后于注册表当前版本）。 */
  async listUpgradeable(userId: number): Promise<UpgradeItemDto[]> {
    const rows = await this.dataSource.query(
      `
      SELECT i."capabilityId", i.version AS installed_version,
        c.key, c.label, c.version AS latest_version
      FROM capability_installations i
      JOIN capabilities c ON c.id = i."capabilityId"
      WHERE i."scopeType" = 'user' AND i."uninstalledAt" IS NULL
        AND i."scopeId" = $1::text AND c.enabled = true
      `,
      [String(userId)],
    );
    return rows
      .filter((row: Record<string, unknown>) =>
        isNewerVersion(
          String(row.latest_version),
          String(row.installed_version),
        ),
      )
      .map((row: Record<string, unknown>) => ({
        capabilityId: String(row.capabilityId),
        capabilityKey: String(row.key),
        label: String(row.label),
        installedVersion: String(row.installed_version),
        latestVersion: String(row.latest_version),
      }));
  }

  /**
   * 扫描全部可升级安装并投递去重提醒（cron 体 + 手动端点共用）。
   * 返回本次扫描到的可升级数与新投递提醒数。
   */
  async checkAndNotifyUpgrades(): Promise<CheckUpgradesResultDto> {
    const rows = await this.dataSource.query(
      `
      SELECT i."capabilityId", i."scopeId" AS user_id, i.version AS installed_version,
        c.key, c.label, c.version AS latest_version
      FROM capability_installations i
      JOIN capabilities c ON c.id = i."capabilityId"
      WHERE i."scopeType" = 'user' AND i."uninstalledAt" IS NULL
        AND c.enabled = true
      `,
      [],
    );

    const upgradeable = rows.filter((row: Record<string, unknown>) =>
      isNewerVersion(String(row.latest_version), String(row.installed_version)),
    );

    let notified = 0;
    for (const row of upgradeable) {
      const userId = Number(row.user_id);
      if (!Number.isInteger(userId)) continue;
      const delivered = await this.recordDelivery(
        userId,
        String(row.capabilityId),
        String(row.latest_version),
      );
      if (!delivered) continue;

      await this.userNotifications.create({
        userId,
        kind: UPGRADE_KIND,
        severity: "warning",
        summary: `技能「${row.label}」有新版本 ${row.latest_version}`,
        payload: {
          capabilityId: String(row.capabilityId),
          capabilityKey: String(row.key),
          label: String(row.label),
          installedVersion: String(row.installed_version),
          latestVersion: String(row.latest_version),
        },
      });
      notified += 1;
    }
    return { checked: upgradeable.length, notified };
  }

  /** 每小时扫描一轮升级提醒；Leader 门禁 + 异常闸口径同 employee digest sweep。 */
  @Cron("0 * * * *")
  async upgradeSweep(): Promise<void> {
    if (!this.isLeader()) {
      this.logger.debug("skill upgrade sweep skipped: not the leader");
      return;
    }
    await guardedCron("skill-recommend.upgradeSweep", this.logger, () =>
      this.checkAndNotifyUpgrades(),
    );
  }

  // ── 内部 ─────────────────────────────────────────────────────────────────

  /** 团队成员 id（同项目其他成员，去重，不含本人）。 */
  private async teamMemberIds(userId: number): Promise<number[]> {
    const rows = await this.dataSource.query(
      `
      SELECT DISTINCT pm."userId" AS uid
      FROM project_members pm
      WHERE pm."projectId" IN (
        SELECT "projectId" FROM project_members WHERE "userId" = $1
      ) AND pm."userId" <> $1
      `,
      [userId],
    );
    return rows
      .map((row: Record<string, unknown>) => Number(row.uid))
      .filter((n: number) => Number.isInteger(n));
  }

  /**
   * 去重投递：唯一键冲突视为已投过。返回 true 表示本次为新投递。
   */
  private async recordDelivery(
    userId: number,
    capabilityId: string,
    version: string,
  ): Promise<boolean> {
    const inserted = await this.dataSource.query(
      `
      INSERT INTO skill_recommend_deliveries
        ("id", "userId", "capabilityId", "deliveredVersion", "kind")
      VALUES (gen_random_uuid(), $1, $2, $3, 'upgrade')
      ON CONFLICT ON CONSTRAINT
        "uq_skill_recommend_deliveries_user_cap_version_kind"
      DO NOTHING
      RETURNING "id"
      `,
      [userId, capabilityId, version],
    );
    return inserted.length > 0;
  }

  private toRecommendation(
    row: Record<string, unknown>,
  ): RecommendationItemDto {
    const reviewCount = Number(row.review_count ?? 0);
    const ratingAvg =
      row.rating_avg === null || row.rating_avg === undefined
        ? null
        : Number(row.rating_avg);
    const reasonCode = this.reasonFor(
      Number(row.team_install ?? 0),
      Number(row.team_fav ?? 0),
      reviewCount,
      ratingAvg,
    );
    return {
      id: String(row.id),
      key: String(row.key),
      label: String(row.label),
      kind: String(row.kind),
      version: String(row.version),
      reasonCode,
      ratingAvg,
      reviewCount,
      teamInstallCount: Number(row.team_install ?? 0),
      teamFavoriteCount: Number(row.team_fav ?? 0),
    };
  }

  private reasonFor(
    teamInstall: number,
    teamFavorite: number,
    reviewCount: number,
    ratingAvg: number | null,
  ): ReasonCode {
    if (teamInstall > 0) return "team_used_not_installed";
    if (
      reviewCount >= REVIEW_MIN_COUNT &&
      ratingAvg !== null &&
      ratingAvg >= RATING_MIN_AVG
    ) {
      return "highly_rated";
    }
    return "team_popular";
  }

  private isLeader(): boolean {
    try {
      return this.scheduler?.getStats().isLeader === true;
    } catch {
      return false;
    }
  }
}
