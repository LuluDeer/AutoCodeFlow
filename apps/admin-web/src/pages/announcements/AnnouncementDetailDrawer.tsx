/**
 * W7-1：公告详情抽屉（Drawer 使用 `size`，不传 width）。
 *
 * 展示状态 / 优先级 / 受众 / 时间与正文；提供已读按钮与管理员操作入口
 * （编辑 / 发布 / 归档 / 删除）。所有文案走 i18n（unit `announcements`）。
 */
import {
  Button,
  Descriptions,
  Drawer,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import type {
  Announcement,
  AnnouncementAudienceType,
  AnnouncementPriority,
  AnnouncementStatus,
} from './types';

interface AnnouncementDetailDrawerProps {
  open: boolean;
  announcement: Announcement | null;
  loading: boolean;
  error: unknown;
  admin: boolean;
  onClose: () => void;
  onRetry: () => void;
  onMarkRead: (announcement: Announcement) => void;
  onEdit: (announcement: Announcement) => void;
  onPublish: (announcement: Announcement) => void;
  onArchive: (announcement: Announcement) => void;
  onDelete: (announcement: Announcement) => void;
}

const STATUS_COLOR: Record<AnnouncementStatus, string> = {
  draft: 'gold',
  published: 'green',
  archived: 'default',
};

const PRIORITY_COLOR: Record<AnnouncementPriority, string> = {
  normal: 'default',
  important: 'orange',
  urgent: 'red',
};

export default function AnnouncementDetailDrawer({
  open,
  announcement,
  loading,
  error,
  admin,
  onClose,
  onRetry,
  onMarkRead,
  onEdit,
  onPublish,
  onArchive,
  onDelete,
}: AnnouncementDetailDrawerProps) {
  const { t } = useTranslation();

  const audienceLabel = (type: AnnouncementAudienceType) =>
    t(`announcements.audience.${type}`);

  const renderAudience = (item: Announcement) => {
    if (item.audienceType === 'role') {
      return (
        <Space size="small" wrap>
          <Tag>{audienceLabel(item.audienceType)}</Tag>
          <span>{item.audienceRoles.join(', ')}</span>
        </Space>
      );
    }
    if (item.audienceType === 'project') {
      return (
        <Space size="small" wrap>
          <Tag>{audienceLabel(item.audienceType)}</Tag>
          <span>{item.audienceProjectIds.join(', ')}</span>
        </Space>
      );
    }
    return <Tag>{audienceLabel(item.audienceType)}</Tag>;
  };

  const renderBody = () => {
    if (loading && !announcement) {
      return <Spin />;
    }
    if (error && announcement) {
      return <StateError error={error} onRetry={onRetry} />;
    }
    if (!announcement) return null;

    const canMarkRead =
      !announcement.read && announcement.status === 'published';

    return (
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Space wrap size="small">
          <Tag color={STATUS_COLOR[announcement.status] ?? 'default'}>
            {t(`announcements.status.${announcement.status}`)}
          </Tag>
          <Tag color={PRIORITY_COLOR[announcement.priority] ?? 'default'}>
            {t(`announcements.priority.${announcement.priority}`)}
          </Tag>
          {announcement.pinned ? (
            <Tag color="blue">{t('announcements.pinnedBadge')}</Tag>
          ) : null}
          {announcement.status === 'published' ? (
            <Tag color={announcement.read ? 'green' : 'red'}>
              {t(
                announcement.read
                  ? 'announcements.readBadge'
                  : 'announcements.unreadBadge',
              )}
            </Tag>
          ) : null}
        </Space>

        <Typography.Title level={4} style={{ margin: 0 }}>
          {announcement.title}
        </Typography.Title>

        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label={t('announcements.detail.status')}>
            {t(`announcements.status.${announcement.status}`)}
          </Descriptions.Item>
          <Descriptions.Item label={t('announcements.detail.priority')}>
            {t(`announcements.priority.${announcement.priority}`)}
          </Descriptions.Item>
          <Descriptions.Item label={t('announcements.detail.category')}>
            {announcement.category ?? '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('announcements.detail.audience')}>
            {renderAudience(announcement)}
          </Descriptions.Item>
          <Descriptions.Item label={t('announcements.detail.publishedAt')}>
            {announcement.publishedAt
              ? formatDateTime(announcement.publishedAt)
              : '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('announcements.detail.expiresAt')}>
            {announcement.expiresAt
              ? formatDateTime(announcement.expiresAt)
              : t('announcements.detail.neverExpire')}
          </Descriptions.Item>
          <Descriptions.Item label={t('announcements.detail.createdAt')}>
            {formatDateTime(announcement.createdAt)}
          </Descriptions.Item>
          <Descriptions.Item label={t('announcements.detail.creator')}>
            {'#' + announcement.createdByUserId}
          </Descriptions.Item>
          <Descriptions.Item label={t('announcements.detail.readState')}>
            {announcement.status === 'published' ? (
              <Tag color={announcement.read ? 'green' : 'red'}>
                {t(
                  announcement.read
                    ? 'announcements.readBadge'
                    : 'announcements.unreadBadge',
                )}
              </Tag>
            ) : (
              '—'
            )}
          </Descriptions.Item>
        </Descriptions>

        <div>
          <Typography.Text strong>
            {t('announcements.detail.content')}
          </Typography.Text>
          <Typography.Paragraph
            style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}
          >
            {announcement.content}
          </Typography.Paragraph>
        </div>

        <Space wrap>
          {canMarkRead ? (
            <Button
              type="primary"
              onClick={() => onMarkRead(announcement)}
            >
              {t('announcements.markReadLabel')}
            </Button>
          ) : null}
          {admin && announcement.status !== 'archived' ? (
            <Button onClick={() => onEdit(announcement)}>
              {t('announcements.editLabel')}
            </Button>
          ) : null}
          {admin && announcement.status === 'draft' ? (
            <Popconfirm
              title={t('announcements.publishConfirm')}
              okText={t('announcements.publishLabel')}
              cancelText={t('announcements.cancelLabel')}
              onConfirm={() => onPublish(announcement)}
            >
              <Button>{t('announcements.publishLabel')}</Button>
            </Popconfirm>
          ) : null}
          {admin && announcement.status !== 'archived' ? (
            <Popconfirm
              title={t('announcements.archiveConfirm')}
              okText={t('announcements.archiveLabel')}
              cancelText={t('announcements.cancelLabel')}
              onConfirm={() => onArchive(announcement)}
            >
              <Button>{t('announcements.archiveLabel')}</Button>
            </Popconfirm>
          ) : null}
          {admin ? (
            <Popconfirm
              title={t('announcements.deleteConfirm')}
              okText={t('announcements.deleteLabel')}
              cancelText={t('announcements.cancelLabel')}
              onConfirm={() => onDelete(announcement)}
            >
              <Button danger>{t('announcements.deleteLabel')}</Button>
            </Popconfirm>
          ) : null}
        </Space>
      </Space>
    );
  };

  return (
    <Drawer
      open={open}
      size="large"
      title={t('announcements.detailTitle')}
      onClose={onClose}
    >
      {renderBody()}
    </Drawer>
  );
}
