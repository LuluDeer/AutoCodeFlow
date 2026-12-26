/**
 * W15-2 授权复核详情抽屉。
 *
 * 打开时按 campaignId 拉取 `{campaign, items}`；active 活动的 pending 行可裁决
 * keep / revoke（revoke 需 Popconfirm 二次确认、不可逆），可选备注随裁决提交。
 * 裁决成功后刷新详情并通知父级刷新列表。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Popconfirm,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  decideAccessReviewItem,
  getAccessReviewCampaignDetail,
} from '../../api/accessReviews';
import CountsTags from './CountsTags';
import {
  campaignStatusColor,
  campaignStatusLabel,
  decisionColor,
  decisionLabel,
  isCampaignOverdue,
} from './labels';
import type {
  AccessReviewCampaignDetail,
  AccessReviewDecisionAction,
  AccessReviewItem,
  AccessReviewItemCounts,
  DecideAccessReviewItemPayload,
} from './types';

const EMPTY_COUNTS: AccessReviewItemCounts = { total: 0, pending: 0, keep: 0, revoke: 0 };

function countsFromItems(items: AccessReviewItem[]): AccessReviewItemCounts {
  const counts: AccessReviewItemCounts = {
    total: items.length,
    pending: 0,
    keep: 0,
    revoke: 0,
  };
  for (const item of items) {
    if (item.decision === 'pending') counts.pending += 1;
    else if (item.decision === 'keep') counts.keep += 1;
    else counts.revoke += 1;
  }
  return counts;
}

interface DecidingState {
  itemId: string;
  decision: AccessReviewDecisionAction;
}

export interface AccessReviewDetailDrawerProps {
  campaignId: string | null;
  onClose: () => void;
  /** 裁决成功后刷新列表（由面板提供）。 */
  onChanged: () => Promise<void>;
}

export default function AccessReviewDetailDrawer({
  campaignId,
  onClose,
  onChanged,
}: AccessReviewDetailDrawerProps) {
  const { t } = useTranslation();

  const [detail, setDetail] = useState<AccessReviewCampaignDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [note, setNote] = useState('');
  const [deciding, setDeciding] = useState<DecidingState | null>(null);

  const loadDetail = useCallback(
    async (signal?: AbortSignal) => {
      if (!campaignId) return;
      setLoading(true);
      setLoadError(null);
      try {
        const data = await getAccessReviewCampaignDetail(campaignId, signal);
        if (signal?.aborted) return;
        setDetail(data);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [campaignId],
  );

  useEffect(() => {
    setDetail(null);
    setLoadError(null);
    setNote('');
    if (!campaignId) return;
    const controller = new AbortController();
    void loadDetail(controller.signal);
    return () => controller.abort();
  }, [campaignId, loadDetail]);

  const handleDecide = useCallback(
    async (item: AccessReviewItem, decision: AccessReviewDecisionAction) => {
      if (!campaignId || deciding) return;
      setDeciding({ itemId: item.id, decision });
      try {
        const payload: DecideAccessReviewItemPayload = { decision };
        const trimmed = note.trim();
        if (trimmed) payload.note = trimmed;
        await decideAccessReviewItem(campaignId, item.id, payload);
        message.success(t('accessReviews.actionSuccess'));
        setNote('');
        await Promise.all([loadDetail(), onChanged()]);
      } catch (error: unknown) {
        showApiError(error, t('accessReviews.actionFailed'));
      } finally {
        setDeciding(null);
      }
    },
    [campaignId, deciding, note, loadDetail, onChanged, t],
  );

  const campaign = detail?.campaign ?? null;
  const canDecide = campaign?.status === 'active';
  const counts: AccessReviewItemCounts = detail
    ? detail.campaign.itemCounts ?? countsFromItems(detail.items)
    : EMPTY_COUNTS;

  const columns = useMemo<ColumnsType<AccessReviewItem>>(() => {
    const base: ColumnsType<AccessReviewItem> = [
      {
        title: t('accessReviews.item.employee'),
        dataIndex: 'employeeName',
        width: 130,
        render: (value: string) => <Typography.Text strong>{value}</Typography.Text>,
      },
      {
        title: t('accessReviews.item.user'),
        key: 'user',
        width: 130,
        render: (_: unknown, record: AccessReviewItem) =>
          record.userName ?? (record.userId !== null ? `#${record.userId}` : '—'),
      },
      {
        title: t('accessReviews.item.capabilities'),
        key: 'capabilities',
        width: 170,
        render: (_: unknown, record: AccessReviewItem) =>
          record.capabilitySubset.length === 0 ? (
            '—'
          ) : (
            <Space size={4} wrap>
              {record.capabilitySubset.map((cap) => (
                <Tag key={cap}>{cap}</Tag>
              ))}
            </Space>
          ),
      },
      {
        title: t('accessReviews.item.scope'),
        key: 'scope',
        width: 180,
        render: (_: unknown, record: AccessReviewItem) => (
          <Typography.Text code style={{ fontSize: 12, wordBreak: 'break-all' }}>
            {JSON.stringify(record.scopeJson)}
          </Typography.Text>
        ),
      },
      {
        title: t('accessReviews.item.expiry'),
        dataIndex: 'expiryAt',
        width: 170,
        render: (value: string | null) => formatDateTime(value),
      },
      {
        title: t('accessReviews.item.decision'),
        dataIndex: 'decision',
        width: 100,
        render: (value: AccessReviewItem['decision']) => (
          <Tag color={decisionColor(value)}>{decisionLabel(t, value)}</Tag>
        ),
      },
      {
        title: t('accessReviews.item.decidedBy'),
        dataIndex: 'decidedByUsername',
        width: 120,
        render: (value: string | null) => value ?? '—',
      },
      {
        title: t('accessReviews.item.note'),
        dataIndex: 'note',
        width: 160,
        render: (value: string | null) => value ?? '—',
      },
    ];

    if (canDecide) {
      base.push({
        title: t('accessReviews.columns.actions'),
        key: 'actions',
        width: 160,
        render: (_: unknown, record: AccessReviewItem) => {
          if (record.decision !== 'pending') return '—';
          const busy = deciding !== null;
          return (
            <Space size={4} wrap>
              <Button
                size="small"
                type="primary"
                ghost
                data-testid={`access-review-decide-keep-${record.id}`}
                loading={deciding?.itemId === record.id && deciding.decision === 'keep'}
                disabled={busy}
                onClick={() => void handleDecide(record, 'keep')}
              >
                {t('accessReviews.counts.keep')}
              </Button>
              <Popconfirm
                title={t('accessReviews.detail.revokeConfirm')}
                okText={t('common.confirm')}
                cancelText={t('common.cancel')}
                okButtonProps={{ danger: true }}
                onConfirm={() => void handleDecide(record, 'revoke')}
              >
                <Button
                  size="small"
                  danger
                  data-testid={`access-review-decide-revoke-${record.id}`}
                  loading={deciding?.itemId === record.id && deciding.decision === 'revoke'}
                  disabled={busy}
                >
                  {t('accessReviews.counts.revoke')}
                </Button>
              </Popconfirm>
            </Space>
          );
        },
      });
    }

    return base;
  }, [t, canDecide, deciding, handleDecide]);

  return (
    <Drawer
      open={campaignId !== null}
      title={campaign?.name ?? t('accessReviews.action.detail')}
      size={960}
      onClose={onClose}
      destroyOnHidden
    >
      <div data-testid="access-review-detail-drawer" style={{ width: '100%' }}>
        {loadError ? (
          <StateError
            error={loadError}
            title={t('accessReviews.loadFailed')}
            onRetry={() => void loadDetail()}
          />
        ) : !detail || !campaign ? (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            {campaign.description ? (
              <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
                {campaign.description}
              </Typography.Paragraph>
            ) : null}

            <Descriptions
              size="small"
              column={2}
              items={[
                {
                  key: 'status',
                  label: t('accessReviews.columns.status'),
                  children: (
                    <Space size={4} wrap>
                      <Tag color={campaignStatusColor(campaign.status)}>
                        {campaignStatusLabel(t, campaign.status)}
                      </Tag>
                      {isCampaignOverdue(campaign) ? (
                        <Tag color="error">{t('accessReviews.status.overdue')}</Tag>
                      ) : null}
                    </Space>
                  ),
                },
                {
                  key: 'dueAt',
                  label: t('accessReviews.columns.dueAt'),
                  children: isCampaignOverdue(campaign) ? (
                    <Typography.Text type="danger" strong>
                      {formatDateTime(campaign.dueAt)}
                    </Typography.Text>
                  ) : (
                    formatDateTime(campaign.dueAt)
                  ),
                },
                {
                  key: 'createdBy',
                  label: t('accessReviews.columns.createdBy'),
                  children: campaign.createdByUsername ?? `#${campaign.createdByUserId}`,
                },
                {
                  key: 'createdAt',
                  label: t('accessReviews.columns.createdAt'),
                  children: formatDateTime(campaign.createdAt),
                },
              ]}
            />

            <CountsTags t={t} counts={counts} />

            {canDecide ? (
              <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                <Typography.Text type="secondary">
                  {t('accessReviews.item.note')}
                </Typography.Text>
                <Input.TextArea
                  data-testid="access-review-decision-note"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  maxLength={1000}
                  autoSize={{ minRows: 1, maxRows: 3 }}
                />
              </Space>
            ) : null}

            <Table<AccessReviewItem>
              data-testid="access-review-items-table"
              rowKey="id"
              size="small"
              loading={loading}
              columns={columns}
              dataSource={detail.items}
              pagination={false}
              scroll={{ x: 1220 }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={t('accessReviews.empty')}
                  />
                ),
              }}
            />
          </Space>
        )}
      </div>
    </Drawer>
  );
}
