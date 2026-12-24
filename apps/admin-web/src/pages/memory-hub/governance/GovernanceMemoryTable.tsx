/**
 * W4-8 · 治理列表：状态过滤 + 分页表格 + 归档 / 恢复操作。
 */
import { Button, Progress, Select, Space, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../../utils/timeFormat';
import { statusColor, statusLabelKey } from './labels';
import type { GovernanceMemory } from './types';

interface GovernanceMemoryTableProps {
  items: GovernanceMemory[];
  total: number;
  loading: boolean;
  page: number;
  pageSize: number;
  statusFilter: string | undefined;
  onStatusChange: (value: string | undefined) => void;
  onPageChange: (page: number, pageSize: number) => void;
  onArchive: (id: string) => void;
  onRestore: (id: string) => void;
  actingId: string | null;
}

const { Paragraph, Text } = Typography;

export default function GovernanceMemoryTable({
  items,
  total,
  loading,
  page,
  pageSize,
  statusFilter,
  onStatusChange,
  onPageChange,
  onArchive,
  onRestore,
  actingId,
}: GovernanceMemoryTableProps) {
  const { t } = useTranslation();

  const statusOptions = [
    { value: 'active', label: t('memoryGov.status.active') },
    { value: 'superseded', label: t('memoryGov.status.superseded') },
    { value: 'archived', label: t('memoryGov.status.archived') },
  ];

  const columns: TableProps<GovernanceMemory>['columns'] = [
    {
      title: t('memoryGov.list.colContent'),
      dataIndex: 'content',
      render: (content: string) => (
        <Paragraph ellipsis={{ rows: 2 }} style={{ marginBottom: 0 }}>
          {content}
        </Paragraph>
      ),
    },
    {
      title: t('memoryGov.list.colEmployee'),
      dataIndex: 'employeeId',
      width: 180,
      render: (value: string) => <Text type="secondary">{value}</Text>,
    },
    { title: t('memoryGov.list.colScope'), dataIndex: 'scope', width: 100 },
    {
      title: t('memoryGov.list.colImportance'),
      dataIndex: 'importance',
      width: 120,
      render: (value: number) => (
        <Progress percent={Math.round(value * 100)} size="small" showInfo={false} />
      ),
    },
    {
      title: t('memoryGov.list.colStatus'),
      dataIndex: 'status',
      width: 110,
      render: (status: string) => <Tag color={statusColor(status)}>{t(statusLabelKey(status))}</Tag>,
    },
    {
      title: t('memoryGov.list.colTime'),
      dataIndex: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('memoryGov.action.merge'),
      key: 'actions',
      width: 140,
      render: (_, record) => {
        const disabled = actingId !== null && actingId !== record.id;
        if (record.status === 'active') {
          return (
            <Button size="small" danger disabled={disabled} onClick={() => onArchive(record.id)}>
              {t('memoryGov.action.archive')}
            </Button>
          );
        }
        if (record.status === 'archived') {
          return (
            <Button size="small" disabled={disabled} onClick={() => onRestore(record.id)}>
              {t('memoryGov.action.restore')}
            </Button>
          );
        }
        return <Text type="secondary">—</Text>;
      },
    },
  ];

  return (
    <Space orientation="vertical" style={{ width: '100%' }} size={12}>
      <Select
        allowClear
        style={{ minWidth: 180 }}
        placeholder={t('memoryGov.list.filterStatus')}
        options={statusOptions}
        value={statusFilter}
        onChange={(value) => onStatusChange(value)}
      />
      <Table<GovernanceMemory>
        rowKey="id"
        columns={columns}
        dataSource={items}
        loading={loading}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          onChange: (nextPage, nextPageSize) => onPageChange(nextPage, nextPageSize),
        }}
      />
    </Space>
  );
}
