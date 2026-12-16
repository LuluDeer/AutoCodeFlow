import { useMemo } from 'react';
import { Button, Card, Empty, Space, Spin, Table, Tag, Tooltip, Typography } from 'antd';
import { PlusOutlined, SelectOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { EmployeeVersion, EmployeeVersionStatus } from '../../api/employees';
import PageSkeleton, { shouldShowPageSkeleton } from '../../components/PageSkeleton';
import StateError from '../../components/StateError';
import { useIsMobile } from '../../hooks/useIsMobile';
import { formatDateTime } from '../../utils/timeFormat';
import '../../i18n';

const { Text } = Typography;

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
  /** 新建版本请求在途：按钮进入 loading 并防重复点击。 */
  creating?: boolean;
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
  creating = false,
  onSelect,
  onCreate,
  onRetry,
}: VersionListProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();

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

  /** R10-06：≤768px 结构级卡片降级，关键列（版本/状态/发布时间/操作）首屏可达。 */
  const renderMobileCards = () => {
    if (loading) {
      return (
        <div style={{ textAlign: 'center', padding: 24 }}>
          <Spin />
        </div>
      );
    }
    if (sorted.length === 0) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('empDetail.version.empty')}
        />
      );
    }
    return (
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        {sorted.map((record) => (
          <Card
            key={record.id}
            size="small"
            data-testid="version-mobile-card"
            title={
              <Space wrap>
                <Tag>{`v${record.version}`}</Tag>
                {record.id === currentVersionId && (
                  <Tag color="green">{t('empDetail.version.current')}</Tag>
                )}
                <Tag color={STATUS_COLORS[record.status] || 'default'}>
                  {statusLabel(record.status)}
                </Tag>
              </Space>
            }
          >
            <Space orientation="vertical" size={6} style={{ width: '100%' }}>
              <div>
                <Text type="secondary">{`${t('empDetail.version.col.publishedAt')}: `}</Text>
                {record.publishedAt ? formatDateTime(record.publishedAt) : <span>—</span>}
              </div>
              <div>
                <Text type="secondary">{`${t('empDetail.version.col.changelog')}: `}</Text>
                {record.changelog || <span>—</span>}
              </div>
              <Button
                type="link"
                size="small"
                block
                icon={<SelectOutlined />}
                onClick={() => onSelect(record.id)}
              >
                {t('empDetail.version.select')}
              </Button>
            </Space>
          </Card>
        ))}
      </Space>
    );
  };

  return (
    <div>
      <Space style={{ marginBottom: 12 }}>
        <Tooltip title={disabledCreate ? t('empDetail.version.createDisabledArchived') : undefined}>
          <span>
            <Button
              type="primary"
              ghost
              icon={<PlusOutlined />}
              disabled={disabledCreate || creating}
              loading={creating}
              onClick={onCreate}
            >
              {t('empDetail.version.new')}
            </Button>
          </span>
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

      {loadError === null &&
        (isMobile ? (
          renderMobileCards()
        ) : (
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
                : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('empDetail.version.empty')} />,
            }}
          />
        ))}
    </div>
  );
}
