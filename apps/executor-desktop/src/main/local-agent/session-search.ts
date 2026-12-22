/**
 * 命令中心正文检索的纯函数（只读，无 Electron/副作用）。
 * service.ts 只负责取完整会话并调用这里；preload 再做第二道白名单投影。
 */
import type { LocalSession } from './types';

type SearchableSession = Pick<LocalSession, 'id' | 'title' | 'goal' | 'steps'> & { deletedAt?: string };

export interface LocalSessionSearchHit {
  sessionId: string;
  title: string;
  snippet: string;
}

const SEARCH_QUERY_MAX = 200;
const SEARCH_HIT_LIMIT = 20;
const SEARCH_SNIPPET_MAX = 160;

export function normalizeSearchQuery(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim();
  return clean && Array.from(clean).length <= SEARCH_QUERY_MAX ? clean : '';
}

function sanitizeSearchSnippet(text: string, query: string): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ');
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  const start = idx < 0 ? 0 : Math.max(0, idx - 48);
  const end = idx < 0 ? SEARCH_SNIPPET_MAX : Math.min(clean.length, idx + query.length + 80);
  let snippet = `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
  snippet = snippet
    .replace(/(sk-|ghp_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{8,}/gi, '[redacted]')
    .replace(/\b(api[_-]?key|token|secret|password|authorization|credential)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/[A-Za-z]:\\[^\s,;]+|\/[A-Za-z0-9._~@%+-]+(?:\/[A-Za-z0-9._~@%+-]+)+/g, '[path]');
  const chars = Array.from(snippet);
  return chars.length > SEARCH_SNIPPET_MAX ? `${chars.slice(0, SEARCH_SNIPPET_MAX - 1).join('')}…` : snippet;
}

function searchSessionHit(session: SearchableSession, needle: string): LocalSessionSearchHit | null {
  const candidates: string[] = [];
  for (const extra of [session.goal, session.title]) {
    if (typeof extra === 'string' && extra.trim()) candidates.push(extra);
  }
  for (const step of Array.isArray(session.steps) ? session.steps : []) {
    if (!step) continue;
    for (const text of [step.summary, step.detail]) {
      if (typeof text === 'string' && text.trim()) candidates.push(text);
    }
  }
  const hit = candidates.find((line) => line.toLowerCase().includes(needle));
  if (!hit) return null;
  return {
    sessionId: session.id,
    title: session.title || session.id,
    snippet: sanitizeSearchSnippet(hit, needle),
  };
}

/** 顺序扫描 = 并发上限 1；单会话异常静默跳过，到点即返回已收集结果。 */
export function searchSessionList(
  sessions: readonly SearchableSession[],
  query: string,
  deadline: number,
): LocalSessionSearchHit[] {
  const needle = query.toLowerCase();
  const hits: LocalSessionSearchHit[] = [];
  for (const session of sessions ?? []) {
    if (Date.now() > deadline || hits.length >= SEARCH_HIT_LIMIT) break;
    try {
      if (!session || typeof session.id !== 'string' || session.deletedAt) continue;
      const hit = searchSessionHit(session, needle);
      if (hit) hits.push(hit);
    } catch {
      // 单条脏数据不影响其它命中。
    }
  }
  return hits;
}

/** 只读搜索硬超时：到点立即返回 fallback，不让坏会话文件拖垮命令中心。 */
export function withDeadline<T>(task: Promise<T>, deadline: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), Math.max(1, deadline - Date.now()));
  });
  const settled = task.then(
    (value) => { if (timer) clearTimeout(timer); return value; },
    () => { if (timer) clearTimeout(timer); return fallback; },
  );
  return Promise.race([settled, timeout]);
}
