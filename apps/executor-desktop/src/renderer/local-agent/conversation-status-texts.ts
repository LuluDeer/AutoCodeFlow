/**
 * D18 会话状态条文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'conversationStatus.aria': '会话状态',
  'conversationStatus.goalLabel': '目标',
  'conversationStatus.changes': (n) => `改动 ${n}`,
  'conversationStatus.approvals': (n) => (Number(n) === 1 ? '待审批 1' : `待审批 ${n}`),
  'conversationStatus.stage.queued': '排队等待',
  'conversationStatus.stage.waitingApproval': '等待你的确认',
  'conversationStatus.stage.plan': '正在规划',
  'conversationStatus.stage.read': '正在读取工作区',
  'conversationStatus.stage.tool': '正在调用工具',
  'conversationStatus.stage.write': '正在写入文件',
  'conversationStatus.stage.trial': '正在试跑',
  'conversationStatus.stage.verify': '正在验收',
  'conversationStatus.stage.file': '正在整理产物',
  'conversationStatus.stage.processing': '正在处理',
  'conversationStatus.stage.succeeded': '已完成',
  'conversationStatus.stage.failed': '已失败',
  'conversationStatus.stage.cancelled': '已取消',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'conversationStatus.aria': 'Session status',
  'conversationStatus.goalLabel': 'Goal',
  'conversationStatus.changes': (n) => `${n} file${Number(n) === 1 ? '' : 's'} changed`,
  'conversationStatus.approvals': (n) => `${n} pending approval${Number(n) === 1 ? '' : 's'}`,
  'conversationStatus.stage.queued': 'Queued',
  'conversationStatus.stage.waitingApproval': 'Waiting for your approval',
  'conversationStatus.stage.plan': 'Planning',
  'conversationStatus.stage.read': 'Reading workspace',
  'conversationStatus.stage.tool': 'Calling tools',
  'conversationStatus.stage.write': 'Writing files',
  'conversationStatus.stage.trial': 'Trial run',
  'conversationStatus.stage.verify': 'Verifying',
  'conversationStatus.stage.file': 'Collecting artifacts',
  'conversationStatus.stage.processing': 'Working',
  'conversationStatus.stage.succeeded': 'Completed',
  'conversationStatus.stage.failed': 'Failed',
  'conversationStatus.stage.cancelled': 'Cancelled',
};

export type ConversationStatusTextKey = keyof typeof ZH;

export const CONVERSATION_STATUS_TEXTS_ZH = ZH;
export const CONVERSATION_STATUS_TEXTS_EN = EN;

export function conversationStatusT(
  key: ConversationStatusTextKey,
  ...args: (string | number | boolean)[]
): string {
  const locale = getRendererLocale();
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}
