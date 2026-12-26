import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Button, Empty, Input, Pagination, Select, Space, Table, Tag, Tooltip, Typography, theme,
} from 'antd';
import type { TableProps } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  listEmployeeWorkItems,
  type WorkItem,
  type WorkItemList,
  type WorkItemState,
} from '../../../api/employee-work-items';
import { employeesApi, type Employee } from '../../../api/employees';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useRaceGuard } from '../../../utils/raceGuard';
import { formatDateTime } from '../../../utils/timeFormat';
import PanelFrame from './PanelFrame';
import {
  displayName, employeeSelectLabel, firstDisplayableString, shortId,
  truncateSummary, workItemSourceLabel, workItemStateColor, workItemStateLabel,
} from './utils';

const { Text } = Typography;
const PAGE_SIZE = 20;
const STATE_GROUPS: readonly string[] = [
  'all', 'assigned', 'running', 'blocked', 'escalated', 'done', 'failed', 'cancelled',
];
const PRIORITY_RANK: Record<WorkItemState, number> = {
  blocked: 0,
  escalated: 0,
  created: 1,
  assigned: 1,
  running: 1,
  done: 2,
  failed: 2,
  cancelled: 2,
};

export interface WorkItemsPanelProps {
  employeeId: string;
  cloneId: string;
  state: string;
  businessObjectId: string;
  page: number;
  refreshKey: number;
  onEmployeeChange: (value: string) => void;
  onCloneChange: (value: string) => void;
  onStateChange: (value: string) => void;
  onBusinessObjectChange: (value: string) => void;
  onPageChange: (page: number) => void;
}

/** 工作项只读面板：复用 P1.5 读模型字段与名称回退，分组筛选 + 分页 + 空态出口。 */
export default function WorkItemsPanel({
  employeeId, cloneId, state, businessObjectId, page, refreshKey,
  onEmployeeChange, onCloneChange, onStateChange, onBusinessObjectChange, onPageChange,
}: WorkItemsPanelProps) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const listRef = useRef<HTMLUListElement>(null);
  const employeesGuard = useRaceGuard();
  const listGuard = useRaceGuard();

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeeError, setEmployeeError] = useState<unknown>(null);
  const [result, setResult] = useState<WorkItemList | null>(null);
  // 仅用最近一次有效响应判断刷新失败时是否保留旧列表。行数变化不能触发再次加载。
  const hasPreviousRows = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [stale, setStale] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const loadEmployees = useCallback(async () => {
    const seq = employeesGuard.next();
    try {
      const pageResult = await employeesApi.list({ page: 1, pageSize: 100 });
      if (!employeesGuard.isLatest(seq)) return;
      setEmployees(pageResult.items);
      setEmployeeError(null);
    } catch (err: unknown) {
      if (employeesGuard.isLatest(seq)) setEmployeeError(err);
    }
  }, [employeesGuard]);

  const load = useCallback(async () => {
    const seq = listGuard.next();
    setLoading(true);
    try {
      const data = await listEmployeeWorkItems(employeeId || '', { page, pageSize: PAGE_SIZE });
      if (!listGuard.isLatest(seq)) return;
      hasPreviousRows.current = (data.data?.length ?? 0) > 0;
      setResult(data);
      setError(null);
      setStale(false);
    } catch (err: unknown) {
      if (!listGuard.isLatest(seq)) return;
      setStale(hasPreviousRows.current);
      setError(err);
    } finally {
      if (listGuard.isLatest(seq)) setLoading(false);
    }
  }, [employeeId, listGuard, page]);

  useEffect(() => { void loadEmployees(); }, [refreshKey, loadEmployees]);
  useEffect(() => { void load(); }, [refreshKey, load]);

  const rows = useMemo(() => {
    const raw = result?.data ?? [];
    const needle = businessObjectId.trim().toLowerCase();
    const filtered = raw.filter((item) => {
      if (state !== 'all' && item.state !== state) return false;
      if (cloneId && item.cloneId !== cloneId) return false;
      if (!needle) return true;
      const objectName = item.businessObjectName ?? '';
      return `${item.businessObjectId} ${objectName}`.toLowerCase().includes(needle);
    });
    return [...filtered].sort((a, b) => {
      const rank = PRIORITY_RANK[a.state] - PRIORITY_RANK[b.state];
      if (rank !== 0) return rank;
      const priority = b.priority - a.priority;
      if (priority !== 0) return priority;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  }, [businessObjectId, cloneId, result, state]);

  const cloneOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of result?.data ?? []) {
      if (!item.cloneId) continue;
      const label = displayName(item.cloneOwnerName) ?? shortId(item.cloneId);
      map.set(item.cloneId, label);
    }
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  }, [result]);

  const renderOwner = (row: WorkItem) => (
    <Text type="secondary" data-testid="cockpit-work-owner">
      {t('workbench.cockpit.work.employee')}: {displayName(row.employeeName) ?? '—'} ·{' '}
      {t('workbench.cockpit.work.clone')}: {displayName(row.cloneOwnerName) ?? '—'}
    </Text>
  );
  const renderState = (value: WorkItemState) => (
    <Tag color={workItemStateColor(value)} data-testid="cockpit-work-state">
      {workItemStateLabel(t, value)}
    </Tag>
  );
  const renderSla = (row: WorkItem) => {
    const at = row.slaAt ?? row.dueAt;
    return (
      <Space size={4} wrap>
        <Text type={row.slaExpired ? 'danger' : undefined}>{at ? formatDateTime(at) : '—'}</Text>
        {row.slaExpired ? (
          <Tag color="red" data-testid="cockpit-work-sla-expired">
            {t('workbench.cockpit.work.slaExpired')}
          </Tag>
        ) : null}
      </Space>
    );
  };
  const renderDetail = (row: WorkItem) => (
    <div data-testid="cockpit-work-detail" style={{ padding: token.paddingSM }}>
      <div>{t('workbench.cockpit.work.criteria')}: {firstDisplayableString(row.acceptanceCriteria) ?? '—'}</div>
      <div>{t('workbench.cockpit.work.createdAt')}: {formatDateTime(row.createdAt)}</div>
      <div>{t('workbench.cockpit.work.updatedAt')}: {formatDateTime(row.updatedAt)}</div>
      <div>
        {t('workbench.cockpit.work.parent')}:{' '}
        {row.parentWorkItemId ? shortId(row.parentWorkItemId) : '—'}
      </div>
    </div>
  );

  const columns: TableProps<WorkItem>['columns'] = [
    {
      title: t('workbench.cockpit.col.workItem'),
      key: 'workItem',
      width: 260,
      render: (_: unknown, row) => {
        const summary = firstDisplayableString(row.acceptanceCriteria);
        return (
          <Space orientation="vertical" size={0}>
            <Tooltip title={summary ?? row.id}>
              <Text data-testid="cockpit-work-summary" title={summary ?? row.id}>
                {summary ? truncateSummary(summary) : shortId(row.id)}
              </Text>
            </Tooltip>
            {renderOwner(row)}
          </Space>
        );
      },
    },
    {
      title: t('workbench.cockpit.col.businessObject'),
      key: 'businessObject',
      width: 180,
      render: (_: unknown, row) => {
        const name = displayName(row.businessObjectName);
        return (
          <Tooltip title={name ?? row.businessObjectId}>
            <span data-testid="cockpit-work-object" title={name ?? row.businessObjectId}>
              {name ?? shortId(row.businessObjectId)}
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: t('workbench.cockpit.col.state'),
      dataIndex: 'state',
      key: 'state',
      width: 110,
      render: renderState,
    },
    {
      title: t('workbench.cockpit.col.priority'),
      dataIndex: 'priority',
      key: 'priority',
      width: 80,
      render: (value: number) => <Text strong>{value}</Text>,
    },
    {
      title: t('workbench.cockpit.col.source'),
      dataIndex: 'source',
      key: 'source',
      width: 100,
      render: (value: string) => workItemSourceLabel(t, value),
    },
    {
      title: t('workbench.cockpit.col.dueSla'),
      key: 'sla',
      width: 180,
      render: (_: unknown, row) => renderSla(row),
    },
    {
      title: t('workbench.cockpit.col.updatedAt'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
  ];

  const refreshLabel = (
    <Space className="cockpit-work-filters" size={8} wrap style={{ width: '100%' }}>
      <Select
        allowClear
        showSearch
        style={isMobile ? undefined : { minWidth: 200 }}
        placeholder={t('workbench.cockpit.filter.employee')}
        aria-label={t('workbench.cockpit.filter.employee')}
        data-testid="cockpit-work-employee"
        value={employeeId || undefined}
        filterOption={(input, option) =>
          String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
        options={employees.map((item) => ({ value: item.id, label: employeeSelectLabel(item, t) }))}
        onChange={(value) => { onEmployeeChange(value ?? ''); onCloneChange(''); onPageChange(1); }}
      />
      <Select
        allowClear
        style={isMobile ? undefined : { minWidth: 140 }}
        placeholder={t('workbench.cockpit.filter.clone')}
        aria-label={t('workbench.cockpit.filter.clone')}
        data-testid="cockpit-work-clone"
        value={cloneId || undefined}
        options={cloneOptions}
        onChange={(value) => { onCloneChange(value ?? ''); onPageChange(1); }}
      />
      <Select
        style={isMobile ? undefined : { minWidth: 130 }}
        aria-label={t('workbench.cockpit.filter.stateGroup')}
        data-testid="cockpit-work-state"
        value={state}
        options={STATE_GROUPS.map((value) => ({
          value,
          label: value === 'all'
            ? t('workbench.filter.all')
            : workItemStateLabel(t, value as WorkItemState),
        }))}
        onChange={(value) => { onStateChange(value); onPageChange(1); }}
      />
      <Input
        allowClear
        style={isMobile ? undefined : { maxWidth: 200 }}
        placeholder={t('workbench.cockpit.filter.businessObject')}
        aria-label={t('workbench.cockpit.filter.businessObject')}
        data-testid="cockpit-work-object-filter"
        value={businessObjectId}
        onChange={(event) => onBusinessObjectChange(event.target.value)}
      />
      <Button
        aria-label={t('workbench.cockpit.refresh')}
        icon={<ReloadOutlined aria-hidden />}
        data-testid="cockpit-work-refresh"
        loading={loading}
        onClick={() => void load()}
      />
    </Space>
  );

  const empty = (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={result?.data?.length ? t('workbench.cockpit.empty.filtered') : t('workbench.cockpit.work.empty')}
    >
      {employeeId ? (
        <Button onClick={() => nav(`/employees/${encodeURIComponent(employeeId)}`)}>
          {t('workbench.cockpit.action.openEmployee')}
        </Button>
      ) : null}
    </Empty>
  );

  return (
    <div data-testid="cockpit-work-items">
      {employeeError !== null ? (
        <Alert
          type="error"
          showIcon
          title={t('workbench.cockpit.employeeLoadError')}
          action={<Button size="small" onClick={() => void loadEmployees()}>{t('workbench.action.retry')}</Button>}
        />
      ) : null}
      <PanelFrame
        testId="cockpit-work-frame"
        error={error}
        staleError={stale}
        loading={loading}
        rows={rows.length}
        onRetry={() => void load()}
        onDismissStale={() => setStale(false)}
        refreshLabel={refreshLabel}
      >
        {rows.length === 0 ? (
          <div style={{ padding: token.padding }}>{empty}</div>
        ) : isMobile ? (
          <ul className="cockpit-work-list" ref={listRef} data-testid="cockpit-work-mobile-cards">
            {rows.map((row) => {
              const summary = firstDisplayableString(row.acceptanceCriteria);
              return (
                <li key={row.id} data-testid="cockpit-work-mobile-card">
                  <div className="cockpit-work-title">
                    <strong className="cockpit-card-clamp" data-testid="cockpit-work-summary">
                      {summary ?? shortId(row.id)}
                    </strong>
                    {renderState(row.state)}
                  </div>
                  {renderOwner(row)}
                  <div>
                    {t('workbench.cockpit.col.businessObject')}:{' '}
                    <span data-testid="cockpit-work-object">{displayName(row.businessObjectName) ?? row.businessObjectId}</span>
                  </div>
                  <div>
                    {t('workbench.cockpit.col.priority')}: {row.priority} ·{' '}
                    {t('workbench.cockpit.col.source')}: {workItemSourceLabel(t, row.source)}
                  </div>
                  {row.slaAt || row.dueAt || row.slaExpired ? (
                    <div>{t('workbench.cockpit.col.dueSla')}: {renderSla(row)}</div>
                  ) : null}
                  <details>
                    <summary>{t('workbench.cockpit.work.details')}</summary>
                    {renderDetail(row)}
                  </details>
                </li>
              );
            })}
          </ul>
        ) : (
          <Table<WorkItem>
            rowKey="id"
            size="middle"
            dataSource={rows}
            columns={columns}
            pagination={{
              current: page,
              pageSize: PAGE_SIZE,
              total: result?.total ?? 0,
              size: 'small',
              onChange: onPageChange,
            }}
            expandable={{
              expandedRowKeys: expanded ? [expanded] : [],
              onExpandedRowsChange: (keys) => setExpanded(String(keys[0] ?? '') || null),
              expandedRowRender: renderDetail,
            }}
          />
        )}
        {isMobile && (result?.total ?? 0) > PAGE_SIZE ? (
          <Pagination
            simple={{ readOnly: true }}
            current={page}
            pageSize={PAGE_SIZE}
            total={result?.total}
            showSizeChanger={false}
            onChange={(next) => {
              onPageChange(next);
              listRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
            }}
          />
        ) : null}
      </PanelFrame>
    </div>
  );
}
