/**
 * W4-10 输入草稿持久化 hook：聊天 / 评论 / 备注类输入框的未提交内容按 scope 落
 * localStorage，刷新或切走后可恢复。
 *
 * 行为口径：
 *  - 存储 key 前缀 `acf:composer-draft:v1:` + 业务 key；
 *  - `setDraft` 立即回显 state，防抖（默认 300ms，可配）写存储；空串自动移除；
 *  - 超长截断到 `maxLength`（默认 20000）；
 *  - 切换 key 时先把旧 key 未落盘内容 flush 再加载新 key 草稿，绝不串草稿；
 *  - localStorage 不可用（隐私模式 / 超配额）时降级内存态，正常工作不崩溃；
 *  - 卸载时 flush 未写盘草稿。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const STORAGE_PREFIX = 'acf:composer-draft:v1:';
const DEFAULT_MAX_LENGTH = 20000;
const DEFAULT_DEBOUNCE_MS = 300;

export interface UseComposerDraftOptions {
  /** 草稿最大长度，超出截断；默认 20000。 */
  maxLength?: number;
  /** 防抖写存储毫秒数；默认 300。 */
  debounceMs?: number;
}

export interface ComposerDraftState {
  draft: string;
  setDraft: (value: string) => void;
  clearDraft: () => void;
  hasDraft: boolean;
}

export function useComposerDraft(
  key: string,
  options?: UseComposerDraftOptions,
): ComposerDraftState {
  const maxLength = options?.maxLength ?? DEFAULT_MAX_LENGTH;
  const debounceMs = options?.debounceMs ?? DEFAULT_DEBOUNCE_MS;

  const [draft, setDraftState] = useState('');
  const keyRef = useRef(key);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 待落盘内容；null 表示没有待写盘的草稿。 */
  const pendingRef = useRef<string | null>(null);
  const memoryRef = useRef<Record<string, string>>({});

  const storageKey = useCallback((k: string) => `${STORAGE_PREFIX}${k}`, []);

  const readStorage = useCallback(
    (k: string): string => {
      try {
        return localStorage.getItem(storageKey(k)) ?? '';
      } catch {
        return memoryRef.current[k] ?? '';
      }
    },
    [storageKey],
  );

  const writeStorage = useCallback(
    (k: string, value: string) => {
      try {
        if (value === '') localStorage.removeItem(storageKey(k));
        else localStorage.setItem(storageKey(k), value);
        delete memoryRef.current[k];
      } catch {
        memoryRef.current[k] = value;
      }
    },
    [storageKey],
  );

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const flushPending = useCallback(() => {
    if (pendingRef.current !== null) {
      writeStorage(keyRef.current, pendingRef.current);
      pendingRef.current = null;
    }
    clearTimer();
  }, [clearTimer, writeStorage]);

  // 挂载 / 切换 key：先 flush 旧 key 待落盘内容，再加载新 key 草稿
  useEffect(() => {
    flushPending();
    keyRef.current = key;
    setDraftState(readStorage(key));
  }, [key, flushPending, readStorage]);

  // 卸载 flush
  useEffect(() => flushPending, [flushPending]);

  const persist = useCallback(
    (value: string) => {
      pendingRef.current = value;
      clearTimer();
      timerRef.current = setTimeout(() => {
        pendingRef.current = null;
        writeStorage(keyRef.current, value);
      }, debounceMs);
    },
    [clearTimer, debounceMs, writeStorage],
  );

  const setDraft = useCallback(
    (value: string) => {
      const clipped = value.length > maxLength ? value.slice(0, maxLength) : value;
      setDraftState(clipped);
      persist(clipped);
    },
    [maxLength, persist],
  );

  const clearDraft = useCallback(() => {
    flushPending();
    writeStorage(keyRef.current, '');
    pendingRef.current = null;
    setDraftState('');
  }, [flushPending, writeStorage]);

  return { draft, setDraft, clearDraft, hasDraft: draft.length > 0 };
}
