import { useEffect, useRef, useState } from 'react';
import type { FormInstance } from 'antd';
import {
  Alert,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import {
  capabilitiesApi,
  parseJsonObject,
  type Capability,
  type CapabilityDump,
  type CapabilityResolution,
  type CapabilityKind,
  type ResolveLayer,
} from '../api/capabilities';
import { message } from '../utils/toast';
import { showApiError } from '../utils/error';
import { isAdminUser, useAuthStore } from '../store/auth';
import { useTranslation } from 'react-i18next';
import PageHeader from '../components/PageHeader';
import { useIsMobile } from '../hooks/useIsMobile';
import CapabilitiesMobileList from './capabilities-page/CapabilitiesMobileList';
import CapabilitiesDumpMobileList from './capabilities-page/CapabilitiesDumpMobileList';
import {
  DECISION_COLOR,
  decisionLabel,
  formatValue,
  guidanceOptions,
  kindOptions,
  modeOptions,
  optionLabel,
  parseOptionalObject,
  sourceOptions,
  useDefaultCapabilityKey,
  visibilityOptions,
  type CapabilityFormValues,
} from './capabilities-page/options';
import '../styles/console-lists-v5.css';
import '../styles/system-pages-v5.css';

const { Text } = Typography;

interface CapabilityTableCardProps {
  capabilities: Capability[];
  isLoading: boolean;
  isFetching: boolean;
  error: Error | null;
  admin: boolean;
  busyId: string | null;
  onRefresh: () => void;
  onCreate: () => void;
  onEdit: (cap: Capability) => void;
  onToggle: (cap: Capability) => void;
  onRemove: (cap: Capability) => void;
  onTransfer: (cap: Capability) => void;
}

/** 列表卡片：刷新 / 新建 / 错误提示 / 桌面表格或 ≤768 移动卡片列表（含 ADMIN 操作）。 */
function CapabilityTableCard({
  capabilities,
  isLoading,
  isFetching,
  error,
  admin,
  busyId,
  onRefresh,
  onCreate,
  onEdit,
  onToggle,
  onRemove,
  onTransfer,
}: CapabilityTableCardProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  return (
    <>
      {error ? (
        <Alert
          type="error"
          showIcon
          title={t('capabilities.loadFailed')}
          style={{ marginBottom: 16 }}
        />
      ) : null}

      <section className="cx-card">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('capabilities.list.title')}</h2>
          </div>
          <div className="cx-card-tools">
            <Button
              icon={<ReloadOutlined aria-hidden />}
              loading={isFetching}
              onClick={onRefresh}
            >
              {t('capabilities.refresh')}
            </Button>
            {admin ? (
              <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={onCreate}>
                {t('capabilities.create')}
              </Button>
            ) : null}
          </div>
        </div>
        <div className="cx-card-body cx-card-body--table">
          {isMobile ? (
            <CapabilitiesMobileList
              capabilities={capabilities}
              isLoading={isLoading}
              error={error}
              admin={admin}
              busyId={busyId}
              onEdit={onEdit}
              onToggle={onToggle}
              onRemove={onRemove}
              onTransfer={onTransfer}
            />
          ) : (
          <Table<Capability>
            data-testid="capabilities-table"
            rowKey="id"
            loading={isLoading}
            dataSource={capabilities}
            pagination={false}
            scroll={{ x: 1080 }}
            // R9（运行时审计）：**读失败不得渲染成「一个能力都没有」**。
            // 旧实现无条件给 `capabilities.empty`，于是 GET /capabilities reject 时
            // 表体说「暂无已登记的能力」、上方 Alert 说「加载失败」——同一屏两句
            // 互相矛盾的话，而「没有」与「没读到」方向相反（前者该去登记，后者该
            // 重试）。与 SopsPage 的 `locale={loadError ? { emptyText: null } : ...}`、
            // ApplicationListPage 的 `shouldShowSkeleton(loading, loadError, ...)` 同口径：
            // 错误态由上方 Alert 唯一承担，表体不再补一句假事实。
            locale={{ emptyText: error ? null : t('capabilities.empty') }}
            columns={[
              {
                title: t('capabilities.col.key'),
                dataIndex: 'key',
                key: 'key',
                width: 180,
                render: (v: string) => <span className="sys-mono">{v}</span>,
              },
              {
                title: t('capabilities.col.kind'),
                dataIndex: 'kind',
                key: 'kind',
                width: 150,
                render: (v: string) => <Tag color="blue">{optionLabel(kindOptions(t), v)}</Tag>,
              },
              { title: t('capabilities.col.label'), dataIndex: 'label', key: 'label', width: 160 },
              { title: t('capabilities.col.version'), dataIndex: 'version', key: 'version', width: 90 },
              {
                title: t('capabilities.col.visibility'),
                dataIndex: 'visibility',
                key: 'visibility',
                width: 140,
                render: (v: string) => <Tag>{optionLabel(visibilityOptions(t), v)}</Tag>,
              },
              {
                // 作用域拆成两个 pill：整列窄，单行文本此前折成三行。
                title: t('capabilities.col.scope'),
                key: 'scope',
                width: 230,
                render: (_: unknown, row: Capability) => (
                  <span className="sys-pill-group" data-testid={`cap-scope-${row.key}`}>
                    <span className="cx-pill cx-pill--info">
                      {optionLabel(modeOptions(t), row.scope?.mode)}
                    </span>
                    {' '}
                    <span className="sys-pill-sep" aria-hidden>×</span>
                    {' '}
                    <span className="cx-pill cx-pill--warning">
                      {optionLabel(guidanceOptions(t), row.scope?.guidance)}
                    </span>
                  </span>
                ),
              },
              {
                title: t('capabilities.col.enabled'),
                dataIndex: 'enabled',
                key: 'enabled',
                width: 100,
                render: (v: boolean) => (
                  <Tag color={v ? 'green' : 'default'}>{v ? t('capabilities.enabled') : t('capabilities.disabled')}</Tag>
                ),
              },
              ...(admin
                ? [
                    {
                      title: t('capabilities.col.actions'),
                      key: 'actions',
                      width: 250,
                      fixed: 'right' as const,
                      render: (_: unknown, row: Capability) => (
                        <Space size={4} wrap>
                          <Button
                            type="link"
                            size="small"
                            icon={<EditOutlined aria-hidden />}
                            onClick={() => onEdit(row)}
                          >
                            {t('capabilities.edit')}
                          </Button>
                          <Button
                            type="link"
                            size="small"
                            aria-label={t('capabilities.transfer.aria', { key: row.key })}
                            onClick={() => onTransfer(row)}
                          >
                            {t('capabilities.transfer')}
                          </Button>
                          <Popconfirm
                            title={row.enabled
                              ? t('capabilities.toggle.confirmDisable', { key: row.key })
                              : t('capabilities.toggle.confirmEnable', { key: row.key })}
                            okText={t('capabilities.toggle.confirmOk')}
                            cancelText={t('capabilities.cancel')}
                            onConfirm={() => onToggle(row)}
                          >
                            <Button
                              type="link"
                              size="small"
                              loading={busyId === row.id}
                            >
                              {row.enabled ? t('capabilities.toggle.disable') : t('capabilities.toggle.enable')}
                            </Button>
                          </Popconfirm>
                          <Popconfirm
                            title={t('capabilities.delete.confirm')}
                            okText={t('capabilities.delete.confirmOk')}
                            cancelText={t('capabilities.cancel')}
                            onConfirm={() => onRemove(row)}
                          >
                            <Button
                              type="link"
                              size="small"
                              danger
                              icon={<DeleteOutlined aria-hidden />}
                              aria-label={t('capabilities.delete.aria', { key: row.key })}
                            >
                              {t('capabilities.delete')}
                            </Button>
                          </Popconfirm>
                        </Space>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          )}
        </div>
      </section>
    </>
  );
}

interface CapabilityFormModalProps {
  open: boolean;
  isNew: boolean;
  form: FormInstance<CapabilityFormValues>;
  saving: boolean;
  onCancel: () => void;
  onSubmit: (values: CapabilityFormValues) => void;
}

/** 创建 / 编辑 Modal：字段布局与校验；DTO 组装与请求在父组件 submitForm。 */
function CapabilityFormModal({
  open,
  isNew,
  form,
  saving,
  onCancel,
  onSubmit,
}: CapabilityFormModalProps) {
  const { t } = useTranslation();
  return (
    <Modal
      title={isNew ? t('capabilities.form.create') : t('capabilities.form.edit')}
      open={open}
      forceRender
      okText={t('capabilities.submit')}
      cancelText={t('capabilities.cancel')}
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={() => void form.submit()}
      data-testid="capability-form-modal"
    >
      <Form form={form} layout="vertical" onFinish={onSubmit}>
        <Form.Item
          label={t('capabilities.field.key')}
          name="key"
          rules={[{ required: true, message: t('capabilities.field.key.required') }]}
        >
          <Input data-testid="cap-key" disabled={!isNew} />
        </Form.Item>
        <Form.Item label={t('capabilities.field.kind')} name="kind" rules={[{ required: true }]}>
          <Select data-testid="cap-kind" options={kindOptions(t)} />
        </Form.Item>
        <Form.Item
          label={t('capabilities.field.label')}
          name="label"
          rules={[{ required: true, message: t('capabilities.field.label.required') }]}
        >
          <Input data-testid="cap-label" />
        </Form.Item>
        <Form.Item label={t('capabilities.field.description')} name="description">
          <Input.TextArea data-testid="cap-description" rows={2} />
        </Form.Item>
        <Form.Item label={t('capabilities.field.version')} name="version">
          <Input data-testid="cap-version" />
        </Form.Item>
        <Form.Item label={t('capabilities.field.visibility')} name="visibility" rules={[{ required: true }]}>
          <Select data-testid="cap-visibility" options={visibilityOptions(t)} />
        </Form.Item>
        <Form.Item label={t('capabilities.field.scopeMode')} name="scopeMode" rules={[{ required: true }]}>
          <Select data-testid="cap-scope-mode" options={modeOptions(t)} />
        </Form.Item>
        <Form.Item label={t('capabilities.field.guidance')} name="guidance" rules={[{ required: true }]}>
          <Select data-testid="cap-guidance" options={guidanceOptions(t)} />
        </Form.Item>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('capabilities.form.managedWarning')}
        />
        <Form.Item label={t('capabilities.field.sourceType')} name="sourceType" rules={[{ required: true }]}>
          <Select data-testid="cap-source-type" options={sourceOptions(t)} />
        </Form.Item>
        <Form.Item label={t('capabilities.field.sourceRef')} name="sourceRef">
          <Input data-testid="cap-source-ref" />
        </Form.Item>
        <Form.Item
          label={t('capabilities.field.manifest')}
          name="manifestText"
          rules={[{ required: true, message: t('capabilities.field.manifest.required') }]}
        >
          <Input.TextArea className="sys-code" data-testid="cap-manifest" rows={8} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** 配置解析（resolve）区：三层配置 → 生效值与策略结论；状态自治。 */
function CapabilityResolveCard({
  capabilities,
  listUnavailable,
}: {
  capabilities: Capability[];
  /** R9：列表读失败（下拉里没有可选项）——「请先选择」会是错误指引。 */
  listUnavailable: boolean;
}) {
  const { t } = useTranslation();
  const [resolveKey, setResolveKey] = useDefaultCapabilityKey(capabilities);
  const [managedText, setManagedText] = useState('{}');
  const [projectText, setProjectText] = useState('');
  const [privateText, setPrivateText] = useState('');
  const [resolveResult, setResolveResult] = useState<CapabilityResolution | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);

  // 切换能力后清掉上一份结论：旧 resolve 结果不能挂在新选择上，避免把 A 的决策误读成 B 的。
  useEffect(() => {
    setResolveResult(null);
    setResolveError(null);
  }, [resolveKey]);

  const keyOptions = capabilities.map((cap) => ({
    value: cap.key,
    label: `${cap.key} · ${cap.label}`,
  }));

  async function runResolve() {
    if (!resolveKey) {
      // R9：读失败时 key 被 useDefaultCapabilityKey 清空，下拉里没有任何可选项
      // ⇒ 说「请先选择一个能力标识」等于让用户去做一件做不到的事。分开说。
      setResolveError(
        listUnavailable
          ? t('capabilities.keyUnavailable')
          : t('capabilities.resolve.selectFirst'),
      );
      return;
    }
    const managed = parseOptionalObject(managedText, t('capabilities.layer.managed'));
    const project = parseOptionalObject(projectText, t('capabilities.layer.project'));
    const privateLayer = parseOptionalObject(privateText, t('capabilities.layer.private'));
    if (!managed.ok || !project.ok || !privateLayer.ok) return;
    const layers: ResolveLayer[] = [{ name: 'managed', config: managed.value ?? {} }];
    if (project.value) layers.push({ name: 'project', config: project.value });
    if (privateLayer.value) layers.push({ name: 'private', config: privateLayer.value });
    setResolving(true);
    setResolveError(null);
    setResolveResult(null);
    try {
      setResolveResult(await capabilitiesApi.resolve({ key: resolveKey, layers }));
    } catch (err) {
      setResolveError(t('capabilities.resolve.failed'));
      showApiError(err, t('capabilities.resolve.failedToast'));
    } finally {
      setResolving(false);
    }
  }

  return (
    <section className="cx-card">
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('capabilities.resolve.title')}</h2>
          <p className="cx-card-sub">{t('capabilities.resolve.desc')}</p>
        </div>
      </div>
      <div className="cx-card-body">
        <div className="sys-form-stack">
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.field.capability')}</span>
            <Select
              data-testid="resolve-key"
              showSearch
              style={{ width: 320, maxWidth: '100%' }}
              value={resolveKey || undefined}
              onChange={setResolveKey}
              options={keyOptions}
              placeholder={t('capabilities.selectCapability')}
            />
          </div>
          {/* 三层配置是并列关系：>=1180 一行三列，窄屏堆叠。 */}
          <div className="sys-layer-grid">
            <div className="sys-form-row">
              <span className="sys-field-label">{t('capabilities.layer.managedJson')}</span>
              <Input.TextArea
                className="sys-code"
                data-testid="resolve-managed"
                rows={4}
                value={managedText}
                onChange={(e) => setManagedText(e.target.value)}
              />
            </div>
            <div className="sys-form-row">
              <span className="sys-field-label">{t('capabilities.layer.projectJsonEmpty')}</span>
              <Input.TextArea
                className="sys-code"
                data-testid="resolve-project"
                rows={4}
                value={projectText}
                onChange={(e) => setProjectText(e.target.value)}
              />
            </div>
            <div className="sys-form-row">
              <span className="sys-field-label">{t('capabilities.layer.privateJsonEmpty')}</span>
              <Input.TextArea
                className="sys-code"
                data-testid="resolve-private"
                rows={4}
                value={privateText}
                onChange={(e) => setPrivateText(e.target.value)}
              />
            </div>
          </div>
          <div className="sys-actions-row">
            <Button
              type="primary"
              data-testid="resolve-submit"
              loading={resolving}
              onClick={() => void runResolve()}
            >
              {t('capabilities.resolve.run')}
            </Button>
          </div>
        </div>
        {resolveError ? (
          <Alert type="error" showIcon title={resolveError} style={{ marginTop: 12 }} />
        ) : null}
        {resolveResult ? (
          <div className="sys-result" data-testid="resolve-result">
            <div className="sys-result-head">
              <Text>{t('capabilities.resolve.decisionLabel')}</Text>
              <Tag
                data-testid="resolve-decision"
                color={DECISION_COLOR[resolveResult.decision] ?? 'default'}
              >
                {decisionLabel(t, resolveResult.decision)}
              </Tag>
            </div>
            <div className="sys-form-row">
              <span className="sys-field-label">{t('capabilities.resolve.effectiveLabel')}</span>
              <pre className="sys-code-pre" data-testid="resolve-effective">
                {JSON.stringify(resolveResult.effective, null, 2)}
              </pre>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** 配置审计（dump）区：三栏表格；状态自治。 */
function CapabilityDumpCard({
  capabilities,
  listUnavailable,
}: {
  capabilities: Capability[];
  /** R9：同 CapabilityResolveCard——读失败时「请先选择」是错误指引。 */
  listUnavailable: boolean;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [dumpKey, setDumpKey] = useDefaultCapabilityKey(capabilities);
  const [dumpProjectText, setDumpProjectText] = useState('');
  const [dumpPrivateText, setDumpPrivateText] = useState('');
  const [dumpResult, setDumpResult] = useState<CapabilityDump | null>(null);
  const [dumpError, setDumpError] = useState<string | null>(null);
  const [dumping, setDumping] = useState(false);

  // 同 resolve：切换能力后清掉上一份 dump 结论，避免旧审计表挂在新选择上。
  useEffect(() => {
    setDumpResult(null);
    setDumpError(null);
  }, [dumpKey]);

  const keyOptions = capabilities.map((cap) => ({
    value: cap.key,
    label: `${cap.key} · ${cap.label}`,
  }));

  async function runDump() {
    if (!dumpKey) {
      // R9：同 CapabilityResolveCard——读失败时下拉无可选项，不能说「请先选择」。
      setDumpError(
        listUnavailable
          ? t('capabilities.keyUnavailable')
          : t('capabilities.resolve.selectFirst'),
      );
      return;
    }
    const project = parseOptionalObject(dumpProjectText, t('capabilities.layer.project'));
    const privateLayer = parseOptionalObject(dumpPrivateText, t('capabilities.layer.private'));
    if (!project.ok || !privateLayer.ok) return;
    setDumping(true);
    setDumpError(null);
    setDumpResult(null);
    try {
      setDumpResult(
        await capabilitiesApi.dump(dumpKey, {
          ...(project.value ? { projectLayer: JSON.stringify(project.value) } : {}),
          ...(privateLayer.value ? { privateLayer: JSON.stringify(privateLayer.value) } : {}),
        }),
      );
    } catch (err) {
      setDumpError(t('capabilities.dump.failed'));
      showApiError(err, t('capabilities.dump.failedToast'));
    } finally {
      setDumping(false);
    }
  }

  return (
    <section className="cx-card">
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('capabilities.dump.title')}</h2>
          <p className="cx-card-sub">{t('capabilities.dump.desc')}</p>
        </div>
      </div>
      <div className="cx-card-body">
        <div className="sys-form-stack">
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.field.capability')}</span>
            <Select
              data-testid="dump-key"
              showSearch
              style={{ width: 320, maxWidth: '100%' }}
              value={dumpKey || undefined}
              onChange={setDumpKey}
              options={keyOptions}
              placeholder={t('capabilities.selectCapability')}
            />
          </div>
          <div className="sys-layer-grid">
            <div className="sys-form-row">
              <span className="sys-field-label">{t('capabilities.layer.projectJsonEmpty')}</span>
              <Input.TextArea
                className="sys-code"
                data-testid="dump-project"
                rows={4}
                value={dumpProjectText}
                onChange={(e) => setDumpProjectText(e.target.value)}
              />
            </div>
            <div className="sys-form-row">
              <span className="sys-field-label">{t('capabilities.layer.privateJsonEmpty')}</span>
              <Input.TextArea
                className="sys-code"
                data-testid="dump-private"
                rows={4}
                value={dumpPrivateText}
                onChange={(e) => setDumpPrivateText(e.target.value)}
              />
            </div>
          </div>
          <div className="sys-actions-row">
            <Button
              type="primary"
              data-testid="dump-submit"
              loading={dumping}
              onClick={() => void runDump()}
            >
              {t('capabilities.dump.export')}
            </Button>
          </div>
        </div>
        {dumpError ? (
          <Alert type="error" showIcon title={dumpError} style={{ marginTop: 12 }} />
        ) : null}
        {dumpResult ? (
          isMobile ? (
            <CapabilitiesDumpMobileList rows={dumpResult.dump} />
          ) : (
          <Table<CapabilityDump['dump'][number]>
            data-testid="dump-table"
            style={{ marginTop: 14 }}
            rowKey="field"
            pagination={false}
            dataSource={dumpResult.dump}
            columns={[
              {
                title: t('capabilities.dump.col.field'),
                dataIndex: 'field',
                key: 'field',
                width: 160,
                render: (v: string) => <span className="sys-mono">{v}</span>,
              },
              {
                title: t('capabilities.dump.col.layers'),
                key: 'layers',
                render: (_: unknown, row: CapabilityDump['dump'][number]) => (
                  <Space orientation="vertical" size={0}>
                    {row.layers.map((layer) => (
                      <span className="sys-mono" key={layer.name} data-testid={`dump-layer-${layer.name}`}>
                        {layer.name}：{formatValue(layer.value)}
                      </span>
                    ))}
                  </Space>
                ),
              },
              {
                title: t('capabilities.dump.col.effective'),
                key: 'effective',
                render: (_: unknown, row: CapabilityDump['dump'][number]) =>
                  formatValue(row.effective),
              },
              {
                title: t('capabilities.dump.col.source'),
                dataIndex: 'source',
                key: 'source',
                width: 110,
              },
              {
                title: t('capabilities.dump.col.rule'),
                dataIndex: 'rule',
                key: 'rule',
                width: 110,
              },
            ]}
          />
          )
        ) : null}
      </div>
    </section>
  );
}

export default function CapabilitiesPage() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const admin = isAdminUser(user);
  const [form] = Form.useForm<CapabilityFormValues>();

  const {
    data: capabilities = [],
    isLoading,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['capabilities'],
    queryFn: ({ signal }) => capabilitiesApi.list(signal),
  });

  const [editing, setEditing] = useState<Capability | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  // 新建/编辑与移交各持一把在途同步锁：state/按钮 loading 挡不住同一拍内的第二次点击，
  // 与仓内 FORM-IDEM / R9 口径一致，连点只发一发请求。
  const savingRef = useRef(false);
  const transferBusyRef = useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [transferTarget, setTransferTarget] = useState<Capability | null>(null);
  const [transferOwner, setTransferOwner] = useState('');
  const [transferBacker, setTransferBacker] = useState('');

  function openTransfer(cap: Capability) {
    setTransferOwner('');
    setTransferBacker('');
    setTransferTarget(cap);
  }

  function closeTransfer() {
    setTransferTarget(null);
    setTransferOwner('');
    setTransferBacker('');
  }

  async function submitTransfer() {
    if (transferBusyRef.current) return;
    if (!transferTarget || !transferOwner.trim() || !transferBacker.trim()) return;
    transferBusyRef.current = true;
    setBusyId(transferTarget.id);
    try {
      await capabilitiesApi.transfer(transferTarget.id, {
        owner: transferOwner.trim(),
        backer: transferBacker.trim(),
      });
      message.success(t('capabilities.transfer.success'));
      closeTransfer();
      void refetch();
    } catch (err) {
      showApiError(err, t('capabilities.transfer.failed'));
    } finally {
      transferBusyRef.current = false;
      setBusyId(null);
    }
  }

  function openCreate() {
    form.setFieldsValue({
      key: '',
      kind: 'skill',
      label: '',
      description: '',
      version: '1.0.0',
      visibility: 'private',
      scopeMode: 'supervised',
      guidance: 'L2',
      sourceType: 'builtin',
      sourceRef: '',
      manifestText: '{}',
    });
    setEditing('new');
  }

  function openEdit(cap: Capability) {
    form.setFieldsValue({
      key: cap.key,
      kind: (cap.kind as CapabilityKind) ?? 'skill',
      label: cap.label,
      description: cap.description ?? '',
      version: cap.version,
      visibility: cap.visibility,
      scopeMode: cap.scope?.mode ?? 'supervised',
      guidance: cap.scope?.guidance ?? 'L2',
      sourceType: cap.source?.type ?? 'builtin',
      sourceRef: cap.source?.ref ?? '',
      manifestText: JSON.stringify(cap.manifest ?? {}, null, 2),
    });
    setEditing(cap);
  }

  async function submitForm(values: CapabilityFormValues) {
    if (savingRef.current) return;
    // 前端先挡住后端必拒的组合，避免一次注定 400 的写请求。
    if (values.scopeMode === 'managed' && values.guidance === 'L3') {
      message.error(t('capabilities.form.managedError'));
      return;
    }
    let manifest: Record<string, unknown>;
    try {
      manifest = parseJsonObject(values.manifestText, t('capabilities.form.manifestLabel'));
    } catch {
      message.error(t('capabilities.form.invalidManifest'));
      return;
    }
    const scope = { mode: values.scopeMode, guidance: values.guidance };
    const source = {
      type: values.sourceType,
      ...(values.sourceRef?.trim() ? { ref: values.sourceRef.trim() } : {}),
    };
    const payload = {
      key: values.key.trim(),
      kind: values.kind,
      label: values.label.trim(),
      ...(values.description?.trim() ? { description: values.description.trim() } : {}),
      ...(values.version?.trim() ? { version: values.version.trim() } : {}),
      visibility: values.visibility,
      scope,
      source,
      manifest,
    };
    savingRef.current = true;
    setSaving(true);
    try {
      if (editing !== null && editing !== 'new') {
        const { key: _ignored, ...changes } = payload;
        void _ignored;
        await capabilitiesApi.update(editing.id, changes);
        message.success(t('capabilities.update.success'));
      } else {
        await capabilitiesApi.create(payload);
        message.success(t('capabilities.create.success'));
      }
      setEditing(null);
      void refetch();
    } catch (err) {
      showApiError(err, t('capabilities.save.failed'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function toggleEnabled(cap: Capability) {
    setBusyId(cap.id);
    try {
      await capabilitiesApi.update(cap.id, { enabled: !cap.enabled });
      message.success(cap.enabled ? t('capabilities.toggle.disabled') : t('capabilities.toggle.enabled'));
      void refetch();
    } catch (err) {
      showApiError(err, t('capabilities.toggle.failed'));
    } finally {
      setBusyId(null);
    }
  }

  async function removeCap(cap: Capability) {
    setBusyId(cap.id);
    try {
      await capabilitiesApi.remove(cap.id);
      message.success(t('capabilities.remove.success'));
      void refetch();
    } catch (err) {
      showApiError(err, t('capabilities.remove.failed'));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div
      // `capabilities.page.title`（「中台管控 · 能力注册表」）是**定位串**而非标题：
      // 中间点在这里表达「域 · 页」的层级，适合做区域的可访问名，不适合做 h1。
      // 把它留在 aria-label 上，h1 交还给真正的页名（能力治理），一个字都不丢。
      role="region"
      aria-label={t('capabilities.page.title')}
      className="cx-page cx-list-page sys-page"
      data-testid="capabilities-page"
    >
      <PageHeader
        title={t('nav.capabilities')}
        description={t('capabilities.page.desc')}
      />

      <CapabilityTableCard
        capabilities={capabilities}
        isLoading={isLoading}
        isFetching={isFetching}
        error={error}
        admin={admin}
        busyId={busyId}
        onRefresh={() => void refetch()}
        onCreate={openCreate}
        onEdit={openEdit}
        onToggle={(cap) => void toggleEnabled(cap)}
        onRemove={(cap) => void removeCap(cap)}
        onTransfer={openTransfer}
      />

      <CapabilityFormModal
        open={editing !== null}
        isNew={editing === 'new'}
        form={form}
        saving={saving}
        onCancel={() => setEditing(null)}
        onSubmit={(v) => void submitForm(v)}
      />

      <Modal
        title={t('capabilities.transfer.title')}
        open={transferTarget !== null}
        okText={t('capabilities.submit')}
        cancelText={t('capabilities.cancel')}
        okButtonProps={{ disabled: !transferOwner.trim() || !transferBacker.trim() }}
        confirmLoading={busyId === transferTarget?.id}
        onCancel={closeTransfer}
        // onOk 返回 Promise：antd 在等待期间给确认键转圈并禁用，避免连点发出两次移交。
        onOk={() => submitTransfer()}
        data-testid="capability-transfer-modal"
      >
        <Form layout="vertical">
          <Form.Item label={t('capabilities.transfer.owner')} required>
            <Input
              data-testid="transfer-owner"
              value={transferOwner}
              onChange={(e) => setTransferOwner(e.target.value)}
              placeholder={t('capabilities.transfer.publisher')}
            />
          </Form.Item>
          <Form.Item label={t('capabilities.transfer.backer')} required>
            <Input
              data-testid="transfer-backer"
              value={transferBacker}
              onChange={(e) => setTransferBacker(e.target.value)}
              placeholder={t('capabilities.transfer.role')}
            />
          </Form.Item>
        </Form>
      </Modal>

      <CapabilityResolveCard capabilities={capabilities} listUnavailable={!!error} />
      <CapabilityDumpCard capabilities={capabilities} listUnavailable={!!error} />
    </div>
  );
}
