import type { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";

import type { UserNotificationService } from "../user-notification/user-notification.service";
import {
  DUTY_MISSED_ALERT_THRESHOLD,
  DUTY_MISSED_MAX_SLOTS_PER_TICK,
  DUTY_MISSED_NOTIFICATION_KIND,
} from "./employee-duty.constants";
import type { EmployeeDutyCharter } from "./entities/employee-duty-charter.entity";

/** 单个漏跑槽位。 */
export interface MissedDutySlot {
  /** 按周期切分后的整数槽位桶编号。 */
  slotBucket: number;
  /** 该槽位的预期触发时刻。 */
  scheduledAt: Date;
  /** 确定性幂等键：`missed:<charterId>:<slotBucket>`。 */
  dedupeKey: string;
}

/** 漏跑计算结果。 */
export interface MissedDutyComputation {
  /** 本次停顿期间总共跳过的周期数（未截断前的真实总数）。 */
  totalMissed: number;
  /** 本轮实际待补记的槽位列表（按时间升序，受 maxSlots 截断上限约束）。 */
  slots: MissedDutySlot[];
  /** 是否触发了单轮补记上限截断（长时间停机防无界回填）。 */
  truncated: boolean;
}

/** 单次补记与告警汇总结果。 */
export interface RecordMissedDutyOutcome {
  totalMissed: number;
  recordedCount: number;
  truncated: boolean;
  notifiedUserIds: number[];
}

/** 构造漏跑账本行的确定性幂等键。 */
export function buildMissedDedupeKey(
  charterId: string,
  slotBucket: number,
): string {
  return `missed:${charterId}:${slotBucket}`;
}

/**
 * 计算自 `lastRunAt` 到 `now` 之间漏跑的巡检槽位。
 *
 * 口径：
 * - 从未运行过（`lastRunAt == null`）或周期非法 → 无漏跑；
 * - 只有当 `elapsedMs / intervalMs >= 2` 时才产生漏跑槽位（`[1, 2)` 属于本轮正常到期）；
 * - 设 `periodsElapsed = floor(elapsedMs / intervalMs)`，则漏跑数 `totalMissed = periodsElapsed - 1`
 *   （最后一个周期由本轮即将认领的正常巡检承接）；
 * - 超出 `maxSlots`（默认 24）时保留最近的 `maxSlots` 个槽位并标记 `truncated = true`，
 *   防止长时间停机恢复时瞬间写爆账本。
 */
export function computeMissedDutySlots(
  charterId: string,
  lastRunAt: Date | string | null | undefined,
  intervalMinutes: number,
  now: Date,
  maxSlots: number = DUTY_MISSED_MAX_SLOTS_PER_TICK,
): MissedDutyComputation {
  if (!lastRunAt || !Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
    return { totalMissed: 0, slots: [], truncated: false }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
  }
  const lastMs = new Date(lastRunAt).getTime();
  const nowMs = now.getTime();
  if (!Number.isFinite(lastMs) || !Number.isFinite(nowMs) || nowMs <= lastMs) {
    return { totalMissed: 0, slots: [], truncated: false }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
  }

  const intervalMs = intervalMinutes * 60_000;
  const elapsedMs = nowMs - lastMs;
  const periodsElapsed = Math.floor(elapsedMs / intervalMs);
  if (periodsElapsed < 2) {
    return { totalMissed: 0, slots: [], truncated: false }; // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
  }

  const totalMissed = periodsElapsed - 1;
  const cap = Math.max(1, Math.floor(maxSlots));
  const truncated = totalMissed > cap;
  const startIndex = truncated ? totalMissed - cap + 1 : 1;

  const slots: MissedDutySlot[] = [];
  for (let i = startIndex; i <= totalMissed; i += 1) {
    const scheduledMs = lastMs + i * intervalMs;
    const slotBucket = Math.floor(scheduledMs / intervalMs);
    slots.push({
      slotBucket,
      scheduledAt: new Date(scheduledMs),
      dedupeKey: buildMissedDedupeKey(charterId, slotBucket),
    });
  }

  return { totalMissed, slots, truncated };
}

/** 解析补记漏跑告警接收人：charter 归属创建人 + 活跃 ADMIN（去重、fail-open）。 */
async function resolveMissedAlertRecipients(
  charter: Pick<EmployeeDutyCharter, "createdBy">,
  dataSource: DataSource,
  logger?: Logger,
): Promise<number[]> {
  const recipients = new Set<number>();
  if (
    typeof charter.createdBy === "number" &&
    Number.isInteger(charter.createdBy) &&
    charter.createdBy > 0
  ) {
    recipients.add(charter.createdBy);
  }

  try {
    const rows = (await dataSource.query(
      `SELECT "id" FROM "users"
        WHERE "role" = 'admin' AND "isActive" = true
        ORDER BY "id" ASC
        LIMIT 20`,
    )) as Array<{ id?: unknown }>;
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (
          typeof row?.id === "number" &&
          Number.isInteger(row.id) &&
          row.id > 0
        ) {
          recipients.add(row.id);
        }
      }
    }
  } catch (err: unknown) {
    logger?.warn(
      `duty missed-run admin recipient lookup failed (fail-open): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  return [...recipients];
}

/**
 * 在恢复巡检前幂等补记漏跑账本行；若本轮新落库 >= 3 条漏跑行，向 charter 创建人及
 * ADMIN 发送高优先级（`critical`）站内通知（全链路 fail-open，绝不阻断本次正常巡检）。
 */
export async function recordMissedDutyRuns(opts: {
  charter: Pick<
    EmployeeDutyCharter,
    "id" | "name" | "employeeId" | "intervalMinutes" | "lastRunAt" | "createdBy"
  >;
  now: Date;
  dataSource: DataSource;
  notifications?: UserNotificationService | null;
  logger?: Logger;
  maxSlots?: number;
  notifyThreshold?: number;
}): Promise<RecordMissedDutyOutcome> {
  const {
    charter,
    now,
    dataSource,
    notifications,
    logger,
    maxSlots = DUTY_MISSED_MAX_SLOTS_PER_TICK,
    notifyThreshold = DUTY_MISSED_ALERT_THRESHOLD,
  } = opts;

  const computed = computeMissedDutySlots(
    charter.id,
    charter.lastRunAt,
    charter.intervalMinutes,
    now,
    maxSlots,
  );
  if (computed.slots.length === 0) {
    return {
      totalMissed: 0,
      recordedCount: 0,
      truncated: false, // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
      notifiedUserIds: [],
    };
  }

  let recordedCount = 0;
  for (let idx = 0; idx < computed.slots.length; idx += 1) {
    const slot = computed.slots[idx];
    const isLast = idx === computed.slots.length - 1;
    const summary =
      computed.truncated && isLast
        ? `巡检周期漏跑（计划时刻 ${slot.scheduledAt.toISOString()}；本轮共漏跑 ${computed.totalMissed} 次，已按上限补记最近 ${computed.slots.length} 次）`
        : `巡检周期漏跑（计划时刻 ${slot.scheduledAt.toISOString()}）`;
    const result = (await dataSource.query(
      `INSERT INTO "employee_duty_runs"
         ("charterId", "status", "triggerSource", "dedupeKey", "matchedCount",
          "summary", "unitUsage", "error", "startedAt", "finishedAt")
       VALUES ($1, 'missed', 'cron', $2, 0, $3, 0, NULL, $4, $5)
       ON CONFLICT ("dedupeKey") DO NOTHING
       RETURNING "id"`,
      [
        charter.id,
        slot.dedupeKey,
        summary,
        slot.scheduledAt.toISOString(),
        now.toISOString(),
      ],
    )) as Array<{ id: string }> | [Array<{ id: string }>, number];
    const rows = Array.isArray(result[0]) ? result[0] : result;
    if (rows.length > 0) {
      recordedCount += 1;
    }
  }

  const notifiedUserIds: number[] = [];
  if (recordedCount >= notifyThreshold && notifications) {
    const recipients = await resolveMissedAlertRecipients(
      charter,
      dataSource,
      logger,
    );
    const firstSlot = computed.slots[0];
    const lastSlot = computed.slots[computed.slots.length - 1];
    const summaryText = computed.truncated
      ? `值守职责「${charter.name}」累计漏跑 ${computed.totalMissed} 个周期（已补记最近 ${recordedCount} 条）`
      : `值守职责「${charter.name}」连续漏跑 ${recordedCount} 个周期`;

    for (const userId of recipients) {
      try {
        await notifications.create({
          userId,
          kind: DUTY_MISSED_NOTIFICATION_KIND,
          severity: "critical",
          summary: summaryText,
          payload: {
            charterId: charter.id,
            charterName: charter.name,
            employeeId: charter.employeeId,
            intervalMinutes: charter.intervalMinutes,
            missedCount: computed.totalMissed,
            recordedCount,
            truncated: computed.truncated,
            firstMissedAt: firstSlot.scheduledAt.toISOString(),
            lastMissedAt: lastSlot.scheduledAt.toISOString(),
            detectedAt: now.toISOString(),
          },
        });
        notifiedUserIds.push(userId);
      } catch (err: unknown) {
        logger?.warn(
          `duty missed-run notification failed for user ${userId} (fail-open): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  return {
    totalMissed: computed.totalMissed,
    recordedCount,
    truncated: computed.truncated,
    notifiedUserIds,
  };
}
