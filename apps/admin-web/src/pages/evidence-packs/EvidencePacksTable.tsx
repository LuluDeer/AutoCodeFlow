import { Button, Dropdown, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table';
import type { MenuProps } from 'antd';
import {
  CopyOutlined,
  DownOutlined,
  DownloadOutlined,
  FileTextOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';

import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import type { EvidencePacksCopy } from './locales';
import type {
  EvidencePackDownloadFormat,
  EvidencePackListItem,
  EvidencePackScopeType,
} from './types';
import {
  formatPackBytes,
  formatPeriodWindow,
  isRetentionActive,
  shortSha256,
} from './utils';

const { Text } = Typography;

const SCOPE_TAG_COLOR: Record<EvidencePackScopeType, string> = {
  employee: 'blue',
  project: 'purple',
  user: 'cyan',
};

interface EvidencePacksTableProps {
  items: EvidencePackListItem[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  hasActiveFilters: boolean;
  downloadingKey: string | null;
  copy: EvidencePacksCopy;
  onPageChange: (nextPage: number, nextPageSize: number) => void;
  onViewSummary: (pack: EvidencePackListItem) => void;
  onVerify: (pack: EvidencePackListItem) => void;
  onSeal: (pack: EvidencePackListItem) => void;
  onDownload: (pack: EvidencePackListItem, format: EvidencePackDownloadFormat) => void;
}

export default function EvidencePacksTable({
  items,
  total,
  page,
  pageSize,
  loading,
  hasActiveFilters,
  downloadingKey,
  copy,
  onPageChange,
  onViewSummary,
  onVerify,
  onSeal,
  onDownload,
}: EvidencePacksTableProps) {
  const handleCopy = async (value: string, successText: string) => {
    const ok = await copyText(value);
    if (ok) message.success(successText);
    else message.error(copy.toast.copyFailed);
  };

  const columns: ColumnsType<EvidencePackListItem> = [
    {
      title: copy.columns.title,
      dataIndex: 'title',
      key: 'title',
      width: 260,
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
            onClick={() => onViewSummary(record)}
          >
            {record.title}
          </Button>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.table.createdAtPrefix} {formatDateTime(record.createdAt)} ·{' '}
            {formatPackBytes(record.sizeBytes)}
          </Text>
        </Space>
      ),
    },
    {
      title: copy.columns.scope,
      key: 'scope',
      width: 210,
      render: (_val, record) => (
        <Space orientation="vertical" size={4}>
          <Tag color={SCOPE_TAG_COLOR[record.scopeType]} style={{ marginInlineEnd: 0 }}>
            {copy.scope[record.scopeType]}
          </Tag>
          <Space size={4} align="center">
            <Tooltip title={record.scopeId}>
              <Text
                code
                style={{
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  maxWidth: 148,
                  display: 'inline-block',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  verticalAlign: 'bottom',
                }}
              >
                {record.scopeId}
              </Text>
            </Tooltip>
            <Tooltip title={copy.actions.copyId}>
              <Button
                type="text"
                size="small"
                icon={<CopyOutlined />}
                aria-label={copy.actions.copyId}
                onClick={() => void handleCopy(record.scopeId, copy.toast.copiedId)}
              />
            </Tooltip>
          </Space>
        </Space>
      ),
    },
    {
      title: copy.columns.period,
      key: 'period',
      width: 190,
      render: (_val, record) => (
        <Tooltip
          title={`${formatDateTime(record.periodStart)} — ${formatDateTime(record.periodEnd)}`}
        >
          <Text style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
            {formatPeriodWindow(record.periodStart, record.periodEnd)}
          </Text>
        </Tooltip>
      ),
    },
    {
      title: copy.columns.summaryCounts,
      key: 'summaryCounts',
      width: 240,
      render: (_val, record) => {
        const c = record.summaryCounts;
        return (
          <Space wrap size={[4, 4]}>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {copy.chips.sessions} {c.sessions}
            </Tag>
            <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
              {copy.chips.deliverables} {c.deliverables}
            </Tag>
            <Tag color="purple" style={{ marginInlineEnd: 0 }}>
              {copy.chips.approvals} {c.approvals}
            </Tag>
            <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
              {copy.chips.auditEvents} {c.auditEvents}
            </Tag>
          </Space>
        );
      },
    },
    {
      title: copy.columns.sha256,
      dataIndex: 'sha256',
      key: 'sha256',
      width: 190,
      render: (sha256: string) => (
        <Space size={4} align="center">
          <Tooltip title={sha256}>
            <Text code style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
              {shortSha256(sha256)}
            </Text>
          </Tooltip>
          <Tooltip title={copy.actions.copySha256}>
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              aria-label={copy.actions.copySha256}
              onClick={() => void handleCopy(sha256, copy.toast.copiedSha256)}
            />
          </Tooltip>
        </Space>
      ),
    },
    {
      title: copy.columns.status,
      dataIndex: 'status',
      key: 'status',
      width: 112,
      render: (status: EvidencePackListItem['status']) => {
        if (status === 'sealed') {
          return (
            <Tag color="success" icon={<LockOutlined />}>
              {copy.status.sealed}
            </Tag>
          );
        }
        if (status === 'expired') {
          return <Tag>{copy.status.expired}</Tag>;
        }
        return <Tag color="processing">{copy.status.ready}</Tag>;
      },
    },
    {
      title: copy.columns.retentionUntil,
      dataIndex: 'retentionUntil',
      key: 'retentionUntil',
      width: 176,
      render: (_val, record) => {
        if (!record.retentionUntil) {
          return <Text type="secondary">{copy.table.retentionUnset}</Text>;
        }
        const active = isRetentionActive(record);
        return (
          <Space orientation="vertical" size={2}>
            <Text style={{ fontSize: 12 }}>{formatDateTime(record.retentionUntil)}</Text>
            <Tag
              color={active ? 'blue' : 'default'}
              style={{ marginInlineEnd: 0, width: 'fit-content' }}
            >
              {active ? copy.table.retentionActiveTag : copy.table.retentionExpiredTag}
            </Tag>
          </Space>
        );
      },
    },
    {
      title: copy.columns.actions,
      key: 'actions',
      fixed: 'right',
      width: 280,
      render: (_val, record) => {
        const isDownloading =
          downloadingKey === `${record.id}:json` ||
          downloadingKey === `${record.id}:markdown`;
        const canSeal = record.status === 'ready';
        const sealDisabledTip =
          record.status === 'sealed'
            ? copy.table.sealedCannotResealTip
            : record.status === 'expired'
              ? copy.table.expiredCannotSealTip
              : undefined;

        const downloadMenuItems: MenuProps['items'] = [
          {
            key: 'json',
            label: copy.actions.downloadJson,
            icon: <DownloadOutlined />,
            onClick: () => onDownload(record, 'json'),
          },
          {
            key: 'markdown',
            label: copy.actions.downloadMarkdown,
            icon: <FileTextOutlined />,
            onClick: () => onDownload(record, 'markdown'),
          },
        ];

        return (
          <Space size={4} wrap>
            <Button
              size="small"
              type="link"
              style={{ paddingInline: 4 }}
              icon={<FileTextOutlined />}
              data-testid={`pack-summary-btn-${record.id}`}
              onClick={() => onViewSummary(record)}
            >
              {copy.actions.viewSummary}
            </Button>

            <Button
              size="small"
              type="link"
              style={{ paddingInline: 4 }}
              icon={<SafetyCertificateOutlined />}
              data-testid={`pack-verify-btn-${record.id}`}
              onClick={() => onVerify(record)}
            >
              {copy.actions.verify}
            </Button>

            <Tooltip title={sealDisabledTip}>
              <span>
                <Button
                  size="small"
                  type="link"
                  style={{ paddingInline: 4 }}
                  icon={<LockOutlined />}
                  disabled={!canSeal}
                  data-testid={`pack-seal-btn-${record.id}`}
                  onClick={() => onSeal(record)}
                >
                  {copy.actions.seal}
                </Button>
              </span>
            </Tooltip>

            <Dropdown menu={{ items: downloadMenuItems }} trigger={['click']}>
              <Button
                size="small"
                type="link"
                style={{ paddingInline: 4 }}
                icon={<DownloadOutlined />}
                loading={isDownloading}
                data-testid={`pack-download-btn-${record.id}`}
              >
                <Space size={2}>
                  <span>{copy.actions.download}</span>
                  <DownOutlined style={{ fontSize: 10 }} />
                </Space>
              </Button>
            </Dropdown>
          </Space>
        );
      },
    },
  ];

  const pagination: TablePaginationConfig = {
    current: page,
    pageSize,
    total,
    showSizeChanger: true,
    pageSizeOptions: [10, 20, 50, 100],
    showTotal: (t) => copy.table.totalRecords(t),
    onChange: onPageChange,
  };

  return (
    <Table<EvidencePackListItem>
      rowKey="id"
      size="middle"
      loading={loading}
      dataSource={items}
      columns={columns}
      pagination={pagination}
      scroll={{ x: 1460 }}
      locale={{
        emptyText: hasActiveFilters ? copy.table.emptyFiltered : copy.table.empty,
      }}
      data-testid="evidence-packs-table"
    />
  );
}
