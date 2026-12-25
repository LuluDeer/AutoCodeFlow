/**
 * C2 员工会话归档 —— 模块局部双语文案（不进共享 texts.ts，不新增 EmployeeTextKey）。
 * 归档视图支持单条「取消归档」（二次确认）；不做批量取消。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'archive.entry': '归档',
  'archive.title': '已归档会话',
  'archive.subtitle': '当前员工的已归档会话；可打开会话或取消归档',
  'archive.empty': '还没有归档的会话',
  'archive.emptyHint': '在会话历史里点「归档」，会话会收在这里。',
  'archive.loading': '加载中…',
  'archive.loadMore': '加载更多',
  'archive.loadingMore': '加载中…',
  'archive.total': (n: string | number | boolean) => `共 ${n} 条`,
  'archive.archivedAt': (time: string | number | boolean) => `归档于 ${time}`,
  'archive.summaryEmpty': '（无摘要）',
  'archive.badge': '已归档',
  'archive.action': '归档',
  'archive.confirm': '确认归档',
  'archive.cancel': '取消',
  'archive.confirmHint': '归档后会话仍保留在历史里，可在「已归档」中查看；不会删除会话。',
  'archive.success': '已归档',
  'archive.missingThread': '该会话缺少线程信息，暂时无法归档（可能是旧数据）。',
  'archive.detailShow': '查看详情',
  'archive.detailHide': '收起详情',
  'archive.detailLoading': '正在读取归档详情…',
  'archive.openSession': '打开会话',
  'archive.sessionFallback': (short: string | number | boolean) => `会话 ${short}`,
  'archive.close': '关闭',
  'archive.retry': '重试',
  'archive.refresh': '刷新',
  'archive.unarchive': '取消归档',
  'archive.unarchiveConfirm': '确认取消归档',
  'archive.unarchiveHint':
    '取消归档后，该会话会从「已归档」中移除并回到未归档状态；会话本身不会被删除，之后仍可重新归档。',
  'archive.unarchiveSuccess': '已取消归档',
  'archive.unarchiveFailed': '取消归档失败，请重试',
  'archive.unarchiving': '正在取消归档…',
  'archive.unarchiveUnavailable': '当前版本不支持取消归档，请更新桌面端后重试。',
} satisfies Record<string, TextEntry>;


const EN: Record<SessionArchiveTextKey, TextEntry> = {
  'archive.entry': 'Archive',
  'archive.title': 'Archived conversations',
  'archive.subtitle': 'Archived conversations for the current employee; open a conversation or unarchive it',
  'archive.empty': 'No archived conversations yet',
  'archive.emptyHint': 'Click "Archive" on a conversation in the history list to file it here.',
  'archive.loading': 'Loading…',
  'archive.loadMore': 'Load more',
  'archive.loadingMore': 'Loading…',
  'archive.total': (n: string | number | boolean) => `${n} total`,
  'archive.archivedAt': (time: string | number | boolean) => `Archived at ${time}`,
  'archive.summaryEmpty': '(No summary)',
  'archive.badge': 'Archived',
  'archive.action': 'Archive',
  'archive.confirm': 'Confirm archive',
  'archive.cancel': 'Cancel',
  'archive.confirmHint':
    'Archived conversations stay in the history list and remain viewable under Archive; nothing is deleted.',
  'archive.success': 'Archived',
  'archive.missingThread': 'This conversation has no thread info, so it cannot be archived (legacy data).',
  'archive.detailShow': 'Show details',
  'archive.detailHide': 'Hide details',
  'archive.detailLoading': 'Loading archive details…',
  'archive.openSession': 'Open conversation',
  'archive.sessionFallback': (short: string | number | boolean) => `Session ${short}`,
  'archive.close': 'Close',
  'archive.retry': 'Retry',
  'archive.refresh': 'Refresh',
  'archive.unarchive': 'Unarchive',
  'archive.unarchiveConfirm': 'Confirm unarchive',
  'archive.unarchiveHint':
    'Unarchiving removes the conversation from Archived and returns it to the unarchived state. The conversation itself is kept and can be archived again later.',
  'archive.unarchiveSuccess': 'Unarchived',
  'archive.unarchiveFailed': 'Failed to unarchive. Please retry.',
  'archive.unarchiving': 'Unarchiving…',
  'archive.unarchiveUnavailable': 'This version does not support unarchiving. Update the desktop app and try again.',
};

export type SessionArchiveTextKey = keyof typeof ZH;

export const SESSION_ARCHIVE_TEXTS = { zh: ZH, en: EN } as const;

/** 当前界面语言下的归档文案（locale 判定失败一律回落中文，与 texts.ts 一致）。 */
export function tSessionArchive(
  key: SessionArchiveTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = SESSION_ARCHIVE_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
