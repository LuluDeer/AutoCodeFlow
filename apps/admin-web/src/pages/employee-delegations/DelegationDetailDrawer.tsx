/**
 * R40-S4 委派详情抽屉：交接信息 + 事件时间线 + 按状态呈现接受/拒绝/完成/撤回动作。
 *
 * 前端只按状态决定按钮可见性；真实权限（grant/ADMIN）由后端 service 收口，
 * 越权动作会收到 403，toast 展示后端文案。
 */
import { useState } from 'react';
import {
  Button,
  Descriptions,
  Drawer,
  Input,
  Space,
  Tag,
  Timeline,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  acceptDelegation,
  cancelDelegation,
  completeDelegation,
  rejectDelegation,
} from './api';
import DelegationDispatchAction from './DelegationDispatchAction';
import { actionLabel, statusLabel, statusTagColor } from './statusMeta';
import type { DelegationDetail } from './types';

interface DelegationDetailDrawerProps {
  open: boolean;
  delegation: DelegationDetail | null;
  loading?: boolean;
  onClose: () => void;
  onChanged: () => void;
}

type ActionKind = 'idle' | 'reject' | 'complete';

export default function DelegationDetailDrawer({
  open,
  delegation,
  loading = false,
  onClose,
  onChanged,
}: DelegationDetailDrawerProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const currentUser = useAuthStore((s) => s.user);
  const [action, setAction] = useState<ActionKind>('idle');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!delegation) return null;

  const isInitiator = delegation.fromUserId === currentUser?.id;
  const isAdmin = currentUser?.role === 'admin';
  const canCancel = delegation.status === 'pending' && (isInitiator || isAdmin);

  const reset = () => {
    setAction('idle');
    setReason('');
    setNote('');
  };

  const run = async (
    fn: () => Promise<DelegationDetail>,
    successMsg: string,
  ) => {
    setSubmitting(true);
    try {
      await fn();
      message.success(successMsg);
      reset();
      onChanged();
    } catch (err: unknown) {
      showApiError(err, t('delegations.actionFail'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleAccept = () =>
    run(() => acceptDelegation(delegation.id), t('delegations.acceptSuccess'));

  const handleReject = () => {
    if (!reason.trim()) return;
    return run(
      () => rejectDelegation(delegation.id, reason.trim()),
      t('delegations.rejectSuccess'),
    );
  };

  const handleComplete = () =>
    run(
      () => completeDelegation(delegation.id, note.trim() || undefined),
      t('delegations.completeSuccess'),
    );

  const handleCancel = () =>
    run(() => cancelDelegation(delegation.id), t('delegations.cancelSuccess'));

  return (
    <Drawer
      title={delegation.title}
      open={open}
      onClose={onClose}
      size={560}
      destroyOnHidden
    >
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        <Tag color={statusTagColor(delegation.status)}>
          {statusLabel(t, delegation.status)}
        </Tag>

        <DelegationDispatchAction delegation={delegation} onChanged={onChanged} />

        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label={t('delegations.fieldFromEmployee')}>
            {delegation.fromEmployeeName ?? delegation.fromEmployeeId}
          </Descriptions.Item>
          <Descriptions.Item label={t('delegations.fieldToEmployee')}>
            {delegation.toEmployeeName ?? delegation.toEmployeeId}
          </Descriptions.Item>
          <Descriptions.Item label={t('delegations.fieldInitiator')}>
            {delegation.fromUsername ?? `#${delegation.fromUserId}`}
          </Descriptions.Item>
          {delegation.dueAt && (
            <Descriptions.Item label={t('delegations.fieldDueAt')}>
              {formatDateTime(delegation.dueAt)}
            </Descriptions.Item>
          )}
          {delegation.workItemId && (
            <Descriptions.Item label={t('delegations.fieldWorkItem')}>
              {delegation.workItemId}
            </Descriptions.Item>
          )}
          <Descriptions.Item label={t('delegations.createdAt')}>
            {formatDateTime(delegation.createdAt)}
          </Descriptions.Item>
          {delegation.roundtableRoomId && (
            <Descriptions.Item
              label={t('delegations.fieldRoundtableSource')}
            >
              <Button
                type="link"
                size="small"
                style={{ padding: 0, minHeight: 24, minWidth: 24 }}
                data-testid="delegation-view-roundtable-source"
                onClick={() =>
                  navigate(
                    `/roundtables?roomId=${encodeURIComponent(delegation.roundtableRoomId ?? '')}`,
                  )
                }
              >
                {t('delegations.viewRoundtableSource')}
              </Button>
            </Descriptions.Item>
          )}
        </Descriptions>

        <div>
          <Typography.Text type="secondary">
            {t('delegations.fieldHandoffNote')}
          </Typography.Text>
          <div style={{ whiteSpace: 'pre-wrap' }}>{delegation.handoffNote}</div>
        </div>

        {delegation.expectedOutcome && (
          <div>
            <Typography.Text type="secondary">
              {t('delegations.fieldExpectedOutcome')}
            </Typography.Text>
            <div style={{ whiteSpace: 'pre-wrap' }}>
              {delegation.expectedOutcome}
            </div>
          </div>
        )}

        {delegation.rejectReason && (
          <div>
            <Typography.Text type="secondary">
              {t('delegations.fieldRejectReason')}
            </Typography.Text>
            <div style={{ whiteSpace: 'pre-wrap' }}>
              {delegation.rejectReason}
            </div>
          </div>
        )}

        {/* 动作区：按状态呈现；无权动作后端会 403。 */}
        {delegation.status === 'pending' && (
          <Space wrap>
            <Button type="primary" loading={submitting} onClick={handleAccept}>
              {t('delegations.actionAccept')}
            </Button>
            <Button
              danger
              onClick={() => setAction(action === 'reject' ? 'idle' : 'reject')}
            >
              {t('delegations.actionReject')}
            </Button>
            {canCancel && (
              <Button loading={submitting} onClick={handleCancel}>
                {t('delegations.actionCancel')}
              </Button>
            )}
          </Space>
        )}

        {action === 'reject' && (
          <div>
            <Input.TextArea
              rows={3}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('delegations.reasonPlaceholder')}
            />
            <Space style={{ marginTop: 8 }}>
              <Button
                danger
                loading={submitting}
                disabled={!reason.trim()}
                onClick={handleReject}
              >
                {t('delegations.confirmReject')}
              </Button>
              <Button onClick={() => setAction('idle')}>
                {t('common.cancel')}
              </Button>
            </Space>
          </div>
        )}

        {delegation.status === 'accepted' && (
          <Space wrap orientation="vertical" style={{ width: '100%' }}>
            <Button
              type="primary"
              loading={submitting}
              onClick={() =>
                setAction(action === 'complete' ? 'idle' : 'complete')
              }
            >
              {t('delegations.actionComplete')}
            </Button>
            {action === 'complete' && (
              <div>
                <Input.TextArea
                  rows={2}
                  maxLength={2000}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={t('delegations.notePlaceholder')}
                />
                <Space style={{ marginTop: 8 }}>
                  <Button
                    type="primary"
                    loading={submitting}
                    onClick={handleComplete}
                  >
                    {t('delegations.confirmComplete')}
                  </Button>
                  <Button onClick={() => setAction('idle')}>
                    {t('common.cancel')}
                  </Button>
                </Space>
              </div>
            )}
          </Space>
        )}

        <div>
          <Typography.Text strong>
            {t('delegations.timelineTitle')}
          </Typography.Text>
          <Timeline
            style={{ marginTop: 12 }}
            items={(delegation.events ?? []).map((event) => ({
              children: (
                <div>
                  <div>
                    {actionLabel(t, event.action)}
                    {event.note ? `：${event.note}` : ''}
                  </div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {formatDateTime(event.createdAt)}
                  </Typography.Text>
                </div>
              ),
            }))}
          />
        </div>
      </Space>

      {loading && (
        <Typography.Text type="secondary">
          {t('delegations.loading')}
        </Typography.Text>
      )}
    </Drawer>
  );
}
