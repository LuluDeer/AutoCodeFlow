// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2499 > 900、KeyPoolAndBudgetsPanel@L539 函数体 2111 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Row,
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
  CheckCircleOutlined,
  ClockCircleOutlined,
  DeleteOutlined,
  DollarOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  InfoCircleOutlined,
  KeyOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  StopOutlined,
  SyncOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT,
  MAX_BUDGET_NOTE_LENGTH,
  MAX_KEY_LABEL_LENGTH,
  MAX_KEY_WEIGHT,
  MIN_KEY_WEIGHT,
  PROVIDER_ID_PATTERN,
  aiKeyPoolOpsApi,
  formatCompactTokens,
  formatUsdAmount,
  hasConfiguredProviderBudget,
  mergeProviderBudgetRules,
  type AiKeyPoolEntry,
  type AiKeyPoolStrategy,
  type AiKeyStatus,
  type AiOpsProviderCardSnapshot,
  type ModelCooldownItem,
  type ProviderBudgetHealthState,
  type ProviderBudgetRuleInput,
  type ProviderBudgetStatus,
  type UpdateAiKeyStatePayload,
} from '../../../api/aiKeyPoolOps';
import StateError from '../../../components/StateError';
import { useVisibleNow } from '../../../hooks/useVisibleNow';
import { showApiError } from '../../../utils/error';
import { groupDigits } from '../../../utils/number-format';
import { useRaceGuard } from '../../../utils/raceGuard';
import {
  formatDateTime,
  formatDuration,
  formatShortTime,
} from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';

const { Text } = Typography;

const MONO_FONT =
  "'Fira Code', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

export interface KeyPoolAndBudgetsPanelProps {
  /** 可选默认聚焦的 Provider ID（留空时默认展示全部 Provider）。 */
  defaultProviderId?: string;
}

type BudgetFilterKind = 'all' | 'exceeded' | 'warning' | 'configured' | 'unlimited';
type KeyStatusFilter = 'all' | AiKeyStatus;

interface FlattenedKeyRow extends AiKeyPoolEntry {
  providerId: string;
  providerLabel: string;
  strategy: AiKeyPoolStrategy;
}

interface BudgetFormValues {
  providerId: string;
  enabled: boolean;
  dailyBudgetUsd: number | null;
  monthlyBudgetUsd: number | null;
  warnThresholdPercent: number;
  note: string;
}

interface KeyEditFormValues {
  weight: number;
  label: string;
  disabled: boolean;
  resetStatus: boolean;
}

// ─── 内置中英双语词典（自适应 i18n.language，不侵入全局 locales）────────────────

const ZH_TEXT = {
  // 顶栏与概览
  refreshAll: '刷新全部',
  lastUpdatedPrefix: '最近评估：',
  kpiBudgetsTitle: 'Provider 预算监控',
  kpiBudgetsConfigured: '已设上限',
  kpiBudgetsWarning: '预警',
  kpiBudgetsExceeded: '超限出池',
  kpiCooldownsTitle: '模型级隔离冷却',
  kpiCooldownsActive: '生效隔离项',
  kpiCooldownsRefusals: '累计拒绝',
  kpiKeyPoolTitle: 'Key 池三态健康',
  kpiKeysTotal: '池内 Key',
  kpiKeysOk: '健康',
  kpiKeysCooldown: '冷却',
  kpiKeysExhausted: '耗尽',
  kpiKeysDisabled: '禁用',

  // 区块 1：Provider 窗口预算与自动出池
  budgetSectionTitle: 'Provider 级窗口预算与自动出池监控',
  budgetSectionSub:
    '按 UTC+8 日历日 / 日历月窗口实时核算已计价 Token 成本，超限时自动跳过该 Provider 并回退备选链路。',
  budgetSearchPlaceholder: '按 Provider 名称或 ID 筛选…',
  budgetFilterAll: '全部',
  budgetFilterExceeded: '超限出池',
  budgetFilterWarning: '预警中',
  budgetFilterConfigured: '已设上限',
  budgetFilterUnlimited: '未设上限',
  budgetAddRule: '新增预算规则',
  budgetRefresh: '刷新预算',
  budgetEvictedBannerTitle: '检测到 {{count}} 个 Provider 已触发预算超限自动出池',
  budgetEvictedBannerDesc:
    '超限 Provider（{{providers}}）在调度路由中将被自动跳过；可调高预算上限或暂停规则以恢复入池。',
  budgetUnpricedNoticeTitle: '存在未配置单价的模型调用',
  budgetUnpricedNoticeDesc:
    '本月共有 {{count}} 次成功调用对应的模型未登记价目表，系统不会编造 USD 金额，仅计入未计价调用提示。',
  budgetLoadFailed: '加载 Provider 预算状态失败',
  budgetEmpty: '暂无 Provider 预算数据',
  budgetColProvider: 'Provider',
  budgetColStatus: '预算状态',
  budgetColDaily: '日窗口实耗 / 上限',
  budgetColMonthly: '月窗口实耗 / 上限',
  budgetColPolicy: '阈值与窗口',
  budgetColActions: '操作',
  budgetStatusOk: '正常',
  budgetStatusWarning: '接近上限预警',
  budgetStatusExceeded: '超限自动出池',
  budgetStatusUnlimited: '未设上限',
  budgetStatusPaused: '规则已暂停',
  budgetOverDaily: '日超限',
  budgetOverMonthly: '月超限',
  budgetUnlimitedLabel: '不限',
  budgetCallsUnit: '次',
  budgetTokensPrefix: 'Tokens',
  budgetUnpricedBadge: '未计价 {{count}} 次',
  budgetUnpricedTooltip:
    '本月有 {{count}} 次成功调用因模型未配置单价未折算为 USD（系统绝不编造花费）。请在模型价目表中补齐对应单价。',
  budgetWarnThreshold: '预警阈值 {{pct}}%',
  budgetWindowTooltipDay: '日窗口起点 (UTC+8)：',
  budgetWindowTooltipMonth: '月窗口起点 (UTC+8)：',
  budgetWindowTooltipEval: '评估时间：',
  budgetEditBtn: '编辑预算',
  budgetClearBtn: '清除规则',
  budgetClearConfirm: '清除「{{provider}}」的预算上限规则并恢复为不限制？',
  budgetClearSuccess: '已清除 {{provider}} 的预算规则',
  budgetSaveSuccess: '已保存 {{provider}} 的预算上限配置',

  // 预算编辑抽屉
  budgetDrawerEditTitle: '编辑预算上限 · {{provider}}',
  budgetDrawerCreateTitle: '新增 Provider 预算上限',
  budgetDrawerCurrentSpend: '当前窗口实耗参考',
  budgetDrawerFieldProvider: 'Provider ID',
  budgetDrawerFieldProviderPlaceholder: '选择已有 Provider 或输入小写 ID（如 openai）',
  budgetDrawerFieldProviderRequired: '请输入或选择 Provider ID',
  budgetDrawerFieldProviderPattern:
    '仅允许小写字母/数字开头，包含 a-z、0-9、.、_、-（最多 64 字符）',
  budgetDrawerCustomToggle: '手动输入 Provider ID',
  budgetDrawerSelectToggle: '从已注册 Provider 选择',
  budgetDrawerFieldEnabled: '启用预算上限与超限自动出池',
  budgetDrawerFieldEnabledHelp:
    '开启后，一旦日或月实耗达到上限，该 Provider 将自动出池跳过。',
  budgetDrawerFieldDaily: '日预算上限（USD）',
  budgetDrawerFieldMonthly: '月预算上限（USD）',
  budgetDrawerFieldUsdPlaceholder: '留空表示不限制',
  budgetDrawerFieldUsdInvalid: '预算上限必须为大于 0 的数值，或留空表示不限制',
  budgetDrawerFieldWarn: '预警阈值百分比（1–100%）',
  budgetDrawerFieldWarnHelp: '日或月利用率达到该阈值时状态变为橙色预警。',
  budgetDrawerFieldNote: '备注（可选）',
  budgetDrawerFieldNotePlaceholder: '例如：生产主力池预算闸，超限后切备选 Provider',
  budgetDrawerNoCapHint:
    '提示：日预算与月预算均留空时，该 Provider 仍处于「未设上限」状态，不会触发自动出池。',
  budgetDrawerCancel: '取消',
  budgetDrawerSave: '保存配置',

  // 区块 2A：模型级隔离冷却
  cooldownSectionTitle: '模型级隔离冷却管理',
  cooldownSectionSub:
    '单模型 404（模型不存在/无权限）或 429 限流仅隔离 (Provider, Model, Key)，不污染同 Provider / 同 Key 下的其他健康模型。',
  cooldownFilterProvider: '按 Provider 筛选',
  cooldownFilterModel: '按模型名过滤（如 gpt-4o）…',
  cooldownSearchBtn: '查询',
  cooldownResetFilter: '重置筛选',
  cooldownClearAllBtn: '一键全部解除',
  cooldownClearAllConfirm:
    '确定一键解除全部 {{count}} 条生效中的模型级隔离冷却？解除后对应模型将立即恢复可调度。',
  cooldownClearAllSuccess: '已解除 {{count}} 条模型级隔离冷却',
  cooldownClearOneBtn: '解除冷却',
  cooldownClearOneSuccess: '已解除 {{provider}} / {{model}} 的隔离冷却',
  cooldownLoadFailed: '加载模型级隔离冷却列表失败',
  cooldownEmpty: '当前无生效中的模型级隔离冷却，所有已配置模型均可正常路由。',
  cooldownEmptyFiltered: '当前筛选条件下无生效的模型级隔离冷却。',
  cooldownColProvider: 'Provider',
  cooldownColModel: '模型',
  cooldownColKey: '隔离作用域 / Key 指纹',
  cooldownColRemaining: '剩余冷却时间',
  cooldownColRefusals: '拒绝次数',
  cooldownColReason: '隔离原因',
  cooldownColActions: '操作',
  cooldownProviderWide: 'Provider 级（全 Key）',
  cooldownExpiredPending: '已到期（刷新消失）',
  cooldownUntilPrefix: '截止：',
  cooldownUpdatedPrefix: '更新：',
  cooldownRefusalUnit: '次',

  // 区块 2B：Key 池三态健康与快捷运维
  keyPoolSectionTitle: 'Key 池三态健康与快捷运维',
  keyPoolSectionSub:
    '实时查看各 Provider 多 Key 池的 ok / cooldown / exhausted / disabled 状态，支持快捷调整加权调度权重、备注与一键重置耗尽态。',
  keyPoolAllProviders: '全部 Provider',
  keyPoolFilterAll: '全部',
  keyPoolFilterOk: '健康 ok',
  keyPoolFilterCooldown: '冷却 cooldown',
  keyPoolFilterExhausted: '耗尽 exhausted',
  keyPoolFilterDisabled: '禁用 disabled',
  keyPoolRefresh: '刷新 Key 池',
  keyPoolLoadFailed: '加载 Key 池健康状态失败',
  keyPoolEmpty: '当前筛选下没有 Key 记录（可在「多 Key 池」页签录入密钥）。',
  keyPoolColProviderKey: 'Provider / Key 指纹',
  keyPoolColHealth: '三态健康',
  keyPoolColWeightLabel: '权重 / 备注',
  keyPoolColTraffic: '调用 / 失败',
  keyPoolColActions: '快捷操作',
  keyPoolStatusOk: '健康 (ok)',
  keyPoolStatusCooldown: '冷却中 (cooldown)',
  keyPoolStatusExhausted: '额度耗尽 (exhausted)',
  keyPoolStatusDisabled: '人工禁用 (disabled)',
  keyPoolNotInPool: '已移出密钥列表',
  keyPoolWeightTag: '权重 {{weight}}',
  keyPoolConsecutiveFail: '连败 {{count}}',
  keyPoolLastSuccess: '最近成功：',
  keyPoolLastFailure: '最近失败：',
  keyPoolResetBtn: '重置为健康',
  keyPoolEditBtn: '权重/备注',
  keyPoolDisableBtn: '禁用',
  keyPoolEnableBtn: '启用',
  keyPoolDisableConfirm: '禁用指纹 {{fp}} 的 Key？禁用期间不会参与路由调度。',
  keyPoolResetSuccess: '已重置 Key {{fp}} 状态为健康 (ok)',
  keyPoolDisableSuccess: '已禁用 Key {{fp}}',
  keyPoolEnableSuccess: '已启用 Key {{fp}}',
  keyPoolUpdateSuccess: '已更新 Key {{fp}} 配置',

  // Key 编辑弹窗
  keyModalTitle: '编辑 Key 属性 · {{fp}}',
  keyModalFieldWeight: '调度权重（1–100）',
  keyModalFieldWeightHelp:
    '在 weighted 策略下按平滑加权比例分配流量，数值越大权重越高。',
  keyModalFieldLabel: '备注标签（最多 64 字符）',
  keyModalFieldLabelPlaceholder: '例如：主账号-Tier3 / 备用额度 Key',
  keyModalFieldDisabled: '人工禁用该 Key',
  keyModalFieldReset: '同时重置耗尽 / 冷却状态为 ok',
  keyModalFieldResetHelp: '将清空冷却截止时间、连续失败计数与最近错误类型。',
  keyModalConflictHint: '人工禁用开启时不可同时重置为健康状态。',
  keyModalCancel: '取消',
  keyModalSave: '保存修改',

  // 调度策略名称
  strategyRoundRobin: '轮询 (round_robin)',
  strategyDrain: '优先耗尽 (drain)',
  strategyWeighted: '加权平滑 (weighted)',
  strategyLeastError: '最少失败 (least_error)',
};

type TextDict = typeof ZH_TEXT;

const EN_TEXT: TextDict = {
  refreshAll: 'Refresh All',
  lastUpdatedPrefix: 'Last evaluated: ',
  kpiBudgetsTitle: 'Provider Budgets',
  kpiBudgetsConfigured: 'Configured',
  kpiBudgetsWarning: 'Warning',
  kpiBudgetsExceeded: 'Evicted',
  kpiCooldownsTitle: 'Model Cooldowns',
  kpiCooldownsActive: 'Active Isolations',
  kpiCooldownsRefusals: 'Total Refusals',
  kpiKeyPoolTitle: 'Key Pool Health',
  kpiKeysTotal: 'Total Keys',
  kpiKeysOk: 'OK',
  kpiKeysCooldown: 'Cooldown',
  kpiKeysExhausted: 'Exhausted',
  kpiKeysDisabled: 'Disabled',

  budgetSectionTitle: 'Provider Window Budgets & Auto-Eviction',
  budgetSectionSub:
    'Tracks priced token spend over UTC+8 calendar day/month windows and automatically evicts over-budget providers to fallback routes.',
  budgetSearchPlaceholder: 'Filter by provider name or ID…',
  budgetFilterAll: 'All',
  budgetFilterExceeded: 'Evicted',
  budgetFilterWarning: 'Warning',
  budgetFilterConfigured: 'Configured',
  budgetFilterUnlimited: 'Unlimited',
  budgetAddRule: 'Add Budget Rule',
  budgetRefresh: 'Refresh Budgets',
  budgetEvictedBannerTitle:
    '{{count}} provider(s) exceeded budget and were auto-evicted from routing',
  budgetEvictedBannerDesc:
    'Auto-evicted providers ({{providers}}) are skipped during key-pool dispatch. Increase their cap or pause the rule to re-admit.',
  budgetUnpricedNoticeTitle: 'Unpriced model calls detected',
  budgetUnpricedNoticeDesc:
    '{{count}} successful calls this month used models without a configured price entry. Spend is never fabricated and is excluded from USD totals.',
  budgetLoadFailed: 'Failed to load provider budget statuses',
  budgetEmpty: 'No provider budget records available',
  budgetColProvider: 'Provider',
  budgetColStatus: 'Budget Status',
  budgetColDaily: 'Daily Spend / Cap',
  budgetColMonthly: 'Monthly Spend / Cap',
  budgetColPolicy: 'Threshold & Window',
  budgetColActions: 'Actions',
  budgetStatusOk: 'Healthy',
  budgetStatusWarning: 'Warning',
  budgetStatusExceeded: 'Exceeded · Evicted',
  budgetStatusUnlimited: 'Unlimited',
  budgetStatusPaused: 'Rule Paused',
  budgetOverDaily: 'Daily Cap Hit',
  budgetOverMonthly: 'Monthly Cap Hit',
  budgetUnlimitedLabel: 'Unlimited',
  budgetCallsUnit: 'calls',
  budgetTokensPrefix: 'Tokens',
  budgetUnpricedBadge: '{{count}} unpriced',
  budgetUnpricedTooltip:
    '{{count}} successful calls this month had no model price entry and were excluded from USD cost (never fabricated). Add prices to the model price book.',
  budgetWarnThreshold: 'Warn at {{pct}}%',
  budgetWindowTooltipDay: 'Day window start (UTC+8): ',
  budgetWindowTooltipMonth: 'Month window start (UTC+8): ',
  budgetWindowTooltipEval: 'Evaluated at: ',
  budgetEditBtn: 'Edit Budget',
  budgetClearBtn: 'Clear Rule',
  budgetClearConfirm:
    'Remove budget cap rule for "{{provider}}" and revert to unlimited?',
  budgetClearSuccess: 'Cleared budget rule for {{provider}}',
  budgetSaveSuccess: 'Saved budget configuration for {{provider}}',

  budgetDrawerEditTitle: 'Edit Budget Cap · {{provider}}',
  budgetDrawerCreateTitle: 'Add Provider Budget Rule',
  budgetDrawerCurrentSpend: 'Current Window Spend Reference',
  budgetDrawerFieldProvider: 'Provider ID',
  budgetDrawerFieldProviderPlaceholder:
    'Select a registered provider or enter lowercase ID (e.g. openai)',
  budgetDrawerFieldProviderRequired: 'Please select or enter a Provider ID',
  budgetDrawerFieldProviderPattern:
    'Must start with a-z/0-9 and only contain a-z, 0-9, ., _, - (max 64 chars)',
  budgetDrawerCustomToggle: 'Enter custom Provider ID',
  budgetDrawerSelectToggle: 'Pick from registered providers',
  budgetDrawerFieldEnabled: 'Enable budget cap & auto-eviction',
  budgetDrawerFieldEnabledHelp:
    'When enabled, reaching daily or monthly spend cap automatically skips this provider.',
  budgetDrawerFieldDaily: 'Daily Budget Cap (USD)',
  budgetDrawerFieldMonthly: 'Monthly Budget Cap (USD)',
  budgetDrawerFieldUsdPlaceholder: 'Leave blank for unlimited',
  budgetDrawerFieldUsdInvalid:
    'Budget cap must be a positive number (> 0), or blank for unlimited',
  budgetDrawerFieldWarn: 'Warning Threshold (1–100%)',
  budgetDrawerFieldWarnHelp:
    'Status turns orange warning once daily or monthly utilization reaches this threshold.',
  budgetDrawerFieldNote: 'Note (optional)',
  budgetDrawerFieldNotePlaceholder:
    'e.g. Primary production cap; spill over to backup provider when reached',
  budgetDrawerNoCapHint:
    'Note: Leaving both daily and monthly caps blank keeps this provider Unlimited and will not trigger auto-eviction.',
  budgetDrawerCancel: 'Cancel',
  budgetDrawerSave: 'Save Budget',

  cooldownSectionTitle: 'Model-Level Cooldown Isolation',
  cooldownSectionSub:
    'Single-model 404 (not found / no access) or 429 refusals isolate only (Provider, Model, Key) without affecting healthy models on the same provider or key.',
  cooldownFilterProvider: 'Filter by Provider',
  cooldownFilterModel: 'Filter by model (e.g. gpt-4o)…',
  cooldownSearchBtn: 'Filter',
  cooldownResetFilter: 'Reset',
  cooldownClearAllBtn: 'Clear All Cooldowns',
  cooldownClearAllConfirm:
    'Clear all {{count}} active model-level cooldown(s)? Those models will immediately re-enter routing.',
  cooldownClearAllSuccess: 'Cleared {{count}} model-level cooldown(s)',
  cooldownClearOneBtn: 'Release',
  cooldownClearOneSuccess: 'Released cooldown for {{provider}} / {{model}}',
  cooldownLoadFailed: 'Failed to load active model cooldowns',
  cooldownEmpty:
    'No active model-level cooldowns — all configured models are eligible for routing.',
  cooldownEmptyFiltered:
    'No active model-level cooldowns match the current filter.',
  cooldownColProvider: 'Provider',
  cooldownColModel: 'Model',
  cooldownColKey: 'Scope / Key Fingerprint',
  cooldownColRemaining: 'Remaining Cooldown',
  cooldownColRefusals: 'Refusals',
  cooldownColReason: 'Isolation Reason',
  cooldownColActions: 'Actions',
  cooldownProviderWide: 'Provider-wide (All Keys)',
  cooldownExpiredPending: 'Expired (refresh to clear)',
  cooldownUntilPrefix: 'Until: ',
  cooldownUpdatedPrefix: 'Updated: ',
  cooldownRefusalUnit: 'x',

  keyPoolSectionTitle: 'Key Pool Three-State Health & Quick Controls',
  keyPoolSectionSub:
    'Inspect ok / cooldown / exhausted / disabled states across provider key pools, adjust weighted scheduling weights/labels, or reset exhausted keys immediately.',
  keyPoolAllProviders: 'All Providers',
  keyPoolFilterAll: 'All',
  keyPoolFilterOk: 'OK',
  keyPoolFilterCooldown: 'Cooldown',
  keyPoolFilterExhausted: 'Exhausted',
  keyPoolFilterDisabled: 'Disabled',
  keyPoolRefresh: 'Refresh Key Pool',
  keyPoolLoadFailed: 'Failed to load key pool health state',
  keyPoolEmpty:
    'No keys match the current filter (add keys in the Multi-Key Pool tab).',
  keyPoolColProviderKey: 'Provider / Key Fingerprint',
  keyPoolColHealth: 'Three-State Health',
  keyPoolColWeightLabel: 'Weight / Label',
  keyPoolColTraffic: 'Calls / Failures',
  keyPoolColActions: 'Quick Actions',
  keyPoolStatusOk: 'Healthy (ok)',
  keyPoolStatusCooldown: 'Cooldown',
  keyPoolStatusExhausted: 'Exhausted',
  keyPoolStatusDisabled: 'Disabled',
  keyPoolNotInPool: 'Not in active pool',
  keyPoolWeightTag: 'W: {{weight}}',
  keyPoolConsecutiveFail: '{{count}} consec. fail',
  keyPoolLastSuccess: 'Last OK: ',
  keyPoolLastFailure: 'Last Fail: ',
  keyPoolResetBtn: 'Reset to OK',
  keyPoolEditBtn: 'Weight / Label',
  keyPoolDisableBtn: 'Disable',
  keyPoolEnableBtn: 'Enable',
  keyPoolDisableConfirm:
    'Disable key {{fp}}? It will be skipped during scheduling until re-enabled.',
  keyPoolResetSuccess: 'Reset key {{fp}} back to healthy (ok)',
  keyPoolDisableSuccess: 'Disabled key {{fp}}',
  keyPoolEnableSuccess: 'Enabled key {{fp}}',
  keyPoolUpdateSuccess: 'Updated key {{fp}} settings',

  keyModalTitle: 'Edit Key Settings · {{fp}}',
  keyModalFieldWeight: 'Scheduling Weight (1–100)',
  keyModalFieldWeightHelp:
    'Controls smooth weighted traffic ratio under the weighted pool strategy.',
  keyModalFieldLabel: 'Label / Note (max 64 chars)',
  keyModalFieldLabelPlaceholder: 'e.g. prod-tier3 / fallback-billing-key',
  keyModalFieldDisabled: 'Manually disable this key',
  keyModalFieldReset: 'Also reset exhausted / cooldown status to ok',
  keyModalFieldResetHelp:
    'Clears cooldown expiry, consecutive failure counter, and last error kind.',
  keyModalConflictHint:
    'Cannot reset to ok while manual disable is turned on.',
  keyModalCancel: 'Cancel',
  keyModalSave: 'Save Changes',

  strategyRoundRobin: 'Round Robin (round_robin)',
  strategyDrain: 'Drain First (drain)',
  strategyWeighted: 'Smooth Weighted (weighted)',
  strategyLeastError: 'Least Error (least_error)',
};

function interpolate(
  template: string,
  params: Record<string, string | number>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    params[key] !== undefined ? String(params[key]) : '',
  );
}

function strategyLabel(strategy: AiKeyPoolStrategy, copy: TextDict): string {
  switch (strategy) {
    case 'weighted':
      return copy.strategyWeighted;
    case 'drain':
      return copy.strategyDrain;
    case 'least_error':
      return copy.strategyLeastError;
    case 'round_robin':
    default:
      return copy.strategyRoundRobin;
  }
}

function computeRemainingMs(
  cooldownUntil: string | null,
  fallbackRemainingMs: number | undefined,
  nowMs: number,
): number {
  if (cooldownUntil) {
    const parsed = Date.parse(cooldownUntil);
    if (Number.isFinite(parsed)) {
      return Math.max(0, parsed - nowMs);
    }
  }
  return Math.max(0, fallbackRemainingMs ?? 0);
}

/**
 * UI-29：AI Key 池三态健康、模型级冷却隔离与 Provider 预算上限管理面板。
 *
 * 自包含面板，直接对接 W47-1 交付的后端真实端点：
 * - `GET/PUT /api/ai/ops/provider-budgets`
 * - `GET/DELETE /api/ai/ops/model-cooldowns`
 * - `GET /api/ai/ops/health-dashboard` & `PATCH /api/ai/ops/keys/:providerId/:fingerprint`
 */
export default function KeyPoolAndBudgetsPanel({
  defaultProviderId,
}: KeyPoolAndBudgetsPanelProps = {}) {
  const { i18n } = useTranslation();
  const isZh = (i18n.language || '').toLowerCase().startsWith('zh');
  const copy = isZh ? ZH_TEXT : EN_TEXT;
  const { token } = theme.useToken();

  const budgetGuard = useRaceGuard();
  const cooldownGuard = useRaceGuard();
  const dashboardGuard = useRaceGuard();

  // ── 核心服务端状态 ────────────────────────────────────────────────────────
  const [budgets, setBudgets] = useState<ProviderBudgetStatus[]>([]);
  const [budgetsLoading, setBudgetsLoading] = useState(false);
  const [budgetsError, setBudgetsError] = useState<unknown>(null);

  const [cooldowns, setCooldowns] = useState<ModelCooldownItem[]>([]);
  const [cooldownsLoading, setCooldownsLoading] = useState(false);
  const [cooldownsError, setCooldownsError] = useState<unknown>(null);

  const [providers, setProviders] = useState<AiOpsProviderCardSnapshot[]>([]);
  const [keysLoading, setKeysLoading] = useState(false);
  const [keysError, setKeysError] = useState<unknown>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  // ── 筛选态 ────────────────────────────────────────────────────────────────
  const [budgetSearch, setBudgetSearch] = useState('');
  const [budgetFilter, setBudgetFilter] = useState<BudgetFilterKind>('all');

  const [cooldownProviderFilter, setCooldownProviderFilter] = useState<
    string | undefined
  >(defaultProviderId || undefined);
  const [cooldownModelFilter, setCooldownModelFilter] = useState('');

  const [selectedKeyProvider, setSelectedKeyProvider] = useState<string>(
    defaultProviderId || '__all__',
  );
  const [keyStatusFilter, setKeyStatusFilter] = useState<KeyStatusFilter>('all');

  // ── 操作中状态 ────────────────────────────────────────────────────────────
  const [clearingAllCooldowns, setClearingAllCooldowns] = useState(false);
  const [clearingCooldownKey, setClearingCooldownKey] = useState<string | null>(
    null,
  );
  const [clearingBudgetId, setClearingBudgetId] = useState<string | null>(null);
  const [mutatingKeyId, setMutatingKeyId] = useState<string | null>(null);

  // ── 预算编辑抽屉状态 ──────────────────────────────────────────────────────
  const [budgetDrawerOpen, setBudgetDrawerOpen] = useState(false);
  const [budgetDrawerMode, setBudgetDrawerMode] = useState<'edit' | 'create'>(
    'edit',
  );
  const [editingBudgetTarget, setEditingBudgetTarget] =
    useState<ProviderBudgetStatus | null>(null);
  const [customProviderInput, setCustomProviderInput] = useState(false);
  const [budgetSaving, setBudgetSaving] = useState(false);
  const [budgetForm] = Form.useForm<BudgetFormValues>();

  // ── Key 快捷编辑弹窗状态 ──────────────────────────────────────────────────
  const [editingKeyRow, setEditingKeyRow] = useState<FlattenedKeyRow | null>(
    null,
  );
  const [keySaving, setKeySaving] = useState(false);
  const [keyForm] = Form.useForm<KeyEditFormValues>();
  const keyFormDisabledWatch = Form.useWatch('disabled', keyForm);

  // ── 数据拉取 ──────────────────────────────────────────────────────────────
  const loadBudgets = useCallback(async () => {
    const seq = budgetGuard.next();
    setBudgetsLoading(true);
    setBudgetsError(null);
    try {
      const list = await aiKeyPoolOpsApi.listProviderBudgets();
      if (!budgetGuard.isLatest(seq)) return;
      setBudgets(list);
      if (list[0]?.evaluatedAt) {
        setLastSyncedAt(list[0].evaluatedAt);
      }
    } catch (err) {
      if (!budgetGuard.isLatest(seq)) return;
      setBudgetsError(err);
      showApiError(err);
    } finally {
      if (budgetGuard.isLatest(seq)) setBudgetsLoading(false);
    }
  }, [budgetGuard]);

  const loadCooldowns = useCallback(
    async (providerOverride?: string, modelOverride?: string) => {
      const seq = cooldownGuard.next();
      setCooldownsLoading(true);
      setCooldownsError(null);
      try {
        const list = await aiKeyPoolOpsApi.listModelCooldowns({
          providerId: providerOverride,
          model: modelOverride,
        });
        if (!cooldownGuard.isLatest(seq)) return;
        setCooldowns(list);
      } catch (err) {
        if (!cooldownGuard.isLatest(seq)) return;
        setCooldownsError(err);
        showApiError(err);
      } finally {
        if (cooldownGuard.isLatest(seq)) setCooldownsLoading(false);
      }
    },
    [cooldownGuard],
  );

  const loadDashboardKeys = useCallback(async () => {
    const seq = dashboardGuard.next();
    setKeysLoading(true);
    setKeysError(null);
    try {
      const snap = await aiKeyPoolOpsApi.getHealthDashboard(1);
      if (!dashboardGuard.isLatest(seq)) return;
      setProviders(Array.isArray(snap.providers) ? snap.providers : []);
      if (snap.generatedAt) {
        setLastSyncedAt(snap.generatedAt);
      }
    } catch (err) {
      if (!dashboardGuard.isLatest(seq)) return;
      setKeysError(err);
      showApiError(err);
    } finally {
      if (dashboardGuard.isLatest(seq)) setKeysLoading(false);
    }
  }, [dashboardGuard]);

  const refreshAll = useCallback(async () => {
    await Promise.all([
      loadBudgets(),
      loadCooldowns(cooldownProviderFilter, cooldownModelFilter),
      loadDashboardKeys(),
    ]);
  }, [
    loadBudgets,
    loadCooldowns,
    loadDashboardKeys,
    cooldownProviderFilter,
    cooldownModelFilter,
  ]);

  useEffect(() => {
    void loadBudgets();
    void loadDashboardKeys();
  }, [loadBudgets, loadDashboardKeys]);

  useEffect(() => {
    void loadCooldowns(defaultProviderId || undefined, undefined);
  }, [loadCooldowns, defaultProviderId]);

  // ── 派生索引与汇总 ────────────────────────────────────────────────────────
  const providerMetaMap = useMemo(() => {
    const map = new Map<string, AiOpsProviderCardSnapshot>();
    for (const p of providers) {
      map.set(p.id.toLowerCase(), p);
    }
    return map;
  }, [providers]);

  const allKeyRows = useMemo<FlattenedKeyRow[]>(() => {
    const rows: FlattenedKeyRow[] = [];
    for (const p of providers) {
      const keys = p.keyPool?.keys ?? [];
      for (const k of keys) {
        rows.push({
          ...k,
          providerId: p.id,
          providerLabel: p.label || p.id,
          strategy: p.keyPool?.strategy ?? 'round_robin',
        });
      }
    }
    return rows;
  }, [providers]);

  const keyInfoLookup = useMemo(() => {
    const map = new Map<string, FlattenedKeyRow>();
    for (const row of allKeyRows) {
      map.set(`${row.providerId.toLowerCase()}::${row.fingerprint}`, row);
    }
    return map;
  }, [allKeyRows]);

  const hasActiveCountdown = useMemo(() => {
    if (cooldowns.length > 0) return true;
    return allKeyRows.some(
      (k) =>
        (k.status === 'cooldown' || k.status === 'exhausted' || k.inCooldown) &&
        Boolean(k.cooldownUntil),
    );
  }, [cooldowns, allKeyRows]);

  // 实时倒计时时钟：仅当存在活跃冷却项且标签页可见时 1s tick，切回前台立即校准
  const nowMs = useVisibleNow(hasActiveCountdown);

  const allKnownProviderOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of providers) {
      map.set(p.id, p.label && p.label !== p.id ? `${p.label} · ${p.id}` : p.id);
    }
    for (const b of budgets) {
      if (!map.has(b.providerId)) {
        map.set(b.providerId, b.providerId);
      }
    }
    for (const c of cooldowns) {
      if (!map.has(c.providerId)) {
        map.set(c.providerId, c.providerId);
      }
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([value, label]) => ({ value, label }));
  }, [providers, budgets, cooldowns]);

  // KPI 汇总统计
  const budgetSummary = useMemo(() => {
    let configured = 0;
    let warning = 0;
    let exceeded = 0;
    let totalUnpricedCalls = 0;
    const evictedProviders: string[] = [];

    for (const b of budgets) {
      if (hasConfiguredProviderBudget(b)) configured += 1;
      if (b.status === 'warning') warning += 1;
      if (b.status === 'exceeded' || b.overBudget) {
        exceeded += 1;
        evictedProviders.push(b.providerId);
      }
      totalUnpricedCalls += b.unpricedMonthlyCalls || 0;
    }
    return {
      total: budgets.length,
      configured,
      warning,
      exceeded,
      totalUnpricedCalls,
      evictedProviders,
    };
  }, [budgets]);

  const cooldownSummary = useMemo(() => {
    const totalRefusals = cooldowns.reduce(
      (sum, item) => sum + (item.refusalCount || 0),
      0,
    );
    return { active: cooldowns.length, totalRefusals };
  }, [cooldowns]);

  const keyPoolSummary = useMemo(() => {
    let ok = 0;
    let cooldown = 0;
    let exhausted = 0;
    let disabled = 0;
    for (const k of allKeyRows) {
      if (k.status === 'ok') ok += 1;
      else if (k.status === 'cooldown') cooldown += 1;
      else if (k.status === 'exhausted') exhausted += 1;
      else if (k.status === 'disabled') disabled += 1;
    }
    return {
      total: allKeyRows.length,
      ok,
      cooldown,
      exhausted,
      disabled,
    };
  }, [allKeyRows]);

  const filteredBudgets = useMemo(() => {
    const q = budgetSearch.trim().toLowerCase();
    return budgets.filter((item) => {
      if (budgetFilter === 'exceeded' && !(item.overBudget || item.status === 'exceeded')) {
        return false;
      }
      if (budgetFilter === 'warning' && item.status !== 'warning') {
        return false;
      }
      if (budgetFilter === 'configured' && !hasConfiguredProviderBudget(item)) {
        return false;
      }
      if (budgetFilter === 'unlimited' && hasConfiguredProviderBudget(item)) {
        return false;
      }
      if (!q) return true;
      const meta = providerMetaMap.get(item.providerId.toLowerCase());
      return (
        item.providerId.toLowerCase().includes(q) ||
        (meta?.label ?? '').toLowerCase().includes(q) ||
        (item.note ?? '').toLowerCase().includes(q)
      );
    });
  }, [budgets, budgetFilter, budgetSearch, providerMetaMap]);

  const filteredKeyRows = useMemo(() => {
    return allKeyRows.filter((row) => {
      if (
        selectedKeyProvider !== '__all__' &&
        row.providerId !== selectedKeyProvider
      ) {
        return false;
      }
      if (keyStatusFilter !== 'all' && row.status !== keyStatusFilter) {
        return false;
      }
      return true;
    });
  }, [allKeyRows, selectedKeyProvider, keyStatusFilter]);

  const selectedProviderMeta = useMemo(() => {
    if (selectedKeyProvider === '__all__') return null;
    return providers.find((p) => p.id === selectedKeyProvider) ?? null;
  }, [providers, selectedKeyProvider]);

  // ── 预算抽屉操作 ──────────────────────────────────────────────────────────
  const openEditBudgetDrawer = useCallback(
    (row: ProviderBudgetStatus) => {
      const configured = hasConfiguredProviderBudget(row);
      setBudgetDrawerMode('edit');
      setEditingBudgetTarget(row);
      setCustomProviderInput(false);
      budgetForm.setFieldsValue({
        providerId: row.providerId,
        enabled: configured ? row.enabled : true,
        dailyBudgetUsd: row.dailyBudgetUsd,
        monthlyBudgetUsd: row.monthlyBudgetUsd,
        warnThresholdPercent:
          row.warnThresholdPercent || DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT,
        note: row.note ?? '',
      });
      setBudgetDrawerOpen(true);
    },
    [budgetForm],
  );

  const openCreateBudgetDrawer = useCallback(() => {
    setBudgetDrawerMode('create');
    setEditingBudgetTarget(null);
    setCustomProviderInput(allKnownProviderOptions.length === 0);
    budgetForm.setFieldsValue({
      providerId: '',
      enabled: true,
      dailyBudgetUsd: null,
      monthlyBudgetUsd: null,
      warnThresholdPercent: DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT,
      note: '',
    });
    setBudgetDrawerOpen(true);
  }, [allKnownProviderOptions.length, budgetForm]);

  const closeBudgetDrawer = useCallback(() => {
    setBudgetDrawerOpen(false);
    setEditingBudgetTarget(null);
  }, []);

  const handleSaveBudget = useCallback(async () => {
    let values: BudgetFormValues;
    try {
      values = await budgetForm.validateFields();
    } catch {
      return;
    }

    const providerId = values.providerId.trim().toLowerCase();
    const ruleInput: ProviderBudgetRuleInput = {
      providerId,
      enabled: values.enabled,
      dailyBudgetUsd:
        values.dailyBudgetUsd != null && values.dailyBudgetUsd > 0
          ? values.dailyBudgetUsd
          : null,
      monthlyBudgetUsd:
        values.monthlyBudgetUsd != null && values.monthlyBudgetUsd > 0
          ? values.monthlyBudgetUsd
          : null,
      warnThresholdPercent:
        values.warnThresholdPercent ?? DEFAULT_BUDGET_WARN_THRESHOLD_PERCENT,
      note: values.note?.trim() ? values.note.trim() : null,
    };

    setBudgetSaving(true);
    try {
      let baseStatuses = budgets;
      try {
        baseStatuses = await aiKeyPoolOpsApi.listProviderBudgets();
      } catch {
        // 回退使用当前视图中的全量预算状态，避免临时抖动阻断保存
      }
      const nextRules = mergeProviderBudgetRules(baseStatuses, ruleInput);
      const updated = await aiKeyPoolOpsApi.saveProviderBudgets(nextRules);
      setBudgets(updated);
      if (updated[0]?.evaluatedAt) {
        setLastSyncedAt(updated[0].evaluatedAt);
      }
      setBudgetDrawerOpen(false);
      setEditingBudgetTarget(null);
      message.success(
        interpolate(copy.budgetSaveSuccess, { provider: providerId }),
      );
    } catch (err) {
      showApiError(err);
    } finally {
      setBudgetSaving(false);
    }
  }, [budgetForm, budgets, copy.budgetSaveSuccess]);

  const handleClearBudgetRule = useCallback(
    async (providerId: string) => {
      setClearingBudgetId(providerId);
      try {
        let baseStatuses = budgets;
        try {
          baseStatuses = await aiKeyPoolOpsApi.listProviderBudgets();
        } catch {
          // 回退使用当前全量列表
        }
        const nextRules = mergeProviderBudgetRules(
          baseStatuses,
          null,
          providerId,
        );
        const updated = await aiKeyPoolOpsApi.saveProviderBudgets(nextRules);
        setBudgets(updated);
        message.success(
          interpolate(copy.budgetClearSuccess, { provider: providerId }),
        );
      } catch (err) {
        showApiError(err);
      } finally {
        setClearingBudgetId(null);
      }
    },
    [budgets, copy.budgetClearSuccess],
  );

  // ── 模型级隔离冷却操作 ────────────────────────────────────────────────────
  const handleSearchCooldowns = useCallback(() => {
    void loadCooldowns(cooldownProviderFilter, cooldownModelFilter);
  }, [loadCooldowns, cooldownProviderFilter, cooldownModelFilter]);

  const handleResetCooldownFilters = useCallback(() => {
    setCooldownProviderFilter(undefined);
    setCooldownModelFilter('');
    void loadCooldowns(undefined, undefined);
  }, [loadCooldowns]);

  const handleClearSingleCooldown = useCallback(
    async (row: ModelCooldownItem) => {
      const rowKey = `${row.providerId}::${row.model}::${row.keyFingerprint ?? '*'}`;
      setClearingCooldownKey(rowKey);
      try {
        const res = await aiKeyPoolOpsApi.clearModelCooldowns({
          providerId: row.providerId,
          model: row.model,
          keyFingerprint: row.keyFingerprint ?? undefined,
        });
        const activeProvider = cooldownProviderFilter?.trim().toLowerCase();
        const activeModel = cooldownModelFilter.trim().toLowerCase();
        const filteredRemaining = res.remaining.filter((item) => {
          if (activeProvider && item.providerId.toLowerCase() !== activeProvider) {
            return false;
          }
          if (activeModel && item.model.toLowerCase() !== activeModel) {
            return false;
          }
          return true;
        });
        setCooldowns(filteredRemaining);
        message.success(
          interpolate(copy.cooldownClearOneSuccess, {
            provider: row.providerId,
            model: row.model,
          }),
        );
      } catch (err) {
        showApiError(err);
      } finally {
        setClearingCooldownKey(null);
      }
    },
    [
      cooldownProviderFilter,
      cooldownModelFilter,
      copy.cooldownClearOneSuccess,
    ],
  );

  const handleClearAllCooldowns = useCallback(async () => {
    setClearingAllCooldowns(true);
    try {
      const res = await aiKeyPoolOpsApi.clearModelCooldowns();
      setCooldowns(res.remaining);
      setCooldownProviderFilter(undefined);
      setCooldownModelFilter('');
      message.success(
        interpolate(copy.cooldownClearAllSuccess, { count: res.cleared }),
      );
    } catch (err) {
      showApiError(err);
    } finally {
      setClearingAllCooldowns(false);
    }
  }, [copy.cooldownClearAllSuccess]);

  // ── Key 池快捷状态变更 ────────────────────────────────────────────────────
  const applyUpdatedKeyView = useCallback(
    (providerId: string, updated: AiKeyPoolEntry) => {
      setProviders((prev) =>
        prev.map((card) => {
          if (card.id !== providerId) return card;
          const nextKeys = (card.keyPool?.keys ?? []).map((k) =>
            k.fingerprint === updated.fingerprint ? updated : k,
          );
          return {
            ...card,
            keyPool: {
              ...card.keyPool,
              keys: nextKeys,
              total: nextKeys.length,
              healthy: nextKeys.filter((k) => k.status === 'ok').length,
              cooled: nextKeys.filter((k) => k.status === 'cooldown').length,
              exhausted: nextKeys.filter((k) => k.status === 'exhausted').length,
              disabled: nextKeys.filter((k) => k.status === 'disabled').length,
            },
          };
        }),
      );
    },
    [],
  );

  const handleQuickResetKey = useCallback(
    async (row: FlattenedKeyRow) => {
      const id = `${row.providerId}::${row.fingerprint}`;
      setMutatingKeyId(id);
      try {
        const updated = await aiKeyPoolOpsApi.updateKeyState(
          row.providerId,
          row.fingerprint,
          { resetStatus: true },
        );
        applyUpdatedKeyView(row.providerId, updated);
        message.success(
          interpolate(copy.keyPoolResetSuccess, { fp: row.fingerprint }),
        );
      } catch (err) {
        showApiError(err);
      } finally {
        setMutatingKeyId(null);
      }
    },
    [applyUpdatedKeyView, copy.keyPoolResetSuccess],
  );

  const handleQuickToggleKeyDisabled = useCallback(
    async (row: FlattenedKeyRow, nextDisabled: boolean) => {
      const id = `${row.providerId}::${row.fingerprint}`;
      setMutatingKeyId(id);
      try {
        const updated = await aiKeyPoolOpsApi.updateKeyState(
          row.providerId,
          row.fingerprint,
          { disabled: nextDisabled },
        );
        applyUpdatedKeyView(row.providerId, updated);
        message.success(
          interpolate(
            nextDisabled
              ? copy.keyPoolDisableSuccess
              : copy.keyPoolEnableSuccess,
            { fp: row.fingerprint },
          ),
        );
      } catch (err) {
        showApiError(err);
      } finally {
        setMutatingKeyId(null);
      }
    },
    [
      applyUpdatedKeyView,
      copy.keyPoolDisableSuccess,
      copy.keyPoolEnableSuccess,
    ],
  );

  const openKeyEditModal = useCallback(
    (row: FlattenedKeyRow) => {
      setEditingKeyRow(row);
      keyForm.setFieldsValue({
        weight: row.weight || 1,
        label: row.label ?? '',
        disabled: row.status === 'disabled',
        resetStatus: false,
      });
    },
    [keyForm],
  );

  const handleSaveKeyEdit = useCallback(async () => {
    if (!editingKeyRow) return;
    let values: KeyEditFormValues;
    try {
      values = await keyForm.validateFields();
    } catch {
      return;
    }

    const payload: UpdateAiKeyStatePayload = {
      weight: Math.round(values.weight),
      label: values.label?.trim() ? values.label.trim() : null,
    };

    // 严格对齐后端冲突校验：disabled=true 不得与 resetStatus=true 同时发送
    if (values.disabled) {
      payload.disabled = true;
    } else if (values.resetStatus) {
      payload.resetStatus = true;
    } else if (editingKeyRow.status === 'disabled') {
      payload.disabled = false;
    }

    setKeySaving(true);
    try {
      const updated = await aiKeyPoolOpsApi.updateKeyState(
        editingKeyRow.providerId,
        editingKeyRow.fingerprint,
        payload,
      );
      applyUpdatedKeyView(editingKeyRow.providerId, updated);
      message.success(
        interpolate(copy.keyPoolUpdateSuccess, {
          fp: editingKeyRow.fingerprint,
        }),
      );
      setEditingKeyRow(null);
    } catch (err) {
      showApiError(err);
    } finally {
      setKeySaving(false);
    }
  }, [
    editingKeyRow,
    keyForm,
    applyUpdatedKeyView,
    copy.keyPoolUpdateSuccess,
  ]);

  // ── 辅助渲染函数 ──────────────────────────────────────────────────────────
  const renderBudgetStatusTag = (row: ProviderBudgetStatus) => {
    const configured = hasConfiguredProviderBudget(row);
    const hasCap = row.dailyBudgetUsd != null || row.monthlyBudgetUsd != null;

    if (row.status === 'exceeded' || row.overBudget) {
      return (
        <Space orientation="vertical" size={2}>
          <Tag color="error" icon={<StopOutlined />}>
            {copy.budgetStatusExceeded}
          </Tag>
          <Space size={4} wrap>
            {row.overDailyBudget && (
              <Tag color="red" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.budgetOverDaily}
              </Tag>
            )}
            {row.overMonthlyBudget && (
              <Tag color="red" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.budgetOverMonthly}
              </Tag>
            )}
          </Space>
        </Space>
      );
    }
    if (row.status === 'warning') {
      return (
        <Tag color="warning" icon={<WarningOutlined />}>
          {copy.budgetStatusWarning}
        </Tag>
      );
    }
    if (row.status === 'ok') {
      return (
        <Tag color="success" icon={<CheckCircleOutlined />}>
          {copy.budgetStatusOk}
        </Tag>
      );
    }
    if (configured && hasCap && !row.enabled) {
      return (
        <Tag color="default" icon={<PauseCircleOutlined />}>
          {copy.budgetStatusPaused}
        </Tag>
      );
    }
    return <Tag color="default">{copy.budgetStatusUnlimited}</Tag>;
  };

  const renderSpendCell = (opts: {
    spendUsd: number;
    budgetUsd: number | null;
    utilizationPercent: number | null;
    overCap: boolean;
    enabled: boolean;
    warnThreshold: number;
    calls: number;
    tokens: number;
    unpricedMonthlyCalls?: number;
  }) => {
    const pct = opts.utilizationPercent;
    const strokeColor = !opts.enabled
      ? token.colorTextQuaternary
      : opts.overCap || (pct != null && pct >= 100)
        ? token.colorError
        : pct != null && pct >= opts.warnThreshold
          ? token.colorWarning
          : token.colorSuccess;

    return (
      <div style={{ minWidth: 195 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            gap: 8,
            fontFamily: MONO_FONT,
            fontVariantNumeric: 'tabular-nums',
            fontSize: 12,
          }}
        >
          <Text strong style={{ fontFamily: MONO_FONT }}>
            {formatUsdAmount(opts.spendUsd)}
          </Text>
          <Text type="secondary" style={{ fontSize: 12, fontFamily: MONO_FONT }}>
            /{' '}
            {opts.budgetUsd != null
              ? formatUsdAmount(opts.budgetUsd)
              : copy.budgetUnlimitedLabel}
          </Text>
        </div>

        {opts.budgetUsd != null && pct != null && (
          <Progress
            percent={Math.min(100, Math.max(0, Number(pct.toFixed(1))))}
            size="small"
            strokeColor={strokeColor}
            status={
              opts.enabled && (opts.overCap || pct >= 100)
                ? 'exception'
                : 'normal'
            }
            format={() => (
              <span
                style={{
                  fontFamily: MONO_FONT,
                  fontSize: 11,
                  color:
                    opts.enabled && (opts.overCap || pct >= 100)
                      ? token.colorError
                      : opts.enabled && pct >= opts.warnThreshold
                        ? token.colorWarningText
                        : token.colorTextSecondary,
                }}
              >
                {pct.toFixed(1)}%
              </span>
            )}
            style={{ marginBottom: 2, marginTop: 2 }}
          />
        )}

        <Space size={6} wrap style={{ marginTop: 2 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {groupDigits(opts.calls)} {copy.budgetCallsUnit} ·{' '}
            {copy.budgetTokensPrefix} {formatCompactTokens(opts.tokens)}
          </Text>
          {opts.unpricedMonthlyCalls != null && opts.unpricedMonthlyCalls > 0 && (
            <Tooltip
              title={interpolate(copy.budgetUnpricedTooltip, {
                count: groupDigits(opts.unpricedMonthlyCalls),
              })}
            >
              <Tag
                color="gold"
                icon={<InfoCircleOutlined />}
                style={{ marginInlineEnd: 0, fontSize: 11, cursor: 'help' }}
              >
                {interpolate(copy.budgetUnpricedBadge, {
                  count: groupDigits(opts.unpricedMonthlyCalls),
                })}
              </Tag>
            </Tooltip>
          )}
        </Space>
      </div>
    );
  };

  // ── 表格列定义：区块 1（Provider 预算）────────────────────────────────────
  const budgetColumns: TableProps<ProviderBudgetStatus>['columns'] = [
    {
      title: copy.budgetColProvider,
      dataIndex: 'providerId',
      width: 210,
      render: (pid: string, row) => {
        const meta = providerMetaMap.get(pid.toLowerCase());
        return (
          <Space orientation="vertical" size={2}>
            <Space size={6} wrap>
              <Text strong>{meta?.label || pid}</Text>
              {meta && !meta.enabled && (
                <Tag color="default" style={{ fontSize: 11 }}>
                  OFF
                </Tag>
              )}
            </Space>
            <Text
              type="secondary"
              style={{ fontFamily: MONO_FONT, fontSize: 12 }}
            >
              {pid}
            </Text>
            {row.note && (
              <Tooltip title={row.note}>
                <Text
                  type="secondary"
                  ellipsis
                  style={{ maxWidth: 190, fontSize: 11 }}
                >
                  {row.note}
                </Text>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: copy.budgetColStatus,
      dataIndex: 'status',
      width: 155,
      sorter: (a, b) => {
        const rank: Record<ProviderBudgetHealthState, number> = {
          exceeded: 0,
          warning: 1,
          ok: 2,
          unlimited: 3,
        };
        return rank[a.status] - rank[b.status];
      },
      render: (_: unknown, row) => renderBudgetStatusTag(row),
    },
    {
      title: copy.budgetColDaily,
      key: 'daily',
      width: 230,
      render: (_: unknown, row) =>
        renderSpendCell({
          spendUsd: row.dailySpendUsd,
          budgetUsd: row.dailyBudgetUsd,
          utilizationPercent: row.dailyUtilizationPercent,
          overCap: row.overDailyBudget,
          enabled: row.enabled,
          warnThreshold: row.warnThresholdPercent,
          calls: row.dailyCalls,
          tokens: row.dailyTokens,
        }),
    },
    {
      title: copy.budgetColMonthly,
      key: 'monthly',
      width: 250,
      render: (_: unknown, row) =>
        renderSpendCell({
          spendUsd: row.monthlySpendUsd,
          budgetUsd: row.monthlyBudgetUsd,
          utilizationPercent: row.monthlyUtilizationPercent,
          overCap: row.overMonthlyBudget,
          enabled: row.enabled,
          warnThreshold: row.warnThresholdPercent,
          calls: row.monthlyCalls,
          tokens: row.monthlyTokens,
          unpricedMonthlyCalls: row.unpricedMonthlyCalls,
        }),
    },
    {
      title: copy.budgetColPolicy,
      key: 'policy',
      width: 150,
      render: (_: unknown, row) => (
        <Tooltip
          title={
            <div style={{ fontSize: 12 }}>
              <div>
                {copy.budgetWindowTooltipDay}
                {formatDateTime(row.dayWindowStart)}
              </div>
              <div>
                {copy.budgetWindowTooltipMonth}
                {formatDateTime(row.monthWindowStart)}
              </div>
              <div>
                {copy.budgetWindowTooltipEval}
                {formatDateTime(row.evaluatedAt)}
              </div>
            </div>
          }
        >
          <Space orientation="vertical" size={2} style={{ cursor: 'help' }}>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {interpolate(copy.budgetWarnThreshold, {
                pct: row.warnThresholdPercent,
              })}
            </Tag>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {formatShortTime(row.evaluatedAt)}
            </Text>
          </Space>
        </Tooltip>
      ),
    },
    {
      title: copy.budgetColActions,
      key: 'actions',
      width: 165,
      fixed: 'right',
      render: (_: unknown, row) => {
        const configured = hasConfiguredProviderBudget(row);
        return (
          <Space size={4}>
            <Button
              size="small"
              type={row.overBudget ? 'primary' : 'default'}
              icon={<EditOutlined />}
              onClick={() => openEditBudgetDrawer(row)}
            >
              {copy.budgetEditBtn}
            </Button>
            {configured && (
              <Popconfirm
                title={interpolate(copy.budgetClearConfirm, {
                  provider: row.providerId,
                })}
                onConfirm={() => void handleClearBudgetRule(row.providerId)}
              >
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  loading={clearingBudgetId === row.providerId}
                  aria-label={copy.budgetClearBtn}
                />
              </Popconfirm>
            )}
          </Space>
        );
      },
    },
  ];

  // ── 表格列定义：区块 2A（模型级隔离冷却）──────────────────────────────────
  const cooldownColumns: TableProps<ModelCooldownItem>['columns'] = [
    {
      title: copy.cooldownColProvider,
      dataIndex: 'providerId',
      width: 155,
      render: (pid: string) => {
        const meta = providerMetaMap.get(pid.toLowerCase());
        return (
          <Space orientation="vertical" size={0}>
            <Text strong>{meta?.label || pid}</Text>
            <Text
              type="secondary"
              style={{ fontFamily: MONO_FONT, fontSize: 12 }}
            >
              {pid}
            </Text>
          </Space>
        );
      },
    },
    {
      title: copy.cooldownColModel,
      dataIndex: 'model',
      width: 210,
      render: (model: string) => (
        <Tag
          color="geekblue"
          style={{ fontFamily: MONO_FONT, marginInlineEnd: 0 }}
        >
          {model}
        </Tag>
      ),
    },
    {
      title: copy.cooldownColKey,
      dataIndex: 'keyFingerprint',
      width: 190,
      render: (fp: string | null, row) => {
        if (!fp) {
          return <Tag color="default">{copy.cooldownProviderWide}</Tag>;
        }
        const keyInfo = keyInfoLookup.get(
          `${row.providerId.toLowerCase()}::${fp}`,
        );
        return (
          <Space orientation="vertical" size={2}>
            <Text style={{ fontFamily: MONO_FONT, fontSize: 12 }}>{fp}</Text>
            {keyInfo && (keyInfo.label || keyInfo.maskedPreview) && (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {keyInfo.label ? `${keyInfo.label} · ` : ''}
                {keyInfo.maskedPreview}
              </Text>
            )}
          </Space>
        );
      },
    },
    {
      title: copy.cooldownColRemaining,
      dataIndex: 'remainingMs',
      width: 185,
      sorter: (a, b) =>
        computeRemainingMs(a.cooldownUntil, a.remainingMs, nowMs) -
        computeRemainingMs(b.cooldownUntil, b.remainingMs, nowMs),
      render: (_: number, row) => {
        const liveMs = computeRemainingMs(
          row.cooldownUntil,
          row.remainingMs,
          nowMs,
        );
        return (
          <Space orientation="vertical" size={2}>
            {liveMs > 0 ? (
              <Tag
                color="orange"
                icon={<ClockCircleOutlined />}
                style={{ fontFamily: MONO_FONT, marginInlineEnd: 0 }}
              >
                {formatDuration(liveMs)}
              </Tag>
            ) : (
              <Tag color="default" style={{ marginInlineEnd: 0 }}>
                {copy.cooldownExpiredPending}
              </Tag>
            )}
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.cooldownUntilPrefix}
              {formatShortTime(row.cooldownUntil)}
            </Text>
          </Space>
        );
      },
    },
    {
      title: copy.cooldownColRefusals,
      dataIndex: 'refusalCount',
      width: 100,
      sorter: (a, b) => a.refusalCount - b.refusalCount,
      render: (count: number) => (
        <Tag color={count >= 3 ? 'volcano' : 'orange'}>
          {groupDigits(count)} {copy.cooldownRefusalUnit}
        </Tag>
      ),
    },
    {
      title: copy.cooldownColReason,
      dataIndex: 'reason',
      width: 230,
      render: (reason: string, row) => (
        <Space orientation="vertical" size={2} style={{ maxWidth: 220 }}>
          <Tooltip title={reason}>
            <Text
              ellipsis
              style={{
                maxWidth: 215,
                fontFamily: MONO_FONT,
                fontSize: 12,
              }}
            >
              {reason || '—'}
            </Text>
          </Tooltip>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {copy.cooldownUpdatedPrefix}
            {formatShortTime(row.updatedAt)}
          </Text>
        </Space>
      ),
    },
    {
      title: copy.cooldownColActions,
      key: 'actions',
      width: 115,
      fixed: 'right',
      render: (_: unknown, row) => {
        const rowKey = `${row.providerId}::${row.model}::${row.keyFingerprint ?? '*'}`;
        return (
          <Button
            size="small"
            type="link"
            icon={<ThunderboltOutlined />}
            loading={clearingCooldownKey === rowKey}
            onClick={() => void handleClearSingleCooldown(row)}
          >
            {copy.cooldownClearOneBtn}
          </Button>
        );
      },
    },
  ];

  // ── 表格列定义：区块 2B（Key 池三态健康与快捷运维）────────────────────────
  const keyPoolColumns: TableProps<FlattenedKeyRow>['columns'] = [
    {
      title: copy.keyPoolColProviderKey,
      key: 'identity',
      width: 245,
      render: (_: unknown, row) => (
        <Space orientation="vertical" size={2}>
          <Space size={6} wrap>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {row.providerLabel}
            </Tag>
            {!row.inPool && (
              <Tag color="default" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.keyPoolNotInPool}
              </Tag>
            )}
          </Space>
          <Space size={6} wrap>
            <Text
              strong
              style={{ fontFamily: MONO_FONT, fontSize: 12 }}
              copyable={{ text: row.fingerprint }}
            >
              {row.fingerprint}
            </Text>
            {row.maskedPreview && (
              <Text
                type="secondary"
                style={{ fontFamily: MONO_FONT, fontSize: 12 }}
              >
                {row.maskedPreview}
              </Text>
            )}
          </Space>
        </Space>
      ),
    },
    {
      title: copy.keyPoolColHealth,
      dataIndex: 'status',
      width: 230,
      sorter: (a, b) => {
        const rank: Record<AiKeyStatus, number> = {
          exhausted: 0,
          cooldown: 1,
          disabled: 2,
          ok: 3,
        };
        return rank[a.status] - rank[b.status];
      },
      render: (_: unknown, row) => {
        const liveMs = row.cooldownUntil
          ? computeRemainingMs(row.cooldownUntil, undefined, nowMs)
          : 0;
        return (
          <Space orientation="vertical" size={2}>
            <Space size={6} wrap>
              {row.status === 'ok' && (
                <Tag color="success" icon={<CheckCircleOutlined />}>
                  {copy.keyPoolStatusOk}
                </Tag>
              )}
              {row.status === 'cooldown' && (
                <Tag color="warning" icon={<ClockCircleOutlined />}>
                  {copy.keyPoolStatusCooldown}
                </Tag>
              )}
              {row.status === 'exhausted' && (
                <Tag color="error" icon={<ExclamationCircleOutlined />}>
                  {copy.keyPoolStatusExhausted}
                </Tag>
              )}
              {row.status === 'disabled' && (
                <Tag color="default" icon={<PauseCircleOutlined />}>
                  {copy.keyPoolStatusDisabled}
                </Tag>
              )}
              {liveMs > 0 && (
                <Text
                  type="secondary"
                  style={{ fontFamily: MONO_FONT, fontSize: 11 }}
                >
                  {formatDuration(liveMs)}
                </Text>
              )}
            </Space>
            {(row.cooldownReason || row.lastErrorKind) && (
              <Tooltip
                title={[row.lastErrorKind, row.cooldownReason]
                  .filter(Boolean)
                  .join(' · ')}
              >
                <Text
                  type="secondary"
                  ellipsis
                  style={{
                    maxWidth: 215,
                    fontFamily: MONO_FONT,
                    fontSize: 11,
                  }}
                >
                  {row.cooldownReason || row.lastErrorKind}
                </Text>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: copy.keyPoolColWeightLabel,
      key: 'weightLabel',
      width: 185,
      sorter: (a, b) => a.weight - b.weight,
      render: (_: unknown, row) => (
        <Space orientation="vertical" size={2}>
          <Space size={6} wrap>
            <Tag color="processing" style={{ fontFamily: MONO_FONT }}>
              {interpolate(copy.keyPoolWeightTag, { weight: row.weight })}
            </Tag>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {row.strategy}
            </Text>
          </Space>
          <Text
            type={row.label ? undefined : 'secondary'}
            ellipsis
            style={{ maxWidth: 175, fontSize: 12 }}
          >
            {row.label || '—'}
          </Text>
        </Space>
      ),
    },
    {
      title: copy.keyPoolColTraffic,
      key: 'traffic',
      width: 195,
      render: (_: unknown, row) => (
        <Space orientation="vertical" size={2}>
          <Space size={6} wrap>
            <Text style={{ fontFamily: MONO_FONT, fontSize: 12 }}>
              {groupDigits(row.totalCalls)} / {groupDigits(row.totalFailures)}
            </Text>
            {row.consecutiveFailures > 0 && (
              <Tag color="red" style={{ fontSize: 11, marginInlineEnd: 0 }}>
                {interpolate(copy.keyPoolConsecutiveFail, {
                  count: row.consecutiveFailures,
                })}
              </Tag>
            )}
          </Space>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {row.lastSuccessAt
              ? `${copy.keyPoolLastSuccess}${formatShortTime(row.lastSuccessAt)}`
              : row.lastFailureAt
                ? `${copy.keyPoolLastFailure}${formatShortTime(row.lastFailureAt)}`
                : '—'}
          </Text>
        </Space>
      ),
    },
    {
      title: copy.keyPoolColActions,
      key: 'actions',
      width: 245,
      fixed: 'right',
      render: (_: unknown, row) => {
        const rowId = `${row.providerId}::${row.fingerprint}`;
        const busy = mutatingKeyId === rowId;
        const canReset =
          row.status === 'exhausted' ||
          row.status === 'cooldown' ||
          row.inCooldown;

        return (
          <Space size={4} wrap>
            {canReset && (
              <Button
                size="small"
                type="primary"
                danger={row.status === 'exhausted'}
                icon={<SyncOutlined />}
                loading={busy}
                onClick={() => void handleQuickResetKey(row)}
              >
                {copy.keyPoolResetBtn}
              </Button>
            )}
            <Button
              size="small"
              icon={<EditOutlined />}
              disabled={busy}
              onClick={() => openKeyEditModal(row)}
            >
              {copy.keyPoolEditBtn}
            </Button>
            {row.status === 'disabled' ? (
              <Button
                size="small"
                icon={<PlayCircleOutlined />}
                loading={busy}
                onClick={() => void handleQuickToggleKeyDisabled(row, false)}
              >
                {copy.keyPoolEnableBtn}
              </Button>
            ) : (
              <Popconfirm
                title={interpolate(copy.keyPoolDisableConfirm, {
                  fp: row.fingerprint,
                })}
                onConfirm={() => void handleQuickToggleKeyDisabled(row, true)}
              >
                <Button
                  size="small"
                  icon={<PauseCircleOutlined />}
                  loading={busy}
                >
                  {copy.keyPoolDisableBtn}
                </Button>
              </Popconfirm>
            )}
          </Space>
        );
      },
    },
  ];

  const isAnyLoading = budgetsLoading || cooldownsLoading || keysLoading;
  const hasCooldownFilter = Boolean(
    cooldownProviderFilter || cooldownModelFilter.trim(),
  );

  // ── 渲染 ──────────────────────────────────────────────────────────────────
  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      {/* 顶部三联 KPI 摘要与全局刷新栏 */}
      <Row gutter={[12, 12]} align="stretch">
        <Col xs={24} md={8}>
          <Card
            size="small"
            style={{
              height: '100%',
              borderColor:
                budgetSummary.exceeded > 0
                  ? token.colorErrorBorder
                  : budgetSummary.warning > 0
                    ? token.colorWarningBorder
                    : token.colorBorderSecondary,
            }}
          >
            <Space
              style={{ width: '100%', justifyContent: 'space-between' }}
              align="start"
            >
              <Space orientation="vertical" size={4}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  <DollarOutlined style={{ marginInlineEnd: 6 }} />
                  {copy.kpiBudgetsTitle}
                </Text>
                <Space size={6} wrap>
                  <Tag color="blue">
                    {copy.kpiBudgetsConfigured}: {budgetSummary.configured}
                  </Tag>
                  <Tag color={budgetSummary.warning > 0 ? 'orange' : 'default'}>
                    {copy.kpiBudgetsWarning}: {budgetSummary.warning}
                  </Tag>
                  <Tag color={budgetSummary.exceeded > 0 ? 'red' : 'default'}>
                    {copy.kpiBudgetsExceeded}: {budgetSummary.exceeded}
                  </Tag>
                </Space>
              </Space>
            </Space>
          </Card>
        </Col>

        <Col xs={24} md={8}>
          <Card
            size="small"
            style={{
              height: '100%',
              borderColor:
                cooldownSummary.active > 0
                  ? token.colorWarningBorder
                  : token.colorBorderSecondary,
            }}
          >
            <Space orientation="vertical" size={4} style={{ width: '100%' }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                <ClockCircleOutlined style={{ marginInlineEnd: 6 }} />
                {copy.kpiCooldownsTitle}
              </Text>
              <Space size={6} wrap>
                <Tag color={cooldownSummary.active > 0 ? 'orange' : 'green'}>
                  {copy.kpiCooldownsActive}: {cooldownSummary.active}
                </Tag>
                <Tag color="default">
                  {copy.kpiCooldownsRefusals}:{' '}
                  {groupDigits(cooldownSummary.totalRefusals)}
                </Tag>
              </Space>
            </Space>
          </Card>
        </Col>

        <Col xs={24} md={8}>
          <Card size="small" style={{ height: '100%' }}>
            <Space
              style={{ width: '100%', justifyContent: 'space-between' }}
              align="start"
            >
              <Space orientation="vertical" size={4}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  <KeyOutlined style={{ marginInlineEnd: 6 }} />
                  {copy.kpiKeyPoolTitle} ({keyPoolSummary.total})
                </Text>
                <Space size={4} wrap>
                  <Tag color="success">
                    {copy.kpiKeysOk}: {keyPoolSummary.ok}
                  </Tag>
                  <Tag color={keyPoolSummary.cooldown > 0 ? 'warning' : 'default'}>
                    {copy.kpiKeysCooldown}: {keyPoolSummary.cooldown}
                  </Tag>
                  <Tag color={keyPoolSummary.exhausted > 0 ? 'error' : 'default'}>
                    {copy.kpiKeysExhausted}: {keyPoolSummary.exhausted}
                  </Tag>
                  <Tag color="default">
                    {copy.kpiKeysDisabled}: {keyPoolSummary.disabled}
                  </Tag>
                </Space>
              </Space>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={isAnyLoading}
                onClick={() => void refreshAll()}
              >
                {copy.refreshAll}
              </Button>
            </Space>
            {lastSyncedAt && (
              <Text
                type="secondary"
                style={{ display: 'block', fontSize: 11, marginTop: 6 }}
              >
                {copy.lastUpdatedPrefix}
                {formatShortTime(lastSyncedAt)}
              </Text>
            )}
          </Card>
        </Col>
      </Row>

      {/* 区块 1：Provider 级窗口预算与自动出池监控 */}
      <Card
        size="small"
        title={
          <Space size={8}>
            <DollarOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.budgetSectionTitle}</span>
            {budgetSummary.exceeded > 0 && (
              <Badge count={budgetSummary.exceeded} status="error" />
            )}
          </Space>
        }
        extra={
          <Space size={8} wrap>
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={openCreateBudgetDrawer}
            >
              {copy.budgetAddRule}
            </Button>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={budgetsLoading}
              onClick={() => void loadBudgets()}
            >
              {copy.budgetRefresh}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.budgetSectionSub}
          </Text>

          {budgetSummary.exceeded > 0 && (
            <Alert
              type="error"
              showIcon
              title={interpolate(copy.budgetEvictedBannerTitle, {
                count: budgetSummary.exceeded,
              })}
              description={interpolate(copy.budgetEvictedBannerDesc, {
                providers: budgetSummary.evictedProviders.join(', '),
              })}
            />
          )}

          {budgetSummary.totalUnpricedCalls > 0 && (
            <Alert
              type="info"
              showIcon
              title={copy.budgetUnpricedNoticeTitle}
              description={interpolate(copy.budgetUnpricedNoticeDesc, {
                count: groupDigits(budgetSummary.totalUnpricedCalls),
              })}
            />
          )}

          <Space
            style={{ width: '100%', justifyContent: 'space-between' }}
            wrap
          >
            <Input
              allowClear
              size="small"
              prefix={<SearchOutlined />}
              style={{ width: 250 }}
              placeholder={copy.budgetSearchPlaceholder}
              value={budgetSearch}
              onChange={(e) => setBudgetSearch(e.target.value)}
            />
            <Segmented<BudgetFilterKind>
              size="small"
              value={budgetFilter}
              onChange={(v) => setBudgetFilter(v)}
              options={[
                { value: 'all', label: `${copy.budgetFilterAll} (${budgets.length})` },
                {
                  value: 'exceeded',
                  label: `${copy.budgetFilterExceeded} (${budgetSummary.exceeded})`,
                },
                {
                  value: 'warning',
                  label: `${copy.budgetFilterWarning} (${budgetSummary.warning})`,
                },
                {
                  value: 'configured',
                  label: `${copy.budgetFilterConfigured} (${budgetSummary.configured})`,
                },
                {
                  value: 'unlimited',
                  label: `${copy.budgetFilterUnlimited} (${budgets.length - budgetSummary.configured})`,
                },
              ]}
            />
          </Space>

          {budgetsError ? (
            <StateError
              title={copy.budgetLoadFailed}
              error={budgetsError}
              onRetry={() => void loadBudgets()}
            />
          ) : (
            <Table<ProviderBudgetStatus>
              size="small"
              rowKey={(r) => r.providerId}
              loading={budgetsLoading}
              dataSource={filteredBudgets}
              columns={budgetColumns}
              scroll={{ x: 1120 }}
              pagination={
                filteredBudgets.length > 10 ? { pageSize: 10 } : false
              }
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={copy.budgetEmpty}
                  />
                ),
              }}
            />
          )}
        </Space>
      </Card>

      {/* 区块 2A：模型级隔离冷却管理 */}
      <Card
        size="small"
        title={
          <Space size={8}>
            <SafetyCertificateOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.cooldownSectionTitle}</span>
            <Badge
              count={cooldowns.length}
              showZero
              color={cooldowns.length > 0 ? token.colorWarning : token.colorSuccess}
            />
          </Space>
        }
        extra={
          <Space size={8} wrap>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={cooldownsLoading}
              onClick={handleSearchCooldowns}
            >
              {copy.cooldownSearchBtn}
            </Button>
            <Popconfirm
              title={interpolate(copy.cooldownClearAllConfirm, {
                count: cooldowns.length,
              })}
              disabled={cooldowns.length === 0}
              onConfirm={() => void handleClearAllCooldowns()}
            >
              <Button
                size="small"
                danger
                icon={<ThunderboltOutlined />}
                disabled={cooldowns.length === 0}
                loading={clearingAllCooldowns}
              >
                {copy.cooldownClearAllBtn}
              </Button>
            </Popconfirm>
          </Space>
        }
      >
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.cooldownSectionSub}
          </Text>

          <Space wrap>
            <Select
              allowClear
              showSearch
              size="small"
              style={{ minWidth: 210 }}
              placeholder={copy.cooldownFilterProvider}
              value={cooldownProviderFilter}
              options={allKnownProviderOptions}
              onChange={(v: string | undefined) => {
                setCooldownProviderFilter(v);
                void loadCooldowns(v, cooldownModelFilter);
              }}
            />
            <Input
              allowClear
              size="small"
              prefix={<SearchOutlined />}
              style={{ width: 240 }}
              placeholder={copy.cooldownFilterModel}
              value={cooldownModelFilter}
              onChange={(e) => setCooldownModelFilter(e.target.value)}
              onPressEnter={handleSearchCooldowns}
            />
            <Button
              size="small"
              type="primary"
              ghost
              onClick={handleSearchCooldowns}
            >
              {copy.cooldownSearchBtn}
            </Button>
            {hasCooldownFilter && (
              <Button size="small" onClick={handleResetCooldownFilters}>
                {copy.cooldownResetFilter}
              </Button>
            )}
          </Space>

          {cooldownsError ? (
            <StateError
              title={copy.cooldownLoadFailed}
              error={cooldownsError}
              onRetry={handleSearchCooldowns}
            />
          ) : (
            <Table<ModelCooldownItem>
              size="small"
              rowKey={(r) =>
                `${r.providerId}::${r.model}::${r.keyFingerprint ?? '__provider__'}`
              }
              loading={cooldownsLoading}
              dataSource={cooldowns}
              columns={cooldownColumns}
              scroll={{ x: 1120 }}
              pagination={cooldowns.length > 10 ? { pageSize: 10 } : false}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      hasCooldownFilter
                        ? copy.cooldownEmptyFiltered
                        : copy.cooldownEmpty
                    }
                  />
                ),
              }}
            />
          )}
        </Space>
      </Card>

      {/* 区块 2B：Key 池三态健康与快捷运维（权重 / 备注 / 重置 exhausted / 启停） */}
      <Card
        size="small"
        title={
          <Space size={8} wrap>
            <KeyOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.keyPoolSectionTitle}</span>
            {selectedProviderMeta && (
              <Tag color="geekblue">
                {strategyLabel(selectedProviderMeta.keyPool.strategy, copy)}
              </Tag>
            )}
          </Space>
        }
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={keysLoading}
            onClick={() => void loadDashboardKeys()}
          >
            {copy.keyPoolRefresh}
          </Button>
        }
      >
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.keyPoolSectionSub}
          </Text>

          <Space
            style={{ width: '100%', justifyContent: 'space-between' }}
            wrap
          >
            <Select
              size="small"
              showSearch
              style={{ minWidth: 260 }}
              value={selectedKeyProvider}
              onChange={(v: string) => setSelectedKeyProvider(v)}
              options={[
                {
                  value: '__all__',
                  label: `${copy.keyPoolAllProviders} (${allKeyRows.length})`,
                },
                ...providers.map((p) => ({
                  value: p.id,
                  label: `${p.label || p.id} · ${p.id} (${p.keyPool?.total ?? 0})`,
                })),
              ]}
            />

            <Segmented<KeyStatusFilter>
              size="small"
              value={keyStatusFilter}
              onChange={(v) => setKeyStatusFilter(v)}
              options={[
                { value: 'all', label: copy.keyPoolFilterAll },
                { value: 'ok', label: copy.keyPoolFilterOk },
                { value: 'cooldown', label: copy.keyPoolFilterCooldown },
                { value: 'exhausted', label: copy.keyPoolFilterExhausted },
                { value: 'disabled', label: copy.keyPoolFilterDisabled },
              ]}
            />
          </Space>

          {keysError ? (
            <StateError
              title={copy.keyPoolLoadFailed}
              error={keysError}
              onRetry={() => void loadDashboardKeys()}
            />
          ) : (
            <Table<FlattenedKeyRow>
              size="small"
              rowKey={(r) => `${r.providerId}::${r.fingerprint}`}
              loading={keysLoading}
              dataSource={filteredKeyRows}
              columns={keyPoolColumns}
              scroll={{ x: 1080 }}
              pagination={
                filteredKeyRows.length > 10 ? { pageSize: 10 } : false
              }
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={copy.keyPoolEmpty}
                  />
                ),
              }}
            />
          )}
        </Space>
      </Card>

      {/* Provider 预算上限编辑抽屉 */}
      <Drawer
        open={budgetDrawerOpen}
        onClose={closeBudgetDrawer}
        size={480}
        destroyOnHidden
        title={
          budgetDrawerMode === 'edit' && editingBudgetTarget
            ? interpolate(copy.budgetDrawerEditTitle, {
                provider: editingBudgetTarget.providerId,
              })
            : copy.budgetDrawerCreateTitle
        }
        extra={
          <Space>
            <Button onClick={closeBudgetDrawer}>{copy.budgetDrawerCancel}</Button>
            <Button
              type="primary"
              loading={budgetSaving}
              onClick={() => void handleSaveBudget()}
            >
              {copy.budgetDrawerSave}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {editingBudgetTarget && (
            <Descriptions
              size="small"
              bordered
              column={2}
              title={copy.budgetDrawerCurrentSpend}
            >
              <Descriptions.Item label={copy.budgetColDaily}>
                <Text style={{ fontFamily: MONO_FONT }}>
                  {formatUsdAmount(editingBudgetTarget.dailySpendUsd)}
                </Text>
              </Descriptions.Item>
              <Descriptions.Item label={copy.budgetColMonthly}>
                <Text style={{ fontFamily: MONO_FONT }}>
                  {formatUsdAmount(editingBudgetTarget.monthlySpendUsd)}
                </Text>
              </Descriptions.Item>
              <Descriptions.Item label={copy.budgetColStatus} span={2}>
                {renderBudgetStatusTag(editingBudgetTarget)}
              </Descriptions.Item>
            </Descriptions>
          )}

          <Form<BudgetFormValues> form={budgetForm} layout="vertical">
            <Form.Item
              name="providerId"
              label={
                <Space size={8}>
                  <span>{copy.budgetDrawerFieldProvider}</span>
                  {budgetDrawerMode === 'create' &&
                    allKnownProviderOptions.length > 0 && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={() => {
                          setCustomProviderInput((v) => !v);
                          budgetForm.setFieldValue('providerId', '');
                        }}
                      >
                        {customProviderInput
                          ? copy.budgetDrawerSelectToggle
                          : copy.budgetDrawerCustomToggle}
                      </Button>
                    )}
                </Space>
              }
              rules={[
                { required: true, message: copy.budgetDrawerFieldProviderRequired },
                {
                  validator: async (_, raw: string | undefined) => {
                    const normalized = (raw ?? '').trim().toLowerCase();
                    if (!normalized) return;
                    if (!PROVIDER_ID_PATTERN.test(normalized)) {
                      throw new Error(copy.budgetDrawerFieldProviderPattern);
                    }
                  },
                },
              ]}
            >
              {budgetDrawerMode === 'edit' || customProviderInput ? (
                <Input
                  disabled={budgetDrawerMode === 'edit'}
                  placeholder={copy.budgetDrawerFieldProviderPlaceholder}
                  style={{ fontFamily: MONO_FONT }}
                />
              ) : (
                <Select
                  showSearch
                  options={allKnownProviderOptions}
                  placeholder={copy.budgetDrawerFieldProviderPlaceholder}
                />
              )}
            </Form.Item>

            <Form.Item
              name="enabled"
              label={copy.budgetDrawerFieldEnabled}
              extra={copy.budgetDrawerFieldEnabledHelp}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>

            <Row gutter={12}>
              <Col span={12}>
                <Form.Item
                  name="dailyBudgetUsd"
                  label={copy.budgetDrawerFieldDaily}
                  rules={[
                    {
                      validator: async (_, val: number | null | undefined) => {
                        if (val === null || val === undefined) return;
                        if (!Number.isFinite(val) || val <= 0) {
                          throw new Error(copy.budgetDrawerFieldUsdInvalid);
                        }
                      },
                    },
                  ]}
                >
                  <InputNumber
                    style={{ width: '100%' }}
                    prefix="$"
                    min={0.000001}
                    step={1}
                    precision={4}
                    placeholder={copy.budgetDrawerFieldUsdPlaceholder}
                  />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name="monthlyBudgetUsd"
                  label={copy.budgetDrawerFieldMonthly}
                  rules={[
                    {
                      validator: async (_, val: number | null | undefined) => {
                        if (val === null || val === undefined) return;
                        if (!Number.isFinite(val) || val <= 0) {
                          throw new Error(copy.budgetDrawerFieldUsdInvalid);
                        }
                      },
                    },
                  ]}
                >
                  <InputNumber
                    style={{ width: '100%' }}
                    prefix="$"
                    min={0.000001}
                    step={10}
                    precision={4}
                    placeholder={copy.budgetDrawerFieldUsdPlaceholder}
                  />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item
              name="warnThresholdPercent"
              label={copy.budgetDrawerFieldWarn}
              extra={copy.budgetDrawerFieldWarnHelp}
              rules={[{ required: true }]}
            >
              <InputNumber
                style={{ width: '100%' }}
                min={1}
                max={100}
                precision={0}
                suffix="%"
              />
            </Form.Item>

            <Form.Item name="note" label={copy.budgetDrawerFieldNote}>
              <Input.TextArea
                rows={2}
                maxLength={MAX_BUDGET_NOTE_LENGTH}
                showCount
                placeholder={copy.budgetDrawerFieldNotePlaceholder}
              />
            </Form.Item>

            <Alert
              type="info"
              showIcon
              title={copy.budgetDrawerNoCapHint}
            />
          </Form>
        </Space>
      </Drawer>

      {/* 单把 Key 权重 / 备注 / 状态编辑弹窗 */}
      <Modal
        open={editingKeyRow !== null}
        title={
          editingKeyRow
            ? interpolate(copy.keyModalTitle, { fp: editingKeyRow.fingerprint })
            : ''
        }
        onCancel={() => setEditingKeyRow(null)}
        onOk={() => void handleSaveKeyEdit()}
        confirmLoading={keySaving}
        okText={copy.keyModalSave}
        cancelText={copy.keyModalCancel}
        destroyOnHidden
      >
        {editingKeyRow && (
          <Form<KeyEditFormValues> form={keyForm} layout="vertical">
            <Descriptions size="small" column={2} style={{ marginBottom: 12 }}>
              <Descriptions.Item label={copy.budgetColProvider}>
                <Text style={{ fontFamily: MONO_FONT }}>
                  {editingKeyRow.providerId}
                </Text>
              </Descriptions.Item>
              <Descriptions.Item label={copy.keyPoolColHealth}>
                <Tag
                  color={
                    editingKeyRow.status === 'ok'
                      ? 'success'
                      : editingKeyRow.status === 'cooldown'
                        ? 'warning'
                        : editingKeyRow.status === 'exhausted'
                          ? 'error'
                          : 'default'
                  }
                >
                  {editingKeyRow.status}
                </Tag>
              </Descriptions.Item>
            </Descriptions>

            <Form.Item
              name="weight"
              label={copy.keyModalFieldWeight}
              extra={copy.keyModalFieldWeightHelp}
              rules={[{ required: true }]}
            >
              <InputNumber
                style={{ width: '100%' }}
                min={MIN_KEY_WEIGHT}
                max={MAX_KEY_WEIGHT}
                precision={0}
              />
            </Form.Item>

            <Form.Item name="label" label={copy.keyModalFieldLabel}>
              <Input
                maxLength={MAX_KEY_LABEL_LENGTH}
                showCount
                allowClear
                placeholder={copy.keyModalFieldLabelPlaceholder}
              />
            </Form.Item>

            <Form.Item
              name="disabled"
              label={copy.keyModalFieldDisabled}
              valuePropName="checked"
            >
              <Switch
                onChange={(checked) => {
                  if (checked) {
                    keyForm.setFieldValue('resetStatus', false);
                  }
                }}
              />
            </Form.Item>

            <Form.Item
              name="resetStatus"
              label={copy.keyModalFieldReset}
              extra={
                keyFormDisabledWatch
                  ? copy.keyModalConflictHint
                  : copy.keyModalFieldResetHelp
              }
              valuePropName="checked"
            >
              <Switch disabled={Boolean(keyFormDisabledWatch)} />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </Space>
  );
}
