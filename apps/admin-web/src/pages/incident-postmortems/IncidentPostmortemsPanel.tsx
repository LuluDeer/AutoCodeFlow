/**
 * W16-11 事故复盘列表面板。
 *
 * 数据来自 `/api/incident-postmortems`：分页列表 + 等级/状态过滤 + 新建抽屉 +
 * 详情抽屉 + 一键发布。非 ADMIN 的读面由后端恒收口为 published（前端不另做角色假设）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import { Button, Empty, Progress, Select, Space, Table, Tag } from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import {
  listIncidentPostmortems,
  publishIncidentPostmortem,
} from '../../api/incidentPostmortems';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import IncidentPostmortemCreateDrawer from './IncidentPostmortemCreateDrawer';
import IncidentPostmortemDetailDrawer from './IncidentPostmortemDetailDrawer';
import {
  INCIDENT_POSTMORTEM_SEVERITIES,
  INCIDENT_POSTMORTEM_STATUSES,
  severityColor,
  statusColor,
} from './labels';
import type {
  IncidentPostmortem,
  IncidentPostmortemSeverity,
  IncidentPostmortemStatus,
} from './types';

const DEFAULT_PAGE_SIZE = 20;

function progressOf(items: IncidentPostmortem['actionItems']): number {
  const active = items.filter((it) => it.status !== 'cancelled');
  if (active.length === 0) return 0;
  const done = active.filter((it) => it.status === 'done').length;
  return Math.round((done / active.length) * 100);
}

export default function IncidentPostmortemsPanel() {
  const { t } = useTranslation();

  const [rows, setRows] = useState<IncidentPostmortem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [statusFilter, setStatusFilter] = useState<IncidentPostmortemStatus | undefined>();
  const [severityFilter, setSeverityFilter] = useState<IncidentPostmortemSeverity | undefined>();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await listIncidentPostmortems(
          { page, pageSize, status: statusFilter, severity: severityFilter },
          signal,
        );
        if (signal?.aborted) return;
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, statusFilter, severityFilter],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handlePublish = useCallback(
    async (record: IncidentPostmortem) => {
      if (publishingId) return;
      setPublishingId(record.id);
      try {
        await publishIncidentPostmortem(record.id);
        message.success(t('incidentPostmortems.actionSuccess'));
        await load();
      } catch (error: unknown) {
        showApiError(error, t('incidentPostmortems.actionFailed'));
      } finally {
        setPublishingId(null);
      }
    },
    [load, publishingId, t],
  );

  const handleCreated = useCallback(
    (created: IncidentPostmortem) => {
      setCreateOpen(false);
      if (page === 1) void load();
      else setPage(1);
      setDetailId(created.id);
    },
    [load, page],
  );

  const handleDetailChanged = useCallback(async () => {
    await load();
  }, [load]);

  const columns: ColumnsType<IncidentPostmortem> = useMemo(
    () => [
      {
        title: t('incidentPostmortems.column.title'),
        dataIndex: 'title',
        key: 'title',
        render: (value: string, record) => (
          <Button
            type="link"
            data-testid={`incident-postmortem-open-${record.id}`}
            onClick={() => setDetailId(record.id)}
            style={{ padding: 0, height: 'auto' }}
          >
            {value}
          </Button>
        ),
      },
      {
        title: t('incidentPostmortems.column.severity'),
        dataIndex: 'severity',
        key: 'severity',
        width: 120,
        render: (value: IncidentPostmortemSeverity) => (
          <Tag color={severityColor(value)}>{t(`incidentPostmortems.severity.${value}`)}</Tag>
        ),
      },
      {
        title: t('incidentPostmortems.column.status'),
        dataIndex: 'status',
        key: 'status',
        width: 120,
        render: (value: IncidentPostmortemStatus) => (
          <Tag color={statusColor(value)}>{t(`incidentPostmortems.status.${value}`)}</Tag>
        ),
      },
      {
        title: t('incidentPostmortems.column.progress'),
        key: 'progress',
        width: 160,
        render: (_, record) => <Progress percent={progressOf(record.actionItems)} size="small" />,
      },
      {
        title: t('incidentPostmortems.column.createdAt'),
        dataIndex: 'createdAt',
        key: 'createdAt',
        width: 180,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('incidentPostmortems.column.actions'),
        key: 'actions',
        width: 200,
        render: (_, record) => (
          <Space size={4} wrap>
            <Button
              size="small"
              onClick={() => setDetailId(record.id)}
            >
              {t('incidentPostmortems.action.detail')}
            </Button>
            {record.status !== 'published' && (
              <Button
                size="small"
                type="primary"
                ghost
                loading={publishingId === record.id}
                data-testid={`incident-postmortem-publish-${record.id}`}
                onClick={() => void handlePublish(record)}
              >
                {t('incidentPostmortems.action.publish')}
              </Button>
            )}
          </Space>
        ),
      },
    ],
    [handlePublish, publishingId, t],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap size="middle">
        <Button
          type="primary"
          icon={<PlusOutlined />}
          data-testid="incident-postmortem-create"
          onClick={() => setCreateOpen(true)}
        >
          {t('incidentPostmortems.action.create')}
        </Button>
        <Select
          allowClear
          placeholder={t('incidentPostmortems.filter.allStatuses')}
          style={{ minWidth: 160 }}
          value={statusFilter}
          onChange={(value) => {
            setStatusFilter(value);
            setPage(1);
          }}
          options={INCIDENT_POSTMORTEM_STATUSES.map((value) => ({
            value,
            label: t(`incidentPostmortems.status.${value}`),
          }))}
        />
        <Select
          allowClear
          placeholder={t('incidentPostmortems.filter.allSeverities')}
          style={{ minWidth: 160 }}
          value={severityFilter}
          onChange={(value) => {
            setSeverityFilter(value);
            setPage(1);
          }}
          options={INCIDENT_POSTMORTEM_SEVERITIES.map((value) => ({
            value,
            label: t(`incidentPostmortems.severity.${value}`),
          }))}
        />
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
          {t('incidentPostmortems.action.refresh')}
        </Button>
      </Space>

      {loadError ? (
        <StateError
          error={loadError}
          title={t('incidentPostmortems.loadFailed')}
          onRetry={() => void load()}
        />
      ) : (
        <Table<IncidentPostmortem>
          data-testid="incident-postmortems-table"
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1080 }}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('incidentPostmortems.empty')} />
            ),
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: [10, 20, 50],
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPageSize !== pageSize ? 1 : nextPage);
              setPageSize(nextPageSize);
            },
          }}
        />
      )}

      <IncidentPostmortemCreateDrawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />
      <IncidentPostmortemDetailDrawer
        postmortemId={detailId}
        onClose={() => setDetailId(null)}
        onChanged={handleDetailChanged}
      />
    </Space>
  );
}
