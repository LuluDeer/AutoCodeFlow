import { Button, Tag } from 'antd';
import { useTranslation } from 'react-i18next';

import {
  chatGroupMemberLabel,
  chatGroupPreviewText,
  formatChatGroupTime,
  isOwnChatGroupMessage,
  type ChatGroupMember,
  type ChatGroupMessage,
} from '../chatGroupTypes';

export interface ChatGroupMessageStreamProps {
  messages: readonly ChatGroupMessage[];
  members: readonly ChatGroupMember[];
  currentUserKey: string | null;
  onReply: (message: ChatGroupMessage) => void;
  onDelegate: (message: ChatGroupMessage) => void;
}

/** 群消息流：human 右 / employee 左 / system 居中；@ 提及、私语、回复引用、重要标记。 */
export function ChatGroupMessageStream({
  messages,
  members,
  currentUserKey,
  onReply,
  onDelegate,
}: ChatGroupMessageStreamProps) {
  const { t } = useTranslation();
  const byId = new Map(messages.map((m) => [m.id, m] as const));

  if (messages.length === 0) {
    return (
      <div className="acf-cg-messages" data-testid="chat-group-messages" role="log">
        <div className="acf-cg-messages-empty">{t('chatGroups.messages.empty')}</div>
      </div>
    );
  }

  return (
    <div
      className="acf-cg-messages"
      data-testid="chat-group-messages"
      role="log"
      aria-label={t('chatGroups.messages.aria')}
    >
      {messages.map((message) => {
        const own = isOwnChatGroupMessage(message, currentUserKey);
        const kind = message.senderType === 'system' ? 'system' : own ? 'own' : 'other';
        const replyTarget = message.replyToMessageId
          ? byId.get(message.replyToMessageId)
          : undefined;
        const mentionKeys = Array.isArray(message.mentionedMemberKeys)
          ? message.mentionedMemberKeys
          : [];
        const whisperKeys = Array.isArray(message.whisperToMemberKeys)
          ? message.whisperToMemberKeys
          : [];
        return (
          <article
            key={message.id}
            className={`acf-cg-msg acf-cg-msg--${kind}`}
            data-testid={`chat-group-message-${message.seq}`}
            data-sender-type={message.senderType}
            data-sender-key={message.senderKey}
          >
            {message.senderType === 'system' ? (
              <div className="acf-cg-msg-body">
                {message.content} · {formatChatGroupTime(message.createdAt)}
              </div>
            ) : (
              <div className="acf-cg-msg-head">
                <span className="acf-cg-msg-sender">{message.senderLabel}</span>
                {message.mode === 'notice' ? (
                  <Tag>{t('chatGroups.messages.notice')}</Tag>
                ) : null}
                <time dateTime={message.createdAt}>{formatChatGroupTime(message.createdAt)}</time>
              </div>
            )}
            {replyTarget ? (
              <div className="acf-cg-msg-reply" data-testid={`chat-group-message-quote-${message.seq}`}>
                {t('chatGroups.messages.replyTo', {
                  name: replyTarget.senderLabel,
                  preview: chatGroupPreviewText(replyTarget.content, 60),
                })}
              </div>
            ) : null}
            {message.senderType !== 'system' ? (
              <div className="acf-cg-msg-body">{message.content}</div>
            ) : null}
            {mentionKeys.length > 0 || message.mentionAll || whisperKeys.length > 0 || message.important ? (
              <div className="acf-cg-msg-chips">
                {message.mentionAll ? <span className="acf-cg-chip">{t('chatGroups.messages.mentionAll')}</span> : null}
                {mentionKeys.map((key) => (
                  <span key={key} className="acf-cg-chip" data-testid={`chat-group-mention-${key}`}>
                    @{chatGroupMemberLabel(members, key)}
                  </span>
                ))}
                {whisperKeys.length > 0 ? (
                  <span
                    className="acf-cg-chip acf-cg-chip--whisper"
                    data-testid={`chat-group-message-whisper-${message.seq}`}
                  >
                    {t('chatGroups.messages.whisperBadge', {
                      names: whisperKeys.map((k) => chatGroupMemberLabel(members, k)).join(t('common.listSep.comma')),
                    })}
                  </span>
                ) : null}
                {message.important ? (
                  <span className="acf-cg-chip acf-cg-chip--important">
                    {t('chatGroups.messages.important')}
                  </span>
                ) : null}
              </div>
            ) : null}
            {message.senderType !== 'system' ? (
              <div className="acf-cg-msg-actions">
                <Button
                  size="small"
                  data-testid={`chat-group-message-reply-${message.seq}`}
                  onClick={() => onReply(message)}
                >
                  {t('chatGroups.messages.reply')}
                </Button>
                <Button
                  size="small"
                  data-testid={`chat-group-message-delegate-${message.seq}`}
                  onClick={() => onDelegate(message)}
                >
                  {t('chatGroups.messages.delegate')}
                </Button>
              </div>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}
