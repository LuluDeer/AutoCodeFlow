/**
 * 群聊 MVP 前端视图模型（Wave 62 / 合同 docs/plan/group-chat-mvp-v1.md §3）。
 *
 * 类型放在 pages 目录而不是 api/ 目录：check-web-type-drift 只扫
 * apps/admin-web/src/api/*.ts 的顶格类型声明（新号手写类型即红），与
 * roundtablesTypes.ts 的既有做法保持一致。
 */

export type ChatGroupStatus = 'active' | 'archived';
export type ChatGroupMemberType = 'human' | 'employee';
export type ChatGroupListenMode = 'active' | 'passive';
export type ChatGroupNotificationLevel = 'all' | 'important' | 'none';
export type ChatGroupMessageSenderType = 'human' | 'employee' | 'system';
export type ChatGroupMessageMode = 'request' | 'notice';

export const CHAT_GROUP_MEMBER_TYPES: readonly ChatGroupMemberType[] = ['human', 'employee'];
export const CHAT_GROUP_LISTEN_MODES: readonly ChatGroupListenMode[] = ['active', 'passive'];
export const CHAT_GROUP_NOTIFICATION_LEVELS: readonly ChatGroupNotificationLevel[] = ['all', 'important', 'none'];

export interface ChatGroupSummary {
  id: string;
  name: string;
  description: string | null;
  status: ChatGroupStatus;
  memberCount: number;
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatGroupMember {
  id: string;
  memberType: ChatGroupMemberType;
  memberKey: string;
  memberRef: string;
  displayName: string;
  roleLabel: string | null;
  listenMode: ChatGroupListenMode;
  notificationLevel: ChatGroupNotificationLevel;
  active: boolean;
  lastReadSeq: number;
}

export interface ChatGroupDetail extends ChatGroupSummary {
  members: ChatGroupMember[];
}

export interface ChatGroupMessage {
  id: string;
  seq: number;
  senderType: ChatGroupMessageSenderType;
  senderKey: string;
  senderLabel: string;
  content: string;
  mode: ChatGroupMessageMode;
  mentionedMemberKeys: string[];
  mentionAll: boolean;
  whisperToMemberKeys: string[] | null;
  toMemberKeys: string[] | null;
  replyToMessageId: string | null;
  important: boolean;
  createdAt: string;
}

export interface ChatGroupMessageListResponse {
  items: ChatGroupMessage[];
  lastSeq: number;
  hasMore: boolean;
}

export interface ChatGroupRecipientPreview {
  directed: boolean;
  everyone: boolean;
  recipientIds: string[];
  activeIds: string[];
  blockedCount: number;
  incomplete: boolean;
  unknownMemberKeys: string[];
}

export interface ChatGroupReadCursor {
  groupId: string;
  lastReadSeq: number;
  unreadCount: number;
}

export interface ChatGroupListResponse {
  items: ChatGroupSummary[];
}

export interface CreateChatGroupPayload {
  name: string;
  description?: string;
  memberUserIds?: number[];
  memberEmployeeIds?: string[];
}

export interface UpdateChatGroupPayload {
  name?: string;
  description?: string;
}

export interface AddChatGroupMemberPayload {
  memberType: ChatGroupMemberType;
  memberRef: string | number;
  roleLabel?: string;
  listenMode?: ChatGroupListenMode;
  notificationLevel?: ChatGroupNotificationLevel;
}

export interface UpdateChatGroupMemberPayload {
  listenMode?: ChatGroupListenMode;
  notificationLevel?: ChatGroupNotificationLevel;
  active?: boolean;
}

export interface PostChatGroupMessagePayload {
  content: string;
  /** 客户端幂等键：超时重试/双击复用同一值（服务端按 group+sender+key 去重）。 */
  clientMessageId?: string;
  mentionedMemberKeys?: string[];
  mentionAll?: boolean;
  whisperToMemberKeys?: string[];
  toMemberKeys?: string[];
  replyToMessageId?: string;
  important?: boolean;
}

export interface PostChatGroupMessageResponse {
  message: ChatGroupMessage;
  replies: ChatGroupMessage[];
  wakeMemberKeys: string[];
  /** 幂等重放：同一 clientMessageId 的第二次及以后请求为 true。 */
  duplicated?: boolean;
}

export interface PreviewChatGroupRecipientsPayload {
  mentionedMemberKeys?: string[];
  mentionAll?: boolean;
  whisperToMemberKeys?: string[];
  toMemberKeys?: string[];
  important?: boolean;
  content?: string;
}

export interface DelegateChatGroupMessagePayload {
  fromEmployeeId: string;
  toEmployeeId: string;
  title?: string;
  expectedOutcome?: string;
}

export interface DelegateChatGroupMessageResponse {
  delegationId: string;
  status: string;
}

/** memberKey 约定：human => user:<id>，employee => employee:<uuid>。 */
export function chatGroupMemberKey(memberType: ChatGroupMemberType, ref: string | number): string {
  return `${memberType === 'human' ? 'user' : 'employee'}:${String(ref)}`;
}

/** 合并消息并按 seq 升序去重（轮询/发送回执/回复共用）。 */
export function mergeChatGroupMessages(
  current: readonly ChatGroupMessage[],
  incoming: readonly ChatGroupMessage[],
): ChatGroupMessage[] {
  const byId = new Map<string, ChatGroupMessage>();
  for (const m of current) byId.set(m.id, m);
  for (const m of incoming) {
    if (m && typeof m.id === 'string') byId.set(m.id, m);
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/** 消息是否来自当前登录用户（用于左右气泡归属）。 */
export function isOwnChatGroupMessage(message: Pick<ChatGroupMessage, 'senderKey' | 'senderType'>, currentUserKey: string | null): boolean {
  return message.senderType === 'human' && currentUserKey !== null && message.senderKey === currentUserKey;
}

/** 截断正文摘要（群列表最后一条预览用）。 */
export function chatGroupPreviewText(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** 格式化 HH:mm 时间（无效输入原样返回）。 */
export function formatChatGroupTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 活跃成员（active=true），用于提及/委派/成员展示。 */
export function activeChatGroupMembers(members: readonly ChatGroupMember[]): ChatGroupMember[] {
  return members.filter((m) => m.active);
}

/** 活跃的数字员工成员（委派来源/目标候选）。 */
export function activeEmployeeMembers(members: readonly ChatGroupMember[]): ChatGroupMember[] {
  return members.filter((m) => m.active && m.memberType === 'employee');
}

/** memberKey → 显示名（未知 key 原样回显）。 */
export function chatGroupMemberLabel(members: readonly ChatGroupMember[], memberKey: string): string {
  const hit = members.find((m) => m.memberKey === memberKey);
  return hit ? hit.displayName : memberKey;
}
