/**
 * D21 后台工作面板文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。
 */
import { getRendererLocale } from '../../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'backgroundWorks.aria': '后台工作',
  'backgroundWorks.title': '后台工作',
  'backgroundWorks.count': (n) => `${n} 项进行中`,
  'backgroundWorks.collapse': '折叠后台工作',
  'backgroundWorks.expand': '展开后台工作',
  'backgroundWorks.empty': '暂无后台工作',
  'backgroundWorks.listAria': '后台工作列表',
  'backgroundWorks.open': '打开',
  'backgroundWorks.openAria': (title) => `打开会话：${title}`,
  'backgroundWorks.cancel': '取消',
  'backgroundWorks.cancelAria': (title) => `取消会话：${title}`,
  'backgroundWorks.workspace': (name) => `工作区：${name}`,
  'backgroundWorks.cancelBusy': '操作进行中，暂不可取消',
  'backgroundWorks.cancelNoBridge': '本地执行器桥不可用，无法取消',
  'backgroundWorks.badge.subagent': '子会话',
  'backgroundWorks.status.idle': '空闲',
  'backgroundWorks.status.queued': '排队中',
  'backgroundWorks.status.running': '运行中',
  'backgroundWorks.status.waitingApproval': '等待审批',
  'backgroundWorks.status.succeeded': '已完成',
  'backgroundWorks.status.failed': '已失败',
  'backgroundWorks.status.cancelled': '已取消',
  'backgroundWorks.status.unknown': '未知状态',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'backgroundWorks.aria': 'Background work',
  'backgroundWorks.title': 'Background work',
  'backgroundWorks.count': (n) => `${n} in progress`,
  'backgroundWorks.collapse': 'Collapse background work',
  'backgroundWorks.expand': 'Expand background work',
  'backgroundWorks.empty': 'No background work',
  'backgroundWorks.listAria': 'Background work list',
  'backgroundWorks.open': 'Open',
  'backgroundWorks.openAria': (title) => `Open session: ${title}`,
  'backgroundWorks.cancel': 'Cancel',
  'backgroundWorks.cancelAria': (title) => `Cancel session: ${title}`,
  'backgroundWorks.workspace': (name) => `Workspace: ${name}`,
  'backgroundWorks.cancelBusy': 'An operation is in progress; cancel is unavailable',
  'backgroundWorks.cancelNoBridge': 'The local executor bridge is unavailable; cancel is disabled',
  'backgroundWorks.badge.subagent': 'Subsession',
  'backgroundWorks.status.idle': 'Idle',
  'backgroundWorks.status.queued': 'Queued',
  'backgroundWorks.status.running': 'Running',
  'backgroundWorks.status.waitingApproval': 'Awaiting approval',
  'backgroundWorks.status.succeeded': 'Completed',
  'backgroundWorks.status.failed': 'Failed',
  'backgroundWorks.status.cancelled': 'Cancelled',
  'backgroundWorks.status.unknown': 'Unknown status',
};

export type BackgroundWorksTextKey = keyof typeof ZH;

export const BACKGROUND_WORKS_TEXTS_ZH = ZH;
export const BACKGROUND_WORKS_TEXTS_EN = EN;

export function backgroundWorksT(
  key: BackgroundWorksTextKey,
  ...args: (string | number | boolean)[]
): string {
  const table: Record<string, TextEntry> = getRendererLocale() === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}
