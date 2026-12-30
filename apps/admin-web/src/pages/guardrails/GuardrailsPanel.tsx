/**
 * W7-3：内容安全护栏面板（策略管理 / 测试预览 / 命中记录三个标签页）。
 *
 * 策略列表数据来自 `GET /api/guardrails/policies`；启用过滤在客户端完成，
 * 以便命中记录的策略筛选下拉始终拿到完整策略清单。所有文案走 i18n
 * （unit `guardrails`）。
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Empty,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import PageSkeleton from '../../components/PageSkeleton';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import {
  deleteGuardrailPolicy,
  listGuardrailPolicies,
  updateGuardrailPolicy,
} from '../../api/guardrails';
import GuardrailEditor from './GuardrailEditor';
import GuardrailHitsPanel from './GuardrailHitsPanel';
import GuardrailPreview from './GuardrailPreview';
import {
  ACTION_COLORS,
  ACTION_LABEL_KEYS,
  DIRECTION_COLORS,
  DIRECTION_LABEL_KEYS,
} from './labels';
import type {
  GuardrailAction,
  GuardrailDirection,
  GuardrailPolicy,
  GuardrailRule,
} from './types';

const OutboundGuardrailTesterPanel = lazy(
  () => import('./OutboundGuardrailTesterPanel'),
);
const GuardrailRedteamPanel = lazy(
  () => import('./GuardrailRedteamPanel'),
);

type EnabledFilter = 'all' | 'enabled' | 'disabled';
type TabKey = 'policies' | 'preview' | 'outbound-tester' | 'redteam' | 'hits';

export default function GuardrailsPanel() {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en');

  const [policies, setPolicies] = useState<GuardrailPolicy[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [enabledFilter, setEnabledFilter] = useState<EnabledFilter>('all');
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<GuardrailPolicy | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('policies');
  const [hitsVersion, setHitsVersion] = useState(0);

  const loadPolicies = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await listGuardrailPolicies({}, signal);
      setPolicies(data.items);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      setLoadError(error);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadPolicies(controller.signal);
    return () => controller.abort();
  }, [loadPolicies]);

  const visiblePolicies = useMemo(() => {
    if (enabledFilter === 'all') return policies;
    const wantEnabled = enabledFilter === 'enabled';
    return policies.filter((policy) => policy.enabled === wantEnabled);
  }, [policies, enabledFilter]);

  const openCreate = useCallback(() => {
    setEditing(null);
    setEditorOpen(true);
  }, []);

  const openEdit = useCallback((policy: GuardrailPolicy) => {
    setEditing(policy);
    setEditorOpen(true);
  }, []);

  const closeEditor = useCallback(() => {
    setEditorOpen(false);
    setEditing(null);
  }, []);

  const handleToggle = useCallback(
    async (policy: GuardrailPolicy, checked: boolean) => {
      setTogglingId(policy.id);
      try {
        await updateGuardrailPolicy(policy.id, { enabled: checked });
        message.success(t('guardrails.toggleSuccess'));
        await loadPolicies();
      } catch (error: unknown) {
        showApiError(error);
      } finally {
        setTogglingId(null);
      }
    },
    [loadPolicies, t],
  );

  const handleDelete = useCallback(
    async (policy: GuardrailPolicy) => {
      try {
        await deleteGuardrailPolicy(policy.id);
        message.success(t('guardrails.deleteSuccess'));
        closeEditor();
        await loadPolicies();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [closeEditor, loadPolicies, t],
  );

  const columns = useMemo<ColumnsType<GuardrailPolicy>>(
    () => [
      {
        title: t('guardrails.column.name'),
        dataIndex: 'name',
        ellipsis: true,
        render: (value: string, record: GuardrailPolicy) => (
          <Space size="small">
            <Typography.Text strong>{value}</Typography.Text>
            {record.builtin ? <Tag color="gold">{t('guardrails.builtin')}</Tag> : null}
          </Space>
        ),
      },
      {
        title: t('guardrails.column.direction'),
        dataIndex: 'direction',
        width: 100,
        render: (value: GuardrailDirection) => (
          <Tag color={DIRECTION_COLORS[value]}>{t(DIRECTION_LABEL_KEYS[value])}</Tag>
        ),
      },
      {
        title: t('guardrails.column.action'),
        dataIndex: 'action',
        width: 100,
        render: (value: GuardrailAction) => (
          <Tag color={ACTION_COLORS[value]}>{t(ACTION_LABEL_KEYS[value])}</Tag>
        ),
      },
      {
        title: t('guardrails.column.enabled'),
        dataIndex: 'enabled',
        width: 90,
        render: (value: boolean, record: GuardrailPolicy) => (
          <Switch
            checked={value}
            loading={togglingId === record.id}
            onChange={(checked) => void handleToggle(record, checked)}
            aria-label={t('guardrails.column.enabled')}
          />
        ),
      },
      {
        title: t('guardrails.column.priority'),
        dataIndex: 'priority',
        width: 90,
      },
      {
        title: t('guardrails.column.ruleCount'),
        dataIndex: 'rules',
        width: 120,
        render: (rules: GuardrailRule[]) =>
          t('guardrails.ruleCountValue', { count: rules.length }),
      },
      {
        title: t('guardrails.column.actions'),
        key: 'actions',
        width: 200,
        render: (_: unknown, record: GuardrailPolicy) => (
          <Space size="small">
            <Button size="small" onClick={() => openEdit(record)}>
              {t('guardrails.action.edit')}
            </Button>
            {record.builtin ? (
              <Button
                size="small"
                danger
                disabled
                title={t('guardrails.builtinDeleteHint')}
              >
                {t('guardrails.action.delete')}
              </Button>
            ) : (
              <Button
                size="small"
                danger
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: t('guardrails.deleteConfirm'),
                    okText: t('guardrails.action.delete'),
                    cancelText: t('guardrails.action.cancel'),
                    event,
                    noDefaultButton: true,
                  }).then((confirmed) => {
                    if (confirmed) void handleDelete(record);
                  });
                }}
              >
                {t('guardrails.action.delete')}
              </Button>
            )}
          </Space>
        ),
      },
    ],
    [t, togglingId, handleToggle, openEdit, handleDelete],
  );

  const tabItems = useMemo(
    () => [
      {
        key: 'policies',
        label: t('guardrails.tab.policies'),
        children: (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Space wrap size="middle">
              <Select<EnabledFilter>
                value={enabledFilter}
                onChange={setEnabledFilter}
                options={[
                  { value: 'all', label: t('guardrails.filter.allEnabled') },
                  { value: 'enabled', label: t('guardrails.filter.onlyEnabled') },
                  { value: 'disabled', label: t('guardrails.filter.onlyDisabled') },
                ]}
                style={{ minWidth: 150 }}
                aria-label={t('guardrails.filter.enabled')}
              />
              <Button icon={<ReloadOutlined />} onClick={() => void loadPolicies()}>
                {t('guardrails.action.refresh')}
              </Button>
              <Button type="primary" onClick={openCreate}>
                {t('guardrails.action.create')}
              </Button>
            </Space>

            {loadError ? (
              <StateError error={loadError} onRetry={() => void loadPolicies()} />
            ) : (
              <Table<GuardrailPolicy>
                rowKey="id"
                columns={columns}
                dataSource={visiblePolicies}
                loading={loading}
                scroll={{ x: 1000 }}
                locale={{ emptyText: <Empty description={t('guardrails.empty')} /> }}
                pagination={{
                  pageSize: 10,
                  showSizeChanger: false,
                  hideOnSinglePage: true,
                }}
              />
            )}
          </Space>
        ),
      },
      {
        key: 'preview',
        label: t('guardrails.tab.preview'),
        children: <GuardrailPreview />,
      },
      {
        key: 'outbound-tester',
        label: isEn ? 'Outbound Tester' : '出站护栏测试',
        children: (
          <Suspense fallback={<PageSkeleton />}>
            <OutboundGuardrailTesterPanel
              onHitsPersisted={(count) => {
                if (count > 0) setHitsVersion((v) => v + 1);
              }}
            />
          </Suspense>
        ),
      },
      {
        key: 'redteam',
        label: isEn ? 'Red-Team Security Bench' : '红队攻防自测台',
        children: (
          <Suspense fallback={<PageSkeleton />}>
            <GuardrailRedteamPanel />
          </Suspense>
        ),
      },
      {
        key: 'hits',
        label: t('guardrails.tab.hits'),
        children: <GuardrailHitsPanel key={hitsVersion} policies={policies} />,
      },
    ],
    [
      t,
      isEn,
      enabledFilter,
      loadError,
      loadPolicies,
      openCreate,
      columns,
      visiblePolicies,
      loading,
      policies,
      hitsVersion,
    ],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as TabKey)}
        items={tabItems}
      />

      <GuardrailEditor
        open={editorOpen}
        policy={editing}
        onClose={closeEditor}
        onSaved={() => {
          closeEditor();
          void loadPolicies();
        }}
      />
    </Space>
  );
}
