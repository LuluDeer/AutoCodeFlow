/**
 * R40-W2：订阅计划 Tab 面板（订阅列表 + 启停 / 通知开关 + 编辑 / 删除）。
 * 状态与回调由父页面通过 props 传入；面板只负责展示与交互编排。
 */
import { useTranslation } from 'react-i18next';
import {
  Button,
  Empty,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';

import type { Subscription } from './types';
import { periodTypeLabel, weekdayLabel } from './labels';
import LoadingState from '../../components/LoadingState';
import StateError from '../../components/StateError';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';

const { Text } = Typography;

interface SubscriptionListPanelProps {
  subs: Subscription[];
  loading: boolean;
  error: string | null;
  employeeName: (id: string) => string;
  onOpenModal: (sub: Subscription | null) => void;
  onToggleNotify: (sub: Subscription, next: boolean) => void;
  onToggleEnabled: (sub: Subscription, next: boolean) => void;
  onRemove: (sub: Subscription) => void;
  onRetry: () => void;
}

export function SubscriptionListPanel({
  subs,
  loading,
  error,
  employeeName,
  onOpenModal,
  onToggleNotify,
  onToggleEnabled,
  onRemove,
  onRetry,
}: SubscriptionListPanelProps) {
  const { t } = useTranslation();

  const subColumns = [
    {
      title: t('employeeDigests.column.employee'),
      dataIndex: 'employeeId',
      width: 150,
      render: (id: string) => employeeName(id),
    },
    {
      title: t('employeeDigests.column.periodType'),
      dataIndex: 'periodType',
      width: 96,
      render: (type: Subscription['periodType']) => (
        <Tag>{periodTypeLabel(t, type)}</Tag>
      ),
    },
    {
      title: t('employeeDigests.column.pushTime'),
      width: 130,
      render: (_: unknown, row: Subscription) => (
        <Space size={4} wrap>
          <Text>
            {String(row.hour).padStart(2, '0')}:
            {String(row.minute).padStart(2, '0')}
          </Text>
          {row.periodType === 'weekly' && (
            <Text type="secondary">· {weekdayLabel(t, row.weekday)}</Text>
          )}
        </Space>
      ),
    },
    {
      title: t('employeeDigests.column.notify'),
      dataIndex: 'notifyEnabled',
      width: 84,
      render: (value: boolean, row: Subscription) => (
        <Switch
          checked={value}
          onChange={(next) => onToggleNotify(row, next)}
        />
      ),
    },
    {
      title: t('employeeDigests.column.enabled'),
      dataIndex: 'enabled',
      width: 84,
      render: (value: boolean, row: Subscription) => (
        <Switch
          checked={value}
          onChange={(next) => onToggleEnabled(row, next)}
        />
      ),
    },
    {
      title: t('employeeDigests.column.lastLabel'),
      dataIndex: 'lastDeliveredPeriodLabel',
      width: 130,
      render: (value: string | null) =>
        value ?? <Text type="secondary">—</Text>,
    },
    {
      title: t('employeeDigests.column.actions'),
      width: 140,
      render: (_: unknown, row: Subscription) => (
        <Space size={4}>
          <Button type="link" size="small" onClick={() => onOpenModal(row)}>
            {t('employeeDigests.action.edit')}
          </Button>
          <Button
            type="link"
            size="small"
            danger
            onClick={(event) => {
              void dangerPopconfirm({
                title: t('employeeDigests.subscription.deleteConfirm'),
                event,
              }).then((confirmed) => {
                if (confirmed) onRemove(row);
              });
            }}
          >
            {t('employeeDigests.action.delete')}
          </Button>
        </Space>
      ),
    },
  ];

  if (loading) {
    return <LoadingState tip={t('employeeDigests.state.loading')} />;
  }
  if (error) {
    return <StateError error={error} onRetry={onRetry} />;
  }

  return (
    <Table
      rowKey="id"
      columns={subColumns}
      dataSource={subs}
      scroll={{ x: 814 }}
      pagination={false}
      locale={{
        emptyText: (
          <Empty description={t('employeeDigests.subscription.empty')} />
        ),
      }}
    />
  );
}
