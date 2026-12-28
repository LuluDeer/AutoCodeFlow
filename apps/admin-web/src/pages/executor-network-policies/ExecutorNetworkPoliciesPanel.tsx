/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W16-6 执行器出网策略面板。
 *
 * 包含三块：全局策略编辑卡、按执行器覆写表格（新增/编辑抽屉 + 删除确认）、
 * 生效策略预览（合并结果 + 白名单环境变量预览）。所有文案走 i18n。
 */
import { useCallback, useEffect, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  deleteExecutorNetworkPolicy,
  getEffectiveExecutorNetworkPolicy,
  listExecutorNetworkPolicies,
  upsertExecutorNetworkPolicy,
  upsertGlobalExecutorNetworkPolicy,
} from '../../api/executorNetworkPolicies';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import PolicyFormFields from './PolicyFormFields';
import {
  buildUpsertPayload,
  initialPolicyFormValues,
  type PolicyFormValues,
} from './policy-payload';
import type {
  ExecutorNetworkPolicyEffective,
  ExecutorNetworkPolicyView,
} from './types';

export default function ExecutorNetworkPoliciesPanel() {
  const { t } = useTranslation();

  const [rows, setRows] = useState<ExecutorNetworkPolicyView[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [globalSaving, setGlobalSaving] = useState(false);

  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideTarget, setOverrideTarget] =
    useState<ExecutorNetworkPolicyView | null>(null);
  const [overrideExecutorId, setOverrideExecutorId] = useState('');
  const [overrideSaving, setOverrideSaving] = useState(false);

  const [previewExecutorId, setPreviewExecutorId] = useState('');
  const [preview, setPreview] = useState<ExecutorNetworkPolicyEffective | null>(
    null,
  );
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<unknown>(null);

  const [globalForm] = Form.useForm<PolicyFormValues>();
  const [overrideForm] = Form.useForm<PolicyFormValues>();

  const globalRow = rows.find((r) => r.scope === 'global') ?? null;
  const overrideRows = rows.filter((r) => r.scope === 'executor');

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await listExecutorNetworkPolicies(signal);
      if (signal?.aborted) return;
      setRows(data.items ?? []);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      setLoadError(error);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  const loadPreview = useCallback(async (executorId?: string) => {
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const data = await getEffectiveExecutorNetworkPolicy(
        executorId && executorId.trim() ? executorId.trim() : undefined,
      );
      setPreview(data);
    } catch (error: unknown) {
      setPreviewError(error);
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // 列表加载后同步全局表单初值（不覆盖用户已输入但未保存的全局草稿：只在保存成功后重置）。
  useEffect(() => {
    globalForm.setFieldsValue(initialPolicyFormValues(globalRow, 'global'));
  }, [globalForm, globalRow]);

  useEffect(() => {
    if (!overrideOpen) return;
    const base = initialPolicyFormValues(overrideTarget);
    if (!overrideTarget && globalRow) {
      base.denyPrivateNetwork = globalRow.denyPrivateNetwork;
      base.enabled = globalRow.enabled;
    }
    overrideForm.setFieldsValue(base);
    if (overrideTarget) setOverrideExecutorId(overrideTarget.executorId ?? '');
    else setOverrideExecutorId('');
  }, [globalRow, overrideForm, overrideOpen, overrideTarget]);

  const handleSaveGlobal = useCallback(async () => {
    try {
      const values = await globalForm.validateFields();
      setGlobalSaving(true);
      const payload = buildUpsertPayload('global', values);
      await upsertGlobalExecutorNetworkPolicy(payload);
      message.success(t('executorNetworkPolicies.actionSuccess'));
      await load();
      await loadPreview(previewExecutorId);
    } catch (error: unknown) {
      if ((error as { errorFields?: unknown })?.errorFields) return;
      showApiError(error, t('executorNetworkPolicies.actionFailed'));
    } finally {
      setGlobalSaving(false);
    }
  }, [globalForm, load, loadPreview, previewExecutorId, t]);

  const handleSaveOverride = useCallback(async () => {
    const executorId = overrideExecutorId.trim();
    if (!executorId) {
      message.error(t('executorNetworkPolicies.executorOverrides.executorIdRequired'));
      return;
    }
    try {
      const values = await overrideForm.validateFields();
      setOverrideSaving(true);
      const payload = buildUpsertPayload('executor', values);
      await upsertExecutorNetworkPolicy(executorId, payload);
      message.success(t('executorNetworkPolicies.actionSuccess'));
      setOverrideOpen(false);
      setOverrideTarget(null);
      await load();
      await loadPreview(previewExecutorId);
    } catch (error: unknown) {
      if ((error as { errorFields?: unknown })?.errorFields) return;
      showApiError(error, t('executorNetworkPolicies.actionFailed'));
    } finally {
      setOverrideSaving(false);
    }
  }, [load, loadPreview, overrideExecutorId, overrideForm, previewExecutorId, t]);

  const handleDeleteOverride = useCallback(
    async (record: ExecutorNetworkPolicyView) => {
      if (!record.executorId) return;
      try {
        await deleteExecutorNetworkPolicy(record.executorId);
        message.success(t('executorNetworkPolicies.actionSuccess'));
        await load();
        await loadPreview(previewExecutorId);
      } catch (error: unknown) {
        showApiError(error, t('executorNetworkPolicies.actionFailed'));
      }
    },
    [load, loadPreview, previewExecutorId, t],
  );

  const columns: ColumnsType<ExecutorNetworkPolicyView> = [
    {
      title: t('executorNetworkPolicies.executorOverrides.executorId'),
      dataIndex: 'executorId',
      key: 'executorId',
      render: (value: string | null) => <Typography.Text code>{value ?? '-'}</Typography.Text>,
    },
    {
      title: t('executorNetworkPolicies.columns.proxyUrl'),
      dataIndex: 'proxyUrl',
      key: 'proxyUrl',
      render: (value: string | null) => value ?? <Tag>{t('executorNetworkPolicies.mode.clear')}</Tag>,
    },
    {
      title: t('executorNetworkPolicies.columns.allowHosts'),
      dataIndex: 'allowHosts',
      key: 'allowHosts',
      render: (hosts: string[]) => (
        <Space size={4} wrap>
          {hosts.length === 0 ? '-' : hosts.map((h) => <Tag key={h}>{h}</Tag>)}
        </Space>
      ),
    },
    {
      title: t('executorNetworkPolicies.columns.enabled'),
      dataIndex: 'enabled',
      key: 'enabled',
      render: (enabled: boolean) =>
        enabled ? (
          <Tag color="green">{t('executorNetworkPolicies.enabled.yes')}</Tag>
        ) : (
          <Tag>{t('executorNetworkPolicies.enabled.no')}</Tag>
        ),
    },
    {
      title: t('executorNetworkPolicies.columns.updatedAt'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('executorNetworkPolicies.columns.actions'),
      key: 'actions',
      render: (_, record) => (
        <Space size={8}>
          <Button
            size="small"
            data-testid={`override-edit-${record.executorId ?? ''}`}
            onClick={() => {
              setOverrideTarget(record);
              setOverrideOpen(true);
            }}
          >
            {t('executorNetworkPolicies.columns.actionEdit')}
          </Button>
          <Popconfirm
            title={t('executorNetworkPolicies.executorOverrides.deleteConfirm')}
            onConfirm={() => void handleDeleteOverride(record)}
          >
            <Button size="small" danger>
              {t('executorNetworkPolicies.columns.actionDelete')}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const sourceLabel = (source: ExecutorNetworkPolicyEffective['source']) => {
    if (source === 'executor') return t('executorNetworkPolicies.preview.sourceExecutor');
    if (source === 'global') return t('executorNetworkPolicies.preview.sourceGlobal');
    return t('executorNetworkPolicies.preview.sourceDefault');
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {loadError ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : null}

      <Card
        title={t('executorNetworkPolicies.global.title')}
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            {t('executorNetworkPolicies.refreshLabel')}
          </Button>
        }
      >
        <Typography.Paragraph type="secondary">
          {t('executorNetworkPolicies.global.description')}
        </Typography.Paragraph>
        {globalRow ? null : (
          <Typography.Paragraph type="secondary">
            {t('executorNetworkPolicies.global.notConfigured')}
          </Typography.Paragraph>
        )}
        <PolicyFormFields
          form={globalForm}
          scope="global"
          caCertConfigured={globalRow?.caCertConfigured ?? false}
        />
        <Button type="primary" loading={globalSaving} onClick={() => void handleSaveGlobal()}>
          {t('executorNetworkPolicies.global.save')}
        </Button>
      </Card>

      <Card
        title={t('executorNetworkPolicies.executorOverrides.title')}
        extra={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              setOverrideTarget(null);
              setOverrideOpen(true);
            }}
          >
            {t('executorNetworkPolicies.executorOverrides.create')}
          </Button>
        }
      >
        <Typography.Paragraph type="secondary">
          {t('executorNetworkPolicies.executorOverrides.description')}
        </Typography.Paragraph>
        {overrideRows.length === 0 && !loading ? (
          <Empty description={t('executorNetworkPolicies.executorOverrides.empty')} />
        ) : (
          <Table
            rowKey="id"
            columns={columns}
            dataSource={overrideRows}
            loading={loading}
            pagination={false}
          />
        )}
      </Card>

      <Card
        title={t('executorNetworkPolicies.preview.title')}
        extra={
          <Space wrap>
            <Input
              style={{ width: 280 }}
              value={previewExecutorId}
              onChange={(e) => setPreviewExecutorId(e.target.value)}
              placeholder={t('executorNetworkPolicies.preview.executorIdPlaceholder')}
            />
            <Button loading={previewLoading} onClick={() => void loadPreview(previewExecutorId)}>
              {t('executorNetworkPolicies.refreshLabel')}
            </Button>
          </Space>
        }
      >
        <Typography.Paragraph type="secondary">
          {t('executorNetworkPolicies.preview.description')}
        </Typography.Paragraph>
        {previewError ? <StateError error={previewError} /> : null}
        {preview ? (
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label={t('executorNetworkPolicies.preview.source')}>
              {sourceLabel(preview.source)}
            </Descriptions.Item>
            <Descriptions.Item label={t('executorNetworkPolicies.fields.proxyUrl')}>
              {preview.proxyUrl ?? '-'}
            </Descriptions.Item>
            <Descriptions.Item label={t('executorNetworkPolicies.fields.noProxy')}>
              {preview.noProxy ?? '-'}
            </Descriptions.Item>
            <Descriptions.Item label={t('executorNetworkPolicies.fields.caCert')}>
              {preview.caCert ?? '-'}
            </Descriptions.Item>
            <Descriptions.Item label={t('executorNetworkPolicies.fields.allowHosts')}>
              {preview.allowHosts.length > 0 ? preview.allowHosts.join(', ') : '-'}
            </Descriptions.Item>
            <Descriptions.Item label={t('executorNetworkPolicies.preview.processEnv')}>
              {Object.keys(preview.processEnv).length > 0 ? (
                <pre style={{ margin: 0 }}>
                  {JSON.stringify(preview.processEnv, null, 2)}
                </pre>
              ) : (
                t('executorNetworkPolicies.preview.emptyEnv')
              )}
            </Descriptions.Item>
          </Descriptions>
        ) : null}
      </Card>

      <Drawer
        size={640}
        open={overrideOpen}
        title={
          overrideTarget
            ? t('executorNetworkPolicies.executorOverrides.editTitle')
            : t('executorNetworkPolicies.executorOverrides.createTitle')
        }
        onClose={() => setOverrideOpen(false)}
        destroyOnHidden
        footer={
          <Space style={{ float: 'right' }}>
            <Button onClick={() => setOverrideOpen(false)}>
              {t('executorNetworkPolicies.action.cancel')}
            </Button>
            <Button type="primary" loading={overrideSaving} onClick={() => void handleSaveOverride()}>
              {t('executorNetworkPolicies.action.save')}
            </Button>
          </Space>
        }
      >
        <div style={{ marginBottom: 16 }}>
          <Typography.Text strong>
            {t('executorNetworkPolicies.executorOverrides.executorId')}
          </Typography.Text>
          <Input
            style={{ marginTop: 4 }}
            value={overrideExecutorId}
            onChange={(e) => setOverrideExecutorId(e.target.value)}
            placeholder={t('executorNetworkPolicies.executorOverrides.executorIdPlaceholder')}
            disabled={Boolean(overrideTarget)}
            maxLength={128}
          />
        </div>
        <PolicyFormFields form={overrideForm} scope="executor" />
      </Drawer>
    </Space>
  );
}
