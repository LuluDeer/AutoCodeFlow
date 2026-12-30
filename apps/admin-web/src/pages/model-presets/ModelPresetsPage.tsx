// ALLOW: Wave 44–58 功能与测试集中本文件（ModelPresetsPage@L94 函数体 394 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 受治理虚拟模型预设与角色 / 项目 / SCIM 组 RBAC 管理页面（`/model-presets`）。
 *
 * - ADMIN 视角：完整 CRUD、行内启用开关、不可变版本历史与恢复抽屉、RBAC 权限诊断弹窗；
 * - 普通成员视角（降级只读）：通过 `GET /api/model-presets/available` 展示本人有权使用的已启用预设。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Col,
  Empty,
  Input,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import type { ColumnsType } from 'antd/es/table';
import {
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  HistoryOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';

import {
  deleteModelPreset,
  listAvailableModelPresets,
  listModelPresets,
  updateModelPreset,
} from '../../api/modelPresets';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { MetricTile, PageCanvas, SectionBlock } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  REASON_CODE_COLOR,
  getModelPresetsCopy,
  summarizeRbacTags,
} from './copy';
import ModelPresetAccessModal from './ModelPresetAccessModal';
import ModelPresetEditorModal from './ModelPresetEditorModal';
import ModelPresetVersionsDrawer from './ModelPresetVersionsDrawer';
import type { AvailableModelPresetView, ModelPresetView } from './types';
import './model-presets.css';

type EnabledFilter = 'all' | 'enabled' | 'disabled';

function renderParamsCell(
  baseModelRef: string,
  params: ModelPresetView['params'],
) {
  const locked = new Set(params?.lockedParams ?? []);
  return (
    <Space orientation="vertical" size={4}>
      <span className="acf-mp-mono-pill">{baseModelRef}</span>
      <Space wrap size={[4, 4]}>
        {params?.temperature !== undefined && (
          <Tag icon={locked.has('temperature') ? <LockOutlined /> : undefined}>
            T={params.temperature}
          </Tag>
        )}
        {params?.maxTokens !== undefined && (
          <Tag icon={locked.has('maxTokens') ? <LockOutlined /> : undefined}>
            max={params.maxTokens}
          </Tag>
        )}
        {params?.reasoningEffort && (
          <Tag icon={locked.has('reasoningEffort') ? <LockOutlined /> : undefined}>
            {params.reasoningEffort}
          </Tag>
        )}
      </Space>
    </Space>
  );
}

export default function ModelPresetsPage() {
  const { i18n } = useTranslation();
  const c = getModelPresetsCopy(i18n.language);
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [adminItems, setAdminItems] = useState<ModelPresetView[]>([]);
  const [availableItems, setAvailableItems] = useState<AvailableModelPresetView[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [search, setSearch] = useState('');
  const [enabledFilter, setEnabledFilter] = useState<EnabledFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPreset, setEditingPreset] = useState<ModelPresetView | null>(null);
  const [versionsPreset, setVersionsPreset] = useState<ModelPresetView | null>(null);
  const [accessPreset, setAccessPreset] = useState<ModelPresetView | null>(null);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const trimmed = search.trim() || undefined;
        if (isAdmin) {
          const enabled =
            enabledFilter === 'enabled' ? true : enabledFilter === 'disabled' ? false : undefined;
          const res = await listModelPresets({ search: trimmed, enabled, page, pageSize }, signal);
          if (signal?.aborted) return;
          setAdminItems(res.items);
          setTotal(res.total);
        } else {
          const res = await listAvailableModelPresets({ search: trimmed }, signal);
          if (signal?.aborted) return;
          setAvailableItems(res.items);
          setTotal(res.total);
        }
      } catch (err) {
        if (!signal?.aborted && !isCancel(err)) setError(err);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [isAdmin, search, enabledFilter, page, pageSize],
  );

  useEffect(() => {
    const ac = new AbortController();
    void loadData(ac.signal);
    return () => ac.abort();
  }, [loadData]);

  const handleCopySlug = async (slug: string) => {
    const ok = await copyText(slug);
    if (ok) message.success(c.copiedToast);
    else message.error(c.copyFailedToast);
  };

  const handleToggleEnabled = async (row: ModelPresetView, enabled: boolean) => {
    setTogglingId(row.id);
    try {
      await updateModelPreset(row.id, {
        enabled,
        commitMessage: enabled ? 'Enabled preset via console' : 'Disabled preset via console',
      });
      message.success(c.toggledToast);
      await loadData();
    } catch (err) {
      showApiError(err);
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async (row: ModelPresetView) => {
    try {
      await deleteModelPreset(row.id);
      message.success(c.deletedToast);
      await loadData();
    } catch (err) {
      showApiError(err);
    }
  };

  const enabledCount = adminItems.filter((item) => item.enabled).length;
  const publicCount = adminItems.filter((item) => item.accessGrants?.publicToOrg).length;
  const restrictedCount = Math.max(0, adminItems.length - publicCount);

  const adminColumns: ColumnsType<ModelPresetView> = [
    {
      title: c.colPreset,
      key: 'preset',
      width: 260,
      render: (_, row) => (
        <Space orientation="vertical" size={2}>
          <Space size={6}>
            <Typography.Text strong>{row.displayName}</Typography.Text>
          </Space>
          <Space size={4}>
            <span className="acf-mp-mono-pill">{row.slug}</span>
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              onClick={() => void handleCopySlug(row.slug)}
              aria-label={row.slug}
            />
          </Space>
          {row.description && (
            <Tooltip title={row.description}>
              <Typography.Text
                type="secondary"
                ellipsis
                style={{ maxWidth: 230, fontSize: 'var(--acf-font-xs)' }}
              >
                {row.description}
              </Typography.Text>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: c.colBaseModel,
      key: 'baseModel',
      width: 230,
      render: (_, row) => renderParamsCell(row.baseModelRef, row.params),
    },
    {
      title: c.colVersion,
      dataIndex: 'version',
      key: 'version',
      width: 90,
      render: (ver: number, row) => (
        <Button size="small" type="link" onClick={() => setVersionsPreset(row)}>
          v{ver}
        </Button>
      ),
    },
    {
      title: c.colEnabled,
      dataIndex: 'enabled',
      key: 'enabled',
      width: 96,
      render: (enabled: boolean, row) => (
        <Switch
          size="small"
          checked={enabled}
          loading={togglingId === row.id}
          onChange={(next) => void handleToggleEnabled(row, next)}
          data-testid={`mp-toggle-${row.slug}`}
        />
      ),
    },
    {
      title: c.colRbac,
      key: 'rbac',
      render: (_, row) => (
        <Space wrap size={[4, 4]}>
          {summarizeRbacTags(row.accessGrants, c).map((t) => (
            <Tag key={t.key} color={t.color} style={{ marginInlineEnd: 0 }}>
              {t.text}
            </Tag>
          ))}
        </Space>
      ),
    },
    {
      title: c.colActions,
      key: 'actions',
      width: 240,
      render: (_, row) => (
        <Space wrap size={4}>
          <Button
            size="small"
            icon={<EditOutlined />}
            onClick={() => {
              setEditingPreset(row);
              setEditorOpen(true);
            }}
          >
            {c.editBtn}
          </Button>
          <Button
            size="small"
            icon={<HistoryOutlined />}
            onClick={() => setVersionsPreset(row)}
          >
            {c.versionsBtn}
          </Button>
          <Button
            size="small"
            icon={<SafetyCertificateOutlined />}
            onClick={() => setAccessPreset(row)}
          >
            {c.checkAccessBtn}
          </Button>
          <Button
            size="small"
            danger
            icon={<DeleteOutlined />}
            aria-label={c.deleteBtn}
            onClick={(event) => {
              void dangerPopconfirm({
                title: c.deleteConfirmTitle,
                description: c.deleteConfirmDesc,
                event,
              }).then((ok) => {
                if (ok) void handleDelete(row);
              });
            }}
          />
        </Space>
      ),
    },
  ];

  const availableColumns: ColumnsType<AvailableModelPresetView> = [
    {
      title: c.colPreset,
      key: 'preset',
      render: (_, row) => (
        <Space orientation="vertical" size={2}>
          <Typography.Text strong>{row.displayName}</Typography.Text>
          <span className="acf-mp-mono-pill">{row.slug}</span>
        </Space>
      ),
    },
    {
      title: c.colBaseModel,
      key: 'baseModel',
      render: (_, row) => renderParamsCell(row.baseModelRef, row.params),
    },
    {
      title: c.colVersion,
      dataIndex: 'version',
      key: 'version',
      render: (ver: number) => <Tag>v{ver}</Tag>,
    },
    {
      title: c.colAccessReason,
      key: 'reason',
      render: (_, row) => (
        <Tag color={REASON_CODE_COLOR[row.accessReasonCode]}>
          {c.reasonLabels[row.accessReasonCode]}
        </Tag>
      ),
    },
  ];

  return (
    <PageCanvas testId="model-presets-page">
      <PageHeader
        title={c.pageTitle}
        description={c.pageDesc}
        extra={
          isAdmin && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                setEditingPreset(null);
                setEditorOpen(true);
              }}
              data-testid="mp-create-btn"
            >
              {c.createBtn}
            </Button>
          )
        }
      />

      {!isAdmin && <Alert type="info" showIcon title={c.viewerNotice} />}

      {isAdmin && (
        <Row gutter={[16, 16]}>
          <Col xs={12} md={6}>
            <MetricTile label={c.kpiTotal} value={total} />
          </Col>
          <Col xs={12} md={6}>
            <MetricTile label={c.kpiEnabled} value={enabledCount} />
          </Col>
          <Col xs={12} md={6}>
            <MetricTile label={c.kpiOrgPublic} value={publicCount} />
          </Col>
          <Col xs={12} md={6}>
            <MetricTile label={c.kpiRestricted} value={restrictedCount} />
          </Col>
        </Row>
      )}

      <SectionBlock>
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <div className="acf-mp-toolbar">
            <Space wrap>
              <Input
                allowClear
                prefix={<SearchOutlined />}
                placeholder={c.searchPh}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                style={{ width: 320 }}
                data-testid="mp-search-input"
              />
              {isAdmin && (
                <Select<EnabledFilter>
                  value={enabledFilter}
                  onChange={(val) => {
                    setEnabledFilter(val);
                    setPage(1);
                  }}
                  style={{ width: 150 }}
                  options={[
                    { value: 'all', label: c.filterAll },
                    { value: 'enabled', label: c.filterEnabled },
                    { value: 'disabled', label: c.filterDisabled },
                  ]}
                />
              )}
            </Space>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void loadData()}
            >
              {c.refreshBtn}
            </Button>
          </div>

          {error != null ? (
            <StateError error={error} title={c.loadFailed} onRetry={() => void loadData()} />
          ) : isAdmin ? (
            <Table<ModelPresetView>
              rowKey="id"
              loading={loading}
              columns={adminColumns}
              dataSource={adminItems}
              locale={{ emptyText: <Empty description={c.emptyText} /> }}
              scroll={{ x: 1020 }}
              pagination={{
                current: page,
                pageSize,
                total,
                showSizeChanger: true,
                onChange: (nextPage, nextSize) => {
                  setPage(nextPage);
                  setPageSize(nextSize);
                },
              }}
            />
          ) : (
            <Table<AvailableModelPresetView>
              rowKey="id"
              loading={loading}
              columns={availableColumns}
              dataSource={availableItems}
              locale={{ emptyText: <Empty description={c.emptyText} /> }}
              pagination={false}
              scroll={{ x: 760 }}
            />
          )}
        </Space>
      </SectionBlock>

      {isAdmin && (
        <>
          <ModelPresetEditorModal
            open={editorOpen}
            preset={editingPreset}
            c={c}
            onClose={() => setEditorOpen(false)}
            onSaved={() => {
              setEditorOpen(false);
              void loadData();
            }}
          />
          <ModelPresetVersionsDrawer
            preset={versionsPreset}
            c={c}
            onClose={() => setVersionsPreset(null)}
            onRestored={(restored) => {
              setVersionsPreset(restored);
              void loadData();
            }}
          />
          <ModelPresetAccessModal
            preset={accessPreset}
            c={c}
            onClose={() => setAccessPreset(null)}
          />
        </>
      )}
    </PageCanvas>
  );
}
