import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Input,
  InputNumber,
  Select,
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
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useListTableCompact } from '../../task-list/useListTableCompact';
import { showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';
import { formatDateTime } from '../../../utils/timeFormat';
import {
  resolveApprovalSourceLabel,
  type ApprovalItem,
  type ApprovalCenterSource,
  type BatchDecisionResult,
} from '../types';
import { isApprovalExpired } from '../expiry';
import '../approval-center.css';
import { buildApprovalRiskInput } from './approval-risk';
import { ApprovalDetailDrawer } from './ApprovalDetailDrawer';
import { BatchResultModal } from './BatchResultModal';
import {
  PendingBatchBar,
  PendingDenyModal,
} from './PendingApprovalControls';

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
  { value: 'app_deployment', labelKey: 'approvalCenter.source.app_deployment' },
];

function resolveApprovalTitle(
  src: string,
  id: string,
  selected: Record<string, ApprovalItem>,
  items: ApprovalItem[],
  drawerItem: ApprovalItem | null,
  denyTargetItem: ApprovalItem | null,
): string | undefined {
  return (
    Object.values(selected).find((i) => i.source === src && i.id === id)?.title
    ?? items.find((i) => i.source === src && i.id === id)?.title
    ?? (drawerItem && drawerItem.source === src && drawerItem.id === id
      ? drawerItem.title
      : undefined)
    ?? (denyTargetItem && denyTargetItem.source === src && denyTargetItem.id === id
      ? denyTargetItem.title
      : undefined)
  );
}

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
  ageSeconds: unknown,
  createdAt: unknown,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  let seconds: number | null =
    typeof ageSeconds === 'number' && Number.isFinite(ageSeconds) && ageSeconds >= 0
      ? ageSeconds
      : null;
  if (seconds === null && typeof createdAt === 'string' && createdAt.trim()) {
    const parsedMs = Date.parse(createdAt);
    if (Number.isFinite(parsedMs)) {
      seconds = Math.max(0, Math.floor((Date.now() - parsedMs) / 1000));
    }
  }
  if (seconds === null) return '—';
  if (seconds >= 3600)
    return t('approvalCenter.waited.hours', {
      count: Math.floor(seconds / 3600),
    });
  return t('approvalCenter.waited.minutes', {
    count: Math.floor(seconds / 60),
  });
}

function buildPendingApprovalColumns(
  t: ReturnType<typeof useTranslation>['t'],
  onInspect: (row: ApprovalItem) => void,
  compact: boolean,
  mobile: boolean,
): ColumnsType<ApprovalItem> {
  // 窄屏保留同一张表的选择、展开、分页与键盘交互。次要列合到标题下，
  // 避免固定列宽相加超过可用宽度后，唯一的弹性列（审批标题）被压至 0。
  return [
    {
      title: t('approvalCenter.column.source'),
      dataIndex: 'source',
      hidden: compact,
      width: 132,
      ellipsis: true,
      render: (src: ApprovalCenterSource | undefined) => {
        const label = resolveApprovalSourceLabel(src, t);
        if (label === '—') {
          return <Typography.Text type="secondary">—</Typography.Text>;
        }
        return (
          <Tag className="acf-ac-source-tag" title={label}>
            {label}
          </Tag>
        );
      },
    },
    {
      title: t('approvalCenter.column.title'),
      dataIndex: 'title',
      render: (title: string, row) => {
        const displayTitle = title || '—';
        return (
          <div className="acf-ac-title-cell">
            <Button
              type="link"
              className="acf-ac-title-btn"
              title={displayTitle}
              onClick={() => onInspect(row)}
            >
              <span className="acf-ac-title-text">{displayTitle}</span>
            </Button>
            <DelegationBadge item={row} />
            {isApprovalExpired(row) && (
              <Tag
                color="red"
                data-testid="approval-expired-tag"
                title={t('approvalCenter.expiry.actionDisabled')}
              >
                {t('approvalCenter.expiry.expired')}
              </Tag>
            )}
            {compact && (
              <>
                <div className="acf-ac-meta">
                  <span>{resolveApprovalSourceLabel(row.source, t)}</span>
                  {mobile && (
                    <>
                      <span>{t('approvalCenter.column.waited')} {waitedLabel(row.ageSeconds, row.createdAt, t)}</span>
                      {row.requesterId && <span>{t('approvalCenter.column.requester')} {row.requesterId}</span>}
                      {typeof row.escalationCount === 'number' && row.escalationCount > 0 && (
                        <Tag color="orange">{t('approvalCenter.escalation.badge', { count: row.escalationCount })}</Tag>
                      )}
                    </>
                  )}
                </div>
                {row.summary && <div className="acf-ac-summary">{row.summary}</div>}
              </>
            )}
          </div>
        );
      },
    },
    {
      title: t('approvalCenter.column.summary'),
      dataIndex: 'summary',
      hidden: compact,
      width: 180,
      ellipsis: true,
      render: (summary: string | null) => summary ?? '—',
    },
    {
      title: t('approvalCenter.column.requester'),
      dataIndex: 'requesterId',
      hidden: mobile,
      width: 88,
      ellipsis: true,
      render: (v: string | null) => v ?? '—',
    },
    {
      title: t('approvalCenter.column.waited'),
      dataIndex: 'ageSeconds',
      hidden: mobile,
      width: 84,
      render: (v: number | undefined, row) => waitedLabel(v, row.createdAt, t),
    },
    {
      title: t('approvalCenter.column.escalation'),
      dataIndex: 'escalationCount',
      hidden: mobile,
      width: 76,
      render: (v: number | undefined) =>
        typeof v === 'number' && v > 0 ? <Tag color="orange">{v}</Tag> : '—',
    },
    {
      title: t('approvalCenter.column.createdAt'),
      dataIndex: 'createdAt',
      hidden: compact,
      width: 148,
      render: (v: string | undefined) => (v ? formatDateTime(v) : '—'),
    },
    {
      title: t('approvalCenter.column.actions'),
      hidden: mobile,
      width: 72,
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
    <div className="acf-ac-filter-bar">
      <Select
        className="acf-ac-filter-source"
        aria-label={t('approvalCenter.column.source')}
        value={source}
        onChange={onSourceChange}
        options={SOURCE_OPTIONS.map((o) => ({
          value: o.value,
          label: t(o.labelKey),
        }))}
      />
      <Input.Search
        allowClear
        className="acf-ac-filter-search"
        aria-label={t('approvalCenter.filter.keywordPlaceholder')}
        placeholder={t('approvalCenter.filter.keywordPlaceholder')}
        onSearch={onKeywordSearch}
      />
      <InputNumber
        min={1}
        className="acf-ac-filter-age"
        aria-label={t('approvalCenter.filter.minAgeMinutes')}
        placeholder={t('approvalCenter.filter.minAgePlaceholder')}
        suffix={t('approvalCenter.filter.minAgeMinutes')}
        onChange={(v) => onMinAgeChange(typeof v === 'number' ? v : undefined)}
      />
      <Button icon={<ReloadOutlined />} onClick={onReload}>
        {t('approvalCenter.common.reload')}
      </Button>
    </div>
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
      const nextItems = Array.isArray(res?.items) ? res.items : [];
      setItems(nextItems);
      setTotal(typeof res?.total === 'number' ? res.total : nextItems.length);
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
      resolveApprovalTitle(src, id, selected, items, drawerItem, denyTargetItem),
    [selected, items, drawerItem, denyTargetItem],
  );

  const runSingleDecision = useCallback(
    async (
      target: ApprovalItem,
      decision: 'approve' | 'deny',
      reason?: string,
    ) => {
      if (isApprovalExpired(target)) {
        message.warning(t('approvalCenter.expiry.actionDisabled'));
        return;
      }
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
    [load, t],
  );

  const decideSingleApprove = useCallback(
    (target: ApprovalItem) => runSingleDecision(target, 'approve'),
    [runSingleDecision],
  );

  const openSingleDeny = useCallback((target: ApprovalItem) => {
    if (isApprovalExpired(target)) {
      message.warning(t('approvalCenter.expiry.actionDisabled'));
      return;
    }
    setDenyTargetItem(target);
    setDenyReason('');
    setDenyOpen(true);
  }, [t]);

  const runBatch = useCallback(
    async (decision: 'approve' | 'deny', reason?: string) => {
      if (selectedKeys.length === 0) return;
      const nowMs = Date.now();
      const expiredKeys: string[] = [];
      const activeKeys: string[] = [];
      for (const key of selectedKeys) {
        const latest =
          items.find((item) => `${item.source}::${item.id}` === key) ??
          selected[key];
        if (latest && isApprovalExpired(latest, nowMs)) expiredKeys.push(key);
        else activeKeys.push(key);
      }
      if (expiredKeys.length > 0) {
        setSelected((prev) => {
          const next = { ...prev };
          for (const key of expiredKeys) delete next[key];
          return next;
        });
      }
      if (activeKeys.length === 0) {
        message.warning(t('approvalCenter.expiry.batchNone'));
        return;
      }
      if (expiredKeys.length > 0) {
        message.warning(
          t('approvalCenter.expiry.batchSkipped', { count: expiredKeys.length }),
        );
      }
      setSubmitting(true);
      try {
        const body = {
          items: activeKeys.map((k) => {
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
    [selectedKeys, selected, items, load, t],
  );

  const onSelectionChange = (keys: React.Key[], rows: ApprovalItem[]) => {
    const next: Record<string, ApprovalItem> = {};
    for (const row of rows) {
      if (isApprovalExpired(row)) continue;
      next[`${row.source}::${row.id}`] = row;
    }
    // 保留跨页已选：未被本次 keys 覆盖的旧条目仍在（已过期的旧条目剔除）。
    const kept = selectedKeys.filter((k) =>
      keys.some((kk) => String(kk) === k),
    );
    for (const k of kept) {
      const keptItem = selected[k];
      if (keptItem && !isApprovalExpired(keptItem)) next[k] = keptItem;
    }
    setSelected(next);
  };

  const mobile = useIsMobile();
  const compact = useListTableCompact() || mobile;
  const columns = useMemo(
    () => buildPendingApprovalColumns(t, setDrawerItem, compact, mobile),
    [t, compact, mobile],
  );

  return (
    <div className="acf-ac-stack">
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

      <PendingBatchBar
        selectedCount={selectedKeys.length}
        submitting={submitting}
        onApprove={() => void runBatch('approve')}
        onOpenDeny={() => {
          setDenyTargetItem(null);
          setDenyOpen(true);
        }}
      />

      {error ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : (
        <Table<ApprovalItem>
          size="small"
          className="acf-ac-table"
          tableLayout="fixed"
          scroll={mobile ? undefined : { x: compact ? 620 : 1140 }}
          rowKey={(r) => `${r.source ?? 'unknown'}::${r.id}`}
          loading={loading}
          columns={columns}
          dataSource={items}
          expandable={{
            columnWidth: 44,
            expandedRowRender: (row) => {
              const expired = isApprovalExpired(row);
              return (
                <div
                  title={
                    expired ? t('approvalCenter.expiry.actionDisabled') : undefined
                  }
                >
                  {expired ? (
                    <Typography.Text
                      type="danger"
                      data-testid="approval-expired-hint"
                      style={{ display: 'block', marginBottom: 8 }}
                    >
                      {t('approvalCenter.expiry.actionDisabled')}
                    </Typography.Text>
                  ) : null}
                  <ApprovalRiskHighlightCard
                    {...buildApprovalRiskInput(row)}
                    pending
                    acting={submitting}
                    disabled={expired}
                    confirmMode="auto"
                    onConfirmApprove={() => {
                      if (isApprovalExpired(row)) return;
                      void decideSingleApprove(row);
                    }}
                    onReject={() => {
                      if (isApprovalExpired(row)) return;
                      openSingleDeny(row);
                    }}
                  />
                </div>
              );
            },
            rowExpandable: () => true,
          }}
          rowSelection={{
            columnWidth: 44,
            getCheckboxProps: (row) => {
              const expired = isApprovalExpired(row);
              return {
                'aria-label': row.title || row.id,
                disabled: expired,
                ...(expired
                  ? { title: t('approvalCenter.expiry.selectDisabled') }
                  : {}),
              };
            },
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
    </div>
  );
}
