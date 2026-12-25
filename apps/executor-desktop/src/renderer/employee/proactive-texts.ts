/**
 * C3 员工主动汇报读面的局部双语文案（与 employee/texts.ts、artifact-texts.ts 同款：
 * 不进共享 texts.ts，zh/en 成对，键集由 ProactiveTextKey 收口；selftest 核对键位一致）。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'proactive.title': '主动汇报',
  'proactive.empty': '暂无主动汇报。员工遇到异常或重要进展时会在这里告诉你。',
  'proactive.emptyUnread': '没有未读的汇报。',
  'proactive.emptySuppressed': '没有被抑制的汇报。',
  'proactive.unread': (n: string | number | boolean) => `${n} 条未读`,
  'proactive.markAllRead': '全部已读',
  'proactive.filter.aria': '按状态筛选主动汇报',
  'proactive.filter.all': '全部',
  'proactive.filter.unread': '未读',
  'proactive.filter.suppressed': '已抑制',
  'proactive.status.sent': '已发送',
  'proactive.status.rateLimited': '限流抑制',
  'proactive.status.muted': '静音抑制',
  'proactive.status.unknown': '未知状态',
  'proactive.mute.label': '静音主动汇报',
  'proactive.mute.hint': '开启后新汇报只记录，不再提醒',
  'proactive.mute.on': '已静音',
  'proactive.mute.off': '接收提醒',
  'proactive.mute.saving': '正在保存…',
  'proactive.report.untitled': '未命名汇报',
  'proactive.report.suppressReason': (reason: string | number | boolean) =>
    `抑制原因：${reason}`,
  'proactive.report.unread': '未读',
  'proactive.report.total': (n: string | number | boolean) => `共 ${n} 条`,
  'proactive.showAll': (n: string | number | boolean) => `显示全部 ${n} 条`,
  'proactive.showLess': '收起',
  'proactive.error.badShape': '中台返回的汇报数据形状异常，已停止渲染',
  'proactive.error.bridgeMissing': '当前客户端缺少主动汇报桥接，请更新桌面客户端后重试',
  'proactive.error.generic': '请求失败，请稍后重试',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'proactive.title': 'Proactive reports',
  'proactive.empty': 'No proactive reports yet. Your employee will tell you here about exceptions and important progress.',
  'proactive.emptyUnread': 'No unread reports.',
  'proactive.emptySuppressed': 'No suppressed reports.',
  'proactive.unread': (n: string | number | boolean) => `${n} unread`,
  'proactive.markAllRead': 'Mark all read',
  'proactive.filter.aria': 'Filter proactive reports by status',
  'proactive.filter.all': 'All',
  'proactive.filter.unread': 'Unread',
  'proactive.filter.suppressed': 'Suppressed',
  'proactive.status.sent': 'Sent',
  'proactive.status.rateLimited': 'Rate-limited',
  'proactive.status.muted': 'Muted',
  'proactive.status.unknown': 'Unknown status',
  'proactive.mute.label': 'Mute proactive reports',
  'proactive.mute.hint': 'When on, new reports are recorded but not pushed.',
  'proactive.mute.on': 'Muted',
  'proactive.mute.off': 'Alerts on',
  'proactive.mute.saving': 'Saving…',
  'proactive.report.untitled': 'Untitled report',
  'proactive.report.suppressReason': (reason: string | number | boolean) =>
    `Suppressed because: ${reason}`,
  'proactive.report.unread': 'Unread',
  'proactive.report.total': (n: string | number | boolean) => `${n} total`,
  'proactive.showAll': (n: string | number | boolean) => `Show all ${n}`,
  'proactive.showLess': 'Show less',
  'proactive.error.badShape': 'The console returned unexpected report data; rendering was stopped.',
  'proactive.error.bridgeMissing':
    'This client lacks the proactive reports bridge. Please update the desktop app and retry.',
  'proactive.error.generic': 'Request failed. Please try again later.',
};

export type ProactiveTextKey = keyof typeof ZH;

export const PROACTIVE_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tProactive(
  key: ProactiveTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = PROACTIVE_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
