/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W7-2 知识库采集定时同步面板（列表 + 新建 / 编辑 + 立即运行 + 运行记录抽屉）。
 *
 * 数据只来自 `/api/kb-ingest-schedules`（后端按当前 JWT 用户隔离可见面）；
 * 越权 / 不存在由后端统一 404，页面统一 showApiError。文案走 i18n
 * （unit `kbIngestSchedules`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  AutoComplete,
  Button,
  Drawer,
  Empty,
  InputNumber,
  Modal,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { formatDateTime } from '../../utils/timeFormat';
import { kbIngestApi } from '../../api/kbIngest';
import {
  createKbIngestSchedule,
  deleteKbIngestSchedule,
  listKbIngestScheduleRuns,
  listKbIngestSchedules,
  runKbIngestScheduleNow,
  updateKbIngestSchedule,
} from '../../api/kbIngestSchedules';
import {
  KB_INGEST_SCHEDULE_INTERVAL_MAX,
  KB_INGEST_SCHEDULE_INTERVAL_MIN,
  type KbIngestSchedule,
  type KbIngestScheduleRun,
} from './types';

interface SourceOption {
  value: string;
  label: string;
}

const PAGE_SIZE = 20;
const RUNS_PAGE_SIZE = 20;

export default function KbIngestSchedulesPanel() {
  const { t } = useTranslation();

  const [rows, setRows] = useState<KbIngestSchedule[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<KbIngestSchedule | null>(null);
  const [saving, setSaving] = useState(false);
  const [sourceId, setSourceId] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState(60);
  const [enabled, setEnabled] = useState(true);
  const [sourceOptions, setSourceOptions] = useState<SourceOption[]>([]);

  const [runsTarget, setRunsTarget] = useState<KbIngestSchedule | null>(null);
  const [runs, setRuns] = useState<KbIngestScheduleRun[]>([]);
  const [runsTotal, setRunsTotal] = useState(0);
  const [runsPage, setRunsPage] = useState(1);
  const [runsPageSize, setRunsPageSize] = useState(RUNS_PAGE_SIZE);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsError, setRunsError] = useState<unknown>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await listKbIngestSchedules({ page, pageSize }, signal);
        if (signal?.aborted) return;
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const loadRuns = useCallback(
    async (scheduleId: string, targetPage: number, targetPageSize: number) => {
      setRunsLoading(true);
      setRunsError(null);
      try {
        const data = await listKbIngestScheduleRuns(scheduleId, {
          page: targetPage,
          pageSize: targetPageSize,
        });
        setRuns(data.items);
        setRunsTotal(data.total);
      } catch (error: unknown) {
        setRunsError(error);
      } finally {
        setRunsLoading(false);
      }
    },
    [],
  );

  const loadSourceOptions = useCallback(async () => {
    try {
      const data = await kbIngestApi.listSources();
      setSourceOptions(
        data.items.map((source) => ({
          value: source.id,
          label: source.title
            ? `${source.title} (${source.id})`
            : `${source.url} (${source.id})`,
        })),
      );
    } catch {
      setSourceOptions([]);
    }
  }, []);

  const openCreate = useCallback(() => {
    setEditing(null);
    setSourceId('');
    setIntervalMinutes(60);
    setEnabled(true);
    setEditorOpen(true);
    void loadSourceOptions();
  }, [loadSourceOptions]);

  const openEdit = useCallback((record: KbIngestSchedule) => {
    setEditing(record);
    setSourceId(record.sourceId);
    setIntervalMinutes(record.intervalMinutes);
    setEnabled(record.enabled);
    setEditorOpen(true);
  }, []);

  const openRuns = useCallback(
    (record: KbIngestSchedule) => {
      setRunsTarget(record);
      setRunsPage(1);
      setRunsPageSize(RUNS_PAGE_SIZE);
      void loadRuns(record.id, 1, RUNS_PAGE_SIZE);
    },
    [loadRuns],
  );

  const handleSubmit = useCallback(async () => {
    if (editing) {
      setSaving(true);
      try {
        await updateKbIngestSchedule(editing.id, { intervalMinutes, enabled });
        message.success(t('kbIngestSchedules.updateSuccess'));
        setEditorOpen(false);
        setEditing(null);
        await load();
      } catch (error: unknown) {
        showApiError(error, t('kbIngestSchedules.saveFailed'));
      } finally {
        setSaving(false);
      }
      return;
    }

    const trimmedSourceId = sourceId.trim();
    if (!trimmedSourceId) {
      message.warning(t('kbIngestSchedules.form.sourceRequired'));
      return;
    }
    setSaving(true);
    try {
      await createKbIngestSchedule({
        sourceId: trimmedSourceId,
        intervalMinutes,
        enabled,
      });
      message.success(t('kbIngestSchedules.createSuccess'));
      setEditorOpen(false);
      await load();
    } catch (error: unknown) {
      showApiError(error, t('kbIngestSchedules.saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [editing, enabled, intervalMinutes, load, sourceId, t]);

  const handleToggle = useCallback(
    async (record: KbIngestSchedule, checked: boolean) => {
      setBusyId(record.id);
      try {
        await updateKbIngestSchedule(record.id, { enabled: checked });
        message.success(t('kbIngestSchedules.updateSuccess'));
        await load();
      } catch (error: unknown) {
        showApiError(error, t('kbIngestSchedules.saveFailed'));
      } finally {
        setBusyId(null);
      }
    },
    [load, t],
  );

  const handleRun = useCallback(
    async (record: KbIngestSchedule) => {
      setBusyId(record.id);
      try {
        const result = await runKbIngestScheduleNow(record.id);
        if (result.run.status === 'ok') {
          message.success(t('kbIngestSchedules.runSuccess'));
        } else {
          message.warning(t('kbIngestSchedules.runFailed'));
        }
        await load();
        if (runsTarget?.id === record.id) {
          await loadRuns(record.id, runsPage, runsPageSize);
        }
      } catch (error: unknown) {
        showApiError(error, t('kbIngestSchedules.runFailed'));
      } finally {
        setBusyId(null);
      }
    },
    [load, loadRuns, runsPage, runsPageSize, runsTarget?.id, t],
  );

  const handleDelete = useCallback(
    async (record: KbIngestSchedule) => {
      setBusyId(record.id);
      try {
        await deleteKbIngestSchedule(record.id);
        message.success(t('kbIngestSchedules.deleteSuccess'));
        await load();
      } catch (error: unknown) {
        showApiError(error, t('kbIngestSchedules.deleteFailed'));
      } finally {
        setBusyId(null);
      }
    },
    [load, t],
  );

  const columns = useMemo<ColumnsType<KbIngestSchedule>>(
    () => [
      {
        title: t('kbIngestSchedules.column.source'),
        dataIndex: 'sourceId',
        key: 'source',
        render: (_value: string, record: KbIngestSchedule) => (
          <Space orientation="vertical" size={0} style={{ minWidth: 0 }}>
            <Typography.Text
              strong
              ellipsis={{
                tooltip: record.sourceTitle || record.sourceUrl || record.sourceId,
              }}
              style={{ maxWidth: 340 }}
            >
              {record.sourceTitle || record.sourceUrl || record.sourceId}
            </Typography.Text>
            <Typography.Text
              type="secondary"
              ellipsis={{ tooltip: record.sourceUrl || record.sourceId }}
              style={{ maxWidth: 340 }}
            >
              {record.sourceUrl || record.sourceId}
            </Typography.Text>
          </Space>
        ),
      },
      {
        title: t('kbIngestSchedules.column.interval'),
        dataIndex: 'intervalMinutes',
        key: 'intervalMinutes',
        width: 120,
        render: (value: number) =>
          t('kbIngestSchedules.intervalMinutesValue', { minutes: value }),
      },
      {
        title: t('kbIngestSchedules.column.enabled'),
        dataIndex: 'enabled',
        key: 'enabled',
        width: 100,
        render: (value: boolean, record: KbIngestSchedule) => (
          <Switch
            checked={value}
            loading={busyId === record.id}
            onChange={(checked) => void handleToggle(record, checked)}
            aria-label={t('kbIngestSchedules.column.enabled')}
          />
        ),
      },
      {
        title: t('kbIngestSchedules.column.lastRun'),
        dataIndex: 'lastRunAt',
        key: 'lastRunAt',
        width: 210,
        render: (value: string | null, record: KbIngestSchedule) => (
          <Space orientation="vertical" size={0} style={{ minWidth: 0 }}>
            <Typography.Text>
              {value ? formatDateTime(value) : t('kbIngestSchedules.neverRun')}
            </Typography.Text>
            {record.lastStatus ? (
              <Tag color={record.lastStatus === 'ok' ? 'green' : 'red'}>
                {record.lastStatus === 'ok'
                  ? t('kbIngestSchedules.runStatus.ok')
                  : t('kbIngestSchedules.runStatus.failed')}
              </Tag>
            ) : null}
            {record.lastError ? (
              <Typography.Text
                type="danger"
                style={{ fontSize: 12 }}
                ellipsis={{ tooltip: record.lastError }}
              >
                {record.lastError}
              </Typography.Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: t('kbIngestSchedules.column.nextRunAt'),
        dataIndex: 'nextRunAt',
        key: 'nextRunAt',
        width: 190,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('kbIngestSchedules.column.actions'),
        key: 'actions',
        width: 320,
        render: (_value: unknown, record: KbIngestSchedule) => (
          <Space size="small" wrap>
            <Button
              size="small"
              loading={busyId === record.id}
              onClick={() => void handleRun(record)}
            >
              {t('kbIngestSchedules.runNowLabel')}
            </Button>
            <Button size="small" onClick={() => openEdit(record)}>
              {t('kbIngestSchedules.editLabel')}
            </Button>
            <Button size="small" onClick={() => openRuns(record)}>
              {t('kbIngestSchedules.runsLabel')}
            </Button>
            <Button
              size="small"
              danger
              loading={busyId === record.id}
              onClick={(event) => {
                void dangerPopconfirm({
                  title: t('kbIngestSchedules.deleteConfirm'),
                  okText: t('kbIngestSchedules.deleteLabel'),
                  cancelText: t('kbIngestSchedules.cancelLabel'),
                  event,
                }).then((confirmed) => {
                  if (confirmed) void handleDelete(record);
                });
              }}
            >
              {t('kbIngestSchedules.deleteLabel')}
            </Button>
          </Space>
        ),
      },
    ],
    [
      busyId,
      handleDelete,
      handleRun,
      handleToggle,
      openEdit,
      openRuns,
      t,
    ],
  );

  const runColumns = useMemo<ColumnsType<KbIngestScheduleRun>>(
    () => [
      {
        title: t('kbIngestSchedules.runs.column.startedAt'),
        dataIndex: 'startedAt',
        width: 170,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('kbIngestSchedules.runs.column.finishedAt'),
        dataIndex: 'finishedAt',
        width: 170,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('kbIngestSchedules.runs.column.status'),
        dataIndex: 'status',
        width: 100,
        render: (value: KbIngestScheduleRun['status']) => (
          <Tag color={value === 'ok' ? 'green' : 'red'}>
            {value === 'ok'
              ? t('kbIngestSchedules.runStatus.ok')
              : t('kbIngestSchedules.runStatus.failed')}
          </Tag>
        ),
      },
      {
        title: t('kbIngestSchedules.runs.column.documentsUpserted'),
        dataIndex: 'documentsUpserted',
        width: 110,
      },
      {
        title: t('kbIngestSchedules.runs.column.error'),
        dataIndex: 'errorMessage',
        render: (value: string | null) =>
          value ? (
            <Typography.Text type="danger" style={{ fontSize: 12 }}>
              {value}
            </Typography.Text>
          ) : (
            '—'
          ),
      },
    ],
    [t],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap size="middle">
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>
          {t('kbIngestSchedules.refreshLabel')}
        </Button>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          {t('kbIngestSchedules.createLabel')}
        </Button>
      </Space>

      {loadError ? (
        <StateError
          error={loadError}
          title={t('kbIngestSchedules.loadFailed')}
          onRetry={() => void load()}
        />
      ) : (
        <Table<KbIngestSchedule>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1100 }}
          locale={{
            emptyText: <Empty description={t('kbIngestSchedules.empty')} />,
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            },
          }}
        />
      )}

      <Modal
        open={editorOpen}
        title={
          editing
            ? t('kbIngestSchedules.editTitle')
            : t('kbIngestSchedules.createTitle')
        }
        onCancel={() => {
          setEditorOpen(false);
          setEditing(null);
        }}
        onOk={() => void handleSubmit()}
        okText={t('kbIngestSchedules.saveLabel')}
        cancelText={t('kbIngestSchedules.cancelLabel')}
        confirmLoading={saving}
        destroyOnHidden
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {editing ? (
            <Space orientation="vertical" size={0} style={{ width: '100%' }}>
              <Typography.Text strong>
                {t('kbIngestSchedules.form.source')}
              </Typography.Text>
              <Typography.Text>
                {editing.sourceTitle || editing.sourceUrl || editing.sourceId}
              </Typography.Text>
              <Typography.Text type="secondary">
                {editing.sourceId}
              </Typography.Text>
            </Space>
          ) : (
            <Space orientation="vertical" size={4} style={{ width: '100%' }}>
              <Typography.Text strong>
                {t('kbIngestSchedules.form.source')}
              </Typography.Text>
              <AutoComplete
                value={sourceId}
                onChange={(value) => setSourceId(value)}
                options={sourceOptions}
                style={{ width: '100%' }}
                placeholder={t('kbIngestSchedules.form.sourcePlaceholder')}
              />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t('kbIngestSchedules.form.sourceHint')}
              </Typography.Text>
            </Space>
          )}

          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            <Typography.Text strong>
              {t('kbIngestSchedules.form.intervalMinutes')}
            </Typography.Text>
            <InputNumber
              min={KB_INGEST_SCHEDULE_INTERVAL_MIN}
              max={KB_INGEST_SCHEDULE_INTERVAL_MAX}
              value={intervalMinutes}
              onChange={(value) =>
                setIntervalMinutes(
                  typeof value === 'number'
                    ? value
                    : KB_INGEST_SCHEDULE_INTERVAL_MIN,
                )
              }
              style={{ width: 200 }}
              addonAfter={t('kbIngestSchedules.form.minutesUnit')}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('kbIngestSchedules.form.intervalHint', {
                min: KB_INGEST_SCHEDULE_INTERVAL_MIN,
                max: KB_INGEST_SCHEDULE_INTERVAL_MAX,
              })}
            </Typography.Text>
          </Space>

          <Space size="small">
            <Switch
              checked={enabled}
              onChange={setEnabled}
              aria-label={t('kbIngestSchedules.form.enabled')}
            />
            <Typography.Text>
              {t('kbIngestSchedules.form.enabled')}
            </Typography.Text>
          </Space>
        </Space>
      </Modal>

      <Drawer
        open={!!runsTarget}
        onClose={() => setRunsTarget(null)}
        size={760}
        title={t('kbIngestSchedules.runsTitle')}
        destroyOnHidden
      >
        {runsError ? (
          <StateError
            error={runsError}
            title={t('kbIngestSchedules.loadFailed')}
            onRetry={() => {
              if (runsTarget) {
                void loadRuns(runsTarget.id, runsPage, runsPageSize);
              }
            }}
          />
        ) : (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            {runsTarget ? (
              <Typography.Text type="secondary">
                {runsTarget.sourceTitle ||
                  runsTarget.sourceUrl ||
                  runsTarget.sourceId}
              </Typography.Text>
            ) : null}
            <Table<KbIngestScheduleRun>
              rowKey="id"
              size="small"
              columns={runColumns}
              dataSource={runs}
              loading={runsLoading}
              scroll={{ x: 700 }}
              locale={{
                emptyText: (
                  <Empty description={t('kbIngestSchedules.runs.empty')} />
                ),
              }}
              pagination={{
                current: runsPage,
                pageSize: runsPageSize,
                total: runsTotal,
                showSizeChanger: true,
                onChange: (nextPage, nextPageSize) => {
                  setRunsPage(nextPage);
                  setRunsPageSize(nextPageSize);
                  if (runsTarget) {
                    void loadRuns(runsTarget.id, nextPage, nextPageSize);
                  }
                },
              }}
            />
          </Space>
        )}
      </Drawer>
    </Space>
  );
}
