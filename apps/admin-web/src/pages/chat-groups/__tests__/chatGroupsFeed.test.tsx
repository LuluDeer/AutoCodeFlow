import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ackChatGroupRead: vi.fn(),
  getChatGroup: vi.fn(),
  listChatGroupMessages: vi.fn(),
  previewChatGroupRecipients: vi.fn(),
}));

vi.mock('../../../api/chatGroups', () => mocks);

import i18n from '../../../i18n';
import { ChatGroupDetailPane } from '../components/ChatGroupDetailPane';
import {
  chatGroupPollDelay,
  chatGroupPollState,
  detectChatGroupGap,
  fillChatGroupGap,
} from '../chatGroupResilience';
import type { ChatGroupDetail, ChatGroupMessage } from '../chatGroupTypes';
import { useChatGroupFeed } from '../useChatGroupFeed';

function msg(seq: number, extra: Partial<ChatGroupMessage> = {}): ChatGroupMessage {
  return {
    id: `msg-${seq}`,
    seq,
    senderType: 'human',
    senderKey: 'user:1',
    senderLabel: 'alice',
    content: `m${seq}`,
    mode: 'request',
    mentionedMemberKeys: [],
    mentionAll: false,
    whisperToMemberKeys: null,
    toMemberKeys: null,
    replyToMessageId: null,
    important: false,
    createdAt: '2026-12-29T10:00:00.000Z',
    ...extra,
  };
}

describe('chatGroupResilience (pure)', () => {
  it('退避：5s → 10s → 15s 封顶，非法输入回落基准', () => {
    expect(chatGroupPollDelay(0)).toBe(5000);
    expect(chatGroupPollDelay(1)).toBe(10000);
    expect(chatGroupPollDelay(2)).toBe(15000);
    expect(chatGroupPollDelay(3)).toBe(15000);
    expect(chatGroupPollDelay(99)).toBe(15000);
    expect(chatGroupPollDelay(-3)).toBe(5000);
    expect(chatGroupPollDelay(Number.NaN)).toBe(5000);
    expect(chatGroupPollState(0)).toEqual({ failures: 0, delayMs: 5000, degraded: false });
    expect(chatGroupPollState(1)).toEqual({ failures: 1, delayMs: 10000, degraded: true });
  });

  it('缺口判定：只有「服务器窗口最小 seq 越过了本地最大 seq」才算缺口', () => {
    const current = [msg(1), msg(2), msg(3)];
    expect(detectChatGroupGap([], [msg(10)])).toBeNull();
    expect(detectChatGroupGap(current, [])).toBeNull();
    // 连续
    expect(detectChatGroupGap(current, [msg(4), msg(5)])).toBeNull();
    // 与本地重叠的窗口（正常轮询）
    expect(detectChatGroupGap(current, [msg(2), msg(3), msg(4)])).toBeNull();
    // 窗口滑过：4..59 丢了
    expect(detectChatGroupGap(current, [msg(60), msg(61)])).toEqual({ fromSeq: 4, toSeq: 59 });
    // 窗口内 seq 空洞（私语不可见）不算缺口：窗内最小 1 与本地重叠即可
    expect(detectChatGroupGap(current, [msg(1), msg(9)])).toBeNull();
  });

  it('区间补齐：一页不足 limit 即取尽；翻页到预算耗尽保留剩余缺口', async () => {
    const onePage = vi.fn(async () => [msg(4), msg(5)]);
    const ok = await fillChatGroupGap({ fromSeq: 4, toSeq: 59 }, onePage);
    expect(onePage).toHaveBeenCalledWith({ afterSeq: 3, beforeSeq: 60, limit: 50 });
    expect(ok.ok).toBe(true);
    expect(ok.remaining).toBeNull();
    expect(ok.messages.map((m) => m.seq)).toEqual([4, 5]);

    const twoPages = vi
      .fn()
      .mockImplementationOnce(async () => Array.from({ length: 50 }, (_, i) => msg(10 + i)))
      .mockImplementationOnce(async () => [msg(4), msg(5), msg(6), msg(7), msg(8), msg(9)]);
    const filled = await fillChatGroupGap({ fromSeq: 4, toSeq: 59 }, twoPages);
    expect(twoPages).toHaveBeenCalledTimes(2);
    expect(twoPages).toHaveBeenLastCalledWith({ afterSeq: 3, beforeSeq: 10, limit: 50 });
    expect(filled.ok).toBe(true);
    expect(filled.remaining).toBeNull();

    const endless = vi.fn(async ({ beforeSeq }: { beforeSeq: number }) => {
      const end = beforeSeq - 1;
      const start = end - 49;
      return Array.from({ length: 50 }, (_, i) => msg(start + i));
    });
    const partial = await fillChatGroupGap({ fromSeq: 4, toSeq: 559 }, endless);
    expect(endless).toHaveBeenCalledTimes(4);
    expect(partial.ok).toBe(false);
    expect(partial.remaining).toEqual({ fromSeq: 4, toSeq: 359 });
  });
});

describe('useChatGroupFeed · W-7 轮询退避分级', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    mocks.getChatGroup.mockResolvedValue({ id: 'g-1', name: '群', members: [] });
    mocks.listChatGroupMessages.mockResolvedValue({ items: [msg(1), msg(2)], lastSeq: 2, hasMore: false });
    mocks.ackChatGroupRead.mockResolvedValue({ groupId: 'g-1', lastReadSeq: 2, unreadCount: 0 });
    mocks.previewChatGroupRecipients.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    vi.useRealTimers();
  });

  async function mount(selectedId: string | null = 'g-1') {
    const refreshGroups = vi.fn(async () => undefined);
    const rendered = renderHook(() => useChatGroupFeed(selectedId, refreshGroups));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    return { ...rendered, refreshGroups };
  }

  it('连续失败按 5s→10s→15s 拉长间隔，成功后回到基准', async () => {
    const { result } = await mount();
    expect(mocks.listChatGroupMessages).toHaveBeenCalledTimes(1);
    expect(result.current.pollState).toEqual({ failures: 0, delayMs: 5000, degraded: false });

    mocks.listChatGroupMessages.mockRejectedValue(new Error('network down'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(mocks.listChatGroupMessages).toHaveBeenCalledTimes(2);
    expect(result.current.pollState).toEqual({ failures: 1, delayMs: 10000, degraded: true });

    // 退避期未到不轮询
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9999);
    });
    expect(mocks.listChatGroupMessages).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.listChatGroupMessages).toHaveBeenCalledTimes(3);
    expect(result.current.pollState).toEqual({ failures: 2, delayMs: 15000, degraded: true });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(result.current.pollState).toEqual({ failures: 3, delayMs: 15000, degraded: true });

    // 恢复成功：回到 5s 基准并清除降级
    mocks.listChatGroupMessages.mockResolvedValue({ items: [msg(1), msg(2)], lastSeq: 2, hasMore: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(result.current.pollState).toEqual({ failures: 0, delayMs: 5000, degraded: false });

    const callsBefore = mocks.listChatGroupMessages.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(mocks.listChatGroupMessages.mock.calls.length).toBe(callsBefore + 1);
  });

  it('页面隐藏时停拍，恢复可见后继续', async () => {
    await mount();
    const before = mocks.listChatGroupMessages.mock.calls.length;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(mocks.listChatGroupMessages.mock.calls.length).toBe(before);

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(mocks.listChatGroupMessages.mock.calls.length).toBe(before + 1);
  });
});

describe('useChatGroupFeed · W-8 窗口缺口检测与补齐', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    mocks.getChatGroup.mockResolvedValue({ id: 'g-1', name: '群', members: [] });
    mocks.listChatGroupMessages.mockResolvedValue({ items: [msg(1), msg(2), msg(3)], lastSeq: 3, hasMore: false });
    mocks.ackChatGroupRead.mockResolvedValue({ groupId: 'g-1', lastReadSeq: 3, unreadCount: 0 });
    mocks.previewChatGroupRecipients.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    vi.useRealTimers();
  });

  async function mount(selectedId: string | null = 'g-1') {
    const refreshGroups = vi.fn(async () => undefined);
    const rendered = renderHook(() => useChatGroupFeed(selectedId, refreshGroups));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    return { ...rendered, refreshGroups };
  }

  it('seq 跳号（窗口滑过）→ 触发整段回捞，缺口补齐后列表连续', async () => {
    const { result } = await mount();
    expect(result.current.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(result.current.messagesGap).toBeNull();

    mocks.listChatGroupMessages.mockImplementation(
      async (_id: string, query?: { afterSeq?: number }) => {
        if (query && typeof query.afterSeq === 'number') {
          return { items: [msg(4), msg(5)], lastSeq: 61, hasMore: false };
        }
        return { items: [msg(60), msg(61)], lastSeq: 61, hasMore: false };
      },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(mocks.listChatGroupMessages).toHaveBeenCalledWith('g-1', {
      afterSeq: 3,
      beforeSeq: 60,
      limit: 50,
    });
    expect(result.current.messagesGap).toBeNull();
    expect(result.current.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 60, 61]);
  });

  it('连续序列不触发回捞（回归）', async () => {
    const { result } = await mount();
    mocks.listChatGroupMessages.mockResolvedValue({
      items: [msg(3), msg(4), msg(5)],
      lastSeq: 5,
      hasMore: false,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    const ranged = mocks.listChatGroupMessages.mock.calls.filter(
      ([, query]) => query && typeof (query as { afterSeq?: number }).afterSeq === 'number',
    );
    expect(ranged).toHaveLength(0);
    expect(result.current.messagesGap).toBeNull();
    expect(result.current.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it('回捞失败保持缺口可见（不静默当连续），手动重试后补齐', async () => {
    const { result } = await mount();

    mocks.listChatGroupMessages.mockImplementation(
      async (_id: string, query?: { afterSeq?: number }) => {
        if (query && typeof query.afterSeq === 'number') throw new Error('range fetch failed');
        return { items: [msg(60), msg(61)], lastSeq: 61, hasMore: false };
      },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.messagesGap).toEqual({ fromSeq: 4, toSeq: 59 });
    // 最新窗口仍然合并进来（不丢新消息），但缺口保持可见
    expect(result.current.messages.map((m) => m.seq)).toContain(60);
    expect(result.current.messagesError).toBe(false);

    mocks.listChatGroupMessages.mockImplementation(
      async (_id: string, query?: { afterSeq?: number }) => {
        if (query && typeof query.afterSeq === 'number') {
          return { items: [msg(4), msg(5)], lastSeq: 61, hasMore: false };
        }
        return { items: [msg(60), msg(61)], lastSeq: 61, hasMore: false };
      },
    );
    await act(async () => {
      await result.current.retryGap();
    });
    expect(result.current.messagesGap).toBeNull();
    expect(result.current.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 60, 61]);
  });
});

describe('ChatGroupDetailPane · 缺口与降级提示', () => {
  afterEach(() => cleanup());

  const detail: ChatGroupDetail = {
    id: 'g-1',
    name: '发布协作群',
    description: null,
    status: 'active',
    memberCount: 1,
    unreadCount: 0,
    lastMessageAt: null,
    lastMessagePreview: null,
    createdAt: '2026-12-29T09:00:00.000Z',
    updatedAt: '2026-12-29T10:00:00.000Z',
    members: [],
  };

  it('渲染缺口与连接降级两条提示，并可分别重试', async () => {
    await i18n.changeLanguage('zh');
    const onRetryGap = vi.fn();
    const onRetryPoll = vi.fn();
    render(
      <ChatGroupDetailPane
        selectedId="g-1"
        detail={detail}
        detailLoading={false}
        detailError={false}
        messages={[msg(1)]}
        messagesError={false}
        messagesGap={{ fromSeq: 4, toSeq: 59 }}
        pollState={{ failures: 2, delayMs: 15000, degraded: true }}
        delegateDone={false}
        archiving={false}
        currentUserKey="user:1"
        composer={{
          members: [],
          value: '',
          onChange: vi.fn(),
          onSend: vi.fn(),
          sending: false,
          error: null,
          disabled: false,
          mentionKeys: [],
          onMentionKeysChange: vi.fn(),
          whisperKeys: [],
          onWhisperKeysChange: vi.fn(),
          important: false,
          onImportantChange: vi.fn(),
          replyTo: null,
          onCancelReply: vi.fn(),
          preview: null,
          previewError: false,
        }}
        onRetryDetail={vi.fn()}
        onRetryGap={onRetryGap}
        onRetryPoll={onRetryPoll}
        onArchive={vi.fn()}
        onOpenMembers={vi.fn()}
        onReply={vi.fn()}
        onDelegate={vi.fn()}
      />,
    );
    const gap = screen.getByTestId('chat-group-messages-gap');
    expect(gap.textContent).toContain('4');
    expect(gap.textContent).toContain('59');
    (screen.getByTestId('chat-group-messages-gap-retry') as HTMLButtonElement).click();
    expect(onRetryGap).toHaveBeenCalledTimes(1);

    const degraded = screen.getByTestId('chat-group-poll-degraded');
    expect(degraded.textContent).toContain('15');
    (screen.getByTestId('chat-group-poll-retry') as HTMLButtonElement).click();
    expect(onRetryPoll).toHaveBeenCalledTimes(1);
  });
});
