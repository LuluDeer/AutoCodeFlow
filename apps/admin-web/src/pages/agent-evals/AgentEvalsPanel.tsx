/**
 * W7-4 数字员工评测集与回归运行面板（数据集列表 + 选中数据集详情）。
 *
 * 数据只来自 `/api/agent-evals`：列表按后端可见性过滤（team 全员 + private
 * 创建者/管理员）；越权与不可见由后端 403/404 收口，页面统一 showApiError。
 * 所有文案走 i18n（unit `agentEvals`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Empty,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { deleteEvalDataset, listEvalDatasets } from '../../api/agentEvals';
import DatasetDetailPanel from './DatasetDetailPanel';
import DatasetEditorDrawer from './DatasetEditorDrawer';
import {
  formatPassRate,
  runStatusColor,
  runStatusLabel,
  scopeColor,
  scopeLabel,
} from './labels';
import {
  EVAL_DATASET_SCOPES,
  type EvalDataset,
  type EvalDatasetScope,
} from './types';

const PAGE_SIZE = 10;

export default function AgentEvalsPanel() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const admin = isAdminUser(user);

  const [rows, setRows] = useState<EvalDataset[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [scope, setScope] = useState<EvalDatasetScope | undefined>(undefined);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<EvalDataset | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await listEvalDatasets({ page, pageSize, scope }, signal);
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, scope],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const canManage = useCallback(
    (dataset: EvalDataset) =>
      admin || dataset.createdByUserId === String(user?.id ?? ''),
    [admin, user?.id],
  );

  const openCreate = useCallback(() => {
    setEditing(null);
    setEditorOpen(true);
  }, []);

  const openEdit = useCallback((dataset: EvalDataset) => {
    setEditing(dataset);
    setEditorOpen(true);
  }, []);

  const handleDelete = useCallback(
    async (dataset: EvalDataset) => {
      try {
        await deleteEvalDataset(dataset.id);
        message.success(t('agentEvals.deleteSuccess'));
        if (selectedId === dataset.id) setSelectedId(null);
        await load();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [load, selectedId, t],
  );

  const columns = useMemo<ColumnsType<EvalDataset>>(
    () => [
      {
        title: t('agentEvals.column.name'),
        dataIndex: 'name',
        key: 'name',
        render: (value: string, record) => (
          <Button type="link" style={{ padding: 0 }} onClick={() => setSelectedId(record.id)}>
            {value}
          </Button>
        ),
      },
      {
        title: t('agentEvals.column.scope'),
        dataIndex: 'scope',
        key: 'scope',
        width: 100,
        render: (value: EvalDatasetScope) => (
          <Tag color={scopeColor(value)}>{scopeLabel(t, value)}</Tag>
        ),
      },
      {
        title: t('agentEvals.column.description'),
        dataIndex: 'description',
        key: 'description',
        ellipsis: true,
        render: (value: string | null) => value || '—',
      },
      {
        title: t('agentEvals.column.caseCount'),
        dataIndex: 'caseCount',
        key: 'caseCount',
        width: 90,
      },
      {
        title: t('agentEvals.column.latestRun'),
        dataIndex: 'latestRun',
        key: 'latestRun',
        width: 180,
        render: (value: EvalDataset['latestRun']) => {
          if (!value) return t('agentEvals.latestRun.none');
          return (
            <Space size={4} wrap>
              <Tag color={runStatusColor(value.status)}>
                {runStatusLabel(t, value.status)}
              </Tag>
              <span>{formatPassRate(value.passRate, t)}</span>
            </Space>
          );
        },
      },
      {
        title: t('agentEvals.column.updatedAt'),
        dataIndex: 'updatedAt',
        key: 'updatedAt',
        width: 180,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('agentEvals.column.actions'),
        key: 'actions',
        width: 220,
        render: (_: unknown, record) => (
          <Space size="small" wrap>
            <Button size="small" onClick={() => setSelectedId(record.id)}>
              {t('agentEvals.action.view')}
            </Button>
            {canManage(record) ? (
              <>
                <Button size="small" onClick={() => openEdit(record)}>
                  {t('agentEvals.action.edit')}
                </Button>
                <Popconfirm
                  title={t('agentEvals.deleteConfirm')}
                  okText={t('agentEvals.action.delete')}
                  cancelText={t('agentEvals.closeLabel')}
                  onConfirm={() => void handleDelete(record)}
                >
                  <Button size="small" danger>
                    {t('agentEvals.action.delete')}
                  </Button>
                </Popconfirm>
              </>
            ) : null}
          </Space>
        ),
      },
    ],
    [t, canManage, openEdit, handleDelete],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap size="middle">
        <Select<EvalDatasetScope | 'all'>
          value={scope ?? 'all'}
          onChange={(value) => {
            setScope(value === 'all' ? undefined : value);
            setPage(1);
          }}
          options={[
            { value: 'all', label: t('agentEvals.filter.allScopes') },
            ...EVAL_DATASET_SCOPES.map((item) => ({
              value: item,
              label: scopeLabel(t, item),
            })),
          ]}
          style={{ minWidth: 150 }}
          aria-label={t('agentEvals.filter.scope')}
        />
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
          {t('agentEvals.refreshLabel')}
        </Button>
        <Button type="primary" onClick={openCreate}>
          {t('agentEvals.createLabel')}
        </Button>
      </Space>

      {loadError ? (
        <StateError
          error={loadError}
          title={t('agentEvals.loadFailed')}
          onRetry={() => void load()}
        />
      ) : (
        <Table<EvalDataset>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1000 }}
          locale={{ emptyText: <Empty description={t('agentEvals.empty')} /> }}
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

      {selectedId ? (
        <DatasetDetailPanel
          key={selectedId}
          datasetId={selectedId}
          onClose={() => setSelectedId(null)}
          onChanged={() => void load()}
        />
      ) : (
        <Typography.Text type="secondary">{t('agentEvals.selectHint')}</Typography.Text>
      )}

      <DatasetEditorDrawer
        open={editorOpen}
        dataset={editing}
        onClose={() => {
          setEditorOpen(false);
          setEditing(null);
        }}
        onSaved={(saved) => {
          setEditorOpen(false);
          setEditing(null);
          setSelectedId(saved.id);
          void load();
        }}
      />
    </Space>
  );
}
