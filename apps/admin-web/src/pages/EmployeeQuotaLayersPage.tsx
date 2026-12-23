/**
 * Phase 2 · 配额层管理页面（ADMIN-only）。
 *
 * 读/写统一走 admin-api 的 `/api/employee-quota-layers`：
 *   · GET 列表：scope / scopeId / page / pageSize；
 *   · PUT /:scope/:scopeId：三条规则显式提交，留空记为 null（清规则）；
 *   · DELETE /:scope/:scopeId：二次确认后删除并重拉。
 *
 * 类型一律从生成的 OpenAPI `components` 派生（页面不属于 api/ 目录，故不在
 * web-type-drift 棘轮扫描面，但仍遵守同一纪律：不手写后端字段镜像）。
 * 文案全部落在静态 shell 单元，路由 gate 因此只挂空单元列表。
 *
 * 结构：主组件只持有数据与编排；筛选条、表格/分页、空态、编辑弹窗、表单校验
 * 各自成组件/hook，避免单函数体越过 check:size-caps 的 300 行上限。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Button,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Pagination,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { FormInstance } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { client } from '../api/client';
import { parsePageResponse, type PageEnvelope } from '../api/pagination';
import PageSkeleton, { shouldShowPageSkeleton } from '../components/PageSkeleton';
import PageHeader from '../components/PageHeader';
import StateError from '../components/StateError';
import { isFormValidationError, showApiError } from '../utils/error';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';
import { formatDateTime } from '../utils/timeFormat';
import { useIsMobile } from '../hooks/useIsMobile';
import { useListTableCompact } from './task-list/useListTableCompact';
import QuotaLayerMobileCards from './employee-list/QuotaLayerMobileCards';
import type { components } from '../types/generated/api-types';
import '../styles/viewport-pages-r13.css';

type QuotaLayer = components['schemas']['EmployeeQuotaLayerDto'];
type QuotaScope = QuotaLayer['scope'];
type QuotaUpsertBody = components['schemas']['UpsertEmployeeQuotaLayerDto'];
type QuotaForm = FormInstance<QuotaFormValues>;
/** 列表 query 的字段类型全部从 schema 派生；page/pageSize 是仓库统一分页约定。 */
type QuotaListParams = {
  scope?: QuotaScope;
  scopeId?: QuotaLayer['scopeId'];
  page?: number;
  pageSize?: number;
};
type QuotaFormValues = {
  scope: QuotaScope;
  scopeId: string;
  dailyRuns?: number | null;
  monthlyRuns?: number | null;
  maxActive?: number | null;
};
type EditorState = { kind: 'new' } | { kind: 'edit'; row: QuotaLayer } | null;
type ScopeLabels = Record<QuotaScope, string>;
type QuotaValidator = (rule: unknown, value: unknown) => Promise<void>;
type QuotaValidators = {
  validateScopeId: QuotaValidator;
  validateDaily: QuotaValidator;
  validateMonthly: QuotaValidator;
  validateMaxActive: QuotaValidator;
};

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;
const SCOPES: readonly QuotaScope[] = ['user', 'employee', 'node'];
const DECIMAL_ID = /^\d+$/;
const UUID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 表单态 → 提交值：空值/null 统一转成 null（显式清规则），正整数原样下发。 */
function toRuleValue(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : null;
}

async function listQuotaLayers(
  params: QuotaListParams,
  signal?: AbortSignal,
): Promise<PageEnvelope<QuotaLayer>> {
  const raw = await client.get(
    '/employee-quota-layers',
    signal ? { params, signal } : { params },
  );
  return parsePageResponse<QuotaLayer>(
    raw,
    { module: 'employeeQuotaLayers.list', endpoint: 'GET /employee-quota-layers' },
    { itemsKeys: ['data', 'items'] },
  );
}

function layerPath(scope: QuotaScope, scopeId: string): string {
  return `/employee-quota-layers/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}`;
}

function upsertQuotaLayer(
  scope: QuotaScope,
  scopeId: string,
  body: QuotaUpsertBody,
): Promise<QuotaLayer> {
  return client.put<QuotaLayer>(layerPath(scope, scopeId), body);
}

function deleteQuotaLayer(scope: QuotaScope, scopeId: string): Promise<void> {
  return client.delete<void>(layerPath(scope, scopeId));
}

function useScopeLabels(): ScopeLabels {
  const { t } = useTranslation();
  return useMemo<ScopeLabels>(() => ({
    user: t('quotaLayers.scope.user'),
    employee: t('quotaLayers.scope.employee'),
    node: t('quotaLayers.scope.node'),
  }), [t]);
}

function useQuotaValidators(form: QuotaForm): QuotaValidators {
  const { t } = useTranslation();

  const validatePositive = useCallback(async (value: unknown) => {
    if (value === undefined || value === null || value === '') return;
    if (toRuleValue(value) === null) {
      throw new Error(t('quotaLayers.validation.positiveInteger'));
    }
  }, [t]);

  const validateScopeId = useCallback<QuotaValidator>(async (_: unknown, value: unknown) => {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (!raw) throw new Error(t('quotaLayers.validation.scopeIdRequired'));
    const scopeValue = form.getFieldValue('scope') as QuotaScope | undefined;
    const pattern = scopeValue === 'user' ? DECIMAL_ID : UUID_ID;
    if (!pattern.test(raw)) {
      throw new Error(scopeValue === 'user'
        ? t('quotaLayers.validation.scopeIdUserPattern')
        : t('quotaLayers.validation.scopeIdUuidPattern'));
    }
  }, [form, t]);

  const validateOrder = useCallback(async (value: unknown, otherValue: unknown) => {
    const self = toRuleValue(value);
    const other = toRuleValue(otherValue);
    if (self !== null && other !== null && self > other) {
      throw new Error(t('quotaLayers.validation.dailyLeMonthly'));
    }
  }, [t]);

  const validateDaily = useCallback<QuotaValidator>(async (_: unknown, value: unknown) => {
    await validatePositive(value);
    await validateOrder(value, form.getFieldValue('monthlyRuns'));
  }, [form, validateOrder, validatePositive]);

  const validateMonthly = useCallback<QuotaValidator>(async (_: unknown, value: unknown) => {
    await validatePositive(value);
    await validateOrder(value, form.getFieldValue('dailyRuns'));
  }, [form, validateOrder, validatePositive]);

  const validateMaxActive = useCallback<QuotaValidator>(async (_: unknown, value: unknown) => {
    await validatePositive(value);
  }, [validatePositive]);

  return { validateScopeId, validateDaily, validateMonthly, validateMaxActive };
}

interface QuotaFiltersProps {
  scope?: QuotaScope;
  scopeId: string;
  scopeLabels: ScopeLabels;
  onScopeChange: (value: QuotaScope | undefined) => void;
  onScopeIdChange: (value: string) => void;
  onRefresh: () => void;
  onCreate: () => void;
}

function QuotaFilters({
  scope,
  scopeId,
  scopeLabels,
  onScopeChange,
  onScopeIdChange,
  onRefresh,
  onCreate,
}: QuotaFiltersProps) {
  const { t } = useTranslation();
  return (
    <Space wrap style={{ marginBottom: 16 }} data-testid="quota-filters">
      <Select<QuotaScope>
        allowClear
        aria-label={t('quotaLayers.field.scope')}
        data-testid="quota-filter-scope"
        placeholder={t('quotaLayers.filter.scopePlaceholder')}
        value={scope}
        style={{ width: 180 }}
        options={SCOPES.map((value) => ({ value, label: scopeLabels[value] }))}
        onChange={onScopeChange}
      />
      <Input
        allowClear
        aria-label={t('quotaLayers.field.scopeId')}
        data-testid="quota-filter-scopeId"
        placeholder={t('quotaLayers.filter.scopeIdPlaceholder')}
        value={scopeId}
        style={{ width: 240 }}
        onChange={(event) => onScopeIdChange(event.target.value)}
      />
      <Button icon={<ReloadOutlined />} data-testid="quota-refresh" onClick={onRefresh}>
        {t('quotaLayers.action.refresh')}
      </Button>
      <Button type="primary" icon={<PlusOutlined />} data-testid="quota-create" onClick={onCreate}>
        {t('quotaLayers.action.create')}
      </Button>
    </Space>
  );
}

function QuotaEmptyState({ onCreate }: { onCreate: () => void }) {
  const { t } = useTranslation();
  return (
    <Empty description={t('quotaLayers.empty')}>
      <Button type="primary" data-testid="quota-empty-create" onClick={onCreate}>
        {t('quotaLayers.action.create')}
      </Button>
    </Empty>
  );
}

interface QuotaCollectionProps {
  rows: QuotaLayer[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  columns: ColumnsType<QuotaLayer>;
  emptyNode: ReactNode;
  /** 移动端卡片节点（≤768 由页面按 useIsMobile 传入，Table 不再渲染）。 */
  mobileCards?: ReactNode;
  /** 当前档位的表格最小宽度：全列 900 / 紧凑列 720。 */
  scrollX: number;
  onPageChange: (page: number, pageSize: number) => void;
}

function QuotaCollection({
  rows,
  total,
  page,
  pageSize,
  loading,
  columns,
  emptyNode,
  mobileCards,
  scrollX,
  onPageChange,
}: QuotaCollectionProps) {
  const { t } = useTranslation();
  return (
    <>
      {mobileCards ?? (
        <Table<QuotaLayer>
          rowKey={(row) => row.id}
          columns={columns}
          dataSource={rows}
          loading={loading}
          locale={{ emptyText: emptyNode }}
          pagination={false}
          scroll={{ x: scrollX }}
          size="middle"
        />
      )}
      <div
        style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, marginTop: 16 }}
        data-testid="quota-pagination"
      >
        <Typography.Text type="secondary" style={{ marginRight: 12 }}>
          {t('quotaLayers.pagination.total', { total })}
        </Typography.Text>
        <Pagination
          current={page}
          pageSize={pageSize}
          total={total}
          showSizeChanger
          pageSizeOptions={PAGE_SIZE_OPTIONS.map(String)}
          onChange={onPageChange}
        />
      </div>
    </>
  );
}

interface QuotaEditorProps {
  form: QuotaForm;
  editor: EditorState;
  saving: boolean;
  scopeLabels: ScopeLabels;
  validators: QuotaValidators;
  onClose: () => void;
  onSave: () => void;
}

function QuotaEditor({
  form,
  editor,
  saving,
  scopeLabels,
  validators,
  onClose,
  onSave,
}: QuotaEditorProps) {
  const { t } = useTranslation();
  const scopeOptions = SCOPES.map((value) => ({ value, label: scopeLabels[value] }));
  return (
    <Modal
      open={editor !== null}
      title={editor?.kind === 'edit' ? t('quotaLayers.editTitle') : t('quotaLayers.createTitle')}
      okText={t('quotaLayers.action.save')}
      cancelText={t('quotaLayers.action.cancel')}
      okButtonProps={{ 'data-testid': 'quota-form-save' }}
      confirmLoading={saving}
      destroyOnHidden
      mask={{ closable: !saving }}
      onCancel={onClose}
      onOk={onSave}
    >
      <Form form={form} layout="vertical" onFinish={onSave} preserve={false}>
        <Form.Item
          name="scope"
          label={t('quotaLayers.field.scope')}
          rules={[{ required: true }]}
        >
          <Select data-testid="quota-form-scope" options={scopeOptions} />
        </Form.Item>
        <Form.Item
          name="scopeId"
          label={t('quotaLayers.field.scopeId')}
          extra={t('quotaLayers.hint.scopeId')}
          dependencies={['scope']}
          rules={[{ validator: validators.validateScopeId }]}
        >
          <Input data-testid="quota-form-scopeId" />
        </Form.Item>
        <Form.Item
          name="dailyRuns"
          label={t('quotaLayers.field.dailyRuns')}
          dependencies={['monthlyRuns']}
          rules={[{ validator: validators.validateDaily }]}
        >
          <InputNumber min={1} precision={0} style={{ width: '100%' }} data-testid="quota-form-dailyRuns" />
        </Form.Item>
        <Form.Item
          name="monthlyRuns"
          label={t('quotaLayers.field.monthlyRuns')}
          dependencies={['dailyRuns']}
          rules={[{ validator: validators.validateMonthly }]}
        >
          <InputNumber min={1} precision={0} style={{ width: '100%' }} data-testid="quota-form-monthlyRuns" />
        </Form.Item>
        <Form.Item
          name="maxActive"
          label={t('quotaLayers.field.maxActive')}
          extra={t('quotaLayers.hint.rules')}
          rules={[{ validator: validators.validateMaxActive }]}
        >
          <InputNumber min={1} precision={0} style={{ width: '100%' }} data-testid="quota-form-maxActive" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

export default function EmployeeQuotaLayersPage() {
  const { t } = useTranslation();
  const [form] = Form.useForm<QuotaFormValues>();
  const scopeLabels = useScopeLabels();
  const validators = useQuotaValidators(form);
  const isMobile = useIsMobile();
  const isCompactTable = useListTableCompact();

  const [scope, setScope] = useState<QuotaScope | undefined>();
  const [scopeId, setScopeId] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [reloadToken, setReloadToken] = useState(0);

  const [rows, setRows] = useState<QuotaLayer[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [editor, setEditor] = useState<EditorState>(null);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  const load = useCallback(async (signal?: AbortSignal) => {
    // reloadToken 只作显式重拉触发键，不是请求参数；在此消费它让 eslint 看见依赖。
    void reloadToken;
    setLoading(true);
    setLoadError(null);
    try {
      const result = await listQuotaLayers(
        {
          ...(scope ? { scope } : {}),
          ...(scopeId.trim() ? { scopeId: scopeId.trim() } : {}),
          page,
          pageSize,
        },
        signal,
      );
      if (signal?.aborted) return;
      setRows(result.items);
      setTotal(result.total);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setRows([]);
      setTotal(0);
      setLoadError(err);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [scope, scopeId, page, pageSize, reloadToken]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handleDeleteClick = useCallback((row: QuotaLayer) => {
    confirmModal.confirm({
      title: t('quotaLayers.deleteConfirmTitle'),
      content: t('quotaLayers.deleteConfirmContent', { scopeId: row.scopeId }),
      okText: t('quotaLayers.action.delete'),
      okButtonProps: { danger: true },
      cancelText: t('quotaLayers.action.cancel'),
      onOk: async () => {
        try {
          await deleteQuotaLayer(row.scope, row.scopeId);
          message.success(t('quotaLayers.deleted'));
          setPage(1);
          reload();
        } catch (err: unknown) {
          showApiError(err, t('quotaLayers.deleteFail'));
        }
      },
    });
  }, [reload, t]);

  const openCreate = useCallback(() => {
    form.resetFields();
    form.setFieldsValue({
      scope: 'user',
      scopeId: '',
      dailyRuns: null,
      monthlyRuns: null,
      maxActive: null,
    });
    setEditor({ kind: 'new' });
  }, [form]);

  const openEdit = useCallback((row: QuotaLayer) => {
    form.resetFields();
    form.setFieldsValue({
      scope: row.scope,
      scopeId: row.scopeId,
      dailyRuns: row.rules?.dailyRuns ?? null,
      monthlyRuns: row.rules?.monthlyRuns ?? null,
      maxActive: row.rules?.maxActive ?? null,
    });
    setEditor({ kind: 'edit', row });
  }, [form]);

  const columns = useMemo<ColumnsType<QuotaLayer>>(() => [
    {
      title: t('quotaLayers.column.scope'),
      dataIndex: 'scope',
      width: 100,
      render: (value: QuotaScope) => <Tag>{scopeLabels[value] ?? value}</Tag>,
    },
    {
      title: t('quotaLayers.column.scopeId'),
      dataIndex: 'scopeId',
      ellipsis: true,
      render: (value: string) => <Typography.Text copyable>{value}</Typography.Text>,
    },
    {
      title: t('quotaLayers.column.dailyRuns'),
      dataIndex: ['rules', 'dailyRuns'],
      width: 110,
      render: (value: number | null | undefined) => value ?? '—',
    },
    {
      title: t('quotaLayers.column.monthlyRuns'),
      dataIndex: ['rules', 'monthlyRuns'],
      width: 120,
      render: (value: number | null | undefined) => value ?? '—',
    },
    {
      title: t('quotaLayers.column.maxActive'),
      dataIndex: ['rules', 'maxActive'],
      width: 110,
      render: (value: number | null | undefined) => value ?? '—',
    },
    {
      title: t('quotaLayers.column.updatedAt'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('quotaLayers.column.actions'),
      key: 'actions',
      width: 120,
      fixed: 'right',
      render: (_: unknown, row: QuotaLayer) => (
        <Space size={4}>
          <Button
            type="link"
            size="small"
            data-testid={`quota-edit-${row.id}`}
            onClick={() => openEdit(row)}
          >
            {t('quotaLayers.action.edit')}
          </Button>
          <Button
            type="link"
            size="small"
            danger
            data-testid={`quota-delete-${row.id}`}
            onClick={() => handleDeleteClick(row)}
          >
            {t('quotaLayers.action.delete')}
          </Button>
        </Space>
      ),
    },
  ], [handleDeleteClick, openEdit, scopeLabels, t]);

  // R12（四档视口）：<1440 收掉低优先的「更新时间」列，7 列 900 → 6 列 720，
  // 1024 内容宽 764 内无内部横滚（与其它列表页 useListTableCompact 同口径）。
  const tableColumns = useMemo<ColumnsType<QuotaLayer>>(
    () => (isCompactTable ? columns.filter((column) => column.key !== 'updatedAt') : columns),
    [columns, isCompactTable],
  );

  const handleSave = useCallback(async () => {
    if (!editor || saving) return;
    let values: QuotaFormValues;
    try {
      values = await form.validateFields();
    } catch (err: unknown) {
      if (!isFormValidationError(err)) showApiError(err, t('quotaLayers.saveFail'));
      return;
    }
    setSaving(true);
    try {
      await upsertQuotaLayer(values.scope, values.scopeId.trim(), {
        dailyRuns: toRuleValue(values.dailyRuns),
        monthlyRuns: toRuleValue(values.monthlyRuns),
        maxActive: toRuleValue(values.maxActive),
      });
      message.success(t('quotaLayers.saved'));
      setEditor(null);
      setPage(1);
      reload();
    } catch (err: unknown) {
      showApiError(err, t('quotaLayers.saveFail'));
    } finally {
      setSaving(false);
    }
  }, [editor, form, reload, saving, t]);

  const onScopeIdChange = useCallback((value: string) => {
    setScopeId(value);
    setPage(1);
  }, []);

  const onScopeChange = useCallback((value: QuotaScope | undefined) => {
    setScope(value);
    setPage(1);
  }, []);

  const onPageChange = useCallback((nextPage: number, nextPageSize: number) => {
    setPage(nextPage);
    setPageSize(nextPageSize);
  }, []);

  return (
    <div className="cx-page cx-list-page quota-layers-page" data-testid="employee-quota-layers-page">
      <PageHeader title={t('quotaLayers.title')} description={t('quotaLayers.description')} />
      <QuotaFilters
        scope={scope}
        scopeId={scopeId}
        scopeLabels={scopeLabels}
        onScopeChange={onScopeChange}
        onScopeIdChange={onScopeIdChange}
        onRefresh={reload}
        onCreate={openCreate}
      />
      {shouldShowPageSkeleton(loading, loadError, rows.length) ? (
        <PageSkeleton variant="table" rows={5} />
      ) : loadError ? (
        <StateError error={loadError} onRetry={reload} title={t('quotaLayers.loadFail')} />
      ) : (
        <QuotaCollection
          rows={rows}
          total={total}
          page={page}
          pageSize={pageSize}
          loading={loading}
          columns={tableColumns}
          emptyNode={<QuotaEmptyState onCreate={openCreate} />}
          mobileCards={isMobile ? (
            <QuotaLayerMobileCards
              rows={rows}
              scopeLabels={scopeLabels}
              onEdit={openEdit}
              onDelete={handleDeleteClick}
            />
          ) : undefined}
          scrollX={isCompactTable ? 720 : 900}
          onPageChange={onPageChange}
        />
      )}
      <QuotaEditor
        form={form}
        editor={editor}
        saving={saving}
        scopeLabels={scopeLabels}
        validators={validators}
        onClose={() => setEditor(null)}
        onSave={() => { void handleSave(); }}
      />
    </div>
  );
}
