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
import { computeNextGroupIndex, type PaletteRecentEntry } from './palette-highlight';
import type { FlatEntry, WorkspaceCommand } from './PaletteSpecialBlocks';

export interface PaletteEntitySearchOptions {
  debouncedKeyword: string;
  retryToken: number;
  taskPageSize: number;
  executionPageSize: number;
  sessionTitlesRef: MutableRefObject<Promise<Map<string, string>> | null>;
}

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
    const seq = ++seqRef.current;
    setResults(LOADING_RESULTS);
    const alive = () => seqRef.current === seq;
    const controller = new AbortController();
    const runIfAlive = (fn: () => void) => {
      if (alive()) fn();
    };

    dispatchWorkspaceSearch({ kw, signal: controller.signal, alive, sessionTitlesRef, setResults });

    tasksApi
      .list({ page: 1, pageSize: taskPageSize, q: kw })
      .then((page) => runIfAlive(() => {
        const items = page.items ?? [];
        setTotals((prev) => ({ ...prev, task: page.total ?? items.length }));
        setResults((prev) => ({ ...prev, task: { status: 'ok', items } }));
      }))
      .catch(() => runIfAlive(() => {
        setResults((prev) => ({ ...prev, task: { status: 'error', items: [] } }));
      }));

    executorsApi
      .list()
      .then((items) => runIfAlive(() => {
        setResults((prev) => ({ ...prev, executor: { status: 'ok', items: items ?? [] } }));
      }))
      .catch(() => runIfAlive(() => {
        setResults((prev) => ({ ...prev, executor: { status: 'error', items: [] } }));
      }));

    applicationsApi
      .list()
      .then((items) => runIfAlive(() => {
        setResults((prev) => ({ ...prev, application: { status: 'ok', items: items ?? [] } }));
      }))
      .catch(() => runIfAlive(() => {
        setResults((prev) => ({ ...prev, application: { status: 'error', items: [] } }));
      }));

    tasksApi
      .allExecutions({ page: 1, pageSize: executionPageSize, taskName: kw })
      .then((page) => runIfAlive(() => {
        const items = page.items ?? [];
        setTotals((prev) => ({ ...prev, execution: page.total ?? items.length }));
        setResults((prev) => ({ ...prev, execution: { status: 'ok', items } }));
      }))
      .catch(() => runIfAlive(() => {
        setResults((prev) => ({ ...prev, execution: { status: 'error', items: [] } }));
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
