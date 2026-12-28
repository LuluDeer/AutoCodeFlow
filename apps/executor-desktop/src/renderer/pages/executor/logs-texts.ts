/**
 * 日志中心页局部双语表（zh/en 键集一致）。
 *
 * 只服务 pages/executor/LogsPage；全局 i18n.ts / texts.ts 属他人边界，本文件不碰。
 * 取词只用 createCfgTexts 同款签名，缺键回退键名（selftest 会断言两侧键集）。
 */

export type LogsTextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const LOGS_TEXTS_ZH = {
  'logs.title': '日志中心',
  'logs.subtitle': '日志文件与实时输出',
  'logs.files.heading': '日志文件',
  'logs.files.search': '搜索文件名或路径…',
  'logs.files.empty': '没有匹配的日志文件',
  'logs.files.unsupported': '当前桥不支持列出日志文件（—）',
  'logs.files.failed': '日志文件列表读取失败',
  'logs.files.retry': '重试',
  'logs.files.lines': (n) => `${n} 行`,
  'logs.files.count': (n) => `${n} 个文件`,
  'logs.files.tooMany': '文件过大，仅显示末尾 500 行',
  'logs.files.unavailable': '当前桥无 readLog/openLogFile 接口，无法在页内读取历史文件；请用「打开完整查看器」',
  'logs.files.openFailed': '打开日志文件失败',
  'logs.live.label': '实时',
  'logs.live.waiting': '等待实时日志…',
  'logs.viewer.title': '日志内容',
  'logs.viewer.search': '搜索日志（Ctrl/Cmd+F）',
  'logs.viewer.searchShort': '搜索日志',
  'logs.viewer.levelFilter': '日志级别',
  'logs.viewer.match': (n) => `${n} 条匹配`,
  'logs.viewer.noMatch': '没有匹配的日志行',
  'logs.viewer.noMatchHint': '调整搜索词或级别筛选后再试',
  'logs.viewer.noData': '暂无日志内容',
  'logs.viewer.noDataHint': '有新日志时会显示在这里',
  'logs.viewer.loading': '加载中…',
  'logs.viewer.loadFailed': '日志内容读取失败',
  'logs.viewer.clearFilters': '清除筛选',
  'logs.viewer.all': '全部',
  'logs.viewer.issues': '异常',
  'logs.viewer.warn': '警告',
  'logs.viewer.error': '错误',
  'logs.viewer.follow': '跟随最新',
  'logs.viewer.wrap': '换行',
  'logs.viewer.copyAll': '复制全部',
  'logs.viewer.copied': '已复制',
  'logs.viewer.copyFailed': '复制失败',
  'logs.viewer.export': '导出',
  'logs.viewer.exported': (path) => `已导出：${path}`,
  'logs.viewer.exportFailed': '导出失败',
  'logs.viewer.fullViewer': '打开完整查看器',
  'logs.viewer.fullViewerUnavailable': '完整查看器不在本页边界内，接线后可用',
  'logs.viewer.more': '更多操作',
  'logs.viewer.openFile': '打开日志文件',
  'logs.viewer.refresh': '刷新',
  'logs.notice.historyFallback': '当前桥只提供当天历史，已加载当天末尾日志',
  'logs.notice.liveOnly': '历史读取不可用，仅显示实时日志',
  'logs.notice.lineLimit': '仅保留最近 2000 行',
} as const satisfies Record<string, LogsTextEntry>;

export const LOGS_TEXTS_EN = {
  'logs.title': 'Log Center',
  'logs.subtitle': 'Log files and live output',
  'logs.files.heading': 'Log files',
  'logs.files.search': 'Search file name or path…',
  'logs.files.empty': 'No matching log files',
  'logs.files.unsupported': 'Log file listing is unavailable on the current bridge (—)',
  'logs.files.failed': 'Failed to load log files',
  'logs.files.retry': 'Retry',
  'logs.files.lines': (n) => Number(n) === 1 ? '1 line' : `${n} lines`,
  'logs.files.count': (n) => Number(n) === 1 ? '1 file' : `${n} files`,
  'logs.files.tooMany': 'File too large — showing the last 500 lines only',
  'logs.files.unavailable': 'No readLog/openLogFile bridge — in-page history is unavailable; use "Open full viewer"',
  'logs.files.openFailed': 'Failed to open the log file',
  'logs.live.label': 'Live',
  'logs.live.waiting': 'Waiting for live logs…',
  'logs.viewer.title': 'Log content',
  'logs.viewer.search': 'Search logs (Ctrl/Cmd+F)',
  'logs.viewer.searchShort': 'Search logs',
  'logs.viewer.levelFilter': 'Log level',
  'logs.viewer.match': (n) => Number(n) === 1 ? '1 match' : `${n} matches`,
  'logs.viewer.noMatch': 'No matching log lines',
  'logs.viewer.noMatchHint': 'Try a different search or level filter.',
  'logs.viewer.noData': 'No log content yet',
  'logs.viewer.noDataHint': 'New log lines will appear here.',
  'logs.viewer.loading': 'Loading…',
  'logs.viewer.loadFailed': 'Failed to load log content',
  'logs.viewer.clearFilters': 'Clear filters',
  'logs.viewer.all': 'All',
  'logs.viewer.issues': 'Issues',
  'logs.viewer.warn': 'Warnings',
  'logs.viewer.error': 'Errors',
  'logs.viewer.follow': 'Follow latest',
  'logs.viewer.wrap': 'Wrap lines',
  'logs.viewer.copyAll': 'Copy all',
  'logs.viewer.copied': 'Copied',
  'logs.viewer.copyFailed': 'Copy failed',
  'logs.viewer.export': 'Export',
  'logs.viewer.exported': (path) => `Exported: ${path}`,
  'logs.viewer.exportFailed': 'Export failed',
  'logs.viewer.fullViewer': 'Open full viewer',
  'logs.viewer.fullViewerUnavailable': 'Full viewer is outside this page boundary; available after wiring',
  'logs.viewer.more': 'More actions',
  'logs.viewer.openFile': 'Open log file',
  'logs.viewer.refresh': 'Refresh',
  'logs.notice.historyFallback': 'Only today’s history bridge is available; loaded the latest lines',
  'logs.notice.liveOnly': 'History bridge unavailable — showing live lines only',
  'logs.notice.lineLimit': 'Only the most recent 2000 lines are kept',
} as const satisfies Record<keyof typeof LOGS_TEXTS_ZH, LogsTextEntry>;

export type LtKey = keyof typeof LOGS_TEXTS_ZH;

/** 与 createCfgTexts 同签名；用于按显式 locale 构造局部取词函数。 */
export function createLogsTexts(locale: 'zh' | 'en'): (key: LtKey, ...args: (string | number | boolean)[]) => string {
  const table: Record<string, LogsTextEntry> = locale === 'en' ? LOGS_TEXTS_EN : LOGS_TEXTS_ZH;
  return (key, ...args) => {
    const entry = table[key];
    if (entry == null) return key;
    return typeof entry === 'function' ? String(entry(...args)) : entry;
  };
}

const keysZh = Object.keys(LOGS_TEXTS_ZH).sort();
const keysEn = Object.keys(LOGS_TEXTS_EN).sort();
if (keysZh.length !== keysEn.length || keysZh.some((key, i) => key !== keysEn[i])) {
  throw new Error('LOGS_TEXTS: zh/en key sets differ');
}
