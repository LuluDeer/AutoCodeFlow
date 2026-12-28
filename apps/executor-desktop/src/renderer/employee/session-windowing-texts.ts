/**
 * C7 窗口化的局部双语文案（与 employee/texts.ts、artifact-texts.ts 同款：
 * 不进共享 texts.ts，zh/en 成对，键集由 SessionWindowingTextKey 收口；
 * selftest 核对键位一致）。
 *
 * 只放窗口化自己的两三条文案：步骤内容、工具调用、状态行的既有文案全部
 * 仍在 texts.ts，不动。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.window.loadOlder': (n: string | number | boolean) =>
    n === 0 ? '显示更早的消息' : `显示更早的消息（还有 ${n} 条）`,
  'employee.window.loadOlderHint': '窗口化只渲染当前视窗附近的步骤；全文请看「导出 Markdown」',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.window.loadOlder': (n: string | number | boolean) =>
    n === 0 ? 'Show earlier messages' : `Show earlier messages (${n} more)`,
  'employee.window.loadOlderHint':
    'Windowing renders only the steps near the current viewport. For the full text use Export Markdown.',
};

export type SessionWindowingTextKey = keyof typeof ZH;

export const SESSION_WINDOWING_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tSessionWindow(
  key: SessionWindowingTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = SESSION_WINDOWING_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
