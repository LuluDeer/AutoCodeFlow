import { Button, Empty, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table';
import {
  DownloadOutlined,
  EyeOutlined,
  SendOutlined,
} from '@ant-design/icons';

import { formatDateTime } from '../../utils/timeFormat';
import type { EnvPromotionCopy } from './locales';
import {
  BundleStatusTag,
  DualControlBadge,
  EnvRoutePill,
  Sha256Badge,
} from './PromotionBadges';
import type { PromotionBundleListItem } from './types';
import { formatBundleBytes } from './utils';

const { Text } = Typography;

interface EnvPromotionTableProps {
  items: PromotionBundleListItem[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  hasActiveFilters: boolean;
  exportingId: string | null;
  submittingId: string | null;
  copy: EnvPromotionCopy;
  onPageChange: (nextPage: number, nextPageSize: number) => void;
  onInspect: (bundle: PromotionBundleListItem) => void;
  onExport: (bundle: PromotionBundleListItem) => void;
  onQuickSubmit: (bundle: PromotionBundleListItem) => void;
}

export default function EnvPromotionTable({
  items,
  total,
  page,
  pageSize,
  loading,
  hasActiveFilters,
  exportingId,
  submittingId,
  copy,
  onPageChange,
  onInspect,
  onExport,
  onQuickSubmit,
}: EnvPromotionTableProps) {
  const columns: ColumnsType<PromotionBundleListItem> = [
    {
      title: copy.table.titleCol,
      dataIndex: 'title',
      key: 'title',
      width: 280,
      render: (_val, record) => (
        <Space orientation="vertical" size={2} style={{ minWidth: 0 }}>
          <Button
            type="link"
            style={{
              padding: 0,
              height: 'auto',
              textAlign: 'left',
              whiteSpace: 'normal',
              fontWeight: 500,
            }}
            data-testid={`env-promotion-row-title-${record.id}`}
            onClick={() => onInspect(record)}
          >
            {record.title}
          </Button>
          {record.changeNotes ? (
            <Tooltip title={record.changeNotes}>
              <Text
                type="secondary"
                ellipsis
                style={{ fontSize: 12, maxWidth: 256, display: 'inline-block' }}
              >
                {record.changeNotes}
              </Text>
            </Tooltip>
          ) : null}
          <Text type="secondary" style={{ fontSize: 11 }}>
            {formatDateTime(record.createdAt)} · {formatBundleBytes(record.sizeBytes)}
          </Text>
        </Space>
      ),
    },
    {
      title: copy.table.routeCol,
      key: 'route',
      width: 240,
      render: (_val, record) => (
        <EnvRoutePill
          sourceEnv={record.sourceEnv}
          targetEnv={record.targetEnv}
          copy={copy}
        />
      ),
    },
    {
      title: copy.table.assetsCol,
      key: 'assets',
      width: 170,
      render: (_val, record) => (
        <Space orientation="vertical" size={4}>
          <Tag style={{ marginInlineEnd: 0 }}>
            {copy.table.itemsCount(record.itemCount)}
          </Tag>
          <DualControlBadge
            requireDualControl={record.requireDualControl}
            copy={copy}
          />
        </Space>
      ),
    },
    {
      title: copy.table.integrityCol,
      dataIndex: 'contentHash',
      key: 'contentHash',
      width: 205,
      render: (hash: string) => <Sha256Badge hash={hash} copy={copy} />,
    },
    {
      title: copy.table.statusCol,
      dataIndex: 'status',
      key: 'status',
      width: 130,
      render: (status: PromotionBundleListItem['status']) => (
        <BundleStatusTag status={status} copy={copy} />
      ),
    },
    {
      title: copy.table.actorsCol,
      key: 'actors',
      width: 200,
      render: (_val, record) => (
        <Space orientation="vertical" size={2} style={{ fontSize: 12 }}>
          <Text style={{ fontSize: 12 }}>
            <Text type="secondary">{copy.table.createdBy}: </Text>
            {record.createdByUsername || record.createdBy}
          </Text>
          {record.approvedBy ? (
            <Text style={{ fontSize: 12 }}>
              <Text type="secondary">{copy.table.approvedBy}: </Text>
              {record.approvedByUsername || record.approvedBy}
            </Text>
          ) : null}
          {record.appliedBy ? (
            <Text style={{ fontSize: 12 }}>
              <Text type="secondary">{copy.table.appliedBy}: </Text>
              {record.appliedByUsername || record.appliedBy}
            </Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: copy.table.actionsCol,
      key: 'actions',
      width: 220,
      fixed: 'right',
      render: (_val, record) => (
        <Space wrap size={4}>
          <Button
            size="small"
            type="primary"
            ghost
            icon={<EyeOutlined />}
            data-testid={`env-promotion-inspect-${record.id}`}
            onClick={() => onInspect(record)}
          >
            {copy.actions.inspect}
          </Button>
          <Button
            size="small"
            icon={<DownloadOutlined />}
            loading={exportingId === record.id}
            data-testid={`env-promotion-export-${record.id}`}
            onClick={() => onExport(record)}
          >
            JSON
          </Button>
          {record.status === 'draft' ? (
            <Button
              size="small"
              icon={<SendOutlined />}
              loading={submittingId === record.id}
              data-testid={`env-promotion-submit-${record.id}`}
              onClick={() => onQuickSubmit(record)}
            >
              {copy.actions.submitApproval}
            </Button>
          ) : null}
        </Space>
      ),
    },
  ];

  const pagination: TablePaginationConfig = {
    current: page,
    pageSize,
    total,
    showSizeChanger: true,
    pageSizeOptions: ['10', '20', '50', '100'],
    showTotal: (t) => copy.table.totalRecords(t),
    onChange: onPageChange,
  };

  return (
    <div className="acf-promo-table-scroll">
      <Table<PromotionBundleListItem>
        rowKey="id"
        size="middle"
        loading={loading}
        columns={columns}
        dataSource={items}
        pagination={pagination}
        scroll={{ x: 1320 }}
        data-testid="env-promotion-table"
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={hasActiveFilters ? copy.table.emptyFiltered : copy.table.empty}
            />
          ),
        }}
      />
    </div>
  );
}
