import type { CommandSession, FileEntry, HistoryEntry, Scope, TranscriptHit } from './types';

export const HISTORY_LIMIT = 20;
export const HOME_RECENT_LIMIT = 3;
export const RESULT_LIMIT = 20;

const HISTORY_PREFIX = 'acf:command-center:history:';
const MAX_SNIPPET = 160;
const MAX_TEXT = 4096;

interface HistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function scopeFromQuery(raw: string): { scope: Scope; query: string } {
  const trimmed = String(raw ?? '').trim();
  const prefix = trimmed.charAt(0);
  if (prefix === '>' || prefix === '#' || prefix === '@') {
    const scope: Scope = prefix === '>' ? 'actions' : prefix === '#' ? 'tasks' : 'files';
    return { scope, query: trimmed.slice(1).trim() };
  }
  return { scope: 'all', query: trimmed };
}

export function matchesQuery(label: string, keywords: string, query: string): boolean {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  return `${label} ${keywords}`.toLowerCase().includes(q);
}

/** 字面高亮切片：大小写不敏感、多命中；query 含正则元字符时按字面处理。 */
export interface SnippetSegment {
  text: string;
  hit: boolean;
}

/**
 * 把 snippet 切成命中/非命中段，供渲染层用 React 节点包裹 <mark>。
 * 纯字符串处理：不构造 RegExp、不拼 HTML；空 query / 空 snippet 原样降级。
 */
export function highlightSegments(snippet: string, query: string): SnippetSegment[] {
  const text = typeof snippet === 'string' ? snippet : '';
  if (!text) return [];
  const needle = typeof query === 'string' ? query.trim() : '';
  if (!needle) return [{ text, hit: false }];
  const target = needle.toLowerCase();
  const out: SnippetSegment[] = [];
  let cursor = 0;
  // 逐位比对避免整串 toLowerCase 改变码点长度后错位；索引始终落在原串上。
  for (let i = 0; i <= text.length - needle.length; i += 1) {
    if (text.slice(i, i + needle.length).toLowerCase() !== target) continue;
    if (i > cursor) out.push({ text: text.slice(cursor, i), hit: false });
    out.push({ text: text.slice(i, i + needle.length), hit: true });
    cursor = i + needle.length;
    i = cursor - 1;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor), hit: false });
  return out;
}

function collectText(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    const text = value.trim();
    if (text) out.push(text.slice(0, MAX_TEXT));
    return;
  }
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (typeof item === 'string') {
      if (item.trim()) out.push(item.trim().slice(0, MAX_TEXT));
      continue;
    }
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      const content = record.content ?? record.text;
      collectText(content, out);
    }
  }
}

export function snippetAround(text: string, query: string): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').slice(0, MAX_TEXT);
  const idx = clean.toLowerCase().indexOf(String(query ?? '').trim().toLowerCase());
  if (idx < 0) return clean.slice(0, MAX_SNIPPET);
  const start = Math.max(0, idx - 48);
  const end = Math.min(clean.length, idx + String(query).length + 80);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

/** 预建的小写正文索引：sessions 变化时一次性 collectText + toLowerCase，查询期不重复处理原始对象。 */
export interface TranscriptIndexEntry {
  sessionId: string;
  title: string;
  /** 原始行与小写行一一对应：命中用小写行判断，snippet 仍用原始行保留大小写。 */
  lines: readonly string[];
  lowered: readonly string[];
}
export type TranscriptIndex = readonly TranscriptIndexEntry[];

export function buildTranscriptIndex(sessions: readonly CommandSession[]): TranscriptIndex {
  const entries: TranscriptIndexEntry[] = [];
  for (const session of sessions ?? []) {
    if (!session || typeof session.id !== 'string' || !session.id) continue;
    const lines: string[] = [];
    collectText(session.transcript, lines);
    collectText(session.messages, lines);
    for (const extra of [session.goal, session.summary, session.lastMessage]) collectText(extra, lines);
    if (lines.length === 0) continue;
    entries.push({
      sessionId: session.id,
      title: session.title || session.id,
      lines,
      lowered: lines.map((line) => line.toLowerCase()),
    });
  }
  return entries;
}

export function searchTranscriptIndex(index: TranscriptIndex, query: string): TranscriptHit[] {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const needle = q.toLowerCase();
  const hits: TranscriptHit[] = [];
  for (const entry of index ?? []) {
    for (let i = 0; i < entry.lowered.length; i += 1) {
      if (!entry.lowered[i].includes(needle)) continue;
      hits.push({
        sessionId: entry.sessionId,
        title: entry.title,
        snippet: snippetAround(entry.lines[i], q),
      });
      break;
    }
    if (hits.length >= RESULT_LIMIT) break;
  }
  return hits;
}

/** 正文片段检索：只消费会话自带的 transcript/messages/goal/summary/lastMessage，不新建 IPC 协议。 */
export function searchTranscript(sessions: readonly CommandSession[], query: string): TranscriptHit[] {
  return searchTranscriptIndex(buildTranscriptIndex(sessions), query);
}

/**
 * 真搜索优先、本地回退补位，按 sessionId 唯一去重并封顶 RESULT_LIMIT。
 * 真搜索失败时 remote 为空，结果自然退化为现有 sessions 的本地检索。
 */
export function mergeTranscriptHits(
  remote: readonly TranscriptHit[] | null | undefined,
  local: readonly TranscriptHit[] | null | undefined,
): TranscriptHit[] {
  const out: TranscriptHit[] = [];
  const seen = new Set<string>();
  for (const hit of [...(remote ?? []), ...(local ?? [])]) {
    if (!hit || typeof hit.sessionId !== 'string' || !hit.sessionId || seen.has(hit.sessionId)) continue;
    seen.add(hit.sessionId);
    out.push({
      sessionId: hit.sessionId,
      title: typeof hit.title === 'string' && hit.title ? hit.title : hit.sessionId,
      snippet: typeof hit.snippet === 'string' ? hit.snippet.slice(0, 160) : '',
    });
    if (out.length >= RESULT_LIMIT) break;
  }
  return out;
}

export function fileLabel(path: string): string {
  const parts = String(path ?? '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || String(path ?? '');
}

/**
 * 当前任务最近改过的文件：取当前会话的 changedFiles，去重保序截前 HOME_RECENT_LIMIT 个。
 * activeSessionId 未命中（或未提供）时退回第一个有 changedFiles 的会话；没有则 []。
 */
export function recentChangedFiles(
  sessions: readonly CommandSession[],
  activeSessionId?: string,
): FileEntry[] {
  const list = sessions ?? [];
  const active = (activeSessionId ? list.find((session) => session?.id === activeSessionId) : undefined)
    ?? list.find((session) => (session?.changedFiles?.length ?? 0) > 0)
    ?? list[0];
  if (!active) return [];
  const out: FileEntry[] = [];
  const seen = new Set<string>();
  for (const raw of active.changedFiles ?? []) {
    if (typeof raw !== 'string') continue;
    const path = raw.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push({ path, label: fileLabel(path) });
    if (out.length >= HOME_RECENT_LIMIT) break;
  }
  return out;
}

/** 只接受工作区相对路径：绝对路径 / 盘符 / .. 段一律拒收。 */
export function normalizeWorkspaceFiles(raw: unknown, root?: string): FileEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: FileEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const path = item.trim();
    if (!path || path.length > 4096 || seen.has(path)) continue;
    if (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.split(/[\\/]/).includes('..')) continue;
    seen.add(path);
    out.push({ path, label: fileLabel(path), root });
    if (out.length >= 200) break;
  }
  return out;
}

export function sessionFileEntries(sessions: readonly CommandSession[]): FileEntry[] {
  const out: FileEntry[] = [];
  const seen = new Set<string>();
  for (const session of sessions ?? []) {
    const paths = [...(session?.changedFiles ?? []), ...(session?.files ?? [])];
    for (const raw of paths) {
      if (typeof raw !== 'string') continue;
      const path = raw.trim();
      if (!path || seen.has(path) || path.split(/[\\/]/).includes('..')) continue;
      seen.add(path);
      out.push({ path, label: fileLabel(path), root: session.workspaceRoot });
      if (out.length >= RESULT_LIMIT) break;
    }
  }
  return out;
}

export function historyKey(workspaceRoot?: string): string {
  const root = String(workspaceRoot ?? '').trim().slice(0, 200) || 'default';
  return `${HISTORY_PREFIX}${root}`;
}

function storage(): HistoryStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : (localStorage as HistoryStorage);
  } catch {
    return null;
  }
}

export function readHistory(key: string): HistoryEntry[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: HistoryEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      if (typeof record.id !== 'string' || typeof record.label !== 'string' || typeof record.query !== 'string') continue;
      const rawScope = record.scope;
      const scope: Scope = rawScope === 'actions' || rawScope === 'tasks' || rawScope === 'files' ? rawScope : 'all';
      out.push({
        id: record.id.slice(0, 200),
        label: record.label.slice(0, 200),
        query: record.query.slice(0, 200),
        scope,
      });
      if (out.length >= HISTORY_LIMIT) break;
    }
    return out;
  } catch {
    return [];
  }
}

function writeHistory(key: string, entries: readonly HistoryEntry[]): HistoryEntry[] {
  const store = storage();
  try {
    store?.setItem(key, JSON.stringify(entries.slice(0, HISTORY_LIMIT)));
  } catch {
    /* 隐私模式 / 配额满：保留内存结果，不打断命令执行 */
  }
  return entries.slice(0, HISTORY_LIMIT);
}

export function pushHistory(key: string, entry: HistoryEntry): HistoryEntry[] {
  const next = [entry, ...readHistory(key).filter((item) => item.id !== entry.id)];
  return writeHistory(key, next);
}

export function removeHistory(key: string, id: string): HistoryEntry[] {
  return writeHistory(key, readHistory(key).filter((item) => item.id !== id));
}

export function clearHistory(key: string): HistoryEntry[] {
  const store = storage();
  try {
    store?.removeItem(key);
  } catch {
    /* 同上：静默降级 */
  }
  return [];
}

/** CustomEvent 单一出口：静默失败（无人监听 / 极端环境）不阻断用户操作。 */
export function dispatchAcfEvent(name: string, detail: Record<string, unknown>): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  if (typeof CustomEvent === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  } catch {
    /* 事件不可用：调用方已有回调优先，此处不做二次通知 */
  }
}
