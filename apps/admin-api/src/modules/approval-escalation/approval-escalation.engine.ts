import { AppError } from "../../common/errors/app-error";
import {
  APPROVAL_ESCALATION_ACTIONS,
  APPROVAL_ESCALATION_RISK_LEVELS,
  APPROVAL_ESCALATION_TARGET_TYPES,
  APPROVAL_ESCALATION_TIER_LEVELS,
  ESCALATION_SLA_WARNING_RATIO,
  ESCALATION_TIER_MAX_AFTER_MINUTES,
  ESCALATION_TIER_MIN_AFTER_MINUTES,
  type ApprovalEscalationAction,
  type ApprovalEscalationQuietHours,
  type ApprovalEscalationRiskLevel,
  type ApprovalEscalationRuleMatchInput,
  type ApprovalEscalationTargetType,
  type ApprovalEscalationTier,
  type ApprovalEscalationTierLevel,
  type ApprovalEscalationTimelineEntry,
  type ApprovalSlaState,
  type PendingApprovalRow,
  type PendingApprovalSlaItem,
} from "./approval-escalation.types";

/** 参与匹配与 SLA 计算的最小规则视图（便于实体与纯函数解耦）。 */
export interface MatchableEscalationRule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  projectId: string | null;
  riskLevels: readonly string[];
  toolPattern: string | null;
  tiers: readonly ApprovalEscalationTier[];
  quietHours: ApprovalEscalationQuietHours | null;
  createdAt: Date | string;
}

const VALID_RISK_LEVEL_SET = new Set<string>(APPROVAL_ESCALATION_RISK_LEVELS);
const VALID_TIER_LEVEL_SET = new Set<number>(APPROVAL_ESCALATION_TIER_LEVELS);
const VALID_TARGET_TYPE_SET = new Set<string>(APPROVAL_ESCALATION_TARGET_TYPES);
const VALID_ACTION_SET = new Set<string>(APPROVAL_ESCALATION_ACTIONS);

const EXPLICIT_RISK_RE =
  /\b(?:risk(?:_level)?|severity)\s*[:=]\s*(low|medium|high|critical)\b/i;

const CRITICAL_SIGNAL_RE =
  /\b(?:rm\s+-?rf|drop\s+(?:table|database|schema)|truncate\s+table|delete\s+prod|destroy\s+prod|kube\w*\s+(?:delete|drain)|secret\s+export|rotate\s+master\s+key|wipe)\b/i;

const HIGH_SIGNAL_RE =
  /\b(?:deploy|exec|shell|bash|ssh|sql|delete|remove|kill|restart|rollback|grant|revoke|sudo|chmod|chown|iptables|firewall|terraform\s+apply|helm\s+upgrade|write\s+file|push)\b/i;

const LOW_TOOL_PREFIX_RE =
  /^(?:get|list|read|describe|inspect|search|query|check|view|fetch|stat|show)[._-]/i;

const SLA_STATE_ORDER: Record<ApprovalSlaState, number> = {
  breached: 0,
  warning: 1,
  ok: 2,
};

/** 校验 IANA 时区名称是否合法（如 `Asia/Shanghai`、`UTC`、`America/New_York`）。 */
export function isValidIanaTimeZone(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/** 提取给定时间戳在指定 IANA 时区下的本地小时数（0..23）。 */
export function getLocalHourInTimeZone(date: Date, timeZone: string): number {
  const tz = isValidIanaTimeZone(timeZone) ? timeZone.trim() : "UTC";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hourPart = parts.find((part) => part.type === "hour")?.value ?? "0";
  const parsed = Number.parseInt(hourPart, 10);
  if (!Number.isFinite(parsed)) return 0;
  // 部分 ICU 实现会将午夜格式化为 "24"，统一归零为 0。
  return parsed === 24 ? 0 : Math.min(23, Math.max(0, parsed));
}

/**
 * 判定小时数是否落在 `[startHour, endHour)` 静默窗口内。
 *  - `startHour < endHour`：日间窗口（如 `9..17` → `9 <= h < 17`）；
 *  - `startHour > endHour`：跨午夜窗口（如 `22..8` → `h >= 22 || h < 8`）；
 *  - `startHour === endHour`：全天 24 小时静默窗口。
 */
export function isHourWithinQuietWindow(
  hour: number,
  startHour: number,
  endHour: number,
): boolean {
  if (startHour === endHour) return true;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  return hour >= startHour || hour < endHour;
}

/**
 * 判定某条升级阶梯在触发时刻是否受静默时段延后。
 *  - 静默未启用或未开启 `deferNonCritical` → 不延后；
 *  - `critical` 风险等级永远不被静默延后（立即升级告警）；
 *  - 其余风险等级按 `quietHours.timezone` 下的本地小时判断是否处于静默窗口内。
 */
export function isTierDeferredByQuietHours(
  quietHours: ApprovalEscalationQuietHours | null | undefined,
  fireAt: Date,
  riskLevel: string,
): boolean {
  if (!quietHours || !quietHours.enabled || !quietHours.deferNonCritical) {
    return false;
  }
  if (riskLevel.trim().toLowerCase() === "critical") {
    return false;
  }
  const localHour = getLocalHourInTimeZone(fireAt, quietHours.timezone);
  return isHourWithinQuietWindow(
    localHour,
    quietHours.startHour,
    quietHours.endHour,
  );
}

/**
 * 线性时间通配符匹配（大小写不敏感），支持 `*`（0..N 字符）与 `?`（1 字符）。
 * 避免使用用户输入构造正则表达式，彻底杜绝 ReDoS 风险。
 */
export function matchesToolPattern(
  pattern: string | null | undefined,
  toolName: string | null | undefined,
): boolean {
  const rawPattern = (pattern ?? "").trim();
  if (!rawPattern) return true;

  const rawTool = (toolName ?? "").trim();
  if (!rawTool) return false;

  const p = rawPattern.toLowerCase();
  const s = rawTool.toLowerCase();

  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (si < s.length) {
    if (pi < p.length && (p[pi] === "?" || p[pi] === s[si])) {
      pi += 1;
      si += 1;
    } else if (pi < p.length && p[pi] === "*") {
      starIdx = pi;
      matchIdx = si;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      si = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < p.length && p[pi] === "*") {
    pi += 1;
  }

  return pi === p.length;
}

/** 规范化风险等级清单（去重、小写、校验白名单）。 */
export function normalizeRiskLevels(
  raw: readonly string[] | undefined,
): ApprovalEscalationRiskLevel[] {
  if (!raw || raw.length === 0) return [];
  const seen = new Set<ApprovalEscalationRiskLevel>();
  for (const entry of raw) {
    const normalized = String(entry ?? "")
      .trim()
      .toLowerCase();
    if (!VALID_RISK_LEVEL_SET.has(normalized)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Invalid riskLevel "${entry}". Allowed values: ${APPROVAL_ESCALATION_RISK_LEVELS.join(", ")}.`,
      });
    }
    seen.add(normalized as ApprovalEscalationRiskLevel);
  }
  return Array.from(seen);
}

/**
 * 校验并规范化分级升级阶梯：
 *  - 至少 1 级、最多 3 级；
 *  - `tier` 属于 `1 | 2 | 3` 且严格递增无重复；
 *  - `afterMinutes` 为整数 `1..10080` 且严格递增；
 *  - `targetType` / `action` 属于允许枚举，`targetRef` 非空且不超过 160 字符。
 */
export function validateAndNormalizeTiers(
  rawTiers: readonly ApprovalEscalationTier[] | undefined,
): ApprovalEscalationTier[] {
  if (!Array.isArray(rawTiers) || rawTiers.length === 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "tiers must contain between 1 and 3 entries.",
    });
  }
  if (rawTiers.length > 3) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "tiers must not exceed 3 entries.",
    });
  }

  const normalized: ApprovalEscalationTier[] = [];
  let prevTier = 0;
  let prevMinutes = 0;

  for (let i = 0; i < rawTiers.length; i += 1) {
    const item = rawTiers[i];
    if (!item || typeof item !== "object") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `tiers[${i}] must be a valid object.`,
      });
    }

    if (
      typeof item.tier !== "number" ||
      !Number.isInteger(item.tier) ||
      !VALID_TIER_LEVEL_SET.has(item.tier)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `tiers[${i}].tier must be 1, 2, or 3.`,
      });
    }
    if (item.tier <= prevTier) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `tiers[${i}].tier must be strictly ascending without duplicates.`,
      });
    }

    if (
      typeof item.afterMinutes !== "number" ||
      !Number.isInteger(item.afterMinutes) ||
      item.afterMinutes < ESCALATION_TIER_MIN_AFTER_MINUTES ||
      item.afterMinutes > ESCALATION_TIER_MAX_AFTER_MINUTES
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `tiers[${i}].afterMinutes must be an integer between ${ESCALATION_TIER_MIN_AFTER_MINUTES} and ${ESCALATION_TIER_MAX_AFTER_MINUTES}.`,
      });
    }
    if (item.afterMinutes <= prevMinutes) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `tiers[${i}].afterMinutes (${item.afterMinutes}) must be strictly greater than previous tier (${prevMinutes}).`,
      });
    }

    const targetType = String(item.targetType ?? "").trim();
    if (!VALID_TARGET_TYPE_SET.has(targetType)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `tiers[${i}].targetType must be one of: ${APPROVAL_ESCALATION_TARGET_TYPES.join(", ")}.`,
      });
    }

    const targetRef = String(item.targetRef ?? "").trim();
    if (!targetRef || targetRef.length > 160) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `tiers[${i}].targetRef must be between 1 and 160 characters.`,
      });
    }

    const action = String(item.action ?? "").trim();
    if (!VALID_ACTION_SET.has(action)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `tiers[${i}].action must be one of: ${APPROVAL_ESCALATION_ACTIONS.join(", ")}.`,
      });
    }

    normalized.push({
      tier: item.tier as ApprovalEscalationTierLevel,
      afterMinutes: item.afterMinutes,
      targetType: targetType as ApprovalEscalationTargetType,
      targetRef,
      action: action as ApprovalEscalationAction,
    });

    prevTier = item.tier;
    prevMinutes = item.afterMinutes;
  }

  return normalized;
}

/** 校验并规范化静默时段配置。 */
export function validateAndNormalizeQuietHours(
  raw: ApprovalEscalationQuietHours | null | undefined,
): ApprovalEscalationQuietHours | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "quietHours must be an object or null.",
    });
  }

  const timezone = String(raw.timezone ?? "").trim();
  if (!isValidIanaTimeZone(timezone)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `quietHours.timezone "${raw.timezone}" is not a valid IANA timezone.`,
    });
  }

  if (
    typeof raw.startHour !== "number" ||
    !Number.isInteger(raw.startHour) ||
    raw.startHour < 0 ||
    raw.startHour > 23
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "quietHours.startHour must be an integer between 0 and 23.",
    });
  }

  if (
    typeof raw.endHour !== "number" ||
    !Number.isInteger(raw.endHour) ||
    raw.endHour < 0 ||
    raw.endHour > 23
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "quietHours.endHour must be an integer between 0 and 23.",
    });
  }

  return {
    enabled: Boolean(raw.enabled),
    timezone,
    startHour: raw.startHour,
    endHour: raw.endHour,
    deferNonCritical: Boolean(raw.deferNonCritical),
  };
}

/** 判断单条规则是否命中给定审批上下文。 */
export function ruleMatchesInput(
  rule: MatchableEscalationRule,
  input: ApprovalEscalationRuleMatchInput,
): boolean {
  if (!rule.enabled) return false;

  if (rule.projectId) {
    const inputProject = (input.projectId ?? "").trim().toLowerCase();
    if (!inputProject || inputProject !== rule.projectId.trim().toLowerCase()) {
      return false;
    }
  }

  if (Array.isArray(rule.riskLevels) && rule.riskLevels.length > 0) {
    const normalizedRisk = input.riskLevel.trim().toLowerCase();
    const matchedRisk = rule.riskLevels.some(
      (r) => String(r).trim().toLowerCase() === normalizedRisk,
    );
    if (!matchedRisk) return false;
  }

  if (!matchesToolPattern(rule.toolPattern, input.toolName)) {
    return false;
  }

  return true;
}

function ruleSpecificityScore(rule: MatchableEscalationRule): number {
  let score = 0;
  if (rule.projectId) score += 4;
  if (rule.toolPattern && rule.toolPattern.trim().length > 0) score += 2;
  if (Array.isArray(rule.riskLevels) && rule.riskLevels.length > 0) score += 1;
  return score;
}

function toTimestampMs(value: Date | string): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * 从规则集合中按确定性优先级选出唯一命中的最高优先级启用规则：
 *  1. `priority ASC`（数值越小优先级越高）；
 *  2. 规则特异度 DESC（projectId > toolPattern > riskLevels）；
 *  3. `createdAt ASC`，再按 `id ASC` 破平。
 */
export function selectMatchingRule<T extends MatchableEscalationRule>(
  rules: readonly T[],
  input: ApprovalEscalationRuleMatchInput,
): T | null {
  const matched = rules.filter((rule) => ruleMatchesInput(rule, input));
  if (matched.length === 0) return null;

  matched.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const specDiff = ruleSpecificityScore(b) - ruleSpecificityScore(a);
    if (specDiff !== 0) return specDiff;
    const createdDiff = toTimestampMs(a.createdAt) - toTimestampMs(b.createdAt);
    if (createdDiff !== 0) return createdDiff;
    return a.id.localeCompare(b.id);
  });

  return matched[0] ?? null;
}

/** 构建模拟升级时间线，逐级标记静默时段是否延后。 */
export function buildSimulationTimeline(
  rule: MatchableEscalationRule,
  riskLevel: string,
  simulatedAt: Date,
): ApprovalEscalationTimelineEntry[] {
  const sortedTiers = [...(rule.tiers ?? [])].sort(
    (a, b) => a.afterMinutes - b.afterMinutes || a.tier - b.tier,
  );
  const baseMs = simulatedAt.getTime();

  return sortedTiers.map((tier) => {
    const fireAt = new Date(baseMs + tier.afterMinutes * 60_000);
    return {
      tier: tier.tier,
      afterMinutes: tier.afterMinutes,
      targetType: tier.targetType,
      targetRef: tier.targetRef,
      action: tier.action,
      quietHoursDeferred: isTierDeferredByQuietHours(
        rule.quietHours,
        fireAt,
        riskLevel,
      ),
    };
  });
}

/**
 * 基于 `agent_approvals` 的工具名、审批理由与脱敏参数预览推断风险等级。
 *  - 若 `reason` 中显式包含 `risk=critical|high|medium|low`，优先采信；
 *  - 否则按破坏性/高危写操作/只读工具启发式分级，未知审批工具默认 `medium`。
 */
export function inferApprovalRiskLevel(
  toolName: string,
  reason?: string | null,
  preview?: string | null,
): ApprovalEscalationRiskLevel {
  const explicitMatch = EXPLICIT_RISK_RE.exec(reason ?? "");
  if (explicitMatch?.[1]) {
    const explicit = explicitMatch[1].toLowerCase();
    if (VALID_RISK_LEVEL_SET.has(explicit)) {
      return explicit as ApprovalEscalationRiskLevel;
    }
  }

  const combined = `${toolName ?? ""} ${reason ?? ""} ${preview ?? ""}`;
  const tokenized = combined.replace(/[._-]+/g, " ");
  if (CRITICAL_SIGNAL_RE.test(combined) || CRITICAL_SIGNAL_RE.test(tokenized)) {
    return "critical";
  }
  if (
    /\bprod(?:uction)?\b/i.test(tokenized) &&
    HIGH_SIGNAL_RE.test(tokenized)
  ) {
    return "critical";
  }
  if (HIGH_SIGNAL_RE.test(tokenized)) {
    return "high";
  }
  if (LOW_TOOL_PREFIX_RE.test((toolName ?? "").trim())) {
    return "low";
  }
  return "medium";
}

/**
 * 计算单条待审批单的 SLA 实时态势：
 *  - `ok`：尚未达到 1 级升级阈值的 75%（或未命中任何带阶梯的启用规则）；
 *  - `warning`：已达到 1 级升级阈值的 75%，但尚未越过 1 级阈值；
 *  - `breached`：已达到或超过 1 级升级阈值。
 */
export function evaluatePendingApprovalSla(
  row: PendingApprovalRow,
  rules: readonly MatchableEscalationRule[],
  now: Date,
): PendingApprovalSlaItem {
  const createdDate =
    row.createdAt instanceof Date
      ? row.createdAt
      : new Date(String(row.createdAt));
  const createdMs = Number.isFinite(createdDate.getTime())
    ? createdDate.getTime()
    : now.getTime();
  const elapsedMinutes = Math.max(
    0,
    Math.floor((now.getTime() - createdMs) / 60_000),
  );
  const riskLevel = inferApprovalRiskLevel(
    row.toolName,
    row.reason,
    row.preview,
  );

  const matchedRule = selectMatchingRule(rules, {
    riskLevel,
    toolName: row.toolName,
    projectId: row.projectId ?? null,
  });

  if (
    !matchedRule ||
    !Array.isArray(matchedRule.tiers) ||
    matchedRule.tiers.length === 0
  ) {
    return {
      approvalId: row.approvalId,
      toolName: row.toolName,
      riskLevel,
      createdAt: new Date(createdMs).toISOString(),
      elapsedMinutes,
      nextTier: null,
      minutesUntilEscalation: null,
      slaState: "ok",
    };
  }

  const sortedTiers = [...matchedRule.tiers].sort(
    (a, b) => a.afterMinutes - b.afterMinutes || a.tier - b.tier,
  );
  const firstTier = sortedTiers[0];
  const upcomingTier =
    sortedTiers.find((tier) => elapsedMinutes < tier.afterMinutes) ?? null;

  const nextTier = upcomingTier ? upcomingTier.tier : null;
  const minutesUntilEscalation = upcomingTier
    ? Math.max(0, upcomingTier.afterMinutes - elapsedMinutes)
    : null;

  let slaState: ApprovalSlaState = "ok";
  if (elapsedMinutes >= firstTier.afterMinutes) {
    slaState = "breached";
  } else if (
    elapsedMinutes >=
    firstTier.afterMinutes * ESCALATION_SLA_WARNING_RATIO
  ) {
    slaState = "warning";
  }

  return {
    approvalId: row.approvalId,
    toolName: row.toolName,
    riskLevel,
    createdAt: new Date(createdMs).toISOString(),
    elapsedMinutes,
    nextTier,
    minutesUntilEscalation,
    slaState,
  };
}

/** 按紧迫度排序待审批 SLA 清单：breached > warning > ok，同态按已等待时长降序。 */
export function sortPendingSlaItems(
  items: readonly PendingApprovalSlaItem[],
): PendingApprovalSlaItem[] {
  return [...items].sort((a, b) => {
    const stateDiff = SLA_STATE_ORDER[a.slaState] - SLA_STATE_ORDER[b.slaState];
    if (stateDiff !== 0) return stateDiff;
    if (b.elapsedMinutes !== a.elapsedMinutes) {
      return b.elapsedMinutes - a.elapsedMinutes;
    }
    return a.approvalId.localeCompare(b.approvalId);
  });
}
