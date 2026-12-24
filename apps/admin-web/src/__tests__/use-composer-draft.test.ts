/**
 * W4-10 useComposerDraft 草稿持久化 hook 单测（fake timers + 真实 jsdom localStorage）。
 *
 * 覆盖：防抖落盘、挂载恢复、key 切换先 flush 不串草稿、clearDraft 清空并取消
 * 挂起写入、storage 抛错降级内存、超长截断。
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useComposerDraft } from '../hooks/useComposerDraft';

const PREFIX = 'acf:composer-draft:v1:';
const DEBOUNCE = 300;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useComposerDraft', () => {
  it('输入后未过防抖不落盘；到点后落盘，空串移除', () => {
    const { result } = renderHook(() => useComposerDraft('msg-1', { debounceMs: DEBOUNCE }));

    act(() => {
      result.current.setDraft('hello draft');
    });
    expect(localStorage.getItem(`${PREFIX}msg-1`)).toBeNull();

    act(() => {
      vi.advanceTimersByTime(DEBOUNCE);
    });
    expect(localStorage.getItem(`${PREFIX}msg-1`)).toBe('hello draft');

    act(() => {
      result.current.setDraft('');
    });
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE);
    });
    expect(localStorage.getItem(`${PREFIX}msg-1`)).toBeNull();
    expect(result.current.hasDraft).toBe(false);
  });

  it('挂载时同步恢复已存草稿', () => {
    localStorage.setItem(`${PREFIX}msg-2`, 'saved earlier');
    const { result } = renderHook(() => useComposerDraft('msg-2'));
    expect(result.current.draft).toBe('saved earlier');
    expect(result.current.hasDraft).toBe(true);
  });

  it('切换 key 时旧草稿先落盘，且不串到新 key', () => {
    const { result, rerender } = renderHook(
      ({ k }: { k: string }) => useComposerDraft(k, { debounceMs: DEBOUNCE }),
      { initialProps: { k: 'msg-a' } },
    );

    act(() => {
      result.current.setDraft('draft A');
    });
    // 未到防抖就切 key：旧内容立即 flush
    rerender({ k: 'msg-b' });
    expect(localStorage.getItem(`${PREFIX}msg-a`)).toBe('draft A');
    expect(localStorage.getItem(`${PREFIX}msg-b`)).toBeNull();
    expect(result.current.draft).toBe('');

    act(() => {
      result.current.setDraft('draft B');
    });
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE);
    });
    expect(localStorage.getItem(`${PREFIX}msg-a`)).toBe('draft A');
    expect(localStorage.getItem(`${PREFIX}msg-b`)).toBe('draft B');
  });

  it('clearDraft 清空 state 与存储，并取消挂起的防抖写入', () => {
    const { result } = renderHook(() => useComposerDraft('msg-3', { debounceMs: DEBOUNCE }));

    act(() => {
      result.current.setDraft('pending');
    });
    act(() => {
      result.current.clearDraft();
    });
    expect(localStorage.getItem(`${PREFIX}msg-3`)).toBeNull();

    act(() => {
      vi.advanceTimersByTime(DEBOUNCE);
    });
    // 挂起写入已被取消，草稿不会复活
    expect(localStorage.getItem(`${PREFIX}msg-3`)).toBeNull();
    expect(result.current.draft).toBe('');
  });

  it('localStorage 抛错时降级内存态，不崩溃', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const removeSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {});

    const { result } = renderHook(() => useComposerDraft('msg-4', { debounceMs: DEBOUNCE }));
    act(() => {
      result.current.setDraft('memory only');
    });
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE);
    });
    expect(result.current.draft).toBe('memory only');

    spy.mockRestore();
    removeSpy.mockRestore();
  });

  it('超长草稿截断到 maxLength', () => {
    const { result } = renderHook(() =>
      useComposerDraft('msg-5', { maxLength: 10, debounceMs: DEBOUNCE }),
    );
    act(() => {
      result.current.setDraft('abcdefghijklmnop');
    });
    expect(result.current.draft).toBe('abcdefghij');
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE);
    });
    expect(localStorage.getItem(`${PREFIX}msg-5`)).toBe('abcdefghij');
  });
});
