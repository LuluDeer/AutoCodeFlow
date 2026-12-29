import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}));

vi.mock('../../../api/client', () => ({
  client: { get: mocks.get, post: mocks.post, patch: mocks.patch, delete: mocks.del },
}));

import {
  ackChatGroupRead,
  addChatGroupMember,
  archiveChatGroup,
  createChatGroup,
  delegateChatGroupMessage,
  getChatGroup,
  getChatGroupReadCursor,
  listChatGroupMessages,
  listChatGroups,
  postChatGroupMessage,
  previewChatGroupRecipients,
  removeChatGroupMember,
  updateChatGroup,
  updateChatGroupMember,
} from '../../../api/chatGroups';

describe('api/chatGroups', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.get.mockResolvedValue({});
    mocks.post.mockResolvedValue({});
    mocks.patch.mockResolvedValue({});
    mocks.del.mockResolvedValue({});
  });

  it('maps list/create/get/update/archive to the contract paths', async () => {
    await listChatGroups();
    expect(mocks.get).toHaveBeenLastCalledWith('/chat-groups', { skipGlobalToast: true });

    await createChatGroup({ name: '发布群', memberEmployeeIds: ['emp-1'] });
    expect(mocks.post).toHaveBeenLastCalledWith('/chat-groups', {
      name: '发布群',
      memberEmployeeIds: ['emp-1'],
    });

    await getChatGroup('g 1');
    expect(mocks.get).toHaveBeenLastCalledWith('/chat-groups/g%201', undefined);

    await updateChatGroup('g-1', { name: '新名字' });
    expect(mocks.patch).toHaveBeenLastCalledWith('/chat-groups/g-1', { name: '新名字' });

    await archiveChatGroup('g-1');
    expect(mocks.post).toHaveBeenLastCalledWith('/chat-groups/g-1/archive');
  });

  it('maps member add/update/remove with encoded member keys', async () => {
    await addChatGroupMember('g-1', { memberType: 'employee', memberRef: 'emp-1' });
    expect(mocks.post).toHaveBeenLastCalledWith('/chat-groups/g-1/members', {
      memberType: 'employee',
      memberRef: 'emp-1',
    });

    await updateChatGroupMember('g-1', 'employee:emp-1', { listenMode: 'passive' });
    expect(mocks.patch).toHaveBeenLastCalledWith(
      '/chat-groups/g-1/members/employee%3Aemp-1',
      { listenMode: 'passive' },
    );

    await removeChatGroupMember('g-1', 'user:2');
    expect(mocks.del).toHaveBeenLastCalledWith('/chat-groups/g-1/members/user%3A2');
  });

  it('maps message list query params (prunes empty values)', async () => {
    await listChatGroupMessages('g-1', { afterSeq: 3, limit: 50, q: '发布' });
    expect(mocks.get).toHaveBeenLastCalledWith('/chat-groups/g-1/messages', {
      params: { afterSeq: 3, limit: 50, q: '发布' },
    });

    await listChatGroupMessages('g-1');
    expect(mocks.get).toHaveBeenLastCalledWith('/chat-groups/g-1/messages', undefined);
  });

  it('maps post message, preview, read cursor and delegate', async () => {
    await postChatGroupMessage('g-1', { content: 'hello', mentionedMemberKeys: ['employee:emp-1'] });
    expect(mocks.post).toHaveBeenLastCalledWith('/chat-groups/g-1/messages', {
      content: 'hello',
      mentionedMemberKeys: ['employee:emp-1'],
    });

    await previewChatGroupRecipients('g-1', { mentionAll: true });
    expect(mocks.post).toHaveBeenLastCalledWith('/chat-groups/g-1/recipients/preview', {
      mentionAll: true,
    });

    await getChatGroupReadCursor('g-1');
    expect(mocks.get).toHaveBeenLastCalledWith('/chat-groups/g-1/read-cursor', undefined);

    await ackChatGroupRead('g-1', 12);
    expect(mocks.post).toHaveBeenLastCalledWith('/chat-groups/g-1/read-cursor', { seq: 12 });

    await delegateChatGroupMessage('g-1', 'msg-2', {
      fromEmployeeId: 'emp-1',
      toEmployeeId: 'emp-2',
    });
    expect(mocks.post).toHaveBeenLastCalledWith('/chat-groups/g-1/messages/msg-2/delegate', {
      fromEmployeeId: 'emp-1',
      toEmployeeId: 'emp-2',
    });
  });
});
