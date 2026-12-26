/**
 * Toast 队列底座：Provider 内部维护栈、计时器与 context，unmount 时清所有计时器。
 *
 * 契约（lead 按此接线，签名不可变）：
 *   export function ToastProvider(props: { children: React.ReactNode; max?: number }): React.JSX.Element;
 *   export function useToast(): { show(input: Omit<ToastItem,'id'>): string; dismiss(id): void; clear(): void };
 *
 * 不挂裸 DOM 节点：堆叠容器由 ui/toast.tsx 的 ToastViewport 在 React 树内渲染。
 */
import * as React from 'react';
import {
  resolveToastDuration,
  ToastViewport,
  type ToastItem,
} from '../../ui/toast';
import { tToast } from './toast-texts';

export type { ToastTone, ToastItem } from '../../ui/toast';

export interface ToastApi {
  show(input: Omit<ToastItem, 'id'>): string;
  dismiss(id: string): void;
  clear(): void;
}

const ToastContext = React.createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = React.useContext(ToastContext);
  if (!api) throw new Error('useToast 必须在 ToastProvider 内使用');
  return api;
}

export interface ToastProviderProps {
  children: React.ReactNode;
  max?: number;
}

/** max 下限为 1（0/负数/NaN 都按 4 或 1 收口，避免把刚弹出的 toast 立刻吃掉）。 */
function clampMax(max: number | undefined): number {
  if (typeof max !== 'number' || !Number.isFinite(max)) return 4;
  return Math.max(1, Math.trunc(max));
}

interface ToastTimerState {
  timer: ReturnType<typeof setTimeout> | null;
  remainingMs: number;
  startedAt: number | null;
  paused: boolean;
}

const RESUME_MIN_GRACE_MS = 300;

export function ToastProvider({ children, max = 4 }: ToastProviderProps): React.JSX.Element {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const itemsRef = React.useRef<ToastItem[]>([]);
  const timersRef = React.useRef<Map<string, ToastTimerState>>(new Map());
  const seqRef = React.useRef(0);
  const limit = clampMax(max);

  const commit = React.useCallback((next: ToastItem[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  const clearTimer = React.useCallback((id: string) => {
    const state = timersRef.current.get(id);
    if (state) {
      if (state.timer !== null) clearTimeout(state.timer);
      timersRef.current.delete(id);
    }
  }, []);

  const dismiss = React.useCallback(
    (id: string) => {
      clearTimer(id);
      commit(itemsRef.current.filter((item) => item.id !== id));
    },
    [clearTimer, commit],
  );

  const pause = React.useCallback((id: string) => {
    const state = timersRef.current.get(id);
    if (!state || state.paused) return;
    const elapsed = state.startedAt !== null ? Math.max(0, Date.now() - state.startedAt) : 0;
    state.remainingMs = Math.max(RESUME_MIN_GRACE_MS, state.remainingMs - elapsed);
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.startedAt = null;
    state.paused = true;
  }, []);

  const resume = React.useCallback(
    (id: string) => {
      const state = timersRef.current.get(id);
      if (!state || !state.paused) return;
      if (!itemsRef.current.some((item) => item.id === id)) {
        clearTimer(id);
        return;
      }
      state.paused = false;
      state.startedAt = Date.now();
      state.timer = setTimeout(() => dismiss(id), state.remainingMs);
    },
    [clearTimer, dismiss],
  );

  const clear = React.useCallback(() => {
    for (const state of timersRef.current.values()) {
      if (state.timer !== null) clearTimeout(state.timer);
    }
    timersRef.current.clear();
    commit([]);
  }, [commit]);

  const show = React.useCallback(
    (input: Omit<ToastItem, 'id'>): string => {
      seqRef.current += 1;
      const id = `toast-${seqRef.current}`;
      const next = [...itemsRef.current, { ...input, id }];
      const overflow = Math.max(0, next.length - limit);
      if (overflow > 0) {
        for (const dropped of next.slice(0, overflow)) clearTimer(dropped.id);
      }
      commit(next.slice(-limit));

      const durationMs = resolveToastDuration(input.tone, input.durationMs);
      if (durationMs > 0) {
        timersRef.current.set(id, {
          timer: setTimeout(() => dismiss(id), durationMs),
          remainingMs: durationMs,
          startedAt: Date.now(),
          paused: false,
        });
      }
      return id;
    },
    [clearTimer, commit, dismiss, limit],
  );

  // max 运行时变化：立刻裁掉最旧的条目并连带清掉它们的计时器。
  React.useEffect(() => {
    const current = itemsRef.current;
    const overflow = Math.max(0, current.length - limit);
    if (overflow > 0) {
      for (const dropped of current.slice(0, overflow)) clearTimer(dropped.id);
      commit(current.slice(-limit));
    }
  }, [clearTimer, commit, limit]);

  // 唯一收口：Provider 卸载时清掉所有尚未触发的自动消失计时器。
  React.useEffect(
    () => () => {
      for (const state of timersRef.current.values()) {
        if (state.timer !== null) clearTimeout(state.timer);
      }
      timersRef.current.clear();
    },
    [],
  );

  const api = React.useMemo<ToastApi>(() => ({ show, dismiss, clear }), [clear, dismiss, show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastViewport
        items={items}
        onDismiss={dismiss}
        onPause={pause}
        onResume={resume}
        closeLabel={tToast('toast.close')}
        regionLabel={tToast('toast.region')}
      />
    </ToastContext.Provider>
  );
}
