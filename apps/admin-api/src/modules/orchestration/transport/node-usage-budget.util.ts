/**
 * P4-D · 节点预算结算口径：**会话真实用量 → RU**（纯函数，无 IO / 无 Nest 依赖）。
 *
 * ## 为什么要换口径
 * 旧口径是「节点成功即把 `budget_allocation.reserved` 满额 settle」——预留额在
 * dispatch 期按节点配额一次占满，节点实际只跑 1 步也照样扣掉整笔。结算金额必须
 * 由**实际消耗**推出，预留额只作为**上限**。
 *
 * ## 定价公式（线性、单位可覆盖）
 *   RU = steps × ruPerStep
 *      + (tokensIn + tokensOut) × ruPer1kTokens / 1000
 *      + wallclockMs × ruPerMinute / 60000
 *
 * - 系数默认值（`DEFAULT_NODE_USAGE_PRICING`，**确定性**缺省，不依赖随机/时钟）：
 *     ruPerStep      = 0.05   RU/步
 *     ruPer1kTokens  = 0.02   RU/千 token（in + out 合算，不含缓存折扣）
 *     ruPerMinute    = 0.01   RU/分钟墙钟
 *   来源：本仓库尚无定价表（本批零迁移），故走 `ConfigService`；键名见
 *   `NODE_USAGE_PRICING_ENV`（`ACF_ORCH_RU_PER_STEP` /
 *   `ACF_ORCH_RU_PER_1K_TOKEN` / `ACF_ORCH_RU_PER_MINUTE`），非法值**逐键回退**
 *   到默认值（不做部分生效的静默混搭：解析失败就是默认值）。
 * - 精度：4 位小数，单位是 1e-4 RU 的 bigint（与 `budget.util.ts` 同口径），
 *   全程整数运算，**不经过浮点**。
 * - 舍入：**只在总和上做一次四舍五入（half-up，向上取 0.00005 及以上进位）**，
 *   三项先通分成同一分母再舍入——逐项舍入会累积偏差，故显式避免。
 * - 上限：结算额 = min(换算值, cap)，cap = `resolveNodeBudgetAmount(...)`
 *   （fork 分支取 `inputSnapshot.forkBudgetRu`，否则取本层 `reserved`），再与
 *   本层实际 `reserved` 取小 ⇒ **永不超结**；`reserved` 的余量在同一次决策里
 *   以 release 归还，避免预留被永久占住。
 * - 下限：0。0 用量 ⇒ 0 结算（整笔 release），**不是**满额。
 *
 * ## 无用量事实（fail-safe）
 * 会话行缺失 / 四个计数列全为 NULL / 全部解析失败 ⇒ `degraded=true`，**退回满额
 * cap 结算**。选满额而非 0 的理由：结算是账本上的「已花费」事实，把「未知」写成
 * 「0 花费」会变成静默漏账（预算池被无限复用），而满额与改造前行为一致、可解释；
 * 代价（可能高估）由调用方以 `logger.warn` + 决策里的 `reason` 显式暴露，不是
 * 静默吞掉。单个计数列缺失但至少一列有值 ⇒ 缺失列按 0 计（该列的事实就是「没记」）。
 */

import {
  BUDGET_AMOUNT_MAX_RU,
  formatAmountRu,
  amountRuToUnits,
} from "../../employee/budget/budget.util";

/** `amount_ru numeric(18,4)` 的整数上限（1e-4 RU 单位）。 */
const RU_UNITS_MAX = BigInt(BUDGET_AMOUNT_MAX_RU) * 10_000n;

/** 系数解析的最大小数位：与账本 4 位小数口径一致。 */
const COEF_SCALE = 4;

/** 一次会话/节点暴露的真实用量列（缺列一律 null，不臆造）。 */
export interface NodeUsageFacts {
  steps: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  toolCalls: number | null;
  wallclockMs: number | null;
}

/** 全部未知（会话缺失）：fail-safe 的输入。 */
export const UNKNOWN_NODE_USAGE: NodeUsageFacts = Object.freeze({
  steps: null,
  tokensIn: null,
  tokensOut: null,
  toolCalls: null,
  wallclockMs: null,
});

/** 线性定价系数（RU 为单位的十进制字符串，最多 4 位小数，必须 > 0）。 */
export interface NodeUsagePricing {
  ruPerStep: string;
  ruPer1kTokens: string;
  ruPerMinute: string;
}

/** 缺省定价：仓库内无定价表（本批零迁移），故给确定性默认值。 */
export const DEFAULT_NODE_USAGE_PRICING: NodeUsagePricing = Object.freeze({
  ruPerStep: "0.05",
  ruPer1kTokens: "0.02",
  ruPerMinute: "0.01",
});

/** ConfigService / env 的键名（与默认值一一对应）。 */
export const NODE_USAGE_PRICING_ENV: Readonly<
  Record<keyof NodeUsagePricing, string>
> = Object.freeze({
  ruPerStep: "ACF_ORCH_RU_PER_STEP",
  ruPer1kTokens: "ACF_ORCH_RU_PER_1K_TOKEN",
  ruPerMinute: "ACF_ORCH_RU_PER_MINUTE",
});

/** 结算决策（金额都是 4 位小数字符串；units 是内部 bigint 口径）。 */
export interface NodeBudgetSettlement {
  /** 本次应 settle 的金额（0 表示不 settle，只归还预留）。 */
  settleRu: string;
  /** 本次应 release 归还的预留余量（`reserved - settle`）。 */
  releaseRu: string;
  settleUnits: bigint;
  releaseUnits: bigint;
  /** 节点可结算上限（fork 切片或本层 reserved，已与 reserved 取小）。 */
  capRu: string;
  /** 换算出的用量金额；无用量事实时为 null。 */
  usageRu: string | null;
  /** true = 无用量事实、退回满额（调用方必须打日志）。 */
  degraded: boolean;
  /** 退化原因（可观察性字段，非空即需告警）。 */
  reason: string | null;
}

/** 非负整数计数；非法（负数/小数/NaN/字符串垃圾）返回 null。 */
function countOf(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!/^\d{1,15}$/.test(text)) return null;
    const value = Number(text);
    return Number.isSafeInteger(value) ? value : null;
  }
  return null;
}

/** 时间值 → 毫秒；非法返回 null。 */
function timeMs(value: unknown): number | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : null;
  }
  if (typeof value === "string" || typeof value === "number") {
    const at = new Date(value).getTime();
    return Number.isFinite(at) ? at : null;
  }
  return null;
}

/**
 * 墙钟：只在两端都可解析且 finished >= started 时才算数；否则 null（未知）。
 * 不用 now() 兜底——那会让同一条会话在不同时刻算出不同金额。
 */
function wallclockOf(started: unknown, finished: unknown): number | null {
  const start = timeMs(started);
  const end = timeMs(finished);
  if (start === null || end === null || end < start) return null;
  return end - start;
}

/**
 * 会话用量行 → 用量事实。行缺失 ⇒ 全 null（调用方走 fail-safe）。
 * 接受驱动原样的列名（`totalSteps` 等）以及带别名的同名列。
 */
export function parseNodeUsageFacts(
  row:
    | {
        totalSteps?: unknown;
        totalTokensIn?: unknown;
        totalTokensOut?: unknown;
        totalToolCalls?: unknown;
        startedAt?: unknown;
        finishedAt?: unknown;
      }
    | null
    | undefined,
): NodeUsageFacts {
  if (!row) return { ...UNKNOWN_NODE_USAGE };
  return {
    steps: countOf(row.totalSteps),
    tokensIn: countOf(row.totalTokensIn),
    tokensOut: countOf(row.totalTokensOut),
    toolCalls: countOf(row.totalToolCalls),
    wallclockMs: wallclockOf(row.startedAt, row.finishedAt),
  };
}

/** 是否至少有一项用量事实（否则视为「无用量事实」，走 fail-safe）。 */
export function hasNodeUsageFacts(facts: NodeUsageFacts): boolean {
  return (
    facts.steps !== null ||
    facts.tokensIn !== null ||
    facts.tokensOut !== null ||
    facts.toolCalls !== null ||
    facts.wallclockMs !== null
  );
}

/** 系数 → 1e-4 RU 的 bigint 单位；非法（负/0/超 4 位小数/垃圾）返回 null。 */
export function pricingCoefUnits(raw: unknown): bigint | null {
  const text =
    typeof raw === "number"
      ? Number.isFinite(raw)
        ? String(raw)
        : ""
      : typeof raw === "string"
        ? raw.trim()
        : "";
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const [, frac = ""] = text.split(".");
  if (frac.length > COEF_SCALE) return null;
  const units = amountRuToUnits(text);
  if (units === null || units <= 0n) return null;
  return units;
}

/**
 * 解析定价：每个键独立解析，非法/缺失 ⇒ 该键回退默认值。
 * `get` 用于同时覆盖 ConfigService（`(k) => config.get(k)`）与 env（见 spec）。
 */
export function resolveNodeUsagePricing(
  get: (key: string) => unknown,
): NodeUsagePricing {
  const read = (field: keyof NodeUsagePricing): string => {
    const envKey = NODE_USAGE_PRICING_ENV[field];
    const parsed = pricingCoefUnits(get(envKey));
    return parsed === null
      ? DEFAULT_NODE_USAGE_PRICING[field]
      : formatAmountRu(parsed);
  };
  return {
    ruPerStep: read("ruPerStep"),
    ruPer1kTokens: read("ruPer1kTokens"),
    ruPerMinute: read("ruPerMinute"),
  };
}

/** 分母：步骤项（×1）、token 项（/1000）、墙钟项（/60000）的通分分母。 */
const DEN = 60_000n;

/** 四舍五入（half-up）的整数除法；仅用于非负分子。 */
function halfUpDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator;
}

/**
 * 用量 → RU（1e-4 单位的 bigint）。单项缺失按 0 计；负值/非法在解析层已变 null，
 * 这里再夹一次 0；总和超过 `numeric(18,4)` 上限则饱和（后续还会被 cap 夹住）。
 */
export function nodeUsageRuUnits(
  facts: NodeUsageFacts,
  pricing: NodeUsagePricing,
): bigint {
  const steps = BigInt(Math.max(facts.steps ?? 0, 0));
  const tokens = BigInt(
    Math.max(facts.tokensIn ?? 0, 0) + Math.max(facts.tokensOut ?? 0, 0),
  );
  const wallclockMs = BigInt(Math.max(facts.wallclockMs ?? 0, 0));

  const stepUnits = pricingCoefUnits(pricing.ruPerStep) ?? 0n;
  const tokenUnits = pricingCoefUnits(pricing.ruPer1kTokens) ?? 0n;
  const minuteUnits = pricingCoefUnits(pricing.ruPerMinute) ?? 0n;

  // 通分成 DEN 后一次舍入：steps·S + tokens·K/1000 + ms·M/60000
  const numerator =
    steps * stepUnits * DEN +
    tokens * tokenUnits * 60n +
    wallclockMs * minuteUnits;
  const units = halfUpDiv(numerator, DEN);
  return units > RU_UNITS_MAX ? RU_UNITS_MAX : units;
}

/** 节点类别：决定「无用量事实」时的退化口径（见 `decideNodeBudgetSettlement`）。 */
export type NodeBudgetKind = "agent" | "gate" | "merge";

/**
 * 结算决策：把「用量换算值」夹到「节点可结算上限」并算出应归还的预留余量。
 *
 * 返回 null = 没有可结算的上限（`allocation` 不存在 / 预留为 0）：与改造前一致，
 * 不动预算。`cap` 是 `resolveNodeBudgetAmount` 的结果；本层实际 `reserved` 更小时
 * 以它为准（settle 超过 reserved 会被预算服务拒绝，故先夹）。
 *
 * `nodeKind` 只影响无用量事实时的退化口径：
 *   · `agent`（缺省）：会话缺失是「计费事实未知」，fail-safe 退回满额 cap，避免
 *     静默漏账；
 *   · `gate` / `merge`：等待型节点按设计不开会话、不跑 agent 步骤，无事实即按
 *     0 用量结算、整笔 release，`degraded=true` + warn 留痕（裁决 3 口径）。
 */
export function decideNodeBudgetSettlement(input: {
  capRu: string | null;
  reservedRu: string | null;
  facts: NodeUsageFacts;
  pricing: NodeUsagePricing;
  nodeKind?: NodeBudgetKind;
}): NodeBudgetSettlement | null {
  const capUnits = amountRuToUnits(input.capRu);
  if (capUnits === null || capUnits <= 0n) return null;
  const reservedUnits = amountRuToUnits(input.reservedRu);
  const ceiling =
    reservedUnits !== null && reservedUnits > 0n && reservedUnits < capUnits
      ? reservedUnits
      : capUnits;

  const kind: NodeBudgetKind = input.nodeKind ?? "agent";
  if (!hasNodeUsageFacts(input.facts)) {
    if (kind === "agent") {
      return {
        settleRu: formatAmountRu(ceiling),
        releaseRu: formatAmountRu(0n),
        settleUnits: ceiling,
        releaseUnits: 0n,
        capRu: formatAmountRu(ceiling),
        usageRu: null,
        degraded: true, // mutation-residue-ok: 与 false 分支互斥的字面量（无用量事实时另一分支不可达），node-usage-budget.spec.ts:244 断言 degraded===true，不是钉常量
        reason: "usage_unavailable",
      };
    }
    // 等待型节点：无会话载体 ⇒ 0 用量结算、整笔预留归还（退化留痕，不静默）。
    return {
      settleRu: formatAmountRu(0n),
      releaseRu: formatAmountRu(ceiling),
      settleUnits: 0n,
      releaseUnits: ceiling,
      capRu: formatAmountRu(ceiling),
      usageRu: null,
      degraded: true,
      reason: "usage_unavailable_waiting",
    };
  }

  const usageUnits = nodeUsageRuUnits(input.facts, input.pricing);
  const settleUnits = usageUnits > ceiling ? ceiling : usageUnits;
  return {
    settleRu: formatAmountRu(settleUnits),
    releaseRu: formatAmountRu(ceiling - settleUnits),
    settleUnits,
    releaseUnits: ceiling - settleUnits,
    capRu: formatAmountRu(ceiling),
    usageRu: formatAmountRu(usageUnits),
    degraded: false, // mutation-residue-ok: 由 hasNodeUsageFacts 分支决定，node-usage-budget.spec.ts:187/204/229 断言 degraded===false，超结/夹顶路径各有用例
    reason: null,
  };
}
