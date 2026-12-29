/**
 * R40-S4 内部委派页面：发送 / 接收 Tab、状态筛选、分页列表、发起弹窗、详情抽屉。
 *
 * 数据只来自 GET /api/employee-delegations；不合成员工姓名、不伪造权限状态。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Empty, Select, Space, Table, Tabs, Tag } from 'antd';
import { ApartmentOutlined, PlusOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { getDelegation, listDelegations } from './api';
import DelegationChildrenBadge from './DelegationChildrenBadge';
import DelegationDetailDrawer from './DelegationDetailDrawer';
import ProposeDelegationModal from './ProposeDelegationModal';
import { SaveDelegationAsGraphModal } from './SaveDelegationAsGraphModal';
import { statusLabel, statusTagColor } from './statusMeta';
import type {
  Delegation,
  DelegationBox,
  DelegationDetail,
  DelegationStatus,
} from './types';

const PAGE_SIZE = 20;

const BOXES: {
  value: DelegationBox;
  labelKey: 'tabReceived' | 'tabSent' | 'tabAll';
}[] = [
  { value: 'received', labelKey: 'tabReceived' },
  { value: 'sent', labelKey: 'tabSent' },
  { value: 'all', labelKey: 'tabAll' },
];

const STATUS_FILTERS: DelegationStatus[] = [
  'pending',
  'accepted',
  'completed',
  'rejected',
  'cancelled',
];

type LoadState = 'loading' | 'ready' | 'error';

export function EmployeeDelegationsPage() {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const [searchParams, setSearchParams] = useSearchParams();

  const rawBox = searchParams.get('box');
  const box: DelegationBox =
    rawBox === 'sent' || rawBox === 'all' ? rawBox : 'received';
  const rawStatus = searchParams.get('status');
  const status: DelegationStatus | undefined = STATUS_FILTERS.includes(
    rawStatus as DelegationStatus,
  )
    ? (rawStatus as DelegationStatus)
    : undefined;
  const parentId = searchParams.get('parentDelegationId') ?? undefined;
  const deepLinkDelegationId = searchParams.get('delegationId') ?? undefined;
  const rawPage = Number(searchParams.get('page') ?? '1');
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;

  const [rows, setRows] = useState<Delegation[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [graphModalDelegation, setGraphModalDelegation] =
    useState<Delegation | null>(null);
  const [selected, setSelected] = useState<DelegationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailReqRef = useRef(0);

  const updateParams = useCallback(
    (patch: Record<string, string | null>) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === '') next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState('loading');
      setLoadError(null);
      try {
        const result = await listDelegations(
          { box, status, parentDelegationId: parentId, page, pageSize: PAGE_SIZE },
          signal,
        );
        setRows(result.data);
        setTotal(result.total);
        setState('ready');
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
        setState('error');
      }
    },
    [box, status, parentId, page],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openDetail = useCallback(
    async (row: Delegation) => {
      const req = ++detailReqRef.current;
      setSelected(row as DelegationDetail);
      setDrawerOpen(true);
      setDetailLoading(true);
      try {
        const detail = await getDelegation(row.id);
        if (detailReqRef.current !== req) return;
        setSelected(detail);
      } catch (error: unknown) {
        showApiError(error, t('delegations.detailLoadFail'));
      } finally {
        if (detailReqRef.current === req) setDetailLoading(false);
      }
    },
    [t],
  );

  const reload = useCallback(() => {
    void load();
    if (selected) void openDetail(selected);
  }, [load, openDetail, selected]);

  // 圆桌「查看委派」深链：/employee-delegations?delegationId=<id> 直接打开详情抽屉。
  useEffect(() => {
    if (deepLinkDelegationId) void openDetail({ id: deepLinkDelegationId } as Delegation);
  }, [deepLinkDelegationId, openDetail]);

  /** 跳转到某父单的子委派列表（写入 parentDelegationId 查询参数）。 */
  const openChildren = useCallback(
    (row: Delegation) => {
      updateParams({ parentDelegationId: row.id, page: null });
    },
    [updateParams],
  );

  /** 清除父单过滤，回到全部委派列表。 */
  const clearParent = useCallback(() => {
    updateParams({ parentDelegationId: null, page: null });
  }, [updateParams]);

  const columns = [
    {
      title: t('delegations.colTitle'),
      dataIndex: 'title',
      ellipsis: true,
      render: (value: string, row: Delegation) => (
        <Button
          type="link"
          style={{ padding: 0, height: 'auto' }}
          onClick={() => void openDetail(row)}
        >
          {value}
        </Button>
      ),
    },
    {
      title: t('delegations.colFrom'),
      dataIndex: 'fromEmployeeName',
      render: (_: unknown, row: Delegation) =>
        row.fromEmployeeName ?? row.fromEmployeeId,
    },
    {
      title: t('delegations.colTo'),
      dataIndex: 'toEmployeeName',
      render: (_: unknown, row: Delegation) =>
        row.toEmployeeName ?? row.toEmployeeId,
    },
    {
      title: t('delegations.colStatus'),
      dataIndex: 'status',
      width: 120,
      render: (value: DelegationStatus) => (
        <Tag color={statusTagColor(value)}>{statusLabel(t, value)}</Tag>
      ),
    },
    {
      title: t('delegations.colChildren'),
      dataIndex: 'childSummary',
      width: 120,
      render: (_: unknown, row: Delegation) => (
        <DelegationChildrenBadge row={row} onOpenChildren={openChildren} />
      ),
    },
    {
      title: t('delegations.colDueAt'),
      dataIndex: 'dueAt',
      width: 170,
      render: (value: string | null) => (value ? formatDateTime(value) : '—'),
    },
    {
      title: t('delegations.colCreatedAt'),
      dataIndex: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: isEn ? 'Actions' : '操作',
      key: 'actions',
      width: 140,
      render: (_: unknown, row: Delegation) => (
        <Button
          type="link"
          size="small"
          icon={<ApartmentOutlined />}
          style={{ padding: 0 }}
          data-testid={`delegation-save-graph-${row.id}`}
          onClick={(e) => {
            e.stopPropagation();
            setGraphModalDelegation(row);
          }}
        >
          {isEn ? 'Save as Graph' : '存为编排图'}
        </Button>
      ),
    },
  ];

  return (
    <div
      className="cx-page"
      data-testid="employee-delegations-page"
      style={{ maxWidth: '100%' }}
    >
      <PageHeader
        title={t('delegations.title')}
        description={t('delegations.description')}
        breadcrumb={[{ title: t('delegations.title') }]}
        extra={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setModalOpen(true)}
          >
            {t('delegations.proposeAction')}
          </Button>
        }
      />

      <Space wrap style={{ marginBottom: 16 }}>
        <Tabs
          activeKey={box}
          onChange={(key) => updateParams({ box: key, page: null })}
          items={BOXES.map((b) => ({
            key: b.value,
            label: t(`delegations.${b.labelKey}`),
          }))}
        />
        <Select
          allowClear
          style={{ width: 160 }}
          placeholder={t('delegations.filterStatus')}
          value={status}
          onChange={(next) =>
            updateParams({ status: next ?? null, page: null })
          }
          options={STATUS_FILTERS.map((s) => ({
            value: s,
            label: statusLabel(t, s),
          }))}
        />
        {parentId && (
          <Button size="small" onClick={clearParent}>
            {t('delegations.backToAll')}
          </Button>
        )}
      </Space>

      {state === 'error' && (
        <StateError error={loadError} onRetry={() => void load()} />
      )}

      {state === 'ready' && rows.length === 0 && (
        <Empty description={t('delegations.empty')} />
      )}

      {state !== 'error' && (
        <Table<Delegation>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={state === 'loading'}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            onChange: (nextPage) => updateParams({ page: String(nextPage) }),
          }}
          onRow={(row) => ({
            onClick: () => void openDetail(row),
            style: { cursor: 'pointer' },
          })}
        />
      )}

      <ProposeDelegationModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onDone={reload}
      />

      <DelegationDetailDrawer
        open={drawerOpen}
        delegation={selected}
        loading={detailLoading}
        onClose={() => { setDrawerOpen(false); if (deepLinkDelegationId) updateParams({ delegationId: null }); }}
        onChanged={reload}
      />

      <SaveDelegationAsGraphModal
        open={graphModalDelegation !== null}
        rootDelegationId={graphModalDelegation?.id ?? null}
        activeDelegationId={graphModalDelegation?.id ?? null}
        onClose={() => setGraphModalDelegation(null)}
        onSaved={reload}
        onHandoffUpdated={reload}
      />
    </div>
  );
}

export default EmployeeDelegationsPage;
