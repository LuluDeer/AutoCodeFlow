/**
 * R28：命令中心正文命中 → 对话内查找的一次性跨组件请求。
 *
 * 链路：CommandCenter 的 transcript 命中在 `acf:focus-session` detail 里带
 * `query` → App 原样转发到 `acf:workbench-focus-session` → LocalWorkbenchShell
 * 投递 `{ sessionId, query }` 到本 pending store → ConversationPane 在
 * activeSession.id 匹配且查找运行时就绪时消费。
 *
 * 只保存归一后的字符串，不新增 IPC / 持久化，也不拼接任何 HTML。
 * 单槽、最新请求覆盖旧请求；消费前可跨会话切换保留，错会话不消费。
 */

/** 同窗通知事件名；消费仍以 pending store 为准（事件可能早于/晚于订阅者）。 */
export const CONVERSATION_FIND_REQUEST_EVENT = 'acf:conversation-find-request';
export const CONVERSATION_FIND_QUERY_MAX_LENGTH = 100;
export const CONVERSATION_FIND_SESSION_ID_MAX_LENGTH = 256;

export interface ConversationFindRequest {
  sessionId: string;
  query: string;
}

/** 查询词归一：只接受字符串，trim 后非空；超长时按码点截断且保证 UTF-16 长度不超过 100。 */
export function normalizeConversationFindQuery(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length <= CONVERSATION_FIND_QUERY_MAX_LENGTH) return trimmed;
  let out = '';
  for (const ch of trimmed) {
    if (out.length + ch.length > CONVERSATION_FIND_QUERY_MAX_LENGTH) break;
    out += ch;
  }
  return out;
}

/** 会话 ID 归一：只接受 trim 后非空且不超过 256 字符的字符串。 */
export function normalizeConversationFindSessionId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return trimmed && trimmed.length <= CONVERSATION_FIND_SESSION_ID_MAX_LENGTH ? trimmed : '';
}

let pending: ConversationFindRequest | null = null;
const listeners = new Set<() => void>();

function notifyConversationFindRequestListeners(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      /* 单个订阅者异常不影响其它订阅者 / pending 状态 */
    }
  }
}

function dispatchConversationFindRequestEvent(request: ConversationFindRequest): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  if (typeof CustomEvent === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(CONVERSATION_FIND_REQUEST_EVENT, {
      detail: { sessionId: request.sessionId, query: request.query },
    }));
  } catch {
    /* 事件通知失败不影响 pending store 的交付 */
  }
}

/** 投递请求：非法/空查询静默忽略且不覆盖已有 pending；合法请求覆盖为最新一条。 */
export function requestConversationFind(sessionId: unknown, query: unknown): ConversationFindRequest | null {
  const normalizedSessionId = normalizeConversationFindSessionId(sessionId);
  const normalizedQuery = normalizeConversationFindQuery(query);
  if (!normalizedSessionId || !normalizedQuery) return null;
  const request: ConversationFindRequest = { sessionId: normalizedSessionId, query: normalizedQuery };
  pending = request;
  notifyConversationFindRequestListeners();
  dispatchConversationFindRequestEvent(request);
  return { ...request };
}

/** 只读查看 pending；传 sessionId 时仅在该会话匹配时返回（不消费）。 */
export function peekConversationFindRequest(sessionId?: unknown): ConversationFindRequest | null {
  if (!pending) return null;
  if (sessionId !== undefined) {
    const normalizedSessionId = normalizeConversationFindSessionId(sessionId);
    if (!normalizedSessionId || normalizedSessionId !== pending.sessionId) return null;
  }
  return { ...pending };
}

/** 单次消费：只有 sessionId 与 pending 匹配才取走并清空；错会话原样保留。 */
export function consumeConversationFindRequest(sessionId: unknown): ConversationFindRequest | null {
  const normalizedSessionId = normalizeConversationFindSessionId(sessionId);
  if (!normalizedSessionId || !pending || pending.sessionId !== normalizedSessionId) return null;
  const request = { ...pending };
  pending = null;
  notifyConversationFindRequestListeners();
  return request;
}

/** 清理 pending：传 sessionId 时只清该会话，避免关闭当前会话误清别的会话请求。 */
export function clearConversationFindRequest(sessionId?: unknown): boolean {
  if (!pending) return false;
  if (sessionId !== undefined) {
    const normalizedSessionId = normalizeConversationFindSessionId(sessionId);
    if (!normalizedSessionId || pending.sessionId !== normalizedSessionId) return false;
  }
  pending = null;
  notifyConversationFindRequestListeners();
  return true;
}

/** 订阅 pending 变化（投递 / 消费 / 清理）；返回取消订阅函数。 */
export function subscribeConversationFindRequest(listener: () => void): () => void {
  if (typeof listener !== 'function') return () => undefined;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 仅供 selftest 隔离用例：清空模块级 pending 状态（保留订阅者）。 */
export function resetConversationFindRequestStore(): void {
  pending = null;
  notifyConversationFindRequestListeners();
}
