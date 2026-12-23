/**
 * 「最近会话 / 空态收敛」新增文案（zh/en 成对）。
 * 刻意不碰全局 texts.ts：既有键（没有匹配、清空搜索、相对时间等）继续复用，
 * 这里只放本轮新增的两条。
 */
import { resolveRendererLocale } from '../i18n';

export type WorkbenchEmptyTextKey =
  | 'wb.recent.label'
  | 'wb.recent.aria';

const ZH: Record<WorkbenchEmptyTextKey, string> = {
  'wb.recent.label': '最近会话',
  'wb.recent.aria': '最近会话，选择后进入',
};

const EN: Record<WorkbenchEmptyTextKey, string> = {
  'wb.recent.label': 'Recent sessions',
  'wb.recent.aria': 'Recent sessions — select to open',
};

/** zh/en 同键集；缺键回落 key，绝不制造半截翻译。 */
export function tWbEmpty(key: WorkbenchEmptyTextKey): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  return (locale === 'en' ? EN : ZH)[key] ?? key;
}

/** 供 selftest 显式比对 zh/en 键集一致性（Record 类型已约束，这里保留运行时清单）。 */
export const WORKBENCH_EMPTY_TEXT_KEYS: readonly WorkbenchEmptyTextKey[] = Object.keys(ZH) as WorkbenchEmptyTextKey[];
