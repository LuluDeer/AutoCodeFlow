import { Button, Skeleton } from 'antd';
import { useTranslation } from 'react-i18next';

import { formatChatGroupTime, type ChatGroupSummary } from '../chatGroupTypes';

export interface ChatGroupSidebarProps {
  groups: readonly ChatGroupSummary[];
  selectedId: string | null;
  loading: boolean;
  error: boolean;
  onSelect: (id: string) => void;
  onRetry: () => void;
}

/** 群列表侧栏：加载骨架 / 失败重试 / 空态 / 群卡片（未读徽标、成员数、最后消息预览）。 */
export function ChatGroupSidebar({
  groups,
  selectedId,
  loading,
  error,
  onSelect,
  onRetry,
}: ChatGroupSidebarProps) {
  const { t } = useTranslation();
  return (
    <aside className="acf-cg-sidebar" aria-label={t('chatGroups.list.aria')}>
      <div className="acf-cg-sidebar-title">{t('chatGroups.list.aria')}</div>
      {loading ? (
        <Skeleton active paragraph={{ rows: 4 }} />
      ) : error ? (
        <div className="acf-cg-error-text" role="alert" data-testid="chat-groups-error">
          {t('chatGroups.list.loadError')}{' '}
          <Button size="small" onClick={onRetry} data-testid="chat-groups-retry">
            {t('chatGroups.list.retry')}
          </Button>
        </div>
      ) : groups.length === 0 ? (
        <div className="acf-cg-placeholder" data-testid="chat-groups-empty">
          <div>
            <strong>{t('chatGroups.empty.title')}</strong>
            <div>{t('chatGroups.empty.description')}</div>
          </div>
        </div>
      ) : (
        <div className="acf-cg-group-list">
          {groups.map((group) => (
            <button
              key={group.id}
              type="button"
              className={`acf-cg-group-card${selectedId === group.id ? ' is-selected' : ''}`}
              data-testid={`chat-group-item-${group.id}`}
              aria-current={selectedId === group.id ? 'true' : undefined}
              onClick={() => onSelect(group.id)}
            >
              <span className="acf-cg-group-card-top">
                <span className="acf-cg-group-name">{group.name}</span>
                {group.unreadCount > 0 ? (
                  <span
                    className="acf-cg-unread"
                    data-testid={`chat-group-unread-${group.id}`}
                    aria-label={t('chatGroups.list.unreadAria', { count: group.unreadCount })}
                  >
                    {group.unreadCount}
                  </span>
                ) : null}
              </span>
              <span className="acf-cg-group-preview">
                {group.lastMessagePreview || t('chatGroups.list.noMessage')}
              </span>
              <span className="acf-cg-group-meta">
                {t('chatGroups.list.members', { count: group.memberCount })}
                {group.lastMessageAt ? ` · ${formatChatGroupTime(group.lastMessageAt)}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
