/**
 * W4-7：值守职责管理面板（默认导出，无 props，供路由懒加载挂载）。
 *
 * 列表：职责名称、归属数字员工、范围、周期、启停、上次运行；操作含新建、编辑、
 * 立即运行、运行账本、删除。启停切换与删除走后端 CAS / 守卫收口。
 */
import { useCallback, useEffect, useState } from 'react';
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
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { employeeDutyApi } from './api';
import CharterFormModal from './CharterFormModal';
import RunsDrawer from './RunsDrawer';
import { SCOPE_LABELS } from './labels';
import type { EmployeeDutyCharter, DutyScopeType } from './types';

type EnabledFilter = 'all' | 'enabled' | 'disabled';

const SCOPE_TAG_COLOR: Record<DutyScopeType, string> = {
  project: 'blue',
  skill: 'geekblue',
  queue: 'purple',
  global_readonly: 'default',
};

export default function EmployeeDutyPage() {
  const { t } = useTranslation();
  const [charters, setCharters] = useState<EmployeeDutyCharter[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<EnabledFilter>('all');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<EmployeeDutyCharter | null>(null);
  const [drawerCharter, setDrawerCharter] = useState<EmployeeDutyCharter | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const enabled =
        filter === 'all' ? undefined : filter === 'enabled';
      const page = await employeeDutyApi.list({ enabled, page: 1, pageSize: 100 });
      setCharters(page.items ?? []);
    } catch (err) {
      showApiError(err, t('employeeDuty.msg.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [filter, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (row: EmployeeDutyCharter) => {
    setEditing(row);
    setFormOpen(true);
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
      <Select
        value={filter}
        options={filterOptions}
        onChange={(v) => setFilter(v)}
        style={{ minWidth: 160 }}
      />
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
