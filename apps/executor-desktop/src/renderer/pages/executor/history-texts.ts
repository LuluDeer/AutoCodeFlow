/**
 * 任务历史 V2 页局部双语表（zh/en 键集一致）。
 *
 * 只服务 pages/executor/HistoryPageV2；不碰全局 i18n.ts / texts.ts。
 */
import { resolveRendererLocale } from '../../i18n';

export type HistoryV2TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const HISTORY_V2_ZH = {
  'historyV2.title': '任务历史',
  'historyV2.subtitle': '执行记录与诊断详情',
  'historyV2.search': '搜索任务 / 执行 ID / 错误…',
  'historyV2.status.all': '全部状态',
  'historyV2.status.running': '运行中',
  'historyV2.status.success': '成功',
  'historyV2.status.failed': '失败',
  'historyV2.status.canceled': '已取消',
  'historyV2.status.error': '错误',
  'historyV2.older': '加载更早',
  'historyV2.loading': '加载中…',
  'historyV2.noMore': '没有更早记录',
  'historyV2.empty': '暂无执行记录',
  'historyV2.empty.description': '在工作台新建任务后，执行记录会出现在这里。',
  'historyV2.empty.action': '去工作台新建',
  'historyV2.emptyFiltered': '没有匹配的执行记录',
  'historyV2.emptyFiltered.action': '清除筛选',
  'historyV2.bridgeMissing': '历史桥不可用：当前客户端缺少 getHistory / readLog 接口',
  'historyV2.loadFailed': '历史记录读取失败',
  'historyV2.retry': '重试',
  'historyV2.clear': '清空历史',
  'historyV2.clearConfirm': '再次点击确认清空',
  'historyV2.cleared': '历史已清空',
  'historyV2.clearFailed': '清空历史失败',
  'historyV2.clearUnavailable': '当前桥不支持清空历史',
  'historyV2.more': '更多操作',
  'historyV2.clearDialog.title': '清空全部历史？',
  'historyV2.clearDialog.description': '将删除本机保存的全部执行记录，此操作不可撤销。',
  'historyV2.clearDialog.cancel': '取消',
  'historyV2.clearDialog.confirm': '确认清空',
  'historyV2.detail.placeholder': '从左侧选择一条执行记录查看详情',
  'historyV2.detail.empty.title': '从左侧选择一条执行记录',
  'historyV2.detail.empty.description': '选中后在这里查看目标、执行步骤、产物与日志。',
  'historyV2.detail.breadcrumb': '任务历史 / 执行详情',
  'historyV2.detail.goal': '目标摘要',
  'historyV2.detail.task': '任务',
  'historyV2.detail.execution': '执行 ID',
  'historyV2.detail.started': '开始时间',
  'historyV2.detail.duration': '耗时',
  'historyV2.detail.exitCode': '退出码',
  'historyV2.detail.steps': '执行步骤',
  'historyV2.detail.artifacts': '产物',
  'historyV2.detail.log': '执行日志',
  'historyV2.detail.log.expand': '展开日志',
  'historyV2.detail.log.collapse': '折叠日志',
  'historyV2.detail.log.loading': '日志读取中…',
  'historyV2.detail.log.empty': '暂无日志内容',
  'historyV2.detail.log.unavailable': '当前桥不支持读取执行日志',
  'historyV2.detail.log.failed': '日志读取失败',
  'historyV2.detail.steps.empty': '此记录未携带步骤明细',
  'historyV2.detail.artifacts.empty': '此记录未携带产物清单',
  'historyV2.detail.copy': '复制详情',
  'historyV2.detail.copied': '详情已复制',
  'historyV2.detail.copyFailed': '复制失败',
  'historyV2.detail.copyUnavailable': '当前桥不支持复制，请使用系统选择复制',
  'historyV2.detail.reveal': '打开日志目录',
  'historyV2.detail.revealUnavailable': '当前桥不支持打开日志目录',
  'historyV2.detail.session': '定位关联会话',
  'historyV2.detail.sessionNone': '此记录没有可定位的会话 ID',
  'historyV2.detail.sessionSent': '已请求打开本地工作台，正在定位会话',
  'historyV2.detail.more': '更多操作',
  'historyV2.unknown': '未知',
  'historyV2.missing': '—',
  'historyV2.count': (n) => `${n} 条`,
} as const satisfies Record<string, HistoryV2TextEntry>;

export const HISTORY_V2_EN = {
  'historyV2.title': 'Task History',
  'historyV2.subtitle': 'Execution records and diagnostics',
  'historyV2.search': 'Search task / execution ID / error…',
  'historyV2.status.all': 'All statuses',
  'historyV2.status.running': 'Running',
  'historyV2.status.success': 'Succeeded',
  'historyV2.status.failed': 'Failed',
  'historyV2.status.canceled': 'Canceled',
  'historyV2.status.error': 'Error',
  'historyV2.older': 'Load older',
  'historyV2.loading': 'Loading…',
  'historyV2.noMore': 'No older records',
  'historyV2.empty': 'No execution records yet',
  'historyV2.empty.description': 'Create a task in the workbench and its execution records will appear here.',
  'historyV2.empty.action': 'Go to workbench',
  'historyV2.emptyFiltered': 'No matching execution records',
  'historyV2.emptyFiltered.action': 'Clear filters',
  'historyV2.bridgeMissing': 'History bridge unavailable: getHistory / readLog are missing',
  'historyV2.loadFailed': 'Failed to load history records',
  'historyV2.retry': 'Retry',
  'historyV2.clear': 'Clear history',
  'historyV2.clearConfirm': 'Click again to confirm clearing',
  'historyV2.cleared': 'History cleared',
  'historyV2.clearFailed': 'Failed to clear history',
  'historyV2.clearUnavailable': 'Clearing history is unavailable on this bridge',
  'historyV2.more': 'More actions',
  'historyV2.clearDialog.title': 'Clear all history?',
  'historyV2.clearDialog.description': 'This deletes all execution records stored on this device and cannot be undone.',
  'historyV2.clearDialog.cancel': 'Cancel',
  'historyV2.clearDialog.confirm': 'Clear history',
  'historyV2.detail.placeholder': 'Select an execution on the left to view details',
  'historyV2.detail.empty.title': 'Select an execution from the left',
  'historyV2.detail.empty.description': 'Choose a record to view its goal, steps, artifacts and logs.',
  'historyV2.detail.breadcrumb': 'Task history / Execution details',
  'historyV2.detail.goal': 'Goal summary',
  'historyV2.detail.task': 'Task',
  'historyV2.detail.execution': 'Execution ID',
  'historyV2.detail.started': 'Started',
  'historyV2.detail.duration': 'Duration',
  'historyV2.detail.exitCode': 'Exit code',
  'historyV2.detail.steps': 'Steps',
  'historyV2.detail.artifacts': 'Artifacts',
  'historyV2.detail.log': 'Execution log',
  'historyV2.detail.log.expand': 'Expand log',
  'historyV2.detail.log.collapse': 'Collapse log',
  'historyV2.detail.log.loading': 'Loading log…',
  'historyV2.detail.log.empty': 'No log content yet',
  'historyV2.detail.log.unavailable': 'Reading execution logs is unavailable on this bridge',
  'historyV2.detail.log.failed': 'Failed to load the execution log',
  'historyV2.detail.steps.empty': 'This record has no step details',
  'historyV2.detail.artifacts.empty': 'This record has no artifact list',
  'historyV2.detail.copy': 'Copy details',
  'historyV2.detail.copied': 'Details copied',
  'historyV2.detail.copyFailed': 'Copy failed',
  'historyV2.detail.copyUnavailable': 'Copying is unavailable on this bridge; select text to copy manually',
  'historyV2.detail.reveal': 'Open log folder',
  'historyV2.detail.revealUnavailable': 'Opening the log folder is unavailable on this bridge',
  'historyV2.detail.session': 'Locate linked session',
  'historyV2.detail.sessionNone': 'This record has no locatable session ID',
  'historyV2.detail.sessionSent': 'Requested the local workbench to locate this session',
  'historyV2.detail.more': 'More actions',
  'historyV2.unknown': 'Unknown',
  'historyV2.missing': '—',
  'historyV2.count': (n) => Number(n) === 1 ? '1 record' : `${n} records`,
} as const satisfies Record<keyof typeof HISTORY_V2_ZH, HistoryV2TextEntry>;

export type HistoryV2TextKey = keyof typeof HISTORY_V2_ZH;

export function createHistoryV2Texts(locale: 'zh' | 'en'): (key: HistoryV2TextKey, ...args: (string | number | boolean)[]) => string {
  const table: Record<string, HistoryV2TextEntry> = locale === 'en' ? HISTORY_V2_EN : HISTORY_V2_ZH;
  return (key, ...args) => {
    const entry = table[key];
    if (entry == null) return key;
    return typeof entry === 'function' ? String(entry(...args)) : entry;
  };
}

export function historyV2T(key: HistoryV2TextKey, ...args: (string | number | boolean)[]): string {
  return createHistoryV2Texts(resolveRendererLocale(() => navigator.language))(key, ...args);
}

const keysZh = Object.keys(HISTORY_V2_ZH).sort();
const keysEn = Object.keys(HISTORY_V2_EN).sort();
if (keysZh.length !== keysEn.length || keysZh.some((key, i) => key !== keysEn[i])) {
  throw new Error('HISTORY_V2_TEXTS: zh/en key sets differ');
}
