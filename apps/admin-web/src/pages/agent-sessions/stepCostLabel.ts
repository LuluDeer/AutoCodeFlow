/**
 * W40-6 / X-23：步骤「成本 / 提示版本」两个单元格的展示口径（纯函数，可独立单测）。
 *
 * 为什么单独提出来：这两格的核心不是格式化，而是**三态诚实**——
 *   · 有值 ⇒ 显示值（成本 0 也显示 0：那是真算过且确实为 0）；
 *   · NULL ⇒ 显示「未记录」，**绝不显示 0 / 空串 / 破折号**：那会让「没记账」
 *     看起来像「不花钱」，正是本轮要消灭的歧义；
 *   · promptVersion 为占位值 ⇒ 显示「未版本化」，与「未记录」区分开。
 */
import type { TFunction } from 'i18next';

/** 1 USD = 1_000_000 微美元（与后端 microUsdTransformer 同口径）。 */
const MICRO_USD_PER_USD = 1_000_000;

/**
 * 步骤成本（微美元整数）→ 美元展示串。
 *
 * 固定 6 位小数 = 1 微美元的分辨率：少一位就会把 0.0004 这一步四舍五入成 0，
 * 恰好抹掉「这一步确实花了钱」这件事。
 */
export function formatStepCostMicroUsd(
  costMicroUsd: number | null | undefined,
  t: TFunction,
): string {
  if (
    typeof costMicroUsd !== 'number' ||
    !Number.isFinite(costMicroUsd) ||
    costMicroUsd < 0
  ) {
    return t('agents.step.costUnrecorded');
  }
  return (costMicroUsd / MICRO_USD_PER_USD).toFixed(6);
}

/** 后端的「未版本化」占位值（迁移 1790000000373 的取值域，逐字一致）。 */
export const PROMPT_VERSION_UNVERSIONED = 'unversioned';

/**
 * 步骤提示版本 → 展示串。
 *
 * 空串/缺失都按「未记录」处理（后端归一化后本不该出现空串，读面也不替它编造）。
 */
export function stepPromptVersionLabel(
  promptVersion: string | null | undefined,
  t: TFunction,
): string {
  const raw = typeof promptVersion === 'string' ? promptVersion.trim() : '';
  if (!raw) return t('agents.step.promptVersionUnrecorded');
  if (raw === PROMPT_VERSION_UNVERSIONED) {
    return t('agents.step.promptVersionUnversioned');
  }
  return raw;
}
