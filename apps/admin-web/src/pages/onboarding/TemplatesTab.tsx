/**
 * W6-3「入职模板」Tab：模板表格 + 新建 / 编辑弹窗 + 删除确认。
 *
 * 写面 ADMIN-only（后端 @Roles 收口）；非管理员只读启用模板，页内隐藏写按钮
 * 只是体验层对齐，不是授权点。清单项在弹窗内动态增删（至少 1 项）。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Space, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { Modal } from '../../utils/modal';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { deleteOnboardingTemplate, listOnboardingTemplates } from '../../api/onboarding';
import TemplateModal from './TemplateModal';
import type { OnboardingTemplateView } from './types';

type LoadState = 'loading' | 'ready' | 'error';

export default function TemplatesTab() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const canWrite = isAdminUser(user);

  const [rows, setRows] = useState<OnboardingTemplateView[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<unknown>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<OnboardingTemplateView | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setState('loading');
    setError(null);
    try {
      const data = await listOnboardingTemplates(undefined, signal);
      if (signal?.aborted) return;
      setRows(data.items);
      setState('ready');
    } catch (err) {
      if (signal?.aborted) return;
      setError(err);
      setState('error');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setModalOpen(true);
  };

  const openEdit = (row: OnboardingTemplateView) => {
    setEditing(row);
    setModalOpen(true);
  };

  const confirmDelete = (row: OnboardingTemplateView) => {
    Modal.confirm({
      title: t('onboarding.templates.removeConfirmTitle'),
      content: t('onboarding.templates.removeConfirm', { name: row.name }),
      okButtonProps: { danger: true },
      okText: t('onboarding.action.remove'),
      cancelText: t('onboarding.action.cancel'),
      onOk: async () => {
        try {
          await deleteOnboardingTemplate(row.id);
          message.success(t('onboarding.templates.removed'));
          void load();
        } catch (err) {
          showApiError(err);
        }
      },
    });
  };

  const columns: ColumnsType<OnboardingTemplateView> = [
    { title: t('onboarding.templates.col.name'), dataIndex: 'name', ellipsis: true },
    {
      title: t('onboarding.templates.col.department'),
      dataIndex: 'department',
      width: 130,
      render: (value: string | null) => value || t('onboarding.value.unset'),
    },
    {
      title: t('onboarding.templates.col.roleKey'),
      dataIndex: 'roleKey',
      width: 130,
      render: (value: string | null) => value || t('onboarding.value.unset'),
    },
    {
      title: t('onboarding.templates.col.items'),
      dataIndex: 'items',
      width: 100,
      render: (items: OnboardingTemplateView['items']) => items.length,
    },
    {
      title: t('onboarding.templates.col.enabled'),
      dataIndex: 'enabled',
      width: 100,
      render: (enabled: boolean) => (
        <Tag color={enabled ? 'success' : 'default'}>
          {enabled ? t('onboarding.enabled.yes') : t('onboarding.enabled.no')}
        </Tag>
      ),
    },
    {
      title: t('onboarding.templates.col.updatedAt'),
      dataIndex: 'updatedAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('onboarding.templates.col.actions'),
      key: 'actions',
      width: 160,
      render: (_: unknown, row: OnboardingTemplateView) =>
        canWrite ? (
          <Space orientation="horizontal" size="small">
            <Button size="small" onClick={() => openEdit(row)}>
              {t('onboarding.action.edit')}
            </Button>
            <Button size="small" danger onClick={() => confirmDelete(row)}>
              {t('onboarding.action.remove')}
            </Button>
          </Space>
        ) : (
          <span>{t('onboarding.value.readonly')}</span>
        ),
    },
  ];

  if (state === 'error') {
    return <StateError error={error} onRetry={() => void load()} />;
  }

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space orientation="horizontal" size="middle" style={{ width: '100%', justifyContent: 'flex-end' }}>
        {canWrite ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t('onboarding.templates.create')}
          </Button>
        ) : null}
      </Space>
      <Table<OnboardingTemplateView>
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={rows}
        loading={state === 'loading'}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: t('onboarding.templates.empty') }}
      />
      <TemplateModal
        open={modalOpen}
        initial={editing}
        onClose={() => setModalOpen(false)}
        onSaved={() => {
          setModalOpen(false);
          void load();
        }}
      />
    </Space>
  );
}
