import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listChatGroups: vi.fn(),
}));

vi.mock('../../../api/chatGroups', () => mocks);

import i18n from '../../../i18n';
import { ChatGroupSidebar } from '../components/ChatGroupSidebar';
import type { ChatGroupSummary } from '../chatGroupTypes';
import { useChatGroupList } from '../useChatGroupList';

function summary(id: string): ChatGroupSummary {
  return {
    id,
    name: '发布协作群',
    description: null,
    status: 'active',
    memberCount: 2,
    unreadCount: 0,
    lastMessageAt: null,
    lastMessagePreview: null,
    createdAt: '2026-12-29T09:00:00.000Z',
    updatedAt: '2026-12-29T10:00:00.000Z',
  };
}

describe('useChatGroupList · 群列表轮询退避', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    mocks.listChatGroups.mockResolvedValue({ items: [summary('g-1')] });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    vi.useRealTimers();
  });

  it('连续失败按 5s→10s→15s 拉长间隔，成功后回到基准', async () => {
    const { result } = renderHook(() => useChatGroupList());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.listChatGroups).toHaveBeenCalledTimes(1);
    expect(result.current.pollState).toEqual({ failures: 0, delayMs: 5000, degraded: false });

    mocks.listChatGroups.mockRejectedValue(new Error('network down'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(mocks.listChatGroups).toHaveBeenCalledTimes(2);
    expect(result.current.pollState).toEqual({ failures: 1, delayMs: 10000, degraded: true });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9999);
    });
    expect(mocks.listChatGroups).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.listChatGroups).toHaveBeenCalledTimes(3);
    expect(result.current.pollState).toEqual({ failures: 2, delayMs: 15000, degraded: true });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(result.current.pollState).toEqual({ failures: 3, delayMs: 15000, degraded: true });

    mocks.listChatGroups.mockResolvedValue({ items: [summary('g-1')] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(result.current.pollState).toEqual({ failures: 0, delayMs: 5000, degraded: false });

    const callsBefore = mocks.listChatGroups.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(mocks.listChatGroups.mock.calls.length).toBe(callsBefore + 1);
  });

  it('页面隐藏时停拍，恢复可见后继续', async () => {
    renderHook(() => useChatGroupList());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const before = mocks.listChatGroups.mock.calls.length;

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(mocks.listChatGroups.mock.calls.length).toBe(before);

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(mocks.listChatGroups.mock.calls.length).toBe(before + 1);
  });

  it('首次加载失败 → error；已加载过再失败 → 保留列表且仅降级', async () => {
    mocks.listChatGroups.mockRejectedValueOnce(new Error('network down'));
    const { result } = renderHook(() => useChatGroupList());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.error).toBe(true);
    expect(result.current.loading).toBe(false);

    mocks.listChatGroups.mockResolvedValueOnce({ items: [summary('g-1')] });
    await act(async () => {
      await result.current.refreshGroups();
    });
    expect(result.current.error).toBe(false);
    expect(result.current.groups).toHaveLength(1);

    mocks.listChatGroups.mockRejectedValueOnce(new Error('network down'));
    await act(async () => {
      await result.current.refreshGroups();
    });
    expect(result.current.error).toBe(false);
    expect(result.current.groups).toHaveLength(1);
    expect(result.current.pollState.degraded).toBe(true);
  });
});

describe('ChatGroupSidebar · 群列表降级提示', () => {
  afterEach(() => cleanup());

  it('降级且非 error 时显示提示与重试，点击触发回调', async () => {
    await i18n.changeLanguage('zh');
    const onRetry = vi.fn();
    render(
      <ChatGroupSidebar
        groups={[summary('g-1')]}
        selectedId={null}
        loading={false}
        error={false}
        onSelect={vi.fn()}
        onRetry={onRetry}
        pollState={{ failures: 2, delayMs: 15000, degraded: true }}
      />,
    );
    const degraded = screen.getByTestId('chat-groups-poll-degraded');
    expect(degraded.textContent).toContain('15');
    (screen.getByTestId('chat-groups-poll-retry') as HTMLButtonElement).click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('未降级时不显示提示（回归）', async () => {
    await i18n.changeLanguage('zh');
    render(
      <ChatGroupSidebar
        groups={[summary('g-1')]}
        selectedId={null}
        loading={false}
        error={false}
        onSelect={vi.fn()}
        onRetry={vi.fn()}
        pollState={{ failures: 0, delayMs: 5000, degraded: false }}
      />,
    );
    expect(screen.queryByTestId('chat-groups-poll-degraded')).toBeNull();
  });
});
