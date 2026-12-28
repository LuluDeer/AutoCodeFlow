import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, FileCode2, FileSearch, History as HistoryIcon, ListTodo, Search } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle, Kbd, cn } from '../../ui';
import { staticEntries } from './actions';
import {
  HOME_RECENT_LIMIT, RESULT_LIMIT, buildTranscriptIndex, clearHistory, dispatchAcfEvent, historyKey,
  matchesQuery, mergeTranscriptHits, pushHistory, readHistory, recentChangedFiles, removeHistory,
  scopeFromQuery, searchTranscriptIndex, sessionFileEntries,
} from './data';
import type { TranscriptIndex } from './data';
import { EmptyState, PaletteGroup, TranscriptSearchNotice } from './PaletteRow';
import { openHistoryDeepLink } from './history-deep-link';
import {
  executionErrorSummary, normalizeExecutionHistory, searchExecutions, type ExecutionRecord,
} from './history-search';
import { tCC, type CCTextKey } from './texts';
import { useWorkspaceFiles } from './useWorkspaceFiles';
import type { CommandPaletteProps, FileEntry, HistoryEntry, PaletteEntry, Scope, TranscriptHit } from './types';
import { searchSessions } from '../../local-agent/api';
import { normalizeConversationFindQuery } from '../../local-agent/conversation/conversation-find-request';

const SCOPES: readonly Scope[] = ['all', 'actions', 'tasks', 'files'];
const TAB_KEYS: Record<Scope, CCTextKey> = {
  all: 'cc.tab.all', actions: 'cc.tab.actions', tasks: 'cc.tab.tasks', files: 'cc.tab.files',
};
const RESULTS_LISTBOX_ID = 'cc-results-listbox';

function paletteOptionId(id: string): string {
  return `cc-opt-${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/** 历史执行按需拉取：每次打开只拉一次；桥缺失/失败静默降级，不影响其它分组。 */
function useExecutionHistory(open: boolean): ExecutionRecord[] {
  const [executions, setExecutions] = useState<ExecutionRecord[]>([]);
  const loadedRef = useRef(false);
  useEffect(() => {
    if (!open) {
      loadedRef.current = false;
      return undefined;
    }
    const getHistory = window.electronAPI?.getHistory;
    if (typeof getHistory !== 'function' || loadedRef.current) return undefined;
    loadedRef.current = true;
    void Promise.resolve().then(getHistory).then((raw) => {
      setExecutions(normalizeExecutionHistory(raw));
    }).catch(() => {
      /* 历史桥不可用：保留空列表，其它分组照常工作 */
    });
    return undefined;
  }, [open]);
  return executions;
}

const SESSION_SEARCH_DEBOUNCE_MS = 200;
const SESSION_SEARCH_LIMIT = 20;

/** 桥返回命中：兼容 {ok,data} 信封与旧夹具的裸数组，字段按 api.ts 同口径收敛。 */
function projectSessionSearchHits(raw: unknown): TranscriptHit[] {
  if (!Array.isArray(raw)) return [];
  const hits: TranscriptHit[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim() : '';
    if (!sessionId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    hits.push({
      sessionId: sessionId.slice(0, 128),
      title: typeof record.title === 'string' && record.title ? record.title.slice(0, 256) : sessionId,
      snippet: typeof record.snippet === 'string' ? record.snippet.slice(0, 160) : '',
    });
    if (hits.length >= SESSION_SEARCH_LIMIT) break;
  }
  return hits;
}

/**
 * 正文真搜索：桥缺桥仍由本地检索兜底；桥 ok:false / 抛错必须让 UI 知道
 * （失败不写缓存，重试会真的重发）。直接读桥是因为 api.ts 薄封装把失败吞成 []。
 */
async function fetchSessionSearch(query: string): Promise<TranscriptHit[]> {
  const clean = query.trim();
  if (!clean || Array.from(clean).length > 200) return [];
  const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.searchSessions;
  if (typeof bridge !== 'function') return searchSessions(clean);
  const raw: unknown = await bridge(clean);
  if (Array.isArray(raw)) return projectSessionSearchHits(raw);
  if (raw && typeof raw === 'object' && (raw as { ok?: unknown }).ok === true) {
    return projectSessionSearchHits((raw as { data?: unknown }).data);
  }
  throw new Error('session_search_failed');
}

type SessionSearchStatus = 'idle' | 'loading' | 'success' | 'error';

/** 无命中/未激活时复用同一个空数组，避免每次渲染都让下游 memo（合并结果）失效。 */
const EMPTY_TRANSCRIPT_HITS: TranscriptHit[] = [];

interface SessionSearchSnapshot {
  query: string;
  hits: TranscriptHit[];
  status: Exclude<SessionSearchStatus, 'idle'>;
}

/**
 * 命令中心正文检索：200ms 防抖 + 序号守卫丢弃过期响应；成功按 query 缓存，
 * 失败不缓存并暴露重试。查询变化的首帧即视为 loading，不回显「无匹配结果」。
 */
export function useSessionSearch(open: boolean, query: string): {
  hits: TranscriptHit[];
  status: SessionSearchStatus;
  retry: () => void;
} {
  const [snapshot, setSnapshot] = useState<SessionSearchSnapshot>({
    query: '', hits: EMPTY_TRANSCRIPT_HITS, status: 'success',
  });
  const [retryNonce, setRetryNonce] = useState(0);
  const cacheRef = useRef(new Map<string, TranscriptHit[]>());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);
  const scheduledRef = useRef<{ query: string; retry: number } | null>(null);
  const retry = (): void => { setRetryNonce((value) => value + 1); };

  useEffect(() => {
    const clean = typeof query === 'string' ? query.trim() : '';
    if (!open || !clean) {
      seqRef.current += 1;
      scheduledRef.current = null;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setSnapshot({ query: '', hits: EMPTY_TRANSCRIPT_HITS, status: 'success' });
      return undefined;
    }
    const cached = cacheRef.current.get(clean);
    if (cached !== undefined) {
      seqRef.current += 1;
      scheduledRef.current = { query: clean, retry: retryNonce };
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setSnapshot({ query: clean, hits: cached, status: 'success' });
      return undefined;
    }
    // 同一 query + 重试代次已经排过队：重复渲染不得重发，也不得取消在途防抖。
    const scheduled = scheduledRef.current;
    if (scheduled && scheduled.query === clean && scheduled.retry === retryNonce) {
      return undefined;
    }
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    scheduledRef.current = { query: clean, retry: retryNonce };
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    setSnapshot({ query: clean, hits: [], status: 'loading' });
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void fetchSessionSearch(clean)
        .then((remote) => {
          if (seqRef.current !== seq) return;
          cacheRef.current.set(clean, remote);
          setSnapshot({ query: clean, hits: remote, status: 'success' });
        })
        .catch(() => {
          if (seqRef.current !== seq) return;
          setSnapshot({ query: clean, hits: [], status: 'error' });
        });
    }, SESSION_SEARCH_DEBOUNCE_MS);
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open, query, retryNonce]);

  const clean = typeof query === 'string' ? query.trim() : '';
  const active = open && Boolean(clean);
  const current = active && snapshot.query === clean;
  return {
    hits: current ? snapshot.hits : EMPTY_TRANSCRIPT_HITS,
    status: !active ? 'idle' : current ? snapshot.status : 'loading',
    retry,
  };
}

/** R33：本地正文检索防抖窗口（ms）。R32 已把索引预建一次，但每次按键仍扫全量索引。 */
export const LOCAL_TRANSCRIPT_DEBOUNCE_MS = 120;
const LOCAL_TRANSCRIPT_CACHE_LIMIT = 24;

interface LocalTranscriptSnapshot {
  query: string;
  hits: TranscriptHit[];
}

/**
 * R33：本地正文检索「防抖 + 命中缓存」。
 * · 输入后 120ms 内不扫描索引；连续键入只在停下的最后一次 query 上扫一遍（过期定时器被清理）；
 * · 同一 index 下按 query 缓存命中（LRU 上限 24），删字/重试/重渲染不重扫；
 * · 结果带 query 标识，旧 query 的命中不会冒充新 query（过期结果丢弃）；
 * · sessions 变化（新 index 引用）即整体失效，不会回放旧索引的命中。
 */
export function useLocalTranscriptSearch(
  open: boolean,
  query: string,
  index: TranscriptIndex,
): TranscriptHit[] {
  const clean = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const active = open && clean !== '';
  const [snapshot, setSnapshot] = useState<LocalTranscriptSnapshot>({
    query: '', hits: EMPTY_TRANSCRIPT_HITS,
  });
  const cacheRef = useRef<{ index: TranscriptIndex; entries: Map<string, TranscriptHit[]> }>({
    index, entries: new Map(),
  });
  if (cacheRef.current.index !== index) {
    // sessions 变化 → 旧索引下的命中全部作废。
    cacheRef.current = { index, entries: new Map() };
  }
  useEffect(() => {
    if (!active) return undefined;
    const cache = cacheRef.current.entries;
    const cached = cache.get(clean);
    if (cached !== undefined) {
      setSnapshot((prev) => (prev.query === clean ? prev : { query: clean, hits: cached }));
      return undefined;
    }
    const timer = setTimeout(() => {
      const hits = searchTranscriptIndex(index, clean);
      const entries = cacheRef.current.entries;
      entries.set(clean, hits);
      while (entries.size > LOCAL_TRANSCRIPT_CACHE_LIMIT) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      setSnapshot({ query: clean, hits });
    }, LOCAL_TRANSCRIPT_DEBOUNCE_MS);
    return () => { clearTimeout(timer); };
  }, [active, clean, index]);
  if (!active || snapshot.query !== clean) return EMPTY_TRANSCRIPT_HITS;
  return snapshot.hits;
}

/** 结果区渲染：正文检索状态行 + 工作区文件失败提示 + 空态/分组，移出主组件控制函数体量。 */
function renderCommandResults({
  transcriptActive,
  transcriptStatus,
  transcriptRetry,
  workspaceFilesFailed,
  entries,
  groups,
  selectedId,
  emptyQuery,
  onClearEmpty,
  onHover,
}: {
  transcriptActive: boolean;
  transcriptStatus: SessionSearchStatus;
  transcriptRetry: () => void;
  workspaceFilesFailed: boolean;
  entries: readonly PaletteEntry[];
  groups: ReadonlyArray<{ title: string; items: readonly PaletteEntry[] }>;
  selectedId?: string;
  emptyQuery: string;
  onClearEmpty: () => void;
  onHover: (id: string) => void;
}): React.JSX.Element {
  const transcriptNotice = transcriptActive
    && (transcriptStatus === 'loading' || transcriptStatus === 'error');
  return (
    <>
      {transcriptNotice ? (
        <TranscriptSearchNotice
          status={transcriptStatus === 'loading' ? 'loading' : 'error'}
          onRetry={transcriptRetry}
        />
      ) : null}
      {workspaceFilesFailed ? (
        <div
          role="status"
          data-testid="cc-workspace-files-error"
          className="px-3 py-2 text-ui-xs text-fg-muted"
        >
          {tCC('cc.files.error')}
        </div>
      ) : null}
      {entries.length === 0 ? (
        transcriptNotice ? null : <EmptyState query={emptyQuery} onClear={onClearEmpty} />
      ) : groups.map(({ title, items }) => (
        <PaletteGroup
          key={title}
          title={title}
          items={items}
          selectedId={selectedId}
          onHover={onHover}
        />
      ))}
    </>
  );
}

export default function CommandCenter({
  open,
  onOpenChange,
  activeTab,
  themeMode,
  onSelectTab,
  onNewWorkbenchSession,
  onCycleTheme,
  onToggleSidebar,
  sessions = [],
  onOpenSession,
  onOpenFile,
  extraActions,
  resolveIntentEntries,
  renderBelowInput,
}: CommandPaletteProps): React.JSX.Element { // ALLOW: 命令面板检索分组、键盘导航与滚动定位集中在本组件，拆分属独立重构任务。
  const [rawQuery, setRawQuery] = useState('');
  const [activeScope, setActiveScope] = useState<Scope>('all');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [composing, setComposing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const workspaceRoot = useMemo(
    () => (sessions.find((session) => session?.workspaceRoot)?.workspaceRoot ?? ''),
    [sessions],
  );
  const key = useMemo(() => historyKey(workspaceRoot), [workspaceRoot]);
  const [history, setHistory] = useState<HistoryEntry[]>(() => readHistory(key));
  const executions = useExecutionHistory(open);
  const workspaceFiles = useWorkspaceFiles(sessions, open);
  const sessionFiles = useMemo(() => sessionFileEntries(sessions), [sessions]);

  const { scope: prefixScope, query } = scopeFromQuery(rawQuery);
  const transcriptSearch = useSessionSearch(open, query);
  const remoteHits = transcriptSearch.hits;
  const q = query.toLowerCase();
  // R32：会话变化时一次性建好小写正文索引（collectText + toLowerCase 只跑一次），
  // 每次按键只做 includes 匹配；命中与合并结果按依赖 memo，渲染间引用稳定。
  // R33：本地命中扫描再按 120ms 防抖 + query 级缓存（useLocalTranscriptSearch），
  // 连续键入不再每键全索引扫描；远端 200ms 防抖与键盘导航不变。
  const transcriptIndex = useMemo(() => buildTranscriptIndex(sessions), [sessions]);
  const localTranscriptHits = useLocalTranscriptSearch(open, query, transcriptIndex);
  const transcriptHits = useMemo(
    () => (q ? mergeTranscriptHits(remoteHits, localTranscriptHits) : []),
    [q, remoteHits, localTranscriptHits],
  );
  const scope: Scope = prefixScope === 'all' ? activeScope : prefixScope;
  const isHome = rawQuery.trim() === '' && scope === 'all';
  const activeSessionId = useMemo(() => {
    try {
      return window.sessionStorage?.getItem('localwb.v1.selected') || undefined;
    } catch {
      return undefined;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    setRawQuery('');
    setActiveScope('all');
    setSelectedIdx(0);
    setComposing(false);
    setHistory(readHistory(key));
    return undefined;
  }, [open, key]);

  const openSession = (id: string): void => {
    if (typeof onOpenSession === 'function') onOpenSession(id);
    else dispatchAcfEvent('acf:focus-session', { sessionId: id });
  };
  const openFile = (path: string): void => {
    if (typeof onOpenFile === 'function') onOpenFile(path);
    else dispatchAcfEvent('acf:open-workspace-file', { path });
  };

  /** 统一收口：记录历史 → 关闭面板 → 真正执行（静态项不自行关闭，避免双关）。 */
  const wrap = (entry: PaletteEntry): PaletteEntry => ({
    ...entry,
    onSelect: () => {
      setHistory(pushHistory(key, { id: entry.id, label: entry.label, query: rawQuery, scope }));
      onOpenChange(false);
      entry.onSelect();
    },
  });

  const entries: PaletteEntry[] = [];
  if (q && (scope === 'all' || scope === 'actions') && typeof resolveIntentEntries === 'function') {
    for (const intentEntry of resolveIntentEntries(query)) {
      entries.push(wrap(intentEntry));
    }
  }
  if (isHome) {
    for (const change of recentChangedFiles(sessions, activeSessionId)) {
      entries.push(wrap({
        id: `change:${change.path}`, group: 'change', scope: 'files',
        label: change.label, detail: change.path,
        keywords: `${change.label} ${change.path}`,
        icon: FileCode2,
        onSelect: () => openFile(change.path),
      }));
    }
  }
  if (scope === 'all' || scope === 'tasks') {
    const tasks = sessions
      .filter((session) => matchesQuery(session.title || session.id, `${session.id} ${session.status ?? ''}`, q))
      .slice(0, isHome ? HOME_RECENT_LIMIT : RESULT_LIMIT);
    for (const session of tasks) {
      entries.push(wrap({
        id: `task:${session.id}`, group: 'task', scope: 'tasks',
        label: session.title || session.id,
        detail: session.status ? tCC('cc.task.status', session.status) : undefined,
        keywords: `${session.title} ${session.id} ${session.status ?? ''}`,
        icon: ListTodo,
        onSelect: () => openSession(session.id),
      }));
    }
  }
  if (scope === 'all' || scope === 'files') {
    const pool: FileEntry[] = sessionFiles.length > 0 ? sessionFiles : workspaceFiles.files;
    const files = pool.filter((file) => matchesQuery(file.label, file.path, q))
      .slice(0, isHome ? HOME_RECENT_LIMIT : RESULT_LIMIT);
    for (const file of files) {
      entries.push(wrap({
        id: `file:${file.path}`, group: 'file', scope: 'files',
        label: file.label, detail: file.path,
        keywords: `${file.label} ${file.path}`,
        icon: FileCode2,
        onSelect: () => openFile(file.path),
      }));
    }
  }
  if (q && scope === 'all') {
    for (const execution of searchExecutions(executions, q)) {
      const error = executionErrorSummary(execution.errorMessage);
      entries.push(wrap({
        id: `execution:${execution.executionId}`, group: 'execution', scope: 'tasks',
        label: execution.taskName,
        detail: [
          tCC('cc.execution.status', execution.status), execution.executionId, error,
        ].filter(Boolean).join(' · '),
        keywords: [
          execution.taskName, execution.taskId, execution.executionId, execution.errorMessage ?? '',
        ].join(' '),
        icon: HistoryIcon,
        onSelect: () => openHistoryDeepLink(execution.executionId),
      }));
    }
  }
  if (scope === 'all' || scope === 'actions') {
    const statics = staticEntries({
      activeTab, themeMode, onSelectTab, onNewWorkbenchSession, onCycleTheme, onToggleSidebar,
    }).filter((entry) => matchesQuery(entry.label, entry.keywords, q)).map(wrap);
    entries.push(...statics);
    if (Array.isArray(extraActions) && extraActions.length > 0) {
      const extras = extraActions
        .filter((entry) => matchesQuery(entry.label, entry.keywords, q))
        .map(wrap);
      entries.push(...extras);
    }
  }
  if (q && (scope === 'all' || scope === 'tasks')) {
    const transcriptQuery = normalizeConversationFindQuery(query);
    for (const hit of transcriptHits) {
      entries.push(wrap({
        id: `transcript:${hit.sessionId}`, group: 'transcript', scope: 'tasks',
        label: hit.title, detail: hit.snippet,
        detailQuery: query,
        keywords: `${hit.title} ${hit.snippet}`,
        icon: FileSearch,
        onSelect: () => dispatchAcfEvent('acf:focus-session', {
          sessionId: hit.sessionId, snippet: hit.snippet, query: transcriptQuery,
        }),
      }));
    }
  }

  const groupOrder: Array<{ group: PaletteEntry['group']; title: string }> = [
    { group: 'change', title: tCC('cc.group.recentChanges') },
    { group: 'task', title: tCC(isHome ? 'cc.group.recentTasks' : 'cc.group.tasks') },
    { group: 'file', title: tCC(isHome ? 'cc.group.recentFiles' : 'cc.group.files') },
    { group: 'execution', title: tCC('cc.group.executions') },
    { group: 'suggested', title: tCC('cc.group.suggested') },
    { group: 'action', title: tCC('palette.quickActions') },
    { group: 'nav', title: tCC('palette.navigation') },
    { group: 'panels', title: tCC('cc.group.panels') },
    { group: 'configure', title: tCC('cc.group.configure') },
    { group: 'transcript', title: tCC('cc.group.transcripts') },
  ];
  const groups = groupOrder
    .map(({ group, title }) => ({ title, items: entries.filter((entry) => entry.group === group) }))
    .filter(({ items }) => items.length > 0);
  const orderedEntries = groups.flatMap((group) => group.items);
  const safeIdx = Math.min(selectedIdx, Math.max(0, orderedEntries.length - 1));
  const selectedId = orderedEntries[safeIdx]?.id;

  useEffect(() => {
    if (!open || !selectedId) return;
    const container = resultsRef.current;
    if (!container || typeof container.querySelector !== 'function') return;
    const activeOption = container.querySelector<HTMLElement>('[data-selected="true"]');
    if (activeOption && typeof activeOption.scrollIntoView === 'function') {
      activeOption.scrollIntoView({ block: 'nearest' });
    }
  }, [open, selectedId]);

  // Newly expanded suggestions or a shorter window can shrink the list without changing selection.
  const listObserver = useRef<ResizeObserver | null>(null);
  const attachResults = useCallback((list: HTMLDivElement | null) => {
    listObserver.current?.disconnect();
    resultsRef.current = list;
    if (!list || typeof ResizeObserver === 'undefined') return;
    listObserver.current = new ResizeObserver(() => {
      list.querySelector('[data-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
    });
    listObserver.current.observe(list);
  }, []);

  const chooseScope = (next: Scope): void => {
    if (/^[>#@]/.test(rawQuery.trim())) setRawQuery(query);
    setActiveScope(next);
    setSelectedIdx(0);
    inputRef.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onOpenChange(false);
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const idx = SCOPES.indexOf(scope);
      const delta = event.shiftKey ? -1 : 1;
      const nextScope = SCOPES[(idx + delta + SCOPES.length) % SCOPES.length] ?? 'all';
      chooseScope(nextScope);
      return;
    }
    if (orderedEntries.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIdx((prev) => (prev + 1) % orderedEntries.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIdx((prev) => (prev - 1 + orderedEntries.length) % orderedEntries.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setSelectedIdx(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setSelectedIdx(orderedEntries.length - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      orderedEntries[safeIdx]?.onSelect();
    }
  };

  const restoreHistory = (item: HistoryEntry): void => {
    setRawQuery(item.query);
    setActiveScope(item.scope);
    setSelectedIdx(0);
    inputRef.current?.focus();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        onOpenAutoFocus={(event) => {
          // The keyboard shortcut has no Radix Trigger. Remember the actual focused control.
          const opener = document.activeElement;
          openerRef.current = opener instanceof HTMLElement ? opener : null;
          event.preventDefault();
          inputRef.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const opener = openerRef.current;
          openerRef.current = null;
          // A command may already have moved focus to a different page or dialog.
          if (document.activeElement === document.body && opener?.isConnected) {
            opener.focus({ preventScroll: true });
          }
        }}
        className="acf-card-in top-[clamp(12px,50dvh_-_255px,18dvh)] translate-y-0 flex max-h-[min(510px,100dvh_-_24px)] w-[calc(100%_-_24px)] max-w-[560px] flex-col p-0 overflow-hidden rounded-2xl border border-border-default bg-elevated shadow-lg"
      >
        <DialogTitle className="sr-only">{tCC('palette.title')}</DialogTitle>
        <div
          role="tablist"
          aria-label={tCC('cc.tabs.aria')}
          className="flex shrink-0 items-center gap-1 border-b border-border-subtle px-2 py-1.5"
        >
          {SCOPES.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={scope === item}
              data-testid={`cc-tab-${item}`}
              onClick={() => chooseScope(item)}
              className={cn(
                'min-h-[28px] rounded-md px-3 py-1 text-ui-sm transition-colors cursor-pointer',
                scope === item
                  ? 'bg-accent-soft font-medium text-accent'
                  : 'text-fg-muted hover:bg-subtle/60 hover:text-fg-primary',
              )}
            >
              {tCC(TAB_KEYS[item])}
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-2.5 border-b border-border-subtle px-4 py-2.5">
          <Search className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={RESULTS_LISTBOX_ID}
            aria-activedescendant={selectedId ? paletteOptionId(selectedId) : undefined}
            value={rawQuery}
            onChange={(event) => { setRawQuery(event.target.value); setSelectedIdx(0); }}
            onKeyDown={onKeyDown}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            placeholder={tCC('palette.placeholder')}
            aria-label={tCC('palette.title')}
            className="min-h-[26px] min-w-0 flex-1 rounded-sm bg-transparent px-1 text-ui-base text-fg-primary placeholder:text-fg-muted focus-visible:outline-none"
          />
          <button type="button" className="min-h-[28px] cursor-pointer rounded-sm px-1 hover:bg-subtle" onClick={() => onOpenChange(false)}>
            <Kbd className="text-ui-xs">Esc</Kbd>
          </button>
        </div>
        {typeof renderBelowInput === 'function'
          ? renderBelowInput({ query, closePalette: () => onOpenChange(false) })
          : null}
        {history.length > 0 ? (
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto overscroll-contain whitespace-nowrap border-b border-border-subtle px-4 py-1.5 [&>*]:shrink-0">
            <span className="text-ui-xs text-fg-subtle">{tCC('cc.history.label')}</span>
            {history.map((item) => (
              <span key={item.id} className="inline-flex items-center rounded-md border border-border-subtle bg-subtle/60">
                <button
                  type="button"
                  data-testid={`cc-history-${item.id}`}
                  onClick={() => restoreHistory(item)}
                  className="max-w-[180px] truncate px-1.5 py-0.5 text-ui-xs text-accent cursor-pointer"
                >
                  {item.label}
                </button>
                <button
                  type="button"
                  aria-label={tCC('cc.history.remove')}
                  onClick={() => setHistory(removeHistory(key, item.id))}
                  className="px-1 text-ui-xs text-fg-subtle hover:text-fg-primary cursor-pointer"
                >
                  ×
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={() => setHistory(clearHistory(key))}
              className="text-ui-xs text-fg-muted hover:text-fg-primary cursor-pointer"
            >
              {tCC('cc.history.clear')}
            </button>
          </div>
        ) : null}
        <div
          ref={attachResults}
          id={RESULTS_LISTBOX_ID}
          role="listbox"
          aria-label={tCC('palette.title')}
          className="min-h-0 max-h-[360px] overflow-y-auto overscroll-contain px-2 py-1.5"
        >
          {renderCommandResults({
            transcriptActive: Boolean(q) && (scope === 'all' || scope === 'tasks'),
            transcriptStatus: transcriptSearch.status,
            transcriptRetry: transcriptSearch.retry,
            workspaceFilesFailed: workspaceFiles.error && sessionFiles.length === 0
              && (scope === 'all' || scope === 'files'),
            entries: orderedEntries,
            groups,
            selectedId,
            emptyQuery: query,
            onClearEmpty: () => { setRawQuery(''); setActiveScope('all'); setSelectedIdx(0); inputRef.current?.focus(); },
            onHover: (id) => setSelectedIdx(Math.max(0, orderedEntries.findIndex((entry) => entry.id === id))),
          })}
        </div>
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle bg-app/50 px-4 py-2 text-ui-xs text-fg-muted">
          <span className="inline-flex items-center gap-1.5">
            <CornerDownLeft className="size-3" aria-hidden="true" />
            {tCC('palette.footerHint')}
          </span>
          <span className="hidden sm:inline text-ui-xs text-fg-subtle">{tCC('cc.hint.prefix')}</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
