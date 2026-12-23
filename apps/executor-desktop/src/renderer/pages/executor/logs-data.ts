/** 日志中心页纯数据与 IPC 桥辅助：类型收窄、排序、过滤、存在性守卫。 */
export type UnknownRecord = Record<string, unknown>;
export type LogFile = { label: string; path: string; date: string };
export type IpcResult = { ok?: boolean; error?: string };
export type ExportResult = { ok?: boolean; path?: string; canceled?: boolean; error?: string };
export type NoticeKind = 'info' | 'error';

export interface LogsBridge {
  getTodayLogs?: () => Promise<{ lines?: readonly string[]; date?: string } | null | undefined>;
  listLogFiles?: () => Promise<readonly LogFile[] | null | undefined>;
  openLogFile?: (path: string) => Promise<IpcResult>;
  readLog?: (path: string) => Promise<{ lines?: readonly string[] } | null | undefined>;
  onLogLine?: (cb: (line: string) => void) => (() => void) | void;
  writeClipboardText?: (text: string) => Promise<unknown>;
  exportTextFile?: (input: { content: string; suggestedFilename: string }) => Promise<ExportResult>;
}

export interface LogLike {
  id: number;
  level: '' | 'warn' | 'error';
  text: string;
}

/** status/log-lines 的 LogLevelFilter 只有 all/warn/error；日志中心多一个「异常」聚合档。 */
export type LogsLevelFilter = 'all' | 'issues' | 'warn' | 'error';

export const HISTORY_LIMIT = 500;
export const SEARCH_PAGE = 500;

export function bridge(): LogsBridge {
  if (typeof window === 'undefined') return {};
  return (window.electronAPI ?? {}) as unknown as LogsBridge;
}

export function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}

/** 只接受非空字符串行，且按主进程尾窗口径截最近 500 行。 */
export function linesOf(value: unknown): string[] {
  const raw = asRecord(value)?.lines;
  if (!Array.isArray(raw)) return [];
  const valid = raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  return valid.slice(-HISTORY_LIMIT);
}

export function unsubscribe(off: (() => void) | void): void {
  if (typeof off === 'function') off();
}

/** 日期倒序；同日按文件名倒序，保持桥返回的稳定顺序。 */
export function sortFiles(files: readonly LogFile[]): LogFile[] {
  return [...files]
    .filter((file) => file && typeof file.path === 'string')
    .sort((a, b) => {
      const byDate = String(b.date ?? '').localeCompare(String(a.date ?? ''));
      return byDate !== 0 ? byDate : String(b.label ?? '').localeCompare(String(a.label ?? ''));
    });
}

export function fileBasename(file: LogFile): string {
  const parts = String(file.path ?? '').split(/[\\/]/);
  return parts[parts.length - 1] || file.label || '—';
}

export function safeFilename(file: LogFile | null): string {
  const base = file ? fileBasename(file) : 'live';
  return base.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 120) || 'logs';
}

/** 按级别 + 关键词过滤，保留原缓冲下标作为全局行号依据。 */
export function filterLogLines<T extends LogLike>(
  lines: readonly T[],
  level: LogsLevelFilter,
  query: string,
): Array<{ line: T; i: number }> {
  const q = query.trim().toLowerCase();
  const out: Array<{ line: T; i: number }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (level !== 'all' && (level === 'issues' ? line.level === '' : line.level !== level)) continue;
    if (q && !line.text.toLowerCase().includes(q)) continue;
    out.push({ line, i });
  }
  return out;
}
