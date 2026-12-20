/**
 * S1 侧栏新增文案（zh/en 成对）。
 *
 * 本文件是侧栏新词条的**唯一来源**；旧词条继续走 texts.ts / texts-session.ts，
 * 不在这里复制。缺键时回退键名，与 i18n.createCfgTexts 的口径一致。
 */
import { resolveRendererLocale, type RendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const RAIL_ZH = {
  'rail.unread': '未读',
  'rail.unreadAria': (n) => `${n} 条未读`,
  'rail.filter.unread': '按未读',
  'rail.sort.label': '排序',
  'rail.sort.updated': '最近更新',
  'rail.sort.created': '创建时间',
  'rail.sort.manual': '手动排序',
  'rail.view.all': '全部',
  'rail.view.archived': '归档',
  'rail.view.groups': '分组',
  'rail.view.project': '按项目',
  'rail.view.recent': '按时间',
  'rail.view.timeline': '时间线',
  'rail.timeline.today': '今天',
  'rail.timeline.yesterday': '昨天',
  'rail.timeline.daysAgo': (n) => `${n} 天前`,
  'rail.timeline.thisWeek': '本周',
  'rail.timeline.lastWeek': '上周',
  'rail.timeline.thisMonth': '本月',
  'rail.timeline.lastMonth': '上月',
  'rail.timeline.earlier': '更早',
  'rail.defaultWorkspace': '默认工作区',
  'rail.pin': '置顶',
  'rail.unpin': '取消置顶',
  'rail.pinned': '已置顶',
  'rail.archive': '归档会话',
  'rail.unarchive': '从归档恢复',
  'rail.archived': '已归档',
  'rail.archive.empty': '归档为空',
  'rail.archive.deleteSelected': '删除所选',
  'rail.archive.selected': (n) => `已选 ${n} 项`,
  'rail.group': '分组',
  'rail.group.new': '新建分组',
  'rail.group.rename': '重命名分组',
  'rail.group.delete': '删除分组',
  'rail.group.color': '颜色',
  'rail.group.moveTo': '移入分组',
  'rail.group.moveToTop': '移到顶层',
  'rail.group.untitled': '未命名分组',
  'rail.group.namePlaceholder': '输入分组名称',
  'rail.group.empty': '还没有分组',
  'rail.group.memberCount': (n) => `${n} 个会话`,
  'rail.group.deleteHint': '删除后会话回到顶层',
  'rail.move.up': '上移',
  'rail.move.down': '下移',
  'rail.move.handle': '拖动排序，方向键上下移动',
  'rail.move.crossProject': '不能跨项目排序',
  'rail.bridgeMissing': '当前桌面端版本不支持该操作',
  'rail.showMore': (n) => `再显示 ${n} 条`,
  'rail.collapse': '收起',
  'rail.diagnostics': '导出诊断报告',
  'rail.diagnostics.busy': '正在导出…',
  'rail.diagnostics.ok': '诊断报告已导出',
  'rail.diagnostics.canceled': '已取消导出',
  'rail.diagnostics.fail': '导出诊断报告失败',
  'rail.diagnostics.unsupported': '当前桌面端版本不支持导出诊断报告',
  'rail.subsession': '子会话',
  'rail.copyId': '复制会话 ID',
  'rail.copyId.done': '已复制会话 ID',
  'rail.copyId.fail': '无法复制',
} as const satisfies Record<string, TextEntry>;

export const RAIL_EN: Record<keyof typeof RAIL_ZH, TextEntry> = {
  'rail.unread': 'Unread',
  'rail.unreadAria': (n) => `${n} unread`,
  'rail.filter.unread': 'Unread only',
  'rail.sort.label': 'Sort',
  'rail.sort.updated': 'Recently updated',
  'rail.sort.created': 'Date created',
  'rail.sort.manual': 'Manual order',
  'rail.view.all': 'All',
  'rail.view.archived': 'Archived',
  'rail.view.groups': 'Groups',
  'rail.view.project': 'By project',
  'rail.view.recent': 'By time',
  'rail.view.timeline': 'Timeline',
  'rail.timeline.today': 'Today',
  'rail.timeline.yesterday': 'Yesterday',
  'rail.timeline.daysAgo': (n) => `${n} days ago`,
  'rail.timeline.thisWeek': 'This week',
  'rail.timeline.lastWeek': 'Last week',
  'rail.timeline.thisMonth': 'This month',
  'rail.timeline.lastMonth': 'Last month',
  'rail.timeline.earlier': 'Earlier',
  'rail.defaultWorkspace': 'Default workspace',
  'rail.pin': 'Pin',
  'rail.unpin': 'Unpin',
  'rail.pinned': 'Pinned',
  'rail.archive': 'Archive session',
  'rail.unarchive': 'Restore from archive',
  'rail.archived': 'Archived',
  'rail.archive.empty': 'No archived sessions',
  'rail.archive.deleteSelected': 'Delete selected',
  'rail.archive.selected': (n) => `${n} selected`,
  'rail.group': 'Group',
  'rail.group.new': 'New group',
  'rail.group.rename': 'Rename group',
  'rail.group.delete': 'Delete group',
  'rail.group.color': 'Color',
  'rail.group.moveTo': 'Move to group',
  'rail.group.moveToTop': 'Move to top level',
  'rail.group.untitled': 'Untitled group',
  'rail.group.namePlaceholder': 'Group name',
  'rail.group.empty': 'No groups yet',
  'rail.group.memberCount': (n) => `${n} sessions`,
  'rail.group.deleteHint': 'Sessions return to the top level',
  'rail.move.up': 'Move up',
  'rail.move.down': 'Move down',
  'rail.move.handle': 'Drag to reorder, arrow keys to move',
  'rail.move.crossProject': 'Cannot reorder across projects',
  'rail.bridgeMissing': 'This desktop version does not support this action',
  'rail.showMore': (n) => `Show ${n} more`,
  'rail.collapse': 'Show less',
  'rail.diagnostics': 'Export diagnostic report',
  'rail.diagnostics.busy': 'Exporting…',
  'rail.diagnostics.ok': 'Diagnostic report exported',
  'rail.diagnostics.canceled': 'Export canceled',
  'rail.diagnostics.fail': 'Failed to export diagnostic report',
  'rail.diagnostics.unsupported': 'This desktop version does not support diagnostic export',
  'rail.subsession': 'Subsession',
  'rail.copyId': 'Copy session ID',
  'rail.copyId.done': 'Session ID copied',
  'rail.copyId.fail': 'Could not copy',
};

export type RailTextKey = keyof typeof RAIL_ZH;

export function rtForLocale(
  locale: RendererLocale,
  key: RailTextKey,
  ...args: (string | number | boolean)[]
): string {
  const entry: TextEntry | undefined = (locale === 'en' ? RAIL_EN : RAIL_ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}

/** 当前界面语言（同 rt 口径；时间线周起点等 locale 派生用）。 */
export function railLocale(): RendererLocale {
  return typeof navigator === 'undefined'
    ? 'zh'
    : resolveRendererLocale(() => navigator.language);
}

/** 与 lt() 同口径：SSR/selftest 无 navigator 时按 zh；调用方无需知道当前语言。 */
export function rt(key: RailTextKey, ...args: (string | number | boolean)[]): string {
  return rtForLocale(railLocale(), key, ...args);
}
