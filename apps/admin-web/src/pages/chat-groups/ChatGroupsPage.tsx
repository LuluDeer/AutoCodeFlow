import { Button } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { archiveChatGroup, listChatGroups, postChatGroupMessage } from '../../api/chatGroups';
import { useAuthStore } from '../../store/auth';
import {
  mergeChatGroupMessages,
  type ChatGroupMessage,
  type ChatGroupSummary,
} from './chatGroupTypes';
import { ChatGroupDetailPane } from './components/ChatGroupDetailPane';
import { ChatGroupMemberDrawer } from './components/ChatGroupMemberDrawer';
import { ChatGroupSidebar } from './components/ChatGroupSidebar';
import { CreateChatGroupModal } from './components/CreateChatGroupModal';
import { DelegateMessageModal } from './components/DelegateMessageModal';
import { useChatGroupFeed, useChatGroupPreview } from './useChatGroupFeed';
import './chat-groups.css';

const POLL_MS = 5000;

/** 客户端幂等键：优先 crypto.randomUUID，缺运行时降级为时间戳+随机串。 */
function newClientMessageId(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID();
  return `cg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 群聊页：常驻群列表 + 群消息流 + 成员抽屉 + 新建群 + 消息转委派。 */
export default function ChatGroupsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams<{ groupId?: string }>();
  const [searchParams] = useSearchParams();
  const currentUser = useAuthStore((s) => s.user);
  const currentUserKey = currentUser ? `user:${currentUser.id}` : null;

  const routeGroupId = params.groupId ?? searchParams.get('groupId');
  const [selectedId, setSelectedId] = useState<string | null>(routeGroupId ?? null);

  const [groups, setGroups] = useState<ChatGroupSummary[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [groupsError, setGroupsError] = useState(false);

  const [draft, setDraft] = useState('');
  const [mentionKeys, setMentionKeys] = useState<string[]>([]);
  const [whisperKeys, setWhisperKeys] = useState<string[]>([]);
  const [important, setImportant] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatGroupMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // 失败重试复用同一幂等键；仅当正文变化（新消息）时换新键。
  const pendingSendRef = useRef<{ key: string; content: string } | null>(null);

  const [delegateTarget, setDelegateTarget] = useState<ChatGroupMessage | null>(null);
  const [delegateDone, setDelegateDone] = useState(false);
  const [memberDrawerOpen, setMemberDrawerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);

  const refreshGroups = useCallback(async () => {
    try {
      const res = await listChatGroups();
      setGroups(Array.isArray(res?.items) ? res.items : []);
      setGroupsError(false);
    } catch {
      setGroupsError(true);
    } finally {
      setGroupsLoading(false);
    }
  }, []);

  const {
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
  } = useChatGroupFeed(selectedId, refreshGroups);
  const { preview, previewError } = useChatGroupPreview(
    selectedId,
    mentionKeys,
    whisperKeys,
    important,
  );

  useEffect(() => {
    if (routeGroupId && routeGroupId !== selectedId) setSelectedId(routeGroupId);
    // 只在路由参数变化时同步（点击列表项时已先行 setSelectedId，避免重复触发）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeGroupId]);

  useEffect(() => {
    setReplyTo(null);
    setMentionKeys([]);
    setWhisperKeys([]);
    setImportant(false);
    setSendError(null);
    setDelegateDone(false);
    pendingSendRef.current = null;
  }, [selectedId]);

  useEffect(() => {
    void refreshGroups();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshGroups();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [refreshGroups]);

  const handleSelectGroup = useCallback(
    (id: string) => {
      setSelectedId(id);
      navigate(`/chat-groups/${encodeURIComponent(id)}`);
    },
    [navigate],
  );

  const handleSend = useCallback(async () => {
    if (!selectedId || sending) return;
    const content = draft.trim();
    if (!content) return;
    setSending(true);
    setSendError(null);
    const pendingSend =
      pendingSendRef.current && pendingSendRef.current.content === content
        ? pendingSendRef.current
        : { key: newClientMessageId(), content };
    pendingSendRef.current = pendingSend;
    try {
      const res = await postChatGroupMessage(selectedId, {
        content,
        clientMessageId: pendingSend.key,
        ...(mentionKeys.length > 0 ? { mentionedMemberKeys: mentionKeys } : {}),
        ...(whisperKeys.length > 0 ? { whisperToMemberKeys: whisperKeys } : {}),
        ...(replyTo ? { replyToMessageId: replyTo.id } : {}),
        ...(important ? { important: true } : {}),
      });
      const incoming = [res.message, ...(Array.isArray(res.replies) ? res.replies : [])].filter(
        Boolean,
      ) as ChatGroupMessage[];
      setMessages((prev) => mergeChatGroupMessages(prev, incoming));
      setDraft('');
      setMentionKeys([]);
      setWhisperKeys([]);
      setImportant(false);
      setReplyTo(null);
      pendingSendRef.current = null;
      void refreshGroups();
    } catch {
      setSendError(t('chatGroups.composer.sendError'));
    } finally {
      setSending(false);
    }
  }, [selectedId, sending, draft, mentionKeys, whisperKeys, replyTo, important, refreshGroups, setMessages, t]);

  const handleArchive = useCallback(async () => {
    if (!selectedId || archiving) return;
    setArchiving(true);
    try {
      const updated = await archiveChatGroup(selectedId);
      setDetail((prev) =>
        prev ? { ...prev, ...updated, members: updated.members ?? prev.members } : updated,
      );
      void refreshGroups();
    } catch {
      // 归档失败保持原状态；错误由详情区错误态提示。
      setArchiving(false);
      return;
    }
    setArchiving(false);
  }, [selectedId, archiving, refreshGroups, setDetail]);

  const handleChanged = useCallback(async () => {
    if (selectedId) await refreshDetail(selectedId);
  }, [selectedId, refreshDetail]);

  const activeMembers = useMemo(
    () => (detail ? detail.members.filter((m) => m.active) : []),
    [detail],
  );

  return (
    <div className="acf-cg-page" data-testid="chat-groups-page">
      <header className="acf-cg-header">
        <div>
          <h2>{t('chatGroups.title')}</h2>
          <p>{t('chatGroups.subtitle')}</p>
        </div>
        <Button type="primary" onClick={() => setCreateOpen(true)} data-testid="chat-groups-new">
          {t('chatGroups.newGroup')}
        </Button>
      </header>
      <div className="acf-cg-workspace">
        <ChatGroupSidebar
          groups={groups}
          selectedId={selectedId}
          loading={groupsLoading}
          error={groupsError}
          onSelect={handleSelectGroup}
          onRetry={() => void refreshGroups()}
        />
        <ChatGroupDetailPane
          selectedId={selectedId}
          detail={detail}
          detailLoading={detailLoading}
          detailError={detailError}
          messages={messages}
          messagesError={messagesError}
          messagesGap={messagesGap}
          pollState={pollState}
          delegateDone={delegateDone}
          archiving={archiving}
          currentUserKey={currentUserKey}
          onRetryDetail={() => {
            if (selectedId) void refreshDetail(selectedId);
          }}
          onRetryGap={() => void retryGap()}
          onRetryPoll={() => {
            if (selectedId) void refreshMessages(selectedId);
          }}
          onArchive={() => void handleArchive()}
          onOpenMembers={() => setMemberDrawerOpen(true)}
          onReply={(message) => {
            setReplyTo(message);
            setDelegateTarget(null);
          }}
          onDelegate={(message) => setDelegateTarget(message)}
          composer={{
            members: activeMembers,
            value: draft,
            onChange: setDraft,
            onSend: () => void handleSend(),
            sending,
            error: sendError,
            disabled: false,
            mentionKeys,
            onMentionKeysChange: setMentionKeys,
            whisperKeys,
            onWhisperKeysChange: setWhisperKeys,
            important,
            onImportantChange: setImportant,
            replyTo,
            onCancelReply: () => setReplyTo(null),
            preview,
            previewError,
          }}
        />
      </div>
      <CreateChatGroupModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(group) => {
          setCreateOpen(false);
          setGroups((prev) => [group, ...prev.filter((g) => g.id !== group.id)]);
          handleSelectGroup(group.id);
        }}
      />
      {selectedId && detail ? (
        <ChatGroupMemberDrawer
          open={memberDrawerOpen}
          onClose={() => setMemberDrawerOpen(false)}
          groupId={selectedId}
          members={detail.members}
          onChanged={handleChanged}
        />
      ) : null}
      {selectedId ? (
        <DelegateMessageModal
          open={delegateTarget !== null}
          groupId={selectedId}
          message={delegateTarget}
          members={detail ? detail.members : []}
          onClose={() => setDelegateTarget(null)}
          onDone={() => {
            setDelegateTarget(null);
            setDelegateDone(true);
          }}
        />
      ) : null}
    </div>
  );
}
