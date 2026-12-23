/**
 * R25 助手消息本地反馈文案（zh/en 成对）。
 *
 * 只服务 message-feedback 切片；不编辑全局 texts.ts。措辞明确「本地」，
 * 不出现「已上报/已提交」等暗示远端上报的说法。
 */
import { getRendererLocale } from '../../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'messageFeedback.upLabel': '赞',
  'messageFeedback.downLabel': '踩',
  'messageFeedback.upAria': '标记为有用（仅本地）',
  'messageFeedback.downAria': '标记为无用（仅本地）',
  'messageFeedback.saved': '已记录本地反馈',
  'messageFeedback.cleared': '已取消本地反馈',
} as const satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'messageFeedback.upLabel': 'Up',
  'messageFeedback.downLabel': 'Down',
  'messageFeedback.upAria': 'Mark as helpful (local only)',
  'messageFeedback.downAria': 'Mark as unhelpful (local only)',
  'messageFeedback.saved': 'Local feedback recorded',
  'messageFeedback.cleared': 'Local feedback cleared',
};

export type MessageFeedbackTextKey = keyof typeof ZH;

export const MESSAGE_FEEDBACK_TEXTS_ZH = ZH;
export const MESSAGE_FEEDBACK_TEXTS_EN = EN;

/** 当前界面语言的本地反馈文案；缺键回退键名。 */
export function messageFeedbackT(
  key: MessageFeedbackTextKey,
  ...args: (string | number | boolean)[]
): string {
  const table: Record<string, TextEntry> = getRendererLocale() === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}
