// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2410 > 900、ApprovalEscalationPanel@L1277 函数体 1226 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  InputNumber,
  Modal,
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
  AlertOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  MoonOutlined,
  PlusOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  createEscalationRule,
  deleteEscalationRule,
  listEscalationRules,
  listPendingApprovalSla,
  simulateEscalation,
  updateEscalationRule,
} from '../../api/approvalEscalation';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  APPROVAL_ESCALATION_ACTIONS,
  APPROVAL_ESCALATION_RISK_LEVELS,
  APPROVAL_ESCALATION_TARGET_TYPES,
  COMMON_ESCALATION_TIMEZONES,
  ESCALATION_RULE_DEFAULT_PRIORITY,
  ESCALATION_RULE_MAX_PRIORITY,
  ESCALATION_RULE_MIN_PRIORITY,
  ESCALATION_TIER_MAX_AFTER_MINUTES,
  ESCALATION_TIER_MIN_AFTER_MINUTES,
  computeLiveSlaTiming,
  formatDurationSeconds,
  formatHourLabel,
  formatOffsetMinutes,
  sortEscalationTiers,
  type ApprovalEscalationAction,
  type ApprovalEscalationQuietHours,
  type ApprovalEscalationRiskLevel,
  type ApprovalEscalationRule,
  type ApprovalEscalationTargetType,
  type ApprovalEscalationTier,
  type ApprovalEscalationTierLevel,
  type ApprovalSlaState,
  type CreateApprovalEscalationRulePayload,
  type PendingApprovalSlaItem,
  type SimulateApprovalEscalationPayload,
  type SimulateApprovalEscalationResult,
} from './approvalEscalationTypes';

const { Text, Title } = Typography;

type LocaleKey = 'zh' | 'en';
type WatchlistFilter = 'all' | ApprovalSlaState;

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_QUIET_HOURS: ApprovalEscalationQuietHours = {
  enabled: false,
  timezone: 'Asia/Shanghai',
  startHour: 22,
  endHour: 8,
  deferNonCritical: true,
};

interface TierDraft {
  afterMinutes: number;
  targetType: ApprovalEscalationTargetType;
  targetRef: string;
  action: ApprovalEscalationAction;
}

interface PanelCopy {
  kpiPending: string;
  kpiBreached: string;
  kpiWarning: string;
  kpiActiveRules: string;
  lastSynced: string;
  refresh: string;
  watchlistTitle: string;
  watchlistSubtitle: string;
  watchlistEmpty: string;
  filterAll: string;
  filterBreached: string;
  filterWarning: string;
  filterOk: string;
  colSlaState: string;
  colApproval: string;
  colRiskLevel: string;
  colCreatedAt: string;
  colElapsed: string;
  colNextTier: string;
  colCountdown: string;
  colActions: string;
  slaStateLabel: Record<ApprovalSlaState, string>;
  riskLabel: Record<ApprovalEscalationRiskLevel, string>;
  targetTypeLabel: Record<ApprovalEscalationTargetType, string>;
  actionLabel: Record<ApprovalEscalationAction, string>;
  countdownBreached: string;
  countdownNoNextTier: string;
  nextTierNone: string;
  simulateFromRow: string;
  rulesTitle: string;
  rulesSubtitle: string;
  rulesEmpty: string;
  newRule: string;
  editRule: string;
  deleteRule: string;
  deleteConfirmTitle: string;
  deleteConfirmDesc: (name: string) => string;
  deleteSuccess: string;
  toggleSuccess: string;
  allRisksBadge: string;
  toolPatternPrefix: string;
  projectPrefix: string;
  priorityBadge: (p: number) => string;
  quietHoursLabel: (start: string, end: string, tz: string) => string;
  quietHoursDeferHint: string;
  updatedAtPrefix: string;
  testInSimulator: string;
  modalCreateTitle: string;
  modalEditTitle: string;
  modalSave: string;
  modalCancel: string;
  fieldName: string;
  fieldNamePlaceholder: string;
  fieldDescription: string;
  fieldDescriptionPlaceholder: string;
  fieldRiskLevels: string;
  fieldRiskLevelsPlaceholder: string;
  fieldToolPattern: string;
  fieldToolPatternPlaceholder: string;
  fieldProjectId: string;
  fieldProjectIdPlaceholder: string;
  fieldPriority: string;
  fieldPriorityHint: string;
  fieldEnabled: string;
  fieldTiersTitle: string;
  fieldTiersHint: string;
  addTier: string;
  removeTier: string;
  tierAfterMinutes: string;
  tierTargetType: string;
  tierTargetRef: string;
  tierTargetRefPlaceholder: string;
  tierAction: string;
  quietHoursSectionTitle: string;
  quietHoursEnableLabel: string;
  quietHoursTimezone: string;
  quietHoursStartHour: string;
  quietHoursEndHour: string;
  quietHoursDeferNonCritical: string;
  valNameRequired: string;
  valProjectUuid: string;
  valTiersEmpty: string;
  valTargetRefRequired: (tier: number) => string;
  valAfterMinutesAscending: string;
  saveCreateSuccess: string;
  saveUpdateSuccess: string;
  simTitle: string;
  simSubtitle: string;
  simRiskLevel: string;
  simToolName: string;
  simToolNamePlaceholder: string;
  simProjectId: string;
  simProjectIdPlaceholder: string;
  simAt: string;
  simAtPlaceholder: string;
  simPresetNow: string;
  simPresetNight: string;
  simSubmit: string;
  simMatchedRule: string;
  simNoMatchTitle: string;
  simNoMatchDesc: string;
  simDeferredBadge: string;
  simDeferredNote: string;
  simImmediateBadge: string;
  simValInvalidDate: string;
  simValProjectUuid: string;
  simEmptyTimeline: string;
  simStepCount: (count: number) => string;
}

const COPY: Record<LocaleKey, PanelCopy> = {
  zh: {
    kpiPending: '监控中待审批',
    kpiBreached: 'SLA 已超时',
    kpiWarning: '即将升级预警',
    kpiActiveRules: '已启用升级规则',
    lastSynced: '最近同步',
    refresh: '刷新',
    watchlistTitle: '待审批 SLA 实时倒计时',
    watchlistSubtitle: '实时追踪待审批单据耗时、当前 SLA 状态与下一升级阶梯剩余时间',
    watchlistEmpty: '当前没有处于 SLA 监控队列中的待审批单据',
    filterAll: '全部',
    filterBreached: '已超时',
    filterWarning: '预警',
    filterOk: '正常',
    colSlaState: 'SLA 状态',
    colApproval: '审批单 / 工具',
    colRiskLevel: '风险等级',
    colCreatedAt: '发起时间',
    colElapsed: '已等待',
    colNextTier: '下一阶梯',
    colCountdown: '距下次升级',
    colActions: '操作',
    slaStateLabel: {
      ok: '正常',
      warning: '预警',
      breached: '已超时',
    },
    riskLabel: {
      low: '低风险',
      medium: '中风险',
      high: '高风险',
      critical: '极高危',
    },
    targetTypeLabel: {
      user: '指定用户',
      role: '角色组',
      oncall: '值班组',
      channel: '通知渠道',
    },
    actionLabel: {
      notify: '发送催办',
      reassign: '转派升级',
      auto_expire: '超时过期',
    },
    countdownBreached: '已超时 / 立即升级',
    countdownNoNextTier: '无后续阶梯',
    nextTierNone: '—',
    simulateFromRow: '模拟路径',
    rulesTitle: '分级升级阶梯规则',
    rulesSubtitle: '按风险等级、工具通配符与项目上下文匹配，按 L1 → L2 → L3 逐级催办升级',
    rulesEmpty: '暂未配置升级规则，点击右上角「新建规则」定义 L1–L3 升级阶梯',
    newRule: '新建规则',
    editRule: '编辑',
    deleteRule: '删除',
    deleteConfirmTitle: '确认删除升级规则',
    deleteConfirmDesc: (name) => `删除后「${name}」将立即停止匹配新待审批单据，此操作不可撤销。`,
    deleteSuccess: '升级规则已删除',
    toggleSuccess: '规则启用状态已更新',
    allRisksBadge: '全部风险等级',
    toolPatternPrefix: '工具',
    projectPrefix: '项目',
    priorityBadge: (p) => `优先级 P${p}`,
    quietHoursLabel: (start, end, tz) => `静默时段 ${start}–${end} (${tz})`,
    quietHoursDeferHint: '顺延非极高危',
    updatedAtPrefix: '更新于',
    testInSimulator: '带入模拟',
    modalCreateTitle: '新建 SLA 升级规则',
    modalEditTitle: '编辑 SLA 升级规则',
    modalSave: '保存规则',
    modalCancel: '取消',
    fieldName: '规则名称',
    fieldNamePlaceholder: '例如：高危生产部署三级催办',
    fieldDescription: '规则说明（可选）',
    fieldDescriptionPlaceholder: '补充适用场景或值班升级约定',
    fieldRiskLevels: '匹配风险等级（留空匹配全部）',
    fieldRiskLevelsPlaceholder: '留空表示匹配全部风险等级',
    fieldToolPattern: '工具通配符（可选，支持 * / ?）',
    fieldToolPatternPlaceholder: '例如：deploy_* 或 shell_exec',
    fieldProjectId: '绑定项目 UUID（可选，留空全局生效）',
    fieldProjectIdPlaceholder: '例如：550e8400-e29b-41d4-a716-446655440000',
    fieldPriority: '优先级（数值越小越优先）',
    fieldPriorityHint: '范围 0–10000，默认 100',
    fieldEnabled: '创建后立即启用',
    fieldTiersTitle: '升级阶梯配置（L1 → L2 → L3）',
    fieldTiersHint: '最多 3 级，等待分钟数须严格递增',
    addTier: '添加阶梯',
    removeTier: '移除',
    tierAfterMinutes: '触发阈值（分钟）',
    tierTargetType: '目标类型',
    tierTargetRef: '目标标识',
    tierTargetRefPlaceholder: '如 sre-oncall / security_admin / #prod-ops',
    tierAction: '升级动作',
    quietHoursSectionTitle: '静默时段策略（Quiet Hours）',
    quietHoursEnableLabel: '启用静默时段顺延',
    quietHoursTimezone: '时区（IANA）',
    quietHoursStartHour: '开始小时（0–23）',
    quietHoursEndHour: '结束小时（0–23）',
    quietHoursDeferNonCritical: '仅顺延非极高危审批（critical 仍即时告警）',
    valNameRequired: '请填写规则名称',
    valProjectUuid: '项目 ID 必须是合法 UUID 格式（或留空表示全局）',
    valTiersEmpty: '请至少配置 1 个升级阶梯',
    valTargetRefRequired: (tier) => `请填写 L${tier} 阶梯的目标标识`,
    valAfterMinutesAscending: '各阶梯触发分钟数必须为 1–10080 的整数且严格递增（L1 < L2 < L3）',
    saveCreateSuccess: '升级规则已创建',
    saveUpdateSuccess: '升级规则已更新',
    simTitle: '模拟升级路径',
    simSubtitle: '输入审批上下文与时间点，验证命中规则、L1–L3 触达时间线及静默时段顺延效果',
    simRiskLevel: '风险等级',
    simToolName: '工具名称（可选）',
    simToolNamePlaceholder: '例如：deploy_production',
    simProjectId: '项目 UUID（可选）',
    simProjectIdPlaceholder: '留空模拟全局上下文',
    simAt: '模拟发起时间（ISO8601，可选）',
    simAtPlaceholder: '留空默认使用当前时间，如 2026-12-26T23:30:00+08:00',
    simPresetNow: '当前时间',
    simPresetNight: '夜间静默 23:30',
    simSubmit: '模拟升级路径',
    simMatchedRule: '命中规则',
    simNoMatchTitle: '未命中任何已启用的升级规则',
    simNoMatchDesc: '请检查目标风险等级、工具通配符或项目绑定范围，或先创建/启用对应规则。',
    simDeferredBadge: '静默顺延',
    simDeferredNote: '该触达时刻落入静默时段且为非豁免风险，将顺延至静默窗口结束后触发',
    simImmediateBadge: '按时触发',
    simValInvalidDate: '模拟时间需为有效的 ISO8601 时间字符串（或留空）',
    simValProjectUuid: '模拟项目 ID 必须是合法 UUID 格式（或留空）',
    simEmptyTimeline: '命中规则未产生可执行的升级阶梯',
    simStepCount: (count) => `共 ${count} 级阶梯`,
  },
  en: {
    kpiPending: 'Pending Monitored',
    kpiBreached: 'SLA Breached',
    kpiWarning: 'Approaching Escalation',
    kpiActiveRules: 'Active Rules',
    lastSynced: 'Last synced',
    refresh: 'Refresh',
    watchlistTitle: 'Pending SLA Watchlist',
    watchlistSubtitle:
      'Live elapsed time, semantic SLA health, and countdown to next escalation tier',
    watchlistEmpty: 'No pending approvals are currently waiting under SLA watch',
    filterAll: 'All',
    filterBreached: 'Breached',
    filterWarning: 'Warning',
    filterOk: 'Healthy',
    colSlaState: 'SLA State',
    colApproval: 'Approval / Tool',
    colRiskLevel: 'Risk Level',
    colCreatedAt: 'Created At',
    colElapsed: 'Elapsed',
    colNextTier: 'Next Tier',
    colCountdown: 'Countdown',
    colActions: 'Action',
    slaStateLabel: {
      ok: 'Healthy',
      warning: 'Warning',
      breached: 'Breached',
    },
    riskLabel: {
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      critical: 'Critical',
    },
    targetTypeLabel: {
      user: 'User',
      role: 'Role',
      oncall: 'On-Call',
      channel: 'Channel',
    },
    actionLabel: {
      notify: 'Notify',
      reassign: 'Reassign',
      auto_expire: 'Auto Expire',
    },
    countdownBreached: 'Breached / Due now',
    countdownNoNextTier: 'No further tier',
    nextTierNone: '—',
    simulateFromRow: 'Simulate',
    rulesTitle: 'Escalation Rules & Visual Ladder',
    rulesSubtitle:
      'Matches approvals by risk, tool pattern, and project scope across L1 → L2 → L3 tiers',
    rulesEmpty:
      'No escalation rules configured yet. Click "New Rule" to define an L1–L3 ladder.',
    newRule: 'New Rule',
    editRule: 'Edit',
    deleteRule: 'Delete',
    deleteConfirmTitle: 'Delete escalation rule',
    deleteConfirmDesc: (name) =>
      `"${name}" will stop matching approvals immediately. This cannot be undone.`,
    deleteSuccess: 'Escalation rule deleted',
    toggleSuccess: 'Rule status updated',
    allRisksBadge: 'All Risks',
    toolPatternPrefix: 'Tool',
    projectPrefix: 'Project',
    priorityBadge: (p) => `Priority P${p}`,
    quietHoursLabel: (start, end, tz) => `Quiet Hours ${start}–${end} (${tz})`,
    quietHoursDeferHint: 'Defer non-critical',
    updatedAtPrefix: 'Updated',
    testInSimulator: 'Load into Simulator',
    modalCreateTitle: 'New SLA Escalation Rule',
    modalEditTitle: 'Edit SLA Escalation Rule',
    modalSave: 'Save Rule',
    modalCancel: 'Cancel',
    fieldName: 'Rule Name',
    fieldNamePlaceholder: 'e.g. High-Risk Production Deploy 3-Tier Ladder',
    fieldDescription: 'Description (optional)',
    fieldDescriptionPlaceholder: 'Operational scope or escalation policy notes',
    fieldRiskLevels: 'Risk Levels (leave empty to match all)',
    fieldRiskLevelsPlaceholder: 'Leave empty to match all risk levels',
    fieldToolPattern: 'Tool Pattern (optional, supports * / ?)',
    fieldToolPatternPlaceholder: 'e.g. deploy_* or shell_exec',
    fieldProjectId: 'Project UUID (optional, empty = global)',
    fieldProjectIdPlaceholder: 'e.g. 550e8400-e29b-41d4-a716-446655440000',
    fieldPriority: 'Priority (lower value wins first)',
    fieldPriorityHint: 'Range 0–10000, default 100',
    fieldEnabled: 'Enabled',
    fieldTiersTitle: 'Escalation Ladder Tiers (L1 → L2 → L3)',
    fieldTiersHint: '1 to 3 tiers with strictly increasing minute thresholds',
    addTier: 'Add Tier',
    removeTier: 'Remove',
    tierAfterMinutes: 'After (min)',
    tierTargetType: 'Target Type',
    tierTargetRef: 'Target Reference',
    tierTargetRefPlaceholder: 'e.g. sre-oncall / security_admin / #prod-ops',
    tierAction: 'Action',
    quietHoursSectionTitle: 'Quiet Hours Policy',
    quietHoursEnableLabel: 'Enable quiet hours deferral',
    quietHoursTimezone: 'Timezone (IANA)',
    quietHoursStartHour: 'Start Hour (0–23)',
    quietHoursEndHour: 'End Hour (0–23)',
    quietHoursDeferNonCritical:
      'Defer non-critical approvals only (critical still alerts immediately)',
    valNameRequired: 'Rule name is required',
    valProjectUuid: 'Project ID must be a valid UUID (or leave blank for global)',
    valTiersEmpty: 'Configure at least one escalation tier',
    valTargetRefRequired: (tier) => `Target reference is required for tier L${tier}`,
    valAfterMinutesAscending:
      'Tier minute thresholds must be integers in 1–10080 and strictly ascending (L1 < L2 < L3)',
    saveCreateSuccess: 'Escalation rule created',
    saveUpdateSuccess: 'Escalation rule updated',
    simTitle: 'Simulate Escalation',
    simSubtitle:
      'Preview matched rule, L1–L3 escalation timeline, and quiet-hours deferral behavior',
    simRiskLevel: 'Risk Level',
    simToolName: 'Tool Name (optional)',
    simToolNamePlaceholder: 'e.g. deploy_production',
    simProjectId: 'Project UUID (optional)',
    simProjectIdPlaceholder: 'Leave blank for global scope',
    simAt: 'Simulated At (ISO8601, optional)',
    simAtPlaceholder: 'Defaults to now, e.g. 2026-12-26T23:30:00+08:00',
    simPresetNow: 'Now',
    simPresetNight: 'Night 23:30',
    simSubmit: 'Simulate Escalation',
    simMatchedRule: 'Matched Rule',
    simNoMatchTitle: 'No enabled escalation rule matched',
    simNoMatchDesc:
      'Adjust risk level, tool name, or project scope, or enable a matching escalation rule.',
    simDeferredBadge: 'Quiet-Hours Deferred',
    simDeferredNote:
      'Trigger falls inside configured quiet hours and is deferred until quiet hours end',
    simImmediateBadge: 'On Schedule',
    simValInvalidDate: 'Simulated timestamp must be a valid ISO8601 date string',
    simValProjectUuid: 'Project ID must be a valid UUID (or leave blank)',
    simEmptyTimeline: 'Matched rule produced an empty escalation timeline',
    simStepCount: (count) => `${count} tier(s)`,
  },
};

const SLA_BADGE_TOKENS: Record<
  ApprovalSlaState,
  { bg: string; border: string; text: string; bar: string }
> = {
  ok: {
    bg: 'var(--acf-color-success-bg)',
    border: 'var(--acf-color-success-border)',
    text: 'var(--acf-color-success-text)',
    bar: 'var(--acf-color-success)',
  },
  warning: {
    bg: 'var(--acf-color-warning-bg)',
    border: 'var(--acf-color-warning-border)',
    text: 'var(--acf-color-warning-text)',
    bar: 'var(--acf-color-warning)',
  },
  breached: {
    bg: 'var(--acf-color-danger-bg)',
    border: 'var(--acf-color-danger-border)',
    text: 'var(--acf-color-danger-text)',
    bar: 'var(--acf-color-danger)',
  },
};

const RISK_BADGE_TOKENS: Record<
  ApprovalEscalationRiskLevel,
  { bg: string; border: string; text: string }
> = {
  low: {
    bg: 'var(--acf-color-neutral-bg)',
    border: 'var(--acf-color-neutral-border)',
    text: 'var(--acf-color-neutral-text)',
  },
  medium: {
    bg: 'var(--acf-color-info-bg)',
    border: 'var(--acf-color-info-border)',
    text: 'var(--acf-color-info-text)',
  },
  high: {
    bg: 'var(--acf-color-warning-bg)',
    border: 'var(--acf-color-warning-border)',
    text: 'var(--acf-color-warning-text)',
  },
  critical: {
    bg: 'var(--acf-color-danger-bg)',
    border: 'var(--acf-color-danger-border)',
    text: 'var(--acf-color-danger-text)',
  },
};

const ACTION_BADGE_TOKENS: Record<
  ApprovalEscalationAction,
  { bg: string; border: string; text: string }
> = {
  notify: {
    bg: 'var(--acf-color-info-bg)',
    border: 'var(--acf-color-info-border)',
    text: 'var(--acf-color-info-text)',
  },
  reassign: {
    bg: 'var(--acf-color-warning-bg)',
    border: 'var(--acf-color-warning-border)',
    text: 'var(--acf-color-warning-text)',
  },
  auto_expire: {
    bg: 'var(--acf-color-danger-bg)',
    border: 'var(--acf-color-danger-border)',
    text: 'var(--acf-color-danger-text)',
  },
};

function defaultTierDrafts(): TierDraft[] {
  return [
    {
      afterMinutes: 15,
      targetType: 'oncall',
      targetRef: 'sre-primary',
      action: 'notify',
    },
    {
      afterMinutes: 60,
      targetType: 'role',
      targetRef: 'security-lead',
      action: 'reassign',
    },
  ];
}

function buildNightPresetIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}T23:30:00+08:00`;
}

function SemanticPill({
  bg,
  border,
  text,
  icon,
  children,
  mono = false,
  testId,
  dataAttr,
}: {
  bg: string;
  border: string;
  text: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  mono?: boolean;
  testId?: string;
  dataAttr?: Record<string, string>;
}) {
  return (
    <span
      data-testid={testId}
      {...dataAttr}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '2px 8px',
        borderRadius: 999,
        backgroundColor: bg,
        border: `1px solid ${border}`,
        color: text,
        fontSize: 'var(--acf-font-xs, 12px)',
        fontWeight: 600,
        lineHeight: 1.45,
        whiteSpace: 'nowrap',
        fontVariantNumeric: 'tabular-nums',
        fontFamily: mono ? 'var(--acf-font-family-mono)' : undefined,
      }}
    >
      {icon}
      <span>{children}</span>
    </span>
  );
}

function KpiTile({
  label,
  value,
  tone = 'neutral',
  testId,
}: {
  label: string;
  value: string | number;
  tone?: 'neutral' | 'warning' | 'danger' | 'info';
  testId: string;
}) {
  const styles =
    tone === 'danger'
      ? {
          bg: 'var(--acf-color-danger-bg)',
          border: 'var(--acf-color-danger-border)',
          valueColor: 'var(--acf-color-danger-text)',
        }
      : tone === 'warning'
        ? {
            bg: 'var(--acf-color-warning-bg)',
            border: 'var(--acf-color-warning-border)',
            valueColor: 'var(--acf-color-warning-text)',
          }
        : tone === 'info'
          ? {
              bg: 'var(--acf-color-info-bg)',
              border: 'var(--acf-color-info-border)',
              valueColor: 'var(--acf-color-info-text)',
            }
          : {
              bg: 'var(--acf-color-surface)',
              border: 'var(--acf-color-border)',
              valueColor: 'var(--acf-color-text)',
            };

  return (
    <div
      data-testid={testId}
      style={{
        flex: '1 1 160px',
        minWidth: 150,
        padding: '12px 14px',
        borderRadius: 'var(--acf-radius-md, 10px)',
        backgroundColor: styles.bg,
        border: `1px solid ${styles.border}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}
    >
      <Text
        style={{
          fontSize: 'var(--acf-font-xs, 12px)',
          color: 'var(--acf-color-text-secondary)',
        }}
      >
        {label}
      </Text>
      <div
        style={{
          fontSize: 'var(--acf-font-xl, 20px)',
          fontWeight: 700,
          lineHeight: 1.2,
          color: styles.valueColor,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {value}
      </div>
    </div>
  );
}

interface EscalationRuleModalProps {
  open: boolean;
  editing: ApprovalEscalationRule | null;
  copy: PanelCopy;
  onClose: () => void;
  onSaved: () => void;
}

function EscalationRuleModal({
  open,
  editing,
  copy,
  onClose,
  onSaved,
}: EscalationRuleModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [riskLevels, setRiskLevels] = useState<ApprovalEscalationRiskLevel[]>([]);
  const [toolPattern, setToolPattern] = useState('');
  const [projectId, setProjectId] = useState('');
  const [priority, setPriority] = useState<number>(
    ESCALATION_RULE_DEFAULT_PRIORITY,
  );
  const [enabled, setEnabled] = useState(true);
  const [tiers, setTiers] = useState<TierDraft[]>(defaultTierDrafts);
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietTimezone, setQuietTimezone] = useState(
    DEFAULT_QUIET_HOURS.timezone,
  );
  const [quietStartHour, setQuietStartHour] = useState(
    DEFAULT_QUIET_HOURS.startHour,
  );
  const [quietEndHour, setQuietEndHour] = useState(DEFAULT_QUIET_HOURS.endHour);
  const [quietDeferNonCritical, setQuietDeferNonCritical] = useState(
    DEFAULT_QUIET_HOURS.deferNonCritical,
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setValidationError(null);
    if (editing) {
      setName(editing.name);
      setDescription(editing.description ?? '');
      setRiskLevels(editing.riskLevels ?? []);
      setToolPattern(editing.toolPattern ?? '');
      setProjectId(editing.projectId ?? '');
      setPriority(editing.priority ?? ESCALATION_RULE_DEFAULT_PRIORITY);
      setEnabled(editing.enabled);
      const sorted = sortEscalationTiers(editing.tiers ?? []);
      setTiers(
        sorted.length > 0
          ? sorted.map((item) => ({
              afterMinutes: item.afterMinutes,
              targetType: item.targetType,
              targetRef: item.targetRef,
              action: item.action,
            }))
          : defaultTierDrafts(),
      );
      if (editing.quietHours) {
        setQuietEnabled(editing.quietHours.enabled);
        setQuietTimezone(
          editing.quietHours.timezone || DEFAULT_QUIET_HOURS.timezone,
        );
        setQuietStartHour(editing.quietHours.startHour);
        setQuietEndHour(editing.quietHours.endHour);
        setQuietDeferNonCritical(editing.quietHours.deferNonCritical);
      } else {
        setQuietEnabled(false);
        setQuietTimezone(DEFAULT_QUIET_HOURS.timezone);
        setQuietStartHour(DEFAULT_QUIET_HOURS.startHour);
        setQuietEndHour(DEFAULT_QUIET_HOURS.endHour);
        setQuietDeferNonCritical(DEFAULT_QUIET_HOURS.deferNonCritical);
      }
    } else {
      setName('');
      setDescription('');
      setRiskLevels(['high', 'critical']);
      setToolPattern('');
      setProjectId('');
      setPriority(ESCALATION_RULE_DEFAULT_PRIORITY);
      setEnabled(true);
      setTiers(defaultTierDrafts());
      setQuietEnabled(false);
      setQuietTimezone(DEFAULT_QUIET_HOURS.timezone);
      setQuietStartHour(DEFAULT_QUIET_HOURS.startHour);
      setQuietEndHour(DEFAULT_QUIET_HOURS.endHour);
      setQuietDeferNonCritical(DEFAULT_QUIET_HOURS.deferNonCritical);
    }
  }, [open, editing]);

  const updateTierRow = (index: number, patch: Partial<TierDraft>) => {
    setTiers((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  };

  const addTierRow = () => {
    setTiers((prev) => {
      if (prev.length >= 3) return prev;
      const lastMinutes = prev[prev.length - 1]?.afterMinutes ?? 15;
      const suggestedMinutes = Math.min(
        ESCALATION_TIER_MAX_AFTER_MINUTES,
        Math.max(lastMinutes + 15, lastMinutes * 2),
      );
      return [
        ...prev,
        {
          afterMinutes: suggestedMinutes,
          targetType: prev.length === 2 ? 'channel' : 'role',
          targetRef: '',
          action: prev.length === 2 ? 'auto_expire' : 'reassign',
        },
      ];
    });
  };

  const removeTierRow = (index: number) => {
    setTiers((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setValidationError(copy.valNameRequired);
      return;
    }

    const trimmedProjectId = projectId.trim();
    if (trimmedProjectId && !UUID_SHAPE_RE.test(trimmedProjectId)) {
      setValidationError(copy.valProjectUuid);
      return;
    }

    if (tiers.length === 0) {
      setValidationError(copy.valTiersEmpty);
      return;
    }

    const normalizedTiers: ApprovalEscalationTier[] = [];
    let prevMinutes = 0;
    for (let idx = 0; idx < tiers.length; idx += 1) {
      const draft = tiers[idx];
      const tierNum = (idx + 1) as ApprovalEscalationTierLevel;
      const ref = draft.targetRef.trim();
      if (!ref) {
        setValidationError(copy.valTargetRefRequired(tierNum));
        return;
      }
      const mins = Math.round(Number(draft.afterMinutes));
      if (
        !Number.isInteger(mins) ||
        mins < ESCALATION_TIER_MIN_AFTER_MINUTES ||
        mins > ESCALATION_TIER_MAX_AFTER_MINUTES ||
        mins <= prevMinutes
      ) {
        setValidationError(copy.valAfterMinutesAscending);
        return;
      }
      prevMinutes = mins;
      normalizedTiers.push({
        tier: tierNum,
        afterMinutes: mins,
        targetType: draft.targetType,
        targetRef: ref,
        action: draft.action,
      });
    }

    setValidationError(null);
    setSubmitting(true);
    try {
      const payload: CreateApprovalEscalationRulePayload = {
        name: trimmedName,
        description: description.trim() ? description.trim() : null,
        enabled,
        priority: Math.max(
          ESCALATION_RULE_MIN_PRIORITY,
          Math.min(ESCALATION_RULE_MAX_PRIORITY, Math.round(priority)),
        ),
        projectId: trimmedProjectId ? trimmedProjectId : null,
        riskLevels,
        toolPattern: toolPattern.trim() ? toolPattern.trim() : null,
        tiers: normalizedTiers,
        quietHours: quietEnabled
          ? {
              enabled: true,
              timezone: quietTimezone.trim() || DEFAULT_QUIET_HOURS.timezone,
              startHour: Math.max(0, Math.min(23, Math.round(quietStartHour))),
              endHour: Math.max(0, Math.min(23, Math.round(quietEndHour))),
              deferNonCritical: quietDeferNonCritical,
            }
          : null,
      };

      if (editing) {
        await updateEscalationRule(editing.id, payload);
        message.success(copy.saveUpdateSuccess);
      } else {
        await createEscalationRule(payload);
        message.success(copy.saveCreateSuccess);
      }
      onSaved();
      onClose();
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const riskOptions = APPROVAL_ESCALATION_RISK_LEVELS.map((r) => ({
    value: r,
    label: copy.riskLabel[r],
  }));
  const targetOptions = APPROVAL_ESCALATION_TARGET_TYPES.map((tt) => ({
    value: tt,
    label: copy.targetTypeLabel[tt],
  }));
  const actionOptions = APPROVAL_ESCALATION_ACTIONS.map((a) => ({
    value: a,
    label: copy.actionLabel[a],
  }));
  const timezoneOptions = COMMON_ESCALATION_TIMEZONES.map((tz) => ({
    value: tz,
    label: tz,
  }));

  return (
    <Modal
      open={open}
      title={editing ? copy.modalEditTitle : copy.modalCreateTitle}
      onCancel={onClose}
      onOk={() => void handleSubmit()}
      okText={copy.modalSave}
      cancelText={copy.modalCancel}
      confirmLoading={submitting}
      width={760}
      destroyOnHidden
    >
      <Space
        orientation="vertical"
        size={14}
        style={{ width: '100%' }}
        data-testid="escalation-rule-modal-body"
      >
        {validationError ? (
          <Alert type="warning" showIcon title={validationError} />
        ) : null}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
          }}
        >
          <div>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>
              {copy.fieldName}
            </Text>
            <Input
              data-testid="rule-form-name"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              placeholder={copy.fieldNamePlaceholder}
            />
          </div>
          <div>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>
              {copy.fieldPriority}
            </Text>
            <Space size={8}>
              <InputNumber
                data-testid="rule-form-priority"
                min={ESCALATION_RULE_MIN_PRIORITY}
                max={ESCALATION_RULE_MAX_PRIORITY}
                value={priority}
                onChange={(v) =>
                  setPriority(
                    typeof v === 'number'
                      ? v
                      : ESCALATION_RULE_DEFAULT_PRIORITY,
                  )
                }
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.fieldPriorityHint}
              </Text>
            </Space>
          </div>
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            {copy.fieldDescription}
          </Text>
          <Input
            data-testid="rule-form-description"
            value={description}
            maxLength={500}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={copy.fieldDescriptionPlaceholder}
          />
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: 12,
          }}
        >
          <div>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>
              {copy.fieldRiskLevels}
            </Text>
            <Select
              mode="multiple"
              allowClear
              style={{ width: '100%' }}
              value={riskLevels}
              onChange={(v) => setRiskLevels(v)}
              options={riskOptions}
              placeholder={copy.fieldRiskLevelsPlaceholder}
            />
          </div>
          <div>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>
              {copy.fieldToolPattern}
            </Text>
            <Input
              data-testid="rule-form-tool-pattern"
              value={toolPattern}
              maxLength={160}
              onChange={(e) => setToolPattern(e.target.value)}
              placeholder={copy.fieldToolPatternPlaceholder}
            />
          </div>
          <div>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>
              {copy.fieldProjectId}
            </Text>
            <Input
              data-testid="rule-form-project-id"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              placeholder={copy.fieldProjectIdPlaceholder}
            />
          </div>
        </div>

        <div
          style={{
            padding: 12,
            borderRadius: 'var(--acf-radius-md, 10px)',
            backgroundColor: 'var(--acf-color-surface-raised)',
            border: '1px solid var(--acf-color-border)',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              marginBottom: 10,
            }}
          >
            <div>
              <Text strong>{copy.fieldTiersTitle}</Text>
              <Text
                type="secondary"
                style={{ display: 'block', fontSize: 12 }}
              >
                {copy.fieldTiersHint}
              </Text>
            </div>
            <Button
              size="small"
              icon={<PlusOutlined />}
              data-testid="add-tier-btn"
              disabled={tiers.length >= 3}
              onClick={addTierRow}
            >
              {copy.addTier}
            </Button>
          </div>

          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            {tiers.map((tier, idx) => (
              <div
                key={idx}
                data-testid={`tier-builder-row-${idx}`}
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    '46px 110px 120px minmax(140px, 1fr) 128px auto',
                  gap: 8,
                  alignItems: 'center',
                  padding: 8,
                  borderRadius: 'var(--acf-radius-sm, 6px)',
                  backgroundColor: 'var(--acf-color-surface)',
                  border: '1px solid var(--acf-color-border)',
                }}
              >
                <SemanticPill
                  bg="var(--acf-color-info-bg)"
                  border="var(--acf-color-info-border)"
                  text="var(--acf-color-info-text)"
                  mono
                >
                  {`L${idx + 1}`}
                </SemanticPill>
                <InputNumber
                  aria-label={`${copy.tierAfterMinutes} L${idx + 1}`}
                  min={ESCALATION_TIER_MIN_AFTER_MINUTES}
                  max={ESCALATION_TIER_MAX_AFTER_MINUTES}
                  value={tier.afterMinutes}
                  style={{ width: '100%' }}
                  onChange={(v) =>
                    updateTierRow(idx, {
                      afterMinutes: typeof v === 'number' ? v : 1,
                    })
                  }
                />
                <Select
                  aria-label={`${copy.tierTargetType} L${idx + 1}`}
                  value={tier.targetType}
                  options={targetOptions}
                  onChange={(v) => updateTierRow(idx, { targetType: v })}
                />
                <Input
                  aria-label={`${copy.tierTargetRef} L${idx + 1}`}
                  data-testid={`tier-target-ref-${idx}`}
                  value={tier.targetRef}
                  maxLength={160}
                  placeholder={copy.tierTargetRefPlaceholder}
                  onChange={(e) =>
                    updateTierRow(idx, { targetRef: e.target.value })
                  }
                />
                <Select
                  aria-label={`${copy.tierAction} L${idx + 1}`}
                  value={tier.action}
                  options={actionOptions}
                  onChange={(v) => updateTierRow(idx, { action: v })}
                />
                <Button
                  type="text"
                  danger
                  size="small"
                  aria-label={`${copy.removeTier} L${idx + 1}`}
                  disabled={tiers.length <= 1}
                  icon={<DeleteOutlined />}
                  onClick={() => removeTierRow(idx)}
                />
              </div>
            ))}
          </Space>
        </div>

        <div
          style={{
            padding: 12,
            borderRadius: 'var(--acf-radius-md, 10px)',
            backgroundColor: 'var(--acf-color-surface-raised)',
            border: '1px solid var(--acf-color-border)',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Space size={8}>
              <MoonOutlined style={{ color: 'var(--acf-color-info-text)' }} />
              <Text strong>{copy.quietHoursSectionTitle}</Text>
            </Space>
            <Space size={8}>
              <Switch
                data-testid="modal-quiet-hours-switch"
                checked={quietEnabled}
                onChange={setQuietEnabled}
              />
              <Text style={{ fontSize: 12 }}>{copy.quietHoursEnableLabel}</Text>
            </Space>
          </div>

          {quietEnabled ? (
            <div
              data-testid="modal-quiet-hours-fields"
              style={{
                marginTop: 12,
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: 10,
                alignItems: 'end',
              }}
            >
              <div>
                <Text style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
                  {copy.quietHoursTimezone}
                </Text>
                <Select
                  style={{ width: '100%' }}
                  value={quietTimezone}
                  options={timezoneOptions}
                  onChange={setQuietTimezone}
                />
              </div>
              <div>
                <Text style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
                  {copy.quietHoursStartHour}
                </Text>
                <InputNumber
                  min={0}
                  max={23}
                  style={{ width: '100%' }}
                  value={quietStartHour}
                  onChange={(v) =>
                    setQuietStartHour(typeof v === 'number' ? v : 22)
                  }
                />
              </div>
              <div>
                <Text style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
                  {copy.quietHoursEndHour}
                </Text>
                <InputNumber
                  min={0}
                  max={23}
                  style={{ width: '100%' }}
                  value={quietEndHour}
                  onChange={(v) =>
                    setQuietEndHour(typeof v === 'number' ? v : 8)
                  }
                />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <Space size={8}>
                  <Switch
                    size="small"
                    checked={quietDeferNonCritical}
                    onChange={setQuietDeferNonCritical}
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.quietHoursDeferNonCritical}
                  </Text>
                </Space>
              </div>
            </div>
          ) : null}
        </div>

        <Space size={8}>
          <Switch checked={enabled} onChange={setEnabled} />
          <Text>{copy.fieldEnabled}</Text>
        </Space>
      </Space>
    </Modal>
  );
}

export interface ApprovalEscalationPanelProps {
  /** Whether rule create/edit/toggle/delete actions are enabled (defaults to true). */
  canManage?: boolean;
  /** Optional project UUID filter forwarded to list & pending-sla queries. */
  projectId?: string;
}

export function ApprovalEscalationPanel({
  canManage = true,
  projectId,
}: ApprovalEscalationPanelProps = {}) {
  const { i18n } = useTranslation();
  const lang: LocaleKey = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[lang];

  const rulesGuard = useRaceGuard();
  const pendingGuard = useRaceGuard();

  const [rules, setRules] = useState<ApprovalEscalationRule[]>([]);
  const [rulesTotal, setRulesTotal] = useState(0);
  const [rulesLoading, setRulesLoading] = useState(true);
  const [rulesError, setRulesError] = useState<unknown>(null);

  const [pendingItems, setPendingItems] = useState<PendingApprovalSlaItem[]>([]);
  const [pendingLoading, setPendingLoading] = useState(true);
  const [pendingError, setPendingError] = useState<unknown>(null);

  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [fetchedAtMs, setFetchedAtMs] = useState<number>(() => Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [watchlistFilter, setWatchlistFilter] =
    useState<WatchlistFilter>('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<ApprovalEscalationRule | null>(
    null,
  );
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Simulator state
  const [simRiskLevel, setSimRiskLevel] =
    useState<ApprovalEscalationRiskLevel>('high');
  const [simToolName, setSimToolName] = useState('');
  const [simProjectId, setSimProjectId] = useState(projectId ?? '');
  const [simAt, setSimAt] = useState('');
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] =
    useState<SimulateApprovalEscalationResult | null>(null);

  const simulatorRef = useRef<HTMLDivElement | null>(null);

  const loadRules = useCallback(
    async (signal?: AbortSignal) => {
      const seq = rulesGuard.next();
      setRulesLoading(true);
      setRulesError(null);
      try {
        const res = await listEscalationRules(
          projectId ? { projectId } : undefined,
          signal,
        );
        if (!rulesGuard.isLatest(seq) || signal?.aborted) return;
        setRules(res.items ?? []);
        setRulesTotal(res.total ?? (res.items ?? []).length);
      } catch (err: unknown) {
        if (!rulesGuard.isLatest(seq) || signal?.aborted) return;
        setRulesError(err);
      } finally {
        if (rulesGuard.isLatest(seq)) setRulesLoading(false);
      }
    },
    [projectId, rulesGuard],
  );

  const loadPendingSla = useCallback(
    async (signal?: AbortSignal) => {
      const seq = pendingGuard.next();
      setPendingLoading(true);
      setPendingError(null);
      try {
        const res = await listPendingApprovalSla(
          projectId ? { projectId } : undefined,
          signal,
        );
        if (!pendingGuard.isLatest(seq) || signal?.aborted) return;
        const now = Date.now();
        setPendingItems(res.items ?? []);
        setFetchedAtMs(now);
        setNowMs(now);
        setLastSyncedAt(new Date(now));
      } catch (err: unknown) {
        if (!pendingGuard.isLatest(seq) || signal?.aborted) return;
        setPendingError(err);
      } finally {
        if (pendingGuard.isLatest(seq)) setPendingLoading(false);
      }
    },
    [pendingGuard, projectId],
  );

  const refreshAll = useCallback(() => {
    void loadPendingSla();
    void loadRules();
  }, [loadPendingSla, loadRules]);

  useEffect(() => {
    const controller = new AbortController();
    void loadPendingSla(controller.signal);
    void loadRules(controller.signal);
    return () => controller.abort();
  }, [loadPendingSla, loadRules]);

  // Live 1s countdown clock for watchlist rows (client-side drift only; no network polling storm).
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const driftSeconds = Math.max(0, (nowMs - fetchedAtMs) / 1000);

  const enrichedPending = useMemo(() => {
    return pendingItems.map((item) => ({
      item,
      timing: computeLiveSlaTiming(item, driftSeconds),
    }));
  }, [pendingItems, driftSeconds]);

  const counts = useMemo(() => {
    let breached = 0;
    let warning = 0;
    let ok = 0;
    for (const row of enrichedPending) {
      if (row.timing.effectiveState === 'breached') breached += 1;
      else if (row.timing.effectiveState === 'warning') warning += 1;
      else ok += 1;
    }
    return {
      total: enrichedPending.length,
      breached,
      warning,
      ok,
      activeRules: rules.filter((r) => r.enabled).length,
    };
  }, [enrichedPending, rules]);

  const filteredPending = useMemo(() => {
    if (watchlistFilter === 'all') return enrichedPending;
    return enrichedPending.filter(
      (row) => row.timing.effectiveState === watchlistFilter,
    );
  }, [enrichedPending, watchlistFilter]);

  const runSimulation = useCallback(
    async (overrides?: Partial<SimulateApprovalEscalationPayload>) => {
      const riskLevel = overrides?.riskLevel ?? simRiskLevel;
      const toolName = (overrides?.toolName ?? simToolName).trim();
      const proj = (overrides?.projectId ?? simProjectId).trim();
      const simulatedAt = (overrides?.simulatedAt ?? simAt).trim();

      if (proj && !UUID_SHAPE_RE.test(proj)) {
        setSimError(copy.simValProjectUuid);
        return;
      }
      if (simulatedAt && Number.isNaN(Date.parse(simulatedAt))) {
        setSimError(copy.simValInvalidDate);
        return;
      }

      setSimError(null);
      setSimLoading(true);
      try {
        const body: SimulateApprovalEscalationPayload = {
          riskLevel,
          ...(toolName ? { toolName } : {}),
          ...(proj ? { projectId: proj } : {}),
          ...(simulatedAt ? { simulatedAt } : {}),
        };
        const result = await simulateEscalation(body);
        setSimResult(result);
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setSimLoading(false);
      }
    },
    [
      copy.simValInvalidDate,
      copy.simValProjectUuid,
      simAt,
      simProjectId,
      simRiskLevel,
      simToolName,
    ],
  );

  const handleToggleRule = async (
    rule: ApprovalEscalationRule,
    nextEnabled: boolean,
  ) => {
    setTogglingId(rule.id);
    try {
      await updateEscalationRule(rule.id, { enabled: nextEnabled });
      message.success(copy.toggleSuccess);
      await loadRules();
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setTogglingId(null);
    }
  };

  const handleDeleteRule = async (rule: ApprovalEscalationRule) => {
    try {
      await deleteEscalationRule(rule.id);
      message.success(copy.deleteSuccess);
      await loadRules();
    } catch (err: unknown) {
      showApiError(err);
    }
  };

  const handleSimulateFromWatchlist = (item: PendingApprovalSlaItem) => {
    setSimRiskLevel(item.riskLevel);
    setSimToolName(item.toolName);
    void runSimulation({
      riskLevel: item.riskLevel,
      toolName: item.toolName,
    });
    simulatorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  };

  const handleLoadRuleIntoSimulator = (rule: ApprovalEscalationRule) => {
    const nextRisk = rule.riskLevels[0] ?? 'high';
    const nextTool = rule.toolPattern
      ? rule.toolPattern.replace(/\*/g, 'sample').replace(/\?/g, 'x')
      : '';
    const nextProject = rule.projectId ?? '';
    setSimRiskLevel(nextRisk);
    setSimToolName(nextTool);
    setSimProjectId(nextProject);
    void runSimulation({
      riskLevel: nextRisk,
      toolName: nextTool,
      projectId: nextProject,
    });
    simulatorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  };

  const renderSlaStateBadge = (state: ApprovalSlaState) => {
    const tone = SLA_BADGE_TOKENS[state];
    const icon =
      state === 'breached' ? (
        <AlertOutlined />
      ) : state === 'warning' ? (
        <WarningOutlined />
      ) : (
        <CheckCircleOutlined />
      );
    return (
      <SemanticPill
        testId="sla-state-badge"
        dataAttr={{ 'data-sla-state': state }}
        bg={tone.bg}
        border={tone.border}
        text={tone.text}
        icon={icon}
      >
        {copy.slaStateLabel[state]}
      </SemanticPill>
    );
  };

  const renderRiskBadge = (risk: ApprovalEscalationRiskLevel) => {
    const tone = RISK_BADGE_TOKENS[risk] ?? RISK_BADGE_TOKENS.medium;
    return (
      <SemanticPill bg={tone.bg} border={tone.border} text={tone.text}>
        {copy.riskLabel[risk] ?? risk}
      </SemanticPill>
    );
  };

  const watchlistColumns: ColumnsType<{
    item: PendingApprovalSlaItem;
    timing: ReturnType<typeof computeLiveSlaTiming>;
  }> = [
    {
      title: copy.colSlaState,
      key: 'slaState',
      width: 120,
      render: (_, row) => renderSlaStateBadge(row.timing.effectiveState),
    },
    {
      title: copy.colApproval,
      key: 'approval',
      render: (_, row) => (
        <Space orientation="vertical" size={2}>
          <Text
            strong
            style={{
              fontFamily: 'var(--acf-font-family-mono)',
              fontSize: 'var(--acf-font-xs, 12px)',
            }}
          >
            {row.item.approvalId}
          </Text>
          <Tag
            style={{
              margin: 0,
              fontFamily: 'var(--acf-font-family-mono)',
              fontSize: 11,
            }}
          >
            {row.item.toolName}
          </Tag>
        </Space>
      ),
    },
    {
      title: copy.colRiskLevel,
      key: 'riskLevel',
      width: 110,
      render: (_, row) => renderRiskBadge(row.item.riskLevel),
    },
    {
      title: copy.colCreatedAt,
      key: 'createdAt',
      width: 170,
      render: (_, row) => (
        <Text
          type="secondary"
          style={{
            fontSize: 'var(--acf-font-xs, 12px)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {formatDateTime(row.item.createdAt)}
        </Text>
      ),
    },
    {
      title: copy.colElapsed,
      key: 'elapsed',
      width: 120,
      render: (_, row) => (
        <Text
          data-testid="sla-elapsed-cell"
          style={{
            fontVariantNumeric: 'tabular-nums',
            fontFamily: 'var(--acf-font-family-mono)',
            fontSize: 'var(--acf-font-xs, 12px)',
          }}
        >
          {formatDurationSeconds(row.timing.elapsedSeconds)}
        </Text>
      ),
    },
    {
      title: copy.colNextTier,
      key: 'nextTier',
      width: 96,
      render: (_, row) =>
        row.item.nextTier !== null ? (
          <SemanticPill
            bg="var(--acf-color-info-bg)"
            border="var(--acf-color-info-border)"
            text="var(--acf-color-info-text)"
            mono
          >
            {`L${row.item.nextTier}`}
          </SemanticPill>
        ) : (
          <Text type="secondary">{copy.nextTierNone}</Text>
        ),
    },
    {
      title: copy.colCountdown,
      key: 'countdown',
      width: 200,
      render: (_, row) => {
        const tone = SLA_BADGE_TOKENS[row.timing.effectiveState];
        const countdownText =
          row.timing.effectiveState === 'breached'
            ? copy.countdownBreached
            : row.timing.remainingSeconds === null
              ? copy.countdownNoNextTier
              : formatDurationSeconds(row.timing.remainingSeconds);

        return (
          <div
            data-testid="sla-countdown-cell"
            style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
          >
            <Space size={6}>
              <ClockCircleOutlined style={{ color: tone.text, fontSize: 12 }} />
              <Text
                strong
                style={{
                  color: tone.text,
                  fontVariantNumeric: 'tabular-nums',
                  fontFamily:
                    row.timing.remainingSeconds !== null &&
                    row.timing.effectiveState !== 'breached'
                      ? 'var(--acf-font-family-mono)'
                      : undefined,
                  fontSize: 'var(--acf-font-xs, 12px)',
                }}
              >
                {countdownText}
              </Text>
            </Space>
            <div
              aria-hidden="true"
              style={{
                width: '100%',
                height: 4,
                borderRadius: 999,
                backgroundColor: 'var(--acf-color-surface-raised)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${row.timing.progressPercent}%`,
                  height: '100%',
                  borderRadius: 999,
                  backgroundColor: tone.bar,
                }}
              />
            </div>
          </div>
        );
      },
    },
    {
      title: copy.colActions,
      key: 'actions',
      width: 100,
      render: (_, row) => (
        <Button
          type="link"
          size="small"
          icon={<ExperimentOutlined />}
          onClick={() => handleSimulateFromWatchlist(row.item)}
        >
          {copy.simulateFromRow}
        </Button>
      ),
    },
  ];

  const simRiskOptions = APPROVAL_ESCALATION_RISK_LEVELS.map((r) => ({
    value: r,
    label: copy.riskLabel[r],
  }));

  return (
    <Space
      orientation="vertical"
      size={16}
      style={{ width: '100%' }}
      data-testid="approval-escalation-panel"
    >
      {/* Top KPI summary bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 12,
          alignItems: 'stretch',
        }}
      >
        <KpiTile
          testId="kpi-pending-count"
          label={copy.kpiPending}
          value={counts.total}
        />
        <KpiTile
          testId="kpi-breached-count"
          label={copy.kpiBreached}
          value={counts.breached}
          tone={counts.breached > 0 ? 'danger' : 'neutral'}
        />
        <KpiTile
          testId="kpi-warning-count"
          label={copy.kpiWarning}
          value={counts.warning}
          tone={counts.warning > 0 ? 'warning' : 'neutral'}
        />
        <KpiTile
          testId="kpi-active-rules-count"
          label={copy.kpiActiveRules}
          value={`${counts.activeRules} / ${rulesTotal}`}
          tone="info"
        />
      </div>

      {/* Section 1: Pending SLA Watchlist */}
      <Card
        size="small"
        data-testid="approval-escalation-watchlist"
        style={{
          backgroundColor: 'var(--acf-color-surface)',
          borderColor: 'var(--acf-color-border)',
          borderRadius: 'var(--acf-radius-md, 10px)',
        }}
        title={
          <Space size={8} wrap>
            <ClockCircleOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <span>{copy.watchlistTitle}</span>
          </Space>
        }
        extra={
          <Space size={10} wrap>
            {lastSyncedAt ? (
              <Text
                type="secondary"
                style={{
                  fontSize: 'var(--acf-font-xs, 12px)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {`${copy.lastSynced}: ${formatDateTime(lastSyncedAt)}`}
              </Text>
            ) : null}
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={pendingLoading || rulesLoading}
              onClick={refreshAll}
            >
              {copy.refresh}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs, 12px)' }}>
              {copy.watchlistSubtitle}
            </Text>
            <Segmented
              size="small"
              value={watchlistFilter}
              onChange={(v) => setWatchlistFilter(v as WatchlistFilter)}
              options={[
                { value: 'all', label: `${copy.filterAll} (${counts.total})` },
                {
                  value: 'breached',
                  label: `${copy.filterBreached} (${counts.breached})`,
                },
                {
                  value: 'warning',
                  label: `${copy.filterWarning} (${counts.warning})`,
                },
                { value: 'ok', label: `${copy.filterOk} (${counts.ok})` },
              ]}
            />
          </div>

          {pendingError ? (
            <StateError
              error={pendingError}
              onRetry={() => void loadPendingSla()}
            />
          ) : (
            <Table
              size="small"
              rowKey={(row) => row.item.approvalId}
              loading={pendingLoading}
              columns={watchlistColumns}
              dataSource={filteredPending}
              scroll={{ x: 880 }}
              pagination={
                filteredPending.length > 20 ? { pageSize: 20 } : false
              }
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={copy.watchlistEmpty}
                  />
                ),
              }}
            />
          )}
        </Space>
      </Card>

      {/* Section 2: Escalation Rules & Visual Ladder */}
      <Card
        size="small"
        data-testid="approval-escalation-rules"
        style={{
          backgroundColor: 'var(--acf-color-surface)',
          borderColor: 'var(--acf-color-border)',
          borderRadius: 'var(--acf-radius-md, 10px)',
        }}
        title={
          <Space size={8} wrap>
            <ThunderboltOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <span>{copy.rulesTitle}</span>
            <Tag style={{ margin: 0 }}>{rulesTotal}</Tag>
          </Space>
        }
        extra={
          canManage ? (
            <Button
              type="primary"
              size="small"
              icon={<PlusOutlined />}
              data-testid="create-escalation-rule-btn"
              onClick={() => {
                setEditingRule(null);
                setModalOpen(true);
              }}
            >
              {copy.newRule}
            </Button>
          ) : null
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs, 12px)' }}>
            {copy.rulesSubtitle}
          </Text>

          {rulesError ? (
            <StateError error={rulesError} onRetry={() => void loadRules()} />
          ) : rules.length === 0 && !rulesLoading ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={copy.rulesEmpty}
            />
          ) : (
            <Space orientation="vertical" size={10} style={{ width: '100%' }}>
              {rules.map((rule) => {
                const sortedTiers = sortEscalationTiers(rule.tiers ?? []);
                return (
                  <div
                    key={rule.id}
                    data-testid="escalation-rule-card"
                    style={{
                      padding: 14,
                      borderRadius: 'var(--acf-radius-md, 10px)',
                      backgroundColor: 'var(--acf-color-surface-raised)',
                      border: `1px solid ${
                        rule.enabled
                          ? 'var(--acf-color-border-strong)'
                          : 'var(--acf-color-border)'
                      }`,
                      opacity: rule.enabled ? 1 : 0.72,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    {/* Rule header */}
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <Space orientation="vertical" size={4}>
                        <Space size={8} wrap>
                          <SemanticPill
                            bg="var(--acf-color-neutral-bg)"
                            border="var(--acf-color-neutral-border)"
                            text="var(--acf-color-neutral-text)"
                            mono
                          >
                            {copy.priorityBadge(rule.priority)}
                          </SemanticPill>
                          <Title
                            level={5}
                            style={{ margin: 0, fontSize: 'var(--acf-font-md, 14px)' }}
                          >
                            {rule.name}
                          </Title>
                          {rule.quietHours?.enabled ? (
                            <SemanticPill
                              testId="rule-quiet-hours-badge"
                              bg="var(--acf-color-info-bg)"
                              border="var(--acf-color-info-border)"
                              text="var(--acf-color-info-text)"
                              icon={<MoonOutlined />}
                            >
                              {copy.quietHoursLabel(
                                formatHourLabel(rule.quietHours.startHour),
                                formatHourLabel(rule.quietHours.endHour),
                                rule.quietHours.timezone,
                              )}
                            </SemanticPill>
                          ) : null}
                          {rule.quietHours?.enabled &&
                          rule.quietHours.deferNonCritical ? (
                            <Tag style={{ margin: 0 }}>
                              {copy.quietHoursDeferHint}
                            </Tag>
                          ) : null}
                        </Space>
                        {rule.description ? (
                          <Text
                            type="secondary"
                            style={{ fontSize: 'var(--acf-font-xs, 12px)' }}
                          >
                            {rule.description}
                          </Text>
                        ) : null}
                      </Space>

                      <Space size={6} wrap>
                        <Switch
                          size="small"
                          aria-label={`${rule.name} enabled`}
                          checked={rule.enabled}
                          disabled={!canManage}
                          loading={togglingId === rule.id}
                          onChange={(checked) =>
                            void handleToggleRule(rule, checked)
                          }
                        />
                        <Button
                          size="small"
                          type="link"
                          icon={<ExperimentOutlined />}
                          onClick={() => handleLoadRuleIntoSimulator(rule)}
                        >
                          {copy.testInSimulator}
                        </Button>
                        {canManage ? (
                          <>
                            <Button
                              size="small"
                              type="link"
                              icon={<EditOutlined />}
                              onClick={() => {
                                setEditingRule(rule);
                                setModalOpen(true);
                              }}
                            >
                              {copy.editRule}
                            </Button>
                            <Popconfirm
                              title={copy.deleteConfirmTitle}
                              description={copy.deleteConfirmDesc(rule.name)}
                              okButtonProps={{ danger: true }}
                              onConfirm={() => void handleDeleteRule(rule)}
                            >
                              <Button
                                size="small"
                                type="link"
                                danger
                                icon={<DeleteOutlined />}
                              >
                                {copy.deleteRule}
                              </Button>
                            </Popconfirm>
                          </>
                        ) : null}
                      </Space>
                    </div>

                    {/* Rule match scope badges */}
                    <Space size={6} wrap>
                      {rule.riskLevels.length === 0 ? (
                        <Tag style={{ margin: 0 }}>{copy.allRisksBadge}</Tag>
                      ) : (
                        rule.riskLevels.map((lvl) => (
                          <span key={lvl}>{renderRiskBadge(lvl)}</span>
                        ))
                      )}
                      {rule.toolPattern ? (
                        <Tag
                          style={{
                            margin: 0,
                            fontFamily: 'var(--acf-font-family-mono)',
                          }}
                        >
                          {`${copy.toolPatternPrefix}: ${rule.toolPattern}`}
                        </Tag>
                      ) : null}
                      {rule.projectId ? (
                        <Tag
                          style={{
                            margin: 0,
                            fontFamily: 'var(--acf-font-family-mono)',
                          }}
                        >
                          {`${copy.projectPrefix}: ${rule.projectId}`}
                        </Tag>
                      ) : null}
                      {rule.updatedAt ? (
                        <Text
                          type="secondary"
                          style={{ fontSize: 11, marginInlineStart: 4 }}
                        >
                          {`${copy.updatedAtPrefix} ${formatDateTime(rule.updatedAt)}`}
                        </Text>
                      ) : null}
                    </Space>

                    {/* Visual L1 -> L2 -> L3 Ladder */}
                    <div
                      data-testid="rule-tier-ladder"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      {sortedTiers.map((tier, idx) => {
                        const actionTone =
                          ACTION_BADGE_TOKENS[tier.action] ??
                          ACTION_BADGE_TOKENS.notify;
                        return (
                          <div
                            key={`${rule.id}-tier-${tier.tier}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 8,
                            }}
                          >
                            <div
                              data-testid="escalation-tier-chip"
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                                padding: '8px 10px',
                                borderRadius: 'var(--acf-radius-sm, 6px)',
                                backgroundColor: 'var(--acf-color-surface)',
                                border: '1px solid var(--acf-color-border)',
                                minWidth: 168,
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: 8,
                                }}
                              >
                                <SemanticPill
                                  bg="var(--acf-color-accent-soft)"
                                  border="var(--acf-color-accent-line)"
                                  text="var(--acf-color-primary)"
                                  mono
                                >
                                  {`L${tier.tier}`}
                                </SemanticPill>
                                <SemanticPill
                                  bg="var(--acf-color-neutral-bg)"
                                  border="var(--acf-color-neutral-border)"
                                  text="var(--acf-color-text-secondary)"
                                  icon={<ClockCircleOutlined />}
                                  mono
                                >
                                  {formatOffsetMinutes(tier.afterMinutes)}
                                </SemanticPill>
                              </div>
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 6,
                                  flexWrap: 'wrap',
                                }}
                              >
                                <Tooltip
                                  title={`${copy.targetTypeLabel[tier.targetType]}: ${tier.targetRef}`}
                                >
                                  <Text
                                    ellipsis
                                    style={{
                                      maxWidth: 132,
                                      fontSize: 'var(--acf-font-xs, 12px)',
                                      fontFamily: 'var(--acf-font-family-mono)',
                                    }}
                                  >
                                    {`${copy.targetTypeLabel[tier.targetType]}: ${tier.targetRef}`}
                                  </Text>
                                </Tooltip>
                                <SemanticPill
                                  bg={actionTone.bg}
                                  border={actionTone.border}
                                  text={actionTone.text}
                                >
                                  {copy.actionLabel[tier.action]}
                                </SemanticPill>
                              </div>
                            </div>
                            {idx < sortedTiers.length - 1 ? (
                              <ArrowRightOutlined
                                aria-hidden="true"
                                style={{
                                  color: 'var(--acf-color-text-tertiary)',
                                  fontSize: 12,
                                }}
                              />
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </Space>
          )}
        </Space>
      </Card>

      {/* Section 3: Simulate Escalation Quick Tester */}
      <div ref={simulatorRef}>
        <Card
          size="small"
          data-testid="approval-escalation-simulator"
          style={{
            backgroundColor: 'var(--acf-color-surface)',
            borderColor: 'var(--acf-color-border)',
            borderRadius: 'var(--acf-radius-md, 10px)',
          }}
          title={
            <Space size={8}>
              <ExperimentOutlined style={{ color: 'var(--acf-color-primary)' }} />
              <span>{copy.simTitle}</span>
            </Space>
          }
        >
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs, 12px)' }}>
              {copy.simSubtitle}
            </Text>

            {simError ? (
              <Alert type="warning" showIcon title={simError} />
            ) : null}

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 10,
                alignItems: 'end',
              }}
            >
              <div>
                <Text style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
                  {copy.simRiskLevel}
                </Text>
                <Select
                  aria-label={copy.simRiskLevel}
                  style={{ width: '100%' }}
                  value={simRiskLevel}
                  options={simRiskOptions}
                  onChange={setSimRiskLevel}
                />
              </div>
              <div>
                <Text style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
                  {copy.simToolName}
                </Text>
                <Input
                  data-testid="sim-tool-name"
                  value={simToolName}
                  onChange={(e) => setSimToolName(e.target.value)}
                  placeholder={copy.simToolNamePlaceholder}
                />
              </div>
              <div>
                <Text style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
                  {copy.simProjectId}
                </Text>
                <Input
                  data-testid="sim-project-id"
                  value={simProjectId}
                  onChange={(e) => setSimProjectId(e.target.value)}
                  placeholder={copy.simProjectIdPlaceholder}
                />
              </div>
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 4,
                  }}
                >
                  <Text style={{ fontSize: 12 }}>{copy.simAt}</Text>
                  <Space size={4}>
                    <Button
                      size="small"
                      type="link"
                      style={{ padding: 0, height: 'auto', fontSize: 11 }}
                      onClick={() => setSimAt('')}
                    >
                      {copy.simPresetNow}
                    </Button>
                    <Button
                      size="small"
                      type="link"
                      style={{ padding: 0, height: 'auto', fontSize: 11 }}
                      onClick={() => setSimAt(buildNightPresetIso())}
                    >
                      {copy.simPresetNight}
                    </Button>
                  </Space>
                </div>
                <Input
                  data-testid="sim-at-input"
                  value={simAt}
                  onChange={(e) => setSimAt(e.target.value)}
                  placeholder={copy.simAtPlaceholder}
                />
              </div>
              <div>
                <Button
                  type="primary"
                  icon={<ExperimentOutlined />}
                  data-testid="simulate-escalation-submit"
                  loading={simLoading}
                  onClick={() => void runSimulation()}
                  style={{ width: '100%' }}
                >
                  {copy.simSubmit}
                </Button>
              </div>
            </div>

            {simResult ? (
              <div
                data-testid="escalation-simulation-result"
                style={{
                  padding: 14,
                  borderRadius: 'var(--acf-radius-md, 10px)',
                  backgroundColor: 'var(--acf-color-surface-raised)',
                  border: '1px solid var(--acf-color-border)',
                }}
              >
                {!simResult.matchedRuleId ? (
                  <Alert
                    type="info"
                    showIcon
                    title={copy.simNoMatchTitle}
                    description={copy.simNoMatchDesc}
                  />
                ) : (
                  <Space
                    orientation="vertical"
                    size={10}
                    style={{ width: '100%' }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <Space size={8} wrap>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.simMatchedRule}:
                        </Text>
                        <Text strong>{simResult.matchedRuleName}</Text>
                        <Tag
                          style={{
                            margin: 0,
                            fontFamily: 'var(--acf-font-family-mono)',
                          }}
                        >
                          {simResult.matchedRuleId}
                        </Tag>
                      </Space>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.simStepCount(simResult.timeline.length)}
                      </Text>
                    </div>

                    {simResult.timeline.length === 0 ? (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={copy.simEmptyTimeline}
                      />
                    ) : (
                      <Space
                        orientation="vertical"
                        size={8}
                        style={{ width: '100%' }}
                      >
                        {simResult.timeline.map((step) => {
                          const actionTone =
                            ACTION_BADGE_TOKENS[step.action] ??
                            ACTION_BADGE_TOKENS.notify;
                          return (
                            <div
                              key={`sim-tier-${step.tier}`}
                              data-testid="simulation-timeline-step"
                              style={{
                                padding: '10px 12px',
                                borderRadius: 'var(--acf-radius-sm, 6px)',
                                backgroundColor: 'var(--acf-color-surface)',
                                border: `1px solid ${
                                  step.quietHoursDeferred
                                    ? 'var(--acf-color-warning-border)'
                                    : 'var(--acf-color-border)'
                                }`,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 6,
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  flexWrap: 'wrap',
                                  gap: 8,
                                }}
                              >
                                <Space size={8} wrap>
                                  <SemanticPill
                                    bg="var(--acf-color-accent-soft)"
                                    border="var(--acf-color-accent-line)"
                                    text="var(--acf-color-primary)"
                                    mono
                                  >
                                    {`L${step.tier}`}
                                  </SemanticPill>
                                  <SemanticPill
                                    bg="var(--acf-color-neutral-bg)"
                                    border="var(--acf-color-neutral-border)"
                                    text="var(--acf-color-text-secondary)"
                                    icon={<ClockCircleOutlined />}
                                    mono
                                  >
                                    {formatOffsetMinutes(step.afterMinutes)}
                                  </SemanticPill>
                                  <Text
                                    style={{
                                      fontFamily: 'var(--acf-font-family-mono)',
                                      fontSize: 'var(--acf-font-xs, 12px)',
                                    }}
                                  >
                                    {`${copy.targetTypeLabel[step.targetType]}: ${step.targetRef}`}
                                  </Text>
                                  <SemanticPill
                                    bg={actionTone.bg}
                                    border={actionTone.border}
                                    text={actionTone.text}
                                  >
                                    {copy.actionLabel[step.action]}
                                  </SemanticPill>
                                </Space>

                                {step.quietHoursDeferred ? (
                                  <SemanticPill
                                    testId="simulation-quiet-hours-deferred"
                                    bg="var(--acf-color-warning-bg)"
                                    border="var(--acf-color-warning-border)"
                                    text="var(--acf-color-warning-text)"
                                    icon={<MoonOutlined />}
                                  >
                                    {copy.simDeferredBadge}
                                  </SemanticPill>
                                ) : (
                                  <SemanticPill
                                    bg="var(--acf-color-success-bg)"
                                    border="var(--acf-color-success-border)"
                                    text="var(--acf-color-success-text)"
                                    icon={<CheckCircleOutlined />}
                                  >
                                    {copy.simImmediateBadge}
                                  </SemanticPill>
                                )}
                              </div>

                              {step.quietHoursDeferred ? (
                                <Text
                                  style={{
                                    fontSize: 'var(--acf-font-xs, 12px)',
                                    color: 'var(--acf-color-warning-text)',
                                  }}
                                >
                                  {copy.simDeferredNote}
                                </Text>
                              ) : null}
                            </div>
                          );
                        })}
                      </Space>
                    )}
                  </Space>
                )}
              </div>
            ) : null}
          </Space>
        </Card>
      </div>

      <EscalationRuleModal
        open={modalOpen}
        editing={editingRule}
        copy={copy}
        onClose={() => setModalOpen(false)}
        onSaved={() => void loadRules()}
      />
    </Space>
  );
}

export default ApprovalEscalationPanel;
