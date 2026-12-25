/**
 * C3（Wave 30）员工会话草稿恢复提示的局部双语文案。
 *
 * 与 `session-windowing-texts.ts` / `artifact-texts.ts` 同款：不进共享 texts.ts，
 * zh/en 成对，键集由 `EmployeeDraftTextKey` 收口（selftest 核对键位一致）。
 * 只放「草稿恢复/删除」这一条链的文案：输入区其余文案仍在 texts.ts。
 *
 * 文案纪律：说的是「上次没发出去的内容」，不承诺「已保存到服务器」——草稿只在本机
 * （localStorage），换设备/清缓存就没有了，提示不能让人误以为在云端。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.draft.badge': '草稿',
  'employee.draft.restored': '已恢复上次未发送内容',
  'employee.draft.restoredHint': '草稿只存在本机，发送成功或清空后自动删除',
  'employee.draft.dismiss': '知道了',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.draft.badge': 'Draft',
  'employee.draft.restored': 'Restored your unsent draft',
  'employee.draft.restoredHint':
    'Drafts stay on this machine only; sending or clearing removes it',
  'employee.draft.dismiss': 'Got it',
};

export type EmployeeDraftTextKey = keyof typeof ZH;

export const EMPLOYEE_DRAFT_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tDraft(
  key: EmployeeDraftTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = EMPLOYEE_DRAFT_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
