/**
 * 投递记录表（R40-W2）：账本行只读展示 + 手动重投入口。
 *
 * 状态口径：pending 等待下一次退避投递；delivering 正在投递；succeeded 成功；
 * dead 达到最大尝试次数或确定性失败（SSRF 拒绝/密钥不可解密），不再自动重试。
 */
import { Popconfirm, Space, Table, Tag, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import type { CallbackDelivery, CallbackDeliveryStatus } from './types';
import { formatDateTime } from '../../utils/timeFormat';

const STATUS_COLOR: Record<CallbackDeliveryStatus, string> = {
  pending: 'orange',
  delivering: 'blue',
  succeeded: 'green',
  dead: 'red',
};

interface DeliveryTableProps {
  items: CallbackDelivery[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  redeliveringId: string | null;
  onPageChange: (page: number, pageSize: number) => void;
  onRedeliver: (row: CallbackDelivery) => void;
}

export function DeliveryTable({
  items,
  total,
  page,
  pageSize,
  loading,
  redeliveringId,
  onPageChange,
  onRedeliver,
}: DeliveryTableProps) {
  const { t } = useTranslation();

  const columns = [
    {
      title: t('a2aCallbacks.col.taskId'),
      dataIndex: 'taskId',
      key: 'taskId',
      render: (value: string) => (
        <Tooltip title={value}>
          <span className="sys-code">{value}</span>
        </Tooltip>
      ),
    },
    {
      title: t('a2aCallbacks.col.event'),
      dataIndex: 'event',
      key: 'event',
      render: (value: string) => <Tag>{value}</Tag>,
    },
    {
      title: t('a2aCallbacks.col.status'),
      dataIndex: 'status',
      key: 'status',
      render: (value: CallbackDeliveryStatus) => (
        <Tag
          color={STATUS_COLOR[value]}
          data-testid={`delivery-status-${value}`}
        >
          {t(`a2aCallbacks.status.${value}`)}
        </Tag>
      ),
    },
    {
      title: t('a2aCallbacks.col.attemptCount'),
      dataIndex: 'attemptCount',
      key: 'attemptCount',
      width: 110,
    },
    {
      title: t('a2aCallbacks.col.lastStatusCode'),
      dataIndex: 'lastStatusCode',
      key: 'lastStatusCode',
      render: (value: number | null) => value ?? '—',
    },
    {
      title: t('a2aCallbacks.col.nextAttemptAt'),
      dataIndex: 'nextAttemptAt',
      key: 'nextAttemptAt',
      render: (value: string | null) => (value ? formatDateTime(value) : '—'),
    },
    {
      title: t('a2aCallbacks.col.lastError'),
      dataIndex: 'lastError',
      key: 'lastError',
      render: (value: string | null) =>
        value ? (
          <Tooltip title={value}>
            <span className="sys-code">{value}</span>
          </Tooltip>
        ) : (
          '—'
        ),
    },
    {
      title: t('a2aCallbacks.col.succeededAt'),
      dataIndex: 'succeededAt',
      key: 'succeededAt',
      render: (value: string | null) => (value ? formatDateTime(value) : '—'),
    },
    {
      title: t('a2aCallbacks.col.actions'),
      key: 'actions',
      render: (_: unknown, row: CallbackDelivery) => (
        <Popconfirm
          title={t('a2aCallbacks.redeliver.confirmTitle')}
          description={t('a2aCallbacks.redeliver.confirmBody')}
          okText={t('a2aCallbacks.redeliver.okText')}
          cancelText={t('common.cancel')}
          onConfirm={() => onRedeliver(row)}
        >
          <Space>
            <a
              data-testid={`delivery-redeliver-${row.id}`}
              style={{ cursor: 'pointer' }}
              aria-disabled={redeliveringId !== null}
            >
              {redeliveringId === row.id
                ? t('a2aCallbacks.redeliver.busy')
                : t('a2aCallbacks.redeliver.label')}
            </a>
          </Space>
        </Popconfirm>
      ),
    },
  ];

  return (
    <Table<CallbackDelivery>
      rowKey="id"
      size="middle"
      loading={loading}
      dataSource={items}
      columns={columns}
      scroll={{ x: 'max-content' }}
      pagination={{
        current: page,
        pageSize,
        total,
        showSizeChanger: true,
        pageSizeOptions: [20, 50, 100],
        showTotal: (count) => t('a2aCallbacks.count', { count }),
        onChange: (nextPage, nextPageSize) => {
          onPageChange(nextPage, nextPageSize);
        },
      }}
    />
  );
}
