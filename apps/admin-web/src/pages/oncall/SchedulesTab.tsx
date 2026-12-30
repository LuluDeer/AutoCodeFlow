import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  deleteSchedule,
  getCurrent,
  listOverrides,
  listSchedules,
  updateSchedule,
} from './api';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { confirmDanger } from '../../utils/confirmDanger';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { ScheduleModal } from './ScheduleModal';
import { useScheduleUsers, userLabel } from './users';
import { OverrideModal } from './OverrideModal';
import type {
  CurrentOncall,
  OncallOverride,
  OncallSchedule,
} from './types';

const { Text } = Typography;

/**
 * 「值班表」Tab：值班表 CRUD、覆盖窗口管理、当前值班人查询。整页 ADMIN-only（后端收口）。
 */
export function SchedulesTab() {
  const { t } = useTranslation();
  const users = useScheduleUsers();
  const [schedules, setSchedules] = useState<OncallSchedule[]>([]);
  const [overrideSnapshot, setOverrideSnapshot] = useState<{
    scheduleId: string;
    rows: OncallOverride[];
  } | null>(null);
  const [current, setCurrent] = useState<CurrentOncall[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<OncallSchedule | null>(null);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [activeScheduleId, setActiveScheduleId] = useState<string | undefined>();
  const overrideOwnerRef = useRef<string | undefined>(undefined);
  const overrideLoadSeqRef = useRef(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, cur] = await Promise.all([listSchedules(), getCurrent()]);
      setSchedules(list);
      setCurrent(cur);
      setActiveScheduleId((prev) => prev ?? list[0]?.id);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadOverrides = useCallback(async (scheduleId?: string) => {
    if (!scheduleId || scheduleId !== overrideOwnerRef.current) return;
    const loadSeq = ++overrideLoadSeqRef.current;
    const ownsResult = () =>
      scheduleId === overrideOwnerRef.current && loadSeq === overrideLoadSeqRef.current;
    try {
      const rows = await listOverrides(scheduleId);
      if (ownsResult()) setOverrideSnapshot({ scheduleId, rows });
    } catch (err) {
      if (ownsResult()) showApiError(err);
    }
  }, []);

  // 在选择提交时使旧读失效，不等发起新读的 effect。
  useLayoutEffect(() => {
    overrideOwnerRef.current = activeScheduleId;
    return () => {
      overrideOwnerRef.current = undefined;
      overrideLoadSeqRef.current += 1;
    };
  }, [activeScheduleId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!activeScheduleId) {
      setOverrideSnapshot(null);
      return;
    }
    void loadOverrides(activeScheduleId);
  }, [activeScheduleId, loadOverrides]);

  const refreshCurrent = async () => {
    try {
      setCurrent(await getCurrent(activeScheduleId));
    } catch (err) {
      showApiError(err);
    }
  };

  const toggleEnabled = async (row: OncallSchedule, enabled: boolean) => {
    try {
      await updateSchedule(row.id, { enabled });
      void load();
    } catch (err) {
      showApiError(err);
    }
  };

  const confirmDelete = (row: OncallSchedule) => {
    void confirmDanger({
      title: t('oncall.schedule.delete'),
      content: t('oncall.schedule.deleteConfirm', { name: row.name }),
    }).then(async (confirmed) => {
      if (!confirmed) return;
        try {
          await deleteSchedule(row.id);
          message.success(t('oncall.schedule.delete'));
          void load();
        } catch (err) {
          showApiError(err);
        }
    });
  };

  const scheduleColumns: ColumnsType<OncallSchedule> = [
    { title: t('oncall.schedule.column.name'), dataIndex: 'name', ellipsis: true },
    { title: t('oncall.schedule.column.timezone'), dataIndex: 'timezone', width: 160 },
    {
      title: t('oncall.schedule.column.rotationPeriod'),
      dataIndex: 'rotationPeriod',
      width: 110,
      render: (v: OncallSchedule['rotationPeriod']) =>
        t(`oncall.schedule.rotation.${v}`),
    },
    {
      title: t('oncall.schedule.column.members'),
      dataIndex: 'members',
      width: 90,
      render: (members: OncallSchedule['members']) => members.length,
    },
    {
      title: t('oncall.schedule.column.enabled'),
      dataIndex: 'enabled',
      width: 100,
      render: (enabled: boolean, row) => (
        <Switch checked={enabled} onChange={(v) => void toggleEnabled(row, v)} />
      ),
    },
    {
      title: t('oncall.schedule.column.actions'),
      width: 150,
      render: (_, row) => (
        <Space>
          <Button
            type="link"
            size="small"
            onClick={() => {
              setEditing(row);
              setModalOpen(true);
            }}
          >
            {t('oncall.schedule.edit')}
          </Button>
          <Button type="link" size="small" danger onClick={() => confirmDelete(row)}>
            {t('oncall.schedule.delete')}
          </Button>
        </Space>
      ),
    },
  ];

  const overrideColumns: ColumnsType<OncallOverride> = [
    {
      title: t('oncall.schedule.override.user'),
      dataIndex: 'userId',
      render: (uid: number) => userLabel(users, uid),
    },
    {
      title: t('oncall.schedule.override.startsAt'),
      dataIndex: 'startsAt',
      render: (v: string) => formatDateTime(v),
    },
    {
      title: t('oncall.schedule.override.endsAt'),
      dataIndex: 'endsAt',
      render: (v: string) => formatDateTime(v),
    },
    { title: t('oncall.schedule.override.reason'), dataIndex: 'reason', ellipsis: true },
  ];

  const currentColumns: ColumnsType<CurrentOncall> = [
    { title: t('oncall.schedule.column.name'), dataIndex: 'name', ellipsis: true },
    {
      title: t('oncall.schedule.override.user'),
      dataIndex: 'userId',
      render: (uid: number | null) => (uid == null ? '—' : userLabel(users, uid)),
    },
    {
      title: t('oncall.schedule.column.rotationPeriod'),
      dataIndex: 'via',
      width: 110,
      render: (v: CurrentOncall['via']) => (
        <Tag>{t(`oncall.schedule.current.via.${v}`)}</Tag>
      ),
    },
    {
      title: t('oncall.schedule.current.nextRotation'),
      dataIndex: 'nextRotationAt',
      render: (v: string | null) =>
        v ? t('oncall.schedule.current.nextRotation', { time: formatDateTime(v) }) : '—',
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            setEditing(null);
            setModalOpen(true);
          }}
        >
          {t('oncall.schedule.add')}
        </Button>
        <Button icon={<ReloadOutlined />} onClick={() => void refreshCurrent()}>
          {t('oncall.schedule.current.query')}
        </Button>
        <Select
          allowClear
          style={{ width: 220 }}
          placeholder={t('oncall.schedule.column.name')}
          value={activeScheduleId}
          onChange={setActiveScheduleId}
          options={schedules.map((s) => ({ value: s.id, label: s.name }))}
        />
      </Space>

      {error ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : (
        <Table<OncallSchedule>
          size="small"
          rowKey="id"
          loading={loading}
          columns={scheduleColumns}
          dataSource={schedules}
          pagination={false}
        />
      )}

      <Space orientation="vertical" size="small" style={{ width: '100%' }}>
        <Space>
          <Text strong>{t('oncall.schedule.current.title')}</Text>
        </Space>
        <Table<CurrentOncall>
          size="small"
          rowKey="scheduleId"
          columns={currentColumns}
          dataSource={current}
          pagination={false}
          locale={{ emptyText: t('oncall.schedule.current.empty') }}
        />
      </Space>

      <Space orientation="vertical" size="small" style={{ width: '100%' }}>
        <Space>
          <Text strong>{t('oncall.schedule.override.title')}</Text>
          <Button
            size="small"
            icon={<PlusOutlined />}
            disabled={!activeScheduleId}
            onClick={() => setOverrideOpen(true)}
          >
            {t('oncall.schedule.override.add')}
          </Button>
        </Space>
        <Table<OncallOverride>
          size="small"
          rowKey="id"
          columns={overrideColumns}
          dataSource={
            activeScheduleId && overrideSnapshot?.scheduleId === activeScheduleId
              ? overrideSnapshot.rows
              : []
          }
          pagination={false}
          locale={{ emptyText: t('oncall.schedule.override.empty') }}
        />
      </Space>

      <ScheduleModal
        open={modalOpen}
        initial={editing}
        onClose={() => setModalOpen(false)}
        onSaved={() => void load()}
      />
      <OverrideModal
        open={overrideOpen}
        schedules={schedules}
        onClose={() => setOverrideOpen(false)}
        onSaved={() => void loadOverrides(activeScheduleId)}
      />
    </Space>
  );
}
