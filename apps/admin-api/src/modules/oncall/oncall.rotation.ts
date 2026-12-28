import { createHash } from "node:crypto";

import {
  ROTATION_PERIOD_MS,
  SEVERITY_RANK,
  type AlertSeverity,
  type RotationPeriod,
} from "./oncall.constants";

/** 值班成员（服务层入参形状，位置从 0 起、有序）。 */
export interface OncallMemberSlot {
  userId: number;
  position: number;
}

/** 值班表（纯函数只消费这两个字段）。 */
export interface OncallScheduleRotation {
  rotationPeriod: RotationPeriod;
  anchorAt: Date | string | number;
}

/** 覆盖窗口（纯函数入参形状）。 */
export interface OncallOverrideWindow {
  userId: number;
  startsAt: Date | string | number;
  endsAt: Date | string | number;
}

/**
 * 按周期槽位确定性轮换：锚点 `anchorAt` 起，每过一个周期轮换一名成员。
 *
 * - 成员按 `position` 升序成环，槽位 `floor((at - anchorAt)/periodMs) mod n`；
 * - `at` 早于锚点时落在第 0 位（负时间不取模，避免环形错向）；
 * - 空成员表返回 `null`（调用方记「无值班人」，不虚构身份）。
 *
 * 纯函数、无 now 依赖，边界用例（跨周期边界秒、锚点前后）由单测钉住。
 */
export function computeOncallUserAt(
  schedule: OncallScheduleRotation,
  members: readonly OncallMemberSlot[],
  at: Date,
): number | null {
  const ordered = [...members].sort((a, b) => a.position - b.position);
  if (ordered.length === 0) return null;
  const anchor = new Date(schedule.anchorAt).getTime();
  const periodMs = ROTATION_PERIOD_MS[schedule.rotationPeriod];
  const diff = at.getTime() - anchor;
  const slot = diff <= 0 ? 0 : Math.floor(diff / periodMs);
  return ordered[slot % ordered.length].userId;
}

/** 下一次轮换时刻（锚点之后的整周期边界）；空成员表返回 null。 */
export function nextRotationAt(
  schedule: OncallScheduleRotation,
  members: readonly OncallMemberSlot[],
  at: Date,
): Date | null {
  if (members.length === 0) return null;
  const anchor = new Date(schedule.anchorAt).getTime();
  const periodMs = ROTATION_PERIOD_MS[schedule.rotationPeriod];
  const diff = at.getTime() - anchor;
  const slot = diff <= 0 ? 0 : Math.floor(diff / periodMs);
  return new Date(anchor + (slot + 1) * periodMs);
}

/**
 * 找 `at` 时刻生效的覆盖窗口（半开区间 `[startsAt, endsAt)`）。
 * 覆盖优先于轮换：命中第一条即返回；重叠窗口按落库顺序先到先得。
 */
export function findActiveOverride<T extends OncallOverrideWindow>(
  overrides: readonly T[],
  at: Date,
): T | null {
  const t = at.getTime();
  for (const o of overrides) {
    const s = new Date(o.startsAt).getTime();
    const e = new Date(o.endsAt).getTime();
    if (t >= s && t < e) return o;
  }
  return null;
}

/** 告警规则匹配条件（服务层入参形状）。 */
export interface AlertRuleMatchInput {
  minSeverity?: string | null;
  /** 标题/摘要关键词表，任一命中即匹配（大小写不敏感）。 */
  keywords?: readonly string[] | null;
  /** 来源前缀表，任一前缀命中即匹配（大小写不敏感）。 */
  sourcePrefixes?: readonly string[] | null;
}

/**
 * 规则是否命中一条告警：
 * - 级别：告警级别排序值 ≥ 规则最低级别；
 * - 关键词：表为空 → 不约束；否则标题/摘要任一关键词子串命中；
 * - 来源前缀：表为空 → 不约束；否则来源任前缀匹配。
 */
export function matchAlertRule(
  rule: AlertRuleMatchInput,
  alert: { severity: AlertSeverity; source?: string | null; title: string },
): boolean {
  if (rule.minSeverity) {
    const minRank = SEVERITY_RANK[rule.minSeverity as AlertSeverity] ?? 0;
    if (SEVERITY_RANK[alert.severity] < minRank) {
      return false;
    }
  }
  const haystack = `${alert.title} ${alert.source ?? ""}`.toLowerCase();
  const keywords = (rule.keywords ?? []).filter(Boolean);
  if (keywords.length > 0) {
    const hit = keywords.some((k) => haystack.includes(k.trim().toLowerCase()));
    if (!hit) return false;
  }
  const prefixes = (rule.sourcePrefixes ?? []).filter(Boolean);
  if (prefixes.length > 0) {
    const source = (alert.source ?? "").toLowerCase();
    const hit = prefixes.some((p) => source.startsWith(p.trim().toLowerCase()));
    if (!hit) return false;
  }
  return true;
}

/**
 * 告警指纹：来源 + 标题归一化后 sha256 截断 64 位。
 * 冷却去重按指纹聚合；归一化（去首尾空白、小写）保证同义写法不产生新指纹。
 */
export function computeFingerprint(alert: {
  source?: string | null;
  title: string;
}): string {
  const source = (alert.source ?? "").trim().toLowerCase();
  const title = alert.title.trim().toLowerCase();
  return createHash("sha256")
    .update(`${source}|${title}`)
    .digest("hex")
    .slice(0, 64);
}
