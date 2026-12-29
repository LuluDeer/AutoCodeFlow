import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import {
  ackChatGroupRead,
  getChatGroup,
  listChatGroupMessages,
  previewChatGroupRecipients,
} from '../../api/chatGroups';
import {
  mergeChatGroupMessages,
  type ChatGroupDetail,
  type ChatGroupMessage,
  type ChatGroupRecipientPreview,
} from './chatGroupTypes';
import {
  CHAT_GROUP_POLL_BASE_MS,
  CHAT_GROUP_POLL_OK,
  chatGroupPollDelay,
  chatGroupPollState,
  detectChatGroupGap,
  fillChatGroupGap,
  type ChatGroupGap,
  type ChatGroupPollState,
} from './chatGroupResilience';

const POLL_MS = CHAT_GROUP_POLL_BASE_MS;

export interface ChatGroupFeed {
  detail: ChatGroupDetail | null;
  setDetail: Dispatch<SetStateAction<ChatGroupDetail | null>>;
  detailLoading: boolean;
  detailError: boolean;
  messages: ChatGroupMessage[];
  setMessages: Dispatch<SetStateAction<ChatGroupMessage[]>>;
  messagesError: boolean;
  /** 已检测到但尚未补齐的 seq 缺口；null = 连续（或未判定）。 */
  messagesGap: ChatGroupGap | null;
  /** 轮询分级状态：连续失败次数 / 下次间隔 / 是否降级。 */
  pollState: ChatGroupPollState;
  refreshDetail: (groupId: string) => Promise<void>;
  refreshMessages: (groupId: string) => Promise<boolean>;
  /** 手动补齐当前缺口（失败保持缺口可见，不静默当成连续）。 */
  retryGap: () => Promise<void>;
}

/** 群详情 + 消息流：切换群时重置、自适应间隔轮询（连续失败退避 5s→10s→15s 封顶，成功回基）、
 *  服务器窗口滑过本地时检测缺口并按区间回捞；seq 前进时 ack 已读并回刷群列表未读。 */
export function useChatGroupFeed(
  selectedId: string | null,
  refreshGroups: () => Promise<void>,
): ChatGroupFeed {
  const [detail, setDetail] = useState<ChatGroupDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [messages, setMessagesState] = useState<ChatGroupMessage[]>([]);
  const [messagesError, setMessagesError] = useState(false);
  const [messagesGap, setMessagesGap] = useState<ChatGroupGap | null>(null);
  const [pollState, setPollState] = useState<ChatGroupPollState>(CHAT_GROUP_POLL_OK);
  const ackedRef = useRef<{ groupId: string | null; seq: number }>({ groupId: null, seq: 0 });
  // 本地消息真相：setMessages 包装后同步更新；缺口判定读它，避免闭包陈旧。
  const messagesRef = useRef<ChatGroupMessage[]>([]);
  const failuresRef = useRef(0);

  const setMessages: Dispatch<SetStateAction<ChatGroupMessage[]>> = useCallback((action) => {
    const prev = messagesRef.current;
    const next =
      typeof action === 'function'
        ? (action as (current: ChatGroupMessage[]) => ChatGroupMessage[])(prev)
        : action;
    messagesRef.current = next;
    setMessagesState(next);
  }, []);

  const replaceMessages = useCallback((next: ChatGroupMessage[]) => {
    messagesRef.current = next;
    setMessagesState(next);
  }, []);

  const refreshDetail = useCallback(async (groupId: string) => {
    try {
      const d = await getChatGroup(groupId);
      setDetail(d);
      setDetailError(false);
    } catch {
      setDetailError(true);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const repairGap = useCallback(
    async (groupId: string, gap: ChatGroupGap): Promise<void> => {
      try {
        const result = await fillChatGroupGap(gap, async (query) => {
          const res = await listChatGroupMessages(groupId, query);
          return Array.isArray(res?.items) ? res.items : [];
        });
        if (result.messages.length > 0) {
          setMessages((prev) => mergeChatGroupMessages(prev, result.messages));
        }
        setMessagesGap(result.remaining);
      } catch {
        // 补齐失败：缺口保持可见，由用户手动重试；绝不静默当成连续。
        setMessagesGap(gap);
      }
    },
    [setMessages],
  );

  const refreshMessages = useCallback(
    async (groupId: string): Promise<boolean> => {
      try {
        const res = await listChatGroupMessages(groupId, { limit: 50 });
        const items = Array.isArray(res?.items) ? res.items : [];
        const gap = detectChatGroupGap(messagesRef.current, items);
        setMessages((prev) => mergeChatGroupMessages(prev, items));
        setMessagesError(false);
        failuresRef.current = 0;
        setPollState(CHAT_GROUP_POLL_OK);
        if (gap) {
          setMessagesGap(gap);
          await repairGap(groupId, gap);
        }
        return true;
      } catch {
        setMessagesError(true);
        failuresRef.current += 1;
        setPollState(chatGroupPollState(failuresRef.current));
        return false;
      }
    },
    [repairGap, setMessages],
  );

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      replaceMessages([]);
      setMessagesGap(null);
      failuresRef.current = 0;
      setPollState(CHAT_GROUP_POLL_OK);
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    setDetailLoading(true);
    setDetail(null);
    replaceMessages([]);
    setMessagesError(false);
    setDetailError(false);
    setMessagesGap(null);
    failuresRef.current = 0;
    setPollState(CHAT_GROUP_POLL_OK);
    ackedRef.current = { groupId: selectedId, seq: 0 };
    void Promise.all([refreshDetail(selectedId), refreshMessages(selectedId), refreshGroups()]);

    const schedule = (delay: number) => {
      timer = window.setTimeout(() => void tick(), delay);
    };
    const tick = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) {
        schedule(chatGroupPollDelay(failuresRef.current));
        return;
      }
      await refreshMessages(selectedId);
      if (cancelled) return;
      schedule(chatGroupPollDelay(failuresRef.current));
    };
    schedule(POLL_MS);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [selectedId, refreshDetail, refreshMessages, refreshGroups, replaceMessages]);

  const retryGap = useCallback(async () => {
    if (!selectedId || !messagesGap) return;
    await repairGap(selectedId, messagesGap);
  }, [selectedId, messagesGap, repairGap]);

  // 已读回执：消息 seq 前进时上报（单调、幂等）。
  useEffect(() => {
    if (!selectedId || messages.length === 0) return;
    const lastSeq = messages[messages.length - 1]!.seq;
    const acked = ackedRef.current;
    if (acked.groupId !== selectedId || lastSeq <= acked.seq) return;
    acked.seq = lastSeq;
    void ackChatGroupRead(selectedId, lastSeq)
      .then(() => refreshGroups())
      .catch(() => undefined);
  }, [messages, selectedId, refreshGroups]);

  return {
    detail,
    setDetail,
    detailLoading,
    detailError,
    messages,
    setMessages,
    messagesError,
    messagesGap,
    pollState,
    refreshDetail,
    refreshMessages,
    retryGap,
  };
}

export interface ChatGroupPreviewState {
  preview: ChatGroupRecipientPreview | null;
  previewError: boolean;
}

/** 发送前「将通知谁」预览：提及/私语/重要变化时刷新。 */
export function useChatGroupPreview(
  selectedId: string | null,
  mentionKeys: string[],
  whisperKeys: string[],
  important: boolean,
): ChatGroupPreviewState {
  const [preview, setPreview] = useState<ChatGroupRecipientPreview | null>(null);
  const [previewError, setPreviewError] = useState(false);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    previewChatGroupRecipients(selectedId, {
      mentionedMemberKeys: mentionKeys,
      whisperToMemberKeys: whisperKeys,
      important,
    })
      .then((res) => {
        if (cancelled) return;
        setPreview(res);
        setPreviewError(false);
      })
      .catch(() => {
        if (cancelled) return;
        setPreview(null);
        setPreviewError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, mentionKeys, whisperKeys, important]);

  return { preview, previewError };
}
