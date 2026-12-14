import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Button, Empty, Input, Select, Space, Table, Tag, Tooltip, Typography, theme,
} from 'antd';
import type { TableProps } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { client } from '../../../api/client';
import { employeesApi, type Employee } from '../../../api/employees';
import { listEmployeeDecisions, type EmployeeDecision } from '../../../api/employee-decisions';
import { useRaceGuard } from '../../../utils/raceGuard';
import { formatDateTime } from '../../../utils/timeFormat';
import PanelFrame from './PanelFrame';
import { displayName, employeeSelectLabel, employeeTitle, shortId } from './utils';

const { Text } = Typography;

type CloneStatus = 'provisioning' | 'active' | 'paused' | 'revoked';
interface EmployeeCloneRow {
  id: string;
  employeeId: string;
  ownerUserId: number;
  ownerUsername?: string | null;
  ownerEmail?: string | null;
  status: CloneStatus;
  lastActiveAt?: string | null;
  createdAt: string;
}

const CLONE_STATUSES: readonly CloneStatus[] = ['provisioning', 'active', 'paused', 'revoked'];
const STATUS_ORDER: Record<CloneStatus, number> = {
  active: 0,
  provisioning: 1,
  paused: 2,
  revoked: 3,
};

function cloneStatusLabel(t: import('i18next').TFunction, status: CloneStatus): string {
  switch (status) {
    case 'provisioning':
      return t('workbench.cockpit.clone.status.provisioning');
    case 'active':
      return t('workbench.cockpit.clone.status.active');
    case 'paused':
      return t('workbench.cockpit.clone.status.paused');
    default:
      return t('workbench.cockpit.clone.status.revoked');
  }
}

function cloneStatusColor(status: CloneStatus): string {
  if (status === 'active') return 'green';
  if (status === 'provisioning') return 'blue';
  if (status === 'paused') return 'orange';
  return 'default';
}

type CloneAction = 'pause' | 'resume';

/** 行操作独立成组件：主面板保持单一职责，也便于把 ADMIN 写操作显式收在一处。 */
function CloneActionButtons({
  row, busy, onAction,
}: {
  row: EmployeeCloneRow;
  busy: boolean;
  onAction: (row: EmployeeCloneRow, action: CloneAction) => void;
}) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const toggle: CloneAction | null = row.status === 'active' || row.status === 'provisioning'
    ? 'pause'
    : 'resume';
  return (
    <Space size={4} wrap>
      <Button
        size="small"
        data-testid="cockpit-clone-decisions"
        onClick={() => nav(`/employee-decisions?employeeId=${encodeURIComponent(row.employeeId)}`)}
      >
        {t('workbench.cockpit.action.viewDecisions')}
      </Button>
      <Button
        size="small"
        data-testid="cockpit-clone-detail"
        onClick={() => nav(`/employees/${encodeURIComponent(row.employeeId)}`)}
      >
        {t('workbench.cockpit.action.openEmployee')}
      </Button>
      {toggle ? (
        <Button
          size="small"
          loading={busy}
          data-testid={`cockpit-clone-${toggle}`}
          onClick={() => onAction(row, toggle)}
        >
          {toggle === 'pause'
            ? t('workbench.cockpit.action.pause')
            : t('workbench.cockpit.action.resume')}
        </Button>
      ) : null}
    </Space>
  );
}

export interface ClonesPanelProps {
  /** URL 里的员工筛选（跨面板共享）；空字符串表示未选择。 */
  employeeId: string;
  status: string;
  ownerQuery: string;
  refreshKey: number;
  onEmployeeChange: (value: string) => void;
  onStatusChange: (value: string) => void;
  onOwnerQueryChange: (value: string) => void;
}

/** 分身台账：员工筛选后的单员工台账 + 真实待裁决计数，不伪造跨员工聚合。 */
export default function ClonesPanel({
  employeeId, status, ownerQuery, refreshKey,
  onEmployeeChange, onStatusChange, onOwnerQueryChange,
}: ClonesPanelProps) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const { token } = theme.useToken();
  const guard = useRaceGuard();

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeeError, setEmployeeError] = useState<unknown>(null);
  const [clones, setClones] = useState<EmployeeCloneRow[] | null>(null);
  const [decisions, setDecisions] = useState<EmployeeDecision[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [stale, setStale] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [busyClone, setBusyClone] = useState<string | null>(null);

  const loadEmployees = useCallback(async () => {
    const seq = guard.next();
    try {
      const page = await employeesApi.list({ page: 1, pageSize: 100 });
      if (!guard.isLatest(seq)) return;
      setEmployees(page.items);
      setEmployeeError(null);
    } catch (err: unknown) {
      if (guard.isLatest(seq)) setEmployeeError(err);
    }
  }, [guard]);

  const loadClones = useCallback(async () => {
    if (!employeeId) {
      setClones([]);
      setDecisions([]);
      setError(null);
      setStale(false);
      setLoading(false);
      return;
    }
    const seq = guard.next();
    setLoading(true);
    try {
      const [cloneRows, decisionPage] = await Promise.all([
        client.get<EmployeeCloneRow[]>(`/employees/${encodeURIComponent(employeeId)}/clones`),
        listEmployeeDecisions({ employeeId, status: 'proposed', page: 1, pageSize: 100 }),
      ]);
      if (!guard.isLatest(seq)) return;
      setClones(cloneRows ?? []);
      setDecisions(decisionPage.items);
      setError(null);
      setStale(false);
    } catch (err: unknown) {
      if (!guard.isLatest(seq)) return;
      setStale((clones?.length ?? 0) > 0);
      setError(err);
    } finally {
      if (guard.isLatest(seq)) setLoading(false);
    }
  }, [clones?.length, employeeId, guard]);

  useEffect(() => { void loadEmployees(); }, [refreshKey, loadEmployees]);
  useEffect(() => { void loadClones(); }, [refreshKey, loadClones]);

  const changeCloneStatus = useCallback(async (row: EmployeeCloneRow, action: CloneAction) => {
    setBusyClone(row.id);
    setActionError(null);
    try {
      await client.post(`/employee-clones/${encodeURIComponent(row.id)}/${action}`);
      await loadClones();
    } catch (err: unknown) {
      setActionError(err);
    } finally {
      setBusyClone(null);
    }
  }, [loadClones]);

  const employee = employees.find((item) => item.id === employeeId);
  const proposedByClone = useMemo(() => {
    const counts = new Map<string, number>();
    for (const decision of decisions) {
      if (decision.status !== 'proposed' || !decision.cloneId) continue;
      counts.set(decision.cloneId, (counts.get(decision.cloneId) ?? 0) + 1);
    }
    return counts;
  }, [decisions]);

  const rows = useMemo(() => {
    const needle = ownerQuery.trim().toLowerCase();
    const filtered = (clones ?? []).filter((row) => {
      if (status !== 'all' && row.status !== status) return false;
      if (!needle) return true;
      const owner = `${row.ownerUsername ?? ''} ${row.ownerEmail ?? ''}`.toLowerCase();
      return owner.includes(needle);
    });
    return [...filtered].sort((a, b) => {
      const byStatus = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      if (byStatus !== 0) return byStatus;
      const byActive = Date.parse(b.lastActiveAt ?? '') - Date.parse(a.lastActiveAt ?? '');
      if (byActive !== 0) return byActive;
      return (a.ownerUsername ?? '').localeCompare(b.ownerUsername ?? '');
    });
  }, [clones, ownerQuery, status]);

  const columns: TableProps<EmployeeCloneRow>['columns'] = [
    {
      title: t('workbench.cockpit.col.employee'),
      key: 'employee',
      render: () => (
        <Space orientation="vertical" size={0}>
          <Text strong>{employee?.name ?? shortId(employeeId)}</Text>
          {employeeTitle(employee) ? (
            <Text type="secondary">{employeeTitle(employee)}</Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('workbench.cockpit.col.clone'),
      key: 'clone',
      render: (_: unknown, row) => (
        <Space orientation="vertical" size={0}>
          <Text>{displayName(row.ownerUsername) ?? shortId(String(row.ownerUserId))}</Text>
          {row.ownerEmail ? <Text type="secondary">{row.ownerEmail}</Text> : null}
        </Space>
      ),
    },
    {
      title: t('workbench.cockpit.col.status'),
      dataIndex: 'status',
      key: 'status',
      render: (value: CloneStatus) => (
        <Tag color={cloneStatusColor(value)}>{cloneStatusLabel(t, value)}</Tag>
      ),
    },
    {
      title: t('workbench.cockpit.col.lastActive'),
      dataIndex: 'lastActiveAt',
      key: 'lastActiveAt',
      render: (value: string | null | undefined) =>
        value ? formatDateTime(value) : <Text type="secondary">—</Text>,
    },
    {
      title: t('workbench.cockpit.col.pending'),
      key: 'pending',
      render: (_: unknown, row) => {
        const count = proposedByClone.get(row.id) ?? 0;
        return count > 0 ? (
          <a
            href={`/employee-decisions?cloneId=${encodeURIComponent(row.id)}`}
            onClick={(event: React.MouseEvent<HTMLAnchorElement>) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey) return;
              event.preventDefault();
              nav(`/employee-decisions?cloneId=${encodeURIComponent(row.id)}`);
            }}
          >
            {count}
          </a>
        ) : <Text type="secondary">—</Text>;
      },
    },
    {
      title: t('workbench.cockpit.col.actions'),
      key: 'actions',
      render: (_: unknown, row) => (
        <CloneActionButtons
          row={row}
          busy={busyClone === row.id}
          onAction={(target, action) => void changeCloneStatus(target, action)}
        />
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
        data-testid="cockpit-clone-employee"
        value={employeeId || undefined}
        filterOption={(input, option) =>
          String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
        options={employees.map((item) => ({
          value: item.id,
          label: employeeSelectLabel(item, t),
        }))}
        onChange={(value) => onEmployeeChange(value ?? '')}
      />
      <Select
        style={{ minWidth: 140 }}
        aria-label={t('workbench.cockpit.filter.status')}
        data-testid="cockpit-clone-status"
        value={status}
        options={[
          { value: 'all', label: t('workbench.filter.all') },
          ...CLONE_STATUSES.map((value) => ({
            value,
            label: cloneStatusLabel(t, value),
          })),
        ]}
        onChange={onStatusChange}
      />
      <Input
        allowClear
        style={{ maxWidth: 220 }}
        placeholder={t('workbench.cockpit.filter.owner')}
        aria-label={t('workbench.cockpit.filter.owner')}
        data-testid="cockpit-clone-owner"
        value={ownerQuery}
        onChange={(event) => onOwnerQueryChange(event.target.value)}
      />
      <Tooltip title={t('workbench.action.retry')}>
        <Button
          aria-label={t('workbench.action.retry')}
          icon={<ReloadOutlined aria-hidden />}
          data-testid="cockpit-clone-refresh"
          loading={loading}
          onClick={() => void loadClones()}
        />
      </Tooltip>
    </Space>
  );

  const empty = employeeId
    ? rows.length === 0 && ownerQuery
      ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('workbench.cockpit.empty.filtered')}
        >
          <Button onClick={() => onOwnerQueryChange('')}>{t('workbench.session.clearFilters')}</Button>
        </Empty>
      )
      : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('workbench.cockpit.clone.empty')}
        >
          <Button onClick={() => nav(`/employees/${encodeURIComponent(employeeId)}`)}>
            {t('workbench.cockpit.action.openEmployee')}
          </Button>
        </Empty>
      )
    : (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t('workbench.cockpit.clone.selectEmployee')}
      >
        <Button onClick={() => void loadEmployees()}>{t('workbench.action.retry')}</Button>
      </Empty>
    );

  return (
    <div data-testid="cockpit-clones">
      {employeeError !== null ? (
        <Alert
          type="error"
          showIcon
          data-testid="cockpit-clone-employee-error"
          title={t('workbench.cockpit.employeeLoadError')}
          action={<Button size="small" onClick={() => void loadEmployees()}>{t('workbench.action.retry')}</Button>}
        />
      ) : null}
      {actionError !== null ? (
        <Alert
          type="error"
          showIcon
          data-testid="cockpit-clone-action-error"
          title={t('workbench.cockpit.clone.actionError')}
          action={<Button size="small" onClick={() => void loadClones()}>{t('workbench.action.retry')}</Button>}
        />
      ) : null}
      <PanelFrame
        testId="cockpit-clones-frame"
        error={error}
        staleError={stale}
        loading={loading}
        rows={rows.length}
        onRetry={() => void loadClones()}
        onDismissStale={() => setStale(false)}
        refreshLabel={refreshLabel}
      >
        {rows.length === 0 ? (
          <div style={{ padding: token.padding }}>
            {empty}
          </div>
        ) : (
          <Table<EmployeeCloneRow>
            rowKey="id"
            size="middle"
            dataSource={rows}
            columns={columns}
            pagination={false}
          />
        )}
      </PanelFrame>
    </div>
  );
}
