import { Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

/**
 * 员工配额治理 v1（docs/plan/employee-quota-v1.md §3.1–§3.2）。
 *
 * 三条规则各自独立计量、必须全部有余量才放行；binding = used/limit 最大者，
 * 比值并列时按 `dailyRuns → monthlyRuns → maxActive` 固定序。空规则 ⇒ 不限，
 * 运行期行为与配额特性上线前逐字节一致。
 *
 * 本模块只做纯计算（日志与断言是唯一可观察副作用），不碰仓储、不碰时钟以外的
 * 外部状态；`now` 全部显式可注入，便于 verdict 六类用例直接断言。
 */

/** 固定序：并列时的裁决次序，也是 DTO / 文档字段的展示次序。 */
export const QUOTA_RULE_KEYS = [
  "dailyRuns",
  "monthlyRuns",
  "maxActive",
] as const;

export type QuotaRule = (typeof QUOTA_RULE_KEYS)[number];

/** 与 §3.1 表格一致的范围；写入侧由 DTO 校验，运行期只用于防御性回落。 */
export const QUOTA_LIMITS: Readonly<Record<QuotaRule, number>> = {
  dailyRuns: 10000,
  monthlyRuns: 100000,
  maxActive: 1000,
};

/** `employee_grant.quota` 解析后的规则集；null = 该维不限。 */
export interface EmployeeQuotaRules {
  dailyRuns: number | null;
  monthlyRuns: number | null;
  maxActive: number | null;
}

/** 批量用量分桶（来自 agent_thread，不新建用量事件表）。 */
export interface EmployeeQuotaUsage {
  /** UTC 自然日内创建的线程数。 */
  today: number;
  /** 滚动 30 天内创建的线程数。 */
  last30Days: number;
  /** 当前非终态线程数。 */
  active: number;
}

/** 越界时绑定的那条规则（含给前端的 resetsAt）。 */
export interface QuotaBinding {
  rule: QuotaRule;
  used: number;
  limit: number;
  /** 仅 dailyRuns 有固定重置时刻（下一个 UTC 00:00）；其余为 null。 */
  resetsAt: string | null;
}

export type QuotaVerdict =
  { allowed: true } | { allowed: false; binding: QuotaBinding };

const logger = new Logger("EmployeeQuotaUtil");

/**
 * 解析 grant.quota：未知键忽略；缺失/非法值按「不限」处理。
 *
 * 越界值在写入侧已被 DTO 拒绝，这里再遇到只能是老数据或绕过 API 的写路径，
 * 因此**不静默吞掉**——记 warn 后按不限回落，保持 fail-open 的可诊断性。
 */
export function parseQuota(
  raw: Record<string, unknown> | null | undefined,
): EmployeeQuotaRules {
  const rules: EmployeeQuotaRules = {
    dailyRuns: null,
    monthlyRuns: null,
    maxActive: null,
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return rules;

  for (const key of QUOTA_RULE_KEYS) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    const max = QUOTA_LIMITS[key];
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= max
    ) {
      rules[key] = value;
    } else {
      logger.warn(
        `employee quota: invalid ${key}=${JSON.stringify(value)} ignored ` +
          `(expected integer 1..${max})`,
      );
    }
  }
  return rules;
}

/** 是否配置了任意一条规则（用于空 quota 完全跳过闸门查询）。 */
export function hasQuotaRule(rules: EmployeeQuotaRules): boolean {
  return QUOTA_RULE_KEYS.some((key) => rules[key] !== null);
}

/**
 * 写入侧跨字段断言：`dailyRuns` 与 `monthlyRuns` 同时存在时必须 daily <= monthly。
 * 越界值先由 DTO 拦下；这里只对合法数值做跨字段比较。
 *
 * @throws AppError(VALIDATION_FAILED) —— 400，落库前 fail-closed。
 */
export function assertQuotaCompatible(
  raw: Record<string, unknown> | null | undefined,
): void {
  const rules = parseQuota(raw);
  if (
    rules.dailyRuns !== null &&
    rules.monthlyRuns !== null &&
    rules.dailyRuns > rules.monthlyRuns
  ) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail:
        `quota.dailyRuns (${rules.dailyRuns}) must be <= ` +
        `quota.monthlyRuns (${rules.monthlyRuns})`,
    });
  }
}

/** 下一个 UTC 00:00（纯函数，e2e 可直接断言 resetsAt）。 */
export function nextUtcMidnight(now: Date = new Date()): Date {
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
      0,
    ),
  );
}

/**
 * 逐规则独立求值：`used >= limit` 即拒；binding 取 used/limit 最大者，
 * 严格大于才替换 ⇒ 并列保留固定序中靠前的规则。零规则 ⇒ allowed。
 */
export function evaluateQuota(
  rules: EmployeeQuotaRules,
  usage: EmployeeQuotaUsage,
  now: Date = new Date(),
): QuotaVerdict {
  const usageByRule: Record<QuotaRule, number> = {
    dailyRuns: usage.today,
    monthlyRuns: usage.last30Days,
    maxActive: usage.active,
  };

  let binding: QuotaBinding | null = null;
  for (const rule of QUOTA_RULE_KEYS) {
    const limit = rules[rule];
    if (limit === null) continue;
    const used = usageByRule[rule];
    if (used < limit) continue;
    const resetsAt =
      rule === "dailyRuns" ? nextUtcMidnight(now).toISOString() : null;
    if (binding === null || used / limit > binding.used / binding.limit) {
      binding = { rule, used, limit, resetsAt };
    }
  }
  return binding === null ? { allowed: true } : { allowed: false, binding };
}
