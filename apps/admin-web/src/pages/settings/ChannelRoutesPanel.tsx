// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1689 > 900、ChannelRoutesPanel@L377 函数体 1382 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useState } from 'react';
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
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  ExportOutlined,
  LinkOutlined,
  MessageOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SendOutlined,
  StarOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { Link, useInRouterContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import '../../i18n';
import {
  CHANNEL_BINDINGS_DEFAULT_LIMIT,
  CHANNEL_CHAT_ID_MAX_LENGTH,
  CHANNEL_ROUTE_PLATFORMS,
  CHANNEL_ROUTE_WILDCARD_CHAT_ID,
  CHANNEL_RULE_NAME_MAX_LENGTH,
  CHANNEL_WEBHOOK_URL_MAX_LENGTH,
  channelRoutesApi,
  isUuidShape,
  isValidReplyWebhookUrl,
  type ChannelReceiptStatus,
  type ChannelRouteMode,
  type ChannelRoutePlatform,
  type ChannelRouteRuleView,
  type ChannelSessionBindingView,
  type CreateChannelRouteRulePayload,
  type TestChannelRouteMatchResult,
  type UpdateChannelRouteRulePayload,
} from '../../api/channelRoutes';
import { employeesApi, type Employee } from '../../api/employees';
import { listImPairings } from '../../api/imPairings';
import StateError from '../../components/StateError';
import ImPairingsSection from './ImPairingsSection';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { isFormValidationError, showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text, Title } = Typography;

type PanelTabKey = 'rules' | 'bindings' | 'pairings';
type EnabledFilter = 'all' | 'enabled' | 'disabled';
type ReceiptFilter = 'all' | ChannelReceiptStatus | 'none';

interface RuleFormValues {
  name: string;
  platform: ChannelRoutePlatform;
  externalChatId: string;
  employeeId: string;
  mode: ChannelRouteMode;
  replyWebhookUrl?: string;
  enabled: boolean;
}

const PLATFORM_TAG_COLORS: Record<ChannelRoutePlatform, string> = {
  feishu: 'blue',
  wecom: 'cyan',
  dingtalk: 'geekblue',
  slack: 'purple',
};

const BINDING_LIMIT_OPTIONS = [50, 100, 200] as const;

const ZH = {
  panelTitle: 'IM 渠道入站路由与终态回执',
  panelDesc:
    '为飞书、企微、钉钉、Slack 群聊或私聊绑定目标数字员工与默认兜底路由，并追踪线程会话绑定及终态回执投递状态。',
  adminOnlyTitle: '仅管理员可管理 IM 渠道路由',
  adminOnlyDesc: '入站路由规则、路由模拟测试及线程回执台账需要管理员（ADMIN）权限。',
  summaryRules: '路由规则',
  summaryEnabled: '已启用',
  summaryWildcards: '默认兜底 (*)',
  tabRules: '入站路由规则',
  tabBindings: '线程绑定与回执状态',
  tabPairings: '身份配对审批与撤销',
  testerTitle: '入站路由模拟测试',
  testerHint: '只读预演：先匹配精确群/会话 ID，未命中则回落该平台 `*` 默认兜底规则。',
  testerPlatformPlaceholder: '选择 IM 平台',
  testerChatPlaceholder: '输入外部群聊 / 私聊 ID（如 oc_abc123456）',
  testerSubmit: '测试匹配',
  testerClear: '清空',
  testerNeedChatId: '请输入要模拟匹配的群/会话 ID',
  testerExactBadge: '精确匹配命中',
  testerWildcardBadge: '* 默认兜底命中',
  testerNoneBadge: '未命中任何启用规则',
  testerMatchedRule: '命中规则',
  testerMatchedEmployee: '目标数字员工',
  testerMatchedMode: '处理模式',
  testerMatchedWebhook: '定向回执',
  testerNoneDesc:
    '当前平台下没有启用中的精确规则或 `*` 默认兜底规则覆盖该会话 ID，入站消息不会自动路由到数字员工。',
  testerCreateForChat: '为该会话新建规则',
  filterAllPlatforms: '全部平台',
  filterAllStatus: '全部状态',
  filterEnabled: '已启用',
  filterDisabled: '已停用',
  searchRulesPlaceholder: '按规则名 / 群 ID / 数字员工筛选',
  searchBindingsPlaceholder: '按会话 ID / 群 ID / 线程 ID / 员工筛选',
  refresh: '刷新',
  newRule: '新建路由规则',
  colRuleName: '规则名称',
  colPlatform: '平台',
  colChatId: '群 / 会话 ID',
  colEmployee: '绑定数字员工',
  colMode: '路由模式',
  colWebhook: '定向回执 Webhook',
  colEnabled: '启停',
  colActions: '操作',
  wildcardBadge: '* 默认兜底',
  wildcardTooltip: '当同平台没有精确匹配该群/会话 ID 的启用规则时，将自动回落到本规则。',
  modePreviewOnly: '仅只读预览',
  modeEmployeeChat: '员工线程对话',
  modePreviewOnlyDesc: '仅返回只读方案预览，不直接派发数字员工执行对话',
  modeEmployeeChatDesc: '绑定 IM 线程到员工会话，执行对话并在终态回传结构化回执',
  webhookDefault: '平台默认回执',
  webhookConfigured: '已配置定向 Webhook',
  edit: '编辑',
  delete: '删除',
  deleteConfirmTitle: '确认删除该入站路由规则？',
  deleteConfirmDesc: '删除后该群/会话的后续入站消息将不再命中此规则（已建立的线程会话绑定保留）。',
  confirmDeleteOk: '确认删除',
  cancel: '取消',
  save: '保存',
  create: '创建',
  modalCreateTitle: '新建 IM 入站路由规则',
  modalEditTitle: '编辑 IM 入站路由规则',
  fieldName: '规则名称',
  fieldNamePlaceholder: '例如：财务对账群 → 财务助手',
  fieldNameRequired: '请输入规则名称',
  fieldPlatform: 'IM 平台',
  fieldPlatformRequired: '请选择 IM 平台',
  fieldChatId: '外部群聊 / 私聊 ID',
  fieldChatIdPlaceholder: '输入外部 chat_id，或点击右侧设为 `*` 平台默认兜底',
  fieldChatIdRequired: '请输入外部群/会话 ID 或 `*`',
  fieldChatIdSetWildcard: '设为 * 默认兜底',
  fieldChatIdExtra: '支持填写具体群聊/私聊 ID，或填写 `*` 作为该平台未命中时的兜底默认路由。',
  fieldEmployee: '目标数字员工',
  fieldEmployeePlaceholder: '搜索并选择数字员工',
  fieldEmployeeManualPlaceholder: '输入数字员工 UUID（如 11111111-1111-4111-8111-111111111111）',
  fieldEmployeeRequired: '请选择或输入目标数字员工 ID',
  fieldEmployeeInvalidUuid: '数字员工 ID 须为合法 UUID 格式',
  fieldEmployeeSwitchManual: '手动输入 UUID',
  fieldEmployeeSwitchSelect: '从员工列表选择',
  fieldEmployeeUnnamed: '未命名员工',
  fieldMode: '路由模式',
  fieldWebhook: '定向回执 Webhook URL（可选）',
  fieldWebhookPlaceholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
  fieldWebhookExtra: '留空表示使用默认通道回执；填写时须为公网 http(s) 地址（服务端将做 SSRF 防护校验）。',
  fieldWebhookInvalid: '请输入合法的 http:// 或 https:// Webhook URL（≤ 500 字符）',
  fieldEnabled: '立即启用该路由规则',
  toastCreated: '路由规则已创建',
  toastUpdated: '路由规则已更新',
  toastDeleted: '路由规则已删除',
  toastEnabled: '已启用路由规则',
  toastDisabled: '已停用路由规则',
  toastCopied: '已复制到剪贴板',
  toastCopyFailed: '复制失败，请手动复制',
  loadRulesFailed: '加载入站路由规则失败',
  loadBindingsFailed: '加载线程绑定与回执记录失败',
  saveRuleFailed: '保存路由规则失败',
  deleteRuleFailed: '删除路由规则失败',
  toggleRuleFailed: '切换规则启停状态失败',
  testMatchFailed: '路由模拟匹配失败',
  emptyRules: '暂无 IM 入站路由规则，点击右上角「新建路由规则」完成配置。',
  emptyBindings: '暂无 IM 线程绑定与回执投递记录。',
  colThreadInfo: '群聊 / 线程 ID',
  colSession: '关联工作台会话',
  colBindingEmployee: '所属数字员工',
  colReceiptStatus: '终态回执状态',
  colLastReceiptAt: '最近回执时间',
  chatLabel: '群',
  threadLabel: '线程',
  openSession: '打开会话',
  receiptAll: '全部回执',
  receiptSent: '已送达',
  receiptPending: '发送中',
  receiptFailed: '投递失败',
  receiptNone: '未触发',
  receiptFailedNoDetail: '终态回执投递失败（服务端未返回详细错误摘要）',
  initiatorPrefix: '发起人 #',
  limitPrefix: '展示最近',
  limitUnit: '条',
  updatedAtPrefix: '更新于',
  lastActivePrefix: '线程活跃于',
  totalRecords: (n: number) => `共 ${n} 条`,
  platforms: {
    feishu: '飞书',
    wecom: '企业微信',
    dingtalk: '钉钉',
    slack: 'Slack',
  } as Record<ChannelRoutePlatform, string>,
};

const EN: typeof ZH = {
  panelTitle: 'IM Inbound Routing & Receipt Delivery',
  panelDesc:
    'Bind Feishu, WeCom, DingTalk, or Slack chats (or wildcard `*` fallbacks) to digital employees and track thread-to-session bindings and final receipt delivery status.',
  adminOnlyTitle: 'Administrator Access Required',
  adminOnlyDesc:
    'Managing IM inbound routing rules, route match tests, and thread receipt logs requires ADMIN privileges.',
  summaryRules: 'Rules',
  summaryEnabled: 'Enabled',
  summaryWildcards: 'Wildcard (*)',
  tabRules: 'Inbound Route Rules',
  tabBindings: 'Thread Bindings & Receipts',
  tabPairings: 'Pairing Approval & Revocation',
  testerTitle: 'Inbound Route Match Simulator',
  testerHint:
    'Read-only dry run: checks enabled exact chat ID first, then falls back to platform `*` wildcard rule.',
  testerPlatformPlaceholder: 'Platform',
  testerChatPlaceholder: 'Enter external chat / group ID (e.g. oc_abc123456)',
  testerSubmit: 'Test Match',
  testerClear: 'Clear',
  testerNeedChatId: 'Please enter an external chat ID to simulate',
  testerExactBadge: 'Exact Match',
  testerWildcardBadge: 'Wildcard (*) Fallback',
  testerNoneBadge: 'No Enabled Rule Matched',
  testerMatchedRule: 'Matched Rule',
  testerMatchedEmployee: 'Digital Employee',
  testerMatchedMode: 'Mode',
  testerMatchedWebhook: 'Reply Webhook',
  testerNoneDesc:
    'No enabled exact or `*` wildcard rule covers this chat ID on the selected platform.',
  testerCreateForChat: 'Create Rule for This Chat',
  filterAllPlatforms: 'All Platforms',
  filterAllStatus: 'All Statuses',
  filterEnabled: 'Enabled',
  filterDisabled: 'Disabled',
  searchRulesPlaceholder: 'Filter by rule name / chat ID / employee',
  searchBindingsPlaceholder: 'Filter by session ID / chat / thread / employee',
  refresh: 'Refresh',
  newRule: 'New Route Rule',
  colRuleName: 'Rule Name',
  colPlatform: 'Platform',
  colChatId: 'Chat / Group ID',
  colEmployee: 'Digital Employee',
  colMode: 'Mode',
  colWebhook: 'Reply Webhook',
  colEnabled: 'Enabled',
  colActions: 'Actions',
  wildcardBadge: '* Default Fallback',
  wildcardTooltip:
    'Used as the platform fallback when no enabled exact chat ID rule matches.',
  modePreviewOnly: 'Read-Only Preview',
  modeEmployeeChat: 'Employee Thread Chat',
  modePreviewOnlyDesc: 'Returns a read-only plan preview without dispatching employee execution',
  modeEmployeeChatDesc:
    'Binds the IM thread to an employee session and delivers a structured receipt on completion',
  webhookDefault: 'Default channel reply',
  webhookConfigured: 'Custom webhook configured',
  edit: 'Edit',
  delete: 'Delete',
  deleteConfirmTitle: 'Delete this inbound route rule?',
  deleteConfirmDesc:
    'Future inbound messages for this chat will no longer match this rule. Existing thread bindings are preserved.',
  confirmDeleteOk: 'Delete',
  cancel: 'Cancel',
  save: 'Save',
  create: 'Create',
  modalCreateTitle: 'New IM Inbound Route Rule',
  modalEditTitle: 'Edit IM Inbound Route Rule',
  fieldName: 'Rule Name',
  fieldNamePlaceholder: 'e.g. Finance Group → Finance Assistant',
  fieldNameRequired: 'Please enter a rule name',
  fieldPlatform: 'IM Platform',
  fieldPlatformRequired: 'Please select an IM platform',
  fieldChatId: 'External Chat / Group ID',
  fieldChatIdPlaceholder: 'Enter chat_id, or use `*` for platform wildcard fallback',
  fieldChatIdRequired: 'Please enter an external chat ID or `*`',
  fieldChatIdSetWildcard: 'Use * Wildcard',
  fieldChatIdExtra:
    'Enter an exact group/DM ID, or `*` to act as the default fallback rule for this platform.',
  fieldEmployee: 'Target Digital Employee',
  fieldEmployeePlaceholder: 'Search and select a digital employee',
  fieldEmployeeManualPlaceholder:
    'Enter digital employee UUID (e.g. 11111111-1111-4111-8111-111111111111)',
  fieldEmployeeRequired: 'Please select or enter a digital employee ID',
  fieldEmployeeInvalidUuid: 'Digital employee ID must be a valid UUID',
  fieldEmployeeSwitchManual: 'Enter UUID manually',
  fieldEmployeeSwitchSelect: 'Select from directory',
  fieldEmployeeUnnamed: 'Unnamed Employee',
  fieldMode: 'Routing Mode',
  fieldWebhook: 'Reply Webhook URL (Optional)',
  fieldWebhookPlaceholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
  fieldWebhookExtra:
    'Leave blank for default reply delivery. Non-empty URLs must be http(s) and pass server SSRF validation.',
  fieldWebhookInvalid: 'Please enter a valid http:// or https:// URL (max 500 chars)',
  fieldEnabled: 'Enable this route rule',
  toastCreated: 'Route rule created',
  toastUpdated: 'Route rule updated',
  toastDeleted: 'Route rule deleted',
  toastEnabled: 'Route rule enabled',
  toastDisabled: 'Route rule disabled',
  toastCopied: 'Copied to clipboard',
  toastCopyFailed: 'Copy failed, please copy manually',
  loadRulesFailed: 'Failed to load inbound route rules',
  loadBindingsFailed: 'Failed to load thread bindings and receipt status',
  saveRuleFailed: 'Failed to save route rule',
  deleteRuleFailed: 'Failed to delete route rule',
  toggleRuleFailed: 'Failed to update rule status',
  testMatchFailed: 'Route match simulation failed',
  emptyRules: 'No IM inbound route rules yet. Click "New Route Rule" to add one.',
  emptyBindings: 'No IM thread bindings or receipt deliveries recorded yet.',
  colThreadInfo: 'Chat / Thread ID',
  colSession: 'Workbench Session',
  colBindingEmployee: 'Digital Employee',
  colReceiptStatus: 'Receipt Status',
  colLastReceiptAt: 'Last Receipt Time',
  chatLabel: 'Chat',
  threadLabel: 'Thread',
  openSession: 'Open Session',
  receiptAll: 'All Receipts',
  receiptSent: 'Sent',
  receiptPending: 'Pending',
  receiptFailed: 'Failed',
  receiptNone: 'Not Sent',
  receiptFailedNoDetail: 'Final receipt delivery failed without error details.',
  initiatorPrefix: 'User #',
  limitPrefix: 'Latest',
  limitUnit: 'rows',
  updatedAtPrefix: 'Updated',
  lastActivePrefix: 'Thread active',
  totalRecords: (n: number) => `${n} total`,
  platforms: {
    feishu: 'Feishu',
    wecom: 'WeCom',
    dingtalk: 'DingTalk',
    slack: 'Slack',
  } as Record<ChannelRoutePlatform, string>,
};

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function workbenchSessionPath(sessionId: string): string {
  return `/workbench?${new URLSearchParams({ session: sessionId }).toString()}`;
}

export function ChannelRoutesPanel() {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? EN : ZH;
  const { token } = theme.useToken();
  const inRouter = useInRouterContext();
  const user = useAuthStore((s) => s.user);
  const blockedByNonAdmin = user !== null && !isAdminUser(user);

  const [activeTab, setActiveTab] = useState<PanelTabKey>('rules');
  const [pendingPairingsCount, setPendingPairingsCount] = useState(0);

  // ── 规则列表状态 ────────────────────────────────────────────────────────────
  const [rules, setRules] = useState<ChannelRouteRuleView[]>([]);
  const [rulesTotal, setRulesTotal] = useState(0);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [rulesError, setRulesError] = useState<unknown>(null);
  const [rulePlatformFilter, setRulePlatformFilter] = useState<ChannelRoutePlatform | 'all'>('all');
  const [ruleEnabledFilter, setRuleEnabledFilter] = useState<EnabledFilter>('all');
  const [ruleKeyword, setRuleKeyword] = useState('');
  const [togglingRuleId, setTogglingRuleId] = useState<string | null>(null);
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null);

  // ── 路由模拟测试器状态 ─────────────────────────────────────────────────────
  const [testPlatform, setTestPlatform] = useState<ChannelRoutePlatform>(
    CHANNEL_ROUTE_PLATFORMS[0],
  );
  const [testChatId, setTestChatId] = useState('');
  const [testingMatch, setTestingMatch] = useState(false);
  const [testResult, setTestResult] = useState<TestChannelRouteMatchResult | null>(null);

  // ── 新建 / 编辑弹窗状态 ────────────────────────────────────────────────────
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<ChannelRouteRuleView | null>(null);
  const [savingRule, setSavingRule] = useState(false);
  const [manualEmployeeInput, setManualEmployeeInput] = useState(false);
  const [form] = Form.useForm<RuleFormValues>();

  // ── 数字员工目录（下拉选择增强，失败自动降级手动 UUID 输入）───────────────
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeesLoading, setEmployeesLoading] = useState(false);

  // ── 线程绑定与回执列表状态 ─────────────────────────────────────────────────
  const [bindings, setBindings] = useState<ChannelSessionBindingView[]>([]);
  const [bindingsTotal, setBindingsTotal] = useState(0);
  const [bindingsLoading, setBindingsLoading] = useState(false);
  const [bindingsError, setBindingsError] = useState<unknown>(null);
  const [bindingPlatformFilter, setBindingPlatformFilter] = useState<
    ChannelRoutePlatform | 'all'
  >('all');
  const [bindingReceiptFilter, setBindingReceiptFilter] = useState<ReceiptFilter>('all');
  const [bindingLimit, setBindingLimit] = useState<number>(CHANNEL_BINDINGS_DEFAULT_LIMIT);
  const [bindingKeyword, setBindingKeyword] = useState('');

  const employeeNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const emp of employees) {
      map.set(emp.id, emp.name);
    }
    return map;
  }, [employees]);

  const handleCopy = useCallback(
    async (value: string) => {
      const ok = await copyText(value);
      if (ok) message.success(copy.toastCopied);
      else message.error(copy.toastCopyFailed);
    },
    [copy.toastCopied, copy.toastCopyFailed],
  );

  // ── 数据加载 ────────────────────────────────────────────────────────────────
  const fetchRules = useCallback(
    async (signal?: AbortSignal) => {
      if (blockedByNonAdmin) return;
      setRulesLoading(true);
      setRulesError(null);
      try {
        const res = await channelRoutesApi.listRules(
          {
            platform: rulePlatformFilter === 'all' ? undefined : rulePlatformFilter,
            enabled:
              ruleEnabledFilter === 'all'
                ? undefined
                : ruleEnabledFilter === 'enabled',
          },
          signal,
        );
        if (!signal?.aborted) {
          setRules(res.items ?? []);
          setRulesTotal(typeof res.total === 'number' ? res.total : (res.items?.length ?? 0));
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setRulesError(err);
          showApiError(err, copy.loadRulesFailed);
        }
      } finally {
        if (!signal?.aborted) setRulesLoading(false);
      }
    },
    [blockedByNonAdmin, copy.loadRulesFailed, ruleEnabledFilter, rulePlatformFilter],
  );

  const fetchBindings = useCallback(
    async (signal?: AbortSignal) => {
      if (blockedByNonAdmin) return;
      setBindingsLoading(true);
      setBindingsError(null);
      try {
        const res = await channelRoutesApi.listBindings(
          {
            platform: bindingPlatformFilter === 'all' ? undefined : bindingPlatformFilter,
            limit: bindingLimit,
          },
          signal,
        );
        if (!signal?.aborted) {
          setBindings(res.items ?? []);
          setBindingsTotal(
            typeof res.total === 'number' ? res.total : (res.items?.length ?? 0),
          );
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setBindingsError(err);
          showApiError(err, copy.loadBindingsFailed);
        }
      } finally {
        if (!signal?.aborted) setBindingsLoading(false);
      }
    },
    [bindingLimit, bindingPlatformFilter, blockedByNonAdmin, copy.loadBindingsFailed],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchRules(controller.signal);
    return () => controller.abort();
  }, [fetchRules]);

  useEffect(() => {
    if (activeTab !== 'bindings') return;
    const controller = new AbortController();
    void fetchBindings(controller.signal);
    return () => controller.abort();
  }, [activeTab, fetchBindings]);

  useEffect(() => {
    if (blockedByNonAdmin) return;
    const controller = new AbortController();
    setEmployeesLoading(true);
    employeesApi
      .list({ page: 1, pageSize: 100 }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setEmployees(res.items ?? []);
        }
      })
      .catch(() => {
        // 员工下拉目录属于交互增强，拉取失败时自动退回手动 UUID 输入，不阻塞主路径。
      })
      .finally(() => {
        if (!controller.signal.aborted) setEmployeesLoading(false);
      });
    listImPairings({ status: 'pending', limit: 1 }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setPendingPairingsCount(res.total ?? (res.items?.length ?? 0));
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [blockedByNonAdmin]);

  // ── 路由规则交互动作 ────────────────────────────────────────────────────────
  const openCreateModal = useCallback(
    (prefill?: { platform?: ChannelRoutePlatform; externalChatId?: string }) => {
      setEditingRule(null);
      setManualEmployeeInput(employees.length === 0);
      form.resetFields();
      form.setFieldsValue({
        platform: prefill?.platform ?? (rulePlatformFilter === 'all' ? CHANNEL_ROUTE_PLATFORMS[0] : rulePlatformFilter),
        externalChatId: prefill?.externalChatId ?? '',
        name: '',
        employeeId: '',
        mode: 'employee_chat',
        replyWebhookUrl: '',
        enabled: true,
      });
      setModalOpen(true);
    },
    [employees.length, form, rulePlatformFilter],
  );

  const openEditModal = useCallback(
    (rule: ChannelRouteRuleView) => {
      setEditingRule(rule);
      const existsInDirectory = employees.some((emp) => emp.id === rule.employeeId);
      setManualEmployeeInput(employees.length === 0 || !existsInDirectory);
      form.setFieldsValue({
        name: rule.name,
        platform: rule.platform,
        externalChatId: rule.externalChatId,
        employeeId: rule.employeeId,
        mode: rule.mode,
        replyWebhookUrl: rule.replyWebhookUrl ?? '',
        enabled: rule.enabled,
      });
      setModalOpen(true);
    },
    [employees, form],
  );

  const handleSaveRule = async () => {
    try {
      const values = await form.validateFields();
      setSavingRule(true);
      const trimmedWebhook = values.replyWebhookUrl?.trim() ?? '';
      if (editingRule) {
        const payload: UpdateChannelRouteRulePayload = {
          name: values.name.trim(),
          platform: values.platform,
          externalChatId: values.externalChatId.trim(),
          employeeId: values.employeeId.trim(),
          mode: values.mode,
          replyWebhookUrl: trimmedWebhook ? trimmedWebhook : null,
          enabled: values.enabled,
        };
        await channelRoutesApi.updateRule(editingRule.id, payload);
        message.success(copy.toastUpdated);
      } else {
        const payload: CreateChannelRouteRulePayload = {
          name: values.name.trim(),
          platform: values.platform,
          externalChatId: values.externalChatId.trim(),
          employeeId: values.employeeId.trim(),
          mode: values.mode,
          replyWebhookUrl: trimmedWebhook ? trimmedWebhook : null,
          enabled: values.enabled,
        };
        await channelRoutesApi.createRule(payload);
        message.success(copy.toastCreated);
      }
      setModalOpen(false);
      setEditingRule(null);
      await fetchRules();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, copy.saveRuleFailed);
    } finally {
      setSavingRule(false);
    }
  };

  const handleToggleEnabled = async (rule: ChannelRouteRuleView, nextEnabled: boolean) => {
    setTogglingRuleId(rule.id);
    try {
      const updated = await channelRoutesApi.updateRule(rule.id, { enabled: nextEnabled });
      setRules((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      message.success(nextEnabled ? copy.toastEnabled : copy.toastDisabled);
    } catch (err: unknown) {
      showApiError(err, copy.toggleRuleFailed);
    } finally {
      setTogglingRuleId(null);
    }
  };

  const handleDeleteRule = async (rule: ChannelRouteRuleView) => {
    setDeletingRuleId(rule.id);
    try {
      await channelRoutesApi.deleteRule(rule.id);
      message.success(copy.toastDeleted);
      setRules((prev) => prev.filter((item) => item.id !== rule.id));
      setRulesTotal((prev) => Math.max(0, prev - 1));
    } catch (err: unknown) {
      showApiError(err, copy.deleteRuleFailed);
    } finally {
      setDeletingRuleId(null);
    }
  };

  const handleTestMatch = async () => {
    const trimmedChatId = testChatId.trim();
    if (!trimmedChatId) {
      message.warning(copy.testerNeedChatId);
      return;
    }
    setTestingMatch(true);
    try {
      const res = await channelRoutesApi.testMatch({
        platform: testPlatform,
        externalChatId: trimmedChatId,
      });
      setTestResult(res);
    } catch (err: unknown) {
      showApiError(err, copy.testMatchFailed);
    } finally {
      setTestingMatch(false);
    }
  };

  // ── 派生视图数据 ────────────────────────────────────────────────────────────
  const filteredRules = useMemo(() => {
    const kw = ruleKeyword.trim().toLowerCase();
    if (!kw) return rules;
    return rules.filter((r) => {
      const empName = (r.employeeName ?? employeeNameMap.get(r.employeeId) ?? '').toLowerCase();
      return (
        r.name.toLowerCase().includes(kw) ||
        r.externalChatId.toLowerCase().includes(kw) ||
        r.employeeId.toLowerCase().includes(kw) ||
        empName.includes(kw)
      );
    });
  }, [employeeNameMap, ruleKeyword, rules]);

  const ruleMetrics = useMemo(() => {
    let enabledCount = 0;
    let wildcardCount = 0;
    for (const r of rules) {
      if (r.enabled) enabledCount += 1;
      if (r.externalChatId === CHANNEL_ROUTE_WILDCARD_CHAT_ID) wildcardCount += 1;
    }
    return { total: rulesTotal, enabledCount, wildcardCount };
  }, [rules, rulesTotal]);

  const bindingCounts = useMemo(() => {
    let sent = 0;
    let pending = 0;
    let failed = 0;
    let none = 0;
    for (const item of bindings) {
      if (item.lastReceiptStatus === 'sent') sent += 1;
      else if (item.lastReceiptStatus === 'pending') pending += 1;
      else if (item.lastReceiptStatus === 'failed') failed += 1;
      else none += 1;
    }
    return { sent, pending, failed, none };
  }, [bindings]);

  const filteredBindings = useMemo(() => {
    const kw = bindingKeyword.trim().toLowerCase();
    return bindings.filter((item) => {
      if (bindingReceiptFilter !== 'all') {
        if (bindingReceiptFilter === 'none') {
          if (item.lastReceiptStatus !== null) return false;
        } else if (item.lastReceiptStatus !== bindingReceiptFilter) {
          return false;
        }
      }
      if (!kw) return true;
      const empName = (
        item.employeeName ?? employeeNameMap.get(item.employeeId) ?? ''
      ).toLowerCase();
      return (
        item.sessionId.toLowerCase().includes(kw) ||
        item.externalChatId.toLowerCase().includes(kw) ||
        item.externalThreadId.toLowerCase().includes(kw) ||
        item.employeeId.toLowerCase().includes(kw) ||
        empName.includes(kw)
      );
    });
  }, [bindingKeyword, bindingReceiptFilter, bindings, employeeNameMap]);

  const platformOptions = useMemo(
    () =>
      CHANNEL_ROUTE_PLATFORMS.map((p) => ({
        value: p,
        label: copy.platforms[p],
      })),
    [copy.platforms],
  );

  const employeeSelectOptions = useMemo(
    () =>
      employees.map((emp) => ({
        value: emp.id,
        label: `${emp.name}${emp.title ? ` · ${emp.title}` : ''} (${shortId(emp.id)})`,
      })),
    [employees],
  );

  // ── 辅助渲染函数 ────────────────────────────────────────────────────────────
  const renderPlatformTag = (platform: ChannelRoutePlatform) => (
    <Tag color={PLATFORM_TAG_COLORS[platform] ?? 'default'}>
      {copy.platforms[platform] ?? platform}
    </Tag>
  );

  const renderModeTag = (mode: ChannelRouteMode) =>
    mode === 'employee_chat' ? (
      <Tag color="blue" icon={<MessageOutlined />}>
        {copy.modeEmployeeChat}
      </Tag>
    ) : (
      <Tag color="default">{copy.modePreviewOnly}</Tag>
    );

  const renderEmployeeCell = (
    employeeId: string,
    employeeName: string | null,
    extraNote?: string,
  ) => {
    const resolvedName = employeeName ?? employeeNameMap.get(employeeId) ?? null;
    return (
      <Space orientation="vertical" size={0}>
        <Space size={6}>
          <RobotOutlined style={{ color: token.colorPrimary }} />
          <Text strong={Boolean(resolvedName)}>
            {resolvedName ?? copy.fieldEmployeeUnnamed}
          </Text>
        </Space>
        <Space size={4}>
          <Tooltip title={employeeId}>
            <Text type="secondary" code style={{ fontSize: 12 }}>
              {shortId(employeeId)}
            </Text>
          </Tooltip>
          <Button
            type="text"
            size="small"
            icon={<CopyOutlined />}
            onClick={() => void handleCopy(employeeId)}
            aria-label={employeeId}
          />
          {extraNote ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {extraNote}
            </Text>
          ) : null}
        </Space>
      </Space>
    );
  };

  const renderReceiptStatus = (record: ChannelSessionBindingView) => {
    const status = record.lastReceiptStatus;
    if (status === 'sent') {
      return (
        <Tag color="success" icon={<CheckCircleOutlined />}>
          {copy.receiptSent}
        </Tag>
      );
    }
    if (status === 'pending') {
      return (
        <Tag color="processing" icon={<SyncOutlined spin />}>
          {copy.receiptPending}
        </Tag>
      );
    }
    if (status === 'failed') {
      const errorText = record.lastReceiptError?.trim() || copy.receiptFailedNoDetail;
      return (
        <Space orientation="vertical" size={2}>
          <Tooltip title={errorText}>
            <Tag color="error" icon={<CloseCircleOutlined />} style={{ cursor: 'help' }}>
              {copy.receiptFailed}
            </Tag>
          </Tooltip>
          {record.lastReceiptError ? (
            <Tooltip title={errorText}>
              <Text
                type="danger"
                ellipsis
                style={{ fontSize: 12, maxWidth: 220, display: 'inline-block' }}
              >
                {record.lastReceiptError}
              </Text>
            </Tooltip>
          ) : null}
        </Space>
      );
    }
    return (
      <Tag color="default" icon={<ClockCircleOutlined />}>
        {copy.receiptNone}
      </Tag>
    );
  };

  // ── 表格列定义 ──────────────────────────────────────────────────────────────
  const ruleColumns: ColumnsType<ChannelRouteRuleView> = [
    {
      title: copy.colRuleName,
      dataIndex: 'name',
      key: 'name',
      width: 210,
      render: (name: string, record) => (
        <Space orientation="vertical" size={0}>
          <Text strong>{name}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.updatedAtPrefix} {formatDateTime(record.updatedAt)}
          </Text>
        </Space>
      ),
    },
    {
      title: copy.colPlatform,
      dataIndex: 'platform',
      key: 'platform',
      width: 110,
      render: (platform: ChannelRoutePlatform) => renderPlatformTag(platform),
    },
    {
      title: copy.colChatId,
      dataIndex: 'externalChatId',
      key: 'externalChatId',
      width: 210,
      render: (chatId: string) => {
        if (chatId === CHANNEL_ROUTE_WILDCARD_CHAT_ID) {
          return (
            <Tooltip title={copy.wildcardTooltip}>
              <Tag color="gold" icon={<StarOutlined />}>
                {copy.wildcardBadge}
              </Tag>
            </Tooltip>
          );
        }
        return (
          <Space size={4}>
            <Tooltip title={chatId}>
              <Text
                code
                ellipsis
                style={{ maxWidth: 160, display: 'inline-block', verticalAlign: 'middle' }}
              >
                {chatId}
              </Text>
            </Tooltip>
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              onClick={() => void handleCopy(chatId)}
              aria-label={chatId}
            />
          </Space>
        );
      },
    },
    {
      title: copy.colEmployee,
      dataIndex: 'employeeId',
      key: 'employeeId',
      width: 220,
      render: (_: string, record) =>
        renderEmployeeCell(record.employeeId, record.employeeName),
    },
    {
      title: copy.colMode,
      dataIndex: 'mode',
      key: 'mode',
      width: 150,
      render: (mode: ChannelRouteMode) => renderModeTag(mode),
    },
    {
      title: copy.colWebhook,
      dataIndex: 'replyWebhookUrl',
      key: 'replyWebhookUrl',
      width: 220,
      render: (url: string | null) =>
        url ? (
          <Space size={4}>
            <LinkOutlined style={{ color: token.colorSuccess }} />
            <Tooltip title={url}>
              <Text
                ellipsis
                style={{ maxWidth: 165, display: 'inline-block', verticalAlign: 'middle' }}
              >
                {url}
              </Text>
            </Tooltip>
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              onClick={() => void handleCopy(url)}
              aria-label={copy.webhookConfigured}
            />
          </Space>
        ) : (
          <Text type="secondary">{copy.webhookDefault}</Text>
        ),
    },
    {
      title: copy.colEnabled,
      dataIndex: 'enabled',
      key: 'enabled',
      width: 90,
      align: 'center',
      render: (enabled: boolean, record) => (
        <Switch
          size="small"
          checked={enabled}
          loading={togglingRuleId === record.id}
          onChange={(checked) => void handleToggleEnabled(record, checked)}
        />
      ),
    },
    {
      title: copy.colActions,
      key: 'actions',
      width: 140,
      fixed: 'right',
      render: (_, record) => (
        <Space size={4}>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => openEditModal(record)}
          >
            {copy.edit}
          </Button>
          <Popconfirm
            title={copy.deleteConfirmTitle}
            description={copy.deleteConfirmDesc}
            okText={copy.confirmDeleteOk}
            cancelText={copy.cancel}
            okButtonProps={{ danger: true, loading: deletingRuleId === record.id }}
            onConfirm={() => handleDeleteRule(record)}
          >
            <Button
              type="link"
              size="small"
              danger
              icon={<DeleteOutlined />}
              loading={deletingRuleId === record.id}
            >
              {copy.delete}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const bindingColumns: ColumnsType<ChannelSessionBindingView> = [
    {
      title: copy.colPlatform,
      dataIndex: 'platform',
      key: 'platform',
      width: 105,
      render: (platform: ChannelRoutePlatform) => renderPlatformTag(platform),
    },
    {
      title: copy.colThreadInfo,
      key: 'thread',
      width: 240,
      render: (_, record) => (
        <Space orientation="vertical" size={2}>
          <Space size={4}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.chatLabel}:
            </Text>
            <Tooltip title={record.externalChatId}>
              <Text
                code
                ellipsis
                style={{ fontSize: 12, maxWidth: 155, display: 'inline-block' }}
              >
                {record.externalChatId}
              </Text>
            </Tooltip>
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              onClick={() => void handleCopy(record.externalChatId)}
              aria-label={record.externalChatId}
            />
          </Space>
          <Space size={4}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.threadLabel}:
            </Text>
            <Tooltip title={record.externalThreadId}>
              <Text
                code
                ellipsis
                style={{ fontSize: 12, maxWidth: 155, display: 'inline-block' }}
              >
                {record.externalThreadId}
              </Text>
            </Tooltip>
          </Space>
        </Space>
      ),
    },
    {
      title: copy.colSession,
      dataIndex: 'sessionId',
      key: 'sessionId',
      width: 230,
      render: (sessionId: string) => {
        const href = workbenchSessionPath(sessionId);
        return (
          <Space orientation="vertical" size={2}>
            <Space size={4}>
              <Tooltip title={sessionId}>
                <Text code style={{ fontSize: 12 }}>
                  {shortId(sessionId)}
                </Text>
              </Tooltip>
              <Button
                type="text"
                size="small"
                icon={<CopyOutlined />}
                onClick={() => void handleCopy(sessionId)}
                aria-label={sessionId}
              />
            </Space>
            {inRouter ? (
              <Link to={href} style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ExportOutlined />
                <span>{copy.openSession}</span>
              </Link>
            ) : (
              <a href={href} style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ExportOutlined />
                <span>{copy.openSession}</span>
              </a>
            )}
          </Space>
        );
      },
    },
    {
      title: copy.colBindingEmployee,
      dataIndex: 'employeeId',
      key: 'employeeId',
      width: 220,
      render: (_: string, record) =>
        renderEmployeeCell(
          record.employeeId,
          record.employeeName,
          `${copy.initiatorPrefix}${record.userId}`,
        ),
    },
    {
      title: copy.colReceiptStatus,
      dataIndex: 'lastReceiptStatus',
      key: 'lastReceiptStatus',
      width: 220,
      render: (_: ChannelReceiptStatus | null, record) => renderReceiptStatus(record),
    },
    {
      title: copy.colLastReceiptAt,
      dataIndex: 'lastReceiptAt',
      key: 'lastReceiptAt',
      width: 190,
      render: (lastReceiptAt: string | null, record) => (
        <Space orientation="vertical" size={0}>
          <Text>{lastReceiptAt ? formatDateTime(lastReceiptAt) : '—'}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.lastActivePrefix} {formatDateTime(record.updatedAt)}
          </Text>
        </Space>
      ),
    },
  ];

  // ── 模拟测试结果横幅 ────────────────────────────────────────────────────────
  const renderTestMatchResult = () => {
    if (!testResult) return null;

    if (!testResult.matched || !testResult.rule) {
      return (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 12 }}
          title={
            <Space wrap size={8}>
              <Text strong>{copy.testerNoneBadge}</Text>
              {renderPlatformTag(testResult.platform)}
              <Text code>{testResult.externalChatId}</Text>
            </Space>
          }
          description={copy.testerNoneDesc}
          action={
            <Button
              size="small"
              type="primary"
              ghost
              icon={<PlusOutlined />}
              onClick={() =>
                openCreateModal({
                  platform: testResult.platform,
                  externalChatId: testResult.externalChatId,
                })
              }
            >
              {copy.testerCreateForChat}
            </Button>
          }
        />
      );
    }

    const matchedRule = testResult.rule;
    const isWildcard = testResult.matchType === 'wildcard';
    const employeeLabel =
      matchedRule.employeeName ??
      employeeNameMap.get(matchedRule.employeeId) ??
      shortId(matchedRule.employeeId);

    return (
      <Alert
        type={isWildcard ? 'info' : 'success'}
        showIcon
        style={{ marginTop: 12 }}
        title={
          <Space wrap size={8}>
            <Tag color={isWildcard ? 'gold' : 'success'}>
              {isWildcard ? copy.testerWildcardBadge : copy.testerExactBadge}
            </Tag>
            <Text strong>{matchedRule.name}</Text>
            {renderPlatformTag(matchedRule.platform)}
            {matchedRule.externalChatId === CHANNEL_ROUTE_WILDCARD_CHAT_ID ? (
              <Tag color="gold">{copy.wildcardBadge}</Tag>
            ) : (
              <Text code>{matchedRule.externalChatId}</Text>
            )}
          </Space>
        }
        description={
          <Space wrap size={16} style={{ marginTop: 4 }}>
            <span>
              <Text type="secondary">{copy.testerMatchedEmployee}: </Text>
              <Text strong>{employeeLabel}</Text>{' '}
              <Text type="secondary" code style={{ fontSize: 12 }}>
                {shortId(matchedRule.employeeId)}
              </Text>
            </span>
            <span>
              <Text type="secondary">{copy.testerMatchedMode}: </Text>
              {renderModeTag(matchedRule.mode)}
            </span>
            <span>
              <Text type="secondary">{copy.testerMatchedWebhook}: </Text>
              <Text>{matchedRule.replyWebhookUrl ? copy.webhookConfigured : copy.webhookDefault}</Text>
            </span>
          </Space>
        }
      />
    );
  };

  if (blockedByNonAdmin) {
    return (
      <Card>
        <Alert
          type="warning"
          showIcon
          title={copy.adminOnlyTitle}
          description={copy.adminOnlyDesc}
        />
      </Card>
    );
  }

  return (
    <Card
      styles={{ body: { padding: 20 } }}
      data-testid="channel-routes-panel"
    >
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        {/* 顶部标题与概览统计 */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <Title level={5} style={{ margin: 0 }}>
              {copy.panelTitle}
            </Title>
            <Text type="secondary" style={{ fontSize: 13 }}>
              {copy.panelDesc}
            </Text>
          </div>
          <Space wrap size={8}>
            <Tag color="default">
              {copy.summaryRules}: {ruleMetrics.total}
            </Tag>
            <Tag color="success">
              {copy.summaryEnabled}: {ruleMetrics.enabledCount}
            </Tag>
            <Tag color="gold">
              {copy.summaryWildcards}: {ruleMetrics.wildcardCount}
            </Tag>
          </Space>
        </div>

        <Tabs
          activeKey={activeTab}
          onChange={(key) => setActiveTab(key as PanelTabKey)}
          items={[
            {
              key: 'rules',
              label: (
                <Space size={6}>
                  <MessageOutlined />
                  <span>{copy.tabRules}</span>
                  <Badge
                    count={rulesTotal}
                    showZero
                    color={token.colorPrimary}
                    style={{ boxShadow: 'none' }}
                  />
                </Space>
              ),
              children: (
                <Space orientation="vertical" size={16} style={{ width: '100%' }}>
                  {/* 轻量入站路由模拟测试栏 */}
                  <div
                    style={{
                      padding: '12px 16px',
                      borderRadius: token.borderRadiusLG,
                      background: token.colorFillQuaternary,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 8,
                        }}
                      >
                        <Space size={6}>
                          <ExperimentOutlined style={{ color: token.colorPrimary }} />
                          <Text strong>{copy.testerTitle}</Text>
                        </Space>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.testerHint}
                        </Text>
                      </div>
                      <Space wrap size={8} style={{ width: '100%' }}>
                        <Select<ChannelRoutePlatform>
                          value={testPlatform}
                          onChange={(val) => {
                            setTestPlatform(val);
                            setTestResult(null);
                          }}
                          options={platformOptions}
                          placeholder={copy.testerPlatformPlaceholder}
                          style={{ width: 140 }}
                        />
                        <Input
                          value={testChatId}
                          onChange={(e) => setTestChatId(e.target.value)}
                          onPressEnter={() => void handleTestMatch()}
                          placeholder={copy.testerChatPlaceholder}
                          allowClear
                          maxLength={CHANNEL_CHAT_ID_MAX_LENGTH}
                          style={{ width: 320, maxWidth: '100%' }}
                        />
                        <Button
                          type="primary"
                          ghost
                          icon={<SendOutlined />}
                          loading={testingMatch}
                          onClick={() => void handleTestMatch()}
                        >
                          {copy.testerSubmit}
                        </Button>
                        {testResult ? (
                          <Button
                            onClick={() => {
                              setTestResult(null);
                              setTestChatId('');
                            }}
                          >
                            {copy.testerClear}
                          </Button>
                        ) : null}
                      </Space>
                    </Space>
                    {renderTestMatchResult()}
                  </div>

                  {/* 筛选与新建操作栏 */}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                    }}
                  >
                    <Space wrap size={8}>
                      <Select<ChannelRoutePlatform | 'all'>
                        value={rulePlatformFilter}
                        onChange={setRulePlatformFilter}
                        style={{ width: 140 }}
                        options={[
                          { value: 'all', label: copy.filterAllPlatforms },
                          ...platformOptions,
                        ]}
                      />
                      <Select<EnabledFilter>
                        value={ruleEnabledFilter}
                        onChange={setRuleEnabledFilter}
                        style={{ width: 130 }}
                        options={[
                          { value: 'all', label: copy.filterAllStatus },
                          { value: 'enabled', label: copy.filterEnabled },
                          { value: 'disabled', label: copy.filterDisabled },
                        ]}
                      />
                      <Input
                        value={ruleKeyword}
                        onChange={(e) => setRuleKeyword(e.target.value)}
                        placeholder={copy.searchRulesPlaceholder}
                        prefix={<SearchOutlined />}
                        allowClear
                        style={{ width: 240 }}
                      />
                    </Space>
                    <Space size={8}>
                      <Button
                        icon={<ReloadOutlined />}
                        loading={rulesLoading}
                        onClick={() => void fetchRules()}
                      >
                        {copy.refresh}
                      </Button>
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        onClick={() => openCreateModal()}
                      >
                        {copy.newRule}
                      </Button>
                    </Space>
                  </div>

                  {/* 错误态 / 规则列表 */}
                  {rulesError ? (
                    <StateError
                      error={rulesError}
                      title={copy.loadRulesFailed}
                      onRetry={() => void fetchRules()}
                    />
                  ) : (
                    <Table<ChannelRouteRuleView>
                      rowKey="id"
                      size="middle"
                      loading={rulesLoading}
                      columns={ruleColumns}
                      dataSource={filteredRules}
                      scroll={{ x: 1220 }}
                      pagination={{
                        pageSize: 10,
                        showSizeChanger: true,
                        showTotal: copy.totalRecords,
                      }}
                      locale={{
                        emptyText: <Empty description={copy.emptyRules} />,
                      }}
                    />
                  )}
                </Space>
              ),
            },
            {
              key: 'bindings',
              label: (
                <Space size={6}>
                  <LinkOutlined />
                  <span>{copy.tabBindings}</span>
                  {bindingCounts.failed > 0 ? (
                    <Badge count={bindingCounts.failed} status="error" />
                  ) : null}
                </Space>
              ),
              children: (
                <Space orientation="vertical" size={16} style={{ width: '100%' }}>
                  {/* 绑定筛选栏 */}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                    }}
                  >
                    <Space wrap size={8}>
                      <Select<ChannelRoutePlatform | 'all'>
                        value={bindingPlatformFilter}
                        onChange={setBindingPlatformFilter}
                        style={{ width: 140 }}
                        options={[
                          { value: 'all', label: copy.filterAllPlatforms },
                          ...platformOptions,
                        ]}
                      />
                      <Select<ReceiptFilter>
                        value={bindingReceiptFilter}
                        onChange={setBindingReceiptFilter}
                        style={{ width: 160 }}
                        options={[
                          { value: 'all', label: `${copy.receiptAll} (${bindings.length})` },
                          { value: 'sent', label: `${copy.receiptSent} (${bindingCounts.sent})` },
                          {
                            value: 'pending',
                            label: `${copy.receiptPending} (${bindingCounts.pending})`,
                          },
                          {
                            value: 'failed',
                            label: `${copy.receiptFailed} (${bindingCounts.failed})`,
                          },
                          { value: 'none', label: `${copy.receiptNone} (${bindingCounts.none})` },
                        ]}
                      />
                      <Select<number>
                        value={bindingLimit}
                        onChange={setBindingLimit}
                        style={{ width: 140 }}
                        options={BINDING_LIMIT_OPTIONS.map((n) => ({
                          value: n,
                          label: `${copy.limitPrefix} ${n} ${copy.limitUnit}`,
                        }))}
                      />
                      <Input
                        value={bindingKeyword}
                        onChange={(e) => setBindingKeyword(e.target.value)}
                        placeholder={copy.searchBindingsPlaceholder}
                        prefix={<SearchOutlined />}
                        allowClear
                        style={{ width: 250 }}
                      />
                    </Space>
                    <Space size={8}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.totalRecords(bindingsTotal)}
                      </Text>
                      <Button
                        icon={<ReloadOutlined />}
                        loading={bindingsLoading}
                        onClick={() => void fetchBindings()}
                      >
                        {copy.refresh}
                      </Button>
                    </Space>
                  </div>

                  {/* 错误态 / 线程绑定与回执列表 */}
                  {bindingsError ? (
                    <StateError
                      error={bindingsError}
                      title={copy.loadBindingsFailed}
                      onRetry={() => void fetchBindings()}
                    />
                  ) : (
                    <Table<ChannelSessionBindingView>
                      rowKey="id"
                      size="middle"
                      loading={bindingsLoading}
                      columns={bindingColumns}
                      dataSource={filteredBindings}
                      scroll={{ x: 1180 }}
                      pagination={{
                        pageSize: 15,
                        showSizeChanger: true,
                        showTotal: copy.totalRecords,
                      }}
                      locale={{
                        emptyText: <Empty description={copy.emptyBindings} />,
                      }}
                    />
                  )}
                </Space>
              ),
            },
            {
              key: 'pairings',
              label: (
                <Space size={6}>
                  <SafetyCertificateOutlined />
                  <span>{copy.tabPairings}</span>
                  {pendingPairingsCount > 0 ? (
                    <Badge
                      count={pendingPairingsCount}
                      color={token.colorWarning}
                      style={{ boxShadow: 'none' }}
                    />
                  ) : null}
                </Space>
              ),
              children: (
                <ImPairingsSection onPendingCountChange={setPendingPairingsCount} />
              ),
            },
          ]}
        />
      </Space>

      {/* 新建 / 编辑入站路由规则弹窗 */}
      <Modal
        open={modalOpen}
        title={editingRule ? copy.modalEditTitle : copy.modalCreateTitle}
        okText={editingRule ? copy.save : copy.create}
        cancelText={copy.cancel}
        confirmLoading={savingRule}
        destroyOnHidden
        width={600}
        onCancel={() => {
          setModalOpen(false);
          setEditingRule(null);
        }}
        onOk={() => void handleSaveRule()}
      >
        <Form<RuleFormValues>
          form={form}
          layout="vertical"
          initialValues={{
            platform: CHANNEL_ROUTE_PLATFORMS[0],
            mode: 'employee_chat',
            enabled: true,
          }}
        >
          <Form.Item
            name="name"
            label={copy.fieldName}
            rules={[
              { required: true, whitespace: true, message: copy.fieldNameRequired },
              { max: CHANNEL_RULE_NAME_MAX_LENGTH },
            ]}
          >
            <Input
              placeholder={copy.fieldNamePlaceholder}
              maxLength={CHANNEL_RULE_NAME_MAX_LENGTH}
            />
          </Form.Item>

          <Form.Item
            name="platform"
            label={copy.fieldPlatform}
            rules={[{ required: true, message: copy.fieldPlatformRequired }]}
          >
            <Select options={platformOptions} />
          </Form.Item>

          <Form.Item
            label={
              <Space size={8}>
                <span>{copy.fieldChatId}</span>
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, height: 'auto' }}
                  onClick={() =>
                    form.setFieldValue('externalChatId', CHANNEL_ROUTE_WILDCARD_CHAT_ID)
                  }
                >
                  {copy.fieldChatIdSetWildcard}
                </Button>
              </Space>
            }
            name="externalChatId"
            extra={copy.fieldChatIdExtra}
            rules={[
              { required: true, whitespace: true, message: copy.fieldChatIdRequired },
              { max: CHANNEL_CHAT_ID_MAX_LENGTH },
            ]}
          >
            <Input
              placeholder={copy.fieldChatIdPlaceholder}
              maxLength={CHANNEL_CHAT_ID_MAX_LENGTH}
            />
          </Form.Item>

          <Form.Item
            label={
              <Space size={8}>
                <span>{copy.fieldEmployee}</span>
                {employees.length > 0 ? (
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0, height: 'auto' }}
                    onClick={() => setManualEmployeeInput((prev) => !prev)}
                  >
                    {manualEmployeeInput
                      ? copy.fieldEmployeeSwitchSelect
                      : copy.fieldEmployeeSwitchManual}
                  </Button>
                ) : null}
              </Space>
            }
            name="employeeId"
            rules={[
              { required: true, whitespace: true, message: copy.fieldEmployeeRequired },
              {
                validator: (_, value: string | undefined) => {
                  if (!value || isUuidShape(value)) return Promise.resolve();
                  return Promise.reject(new Error(copy.fieldEmployeeInvalidUuid));
                },
              },
            ]}
          >
            {!manualEmployeeInput && employees.length > 0 ? (
              <Select
                showSearch
                loading={employeesLoading}
                placeholder={copy.fieldEmployeePlaceholder}
                options={employeeSelectOptions}
                optionFilterProp="label"
              />
            ) : (
              <Input placeholder={copy.fieldEmployeeManualPlaceholder} />
            )}
          </Form.Item>

          <Form.Item name="mode" label={copy.fieldMode}>
            <Radio.Group style={{ width: '100%' }}>
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                <Radio value="employee_chat">
                  <Space orientation="vertical" size={0}>
                    <Text strong>{copy.modeEmployeeChat}</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.modeEmployeeChatDesc}
                    </Text>
                  </Space>
                </Radio>
                <Radio value="preview_only">
                  <Space orientation="vertical" size={0}>
                    <Text strong>{copy.modePreviewOnly}</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.modePreviewOnlyDesc}
                    </Text>
                  </Space>
                </Radio>
              </Space>
            </Radio.Group>
          </Form.Item>

          <Form.Item
            name="replyWebhookUrl"
            label={copy.fieldWebhook}
            extra={copy.fieldWebhookExtra}
            rules={[
              { max: CHANNEL_WEBHOOK_URL_MAX_LENGTH },
              {
                validator: (_, value: string | undefined) => {
                  if (isValidReplyWebhookUrl(value)) return Promise.resolve();
                  return Promise.reject(new Error(copy.fieldWebhookInvalid));
                },
              },
            ]}
          >
            <Input
              placeholder={copy.fieldWebhookPlaceholder}
              maxLength={CHANNEL_WEBHOOK_URL_MAX_LENGTH}
              allowClear
            />
          </Form.Item>

          <Form.Item name="enabled" label={copy.fieldEnabled} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}

export default ChannelRoutesPanel;
