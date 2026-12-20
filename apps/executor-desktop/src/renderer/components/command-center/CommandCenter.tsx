import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, FileCode2, FileSearch, History as HistoryIcon, ListTodo, Search } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle, Kbd, cn } from '../../ui';
import { staticEntries } from './actions';
import {
  HOME_RECENT_LIMIT, RESULT_LIMIT, clearHistory, dispatchAcfEvent, historyKey, matchesQuery,
  pushHistory, readHistory, recentChangedFiles, removeHistory, scopeFromQuery, searchTranscript, sessionFileEntries,
} from './data';
import { EmptyState, PaletteGroup } from './PaletteRow';
import { openHistoryDeepLink } from './history-deep-link';
import {
  executionErrorSummary, normalizeExecutionHistory, searchExecutions, type ExecutionRecord,
} from './history-search';
import { tCC, type CCTextKey } from './texts';
import { useWorkspaceFiles } from './useWorkspaceFiles';
import type { CommandPaletteProps, FileEntry, HistoryEntry, PaletteEntry, Scope } from './types';

const SCOPES: readonly Scope[] = ['all', 'actions', 'tasks', 'files'];
const TAB_KEYS: Record<Scope, CCTextKey> = {
  all: 'cc.tab.all', actions: 'cc.tab.actions', tasks: 'cc.tab.tasks', files: 'cc.tab.files',
};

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
}: CommandPaletteProps): React.JSX.Element {
  const [rawQuery, setRawQuery] = useState('');
  const [activeScope, setActiveScope] = useState<Scope>('all');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [composing, setComposing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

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
    const focus = (): void => { inputRef.current?.focus(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus);
    else focus();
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
  const q = query.toLowerCase();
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
    const pool: FileEntry[] = sessionFiles.length > 0 ? sessionFiles : workspaceFiles;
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
  }
  if (q && (scope === 'all' || scope === 'tasks')) {
    for (const hit of searchTranscript(sessions, q)) {
      entries.push(wrap({
        id: `transcript:${hit.sessionId}`, group: 'transcript', scope: 'tasks',
        label: hit.title, detail: hit.snippet,
        keywords: `${hit.title} ${hit.snippet}`,
        icon: FileSearch,
        onSelect: () => dispatchAcfEvent('acf:focus-session', {
          sessionId: hit.sessionId, snippet: hit.snippet,
        }),
      }));
    }
  }

  const safeIdx = Math.min(selectedIdx, Math.max(0, entries.length - 1));
  const groupOrder: Array<{ group: PaletteEntry['group']; title: string }> = [
    { group: 'change', title: tCC('cc.group.recentChanges') },
    { group: 'task', title: tCC(isHome ? 'cc.group.recentTasks' : 'cc.group.tasks') },
    { group: 'file', title: tCC(isHome ? 'cc.group.recentFiles' : 'cc.group.files') },
    { group: 'execution', title: tCC('cc.group.executions') },
    { group: 'suggested', title: tCC('cc.group.suggested') },
    { group: 'nav', title: tCC('palette.navigation') },
    { group: 'panels', title: tCC('cc.group.panels') },
    { group: 'configure', title: tCC('cc.group.configure') },
    { group: 'transcript', title: tCC('cc.group.transcripts') },
  ];
  const groups = groupOrder
    .map(({ group, title }) => ({ title, items: entries.filter((entry) => entry.group === group) }))
    .filter(({ items }) => items.length > 0);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onOpenChange(false);
      return;
    }
    if (entries.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIdx((prev) => (prev + 1) % entries.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIdx((prev) => (prev - 1 + entries.length) % entries.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      entries[safeIdx]?.onSelect();
    }
  };

  const chooseScope = (next: Scope): void => {
    if (/^[>#@]/.test(rawQuery.trim())) setRawQuery(query);
    setActiveScope(next);
    setSelectedIdx(0);
    inputRef.current?.focus();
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
        className="acf-card-in top-[18%] translate-y-0 max-w-[560px] p-0 overflow-hidden rounded-2xl border border-border-default bg-elevated shadow-lg"
      >
        <DialogTitle className="sr-only">{tCC('palette.title')}</DialogTitle>
        <div
          role="tablist"
          aria-label={tCC('cc.tabs.aria')}
          className="flex items-center gap-1 border-b border-border-subtle px-2 py-1.5"
        >
          {SCOPES.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={activeScope === item}
              data-testid={`cc-tab-${item}`}
              onClick={() => chooseScope(item)}
              className={cn(
                'rounded-md px-2 py-1 text-ui-xs transition-colors cursor-pointer',
                activeScope === item
                  ? 'bg-accent-soft font-medium text-accent'
                  : 'text-fg-muted hover:bg-subtle/60 hover:text-fg-primary',
              )}
            >
              {tCC(TAB_KEYS[item])}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2.5 border-b border-border-subtle px-4 py-3">
          <Search className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={rawQuery}
            onChange={(event) => { setRawQuery(event.target.value); setSelectedIdx(0); }}
            onKeyDown={onKeyDown}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            placeholder={tCC('palette.placeholder')}
            aria-label={tCC('palette.title')}
            className="min-w-0 flex-1 bg-transparent text-ui-base text-fg-primary placeholder:text-fg-subtle focus:outline-none"
          />
          <Kbd className="text-ui-xs">Esc</Kbd>
        </div>
        {history.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border-subtle px-4 py-1.5">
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
        <div className="max-h-[340px] overflow-y-auto px-2 py-1.5">
          {entries.length === 0 ? (
            <EmptyState
              query={query}
              onClear={() => { setRawQuery(''); setActiveScope('all'); setSelectedIdx(0); inputRef.current?.focus(); }}
            />
          ) : groups.map(({ title, items }) => (
            <PaletteGroup
              key={title}
              title={title}
              items={items}
              selectedId={entries[safeIdx]?.id}
              onHover={(id) => setSelectedIdx(Math.max(0, entries.findIndex((entry) => entry.id === id)))}
            />
          ))}
        </div>
        <div className="flex items-center justify-between border-t border-border-subtle bg-app/50 px-4 py-2 text-ui-xs text-fg-subtle">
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
