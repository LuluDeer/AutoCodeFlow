/**
 * W7-9「巡检模板」Tab：模板表格 + 新建 / 编辑抽屉 + 删除确认 + 统计抽屉。
 *
 * 写面 ADMIN-only（后端 @Roles + service assertAdmin 收口）；非管理员只读启用
 * 模板，页内隐藏写按钮只是体验层对齐，不是授权点。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Space, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { confirmDanger } from '../../utils/confirmDanger';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { isAdminUser, useAuthStore } from '../../store/auth';
import {
  deleteComplianceCheckTemplate,
  listComplianceCheckTemplates,
} from '../../api/complianceChecks';
import TemplateEditorDrawer from './TemplateEditorDrawer';
import TemplateStatsDrawer from './TemplateStatsDrawer';
import type { ComplianceCheckTemplate } from './types';

type LoadState = 'loading' | 'ready' | 'error';

export default function TemplatesTab() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const canWrite = isAdminUser(user);

  const [rows, setRows] = useState<ComplianceCheckTemplate[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<unknown>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<ComplianceCheckTemplate | null>(null);
  const [statsTarget, setStatsTarget] = useState<ComplianceCheckTemplate | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState('loading');
      setError(null);
      try {
        const data = await listComplianceCheckTemplates(
          canWrite ? { includeDisabled: true } : undefined,
          signal,
        );
        if (signal?.aborted) return;
        setRows(data.items);
        setState('ready');
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
        setState('error');
      }
    },
    [canWrite],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setEditorOpen(true);
  };

  const openEdit = (row: ComplianceCheckTemplate) => {
    setEditing(row);
    setEditorOpen(true);
  };

  const confirmDelete = (row: ComplianceCheckTemplate) => {
    void confirmDanger({
      title: t('complianceChecks.templates.removeConfirmTitle'),
      content: t('complianceChecks.templates.removeConfirm', { name: row.name }),
      confirmText: t('complianceChecks.action.remove'),
      cancelText: t('complianceChecks.action.cancel'),
    }).then(async (confirmed) => {
      if (!confirmed) return;
        try {
          await deleteComplianceCheckTemplate(row.id);
          message.success(t('complianceChecks.templates.removed'));
          void load();
        } catch (err) {
          showApiError(err);
        }
    });
  };

  const columns: ColumnsType<ComplianceCheckTemplate> = [
    { title: t('complianceChecks.templates.col.name'), dataIndex: 'name', ellipsis: true },
    {
      title: t('complianceChecks.templates.col.category'),
      dataIndex: 'category',
      width: 130,
      render: (value: string | null) => value || t('complianceChecks.value.unset'),
    },
    {
      title: t('complianceChecks.templates.col.items'),
      dataIndex: 'items',
      width: 100,
      render: (items: ComplianceCheckTemplate['items']) => items.length,
    },
    {
      title: t('complianceChecks.templates.col.enabled'),
      dataIndex: 'enabled',
      width: 100,
      render: (enabled: boolean) => (
        <Tag color={enabled ? 'success' : 'default'}>
          {enabled
            ? t('complianceChecks.templates.enabled.yes')
            : t('complianceChecks.templates.enabled.no')}
        </Tag>
      ),
    },
    {
      title: t('complianceChecks.templates.col.updatedAt'),
      dataIndex: 'updatedAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('complianceChecks.templates.col.actions'),
      key: 'actions',
      width: 230,
      render: (_: unknown, row: ComplianceCheckTemplate) => (
        <Space orientation="horizontal" size="small" wrap>
          <Button size="small" onClick={() => setStatsTarget(row)}>
            {t('complianceChecks.action.stats')}
          </Button>
          {canWrite ? (
            <>
              <Button size="small" onClick={() => openEdit(row)}>
                {t('complianceChecks.action.edit')}
              </Button>
              <Button size="small" danger onClick={() => confirmDelete(row)}>
                {t('complianceChecks.action.remove')}
              </Button>
            </>
          ) : (
            <span>{t('complianceChecks.value.readonly')}</span>
          )}
        </Space>
      ),
    },
  ];

  if (state === 'error') {
    return <StateError error={error} onRetry={() => void load()} />;
  }

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space
        orientation="horizontal"
        size="middle"
        style={{ width: '100%', justifyContent: 'flex-end' }}
      >
        {canWrite ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t('complianceChecks.templates.create')}
          </Button>
        ) : null}
      </Space>
      <Table<ComplianceCheckTemplate>
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={rows}
        loading={state === 'loading'}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: t('complianceChecks.templates.empty') }}
      />
      <TemplateEditorDrawer
        open={editorOpen}
        initial={editing}
        onClose={() => setEditorOpen(false)}
        onSaved={() => {
          setEditorOpen(false);
          void load();
        }}
      />
      <TemplateStatsDrawer
        template={statsTarget}
        onClose={() => setStatsTarget(null)}
      />
    </Space>
  );
}
