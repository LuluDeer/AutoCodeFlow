/**
 * P3-C 预算分配纯函数（无 IO、无 Nest 依赖，可独立单测）。
 *
 * 三个封闭契约的单一实现：
 *   · scope 词表与层级：employee(0) < clone(1) < work_item(2) < run(3)；
 *     `parentId` 为空只允许 employee，非空必须恰好高一级；
 *   · amount_ru 用 0.0001 RU 的整数单位（bigint）表示，避免浮点误差，
 *     支持 0～1e12、最多 4 位小数；
 *   · period 必须是可解析时间且 periodStart < periodEnd（写入 `[start,end)`）。
 */

export const BUDGET_SCOPES = ["employee", "clone", "work_item", "run"] as const;

export type BudgetScope = (typeof BUDGET_SCOPES)[number];

/** 层级顺序：employee(0) < clone(1) < work_item(2) < run(3)。 */
export const BUDGET_SCOPE_LEVEL: Readonly<Record<BudgetScope, number>> = {
  employee: 0,
  clone: 1,
  work_item: 2,
  run: 3,
};

/** `amount_ru numeric(18,4)` 的业务上限与固定小数位。 */
export const BUDGET_AMOUNT_MAX_RU = 1_000_000_000_000;
export const BUDGET_AMOUNT_SCALE = 4;

const AMOUNT_UNIT_SCALE = 10_000n;
const AMOUNT_UNIT_MAX = 10_000_000_000_000_000n; // 1e12 × 1e4

export function isBudgetScope(value: unknown): value is BudgetScope {
  return (
    typeof value === "string" &&
    (BUDGET_SCOPES as readonly string[]).includes(value)
  );
}

/** 层级序号；非法 scope 返回 null（service 用 400 EMPLOYEE_BUDGET_INVALID）。 */
export function budgetScopeLevel(scope: unknown): number | null {
  return isBudgetScope(scope) ? BUDGET_SCOPE_LEVEL[scope] : null;
}

/** 层级深度别名：employee=0 最浅，run=3 最深。 */
export function budgetScopeDepth(scope: BudgetScope): number {
  return BUDGET_SCOPE_LEVEL[scope];
}

/**
 * 父子等级合法性：null 父级只允许 employee；非空父级必须恰好高一级
 * （child.level === parent.level + 1）。
 */
export function isValidBudgetChildScope(
  parentScope: BudgetScope | null,
  childScope: BudgetScope,
): boolean {
  if (parentScope === null) return childScope === "employee";
  return BUDGET_SCOPE_LEVEL[childScope] === BUDGET_SCOPE_LEVEL[parentScope] + 1;
}

/**
 * 把 amountRu 解析成 0.0001 RU 的 bigint 单位。
 *
 * 接受 number / 十进制字符串；拒绝 NaN、±Infinity、负数、超过 4 位小数、
 * 超过 1e12 以及非十进制形态。返回 null 由调用方转 400 EMPLOYEE_BUDGET_INVALID。
 */
export function amountRuToUnits(raw: unknown): bigint | null {
  let text: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    text = String(raw);
  } else if (typeof raw === "string") {
    text = raw.trim();
  } else {
    return null;
  }
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const [intPart, fracPart = ""] = text.split(".");
  if (fracPart.length > BUDGET_AMOUNT_SCALE) return null;
  if (intPart.length > 13) return null;
  const units =
    BigInt(intPart) * AMOUNT_UNIT_SCALE +
    BigInt(fracPart.padEnd(BUDGET_AMOUNT_SCALE, "0") || "0");
  return units > AMOUNT_UNIT_MAX ? null : units;
}

/** bigint 单位 → 固定 4 位小数的十进制字符串（DB numeric 的参数形态）。 */
export function formatAmountRu(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / AMOUNT_UNIT_SCALE;
  const fracPart = (abs % AMOUNT_UNIT_SCALE).toString().padStart(4, "0");
  return `${negative ? "-" : ""}${intPart}.${fracPart}`;
}

/** bigint 单位 → JSON number（DTO 展示口径）。 */
export function amountRuToNumber(units: bigint): number {
  return Number(formatAmountRu(units));
}

export interface BudgetPeriod {
  periodStart: string;
  periodEnd: string;
}

function toValidDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (typeof value !== "string" || value.trim() === "") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * 校验并规范化 period：两端可解析为日期且 periodStart < periodEnd。
 * 返回 ISO 字符串——service 以 `tstzrange($1::timestamptz, $2::timestamptz, '[)')`
 * 写入；非法返回 null。
 */
export function parseBudgetPeriod(
  startRaw: unknown,
  endRaw: unknown,
): BudgetPeriod | null {
  const start = toValidDate(startRaw);
  const end = toValidDate(endRaw);
  if (!start || !end) return null;
  if (start.getTime() >= end.getTime()) return null;
  return { periodStart: start.toISOString(), periodEnd: end.toISOString() };
}
