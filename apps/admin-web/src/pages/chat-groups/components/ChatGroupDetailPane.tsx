import { Button, Skeleton, Tag } from 'antd';
import { useTranslation } from 'react-i18next';

import type { ChatGroupDetail, ChatGroupMessage } from '../chatGroupTypes';
import type { ChatGroupGap, ChatGroupPollState } from '../chatGroupResilience';
import { ChatGroupComposer, type ChatGroupComposerProps } from './ChatGroupComposer';
import { ChatGroupMessageStream } from './ChatGroupMessageStream';

export interface ChatGroupDetailPaneProps {
  selectedId: string | null;
  detail: ChatGroupDetail | null;
  detailLoading: boolean;
  detailError: boolean;
  messages: readonly ChatGroupMessage[];
  messagesError: boolean;
  /** 已检测到但尚未补齐的 seq 缺口；null = 连续。 */
  messagesGap: ChatGroupGap | null;
  /** 轮询分级状态（连续失败次数 / 下次间隔 / 是否降级）。 */
  pollState: ChatGroupPollState;
  delegateDone: boolean;
  archiving: boolean;
  currentUserKey: string | null;
  composer: ChatGroupComposerProps;
  onRetryDetail: () => void;
  onRetryGap: () => void;
  onRetryPoll: () => void;
  onArchive: () => void;
  onOpenMembers: () => void;
  onReply: (message: ChatGroupMessage) => void;
  onDelegate: (message: ChatGroupMessage) => void;
}

/** 群主区：群头（成员/归档）+ 消息流 + 输入区；处理未选群/加载/失败占位。 */
export function ChatGroupDetailPane({
  selectedId,
  detail,
  detailLoading,
  detailError,
  messages,
  messagesError,
  messagesGap,
  pollState,
  delegateDone,
  archiving,
  currentUserKey,
  composer,
  onRetryDetail,
  onRetryGap,
  onRetryPoll,
  onArchive,
  onOpenMembers,
  onReply,
  onDelegate,
}: ChatGroupDetailPaneProps) {
  const { t } = useTranslation();

  if (!selectedId) {
    return (
      <section className="acf-cg-main">
        <div className="acf-cg-placeholder" data-testid="chat-group-select-prompt">
          {t('chatGroups.detail.selectPrompt')}
        </div>
      </section>
    );
  }
  if (detailLoading && !detail) {
    return (
      <section className="acf-cg-main">
        <div className="acf-cg-placeholder">
          <Skeleton active paragraph={{ rows: 6 }} />
        </div>
      </section>
    );
  }
  if (detailError && !detail) {
    return (
      <section className="acf-cg-main">
        <div className="acf-cg-placeholder">
          <div>
            <div className="acf-cg-error-text" role="alert" data-testid="chat-group-detail-error">
              {t('chatGroups.detail.loadError')}
            </div>
            <Button size="small" onClick={onRetryDetail}>
              {t('chatGroups.list.retry')}
            </Button>
          </div>
        </div>
      </section>
    );
  }
  if (!detail) {
    return (
      <section className="acf-cg-main">
        <div className="acf-cg-placeholder">{t('chatGroups.detail.selectPrompt')}</div>
      </section>
    );
  }

  const archived = detail.status === 'archived';
  return (
    <section className="acf-cg-main" aria-label={detail.name}>
      <div className="acf-cg-main-header">
        <div className="acf-cg-main-title">
          <strong data-testid="chat-group-title">{detail.name}</strong>
          <span>
            {t('chatGroups.list.members', { count: detail.memberCount })}
            {detail.description ? ` · ${detail.description}` : ''}
          </span>
        </div>
        <div className="acf-cg-main-actions">
          {archived ? (
            <Tag data-testid="chat-group-archived-badge">{t('chatGroups.detail.archivedBadge')}</Tag>
          ) : null}
          <Button size="small" onClick={onOpenMembers} data-testid="chat-group-members-button">
            {t('chatGroups.detail.membersButton', { count: detail.memberCount })}
          </Button>
          {!archived ? (
            <Button size="small" loading={archiving} onClick={onArchive} data-testid="chat-group-archive">
              {t('chatGroups.detail.archive')}
            </Button>
          ) : null}
        </div>
      </div>
      {archived ? (
        <div className="acf-cg-composer-preview" style={{ padding: '8px 16px' }} data-testid="chat-group-archived-notice">
          {t('chatGroups.detail.archivedNotice')}
        </div>
      ) : null}
      {messagesError ? (
        <div className="acf-cg-error-text" role="alert" style={{ padding: '0 16px' }} data-testid="chat-group-messages-error">
          {t('chatGroups.messages.loadError')}
        </div>
      ) : null}
      {messagesGap ? (
        <div
          className="acf-cg-error-text"
          role="alert"
          style={{ padding: '0 16px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
          data-testid="chat-group-messages-gap"
        >
          <span>
            {t('chatGroups.messages.gapNotice', { from: messagesGap.fromSeq, to: messagesGap.toSeq })}
          </span>
          <Button size="small" onClick={onRetryGap} data-testid="chat-group-messages-gap-retry">
            {t('chatGroups.list.retry')}
          </Button>
        </div>
      ) : null}
      {pollState.degraded ? (
        <div
          className="acf-cg-composer-preview"
          role="status"
          style={{ padding: '0 16px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
          data-testid="chat-group-poll-degraded"
        >
          <span>
            {t('chatGroups.messages.pollDegraded', {
              seconds: Math.max(1, Math.round(pollState.delayMs / 1000)),
            })}
          </span>
          <Button size="small" onClick={onRetryPoll} data-testid="chat-group-poll-retry">
            {t('chatGroups.messages.pollRetry')}
          </Button>
        </div>
      ) : null}
      {delegateDone ? (
        <div className="acf-cg-composer-preview" style={{ padding: '0 16px' }} data-testid="chat-group-delegate-success">
          {t('chatGroups.delegate.success')}
        </div>
      ) : null}
      <ChatGroupMessageStream
        messages={messages}
        members={detail.members}
        currentUserKey={currentUserKey}
        onReply={onReply}
        onDelegate={onDelegate}
      />
      <ChatGroupComposer {...composer} disabled={composer.disabled || archived} />
    </section>
  );
}
