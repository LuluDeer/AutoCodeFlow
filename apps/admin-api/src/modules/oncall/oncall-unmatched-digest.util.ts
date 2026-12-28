import type { Logger } from "@nestjs/common";
import { MoreThanOrEqual, type DataSource, type Repository } from "typeorm";

import type { UserNotificationService } from "../user-notification/user-notification.service";
import {
  ALERT_UNMATCHED_DIGEST_KIND,
  ALERT_UNMATCHED_DIGEST_SAMPLE_LIMIT,
  ALERT_UNMATCHED_DIGEST_WINDOW_MINUTES,
  type AlertLogStatus,
} from "./oncall.constants";
import type { AlertRouteLog } from "./entities/alert-route-log.entity";
import type { OncallMember } from "./entities/oncall-member.entity";
import type { OncallSchedule } from "./entities/oncall-schedule.entity";

/** 未匹配告警聚合摘要载荷（C-2）。 */
export interface UnmatchedAlertDigest {
  count: number;
  sampleTitles: string[];
  sampleIds: string[];
  summary: string;
  payload: Record<string, unknown>;
}

/** 构造未匹配路由告警的聚合摘要与通知 payload（最多附带 3 条标题样例）。 */
export function buildUnmatchedAlertDigest(
  rows: ReadonlyArray<
    Pick<AlertRouteLog, "id" | "title" | "severity" | "source" | "createdAt">
  >,
  now: Date,
  windowMinutes: number = ALERT_UNMATCHED_DIGEST_WINDOW_MINUTES,
  sampleLimit: number = ALERT_UNMATCHED_DIGEST_SAMPLE_LIMIT,
): UnmatchedAlertDigest {
  const count = rows.length;
  const samples = rows.slice(0, Math.max(1, sampleLimit));
  const sampleTitles = samples.map((r) => r.title);
  const sampleIds = samples.map((r) => r.id);
  const samplePreview = sampleTitles.join("；");
  const suffix = count > sampleTitles.length ? ` 等共 ${count} 条` : "";
  const summary = `近 ${windowMinutes} 分钟有 ${count} 条未匹配路由规则的告警：${samplePreview}${suffix}`;

  return {
    count,
    sampleTitles,
    sampleIds,
    summary,
    payload: {
      count,
      windowMinutes,
      sampleTitles,
      sampleIds,
      samples: samples.map((r) => ({
        id: r.id,
        title: r.title,
        severity: r.severity,
        source: r.source ?? null,
        createdAt: new Date(r.createdAt).toISOString(),
      })),
      generatedAt: now.toISOString(),
    },
  };
}

/** 无启用值班表/值班人时回落查询首个活跃 ADMIN 用户 ID（fail-open）。 */
export async function findFirstActiveAdminUserId(
  dataSource: DataSource,
  logger?: Logger,
): Promise<number | null> {
  try {
    if (typeof dataSource?.query !== "function") return null;
    const rows = (await dataSource.query(
      `SELECT "id" FROM "users"
        WHERE "role" = 'admin' AND "isActive" = true
        ORDER BY "id" ASC
        LIMIT 1`,
    )) as Array<{ id?: unknown }>;
    const first = Array.isArray(rows) ? rows[0] : undefined;
    if (
      typeof first?.id === "number" &&
      Number.isInteger(first.id) &&
      first.id > 0
    ) {
      return first.id;
    }
    return null;
  } catch (err: unknown) {
    logger?.warn(
      `oncall unmatched digest admin fallback lookup failed (fail-open): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return null;
  }
}

/**
 * 未匹配告警小时级汇总主流程：查询近窗口 `unmatched` 行 → 解析当前值班人
 * （首个启用值班表，无值班人回落活跃 ADMIN）→ 发一条聚合 warning 站内通知。
 */
export async function executeUnmatchedAlertDigest(opts: {
  logRepo: Repository<AlertRouteLog>;
  now: Date;
  listSchedules: () => Promise<
    Array<OncallSchedule & { members: OncallMember[] }>
  >;
  resolveOncall: (
    schedule: OncallSchedule & { members: OncallMember[] },
    at: Date,
  ) => { userId: number | null };
  dataSource: DataSource;
  notifications?: UserNotificationService | null;
  logger?: Logger;
}): Promise<{ unmatchedCount: number; notifiedUserId: number | null }> {
  const {
    logRepo,
    now,
    listSchedules,
    resolveOncall,
    dataSource,
    notifications,
    logger,
  } = opts;
  const windowMs = ALERT_UNMATCHED_DIGEST_WINDOW_MINUTES * 60_000;
  const since = new Date(now.getTime() - windowMs);

  const candidates = await logRepo.find({
    where: {
      status: "unmatched",
      createdAt: MoreThanOrEqual(since),
    },
    order: { createdAt: "DESC" },
  });
  const recent = candidates
    .filter(
      (r) =>
        (r.status as AlertLogStatus) === "unmatched" &&
        new Date(r.createdAt).getTime() >= since.getTime(),
    )
    .sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

  if (recent.length === 0) {
    return { unmatchedCount: 0, notifiedUserId: null };
  }

  let targetUserId: number | null = null;
  try {
    const schedules = await listSchedules();
    for (const s of schedules.filter((x) => x.enabled)) {
      const resolved = resolveOncall(s, now);
      if (resolved.userId != null) {
        targetUserId = resolved.userId;
        break;
      }
    }
  } catch (err: unknown) {
    logger?.warn(
      `oncall unmatched digest schedule lookup failed (falling back to admin): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  if (targetUserId === null) {
    targetUserId = await findFirstActiveAdminUserId(dataSource, logger);
  }

  if (targetUserId !== null && notifications) {
    const digest = buildUnmatchedAlertDigest(
      recent,
      now,
      ALERT_UNMATCHED_DIGEST_WINDOW_MINUTES,
    );
    try {
      await notifications.create({
        userId: targetUserId,
        kind: ALERT_UNMATCHED_DIGEST_KIND,
        severity: "warning",
        summary: digest.summary,
        payload: digest.payload,
      });
    } catch (err: unknown) {
      logger?.warn(
        `oncall unmatched digest notify failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { unmatchedCount: recent.length, notifiedUserId: null };
    }
    return { unmatchedCount: recent.length, notifiedUserId: targetUserId };
  }

  return { unmatchedCount: recent.length, notifiedUserId: null };
}
