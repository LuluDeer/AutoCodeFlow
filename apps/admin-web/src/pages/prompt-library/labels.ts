import type { PromptVisibility } from './types';

/** 可见性下拉 / 分段选项值（与 PromptVisibility 一一对应）。 */
export const VISIBILITY_OPTIONS: PromptVisibility[] = ['private', 'team', 'org'];

/**
 * 可见性 → 本地化文案。
 *
 * 刻意用**三个静态 t('promptLibrary.visibility.*') 字面量**而不是
 * t(VISIBILITY_LABEL_KEYS[visibility])：后者是动态键，静态不可判，会被
 * scripts/i18n-key-check.mjs 记成 dynamicCallFiles，需要改共享基线登记；
 * 这里三种取值本来就是封闭枚举，写成显式分支既免登记，也让「新增可见性忘补
 * 词条」变成吃类型检查的显式缺口。
 */
export function visibilityLabel(
  t: (key: string) => string,
  visibility: PromptVisibility,
): string {
  if (visibility === 'private') return t('promptLibrary.visibility.private');
  if (visibility === 'team') return t('promptLibrary.visibility.team');
  return t('promptLibrary.visibility.org');
}
