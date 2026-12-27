import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { batchDecide, fetchApprovalItems } from '../api';
import ApprovalRiskHighlightCard from '../../../components/approvals/ApprovalRiskHighlightCard';
import StateError from '../../../components/StateError';
import { showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';
import { formatDateTime } from '../../../utils/timeFormat';
import type {
  ApprovalItem,
  ApprovalCenterSource,
  BatchDecisionResult,
} from '../types';
import { buildApprovalRiskInput } from './approval-risk';
import { ApprovalDetailDrawer } from './ApprovalDetailDrawer';
import { BatchResultModal } from './BatchResultModal';

const SOURCE_OPTIONS: Array<{
  value: ApprovalCenterSource | 'all';
  labelKey: string;
}> = [
  { value: 'all', labelKey: 'approvalCenter.source.all' },
  { value: 'agent_approval', labelKey: 'approvalCenter.source.agent_approval' },
  {
    value: 'employee_grant_request',
    labelKey: 'approvalCenter.source.employee_grant_request',
  },
  {
    value: 'employee_decision',
    labelKey: 'approvalCenter.source.employee_decision',
  },
];

/** W41 A-2：委托代办徽标（`decisionBasis === delegation` 或携带委托人信息时显示）。 */
function DelegationBadge({ item }: { item: ApprovalItem }) {
  const { t } = useTranslation();
  const delegated =
    item.decisionBasis === 'delegation' || Boolean(item.onBehalfOfUserId);
  if (!delegated) return null;
  return (
    <Tag color="purple" data-testid="approval-delegation-badge">
      {t('approvalCenter.delegation.onBehalfOf', {
        name: item.onBehalfOfUsername ?? item.onBehalfOfUserId ?? '—',
      })}
    </Tag>
  );
}

function waitedLabel(
  ageSeconds: number,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  if (ageSeconds >= 3600)
    return t('approvalCenter.waited.hours', {
      count: Math.floor(ageSeconds / 3600),
    });
  return t('approvalCenter.waited.minutes', {
    count: Math.floor(ageSeconds / 60),
  });
}

function buildPendingApprovalColumns(
  t: ReturnType<typeof useTranslation>['t'],
  onInspect: (row: ApprovalItem) => void,
): ColumnsType<ApprovalItem> {
  return [
    {
      title: t('approvalCenter.column.source'),
      dataIndex: 'source',
      width: 150,
      render: (src: ApprovalCenterSource) => (
        <Tag>{t(`approvalCenter.source.${src}`)}</Tag>
      ),
    },
    {
      title: t('approvalCenter.column.title'),
      dataIndex: 'title',
      ellipsis: true,
      render: (title: string, row) => (
        <Space size={6} wrap>
          <Button
            type="link"
            style={{ padding: 0, height: 'auto' }}
            onClick={() => onInspect(row)}
          >
            {title}
          </Button>
          <DelegationBadge item={row} />
        </Space>
      ),
    },
    {
      title: t('approvalCenter.column.summary'),
      dataIndex: 'summary',
      ellipsis: true,
      render: (summary: string | null) => summary ?? '—',
    },
    {
      title: t('approvalCenter.column.requester'),
      dataIndex: 'requesterId',
      width: 140,
      render: (v: string | null) => v ?? '—',
    },
    {
      title: t('approvalCenter.column.waited'),
      dataIndex: 'ageSeconds',
      width: 100,
      render: (v: number) => waitedLabel(v, t),
    },
    {
      title: t('approvalCenter.column.escalation'),
      dataIndex: 'escalationCount',
      width: 90,
      render: (v: number) => (v > 0 ? <Tag color="orange">{v}</Tag> : '—'),
    },
    {
      title: t('approvalCenter.column.createdAt'),
      dataIndex: 'createdAt',
      width: 170,
      render: (v: string) => formatDateTime(v),
    },
    {
      title: t('approvalCenter.column.actions'),
      width: 90,
      render: (_, row) => (
        <Button type="link" size="small" onClick={() => onInspect(row)}>
          {t('approvalCenter.column.actions')}
        </Button>
      ),
    },
  ];
}

function PendingFilterToolbar({
  source,
  onSourceChange,
  onKeywordSearch,
  onMinAgeChange,
  onReload,
}: {
  source: 'all' | ApprovalCenterSource;
  onSourceChange: (value: 'all' | ApprovalCenterSource) => void;
  onKeywordSearch: (value: string) => void;
  onMinAgeChange: (value: number | undefined) => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Space wrap>
      <Select
        aria-label={t('approvalCenter.column.source')}
        value={source}
        style={{ width: 180 }}
        onChange={onSourceChange}
        options={SOURCE_OPTIONS.map((o) => ({
          value: o.value,
          label: t(o.labelKey),
        }))}
      />
      <Input.Search
        allowClear
        aria-label={t('approvalCenter.filter.keywordPlaceholder')}
        placeholder={t('approvalCenter.filter.keywordPlaceholder')}
        style={{ width: 220 }}
        onSearch={onKeywordSearch}
      />
      <InputNumber
        min={1}
        aria-label={t('approvalCenter.filter.minAgeMinutes')}
        placeholder={t('approvalCenter.filter.minAgePlaceholder')}
        addonAfter={t('approvalCenter.filter.minAgeMinutes')}
        style={{ width: 200 }}
        onChange={(v) => onMinAgeChange(typeof v === 'number' ? v : undefined)}
      />
      <Button icon={<ReloadOutlined />} onClick={onReload}>
        {t('approvalCenter.common.reload')}
      </Button>
    </Space>
  );
}

function PendingDenyModal({
  open,
  reason,
  submitting,
  onChangeReason,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  reason: string;
  submitting: boolean;
  onChangeReason: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      title={t('approvalCenter.batch.denyTitle')}
      open={open}
      onCancel={onCancel}
      onOk={onConfirm}
      okText={t('approvalCenter.batch.deny')}
      confirmLoading={submitting}
    >
      <Input.TextArea
        rows={3}
        aria-label={t('approvalCenter.batch.denyReasonPlaceholder')}
        value={reason}
        onChange={(e) => onChangeReason(e.target.value)}
        placeholder={t('approvalCenter.batch.denyReasonPlaceholder')}
        maxLength={500}
      />
    </Modal>
  );
}

/**
 * 「统一待办」Tab：跨源 pending 聚合列表 + 多选批量批准 / 拒绝 + 详情抽屉 + 结果弹窗。
 * 鉴权由后端服务层收口（ADMIN，或 Agent 会话本人 / 生效委托受托人）；本组件只做编排与展示。
 */
export function PendingApprovalTable({
  onSelectedItemsChange,
}: {
  onSelectedItemsChange?: (items: ApprovalItem[]) => void;
} = {}) {
  const { t } = useTranslation();

  const [source, setSource] = useState<'all' | ApprovalCenterSource>('all');
  const [keyword, setKeyword] = useState('');
  const [minAge, setMinAge] = useState<number | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [selected, setSelected] = useState<Record<string, ApprovalItem>>({});
  const [drawerItem, setDrawerItem] = useState<ApprovalItem | null>(null);
  const [denyTargetItem, setDenyTargetItem] = useState<ApprovalItem | null>(null);
  const [result, setResult] = useState<BatchDecisionResult | null>(null);
  const [resultOpen, setResultOpen] = useState(false);
  const [denyOpen, setDenyOpen] = useState(false);
  const [denyReason, setDenyReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    onSelectedItemsChange?.(Object.values(selected));
  }, [selected, onSelectedItemsChange]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchApprovalItems({
        source,
        keyword: keyword.trim() || undefined,
        minAgeMinutes: minAge,
        page,
        pageSize,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [source, keyword, minAge, page, pageSize]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedKeys = useMemo(() => Object.keys(selected), [selected]);
  const titleResolver = useCallback(
    (src: string, id: string) =>
      Object.values(selected).find((i) => i.source === src && i.id === id)?.title
      ?? items.find((i) => i.source === src && i.id === id)?.title
      ?? (drawerItem && drawerItem.source === src && drawerItem.id === id
        ? drawerItem.title
        : undefined)
      ?? (denyTargetItem && denyTargetItem.source === src && denyTargetItem.id === id
        ? denyTargetItem.title
        : undefined),
    [selected, items, drawerItem, denyTargetItem],
  );

  const runSingleDecision = useCallback(
    async (
      target: ApprovalItem,
      decision: 'approve' | 'deny',
      reason?: string,
    ) => {
      setSubmitting(true);
      try {
        const res = await batchDecide({
          items: [{ source: target.source, id: target.id }],
          decision,
          ...(reason ? { reason } : {}),
        });
        setResult(res);
        setResultOpen(true);
        setSelected((prev) => {
          const key = `${target.source}::${target.id}`;
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
        setDrawerItem((prev) =>
          prev && prev.source === target.source && prev.id === target.id
            ? null
            : prev,
        );
        setDenyTargetItem(null);
        setDenyOpen(false);
        setDenyReason('');
        void load();
      } catch (err) {
        showApiError(err);
      } finally {
        setSubmitting(false);
      }
    },
    [load],
  );

  const decideSingleApprove = useCallback(
    (target: ApprovalItem) => runSingleDecision(target, 'approve'),
    [runSingleDecision],
  );

  const openSingleDeny = useCallback((target: ApprovalItem) => {
    setDenyTargetItem(target);
    setDenyReason('');
    setDenyOpen(true);
  }, []);

  const runBatch = useCallback(
    async (decision: 'approve' | 'deny', reason?: string) => {
      if (selectedKeys.length === 0) return;
      setSubmitting(true);
      try {
        const body = {
          items: selectedKeys.map((k) => {
            const [itemSource, itemId] = k.split('::');
            return { source: itemSource as ApprovalCenterSource, id: itemId };
          }),
          decision,
          ...(reason ? { reason } : {}),
        };
        const res = await batchDecide(body);
        setResult(res);
        setResultOpen(true);
        setSelected({});
        setDenyOpen(false);
        setDenyReason('');
        void load();
      } catch (err) {
        showApiError(err);
      } finally {
        setSubmitting(false);
      }
    },
    [selectedKeys, load],
  );

  const onSelectionChange = (keys: React.Key[], rows: ApprovalItem[]) => {
    const next: Record<string, ApprovalItem> = {};
    for (const row of rows) next[`${row.source}::${row.id}`] = row;
    // 保留跨页已选：未被本次 keys 覆盖的旧条目仍在。
    const kept = selectedKeys.filter((k) =>
      keys.some((kk) => String(kk) === k),
    );
    for (const k of kept) if (selected[k]) next[k] = selected[k];
    setSelected(next);
  };

  const columns = useMemo(
    () => buildPendingApprovalColumns(t, setDrawerItem),
    [t],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <PendingFilterToolbar
        source={source}
        onSourceChange={(v) => {
          setSource(v);
          setPage(1);
        }}
        onKeywordSearch={(v) => {
          setKeyword(v);
          setPage(1);
        }}
        onMinAgeChange={(v) => {
          setMinAge(v);
          setPage(1);
        }}
        onReload={() => void load()}
      />

      <Space wrap>
        <Typography.Text type="secondary">
          {t('approvalCenter.batch.selected', { count: selectedKeys.length })}
        </Typography.Text>
        <Popconfirm
          disabled={selectedKeys.length === 0 || submitting}
          title={t('approvalCenter.batch.approveConfirm', {
            count: selectedKeys.length,
          })}
          onConfirm={() => void runBatch('approve')}
        >
          <Button
            type="primary"
            disabled={selectedKeys.length === 0}
            loading={submitting}
          >
            {t('approvalCenter.batch.approve')}
          </Button>
        </Popconfirm>
        <Button
          danger
          disabled={selectedKeys.length === 0}
          loading={submitting}
          onClick={() => {
            setDenyTargetItem(null);
            setDenyOpen(true);
          }}
        >
          {t('approvalCenter.batch.deny')}
        </Button>
      </Space>

      {error ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : (
        <Table<ApprovalItem>
          size="small"
          rowKey={(r) => `${r.source}::${r.id}`}
          loading={loading}
          columns={columns}
          dataSource={items}
          expandable={{
            expandedRowRender: (row) => (
              <ApprovalRiskHighlightCard
                {...buildApprovalRiskInput(row)}
                pending
                acting={submitting}
                confirmMode="auto"
                onConfirmApprove={() => void decideSingleApprove(row)}
                onReject={() => openSingleDeny(row)}
              />
            ),
            rowExpandable: () => true,
          }}
          rowSelection={{
            selectedRowKeys: selectedKeys,
            onChange: onSelectionChange,
            preserveSelectedRowKeys: true,
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(ps);
            },
          }}
        />
      )}

      <PendingDenyModal
        open={denyOpen}
        reason={denyReason}
        submitting={submitting}
        onChangeReason={setDenyReason}
        onCancel={() => {
          setDenyOpen(false);
          setDenyTargetItem(null);
          setDenyReason('');
        }}
        onConfirm={() => {
          if (!denyReason.trim()) {
            message.warning(t('approvalCenter.batch.denyReasonRequired'));
            return;
          }
          if (denyTargetItem) {
            void runSingleDecision(denyTargetItem, 'deny', denyReason.trim());
            return;
          }
          void runBatch('deny', denyReason.trim());
        }}
      />

      <ApprovalDetailDrawer
        item={drawerItem}
        open={drawerItem !== null}
        onClose={() => setDrawerItem(null)}
        acting={submitting}
        onApprove={decideSingleApprove}
        onReject={openSingleDeny}
      />
      <BatchResultModal
        result={result}
        open={resultOpen}
        onClose={() => setResultOpen(false)}
        titleResolver={titleResolver}
      />
    </Space>
  );
}
