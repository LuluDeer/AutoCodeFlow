/**
 * C4（Wave 30）会话内查找条的局部双语文案。
 *
 * 与 `session-windowing-texts.ts` 同款（不进共享 texts.ts，zh/en 成对）。
 *
 * 口径：`employee.find.loadedOnly` 是**诚实登记**，不是装饰——会话面只渲染已加载
 * 的步骤（长会话还有窗口化），查找也就只覆盖已加载内容；未加载部分要走
 * 「导出 Markdown/JSON」或继续滚动加载。文案必须把这件事说出来，不能让人以为
 * 搜的是全量。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.find.placeholder': '在已加载的会话内容中查找',
  'employee.find.inputLabel': '会话内查找',
  'employee.find.count': (current: string | number | boolean, total: string | number | boolean) =>
    `${current}/${total}`,
  'employee.find.countAria': (current: string | number | boolean, total: string | number | boolean) =>
    `第 ${current} 个命中，共 ${total} 个`,
  'employee.find.noMatch': '无命中',
  'employee.find.prev': '上一个命中',
  'employee.find.next': '下一个命中',
  'employee.find.close': '关闭查找',
  'employee.find.loadedOnly': (steps: string | number | boolean) =>
    `仅搜索已加载内容（${steps} 步）`,
  'employee.find.truncated': (count: string | number | boolean) =>
    `命中过多，只列出前 ${count} 条`,
  'employee.find.hint': 'Enter 下一个 / Shift+Enter 上一个 / Esc 关闭',
  'employee.find.toolCall': '工具调用',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.find.placeholder': 'Find in loaded session content',
  'employee.find.inputLabel': 'Find in session',
  'employee.find.count': (current: string | number | boolean, total: string | number | boolean) =>
    `${current}/${total}`,
  'employee.find.countAria': (current: string | number | boolean, total: string | number | boolean) =>
    `Match ${current} of ${total}`,
  'employee.find.noMatch': 'No matches',
  'employee.find.prev': 'Previous match',
  'employee.find.next': 'Next match',
  'employee.find.close': 'Close find',
  'employee.find.loadedOnly': (steps: string | number | boolean) =>
    `Searching loaded content only (${steps} steps)`,
  'employee.find.truncated': (count: string | number | boolean) =>
    `Too many matches; showing the first ${count}`,
  'employee.find.hint': 'Enter next / Shift+Enter previous / Esc closes',
  'employee.find.toolCall': 'Tool call',
};

export type SessionFindTextKey = keyof typeof ZH;

export const SESSION_FIND_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tSessionFind(
  key: SessionFindTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = SESSION_FIND_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
