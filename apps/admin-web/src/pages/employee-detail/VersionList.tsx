import { useMemo } from 'react';
import { Button, Space, Table, Tag, Empty, Tooltip } from 'antd';
import { PlusOutlined, SelectOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { EmployeeVersion, EmployeeVersionStatus } from '../../api/employees';
import PageSkeleton, { shouldShowPageSkeleton } from '../../components/PageSkeleton';
import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import '../../i18n';

const STATUS_COLORS: Record<EmployeeVersionStatus, string> = {
  draft: 'default',
  published: 'green',
  deprecated: 'default',
};

interface VersionListProps {
  versions: EmployeeVersion[];
  currentVersionId?: string | null;
  selectedId?: string | null;
  loading: boolean;
  loadError: unknown;
  disabledCreate: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRetry: () => void;
}

/** 版本列表（倒序）：版本号、状态、发布时间、changelog。 */
export default function VersionList({
  versions,
  currentVersionId,
  selectedId,
  loading,
  loadError,
  disabledCreate,
  onSelect,
  onCreate,
  onRetry,
}: VersionListProps) {
  const { t } = useTranslation();

  // 防御性倒序：后端契约已是倒序（§2.4），这里再按 version 降序兜底，避免旧后端/
  // 测试夹具乱序时页面呈现错序。
  const sorted = useMemo(
    () => [...versions].sort((a, b) => b.version - a.version),
    [versions],
  );

  const statusLabel = (status: EmployeeVersionStatus): string =>
    t(`empDetail.version.status.${status}`);

  const columns = [
    {
      title: t('empDetail.version.col.version'),
      dataIndex: 'version',
      key: 'version',
      width: 110,
      render: (version: number, record: EmployeeVersion) => (
        <Space>
          <Tag>{`v${version}`}</Tag>
          {record.id === currentVersionId && (
            <Tag color="green">{t('empDetail.version.current')}</Tag>
          )}
        </Space>
      ),
    },
    {
      title: t('empDetail.version.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 120,
      render: (status: EmployeeVersionStatus) => (
        <Tag color={STATUS_COLORS[status] || 'default'}>{statusLabel(status)}</Tag>
      ),
    },
    {
      title: t('empDetail.version.col.publishedAt'),
      dataIndex: 'publishedAt',
      key: 'publishedAt',
      width: 180,
      render: (value?: string | null) => (value ? formatDateTime(value) : <span>—</span>),
    },
    {
      title: t('empDetail.version.col.changelog'),
      dataIndex: 'changelog',
      key: 'changelog',
      ellipsis: true,
      render: (value?: string | null) => value || <span>—</span>,
    },
    {
      title: t('empDetail.version.col.actions'),
      key: 'actions',
      width: 120,
      render: (_: unknown, record: EmployeeVersion) => (
        <Button
          type="link"
          size="small"
          icon={<SelectOutlined />}
          onClick={() => onSelect(record.id)}
        >
          {t('empDetail.version.select')}
        </Button>
      ),
    },
  ];

  return (
    <div>
      <Space style={{ marginBottom: 12 }}>
        <Tooltip title={disabledCreate ? t('empDetail.version.createDisabledArchived') : undefined}>
          <Button
            type="primary"
            ghost
            icon={<PlusOutlined />}
            disabled={disabledCreate}
            onClick={onCreate}
          >
            {t('empDetail.version.new')}
          </Button>
        </Tooltip>
      </Space>

      {loadError !== null && !loading && (
        <StateError
          error={loadError}
          title={t('empDetail.version.loadFail')}
          onRetry={onRetry}
          style={{ marginBottom: 16 }}
        />
      )}

      <Table
        columns={columns}
        dataSource={sorted}
        rowKey="id"
        loading={loading}
        rowSelection={{
          type: 'radio',
          selectedRowKeys: selectedId ? [selectedId] : [],
          onSelect: (record) => onSelect(record.id),
        }}
        locale={{
          emptyText: shouldShowPageSkeleton(loading, loadError, versions.length)
            ? <PageSkeleton variant="table" rows={3} />
            : (loadError
              ? null
              : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('empDetail.version.empty')} />),
        }}
      />
    </div>
  );
}
