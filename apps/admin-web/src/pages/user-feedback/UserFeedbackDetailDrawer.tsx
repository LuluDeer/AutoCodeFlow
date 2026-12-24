/**
 * W7-6：反馈详情与管理员分诊抽屉。
 *
 * 展示标题 / 标签 / 提交人 / 联系方式 / 票数 / 时间线 / 正文；所有登录用户可
 * 投票；创建者（open）或 ADMIN 可编辑 / 删除；ADMIN 额外可见分诊表单
 * （目标状态 / 优先级 / 管理员备注）。已关闭（closed）为终态，不再展示分诊表单。
 * 文案全走 i18n（unit `userFeedback`）。
 */
import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Input,
  Popconfirm,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { LikeOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { triageUserFeedback, voteUserFeedback } from '../../api/userFeedback';
import { categoryColor, priorityColor, statusColor } from './meta';
import {
  USER_FEEDBACK_PRIORITIES,
  USER_FEEDBACK_TRIAGE_STATUSES,
  type UserFeedback,
  type UserFeedbackPriority,
  type UserFeedbackTriageStatus,
  type UserFeedbackVoteResult,
} from './types';

interface UserFeedbackDetailDrawerProps {
  open: boolean;
  feedback: UserFeedback | null;
  isAdmin: boolean;
  onClose: () => void;
  onEdit: (feedback: UserFeedback) => void;
  onDelete: (feedback: UserFeedback) => void;
  onVoted: (id: string, result: UserFeedbackVoteResult) => void;
  onTriaged: (updated: UserFeedback) => void;
}

export default function UserFeedbackDetailDrawer({
  open,
  feedback,
  isAdmin,
  onClose,
  onEdit,
  onDelete,
  onVoted,
  onTriaged,
}: UserFeedbackDetailDrawerProps) {
  const { t } = useTranslation();

  const [voting, setVoting] = useState(false);
  const [triaging, setTriaging] = useState(false);
  const [triageStatus, setTriageStatus] =
    useState<UserFeedbackTriageStatus>('triaged');
  const [triagePriority, setTriagePriority] =
    useState<UserFeedbackPriority>('normal');
  const [triageNote, setTriageNote] = useState('');

  useEffect(() => {
    if (!feedback) return;
    setTriageStatus(
      feedback.status === 'open' ? 'triaged' : feedback.status,
    );
    setTriagePriority(feedback.priority);
    setTriageNote(feedback.adminNote ?? '');
  }, [feedback]);

  if (!feedback) return null;

  const closed = feedback.status === 'closed';

  const handleVote = async () => {
    setVoting(true);
    try {
      const result = await voteUserFeedback(feedback.id);
      onVoted(feedback.id, result);
    } catch (error: unknown) {
      showApiError(error, t('userFeedback.voteFailed'));
    } finally {
      setVoting(false);
    }
  };

  const handleTriage = async () => {
    if (!triageStatus) {
      message.error(t('userFeedback.triage.targetRequired'));
      return;
    }
    setTriaging(true);
    try {
      const updated = await triageUserFeedback(feedback.id, {
        status: triageStatus,
        priority: triagePriority,
        adminNote: triageNote.trim() || null,
      });
      message.success(t('userFeedback.triage.success'));
      onTriaged(updated);
    } catch (error: unknown) {
      showApiError(error, t('userFeedback.triage.failed'));
    } finally {
      setTriaging(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={640}
      destroyOnHidden
      title={t('userFeedback.detailTitle')}
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Space orientation="vertical" size={6} style={{ width: '100%' }}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {feedback.title}
          </Typography.Title>
          <Space size={6} wrap>
            <Tag color={categoryColor(feedback.category)}>
              {t(`userFeedback.category.${feedback.category}`)}
            </Tag>
            <Tag color={statusColor(feedback.status)}>
              {t(`userFeedback.status.${feedback.status}`)}
            </Tag>
            <Tag color={priorityColor(feedback.priority)}>
              {t(`userFeedback.priority.${feedback.priority}`)}
            </Tag>
            {feedback.anonymous ? (
              <Tag>{t('userFeedback.anonymousLabel')}</Tag>
            ) : null}
          </Space>
        </Space>

        <Space wrap size="small">
          <Button
            type={feedback.voted ? 'primary' : 'default'}
            icon={<LikeOutlined />}
            loading={voting}
            onClick={() => void handleVote()}
          >
            {t(feedback.voted ? 'userFeedback.votedLabel' : 'userFeedback.voteLabel')} ·{' '}
            {feedback.voteCount}
          </Button>
          {feedback.canEdit ? (
            <Button onClick={() => onEdit(feedback)}>
              {t('userFeedback.editLabel')}
            </Button>
          ) : null}
          {feedback.canEdit ? (
            <Popconfirm
              title={t('userFeedback.deleteConfirm')}
              okText={t('userFeedback.deleteLabel')}
              cancelText={t('userFeedback.cancelLabel')}
              onConfirm={() => onDelete(feedback)}
            >
              <Button danger>{t('userFeedback.deleteLabel')}</Button>
            </Popconfirm>
          ) : null}
        </Space>

        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label={t('userFeedback.detail.creator')}>
            {feedback.createdByUserId
              ? '#' + feedback.createdByUserId
              : t('userFeedback.anonymousLabel')}
          </Descriptions.Item>
          <Descriptions.Item label={t('userFeedback.detail.contact')}>
            {feedback.contact ?? t('userFeedback.detail.noContact')}
          </Descriptions.Item>
          <Descriptions.Item label={t('userFeedback.detail.votes')}>
            {feedback.voteCount}
          </Descriptions.Item>
          <Descriptions.Item label={t('userFeedback.detail.createdAt')}>
            {formatDateTime(feedback.createdAt)}
          </Descriptions.Item>
          <Descriptions.Item label={t('userFeedback.detail.updatedAt')}>
            {formatDateTime(feedback.updatedAt)}
          </Descriptions.Item>
          <Descriptions.Item label={t('userFeedback.detail.triagedAt')}>
            {feedback.triagedAt ? formatDateTime(feedback.triagedAt) : '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('userFeedback.detail.resolvedAt')}>
            {feedback.resolvedAt ? formatDateTime(feedback.resolvedAt) : '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('userFeedback.detail.adminNote')}>
            {feedback.adminNote ?? '—'}
          </Descriptions.Item>
        </Descriptions>

        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          <Typography.Text strong>
            {t('userFeedback.detail.content')}
          </Typography.Text>
          <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>
            {feedback.content}
          </Typography.Paragraph>
        </Space>

        {isAdmin ? (
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Typography.Text strong>{t('userFeedback.triage.title')}</Typography.Text>
            {closed ? (
              <Alert type="info" showIcon title={t('userFeedback.triage.closedHint')} />
            ) : (
              <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                  <Typography.Text>{t('userFeedback.triage.status')}</Typography.Text>
                  <Select<UserFeedbackTriageStatus>
                    value={triageStatus}
                    onChange={setTriageStatus}
                    aria-label={t('userFeedback.triage.status')}
                    style={{ width: '100%' }}
                    options={USER_FEEDBACK_TRIAGE_STATUSES.map((value) => ({
                      value,
                      label: t(`userFeedback.status.${value}`),
                    }))}
                  />
                </Space>
                <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                  <Typography.Text>{t('userFeedback.triage.priority')}</Typography.Text>
                  <Select<UserFeedbackPriority>
                    value={triagePriority}
                    onChange={setTriagePriority}
                    aria-label={t('userFeedback.triage.priority')}
                    style={{ width: '100%' }}
                    options={USER_FEEDBACK_PRIORITIES.map((value) => ({
                      value,
                      label: t(`userFeedback.priority.${value}`),
                    }))}
                  />
                </Space>
                <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                  <Typography.Text>{t('userFeedback.triage.adminNote')}</Typography.Text>
                  <Input.TextArea
                    value={triageNote}
                    onChange={(e) => setTriageNote(e.target.value)}
                    placeholder={t('userFeedback.triage.adminNotePlaceholder')}
                    aria-label={t('userFeedback.triage.adminNote')}
                    rows={3}
                    maxLength={5000}
                  />
                </Space>
                <Button
                  type="primary"
                  loading={triaging}
                  onClick={() => void handleTriage()}
                >
                  {t('userFeedback.triage.submit')}
                </Button>
              </Space>
            )}
          </Space>
        ) : null}
      </Space>
    </Drawer>
  );
}
