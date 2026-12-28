import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Button, Empty, Select, Space, Table, Tag, Typography, theme,
} from 'antd';
import type { TableProps } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  listEmployeeDecisions,
  slaRemainingInfo,
  type DecisionStatus,
  type EmployeeDecision,
} from '../../../api/employee-decisions';
import { employeesApi, type Employee } from '../../../api/employees';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useRaceGuard } from '../../../utils/raceGuard';
import DecisionCards from './DecisionCards';
import PanelFrame from './PanelFrame';
import {
  decisionKindLabel, decisionStatusColor, decisionStatusLabel, employeeSelectLabel, shortId,
} from './utils';

const { Text } = Typography;
const STATUSES: readonly DecisionStatus[] = ['proposed', 'decided', 'applied', 'superseded'];
const PAGE_SIZE = 5;

export interface DecisionsPanelProps {
  employeeId: string;
  status: string;
  kind: string;
  page: number;
  refreshKey: number;
  onEmployeeChange: (value: string) => void;
  onStatusChange: (value: string) => void;
  onKindChange: (value: string) => void;
  onPageChange: (page: number) => void;
}

/** 待裁决预览：默认 proposed，SLA 超时置顶，深链唯一裁决页。 */
export default function DecisionsPanel({
  employeeId, status, kind, page, refreshKey,
  onEmployeeChange, onStatusChange, onKindChange, onPageChange,
}: DecisionsPanelProps) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const employeesGuard = useRaceGuard();
  const listGuard = useRaceGuard();
  const nowMs = Date.now();

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeeError, setEmployeeError] = useState<unknown>(null);
  const [items, setItems] = useState<EmployeeDecision[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [stale, setStale] = useState(false);

  const loadEmployees = useCallback(async () => {
    const seq = employeesGuard.next();
    try {
      const result = await employeesApi.list({ page: 1, pageSize: 100 });
      if (!employeesGuard.isLatest(seq)) return;
      setEmployees(result.items);
      setEmployeeError(null);
    } catch (err: unknown) {
      if (employeesGuard.isLatest(seq)) setEmployeeError(err);
    }
  }, [employeesGuard]);

  const load = useCallback(async () => {
    const seq = listGuard.next();
    setLoading(true);
    try {
      const result = await listEmployeeDecisions({
        ...(employeeId ? { employeeId } : {}),
        ...(status !== 'all' ? { status: status as DecisionStatus } : {}),
        page,
        pageSize: PAGE_SIZE,
      });
      if (!listGuard.isLatest(seq)) return;
      setItems(result.items);
      setTotal(result.total);
      setError(null);
      setStale(false);
    } catch (err: unknown) {
      if (!listGuard.isLatest(seq)) return;
      setStale((items?.length ?? 0) > 0);
      setError(err);
    } finally {
      if (listGuard.isLatest(seq)) setLoading(false);
    }
  }, [employeeId, items?.length, listGuard, page, status]);

  useEffect(() => { void loadEmployees(); }, [refreshKey, loadEmployees]);
  useEffect(() => { void load(); }, [refreshKey, load]);

  const employee = employees.find((item) => item.id === employeeId);
  const rows = useMemo(() => {
    const filtered = (items ?? []).filter((item) => kind === 'all' || item.kind === kind);
    return [...filtered].sort((a, b) => {
      const aOverdue = slaRemainingInfo(a.slaAt, nowMs)?.overdue === true ? 0 : 1;
      const bOverdue = slaRemainingInfo(b.slaAt, nowMs)?.overdue === true ? 0 : 1;
      if (aOverdue !== bOverdue) return aOverdue - bOverdue;
      const aSla = a.slaAt ? Date.parse(a.slaAt) : Number.POSITIVE_INFINITY;
      const bSla = b.slaAt ? Date.parse(b.slaAt) : Number.POSITIVE_INFINITY;
      if (aSla !== bSla) return aSla - bSla;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }, [items, kind, nowMs]);

  const openDecision = (id: string) => nav(`/employee-decisions?decisionId=${encodeURIComponent(id)}`);

  const columns: TableProps<EmployeeDecision>['columns'] = [
    {
      title: t('workbench.cockpit.col.employee'),
      key: 'employee',
      width: 140,
      render: () => (
        <Text strong data-testid="cockpit-decision-employee">
          {employee?.name ?? shortId(employeeId)}
        </Text>
      ),
    },
    {
      title: t('workbench.cockpit.col.clone'),
      dataIndex: 'cloneId',
      key: 'cloneId',
      width: 140,
      render: (value: string | null) => (
        <Text type="secondary" data-testid="cockpit-decision-clone">
          {value ? shortId(value) : '—'}
        </Text>
      ),
    },
    {
      title: t('workbench.cockpit.col.kind'),
      dataIndex: 'kind',
      key: 'kind',
      width: 90,
      render: (value: EmployeeDecision['kind']) => (
        <Tag data-testid="cockpit-decision-kind">
          {decisionKindLabel(t, value)}
        </Tag>
      ),
    },
    {
      title: t('workbench.cockpit.col.question'),
      dataIndex: 'question',
      key: 'question',
      ellipsis: true,
      render: (value: string) => (
        <Text data-testid="cockpit-decision-question" ellipsis={{ tooltip: value }}>{value}</Text>
      ),
    },
    {
      title: t('workbench.cockpit.col.sla'),
      key: 'sla',
      width: 140,
      render: (_: unknown, row) => {
        const info = slaRemainingInfo(row.slaAt, nowMs);
        if (!info) return <Text type="secondary">—</Text>;
        return (
          <Text
            type={info.overdue ? 'danger' : undefined}
            data-testid={info.overdue ? 'cockpit-decision-sla-overdue' : 'cockpit-decision-sla'}
          >
            {info.overdue
              ? t('workbench.cockpit.decision.sla.overdue', { duration: info.duration })
              : t('workbench.cockpit.decision.sla.left', { duration: info.duration })}
          </Text>
        );
      },
    },
    {
      title: t('workbench.cockpit.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (value: DecisionStatus) => (
        <Tag color={decisionStatusColor(value)} data-testid="cockpit-decision-status">
          {decisionStatusLabel(t, value)}
        </Tag>
      ),
    },
    {
      title: t('workbench.cockpit.col.actions'),
      key: 'actions',
      width: 100,
      render: (_: unknown, row) => (
        <Button
          size="small"
          data-testid="cockpit-decision-handle"
          onClick={() => openDecision(row.id)}
        >
          {t('workbench.cockpit.action.handle')}
        </Button>
      ),
    },
  ];

  const refreshLabel = (
    <Space size={8} wrap style={{ width: '100%' }}>
      <Select
        allowClear
        showSearch
        style={{ minWidth: 200 }}
        placeholder={t('workbench.cockpit.filter.employee')}
        aria-label={t('workbench.cockpit.filter.employee')}
        data-testid="cockpit-decision-employee-filter"
        value={employeeId || undefined}
        filterOption={(input, option) =>
          String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
        options={employees.map((item) => ({ value: item.id, label: employeeSelectLabel(item, t) }))}
        onChange={(value) => { onEmployeeChange(value ?? ''); onPageChange(1); }}
      />
      <Select
        style={{ minWidth: 140 }}
        aria-label={t('workbench.cockpit.filter.status')}
        data-testid="cockpit-decision-status-filter"
        value={status}
        options={[
          { value: 'all', label: t('workbench.filter.all') },
          ...STATUSES.map((value) => ({ value, label: decisionStatusLabel(t, value) })),
        ]}
        onChange={(value) => { onStatusChange(value); onPageChange(1); }}
      />
      <Select
        style={{ minWidth: 120 }}
        aria-label={t('workbench.cockpit.filter.kind')}
        data-testid="cockpit-decision-kind-filter"
        value={kind}
        options={[
          { value: 'all', label: t('workbench.filter.allKind') },
          { value: 'fact', label: decisionKindLabel(t, 'fact') },
          { value: 'strategy', label: decisionKindLabel(t, 'strategy') },
        ]}
        onChange={(value) => { onKindChange(value); onPageChange(1); }}
      />
      <Button
        aria-label={t('workbench.cockpit.refresh')}
        icon={<ReloadOutlined aria-hidden />}
        data-testid="cockpit-decision-refresh"
        loading={loading}
        onClick={() => void load()}
      />
    </Space>
  );

  const empty = (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={t('workbench.cockpit.decision.empty')}
    >
      <Space wrap>
        <Button
          data-testid="cockpit-decision-clear"
          onClick={() => {
            onEmployeeChange('');
            onStatusChange('all');
            onKindChange('all');
            onPageChange(1);
          }}
        >
          {t('workbench.session.clearFilters')}
        </Button>
        <Button
          data-testid="cockpit-decision-decided"
          onClick={() => { onStatusChange('decided'); onPageChange(1); }}
        >
          {t('workbench.cockpit.action.viewDecided')}
        </Button>
      </Space>
    </Empty>
  );

  return (
    <div data-testid="cockpit-decisions">
      {employeeError !== null ? (
        <Alert
          type="error"
          showIcon
          title={t('workbench.cockpit.employeeLoadError')}
          action={<Button size="small" onClick={() => void loadEmployees()}>{t('workbench.action.retry')}</Button>}
        />
      ) : null}
      <PanelFrame
        testId="cockpit-decisions-frame"
        error={error}
        staleError={stale}
        loading={loading}
        rows={rows.length}
        skeletonRows={PAGE_SIZE}
        onRetry={() => void load()}
        onDismissStale={() => setStale(false)}
        refreshLabel={refreshLabel}
      >
        {rows.length === 0 ? (
          <div style={{ padding: token.padding }}>{empty}</div>
        ) : isMobile ? (
          <DecisionCards
            rows={rows}
            employeeName={employee?.name ?? shortId(employeeId)}
            onOpen={openDecision}
          />
        ) : (
          <Table<EmployeeDecision>
            rowKey="id"
            size="middle"
            dataSource={rows}
            columns={columns}
            pagination={{
              current: page,
              pageSize: PAGE_SIZE,
              total,
              size: 'small',
              onChange: onPageChange,
            }}
          />
        )}
      </PanelFrame>
    </div>
  );
}
