/**
 * R16：待我处理面板文案（zh/en 成对，跟随渲染层 locale）。
 * 独立文案表，不改全局 texts.ts。
 */
import { getRendererLocale } from '../../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'needsYou.title': '待我处理',
  'needsYou.unread': (n) => `${n} 条未读`,
  'needsYou.markAllRead': '全部已读',
  'needsYou.markRead': '标记已读',
  'needsYou.empty': '没有待处理事项',
  'needsYou.hint.readExplicit': '打开列表不会自动标记已读',
  'needsYou.status.waiting': '等待',
  'needsYou.status.allowed': '已允许',
  'needsYou.status.rejected': '已拒绝',
  'needsYou.status.handled': '已处理',
  'needsYou.action.allowOnce': '允许一次',
  'needsYou.action.rejectOnce': '拒绝一次',
  'needsYou.action.openSession': '打开会话',
  'needsYou.action.expand': '展开审批详情',
  'needsYou.action.collapse': '收起审批详情',
  'needsYou.action.expandBurst': (employees, count) => `${employees} 位员工的 ${count} 条待办（2 分钟内）`,
  'needsYou.action.collapseBurst': '收起爆发组',
  'needsYou.folded': (n) => `已折叠 ${n} 条同类事件`,
  'needsYou.field.tool': '工具',
  'needsYou.field.reason': '原因',
  'needsYou.field.preview': '预览',
  'needsYou.field.createdAt': '时间',
  'needsYou.submitting': '提交中…',
  'needsYou.error.decide': (message) => `裁决未生效：${message}`,
  'needsYou.error.generic': '裁决失败，请重试',
  'needsYou.sessionFallback': '未命名会话',
  'needsYou.employeeFallback': '未归属员工',
  'needsYou.localProjection': '仅本地显示',
  'needsYou.stale': '可能已过期（最近一次读取失败，显示上次已知）',
  'needsYou.staleRetry': '重试',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'needsYou.title': 'Needs you',
  'needsYou.unread': (n) => `${n} unread`,
  'needsYou.markAllRead': 'Mark all read',
  'needsYou.markRead': 'Mark read',
  'needsYou.empty': 'Nothing needs you',
  'needsYou.hint.readExplicit': 'Opening the list does not mark items as read',
  'needsYou.status.waiting': 'Waiting',
  'needsYou.status.allowed': 'Allowed',
  'needsYou.status.rejected': 'Rejected',
  'needsYou.status.handled': 'Handled',
  'needsYou.action.allowOnce': 'Allow once',
  'needsYou.action.rejectOnce': 'Reject once',
  'needsYou.action.openSession': 'Open session',
  'needsYou.action.expand': 'Show approval details',
  'needsYou.action.collapse': 'Hide approval details',
  'needsYou.action.expandBurst': (employees, count) => `${count} items from ${employees} employees (within 2 min)`,
  'needsYou.action.collapseBurst': 'Collapse burst',
  'needsYou.folded': (n) => `${n} similar events folded`,
  'needsYou.field.tool': 'Tool',
  'needsYou.field.reason': 'Reason',
  'needsYou.field.preview': 'Preview',
  'needsYou.field.createdAt': 'Time',
  'needsYou.submitting': 'Submitting…',
  'needsYou.error.decide': (message) => `Decision not applied: ${message}`,
  'needsYou.error.generic': 'Decision failed, try again',
  'needsYou.sessionFallback': 'Untitled session',
  'needsYou.employeeFallback': 'Unassigned employee',
  'needsYou.localProjection': 'Local view only',
  'needsYou.stale': 'May be stale (last read failed; showing last known)',
  'needsYou.staleRetry': 'Retry',
};

export type NeedsYouTextKey = keyof typeof ZH;

export const NEEDS_YOU_TEXTS_ZH = ZH;
export const NEEDS_YOU_TEXTS_EN = EN;

export function needsYouT(
  key: NeedsYouTextKey,
  ...args: (string | number | boolean)[]
): string {
  const locale = getRendererLocale();
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}
