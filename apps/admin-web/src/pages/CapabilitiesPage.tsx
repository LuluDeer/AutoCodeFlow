// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 977 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { FormInstance } from 'antd';
import {
  Alert,
  Button,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { PlusOutlined, ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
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
import { getErrMsg, showApiError } from '../utils/error';
import { isAdminUser, useAuthStore } from '../store/auth';
import { useTranslation } from 'react-i18next';
import PageHeader from '../components/PageHeader';
import { useIsMobile } from '../hooks/useIsMobile';
import { useListTableCompact, useListTableNarrow } from './task-list/useListTableCompact';
import { buildCapabilityColumns } from './capabilities-page/columns-r30';
import {
  attestationRule,
  backerMaxRule,
  buildGovernanceFields,
  governanceCreateFields,
  governanceUpdateFields,
  ownerMaxRule,
  versionPinRule,
} from './capabilities-page/governance-r31';
import CapabilitiesMobileList from './capabilities-page/CapabilitiesMobileList';
import CapabilitiesDumpMobileList from './capabilities-page/CapabilitiesDumpMobileList';
import CapabilitiesMarketTab from './capabilities-page/CapabilitiesMarketTab';
import CapabilitiesVersionsTab from './capabilities-page/CapabilitiesVersionsTab';
import TransferDiffPreview from './capabilities-page/TransferDiffPreview';

const CapabilitySurfaceConsentModal = lazy(
  () => import('../components/capabilities/CapabilitySurfaceConsentModal'),
);

const EMPTY_SURFACE_MANIFEST: Record<string, unknown> = Object.freeze({});
import {
  DECISION_COLOR,
  decisionLabel,
  formatValue,
  guidanceOptions,
  kindOptions,
  modeOptions,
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
  pendingToggleIds: ReadonlySet<string>;
  toggleErrors: Readonly<Record<string, string>>;
  onRefresh: () => void;
  onCreate: () => void;
  onEdit: (cap: Capability) => void;
  onToggle: (cap: Capability) => void | Promise<void>;
  onRemove: (cap: Capability) => void;
  onTransfer: (cap: Capability) => void;
  onSelect?: (cap: Capability) => void;
}

/** 列表卡片：刷新 / 新建 / 错误提示 / 桌面表格或 ≤768 移动卡片列表（含 ADMIN 操作）。 */
function CapabilityTableCard({
  capabilities,
  isLoading,
  isFetching,
  error,
  admin,
  pendingToggleIds,
  toggleErrors,
  onRefresh,
  onCreate,
  onEdit,
  onToggle,
  onRemove,
  onTransfer,
  onSelect,
}: CapabilityTableCardProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  // R30：<1440 紧凑列（1024 首屏保 标识/类型/名称/启用/操作），<1024 再收类型，
  // ≥1440 恢复全列（含 R31 治理四列）。列宽合计即 scroll.x，不再写死与列宽漂移的数字。
  const isCompactTable = useListTableCompact();
  const isNarrowTable = useListTableNarrow();

  const { columns, scrollX } = buildCapabilityColumns({
    t,
    admin,
    isCompactTable,
    isNarrowTable,
    pendingToggleIds,
    toggleErrors,
    onEdit,
    onToggle,
    onRemove,
    onTransfer,
  });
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
              pendingToggleIds={pendingToggleIds}
              toggleErrors={toggleErrors}
              onEdit={onEdit}
              onToggle={onToggle}
              onRemove={onRemove}
              onTransfer={onTransfer}
            />
          ) : (
          <Table<Capability>
            data-testid="capabilities-table"
            rootClassName="cx-table-scroll"
            rowKey="id"
            loading={isLoading}
            dataSource={capabilities}
            pagination={false}
            scroll={{ x: scrollX }}
            // R9（运行时审计）：**读失败不得渲染成「一个能力都没有」**。
            // 旧实现无条件给 `capabilities.empty`，于是 GET /capabilities reject 时
            // 表体说「暂无已登记的能力」、上方 Alert 说「加载失败」——同一屏两句
            // 互相矛盾的话，而「没有」与「没读到」方向相反（前者该去登记，后者该
            // 重试）。与 SopsPage 的 `locale={loadError ? { emptyText: null } : ...}`、
            // ApplicationListPage 的 `shouldShowSkeleton(loading, loadError, ...)` 同口径：
            // 错误态由上方 Alert 唯一承担，表体不再补一句假事实。
            locale={{ emptyText: error ? null : t('capabilities.empty') }}
            onRow={onSelect ? (record) => ({ onClick: () => onSelect(record) }) : undefined}
            columns={columns}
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
        <Form.Item label={t('capabilities.field.owner')} name="owner" rules={[ownerMaxRule(t)]}>
          <Input data-testid="cap-owner" placeholder={t('capabilities.field.owner.placeholder')} />
        </Form.Item>
        <Form.Item label={t('capabilities.field.backer')} name="backer" rules={[backerMaxRule(t)]}>
          <Input data-testid="cap-backer" placeholder="role:platform-eng" />
        </Form.Item>
        <Form.Item
          label={t('capabilities.field.versionPin')}
          name="versionPin"
          rules={[versionPinRule(t)]}
        >
          <Input data-testid="cap-version-pin" placeholder="1.2.3" />
        </Form.Item>
        <Form.Item
          label={t('capabilities.field.attestation')}
          name="attestationText"
          rules={[attestationRule(t)]}
        >
          <Input.TextArea className="sys-code" data-testid="cap-attestation" rows={3} />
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

/**
 * R38 / P0-1：「治理（ADMIN）」页签本体——即拆分前的整页逻辑（表格 + 建改删移交启停
 * + resolve 试算 + dump 审计），逐字搬入页签容器，行为不变。
 *
 * 之所以只把**状态与渲染**留在组件里：页签容器需要按角色决定是否挂载治理面，
 * 而非在治理面内部再用布尔藏按钮——藏按钮不是不收窄（事件仍可触发）。
 */
function CapabilitiesGovernanceBody({
  onSelectCapability,
}: {
  onSelectCapability?: (cap: Capability) => void;
}) {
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

  const firstCap = capabilities[0] ?? null;
  useEffect(() => {
    if (firstCap && onSelectCapability) {
      onSelectCapability(firstCap);
    }
  }, [firstCap, onSelectCapability]);

  const [editing, setEditing] = useState<Capability | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  // 新建/编辑与移交各持一把在途同步锁：state/按钮 loading 挡不住同一拍内的第二次点击，
  // 与仓内 FORM-IDEM / R9 口径一致，连点只发一发请求。
  const savingRef = useRef(false);
  const transferBusyRef = useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // R33：启停逐行在途（同步 ref 防同拍连点）+ 最近一次失败原因（行内持续可见到下一次重试）。
  const pendingToggleIdsRef = useRef<Set<string>>(new Set());
  const [pendingToggleIds, setPendingToggleIds] = useState<ReadonlySet<string>>(() => new Set());
  const [toggleErrors, setToggleErrors] = useState<Record<string, string>>({});
  const [transferTarget, setTransferTarget] = useState<Capability | null>(null);
  const [transferOwner, setTransferOwner] = useState('');
  const [transferBacker, setTransferBacker] = useState('');

  function openTransfer(cap: Capability) {
    onSelectCapability?.(cap);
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
      owner: '',
      backer: '',
      versionPin: '',
      attestationText: '',
    });
    setEditing('new');
  }

  function openEdit(cap: Capability) {
    onSelectCapability?.(cap);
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
      owner: cap.owner ?? '',
      backer: cap.backer ?? '',
      versionPin: cap.versionPin ?? '',
      attestationText: cap.attestation ? JSON.stringify(cap.attestation, null, 2) : '',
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
    const gov = buildGovernanceFields(values);
    if (!gov.ok) {
      message.error(t(gov.messageKey));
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
      ...governanceCreateFields(gov.fields),
    };
    savingRef.current = true;
    setSaving(true);
    try {
      if (editing !== null && editing !== 'new') {
        const { key: _ignored, ...changes } = payload;
        void _ignored;
        await capabilitiesApi.update(editing.id, {
          ...changes,
          ...governanceUpdateFields(gov.fields),
        });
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
    if (pendingToggleIdsRef.current.has(cap.id)) return;
    pendingToggleIdsRef.current.add(cap.id);
    setPendingToggleIds(new Set(pendingToggleIdsRef.current));
    setToggleErrors((prev) => {
      if (prev[cap.id] === undefined) return prev;
      const next = { ...prev };
      delete next[cap.id];
      return next;
    });
    try {
      // 不乐观改状态：先等后端 PATCH 成功，再提示并按服务端列表刷新。
      await capabilitiesApi.update(cap.id, { enabled: !cap.enabled });
      message.success(cap.enabled ? t('capabilities.toggle.disabled') : t('capabilities.toggle.enabled'));
      void refetch();
    } catch (err) {
      showApiError(err, t('capabilities.toggle.failed'));
      setToggleErrors((prev) => ({
        ...prev,
        [cap.id]: getErrMsg(err, t('capabilities.toggle.failed')),
      }));
    } finally {
      pendingToggleIdsRef.current.delete(cap.id);
      setPendingToggleIds(new Set(pendingToggleIdsRef.current));
    }
  }

  async function removeCap(cap: Capability) {
    try {
      await capabilitiesApi.remove(cap.id);
      message.success(t('capabilities.remove.success'));
      void refetch();
    } catch (err) {
      showApiError(err, t('capabilities.remove.failed'));
    }
  }

  return (
    <>
      <CapabilityTableCard
        capabilities={capabilities}
        isLoading={isLoading}
        isFetching={isFetching}
        error={error}
        admin={admin}
        pendingToggleIds={pendingToggleIds}
        toggleErrors={toggleErrors}
        onRefresh={() => void refetch()}
        onCreate={openCreate}
        onEdit={openEdit}
        onToggle={toggleEnabled}
        onRemove={(cap) => void removeCap(cap)}
        onTransfer={openTransfer}
        onSelect={onSelectCapability}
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
        {transferTarget ? (
          <TransferDiffPreview
            target={transferTarget}
            owner={transferOwner}
            backer={transferBacker}
          />
        ) : null}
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
    </>
  );
}

/**
 * R38 / P0-1：能力页 = **市场（浏览）** + **版本** + **治理（ADMIN）** 页签。
 *
 * - 市场（浏览）：所有登录主体都能进；服务端按可见性收窄 + 过滤 + 分页，**没有**
 *   ADMIN 操作列（见 capabilities-page/CapabilitiesMarketTab.tsx）。
 * - 版本（R39）：读历史版本（版本号 / 内容指纹 / 发布人 / 状态），写动作只有 ADMIN
 *   看得见——发布、撤下、回滚（见 capabilities-page/CapabilitiesVersionsTab.tsx）。
 * - 治理（ADMIN）：仅 ADMIN 存在的页签，内容是拆分前的整页（表格 + 治理四列 +
 *   建/改/删/移交/启停 + resolve 试算 + dump 审计）。
 *
 * 缺省页签按角色推导而不写死：ADMIN 落在治理（其本职工作，也是拆分前的默认视图），
 * 非 ADMIN 落在市场。用「未点击时按角色推导」而不是 useState 初值，是因为
 * 角色要等登录态就绪后才确定，初值会把当时的 undefined 固化下来。
 */
export default function CapabilitiesPage() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const admin = isAdminUser(user);
  const [pickedTab, setPickedTab] = useState<string | null>(null);
  const [selectedCapability, setSelectedCapability] = useState<Capability | null>(null);
  const [surfaceTarget, setSurfaceTarget] = useState<Capability | null>(null);
  const [surfaceConsentOpen, setSurfaceConsentOpen] = useState(false);

  const handleSelectCapability = useCallback((cap: Capability) => {
    setSelectedCapability((prev) => (prev?.id === cap.id ? prev : cap));
  }, []);

  const handleInspectSurface = useCallback((cap?: Capability | null) => {
    if (cap) {
      setSelectedCapability(cap);
      setSurfaceTarget(cap);
    } else {
      setSurfaceTarget(null);
    }
    setSurfaceConsentOpen(true);
  }, []);

  // R39：版本页签对**所有登录主体**开放（读历史版本不是管理动作）；写按钮在页签内部
  // 按角色隐藏，所以这里不再按 admin 增删整个页签。
  const tabKeys = admin ? ['market', 'versions', 'governance'] : ['market', 'versions'];
  const activeTab =
    pickedTab !== null && tabKeys.includes(pickedTab)
      ? pickedTab
      : admin
        ? 'governance'
        : 'market';

  const tabItems = [
    {
      key: 'market',
      label: t('capabilities.tab.market'),
      children: (
        <CapabilitiesMarketTab
          onSelectCapability={handleSelectCapability}
          onInspectSurface={handleInspectSurface}
        />
      ),
    },
    {
      key: 'versions',
      label: t('capabilities.tab.versions'),
      children: (
        <CapabilitiesVersionsTab
          onSelectCapability={handleSelectCapability}
          onInspectSurface={handleInspectSurface}
        />
      ),
    },
    ...(admin
      ? [
          {
            key: 'governance',
            label: t('capabilities.tab.governance'),
            children: (
              <CapabilitiesGovernanceBody onSelectCapability={handleSelectCapability} />
            ),
          },
        ]
      : []),
  ];

  const activeSurfaceCap = surfaceTarget ?? selectedCapability;
  const hasSurfaceManifest = Boolean(
    activeSurfaceCap?.manifest && Object.keys(activeSurfaceCap.manifest).length > 0,
  );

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
        extra={
          <Button
            icon={<SafetyCertificateOutlined aria-hidden />}
            data-testid="capabilities-surface-consent-btn"
            onClick={() => handleInspectSurface()}
          >
            {t('capabilities.surfaceConsent.btn')}
          </Button>
        }
      />
      <Tabs
        className="cx-res-tabs"
        activeKey={activeTab}
        onChange={setPickedTab}
        items={tabItems}
      />
      {surfaceConsentOpen ? (
        <Suspense fallback={null}>
          <CapabilitySurfaceConsentModal
            open
            capabilityKey={activeSurfaceCap?.key}
            capabilityName={activeSurfaceCap?.label}
            currentVersion={activeSurfaceCap?.version}
            previousManifest={hasSurfaceManifest ? EMPTY_SURFACE_MANIFEST : undefined}
            nextManifest={hasSurfaceManifest ? activeSurfaceCap?.manifest : undefined}
            allowAdminCriticalOverride={admin}
            onCancel={() => {
              setSurfaceConsentOpen(false);
              setSurfaceTarget(null);
            }}
            onConfirm={() => {
              setSurfaceConsentOpen(false);
              setSurfaceTarget(null);
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
