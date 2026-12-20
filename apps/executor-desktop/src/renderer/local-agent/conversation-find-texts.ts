/**
 * D12 会话内查找栏文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'conversationFind.label': '在对话中查找',
  'conversationFind.placeholder': '在对话中查找…',
  'conversationFind.count': (current, total) => `${current}/${total}`,
  'conversationFind.noResults': '无匹配',
  'conversationFind.prev': '上一处',
  'conversationFind.next': '下一处',
  'conversationFind.close': '关闭查找',
} satisfies Record<string, TextEntry>;

const EN: Record<string, TextEntry> = {
  'conversationFind.label': 'Find in conversation',
  'conversationFind.placeholder': 'Find in conversation…',
  'conversationFind.count': (current, total) => `${current}/${total}`,
  'conversationFind.noResults': 'No matches',
  'conversationFind.prev': 'Previous match',
  'conversationFind.next': 'Next match',
  'conversationFind.close': 'Close find',
};

export type ConversationFindTextKey = keyof typeof ZH;

export const CONVERSATION_FIND_TEXTS_ZH = ZH;
export const CONVERSATION_FIND_TEXTS_EN = EN;

export function conversationFindT(key: ConversationFindTextKey, ...args: (string | number | boolean)[]): string {
  const locale = getRendererLocale();
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}
