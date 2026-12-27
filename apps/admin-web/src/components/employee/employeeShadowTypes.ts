/**
 * Types and pure formatting helpers for the Employee Shadow-Run Canary Diff Panel.
 *
 * Mirrors `apps/admin-api/src/modules/employee-shadow/dto/employee-shadow.dto.ts`.
 * Kept outside `src/api/` so `src/api/employeeShadow.ts` only performs
 * `export type` re-exports and introduces zero `check-web-type-drift` entries.
 */

export const SHADOW_CAMPAIGN_STATUSES = [
  'active',
  'paused',
  'completed',
  'promoted',
  'aborted',
] as const;

export type ShadowCampaignStatus = (typeof SHADOW_CAMPAIGN_STATUSES)[number];

export const SHADOW_VERDICTS = [
  'pending',
  'better',
  'equivalent',
  'regressed',
] as const;

export type ShadowVerdict = (typeof SHADOW_VERDICTS)[number];
export type ShadowResolvedVerdict = Exclude<ShadowVerdict, 'pending'>;

export const PROMOTE_READINESS_LEVELS = [
  'ready',
  'caution',
  'blocked',
  'insufficient_data',
] as const;

export type PromoteReadinessLevel = (typeof PROMOTE_READINESS_LEVELS)[number];

export const SHADOW_SAMPLE_RATE_DEFAULT = 0.2;
export const SHADOW_MAX_RUNS_DEFAULT = 50;
export const SHADOW_MAX_RUNS_MIN = 1;
export const SHADOW_MAX_RUNS_MAX = 10000;

export interface ShadowVersionOption {
  id: string;
  version: number;
  status?: string;
  changelog?: string | null;
}

export interface ShadowToolCallRecord {
  toolName: string;
  argsSummary?: string;
  mutating?: boolean;
  latencyMs?: number;
  costMicroUsd?: number;
}

export interface ShadowDivergenceSummary {
  addedTools: string[];
  removedTools: string[];
  argDiffCount: number;
  mutatingInterceptedCount: number;
  latencyDeltaMs: number;
  costDeltaMicroUsd: number;
  prodToolCount: number;
  shadowToolCount: number;
}

export interface ShadowComparisonSummary {
  total: number;
  pending: number;
  better: number;
  equivalent: number;
  regressed: number;
  avgDivergenceScore: number;
  readyToPromote: boolean;
}

export interface ShadowCampaign {
  id: string;
  employeeId: string;
  name: string;
  prodVersionId: string;
  candidateVersionId: string;
  status: ShadowCampaignStatus;
  sampleRate: number;
  sources: string[];
  maxShadowRuns: number;
  interceptMutatingTools: boolean;
  expiresAt: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShadowComparison {
  id: string;
  campaignId: string;
  sourceEventRef: string;
  prodSessionId: string | null;
  shadowSessionId: string | null;
  prodToolCalls: ShadowToolCallRecord[];
  shadowIntendedToolCalls: ShadowToolCallRecord[];
  divergenceScore: number;
  divergenceSummary: ShadowDivergenceSummary;
  verdict: ShadowVerdict;
  reviewerNote: string | null;
  reviewedBy: number | null;
  createdAt: string;
}

export interface CreateShadowCampaignPayload {
  name: string;
  prodVersionId: string;
  candidateVersionId: string;
  sampleRate?: number;
  sources?: string[];
  maxShadowRuns?: number;
  interceptMutatingTools?: boolean;
  expiresAt?: string | null;
}

export interface SetShadowVerdictPayload {
  verdict: ShadowResolvedVerdict;
  reviewerNote?: string | null;
}

export interface PromoteCheckPayload {
  confirmPromote?: boolean;
}

export interface PromoteCheckResponse {
  ready: boolean;
  promoted: boolean;
  blockers: string[];
  summary: ShadowComparisonSummary;
  campaign: ShadowCampaign;
}

export interface ShadowCampaignListResponse {
  items: ShadowCampaign[];
  total: number;
}

export interface ShadowComparisonListResponse {
  campaign: ShadowCampaign | null;
  summary: ShadowComparisonSummary;
  items: ShadowComparison[];
}

export interface EmployeeShadowRunPanelProps {
  employeeId: string;
  versions?: ReadonlyArray<ShadowVersionOption>;
  canManage?: boolean;
  onPromoted?: (result: PromoteCheckResponse) => void;
}

export function deriveReadinessLevel(
  campaign: ShadowCampaign | null,
  summary: ShadowComparisonSummary | null,
): PromoteReadinessLevel {
  if (!summary || summary.total === 0) return 'insufficient_data';
  if (campaign?.status === 'aborted' || summary.regressed > 0) return 'blocked';
  if (summary.readyToPromote || campaign?.status === 'promoted') return 'ready';
  return 'caution';
}

export function formatSampleRatePct(rate: number): string {
  if (!Number.isFinite(rate)) return '0%';
  const pct = rate <= 1 ? rate * 100 : rate;
  const clamped = Math.min(100, Math.max(0, Math.round(pct)));
  return `${clamped}%`;
}

export function formatLatencyDeltaMs(deltaMs: number): string {
  if (!Number.isFinite(deltaMs) || deltaMs === 0) return '0ms';
  const sign = deltaMs > 0 ? '+' : '-';
  const abs = Math.abs(deltaMs);
  if (abs < 1000) return `${sign}${Math.round(abs)}ms`;
  return `${sign}${(abs / 1000).toFixed(2)}s`;
}

export function formatCostDeltaMicroUsd(deltaMicroUsd: number): string {
  if (!Number.isFinite(deltaMicroUsd) || deltaMicroUsd === 0) return '$0.0000';
  const sign = deltaMicroUsd > 0 ? '+' : '-';
  const usd = Math.abs(deltaMicroUsd) / 1_000_000;
  return `${sign}$${usd.toFixed(4)}`;
}

export function formatDivergenceScorePct(score: number): string {
  if (!Number.isFinite(score)) return '0.0%';
  const pct = score <= 1 ? score * 100 : score;
  return `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`;
}

export const SHADOW_PANEL_COPY = {
  zh: {
    title: '影子灰度对比实验',
    subtitle: '以非阻塞影子流量对比线上版本与候选版本的工具调用 / 延迟 / 成本差异',
    selectPlaceholder: '选择影子实验',
    newCampaignBtn: '新建影子实验',
    refreshBtn: '刷新',
    promoteCheckBtn: '验证并推进发布',
    readOnlyTip: '当前账号仅具备只读权限',
    emptyTitle: '暂无影子灰度实验',
    emptyDesc: '创建影子实验后可按采样率静默回放请求并对比线上与候选版本差异',
    kpiTotal: '对比样本总数',
    kpiAvgDivergence: '平均行为偏差',
    kpiVerdicts: '评估分布',
    kpiReadiness: '发布就绪度',
    readinessReady: '可推进发布',
    readinessCaution: '需人工复核',
    readinessBlocked: '存在回退阻断',
    readinessInsufficient: '样本不足',
    statusActive: '运行中',
    statusPaused: '已暂停',
    statusCompleted: '已完成',
    statusPromoted: '已推进上线',
    statusAborted: '已中止',
    verdictAll: '全部',
    verdictPending: '待裁决',
    verdictBetter: '更优',
    verdictEquivalent: '持平',
    verdictRegressed: '回退',
    colTimeInput: '时间 / 触发来源引用',
    colDivergence: '偏差度',
    colToolDiff: '工具调用差异',
    colIntercepted: '写操作拦截',
    colDeltas: '延迟 / 成本变化',
    colVerdict: '人工裁决',
    noToolDiff: '工具一致',
    interceptedBadge: (n: number) => `已拦截 ${n} 次`,
    interceptedSafe: '无写操作',
    verdictSaved: '对比裁决已记录',
    verdictFail: '提交裁决失败',
    loadFail: '加载影子实验数据失败',
    createModalTitle: '新建影子灰度实验',
    fieldName: '实验名称',
    fieldNamePlaceholder: '例如 v3 提示词安全策略灰度对比',
    fieldProdVersion: '线上基线版本',
    fieldCandidateVersion: '候选对比版本',
    fieldVersionPlaceholder: '选择或输入版本 ID',
    fieldSampleRate: '流量采样率',
    fieldMaxRuns: '最大影子样本数',
    fieldIntercept: '拦截候选版本的变更型工具',
    fieldInterceptHint: '开启后候选分支所有写操作工具均执行干跑拦截以保证零副作用',
    createValidationName: '请输入实验名称',
    createValidationVersions: '请分别指定不同的线上版本与候选版本',
    createSuccess: '影子实验创建成功',
    createFail: '创建影子实验失败',
    createConfirm: '创建实验',
    cancelBtn: '取消',
    promoteModalTitle: '发布就绪门禁检查',
    promoteReadyBanner: '全部就绪门禁已通过 - 可安全推进候选版本上线',
    promoteBlockedBanner: '门禁尚未完全通过 - 已阻止推进发布',
    promoteAlreadyBanner: '该实验对应候选版本已完成推进上线',
    promoteConfirmBtn: '确认推进候选版本上线',
    promoteSuccess: '候选版本已通过门禁并推进发布',
    promoteFail: '发布推进校验失败',
    promoteSummaryLine: (t: number, b: number, eq: number, r: number, p: number) =>
      `总样本 ${t} · 更优 ${b} · 持平 ${eq} · 回退 ${r} · 待审 ${p}`,
    closeBtn: '关闭',
    interceptOnTag: '写工具安全拦截已开',
    interceptOffTag: '写工具未拦截',
    comparisonsHeading: '逐请求对比明细',
    emptyComparisons: '该实验尚未采集到影子对比样本',
  },
  en: {
    title: 'Shadow-Run Canary Diff',
    subtitle: 'Compare production and candidate versions on shadow traffic for tool diff, latency, and cost',
    selectPlaceholder: 'Select shadow campaign',
    newCampaignBtn: 'New Shadow Campaign',
    refreshBtn: 'Refresh',
    promoteCheckBtn: 'Check & Promote',
    readOnlyTip: 'Read-only access for current user',
    emptyTitle: 'No shadow campaigns yet',
    emptyDesc: 'Create a shadow campaign to mirror sampled traffic and diff candidate tool calls safely',
    kpiTotal: 'Total Comparisons',
    kpiAvgDivergence: 'Avg Divergence %',
    kpiVerdicts: 'Better / Equivalent / Regressed',
    kpiReadiness: 'Promote Readiness',
    readinessReady: 'Ready to Promote',
    readinessCaution: 'Review Needed',
    readinessBlocked: 'Blocked',
    readinessInsufficient: 'Insufficient Data',
    statusActive: 'Active',
    statusPaused: 'Paused',
    statusCompleted: 'Completed',
    statusPromoted: 'Promoted',
    statusAborted: 'Aborted',
    verdictAll: 'All',
    verdictPending: 'Pending',
    verdictBetter: 'Better',
    verdictEquivalent: 'Equivalent',
    verdictRegressed: 'Regressed',
    colTimeInput: 'Timestamp / Event Ref',
    colDivergence: 'Divergence',
    colToolDiff: 'Tool Call Diff',
    colIntercepted: 'Mutating Intercepts',
    colDeltas: 'Latency / Cost Delta',
    colVerdict: 'Verdict',
    noToolDiff: 'No tool diff',
    interceptedBadge: (n: number) => `${n} intercepted`,
    interceptedSafe: '0 mutating',
    verdictSaved: 'Comparison verdict saved',
    verdictFail: 'Failed to save verdict',
    loadFail: 'Failed to load shadow campaign data',
    createModalTitle: 'Create Shadow Campaign',
    fieldName: 'Campaign Name',
    fieldNamePlaceholder: 'e.g. v3 prompt safety canary',
    fieldProdVersion: 'Production Version',
    fieldCandidateVersion: 'Candidate Version',
    fieldVersionPlaceholder: 'Select or enter version ID',
    fieldSampleRate: 'Sample Rate',
    fieldMaxRuns: 'Max Shadow Runs',
    fieldIntercept: 'Intercept Mutating Tools',
    fieldInterceptHint: 'Dry-run intercept all mutating tool calls on the candidate branch for zero side effects',
    createValidationName: 'Please enter a campaign name',
    createValidationVersions: 'Please select two distinct production and candidate versions',
    createSuccess: 'Shadow campaign created',
    createFail: 'Failed to create shadow campaign',
    createConfirm: 'Create Campaign',
    cancelBtn: 'Cancel',
    promoteModalTitle: 'Promote Readiness Gate Check',
    promoteReadyBanner: 'All readiness checks passed - safe to promote candidate version',
    promoteBlockedBanner: 'Readiness checks did not pass - promotion is guarded',
    promoteAlreadyBanner: 'Candidate version has already been promoted',
    promoteConfirmBtn: 'Confirm Promote Candidate',
    promoteSuccess: 'Candidate version verified and promoted',
    promoteFail: 'Failed to run promote readiness check',
    promoteSummaryLine: (t: number, b: number, eq: number, r: number, p: number) =>
      `Total ${t} · Better ${b} · Equivalent ${eq} · Regressed ${r} · Pending ${p}`,
    closeBtn: 'Close',
    interceptOnTag: 'Mutating Intercept ON',
    interceptOffTag: 'Mutating Intercept OFF',
    comparisonsHeading: 'Shadow Comparison Diffs',
    emptyComparisons: 'No shadow comparisons recorded for this campaign yet',
  },
} as const;

export type ShadowPanelCopy = (typeof SHADOW_PANEL_COPY)['zh'] | (typeof SHADOW_PANEL_COPY)['en'];

