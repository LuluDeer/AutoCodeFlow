/**
 * 命令面板键盘导航与四路并行实体检索 hooks。
 *
 * 从 CommandPalette.tsx 外提，保持防抖请求序号守卫、组间 Tab 跳转、
 * 行内动作方向键漫游与 IME 组合态保护 100% 等价。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, KeyboardEvent as ReactKeyboardEvent, MutableRefObject, SetStateAction } from 'react';
import { tasksApi } from '../../api/tasks';
import { executorsApi } from '../../api/executors';
import { applicationsApi } from '../../api/applications';
import { IDLE_RESULTS, LOADING_RESULTS, type EntityKind, type PaletteItem, type SearchResults, type StaticAction } from '../palette-sections';
import { dispatchWorkspaceSearch } from '../palette-workspace-sources';
import { hasFacetToken, type FacetedSearchItem } from '../CommandPaletteFacetBar';
import { shouldRequery } from '../command-palette-freshness';
import { computeNextGroupIndex, type PaletteRecentEntry } from './palette-highlight';
import type { FlatEntry, WorkspaceCommand } from './PaletteSpecialBlocks';

export interface PaletteEntitySearchOptions {
  debouncedKeyword: string;
  retryToken: number;
  taskPageSize: number;
  executionPageSize: number;
  sessionTitlesRef: MutableRefObject<Promise<Map<string, string>> | null>;
}

interface PaletteSearchCacheEntry {
  at: number;
  results: SearchResults;
  totals: { task: number; execution: number };
}

/** 面板搜索缓存条目上限（超出按插入顺序淘汰最旧的关键词）。 */
const PALETTE_SEARCH_CACHE_MAX_ENTRIES = 20;

export function usePaletteEntitySearch({
  debouncedKeyword,
  retryToken,
  taskPageSize,
  executionPageSize,
  sessionTitlesRef,
}: PaletteEntitySearchOptions) {
  const [totals, setTotals] = useState<{ task: number; execution: number }>({ task: 0, execution: 0 });
  const [results, setResults] = useState<SearchResults>(IDLE_RESULTS);
  const seqRef = useRef(0);
  const cacheRef = useRef(new Map<string, PaletteSearchCacheEntry>());
  const lastRetryRef = useRef(retryToken);
  const resultsRef = useRef(results);
  resultsRef.current = results;
  const totalsRef = useRef(totals);
  totalsRef.current = totals;

  const resetEntitySearch = useCallback(() => {
    seqRef.current += 1;
    setResults(IDLE_RESULTS);
  }, []);

  useEffect(() => {
    const kw = debouncedKeyword.trim();
    if (!kw || hasFacetToken(kw)) {
      seqRef.current += 1;
      setResults(IDLE_RESULTS);
      return;
    }

    // R90-D3：fresh/keep 新鲜窗口（R16 范式）。retryToken 变化 = 强制重查，绕过 fresh 复用。
    const force = lastRetryRef.current !== retryToken;
    lastRetryRef.current = retryToken;
    const hit = cacheRef.current.get(kw);
    const verdict = shouldRequery(hit ? hit.at : null, Date.now());
    if (verdict === 'fresh' && !force && hit) {
      seqRef.current += 1;
      setResults(hit.results);
      setTotals(hit.totals);
      return;
    }

    const seq = ++seqRef.current;
    const keepStale = verdict === 'requery' && !force;
    const run = {
      results: keepStale ? resultsRef.current : LOADING_RESULTS,
      totals: keepStale ? totalsRef.current : { task: 0, execution: 0 },
    };
    const entry: PaletteSearchCacheEntry = { at: Date.now(), results: run.results, totals: run.totals };
    cacheRef.current.delete(kw);
    cacheRef.current.set(kw, entry);
    while (cacheRef.current.size > PALETTE_SEARCH_CACHE_MAX_ENTRIES) {
      const oldest = cacheRef.current.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      cacheRef.current.delete(oldest);
    }
    if (!keepStale) setResults(LOADING_RESULTS);

    const alive = () => seqRef.current === seq;
    const applyResults = (next: SearchResults) => {
      run.results = next;
      entry.results = next;
      entry.at = Date.now();
      setResults(next);
    };
    const applyTotals = (next: { task: number; execution: number }) => {
      run.totals = next;
      entry.totals = next;
      entry.at = Date.now();
      setTotals(next);
    };
    const setResultsForDispatch: Dispatch<SetStateAction<SearchResults>> = (action) => {
      const next =
        typeof action === 'function'
          ? (action as (prev: SearchResults) => SearchResults)(run.results)
          : action;
      applyResults(next);
    };
    const runIfAlive = (fn: () => void) => {
      if (alive()) fn();
    };
    const controller = new AbortController();

    dispatchWorkspaceSearch({ kw, signal: controller.signal, alive, sessionTitlesRef, setResults: setResultsForDispatch });

    tasksApi
      .list({ page: 1, pageSize: taskPageSize, q: kw })
      .then((page) => runIfAlive(() => {
        const items = page.items ?? [];
        applyTotals({ ...run.totals, task: page.total ?? items.length });
        applyResults({ ...run.results, task: { status: 'ok', items } });
      }))
      .catch(() => runIfAlive(() => {
        applyResults({ ...run.results, task: { status: 'error', items: [] } });
      }));

    executorsApi
      .list()
      .then((items) => runIfAlive(() => {
        applyResults({ ...run.results, executor: { status: 'ok', items: items ?? [] } });
      }))
      .catch(() => runIfAlive(() => {
        applyResults({ ...run.results, executor: { status: 'error', items: [] } });
      }));

    applicationsApi
      .list()
      .then((items) => runIfAlive(() => {
        applyResults({ ...run.results, application: { status: 'ok', items: items ?? [] } });
      }))
      .catch(() => runIfAlive(() => {
        applyResults({ ...run.results, application: { status: 'error', items: [] } });
      }));

    tasksApi
      .allExecutions({ page: 1, pageSize: executionPageSize, taskName: kw })
      .then((page) => runIfAlive(() => {
        const items = page.items ?? [];
        applyTotals({ ...run.totals, execution: page.total ?? items.length });
        applyResults({ ...run.results, execution: { status: 'ok', items } });
      }))
      .catch(() => runIfAlive(() => {
        applyResults({ ...run.results, execution: { status: 'error', items: [] } });
      }));

    return () => controller.abort();
  }, [debouncedKeyword, retryToken, taskPageSize, executionPageSize, sessionTitlesRef]);

  return { results, totals, resetEntitySearch };
}

export interface PaletteKeyboardOptions {
  flatItems: FlatEntry[];
  groupStarts: number[];
  safeActiveIndex: number;
  setActiveIndex: Dispatch<SetStateAction<number>>;
  listRef: MutableRefObject<HTMLDivElement | null>;
  focusSearchInput: () => void;
  onOpenChange: (open: boolean) => void;
  openFacetedItem: (item: FacetedSearchItem) => void;
  openRecent: (entry: PaletteRecentEntry) => void;
  runWorkspaceCommand: (cmd: WorkspaceCommand) => void;
  runStaticAction: (action: StaticAction, kind?: EntityKind) => void;
  go: (kind: EntityKind, item: PaletteItem) => void;
}

export function usePaletteKeyboard({
  flatItems,
  groupStarts,
  safeActiveIndex,
  setActiveIndex,
  listRef,
  focusSearchInput,
  onOpenChange,
  openFacetedItem,
  openRecent,
  runWorkspaceCommand,
  runStaticAction,
  go,
}: PaletteKeyboardOptions) {
  const stepIndex = useCallback(
    (delta: number) => {
      const len = flatItems.length;
      if (len > 0) setActiveIndex((i) => (i + delta + len) % len);
    },
    [flatItems.length, setActiveIndex],
  );

  const jumpGroup = useCallback(
    (shiftKey: boolean) => {
      const direction = shiftKey ? -1 : 1;
      setActiveIndex((current) => computeNextGroupIndex(groupStarts, current, direction));
    },
    [groupStarts, setActiveIndex],
  );

  const activateEntry = useCallback(
    (entry: FlatEntry) => {
      if (entry.faceted) return openFacetedItem(entry.faceted);
      if (entry.recent) return openRecent(entry.recent);
      if (entry.workspace) return runWorkspaceCommand(entry.workspace);
      if (entry.action && (entry.kind === 'action' || entry.kind === 'page')) {
        return runStaticAction(entry.action, entry.kind);
      }
      if (entry.kind !== 'recent' && entry.kind !== 'workspace' && entry.kind !== 'faceted') {
        go(entry.kind, entry.item);
      }
    },
    [go, openFacetedItem, openRecent, runStaticAction, runWorkspaceCommand],
  );

  const onInlineActionKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>) => {
      const stopAndPrevent = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      const moveRowAndReturnFocus = (delta: number) => {
        stopAndPrevent();
        stepIndex(delta);
        focusSearchInput();
      };
      const handlers: Record<string, () => void> = {
        ArrowLeft: () => {
          stopAndPrevent();
          focusSearchInput();
        },
        Backspace: () => {
          stopAndPrevent();
          focusSearchInput();
        },
        ArrowRight: () => {
          stopAndPrevent();
          const buttons = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
          );
          if (buttons.length === 0) return;
          const currentIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % buttons.length : 0;
          buttons[nextIdx].focus();
        },
        ArrowDown: () => moveRowAndReturnFocus(1),
        ArrowUp: () => moveRowAndReturnFocus(-1),
        Tab: () => {
          if (groupStarts.length <= 1) return;
          stopAndPrevent();
          jumpGroup(e.shiftKey);
          focusSearchInput();
        },
        Escape: () => {
          stopAndPrevent();
          onOpenChange(false);
        },
      };
      const handler = handlers[e.key];
      if (handler) handler();
    },
    [focusSearchInput, groupStarts.length, jumpGroup, onOpenChange, stepIndex],
  );

  const onInputKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement>) => {
      // 选词期间方向键、回车和 Esc 属于输入法，不应切换/执行命令或关闭弹窗。
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
        e.stopPropagation();
        return;
      }
      const handlers: Record<string, () => void> = {
        ArrowDown: () => {
          e.preventDefault();
          stepIndex(1);
        },
        ArrowUp: () => {
          e.preventDefault();
          stepIndex(-1);
        },
        Tab: () => {
          if (groupStarts.length <= 1) return;
          e.preventDefault();
          jumpGroup(e.shiftKey);
        },
        ArrowRight: () => {
          const inputEl = e.currentTarget;
          const start = inputEl.selectionStart;
          const atEnd = start === null || (start === inputEl.selectionEnd && start >= inputEl.value.length);
          if (!atEnd || !listRef.current) return;
          const btn = listRef.current.querySelector<HTMLButtonElement>(
            `[data-palette-index="${safeActiveIndex}"] button:not(:disabled)`,
          );
          if (btn) {
            e.preventDefault();
            btn.focus();
          }
        },
        Enter: () => {
          e.preventDefault();
          const entry = flatItems[safeActiveIndex];
          if (entry) activateEntry(entry);
        },
        Escape: () => {
          onOpenChange(false);
        },
      };
      const handler = handlers[e.key];
      if (handler) handler();
    },
    [activateEntry, flatItems, groupStarts.length, jumpGroup, listRef, onOpenChange, safeActiveIndex, stepIndex],
  );

  return { onInlineActionKeyDown, onInputKeyDown };
}
