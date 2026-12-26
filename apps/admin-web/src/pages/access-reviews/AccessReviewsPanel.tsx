/* ALLOW: 授权复核列表面板：列表/详情/决策操作集中在同一组件，本轮改造后主函数 315 行；拆分属独立重构任务。 */
/**
 * W15-2 授权复核列表面板（仅 ADMIN）。
 *
 * 数据来自 `/api/access-reviews`：分页列表 + 创建抽屉 + 详情抽屉。
 * 状态机：draft 可启动/取消；active 可详情/完成/取消；completed/cancelled 只读。
 * 所有文案走 i18n（unit `accessReviews`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import { Button, Empty, Segmented, Space, Table, Tag, Typography } from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  cancelAccessReviewCampaign,
  completeAccessReviewCampaign,
  listAccessReviewCampaigns,
  startAccessReviewCampaign,
} from '../../api/accessReviews';
import AccessReviewCreateDrawer from './AccessReviewCreateDrawer';
import AccessReviewDetailDrawer from './AccessReviewDetailDrawer';
import CountsTags from './CountsTags';
import { campaignStatusColor, campaignStatusLabel, isCampaignOverdue } from './labels';
import type { AccessReviewCampaign, AccessReviewItemCounts } from './types';

const DEFAULT_PAGE_SIZE = 20;
const EMPTY_COUNTS: AccessReviewItemCounts = { total: 0, pending: 0, keep: 0, revoke: 0 };

type CampaignAction = 'start' | 'complete' | 'cancel';

interface BusyState {
  id: string;
  action: CampaignAction;
}

export default function AccessReviewsPanel() {
  const { t } = useTranslation();

  const [rows, setRows] = useState<AccessReviewCampaign[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyState | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const query = overdueOnly
          ? { page, pageSize, overdueOnly: true }
          : { page, pageSize };
        const data = await listAccessReviewCampaigns(query, signal);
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
    [page, pageSize, overdueOnly],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handleAction = useCallback(
    async (record: AccessReviewCampaign, action: CampaignAction) => {
      if (busy) return;
      setBusy({ id: record.id, action });
      try {
        if (action === 'start') await startAccessReviewCampaign(record.id);
        else if (action === 'complete') await completeAccessReviewCampaign(record.id);
        else await cancelAccessReviewCampaign(record.id);
        message.success(t('accessReviews.actionSuccess'));
        await load();
      } catch (error: unknown) {
        showApiError(error, t('accessReviews.actionFailed'));
      } finally {
        setBusy(null);
      }
    },
    [busy, load, t],
  );

  const handleCreated = useCallback(() => {
    setCreateOpen(false);
    if (page === 1) void load();
    else setPage(1);
  }, [load, page]);

  const handleDetailChanged = useCallback(async () => {
    await load();
  }, [load]);

  const renderActions = useCallback(
    (record: AccessReviewCampaign) => {
      const loadingFor = (action: CampaignAction) =>
        busy?.id === record.id && busy.action === action;
      const disabled = busy !== null;

      if (record.status === 'draft') {
        return (
          <Space size={4} wrap>
            <Button
              size="small"
              type="primary"
              ghost
              data-testid={`access-review-start-${record.id}`}
              loading={loadingFor('start')}
              disabled={disabled}
              onClick={() => void handleAction(record, 'start')}
            >
              {t('accessReviews.action.start')}
            </Button>
            <Button
              size="small"
              danger
              data-testid={`access-review-cancel-${record.id}`}
              loading={loadingFor('cancel')}
              disabled={disabled}
              onClick={() => void handleAction(record, 'cancel')}
            >
              {t('accessReviews.action.cancel')}
            </Button>
          </Space>
        );
      }

      if (record.status === 'active') {
        return (
          <Space size={4} wrap>
            <Button
              size="small"
              data-testid={`access-review-detail-${record.id}`}
              onClick={() => setDetailId(record.id)}
            >
              {t('accessReviews.action.detail')}
            </Button>
            <Button
              size="small"
              type="primary"
              ghost
              data-testid={`access-review-complete-${record.id}`}
              loading={loadingFor('complete')}
              disabled={disabled}
              onClick={() => void handleAction(record, 'complete')}
            >
              {t('accessReviews.action.complete')}
            </Button>
            <Button
              size="small"
              danger
              data-testid={`access-review-cancel-${record.id}`}
              loading={loadingFor('cancel')}
              disabled={disabled}
              onClick={() => void handleAction(record, 'cancel')}
            >
              {t('accessReviews.action.cancel')}
            </Button>
          </Space>
        );
      }

      return (
        <Button
          size="small"
          data-testid={`access-review-detail-${record.id}`}
          onClick={() => setDetailId(record.id)}
        >
          {t('accessReviews.action.detail')}
        </Button>
      );
    },
    [busy, handleAction, t],
  );

  const columns = useMemo<ColumnsType<AccessReviewCampaign>>(
    () => [
      {
        title: t('accessReviews.columns.name'),
        key: 'name',
        width: 240,
        render: (_: unknown, record: AccessReviewCampaign) => (
          <Space orientation="vertical" size={2}>
            <Typography.Text strong>{record.name}</Typography.Text>
            {record.description ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {record.description}
              </Typography.Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: t('accessReviews.columns.status'),
        dataIndex: 'status',
        width: 160,
        render: (value: AccessReviewCampaign['status'], record: AccessReviewCampaign) => (
          <Space size={4} wrap>
            <Tag color={campaignStatusColor(value)}>{campaignStatusLabel(t, value)}</Tag>
            {isCampaignOverdue(record) ? (
              <Tag color="error" data-testid={`access-review-overdue-badge-${record.id}`}>
                {t('accessReviews.status.overdue')}
              </Tag>
            ) : null}
          </Space>
        ),
      },
      {
        title: t('accessReviews.columns.dueAt'),
        dataIndex: 'dueAt',
        width: 180,
        render: (value: string | null, record: AccessReviewCampaign) =>
          isCampaignOverdue(record) ? (
            <Typography.Text type="danger" strong>
              {formatDateTime(value)}
            </Typography.Text>
          ) : (
            formatDateTime(value)
          ),
      },
      {
        title: t('accessReviews.columns.counts'),
        key: 'counts',
        width: 220,
        render: (_: unknown, record: AccessReviewCampaign) => (
          <CountsTags t={t} counts={record.itemCounts ?? EMPTY_COUNTS} />
        ),
      },
      {
        title: t('accessReviews.columns.createdBy'),
        key: 'createdBy',
        width: 130,
        render: (_: unknown, record: AccessReviewCampaign) =>
          record.createdByUsername ?? `#${record.createdByUserId}`,
      },
      {
        title: t('accessReviews.columns.createdAt'),
        dataIndex: 'createdAt',
        width: 180,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('accessReviews.columns.actions'),
        key: 'actions',
        width: 220,
        render: (_: unknown, record: AccessReviewCampaign) => renderActions(record),
      },
    ],
    [t, renderActions],
  );

  const visibleRows = useMemo(
    () => (overdueOnly ? rows.filter((record) => isCampaignOverdue(record)) : rows),
    [overdueOnly, rows],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap size="middle">
        <Button
          type="primary"
          icon={<PlusOutlined />}
          data-testid="access-review-create"
          onClick={() => setCreateOpen(true)}
        >
          {t('accessReviews.create.title')}
        </Button>
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => void load()}
        >
          {t('accessReviews.refreshLabel')}
        </Button>
        <Segmented
          data-testid="access-review-overdue-filter"
          value={overdueOnly ? 'overdue' : 'all'}
          onChange={(val) => {
            setOverdueOnly(val === 'overdue');
            setPage(1);
          }}
          options={[
            { value: 'all', label: t('accessReviews.filter.all') },
            { value: 'overdue', label: t('accessReviews.status.overdue') },
          ]}
        />
      </Space>

      {loadError ? (
        <StateError
          error={loadError}
          title={t('accessReviews.loadFailed')}
          onRetry={() => void load()}
        />
      ) : (
        <Table<AccessReviewCampaign>
          data-testid="access-reviews-table"
          rowKey="id"
          columns={columns}
          dataSource={visibleRows}
          loading={loading}
          scroll={{ x: 1280 }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('accessReviews.empty')}
              />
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

      <AccessReviewCreateDrawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />
      <AccessReviewDetailDrawer
        campaignId={detailId}
        onClose={() => setDetailId(null)}
        onChanged={handleDetailChanged}
      />
    </Space>
  );
}
