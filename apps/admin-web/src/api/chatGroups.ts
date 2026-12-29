/**
 * 群聊 MVP API 客户端（合同 docs/plan/group-chat-mvp-v1.md §2/§3）。
 *
 * 注意：本文件（apps/admin-web/src/api/*.ts）**不能**出现顶格 interface/type
 * 声明——check-web-type-drift 会把手写类型新增判红。类型统一来自
 * ../pages/chat-groups/chatGroupTypes，这里只 re-export type。
 */
import { client } from './client';
import type {
  AddChatGroupMemberPayload,
  ChatGroupDetail,
  ChatGroupListResponse,
  ChatGroupMember,
  ChatGroupMessageListResponse,
  ChatGroupReadCursor,
  ChatGroupRecipientPreview,
  CreateChatGroupPayload,
  DelegateChatGroupMessagePayload,
  DelegateChatGroupMessageResponse,
  PostChatGroupMessagePayload,
  PostChatGroupMessageResponse,
  PreviewChatGroupRecipientsPayload,
  UpdateChatGroupMemberPayload,
  UpdateChatGroupPayload,
} from '../pages/chat-groups/chatGroupTypes';

export type {
  AddChatGroupMemberPayload,
  ChatGroupDetail,
  ChatGroupListResponse,
  ChatGroupMember,
  ChatGroupMessage,
  ChatGroupMessageListResponse,
  ChatGroupReadCursor,
  ChatGroupRecipientPreview,
  CreateChatGroupPayload,
  DelegateChatGroupMessagePayload,
  DelegateChatGroupMessageResponse,
  PostChatGroupMessagePayload,
  PostChatGroupMessageResponse,
  PreviewChatGroupRecipientsPayload,
  UpdateChatGroupMemberPayload,
  UpdateChatGroupPayload,
} from '../pages/chat-groups/chatGroupTypes';

function groupPath(id: string): string {
  return `/chat-groups/${encodeURIComponent(id)}`;
}

/**
 * GET /api/chat-groups — 我可见的群列表（含未读/最后消息预览）。
 *
 * `skipGlobalToast`：失败由调用方自己呈现——会话栏群聊入口约定「加载失败静默隐藏」，
 * 群聊页自己有内联错误态 + 重试。不带该标记时，未登录/离线环境下会话栏一挂载就会
 * 弹一条「网络连接失败」全局 toast，属于把背景探测的失败打扰到用户。
 */
export function listChatGroups(signal?: AbortSignal): Promise<ChatGroupListResponse> {
  return client.get<ChatGroupListResponse>('/chat-groups', {
    skipGlobalToast: true,
    ...(signal ? { signal } : {}),
  });
}

/** POST /api/chat-groups — 建群（创建者自动入群；可带人/员工成员）。 */
export function createChatGroup(payload: CreateChatGroupPayload): Promise<ChatGroupDetail> {
  return client.post<ChatGroupDetail>('/chat-groups', payload);
}

/** GET /api/chat-groups/:id — 群详情（含成员）。 */
export function getChatGroup(id: string, signal?: AbortSignal): Promise<ChatGroupDetail> {
  return client.get<ChatGroupDetail>(groupPath(id), signal ? { signal } : undefined);
}

/** PATCH /api/chat-groups/:id — 改名/改描述。 */
export function updateChatGroup(id: string, payload: UpdateChatGroupPayload): Promise<ChatGroupDetail> {
  return client.patch<ChatGroupDetail>(groupPath(id), payload);
}

/** POST /api/chat-groups/:id/archive — 归档（只读）。 */
export function archiveChatGroup(id: string): Promise<ChatGroupDetail> {
  return client.post<ChatGroupDetail>(`${groupPath(id)}/archive`);
}

/** POST /api/chat-groups/:id/members — 加成员（human/employee）。 */
export function addChatGroupMember(id: string, payload: AddChatGroupMemberPayload): Promise<ChatGroupDetail> {
  return client.post<ChatGroupDetail>(`${groupPath(id)}/members`, payload);
}

/** PATCH /api/chat-groups/:id/members/:memberKey — 改监听档位/通知级别/启停。 */
export function updateChatGroupMember(
  id: string,
  memberKey: string,
  payload: UpdateChatGroupMemberPayload,
): Promise<ChatGroupMember> {
  return client.patch<ChatGroupMember>(
    `${groupPath(id)}/members/${encodeURIComponent(memberKey)}`,
    payload,
  );
}

/** DELETE /api/chat-groups/:id/members/:memberKey — 软移除成员。 */
export function removeChatGroupMember(id: string, memberKey: string): Promise<{ ok: boolean }> {
  return client.delete<{ ok: boolean }>(`${groupPath(id)}/members/${encodeURIComponent(memberKey)}`);
}

/** GET /api/chat-groups/:id/messages — 分页/搜索消息（按 seq 升序返回）。 */
export function listChatGroupMessages(
  id: string,
  query: { afterSeq?: number; beforeSeq?: number; limit?: number; q?: string } = {},
  signal?: AbortSignal,
): Promise<ChatGroupMessageListResponse> {
  const params: Record<string, unknown> = {};
  if (query.afterSeq !== undefined) params.afterSeq = query.afterSeq;
  if (query.beforeSeq !== undefined) params.beforeSeq = query.beforeSeq;
  if (query.limit !== undefined) params.limit = query.limit;
  if (query.q !== undefined && query.q !== '') params.q = query.q;
  const config: Record<string, unknown> = {};
  if (Object.keys(params).length > 0) config.params = params;
  if (signal) config.signal = signal;
  return client.get<ChatGroupMessageListResponse>(
    `${groupPath(id)}/messages`,
    Object.keys(config).length > 0 ? config : undefined,
  );
}

/** POST /api/chat-groups/:id/messages — 发消息；返回主消息 + 被唤醒员工的回帖。 */
export function postChatGroupMessage(
  id: string,
  payload: PostChatGroupMessagePayload,
): Promise<PostChatGroupMessageResponse> {
  return client.post<PostChatGroupMessageResponse>(`${groupPath(id)}/messages`, payload);
}

/** POST /api/chat-groups/:id/recipients/preview — 发送前「将通知谁」。 */
export function previewChatGroupRecipients(
  id: string,
  payload: PreviewChatGroupRecipientsPayload,
): Promise<ChatGroupRecipientPreview> {
  return client.post<ChatGroupRecipientPreview>(`${groupPath(id)}/recipients/preview`, payload);
}

/** GET /api/chat-groups/:id/read-cursor — 当前用户读位点与未读数。 */
export function getChatGroupReadCursor(id: string, signal?: AbortSignal): Promise<ChatGroupReadCursor> {
  return client.get<ChatGroupReadCursor>(
    `${groupPath(id)}/read-cursor`,
    signal ? { signal } : undefined,
  );
}

/** POST /api/chat-groups/:id/read-cursor — 上报已读 seq（单调、幂等）。 */
export function ackChatGroupRead(id: string, seq: number): Promise<ChatGroupReadCursor> {
  return client.post<ChatGroupReadCursor>(`${groupPath(id)}/read-cursor`, { seq });
}

/** POST /api/chat-groups/:id/messages/:messageId/delegate — 消息转待受理委派。 */
export function delegateChatGroupMessage(
  id: string,
  messageId: string,
  payload: DelegateChatGroupMessagePayload,
): Promise<DelegateChatGroupMessageResponse> {
  return client.post<DelegateChatGroupMessageResponse>(
    `${groupPath(id)}/messages/${encodeURIComponent(messageId)}/delegate`,
    payload,
  );
}
