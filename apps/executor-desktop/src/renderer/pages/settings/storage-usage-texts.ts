/**
 * R31 设置页「本地数据占用」卡片文案（zh/en 成对，按 locale 取表）。
 * 键名统一 `settings.storage.` 前缀，避免与其它 *-texts.ts 表撞键。
 */
import type { RendererLocale } from '../../i18n';
import type { Translate } from './types';

const ZH = {
  'settings.storage.title': '本地数据占用',
  'settings.storage.description': '只读扫描本机应用数据目录，按类别统计占用；清理只删除明确的缓存',
  'settings.storage.loading': '正在扫描本地数据占用…',
  'settings.storage.loadFailed': '扫描失败：{0}',
  'settings.storage.invalidData': '扫描结果格式异常',
  'settings.storage.newerClient': '当前客户端版本不支持本地数据扫描，请更新后重试',
  'settings.storage.retry': '重试',
  'settings.storage.refresh': '重新扫描',
  'settings.storage.totalLabel': '合计占用',
  'settings.storage.totalHint': '{0} 个文件 · 已扫描 {1} 个条目',
  'settings.storage.scanTruncated': '扫描已达到遍历上限（深度 {0}，最多 {1} 个条目），以下为部分统计，实际占用可能更大。',
  'settings.storage.categoryTruncated': '已达上限',
  'settings.storage.categoryFiles': '{0} 个文件',
  'settings.storage.categoriesAria': '本地数据分类占用',
  'settings.storage.category.config': '配置',
  'settings.storage.category.sessions': '会话',
  'settings.storage.category.logs': '日志',
  'settings.storage.category.caches': '缓存',
  'settings.storage.category.interpreters': '解释器',
  'settings.storage.category.runtime': '运行时',
  'settings.storage.category.tasks': '任务数据',
  'settings.storage.cleanAction': '清理缓存',
  'settings.storage.cleanDisabledHint': '当前没有可清理的缓存',
  'settings.storage.confirmTitle': '确认清理缓存',
  'settings.storage.confirmDesc': '将删除明确的缓存目录内容（Chromium 缓存、GPU 缓存、UV 缓存等）。会话、配置、日志、解释器、运行时与任务数据不会改动。',
  'settings.storage.cancel': '取消',
  'settings.storage.confirmClean': '确认清理',
  'settings.storage.retryClean': '重试清理',
  'settings.storage.cleaning': '正在清理缓存…',
  'settings.storage.cleanFailed': '清理失败：{0}',
  'settings.storage.cleanInvalid': '清理结果格式异常',
  'settings.storage.resultTitle': '清理结果',
  'settings.storage.resultRemoved': '已清理 {0}',
  'settings.storage.resultFailed': '失败 {0} 项',
  'settings.storage.resultSkipped': '跳过 {0} 项',
  'settings.storage.resultTruncated': '清理达到遍历上限，部分缓存未处理。',
  'settings.storage.policyLabel': '清理策略',
  'settings.storage.policyLine': '清理策略：{0}',
  'settings.storage.policy.explicitCacheDirsOnly': '只清明确缓存，会话/配置/日志不动',
  'settings.storage.policy.unknown': '仅清理明确声明的缓存目录',
} as const;

const EN: Record<keyof typeof ZH, string> = {
  'settings.storage.title': 'Local data usage',
  'settings.storage.description': 'Read-only scan of the app data folders on this device, grouped by category; cleanup removes explicit caches only',
  'settings.storage.loading': 'Scanning local data usage…',
  'settings.storage.loadFailed': 'Scan failed: {0}',
  'settings.storage.invalidData': 'The scan result is not in the expected format',
  'settings.storage.newerClient': 'This client version does not support local data scanning. Update the app and try again',
  'settings.storage.retry': 'Retry',
  'settings.storage.refresh': 'Rescan',
  'settings.storage.totalLabel': 'Total usage',
  'settings.storage.totalHint': '{0} files · {1} entries scanned',
  'settings.storage.scanTruncated': 'The scan reached its traversal limits (depth {0}, {1} entries), so the figures below are partial and actual usage may be larger.',
  'settings.storage.categoryTruncated': 'Limit reached',
  'settings.storage.categoryFiles': '{0} files',
  'settings.storage.categoriesAria': 'Local data usage by category',
  'settings.storage.category.config': 'Configuration',
  'settings.storage.category.sessions': 'Sessions',
  'settings.storage.category.logs': 'Logs',
  'settings.storage.category.caches': 'Caches',
  'settings.storage.category.interpreters': 'Interpreters',
  'settings.storage.category.runtime': 'Runtime',
  'settings.storage.category.tasks': 'Task data',
  'settings.storage.cleanAction': 'Clear cache',
  'settings.storage.cleanDisabledHint': 'No cache is available to clear',
  'settings.storage.confirmTitle': 'Confirm cache cleanup',
  'settings.storage.confirmDesc': 'This deletes the contents of explicit cache directories (Chromium caches, GPU caches, UV caches, and similar). Sessions, configuration, logs, interpreters, runtime, and task data are left untouched.',
  'settings.storage.cancel': 'Cancel',
  'settings.storage.confirmClean': 'Confirm cleanup',
  'settings.storage.retryClean': 'Retry cleanup',
  'settings.storage.cleaning': 'Clearing cache…',
  'settings.storage.cleanFailed': 'Cleanup failed: {0}',
  'settings.storage.cleanInvalid': 'The cleanup result is not in the expected format',
  'settings.storage.resultTitle': 'Cleanup result',
  'settings.storage.resultRemoved': 'Removed {0}',
  'settings.storage.resultFailed': '{0} failed items',
  'settings.storage.resultSkipped': '{0} skipped items',
  'settings.storage.resultTruncated': 'Cleanup reached its traversal limit; some caches were left untouched.',
  'settings.storage.policyLabel': 'Cleanup policy',
  'settings.storage.policyLine': 'Cleanup policy: {0}',
  'settings.storage.policy.explicitCacheDirsOnly': 'Clears explicit caches only; sessions, config, and logs stay untouched',
  'settings.storage.policy.unknown': 'Clears only explicitly declared cache directories',
};

const TABLES: Record<RendererLocale, Record<string, string>> = { zh: ZH, en: EN };

function interpolate(text: string, args: (string | number | boolean)[]): string {
  return text.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)] ?? ''));
}

/** 只解析本表；未登记键原样返回键名（与 settings-density-texts 同款局部文案层）。 */
export function createStorageUsageTexts(locale: RendererLocale): Translate {
  const own = TABLES[locale] ?? ZH;
  return (key, ...args) => {
    const value = own[key];
    return typeof value === 'string' ? interpolate(value, args) : key;
  };
}

export function hasStorageUsageKey(locale: RendererLocale, key: string): boolean {
  return typeof (TABLES[locale] ?? ZH)[key] === 'string';
}

/** 供自检比对 zh/en 键集是否逐项一致。 */
export function storageUsageTextKeys(locale: RendererLocale): string[] {
  return Object.keys(TABLES[locale] ?? ZH).sort();
}
