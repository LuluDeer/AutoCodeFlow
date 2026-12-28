/**
 * 工作台输入框历史导航 Hook（UX-OPT-2）。
 *
 * 封装 `loadHistory()`（最新在前，0 = 最近发送，N-1 = 最早），维护：
 * - 历史游标 `cursor`（`-1` 表示当前草稿态，`0..N-1` 表示历史浏览态）；
 * - `draftSnapshot`（进入历史前保存用户未发草稿，回退到 `-1` 或按 `Esc` 完整恢复）；
 * - 防误触护栏：`blocked`（`@`/`/` 弹层打开或 `disabled || sending`）、IME 组合态、
 *   任意修饰键（Shift/Ctrl/Meta/Alt）均不拦截；
 * - 多行保护：`ArrowUp` 仅在空输入或光标位于首行且无选区时步入/回溯历史，
 *   `ArrowDown` 仅在历史浏览态且光标位于末行且无选区时向新方向回退；
 * - 任意字符编辑立即退出历史浏览态并保留已编辑文本。
 */
import { useCallback, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { loadHistory } from './prompt-library/prompt-library';
import { isImeComposingEvent } from './composer-triggers';

export type HistorySwapPhase = 'a' | 'b' | null;

export interface UseComposerInputHistoryOptions {
  /** 当前受控输入值。 */
  value: string;
  /** 切换历史条目或还原草稿时写回值与目标光标位置。 */
  onApplyValue: (nextValue: string, caretPosition: number) => void;
  /** 阻止历史导航快捷键拦截（弹层打开 / 禁用 / 发送中）。 */
  blocked?: boolean;
  /** 可选自定义历史读取源（默认复用 prompt-library 的 loadHistory）。 */
  getHistory?: () => string[];
}

export interface UseComposerInputHistoryResult {
  /** 当前历史游标（`-1` = 草稿态，`0..N-1` = 历史条目）。 */
  cursor: number;
  /** 是否正处于历史浏览态。 */
  isActive: boolean;
  /** 面向展示的 1-based 当前位置（非浏览态为 0）。 */
  position: number;
  /** 当前历史会话的总条目数（非浏览态为 0）。 */
  total: number;
  /** 交替动效相位，供文本域触发 140ms 轻淡入而不重建节点。 */
  swapPhase: HistorySwapPhase;
  /** 在 textarea `onKeyDown` 中调用；返回 `true` 表示已消费该键盘事件。 */
  handleKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** 主动退出历史态并还原用户未发草稿（如点击 Esc 胶囊按钮）。 */
  restoreDraft: () => boolean;
  /** 用户编辑、提交、切换会话或外部插入时退出历史浏览态，保留当前文本。 */
  exitHistoryMode: () => void;
}

interface HistoryViewState {
  cursor: number;
  total: number;
  swapPhase: HistorySwapPhase;
}

const INITIAL_VIEW_STATE: HistoryViewState = {
  cursor: -1,
  total: 0,
  swapPhase: null,
};

/**
 * 判断光标是否位于首行且无选区（空输入视作满足条件）。
 * 防止多行草稿中按 `ArrowUp` 移动光标时误入历史。
 */
export function isCaretOnFirstLineWithoutSelection(
  value: string,
  selectionStart: number | null | undefined,
  selectionEnd: number | null | undefined,
): boolean {
  if (value.length === 0) return true;
  const start = selectionStart ?? value.length;
  const end = selectionEnd ?? start;
  if (start !== end) return false;
  return !value.slice(0, start).includes('\n');
}

/**
 * 判断光标是否位于末行且无选区（空输入视作满足条件）。
 * 防止多行历史条目中按 `ArrowDown` 浏览行内容时误跳出当前条目。
 */
export function isCaretOnLastLineWithoutSelection(
  value: string,
  selectionStart: number | null | undefined,
  selectionEnd: number | null | undefined,
): boolean {
  if (value.length === 0) return true;
  const start = selectionStart ?? value.length;
  const end = selectionEnd ?? start;
  if (start !== end) return false;
  return !value.slice(end).includes('\n');
}

function targetCaretForNavigation(
  text: string,
  direction: 'older' | 'newer' | 'restore',
): number {
  if (direction === 'older' && text.includes('\n')) {
    return text.indexOf('\n');
  }
  return text.length;
}

export function useComposerInputHistory({
  value,
  onApplyValue,
  blocked = false,
  getHistory = loadHistory,
}: UseComposerInputHistoryOptions): UseComposerInputHistoryResult {
  const [view, setView] = useState<HistoryViewState>(INITIAL_VIEW_STATE);

  const valueRef = useRef(value);
  valueRef.current = value;

  const cursorRef = useRef(-1);
  const entriesRef = useRef<string[]>([]);
  const draftSnapshotRef = useRef('');
  const swapSeqRef = useRef(0);

  const nextSwapPhase = useCallback((): 'a' | 'b' => {
    swapSeqRef.current += 1;
    return swapSeqRef.current % 2 === 1 ? 'a' : 'b';
  }, []);

  const exitHistoryMode = useCallback(() => {
    const hadSession =
      cursorRef.current >= 0 ||
      entriesRef.current.length > 0 ||
      draftSnapshotRef.current.length > 0 ||
      swapSeqRef.current > 0;
    cursorRef.current = -1;
    entriesRef.current = [];
    draftSnapshotRef.current = '';
    swapSeqRef.current = 0;
    if (hadSession) {
      setView(INITIAL_VIEW_STATE);
    }
  }, []);

  const restoreDraftInternal = useCallback((): boolean => {
    if (cursorRef.current < 0) return false;
    const restored = draftSnapshotRef.current;
    cursorRef.current = -1;
    entriesRef.current = [];
    draftSnapshotRef.current = '';
    const swapPhase = nextSwapPhase();
    setView({ cursor: -1, total: 0, swapPhase });
    valueRef.current = restored;
    onApplyValue(restored, targetCaretForNavigation(restored, 'restore'));
    return true;
  }, [nextSwapPhase, onApplyValue]);

  const restoreDraft = useCallback((): boolean => {
    if (blocked) return false;
    return restoreDraftInternal();
  }, [blocked, restoreDraftInternal]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (blocked) return false;
      if (isImeComposingEvent(event)) return false;
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
        return false;
      }

      const key = event.key;
      if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'Escape') {
        return false;
      }

      if (key === 'Escape') {
        if (cursorRef.current < 0) return false;
        event.preventDefault();
        restoreDraftInternal();
        return true;
      }

      const node = event.currentTarget;
      const currentValue = node?.value ?? valueRef.current;
      const selectionStart = node?.selectionStart;
      const selectionEnd = node?.selectionEnd;

      if (key === 'ArrowUp') {
        if (
          !isCaretOnFirstLineWithoutSelection(
            currentValue,
            selectionStart,
            selectionEnd,
          )
        ) {
          return false;
        }

        if (cursorRef.current < 0) {
          const loaded = getHistory();
          if (loaded.length === 0) return false;
          event.preventDefault();
          draftSnapshotRef.current = currentValue;
          entriesRef.current = loaded;
          cursorRef.current = 0;
          const nextEntry = loaded[0];
          const swapPhase = nextSwapPhase();
          setView({ cursor: 0, total: loaded.length, swapPhase });
          valueRef.current = nextEntry;
          onApplyValue(
            nextEntry,
            targetCaretForNavigation(nextEntry, 'older'),
          );
          return true;
        }

        event.preventDefault();
        const entries = entriesRef.current;
        const nextCursor = Math.min(cursorRef.current + 1, entries.length - 1);
        if (nextCursor === cursorRef.current) {
          return true;
        }
        cursorRef.current = nextCursor;
        const nextEntry = entries[nextCursor];
        const swapPhase = nextSwapPhase();
        setView({ cursor: nextCursor, total: entries.length, swapPhase });
        valueRef.current = nextEntry;
        onApplyValue(nextEntry, targetCaretForNavigation(nextEntry, 'older'));
        return true;
      }

      // ArrowDown：仅当已在历史浏览态且光标位于末行且无选区时向新方向回退。
      if (cursorRef.current < 0) return false;
      if (
        !isCaretOnLastLineWithoutSelection(
          currentValue,
          selectionStart,
          selectionEnd,
        )
      ) {
        return false;
      }

      event.preventDefault();
      if (cursorRef.current === 0) {
        restoreDraftInternal();
        return true;
      }

      const entries = entriesRef.current;
      const nextCursor = cursorRef.current - 1;
      cursorRef.current = nextCursor;
      const nextEntry = entries[nextCursor];
      const swapPhase = nextSwapPhase();
      setView({ cursor: nextCursor, total: entries.length, swapPhase });
      valueRef.current = nextEntry;
      onApplyValue(nextEntry, targetCaretForNavigation(nextEntry, 'newer'));
      return true;
    },
    [blocked, getHistory, nextSwapPhase, onApplyValue, restoreDraftInternal],
  );

  const isActive = view.cursor >= 0 && view.total > 0;

  return {
    cursor: view.cursor,
    isActive,
    position: isActive ? view.cursor + 1 : 0,
    total: isActive ? view.total : 0,
    swapPhase: view.swapPhase,
    handleKeyDown,
    restoreDraft,
    exitHistoryMode,
  };
}
