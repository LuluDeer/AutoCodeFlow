/**
 * W4-7：值守职责管理面板（默认导出，无 props，供路由懒加载挂载）。
 *
 * 列表：职责名称、归属数字员工、范围、周期、加固与效能、启停、上次运行；
 * 顶部集成值守效能总览记分卡（巡检轮次、有效产出率、降级预警、重叠风险）。
 */
import './employee-duty-hardening.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Select, Space, Table } from 'antd';
import { useTranslation } from 'react-i18next';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { employeeDutyApi } from './api';
import CharterFormModal from './CharterFormModal';
import DutyEffectivenessBanner from './DutyEffectivenessBanner';
import RunsDrawer from './RunsDrawer';
import { buildEmployeeDutyColumns } from './employee-duty-columns';
import { useDutyHardeningCopy } from './duty-hardening-copy';
import type {
  DutyCharterEffectivenessItem,
  DutyEffectivenessSummary,
  EmployeeDutyCharter,
} from './types';

type EnabledFilter = 'all' | 'enabled' | 'disabled';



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
        columns={buildEmployeeDutyColumns({ t, copy, effectivenessById, runningId, onEdit: openEdit, onToggle: handleToggle, onRun: handleRun, onShowRuns: setDrawerCharter, onDelete: handleDelete })}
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
