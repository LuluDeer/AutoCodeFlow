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

const POLL_MS = 5000;

export interface ChatGroupFeed {
  detail: ChatGroupDetail | null;
  setDetail: Dispatch<SetStateAction<ChatGroupDetail | null>>;
  detailLoading: boolean;
  detailError: boolean;
  messages: ChatGroupMessage[];
  setMessages: Dispatch<SetStateAction<ChatGroupMessage[]>>;
  messagesError: boolean;
  refreshDetail: (groupId: string) => Promise<void>;
  refreshMessages: (groupId: string) => Promise<void>;
}

/** 群详情 + 消息流：切换群时重置、5s 轮询、seq 前进时 ack 已读并回刷群列表未读。 */
export function useChatGroupFeed(
  selectedId: string | null,
  refreshGroups: () => Promise<void>,
): ChatGroupFeed {
  const [detail, setDetail] = useState<ChatGroupDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [messages, setMessages] = useState<ChatGroupMessage[]>([]);
  const [messagesError, setMessagesError] = useState(false);
  const ackedRef = useRef<{ groupId: string | null; seq: number }>({ groupId: null, seq: 0 });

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

  const refreshMessages = useCallback(async (groupId: string) => {
    try {
      const res = await listChatGroupMessages(groupId, { limit: 50 });
      if (Array.isArray(res?.items)) {
        setMessages((prev) => mergeChatGroupMessages(prev, res.items));
      }
      setMessagesError(false);
    } catch {
      setMessagesError(true);
    }
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setMessages([]);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetail(null);
    setMessages([]);
    setMessagesError(false);
    setDetailError(false);
    ackedRef.current = { groupId: selectedId, seq: 0 };
    void Promise.all([refreshDetail(selectedId), refreshMessages(selectedId), refreshGroups()]);
    const timer = window.setInterval(() => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshMessages(selectedId);
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedId, refreshDetail, refreshMessages, refreshGroups]);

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
    refreshDetail,
    refreshMessages,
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
