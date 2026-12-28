// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1558 > 900、EmployeeEnvBindingsPanel@L441 函数体 1223 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HTMLAttributes } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { TableProps } from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SettingOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_PLAIN_VALUE_LENGTH,
  UUID_PATTERN,
  detectPlainConfigSecretHint,
  employeeEnvBindingsApi,
  isBindableCredentialActive,
  isBindingEffective,
  validateEnvKeyInput,
  type BindableCredentialOption,
  type CredentialRefStatus,
  type EmployeeCredentialKind,
  type EmployeeEnvBinding,
  type EmployeeEnvValueKind,
  type EnvKeyValidationIssue,
} from '../../api/employeeEnvBindings';
import LoadingState from '../../components/LoadingState';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import '../../i18n';

const { Text } = Typography;

const MONO_FONT =
  "'Fira Code', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

export interface EmployeeEnvBindingsPanelProps {
  /** 目标数字员工 ID（`employee_env_bindings.employee_id`）。 */
  employeeId: string;
  /** 可选只读态（例如员工已归档时禁用新增/编辑/删除/开关）。 */
  readOnly?: boolean;
}

// ─── 内置中英双语词典（自适应全局 i18n.language，不侵入共享 locale 文件）──────

const ZH_TEXT = {
  panelTitle: '受控环境变量与凭据引用',
  securityNoticeTitle: '受控环境注入与凭据隔离说明',
  securityNoticeDesc:
    '凭据引用仅保存凭据 ID 与安全元数据，绝不落明文密钥；撤销凭据后员工下一轮运行将自动跳过该变量并留审计记录。普通配置请使用「明文配置」，系统会自动拦截疑似密钥写入。',
  invalidBannerTitle: '检测到 {{count}} 个已启用的凭据引用当前处于失效状态',
  invalidBannerDesc:
    '对应凭据已被撤销、过期、刷新失败或缺失，员工下一轮运行时会自动跳过并记录审计。请编辑绑定以更换有效凭据，或删除不再使用的绑定。',
  totalCount: '共 {{count}} 项',
  effectiveCount: '生效 {{count}} 项',
  plainCount: '明文配置 {{count}}',
  credCount: '凭据引用 {{count}}',
  searchPlaceholder: '搜索键名、说明或凭据名称…',
  filterAll: '全部类型',
  kindPlain: '明文配置',
  kindCredRef: '凭据引用',
  refresh: '刷新',
  addBinding: '新增变量绑定',
  addFirstBinding: '新增第一个变量绑定',
  emptyTitle: '尚未配置受控环境变量或凭据引用',
  emptyHint:
    '可为数字员工绑定业务系统地址、项目键等非敏感配置，或通过安全凭据引用注入认证凭据。',
  filteredEmpty: '当前筛选条件下没有匹配的环境变量绑定',
  resetFilters: '清空筛选',
  loadErrorTitle: '加载受控环境变量失败',

  // 表格列头
  colEnvKey: '变量键名',
  colType: '类型',
  colSafeValue: '安全值 / 凭据视图',
  colDescription: '说明',
  colEnabled: '启用',
  colUpdatedAt: '更新时间',
  colActions: '操作',

  // 运行态与凭据状态
  runtimeDisabled: '已停用',
  runtimeWillSkip: '下轮运行将跳过',
  credUnnamed: '未命名凭据',
  credMissingLabel: '凭据已缺失',
  credStatusValid: '有效',
  credStatusRevoked: '已撤销',
  credStatusExpired: '已过期',
  credStatusRefreshFailed: '刷新失败',
  credStatusMissing: '已缺失',
  credKindOauth2: 'OAuth 2.0',
  credKindApiKey: 'API Key',
  credKindBasic: 'Basic 认证',
  credExpiresAt: '到期：{{time}}',
  credRevokedAt: '撤销于：{{time}}',
  credNoSecretTooltip: '仅展示凭据引用元数据，绝不返回或存储明文密钥',
  credRefCode: '引用标识：{{ref}}',

  // 行内操作与反馈
  edit: '编辑',
  delete: '删除',
  deleteConfirmTitle: '确认删除变量绑定 {{envKey}}？',
  deleteConfirmDesc: '删除后该数字员工后续运行将不再注入此变量，操作将记录审计日志。',
  deleteOk: '确认删除',
  cancel: '取消',
  toggleOnSuccess: '已启用 {{envKey}}',
  toggleOffSuccess: '已停用 {{envKey}}',
  toggleFail: '更新启用状态失败',
  toggleDisabledInvalidCred:
    '关联凭据已失效，无法直接切换启用状态；请点击「编辑」更换有效凭据或删除该绑定。',
  deleteSuccess: '已删除变量绑定 {{envKey}}',
  deleteFail: '删除变量绑定失败',

  // 弹窗表单
  modalCreateTitle: '新增环境变量绑定',
  modalEditTitle: '编辑环境变量绑定：{{envKey}}',
  saveCreate: '保存绑定',
  saveEdit: '保存修改',
  saveCreateSuccess: '已绑定环境变量 {{envKey}}',
  saveEditSuccess: '已更新环境变量 {{envKey}}',
  saveFail: '保存环境变量绑定失败',
  fieldEnvKey: '环境变量键名',
  fieldEnvKeyPlaceholder: '例如：ERP_API_BASE_URL',
  fieldEnvKeyHelp:
    '必须为大写字母开头，仅含大写字母、数字与下划线（2–64 位）；系统与平台保留变量（如 PATH、LD_*、NODE_*、ACF_*）不可覆盖。',
  fieldEnvKeyImmutable: '变量键名创建后不可修改；如需更名请删除后重新创建。',
  fieldValueKind: '绑定类型',
  fieldPlainValue: '非敏感配置值',
  fieldPlainValuePlaceholder: '例如：https://erp.example.com/api/v1 或 PROD-CN-EAST',
  plainWarningTitle: '禁止在明文配置中填写密钥、Token 或密码',
  plainWarningDesc:
    '明文配置仅用于业务端点、区服、项目键等非敏感参数。疑似密钥或敏感键名会被系统拦截，请使用「凭据引用」隔离注入。',
  switchToCredRefBtn: '切换为凭据引用',
  credInfoTitle:
    '仅绑定凭据引用 ID，不存储明文密钥；当关联凭据被撤销或过期时，下一轮运行会自动跳过并记录审计。',
  fieldCredential: '关联用户凭据',
  credModeSelect: '从凭据库选择',
  credModeManual: '手动输入凭据 ID',
  credRefreshList: '刷新凭据列表',
  credSelectPlaceholder: '按名称或提供方搜索并选择有效凭据…',
  credManualPlaceholder: '输入目标用户凭据 UUID，例如 00000000-0000-0000-0000-000000000000',
  credSelectEmptyHint:
    '当前账号凭据库中暂无可用的有效凭据。可先在「我的凭据」创建，或切换为「手动输入凭据 ID」。',
  credLoadFailedHint:
    '未能加载个人凭据下拉列表，您仍可直接切换「手动输入凭据 ID」完成绑定。',
  credSwitchManualLink: '改为手动输入 ID',
  credSelectedPreview: '已选凭据元数据',
  credManualExternalHint:
    '未在当前账号凭据列表中找到该 ID（可能归属其他用户），保存时将由服务端校验权限与有效性。',
  fieldDescription: '用途说明',
  fieldDescriptionPlaceholder:
    '简述该变量的业务用途（将用于界面展示与员工运行时安全摘要，最多 240 字）',
  fieldEnabled: '启用该绑定',
  fieldEnabledHint: '停用后保留配置记录，但数字员工运行时不会注入该变量。',

  // 校验提示
  errKeyRequired: '请输入环境变量键名',
  errKeyFormat:
    '格式无效：需以大写英文字母开头，仅允许大写字母、数字和下划线（长度 2–64），例如 ERP_API_BASE_URL',
  errKeyForbidden: '「{{key}}」属于系统或平台保留变量，禁止覆盖',
  errKeyForbiddenPrefix: '不允许使用保留前缀「{{prefix}}」',
  errPlainRequired: '请输入非敏感配置值',
  errPlainNoNewline: '配置值不能包含换行符或空字符',
  errPlainTooLong: '配置值长度不能超过 {{max}} 个字符',
  errPlainSecretKey:
    '该键名指向敏感凭据，请切换至「凭据引用」而非明文配置',
  errPlainSecretValue:
    '检测到疑似密钥或令牌特征，禁止写入明文配置，请先存入凭据库再选择「凭据引用」',
  errCredIdRequired: '请选择有效凭据或输入凭据 UUID',
  errCredIdUuid: '凭据 ID 必须为合法 UUID 格式',
  errDescTooLong: '用途说明不能超过 {{max}} 个字符',
} as const;

type MessageKey = keyof typeof ZH_TEXT;

const EN_TEXT: Record<MessageKey, string> = {
  panelTitle: 'Controlled Environment & Credential Bindings',
  securityNoticeTitle: 'Controlled Injection & Credential Isolation',
  securityNoticeDesc:
    'Credential references store only credential IDs and metadata—never plaintext secrets. Once a credential is revoked or expired, the employee automatically skips it on the next run with an audit entry. Use Plain Config only for non-sensitive parameters; suspected secrets are blocked automatically.',
  invalidBannerTitle:
    '{{count}} enabled credential reference(s) are currently invalid',
  invalidBannerDesc:
    'The referenced credential is revoked, expired, refresh-failed, or missing. Next employee runs will automatically skip it and record an audit event. Edit the binding to choose an active credential or remove it.',
  totalCount: '{{count}} total',
  effectiveCount: '{{count}} effective',
  plainCount: 'Plain {{count}}',
  credCount: 'Credential {{count}}',
  searchPlaceholder: 'Search env key, description, or credential…',
  filterAll: 'All Types',
  kindPlain: 'Plain Config',
  kindCredRef: 'Credential Ref',
  refresh: 'Refresh',
  addBinding: 'Add Binding',
  addFirstBinding: 'Add First Binding',
  emptyTitle: 'No controlled environment variables or credential bindings yet',
  emptyHint:
    'Bind non-sensitive configuration such as service endpoints or project keys, or inject authentication safely via credential references.',
  filteredEmpty: 'No environment bindings match the current filter',
  resetFilters: 'Reset Filters',
  loadErrorTitle: 'Failed to load environment bindings',

  // Table columns
  colEnvKey: 'Env Key',
  colType: 'Type',
  colSafeValue: 'Safe Value / Credential View',
  colDescription: 'Description',
  colEnabled: 'Enabled',
  colUpdatedAt: 'Updated',
  colActions: 'Actions',

  // Runtime & credential status
  runtimeDisabled: 'Disabled',
  runtimeWillSkip: 'Skipped on next run',
  credUnnamed: 'Unnamed credential',
  credMissingLabel: 'Credential missing',
  credStatusValid: 'Valid',
  credStatusRevoked: 'Revoked',
  credStatusExpired: 'Expired',
  credStatusRefreshFailed: 'Refresh Failed',
  credStatusMissing: 'Missing',
  credKindOauth2: 'OAuth 2.0',
  credKindApiKey: 'API Key',
  credKindBasic: 'Basic Auth',
  credExpiresAt: 'Expires: {{time}}',
  credRevokedAt: 'Revoked: {{time}}',
  credNoSecretTooltip:
    'Displays credential metadata only; plaintext secrets are never stored or returned',
  credRefCode: 'Reference: {{ref}}',

  // Row actions & feedback
  edit: 'Edit',
  delete: 'Delete',
  deleteConfirmTitle: 'Delete environment binding {{envKey}}?',
  deleteConfirmDesc:
    'Future runs for this digital employee will stop receiving this variable, and the removal will be audited.',
  deleteOk: 'Delete',
  cancel: 'Cancel',
  toggleOnSuccess: 'Enabled {{envKey}}',
  toggleOffSuccess: 'Disabled {{envKey}}',
  toggleFail: 'Failed to update binding state',
  toggleDisabledInvalidCred:
    'Referenced credential is invalid and cannot be toggled directly. Edit to bind an active credential or remove this entry.',
  deleteSuccess: 'Removed environment binding {{envKey}}',
  deleteFail: 'Failed to delete environment binding',

  // Modal form
  modalCreateTitle: 'Add Environment Binding',
  modalEditTitle: 'Edit Environment Binding: {{envKey}}',
  saveCreate: 'Save Binding',
  saveEdit: 'Save Changes',
  saveCreateSuccess: 'Bound environment variable {{envKey}}',
  saveEditSuccess: 'Updated environment variable {{envKey}}',
  saveFail: 'Failed to save environment binding',
  fieldEnvKey: 'Environment Key',
  fieldEnvKeyPlaceholder: 'e.g. ERP_API_BASE_URL',
  fieldEnvKeyHelp:
    'Must start with an uppercase ASCII letter and contain only A–Z, 0–9, and underscores (2–64 chars). Reserved system/platform keys (PATH, LD_*, NODE_*, ACF_*, etc.) are blocked.',
  fieldEnvKeyImmutable:
    'Environment key cannot be renamed after creation. Delete and recreate to change the key.',
  fieldValueKind: 'Binding Type',
  fieldPlainValue: 'Non-sensitive Value',
  fieldPlainValuePlaceholder:
    'e.g. https://erp.example.com/api/v1 or PROD-CN-EAST',
  plainWarningTitle: 'Do not enter API keys, tokens, or passwords here',
  plainWarningDesc:
    'Plain Config is strictly for non-sensitive settings (endpoints, regions, project keys). Suspected secrets or secret-like key names are blocked—switch to Credential Ref instead.',
  switchToCredRefBtn: 'Switch to Credential Ref',
  credInfoTitle:
    'Stores only the credential reference ID—never plaintext secrets. If revoked or expired, subsequent runs automatically skip it with an audit trail.',
  fieldCredential: 'Referenced User Credential',
  credModeSelect: 'Select Credential',
  credModeManual: 'Enter Credential ID',
  credRefreshList: 'Reload credentials',
  credSelectPlaceholder: 'Search by label or provider to pick an active credential…',
  credManualPlaceholder:
    'Enter target credential UUID, e.g. 00000000-0000-0000-0000-000000000000',
  credSelectEmptyHint:
    'No active credentials found in your personal vault. Create one in My Credentials or switch to "Enter Credential ID".',
  credLoadFailedHint:
    'Could not load your credential list. You can still switch to "Enter Credential ID" to bind directly.',
  credSwitchManualLink: 'Enter ID manually',
  credSelectedPreview: 'Selected Credential Metadata',
  credManualExternalHint:
    'Not found in your personal credentials list (it may belong to another user). The server will verify access and validity upon saving.',
  fieldDescription: 'Description',
  fieldDescriptionPlaceholder:
    'Briefly explain what this variable is used for (shown in UI and safe runtime prompt summary, max 240 chars)',
  fieldEnabled: 'Enable binding',
  fieldEnabledHint:
    'When disabled, the binding is kept for reference but will not be injected at runtime.',

  // Validation messages
  errKeyRequired: 'Environment key is required',
  errKeyFormat:
    'Invalid format: must start with A–Z and use only uppercase letters, digits, and underscores (2–64 chars), e.g. ERP_API_BASE_URL',
  errKeyForbidden: '"{{key}}" is a protected system or platform variable and cannot be overridden',
  errKeyForbiddenPrefix: 'Reserved prefix "{{prefix}}" is not allowed',
  errPlainRequired: 'Please enter a non-sensitive configuration value',
  errPlainNoNewline: 'Configuration value cannot contain line breaks or NUL bytes',
  errPlainTooLong: 'Configuration value cannot exceed {{max}} characters',
  errPlainSecretKey:
    'This key name refers to a secret credential. Switch to "Credential Ref" instead of Plain Config.',
  errPlainSecretValue:
    'Value matches a suspected secret/token pattern and cannot be saved in Plain Config. Store it as a credential and use "Credential Ref".',
  errCredIdRequired: 'Please select an active credential or enter a credential UUID',
  errCredIdUuid: 'Credential ID must be a valid UUID',
  errDescTooLong: 'Description cannot exceed {{max}} characters',
};

function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const val = params[key];
    return val !== undefined ? String(val) : `{{${key}}}`;
  });
}

type TextFn = (key: MessageKey, params?: Record<string, string | number>) => string;

function useEnvBindingsText(): { isZh: boolean; tx: TextFn } {
  const { i18n } = useTranslation();
  const isZh = (i18n.language || 'zh').toLowerCase().startsWith('zh');
  const tx = useCallback<TextFn>(
    (key, params) => {
      const dict = isZh ? ZH_TEXT : EN_TEXT;
      return interpolate(dict[key], params);
    },
    [isZh],
  );
  return { isZh, tx };
}

// ─── 内部展示与校验辅助函数（不导出，保持 react-refresh 边界洁净）──────────────

function credentialStatusLabel(status: CredentialRefStatus, tx: TextFn): string {
  switch (status) {
    case 'active':
      return tx('credStatusValid');
    case 'revoked':
      return tx('credStatusRevoked');
    case 'expired':
      return tx('credStatusExpired');
    case 'refresh_failed':
      return tx('credStatusRefreshFailed');
    case 'missing':
      return tx('credStatusMissing');
    default:
      return status;
  }
}

function credentialKindLabel(
  kind: EmployeeCredentialKind | null | undefined,
  tx: TextFn,
): string | null {
  switch (kind) {
    case 'oauth2':
      return tx('credKindOauth2');
    case 'api_key':
      return tx('credKindApiKey');
    case 'basic':
      return tx('credKindBasic');
    default:
      return null;
  }
}

function deriveOptionStatus(cred: BindableCredentialOption): CredentialRefStatus {
  if (cred.revokedAt !== null) return 'revoked';
  if (cred.refreshState === 'failed') return 'refresh_failed';
  if (cred.expired) return 'expired';
  return 'active';
}

function formatKeyValidationIssue(
  issue: EnvKeyValidationIssue,
  tx: TextFn,
): string {
  switch (issue.code) {
    case 'required':
      return tx('errKeyRequired');
    case 'format':
      return tx('errKeyFormat');
    case 'forbidden_key':
      return tx('errKeyForbidden', { key: issue.key });
    case 'forbidden_prefix':
      return tx('errKeyForbiddenPrefix', { prefix: issue.prefix });
  }
}

interface BindingFormValues {
  envKey: string;
  valueKind: EmployeeEnvValueKind;
  plainValue?: string;
  credentialId?: string;
  description?: string;
  enabled: boolean;
}

type CredentialInputMode = 'select' | 'manual';

// ─── 主组件：数字员工受控环境变量与凭据引用绑定面板 ──────────────────────────

export function EmployeeEnvBindingsPanel({
  employeeId,
  readOnly = false,
}: EmployeeEnvBindingsPanelProps): React.JSX.Element {
  const { tx } = useEnvBindingsText();
  const { token } = theme.useToken();
  const listRaceGuard = useRaceGuard();
  const credsRaceGuard = useRaceGuard();
  const listAbortRef = useRef<AbortController | null>(null);
  const credsAbortRef = useRef<AbortController | null>(null);

  const [items, setItems] = useState<EmployeeEnvBinding[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  // 列表过滤
  const [searchText, setSearchText] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | EmployeeEnvValueKind>('all');

  // 行级操作态
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);

  // 新增/编辑弹窗状态
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<EmployeeEnvBinding | null>(null);
  const [saving, setSaving] = useState(false);
  const [credMode, setCredMode] = useState<CredentialInputMode>('select');
  const [form] = Form.useForm<BindingFormValues>();

  // 个人凭据库下拉选项（用于 credential_ref 选择）
  const [myCredentials, setMyCredentials] = useState<BindableCredentialOption[]>([]);
  const [credsLoading, setCredsLoading] = useState(false);
  const [credsLoaded, setCredsLoaded] = useState(false);
  const [credsError, setCredsError] = useState(false);

  const watchedValueKind = Form.useWatch('valueKind', form) ?? 'plain_config';
  const watchedEnvKey = Form.useWatch('envKey', form) ?? '';
  const watchedPlainValue = Form.useWatch('plainValue', form) ?? '';
  const watchedCredentialId = Form.useWatch('credentialId', form) ?? '';

  const fetchBindings = useCallback(async () => {
    if (!employeeId) return;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = listRaceGuard.next();

    setLoading(true);
    setLoadError(null);
    try {
      const res = await employeeEnvBindingsApi.list(employeeId, controller.signal);
      if (!listRaceGuard.isLatest(seq)) return;
      setItems(Array.isArray(res?.items) ? res.items : []);
      setHasLoadedOnce(true);
    } catch (err: unknown) {
      if (controller.signal.aborted || !listRaceGuard.isLatest(seq)) return;
      setLoadError(err);
    } finally {
      if (listRaceGuard.isLatest(seq)) {
        setLoading(false);
      }
    }
  }, [employeeId, listRaceGuard]);

  const fetchMyCredentials = useCallback(async () => {
    credsAbortRef.current?.abort();
    const controller = new AbortController();
    credsAbortRef.current = controller;
    const seq = credsRaceGuard.next();

    setCredsLoading(true);
    setCredsError(false);
    try {
      const list = await employeeEnvBindingsApi.listMyCredentials(controller.signal);
      if (!credsRaceGuard.isLatest(seq)) return;
      setMyCredentials(list);
      setCredsLoaded(true);
    } catch {
      if (controller.signal.aborted || !credsRaceGuard.isLatest(seq)) return;
      setCredsError(true);
      setCredsLoaded(true);
    } finally {
      if (credsRaceGuard.isLatest(seq)) {
        setCredsLoading(false);
      }
    }
  }, [credsRaceGuard]);

  useEffect(() => {
    setHasLoadedOnce(false);
    setItems([]);
    setLoadError(null);
    setSearchText('');
    setKindFilter('all');
    void fetchBindings();
    return () => {
      listAbortRef.current?.abort();
      credsAbortRef.current?.abort();
    };
  }, [employeeId, fetchBindings]);

  // 弹窗打开且选择凭据引用时懒加载个人凭据列表（避免不操作时多发请求）
  useEffect(() => {
    if (modalOpen && watchedValueKind === 'credential_ref' && !credsLoaded && !credsLoading) {
      void fetchMyCredentials();
    }
  }, [modalOpen, watchedValueKind, credsLoaded, credsLoading, fetchMyCredentials]);

  // 统计摘要
  const stats = useMemo(() => {
    let plain = 0;
    let cred = 0;
    let effective = 0;
    let enabledInvalidCred = 0;
    for (const row of items) {
      if (row.valueKind === 'plain_config') {
        plain += 1;
      } else {
        cred += 1;
        if (row.enabled && !row.credential?.valid) {
          enabledInvalidCred += 1;
        }
      }
      if (isBindingEffective(row)) {
        effective += 1;
      }
    }
    return {
      total: items.length,
      plain,
      cred,
      effective,
      enabledInvalidCred,
    };
  }, [items]);

  // 搜索与类型筛选
  const filteredItems = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return items.filter((row) => {
      if (kindFilter !== 'all' && row.valueKind !== kindFilter) return false;
      if (!q) return true;
      const haystack = [
        row.envKey,
        row.description ?? '',
        row.valueKind === 'plain_config' ? (row.plainValue ?? '') : '',
        row.credential?.label ?? '',
        row.credential?.providerKey ?? '',
        row.credential?.id ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, searchText, kindFilter]);

  const activeCredentialsCount = useMemo(
    () => myCredentials.filter(isBindableCredentialActive).length,
    [myCredentials],
  );

  // 排序后的凭据下拉选项：有效凭据优先，失效凭据置灰不可选
  const credentialSelectOptions = useMemo(() => {
    const sorted = [...myCredentials].sort((a, b) => {
      const aActive = isBindableCredentialActive(a) ? 0 : 1;
      const bActive = isBindableCredentialActive(b) ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return a.label.localeCompare(b.label);
    });
    return sorted.map((cred) => {
      const status = deriveOptionStatus(cred);
      const active = status === 'active';
      const kindText = credentialKindLabel(cred.kind, tx);
      return {
        value: cred.id,
        disabled: !active,
        searchText: `${cred.label} ${cred.providerKey} ${cred.id} ${cred.kind}`.toLowerCase(),
        label: (
          <Space size={6} wrap style={{ maxWidth: '100%' }}>
            <Badge status={active ? 'success' : 'error'} />
            <Text strong={active} type={active ? undefined : 'secondary'}>
              {cred.label}
            </Text>
            <Tag style={{ marginInlineEnd: 0 }}>{cred.providerKey}</Tag>
            {kindText && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {kindText}
              </Text>
            )}
            <Tag style={{ marginInlineEnd: 0, fontFamily: MONO_FONT }}>
              {`v${cred.version}`}
            </Tag>
            {!active && (
              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                {credentialStatusLabel(status, tx)}
              </Tag>
            )}
          </Space>
        ),
      };
    });
  }, [myCredentials, tx]);

  // 当前表单选中的凭据安全元数据预览（仅展示元数据，绝无明文）
  const selectedCredentialPreview = useMemo(() => {
    const id = watchedCredentialId.trim();
    if (!id) return null;
    const fromMine = myCredentials.find((c) => c.id === id);
    if (fromMine) {
      const status = deriveOptionStatus(fromMine);
      return {
        id: fromMine.id,
        label: fromMine.label,
        providerKey: fromMine.providerKey,
        kind: fromMine.kind,
        version: fromMine.version,
        status,
        valid: status === 'active',
        expiresAt: fromMine.expiresAt,
      };
    }
    if (editingRow?.credential && editingRow.credential.id === id) { // constant-time-exempt: 环境绑定凭据行 id 标识符比较，非凭据值
      return {
        id: editingRow.credential.id,
        label: editingRow.credential.label ?? tx('credUnnamed'),
        providerKey: editingRow.credential.providerKey,
        kind: editingRow.credential.kind,
        version: editingRow.credential.version,
        status: editingRow.credential.status,
        valid: editingRow.credential.valid,
        expiresAt: editingRow.credential.expiresAt,
      };
    }
    return null;
  }, [watchedCredentialId, myCredentials, editingRow, tx]);

  const plainSecretHint = useMemo(() => {
    if (watchedValueKind !== 'plain_config') return null;
    return detectPlainConfigSecretHint(watchedEnvKey, watchedPlainValue);
  }, [watchedValueKind, watchedEnvKey, watchedPlainValue]);

  const openCreateModal = useCallback(() => {
    setEditingRow(null);
    setCredMode('select');
    form.resetFields();
    form.setFieldsValue({
      envKey: '',
      valueKind: 'plain_config',
      plainValue: '',
      credentialId: undefined,
      description: '',
      enabled: true,
    });
    setModalOpen(true);
  }, [form]);

  const openEditModal = useCallback(
    (row: EmployeeEnvBinding) => {
      setEditingRow(row);
      const currentCredId = row.credentialId ?? row.credential?.id ?? undefined;
      const knownInMine =
        currentCredId !== undefined &&
        myCredentials.some((c) => c.id === currentCredId);
      // 若编辑已有凭据引用且该 ID 不在本人列表中（或尚未加载且关联凭据失效），仍保留可见 ID
      if (row.valueKind === 'credential_ref' && currentCredId && credsLoaded && !knownInMine) {
        setCredMode('manual');
      } else {
        setCredMode('select');
      }
      form.resetFields();
      form.setFieldsValue({
        envKey: row.envKey,
        valueKind: row.valueKind,
        plainValue: row.valueKind === 'plain_config' ? (row.plainValue ?? '') : '',
        credentialId: row.valueKind === 'credential_ref' ? currentCredId : undefined,
        description: row.description ?? '',
        enabled: row.enabled,
      });
      setModalOpen(true);
    },
    [form, myCredentials, credsLoaded],
  );

  // 编辑既有凭据引用且凭据列表异步加载完毕后，若目标 ID 不在本人凭据库里，自动切到手动 ID 模式以保证原值可读可改
  useEffect(() => {
    if (
      modalOpen &&
      editingRow?.valueKind === 'credential_ref' &&
      credsLoaded &&
      credMode === 'select'
    ) {
      const currentId = (form.getFieldValue('credentialId') as string | undefined)?.trim();
      if (currentId && !myCredentials.some((c) => c.id === currentId)) {
        setCredMode('manual');
      }
    }
  }, [modalOpen, editingRow, credsLoaded, credMode, myCredentials, form]);

  const handleCloseModal = useCallback(() => {
    if (saving) return;
    setModalOpen(false);
    setEditingRow(null);
  }, [saving]);

  const handleSwitchToCredentialRef = useCallback(() => {
    form.setFieldsValue({
      valueKind: 'credential_ref',
      plainValue: '',
    });
    form.setFields([{ name: 'plainValue', errors: [] }]);
  }, [form]);

  const handleSubmitModal = useCallback(async () => {
    let values: BindingFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const envKey = (editingRow ? editingRow.envKey : values.envKey).trim();
    const description = values.description?.trim() ? values.description.trim() : null;
    const enabled = values.enabled ?? true;

    setSaving(true);
    try {
      await employeeEnvBindingsApi.upsert(employeeId, envKey, {
        valueKind: values.valueKind,
        ...(values.valueKind === 'plain_config'
          ? { plainValue: (values.plainValue ?? '').trim() }
          : { credentialId: (values.credentialId ?? '').trim() }),
        description,
        enabled,
      });
      message.success(
        editingRow
          ? tx('saveEditSuccess', { envKey })
          : tx('saveCreateSuccess', { envKey }),
      );
      setModalOpen(false);
      setEditingRow(null);
      await fetchBindings();
    } catch (err: unknown) {
      showApiError(err, tx('saveFail'));
    } finally {
      setSaving(false);
    }
  }, [editingRow, employeeId, fetchBindings, form, tx]);

  const handleToggleEnabled = useCallback(
    async (row: EmployeeEnvBinding, nextEnabled: boolean) => {
      setTogglingKey(row.envKey);
      try {
        await employeeEnvBindingsApi.upsert(employeeId, row.envKey, {
          valueKind: row.valueKind,
          ...(row.valueKind === 'plain_config'
            ? { plainValue: row.plainValue ?? '' }
            : { credentialId: row.credentialId ?? row.credential?.id ?? '' }),
          description: row.description,
          enabled: nextEnabled,
        });
        message.success(
          nextEnabled
            ? tx('toggleOnSuccess', { envKey: row.envKey })
            : tx('toggleOffSuccess', { envKey: row.envKey }),
        );
        await fetchBindings();
      } catch (err: unknown) {
        showApiError(err, tx('toggleFail'));
      } finally {
        setTogglingKey(null);
      }
    },
    [employeeId, fetchBindings, tx],
  );

  const handleDelete = useCallback(
    async (row: EmployeeEnvBinding) => {
      setDeletingKey(row.envKey);
      try {
        await employeeEnvBindingsApi.remove(employeeId, row.envKey);
        message.success(tx('deleteSuccess', { envKey: row.envKey }));
        await fetchBindings();
      } catch (err: unknown) {
        showApiError(err, tx('deleteFail'));
      } finally {
        setDeletingKey(null);
      }
    },
    [employeeId, fetchBindings, tx],
  );

  // ─── 表格列定义 ─────────────────────────────────────────────────────────────

  const columns = useMemo<TableProps<EmployeeEnvBinding>['columns']>(
    () => [
      {
        title: tx('colEnvKey'),
        dataIndex: 'envKey',
        key: 'envKey',
        width: 220,
        render: (envKey: string, row) => {
          const effective = isBindingEffective(row);
          return (
            <Space orientation="vertical" size={2}>
              <Text
                code
                copyable={{ text: envKey }}
                style={{
                  fontFamily: MONO_FONT,
                  fontWeight: 600,
                  fontSize: 13,
                }}
              >
                {envKey}
              </Text>
              {!effective && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {!row.enabled ? tx('runtimeDisabled') : tx('runtimeWillSkip')}
                </Text>
              )}
            </Space>
          );
        },
      },
      {
        title: tx('colType'),
        dataIndex: 'valueKind',
        key: 'valueKind',
        width: 124,
        render: (kind: EmployeeEnvValueKind) =>
          kind === 'plain_config' ? (
            <Tag color="blue" icon={<SettingOutlined />}>
              {tx('kindPlain')}
            </Tag>
          ) : (
            <Tag color="purple" icon={<KeyOutlined />}>
              {tx('kindCredRef')}
            </Tag>
          ),
      },
      {
        title: tx('colSafeValue'),
        key: 'safeValue',
        width: 340,
        render: (_: unknown, row) => {
          if (row.valueKind === 'plain_config') {
            if (!row.plainValue) {
              return <Text type="secondary">—</Text>;
            }
            return (
              <Text
                copyable={{ text: row.plainValue }}
                ellipsis={{ tooltip: row.plainValue }}
                style={{
                  maxWidth: 310,
                  fontFamily: MONO_FONT,
                  fontSize: 13,
                }}
              >
                {row.plainValue}
              </Text>
            );
          }

          // credential_ref：仅展示凭据名、提供方、绿/红有效性徽标与版本号，绝不展示明文密钥
          const cred = row.credential;
          const valid = cred?.valid === true;
          const status: CredentialRefStatus = cred?.status ?? 'missing';
          const statusText = credentialStatusLabel(status, tx);
          const displayName =
            cred?.label ||
            (status === 'missing' ? tx('credMissingLabel') : (cred?.id ?? tx('credUnnamed')));
          const kindText = credentialKindLabel(cred?.kind, tx);
          const metaParts = [cred?.providerKey, kindText].filter(Boolean);
          const timeHint = cred?.revokedAt
            ? tx('credRevokedAt', { time: formatDateTime(cred.revokedAt) })
            : cred?.expiresAt
              ? tx('credExpiresAt', { time: formatDateTime(cred.expiresAt) })
              : null;

          return (
            <Space orientation="vertical" size={4} style={{ maxWidth: 330 }}>
              <Space size={6} wrap>
                <Tooltip title={tx('credNoSecretTooltip')}>
                  <Text strong ellipsis style={{ maxWidth: 160 }}>
                    {displayName}
                  </Text>
                </Tooltip>
                <Tooltip title={timeHint ?? tx('credNoSecretTooltip')}>
                  <Tag
                    color={valid ? 'success' : 'error'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    <Badge
                      status={valid ? 'success' : 'error'}
                      text={
                        <span style={{ fontSize: 12, color: 'inherit' }}>
                          {statusText}
                        </span>
                      }
                    />
                  </Tag>
                </Tooltip>
                {cred?.version != null && (
                  <Tag
                    style={{
                      marginInlineEnd: 0,
                      fontFamily: MONO_FONT,
                      fontSize: 12,
                    }}
                  >
                    {`v${cred.version}`}
                  </Tag>
                )}
              </Space>
              {(metaParts.length > 0 || cred?.ref) && (
                <Space size={8} wrap>
                  {metaParts.length > 0 && (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {metaParts.join(' · ')}
                    </Text>
                  )}
                  {cred?.ref && (
                    <Tooltip title={tx('credRefCode', { ref: cred.ref })}>
                      <Text
                        type="secondary"
                        ellipsis
                        style={{
                          maxWidth: 160,
                          fontSize: 11,
                          fontFamily: MONO_FONT,
                        }}
                      >
                        {cred.ref}
                      </Text>
                    </Tooltip>
                  )}
                </Space>
              )}
            </Space>
          );
        },
      },
      {
        title: tx('colDescription'),
        dataIndex: 'description',
        key: 'description',
        width: 220,
        render: (desc: string | null) =>
          desc ? (
            <Text
              type="secondary"
              ellipsis={{ tooltip: desc }}
              style={{ maxWidth: 200 }}
            >
              {desc}
            </Text>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
      {
        title: tx('colEnabled'),
        dataIndex: 'enabled',
        key: 'enabled',
        width: 92,
        render: (enabled: boolean, row) => {
          const isBrokenCredRef =
            row.valueKind === 'credential_ref' && row.credential?.valid !== true;
          const switchEl = (
            <Switch
              size="small"
              checked={enabled}
              loading={togglingKey === row.envKey}
              disabled={readOnly || isBrokenCredRef}
              aria-label={`${tx('colEnabled')} ${row.envKey}`}
              onChange={(checked) => void handleToggleEnabled(row, checked)}
            />
          );
          if (isBrokenCredRef && !readOnly) {
            return (
              <Tooltip title={tx('toggleDisabledInvalidCred')}>
                <span>{switchEl}</span>
              </Tooltip>
            );
          }
          return switchEl;
        },
      },
      {
        title: tx('colUpdatedAt'),
        dataIndex: 'updatedAt',
        key: 'updatedAt',
        width: 168,
        render: (updatedAt: string) => (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {formatDateTime(updatedAt)}
          </Text>
        ),
      },
      {
        title: tx('colActions'),
        key: 'actions',
        width: 136,
        fixed: 'right',
        render: (_: unknown, row) => (
          <Space size={4}>
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              disabled={readOnly}
              onClick={() => openEditModal(row)}
              data-testid={`env-binding-edit-${row.envKey}`}
            >
              {tx('edit')}
            </Button>
            <Popconfirm
              title={tx('deleteConfirmTitle', { envKey: row.envKey })}
              description={tx('deleteConfirmDesc')}
              okText={tx('deleteOk')}
              cancelText={tx('cancel')}
              okButtonProps={{ danger: true }}
              icon={<ExclamationCircleOutlined style={{ color: token.colorError }} />}
              disabled={readOnly}
              onConfirm={() => handleDelete(row)}
            >
              <Button
                type="link"
                size="small"
                danger
                icon={<DeleteOutlined />}
                disabled={readOnly}
                loading={deletingKey === row.envKey}
                data-testid={`env-binding-delete-${row.envKey}`}
              >
                {tx('delete')}
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    [
      deletingKey,
      handleDelete,
      handleToggleEnabled,
      openEditModal,
      readOnly,
      togglingKey,
      token.colorError,
      tx,
    ],
  );

  const hasActiveFilter = searchText.trim().length > 0 || kindFilter !== 'all';

  return (
    <div data-testid="employee-env-bindings-panel">
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        {/* 顶部温和安全提示 */}
        <Alert
          type="info"
          showIcon
          icon={<SafetyCertificateOutlined />}
          title={tx('securityNoticeTitle')}
          description={tx('securityNoticeDesc')}
          data-testid="env-bindings-security-notice"
        />

        {/* 存在已启用但失效的凭据引用时，主动提醒 */}
        {stats.enabledInvalidCred > 0 && (
          <Alert
            type="warning"
            showIcon
            icon={<WarningOutlined />}
            title={tx('invalidBannerTitle', { count: stats.enabledInvalidCred })}
            description={tx('invalidBannerDesc')}
            data-testid="env-bindings-invalid-warning"
          />
        )}

        <Card
          variant="borderless"
          title={
            <Space size={8} wrap>
              <SafetyCertificateOutlined style={{ color: token.colorPrimary }} />
              <span>{tx('panelTitle')}</span>
              {hasLoadedOnce && (
                <Space size={4} wrap>
                  <Tag>{tx('totalCount', { count: stats.total })}</Tag>
                  {stats.total > 0 && (
                    <>
                      <Tag color="success">
                        {tx('effectiveCount', { count: stats.effective })}
                      </Tag>
                      {stats.plain > 0 && (
                        <Tag color="blue">
                          {tx('plainCount', { count: stats.plain })}
                        </Tag>
                      )}
                      {stats.cred > 0 && (
                        <Tag color="purple">
                          {tx('credCount', { count: stats.cred })}
                        </Tag>
                      )}
                    </>
                  )}
                </Space>
              )}
            </Space>
          }
          extra={
            <Space size={8} wrap>
              <Button
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void fetchBindings()}
                data-testid="env-bindings-refresh-btn"
              >
                {tx('refresh')}
              </Button>
              {!readOnly && (
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={openCreateModal}
                  data-testid="env-bindings-add-btn"
                >
                  {tx('addBinding')}
                </Button>
              )}
            </Space>
          }
        >
          {loading && !hasLoadedOnce ? (
            <LoadingState />
          ) : loadError !== null && !hasLoadedOnce ? (
            <StateError
              error={loadError}
              title={tx('loadErrorTitle')}
              onRetry={() => void fetchBindings()}
            />
          ) : (
            <>
              {loadError !== null && hasLoadedOnce && (
                <StateError
                  error={loadError}
                  title={tx('loadErrorTitle')}
                  onRetry={() => void fetchBindings()}
                  style={{ marginBottom: 16 }}
                />
              )}

              {items.length > 0 && (
                <Space
                  wrap
                  size={12}
                  style={{
                    width: '100%',
                    justifyContent: 'space-between',
                    marginBottom: 16,
                  }}
                >
                  <Input
                    allowClear
                    prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
                    placeholder={tx('searchPlaceholder')}
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    style={{ width: 280, maxWidth: '100%' }}
                    data-testid="env-bindings-search"
                  />
                  <Segmented
                    value={kindFilter}
                    onChange={(val) =>
                      setKindFilter(val as 'all' | EmployeeEnvValueKind)
                    }
                    options={[
                      { label: tx('filterAll'), value: 'all' },
                      { label: tx('kindPlain'), value: 'plain_config' },
                      { label: tx('kindCredRef'), value: 'credential_ref' },
                    ]}
                    data-testid="env-bindings-kind-filter"
                  />
                </Space>
              )}

              {items.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    <Space orientation="vertical" size={4}>
                      <Text strong>{tx('emptyTitle')}</Text>
                      <Text type="secondary" style={{ fontSize: 13 }}>
                        {tx('emptyHint')}
                      </Text>
                    </Space>
                  }
                >
                  {!readOnly && (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={openCreateModal}
                    >
                      {tx('addFirstBinding')}
                    </Button>
                  )}
                </Empty>
              ) : (
                <div data-testid="env-bindings-table">
                  <Table<EmployeeEnvBinding>
                    rowKey="envKey"
                    size="middle"
                    dataSource={filteredItems}
                    columns={columns}
                    loading={loading}
                    pagination={
                      filteredItems.length > 10
                        ? {
                            pageSize: 10,
                            showSizeChanger: true,
                            pageSizeOptions: [10, 20, 50],
                          }
                        : false
                    }
                    scroll={{ x: 1120 }}
                    onRow={(record) =>
                      ({
                        'data-testid': `env-binding-row-${record.envKey}`,
                      }) as HTMLAttributes<HTMLTableRowElement>
                    }
                    locale={{
                      emptyText: hasActiveFilter ? (
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description={tx('filteredEmpty')}
                        >
                          <Button
                            size="small"
                            onClick={() => {
                              setSearchText('');
                              setKindFilter('all');
                            }}
                          >
                            {tx('resetFilters')}
                          </Button>
                        </Empty>
                      ) : undefined,
                    }}
                  />
                </div>
              )}
            </>
          )}
        </Card>
      </Space>

      {/* 新增 / 编辑变量绑定 Modal */}
      <Modal
        open={modalOpen}
        title={
          editingRow
            ? tx('modalEditTitle', { envKey: editingRow.envKey })
            : tx('modalCreateTitle')
        }
        okText={editingRow ? tx('saveEdit') : tx('saveCreate')}
        cancelText={tx('cancel')}
        confirmLoading={saving}
        onOk={() => void handleSubmitModal()}
        onCancel={handleCloseModal}
        width={600}
        destroyOnHidden
        maskClosable={!saving}
        data-testid="env-binding-modal"
      >
        <Form<BindingFormValues>
          form={form}
          layout="vertical"
          preserve={false}
          style={{ marginTop: 12 }}
        >
          <Form.Item
            name="envKey"
            label={tx('fieldEnvKey')}
            extra={editingRow ? tx('fieldEnvKeyImmutable') : tx('fieldEnvKeyHelp')}
            normalize={(value: string) =>
              typeof value === 'string' ? value.toUpperCase().replace(/\s+/g, '') : value
            }
            rules={[
              {
                validator: async (_rule, value: string | undefined) => {
                  if (editingRow) return;
                  const issue = validateEnvKeyInput(value ?? '');
                  if (issue) {
                    throw new Error(formatKeyValidationIssue(issue, tx));
                  }
                },
              },
            ]}
          >
            <Input
              disabled={Boolean(editingRow)}
              maxLength={64}
              placeholder={tx('fieldEnvKeyPlaceholder')}
              style={{ fontFamily: MONO_FONT }}
              autoComplete="off"
              data-testid="env-binding-input-key"
            />
          </Form.Item>

          <Form.Item
            name="valueKind"
            label={tx('fieldValueKind')}
            rules={[{ required: true }]}
          >
            <Radio.Group
              optionType="button"
              buttonStyle="solid"
              onChange={(e) => {
                const nextKind = e.target.value as EmployeeEnvValueKind;
                if (nextKind === 'plain_config') {
                  form.setFields([{ name: 'credentialId', errors: [] }]);
                } else {
                  form.setFields([{ name: 'plainValue', errors: [] }]);
                }
              }}
              data-testid="env-binding-input-kind"
            >
              <Radio.Button value="plain_config">
                <Space size={6}>
                  <SettingOutlined />
                  <span>{tx('kindPlain')}</span>
                </Space>
              </Radio.Button>
              <Radio.Button value="credential_ref">
                <Space size={6}>
                  <KeyOutlined />
                  <span>{tx('kindCredRef')}</span>
                </Space>
              </Radio.Button>
            </Radio.Group>
          </Form.Item>

          {watchedValueKind === 'plain_config' ? (
            <>
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                title={tx('plainWarningTitle')}
                description={tx('plainWarningDesc')}
                action={
                  plainSecretHint ? (
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      onClick={handleSwitchToCredentialRef}
                    >
                      {tx('switchToCredRefBtn')}
                    </Button>
                  ) : undefined
                }
              />

              <Form.Item
                name="plainValue"
                label={tx('fieldPlainValue')}
                dependencies={['envKey', 'valueKind']}
                rules={[
                  {
                    validator: async (_rule, value: string | undefined) => {
                      if (form.getFieldValue('valueKind') !== 'plain_config') return;
                      const raw = value ?? '';
                      const trimmed = raw.trim();
                      if (!trimmed) {
                        throw new Error(tx('errPlainRequired'));
                      }
                      if (trimmed.length > MAX_PLAIN_VALUE_LENGTH) {
                        throw new Error(
                          tx('errPlainTooLong', { max: MAX_PLAIN_VALUE_LENGTH }),
                        );
                      }
                      if (trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
                        throw new Error(tx('errPlainNoNewline'));
                      }
                      const keyForCheck = editingRow
                        ? editingRow.envKey
                        : String(form.getFieldValue('envKey') ?? '');
                      const secretHint = detectPlainConfigSecretHint(
                        keyForCheck,
                        trimmed,
                      );
                      if (secretHint === 'secret_key_name') {
                        throw new Error(tx('errPlainSecretKey'));
                      }
                      if (secretHint === 'secret_value_pattern') {
                        throw new Error(tx('errPlainSecretValue'));
                      }
                    },
                  },
                ]}
              >
                <Input.TextArea
                  autoSize={{ minRows: 2, maxRows: 4 }}
                  maxLength={MAX_PLAIN_VALUE_LENGTH}
                  showCount
                  placeholder={tx('fieldPlainValuePlaceholder')}
                  style={{ fontFamily: MONO_FONT }}
                  data-testid="env-binding-input-plain"
                />
              </Form.Item>
            </>
          ) : (
            <>
              <Alert
                type="info"
                showIcon
                icon={<KeyOutlined />}
                style={{ marginBottom: 16 }}
                title={tx('credInfoTitle')}
              />

              <Space
                wrap
                size={8}
                style={{
                  width: '100%',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                }}
              >
                <Segmented
                  size="small"
                  value={credMode}
                  onChange={(val) => setCredMode(val as CredentialInputMode)}
                  options={[
                    { label: tx('credModeSelect'), value: 'select' },
                    { label: tx('credModeManual'), value: 'manual' },
                  ]}
                  data-testid="env-binding-cred-mode"
                />
                {credMode === 'select' && (
                  <Button
                    type="link"
                    size="small"
                    icon={<ReloadOutlined />}
                    loading={credsLoading}
                    onClick={() => void fetchMyCredentials()}
                  >
                    {tx('credRefreshList')}
                  </Button>
                )}
              </Space>

              <Form.Item
                name="credentialId"
                label={tx('fieldCredential')}
                rules={[
                  {
                    validator: async (_rule, value: string | undefined) => {
                      if (form.getFieldValue('valueKind') !== 'credential_ref') return;
                      const trimmed = (value ?? '').trim();
                      if (!trimmed) {
                        throw new Error(tx('errCredIdRequired'));
                      }
                      if (!UUID_PATTERN.test(trimmed)) {
                        throw new Error(tx('errCredIdUuid'));
                      }
                    },
                  },
                ]}
              >
                {credMode === 'select' ? (
                  <Select
                    showSearch
                    allowClear
                    loading={credsLoading}
                    placeholder={tx('credSelectPlaceholder')}
                    optionFilterProp="searchText"
                    options={credentialSelectOptions}
                    data-testid="env-binding-select-cred"
                  />
                ) : (
                  <Input
                    allowClear
                    placeholder={tx('credManualPlaceholder')}
                    style={{ fontFamily: MONO_FONT }}
                    autoComplete="off"
                    data-testid="env-binding-input-cred-id"
                  />
                )}
              </Form.Item>

              {credMode === 'select' && credsLoaded && credsError && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 16 }}
                  title={tx('credLoadFailedHint')}
                  action={
                    <Button
                      size="small"
                      type="link"
                      onClick={() => setCredMode('manual')}
                    >
                      {tx('credSwitchManualLink')}
                    </Button>
                  }
                />
              )}

              {credMode === 'select' &&
                credsLoaded &&
                !credsError &&
                activeCredentialsCount === 0 && (
                  <Alert
                    type="info"
                    showIcon
                    style={{ marginBottom: 16 }}
                    title={tx('credSelectEmptyHint')}
                    action={
                      <Button
                        size="small"
                        type="link"
                        onClick={() => setCredMode('manual')}
                      >
                        {tx('credSwitchManualLink')}
                      </Button>
                    }
                  />
                )}

              {selectedCredentialPreview ? (
                <div
                  style={{
                    marginBottom: 16,
                    padding: '10px 12px',
                    borderRadius: token.borderRadiusLG,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    background: token.colorFillAlter,
                  }}
                >
                  <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {tx('credSelectedPreview')}
                    </Text>
                    <Space size={6} wrap>
                      <Text strong>{selectedCredentialPreview.label}</Text>
                      {selectedCredentialPreview.providerKey && (
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {selectedCredentialPreview.providerKey}
                        </Tag>
                      )}
                      <Tag
                        color={selectedCredentialPreview.valid ? 'success' : 'error'}
                        style={{ marginInlineEnd: 0 }}
                      >
                        <Badge
                          status={selectedCredentialPreview.valid ? 'success' : 'error'}
                          text={
                            <span style={{ fontSize: 12, color: 'inherit' }}>
                              {credentialStatusLabel(selectedCredentialPreview.status, tx)}
                            </span>
                          }
                        />
                      </Tag>
                      {selectedCredentialPreview.version != null && (
                        <Tag style={{ marginInlineEnd: 0, fontFamily: MONO_FONT }}>
                          {`v${selectedCredentialPreview.version}`}
                        </Tag>
                      )}
                    </Space>
                  </Space>
                </div>
              ) : (
                credMode === 'manual' &&
                UUID_PATTERN.test(watchedCredentialId.trim()) && (
                  <Text
                    type="secondary"
                    style={{ display: 'block', marginTop: -8, marginBottom: 16, fontSize: 12 }}
                  >
                    {tx('credManualExternalHint')}
                  </Text>
                )
              )}
            </>
          )}

          <Form.Item
            name="description"
            label={tx('fieldDescription')}
            rules={[
              {
                max: MAX_DESCRIPTION_LENGTH,
                message: tx('errDescTooLong', { max: MAX_DESCRIPTION_LENGTH }),
              },
            ]}
          >
            <Input.TextArea
              rows={2}
              maxLength={MAX_DESCRIPTION_LENGTH}
              showCount
              placeholder={tx('fieldDescriptionPlaceholder')}
              data-testid="env-binding-input-desc"
            />
          </Form.Item>

          <Form.Item
            name="enabled"
            label={tx('fieldEnabled')}
            extra={tx('fieldEnabledHint')}
            valuePropName="checked"
          >
            <Switch data-testid="env-binding-input-enabled" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

export default EmployeeEnvBindingsPanel;
