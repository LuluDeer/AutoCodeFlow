// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useConnectionStatus } from '../useConnectionStatus';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useConnectionStatus', () => {
  it('2s 抖动不闪提示；持续 degraded 后出现倒计时；恢复 online 立即隐藏', () => {
    const onAutoRetry = vi.fn();
    const { result, rerender } = renderHook(
      ({ streamStatus }: { streamStatus: 'polling' | 'live' }) => useConnectionStatus({ streamStatus, onAutoRetry }),
      { initialProps: { streamStatus: 'polling' as 'polling' | 'live' } },
    );
    expect(result.current.state).toBe('online');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current.state).toBe('online');
    act(() => { vi.advanceTimersByTime(1200); });
    expect(result.current.state).toBe('degraded');
    expect(result.current.countdownSeconds).not.toBeNull();
    rerender({ streamStatus: 'live' as const });
    expect(result.current.state).toBe('online');
    expect(result.current.countdownSeconds).toBeNull();
  });
  it('自动恢复封顶后转人工（倒计时到 0 不再自增）', () => {
    const onAutoRetry = vi.fn();
    renderHook(() => useConnectionStatus({ streamStatus: 'lost', onAutoRetry }));
    act(() => { vi.advanceTimersByTime(2100); });
    expect(onAutoRetry).toHaveBeenCalledTimes(0);
    // 三次自动重试窗口
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onAutoRetry).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(15000); });
    expect(onAutoRetry).toHaveBeenCalledTimes(2);
    act(() => { vi.advanceTimersByTime(30000); });
    expect(onAutoRetry).toHaveBeenCalledTimes(3);
    // 封顶后等待更久不再自增 / 不再触发
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(onAutoRetry).toHaveBeenCalledTimes(3);
  });
});