// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2430 > 900、ApprovalAutoPolicyPanel@L1358 函数体 1190 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  FireOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SafetyOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  createAutoPolicyRule,
  deleteAutoPolicyRule,
  listAutoPolicyPresets,
  listAutoPolicyRules,
  resetAutoPolicyBreaker,
  simulateAutoPolicyRule,
  updateAutoPolicyRule,
} from '../../api/approvalAutoPolicy';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  APPROVAL_AUTO_POLICY_ACTIONS,
  APPROVAL_AUTO_POLICY_RISK_LEVELS,
  APPROVAL_AUTO_POLICY_SCOPE_TYPES,
  AUTO_POLICY_DEFAULT_PRIORITY,
  AUTO_POLICY_DEFAULT_REPLAY_WINDOW_DAYS,
  AUTO_POLICY_MAX_PATTERN_LENGTH,
  AUTO_POLICY_MAX_PRIORITY,
  AUTO_POLICY_MAX_TOOL_PATTERNS,
  AUTO_POLICY_MIN_PRIORITY,
  DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS,
  GUARDRAIL_MAX_PER_HOUR_MAX,
  GUARDRAIL_MAX_PER_HOUR_MIN,
  GUARDRAIL_MAX_PER_SESSION_MAX,
  GUARDRAIL_MAX_PER_SESSION_MIN,
  GUARDRAIL_TRIP_ERRORS_MAX,
  GUARDRAIL_TRIP_ERRORS_MIN,
  REVIEWER_MINUTES_PER_APPROVAL,
  buildCreatePayloadFromPreset,
  clampRiskForAction,
  computeAutoApproveSharePercent,
  estimateReviewerHoursSaved,
  isHighOrCriticalRisk,
  isUuidShape,
  parseToolPatternsInput,
  type ApprovalAutoPolicyAction,
  type ApprovalAutoPolicyRiskLevel,
  type ApprovalAutoPolicyRule,
  type ApprovalAutoPolicyScopeType,
  type ApprovalIntensity,
  type AtomicPermissionPreset,
  type CreateApprovalAutoPolicyRulePayload,
  type HistoricalReplayResult,
  type HistoricalReplaySampleMatch,
  type SandboxMode,
  type SandboxNetworkMode,
} from './approvalAutoPolicyTypes';
import './approval-auto-policy.css';

const { Text, Title } = Typography;

type LocaleKey = 'zh' | 'en';
type RuleStatusFilter = 'all' | 'enabled' | 'disabled' | 'tripped';
type RuleActionFilter = 'all' | ApprovalAutoPolicyAction;
type PillTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

interface PanelCopy {
  panelTitle: string;
  panelSubtitle: string;
  lastSynced: string;
  refresh: string;
  newRule: string;
  kpiTotalRules: string;
  kpiEnabledRules: string;
  kpiTrippedBreakers: string;
  kpiAutoApproveRules: string;
  breakerHealthyTitle: string;
  breakerHealthyDesc: string;
  breakerTrippedTitle: (count: number) => string;
  breakerTrippedDesc: string;
  breakerReasonFallback: string;
  breakerTrippedBadge: string;
  breakerResetBtn: string;
  breakerResetConfirmTitle: string;
  breakerResetConfirmDesc: (name: string) => string;
  breakerResetSuccess: string;
  presetsTitle: string;
  presetsSubtitle: string;
  presetsEmpty: string;
  presetPreviewBtn: string;
  presetApplyBtn: string;
  presetApplySuccess: (name: string) => string;
  presetSandboxLabel: string;
  presetNetworkLabel: string;
  presetMaxRiskLabel: string;
  presetSignatureLabel: string;
  presetGuardrailLabel: string;
  presetNoAutoApprove: string;
  presetEligible: string;
  presetDisabled: string;
  presetMorePatterns: (count: number) => string;
  rulesTitle: string;
  rulesSubtitle: string;
  rulesEmpty: string;
  filterAll: string;
  filterEnabled: string;
  filterDisabled: string;
  filterTripped: string;
  filterAllActions: string;
  scopeLabel: Record<ApprovalAutoPolicyScopeType, string>;
  actionLabel: Record<ApprovalAutoPolicyAction, string>;
  riskLabel: Record<ApprovalAutoPolicyRiskLevel, string>;
  sandboxLabel: Record<SandboxMode, string>;
  networkLabel: Record<SandboxNetworkMode, string>;
  intensityLabel: Record<ApprovalIntensity, string>;
  priorityBadge: (p: number) => string;
  maxRiskBadge: (risk: string) => string;
  readOnlyBadge: string;
  readWriteBadge: string;
  guardrailHourBadge: (n: number) => string;
  guardrailSessionBadge: (n: number) => string;
  guardrailTripBadge: (n: number) => string;
  maintenanceWindowPrefix: string;
  expiresAtPrefix: string;
  updatedAtPrefix: string;
  simulateBtn: (days: number) => string;
  editRule: string;
  deleteRule: string;
  deleteConfirmTitle: string;
  deleteConfirmDesc: (name: string) => string;
  deleteSuccess: string;
  toggleSuccess: (enabled: boolean) => string;
  simTitle: string;
  simSubtitle: string;
  simRuleLabel: string;
  simRulePlaceholder: string;
  simWindowLabel: string;
  simWindowOption: (days: number) => string;
  simRunBtn: (days: number) => string;
  simAdminOnlyTooltip: string;
  simNoRuleWarning: string;
  simDryRunBanner: (ruleName: string, days: number) => string;
  simKpiWouldAutoApprove: string;
  simKpiMatchedHint: (matched: number) => string;
  simKpiHistoricalShare: string;
  simKpiHistoricalHint: (total: number, days: number) => string;
  simKpiHighRiskBlocked: string;
  simKpiHighRiskHint: string;
  simKpiHoursSaved: string;
  simKpiHoursHint: (minsPerApproval: number) => string;
  simSamplesTitle: (count: number) => string;
  simSamplesEmpty: string;
  colApproval: string;
  colTool: string;
  colInferredRisk: string;
  colHistoricalStatus: string;
  colSimulatedAction: string;
  colReasonExcerpt: string;
  colCreatedAt: string;
  draftSuffix: string;
  trippedSuffix: string;
  enabledSuffix: string;
  drawerCreateTitle: string;
  drawerEditTitle: string;
  drawerPresetTitle: (presetName: string) => string;
  drawerSave: string;
  drawerCancel: string;
  fieldName: string;
  fieldNamePlaceholder: string;
  fieldDescription: string;
  fieldDescriptionPlaceholder: string;
  fieldPriority: string;
  fieldEnabled: string;
  fieldEnabledHint: string;
  fieldScopeType: string;
  fieldScopeId: string;
  fieldScopeIdPlaceholder: string;
  fieldAction: string;
  fieldMatchSection: string;
  fieldToolPatterns: string;
  fieldToolPatternsPlaceholder: string;
  fieldToolPatternsHint: string;
  fieldMaxRisk: string;
  fieldAutoApproveInvariant: string;
  fieldReadOnlyOnly: string;
  fieldMaintenanceWindowId: string;
  fieldMaintenanceWindowPlaceholder: string;
  fieldGuardrailSection: string;
  fieldMaxPerHour: string;
  fieldMaxPerSession: string;
  fieldTripErrors: string;
  fieldExpiresAt: string;
  fieldExpiresAtPlaceholder: string;
  expiresPreset7d: string;
  expiresPreset30d: string;
  expiresPresetClear: string;
  valNameRequired: string;
  valNameTooLong: string;
  valDescriptionTooLong: string;
  valPriorityRange: string;
  valScopeIdRequired: string;
  valToolPatternsRequired: string;
  valToolPatternsTooMany: string;
  valToolPatternTooLong: string;
  valHighRiskAutoApproveForbidden: string;
  valMaintenanceWindowUuid: string;
  valMaxPerHourRange: string;
  valMaxPerSessionRange: string;
  valTripErrorsRange: string;
  valExpiresAtInvalid: string;
  saveCreateSuccess: string;
  saveUpdateSuccess: string;
}

const COPY: Record<LocaleKey, PanelCopy> = {
  zh: {
    panelTitle: '条件式审批自动放行策略',
    panelSubtitle:
      '基于原子权限预设、工具通配符、风险封顶与连续错误熔断器治理数字员工工具调用，高危与极高危操作永远阻断自动放行。',
    lastSynced: '最近同步',
    refresh: '刷新',
    newRule: '新建策略规则',
    kpiTotalRules: '策略规则总数',
    kpiEnabledRules: '已启用规则',
    kpiTrippedBreakers: '已熔断规则',
    kpiAutoApproveRules: '受控自动放行规则',
    breakerHealthyTitle: '熔断护栏运行正常',
    breakerHealthyDesc:
      '当前无策略触发连续错误熔断；每次工具执行仍受每小时与单会话配额限制。',
    breakerTrippedTitle: (count) => `已有 ${count} 条自动放行策略触发熔断`,
    breakerTrippedDesc:
      '触发熔断的策略已自动停止生效并回退人工审批。确认底层故障排查完毕后再手动重置熔断器。',
    breakerReasonFallback: '连续执行失败达到熔断阈值',
    breakerTrippedBadge: '已熔断',
    breakerResetBtn: '重置熔断器',
    breakerResetConfirmTitle: '确认重置该策略的熔断器？',
    breakerResetConfirmDesc: (name) =>
      `重置后策略「${name}」的熔断标记将被清除；若策略处于启用状态，将恢复按规则参与审批求值。`,
    breakerResetSuccess: '熔断器已重置',
    presetsTitle: '原子权限预设（三档治理基线）',
    presetsSubtitle:
      '一键按预设创建默认停用的草稿策略，或打开抽屉预览与微调后再经 14 天历史回放验证。',
    presetsEmpty: '暂无可用原子权限预设',
    presetPreviewBtn: '预览并编辑',
    presetApplyBtn: '一键应用预设',
    presetApplySuccess: (name) =>
      `已按预设创建草稿策略「${name}」（默认停用），请先执行 14 天历史回放再启用。`,
    presetSandboxLabel: '沙箱边界',
    presetNetworkLabel: '网络隔离',
    presetMaxRiskLabel: '自动放行风险上限',
    presetSignatureLabel: '会话签名复用',
    presetGuardrailLabel: '护栏配额',
    presetNoAutoApprove: '禁止自动放行（强制会签）',
    presetEligible: '允许',
    presetDisabled: '禁用',
    presetMorePatterns: (count) => `+${count} 项`,
    rulesTitle: '条件审批策略规则',
    rulesSubtitle:
      '按 priority 升序与作用域精细度（员工 > 项目 > 全局）匹配第一条命中规则；新建规则安全缺省为停用。',
    rulesEmpty: '暂无条件审批策略规则',
    filterAll: '全部',
    filterEnabled: '已启用',
    filterDisabled: '草稿 / 停用',
    filterTripped: '已熔断',
    filterAllActions: '全部动作',
    scopeLabel: {
      global: '全局',
      project: '项目',
      employee: '数字员工',
    },
    actionLabel: {
      auto_approve: '条件自动放行',
      require_cosign: '双人复核会签',
      escalate_immediately: '立即升级值班',
    },
    riskLabel: {
      low: '低危',
      medium: '中危',
      high: '高危',
      critical: '极高危',
    },
    sandboxLabel: {
      strict_confined: '严格只读沙箱',
      workspace_only: '工作区隔离',
      standard: '标准运行时',
      disabled: '未启用',
    },
    networkLabel: {
      none: '完全断网',
      allowlist: '域名白名单',
      unrestricted: '非受限',
    },
    intensityLabel: {
      relaxed_readonly: '只读轻量放行',
      balanced_guarded: '均衡护栏放行',
      strict_cosign: '严格双人会签',
    },
    priorityBadge: (p) => `优先级 P${p}`,
    maxRiskBadge: (risk) => `风险上限 <= ${risk}`,
    readOnlyBadge: '仅只读工具',
    readWriteBadge: '含工作区变更',
    guardrailHourBadge: (n) => `每小时上限 ${n}`,
    guardrailSessionBadge: (n) => `单会话上限 ${n}`,
    guardrailTripBadge: (n) => `连续失败 ${n} 次熔断`,
    maintenanceWindowPrefix: '维护窗口：',
    expiresAtPrefix: '到期时间：',
    updatedAtPrefix: '更新于 ',
    simulateBtn: (days) => `模拟影响 (${days}d)`,
    editRule: '编辑',
    deleteRule: '删除',
    deleteConfirmTitle: '确认删除该策略规则？',
    deleteConfirmDesc: (name) =>
      `删除策略「${name}」后将无法恢复，该操作会写入治理审计日志。`,
    deleteSuccess: '策略规则已删除',
    toggleSuccess: (enabled) =>
      enabled ? '策略规则已启用' : '策略规则已停用',
    simTitle: '14 天历史回放影响半径模拟器',
    simSubtitle:
      '对历史审批记录执行无副作用干跑回放（支持未启用草稿与已熔断规则），直观评估自动放行占比与安全墙拦截数。',
    simRuleLabel: '选择待回放策略规则',
    simRulePlaceholder: '请选择一条策略规则',
    simWindowLabel: '回溯窗口',
    simWindowOption: (days) => `近 ${days} 天`,
    simRunBtn: (days) => `模拟影响 (${days}d)`,
    simAdminOnlyTooltip: '仅管理员可运行历史审批回放模拟',
    simNoRuleWarning: '请先创建或选择一条策略规则，再运行历史回放模拟。',
    simDryRunBanner: (ruleName, days) =>
      `干跑回放完成：策略「${ruleName}」在过去 ${days} 天历史审批记录上的模拟评估（零副作用，不影响线上队列）。`,
    simKpiWouldAutoApprove: '预计自动放行数',
    simKpiMatchedHint: (matched) => `共命中 ${matched} 条审批单`,
    simKpiHistoricalShare: '占历史审批比例',
    simKpiHistoricalHint: (total, days) =>
      `基于近 ${days} 天共 ${total} 条历史审批`,
    simKpiHighRiskBlocked: '安全墙拦截高危数',
    simKpiHighRiskHint: '高危 / 极高危与不可覆盖破坏命令永不放行',
    simKpiHoursSaved: '预计节省审批工时',
    simKpiHoursHint: (mins) => `按每单人工复核约 ${mins} 分钟估算`,
    simSamplesTitle: (count) => `命中历史审批样本（展示 ${count} 条）`,
    simSamplesEmpty: '该回溯窗口内无命中此策略的历史审批记录',
    colApproval: '审批单',
    colTool: '工具调用',
    colInferredRisk: '推导风险',
    colHistoricalStatus: '历史状态',
    colSimulatedAction: '模拟处置动作',
    colReasonExcerpt: '申请摘要',
    colCreatedAt: '创建时间',
    draftSuffix: '草稿',
    trippedSuffix: '已熔断',
    enabledSuffix: '已启用',
    drawerCreateTitle: '新建条件审批策略',
    drawerEditTitle: '编辑条件审批策略',
    drawerPresetTitle: (presetName) => `基于预设创建：${presetName}`,
    drawerSave: '保存策略',
    drawerCancel: '取消',
    fieldName: '策略名称',
    fieldNamePlaceholder: '例如：只读检索工具自动放行',
    fieldDescription: '治理说明（可选）',
    fieldDescriptionPlaceholder:
      '说明该策略适用的数字员工职责边界、验证依据或值班约束',
    fieldPriority: '匹配优先级（0-10000，数值越小越先匹配）',
    fieldEnabled: '立即启用策略',
    fieldEnabledHint: '安全建议：保持默认停用，完成 14 天历史回放确认后再启用。',
    fieldScopeType: '作用域类型',
    fieldScopeId: '作用域 UUID（项目或数字员工 ID）',
    fieldScopeIdPlaceholder: '例如 00000000-0000-0000-0000-000000000001',
    fieldAction: '命中后处置动作',
    fieldMatchSection: '匹配条件与风险封顶',
    fieldToolPatterns: '工具通配符模式（支持 * 与 ?，逗号或换行分隔）',
    fieldToolPatternsPlaceholder: 'read_*, get_*, list_*, git_status',
    fieldToolPatternsHint: '至少 1 条、最多 50 条，线性安全匹配无正则回溯。',
    fieldMaxRisk: '允许最高风险等级',
    fieldAutoApproveInvariant:
      '硬安全不变量：当处置动作为「条件自动放行」时，风险上限严格限定为低危或中危，高危与极高危操作永远阻断自动放行。',
    fieldReadOnlyOnly: '仅匹配只读工具（拒绝含写入 / 执行 / 删除信号的工具）',
    fieldMaintenanceWindowId: '要求生效维护窗口 UUID（可选）',
    fieldMaintenanceWindowPlaceholder: '留空表示不限制维护窗口',
    fieldGuardrailSection: '速率配额与连续错误熔断器',
    fieldMaxPerHour: '每小时放行上限 (1-1000)',
    fieldMaxPerSession: '单会话放行上限 (1-200)',
    fieldTripErrors: '连续失败熔断阈值 (1-50)',
    fieldExpiresAt: '自动失效时间 ISO8601（可选）',
    fieldExpiresAtPlaceholder: '例如 2027-01-15T00:00:00.000Z，留空表示长期有效',
    expiresPreset7d: '+7 天',
    expiresPreset30d: '+30 天',
    expiresPresetClear: '清除',
    valNameRequired: '请填写策略名称',
    valNameTooLong: '策略名称不能超过 120 个字符',
    valDescriptionTooLong: '治理说明不能超过 2000 个字符',
    valPriorityRange: '优先级必须为 0 至 10000 的整数',
    valScopeIdRequired: '作用域为项目或数字员工时，必须填写合法 UUID',
    valToolPatternsRequired: '请至少填写 1 个工具通配符模式',
    valToolPatternsTooMany: '工具通配符模式不能超过 50 条',
    valToolPatternTooLong: '单条工具通配符长度不能超过 160 个字符',
    valHighRiskAutoApproveForbidden:
      '自动放行策略禁止配置高危或极高危风险上限',
    valMaintenanceWindowUuid: '维护窗口 ID 必须为合法 UUID 格式',
    valMaxPerHourRange: '每小时上限必须为 1 至 1000 的整数',
    valMaxPerSessionRange: '单会话上限必须为 1 至 200 的整数',
    valTripErrorsRange: '连续失败熔断阈值必须为 1 至 50 的整数',
    valExpiresAtInvalid: '失效时间格式无效，请使用合法 ISO8601 时间',
    saveCreateSuccess: '策略规则已创建',
    saveUpdateSuccess: '策略规则已更新',
  },
  en: {
    panelTitle: 'Conditional Approval Auto-Policies',
    panelSubtitle:
      'Govern digital employee tool invocations with atomic permission presets, glob patterns, risk ceilings, and circuit-breaker guardrails. High and critical risk actions are never auto-approved.',
    lastSynced: 'Last synced',
    refresh: 'Refresh',
    newRule: 'New Policy Rule',
    kpiTotalRules: 'Total Rules',
    kpiEnabledRules: 'Enabled Rules',
    kpiTrippedBreakers: 'Tripped Breakers',
    kpiAutoApproveRules: 'Auto-Approve Rules',
    breakerHealthyTitle: 'Circuit Breakers Healthy',
    breakerHealthyDesc:
      'No auto-policy rules are currently tripped. Active rules remain bounded by hourly and per-session quotas.',
    breakerTrippedTitle: (count) =>
      `${count} Auto-Policy Rule(s) Currently Tripped`,
    breakerTrippedDesc:
      'Tripped rules automatically fall back to manual human review. Verify downstream tool stability before resetting the circuit breaker.',
    breakerReasonFallback: 'Consecutive execution error threshold reached',
    breakerTrippedBadge: 'Breaker Tripped',
    breakerResetBtn: 'Reset Circuit Breaker',
    breakerResetConfirmTitle: 'Reset circuit breaker for this rule?',
    breakerResetConfirmDesc: (name) =>
      `Clearing the tripped flag for "${name}" restores policy evaluation if the rule is enabled.`,
    breakerResetSuccess: 'Circuit breaker reset',
    presetsTitle: 'Atomic Permission Presets',
    presetsSubtitle:
      'Apply a canonical governance baseline as a safe draft rule (disabled by default) or preview and customize it before 14-day historical replay.',
    presetsEmpty: 'No atomic permission presets available',
    presetPreviewBtn: 'Preview & Edit',
    presetApplyBtn: 'Apply Preset',
    presetApplySuccess: (name) =>
      `Created draft policy "${name}" (disabled by default). Run 14-day replay simulation before enabling.`,
    presetSandboxLabel: 'Sandbox Mode',
    presetNetworkLabel: 'Network Mode',
    presetMaxRiskLabel: 'Auto-Approve Ceiling',
    presetSignatureLabel: 'Signature Grants',
    presetGuardrailLabel: 'Guardrail Quotas',
    presetNoAutoApprove: 'Disabled (Cosign Only)',
    presetEligible: 'Eligible',
    presetDisabled: 'Disabled',
    presetMorePatterns: (count) => `+${count} more`,
    rulesTitle: 'Conditional Policy Rules',
    rulesSubtitle:
      'Evaluated by ascending priority and scope specificity (employee > project > global). Newly created rules default to disabled.',
    rulesEmpty: 'No conditional auto-policy rules configured',
    filterAll: 'All',
    filterEnabled: 'Enabled',
    filterDisabled: 'Draft / Disabled',
    filterTripped: 'Breaker Tripped',
    filterAllActions: 'All Actions',
    scopeLabel: {
      global: 'Global',
      project: 'Project',
      employee: 'Employee',
    },
    actionLabel: {
      auto_approve: 'Auto-Approve',
      require_cosign: 'Require Cosign',
      escalate_immediately: 'Escalate Immediately',
    },
    riskLabel: {
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      critical: 'Critical',
    },
    sandboxLabel: {
      strict_confined: 'Strict Confined',
      workspace_only: 'Workspace Only',
      standard: 'Standard Runtime',
      disabled: 'Disabled',
    },
    networkLabel: {
      none: 'None (Offline)',
      allowlist: 'Allowlist',
      unrestricted: 'Unrestricted',
    },
    intensityLabel: {
      relaxed_readonly: 'Read-Only Relaxed',
      balanced_guarded: 'Balanced Guarded',
      strict_cosign: 'Strict Cosign',
    },
    priorityBadge: (p) => `Priority P${p}`,
    maxRiskBadge: (risk) => `Max Risk <= ${risk}`,
    readOnlyBadge: 'Read-Only Only',
    readWriteBadge: 'Workspace Ops Allowed',
    guardrailHourBadge: (n) => `${n}/hour cap`,
    guardrailSessionBadge: (n) => `${n}/session cap`,
    guardrailTripBadge: (n) => `Trip on ${n} errors`,
    maintenanceWindowPrefix: 'Maintenance window: ',
    expiresAtPrefix: 'Expires: ',
    updatedAtPrefix: 'Updated ',
    simulateBtn: (days) => `Simulate Impact (${days}d)`,
    editRule: 'Edit',
    deleteRule: 'Delete',
    deleteConfirmTitle: 'Delete this auto-policy rule?',
    deleteConfirmDesc: (name) =>
      `Deleting "${name}" is permanent and recorded in the governance audit log.`,
    deleteSuccess: 'Policy rule deleted',
    toggleSuccess: (enabled) =>
      enabled ? 'Policy rule enabled' : 'Policy rule disabled',
    simTitle: '14-Day Historical Replay Blast-Radius Simulator',
    simSubtitle:
      'Run a read-only dry-run replay against historical approvals (works on draft and tripped rules) to quantify automation impact and safety blocks.',
    simRuleLabel: 'Target Policy Rule',
    simRulePlaceholder: 'Select a policy rule to simulate',
    simWindowLabel: 'Replay Window',
    simWindowOption: (days) => `Last ${days}d`,
    simRunBtn: (days) => `Simulate Impact (${days}d)`,
    simAdminOnlyTooltip: 'Admin role required to run historical replay simulation',
    simNoRuleWarning:
      'Create or select a policy rule before running a historical replay simulation.',
    simDryRunBanner: (ruleName, days) =>
      `Dry-run replay complete for "${ruleName}" over the past ${days} days (read-only; no live queue impact).`,
    simKpiWouldAutoApprove: 'Would Auto-Approve',
    simKpiMatchedHint: (matched) => `${matched} total approval(s) matched`,
    simKpiHistoricalShare: 'Historical Approval Share',
    simKpiHistoricalHint: (total, days) =>
      `of ${total} historical approval(s) in ${days}d`,
    simKpiHighRiskBlocked: 'Blocked High-Risk Count',
    simKpiHighRiskHint: 'Intercepted by high/critical & destructive denylists',
    simKpiHoursSaved: 'Est. Reviewer Time Saved',
    simKpiHoursHint: (mins) => `Estimated at ${mins} min per human review`,
    simSamplesTitle: (count) => `Sample Matched Records (${count} shown)`,
    simSamplesEmpty:
      'No historical approval records matched this rule in the selected window',
    colApproval: 'Approval',
    colTool: 'Tool Invocation',
    colInferredRisk: 'Inferred Risk',
    colHistoricalStatus: 'Historical Status',
    colSimulatedAction: 'Simulated Action',
    colReasonExcerpt: 'Reason Excerpt',
    colCreatedAt: 'Created At',
    draftSuffix: 'Draft',
    trippedSuffix: 'Tripped',
    enabledSuffix: 'Enabled',
    drawerCreateTitle: 'New Auto-Policy Rule',
    drawerEditTitle: 'Edit Auto-Policy Rule',
    drawerPresetTitle: (presetName) => `Customize Preset: ${presetName}`,
    drawerSave: 'Save Rule',
    drawerCancel: 'Cancel',
    fieldName: 'Policy Name',
    fieldNamePlaceholder: 'e.g. Read-only workspace inspection auto-approve',
    fieldDescription: 'Governance Description (optional)',
    fieldDescriptionPlaceholder:
      'Document scope boundaries, review rationale, or duty constraints',
    fieldPriority: 'Priority (0-10000, lower evaluates first)',
    fieldEnabled: 'Enable Rule Immediately',
    fieldEnabledHint:
      'Safe default: keep disabled until 14-day historical replay verifies blast radius.',
    fieldScopeType: 'Scope Type',
    fieldScopeId: 'Scope UUID (Project or Employee ID)',
    fieldScopeIdPlaceholder: 'e.g. 00000000-0000-0000-0000-000000000001',
    fieldAction: 'Decision Action',
    fieldMatchSection: 'Match Conditions & Risk Ceiling',
    fieldToolPatterns: 'Tool Glob Patterns (* and ?, comma or newline separated)',
    fieldToolPatternsPlaceholder: 'read_*, get_*, list_*, git_status',
    fieldToolPatternsHint:
      '1 to 50 patterns; linear ReDoS-free glob matching.',
    fieldMaxRisk: 'Maximum Risk Tier',
    fieldAutoApproveInvariant:
      'Hard security invariant: Auto-Approve rules only allow Low or Medium risk ceilings. High and Critical operations are strictly blocked from auto-approval.',
    fieldReadOnlyOnly:
      'Read-only tools only (rejects mutating, shell, or destructive tool signals)',
    fieldMaintenanceWindowId: 'Require Active Maintenance Window UUID (optional)',
    fieldMaintenanceWindowPlaceholder:
      'Leave blank to allow outside maintenance windows',
    fieldGuardrailSection: 'Rate Quotas & Circuit Breaker Guardrails',
    fieldMaxPerHour: 'Hourly Quota Cap (1-1000)',
    fieldMaxPerSession: 'Per-Session Quota Cap (1-200)',
    fieldTripErrors: 'Consecutive Failures to Trip Breaker (1-50)',
    fieldExpiresAt: 'Expiration Timestamp ISO8601 (optional)',
    fieldExpiresAtPlaceholder:
      'e.g. 2027-01-15T00:00:00.000Z (blank = no expiry)',
    expiresPreset7d: '+7 days',
    expiresPreset30d: '+30 days',
    expiresPresetClear: 'Clear',
    valNameRequired: 'Policy name is required',
    valNameTooLong: 'Policy name must be 120 characters or fewer',
    valDescriptionTooLong: 'Description must be 2000 characters or fewer',
    valPriorityRange: 'Priority must be an integer between 0 and 10000',
    valScopeIdRequired:
      'A valid UUID is required when scope is Project or Employee',
    valToolPatternsRequired: 'Provide at least one tool glob pattern',
    valToolPatternsTooMany: 'At most 50 tool glob patterns are allowed',
    valToolPatternTooLong: 'Each tool pattern must be 160 characters or fewer',
    valHighRiskAutoApproveForbidden:
      'Auto-Approve rules cannot allow High or Critical risk tiers',
    valMaintenanceWindowUuid: 'Maintenance window ID must be a valid UUID',
    valMaxPerHourRange: 'Hourly quota cap must be an integer between 1 and 1000',
    valMaxPerSessionRange:
      'Per-session quota cap must be an integer between 1 and 200',
    valTripErrorsRange:
      'Circuit-breaker error threshold must be an integer between 1 and 50',
    valExpiresAtInvalid: 'Expiration must be a valid ISO8601 timestamp',
    saveCreateSuccess: 'Auto-policy rule created',
    saveUpdateSuccess: 'Auto-policy rule updated',
  },
};

const RISK_TONE: Record<ApprovalAutoPolicyRiskLevel, PillTone> = {
  low: 'success',
  medium: 'info',
  high: 'warning',
  critical: 'danger',
};

const ACTION_TONE: Record<ApprovalAutoPolicyAction, PillTone> = {
  auto_approve: 'success',
  require_cosign: 'warning',
  escalate_immediately: 'danger',
};

const INTENSITY_TONE: Record<ApprovalIntensity, PillTone> = {
  relaxed_readonly: 'success',
  balanced_guarded: 'info',
  strict_cosign: 'warning',
};

function SemanticPill({
  tone = 'neutral',
  mono = false,
  icon,
  children,
  testId,
}: {
  tone?: PillTone;
  mono?: boolean;
  icon?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <span
      className="acf-auto-policy__pill"
      data-tone={tone}
      data-mono={mono ? 'true' : undefined}
      data-testid={testId}
    >
      {icon}
      <span>{children}</span>
    </span>
  );
}

function KpiTile({
  label,
  value,
  hint,
  tone = 'neutral',
  testId,
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?: PillTone;
  testId: string;
}) {
  return (
    <div
      className="acf-auto-policy__kpi-tile"
      data-tone={tone}
      data-testid={testId}
    >
      <span className="acf-auto-policy__kpi-label">{label}</span>
      <span className="acf-auto-policy__kpi-value">{value}</span>
      {hint ? <span className="acf-auto-policy__kpi-hint">{hint}</span> : null}
    </div>
  );
}

function shortUuid(id: string | null | undefined): string {
  if (!id) return '';
  return id.length > 12 ? `${id.slice(0, 8)}...` : id;
}

function addDaysIso(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

interface AutoPolicyRuleDrawerProps {
  open: boolean;
  editing: ApprovalAutoPolicyRule | null;
  presetSeed: {
    preset: AtomicPermissionPreset;
    payload: CreateApprovalAutoPolicyRulePayload;
  } | null;
  defaultScopeType: ApprovalAutoPolicyScopeType;
  defaultScopeId: string;
  lang: LocaleKey;
  copy: PanelCopy;
  onClose: () => void;
  onSaved: (saved: ApprovalAutoPolicyRule, isNew: boolean) => void;
}

function AutoPolicyRuleDrawer({
  open,
  editing,
  presetSeed,
  defaultScopeType,
  defaultScopeId,
  lang,
  copy,
  onClose,
  onSaved,
}: AutoPolicyRuleDrawerProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<number>(AUTO_POLICY_DEFAULT_PRIORITY);
  const [enabled, setEnabled] = useState(false);
  const [scopeType, setScopeType] =
    useState<ApprovalAutoPolicyScopeType>('global');
  const [scopeId, setScopeId] = useState('');
  const [action, setAction] = useState<ApprovalAutoPolicyAction>('auto_approve');
  const [toolPatternsRaw, setToolPatternsRaw] = useState('');
  const [maxRiskLevel, setMaxRiskLevel] =
    useState<ApprovalAutoPolicyRiskLevel>('low');
  const [readOnlyOnly, setReadOnlyOnly] = useState(true);
  const [maintenanceWindowId, setMaintenanceWindowId] = useState('');
  const [maxPerHour, setMaxPerHour] = useState<number>(
    DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerHour,
  );
  const [maxPerSession, setMaxPerSession] = useState<number>(
    DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerSession,
  );
  const [tripErrors, setTripErrors] = useState<number>(
    DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.tripOnConsecutiveErrors,
  );
  const [expiresAt, setExpiresAt] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    if (editing) {
      setName(editing.name);
      setDescription(editing.description ?? '');
      setPriority(editing.priority);
      setEnabled(editing.enabled);
      setScopeType(editing.scopeType);
      setScopeId(editing.scopeId ?? '');
      setAction(editing.action);
      setToolPatternsRaw(editing.matchConditions.toolPatterns.join(', '));
      setMaxRiskLevel(editing.matchConditions.maxRiskLevel);
      setReadOnlyOnly(editing.matchConditions.readOnlyOnly);
      setMaintenanceWindowId(
        editing.matchConditions.requireActiveMaintenanceWindowId ?? '',
      );
      setMaxPerHour(editing.guardrails.maxPerHour);
      setMaxPerSession(editing.guardrails.maxPerSession);
      setTripErrors(editing.guardrails.tripOnConsecutiveErrors);
      setExpiresAt(editing.expiresAt ?? '');
      return;
    }

    if (presetSeed) {
      const p = presetSeed.payload;
      setName(p.name);
      setDescription(p.description ?? '');
      setPriority(p.priority ?? AUTO_POLICY_DEFAULT_PRIORITY);
      setEnabled(p.enabled ?? false);
      setScopeType(p.scopeType ?? defaultScopeType);
      setScopeId(p.scopeId ?? (defaultScopeType === 'global' ? '' : defaultScopeId));
      setAction(p.action ?? 'auto_approve');
      setToolPatternsRaw(p.matchConditions.toolPatterns.join(', '));
      setMaxRiskLevel(p.matchConditions.maxRiskLevel);
      setReadOnlyOnly(p.matchConditions.readOnlyOnly);
      setMaintenanceWindowId(
        p.matchConditions.requireActiveMaintenanceWindowId ?? '',
      );
      setMaxPerHour(
        p.guardrails?.maxPerHour ??
          DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerHour,
      );
      setMaxPerSession(
        p.guardrails?.maxPerSession ??
          DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerSession,
      );
      setTripErrors(
        p.guardrails?.tripOnConsecutiveErrors ??
          DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.tripOnConsecutiveErrors,
      );
      setExpiresAt(p.expiresAt ?? '');
      return;
    }

    setName('');
    setDescription('');
    setPriority(AUTO_POLICY_DEFAULT_PRIORITY);
    setEnabled(false);
    setScopeType(defaultScopeType);
    setScopeId(defaultScopeType === 'global' ? '' : defaultScopeId);
    setAction('auto_approve');
    setToolPatternsRaw('read_*, get_*, list_*');
    setMaxRiskLevel('low');
    setReadOnlyOnly(true);
    setMaintenanceWindowId('');
    setMaxPerHour(DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerHour);
    setMaxPerSession(DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerSession);
    setTripErrors(
      DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.tripOnConsecutiveErrors,
    );
    setExpiresAt('');
  }, [open, editing, presetSeed, defaultScopeType, defaultScopeId]);

  const handleActionChange = (nextAction: ApprovalAutoPolicyAction) => {
    setAction(nextAction);
    setMaxRiskLevel((prev) => clampRiskForAction(nextAction, prev));
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError(copy.valNameRequired);
      return;
    }
    if (trimmedName.length > 120) {
      setFormError(copy.valNameTooLong);
      return;
    }

    const trimmedDesc = description.trim();
    if (trimmedDesc.length > 2000) {
      setFormError(copy.valDescriptionTooLong);
      return;
    }

    if (
      !Number.isInteger(priority) ||
      priority < AUTO_POLICY_MIN_PRIORITY ||
      priority > AUTO_POLICY_MAX_PRIORITY
    ) {
      setFormError(copy.valPriorityRange);
      return;
    }

    const trimmedScopeId = scopeId.trim();
    if (scopeType !== 'global' && !isUuidShape(trimmedScopeId)) {
      setFormError(copy.valScopeIdRequired);
      return;
    }

    const parsedPatterns = parseToolPatternsInput(toolPatternsRaw);
    if (parsedPatterns.length === 0) {
      setFormError(copy.valToolPatternsRequired);
      return;
    }
    if (parsedPatterns.length > AUTO_POLICY_MAX_TOOL_PATTERNS) {
      setFormError(copy.valToolPatternsTooMany);
      return;
    }
    if (parsedPatterns.some((p) => p.length > AUTO_POLICY_MAX_PATTERN_LENGTH)) {
      setFormError(copy.valToolPatternTooLong);
      return;
    }

    if (action === 'auto_approve' && isHighOrCriticalRisk(maxRiskLevel)) {
      setFormError(copy.valHighRiskAutoApproveForbidden);
      return;
    }

    const trimmedWindowId = maintenanceWindowId.trim();
    if (trimmedWindowId && !isUuidShape(trimmedWindowId)) {
      setFormError(copy.valMaintenanceWindowUuid);
      return;
    }

    if (
      !Number.isInteger(maxPerHour) ||
      maxPerHour < GUARDRAIL_MAX_PER_HOUR_MIN ||
      maxPerHour > GUARDRAIL_MAX_PER_HOUR_MAX
    ) {
      setFormError(copy.valMaxPerHourRange);
      return;
    }
    if (
      !Number.isInteger(maxPerSession) ||
      maxPerSession < GUARDRAIL_MAX_PER_SESSION_MIN ||
      maxPerSession > GUARDRAIL_MAX_PER_SESSION_MAX
    ) {
      setFormError(copy.valMaxPerSessionRange);
      return;
    }
    if (
      !Number.isInteger(tripErrors) ||
      tripErrors < GUARDRAIL_TRIP_ERRORS_MIN ||
      tripErrors > GUARDRAIL_TRIP_ERRORS_MAX
    ) {
      setFormError(copy.valTripErrorsRange);
      return;
    }

    const trimmedExpires = expiresAt.trim();
    let normalizedExpires: string | null = null;
    if (trimmedExpires) {
      const parsedMs = Date.parse(trimmedExpires);
      if (!Number.isFinite(parsedMs)) {
        setFormError(copy.valExpiresAtInvalid);
        return;
      }
      normalizedExpires = new Date(parsedMs).toISOString();
    }

    const payload: CreateApprovalAutoPolicyRulePayload = {
      name: trimmedName,
      description: trimmedDesc || null,
      enabled,
      priority,
      scopeType,
      scopeId: scopeType === 'global' ? null : trimmedScopeId.toLowerCase(),
      action,
      matchConditions: {
        toolPatterns: parsedPatterns,
        maxRiskLevel,
        readOnlyOnly,
        ...(trimmedWindowId
          ? { requireActiveMaintenanceWindowId: trimmedWindowId.toLowerCase() }
          : {}),
      },
      guardrails: {
        maxPerHour,
        maxPerSession,
        tripOnConsecutiveErrors: tripErrors,
      },
      expiresAt: normalizedExpires,
    };

    setFormError(null);
    setSaving(true);
    try {
      if (editing) {
        const updated = await updateAutoPolicyRule(editing.id, payload);
        message.success(copy.saveUpdateSuccess);
        onSaved(updated, false);
      } else {
        const created = await createAutoPolicyRule(payload);
        message.success(copy.saveCreateSuccess);
        onSaved(created, true);
      }
      onClose();
    } catch (err: unknown) {
      showApiError(err, copy.drawerSave);
    } finally {
      setSaving(false);
    }
  };

  const drawerTitle = editing
    ? copy.drawerEditTitle
    : presetSeed
      ? copy.drawerPresetTitle(
          lang === 'zh' ? presetSeed.preset.labelZh : presetSeed.preset.label,
        )
      : copy.drawerCreateTitle;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={drawerTitle}
      size={580}
      destroyOnHidden
      extra={
        <Space>
          <Button onClick={onClose}>{copy.drawerCancel}</Button>
          <Button
            type="primary"
            loading={saving}
            onClick={() => void handleSubmit()}
            data-testid="auto-policy-drawer-save-btn"
          >
            {copy.drawerSave}
          </Button>
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        {formError ? (
          <Alert
            type="error"
            showIcon
            title={formError}
            data-testid="auto-policy-drawer-error"
          />
        ) : null}

        <div className="acf-auto-policy__sim-field">
          <label
            htmlFor="auto-policy-name-input"
            className="acf-auto-policy__sim-field-label"
          >
            {copy.fieldName}
          </label>
          <Input
            id="auto-policy-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={copy.fieldNamePlaceholder}
            maxLength={120}
            data-testid="auto-policy-name-input"
          />
        </div>

        <div className="acf-auto-policy__sim-field">
          <label
            htmlFor="auto-policy-desc-input"
            className="acf-auto-policy__sim-field-label"
          >
            {copy.fieldDescription}
          </label>
          <Input.TextArea
            id="auto-policy-desc-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={copy.fieldDescriptionPlaceholder}
            rows={2}
            maxLength={2000}
          />
        </div>

        <div className="acf-auto-policy__form-grid">
          <div className="acf-auto-policy__sim-field">
            <label
              htmlFor="auto-policy-action-select"
              className="acf-auto-policy__sim-field-label"
            >
              {copy.fieldAction}
            </label>
            <Select
              id="auto-policy-action-select"
              value={action}
              onChange={handleActionChange}
              aria-label={copy.fieldAction}
              options={APPROVAL_AUTO_POLICY_ACTIONS.map((a) => ({
                value: a,
                label: copy.actionLabel[a],
              }))}
            />
          </div>

          <div className="acf-auto-policy__sim-field">
            <label
              htmlFor="auto-policy-priority-input"
              className="acf-auto-policy__sim-field-label"
            >
              {copy.fieldPriority}
            </label>
            <InputNumber
              id="auto-policy-priority-input"
              value={priority}
              onChange={(val) =>
                setPriority(typeof val === 'number' ? val : AUTO_POLICY_DEFAULT_PRIORITY)
              }
              min={AUTO_POLICY_MIN_PRIORITY}
              max={AUTO_POLICY_MAX_PRIORITY}
              style={{ width: '100%' }}
            />
          </div>
        </div>

        <div className="acf-auto-policy__form-grid">
          <div className="acf-auto-policy__sim-field">
            <label
              htmlFor="auto-policy-scope-type"
              className="acf-auto-policy__sim-field-label"
            >
              {copy.fieldScopeType}
            </label>
            <Select
              id="auto-policy-scope-type"
              value={scopeType}
              onChange={(val: ApprovalAutoPolicyScopeType) => {
                setScopeType(val);
                if (val === 'global') setScopeId('');
              }}
              aria-label={copy.fieldScopeType}
              options={APPROVAL_AUTO_POLICY_SCOPE_TYPES.map((st) => ({
                value: st,
                label: copy.scopeLabel[st],
              }))}
            />
          </div>

          {scopeType !== 'global' ? (
            <div className="acf-auto-policy__sim-field">
              <label
                htmlFor="auto-policy-scope-id"
                className="acf-auto-policy__sim-field-label"
              >
                {copy.fieldScopeId}
              </label>
              <Input
                id="auto-policy-scope-id"
                value={scopeId}
                onChange={(e) => setScopeId(e.target.value)}
                placeholder={copy.fieldScopeIdPlaceholder}
                className="acf-auto-policy__mono"
              />
            </div>
          ) : null}
        </div>

        <div className="acf-auto-policy__form-section">
          <Text strong>{copy.fieldMatchSection}</Text>

          <div className="acf-auto-policy__sim-field">
            <label
              htmlFor="auto-policy-patterns-input"
              className="acf-auto-policy__sim-field-label"
            >
              {copy.fieldToolPatterns}
            </label>
            <Input.TextArea
              id="auto-policy-patterns-input"
              value={toolPatternsRaw}
              onChange={(e) => setToolPatternsRaw(e.target.value)}
              placeholder={copy.fieldToolPatternsPlaceholder}
              rows={2}
              className="acf-auto-policy__mono"
              data-testid="auto-policy-patterns-input"
            />
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
              {copy.fieldToolPatternsHint}
            </Text>
          </div>

          <div className="acf-auto-policy__sim-field">
            <label
              htmlFor="auto-policy-risk-select"
              className="acf-auto-policy__sim-field-label"
            >
              {copy.fieldMaxRisk}
            </label>
            <Select
              id="auto-policy-risk-select"
              value={maxRiskLevel}
              onChange={(val: ApprovalAutoPolicyRiskLevel) =>
                setMaxRiskLevel(val)
              }
              aria-label={copy.fieldMaxRisk}
              options={APPROVAL_AUTO_POLICY_RISK_LEVELS.map((r) => ({
                value: r,
                label: copy.riskLabel[r],
                disabled: action === 'auto_approve' && isHighOrCriticalRisk(r),
              }))}
            />
          </div>

          {action === 'auto_approve' ? (
            <Alert
              type="info"
              showIcon
              icon={<LockOutlined />}
              title={copy.fieldAutoApproveInvariant}
              data-testid="auto-policy-risk-invariant-alert"
            />
          ) : null}

          <Space align="center" style={{ justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 'var(--acf-font-sm)' }}>
              {copy.fieldReadOnlyOnly}
            </Text>
            <Switch
              checked={readOnlyOnly}
              onChange={setReadOnlyOnly}
              aria-label={copy.fieldReadOnlyOnly}
            />
          </Space>

          <div className="acf-auto-policy__sim-field">
            <label
              htmlFor="auto-policy-window-input"
              className="acf-auto-policy__sim-field-label"
            >
              {copy.fieldMaintenanceWindowId}
            </label>
            <Input
              id="auto-policy-window-input"
              value={maintenanceWindowId}
              onChange={(e) => setMaintenanceWindowId(e.target.value)}
              placeholder={copy.fieldMaintenanceWindowPlaceholder}
              className="acf-auto-policy__mono"
            />
          </div>
        </div>

        <div className="acf-auto-policy__form-section">
          <Text strong>{copy.fieldGuardrailSection}</Text>
          <div className="acf-auto-policy__form-grid">
            <div className="acf-auto-policy__sim-field">
              <label
                htmlFor="auto-policy-max-hour"
                className="acf-auto-policy__sim-field-label"
              >
                {copy.fieldMaxPerHour}
              </label>
              <InputNumber
                id="auto-policy-max-hour"
                value={maxPerHour}
                onChange={(val) =>
                  setMaxPerHour(
                    typeof val === 'number'
                      ? val
                      : DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerHour,
                  )
                }
                min={GUARDRAIL_MAX_PER_HOUR_MIN}
                max={GUARDRAIL_MAX_PER_HOUR_MAX}
                style={{ width: '100%' }}
              />
            </div>
            <div className="acf-auto-policy__sim-field">
              <label
                htmlFor="auto-policy-max-session"
                className="acf-auto-policy__sim-field-label"
              >
                {copy.fieldMaxPerSession}
              </label>
              <InputNumber
                id="auto-policy-max-session"
                value={maxPerSession}
                onChange={(val) =>
                  setMaxPerSession(
                    typeof val === 'number'
                      ? val
                      : DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerSession,
                  )
                }
                min={GUARDRAIL_MAX_PER_SESSION_MIN}
                max={GUARDRAIL_MAX_PER_SESSION_MAX}
                style={{ width: '100%' }}
              />
            </div>
            <div className="acf-auto-policy__sim-field">
              <label
                htmlFor="auto-policy-trip-errors"
                className="acf-auto-policy__sim-field-label"
              >
                {copy.fieldTripErrors}
              </label>
              <InputNumber
                id="auto-policy-trip-errors"
                value={tripErrors}
                onChange={(val) =>
                  setTripErrors(
                    typeof val === 'number'
                      ? val
                      : DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.tripOnConsecutiveErrors,
                  )
                }
                min={GUARDRAIL_TRIP_ERRORS_MIN}
                max={GUARDRAIL_TRIP_ERRORS_MAX}
                style={{ width: '100%' }}
              />
            </div>
          </div>
        </div>

        <div className="acf-auto-policy__sim-field">
          <label
            htmlFor="auto-policy-expires-input"
            className="acf-auto-policy__sim-field-label"
          >
            {copy.fieldExpiresAt}
          </label>
          <Input
            id="auto-policy-expires-input"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
            placeholder={copy.fieldExpiresAtPlaceholder}
            className="acf-auto-policy__mono"
          />
          <Space size="small" wrap>
            <Button
              size="small"
              onClick={() => setExpiresAt(addDaysIso(7))}
            >
              {copy.expiresPreset7d}
            </Button>
            <Button
              size="small"
              onClick={() => setExpiresAt(addDaysIso(30))}
            >
              {copy.expiresPreset30d}
            </Button>
            <Button size="small" onClick={() => setExpiresAt('')}>
              {copy.expiresPresetClear}
            </Button>
          </Space>
        </div>

        <div className="acf-auto-policy__form-section">
          <Space align="center" style={{ justifyContent: 'space-between' }}>
            <Text strong>{copy.fieldEnabled}</Text>
            <Switch
              checked={enabled}
              onChange={setEnabled}
              aria-label={copy.fieldEnabled}
              data-testid="auto-policy-enabled-switch"
            />
          </Space>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
            {copy.fieldEnabledHint}
          </Text>
        </div>
      </Space>
    </Drawer>
  );
}

export interface ApprovalAutoPolicyPanelProps {
  /** Whether rule create/edit/toggle/delete/reset actions are enabled (defaults to true). */
  canManage?: boolean;
  /** Optional project UUID filter forwarded to list queries and create defaults. */
  projectId?: string;
  /** Optional employee UUID filter forwarded to list queries and create defaults. */
  employeeId?: string;
}

export function ApprovalAutoPolicyPanel({
  canManage = true,
  projectId,
  employeeId,
}: ApprovalAutoPolicyPanelProps = {}) {
  const { i18n } = useTranslation();
  const lang: LocaleKey = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[lang];

  const rulesGuard = useRaceGuard();
  const presetsGuard = useRaceGuard();
  const simGuard = useRaceGuard();
  const simAbortRef = useRef<AbortController | null>(null);

  const [presets, setPresets] = useState<AtomicPermissionPreset[]>([]);
  const [presetsLoading, setPresetsLoading] = useState(true);
  const [presetsError, setPresetsError] = useState<unknown>(null);
  const [applyingPresetId, setApplyingPresetId] = useState<string | null>(null);

  const [rules, setRules] = useState<ApprovalAutoPolicyRule[]>([]);
  const [rulesTotal, setRulesTotal] = useState(0);
  const [rulesLoading, setRulesLoading] = useState(true);
  const [rulesError, setRulesError] = useState<unknown>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);

  const [statusFilter, setStatusFilter] = useState<RuleStatusFilter>('all');
  const [actionFilter, setActionFilter] = useState<RuleActionFilter>('all');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [resettingBreakerId, setResettingBreakerId] = useState<string | null>(
    null,
  );

  // Drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<ApprovalAutoPolicyRule | null>(
    null,
  );
  const [presetSeed, setPresetSeed] = useState<{
    preset: AtomicPermissionPreset;
    payload: CreateApprovalAutoPolicyRulePayload;
  } | null>(null);

  // 14-day Historical Replay Simulator state
  const [simRuleId, setSimRuleId] = useState<string | undefined>(undefined);
  const [simWindowDays, setSimWindowDays] = useState<number>(
    AUTO_POLICY_DEFAULT_REPLAY_WINDOW_DAYS,
  );
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);
  const [simResult, setSimResult] = useState<HistoricalReplayResult | null>(
    null,
  );

  const simulatorRef = useRef<HTMLDivElement | null>(null);

  const defaultScopeType: ApprovalAutoPolicyScopeType = employeeId
    ? 'employee'
    : projectId
      ? 'project'
      : 'global';
  const defaultScopeId = employeeId ?? projectId ?? '';

  const loadPresets = useCallback(
    async (signal?: AbortSignal) => {
      const seq = presetsGuard.next();
      setPresetsLoading(true);
      setPresetsError(null);
      try {
        const res = await listAutoPolicyPresets(signal);
        if (!presetsGuard.isLatest(seq) || signal?.aborted) return;
        setPresets(res.items ?? []);
      } catch (err: unknown) {
        if (!presetsGuard.isLatest(seq) || signal?.aborted) return;
        setPresetsError(err);
      } finally {
        if (presetsGuard.isLatest(seq)) setPresetsLoading(false);
      }
    },
    [presetsGuard],
  );

  const loadRules = useCallback(
    async (signal?: AbortSignal) => {
      const seq = rulesGuard.next();
      setRulesLoading(true);
      setRulesError(null);
      try {
        const params = employeeId
          ? { scopeType: 'employee' as const, scopeId: employeeId }
          : projectId
            ? { scopeType: 'project' as const, scopeId: projectId }
            : undefined;
        const res = await listAutoPolicyRules(params, signal);
        if (!rulesGuard.isLatest(seq) || signal?.aborted) return;
        const nextItems = res.items ?? [];
        setRules(nextItems);
        setRulesTotal(res.total ?? nextItems.length);
        setLastSyncedAt(new Date());
        setSimRuleId((prev) => {
          if (prev && nextItems.some((r) => r.id === prev)) return prev;
          return nextItems[0]?.id;
        });
      } catch (err: unknown) {
        if (!rulesGuard.isLatest(seq) || signal?.aborted) return;
        setRulesError(err);
      } finally {
        if (rulesGuard.isLatest(seq)) setRulesLoading(false);
      }
    },
    [employeeId, projectId, rulesGuard],
  );

  const refreshAll = useCallback(() => {
    void loadPresets();
    void loadRules();
  }, [loadPresets, loadRules]);

  useEffect(() => {
    const controller = new AbortController();
    void loadPresets(controller.signal);
    void loadRules(controller.signal);
    return () => controller.abort();
  }, [loadPresets, loadRules]);

  // Abort in-flight simulation and reset result on unmount or scope change
  useEffect(() => {
    simAbortRef.current?.abort();
    simAbortRef.current = null;
    simGuard.next();
    setSimLoading(false);
    setSimError(null);
    setSimResult(null);
    return () => {
      simAbortRef.current?.abort();
      simAbortRef.current = null;
      simGuard.next();
    };
  }, [employeeId, projectId, simGuard]);

  const trippedRules = useMemo(
    () => rules.filter((r) => r.breakerTripped),
    [rules],
  );

  const counts = useMemo(() => {
    let enabledCount = 0;
    let autoApproveCount = 0;
    for (const rule of rules) {
      if (rule.enabled) enabledCount += 1;
      if (rule.action === 'auto_approve') autoApproveCount += 1;
    }
    return {
      total: rulesTotal || rules.length,
      enabled: enabledCount,
      tripped: trippedRules.length,
      autoApprove: autoApproveCount,
    };
  }, [rules, rulesTotal, trippedRules.length]);

  const filteredRules = useMemo(() => {
    return rules.filter((rule) => {
      if (statusFilter === 'enabled' && !rule.enabled) return false;
      if (statusFilter === 'disabled' && rule.enabled) return false;
      if (statusFilter === 'tripped' && !rule.breakerTripped) return false;
      if (actionFilter !== 'all' && rule.action !== actionFilter) return false;
      return true;
    });
  }, [rules, statusFilter, actionFilter]);

  const handleOpenCreate = () => {
    setEditingRule(null);
    setPresetSeed(null);
    setDrawerOpen(true);
  };

  const handleOpenEdit = (rule: ApprovalAutoPolicyRule) => {
    setEditingRule(rule);
    setPresetSeed(null);
    setDrawerOpen(true);
  };

  const handlePreviewPreset = (preset: AtomicPermissionPreset) => {
    const payload = buildCreatePayloadFromPreset(preset, lang, {
      scopeType: defaultScopeType,
      scopeId: defaultScopeType === 'global' ? null : defaultScopeId,
    });
    setEditingRule(null);
    setPresetSeed({ preset, payload });
    setDrawerOpen(true);
  };

  const handleApplyPreset = async (preset: AtomicPermissionPreset) => {
    const payload = buildCreatePayloadFromPreset(preset, lang, {
      scopeType: defaultScopeType,
      scopeId: defaultScopeType === 'global' ? null : defaultScopeId,
    });
    setApplyingPresetId(preset.id);
    try {
      const created = await createAutoPolicyRule(payload);
      message.success(copy.presetApplySuccess(created.name));
      setRules((prev) => [created, ...prev]);
      setRulesTotal((prev) => prev + 1);
      setSimRuleId(created.id);
      void loadRules();
    } catch (err: unknown) {
      showApiError(err, copy.presetApplyBtn);
    } finally {
      setApplyingPresetId(null);
    }
  };

  const handleToggleRule = async (
    rule: ApprovalAutoPolicyRule,
    nextEnabled: boolean,
  ) => {
    setTogglingId(rule.id);
    try {
      const updated = await updateAutoPolicyRule(rule.id, {
        enabled: nextEnabled,
      });
      setRules((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      message.success(copy.toggleSuccess(nextEnabled));
    } catch (err: unknown) {
      showApiError(err, copy.editRule);
    } finally {
      setTogglingId(null);
    }
  };

  const handleDeleteRule = async (rule: ApprovalAutoPolicyRule) => {
    try {
      await deleteAutoPolicyRule(rule.id);
      message.success(copy.deleteSuccess);
      setRules((prev) => prev.filter((item) => item.id !== rule.id));
      setRulesTotal((prev) => Math.max(0, prev - 1));
      if (simRuleId === rule.id) {
        simAbortRef.current?.abort();
        simAbortRef.current = null;
        simGuard.next();
        setSimLoading(false);
        setSimResult(null);
      }
      void loadRules();
    } catch (err: unknown) {
      showApiError(err, copy.deleteRule);
    }
  };

  const handleResetBreaker = async (rule: ApprovalAutoPolicyRule) => {
    setResettingBreakerId(rule.id);
    try {
      const updated = await resetAutoPolicyBreaker(rule.id);
      setRules((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      message.success(copy.breakerResetSuccess);
    } catch (err: unknown) {
      showApiError(err, copy.breakerResetBtn);
    } finally {
      setResettingBreakerId(null);
    }
  };

  const runSimulation = useCallback(
    async (targetRuleId?: string, overrideWindowDays?: number) => {
      if (!canManage) return;
      const resolvedRuleId = targetRuleId ?? simRuleId;
      const resolvedWindow = overrideWindowDays ?? simWindowDays;
      if (!resolvedRuleId) return;

      simAbortRef.current?.abort();
      const controller = new AbortController();
      simAbortRef.current = controller;
      const seq = simGuard.next();

      setSimLoading(true);
      setSimError(null);
      try {
        const result = await simulateAutoPolicyRule(
          resolvedRuleId,
          { windowDays: resolvedWindow },
          controller.signal,
        );
        if (controller.signal.aborted || !simGuard.isLatest(seq)) return;
        setSimResult(result);
      } catch (err: unknown) {
        if (controller.signal.aborted || !simGuard.isLatest(seq)) return;
        setSimError(err);
      } finally {
        if (simAbortRef.current === controller) {
          simAbortRef.current = null;
        }
        if (simGuard.isLatest(seq)) {
          setSimLoading(false);
        }
      }
    },
    [canManage, simGuard, simRuleId, simWindowDays],
  );

  const handleSimulateFromRule = (rule: ApprovalAutoPolicyRule) => {
    if (!canManage) return;
    setSimRuleId(rule.id);
    simulatorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    void runSimulation(rule.id, simWindowDays);
  };

  const simulatedRule = useMemo(
    () => rules.find((r) => r.id === (simResult?.ruleId ?? simRuleId)) ?? null,
    [rules, simResult?.ruleId, simRuleId],
  );

  const sharePercent = useMemo(
    () =>
      simResult
        ? computeAutoApproveSharePercent(
            simResult.wouldAutoApproveCount,
            simResult.totalHistorical,
          )
        : 0,
    [simResult],
  );

  const reviewerTimeSaved = useMemo(
    () =>
      simResult
        ? estimateReviewerHoursSaved(
            simResult.wouldAutoApproveCount,
            REVIEWER_MINUTES_PER_APPROVAL,
          )
        : estimateReviewerHoursSaved(0, REVIEWER_MINUTES_PER_APPROVAL),
    [simResult],
  );

  const sampleColumns: ColumnsType<HistoricalReplaySampleMatch> = useMemo(
    () => [
      {
        title: copy.colApproval,
        key: 'approval',
        width: 190,
        render: (_, row) => (
          <Space orientation="vertical" size={2}>
            <Text strong className="acf-auto-policy__mono">
              {row.approvalKey}
            </Text>
            <Text
              type="secondary"
              className="acf-auto-policy__mono"
              style={{ fontSize: 'var(--acf-font-xs)' }}
            >
              {shortUuid(row.approvalId)}
            </Text>
          </Space>
        ),
      },
      {
        title: copy.colTool,
        key: 'toolName',
        width: 210,
        render: (_, row) => (
          <Space size={6} wrap>
            <span className="acf-auto-policy__pattern-chip">{row.toolName}</span>
            {row.readOnly ? (
              <SemanticPill tone="success">{copy.readOnlyBadge}</SemanticPill>
            ) : null}
          </Space>
        ),
      },
      {
        title: copy.colInferredRisk,
        key: 'inferredRiskLevel',
        width: 110,
        render: (_, row) => (
          <SemanticPill tone={RISK_TONE[row.inferredRiskLevel]}>
            {copy.riskLabel[row.inferredRiskLevel]}
          </SemanticPill>
        ),
      },
      {
        title: copy.colHistoricalStatus,
        dataIndex: 'historicalStatus',
        key: 'historicalStatus',
        width: 120,
        render: (status: string) => <Tag>{status}</Tag>,
      },
      {
        title: copy.colSimulatedAction,
        key: 'actionWouldTake',
        width: 150,
        render: (_, row) => (
          <SemanticPill tone={ACTION_TONE[row.actionWouldTake]}>
            {copy.actionLabel[row.actionWouldTake]}
          </SemanticPill>
        ),
      },
      {
        title: copy.colReasonExcerpt,
        dataIndex: 'reasonExcerpt',
        key: 'reasonExcerpt',
        ellipsis: true,
        render: (excerpt: string | null) => (
          <Text type="secondary">{excerpt || '-'}</Text>
        ),
      },
      {
        title: copy.colCreatedAt,
        dataIndex: 'createdAt',
        key: 'createdAt',
        width: 170,
        render: (val: string) => (
          <Text
            type="secondary"
            className="acf-auto-policy__tabular"
            style={{ fontSize: 'var(--acf-font-xs)' }}
          >
            {formatDateTime(val)}
          </Text>
        ),
      },
    ],
    [copy],
  );

  return (
    <div className="acf-auto-policy" data-testid="approval-auto-policy-panel">
      {/* ── Header & Summary KPIs ─────────────────────────────────────────── */}
      <div className="acf-auto-policy__header">
        <div>
          <Title level={4} style={{ margin: 0 }}>
            {copy.panelTitle}
          </Title>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-sm)' }}>
            {copy.panelSubtitle}
          </Text>
        </div>

        <Space wrap>
          {lastSyncedAt ? (
            <Text
              type="secondary"
              className="acf-auto-policy__tabular"
              style={{ fontSize: 'var(--acf-font-xs)' }}
            >
              {copy.lastSynced}: {formatDateTime(lastSyncedAt)}
            </Text>
          ) : null}
          <Button
            icon={<ReloadOutlined />}
            onClick={refreshAll}
            loading={rulesLoading || presetsLoading}
          >
            {copy.refresh}
          </Button>
          {canManage ? (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={handleOpenCreate}
              data-testid="auto-policy-new-rule-btn"
            >
              {copy.newRule}
            </Button>
          ) : null}
        </Space>
      </div>

      <div className="acf-auto-policy__kpi-grid">
        <KpiTile
          label={copy.kpiTotalRules}
          value={counts.total}
          tone="neutral"
          testId="auto-policy-kpi-total"
        />
        <KpiTile
          label={copy.kpiEnabledRules}
          value={counts.enabled}
          tone="info"
          testId="auto-policy-kpi-enabled"
        />
        <KpiTile
          label={copy.kpiTrippedBreakers}
          value={counts.tripped}
          tone={counts.tripped > 0 ? 'danger' : 'success'}
          testId="auto-policy-kpi-tripped"
        />
        <KpiTile
          label={copy.kpiAutoApproveRules}
          value={counts.autoApprove}
          tone="success"
          testId="auto-policy-kpi-auto-approve"
        />
      </div>

      {/* ── Circuit Breaker Governance Banner ─────────────────────────────── */}
      <div
        className="acf-auto-policy__breaker-banner"
        data-state={trippedRules.length > 0 ? 'tripped' : 'healthy'}
        data-testid="auto-policy-breaker-banner"
        role="status"
      >
        <Space orientation="vertical" size={4} style={{ flex: 1, minWidth: 260 }}>
          <Space size={8} align="center">
            {trippedRules.length > 0 ? (
              <FireOutlined
                style={{ color: 'var(--acf-color-danger-text)' }}
              />
            ) : (
              <CheckCircleOutlined
                style={{ color: 'var(--acf-color-success-text)' }}
              />
            )}
            <span className="acf-auto-policy__breaker-title">
              {trippedRules.length > 0
                ? copy.breakerTrippedTitle(trippedRules.length)
                : copy.breakerHealthyTitle}
            </span>
          </Space>
          <span className="acf-auto-policy__breaker-desc">
            {trippedRules.length > 0
              ? copy.breakerTrippedDesc
              : copy.breakerHealthyDesc}
          </span>
        </Space>

        {trippedRules.length > 0 ? (
          <Space orientation="vertical" size={6}>
            {trippedRules.map((rule) => (
              <Space key={rule.id} size={8} wrap>
                <SemanticPill tone="danger" icon={<WarningOutlined />}>
                  {rule.name}
                </SemanticPill>
                <Text
                  type="secondary"
                  style={{ fontSize: 'var(--acf-font-xs)' }}
                >
                  {rule.breakerTrippedReason || copy.breakerReasonFallback}
                </Text>
                {canManage ? (
                  <Popconfirm
                    title={copy.breakerResetConfirmTitle}
                    description={copy.breakerResetConfirmDesc(rule.name)}
                    onConfirm={() => void handleResetBreaker(rule)}
                    okText={copy.breakerResetBtn}
                  >
                    <Button
                      size="small"
                      danger
                      loading={resettingBreakerId === rule.id}
                      data-testid={`banner-reset-breaker-${rule.id}`}
                    >
                      {copy.breakerResetBtn}
                    </Button>
                  </Popconfirm>
                ) : null}
              </Space>
            ))}
          </Space>
        ) : null}
      </div>

      {/* ── Section 1: 3 Atomic Permission Presets ────────────────────────── */}
      <Card
        size="small"
        title={
          <Space size={8}>
            <SafetyCertificateOutlined />
            <span>{copy.presetsTitle}</span>
          </Space>
        }
        data-testid="auto-policy-presets-section"
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
            {copy.presetsSubtitle}
          </Text>

          {presetsError ? (
            <StateError
              error={presetsError}
              onRetry={() => void loadPresets()}
            />
          ) : presets.length === 0 && !presetsLoading ? (
            <Empty description={copy.presetsEmpty} />
          ) : (
            <div className="acf-auto-policy__presets-grid">
              {presets.map((preset) => {
                const displayName =
                  lang === 'zh' ? preset.labelZh : preset.label;
                const previewPatterns = preset.recommendedToolPatterns.slice(
                  0,
                  5,
                );
                const extraCount =
                  preset.recommendedToolPatterns.length -
                  previewPatterns.length;

                return (
                  <div
                    key={preset.id}
                    className="acf-auto-policy__preset-card"
                    data-testid={`auto-policy-preset-${preset.id}`}
                  >
                    <Space
                      orientation="vertical"
                      size="small"
                      style={{ width: '100%' }}
                    >
                      <div className="acf-auto-policy__preset-meta">
                        <Text strong>{displayName}</Text>
                        <SemanticPill
                          tone={INTENSITY_TONE[preset.approvalIntensity]}
                        >
                          {copy.intensityLabel[preset.approvalIntensity]}
                        </SemanticPill>
                        <SemanticPill tone={ACTION_TONE[preset.defaultAction]}>
                          {copy.actionLabel[preset.defaultAction]}
                        </SemanticPill>
                      </div>

                      <Text
                        type="secondary"
                        style={{ fontSize: 'var(--acf-font-xs)' }}
                      >
                        {preset.description}
                      </Text>

                      <div className="acf-auto-policy__preset-specs">
                        <div>
                          <span className="acf-auto-policy__preset-spec-label">
                            {copy.presetSandboxLabel}
                          </span>
                          <span className="acf-auto-policy__preset-spec-value">
                            {copy.sandboxLabel[preset.sandboxMode]}
                          </span>
                        </div>
                        <div>
                          <span className="acf-auto-policy__preset-spec-label">
                            {copy.presetNetworkLabel}
                          </span>
                          <span className="acf-auto-policy__preset-spec-value">
                            {copy.networkLabel[preset.sandboxNetworkMode]}
                          </span>
                        </div>
                        <div>
                          <span className="acf-auto-policy__preset-spec-label">
                            {copy.presetMaxRiskLabel}
                          </span>
                          <span className="acf-auto-policy__preset-spec-value">
                            {preset.maxAutoApproveRiskLevel
                              ? copy.riskLabel[preset.maxAutoApproveRiskLevel]
                              : copy.presetNoAutoApprove}
                          </span>
                        </div>
                        <div>
                          <span className="acf-auto-policy__preset-spec-label">
                            {copy.presetSignatureLabel}
                          </span>
                          <span className="acf-auto-policy__preset-spec-value">
                            {preset.signatureGrantEligible
                              ? copy.presetEligible
                              : copy.presetDisabled}
                          </span>
                        </div>
                      </div>

                      <Space size={4} wrap>
                        {previewPatterns.map((pat) => (
                          <span
                            key={pat}
                            className="acf-auto-policy__pattern-chip"
                          >
                            {pat}
                          </span>
                        ))}
                        {extraCount > 0 ? (
                          <SemanticPill tone="neutral">
                            {copy.presetMorePatterns(extraCount)}
                          </SemanticPill>
                        ) : null}
                      </Space>

                      <Text
                        type="secondary"
                        className="acf-auto-policy__tabular"
                        style={{ fontSize: 'var(--acf-font-xs)' }}
                      >
                        {copy.presetGuardrailLabel}:{' '}
                        {copy.guardrailHourBadge(
                          preset.recommendedGuardrails.maxPerHour,
                        )}{' '}
                        /
                        {' '}
                        {copy.guardrailSessionBadge(
                          preset.recommendedGuardrails.maxPerSession,
                        )}{' '}
                        /
                        {' '}
                        {copy.guardrailTripBadge(
                          preset.recommendedGuardrails.tripOnConsecutiveErrors,
                        )}
                      </Text>
                    </Space>

                    {canManage ? (
                      <Space wrap>
                        <Button
                          size="small"
                          type="primary"
                          icon={<ThunderboltOutlined />}
                          loading={applyingPresetId === preset.id}
                          onClick={() => void handleApplyPreset(preset)}
                          data-testid={`apply-preset-btn-${preset.id}`}
                        >
                          {copy.presetApplyBtn}
                        </Button>
                        <Button
                          size="small"
                          icon={<EditOutlined />}
                          onClick={() => handlePreviewPreset(preset)}
                          data-testid={`preview-preset-btn-${preset.id}`}
                        >
                          {copy.presetPreviewBtn}
                        </Button>
                      </Space>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </Space>
      </Card>

      {/* ── Section 2: Policy Rules List ──────────────────────────────────── */}
      <Card
        size="small"
        title={
          <Space size={8}>
            <SafetyOutlined />
            <span>{copy.rulesTitle}</span>
            <SemanticPill tone="neutral" mono>
              {filteredRules.length}/{rules.length}
            </SemanticPill>
          </Space>
        }
        extra={
          <Space wrap>
            <Segmented
              size="small"
              value={statusFilter}
              onChange={(val) => setStatusFilter(val as RuleStatusFilter)}
              options={[
                { value: 'all', label: copy.filterAll },
                { value: 'enabled', label: copy.filterEnabled },
                { value: 'disabled', label: copy.filterDisabled },
                { value: 'tripped', label: copy.filterTripped },
              ]}
            />
            <Select
              size="small"
              value={actionFilter}
              onChange={(val: RuleActionFilter) => setActionFilter(val)}
              style={{ width: 168 }}
              aria-label={copy.filterAllActions}
              options={[
                { value: 'all', label: copy.filterAllActions },
                ...APPROVAL_AUTO_POLICY_ACTIONS.map((a) => ({
                  value: a,
                  label: copy.actionLabel[a],
                })),
              ]}
            />
          </Space>
        }
        data-testid="auto-policy-rules-section"
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
            {copy.rulesSubtitle}
          </Text>

          {rulesError ? (
            <StateError error={rulesError} onRetry={() => void loadRules()} />
          ) : filteredRules.length === 0 && !rulesLoading ? (
            <Empty description={copy.rulesEmpty} />
          ) : (
            <div className="acf-auto-policy__rule-list">
              {filteredRules.map((rule) => (
                <div
                  key={rule.id}
                  className="acf-auto-policy__rule-card"
                  data-tripped={rule.breakerTripped ? 'true' : undefined}
                  data-testid="auto-policy-rule-card"
                >
                  <div className="acf-auto-policy__rule-top">
                    <div className="acf-auto-policy__rule-details">
                      <SemanticPill tone="info" mono>
                        {copy.priorityBadge(rule.priority)}
                      </SemanticPill>
                      <Text strong>{rule.name}</Text>
                      <SemanticPill tone={ACTION_TONE[rule.action]}>
                        {copy.actionLabel[rule.action]}
                      </SemanticPill>
                      <SemanticPill
                        tone={RISK_TONE[rule.matchConditions.maxRiskLevel]}
                      >
                        {copy.maxRiskBadge(
                          copy.riskLabel[rule.matchConditions.maxRiskLevel],
                        )}
                      </SemanticPill>
                      <SemanticPill tone="neutral" mono={Boolean(rule.scopeId)}>
                        {rule.scopeId
                          ? `${copy.scopeLabel[rule.scopeType]}: ${shortUuid(rule.scopeId)}`
                          : copy.scopeLabel[rule.scopeType]}
                      </SemanticPill>
                      <SemanticPill
                        tone={
                          rule.matchConditions.readOnlyOnly ? 'success' : 'info'
                        }
                      >
                        {rule.matchConditions.readOnlyOnly
                          ? copy.readOnlyBadge
                          : copy.readWriteBadge}
                      </SemanticPill>
                      {rule.breakerTripped ? (
                        <SemanticPill
                          tone="danger"
                          icon={<FireOutlined />}
                          testId={`rule-tripped-badge-${rule.id}`}
                        >
                          {copy.breakerTrippedBadge}
                        </SemanticPill>
                      ) : null}
                    </div>

                    <Space size="small" wrap>
                      <Tooltip
                        title={
                          rule.enabled
                            ? copy.enabledSuffix
                            : copy.draftSuffix
                        }
                      >
                        <Switch
                          size="small"
                          checked={rule.enabled}
                          disabled={!canManage}
                          loading={togglingId === rule.id}
                          onChange={(checked) =>
                            void handleToggleRule(rule, checked)
                          }
                          aria-label={`${rule.name} ${copy.fieldEnabled}`}
                          data-testid={`rule-toggle-${rule.id}`}
                        />
                      </Tooltip>

                      <Tooltip
                        title={
                          !canManage ? copy.simAdminOnlyTooltip : undefined
                        }
                      >
                        <Button
                          size="small"
                          type="link"
                          className="acf-auto-policy__link-btn"
                          icon={<ExperimentOutlined />}
                          disabled={!canManage}
                          onClick={() => handleSimulateFromRule(rule)}
                          data-testid={`rule-simulate-btn-${rule.id}`}
                        >
                          {copy.simulateBtn(simWindowDays)}
                        </Button>
                      </Tooltip>

                      {canManage ? (
                        <>
                          <Button
                            size="small"
                            icon={<EditOutlined />}
                            onClick={() => handleOpenEdit(rule)}
                            data-testid={`rule-edit-btn-${rule.id}`}
                          >
                            {copy.editRule}
                          </Button>
                          <Popconfirm
                            title={copy.deleteConfirmTitle}
                            description={copy.deleteConfirmDesc(rule.name)}
                            onConfirm={() => void handleDeleteRule(rule)}
                            okText={copy.deleteRule}
                          >
                            <Button
                              size="small"
                              danger
                              icon={<DeleteOutlined />}
                              data-testid={`rule-delete-btn-${rule.id}`}
                            >
                              {copy.deleteRule}
                            </Button>
                          </Popconfirm>
                        </>
                      ) : null}
                    </Space>
                  </div>

                  {rule.description ? (
                    <Text
                      type="secondary"
                      style={{ fontSize: 'var(--acf-font-xs)' }}
                    >
                      {rule.description}
                    </Text>
                  ) : null}

                  <Space size={6} wrap>
                    {rule.matchConditions.toolPatterns.map((pat) => (
                      <span
                        key={pat}
                        className="acf-auto-policy__pattern-chip"
                      >
                        {pat}
                      </span>
                    ))}
                  </Space>

                  <Space size={8} wrap>
                    <SemanticPill tone="neutral" mono>
                      {copy.guardrailHourBadge(rule.guardrails.maxPerHour)}
                    </SemanticPill>
                    <SemanticPill tone="neutral" mono>
                      {copy.guardrailSessionBadge(
                        rule.guardrails.maxPerSession,
                      )}
                    </SemanticPill>
                    <SemanticPill tone="warning" mono>
                      {copy.guardrailTripBadge(
                        rule.guardrails.tripOnConsecutiveErrors,
                      )}
                    </SemanticPill>
                    {rule.matchConditions.requireActiveMaintenanceWindowId ? (
                      <SemanticPill tone="info" mono>
                        {copy.maintenanceWindowPrefix}
                        {shortUuid(
                          rule.matchConditions.requireActiveMaintenanceWindowId,
                        )}
                      </SemanticPill>
                    ) : null}
                    {rule.expiresAt ? (
                      <SemanticPill tone="neutral" mono>
                        {copy.expiresAtPrefix}
                        {formatDateTime(rule.expiresAt)}
                      </SemanticPill>
                    ) : null}
                  </Space>

                  {rule.breakerTripped ? (
                    <Alert
                      type="error"
                      showIcon
                      title={
                        rule.breakerTrippedReason || copy.breakerReasonFallback
                      }
                      action={
                        canManage ? (
                          <Popconfirm
                            title={copy.breakerResetConfirmTitle}
                            description={copy.breakerResetConfirmDesc(rule.name)}
                            onConfirm={() => void handleResetBreaker(rule)}
                            okText={copy.breakerResetBtn}
                          >
                            <Button
                              size="small"
                              danger
                              loading={resettingBreakerId === rule.id}
                              data-testid={`rule-reset-breaker-btn-${rule.id}`}
                            >
                              {copy.breakerResetBtn}
                            </Button>
                          </Popconfirm>
                        ) : undefined
                      }
                    />
                  ) : null}

                  <div className="acf-auto-policy__rule-footer">
                    <span className="acf-auto-policy__mono">{rule.id}</span>
                    <span className="acf-auto-policy__tabular">
                      {copy.updatedAtPrefix}
                      {formatDateTime(rule.updatedAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Space>
      </Card>

      {/* ── Section 3: 14-Day Historical Replay Blast-Radius Simulator ─────── */}
      <div ref={simulatorRef}>
        <Card
          size="small"
          title={
            <Space size={8}>
              <ExperimentOutlined />
              <span>{copy.simTitle}</span>
            </Space>
          }
          data-testid="auto-policy-simulator-section"
        >
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
              {copy.simSubtitle}
            </Text>

            <div className="acf-auto-policy__sim-controls">
              <div
                className="acf-auto-policy__sim-field"
                style={{ flex: 1, minWidth: 260 }}
              >
                <label
                  htmlFor="auto-policy-sim-rule-select"
                  className="acf-auto-policy__sim-field-label"
                >
                  {copy.simRuleLabel}
                </label>
                <Select
                  id="auto-policy-sim-rule-select"
                  value={simRuleId}
                  onChange={setSimRuleId}
                  placeholder={copy.simRulePlaceholder}
                  aria-label={copy.simRuleLabel}
                  options={rules.map((r) => {
                    const stateTag = r.breakerTripped
                      ? copy.trippedSuffix
                      : r.enabled
                        ? copy.enabledSuffix
                        : copy.draftSuffix;
                    return {
                      value: r.id,
                      label: `${r.name} [${stateTag}]`,
                    };
                  })}
                />
              </div>

              <div className="acf-auto-policy__sim-field">
                <span className="acf-auto-policy__sim-field-label">
                  {copy.simWindowLabel}
                </span>
                <Segmented
                  value={simWindowDays}
                  onChange={(val) => setSimWindowDays(Number(val))}
                  options={[
                    { value: 7, label: copy.simWindowOption(7) },
                    { value: 14, label: copy.simWindowOption(14) },
                    { value: 30, label: copy.simWindowOption(30) },
                  ]}
                />
              </div>

              <Tooltip
                title={!canManage ? copy.simAdminOnlyTooltip : undefined}
              >
                <Button
                  type="primary"
                  icon={<ExperimentOutlined />}
                  loading={simLoading}
                  disabled={!canManage || !simRuleId}
                  onClick={() => void runSimulation()}
                  data-testid="auto-policy-simulate-btn"
                >
                  {copy.simRunBtn(simWindowDays)}
                </Button>
              </Tooltip>
            </div>

            {!simRuleId && !rulesLoading ? (
              <Alert type="warning" showIcon title={copy.simNoRuleWarning} />
            ) : null}

            {simError ? (
              <StateError
                error={simError}
                onRetry={() => void runSimulation()}
              />
            ) : null}

            {simResult ? (
              <Space
                orientation="vertical"
                size="middle"
                style={{ width: '100%' }}
                data-testid="auto-policy-sim-result"
              >
                <Alert
                  type="info"
                  showIcon
                  title={copy.simDryRunBanner(
                    simulatedRule?.name ?? simResult.ruleId,
                    simResult.windowDays,
                  )}
                />

                <div className="acf-auto-policy__kpi-grid">
                  <KpiTile
                    label={copy.simKpiWouldAutoApprove}
                    value={simResult.wouldAutoApproveCount}
                    hint={copy.simKpiMatchedHint(simResult.matchedCount)}
                    tone="success"
                    testId="sim-kpi-would-auto-approve"
                  />
                  <KpiTile
                    label={copy.simKpiHistoricalShare}
                    value={`${sharePercent}%`}
                    hint={copy.simKpiHistoricalHint(
                      simResult.totalHistorical,
                      simResult.windowDays,
                    )}
                    tone="info"
                    testId="sim-kpi-historical-share"
                  />
                  <KpiTile
                    label={copy.simKpiHighRiskBlocked}
                    value={simResult.highRiskBlockedCount}
                    hint={copy.simKpiHighRiskHint}
                    tone={
                      simResult.highRiskBlockedCount > 0 ? 'warning' : 'neutral'
                    }
                    testId="sim-kpi-high-risk-blocked"
                  />
                  <KpiTile
                    label={copy.simKpiHoursSaved}
                    value={reviewerTimeSaved.formatted}
                    hint={copy.simKpiHoursHint(REVIEWER_MINUTES_PER_APPROVAL)}
                    tone="info"
                    testId="sim-kpi-hours-saved"
                  />
                </div>

                <Text strong>
                  {copy.simSamplesTitle(simResult.sampleMatches.length)}
                </Text>

                {simResult.sampleMatches.length === 0 ? (
                  <Empty description={copy.simSamplesEmpty} />
                ) : (
                  <Table<HistoricalReplaySampleMatch>
                    size="small"
                    rowKey={(row) => `${row.approvalId}:${row.approvalKey}`}
                    columns={sampleColumns}
                    dataSource={simResult.sampleMatches}
                    pagination={{ pageSize: 10, hideOnSinglePage: true }}
                    scroll={{ x: 960 }}
                    data-testid="auto-policy-sim-table"
                  />
                )}
              </Space>
            ) : null}
          </Space>
        </Card>
      </div>

      {/* ── Create / Edit / Preset Customize Drawer ───────────────────────── */}
      <AutoPolicyRuleDrawer
        open={drawerOpen}
        editing={editingRule}
        presetSeed={presetSeed}
        defaultScopeType={defaultScopeType}
        defaultScopeId={defaultScopeId}
        lang={lang}
        copy={copy}
        onClose={() => setDrawerOpen(false)}
        onSaved={(saved, isNew) => {
          if (isNew) {
            setRules((prev) => [saved, ...prev]);
            setRulesTotal((prev) => prev + 1);
            setSimRuleId(saved.id);
          } else {
            setRules((prev) =>
              prev.map((item) => (item.id === saved.id ? saved : item)),
            );
          }
          void loadRules();
        }}
      />
    </div>
  );
}

export default ApprovalAutoPolicyPanel;
