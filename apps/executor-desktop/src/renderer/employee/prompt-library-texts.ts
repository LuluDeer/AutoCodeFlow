/**
 * C11 员工常用语库的局部双语文案（与 employee/texts.ts、artifact-texts.ts、
 * proactive-texts.ts 同款：不进共享 texts.ts，zh/en 成对，键集由
 * PromptLibraryTextKey 收口；selftest 核对键位一致，check-i18n-keys.mjs 也会扫到本表）。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'prompt.library.button': '常用语',
  'prompt.library.title': '常用语',
  'prompt.library.hint': '点选插入到输入框；每员工一份，只存本机。',
  'prompt.library.search': '搜索常用语',
  'prompt.library.empty': '还没有常用语。把常打的指令存进来，下次一点就填好。',
  'prompt.library.noMatch': '没有匹配的常用语。',
  'prompt.library.saveTitle': '把当前输入存为常用语',
  'prompt.library.save': '存为常用语',
  'prompt.library.saveHint': '标题留空就用正文首行。',
  'prompt.library.titlePlaceholder': '标题（可选）',
  'prompt.library.draftEmpty': '输入框还是空的，先写点内容再存。',
  'prompt.library.saved': '已存为常用语',
  'prompt.library.delete': '删除',
  'prompt.library.deleteConfirm': '确认删除？',
  'prompt.library.deleted': '已删除',
  'prompt.library.evicted': (limit: string | number | boolean, title: string | number | boolean) =>
    `已达 ${limit} 条上限，最旧的一条「${title}」已被淘汰`,
  'prompt.library.limit': (n: string | number | boolean) => `最多 ${n} 条，超出时淘汰最旧的一条`,
  'prompt.library.count': (n: string | number | boolean) => `${n} 条`,
  'prompt.library.unavailable': '本机存储不可用，本次新增只在当前窗口有效',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'prompt.library.button': 'Common phrases',
  'prompt.library.title': 'Common phrases',
  'prompt.library.hint': 'Click to insert into the composer. Private to each employee, stored on this device.',
  'prompt.library.search': 'Search common phrases',
  'prompt.library.empty': 'No common phrases yet. Save the instructions you type often and fill them in with one click.',
  'prompt.library.noMatch': 'No matching common phrases.',
  'prompt.library.saveTitle': 'Save the current input as a common phrase',
  'prompt.library.save': 'Save as phrase',
  'prompt.library.saveHint': 'Leave the title empty to use the first line of the body.',
  'prompt.library.titlePlaceholder': 'Title (optional)',
  'prompt.library.draftEmpty': 'The composer is empty. Write something first, then save it.',
  'prompt.library.saved': 'Saved as a common phrase',
  'prompt.library.delete': 'Delete',
  'prompt.library.deleteConfirm': 'Delete now?',
  'prompt.library.deleted': 'Deleted',
  'prompt.library.evicted': (limit: string | number | boolean, title: string | number | boolean) =>
    `Limit of ${limit} reached; the oldest entry “${title}” was removed`,
  'prompt.library.limit': (n: string | number | boolean) => `Up to ${n} entries; the oldest one is removed beyond that`,
  'prompt.library.count': (n: string | number | boolean) => `${n} entries`,
  'prompt.library.unavailable': 'Local storage is unavailable; this addition only lasts for the current window',
};

export type PromptLibraryTextKey = keyof typeof ZH;

export const PROMPT_LIBRARY_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tPromptLibrary(
  key: PromptLibraryTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = PROMPT_LIBRARY_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
