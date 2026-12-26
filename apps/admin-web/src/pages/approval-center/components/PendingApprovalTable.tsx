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
import StateError from '../../../components/StateError';
import { showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';
import { formatDateTime } from '../../../utils/timeFormat';
import type {
  ApprovalItem,
  ApprovalCenterSource,
  BatchDecisionResult,
} from '../types';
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

/**
 * 「统一待办」Tab：跨源 pending 聚合列表 + 多选批量批准 / 拒绝 + 详情抽屉 + 结果弹窗。
 * 鉴权由后端服务层收口（ADMIN，或 Agent 会话本人 / 生效委托受托人）；本组件只做编排与展示。
 */
export function PendingApprovalTable() {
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
  const [result, setResult] = useState<BatchDecisionResult | null>(null);
  const [resultOpen, setResultOpen] = useState(false);
  const [denyOpen, setDenyOpen] = useState(false);
  const [denyReason, setDenyReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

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
      Object.values(selected).find((i) => i.source === src && i.id === id)
        ?.title,
    [selected],
  );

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

  const columns: ColumnsType<ApprovalItem> = [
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
            onClick={() => setDrawerItem(row)}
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
        <Button type="link" size="small" onClick={() => setDrawerItem(row)}>
          {t('approvalCenter.column.actions')}
        </Button>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <Select
          value={source}
          style={{ width: 180 }}
          onChange={(v) => {
            setSource(v);
            setPage(1);
          }}
          options={SOURCE_OPTIONS.map((o) => ({
            value: o.value,
            label: t(o.labelKey),
          }))}
        />
        <Input.Search
          allowClear
          placeholder={t('approvalCenter.filter.keywordPlaceholder')}
          style={{ width: 220 }}
          onSearch={(v) => {
            setKeyword(v);
            setPage(1);
          }}
        />
        <InputNumber
          min={1}
          placeholder={t('approvalCenter.filter.minAgePlaceholder')}
          addonAfter={t('approvalCenter.filter.minAgeMinutes')}
          style={{ width: 200 }}
          onChange={(v) => {
            setMinAge(typeof v === 'number' ? v : undefined);
            setPage(1);
          }}
        />
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>
          {t('approvalCenter.common.reload')}
        </Button>
      </Space>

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
          onClick={() => setDenyOpen(true)}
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

      <Modal
        title={t('approvalCenter.batch.denyTitle')}
        open={denyOpen}
        onCancel={() => {
          setDenyOpen(false);
          setDenyReason('');
        }}
        onOk={() => {
          if (!denyReason.trim()) {
            message.warning(t('approvalCenter.batch.denyReasonRequired'));
            return;
          }
          void runBatch('deny', denyReason.trim());
        }}
        okText={t('approvalCenter.batch.deny')}
        confirmLoading={submitting}
      >
        <Input.TextArea
          rows={3}
          value={denyReason}
          onChange={(e) => setDenyReason(e.target.value)}
          placeholder={t('approvalCenter.batch.denyReasonPlaceholder')}
          maxLength={500}
        />
      </Modal>

      <ApprovalDetailDrawer
        item={drawerItem}
        open={drawerItem !== null}
        onClose={() => setDrawerItem(null)}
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
