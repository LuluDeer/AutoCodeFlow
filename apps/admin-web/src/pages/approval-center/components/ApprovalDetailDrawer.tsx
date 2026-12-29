import { Button, Descriptions, Drawer, Space, Tag, Typography } from 'antd';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import ApprovalRiskHighlightCard from '../../../components/approvals/ApprovalRiskHighlightCard';
import { formatDateTime } from '../../../utils/timeFormat';
import { resolveApprovalSourceLabel, type ApprovalItem } from '../types';
import { isApprovalExpired } from '../expiry';
import { buildApprovalRiskInput } from './approval-risk';
import { SelfApprovalNotice } from './SelfApprovalNotice';

/**
 * 待办详情抽屉：展示高风险指令高亮与防误点确认门禁、标题 / 摘要 / 发起人 / 目标员工 / 时间与催办徽标；
 * 处置可直接放行或拒绝，亦可跳转原页面处理。
 */
export function ApprovalDetailDrawer({
  item,
  open,
  onClose,
  acting = false,
  onApprove,
  onReject,
}: {
  item: ApprovalItem | null;
  open: boolean;
  onClose: () => void;
  acting?: boolean;
  onApprove?: (target: ApprovalItem) => Promise<void> | void;
  onReject?: (target: ApprovalItem) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  if (!item) return null;

  const originPath = item.originPath;
  const sourceLabel = resolveApprovalSourceLabel(item.source, t);
  const riskInput = buildApprovalRiskInput(item);
  const expired = isApprovalExpired(item);

  return (
    <Drawer
      title={t('approvalCenter.drawer.title')}
      open={open}
      onClose={onClose}
      size={520}
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <SelfApprovalNotice />
        <div>
          <Typography.Text type="secondary">{sourceLabel}</Typography.Text>
          <Typography.Title level={4} style={{ margin: '4px 0 0' }}>
            {item.title}
          </Typography.Title>
        </div>
        <div
          title={expired ? t('approvalCenter.expiry.actionDisabled') : undefined}
        >
          {expired ? (
            <Typography.Text
              type="danger"
              data-testid="approval-expired-hint"
              style={{ display: 'block', marginBottom: 8 }}
            >
              {t('approvalCenter.expiry.actionDisabled')}
            </Typography.Text>
          ) : null}
          <ApprovalRiskHighlightCard
            {...riskInput}
            pending
            acting={acting}
            disabled={expired}
            confirmMode="auto"
            onConfirmApprove={
              onApprove
                ? () => {
                    if (isApprovalExpired(item)) return;
                    return onApprove(item);
                  }
                : undefined
            }
            onReject={
              onReject
                ? () => {
                    if (isApprovalExpired(item)) return;
                    onReject(item);
                  }
                : undefined
            }
          />
        </div>
        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label={t('approvalCenter.drawer.summary')}>
            {item.summary ?? '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('approvalCenter.drawer.requester')}>
            {item.requesterId ?? '—'}
          </Descriptions.Item>
          {item.decisionBasis === 'delegation' || item.onBehalfOfUserId ? (
            <Descriptions.Item
              label={t('approvalCenter.delegation.basisLabel')}
            >
              <Tag color="purple" data-testid="approval-delegation-badge">
                {t('approvalCenter.delegation.onBehalfOf', {
                  name:
                    item.onBehalfOfUsername ?? item.onBehalfOfUserId ?? '—',
                })}
              </Tag>
            </Descriptions.Item>
          ) : null}
          <Descriptions.Item label={t('approvalCenter.drawer.employee')}>
            {item.employeeId ?? '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('approvalCenter.drawer.createdAt')}>
            {item.createdAt ? formatDateTime(item.createdAt) : '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('approvalCenter.drawer.expiresAt')}>
            {item.expiresAt ? (
              <Space size={6} wrap>
                <span>{formatDateTime(item.expiresAt)}</span>
                {expired ? (
                  <Tag color="red" data-testid="approval-expired-tag">
                    {t('approvalCenter.expiry.expired')}
                  </Tag>
                ) : null}
              </Space>
            ) : (
              '—'
            )}
          </Descriptions.Item>
          <Descriptions.Item label={t('approvalCenter.column.escalation')}>
            {typeof item.escalationCount === 'number' && item.escalationCount > 0 ? (
              <Tag color="orange">
                {t('approvalCenter.escalation.badge', {
                  count: item.escalationCount,
                })}
              </Tag>
            ) : (
              '—'
            )}
          </Descriptions.Item>
        </Descriptions>
        {originPath ? (
          <Button
            type="primary"
            onClick={() => {
              navigate(originPath);
              onClose();
            }}
          >
            {t('approvalCenter.drawer.openOrigin')}
          </Button>
        ) : null}
      </Space>
    </Drawer>
  );
}
