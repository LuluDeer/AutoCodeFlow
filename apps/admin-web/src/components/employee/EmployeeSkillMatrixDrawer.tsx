// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2186 > 900、SafeHandoverPlannerTab@L1386 函数体 446 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isCancel } from 'axios';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Input,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme as antdTheme,
} from 'antd';
import {
  AppstoreOutlined,
  CheckCircleOutlined,
  ClusterOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  StopOutlined,
  SwapOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  fetchEmployeeSkillMatrix,
  generateEmployeeHandoverPlan,
} from '../../api/employeeSkillMatrix';
import { useDrawerA11y } from '../../hooks/useDrawerA11y';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import StateError from '../StateError';
import {
  DEFAULT_MIN_CANDIDATE_OVERLAP_PCT,
  DEFAULT_OVERLAP_THRESHOLD_PCT,
  buildCellLookupKey,
  buildHandoverChecklistMarkdown,
  clampPercent,
  filterMatrixView,
  formatPercent,
  indexMatrixCells,
  resolveCellTone,
  type EmployeeSkillMatrixDrawerProps,
  type HandoverAction,
  type HandoverCandidateDto,
  type HandoverItemCategory,
  type HandoverPlanResponseDto,
  type SkillMatrixEmployeeRowDto,
  type SkillMatrixEmployeeStatusFilter,
  type SkillMatrixEnvironment,
  type SkillMatrixResponseDto,
  type SkillMatrixSpofKind,
} from './employeeSkillMatrixTypes';
import './employee-skill-matrix.css';

const { Text } = Typography;

type DrawerTabKey = 'matrix' | 'insights' | 'handover';
type EnvFilterValue = SkillMatrixEnvironment | 'all';
type SpofKindFilter = SkillMatrixSpofKind | 'all';

interface SkillMatrixCopy {
  drawerTitle: string;
  drawerTag: string;
  refresh: string;
  generatedAt: string;
  envFilterLabel: string;
  envAll: string;
  statusFilterLabel: string;
  statusPublished: string;
  statusAll: string;
  statusDraft: string;
  statusArchived: string;
  loadingTip: string;
  loadErrorTitle: string;
  grantScopeNotice: string;
  degradedSourcesTitle: string;
  kpiActiveEmployees: string;
  kpiActiveEmployeesSub: (prod: number, total: number, ratePct: number) => string;
  kpiSpofs: string;
  kpiSpofsSub: (critical: number) => string;
  kpiOverlapPairs: string;
  kpiOverlapPairsSub: (thresholdPct: number) => string;
  kpiCoverageGaps: string;
  kpiCoverageGapsSub: (covered: number, declared: number) => string;
  tabMatrix: string;
  tabInsights: string;
  tabHandover: string;
  searchPlaceholder: string;
  spofOnlyLabel: string;
  clearFilters: string;
  employeeColumnHeader: string;
  planHandoverBtn: string;
  selectedEmployeeBanner: (name: string, spofCount: number) => string;
  openHandoverTabBtn: string;
  soleCarrierBadge: string;
  noMatrixEmployees: string;
  noMatrixCapabilities: string;
  legendProd: string;
  legendNonProd: string;
  legendSpofNonProd: string;
  legendSpofProd: string;
  coverageStatus: Record<'gap' | 'single_point' | 'redundant', string>;
  spofSectionTitle: string;
  spofKindAll: string;
  spofKinds: Record<SkillMatrixSpofKind, string>;
  spofBusFactor: (n: number) => string;
  spofOwnerLabel: string;
  spofBackupsLabel: string;
  spofNoBackups: string;
  spofRequiredCaps: string;
  spofEmpty: string;
  overlapSectionTitle: string;
  overlapThresholdLabel: string;
  overlapJaccard: (pct: string) => string;
  overlapCapabilityBar: string;
  overlapEnvBar: string;
  overlapConsolidationTag: string;
  overlapSharedCaps: string;
  overlapUniqueTo: (name: string) => string;
  overlapEmpty: (thresholdPct: number) => string;
  gapsSectionTitle: string;
  gapsDraftCount: (count: number) => string;
  gapsEmpty: string;
  handoverConfigTitle: string;
  handoverDryRunTag: string;
  handoverEmployeeLabel: string;
  handoverEmployeePlaceholder: string;
  handoverActionLabel: string;
  handoverActionPause: string;
  handoverActionArchive: string;
  handoverEnvLabel: string;
  handoverMinOverlapLabel: string;
  handoverIncludeDraftsLabel: string;
  handoverReasonLabel: string;
  handoverReasonPlaceholder: string;
  handoverGenerateBtn: string;
  handoverAdminTooltip: string;
  handoverAdminReadOnlyNotice: string;
  handoverErrorTitle: string;
  handoverEmptyPrompt: string;
  verdictSafe: string;
  verdictNeedsHandover: string;
  verdictBlocked: string;
  verdictSafeFlagTrue: string;
  verdictSafeFlagFalse: string;
  statBlockers: string;
  statWarnings: string;
  statTriggers: string;
  statTopics: string;
  statOrchestrations: string;
  statEnvBindings: string;
  statGrants: string;
  statQualifiedCandidates: string;
  blockersSectionTitle: string;
  blockersEmpty: string;
  missingCapsLabel: string;
  candidatesSectionTitle: string;
  candidatesEmpty: string;
  candidateQualified: string;
  candidatePartial: string;
  candidateCapabilityBar: string;
  candidateEnvBar: string;
  candidateComposite: (pct: string) => string;
  candidateLoad: (count: number) => string;
  candidateSharedCaps: string;
  candidateMissingCaps: string;
  candidateMissingEnvs: string;
  checklistSectionTitle: string;
  checklistCopyBtn: string;
  checklistCopied: string;
  checklistCopyFailed: string;
  checklistEmpty: string;
  checklistBlockerTag: string;
  checklistRecommendedPrefix: string;
  checklistNoReplacement: string;
  checklistCategories: Record<HandoverItemCategory, string>;
  severityLabels: Record<'critical' | 'high' | 'medium' | 'low', string>;
  employeeStatusLabels: Record<'draft' | 'published' | 'archived', string>;
}

const COPY: Record<'zh' | 'en', SkillMatrixCopy> = {
  zh: {
    drawerTitle: '数字员工技能矩阵与交接规划',
    drawerTag: '舰队覆盖 · SPOF 巡检',
    refresh: '刷新',
    generatedAt: '快照时间',
    envFilterLabel: '环境',
    envAll: '全部环境',
    statusFilterLabel: '状态',
    statusPublished: '已发布',
    statusAll: '全部状态',
    statusDraft: '草稿',
    statusArchived: '已归档',
    loadingTip: '正在聚合舰队能力覆盖与单点风险...',
    loadErrorTitle: '加载技能矩阵失败',
    grantScopeNotice: '当前视图按您的员工访问授权范围过滤，仅展示已授权的数字员工覆盖情况。',
    degradedSourcesTitle: '部分运行数据源降级',
    kpiActiveEmployees: '活跃数字员工',
    kpiActiveEmployeesSub: (prod, total, ratePct) =>
      `生产环境 ${prod} 名 · 共 ${total} 名 · 能力覆盖率 ${ratePct}%`,
    kpiSpofs: '单点风险 (Bus-Factor-1)',
    kpiSpofsSub: (critical) =>
      critical > 0 ? `含 ${critical} 项严重生产单点` : '无严重级生产单点',
    kpiOverlapPairs: '高重叠员工对',
    kpiOverlapPairsSub: (thresholdPct) => `能力与环境 Jaccard >= ${thresholdPct}%`,
    kpiCoverageGaps: '未覆盖能力缺口',
    kpiCoverageGapsSub: (covered, declared) =>
      `已覆盖 ${covered} / 声明 ${declared} 项能力`,
    tabMatrix: '覆盖热力矩阵',
    tabInsights: 'SPOF 与重叠洞察',
    tabHandover: '安全交接规划器',
    searchPlaceholder: '搜索能力标识、名称或数字员工...',
    spofOnlyLabel: '仅看 SPOF 属主',
    clearFilters: '重置筛选',
    employeeColumnHeader: '数字员工 / 绑定环境',
    planHandoverBtn: '交接规划',
    selectedEmployeeBanner: (name, spofCount) =>
      `已选中员工：${name}${spofCount > 0 ? `（承载 ${spofCount} 项单点运行面）` : ''}`,
    openHandoverTabBtn: '进入安全交接规划',
    soleCarrierBadge: '唯一承载',
    noMatrixEmployees: '当前筛选条件下没有匹配的数字员工',
    noMatrixCapabilities: '当前筛选条件下没有匹配的能力列',
    legendProd: '生产冗余覆盖',
    legendNonProd: '非生产冗余覆盖',
    legendSpofNonProd: '唯一承载 (非生产)',
    legendSpofProd: '生产单点风险 (SPOF)',
    coverageStatus: {
      gap: '无覆盖',
      single_point: '单点',
      redundant: '冗余',
    },
    spofSectionTitle: '单点故障风险 (Bus-Factor-1)',
    spofKindAll: '全部运行面',
    spofKinds: {
      cron_trigger: '定时调度',
      topic_subscription: '主题订阅',
      orchestration_slot: '编排槽位',
    },
    spofBusFactor: (n) => `Bus Factor: ${n}`,
    spofOwnerLabel: '当前唯一属主',
    spofBackupsLabel: '推荐接替候选',
    spofNoBackups: '暂无满足能力条件的备援员工',
    spofRequiredCaps: '所需能力',
    spofEmpty: '当前舰队未检出 Bus-Factor-1 单点运行面。',
    overlapSectionTitle: '高重叠员工对（舰队精简建议）',
    overlapThresholdLabel: '重叠阈值',
    overlapJaccard: (pct) => `Jaccard ${pct}`,
    overlapCapabilityBar: '能力重叠度',
    overlapEnvBar: '环境重叠度',
    overlapConsolidationTag: '建议合并优化',
    overlapSharedCaps: '共同能力',
    overlapUniqueTo: (name) => `${name} 独有`,
    overlapEmpty: (thresholdPct) => `未发现相似度 >= ${thresholdPct}% 的高重叠员工对。`,
    gapsSectionTitle: '未覆盖的能力目录缺口',
    gapsDraftCount: (count) => `草稿覆盖 ${count} 名`,
    gapsEmpty: '所有已声明目录能力均已有活跃员工覆盖。',
    handoverConfigTitle: '一键安全交接 / 停用预演',
    handoverDryRunTag: '只读 Dry-Run · 不修改数据库',
    handoverEmployeeLabel: '目标数字员工',
    handoverEmployeePlaceholder: '请选择需要评估交接的员工',
    handoverActionLabel: '规划动作',
    handoverActionPause: '暂停值守',
    handoverActionArchive: '归档下线',
    handoverEnvLabel: '目标环境范围',
    handoverMinOverlapLabel: '候选最低匹配度',
    handoverIncludeDraftsLabel: '包含草稿员工候选',
    handoverReasonLabel: '交接说明（可选）',
    handoverReasonPlaceholder: '例如：版本下线、维护窗口暂停或舰队合并',
    handoverGenerateBtn: '生成安全交接方案',
    handoverAdminTooltip: '仅管理员（ADMIN）可生成安全交接与停用评估方案',
    handoverAdminReadOnlyNotice:
      '您当前为只读视图权限：生成安全交接方案需管理员（ADMIN）角色。',
    handoverErrorTitle: '生成安全交接方案失败',
    handoverEmptyPrompt: '选择一名数字员工并点击“生成安全交接方案”，即可获得停用判定、硬阻断清单与接替候选排序。',
    verdictSafe: '可安全暂停 / 下线',
    verdictNeedsHandover: '需先完成交接后再暂停',
    verdictBlocked: '存在硬阻断 — 禁止直接暂停',
    verdictSafeFlagTrue: 'safeToPause: true',
    verdictSafeFlagFalse: 'safeToPause: false',
    statBlockers: '硬阻断',
    statWarnings: '待移交项',
    statTriggers: '定时调度',
    statTopics: '主题订阅',
    statOrchestrations: '编排槽位',
    statEnvBindings: '环境绑定',
    statGrants: '用户授权',
    statQualifiedCandidates: '合格接替候选',
    blockersSectionTitle: '硬性阻断项',
    blockersEmpty: '未检出硬性阻断项，所有活跃运行面均可安全移交或无单点冲突。',
    missingCapsLabel: '缺失能力',
    candidatesSectionTitle: '接替候选员工排序',
    candidatesEmpty: '未找到满足最低匹配度的候选员工，请放宽阈值或先补充能力配置。',
    candidateQualified: '合格接替',
    candidatePartial: '部分匹配',
    candidateCapabilityBar: '能力匹配度',
    candidateEnvBar: '环境匹配度',
    candidateComposite: (pct) => `综合评分 ${pct}`,
    candidateLoad: (count) => `当前负载 ${count}`,
    candidateSharedCaps: '覆盖能力',
    candidateMissingCaps: '待补能力',
    candidateMissingEnvs: '缺失环境',
    checklistSectionTitle: '可复制交接执行清单',
    checklistCopyBtn: '复制交接清单 (Markdown)',
    checklistCopied: '交接清单已复制到剪贴板',
    checklistCopyFailed: '复制失败，请检查浏览器剪贴板权限',
    checklistEmpty: '无活跃运行面需要交接处理。',
    checklistBlockerTag: '阻断项',
    checklistRecommendedPrefix: '建议移交',
    checklistNoReplacement: '暂无合格接替员工',
    checklistCategories: {
      cron_trigger: '定时调度',
      topic_subscription: '主题订阅',
      orchestration_slot: '编排槽位',
      env_binding: '环境绑定',
      user_grant: '用户授权',
    },
    severityLabels: {
      critical: '严重',
      high: '高危',
      medium: '中危',
      low: '低危',
    },
    employeeStatusLabels: {
      draft: '草稿',
      published: '已发布',
      archived: '已归档',
    },
  },
  en: {
    drawerTitle: 'Digital Employee Skill Matrix & Handover Planner',
    drawerTag: 'Fleet Coverage & SPOF Audit',
    refresh: 'Refresh',
    generatedAt: 'Snapshot',
    envFilterLabel: 'Environment',
    envAll: 'All Envs',
    statusFilterLabel: 'Status',
    statusPublished: 'Published',
    statusAll: 'All Statuses',
    statusDraft: 'Draft',
    statusArchived: 'Archived',
    loadingTip: 'Aggregating fleet capability coverage and bus-factor SPOFs...',
    loadErrorTitle: 'Failed to load skill matrix',
    grantScopeNotice:
      'Scoped to your active employee grants. Only authorized digital employees are displayed.',
    degradedSourcesTitle: 'Some telemetry sources degraded',
    kpiActiveEmployees: 'Active Employees',
    kpiActiveEmployeesSub: (prod, total, ratePct) =>
      `${prod} in prod | ${total} total | ${ratePct}% capability coverage`,
    kpiSpofs: 'Bus-Factor-1 SPOFs',
    kpiSpofsSub: (critical) =>
      critical > 0
        ? `${critical} critical prod single points`
        : 'No critical prod SPOFs',
    kpiOverlapPairs: 'High-Overlap Pairs',
    kpiOverlapPairsSub: (thresholdPct) => `Jaccard similarity >= ${thresholdPct}%`,
    kpiCoverageGaps: 'Uncovered Gaps',
    kpiCoverageGapsSub: (covered, declared) =>
      `${covered} of ${declared} declared capabilities covered`,
    tabMatrix: 'Coverage Heatmap',
    tabInsights: 'SPOF & Overlap Insights',
    tabHandover: 'Safe Handover Planner',
    searchPlaceholder: 'Filter by capability key, label, or employee...',
    spofOnlyLabel: 'SPOF Owners Only',
    clearFilters: 'Reset Filters',
    employeeColumnHeader: 'Digital Employee / Environments',
    planHandoverBtn: 'Plan Handover',
    selectedEmployeeBanner: (name, spofCount) =>
      `Selected: ${name}${spofCount > 0 ? ` (${spofCount} SPOF surface${spofCount === 1 ? '' : 's'})` : ''}`,
    openHandoverTabBtn: 'Open Safe Handover Planner',
    soleCarrierBadge: 'SPOF',
    noMatrixEmployees: 'No digital employees match the active filters.',
    noMatrixCapabilities: 'No capability columns match the active filters.',
    legendProd: 'Redundant Prod',
    legendNonProd: 'Redundant Dev/Staging',
    legendSpofNonProd: 'Sole Carrier (Non-Prod)',
    legendSpofProd: 'Prod SPOF (Bus-Factor-1)',
    coverageStatus: {
      gap: 'Gap',
      single_point: 'SPOF',
      redundant: 'Redundant',
    },
    spofSectionTitle: 'Single Points of Failure (Bus-Factor-1)',
    spofKindAll: 'All Surfaces',
    spofKinds: {
      cron_trigger: 'Cron Schedule',
      topic_subscription: 'Topic Subscription',
      orchestration_slot: 'Orchestration Slot',
    },
    spofBusFactor: (n) => `Bus Factor: ${n}`,
    spofOwnerLabel: 'Sole Owner',
    spofBackupsLabel: 'Recommended Backups',
    spofNoBackups: 'No qualified backup employee available',
    spofRequiredCaps: 'Required Capabilities',
    spofEmpty: 'No bus-factor-1 single points of failure detected across the fleet.',
    overlapSectionTitle: 'High-Overlap Employee Pairs (Fleet Optimization)',
    overlapThresholdLabel: 'Overlap Threshold',
    overlapJaccard: (pct) => `Jaccard ${pct}`,
    overlapCapabilityBar: 'Capability Overlap',
    overlapEnvBar: 'Environment Overlap',
    overlapConsolidationTag: 'Consolidation Candidate',
    overlapSharedCaps: 'Shared Capabilities',
    overlapUniqueTo: (name) => `Unique to ${name}`,
    overlapEmpty: (thresholdPct) =>
      `No employee pairs exceed >= ${thresholdPct}% overlap threshold.`,
    gapsSectionTitle: 'Uncovered Capability Catalog Gaps',
    gapsDraftCount: (count) => `${count} draft carrier${count === 1 ? '' : 's'}`,
    gapsEmpty: 'All declared catalog capabilities have active fleet coverage.',
    handoverConfigTitle: '1-Click Safe Handover / Offboarding Planner',
    handoverDryRunTag: 'Read-Only Dry-Run | Zero DB Writes',
    handoverEmployeeLabel: 'Target Digital Employee',
    handoverEmployeePlaceholder: 'Select an employee to plan handover',
    handoverActionLabel: 'Planned Action',
    handoverActionPause: 'Pause Duty',
    handoverActionArchive: 'Archive / Offboard',
    handoverEnvLabel: 'Target Environment',
    handoverMinOverlapLabel: 'Min Candidate Match',
    handoverIncludeDraftsLabel: 'Include Draft Candidates',
    handoverReasonLabel: 'Reason (Optional)',
    handoverReasonPlaceholder: 'e.g. Planned maintenance pause or fleet consolidation',
    handoverGenerateBtn: 'Generate Safe Handover Plan',
    handoverAdminTooltip:
      'Administrator (ADMIN) permission is required to generate a safe handover plan.',
    handoverAdminReadOnlyNotice:
      'Read-only access: administrator (ADMIN) permission is required to run safe handover planning.',
    handoverErrorTitle: 'Failed to generate safe handover plan',
    handoverEmptyPrompt:
      'Select a digital employee and click "Generate Safe Handover Plan" to compute safeToPause readiness, hard blockers, ranked replacement candidates, and an actionable checklist.',
    verdictSafe: 'Safe to Pause / Offboard',
    verdictNeedsHandover: 'Handover Required Before Pause',
    verdictBlocked: 'Blocked - Do Not Pause',
    verdictSafeFlagTrue: 'safeToPause: true',
    verdictSafeFlagFalse: 'safeToPause: false',
    statBlockers: 'Blockers',
    statWarnings: 'Handover Items',
    statTriggers: 'Cron Schedules',
    statTopics: 'Topic Subs',
    statOrchestrations: 'Orchestrations',
    statEnvBindings: 'Env Bindings',
    statGrants: 'User Grants',
    statQualifiedCandidates: 'Qualified Backups',
    blockersSectionTitle: 'Hard Blockers',
    blockersEmpty: 'No hard blockers detected for this employee.',
    missingCapsLabel: 'Missing Capabilities',
    candidatesSectionTitle: 'Ranked Replacement Candidates',
    candidatesEmpty:
      'No replacement candidates meet the minimum match threshold. Lower the threshold or provision backup capabilities first.',
    candidateQualified: 'Qualified',
    candidatePartial: 'Partial Match',
    candidateCapabilityBar: 'Capability Match',
    candidateEnvBar: 'Environment Match',
    candidateComposite: (pct) => `Composite ${pct}`,
    candidateLoad: (count) => `Load: ${count}`,
    candidateSharedCaps: 'Shared Capabilities',
    candidateMissingCaps: 'Missing Capabilities',
    candidateMissingEnvs: 'Missing Envs',
    checklistSectionTitle: 'Copyable Handover Checklist',
    checklistCopyBtn: 'Copy Handover Checklist',
    checklistCopied: 'Handover checklist copied to clipboard',
    checklistCopyFailed: 'Copy failed. Check clipboard permissions.',
    checklistEmpty: 'No active operational surfaces require handover.',
    checklistBlockerTag: 'BLOCKER',
    checklistRecommendedPrefix: 'Transfer to',
    checklistNoReplacement: 'No qualified replacement',
    checklistCategories: {
      cron_trigger: 'Cron Schedule',
      topic_subscription: 'Topic Sub',
      orchestration_slot: 'Orchestration',
      env_binding: 'Env Binding',
      user_grant: 'User Grant',
    },
    severityLabels: {
      critical: 'Critical',
      high: 'High',
      medium: 'Medium',
      low: 'Low',
    },
    employeeStatusLabels: {
      draft: 'Draft',
      published: 'Published',
      archived: 'Archived',
    },
  },
};

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(onChange);
      return () => mq.removeListener(onChange);
    }
    return undefined;
  }, []);

  return reduced;
}

function severityTagColor(severity: 'critical' | 'high' | 'medium' | 'low'): string {
  switch (severity) {
    case 'critical':
      return 'error';
    case 'high':
      return 'warning';
    case 'medium':
      return 'processing';
    case 'low':
      return 'default';
  }
}

function coverageTagColor(status: 'gap' | 'single_point' | 'redundant'): string {
  switch (status) {
    case 'gap':
      return 'error';
    case 'single_point':
      return 'warning';
    case 'redundant':
      return 'success';
  }
}

function resolveMatchTier(pct: number): 'high' | 'medium' | 'low' {
  if (pct >= 80) return 'high';
  if (pct >= 50) return 'medium';
  return 'low';
}

function EnvPill({ env }: { env: SkillMatrixEnvironment }) {
  return (
    <span className="acf-env-pill" data-env={env}>
      {env}
    </span>
  );
}

function MatchBar({
  label,
  pct,
  testId,
}: {
  label: string;
  pct: number;
  testId?: string;
}) {
  const clamped = clampPercent(pct);
  const tier = resolveMatchTier(clamped);
  return (
    <div className="acf-match-bar-item" data-testid={testId}>
      <div className="acf-match-bar-header">
        <span>{label}</span>
        <span className="acf-match-bar-pct">{formatPercent(clamped)}</span>
      </div>
      <div
        className="acf-match-bar-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={clamped}
      >
        <div
          className="acf-match-bar-fill"
          data-tier={tier}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

function KpiStrip({
  matrix,
  overlapThresholdPct,
  copy,
  onOpenInsights,
}: {
  matrix: SkillMatrixResponseDto;
  overlapThresholdPct: number;
  copy: SkillMatrixCopy;
  onOpenInsights: () => void;
}) {
  const { summary } = matrix;
  const spofTone =
    summary.criticalSpofCount > 0
      ? 'danger'
      : summary.spofCount > 0
        ? 'warning'
        : 'success';
  const overlapTone = summary.overlapPairCount > 0 ? 'info' : 'neutral';
  const gapTone = summary.coverageGapCount > 0 ? 'warning' : 'success';

  return (
    <div
      className="acf-skill-matrix-kpi-grid"
      data-testid="skill-matrix-kpi-strip"
    >
      <div
        className="acf-skill-matrix-kpi-card"
        data-tone="info"
        data-testid="skill-matrix-kpi-employees"
      >
        <span className="acf-skill-matrix-kpi-label">
          {copy.kpiActiveEmployees}
        </span>
        <span className="acf-skill-matrix-kpi-value">
          {summary.activeEmployees}
        </span>
        <span className="acf-skill-matrix-kpi-sub">
          {copy.kpiActiveEmployeesSub(
            summary.prodEmployeesCount,
            summary.totalEmployees,
            summary.coverageRatePct,
          )}
        </span>
      </div>

      <button
        type="button"
        className="acf-skill-matrix-kpi-card acf-skill-matrix-kpi-card--interactive"
        data-tone={spofTone}
        data-testid="skill-matrix-kpi-spofs"
        onClick={onOpenInsights}
      >
        <span className="acf-skill-matrix-kpi-label">{copy.kpiSpofs}</span>
        <span className="acf-skill-matrix-kpi-value">{summary.spofCount}</span>
        <span className="acf-skill-matrix-kpi-sub">
          {copy.kpiSpofsSub(summary.criticalSpofCount)}
        </span>
      </button>

      <button
        type="button"
        className="acf-skill-matrix-kpi-card acf-skill-matrix-kpi-card--interactive"
        data-tone={overlapTone}
        data-testid="skill-matrix-kpi-overlaps"
        onClick={onOpenInsights}
      >
        <span className="acf-skill-matrix-kpi-label">{copy.kpiOverlapPairs}</span>
        <span className="acf-skill-matrix-kpi-value">
          {summary.overlapPairCount}
        </span>
        <span className="acf-skill-matrix-kpi-sub">
          {copy.kpiOverlapPairsSub(overlapThresholdPct)}
        </span>
      </button>

      <button
        type="button"
        className="acf-skill-matrix-kpi-card acf-skill-matrix-kpi-card--interactive"
        data-tone={gapTone}
        data-testid="skill-matrix-kpi-gaps"
        onClick={onOpenInsights}
      >
        <span className="acf-skill-matrix-kpi-label">{copy.kpiCoverageGaps}</span>
        <span className="acf-skill-matrix-kpi-value">
          {summary.coverageGapCount}
        </span>
        <span className="acf-skill-matrix-kpi-sub">
          {copy.kpiCoverageGapsSub(
            summary.coveredCapabilities,
            summary.declaredCapabilities,
          )}
        </span>
      </button>
    </div>
  );
}

function HeatmapMatrixTab({
  matrix,
  searchQuery,
  spofOnly,
  selectedEmployeeId,
  copy,
  onSearchChange,
  onSpofOnlyChange,
  onResetFilters,
  onSelectEmployee,
  onPlanHandover,
}: {
  matrix: SkillMatrixResponseDto;
  searchQuery: string;
  spofOnly: boolean;
  selectedEmployeeId: string | null;
  copy: SkillMatrixCopy;
  onSearchChange: (val: string) => void;
  onSpofOnlyChange: (checked: boolean) => void;
  onResetFilters: () => void;
  onSelectEmployee: (employeeId: string) => void;
  onPlanHandover: (employeeId: string) => void;
}) {
  const cellMap = useMemo(() => indexMatrixCells(matrix.cells), [matrix.cells]);
  const filtered = useMemo(
    () => filterMatrixView(matrix, searchQuery, spofOnly),
    [matrix, searchQuery, spofOnly],
  );
  const selectedEmployee = useMemo(
    () =>
      matrix.employees.find((emp) => emp.employeeId === selectedEmployeeId) ?? null,
    [matrix.employees, selectedEmployeeId],
  );

  return (
    <div className="acf-skill-matrix-section" data-testid="skill-matrix-heatmap-tab">
      <div className="acf-skill-matrix-toolbar">
        <div className="acf-skill-matrix-toolbar-left">
          <Input
            className="acf-skill-matrix-search"
            data-testid="skill-matrix-search"
            aria-label={copy.searchPlaceholder}
            placeholder={copy.searchPlaceholder}
            prefix={<SearchOutlined aria-hidden="true" />}
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            allowClear
          />
          <label
            className="acf-skill-matrix-spof-toggle"
            data-active={spofOnly ? 'true' : 'false'}
          >
            <Switch
              size="small"
              checked={spofOnly}
              onChange={onSpofOnlyChange}
              data-testid="skill-matrix-spof-toggle"
              aria-label={copy.spofOnlyLabel}
            />
            <span>{copy.spofOnlyLabel}</span>
          </label>
        </div>

        <div className="acf-skill-matrix-toolbar-right">
          {(searchQuery.trim() || spofOnly) && (
            <Button size="small" onClick={onResetFilters}>
              {copy.clearFilters}
            </Button>
          )}
        </div>
      </div>

      {selectedEmployee && (
        <div
          className="acf-skill-matrix-selected-bar"
          data-testid="skill-matrix-selected-bar"
        >
          <Space size={8} wrap>
            <Text strong>
              {copy.selectedEmployeeBanner(
                selectedEmployee.name,
                selectedEmployee.spofCount,
              )}
            </Text>
            {selectedEmployee.boundEnvironments.map((env) => (
              <EnvPill key={env} env={env} />
            ))}
          </Space>
          <Button
            size="small"
            type="primary"
            icon={<SwapOutlined aria-hidden="true" />}
            onClick={() => onPlanHandover(selectedEmployee.employeeId)}
          >
            {copy.openHandoverTabBtn}
          </Button>
        </div>
      )}

      {filtered.employees.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.noMatrixEmployees}
        />
      ) : filtered.capabilityColumns.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.noMatrixCapabilities}
        />
      ) : (
        <div className="acf-skill-matrix-scroll">
          <table
            className="acf-skill-matrix-table"
            data-testid="skill-matrix-heatmap-table"
          >
            <thead>
              <tr>
                <th scope="col" className="acf-skill-matrix-sticky-col">
                  {copy.employeeColumnHeader}
                </th>
                {filtered.capabilityColumns.map((col) => (
                  <th
                    key={col.key}
                    scope="col"
                    data-testid={`matrix-col-${col.key}`}
                  >
                    <div className="acf-skill-matrix-cap-header">
                      <span className="acf-skill-matrix-cap-label">{col.label}</span>
                      <span className="acf-skill-matrix-cap-key">{col.key}</span>
                      <div className="acf-skill-matrix-cap-meta">
                        <Tag style={{ marginInlineEnd: 0 }}>{col.kind}</Tag>
                        <Tag
                          color={coverageTagColor(col.coverageStatus)}
                          style={{ marginInlineEnd: 0 }}
                        >
                          {`${copy.coverageStatus[col.coverageStatus]} (${col.activeEmployeeCount})`}
                        </Tag>
                      </div>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.employees.map((emp) => {
                const isSelected = emp.employeeId === selectedEmployeeId;
                return (
                  <tr
                    key={emp.employeeId}
                    className="acf-skill-matrix-row"
                    data-selected={isSelected ? 'true' : 'false'}
                    data-testid={`matrix-row-${emp.employeeId}`}
                  >
                    <th scope="row" className="acf-skill-matrix-sticky-col">
                      <div className="acf-skill-matrix-emp-cell">
                        <div className="acf-skill-matrix-emp-top">
                          <button
                            type="button"
                            className="acf-skill-matrix-emp-btn"
                            onClick={() => onSelectEmployee(emp.employeeId)}
                          >
                            {emp.name}
                          </button>
                          <Button
                            size="small"
                            type="link"
                            style={{ paddingInline: 4 }}
                            onClick={() => onPlanHandover(emp.employeeId)}
                            data-testid={`row-handover-btn-${emp.employeeId}`}
                          >
                            {copy.planHandoverBtn}
                          </Button>
                        </div>
                        <div className="acf-skill-matrix-emp-meta">
                          <Tag style={{ marginInlineEnd: 0 }}>{emp.grade}</Tag>
                          <Tag style={{ marginInlineEnd: 0 }}>
                            {copy.employeeStatusLabels[emp.status]}
                          </Tag>
                          {emp.isSpofOwner && (
                            <Tag color="error" style={{ marginInlineEnd: 0 }}>
                              {`SPOF x${emp.spofCount}`}
                            </Tag>
                          )}
                          {emp.boundEnvironments.map((env) => (
                            <EnvPill key={env} env={env} />
                          ))}
                        </div>
                      </div>
                    </th>
                    {filtered.capabilityColumns.map((col) => {
                      const cell = cellMap.get(
                        buildCellLookupKey(emp.employeeId, col.key),
                      );
                      const tone = resolveCellTone(cell);
                      return (
                        <td
                          key={col.key}
                          data-testid={`matrix-cell-${emp.employeeId}-${col.key}`}
                        >
                          <div
                            className="acf-skill-matrix-cell-wrap"
                            data-tone={tone}
                          >
                            {cell ? (
                              <>
                                <div className="acf-skill-matrix-cell-envs">
                                  {cell.environments.length > 0 ? (
                                    cell.environments.map((env) => (
                                      <EnvPill key={env} env={env} />
                                    ))
                                  ) : (
                                    <span className="acf-skill-matrix-cell-flag">
                                      OK
                                    </span>
                                  )}
                                </div>
                                {cell.isSoleCapabilityCarrier && (
                                  <span className="acf-skill-matrix-cell-flag">
                                    {copy.soleCarrierBadge}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span aria-hidden="true">—</span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="acf-skill-matrix-legend" aria-label="Heatmap legend">
        <span className="acf-skill-matrix-legend-item">
          <span className="acf-skill-matrix-swatch" data-tone="prod" />
          {copy.legendProd}
        </span>
        <span className="acf-skill-matrix-legend-item">
          <span className="acf-skill-matrix-swatch" data-tone="nonprod" />
          {copy.legendNonProd}
        </span>
        <span className="acf-skill-matrix-legend-item">
          <span className="acf-skill-matrix-swatch" data-tone="spof-nonprod" />
          {copy.legendSpofNonProd}
        </span>
        <span className="acf-skill-matrix-legend-item">
          <span className="acf-skill-matrix-swatch" data-tone="spof-prod" />
          {copy.legendSpofProd}
        </span>
      </div>
    </div>
  );
}

function SpofOverlapInsightsTab({
  matrix,
  overlapThresholdPct,
  copy,
  onOverlapThresholdChange,
  onPlanHandover,
}: {
  matrix: SkillMatrixResponseDto;
  overlapThresholdPct: number;
  copy: SkillMatrixCopy;
  onOverlapThresholdChange: (nextPct: number) => void;
  onPlanHandover: (employeeId: string) => void;
}) {
  const [spofKindFilter, setSpofKindFilter] = useState<SpofKindFilter>('all');

  const employeeNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const emp of matrix.employees) {
      map.set(emp.employeeId, emp.name);
    }
    return map;
  }, [matrix.employees]);

  const filteredSpofs = useMemo(() => {
    if (spofKindFilter === 'all') return matrix.spofs;
    return matrix.spofs.filter((spof) => spof.kind === spofKindFilter);
  }, [matrix.spofs, spofKindFilter]);

  return (
    <div
      className="acf-skill-matrix-section"
      data-testid="skill-matrix-insights-tab"
    >
      {/* 1. Bus-Factor-1 SPOFs */}
      <section className="acf-skill-matrix-section">
        <div className="acf-skill-matrix-section-head">
          <h3 className="acf-skill-matrix-section-title">
            <WarningOutlined aria-hidden="true" />
            <span>{copy.spofSectionTitle}</span>
            <Tag color={matrix.spofs.length > 0 ? 'error' : 'success'}>
              {matrix.spofs.length}
            </Tag>
          </h3>
          <Segmented<SpofKindFilter>
            size="small"
            value={spofKindFilter}
            onChange={(val) => setSpofKindFilter(val)}
            options={[
              { value: 'all', label: copy.spofKindAll },
              { value: 'cron_trigger', label: copy.spofKinds.cron_trigger },
              {
                value: 'topic_subscription',
                label: copy.spofKinds.topic_subscription,
              },
              {
                value: 'orchestration_slot',
                label: copy.spofKinds.orchestration_slot,
              },
            ]}
          />
        </div>

        {filteredSpofs.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={copy.spofEmpty}
          />
        ) : (
          <div className="acf-skill-matrix-card-list" data-testid="spof-list">
            {filteredSpofs.map((spof) => (
              <article
                key={spof.id}
                className="acf-skill-matrix-card"
                data-severity={spof.severity}
                data-testid={`spof-card-${spof.id}`}
              >
                <div className="acf-skill-matrix-card-top">
                  <Space size={6} wrap>
                    <span className="acf-skill-matrix-card-title">
                      {spof.resourceName}
                    </span>
                    <Tag>{copy.spofKinds[spof.kind]}</Tag>
                    <EnvPill env={spof.environment} />
                    <Tag color={severityTagColor(spof.severity)}>
                      {copy.severityLabels[spof.severity]}
                    </Tag>
                    <Tag color="error">{copy.spofBusFactor(spof.busFactor)}</Tag>
                  </Space>
                  <Button
                    size="small"
                    icon={<SwapOutlined aria-hidden="true" />}
                    onClick={() => onPlanHandover(spof.ownerEmployeeId)}
                  >
                    {copy.planHandoverBtn}
                  </Button>
                </div>

                {spof.detail && (
                  <p className="acf-skill-matrix-card-desc">{spof.detail}</p>
                )}

                <div className="acf-skill-matrix-chip-row">
                  <Text type="secondary">{`${copy.spofOwnerLabel}:`}</Text>
                  <Tag color="blue">{spof.ownerEmployeeName}</Tag>

                  <Text type="secondary">{`${copy.spofBackupsLabel}:`}</Text>
                  {spof.recommendedBackupEmployeeIds.length > 0 ? (
                    spof.recommendedBackupEmployeeIds.map((backupId) => (
                      <Tag key={backupId} color="green">
                        {employeeNameById.get(backupId) ?? backupId}
                      </Tag>
                    ))
                  ) : (
                    <Tag color="warning">{copy.spofNoBackups}</Tag>
                  )}
                </div>

                {spof.requiredCapabilities.length > 0 && (
                  <div className="acf-skill-matrix-chip-row">
                    <Text type="secondary">{`${copy.spofRequiredCaps}:`}</Text>
                    {spof.requiredCapabilities.map((cap) => (
                      <Tag key={cap}>{cap}</Tag>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      {/* 2. High-Overlap Pairs (>= 80% default) */}
      <section className="acf-skill-matrix-section">
        <div className="acf-skill-matrix-section-head">
          <h3 className="acf-skill-matrix-section-title">
            <ClusterOutlined aria-hidden="true" />
            <span>{copy.overlapSectionTitle}</span>
            <Tag color="processing">{matrix.overlapPairs.length}</Tag>
          </h3>
          <Space size={8}>
            <Text type="secondary">{copy.overlapThresholdLabel}</Text>
            <Select<number>
              size="small"
              style={{ width: 92 }}
              value={overlapThresholdPct}
              onChange={onOverlapThresholdChange}
              aria-label={copy.overlapThresholdLabel}
              data-testid="overlap-threshold-select"
              options={[
                { value: 60, label: '>= 60%' },
                { value: 70, label: '>= 70%' },
                { value: 80, label: '>= 80%' },
                { value: 90, label: '>= 90%' },
              ]}
            />
          </Space>
        </div>

        {matrix.overlapPairs.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={copy.overlapEmpty(overlapThresholdPct)}
          />
        ) : (
          <div
            className="acf-skill-matrix-card-list"
            data-testid="overlap-pairs-list"
          >
            {matrix.overlapPairs.map((pair) => (
              <article
                key={`${pair.employeeAId}::${pair.employeeBId}`}
                className="acf-skill-matrix-card"
                data-testid={`overlap-pair-${pair.employeeAId}-${pair.employeeBId}`}
              >
                <div className="acf-skill-matrix-card-top">
                  <Space size={8} wrap>
                    <span className="acf-skill-matrix-card-title">
                      {`${pair.employeeAName} <-> ${pair.employeeBName}`}
                    </span>
                    <Tag color="geekblue">
                      {copy.overlapJaccard(formatPercent(pair.jaccardPct))}
                    </Tag>
                    {pair.consolidationCandidate && (
                      <Tag color="warning">{copy.overlapConsolidationTag}</Tag>
                    )}
                    {pair.sharedEnvironments.map((env) => (
                      <EnvPill key={env} env={env} />
                    ))}
                  </Space>
                </div>

                <div className="acf-match-bar-group">
                  <MatchBar
                    label={copy.overlapCapabilityBar}
                    pct={pair.capabilityOverlapPct}
                  />
                  <MatchBar
                    label={copy.overlapEnvBar}
                    pct={pair.environmentOverlapPct}
                  />
                </div>

                {pair.sharedCapabilities.length > 0 && (
                  <div className="acf-skill-matrix-chip-row">
                    <Text type="secondary">{`${copy.overlapSharedCaps}:`}</Text>
                    {pair.sharedCapabilities.map((cap) => (
                      <Tag key={cap} color="blue">
                        {cap}
                      </Tag>
                    ))}
                  </div>
                )}

                {(pair.uniqueToA.length > 0 || pair.uniqueToB.length > 0) && (
                  <div className="acf-skill-matrix-chip-row">
                    {pair.uniqueToA.length > 0 && (
                      <>
                        <Text type="secondary">
                          {`${copy.overlapUniqueTo(pair.employeeAName)}:`}
                        </Text>
                        {pair.uniqueToA.map((cap) => (
                          <Tag key={`a-${cap}`}>{cap}</Tag>
                        ))}
                      </>
                    )}
                    {pair.uniqueToB.length > 0 && (
                      <>
                        <Text type="secondary">
                          {`${copy.overlapUniqueTo(pair.employeeBName)}:`}
                        </Text>
                        {pair.uniqueToB.map((cap) => (
                          <Tag key={`b-${cap}`}>{cap}</Tag>
                        ))}
                      </>
                    )}
                  </div>
                )}

                {pair.recommendation && (
                  <p className="acf-skill-matrix-card-desc">
                    {pair.recommendation}
                  </p>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      {/* 3. Uncovered Capability Gaps */}
      <section className="acf-skill-matrix-section">
        <div className="acf-skill-matrix-section-head">
          <h3 className="acf-skill-matrix-section-title">
            <ExclamationCircleOutlined aria-hidden="true" />
            <span>{copy.gapsSectionTitle}</span>
            <Tag color={matrix.coverageGaps.length > 0 ? 'warning' : 'success'}>
              {matrix.coverageGaps.length}
            </Tag>
          </h3>
        </div>

        {matrix.coverageGaps.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={copy.gapsEmpty}
          />
        ) : (
          <div className="acf-skill-matrix-card-list" data-testid="coverage-gaps-list">
            {matrix.coverageGaps.map((gap) => (
              <article
                key={gap.capabilityKey}
                className="acf-skill-matrix-card"
                data-severity={gap.severity}
              >
                <div className="acf-skill-matrix-card-top">
                  <Space size={6} wrap>
                    <span className="acf-skill-matrix-card-title">{gap.label}</span>
                    <Tag>{gap.capabilityKey}</Tag>
                    <Tag>{gap.kind}</Tag>
                    <Tag color={severityTagColor(gap.severity)}>
                      {copy.severityLabels[gap.severity]}
                    </Tag>
                    {gap.draftEmployeeCount > 0 && (
                      <Tag color="blue">
                        {copy.gapsDraftCount(gap.draftEmployeeCount)}
                      </Tag>
                    )}
                  </Space>
                </div>
                {gap.reason && (
                  <p className="acf-skill-matrix-card-desc">{gap.reason}</p>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function CandidateCard({
  candidate,
  rank,
  copy,
}: {
  candidate: HandoverCandidateDto;
  rank: number;
  copy: SkillMatrixCopy;
}) {
  return (
    <article
      className="acf-handover-candidate-card"
      data-qualified={candidate.qualified ? 'true' : 'false'}
      data-testid={`handover-candidate-${candidate.employeeId}`}
    >
      <div className="acf-skill-matrix-card-top">
        <Space size={8} wrap>
          <span className="acf-handover-rank-badge">{`#${rank}`}</span>
          <span className="acf-skill-matrix-card-title">{candidate.name}</span>
          <Tag>{candidate.grade}</Tag>
          <Tag color={candidate.qualified ? 'success' : 'warning'}>
            {candidate.qualified ? copy.candidateQualified : copy.candidatePartial}
          </Tag>
          <Tag color="geekblue">
            {copy.candidateComposite(formatPercent(candidate.compositeScore))}
          </Tag>
          <Tag>{copy.candidateLoad(candidate.currentLoadCount)}</Tag>
        </Space>
        <Space size={4} wrap>
          {candidate.boundEnvironments.map((env) => (
            <EnvPill key={env} env={env} />
          ))}
        </Space>
      </div>

      <div className="acf-match-bar-group">
        <MatchBar
          label={copy.candidateCapabilityBar}
          pct={candidate.capabilityOverlapPct}
          testId={`candidate-cap-bar-${candidate.employeeId}`}
        />
        <MatchBar
          label={copy.candidateEnvBar}
          pct={candidate.environmentMatchPct}
          testId={`candidate-env-bar-${candidate.employeeId}`}
        />
      </div>

      {candidate.sharedCapabilities.length > 0 && (
        <div className="acf-skill-matrix-chip-row">
          <Text type="secondary">{`${copy.candidateSharedCaps}:`}</Text>
          {candidate.sharedCapabilities.map((cap) => (
            <Tag key={cap} color="success">
              {cap}
            </Tag>
          ))}
        </div>
      )}

      {candidate.missingCapabilities.length > 0 && (
        <div className="acf-skill-matrix-chip-row">
          <Text type="secondary">{`${copy.candidateMissingCaps}:`}</Text>
          {candidate.missingCapabilities.map((cap) => (
            <Tag key={cap} color="warning">
              {cap}
            </Tag>
          ))}
        </div>
      )}

      {candidate.missingEnvironments.length > 0 && (
        <div className="acf-skill-matrix-chip-row">
          <Text type="secondary">{`${copy.candidateMissingEnvs}:`}</Text>
          {candidate.missingEnvironments.map((env) => (
            <EnvPill key={env} env={env} />
          ))}
        </div>
      )}
    </article>
  );
}

function SafeHandoverPlannerTab({
  employees,
  selectedEmployeeId,
  canManage,
  plan,
  planLoading,
  planError,
  action,
  targetEnv,
  includeDrafts,
  minOverlapPct,
  reason,
  isEn,
  copy,
  onSelectEmployee,
  onActionChange,
  onTargetEnvChange,
  onIncludeDraftsChange,
  onMinOverlapChange,
  onReasonChange,
  onGenerate,
}: {
  employees: ReadonlyArray<SkillMatrixEmployeeRowDto>;
  selectedEmployeeId: string | null;
  canManage: boolean;
  plan: HandoverPlanResponseDto | null;
  planLoading: boolean;
  planError: unknown;
  action: HandoverAction;
  targetEnv: EnvFilterValue;
  includeDrafts: boolean;
  minOverlapPct: number;
  reason: string;
  isEn: boolean;
  copy: SkillMatrixCopy;
  onSelectEmployee: (employeeId: string) => void;
  onActionChange: (action: HandoverAction) => void;
  onTargetEnvChange: (env: EnvFilterValue) => void;
  onIncludeDraftsChange: (checked: boolean) => void;
  onMinOverlapChange: (pct: number) => void;
  onReasonChange: (val: string) => void;
  onGenerate: () => void;
}) {
  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setCheckedIds({});
  }, [plan?.generatedAt, plan?.targetEmployee.employeeId]);

  const employeeOptions = useMemo(() => {
    const opts = employees.map((emp) => ({
      value: emp.employeeId,
      label: `${emp.name} (${emp.grade}${emp.spofCount > 0 ? `, SPOF x${emp.spofCount}` : ''})`,
    }));
    if (
      selectedEmployeeId &&
      !opts.some((opt) => opt.value === selectedEmployeeId)
    ) {
      opts.unshift({ value: selectedEmployeeId, label: selectedEmployeeId });
    }
    return opts;
  }, [employees, selectedEmployeeId]);

  const handleCopyChecklist = useCallback(async () => {
    if (!plan) return;
    const markdown = buildHandoverChecklistMarkdown(plan, isEn ? 'en' : 'zh');
    const ok = await copyText(markdown);
    if (ok) {
      message.success(copy.checklistCopied);
    } else {
      message.error(copy.checklistCopyFailed);
    }
  }, [plan, isEn, copy.checklistCopied, copy.checklistCopyFailed]);

  const generateButton = (
    <Button
      type="primary"
      icon={
        canManage ? (
          <SafetyCertificateOutlined aria-hidden="true" />
        ) : (
          <LockOutlined aria-hidden="true" />
        )
      }
      disabled={!canManage || !selectedEmployeeId}
      loading={planLoading}
      onClick={onGenerate}
      data-testid="generate-handover-plan-btn"
    >
      {copy.handoverGenerateBtn}
    </Button>
  );

  return (
    <div
      className="acf-skill-matrix-section"
      data-testid="skill-matrix-handover-tab"
    >
      <div className="acf-handover-config-card">
        <div className="acf-skill-matrix-section-head">
          <h3 className="acf-skill-matrix-section-title">
            <SwapOutlined aria-hidden="true" />
            <span>{copy.handoverConfigTitle}</span>
          </h3>
          <Tag color="blue">{copy.handoverDryRunTag}</Tag>
        </div>

        {!canManage && (
          <Alert
            type="info"
            showIcon
            icon={<LockOutlined aria-hidden="true" />}
            title={copy.handoverAdminReadOnlyNotice}
            data-testid="handover-admin-only-notice"
          />
        )}

        <div className="acf-handover-config-grid">
          <div className="acf-handover-field">
            <span className="acf-handover-field-label">
              {copy.handoverEmployeeLabel}
            </span>
            <Select<string>
              showSearch
              optionFilterProp="label"
              value={selectedEmployeeId ?? undefined}
              placeholder={copy.handoverEmployeePlaceholder}
              onChange={onSelectEmployee}
              options={employeeOptions}
              aria-label={copy.handoverEmployeeLabel}
              data-testid="handover-employee-select"
            />
          </div>

          <div className="acf-handover-field">
            <span className="acf-handover-field-label">
              {copy.handoverActionLabel}
            </span>
            <Segmented<HandoverAction>
              block
              value={action}
              onChange={onActionChange}
              data-testid="handover-action-segmented"
              options={[
                { value: 'pause', label: copy.handoverActionPause },
                { value: 'archive', label: copy.handoverActionArchive },
              ]}
            />
          </div>

          <div className="acf-handover-field">
            <span className="acf-handover-field-label">
              {copy.handoverEnvLabel}
            </span>
            <Select<EnvFilterValue>
              value={targetEnv}
              onChange={onTargetEnvChange}
              aria-label={copy.handoverEnvLabel}
              options={[
                { value: 'all', label: copy.envAll },
                { value: 'prod', label: 'prod' },
                { value: 'staging', label: 'staging' },
                { value: 'dev', label: 'dev' },
              ]}
            />
          </div>

          <div className="acf-handover-field">
            <span className="acf-handover-field-label">
              {copy.handoverMinOverlapLabel}
            </span>
            <Select<number>
              value={minOverlapPct}
              onChange={onMinOverlapChange}
              aria-label={copy.handoverMinOverlapLabel}
              options={[
                { value: 30, label: '>= 30%' },
                { value: 50, label: '>= 50%' },
                { value: 70, label: '>= 70%' },
                { value: 80, label: '>= 80%' },
              ]}
            />
          </div>

          <div className="acf-handover-field" style={{ gridColumn: 'span 2' }}>
            <span className="acf-handover-field-label">
              {copy.handoverReasonLabel}
            </span>
            <Input
              maxLength={500}
              value={reason}
              onChange={(e) => onReasonChange(e.target.value)}
              placeholder={copy.handoverReasonPlaceholder}
              aria-label={copy.handoverReasonLabel}
              data-testid="handover-reason-input"
            />
          </div>
        </div>

        <div className="acf-handover-actions-row">
          <Space size={8}>
            <Switch
              size="small"
              checked={includeDrafts}
              onChange={onIncludeDraftsChange}
              aria-label={copy.handoverIncludeDraftsLabel}
            />
            <Text type="secondary">{copy.handoverIncludeDraftsLabel}</Text>
          </Space>

          {!canManage ? (
            <Tooltip title={copy.handoverAdminTooltip}>
              <span
                style={{ display: 'inline-flex' }}
                data-testid="generate-handover-tooltip-wrap"
              >
                {generateButton}
              </span>
            </Tooltip>
          ) : (
            generateButton
          )}
        </div>
      </div>

      {planError !== null && (
        <StateError
          error={planError}
          title={copy.handoverErrorTitle}
          onRetry={canManage ? onGenerate : undefined}
        />
      )}

      {!plan && !planLoading && planError === null && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.handoverEmptyPrompt}
        />
      )}

      {plan && (
        <Spin spinning={planLoading}>
          <div className="acf-skill-matrix-section" data-testid="handover-plan-result">
            {/* Verdict Hero */}
            <section
              className="acf-handover-verdict"
              data-readiness={plan.readiness}
              data-safe-to-pause={plan.safeToPause ? 'true' : 'false'}
              data-testid="handover-verdict-banner"
            >
              <div className="acf-handover-verdict-top">
                <h4 className="acf-handover-verdict-title">
                  {plan.safeToPause ? (
                    <CheckCircleOutlined aria-hidden="true" />
                  ) : plan.readiness === 'blocked' ? (
                    <StopOutlined aria-hidden="true" />
                  ) : (
                    <WarningOutlined aria-hidden="true" />
                  )}
                  <span>
                    {plan.safeToPause
                      ? copy.verdictSafe
                      : plan.readiness === 'blocked'
                        ? copy.verdictBlocked
                        : copy.verdictNeedsHandover}
                  </span>
                </h4>
                <Space size={6} wrap>
                  <Tag color={plan.safeToPause ? 'success' : 'error'}>
                    {plan.safeToPause
                      ? copy.verdictSafeFlagTrue
                      : copy.verdictSafeFlagFalse}
                  </Tag>
                  <Tag>{plan.targetEmployee.name}</Tag>
                  <span className="acf-skill-matrix-timestamp">
                    {formatDateTime(plan.generatedAt)}
                  </span>
                </Space>
              </div>

              <div className="acf-handover-stat-pills">
                <span className="acf-handover-stat-pill">
                  <span>{copy.statBlockers}</span>
                  <strong>{plan.summary.blockerCount}</strong>
                </span>
                <span className="acf-handover-stat-pill">
                  <span>{copy.statWarnings}</span>
                  <strong>{plan.summary.totalChecklistItems}</strong>
                </span>
                <span className="acf-handover-stat-pill">
                  <span>{copy.statTriggers}</span>
                  <strong>{plan.summary.activeTriggerCount}</strong>
                </span>
                <span className="acf-handover-stat-pill">
                  <span>{copy.statTopics}</span>
                  <strong>{plan.summary.activeTopicSubscriptionCount}</strong>
                </span>
                <span className="acf-handover-stat-pill">
                  <span>{copy.statOrchestrations}</span>
                  <strong>{plan.summary.activeOrchestrationSlotCount}</strong>
                </span>
                <span className="acf-handover-stat-pill">
                  <span>{copy.statEnvBindings}</span>
                  <strong>{plan.summary.activeEnvBindingCount}</strong>
                </span>
                <span className="acf-handover-stat-pill">
                  <span>{copy.statGrants}</span>
                  <strong>{plan.summary.activeGrantCount}</strong>
                </span>
                <span className="acf-handover-stat-pill">
                  <span>{copy.statQualifiedCandidates}</span>
                  <strong>{plan.summary.qualifiedCandidateCount}</strong>
                </span>
              </div>
            </section>

            {/* Hard Blockers */}
            <section
              className="acf-skill-matrix-section"
              data-testid="handover-blockers-section"
            >
              <div className="acf-skill-matrix-section-head">
                <h4 className="acf-skill-matrix-section-title">
                  <StopOutlined aria-hidden="true" />
                  <span>{copy.blockersSectionTitle}</span>
                  <Tag color={plan.blockers.length > 0 ? 'error' : 'success'}>
                    {plan.blockers.length}
                  </Tag>
                </h4>
              </div>

              {plan.blockers.length === 0 ? (
                <Alert type="success" showIcon title={copy.blockersEmpty} />
              ) : (
                <div className="acf-skill-matrix-card-list">
                  {plan.blockers.map((blocker) => (
                    <div
                      key={`${blocker.itemId}-${blocker.code}`}
                      className="acf-handover-blocker-card"
                      data-testid={`handover-blocker-${blocker.itemId}`}
                    >
                      <Space size={6} wrap>
                        <Tag color="error">{blocker.code}</Tag>
                        <Tag color={severityTagColor(blocker.severity)}>
                          {copy.severityLabels[blocker.severity]}
                        </Tag>
                        <Tag>{copy.checklistCategories[blocker.category]}</Tag>
                        {blocker.environment && (
                          <EnvPill env={blocker.environment} />
                        )}
                        <strong>{blocker.resourceName}</strong>
                      </Space>
                      <span>{blocker.message}</span>
                      {blocker.missingCapabilities.length > 0 && (
                        <div className="acf-skill-matrix-chip-row">
                          <span>{`${copy.missingCapsLabel}:`}</span>
                          {blocker.missingCapabilities.map((cap) => (
                            <Tag key={cap} color="error">
                              {cap}
                            </Tag>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Ranked Replacement Candidates */}
            <section
              className="acf-skill-matrix-section"
              data-testid="handover-candidates-section"
            >
              <div className="acf-skill-matrix-section-head">
                <h4 className="acf-skill-matrix-section-title">
                  <ClusterOutlined aria-hidden="true" />
                  <span>{copy.candidatesSectionTitle}</span>
                  <Tag color="blue">{plan.candidates.length}</Tag>
                </h4>
              </div>

              {plan.candidates.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={copy.candidatesEmpty}
                />
              ) : (
                <div className="acf-skill-matrix-card-list">
                  {plan.candidates.map((candidate, idx) => (
                    <CandidateCard
                      key={candidate.employeeId}
                      candidate={candidate}
                      rank={idx + 1}
                      copy={copy}
                    />
                  ))}
                </div>
              )}
            </section>

            {/* Copyable Handover Checklist */}
            <section
              className="acf-skill-matrix-section"
              data-testid="handover-checklist-section"
            >
              <div className="acf-skill-matrix-section-head">
                <h4 className="acf-skill-matrix-section-title">
                  <SafetyCertificateOutlined aria-hidden="true" />
                  <span>{copy.checklistSectionTitle}</span>
                  <Tag>{plan.checklist.length}</Tag>
                </h4>
                <Button
                  size="small"
                  icon={<CopyOutlined aria-hidden="true" />}
                  onClick={() => void handleCopyChecklist()}
                  data-testid="copy-handover-checklist-btn"
                >
                  {copy.checklistCopyBtn}
                </Button>
              </div>

              {plan.checklist.length === 0 ? (
                <Alert type="success" showIcon title={copy.checklistEmpty} />
              ) : (
                <div className="acf-skill-matrix-card-list">
                  {plan.checklist.map((item) => {
                    const isChecked = Boolean(checkedIds[item.id]);
                    return (
                      <div
                        key={item.id}
                        className="acf-handover-checklist-item"
                        data-blocker={item.isBlocker ? 'true' : 'false'}
                        data-checked={isChecked ? 'true' : 'false'}
                        data-testid={`handover-checklist-item-${item.id}`}
                      >
                        <Checkbox
                          checked={isChecked}
                          onChange={(e) =>
                            setCheckedIds((prev) => ({
                              ...prev,
                              [item.id]: e.target.checked,
                            }))
                          }
                          aria-label={item.resourceName}
                        />
                        <div className="acf-handover-checklist-body">
                          <Space size={6} wrap>
                            {item.isBlocker && (
                              <Tag color="error">{copy.checklistBlockerTag}</Tag>
                            )}
                            <Tag color={severityTagColor(item.priority)}>
                              {copy.severityLabels[item.priority]}
                            </Tag>
                            <Tag>{copy.checklistCategories[item.category]}</Tag>
                            {item.environment && <EnvPill env={item.environment} />}
                            <Text strong>{item.resourceName}</Text>
                          </Space>
                          <Text type="secondary">{item.actionRequired}</Text>
                          <div className="acf-skill-matrix-chip-row">
                            {item.recommendedReplacementName ? (
                              <Tag color="success">
                                {`${copy.checklistRecommendedPrefix}: ${item.recommendedReplacementName}${
                                  item.recommendedOverlapPct !== null
                                    ? ` (${formatPercent(item.recommendedOverlapPct)})`
                                    : ''
                                }`}
                              </Tag>
                            ) : (
                              <Tag color="warning">{copy.checklistNoReplacement}</Tag>
                            )}
                            {item.requiredCapabilities.map((cap) => (
                              <Tag key={cap}>{cap}</Tag>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </Spin>
      )}
    </div>
  );
}

/**
 * Digital Employee Skill Matrix & Safe Handover Planner Drawer.
 * Provides fleet-wide capability coverage heatmaps, bus-factor-1 SPOF & high-overlap
 * diagnostics, and an ADMIN-gated 1-click dry-run safe handover / offboarding planner.
 */
export function EmployeeSkillMatrixDrawer({
  open,
  canManage = false,
  initialEmployeeId,
  onClose,
}: EmployeeSkillMatrixDrawerProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;
  const { token } = antdTheme.useToken();
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();
  const drawerA11y = useDrawerA11y();
  const matrixRaceGuard = useRaceGuard();
  const handoverRaceGuard = useRaceGuard();
  const handoverAbortRef = useRef<AbortController | null>(null);
  const prevInitialEmployeeIdRef = useRef<string | undefined>(
    initialEmployeeId,
  );

  const [activeTab, setActiveTab] = useState<DrawerTabKey>('matrix');
  const [envFilter, setEnvFilter] = useState<EnvFilterValue>('all');
  const [statusFilter, setStatusFilter] =
    useState<SkillMatrixEmployeeStatusFilter>('published');
  const [spofOnly, setSpofOnly] = useState<boolean>(false);
  const [overlapThresholdPct, setOverlapThresholdPct] = useState<number>(
    DEFAULT_OVERLAP_THRESHOLD_PCT,
  );
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [reloadTick, setReloadTick] = useState<number>(0);

  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [matrix, setMatrix] = useState<SkillMatrixResponseDto | null>(null);

  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(
    initialEmployeeId ?? null,
  );
  const [handoverAction, setHandoverAction] = useState<HandoverAction>('pause');
  const [handoverTargetEnv, setHandoverTargetEnv] =
    useState<EnvFilterValue>('all');
  const [includeDraftCandidates, setIncludeDraftCandidates] =
    useState<boolean>(false);
  const [minCandidateOverlapPct, setMinCandidateOverlapPct] = useState<number>(
    DEFAULT_MIN_CANDIDATE_OVERLAP_PCT,
  );
  const [handoverReason, setHandoverReason] = useState<string>('');
  const [handoverLoading, setHandoverLoading] = useState<boolean>(false);
  const [handoverError, setHandoverError] = useState<unknown>(null);
  const [handoverPlan, setHandoverPlan] =
    useState<HandoverPlanResponseDto | null>(null);

  const resetHandoverState = useCallback(() => {
    handoverAbortRef.current?.abort();
    handoverAbortRef.current = null;
    handoverRaceGuard.next();
    setHandoverLoading(false);
    setHandoverPlan(null);
    setHandoverError(null);
  }, [handoverRaceGuard]);

  // Abort in-flight handover request and invalidate sequence on unmount.
  useEffect(() => {
    return () => {
      resetHandoverState();
    };
  }, [resetHandoverState]);

  // Reset handover state on drawer close and whenever initialEmployeeId changes to another ID.
  useEffect(() => {
    if (!open) {
      resetHandoverState();
      return;
    }
    if (initialEmployeeId) {
      setSelectedEmployeeId(initialEmployeeId);
      if (prevInitialEmployeeIdRef.current !== initialEmployeeId) {
        resetHandoverState();
      }
    }
    prevInitialEmployeeIdRef.current = initialEmployeeId;
  }, [open, initialEmployeeId, resetHandoverState]);

  // Fetch fleet skill matrix when drawer is open or server query filters change.
  useEffect(() => {
    if (!open) return;
    const seq = matrixRaceGuard.next();
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);

    fetchEmployeeSkillMatrix(
      {
        ...(envFilter !== 'all' ? { environment: envFilter } : {}),
        status: statusFilter,
        spofOnly,
        overlapThresholdPct,
      },
      controller.signal,
    )
      .then((res) => {
        if (!matrixRaceGuard.isLatest(seq)) return;
        setMatrix(res);
        setSelectedEmployeeId((prev) => {
          if (prev) return prev;
          if (initialEmployeeId) return initialEmployeeId;
          const spofOwner = res.employees.find((emp) => emp.isSpofOwner);
          return spofOwner?.employeeId ?? res.employees[0]?.employeeId ?? null;
        });
      })
      .catch((err: unknown) => {
        if (!matrixRaceGuard.isLatest(seq) || controller.signal.aborted) return;
        setLoadError(err);
      })
      .finally(() => {
        if (matrixRaceGuard.isLatest(seq)) setLoading(false);
      });

    return () => controller.abort();
  }, [
    open,
    envFilter,
    statusFilter,
    spofOnly,
    overlapThresholdPct,
    reloadTick,
    initialEmployeeId,
    matrixRaceGuard,
  ]);

  const handleSelectEmployee = useCallback(
    (employeeId: string) => {
      setSelectedEmployeeId(employeeId);
      resetHandoverState();
    },
    [resetHandoverState],
  );

  const handlePlanHandoverForEmployee = useCallback(
    (employeeId: string) => {
      if (selectedEmployeeId !== employeeId) {
        resetHandoverState();
      }
      setSelectedEmployeeId(employeeId);
      setActiveTab('handover');
    },
    [resetHandoverState, selectedEmployeeId],
  );

  const handleGenerateHandoverPlan = useCallback(async () => {
    if (!canManage || !selectedEmployeeId) return;
    handoverAbortRef.current?.abort();
    const controller = new AbortController();
    handoverAbortRef.current = controller;
    const seq = handoverRaceGuard.next();
    setHandoverLoading(true);
    setHandoverError(null);
    try {
      const result = await generateEmployeeHandoverPlan(
        selectedEmployeeId,
        {
          action: handoverAction,
          ...(handoverTargetEnv !== 'all'
            ? { targetEnvironment: handoverTargetEnv }
            : {}),
          includeDraftCandidates,
          minOverlapPct: minCandidateOverlapPct,
          ...(handoverReason.trim() ? { reason: handoverReason.trim() } : {}),
        },
        controller.signal,
      );
      if (controller.signal.aborted || !handoverRaceGuard.isLatest(seq)) return;
      setHandoverPlan(result);
    } catch (err: unknown) {
      if (
        controller.signal.aborted ||
        isCancel(err) ||
        !handoverRaceGuard.isLatest(seq)
      ) {
        return;
      }
      setHandoverError(err);
      showApiError(err, copy.handoverErrorTitle);
    } finally {
      if (handoverAbortRef.current === controller) {
        handoverAbortRef.current = null;
      }
      if (handoverRaceGuard.isLatest(seq)) {
        setHandoverLoading(false);
      }
    }
  }, [
    canManage,
    selectedEmployeeId,
    handoverRaceGuard,
    handoverAction,
    handoverTargetEnv,
    includeDraftCandidates,
    minCandidateOverlapPct,
    handoverReason,
    copy.handoverErrorTitle,
  ]);

  const triggerReload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);

  const handleResetFilters = useCallback(() => {
    setSearchQuery('');
    setSpofOnly(false);
  }, []);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      afterOpenChange={drawerA11y.afterOpenChange}
      size={isMobile ? '100%' : 'min(1180px, 94vw)'}
      destroyOnHidden={false}
      title={
        <Space size={8} wrap>
          <span>{copy.drawerTitle}</span>
          <Tag color="blue" style={{ marginInlineEnd: 0 }}>
            {copy.drawerTag}
          </Tag>
        </Space>
      }
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined aria-hidden="true" />}
          loading={loading}
          onClick={triggerReload}
          data-testid="skill-matrix-refresh-btn"
        >
          {copy.refresh}
        </Button>
      }
    >
      <div
        ref={drawerA11y.contentRef}
        className="acf-skill-matrix-root"
        data-testid="employee-skill-matrix-drawer"
        data-reduced-motion={reducedMotion ? 'true' : 'false'}
      >
        {/* Top Fleet Filter Bar */}
        <div className="acf-skill-matrix-header-meta">
          <div className="acf-skill-matrix-header-controls">
            <Space size={6}>
              <Text type="secondary">{copy.envFilterLabel}</Text>
              <Segmented<EnvFilterValue>
                size="small"
                value={envFilter}
                onChange={(val) => setEnvFilter(val)}
                data-testid="skill-matrix-env-filter"
                options={[
                  { value: 'all', label: copy.envAll },
                  { value: 'dev', label: 'dev' },
                  { value: 'staging', label: 'staging' },
                  { value: 'prod', label: 'prod' },
                ]}
              />
            </Space>
            <Space size={6}>
              <Text type="secondary">{copy.statusFilterLabel}</Text>
              <Select<SkillMatrixEmployeeStatusFilter>
                size="small"
                style={{ width: 120 }}
                value={statusFilter}
                onChange={(val) => setStatusFilter(val)}
                aria-label={copy.statusFilterLabel}
                data-testid="skill-matrix-status-filter"
                options={[
                  { value: 'published', label: copy.statusPublished },
                  { value: 'all', label: copy.statusAll },
                  { value: 'draft', label: copy.statusDraft },
                  { value: 'archived', label: copy.statusArchived },
                ]}
              />
            </Space>
          </div>
          {matrix?.generatedAt && (
            <span className="acf-skill-matrix-timestamp">
              {`${copy.generatedAt}: ${formatDateTime(matrix.generatedAt)}`}
            </span>
          )}
        </div>

        {/* Loading / Error States */}
        {loading && matrix === null ? (
          <div
            className="acf-skill-matrix-loading"
            role="status"
            aria-live="polite"
            aria-busy="true"
            data-testid="skill-matrix-loading"
          >
            <Spin />
            <Text type="secondary">{copy.loadingTip}</Text>
          </div>
        ) : loadError !== null && matrix === null ? (
          <StateError
            error={loadError}
            title={copy.loadErrorTitle}
            onRetry={triggerReload}
          />
        ) : matrix ? (
          <>
            {loadError !== null && (
              <StateError
                error={loadError}
                title={copy.loadErrorTitle}
                onRetry={triggerReload}
              />
            )}

            {matrix.summary.scopedToGrants && (
              <Alert
                type="info"
                showIcon
                title={copy.grantScopeNotice}
                data-testid="skill-matrix-grant-scope-banner"
              />
            )}

            {matrix.degradedSources.length > 0 && (
              <Alert
                type="warning"
                showIcon
                title={`${copy.degradedSourcesTitle}: ${matrix.degradedSources.join(', ')}`}
                data-testid="skill-matrix-degraded-banner"
              />
            )}

            <KpiStrip
              matrix={matrix}
              overlapThresholdPct={overlapThresholdPct}
              copy={copy}
              onOpenInsights={() => setActiveTab('insights')}
            />

            <Spin spinning={loading}>
              <Tabs
                activeKey={activeTab}
                onChange={(key) => setActiveTab(key as DrawerTabKey)}
                animated={!reducedMotion}
                data-testid="skill-matrix-tabs"
                items={[
                  {
                    key: 'matrix',
                    label: (
                      <Space size={6} data-testid="skill-matrix-tab-heatmap">
                        <AppstoreOutlined aria-hidden="true" />
                        <span>{copy.tabMatrix}</span>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {matrix.employees.length}
                        </Tag>
                      </Space>
                    ),
                    children: (
                      <HeatmapMatrixTab
                        matrix={matrix}
                        searchQuery={searchQuery}
                        spofOnly={spofOnly}
                        selectedEmployeeId={selectedEmployeeId}
                        copy={copy}
                        onSearchChange={setSearchQuery}
                        onSpofOnlyChange={setSpofOnly}
                        onResetFilters={handleResetFilters}
                        onSelectEmployee={handleSelectEmployee}
                        onPlanHandover={handlePlanHandoverForEmployee}
                      />
                    ),
                  },
                  {
                    key: 'insights',
                    label: (
                      <Space size={6} data-testid="skill-matrix-tab-insights">
                        <WarningOutlined aria-hidden="true" />
                        <span>{copy.tabInsights}</span>
                        <Badge
                          count={
                            matrix.summary.spofCount +
                            matrix.summary.overlapPairCount
                          }
                          showZero
                          color={
                            matrix.summary.spofCount > 0
                              ? token.colorError
                              : token.colorInfo
                          }
                        />
                      </Space>
                    ),
                    children: (
                      <SpofOverlapInsightsTab
                        matrix={matrix}
                        overlapThresholdPct={overlapThresholdPct}
                        copy={copy}
                        onOverlapThresholdChange={setOverlapThresholdPct}
                        onPlanHandover={handlePlanHandoverForEmployee}
                      />
                    ),
                  },
                  {
                    key: 'handover',
                    label: (
                      <Space size={6} data-testid="skill-matrix-tab-handover">
                        <SwapOutlined aria-hidden="true" />
                        <span>{copy.tabHandover}</span>
                      </Space>
                    ),
                    children: (
                      <SafeHandoverPlannerTab
                        employees={matrix.employees}
                        selectedEmployeeId={selectedEmployeeId}
                        canManage={canManage}
                        plan={handoverPlan}
                        planLoading={handoverLoading}
                        planError={handoverError}
                        action={handoverAction}
                        targetEnv={handoverTargetEnv}
                        includeDrafts={includeDraftCandidates}
                        minOverlapPct={minCandidateOverlapPct}
                        reason={handoverReason}
                        isEn={isEn}
                        copy={copy}
                        onSelectEmployee={handleSelectEmployee}
                        onActionChange={setHandoverAction}
                        onTargetEnvChange={setHandoverTargetEnv}
                        onIncludeDraftsChange={setIncludeDraftCandidates}
                        onMinOverlapChange={setMinCandidateOverlapPct}
                        onReasonChange={setHandoverReason}
                        onGenerate={() => void handleGenerateHandoverPlan()}
                      />
                    ),
                  },
                ]}
              />
            </Spin>
          </>
        ) : null}
      </div>
    </Drawer>
  );
}

export default EmployeeSkillMatrixDrawer;
