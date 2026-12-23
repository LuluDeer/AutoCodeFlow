/**
 * R8 / D14「编辑用户消息」本地文案（zh/en 成对）。
 *
 * 只服务 user-message-edit 切片；不编辑全局 texts.ts。
 * locale 走 renderer i18n 的 getRendererLocale，与 conversation-status-texts 同口径。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'userMessageEdit.action': '编辑消息',
  'userMessageEdit.formLabel': '编辑用户消息',
  'userMessageEdit.inputLabel': '消息内容',
  'userMessageEdit.placeholder': '输入修改后的消息',
  'userMessageEdit.save': '保存并重新发送',
  'userMessageEdit.cancel': '取消',
  'userMessageEdit.empty': '消息不能为空',
  'userMessageEdit.tooLong': (max) => `消息不能超过 ${max} 个字符`,
  'userMessageEdit.countAria': '字符计数',
  'userMessageEdit.hint': 'Ctrl/⌘ + Enter 保存 · Esc 取消',
  'userMessageEdit.busy': '保存中…',
} as const satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'userMessageEdit.action': 'Edit message',
  'userMessageEdit.formLabel': 'Edit user message',
  'userMessageEdit.inputLabel': 'Message text',
  'userMessageEdit.placeholder': 'Enter the revised message',
  'userMessageEdit.save': 'Save and resend',
  'userMessageEdit.cancel': 'Cancel',
  'userMessageEdit.empty': 'Message cannot be empty',
  'userMessageEdit.tooLong': (max) => `Message cannot exceed ${max} characters`,
  'userMessageEdit.countAria': 'Character count',
  'userMessageEdit.hint': 'Ctrl/⌘ + Enter to save · Esc to cancel',
  'userMessageEdit.busy': 'Saving…',
};

export type UserMessageEditTextKey = keyof typeof ZH;

export const USER_MESSAGE_EDIT_TEXTS_ZH = ZH;
export const USER_MESSAGE_EDIT_TEXTS_EN = EN;

/** 当前界面语言的编辑消息文案；缺键回退键名（与既有本地 texts 同口径）。 */
export function userMessageEditT(
  key: UserMessageEditTextKey,
  ...args: (string | number | boolean)[]
): string {
  const table: Record<string, TextEntry> = getRendererLocale() === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}
