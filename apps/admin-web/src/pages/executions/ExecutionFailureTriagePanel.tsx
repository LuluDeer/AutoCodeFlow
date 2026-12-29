// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1666 > 900、ExecutionFailureTriagePanel@L570 函数体 1198 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 任务失败智能归因与一键拉起排障数字员工面板（W49-4-UI）。
 *
 * 后端契约（逐字段对齐 `apps/admin-api/src/modules/task/triage/dto/execution-triage.dto.ts`）：
 * - `GET  /api/tasks/:taskId/executions/:execId/triage`
 * - `POST /api/tasks/:taskId/executions/:execId/triage/launch-employee`
 * - `GET  /api/employee-desk`（当前用户已授权且已发布的数字员工列表）
 *
 * 视觉与工程规范：
 * - 内置中英双语词典（跟随 `react-i18next` 当前语言，零未注册全局 i18n key，零裸全角标点拼接）；
 * - 全量适配 AntD 6 亮/暗双主题 token 与 `prefers-reduced-motion`，严禁 `transition: all`；
 * - 契约类型单源定义在本文件并由 `src/api/executionTriage.ts` 以 `export type` 重导出，
 *   严格满足 `check-web-type-drift` 守卫约束。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Collapse,
  Input,
  Modal,
  Select,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  ArrowRightOutlined,
  BookOutlined,
  BugOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  ClusterOutlined,
  CopyOutlined,
  DiffOutlined,
  ExclamationCircleOutlined,
  FileSearchOutlined,
  FireOutlined,
  KeyOutlined,
  ReadOutlined,
  RedoOutlined,
  ReloadOutlined,
  RobotOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  SwapOutlined,
  TagsOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { fetchEmployeeDesk, type EmployeeDeskItem } from '../../api/employee-desk';
import { executionTriageApi } from '../../api/executionTriage';
import StateError from '../../components/StateError';
import { useReducedMotion } from '../../components/feedback/useReducedMotion';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import { FONT_STACKS, LOG_PANEL_COLORS, SEMANTIC_TEXT } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatDurationShort, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text, Paragraph } = Typography;

// ─── 契约类型（单源定义，由 src/api/executionTriage.ts 重导出） ──────────────

export type TriageFailureCategory =
  | 'oom'
  | 'timeout'
  | 'permission'
  | 'network'
  | 'dns'
  | 'auth'
  | 'syntax'
  | 'runtime'
  | 'unknown';

export type TriageKnowledgeSource = 'kb' | 'postmortem';

export type TriageSuggestedActionKind =
  | 'rollback_version'
  | 'retry_execution'
  | 'check_executor'
  | 'check_credentials'
  | 'view_knowledge';

export type TriageActionPriority = 'high' | 'medium' | 'low';

export interface ExecutionTriageFingerprint {
  failureCategory: TriageFailureCategory;
  exitCode: number | null;
  signatureLine: string | null;
  errorLogTail: string[];
}

export interface ExecutionTriageRecurrence {
  consecutiveFailures: number;
  failuresLast24h: number;
  lastSuccessAt: string | null;
}

export interface ExecutionTriageParamKeysDelta {
  added: string[];
  removed: string[];
  changed: string[];
}

export interface ExecutionTriageBaselineDiff {
  lastSuccessExecutionId: string | null;
  versionChanged: boolean;
  executorChanged: boolean;
  paramKeysDelta: ExecutionTriageParamKeysDelta;
  durationDeltaMs: number | null;
}

export interface ExecutionTriageKnowledgeItem {
  source: TriageKnowledgeSource;
  id: string;
  title: string;
  snippet: string;
  deepLink: string;
}

export interface ExecutionTriageSuggestedAction {
  kind: TriageSuggestedActionKind;
  title: string;
  description: string;
  priority: TriageActionPriority;
  deepLink: string | null;
}

export interface ExecutionTriageResponse {
  taskId: string;
  executionId: string;
  status: string;
  fingerprint: ExecutionTriageFingerprint;
  recurrence: ExecutionTriageRecurrence;
  baselineDiff: ExecutionTriageBaselineDiff;
  relatedKnowledge: ExecutionTriageKnowledgeItem[];
  suggestedActions: ExecutionTriageSuggestedAction[];
}

export interface LaunchTriageEmployeePayload {
  employeeId: string;
  extraNote?: string;
}

export interface LaunchTriageEmployeeResponse {
  sessionId: string | null;
  employeeId: string;
  workbenchUrl: string;
  launchPrompt: string;
  degraded: boolean;
}

export interface ExecutionFailureTriagePanelProps {
  /** 任务 ID（UUID） */
  taskId: string;
  /** 执行记录 ID（UUID） */
  execId: string;
  /** 可选：当前执行状态，状态变更时自动刷新归因数据 */
  executionStatus?: string | null;
  /** 可选：打开与上次成功执行完整 Diff 抽屉的回调 */
  onOpenDiff?: (lastSuccessExecutionId?: string | null) => void;
  /** 可选：点击「重试执行」建议时复用页面重跑确认弹窗 */
  onRetrigger?: () => void;
  /** 可选：容器自定义样式 */
  style?: CSSProperties;
}

// ─── 内置双语词典（零未注册全局 i18n key，零源码裸全角标点拼接） ────────────

type Lang = 'zh' | 'en';

interface CopyBundle {
  panelTitle: string;
  panelSubtitle: string;
  refreshBtn: string;
  launchBtn: string;
  loadErrorTitle: string;
  fingerprintCardTitle: string;
  exitCodeLabel: (code: number) => string;
  consecutiveFailuresLabel: string;
  consecutiveFailuresValue: (count: number) => string;
  stormBadge: string;
  failures24hLabel: string;
  failures24hValue: (count: number) => string;
  lastSuccessLabel: string;
  noLastSuccess: string;
  signatureLineLabel: string;
  noSignatureLine: string;
  copySignatureBtn: string;
  copiedBtn: string;
  copySuccessToast: string;
  copyFailedToast: string;
  logTailTitle: (count: number) => string;
  scrubbedBadge: string;
  copyLogTailBtn: string;
  emptyLogTail: string;
  baselineCardTitle: string;
  baselineExecLabel: (shortId: string) => string;
  openDiffBtn: string;
  noBaselineTitle: string;
  noBaselineDesc: string;
  deltaVersionTitle: string;
  deltaVersionChanged: string;
  deltaVersionUnchanged: string;
  deltaExecutorTitle: string;
  deltaExecutorChanged: string;
  deltaExecutorUnchanged: string;
  deltaDurationTitle: string;
  deltaDurationUnavailable: string;
  deltaDurationSteady: string;
  deltaParamsTitle: string;
  deltaParamsUnchanged: string;
  deltaParamsSummary: (added: number, removed: number, changed: number) => string;
  paramAddedHint: string;
  paramRemovedHint: string;
  paramChangedHint: string;
  knowledgeSectionTitle: string;
  knowledgeSourceKb: string;
  knowledgeSourcePostmortem: string;
  knowledgeEmpty: string;
  knowledgeOpenHint: string;
  actionsSectionTitle: string;
  actionsEmpty: string;
  priorityLabels: Record<TriageActionPriority, string>;
  actionBtnLabels: Record<TriageSuggestedActionKind, string>;
  categoryNames: Record<TriageFailureCategory, string>;
  launchModalTitle: string;
  launchContextNotice: string;
  launchEmployeeLabel: string;
  launchEmployeePlaceholder: string;
  launchEmployeeLoading: string;
  launchEmployeeEmptyTitle: string;
  launchEmployeeEmptyDesc: string;
  launchEmployeeEmptyAction: string;
  launchEmployeeLoadError: string;
  launchEmployeeRetry: string;
  launchEmployeeQuota: (remaining: number) => string;
  launchNoteLabel: string;
  launchNotePlaceholder: string;
  launchCancelBtn: string;
  launchSubmitBtn: string;
  launchSuccessToast: string;
  launchFailedFallback: string;
  degradedAlertTitle: string;
  degradedAlertDesc: string;
  degradedPromptLabel: string;
  degradedCopyPromptBtn: string;
  degradedPromptCopiedToast: string;
  degradedGoWorkbenchBtn: string;
  closeBtn: string;
}

const COPY: Record<Lang, CopyBundle> = {
  zh: {
    panelTitle: '任务失败智能归因与排障',
    panelSubtitle: '自动聚合确定性故障指纹、基线变更增量与历史知识，一键联动数字员工排障',
    refreshBtn: '刷新归因',
    launchBtn: '一键拉起排障数字员工',
    loadErrorTitle: '加载执行归因报告失败',
    fingerprintCardTitle: '故障指纹与复发态势',
    exitCodeLabel: (code) => `退出码 ${code}`,
    consecutiveFailuresLabel: '连续失败',
    consecutiveFailuresValue: (count) => `${count} 次`,
    stormBadge: '连续异常告警',
    failures24hLabel: '近 24h 失败',
    failures24hValue: (count) => `${count} 次`,
    lastSuccessLabel: '最近成功',
    noLastSuccess: '暂无成功记录',
    signatureLineLabel: '特征错误行',
    noSignatureLine: '未从当前执行日志中提取到明确错误特征行',
    copySignatureBtn: '复制特征行',
    copiedBtn: '已复制',
    copySuccessToast: '已复制到剪贴板',
    copyFailedToast: '复制失败，请检查剪贴板权限',
    logTailTitle: (count) => `脱敏错误日志尾（${count} 行）`,
    scrubbedBadge: '已脱敏',
    copyLogTailBtn: '复制日志尾',
    emptyLogTail: '当前执行暂无可展示的错误日志尾片段。',
    baselineCardTitle: '与上次成功执行基线增量',
    baselineExecLabel: (shortId) => `基线 #${shortId}`,
    openDiffBtn: '查看完整执行对比',
    noBaselineTitle: '暂无历史成功执行基线',
    noBaselineDesc: '该任务在此执行前尚无成功记录，暂无法计算版本、执行器与参数增量差异。',
    deltaVersionTitle: '任务 / 包版本',
    deltaVersionChanged: '版本已变更',
    deltaVersionUnchanged: '版本未变更',
    deltaExecutorTitle: '执行器节点',
    deltaExecutorChanged: '执行器已切换',
    deltaExecutorUnchanged: '同一执行器',
    deltaDurationTitle: '耗时增量',
    deltaDurationUnavailable: '暂无基线耗时',
    deltaDurationSteady: '耗时持平 (0ms)',
    deltaParamsTitle: '运行参数键变化',
    deltaParamsUnchanged: '参数键无变化',
    deltaParamsSummary: (added, removed, changed) => `新增 ${added} / 移除 ${removed} / 变更 ${changed}`,
    paramAddedHint: '新增参数键',
    paramRemovedHint: '移除参数键',
    paramChangedHint: '值变化参数键（不回显敏感值）',
    knowledgeSectionTitle: '关联企业知识库与历史故障复盘（Top 3）',
    knowledgeSourceKb: '企业知识库',
    knowledgeSourcePostmortem: '历史故障复盘',
    knowledgeEmpty: '暂未命中关联的企业知识库文档或历史故障复盘。',
    knowledgeOpenHint: '查看详情',
    actionsSectionTitle: '确定性修复行动建议',
    actionsEmpty: '暂无针对本次执行的自动修复建议。',
    priorityLabels: {
      high: '高优先级',
      medium: '中优先级',
      low: '低优先级',
    },
    actionBtnLabels: {
      rollback_version: '检查 / 回滚版本',
      retry_execution: '重试执行',
      check_executor: '检查执行器',
      check_credentials: '检查凭据权限',
      view_knowledge: '查看关联知识',
    },
    categoryNames: {
      oom: '内存溢出',
      timeout: '执行超时',
      permission: '权限不足',
      network: '网络异常',
      dns: '域名解析失败',
      auth: '认证失败',
      syntax: '语法错误',
      runtime: '运行异常',
      unknown: '未知故障',
    },
    launchModalTitle: '一键拉起排障数字员工',
    launchContextNotice: '将自动携带已脱敏的故障指纹、基线变更摘要、错误日志尾与关联知识作为排障证据上下文。',
    launchEmployeeLabel: '选择已授权数字员工',
    launchEmployeePlaceholder: '搜索并选择具有有效授权的数字员工',
    launchEmployeeLoading: '正在加载已授权数字员工…',
    launchEmployeeEmptyTitle: '暂无可用的已授权数字员工',
    launchEmployeeEmptyDesc: '仅已发布且对当前账号有效的数字员工可用于排障，请先在工作台申请或开通员工授权。',
    launchEmployeeEmptyAction: '前往工作台',
    launchEmployeeLoadError: '加载已授权数字员工列表失败',
    launchEmployeeRetry: '重新加载',
    launchEmployeeQuota: (remaining) => `今日余 ${remaining} 次`,
    launchNoteLabel: '补充排障说明（可选，最多 1000 字）',
    launchNotePlaceholder: '例如：刚刚上线了新批次参数，怀疑上游接口限流或内存峰值超限，请重点核查…',
    launchCancelBtn: '取消',
    launchSubmitBtn: '立即拉起排障会话',
    launchSuccessToast: '排障会话已创建，正在跳转数字员工工作台',
    launchFailedFallback: '拉起排障数字员工失败，请检查任务操作权限与员工授权状态',
    degradedAlertTitle: '已进入工作台预填降级模式',
    degradedAlertDesc: '当前未启用自动会话创建服务，系统已生成脱敏排障证据 Prompt。请复制下方 Prompt 后前往工作台粘贴发起排障。',
    degradedPromptLabel: '脱敏排障证据 Prompt',
    degradedCopyPromptBtn: '复制排障 Prompt',
    degradedPromptCopiedToast: '已复制脱敏排障 Prompt',
    degradedGoWorkbenchBtn: '前往数字员工工作台',
    closeBtn: '关闭',
  },
  en: {
    panelTitle: 'Intelligent Failure Triage & Employee Handoff',
    panelSubtitle: 'Deterministic failure fingerprint, last-success baseline delta, knowledge lookup, and one-click troubleshooting employee handoff',
    refreshBtn: 'Refresh Triage',
    launchBtn: 'Launch Troubleshooting Employee',
    loadErrorTitle: 'Failed to load execution failure triage',
    fingerprintCardTitle: 'Failure Fingerprint & Recurrence',
    exitCodeLabel: (code) => `Exit ${code}`,
    consecutiveFailuresLabel: 'Consecutive Failures',
    consecutiveFailuresValue: (count) => `${count}`,
    stormBadge: 'Failure Streak',
    failures24hLabel: 'Failures (24h)',
    failures24hValue: (count) => `${count}`,
    lastSuccessLabel: 'Last Success',
    noLastSuccess: 'No prior success',
    signatureLineLabel: 'Signature Error Line',
    noSignatureLine: 'No explicit error signature line extracted from execution logs',
    copySignatureBtn: 'Copy Signature',
    copiedBtn: 'Copied',
    copySuccessToast: 'Copied to clipboard',
    copyFailedToast: 'Copy failed. Check clipboard permissions.',
    logTailTitle: (count) => `Sanitized Error Log Tail (${count} lines)`,
    scrubbedBadge: 'Scrubbed',
    copyLogTailBtn: 'Copy Log Tail',
    emptyLogTail: 'No sanitized error log tail lines available for this execution.',
    baselineCardTitle: 'Delta vs Last Successful Execution',
    baselineExecLabel: (shortId) => `Baseline #${shortId}`,
    openDiffBtn: 'Open Full Diff',
    noBaselineTitle: 'No historical successful baseline',
    noBaselineDesc: 'This task has no prior successful execution, so version, executor, and parameter deltas cannot be computed yet.',
    deltaVersionTitle: 'Task / Package Version',
    deltaVersionChanged: 'Version Changed',
    deltaVersionUnchanged: 'Unchanged',
    deltaExecutorTitle: 'Executor Node',
    deltaExecutorChanged: 'Executor Switched',
    deltaExecutorUnchanged: 'Same Executor',
    deltaDurationTitle: 'Duration Delta',
    deltaDurationUnavailable: 'Unavailable',
    deltaDurationSteady: 'No change (0ms)',
    deltaParamsTitle: 'Runtime Param Keys Delta',
    deltaParamsUnchanged: 'No param key changes',
    deltaParamsSummary: (added, removed, changed) => `+${added} / -${removed} / ~${changed}`,
    paramAddedHint: 'Added parameter key',
    paramRemovedHint: 'Removed parameter key',
    paramChangedHint: 'Changed parameter key (values omitted for safety)',
    knowledgeSectionTitle: 'Related Knowledge Base & Historical Postmortems (Top 3)',
    knowledgeSourceKb: 'Knowledge Base',
    knowledgeSourcePostmortem: 'Postmortem',
    knowledgeEmpty: 'No matching enterprise knowledge documents or historical postmortems found.',
    knowledgeOpenHint: 'Open',
    actionsSectionTitle: 'Deterministic Recommended Actions',
    actionsEmpty: 'No deterministic remediation actions generated for this execution.',
    priorityLabels: {
      high: 'High',
      medium: 'Medium',
      low: 'Low',
    },
    actionBtnLabels: {
      rollback_version: 'Inspect / Rollback',
      retry_execution: 'Retry Execution',
      check_executor: 'Check Executor',
      check_credentials: 'Check Credentials',
      view_knowledge: 'View Knowledge',
    },
    categoryNames: {
      oom: 'Out of Memory',
      timeout: 'Timeout',
      permission: 'Permission Denied',
      network: 'Network Error',
      dns: 'DNS Resolution',
      auth: 'Authentication Error',
      syntax: 'Syntax Error',
      runtime: 'Runtime Error',
      unknown: 'Unknown Failure',
    },
    launchModalTitle: 'Launch Troubleshooting Digital Employee',
    launchContextNotice: 'Sanitized failure fingerprint, baseline delta, error log tail, and matched knowledge will be attached automatically.',
    launchEmployeeLabel: 'Authorized Digital Employee',
    launchEmployeePlaceholder: 'Search and select an authorized digital employee',
    launchEmployeeLoading: 'Loading authorized digital employees…',
    launchEmployeeEmptyTitle: 'No authorized digital employees available',
    launchEmployeeEmptyDesc: 'Only published digital employees with an active grant for your account can be launched. Request access from the Workbench first.',
    launchEmployeeEmptyAction: 'Open Workbench',
    launchEmployeeLoadError: 'Failed to load authorized digital employees',
    launchEmployeeRetry: 'Retry',
    launchEmployeeQuota: (remaining) => `${remaining} left today`,
    launchNoteLabel: 'Additional Troubleshooting Note (optional, max 1000 chars)',
    launchNotePlaceholder: 'e.g. Batch size was bumped before this run; please check upstream throttling or memory peaks…',
    launchCancelBtn: 'Cancel',
    launchSubmitBtn: 'Launch Troubleshooting Session',
    launchSuccessToast: 'Troubleshooting session created. Navigating to Workbench…',
    launchFailedFallback: 'Failed to launch troubleshooting employee. Check task write permission and employee grant.',
    degradedAlertTitle: 'Workbench Prefill Degraded Mode',
    degradedAlertDesc: 'Automatic session creation is unavailable in this environment. Copy the sanitized evidence prompt below and open the Workbench to continue troubleshooting.',
    degradedPromptLabel: 'Sanitized Troubleshooting Prompt',
    degradedCopyPromptBtn: 'Copy Launch Prompt',
    degradedPromptCopiedToast: 'Troubleshooting prompt copied',
    degradedGoWorkbenchBtn: 'Go to Workbench',
    closeBtn: 'Close',
  },
};

// ─── 内部展示辅助纯函数（不导出，保持 react-refresh 零告警） ──────────────────

const CATEGORY_BADGE_PREFIX: Record<TriageFailureCategory, string> = {
  oom: 'OOM',
  timeout: 'Timeout',
  permission: 'Permission',
  network: 'Network',
  dns: 'DNS',
  auth: 'Auth',
  syntax: 'Syntax',
  runtime: 'Runtime',
  unknown: 'Unknown',
};

const CATEGORY_DEFAULT_CODE_HINT: Partial<Record<TriageFailureCategory, number>> = {
  auth: 401,
  permission: 403,
};

function formatCategoryBadge(category: TriageFailureCategory, exitCode: number | null): string {
  const prefix = CATEGORY_BADGE_PREFIX[category] ?? 'Unknown';
  if (exitCode !== null && Number.isFinite(exitCode)) {
    return `${prefix} (${exitCode})`;
  }
  const defaultHint = CATEGORY_DEFAULT_CODE_HINT[category];
  if (defaultHint !== undefined) {
    return `${prefix} (${defaultHint})`;
  }
  return prefix;
}

function categoryTagColor(category: TriageFailureCategory): string {
  switch (category) {
    case 'oom':
    case 'auth':
    case 'permission':
    case 'syntax':
      return 'error';
    case 'timeout':
    case 'network':
    case 'dns':
      return 'warning';
    case 'runtime':
      return 'volcano';
    default:
      return 'default';
  }
}

function priorityTagColor(priority: TriageActionPriority): string {
  switch (priority) {
    case 'high':
      return 'error';
    case 'medium':
      return 'warning';
    default:
      return 'processing';
  }
}

function actionKindIcon(kind: TriageSuggestedActionKind): ReactNode {
  switch (kind) {
    case 'rollback_version':
      return <RollbackOutlined />;
    case 'retry_execution':
      return <RedoOutlined />;
    case 'check_executor':
      return <ClusterOutlined />;
    case 'check_credentials':
      return <KeyOutlined />;
    case 'view_knowledge':
      return <ReadOutlined />;
  }
}

function formatSignedDurationDelta(deltaMs: number): string {
  if (deltaMs === 0) return '0ms';
  const sign = deltaMs > 0 ? '+' : '-';
  return `${sign}${formatDurationShort(Math.abs(deltaMs))}`;
}

function shortUuid(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

// ─── 主组件 ──────────────────────────────────────────────────────────────────

export function ExecutionFailureTriagePanel(props: ExecutionFailureTriagePanelProps) {
  // Keep the last report only while refreshing the same execution.
  return <ExecutionFailureTriagePanelContent key={JSON.stringify([props.taskId, props.execId])} {...props} />;
}

function ExecutionFailureTriagePanelContent({
  taskId,
  execId,
  executionStatus,
  onOpenDiff,
  onRetrigger,
  style,
}: ExecutionFailureTriagePanelProps) {
  const { i18n } = useTranslation();
  const lang: Lang = i18n.language?.toLowerCase().startsWith('en') ? 'en' : 'zh';
  const copy = COPY[lang];

  const { token } = theme.useToken();
  const resolvedTheme = useThemeStore(selectResolvedTheme);
  const reducedMotion = useReducedMotion();
  const navigate = useNavigate();
  const raceGuard = useRaceGuard();

  // ── 归因数据加载状态 ──
  const [triage, setTriage] = useState<ExecutionTriageResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<unknown>(null);
  const [copiedField, setCopiedField] = useState<'signature' | 'logTail' | 'launchPrompt' | null>(null);

  // ── 一键拉起排障数字员工 Modal 状态 ──
  const [launchModalOpen, setLaunchModalOpen] = useState<boolean>(false);
  const [employees, setEmployees] = useState<EmployeeDeskItem[]>([]);
  const [employeesLoaded, setEmployeesLoaded] = useState<boolean>(false);
  const [employeesLoading, setEmployeesLoading] = useState<boolean>(false);
  const [employeesError, setEmployeesError] = useState<unknown>(null);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');
  const [extraNote, setExtraNote] = useState<string>('');
  const [launching, setLaunching] = useState<boolean>(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [degradedResult, setDegradedResult] = useState<LaunchTriageEmployeeResponse | null>(null);
  const launchVisitRef = useRef<object | null>(null);

  useLayoutEffect(() => {
    // The keyed panel owns feedback for one visit, not the lifetime of the POST.
    launchVisitRef.current = {};
    return () => { launchVisitRef.current = null; };
  }, []);

  const surfaceTransition = reducedMotion
    ? 'none'
    : 'border-color 150ms ease, background-color 150ms ease';

  const openDeepLink = useCallback(
    (deepLink: string | null | undefined) => {
      if (!deepLink) return;
      const trimmed = deepLink.trim();
      if (!trimmed) return;
      if (trimmed.startsWith('/')) {
        navigate(trimmed);
        return;
      }
      if (/^https?:\/\//i.test(trimmed)) {
        window.open(trimmed, '_blank', 'noopener,noreferrer');
      }
    },
    [navigate],
  );

  const loadTriage = useCallback(
    async (signal?: AbortSignal) => {
      if (!taskId || !execId) return;
      const seq = raceGuard.next();
      setLoading(true);
      setError(null);
      try {
        const res = await executionTriageApi.getTriage(taskId, execId, signal);
        if (!raceGuard.isLatest(seq)) return;
        // 契约漂移/旧夹具可能回 `{items,total}` 而非 triage 结构；缺 fingerprint /
        // recurrence 时视作暂无归因数据，绝不让挂件读 undefined 把执行详情整页打崩。
        const raw = res as Partial<ExecutionTriageResponse> | null;
        if (
          !raw ||
          !raw.fingerprint ||
          typeof raw.fingerprint.failureCategory !== 'string' ||
          !Array.isArray(raw.fingerprint.errorLogTail) ||
          !raw.recurrence ||
          typeof raw.recurrence.consecutiveFailures !== 'number'
        ) {
          setTriage(null);
          return;
        }
        setTriage({
          taskId: raw.taskId ?? taskId,
          executionId: raw.executionId ?? execId,
          status: raw.status ?? '',
          fingerprint: {
            failureCategory: raw.fingerprint.failureCategory,
            exitCode: raw.fingerprint.exitCode ?? null,
            signatureLine: raw.fingerprint.signatureLine ?? null,
            errorLogTail: raw.fingerprint.errorLogTail,
          },
          recurrence: {
            consecutiveFailures: raw.recurrence.consecutiveFailures,
            failuresLast24h: raw.recurrence.failuresLast24h ?? 0,
            lastSuccessAt: raw.recurrence.lastSuccessAt ?? null,
          },
          baselineDiff: raw.baselineDiff ?? {
            lastSuccessExecutionId: null,
            versionChanged: false,
            executorChanged: false,
            paramKeysDelta: { added: [], removed: [], changed: [] },
            durationDeltaMs: null,
          },
          relatedKnowledge: Array.isArray(raw.relatedKnowledge) ? raw.relatedKnowledge : [],
          suggestedActions: Array.isArray(raw.suggestedActions) ? raw.suggestedActions : [],
        });
      } catch (err: unknown) {
        if (isCancel(err) || signal?.aborted) return;
        if (!raceGuard.isLatest(seq)) return;
        setError(err);
      } finally {
        if (raceGuard.isLatest(seq)) {
          setLoading(false);
        }
      }
    },
    [taskId, execId, raceGuard],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadTriage(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadTriage, executionStatus]);

  const loadAuthorizedEmployees = useCallback(async () => {
    setEmployeesLoading(true);
    setEmployeesError(null);
    try {
      const res = await fetchEmployeeDesk({ page: 1, pageSize: 100 });
      const rows = Array.isArray(res?.data) ? res.data : [];
      const sorted = [...rows].sort((a, b) => {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      setEmployees(sorted);
      setEmployeesLoaded(true);
    } catch (err: unknown) {
      setEmployeesError(err);
    } finally {
      setEmployeesLoading(false);
    }
  }, []);

  const handleOpenLaunchModal = useCallback(() => {
    setLaunchModalOpen(true);
    setLaunchError(null);
    setDegradedResult(null);
    setCopiedField(null);
    if (!employeesLoaded && !employeesLoading) {
      void loadAuthorizedEmployees();
    }
  }, [employeesLoaded, employeesLoading, loadAuthorizedEmployees]);

  const handleCloseLaunchModal = useCallback(() => {
    if (launching) return;
    setLaunchModalOpen(false);
    setLaunchError(null);
    setDegradedResult(null);
  }, [launching]);

  const handleCopy = useCallback(
    async (
      text: string,
      field: 'signature' | 'logTail' | 'launchPrompt',
      successToast?: string,
    ) => {
      const ok = await copyText(text);
      if (ok) {
        setCopiedField(field);
        message.success(successToast ?? copy.copySuccessToast);
      } else {
        message.error(copy.copyFailedToast);
      }
    },
    [copy.copyFailedToast, copy.copySuccessToast],
  );

  const handleLaunchSubmit = useCallback(async () => {
    const visit = launchVisitRef.current;
    if (!selectedEmployeeId || !visit) return;
    setLaunching(true);
    setLaunchError(null);
    try {
      const trimmedNote = extraNote.trim();
      const payload: LaunchTriageEmployeePayload = {
        employeeId: selectedEmployeeId,
        ...(trimmedNote ? { extraNote: trimmedNote } : {}),
      };
      const result = await executionTriageApi.launchEmployee(taskId, execId, payload);
      if (launchVisitRef.current !== visit) return;
      if (result.degraded) {
        setDegradedResult(result);
        return;
      }
      message.success(copy.launchSuccessToast);
      setLaunchModalOpen(false);
      setExtraNote('');
      navigate(result.workbenchUrl);
    } catch (err: unknown) {
      if (launchVisitRef.current === visit) setLaunchError(getErrMsg(err, copy.launchFailedFallback));
    } finally {
      if (launchVisitRef.current === visit) setLaunching(false);
    }
  }, [
    copy.launchFailedFallback,
    copy.launchSuccessToast,
    execId,
    extraNote,
    navigate,
    selectedEmployeeId,
    taskId,
  ]);

  const handleActionClick = useCallback(
    (action: ExecutionTriageSuggestedAction) => {
      if (action.kind === 'retry_execution' && onRetrigger) {
        onRetrigger();
        return;
      }
      openDeepLink(action.deepLink);
    },
    [onRetrigger, openDeepLink],
  );

  const handleKnowledgeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, deepLink: string) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openDeepLink(deepLink);
      }
    },
    [openDeepLink],
  );

  const employeeOptions = useMemo(
    () =>
      employees.map((item) => {
        const displayLabel = item.title ? `${item.name} · ${item.title}` : item.name;
        return {
          value: item.employeeId,
          label: displayLabel,
          employee: item,
        };
      }),
    [employees],
  );

  const logColors = LOG_PANEL_COLORS[resolvedTheme];
  const dangerTextColor = SEMANTIC_TEXT.danger[resolvedTheme];
  const warningTextColor = SEMANTIC_TEXT.warning[resolvedTheme];
  const successTextColor = SEMANTIC_TEXT.success[resolvedTheme];
  const infoTextColor = SEMANTIC_TEXT.info[resolvedTheme];

  // 防御：归因面板是执行详情页的挂件，旧后端/自定义夹具可能暂缺 baselineDiff；
  // 用空基线兜底，避免渲染期读 undefined 字段把整张执行详情页打成错误页。
  const baselineDiff: ExecutionTriageBaselineDiff = triage?.baselineDiff ?? {
    lastSuccessExecutionId: null,
    versionChanged: false,
    executorChanged: false,
    paramKeysDelta: { added: [], removed: [], changed: [] },
    durationDeltaMs: null,
  };
  const paramKeysDelta = baselineDiff.paramKeysDelta;
  const totalParamChanges = paramKeysDelta
    ? paramKeysDelta.added.length + paramKeysDelta.removed.length + paramKeysDelta.changed.length
    : 0;
  const topKnowledge = useMemo(
    () => (triage?.relatedKnowledge ?? []).slice(0, 3),
    [triage?.relatedKnowledge],
  );

  const sectionBoxStyle: CSSProperties = {
    padding: '14px 16px',
    borderRadius: token.borderRadiusLG,
    border: `1px solid ${token.colorBorderSecondary}`,
    backgroundColor: token.colorBgContainer,
  };

  const metricTileStyle: CSSProperties = {
    padding: '10px 12px',
    borderRadius: token.borderRadius,
    border: `1px solid ${token.colorBorderSecondary}`,
    backgroundColor: token.colorFillAlter,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
  };

  return (
    <>
      <Card
        data-testid="execution-failure-triage-panel"
        style={{
          marginBottom: 16,
          borderColor: triage ? token.colorErrorBorder : token.colorBorderSecondary,
          ...style,
        }}
        styles={{
          header: {
            borderBottomColor: token.colorBorderSecondary,
          },
          body: {
            padding: 16,
          },
        }}
        title={
          <Space size={8} wrap>
            <BugOutlined style={{ color: dangerTextColor }} />
            <span>{copy.panelTitle}</span>
            {triage && (
              <Tag
                color={categoryTagColor(triage.fingerprint.failureCategory)}
                data-testid="triage-header-category-tag"
                style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}
              >
                {formatCategoryBadge(
                  triage.fingerprint.failureCategory,
                  triage.fingerprint.exitCode,
                )}
              </Tag>
            )}
          </Space>
        }
        extra={
          <Space size={8} wrap>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              data-testid="triage-refresh-btn"
              onClick={() => void loadTriage()}
            >
              {copy.refreshBtn}
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<RobotOutlined />}
              disabled={loading && !triage}
              data-testid="triage-launch-employee-btn"
              onClick={handleOpenLaunchModal}
            >
              {copy.launchBtn}
            </Button>
          </Space>
        }
      >
        <div style={{ marginBottom: 12 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.panelSubtitle}
          </Text>
        </div>

        {!loading && error ? (
          <div data-testid="triage-error-state">
            <StateError
              error={error}
              title={copy.loadErrorTitle}
              onRetry={() => void loadTriage()}
            />
          </div>
        ) : null}

        {loading && !triage ? (
          <div data-testid="triage-loading-skeleton">
            <Skeleton active paragraph={{ rows: 5 }} />
          </div>
        ) : triage ? (
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            {/* ── 1. 顶部故障指纹卡 ── */}
            <div data-testid="triage-fingerprint-card" style={sectionBoxStyle}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  marginBottom: 12,
                }}
              >
                <Space size={8} wrap>
                  <FireOutlined style={{ color: dangerTextColor }} />
                  <Text strong>{copy.fingerprintCardTitle}</Text>
                  <Tag
                    color={categoryTagColor(triage.fingerprint.failureCategory)}
                    data-testid="triage-category-tag"
                    style={{ fontFamily: FONT_STACKS.mono, fontWeight: 600, marginInlineEnd: 0 }}
                  >
                    {formatCategoryBadge(
                      triage.fingerprint.failureCategory,
                      triage.fingerprint.exitCode,
                    )}
                  </Tag>
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {copy.categoryNames[triage.fingerprint.failureCategory]}
                  </Tag>
                  {triage.fingerprint.exitCode !== null && (
                    <Tag
                      data-testid="triage-exit-code-tag"
                      style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}
                    >
                      {copy.exitCodeLabel(triage.fingerprint.exitCode)}
                    </Tag>
                  )}
                </Space>

                {triage.recurrence.consecutiveFailures >= 3 && (
                  <Tag
                    color="error"
                    icon={<WarningOutlined />}
                    data-testid="triage-storm-badge"
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.stormBadge}
                  </Tag>
                )}
              </div>

              {/* 复发频次指标条 */}
              <div
                data-testid="triage-recurrence-stats"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                  gap: 10,
                  marginBottom: 12,
                }}
              >
                <div style={metricTileStyle} data-testid="triage-consecutive-failures">
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.consecutiveFailuresLabel}
                  </Text>
                  <Text
                    strong
                    style={{
                      fontSize: 16,
                      color:
                        triage.recurrence.consecutiveFailures >= 3
                          ? dangerTextColor
                          : triage.recurrence.consecutiveFailures >= 2
                            ? warningTextColor
                            : token.colorText,
                    }}
                  >
                    {copy.consecutiveFailuresValue(triage.recurrence.consecutiveFailures)}
                  </Text>
                </div>

                <div style={metricTileStyle} data-testid="triage-failures-24h">
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.failures24hLabel}
                  </Text>
                  <Text
                    strong
                    style={{
                      fontSize: 16,
                      color:
                        triage.recurrence.failuresLast24h >= 5
                          ? dangerTextColor
                          : token.colorText,
                    }}
                  >
                    {copy.failures24hValue(triage.recurrence.failuresLast24h)}
                  </Text>
                </div>

                <div style={metricTileStyle} data-testid="triage-last-success">
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.lastSuccessLabel}
                  </Text>
                  {triage.recurrence.lastSuccessAt ? (
                    <Tooltip title={formatDateTime(triage.recurrence.lastSuccessAt)}>
                      <Space size={6} style={{ minWidth: 0 }}>
                        <ClockCircleOutlined style={{ color: token.colorTextSecondary, flexShrink: 0 }} />
                        <Text strong ellipsis style={{ fontSize: 13 }}>
                          {formatDateTime(triage.recurrence.lastSuccessAt)}
                        </Text>
                      </Space>
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        {formatRelativeTime(triage.recurrence.lastSuccessAt)}
                      </Text>
                    </Tooltip>
                  ) : (
                    <Text type="secondary" style={{ fontSize: 13 }}>
                      {copy.noLastSuccess}
                    </Text>
                  )}
                </div>
              </div>

              {/* 特征错误行 */}
              <div
                data-testid="triage-signature-line"
                style={{
                  padding: '10px 12px',
                  borderRadius: token.borderRadius,
                  border: `1px solid ${triage.fingerprint.signatureLine ? token.colorErrorBorder : token.colorBorderSecondary}`,
                  backgroundColor: triage.fingerprint.signatureLine
                    ? token.colorErrorBg
                    : token.colorFillAlter,
                  marginBottom: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginBottom: 4,
                  }}
                >
                  <Text strong style={{ fontSize: 12, color: token.colorTextSecondary }}>
                    {copy.signatureLineLabel}
                  </Text>
                  {triage.fingerprint.signatureLine && (
                    <Button
                      type="text"
                      size="small"
                      icon={copiedField === 'signature' ? <CheckOutlined /> : <CopyOutlined />}
                      data-testid="triage-copy-signature-btn"
                      onClick={() =>
                        void handleCopy(triage.fingerprint.signatureLine ?? '', 'signature')
                      }
                    >
                      {copiedField === 'signature' ? copy.copiedBtn : copy.copySignatureBtn}
                    </Button>
                  )}
                </div>
                {triage.fingerprint.signatureLine ? (
                  <div
                    style={{
                      fontFamily: FONT_STACKS.mono,
                      fontSize: 12,
                      lineHeight: 1.6,
                      color: dangerTextColor,
                      wordBreak: 'break-word',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {triage.fingerprint.signatureLine}
                  </div>
                ) : (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.noSignatureLine}
                  </Text>
                )}
              </div>

              {/* 可折叠脱敏错误日志尾 */}
              <Collapse
                size="small"
                data-testid="triage-log-tail-collapse"
                items={[
                  {
                    key: 'error-log-tail',
                    label: (
                      <Space size={8} wrap>
                        <Text strong style={{ fontSize: 13 }}>
                          {copy.logTailTitle(triage.fingerprint.errorLogTail.length)}
                        </Text>
                        <Tag
                          color="success"
                          icon={<SafetyCertificateOutlined />}
                          style={{ marginInlineEnd: 0, fontSize: 11 }}
                        >
                          {copy.scrubbedBadge}
                        </Tag>
                      </Space>
                    ),
                    extra:
                      triage.fingerprint.errorLogTail.length > 0 ? (
                        <Button
                          type="text"
                          size="small"
                          icon={copiedField === 'logTail' ? <CheckOutlined /> : <CopyOutlined />}
                          data-testid="triage-copy-log-tail-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCopy(triage.fingerprint.errorLogTail.join('\n'), 'logTail');
                          }}
                        >
                          {copiedField === 'logTail' ? copy.copiedBtn : copy.copyLogTailBtn}
                        </Button>
                      ) : undefined,
                    children:
                      triage.fingerprint.errorLogTail.length === 0 ? (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.emptyLogTail}
                        </Text>
                      ) : (
                        <pre
                          data-testid="triage-log-tail-content"
                          style={{
                            margin: 0,
                            padding: '10px 12px',
                            borderRadius: token.borderRadius,
                            backgroundColor: logColors.bg,
                            color: logColors.text,
                            border: `1px solid ${token.colorBorderSecondary}`,
                            fontFamily: FONT_STACKS.mono,
                            fontSize: 12,
                            lineHeight: 1.6,
                            maxHeight: 260,
                            overflow: 'auto',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          {triage.fingerprint.errorLogTail
                            .map((line, idx) => `${String(idx + 1).padStart(2, ' ')} | ${line}`)
                            .join('\n')}
                        </pre>
                      ),
                  },
                ]}
              />
            </div>

            {/* ── 2. 与上次成功执行基线增量卡 ── */}
            <div data-testid="triage-baseline-card" style={sectionBoxStyle}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  marginBottom: 12,
                }}
              >
                <Space size={8} wrap>
                  <SwapOutlined style={{ color: infoTextColor }} />
                  <Text strong>{copy.baselineCardTitle}</Text>
                  {baselineDiff.lastSuccessExecutionId && (
                    <Tooltip title={baselineDiff.lastSuccessExecutionId}>
                      <Tag
                        data-testid="triage-baseline-id-tag"
                        style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}
                      >
                        {copy.baselineExecLabel(
                          shortUuid(baselineDiff.lastSuccessExecutionId),
                        )}
                      </Tag>
                    </Tooltip>
                  )}
                </Space>

                {onOpenDiff && (
                  <Button
                    size="small"
                    icon={<DiffOutlined />}
                    data-testid="triage-open-diff-btn"
                    onClick={() => onOpenDiff(baselineDiff.lastSuccessExecutionId)}
                  >
                    {copy.openDiffBtn}
                  </Button>
                )}
              </div>

              {!baselineDiff.lastSuccessExecutionId ? (
                <Alert
                  type="info"
                  showIcon
                  data-testid="triage-no-baseline-alert"
                  title={copy.noBaselineTitle}
                  description={copy.noBaselineDesc}
                />
              ) : (
                <>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                      gap: 10,
                    }}
                  >
                    {/* 版本是否变更 */}
                    <div style={metricTileStyle} data-testid="triage-delta-version">
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.deltaVersionTitle}
                      </Text>
                      <Tag
                        color={baselineDiff.versionChanged ? 'warning' : 'success'}
                        icon={
                          baselineDiff.versionChanged ? (
                            <ExclamationCircleOutlined />
                          ) : (
                            <CheckCircleOutlined />
                          )
                        }
                        style={{ width: 'fit-content', marginInlineEnd: 0 }}
                      >
                        {baselineDiff.versionChanged
                          ? copy.deltaVersionChanged
                          : copy.deltaVersionUnchanged}
                      </Tag>
                    </div>

                    {/* 执行器是否切换 */}
                    <div style={metricTileStyle} data-testid="triage-delta-executor">
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.deltaExecutorTitle}
                      </Text>
                      <Tag
                        color={baselineDiff.executorChanged ? 'warning' : 'default'}
                        icon={
                          baselineDiff.executorChanged ? (
                            <ClusterOutlined />
                          ) : (
                            <CheckCircleOutlined />
                          )
                        }
                        style={{ width: 'fit-content', marginInlineEnd: 0 }}
                      >
                        {baselineDiff.executorChanged
                          ? copy.deltaExecutorChanged
                          : copy.deltaExecutorUnchanged}
                      </Tag>
                    </div>

                    {/* 耗时增量 */}
                    <div style={metricTileStyle} data-testid="triage-delta-duration">
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.deltaDurationTitle}
                      </Text>
                      {baselineDiff.durationDeltaMs === null ? (
                        <Text type="secondary" style={{ fontSize: 13 }}>
                          {copy.deltaDurationUnavailable}
                        </Text>
                      ) : baselineDiff.durationDeltaMs === 0 ? (
                        <Text style={{ fontSize: 13 }}>{copy.deltaDurationSteady}</Text>
                      ) : (
                        <Text
                          strong
                          style={{
                            fontFamily: FONT_STACKS.mono,
                            fontSize: 14,
                            color:
                              baselineDiff.durationDeltaMs > 0
                                ? warningTextColor
                                : successTextColor,
                          }}
                        >
                          {formatSignedDurationDelta(baselineDiff.durationDeltaMs)}
                        </Text>
                      )}
                    </div>

                    {/* 参数键增删改摘要 */}
                    <div style={metricTileStyle} data-testid="triage-delta-params">
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.deltaParamsTitle}
                      </Text>
                      {totalParamChanges === 0 ? (
                        <Text type="secondary" style={{ fontSize: 13 }}>
                          {copy.deltaParamsUnchanged}
                        </Text>
                      ) : (
                        <Text strong style={{ fontSize: 13, fontFamily: FONT_STACKS.mono }}>
                          {copy.deltaParamsSummary(
                            baselineDiff.paramKeysDelta.added.length,
                            baselineDiff.paramKeysDelta.removed.length,
                            baselineDiff.paramKeysDelta.changed.length,
                          )}
                        </Text>
                      )}
                    </div>
                  </div>

                  {/* 参数键明细芯片（仅键名，不回显敏感值） */}
                  {totalParamChanges > 0 && (
                    <div
                      data-testid="triage-param-keys-list"
                      style={{
                        marginTop: 10,
                        paddingTop: 10,
                        borderTop: `1px dashed ${token.colorBorderSecondary}`,
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 6,
                      }}
                    >
                      <TagsOutlined style={{ color: token.colorTextSecondary }} />
                      {baselineDiff.paramKeysDelta.added.map((k) => (
                        <Tooltip key={`add-${k}`} title={copy.paramAddedHint}>
                          <Tag
                            color="success"
                            data-testid="triage-param-added"
                            style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}
                          >
                            +{k}
                          </Tag>
                        </Tooltip>
                      ))}
                      {baselineDiff.paramKeysDelta.removed.map((k) => (
                        <Tooltip key={`rem-${k}`} title={copy.paramRemovedHint}>
                          <Tag
                            color="error"
                            data-testid="triage-param-removed"
                            style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}
                          >
                            -{k}
                          </Tag>
                        </Tooltip>
                      ))}
                      {baselineDiff.paramKeysDelta.changed.map((k) => (
                        <Tooltip key={`chg-${k}`} title={copy.paramChangedHint}>
                          <Tag
                            color="warning"
                            data-testid="triage-param-changed"
                            style={{ fontFamily: FONT_STACKS.mono, marginInlineEnd: 0 }}
                          >
                            ~{k}
                          </Tag>
                        </Tooltip>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* ── 3. 关联企业知识库与历史故障复盘 Top-3 ── */}
            <div data-testid="triage-knowledge-section" style={sectionBoxStyle}>
              <Space size={8} style={{ marginBottom: 10 }}>
                <BookOutlined style={{ color: infoTextColor }} />
                <Text strong>{copy.knowledgeSectionTitle}</Text>
                <Badge
                  count={topKnowledge.length}
                  showZero
                  color={topKnowledge.length > 0 ? token.colorPrimary : token.colorTextQuaternary}
                />
              </Space>

              {topKnowledge.length === 0 ? (
                <Text type="secondary" data-testid="triage-knowledge-empty" style={{ fontSize: 13 }}>
                  {copy.knowledgeEmpty}
                </Text>
              ) : (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: 10,
                  }}
                >
                  {topKnowledge.map((item, idx) => {
                    const isPostmortem = item.source === 'postmortem';
                    return (
                      <div
                        key={`${item.source}-${item.id}`}
                        role="button"
                        tabIndex={0}
                        data-testid={`triage-knowledge-item-${idx}`}
                        onClick={() => openDeepLink(item.deepLink)}
                        onKeyDown={(e) => handleKnowledgeKeyDown(e, item.deepLink)}
                        style={{
                          padding: '12px 14px',
                          borderRadius: token.borderRadius,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          backgroundColor: token.colorFillAlter,
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: 8,
                          transition: surfaceTransition,
                        }}
                      >
                        <div>
                          <Space size={6} style={{ marginBottom: 6 }}>
                            <Tag
                              color={isPostmortem ? 'purple' : 'blue'}
                              icon={isPostmortem ? <FileSearchOutlined /> : <BookOutlined />}
                              style={{ marginInlineEnd: 0 }}
                            >
                              {isPostmortem
                                ? copy.knowledgeSourcePostmortem
                                : copy.knowledgeSourceKb}
                            </Tag>
                          </Space>
                          <div
                            style={{
                              fontWeight: 600,
                              fontSize: 13,
                              color: token.colorText,
                              marginBottom: 4,
                              wordBreak: 'break-word',
                            }}
                          >
                            {item.title}
                          </div>
                          <Paragraph
                            type="secondary"
                            ellipsis={{ rows: 3 }}
                            style={{ fontSize: 12, marginBottom: 0, lineHeight: 1.5 }}
                          >
                            {item.snippet}
                          </Paragraph>
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'flex-end',
                            gap: 4,
                            fontSize: 12,
                            color: SEMANTIC_TEXT.link[resolvedTheme],
                          }}
                        >
                          <span>{copy.knowledgeOpenHint}</span>
                          <ArrowRightOutlined style={{ fontSize: 11 }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* ── 4. 确定性行动建议按钮条 ── */}
            <div data-testid="triage-actions-section" style={sectionBoxStyle}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  marginBottom: 10,
                }}
              >
                <Space size={8}>
                  <ThunderboltOutlined style={{ color: warningTextColor }} />
                  <Text strong>{copy.actionsSectionTitle}</Text>
                </Space>
                <Button
                  type="primary"
                  size="small"
                  icon={<RobotOutlined />}
                  data-testid="triage-actions-launch-btn"
                  onClick={handleOpenLaunchModal}
                >
                  {copy.launchBtn}
                </Button>
              </div>

              {triage.suggestedActions.length === 0 ? (
                <Text type="secondary" style={{ fontSize: 13 }}>
                  {copy.actionsEmpty}
                </Text>
              ) : (
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                  {triage.suggestedActions.map((action, idx) => {
                    const actionable =
                      (action.kind === 'retry_execution' && Boolean(onRetrigger)) ||
                      Boolean(action.deepLink);
                    return (
                      <div
                        key={`${action.kind}-${idx}`}
                        data-testid={`triage-action-row-${action.kind}`}
                        style={{
                          padding: '10px 12px',
                          borderRadius: token.borderRadius,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          backgroundColor: token.colorFillAlter,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 10,
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 200 }}>
                          <Space size={8} wrap style={{ marginBottom: 4 }}>
                            <Tag
                              color={priorityTagColor(action.priority)}
                              style={{ marginInlineEnd: 0 }}
                            >
                              {copy.priorityLabels[action.priority]}
                            </Tag>
                            <Text strong style={{ fontSize: 13 }}>
                              {action.title}
                            </Text>
                          </Space>
                          <div
                            style={{
                              fontSize: 12,
                              color: token.colorTextSecondary,
                              lineHeight: 1.5,
                              wordBreak: 'break-word',
                            }}
                          >
                            {action.description}
                          </div>
                        </div>
                        <Button
                          size="small"
                          icon={actionKindIcon(action.kind)}
                          disabled={!actionable}
                          data-testid={`triage-action-btn-${action.kind}`}
                          onClick={() => handleActionClick(action)}
                        >
                          {copy.actionBtnLabels[action.kind]}
                        </Button>
                      </div>
                    );
                  })}
                </Space>
              )}
            </div>
          </Space>
        ) : null}
      </Card>

      {/* ── 一键拉起排障数字员工弹窗 ── */}
      <Modal
        open={launchModalOpen}
        onCancel={handleCloseLaunchModal}
        title={
          <Space size={8}>
            <RobotOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.launchModalTitle}</span>
          </Space>
        }
        width={600}
        destroyOnHidden={false}
        footer={
          degradedResult ? (
            <Space size={8} wrap>
              <Button
                icon={copiedField === 'launchPrompt' ? <CheckOutlined /> : <CopyOutlined />}
                data-testid="triage-copy-launch-prompt-btn"
                onClick={() =>
                  void handleCopy(
                    degradedResult.launchPrompt,
                    'launchPrompt',
                    copy.degradedPromptCopiedToast,
                  )
                }
              >
                {copiedField === 'launchPrompt'
                  ? copy.copiedBtn
                  : copy.degradedCopyPromptBtn}
              </Button>
              <Button
                type="primary"
                icon={<ArrowRightOutlined />}
                data-testid="triage-goto-workbench-btn"
                onClick={() => {
                  const targetUrl = degradedResult.workbenchUrl;
                  setLaunchModalOpen(false);
                  setDegradedResult(null);
                  navigate(targetUrl);
                }}
              >
                {copy.degradedGoWorkbenchBtn}
              </Button>
              <Button onClick={handleCloseLaunchModal}>{copy.closeBtn}</Button>
            </Space>
          ) : (
            <Space size={8}>
              <Button disabled={launching} onClick={handleCloseLaunchModal}>
                {copy.launchCancelBtn}
              </Button>
              <Button
                type="primary"
                icon={<RobotOutlined />}
                loading={launching}
                disabled={!selectedEmployeeId || launching}
                data-testid="triage-launch-submit-btn"
                onClick={() => void handleLaunchSubmit()}
              >
                {copy.launchSubmitBtn}
              </Button>
            </Space>
          )
        }
      >
        <div data-testid="triage-launch-modal">
          {degradedResult ? (
            <Space
              orientation="vertical"
              size={12}
              style={{ width: '100%' }}
              data-testid="triage-launch-degraded-box"
            >
              <Alert
                type="warning"
                showIcon
                title={copy.degradedAlertTitle}
                description={copy.degradedAlertDesc}
              />
              <div>
                <Text strong style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>
                  {copy.degradedPromptLabel}
                </Text>
                <pre
                  data-testid="triage-launch-prompt-preview"
                  style={{
                    margin: 0,
                    padding: '10px 12px',
                    borderRadius: token.borderRadius,
                    backgroundColor: logColors.bg,
                    color: logColors.text,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 12,
                    lineHeight: 1.6,
                    maxHeight: 280,
                    overflow: 'auto',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {degradedResult.launchPrompt}
                </pre>
              </div>
            </Space>
          ) : (
            <Space orientation="vertical" size={14} style={{ width: '100%' }}>
              <Alert
                type="info"
                showIcon
                icon={<SafetyCertificateOutlined />}
                title={
                  triage
                    ? `${formatCategoryBadge(
                        triage.fingerprint.failureCategory,
                        triage.fingerprint.exitCode,
                      )} · ${copy.categoryNames[triage.fingerprint.failureCategory]}`
                    : copy.launchModalTitle
                }
                description={copy.launchContextNotice}
              />

              {launchError && (
                <Alert
                  type="error"
                  showIcon
                  data-testid="triage-launch-error"
                  title={launchError}
                />
              )}

              <div>
                <Text strong style={{ display: 'block', marginBottom: 6 }}>
                  {copy.launchEmployeeLabel}
                </Text>
                {employeesError ? (
                  <Alert
                    type="warning"
                    showIcon
                    data-testid="triage-employee-load-error"
                    title={copy.launchEmployeeLoadError}
                    description={getErrMsg(employeesError, copy.launchEmployeeLoadError)}
                    action={
                      <Button
                        size="small"
                        onClick={() => void loadAuthorizedEmployees()}
                      >
                        {copy.launchEmployeeRetry}
                      </Button>
                    }
                  />
                ) : employeesLoaded && employees.length === 0 ? (
                  <Alert
                    type="warning"
                    showIcon
                    data-testid="triage-employee-empty"
                    title={copy.launchEmployeeEmptyTitle}
                    description={copy.launchEmployeeEmptyDesc}
                    action={
                      <Button
                        size="small"
                        onClick={() => {
                          setLaunchModalOpen(false);
                          navigate('/workbench');
                        }}
                      >
                        {copy.launchEmployeeEmptyAction}
                      </Button>
                    }
                  />
                ) : (
                  <Select<string>
                    style={{ width: '100%' }}
                    showSearch
                    allowClear
                    loading={employeesLoading}
                    value={selectedEmployeeId || undefined}
                    onChange={(val) => {
                      setSelectedEmployeeId(val ?? '');
                      setLaunchError(null);
                    }}
                    placeholder={copy.launchEmployeePlaceholder}
                    aria-label={copy.launchEmployeeLabel}
                    data-testid="triage-employee-select"
                    optionFilterProp="label"
                    notFoundContent={
                      employeesLoading ? copy.launchEmployeeLoading : copy.launchEmployeeEmptyTitle
                    }
                    options={employeeOptions}
                    optionRender={(opt) => {
                      const emp = opt.data.employee;
                      return (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {opt.label}
                          </span>
                          {emp.remainingDailyRuns !== null && emp.remainingDailyRuns !== undefined && (
                            <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                              {copy.launchEmployeeQuota(emp.remainingDailyRuns)}
                            </Tag>
                          )}
                        </div>
                      );
                    }}
                  />
                )}
              </div>

              <div>
                <Text strong style={{ display: 'block', marginBottom: 6 }}>
                  {copy.launchNoteLabel}
                </Text>
                <Input.TextArea
                  rows={3}
                  maxLength={1000}
                  showCount
                  value={extraNote}
                  onChange={(e) => setExtraNote(e.target.value)}
                  placeholder={copy.launchNotePlaceholder}
                  aria-label={copy.launchNoteLabel}
                  data-testid="triage-extra-note-input"
                />
              </div>
            </Space>
          )}
        </div>
      </Modal>
    </>
  );
}

export default ExecutionFailureTriagePanel;
