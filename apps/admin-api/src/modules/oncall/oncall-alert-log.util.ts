import type { Repository } from "typeorm";

import { ALERT_LOG_STATUSES, type AlertLogStatus } from "./oncall.constants";
import { matchAlertRule } from "./oncall.rotation";
import type { AlertRouteLog } from "./entities/alert-route-log.entity";
import type { AlertRouteRule } from "./entities/alert-route-rule.entity";
import type { OncallMember } from "./entities/oncall-member.entity";
import type { OncallSchedule } from "./entities/oncall-schedule.entity";
import type { RouteAlertDto } from "./dto/oncall.dto";

/** 冷却窗口内视为「同一活跃告警」的状态。 */
export const ACTIVE_LOG_STATUSES: AlertLogStatus[] = [
  "routed",
  "escalated",
  "acknowledged",
  "deduped",
];

type ScheduleWithMembers = OncallSchedule & { members: OncallMember[] };

/** 路由日志列表（支持按 status 过滤与条数上限，按创建时间倒序）。 */
export async function listAlertLogEntries(
  logRepo: Pick<Repository<AlertRouteLog>, "find">,
  query?: { status?: AlertLogStatus; limit?: number },
): Promise<AlertRouteLog[]> {
  const rawLimit = Number(query?.limit ?? 50);
  const take = Math.min(
    Math.max(Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50, 1),
    200,
  );
  const where: { status?: AlertLogStatus } = {};
  if (query?.status && ALERT_LOG_STATUSES.includes(query.status)) {
    where.status = query.status;
  }
  const rows = await logRepo.find({
    where,
    order: { createdAt: "DESC" },
    take,
  });
  return rows.slice(0, take);
}

/** 告警指纹冷却判定：活跃状态且距上次创建不足规则冷却窗口。 */
export async function isAlertLogInCooldown(
  log: AlertRouteLog,
  now: Date,
  ruleRepo: Pick<Repository<AlertRouteRule>, "findOne">,
): Promise<boolean> {
  if (!ACTIVE_LOG_STATUSES.includes(log.status as AlertLogStatus)) {
    return false;
  }
  let cooldownMinutes = 15;
  if (log.ruleId) {
    const rule = await ruleRepo.findOne({ where: { id: log.ruleId } });
    if (rule) cooldownMinutes = rule.cooldownMinutes;
  }
  const cooldownMs = cooldownMinutes * 60_000;
  const createdAt = new Date(log.createdAt).getTime();
  return now.getTime() - createdAt < cooldownMs;
}

/** 规则匹配：按优先级降序、同级按创建时间升序命中首条启用规则。 */
export async function pickMatchingAlertRule(
  ruleRepo: Pick<Repository<AlertRouteRule>, "find">,
  input: RouteAlertDto,
): Promise<AlertRouteRule | null> {
  const rules = await ruleRepo.find({ where: { enabled: true } });
  const sorted = [...rules].sort(
    (a, b) =>
      b.priority - a.priority || a.createdAt.getTime() - b.createdAt.getTime(),
  );
  for (const rule of sorted) {
    if (matchAlertRule(rule, input)) return rule;
  }
  return null;
}

/** 规则绑定的值班表：显式 scheduleId 优先，否则回落首个启用表。 */
export async function resolveAlertRuleSchedule(
  rule: AlertRouteRule,
  scheduleSource: {
    getSchedule: (id: string) => Promise<ScheduleWithMembers>;
    listSchedules: () => Promise<ScheduleWithMembers[]>;
  },
): Promise<ScheduleWithMembers | null> {
  if (rule.scheduleId) {
    try {
      return await scheduleSource.getSchedule(rule.scheduleId);
    } catch {
      return null;
    }
  }
  const schedules = await scheduleSource.listSchedules();
  const enabled = schedules.filter((s) => s.enabled);
  return enabled[0] ?? null;
}
