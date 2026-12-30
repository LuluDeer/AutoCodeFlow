/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W7-4 评测集详情面板（用例 / 运行 / 通过率趋势三个 Tab）。
 *
 * 数据来自 `/api/agent-evals/datasets/:id`、`/cases`、`/runs`、`/stats`；
 * 写操作限评测集创建者或管理员（运行结果提交 / 取消限运行创建者或管理员），
 * 后端负责归属校验，页面按当前用户隐藏不可用操作。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Card,
  Empty,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  cancelEvalRun,
  createEvalRun,
  deleteEvalCase,
  getEvalDataset,
  getEvalDatasetStats,
  listEvalCases,
  listEvalRuns,
} from '../../api/agentEvals';
import CaseEditorDrawer from './CaseEditorDrawer';
import RunDetailDrawer from './RunDetailDrawer';
import TrendChart from './TrendChart';
import {
  formatPassRate,
  runStatusColor,
  runStatusLabel,
  scopeColor,
  scopeLabel,
} from './labels';
import {
  EVAL_RUN_STATUSES,
  type EvalCase,
  type EvalDataset,
  type EvalDatasetStats,
  type EvalRun,
  type EvalRunStatus,
} from './types';

type TabKey = 'cases' | 'runs' | 'trend';

const RUN_PAGE_SIZE = 10;

interface DatasetDetailPanelProps {
  datasetId: string;
  onClose: () => void;
  onChanged?: () => void;
}

export default function DatasetDetailPanel({
  datasetId,
  onClose,
  onChanged,
}: DatasetDetailPanelProps) {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const admin = isAdminUser(user);

  const [activeTab, setActiveTab] = useState<TabKey>('cases');
  const [dataset, setDataset] = useState<EvalDataset | null>(null);
  const [datasetLoading, setDatasetLoading] = useState(false);
  const [datasetError, setDatasetError] = useState<unknown>(null);

  const [cases, setCases] = useState<EvalCase[]>([]);
  const [casesLoading, setCasesLoading] = useState(false);
  const [casesError, setCasesError] = useState<unknown>(null);

  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [runsTotal, setRunsTotal] = useState(0);
  const [runsPage, setRunsPage] = useState(1);
  const [runsPageSize, setRunsPageSize] = useState(RUN_PAGE_SIZE);
  const [runStatus, setRunStatus] = useState<EvalRunStatus | undefined>(undefined);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsError, setRunsError] = useState<unknown>(null);

  const [stats, setStats] = useState<EvalDatasetStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<unknown>(null);

  const [caseEditorOpen, setCaseEditorOpen] = useState(false);
  const [editingCase, setEditingCase] = useState<EvalCase | null>(null);
  const [runDetailId, setRunDetailId] = useState<string | null>(null);
  const [startingRun, setStartingRun] = useState(false);

  const loadDataset = useCallback(
    async (signal?: AbortSignal) => {
      setDatasetLoading(true);
      setDatasetError(null);
      try {
        const data = await getEvalDataset(datasetId, signal);
        if (!signal?.aborted) setDataset(data);
      } catch (error: unknown) {
        if (!signal?.aborted) setDatasetError(error);
      } finally {
        if (!signal?.aborted) setDatasetLoading(false);
      }
    },
    [datasetId],
  );

  const loadCases = useCallback(
    async (signal?: AbortSignal) => {
      setCasesLoading(true);
      setCasesError(null);
      try {
        const data = await listEvalCases(datasetId, signal);
        if (!signal?.aborted) setCases(data.items);
      } catch (error: unknown) {
        if (!signal?.aborted) setCasesError(error);
      } finally {
        if (!signal?.aborted) setCasesLoading(false);
      }
    },
    [datasetId],
  );

  const loadRuns = useCallback(
    async (signal?: AbortSignal) => {
      setRunsLoading(true);
      setRunsError(null);
      try {
        const data = await listEvalRuns(
          {
            datasetId,
            status: runStatus,
            page: runsPage,
            pageSize: runsPageSize,
          },
          signal,
        );
        if (!signal?.aborted) {
          setRuns(data.items);
          setRunsTotal(data.total);
        }
      } catch (error: unknown) {
        if (!signal?.aborted) setRunsError(error);
      } finally {
        if (!signal?.aborted) setRunsLoading(false);
      }
    },
    [datasetId, runStatus, runsPage, runsPageSize],
  );

  const loadStats = useCallback(
    async (signal?: AbortSignal) => {
      setStatsLoading(true);
      setStatsError(null);
      try {
        const data = await getEvalDatasetStats(datasetId, undefined, signal);
        if (!signal?.aborted) setStats(data);
      } catch (error: unknown) {
        if (!signal?.aborted) setStatsError(error);
      } finally {
        if (!signal?.aborted) setStatsLoading(false);
      }
    },
    [datasetId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadDataset(controller.signal);
    return () => controller.abort();
  }, [loadDataset]);

  useEffect(() => {
    const controller = new AbortController();
    void loadCases(controller.signal);
    return () => controller.abort();
  }, [loadCases]);

  useEffect(() => {
    const controller = new AbortController();
    void loadRuns(controller.signal);
    return () => controller.abort();
  }, [loadRuns]);

  useEffect(() => {
    const controller = new AbortController();
    void loadStats(controller.signal);
    return () => controller.abort();
  }, [loadStats]);

  const refreshAll = useCallback(() => {
    void Promise.all([loadDataset(), loadCases(), loadRuns(), loadStats()]);
  }, [loadDataset, loadCases, loadRuns, loadStats]);

  const canManage = useCallback(
    () => admin || dataset?.createdByUserId === String(user?.id ?? ''),
    [admin, dataset?.createdByUserId, user?.id],
  );

  const canManageRun = useCallback(
    (run: EvalRun) => admin || run.createdByUserId === String(user?.id ?? ''),
    [admin, user?.id],
  );

  const handleStartRun = useCallback(async () => {
    setStartingRun(true);
    try {
      const run = await createEvalRun(datasetId, {});
      message.success(t('agentEvals.datasetDetail.runCreated'));
      setRunDetailId(run.id);
      await Promise.all([loadRuns(), loadStats(), loadDataset()]);
      onChanged?.();
    } catch (error: unknown) {
      showApiError(error, t('agentEvals.datasetDetail.startRunFailed'));
    } finally {
      setStartingRun(false);
    }
  }, [datasetId, loadRuns, loadStats, loadDataset, onChanged, t]);

  const handleDeleteCase = useCallback(
    async (item: EvalCase) => {
      try {
        await deleteEvalCase(item.id);
        message.success(t('agentEvals.case.deleteSuccess'));
        await Promise.all([loadCases(), loadDataset()]);
        onChanged?.();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [loadCases, loadDataset, onChanged, t],
  );

  const handleCancelRun = useCallback(
    async (run: EvalRun) => {
      try {
        await cancelEvalRun(run.id);
        message.success(t('agentEvals.run.cancelSuccess'));
        await Promise.all([loadRuns(), loadStats(), loadDataset()]);
        onChanged?.();
      } catch (error: unknown) {
        showApiError(error, t('agentEvals.run.cancelFailed'));
      }
    },
    [loadRuns, loadStats, loadDataset, onChanged, t],
  );

  const handleRunChanged = useCallback(() => {
    void Promise.all([loadRuns(), loadStats(), loadDataset()]);
    onChanged?.();
  }, [loadRuns, loadStats, loadDataset, onChanged]);

  const caseColumns = useMemo<ColumnsType<EvalCase>>(() => {
    const base: ColumnsType<EvalCase> = [
      {
        title: t('agentEvals.case.column.orderIndex'),
        dataIndex: 'orderIndex',
        key: 'orderIndex',
        width: 70,
      },
      {
        title: t('agentEvals.case.column.input'),
        dataIndex: 'input',
        key: 'input',
        ellipsis: true,
      },
      {
        title: t('agentEvals.case.column.expectedOutput'),
        dataIndex: 'expectedOutput',
        key: 'expectedOutput',
        ellipsis: true,
        render: (value: string | null) => value || '—',
      },
      {
        title: t('agentEvals.case.column.rubric'),
        dataIndex: 'rubric',
        key: 'rubric',
        ellipsis: true,
        render: (value: string | null) => value || '—',
      },
      {
        title: t('agentEvals.case.column.weight'),
        dataIndex: 'weight',
        key: 'weight',
        width: 70,
      },
    ];
    if (canManage()) {
      base.push({
        title: t('agentEvals.case.column.actions'),
        key: 'actions',
        width: 170,
        render: (_: unknown, record) => (
          <Space size="small" wrap>
            <Button
              size="small"
              onClick={() => {
                setEditingCase(record);
                setCaseEditorOpen(true);
              }}
            >
              {t('agentEvals.case.edit')}
            </Button>
            <Button
              size="small"
              danger
              onClick={(event) => {
                void dangerPopconfirm({
                  title: t('agentEvals.case.deleteConfirm'),
                  okText: t('agentEvals.case.delete'),
                  cancelText: t('agentEvals.closeLabel'),
                  event,
                }).then((confirmed) => {
                  if (confirmed) void handleDeleteCase(record);
                });
              }}
            >
              {t('agentEvals.case.delete')}
            </Button>
          </Space>
        ),
      });
    }
    return base;
  }, [t, canManage, handleDeleteCase]);

  const runColumns = useMemo<ColumnsType<EvalRun>>(
    () => [
      {
        title: t('agentEvals.run.column.status'),
        dataIndex: 'status',
        key: 'status',
        width: 110,
        render: (value: EvalRunStatus) => (
          <Tag color={runStatusColor(value)}>{runStatusLabel(t, value)}</Tag>
        ),
      },
      {
        title: t('agentEvals.run.column.progress'),
        key: 'progress',
        width: 130,
        render: (_: unknown, record) =>
          t('agentEvals.run.progressText', {
            settled: record.settledCases,
            total: record.totalCases,
          }),
      },
      {
        title: t('agentEvals.run.column.passed'),
        dataIndex: 'passedCases',
        key: 'passedCases',
        width: 80,
      },
      {
        title: t('agentEvals.run.column.failed'),
        dataIndex: 'failedCases',
        key: 'failedCases',
        width: 80,
      },
      {
        title: t('agentEvals.run.column.passRate'),
        dataIndex: 'passRate',
        key: 'passRate',
        width: 110,
        render: (value: number | null) => formatPassRate(value, t),
      },
      {
        title: t('agentEvals.run.column.startedAt'),
        dataIndex: 'startedAt',
        key: 'startedAt',
        width: 180,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('agentEvals.run.column.completedAt'),
        dataIndex: 'completedAt',
        key: 'completedAt',
        width: 180,
        render: (value: string | null) =>
          value ? formatDateTime(value) : t('agentEvals.run.passRateEmpty'),
      },
      {
        title: t('agentEvals.run.column.actions'),
        key: 'actions',
        width: 220,
        render: (_: unknown, record) => (
          <Space size="small" wrap>
            <Button size="small" onClick={() => setRunDetailId(record.id)}>
              {t('agentEvals.run.view')}
            </Button>
            {record.status === 'running' && canManageRun(record) ? (
              <Button
                size="small"
                danger
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: t('agentEvals.run.cancelConfirm'),
                    okText: t('agentEvals.run.cancel'),
                    cancelText: t('agentEvals.closeLabel'),
                    event,
                  }).then((confirmed) => {
                    if (confirmed) void handleCancelRun(record);
                  });
                }}
              >
                {t('agentEvals.run.cancel')}
              </Button>
            ) : null}
          </Space>
        ),
      },
    ],
    [t, canManageRun, handleCancelRun],
  );

  const casesTab = (
    <Space orientation="vertical" size="small" style={{ width: '100%' }}>
      <Space wrap size="middle">
        {canManage() ? (
          <Button
            type="primary"
            onClick={() => {
              setEditingCase(null);
              setCaseEditorOpen(true);
            }}
          >
            {t('agentEvals.datasetDetail.newCase')}
          </Button>
        ) : null}
        <Typography.Text type="secondary">
          {t('agentEvals.datasetDetail.caseCount', { total: cases.length })}
        </Typography.Text>
      </Space>
      {casesError ? (
        <StateError error={casesError} onRetry={() => void loadCases()} />
      ) : (
        <Table<EvalCase>
          rowKey="id"
          size="middle"
          loading={casesLoading}
          columns={caseColumns}
          dataSource={cases}
          pagination={false}
          scroll={{ x: 900 }}
          locale={{ emptyText: <Empty description={t('agentEvals.case.empty')} /> }}
        />
      )}
    </Space>
  );

  const runsTab = (
    <Space orientation="vertical" size="small" style={{ width: '100%' }}>
      <Space wrap size="middle">
        <Select<EvalRunStatus | 'all'>
          value={runStatus ?? 'all'}
          onChange={(value) => {
            setRunStatus(value === 'all' ? undefined : value);
            setRunsPage(1);
          }}
          options={[
            { value: 'all', label: t('agentEvals.run.status.all') },
            ...EVAL_RUN_STATUSES.map((item) => ({
              value: item,
              label: runStatusLabel(t, item),
            })),
          ]}
          style={{ minWidth: 160 }}
          aria-label={t('agentEvals.run.status.filterLabel')}
        />
        <Button
          icon={<ReloadOutlined />}
          loading={runsLoading}
          onClick={() => void loadRuns()}
        >
          {t('agentEvals.refreshLabel')}
        </Button>
      </Space>
      {runsError ? (
        <StateError error={runsError} onRetry={() => void loadRuns()} />
      ) : (
        <Table<EvalRun>
          rowKey="id"
          size="middle"
          loading={runsLoading}
          columns={runColumns}
          dataSource={runs}
          scroll={{ x: 1100 }}
          locale={{ emptyText: <Empty description={t('agentEvals.run.empty')} /> }}
          pagination={{
            current: runsPage,
            pageSize: runsPageSize,
            total: runsTotal,
            showSizeChanger: true,
            onChange: (nextPage, nextPageSize) => {
              setRunsPage(nextPage);
              setRunsPageSize(nextPageSize);
            },
          }}
        />
      )}
    </Space>
  );

  const trendTab = (
    <Space orientation="vertical" size="small" style={{ width: '100%' }}>
      <Typography.Text type="secondary">
        {t('agentEvals.trend.description')}
      </Typography.Text>
      {statsError ? (
        <StateError
          error={statsError}
          title={t('agentEvals.trend.loadFailed')}
          onRetry={() => void loadStats()}
        />
      ) : statsLoading && !stats ? (
        <Spin />
      ) : (
        <TrendChart items={stats?.items ?? []} />
      )}
    </Space>
  );

  return (
    <Card
      data-testid="agent-evals-dataset-detail"
      title={
        <Space wrap size="small">
          <span>{dataset?.name ?? ''}</span>
          {dataset ? (
            <Tag color={scopeColor(dataset.scope)}>
              {scopeLabel(t, dataset.scope)}
            </Tag>
          ) : null}
          {dataset ? (
            <Typography.Text type="secondary">
              {t('agentEvals.datasetDetail.caseCount', {
                total: dataset.caseCount,
              })}
            </Typography.Text>
          ) : null}
        </Space>
      }
      extra={
        <Space wrap size="small">
          <Tooltip
            title={
              dataset && dataset.caseCount === 0
                ? t('agentEvals.datasetDetail.noCases')
                : t('agentEvals.datasetDetail.startRunHint')
            }
          >
            <Button
              type="primary"
              loading={startingRun}
              disabled={!canManage() || !dataset || dataset.caseCount === 0}
              onClick={() => void handleStartRun()}
            >
              {t('agentEvals.datasetDetail.startRun')}
            </Button>
          </Tooltip>
          <Button icon={<ReloadOutlined />} onClick={refreshAll}>
            {t('agentEvals.refreshLabel')}
          </Button>
          <Button onClick={onClose}>{t('agentEvals.datasetDetail.close')}</Button>
        </Space>
      }
    >
      {datasetError ? (
        <StateError
          error={datasetError}
          title={t('agentEvals.datasetDetail.loadFailed')}
          onRetry={() => void loadDataset()}
        />
      ) : datasetLoading && !dataset ? (
        <div style={{ padding: 24, textAlign: 'center' }}>
          <Spin />
        </div>
      ) : dataset ? (
        <>
          {dataset.description ? (
            <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
              {dataset.description}
            </Typography.Paragraph>
          ) : null}
          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as TabKey)}
            items={[
              {
                key: 'cases',
                label: t('agentEvals.datasetDetail.casesTab'),
                children: casesTab,
              },
              {
                key: 'runs',
                label: t('agentEvals.datasetDetail.runsTab'),
                children: runsTab,
              },
              {
                key: 'trend',
                label: t('agentEvals.datasetDetail.trendTab'),
                children: trendTab,
              },
            ]}
          />
        </>
      ) : (
        <Empty description={t('agentEvals.datasetDetail.loadFailed')} />
      )}

      <CaseEditorDrawer
        open={caseEditorOpen}
        datasetId={datasetId}
        item={editingCase}
        onClose={() => {
          setCaseEditorOpen(false);
          setEditingCase(null);
        }}
        onSaved={() => {
          setCaseEditorOpen(false);
          setEditingCase(null);
          void Promise.all([loadCases(), loadDataset()]);
          onChanged?.();
        }}
      />

      <RunDetailDrawer
        open={runDetailId !== null}
        runId={runDetailId}
        onClose={() => setRunDetailId(null)}
        onChanged={handleRunChanged}
      />
    </Card>
  );
}
