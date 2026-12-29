/**
 * W4-7：值守职责管理面板（默认导出，无 props，供路由懒加载挂载）。
 *
 * 列表：职责名称、归属数字员工、范围、周期、加固与效能、启停、上次运行；
 * 顶部集成值守效能总览记分卡（巡检轮次、有效产出率、降级预警、重叠风险）。
 */
import './employee-duty-hardening.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { employeeDutyApi } from './api';
import CharterFormModal from './CharterFormModal';
import DutyEffectivenessBanner from './DutyEffectivenessBanner';
import RunsDrawer from './RunsDrawer';
import { SCOPE_LABELS } from './labels';
import { useDutyHardeningCopy } from './duty-hardening-copy';
import type {
  DutyCharterEffectivenessItem,
  DutyEffectivenessKpiStatus,
  DutyEffectivenessSummary,
  DutyScopeType,
  EmployeeDutyCharter,
} from './types';

type EnabledFilter = 'all' | 'enabled' | 'disabled';

const SCOPE_TAG_COLOR: Record<DutyScopeType, string> = {
  project: 'blue',
  skill: 'geekblue',
  queue: 'purple',
  global_readonly: 'default',
};

const KPI_STATUS_COLOR: Record<DutyEffectivenessKpiStatus, string> = {
  healthy: 'success',
  noisy: 'warning',
  stepdown_recommended: 'error',
  idle: 'default',
};

export default function EmployeeDutyPage() {
  const { t } = useTranslation();
  const copy = useDutyHardeningCopy();
  const [charters, setCharters] = useState<EmployeeDutyCharter[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [filter, setFilter] = useState<EnabledFilter>('all');

  const [windowDays, setWindowDays] = useState(30);
  const [effectiveness, setEffectiveness] = useState<DutyEffectivenessSummary | null>(null);
  const [effectivenessLoading, setEffectivenessLoading] = useState(false);
  const [resettingId, setResettingId] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<EmployeeDutyCharter | null>(null);
  const [drawerCharter, setDrawerCharter] = useState<EmployeeDutyCharter | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);

  const loadEffectiveness = useCallback(
    async (enabled?: boolean, days = windowDays) => {
      if (typeof employeeDutyApi.effectiveness !== 'function') return;
      setEffectivenessLoading(true);
      try {
        const summary = await employeeDutyApi.effectiveness({ enabled, windowDays: days });
        setEffectiveness(summary);
      } catch {
        // 效能汇总为旁路遥测，失败不阻塞主表操作
      } finally {
        setEffectivenessLoading(false);
      }
    },
    [windowDays],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const enabled = filter === 'all' ? undefined : filter === 'enabled';
    try {
      const page = await employeeDutyApi.list({ enabled, page: 1, pageSize: 100 });
      setCharters(page.items ?? []);
    } catch (err) {
      setLoadError(err);
      showApiError(err, t('employeeDuty.msg.loadFailed'));
    } finally {
      setLoading(false);
    }
    void loadEffectiveness(enabled, windowDays);
  }, [filter, t, loadEffectiveness, windowDays]);

  useEffect(() => {
    void load();
  }, [load]);

  const effectivenessById = useMemo(() => {
    const map = new Map<string, DutyCharterEffectivenessItem>();
    for (const item of effectiveness?.items ?? []) {
      map.set(item.charterId, item);
    }
    return map;
  }, [effectiveness]);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (row: EmployeeDutyCharter) => {
    setEditing(row);
    setFormOpen(true);
  };

  const openEditById = (charterId: string) => {
    const target = charters.find((item) => item.id === charterId);
    if (target) openEdit(target);
  };

  const handleResetNoop = async (charterId: string) => {
    const target = charters.find((item) => item.id === charterId);
    if (!target) return;
    setResettingId(charterId);
    try {
      await employeeDutyApi.update(target.id, {
        expectedVersion: target.version,
        resetNoopCounter: true,
      });
      message.success(copy.stepdownResetSuccess);
      void load();
    } catch (err) {
      showApiError(err, t('employeeDuty.msg.loadFailed'));
    } finally {
      setResettingId(null);
    }
  };

  const handleToggle = async (row: EmployeeDutyCharter, enabled: boolean) => {
    try {
      await employeeDutyApi.toggle(row.id, {
        expectedVersion: row.version,
        enabled,
      });
      message.success(t('employeeDuty.msg.toggled'));
      void load();
    } catch (err) {
      showApiError(err, t('employeeDuty.msg.loadFailed'));
    }
  };

  const handleRun = async (row: EmployeeDutyCharter) => {
    setRunningId(row.id);
    try {
      const outcome = await employeeDutyApi.run(row.id);
      if (outcome.run) {
        message.success(
          outcome.claimed ? t('employeeDuty.msg.runClaimed') : t('employeeDuty.msg.runTriggered'),
        );
      } else {
        message.info(t('employeeDuty.msg.runSkipped'));
      }
      void load();
    } catch (err) {
      showApiError(err, t('employeeDuty.msg.loadFailed'));
    } finally {
      setRunningId(null);
    }
  };

  const handleDelete = async (row: EmployeeDutyCharter) => {
    try {
      await employeeDutyApi.remove(row.id);
      message.success(t('employeeDuty.msg.deleted'));
      void load();
    } catch (err) {
      showApiError(err, t('employeeDuty.msg.loadFailed'));
    }
  };

  const filterOptions: Array<{ value: EnabledFilter; label: string }> = [
    { value: 'all', label: t('employeeDuty.filter.all') },
    { value: 'enabled', label: t('employeeDuty.filter.enabled') },
    { value: 'disabled', label: t('employeeDuty.filter.disabled') },
  ];

  return (
    <Space orientation="vertical" style={{ width: '100%' }} size="middle">
      <PageHeader
        title={t('employeeDuty.title')}
        description={t('employeeDuty.subtitle')}
        extra={
          <Space>
            <Button onClick={load}>{t('employeeDuty.refresh')}</Button>
            <Button type="primary" onClick={openCreate}>
              {t('employeeDuty.new')}
            </Button>
          </Space>
        }
      />

      <DutyEffectivenessBanner
        summary={effectiveness}
        loading={effectivenessLoading}
        windowDays={windowDays}
        onWindowDaysChange={(days) => setWindowDays(days)}
        onEditCharter={openEditById}
        onResetNoop={(id) => void handleResetNoop(id)}
        resettingId={resettingId}
      />

      <Select
        value={filter}
        options={filterOptions}
        onChange={(v) => setFilter(v)}
        style={{ minWidth: 160 }}
      />
      {loadError ? (
        <StateError
          error={loadError}
          title={t('employeeDuty.msg.loadFailed')}
          onRetry={() => void load()}
        />
      ) : (
        <Table<EmployeeDutyCharter>
        rowKey="id"
        loading={loading}
        dataSource={charters}
        pagination={false}
        columns={[
          {
            title: t('employeeDuty.column.name'),
            dataIndex: 'name',
            render: (value: string) => <Typography.Text strong>{value}</Typography.Text>,
          },
          {
            title: t('employeeDuty.column.employee'),
            dataIndex: 'employeeId',
            render: (value: string) => value,
          },
          {
            title: t('employeeDuty.column.scope'),
            dataIndex: 'scopeType',
            render: (value: DutyScopeType, row) => (
              <Space orientation="vertical" size={0}>
                <Tag color={SCOPE_TAG_COLOR[value]}>{t(SCOPE_LABELS[value])}</Tag>
                {row.scopeRef ? <Typography.Text type="secondary">{row.scopeRef}</Typography.Text> : null}
              </Space>
            ),
          },
          {
            title: t('employeeDuty.column.interval'),
            dataIndex: 'intervalMinutes',
            render: (value: number) => `${value} ${t('employeeDuty.unit.minutes')}`,
          },
          {
            title: copy.colHardening,
            key: 'hardening',
            render: (_: unknown, row) => {
              const eff = effectivenessById.get(row.id);
              const kpi = eff?.kpiStatus ?? row.lastEffectiveness?.kpiStatus;
              const cap = row.maxWorkItemsPerRound ?? eff?.maxWorkItemsPerRound;
              const quiet = row.quietReplyEnabled ?? eff?.quietReplyEnabled ?? false;
              const precheckKind = row.precheckConfig?.kind;
              const dupRisk = eff?.duplicateRiskCount ?? 0;

              return (
                <Space size={4} wrap>
                  {kpi && (
                    <Tag color={KPI_STATUS_COLOR[kpi]}>
                      {copy.kpiStatusLabels[kpi]}
                      {eff && eff.patrolRounds > 0
                        ? ` · ${Math.round(eff.actionableRate * 100)}%`
                        : ''}
                    </Tag>
                  )}
                  {typeof cap === 'number' && (
                    <Tag>
                      {cap === 0 ? copy.badgeReadonlyCap : copy.badgeWorkItemsCap(cap)}
                    </Tag>
                  )}
                  {quiet && <Tag color="cyan">{copy.badgeQuietReply}</Tag>}
                  {precheckKind === 'http_health' && (
                    <Tag color="geekblue">{copy.badgePrecheckHttp}</Tag>
                  )}
                  {precheckKind === 'backlog_threshold' && (
                    <Tag color="purple">{copy.badgePrecheckBacklog}</Tag>
                  )}
                  {dupRisk > 0 && <Tag color="warning">{copy.badgeDupRisk(dupRisk)}</Tag>}
                </Space>
              );
            },
          },
          {
            title: t('employeeDuty.column.enabled'),
            dataIndex: 'enabled',
            render: (value: boolean, row) => (
              <Switch checked={value} onChange={(v) => void handleToggle(row, v)} />
            ),
          },
          {
            title: t('employeeDuty.column.lastRunAt'),
            dataIndex: 'lastRunAt',
            render: (value: string | null) => (value ? formatDateTime(value) : '-'),
          },
          {
            title: t('employeeDuty.column.actions'),
            key: 'actions',
            render: (_: unknown, row) => (
              <Space>
                <Button size="small" onClick={() => openEdit(row)}>
                  {t('employeeDuty.action.edit')}
                </Button>
                <Button
                  size="small"
                  loading={runningId === row.id}
                  onClick={() => void handleRun(row)}
                >
                  {t('employeeDuty.action.run')}
                </Button>
                <Button size="small" onClick={() => setDrawerCharter(row)}>
                  {t('employeeDuty.action.runs')}
                </Button>
                <Popconfirm
                  title={t('employeeDuty.action.delete')}
                  description={t('employeeDuty.action.confirmDelete')}
                  onConfirm={() => void handleDelete(row)}
                >
                  <Button size="small" danger>
                    {t('employeeDuty.action.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
        />
      )}
      <CharterFormModal
        open={formOpen}
        initial={editing}
        onClose={() => setFormOpen(false)}
        onSubmitted={() => {
          setFormOpen(false);
          void load();
        }}
      />
      <RunsDrawer charter={drawerCharter} onClose={() => setDrawerCharter(null)} />
    </Space>
  );
}
