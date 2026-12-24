/**
 * W7-10：个人自动化规则面板（列表 + 启停 / 立即运行 / 编辑 / 删除 + 运行记录抽屉）。
 *
 * 数据只来自 `/api/personal-automations`（后端按当前 JWT 用户隔离）；非本人规则
 * 后端一律 404，页面统一 showApiError。所有文案走 i18n（unit `personalAutomations`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Empty,
  Popconfirm,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  deletePersonalAutomation,
  listPersonalAutomations,
  runPersonalAutomation,
  togglePersonalAutomation,
} from '../../api/personalAutomations';
import AutomationRunsDrawer from './AutomationRunsDrawer';
import PersonalAutomationEditor from './PersonalAutomationEditor';
import { actionTypeLabel, triggerTypeLabel } from './labels';
import type { PersonalAutomation } from './types';

export default function PersonalAutomationsPanel() {
  const { t } = useTranslation();

  const [rows, setRows] = useState<PersonalAutomation[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<PersonalAutomation | null>(null);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);

  const [runsOpen, setRunsOpen] = useState(false);
  const [runsAutomation, setRunsAutomation] = useState<PersonalAutomation | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await listPersonalAutomations(signal);
      setRows(data.items);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      setLoadError(error);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openCreate = useCallback(() => {
    setEditing(null);
    setEditorOpen(true);
  }, []);

  const openEdit = useCallback((automation: PersonalAutomation) => {
    setEditing(automation);
    setEditorOpen(true);
  }, []);

  const openRuns = useCallback((automation: PersonalAutomation | null) => {
    setRunsAutomation(automation);
    setRunsOpen(true);
  }, []);

  const handleToggle = useCallback(
    async (automation: PersonalAutomation, enabled: boolean) => {
      setTogglingId(automation.id);
      try {
        await togglePersonalAutomation(automation.id, { enabled });
        message.success(t('personalAutomations.toggleSuccess'));
        await load();
      } catch (error: unknown) {
        showApiError(error);
      } finally {
        setTogglingId(null);
      }
    },
    [load, t],
  );

  const handleRun = useCallback(
    async (automation: PersonalAutomation) => {
      setRunningId(automation.id);
      try {
        const run = await runPersonalAutomation(automation.id);
        if (run.status === 'failed') {
          message.warning(
            t('personalAutomations.runFailedRecorded', {
              detail: run.detail ?? '',
            }),
          );
        } else {
          message.success(t('personalAutomations.runSuccess'));
        }
        await load();
      } catch (error: unknown) {
        showApiError(error, t('personalAutomations.runFailed'));
      } finally {
        setRunningId(null);
      }
    },
    [load, t],
  );

  const handleDelete = useCallback(
    async (automation: PersonalAutomation) => {
      try {
        await deletePersonalAutomation(automation.id);
        message.success(t('personalAutomations.deleteSuccess'));
        if (editing?.id === automation.id) {
          setEditorOpen(false);
          setEditing(null);
        }
        await load();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [editing, load, t],
  );

  const columns = useMemo<ColumnsType<PersonalAutomation>>(
    () => [
      {
        title: t('personalAutomations.column.name'),
        dataIndex: 'name',
        ellipsis: true,
        render: (value: string, record: PersonalAutomation) => (
          <Space orientation="vertical" size={0}>
            <span>{value}</span>
            {record.description ? (
              <Typography.Text type="secondary" ellipsis>
                {record.description}
              </Typography.Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: t('personalAutomations.column.triggerType'),
        dataIndex: 'triggerType',
        width: 130,
        render: (value: string) => <Tag>{triggerTypeLabel(t, value)}</Tag>,
      },
      {
        title: t('personalAutomations.column.actionType'),
        dataIndex: 'actionType',
        width: 130,
        render: (value: string) => <Tag color="blue">{actionTypeLabel(t, value)}</Tag>,
      },
      {
        title: t('personalAutomations.column.enabled'),
        dataIndex: 'enabled',
        width: 100,
        render: (value: boolean, record: PersonalAutomation) => (
          <Switch
            checked={value}
            loading={togglingId === record.id}
            onChange={(checked) => void handleToggle(record, checked)}
            aria-label={t('personalAutomations.column.enabled')}
          />
        ),
      },
      {
        title: t('personalAutomations.column.runCount'),
        dataIndex: 'runCount',
        width: 110,
      },
      {
        title: t('personalAutomations.column.lastRunAt'),
        dataIndex: 'lastRunAt',
        width: 190,
        render: (value: string | null) => formatDateTime(value),
      },
      {
        title: t('personalAutomations.column.actions'),
        key: 'actions',
        width: 320,
        render: (_: unknown, record: PersonalAutomation) => (
          <Space size="small" wrap>
            <Button size="small" onClick={() => openEdit(record)}>
              {t('personalAutomations.editLabel')}
            </Button>
            <Button
              size="small"
              loading={runningId === record.id}
              onClick={() => void handleRun(record)}
            >
              {t('personalAutomations.runLabel')}
            </Button>
            <Button size="small" onClick={() => openRuns(record)}>
              {t('personalAutomations.runsLabel')}
            </Button>
            <Popconfirm
              title={t('personalAutomations.deleteConfirm')}
              okText={t('personalAutomations.deleteLabel')}
              cancelText={t('personalAutomations.cancelLabel')}
              onConfirm={() => void handleDelete(record)}
            >
              <Button size="small" danger>
                {t('personalAutomations.deleteLabel')}
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    [t, togglingId, runningId, openEdit, openRuns, handleToggle, handleRun, handleDelete],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap size="middle">
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>
          {t('personalAutomations.refreshLabel')}
        </Button>
        <Button onClick={() => openRuns(null)}>
          {t('personalAutomations.allRunsLabel')}
        </Button>
        <Button type="primary" onClick={openCreate}>
          {t('personalAutomations.createLabel')}
        </Button>
      </Space>

      {loadError ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : (
        <Table<PersonalAutomation>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1100 }}
          locale={{ emptyText: <Empty description={t('personalAutomations.empty')} /> }}
          pagination={false}
        />
      )}

      <PersonalAutomationEditor
        open={editorOpen}
        automation={editing}
        onClose={() => {
          setEditorOpen(false);
          setEditing(null);
        }}
        onSaved={() => {
          setEditorOpen(false);
          setEditing(null);
          void load();
        }}
      />

      <AutomationRunsDrawer
        open={runsOpen}
        automation={runsAutomation}
        onClose={() => {
          setRunsOpen(false);
          setRunsAutomation(null);
        }}
      />
    </Space>
  );
}
