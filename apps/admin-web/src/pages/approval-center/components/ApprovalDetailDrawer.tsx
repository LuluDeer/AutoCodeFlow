import { Button, Descriptions, Drawer, Space, Tag, Typography } from 'antd';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../../utils/timeFormat';
import type { ApprovalItem } from '../types';
import { SelfApprovalNotice } from './SelfApprovalNotice';

/**
 * 待办详情抽屉：展示标题 / 摘要 / 发起人 / 目标员工 / 时间与催办徽标；
 * 处置跳转原页面（中心只读或未覆盖的口径都回到来源自身页面）。
 */
export function ApprovalDetailDrawer({
  item,
  open,
  onClose,
}: {
  item: ApprovalItem | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  if (!item) return null;

  const originPath = item.originPath;
  const sourceLabel = t(`approvalCenter.source.${item.source}`);

  return (
    <Drawer
      title={t('approvalCenter.drawer.title')}
      open={open}
      onClose={onClose}
      size={420}
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <SelfApprovalNotice />
        <div>
          <Typography.Text type="secondary">{sourceLabel}</Typography.Text>
          <Typography.Title level={4} style={{ margin: '4px 0 0' }}>
            {item.title}
          </Typography.Title>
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
            {formatDateTime(item.createdAt)}
          </Descriptions.Item>
          <Descriptions.Item label={t('approvalCenter.drawer.expiresAt')}>
            {item.expiresAt ? formatDateTime(item.expiresAt) : '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('approvalCenter.column.escalation')}>
            {item.escalationCount > 0 ? (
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
