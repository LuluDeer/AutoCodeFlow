/**
 * 回调配置表（R40-W2）：任务级出站订阅配置只读展示。
 *
 * 视图刻意不带 secret（密文/明文都不下发）；启用态用 Tag 展示，来源（外部 API Key
 * 登记 vs 平台页面登记）用 createdByApiKeyId / createdByUserId 区分。
 */
import { Space, Table, Tag, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import type { CallbackConfig } from './types';
import { formatDateTime } from '../../utils/timeFormat';

interface ConfigTableProps {
  items: CallbackConfig[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  onPageChange: (page: number, pageSize: number) => void;
}

export function ConfigTable({
  items,
  total,
  page,
  pageSize,
  loading,
  onPageChange,
}: ConfigTableProps) {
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
      title: t('a2aCallbacks.col.callbackUrl'),
      dataIndex: 'callbackUrl',
      key: 'callbackUrl',
      render: (value: string) => (
        <Tooltip title={value}>
          <span className="sys-code">{value}</span>
        </Tooltip>
      ),
    },
    {
      title: t('a2aCallbacks.col.events'),
      dataIndex: 'events',
      key: 'events',
      render: (events: string[]) => (
        <Space size={[4, 4]} wrap>
          {events.map((event) => (
            <Tag key={event}>{event}</Tag>
          ))}
        </Space>
      ),
    },
    {
      title: t('a2aCallbacks.col.enabled'),
      dataIndex: 'enabled',
      key: 'enabled',
      render: (value: boolean) =>
        value ? (
          <Tag color="green">{t('a2aCallbacks.enabled.on')}</Tag>
        ) : (
          <Tag>{t('a2aCallbacks.enabled.off')}</Tag>
        ),
    },
    {
      title: t('a2aCallbacks.col.source'),
      key: 'source',
      render: (_: unknown, row: CallbackConfig) =>
        row.createdByApiKeyId != null
          ? t('a2aCallbacks.source.apiKey')
          : t('a2aCallbacks.source.user'),
    },
    {
      title: t('a2aCallbacks.col.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('a2aCallbacks.col.updatedAt'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      render: (value: string) => formatDateTime(value),
    },
  ];

  return (
    <Table<CallbackConfig>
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
