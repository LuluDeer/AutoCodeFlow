import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import i18n from '../../../i18n';
import { useAuthStore } from '../../../store/auth';
import ChatGroupsPage from '../ChatGroupsPage';
import {
  mergeChatGroupMessages,
  chatGroupMemberKey,
  chatGroupPreviewText,
  isOwnChatGroupMessage,
  activeEmployeeMembers,
  type ChatGroupDetail,
  type ChatGroupMessage,
  type ChatGroupSummary,
} from '../chatGroupTypes';

const mocks = vi.hoisted(() => ({
  listChatGroups: vi.fn(),
  createChatGroup: vi.fn(),
  getChatGroup: vi.fn(),
  updateChatGroup: vi.fn(),
  archiveChatGroup: vi.fn(),
  addChatGroupMember: vi.fn(),
  updateChatGroupMember: vi.fn(),
  removeChatGroupMember: vi.fn(),
  listChatGroupMessages: vi.fn(),
  postChatGroupMessage: vi.fn(),
  previewChatGroupRecipients: vi.fn(),
  getChatGroupReadCursor: vi.fn(),
  ackChatGroupRead: vi.fn(),
  delegateChatGroupMessage: vi.fn(),
}));

vi.mock('../../../api/chatGroups', () => mocks);

vi.mock('../../../api/users', () => ({
  usersApi: {
    listAll: vi.fn().mockResolvedValue([
      { id: 1, username: 'alice' },
      { id: 2, username: 'bob' },
    ]),
  },
}));

vi.mock('../../../api/employees', () => ({
  employeesApi: {
    list: vi.fn().mockResolvedValue({
      items: [
        { id: 'emp-1', name: 'SRE Bot' },
        { id: 'emp-2', name: 'QA Bot' },
      ],
      total: 2,
    }),
  },
}));

const GROUP_A: ChatGroupSummary = {
  id: 'g-1',
  name: '发布协作群',
  description: '发布前检查',
  status: 'active',
  memberCount: 3,
  unreadCount: 2,
  lastMessageAt: '2026-12-29T10:00:00.000Z',
  lastMessagePreview: '收到，我来跟进',
  createdAt: '2026-12-29T09:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
};

const MEMBERS: ChatGroupDetail['members'] = [
  {
    id: 'm1',
    memberType: 'human',
    memberKey: 'user:1',
    memberRef: '1',
    displayName: 'alice',
    roleLabel: null,
    listenMode: 'active',
    notificationLevel: 'all',
    active: true,
    lastReadSeq: 0,
  },
  {
    id: 'm2',
    memberType: 'employee',
    memberKey: 'employee:emp-1',
    memberRef: 'emp-1',
    displayName: 'SRE Bot',
    roleLabel: 'SRE',
    listenMode: 'active',
    notificationLevel: 'all',
    active: true,
    lastReadSeq: 0,
  },
  {
    id: 'm3',
    memberType: 'employee',
    memberKey: 'employee:emp-2',
    memberRef: 'emp-2',
    displayName: 'QA Bot',
    roleLabel: 'QA',
    listenMode: 'passive',
    notificationLevel: 'important',
    active: true,
    lastReadSeq: 0,
  },
];

const DETAIL_A: ChatGroupDetail = { ...GROUP_A, members: MEMBERS };

const MSG_1: ChatGroupMessage = {
  id: 'msg-1',
  seq: 1,
  senderType: 'human',
  senderKey: 'user:1',
  senderLabel: 'alice',
  content: '大家好，准备发布',
  mode: 'request',
  mentionedMemberKeys: [],
  mentionAll: false,
  whisperToMemberKeys: null,
  toMemberKeys: null,
  replyToMessageId: null,
  important: false,
  createdAt: '2026-12-29T10:00:00.000Z',
};

const MSG_2: ChatGroupMessage = {
  id: 'msg-2',
  seq: 2,
  senderType: 'employee',
  senderKey: 'employee:emp-1',
  senderLabel: 'SRE Bot',
  content: '收到，我来跟进',
  mode: 'request',
  mentionedMemberKeys: [],
  mentionAll: false,
  whisperToMemberKeys: null,
  toMemberKeys: null,
  replyToMessageId: 'msg-1',
  important: false,
  createdAt: '2026-12-29T10:01:00.000Z',
};

const PREVIEW_EMPTY = {
  directed: false,
  everyone: false,
  recipientIds: [],
  activeIds: [],
  blockedCount: 0,
  incomplete: false,
  unknownMemberKeys: [],
};

function renderPage(initial = '/chat-groups') {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route path="/chat-groups" element={<ChatGroupsPage />} />
        <Route path="/chat-groups/:groupId" element={<ChatGroupsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ChatGroupsPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('zh');
    useAuthStore.setState({
      token: 'test-token',
      user: { id: 1, username: 'alice', email: 'alice@example.com', role: 'ADMIN' },
    });
    mocks.listChatGroups.mockResolvedValue({ items: [GROUP_A] });
    mocks.getChatGroup.mockResolvedValue(DETAIL_A);
    mocks.listChatGroupMessages.mockResolvedValue({ items: [MSG_1, MSG_2], lastSeq: 2, hasMore: false });
    mocks.previewChatGroupRecipients.mockResolvedValue(PREVIEW_EMPTY);
    mocks.ackChatGroupRead.mockResolvedValue({ groupId: 'g-1', lastReadSeq: 2, unreadCount: 0 });
    mocks.postChatGroupMessage.mockResolvedValue({ message: MSG_1, replies: [], wakeMemberKeys: [] });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders group list with unread badge, selects a group, shows messages and acks read', async () => {
    renderPage();

    const card = await screen.findByTestId('chat-group-item-g-1');
    expect(card.textContent).toContain('发布协作群');
    expect(screen.getByTestId('chat-group-unread-g-1').textContent).toBe('2');

    fireEvent.click(card);

    expect(await screen.findByTestId('chat-group-title')).toHaveProperty('textContent', '发布协作群');
    expect(await screen.findByTestId('chat-group-message-1')).toBeTruthy();
    expect(screen.getByTestId('chat-group-message-2')).toBeTruthy();
    expect(screen.getByTestId('chat-group-message-1').getAttribute('data-sender-type')).toBe('human');
    expect(screen.getByTestId('chat-group-message-2').getAttribute('data-sender-type')).toBe('employee');
    // 回复引用（msg-2 引用 msg-1）
    expect(screen.getByTestId('chat-group-message-quote-2').textContent).toContain('alice');

    await waitFor(() => {
      expect(mocks.ackChatGroupRead).toHaveBeenCalledWith('g-1', 2);
    });
    expect(mocks.previewChatGroupRecipients).toHaveBeenCalledWith('g-1', {
      mentionedMemberKeys: [],
      whisperToMemberKeys: [],
      important: false,
    });
    expect(screen.getByTestId('chat-group-composer-preview').textContent).toContain('将通知 0 人');
  });

  it('sends a message, merges replies, clears the composer and retries after failure', async () => {
    renderPage('/chat-groups/g-1');
    await screen.findByTestId('chat-group-message-1');

    const input = screen.getByTestId('chat-group-composer-input');
    fireEvent.change(input, { target: { value: '请 SRE 看一下' } });

    mocks.postChatGroupMessage.mockRejectedValueOnce(new Error('boom'));
    fireEvent.click(screen.getByTestId('chat-group-composer-send'));

    expect(await screen.findByTestId('chat-group-composer-error')).toBeTruthy();
    const firstPayload = mocks.postChatGroupMessage.mock.calls[0][1];
    expect(firstPayload).toMatchObject({ content: '请 SRE 看一下' });
    expect(typeof firstPayload.clientMessageId).toBe('string');
    // 失败后草稿保留
    expect((input as HTMLTextAreaElement).value).toBe('请 SRE 看一下');

    const MSG_3: ChatGroupMessage = { ...MSG_1, id: 'msg-3', seq: 3, content: '请 SRE 看一下' };
    const MSG_4: ChatGroupMessage = { ...MSG_2, id: 'msg-4', seq: 4, content: '已收到', replyToMessageId: 'msg-3' };
    mocks.postChatGroupMessage.mockResolvedValueOnce({
      message: MSG_3,
      replies: [MSG_4],
      wakeMemberKeys: ['employee:emp-1'],
    });
    fireEvent.click(screen.getByTestId('chat-group-composer-retry'));

    expect(await screen.findByTestId('chat-group-message-3')).toBeTruthy();
    expect(screen.getByTestId('chat-group-message-4')).toBeTruthy();
    // 失败重试必须复用同一幂等键（服务端据此去重，不会二次唤醒）。
    const retryPayload = mocks.postChatGroupMessage.mock.calls[1][1];
    expect(retryPayload.clientMessageId).toBe(firstPayload.clientMessageId);
    await waitFor(() => {
      expect((input as HTMLTextAreaElement).value).toBe('');
    });
  });

  it('shows empty state and list error state with retry', async () => {
    mocks.listChatGroups.mockRejectedValueOnce(new Error('network'));
    renderPage();
    expect(await screen.findByTestId('chat-groups-error')).toBeTruthy();

    mocks.listChatGroups.mockResolvedValueOnce({ items: [] });
    fireEvent.click(screen.getByTestId('chat-groups-retry'));
    expect(await screen.findByTestId('chat-groups-empty')).toBeTruthy();
    expect(screen.getByTestId('chat-groups-empty').textContent).toContain('还没有群聊');
  });

  it('renders mention/whisper/important chips and opens member drawer with remove + update calls', async () => {
    mocks.listChatGroupMessages.mockResolvedValue({
      items: [
        MSG_1,
        {
          ...MSG_2,
          mentionedMemberKeys: ['employee:emp-1'],
          whisperToMemberKeys: ['user:1'],
          important: true,
        },
      ],
      lastSeq: 2,
      hasMore: false,
    });
    renderPage('/chat-groups/g-1');
    await screen.findByTestId('chat-group-message-2');
    expect(screen.getByTestId('chat-group-message-whisper-2').textContent).toContain('仅 alice 可见');
    expect(screen.getByTestId('chat-group-mention-employee:emp-1').textContent).toContain('@SRE Bot');

    fireEvent.click(screen.getByTestId('chat-group-members-button'));
    expect(await screen.findByTestId('chat-group-member-row-employee:emp-2')).toBeTruthy();

    mocks.removeChatGroupMember.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByTestId('chat-group-member-remove-employee:emp-2'));
    await waitFor(() => {
      expect(mocks.removeChatGroupMember).toHaveBeenCalledWith('g-1', 'employee:emp-2');
    });

    // 监听档位：把 QA Bot 从 passive 改为 active
    const listenSelect = screen.getByTestId('chat-group-member-listen-employee:emp-2');
    fireEvent.mouseDown(within(listenSelect).getByRole('combobox'));
    const option = await waitFor(() => {
      const el = document.querySelector('.ant-select-item-option[title="主动（普通消息也唤醒）"]');
      if (!el) throw new Error('option not rendered');
      return el as HTMLElement;
    });
    mocks.updateChatGroupMember.mockResolvedValue({ ...MEMBERS[2], listenMode: 'active' });
    fireEvent.click(option);
    await waitFor(() => {
      expect(mocks.updateChatGroupMember).toHaveBeenCalledWith('g-1', 'employee:emp-2', {
        listenMode: 'active',
      });
    });
  });

  it('creates a group from the modal and navigates to it', async () => {
    const NEW_GROUP: ChatGroupDetail = {
      ...GROUP_A,
      id: 'g-new',
      name: '新群',
      memberCount: 1,
      unreadCount: 0,
      lastMessageAt: null,
      lastMessagePreview: null,
      members: [MEMBERS[0]!],
    };
    mocks.createChatGroup.mockResolvedValue(NEW_GROUP);
    mocks.getChatGroup.mockImplementation(async (id: string) => (id === 'g-new' ? NEW_GROUP : DETAIL_A));
    mocks.listChatGroupMessages.mockImplementation(async (id: string) =>
      id === 'g-new' ? { items: [], lastSeq: 0, hasMore: false } : { items: [MSG_1, MSG_2], lastSeq: 2, hasMore: false },
    );

    renderPage();
    fireEvent.click(await screen.findByTestId('chat-groups-new'));
    const nameInput = await screen.findByTestId('chat-group-create-name');
    fireEvent.change(nameInput, { target: { value: '新群' } });
    fireEvent.click(screen.getByTestId('chat-group-create-submit'));

    await waitFor(() => {
      expect(mocks.createChatGroup).toHaveBeenCalledWith({ name: '新群' });
    });
    expect(await screen.findByTestId('chat-group-title')).toHaveProperty('textContent', '新群');
    expect(await screen.findByTestId('chat-group-messages')).toBeTruthy();
  });

  it('delegates a message to a pending delegation from the modal', async () => {
    renderPage('/chat-groups/g-1');
    await screen.findByTestId('chat-group-message-2');
    fireEvent.click(screen.getByTestId('chat-group-message-delegate-2'));

    const fromSelect = await screen.findByTestId('chat-group-delegate-from');
    fireEvent.mouseDown(within(fromSelect).getByRole('combobox'));
    const fromOption = await waitFor(() => {
      const el = document.querySelector('.ant-select-item-option[title="SRE Bot"]');
      if (!el) throw new Error('from option not rendered');
      return el as HTMLElement;
    });
    fireEvent.click(fromOption);

    const toSelect = screen.getByTestId('chat-group-delegate-to');
    fireEvent.mouseDown(within(toSelect).getByRole('combobox'));
    const toOption = await waitFor(() => {
      const els = Array.from(document.querySelectorAll('.ant-select-item-option[title="QA Bot"]'));
      const el = els[els.length - 1];
      if (!el) throw new Error('to option not rendered');
      return el as HTMLElement;
    });
    fireEvent.click(toOption);

    mocks.delegateChatGroupMessage.mockResolvedValue({ delegationId: 'del-1', status: 'pending' });
    fireEvent.click(screen.getByTestId('chat-group-delegate-submit'));

    await waitFor(() => {
      expect(mocks.delegateChatGroupMessage).toHaveBeenCalledWith('g-1', 'msg-2', {
        fromEmployeeId: 'emp-1',
        toEmployeeId: 'emp-2',
        title: '收到，我来跟进',
      });
    });
    expect(await screen.findByTestId('chat-group-delegate-success')).toBeTruthy();
  });

  it('pure helpers: merge dedupes by id and sorts by seq', () => {
    const merged = mergeChatGroupMessages([MSG_2, MSG_1], [{ ...MSG_1, content: '更新后的内容' }]);
    expect(merged.map((m) => m.seq)).toEqual([1, 2]);
    expect(merged[0]!.content).toBe('更新后的内容');
    expect(chatGroupMemberKey('human', 7)).toBe('user:7');
    expect(chatGroupMemberKey('employee', 'emp-1')).toBe('employee:emp-1');
    expect(chatGroupPreviewText('a'.repeat(90), 10)).toBe('aaaaaaaaa…');
    expect(isOwnChatGroupMessage(MSG_1, 'user:1')).toBe(true);
    expect(isOwnChatGroupMessage(MSG_2, 'user:1')).toBe(false);
    expect(activeEmployeeMembers(MEMBERS).map((m) => m.memberRef)).toEqual(['emp-1', 'emp-2']);
  });
});
