/**
 * W6-2 交接单详情抽屉。
 *
 * 只消费后端真实字段：基本信息 + 自动采集快照（分区展示，degraded 显式告警）。
 * 操作口径与后端一致——只有 draft 可改摘要 / 团队 / 接班人；发布由交班人或管理员
 * 触发；接收只有接班人本人或管理员可做（前端按同一判据展示按钮，鉴权仍在后端）。
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Descriptions, Drawer, Input, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { shiftHandoffsApi } from '../../api/shiftHandoff';
import type { ShiftHandoffView } from './types';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { useDrawerA11y } from '../../hooks/useDrawerA11y';
import HandoffContextSections from './HandoffContextSections';
import { STATUS_COLOR, statusLabel } from './labels';

const { Text } = Typography;

export interface HandoffDetailDrawerProps {
  open: boolean;
  handoff: ShiftHandoffView | null;
  loading?: boolean;
  currentUserId: string;
  isAdmin: boolean;
  onClose: () => void;
  onChanged: () => void;
}

export default function HandoffDetailDrawer({
  open,
  handoff,
  loading = false,
  currentUserId,
  isAdmin,
  onClose,
  onChanged,
}: HandoffDetailDrawerProps) {
  const { t } = useTranslation();
  const drawerA11y = useDrawerA11y();

  const [summary, setSummary] = useState('');
  const [teamKey, setTeamKey] = useState('');
  const [toUserId, setToUserId] = useState('');
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handoffId = handoff?.id;
  const serverSummary = handoff?.summary ?? '';
  const serverTeamKey = handoff?.teamKey ?? '';
  const serverToUserId = handoff?.toUserId ?? '';

  // 每次打开 / 切换交接单都以服务端字段重置草稿，避免上一单的内容串到下一单。
  useEffect(() => {
    if (!open || !handoffId) return;
    setSummary(serverSummary);
    setTeamKey(serverTeamKey);
    setToUserId(serverToUserId);
  }, [open, handoffId, serverSummary, serverTeamKey, serverToUserId]);

  const isDraft = handoff?.status === 'draft';
  const isSender = !!handoff && handoff.fromUserId === currentUserId;
  const isReceiver = !!handoff && handoff.toUserId === currentUserId;
  const canEdit = isDraft && (isSender || isAdmin);
  const canPublish = isDraft && (isSender || isAdmin);
  const canAck =
    handoff !== null &&
    (handoff.status === 'draft' || handoff.status === 'published') &&
    (isReceiver || isAdmin);

  const save = async () => {
    if (!handoff || saving) return;
    setSaving(true);
    try {
      await shiftHandoffsApi.update(handoff.id, {
        summary: summary.trim(),
        teamKey: teamKey.trim(),
        toUserId: toUserId.trim(),
      });
      message.success(t('shiftHandoff.detail.editSaved'));
      onChanged();
    } catch (error: unknown) {
      showApiError(error, t('shiftHandoff.detail.editFailed'));
    } finally {
      setSaving(false);
    }
  };

  const act = async (kind: 'publish' | 'ack') => {
    if (!handoff || submitting) return;
    setSubmitting(true);
    try {
      if (kind === 'publish') {
        await shiftHandoffsApi.publish(handoff.id);
        message.success(t('shiftHandoff.publishSuccess'));
      } else {
        await shiftHandoffsApi.ack(handoff.id);
        message.success(t('shiftHandoff.ackSuccess'));
      }
      onChanged();
    } catch (error: unknown) {
      showApiError(
        error,
        kind === 'publish' ? t('shiftHandoff.publishFailed') : t('shiftHandoff.ackFailed'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={640}
      keyboard
      destroyOnHidden
      title={t('shiftHandoff.detail.title')}
      afterOpenChange={drawerA11y.afterOpenChange}
    >
      <div ref={drawerA11y.contentRef} data-testid="shift-handoff-detail">
        {loading || !handoff ? (
          <Text type="secondary">{t('shiftHandoff.detail.loading')}</Text>
        ) : (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            <Descriptions size="small" column={1} bordered>
              <Descriptions.Item label={t('shiftHandoff.column.shift')}>
                {handoff.shiftLabel}
              </Descriptions.Item>
              <Descriptions.Item label={t('shiftHandoff.column.status')}>
                <Tag color={STATUS_COLOR[handoff.status]}>{statusLabel(t, handoff.status)}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('shiftHandoff.column.team')}>
                {handoff.teamKey || <Text type="secondary">{t('shiftHandoff.unassigned')}</Text>}
              </Descriptions.Item>
              <Descriptions.Item label={t('shiftHandoff.column.from')}>
                {`#${handoff.fromUserId}`}
              </Descriptions.Item>
              <Descriptions.Item label={t('shiftHandoff.column.to')}>
                {handoff.toUserId
                  ? `#${handoff.toUserId}`
                  : t('shiftHandoff.unassigned')}
              </Descriptions.Item>
              <Descriptions.Item label={t('shiftHandoff.column.handoffAt')}>
                {formatDateTime(handoff.handoffAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('shiftHandoff.detail.createdAt')}>
                {formatDateTime(handoff.createdAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('shiftHandoff.detail.publishedAt')}>
                {formatDateTime(handoff.publishedAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('shiftHandoff.detail.acknowledgedAt')}>
                {formatDateTime(handoff.acknowledgedAt)}
              </Descriptions.Item>
            </Descriptions>

            <div data-testid="shift-handoff-summary">
              <Text strong>{t('shiftHandoff.detail.summary')}</Text>
              {canEdit ? (
                <Input.TextArea
                  aria-label={t('shiftHandoff.detail.summary')}
                  rows={3}
                  maxLength={4000}
                  value={summary}
                  onChange={(event) => setSummary(event.target.value)}
                  style={{ marginTop: 8 }}
                />
              ) : (
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {handoff.summary || (
                    <Text type="secondary">{t('shiftHandoff.detail.summaryEmpty')}</Text>
                  )}
                </div>
              )}
            </div>

            {canEdit && (
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {t('shiftHandoff.detail.editHint')}
                </Text>
                <Space size={8} wrap>
                  <Input
                    style={{ width: 200 }}
                    aria-label={t('shiftHandoff.form.teamKey')}
                    placeholder={t('shiftHandoff.form.teamKeyPlaceholder')}
                    value={teamKey}
                    onChange={(event) => setTeamKey(event.target.value)}
                  />
                  <Input
                    style={{ width: 220 }}
                    aria-label={t('shiftHandoff.form.toUserId')}
                    placeholder={t('shiftHandoff.form.toUserIdPlaceholder')}
                    value={toUserId}
                    onChange={(event) => setToUserId(event.target.value)}
                  />
                  <Button loading={saving} onClick={() => void save()}>
                    {t('shiftHandoff.detail.edit')}
                  </Button>
                </Space>
              </Space>
            )}

            <div data-testid="shift-handoff-context">
              <Text strong>{t('shiftHandoff.detail.context')}</Text>
              <div style={{ marginTop: 8 }}>
                <HandoffContextSections context={handoff.context} />
              </div>
            </div>

            {(canPublish || canAck) && (
              <Space size={8} wrap>
                {canPublish && (
                  <Button
                    type="primary"
                    loading={submitting}
                    disabled={!handoff.toUserId}
                    onClick={() => void act('publish')}
                  >
                    {t('shiftHandoff.action.publish')}
                  </Button>
                )}
                {canAck && (
                  <Button type="primary" loading={submitting} onClick={() => void act('ack')}>
                    {t('shiftHandoff.action.ack')}
                  </Button>
                )}
                {canPublish && !handoff.toUserId && (
                  <Alert type="info" showIcon title={t('shiftHandoff.form.toUserIdHint')} />
                )}
              </Space>
            )}
          </Space>
        )}
      </div>
    </Drawer>
  );
}
