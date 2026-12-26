import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
  Avatar,
  Button,
  Card,
  Col,
  Progress,
  Row,
  Segmented,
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
  AuditOutlined,
  BulbOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CrownOutlined,
  DollarOutlined,
  FileDoneOutlined,
  ReloadOutlined,
  RiseOutlined,
  RobotOutlined,
  ToolOutlined,
  TrophyOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { getEmployeeRoiScorecard } from '../../api/employeeRoi';
import { AnimatedNumber } from '../../components/ux/AnimatedNumber';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import {
  DARK_TOKENS,
  FONT_STACKS,
  LIGHT_TOKENS,
  SEMANTIC_COLORS,
  SEMANTIC_TEXT,
} from '../../theme/tokens';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { formatDateTime } from '../../utils/timeFormat';
import { formatMicroUsd } from '../cost-attribution/costAttributionFormat';

const { Text, Title } = Typography;

// ─── 契约类型（单源定义，由 src/api/employeeRoi.ts 经 export type 重导出） ───

/** 可选统计回看窗口（天）。 */
const EMPLOYEE_ROI_WINDOW_OPTIONS = [7, 30, 90] as const;
export type EmployeeRoiWindowDays =
  (typeof EMPLOYEE_ROI_WINDOW_OPTIONS)[number];

/** 数字员工 ROI 效能评级。 */
export type EmployeeRoiTier = 'S' | 'A' | 'B' | 'needs_tuning';

/** 前端评级过滤胶囊枚举。 */
export type EmployeeRoiFilterTier = 'all' | EmployeeRoiTier;

/** 榜单排序维度。 */
export type EmployeeRoiSortKey =
  | 'tier'
  | 'hours_saved'
  | 'deliverables'
  | 'approval_rate'
  | 'ai_cost';

/** `GET /api/employees/analytics/roi-scorecard` 查询参数。 */
export interface EmployeeRoiScorecardQuery {
  days?: EmployeeRoiWindowDays | number;
  projectId?: string;
}

/** 结构化调优建议条目（兼容中英双语字段与纯文本）。 */
export interface EmployeeRoiTuningAdvice {
  code?: string;
  severity?: 'high' | 'medium' | 'low' | 'info' | string;
  titleZh?: string;
  titleEn?: string;
  messageZh?: string;
  messageEn?: string;
  suggestionZh?: string;
  suggestionEn?: string;
  actionZh?: string;
  actionEn?: string;
  text?: string;
  actionRoute?: string;
}

/** 顶部汇总 KPI 对象（兼容汇总子对象与平铺顶层字段两种响应形态）。 */
export interface EmployeeRoiSummary {
  totalEstimatedHoursSaved?: number;
  estimatedHoursSaved?: number;
  totalSavedHours?: number;
  totalDeliverables?: number;
  totalArtifactsProduced?: number;
  totalArtifacts?: number;
  totalAiCostMicroUsd?: string | number;
  totalCostMicroUsd?: string | number;
  totalAiCostUsd?: number;
  totalCostUsd?: number;
  activeEmployees?: number;
  totalEmployees?: number;
  totalRuns?: number;
  totalSessions?: number;
  avgSuccessRatePct?: number;
  avgApprovalInterventionRatePct?: number;
  avgApprovalRatePct?: number;
}

/** 单个数字员工 ROI 记分卡条目。 */
export interface EmployeeRoiEntry {
  employeeId: string;
  /** 兼容可选 ID 别名。 */
  id?: string;
  employeeName: string;
  /** 兼容可选名称别名。 */
  name?: string;
  title?: string | null;
  avatar?: string | null;
  /** 岗位职级（如 L1 / L2），或兼容后端把 ROI 评级放在 grade 字段。 */
  grade?: string | null;
  /** ROI 效能评级（S / A / B / needs_tuning / Needs Tuning）。 */
  roiTier?: EmployeeRoiTier | string;
  /** 兼容可选评级别名。 */
  roiGrade?: EmployeeRoiTier | string;
  efficiencyGrade?: EmployeeRoiTier | string;
  tier?: EmployeeRoiTier | string;
  band?: EmployeeRoiTier | string;
  rating?: EmployeeRoiTier | string;
  rank?: number;
  /** 综合 ROI 评分（0–100，可选）。 */
  roiScore?: number;
  score?: number;
  /** 窗口内执行 / 会话次数。 */
  totalRuns?: number;
  totalSessions?: number;
  sessionsCount?: number;
  succeededRuns?: number;
  completedRuns?: number;
  failedRuns?: number;
  /** 执行成功率（*Pct 为 0–100，无 Pct 后缀兼容 0–1 比例或 0–100）。 */
  successRatePct?: number;
  successRate?: number;
  /** 审批介入率（*Pct 为 0–100，无 Pct 后缀兼容 0–1 比例或 0–100）。 */
  approvalInterventionRatePct?: number;
  approvalRatePct?: number;
  approvalInterventionRate?: number;
  approvalRate?: number;
  approvalCount?: number;
  /** 估算节省工时（小时）。 */
  estimatedHoursSaved?: number;
  savedHours?: number;
  hoursSaved?: number;
  /** 产出交付物数量（文档 / 报告 / 制品）。 */
  deliverablesCount?: number;
  artifactsCount?: number;
  deliverables?: number;
  /** 窗口内 AI 模型成本（微美元整数串/数，或 USD 浮点数）。 */
  aiCostMicroUsd?: string | number | null;
  costMicroUsd?: string | number | null;
  totalCostMicroUsd?: string | number | null;
  aiCostUsd?: number | null;
  costUsd?: number | null;
  /** 调优建议（中英双语文本或结构化列表）。 */
  tuningAdviceZh?: string | null;
  tuningAdviceEn?: string | null;
  tuningSuggestionZh?: string | null;
  tuningSuggestionEn?: string | null;
  tuningHintZh?: string | null;
  tuningHintEn?: string | null;
  adviceZh?: string | null;
  adviceEn?: string | null;
  tuningAdvice?:
    | string
    | EmployeeRoiTuningAdvice
    | EmployeeRoiTuningAdvice[]
    | null;
  tuningTips?: Array<string | EmployeeRoiTuningAdvice> | null;
  recommendations?: Array<string | EmployeeRoiTuningAdvice> | null;
  /** 员工详情跳转路由（缺省自动落回 `/employees/:employeeId`）。 */
  detailRoute?: string | null;
  lastActiveAt?: string | null;
}

/** `GET /api/employees/analytics/roi-scorecard` 响应契约。 */
export interface EmployeeRoiScorecardResponse {
  generatedAt?: string;
  windowDays?: number;
  days?: number;
  summary?: EmployeeRoiSummary;
  totalEstimatedHoursSaved?: number;
  estimatedHoursSaved?: number;
  totalSavedHours?: number;
  totalDeliverables?: number;
  totalArtifactsProduced?: number;
  totalArtifacts?: number;
  totalAiCostMicroUsd?: string | number;
  totalCostMicroUsd?: string | number;
  totalAiCostUsd?: number;
  totalCostUsd?: number;
  activeEmployees?: number;
  totalEmployees?: number;
  totalRuns?: number;
  totalSessions?: number;
  avgSuccessRatePct?: number;
  avgApprovalInterventionRatePct?: number;
  /** 员工 ROI 榜单（兼容 employees / items / leaderboard / rankings / rows 键名）。 */
  employees?: EmployeeRoiEntry[];
  items?: EmployeeRoiEntry[];
  leaderboard?: EmployeeRoiEntry[];
  rankings?: EmployeeRoiEntry[];
  rows?: EmployeeRoiEntry[];
  degradedSections?: string[];
}

export interface EmployeeRoiScorecardPanelProps {
  /** 默认统计回看窗口（默认 30 天）。 */
  initialDays?: EmployeeRoiWindowDays;
  /** 可选项目范围过滤。 */
  projectId?: string;
  /** 可选覆盖员工详情跳转回调（缺省导航至 `/employees/:employeeId`）。 */
  onSelectEmployee?: (employeeId: string) => void;
}

// ─── 内部视图模型与纯函数工具 ────────────────────────────────────────────────

type LocalizeFn = (zhText: string, enText: string) => string;

interface NormalizedEmployeeRoiRow {
  employeeId: string;
  employeeName: string;
  title: string | null;
  avatar: string | null;
  jobGrade: string | null;
  tier: EmployeeRoiTier;
  roiScore: number | null;
  totalRuns: number;
  succeededRuns: number | null;
  failedRuns: number | null;
  approvalCount: number | null;
  successRatePct: number;
  approvalInterventionRatePct: number;
  estimatedHoursSaved: number;
  deliverablesCount: number;
  aiCostUsd: number;
  aiCostMicroUsdStr: string | null;
  costPerSavedHourUsd: number | null;
  tuningTips: string[];
  detailRoute: string;
  lastActiveAt: string | null;
}

const TIER_ORDER: readonly EmployeeRoiTier[] = [
  'S',
  'A',
  'B',
  'needs_tuning',
];

const TIER_WEIGHT: Record<EmployeeRoiTier, number> = {
  S: 4,
  A: 3,
  B: 2,
  needs_tuning: 1,
};

const JOB_GRADE_RE = /^L\d+$/i;

function safeFiniteNumber(
  ...candidates: Array<number | null | undefined>
): number | null {
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

function normalizeMicroUsdString(
  raw: string | number | null | undefined,
): string | null {
  if (raw == null) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return String(Math.round(raw));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^-?\d+$/.test(trimmed)) return trimmed;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return String(Math.round(parsed));
  }
  return null;
}

function microUsdToUsdNumber(raw: string | number | null | undefined): number {
  const normalized = normalizeMicroUsdString(raw);
  if (!normalized) return 0;
  try {
    const value = BigInt(normalized);
    const negative = value < 0n;
    const abs = negative ? -value : value;
    const whole = Number(abs / 1_000_000n);
    const frac = Number(abs % 1_000_000n) / 1_000_000;
    const result = whole + frac;
    return negative ? -result : result;
  } catch {
    return 0;
  }
}

function formatUsdDisplay(usd: number): string {
  if (!Number.isFinite(usd)) return '$0.00';
  const negative = usd < 0;
  const abs = Math.abs(usd);
  if (abs === 0) return '$0.00';
  const sign = negative ? '-' : '';
  if (abs < 0.01) {
    return `${sign}$${abs.toFixed(4)}`;
  }
  const fixed = abs.toFixed(2);
  const [wholePart, fracPart] = fixed.split('.');
  return `${sign}$${groupDigits(Number(wholePart))}.${fracPart}`;
}

function formatHoursDisplay(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return '0.0 h';
  const fixed = hours.toFixed(1);
  const [wholePart, fracPart] = fixed.split('.');
  return `${groupDigits(Number(wholePart))}.${fracPart} h`;
}

function clampPct(raw: number | null | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(100, raw));
}

function resolveRatePct(
  pctCandidates: Array<number | null | undefined>,
  ratioCandidates: Array<number | null | undefined>,
): number {
  const explicitPct = safeFiniteNumber(...pctCandidates);
  if (explicitPct !== null) {
    return clampPct(explicitPct);
  }
  const ratio = safeFiniteNumber(...ratioCandidates);
  if (ratio !== null) {
    if (ratio >= 0 && ratio <= 1) {
      return clampPct(ratio * 100);
    }
    return clampPct(ratio);
  }
  return 0;
}

function parseExplicitTier(raw: string | null | undefined): EmployeeRoiTier | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 's' || key === 'tier_s' || key === 'grade_s') return 'S';
  if (key === 'a' || key === 'tier_a' || key === 'grade_a') return 'A';
  if (key === 'b' || key === 'tier_b' || key === 'grade_b') return 'B';
  if (
    key === 'needs_tuning' ||
    key === 'need_tuning' ||
    key === 'tuning' ||
    key === 'c' ||
    key === 'd' ||
    key === 'low' ||
    key === 'tier_c' ||
    key === 'tier_d'
  ) {
    return 'needs_tuning';
  }
  return null;
}

function normalizeTier(
  entry: EmployeeRoiEntry,
  successRatePct: number,
  approvalRatePct: number,
  roiScore: number | null,
): EmployeeRoiTier {
  const explicit =
    parseExplicitTier(entry.roiTier) ??
    parseExplicitTier(entry.roiGrade) ??
    parseExplicitTier(entry.efficiencyGrade) ??
    parseExplicitTier(entry.tier) ??
    parseExplicitTier(entry.band) ??
    parseExplicitTier(entry.rating) ??
    (entry.grade && !JOB_GRADE_RE.test(entry.grade.trim())
      ? parseExplicitTier(entry.grade)
      : null);
  if (explicit) return explicit;

  if (roiScore !== null) {
    if (roiScore >= 85) return 'S';
    if (roiScore >= 72) return 'A';
    if (roiScore >= 58) return 'B';
    return 'needs_tuning';
  }

  if (successRatePct >= 90 && approvalRatePct <= 15) return 'S';
  if (successRatePct >= 80 && approvalRatePct <= 25) return 'A';
  if (successRatePct >= 65 && approvalRatePct <= 35) return 'B';
  return 'needs_tuning';
}

function isSafeInternalRoute(route: string | null | undefined): route is string {
  return (
    typeof route === 'string' &&
    route.startsWith('/') &&
    !route.startsWith('//') &&
    route.length > 1
  );
}

function resolveBilingual(
  zh: string | null | undefined,
  en: string | null | undefined,
  isEn: boolean,
): string {
  const primary = isEn ? en : zh;
  const fallback = isEn ? zh : en;
  return (primary?.trim() || fallback?.trim() || '').trim();
}

function extractAdviceItemText(
  item: string | EmployeeRoiTuningAdvice | null | undefined,
  isEn: boolean,
): string {
  if (!item) return '';
  if (typeof item === 'string') return item.trim();
  const body =
    resolveBilingual(item.messageZh, item.messageEn, isEn) ||
    resolveBilingual(item.suggestionZh, item.suggestionEn, isEn) ||
    resolveBilingual(item.actionZh, item.actionEn, isEn) ||
    resolveBilingual(item.titleZh, item.titleEn, isEn) ||
    (item.text?.trim() ?? '');
  return body.trim();
}

function resolveTuningTips(
  entry: EmployeeRoiEntry,
  tier: EmployeeRoiTier,
  successRatePct: number,
  approvalRatePct: number,
  costPerSavedHourUsd: number | null,
  isEn: boolean,
  L: LocalizeFn,
): string[] {
  const collected: string[] = [];
  const pushUnique = (text: string) => {
    const trimmed = text.trim();
    if (trimmed && !collected.includes(trimmed)) {
      collected.push(trimmed);
    }
  };

  pushUnique(resolveBilingual(entry.tuningAdviceZh, entry.tuningAdviceEn, isEn));
  pushUnique(
    resolveBilingual(entry.tuningSuggestionZh, entry.tuningSuggestionEn, isEn),
  );
  pushUnique(resolveBilingual(entry.tuningHintZh, entry.tuningHintEn, isEn));
  pushUnique(resolveBilingual(entry.adviceZh, entry.adviceEn, isEn));

  if (Array.isArray(entry.tuningAdvice)) {
    for (const item of entry.tuningAdvice) {
      pushUnique(extractAdviceItemText(item, isEn));
    }
  } else if (entry.tuningAdvice) {
    pushUnique(extractAdviceItemText(entry.tuningAdvice, isEn));
  }

  if (Array.isArray(entry.tuningTips)) {
    for (const item of entry.tuningTips) {
      pushUnique(extractAdviceItemText(item, isEn));
    }
  }

  if (Array.isArray(entry.recommendations)) {
    for (const item of entry.recommendations) {
      pushUnique(extractAdviceItemText(item, isEn));
    }
  }

  if (collected.length === 0 && tier === 'needs_tuning') {
    if (successRatePct < 75) {
      pushUnique(
        L(
          '执行成功率偏低，建议核查角色提示词、环境变量绑定并运行发布前体检。',
          'Low execution success rate — review persona prompt, environment bindings, and run a preflight check.',
        ),
      );
    }
    if (approvalRatePct > 30) {
      pushUnique(
        L(
          '审批介入率偏高，建议放宽低风险只读工具的自动放行策略以减少人工阻塞。',
          'High approval intervention rate — consider auto-allowing low-risk read-only tools to reduce manual interruptions.',
        ),
      );
    }
    if (costPerSavedHourUsd !== null && costPerSavedHourUsd > 2) {
      pushUnique(
        L(
          '单位工时 AI 成本偏高，建议对常规步骤降级轻量模型或启用 Prompt Cache。',
          'Elevated AI cost per saved hour — consider right-sizing routine steps to a lighter model or enabling Prompt Cache.',
        ),
      );
    }
    if (collected.length === 0) {
      pushUnique(
        L(
          '建议进入员工详情复核近期失败会话与工具审批记录以提升 ROI 表现。',
          'Inspect recent failed sessions and tool approval logs in employee details to lift ROI.',
        ),
      );
    }
  }

  return collected;
}

function tierBadgeLabel(tier: EmployeeRoiTier, L: LocalizeFn): string {
  switch (tier) {
    case 'S':
      return L('S · 标杆', 'S · Elite');
    case 'A':
      return L('A · 高效', 'A · Strong');
    case 'B':
      return L('B · 稳健', 'B · Solid');
    case 'needs_tuning':
      return L('Needs Tuning · 待调优', 'Needs Tuning');
  }
}

function tierShortLabel(tier: EmployeeRoiTier, L: LocalizeFn): string {
  switch (tier) {
    case 'S':
      return 'S';
    case 'A':
      return 'A';
    case 'B':
      return 'B';
    case 'needs_tuning':
      return L('Needs Tuning · 待调优', 'Needs Tuning');
  }
}

function tierIcon(tier: EmployeeRoiTier): ReactNode {
  switch (tier) {
    case 'S':
      return <CrownOutlined aria-hidden="true" />;
    case 'A':
      return <RiseOutlined aria-hidden="true" />;
    case 'B':
      return <CheckCircleOutlined aria-hidden="true" />;
    case 'needs_tuning':
      return <ToolOutlined aria-hidden="true" />;
  }
}

function getTierVisual(
  tier: EmployeeRoiTier,
  isDark: boolean,
): { bg: string; border: string; text: string; accent: string } {
  switch (tier) {
    case 'S':
      return isDark
        ? {
            bg: 'rgba(34, 197, 94, 0.16)',
            border: 'rgba(74, 222, 128, 0.42)',
            text: '#4ADE80',
            accent: SEMANTIC_COLORS.success,
          }
        : {
            bg: '#ECFDF5',
            border: '#86EFAC',
            text: '#15803D',
            accent: SEMANTIC_COLORS.success,
          };
    case 'A':
      return isDark
        ? {
            bg: 'rgba(59, 130, 246, 0.16)',
            border: 'rgba(96, 165, 250, 0.42)',
            text: '#60A5FA',
            accent: SEMANTIC_COLORS.info,
          }
        : {
            bg: '#EFF6FF',
            border: '#93C5FD',
            text: '#1D4ED8',
            accent: SEMANTIC_COLORS.info,
          };
    case 'B':
      return isDark
        ? {
            bg: 'rgba(6, 182, 212, 0.16)',
            border: 'rgba(34, 211, 238, 0.38)',
            text: '#22D3EE',
            accent: '#06B6D4',
          }
        : {
            bg: '#ECFEFF',
            border: '#67E8F9',
            text: '#0E7490',
            accent: '#0891B2',
          };
    case 'needs_tuning':
      return isDark
        ? {
            bg: 'rgba(249, 115, 22, 0.16)',
            border: 'rgba(251, 146, 60, 0.45)',
            text: '#FDBA74',
            accent: SEMANTIC_COLORS.warning,
          }
        : {
            bg: '#FFF7ED',
            border: '#FDBA74',
            text: '#C2410C',
            accent: SEMANTIC_COLORS.warning,
          };
  }
}

function getSuccessStrokeColor(pct: number): string {
  if (pct >= 85) return SEMANTIC_COLORS.success;
  if (pct >= 65) return SEMANTIC_COLORS.warning;
  return SEMANTIC_COLORS.error;
}

function getApprovalStrokeColor(pct: number): string {
  if (pct <= 15) return SEMANTIC_COLORS.info;
  if (pct <= 35) return SEMANTIC_COLORS.warning;
  return SEMANTIC_COLORS.error;
}

function degradedSectionLabel(section: string, L: LocalizeFn): string {
  const key = section.trim().toLowerCase();
  if (key.includes('cost') || key.includes('spend') || key.includes('gateway')) {
    return L('AI 成本归因数据', 'AI Cost Attribution');
  }
  if (key.includes('approval') || key.includes('audit')) {
    return L('审批介入统计', 'Approval Intervention Stats');
  }
  if (key.includes('deliverable') || key.includes('artifact')) {
    return L('交付物产出统计', 'Deliverables Count');
  }
  if (key.includes('session') || key.includes('run')) {
    return L('会话执行统计', 'Session Execution Stats');
  }
  return section;
}

/**
 * 数字员工 ROI 效能记分卡面板（对接 `GET /api/employees/analytics/roi-scorecard?days=30`）。
 *
 * - 顶部窗口切换（7 天 / 30 天 / 90 天）+ 3 张 `AnimatedNumber` KPI 卡
 *   （总节省估算工时 / 总产出交付物 / 总 AI 成本）；
 * - 评级过滤胶囊（全部 / S / A / B / Needs Tuning）与多维排序；
 * - 员工 ROI 榜单：S/A/B/Needs Tuning 徽章、成功率与审批介入率双进度条、调优建议与一键跳转详情；
 * - 完整覆盖加载骨架、空数据态、部分降级温和提示、错误重试与亮/暗双主题适配。
 */
export function EmployeeRoiScorecardPanel({
  initialDays = 30,
  projectId,
  onSelectEmployee,
}: EmployeeRoiScorecardPanelProps) {
  const { i18n } = useTranslation();
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const resolvedTheme = useThemeStore(selectResolvedTheme);
  const isDark = resolvedTheme === 'dark';
  const themeKey = isDark ? 'dark' : 'light';

  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');

  const L = useCallback<LocalizeFn>(
    (zhText, enText) => (isEn ? enText : zhText),
    [isEn],
  );

  const [windowDays, setWindowDays] =
    useState<EmployeeRoiWindowDays>(initialDays);
  const [selectedTier, setSelectedTier] =
    useState<EmployeeRoiFilterTier>('all');
  const [sortBy, setSortBy] = useState<EmployeeRoiSortKey>('tier');
  const [data, setData] = useState<EmployeeRoiScorecardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    getEmployeeRoiScorecard(
      { days: windowDays, ...(projectId ? { projectId } : {}) },
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        setData(res ?? {});
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(getErrMsg(err));
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [windowDays, projectId, reloadNonce]);

  const handleRetry = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const handleWindowChange = useCallback((value: string | number) => {
    const num = Number(value);
    if (num === 7 || num === 30 || num === 90) {
      setWindowDays(num);
    }
  }, []);

  const normalizedRows = useMemo<NormalizedEmployeeRoiRow[]>(() => {
    const rawList =
      data?.employees ??
      data?.items ??
      data?.leaderboard ??
      data?.rankings ??
      data?.rows ??
      [];
    if (!Array.isArray(rawList)) return [];

    return rawList.map((entry, idx) => {
      const employeeId = (entry.employeeId || entry.id || `emp-${idx + 1}`).trim();
      const employeeName = (
        entry.employeeName ||
        entry.name ||
        employeeId
      ).trim();

      const totalRuns = Math.max(
        0,
        Math.round(
          safeFiniteNumber(
            entry.totalRuns,
            entry.totalSessions,
            entry.sessionsCount,
          ) ?? 0,
        ),
      );
      const succeededRuns = safeFiniteNumber(
        entry.succeededRuns,
        entry.completedRuns,
      );
      const failedRuns = safeFiniteNumber(entry.failedRuns);
      const approvalCount = safeFiniteNumber(entry.approvalCount);

      const successRatePct = resolveRatePct(
        [entry.successRatePct],
        [
          entry.successRate,
          totalRuns > 0 && succeededRuns !== null
            ? succeededRuns / totalRuns
            : undefined,
        ],
      );
      const approvalInterventionRatePct = resolveRatePct(
        [entry.approvalInterventionRatePct, entry.approvalRatePct],
        [
          entry.approvalInterventionRate,
          entry.approvalRate,
          totalRuns > 0 && approvalCount !== null
            ? approvalCount / totalRuns
            : undefined,
        ],
      );

      const estimatedHoursSaved = Math.max(
        0,
        safeFiniteNumber(
          entry.estimatedHoursSaved,
          entry.savedHours,
          entry.hoursSaved,
        ) ?? 0,
      );
      const deliverablesCount = Math.max(
        0,
        Math.round(
          safeFiniteNumber(
            entry.deliverablesCount,
            entry.artifactsCount,
            entry.deliverables,
          ) ?? 0,
        ),
      );

      const rawMicroUsd =
        entry.aiCostMicroUsd ?? entry.costMicroUsd ?? entry.totalCostMicroUsd;
      const aiCostMicroUsdStr = normalizeMicroUsdString(rawMicroUsd);
      const explicitCostUsd = safeFiniteNumber(entry.aiCostUsd, entry.costUsd);
      const aiCostUsd =
        aiCostMicroUsdStr !== null
          ? microUsdToUsdNumber(aiCostMicroUsdStr)
          : Math.max(0, explicitCostUsd ?? 0);

      const costPerSavedHourUsd =
        estimatedHoursSaved > 0 ? aiCostUsd / estimatedHoursSaved : null;

      const roiScore = safeFiniteNumber(entry.roiScore, entry.score);
      const tier = normalizeTier(
        entry,
        successRatePct,
        approvalInterventionRatePct,
        roiScore,
      );

      const jobGrade =
        entry.grade && JOB_GRADE_RE.test(entry.grade.trim())
          ? entry.grade.trim().toUpperCase()
          : null;

      const tuningTips = resolveTuningTips(
        entry,
        tier,
        successRatePct,
        approvalInterventionRatePct,
        costPerSavedHourUsd,
        isEn,
        L,
      );

      const detailRoute = isSafeInternalRoute(entry.detailRoute)
        ? entry.detailRoute
        : `/employees/${encodeURIComponent(employeeId)}`;

      return {
        employeeId,
        employeeName,
        title: entry.title?.trim() || null,
        avatar: entry.avatar?.trim() || null,
        jobGrade,
        tier,
        roiScore,
        totalRuns,
        succeededRuns:
          succeededRuns !== null ? Math.max(0, Math.round(succeededRuns)) : null,
        failedRuns:
          failedRuns !== null ? Math.max(0, Math.round(failedRuns)) : null,
        approvalCount:
          approvalCount !== null ? Math.max(0, Math.round(approvalCount)) : null,
        successRatePct,
        approvalInterventionRatePct,
        estimatedHoursSaved,
        deliverablesCount,
        aiCostUsd,
        aiCostMicroUsdStr,
        costPerSavedHourUsd,
        tuningTips,
        detailRoute,
        lastActiveAt: entry.lastActiveAt ?? null,
      };
    });
  }, [data, isEn, L]);

  const summaryStats = useMemo(() => {
    const s = data?.summary;

    const summedHours = normalizedRows.reduce(
      (acc, r) => acc + r.estimatedHoursSaved,
      0,
    );
    const totalHoursSaved = Math.max(
      0,
      safeFiniteNumber(
        s?.totalEstimatedHoursSaved,
        s?.estimatedHoursSaved,
        s?.totalSavedHours,
        data?.totalEstimatedHoursSaved,
        data?.estimatedHoursSaved,
        data?.totalSavedHours,
      ) ?? summedHours,
    );

    const summedDeliverables = normalizedRows.reduce(
      (acc, r) => acc + r.deliverablesCount,
      0,
    );
    const totalDeliverables = Math.max(
      0,
      Math.round(
        safeFiniteNumber(
          s?.totalDeliverables,
          s?.totalArtifactsProduced,
          s?.totalArtifacts,
          data?.totalDeliverables,
          data?.totalArtifactsProduced,
          data?.totalArtifacts,
        ) ?? summedDeliverables,
      ),
    );

    const rawTotalMicroUsd =
      s?.totalAiCostMicroUsd ??
      s?.totalCostMicroUsd ??
      data?.totalAiCostMicroUsd ??
      data?.totalCostMicroUsd;
    const totalMicroUsdStr = normalizeMicroUsdString(rawTotalMicroUsd);
    const explicitTotalUsd = safeFiniteNumber(
      s?.totalAiCostUsd,
      s?.totalCostUsd,
      data?.totalAiCostUsd,
      data?.totalCostUsd,
    );
    const summedCostUsd = normalizedRows.reduce((acc, r) => acc + r.aiCostUsd, 0);
    const totalAiCostUsd =
      totalMicroUsdStr !== null
        ? microUsdToUsdNumber(totalMicroUsdStr)
        : Math.max(0, explicitTotalUsd ?? summedCostUsd);

    const activeEmployees = Math.max(
      0,
      Math.round(
        safeFiniteNumber(
          s?.activeEmployees,
          s?.totalEmployees,
          data?.activeEmployees,
          data?.totalEmployees,
        ) ?? normalizedRows.length,
      ),
    );

    const summedRuns = normalizedRows.reduce((acc, r) => acc + r.totalRuns, 0);
    const totalRuns = Math.max(
      0,
      Math.round(
        safeFiniteNumber(
          s?.totalRuns,
          s?.totalSessions,
          data?.totalRuns,
          data?.totalSessions,
        ) ?? summedRuns,
      ),
    );

    const computedAvgSuccess =
      normalizedRows.length > 0
        ? normalizedRows.reduce((acc, r) => acc + r.successRatePct, 0) /
          normalizedRows.length
        : 0;
    const avgSuccessRatePct = clampPct(
      safeFiniteNumber(s?.avgSuccessRatePct, data?.avgSuccessRatePct) ??
        computedAvgSuccess,
    );

    const costPerSavedHourUsd =
      totalHoursSaved > 0 ? totalAiCostUsd / totalHoursSaved : null;

    return {
      totalHoursSaved,
      totalDeliverables,
      totalAiCostUsd,
      totalMicroUsdStr,
      activeEmployees,
      totalRuns,
      avgSuccessRatePct,
      costPerSavedHourUsd,
    };
  }, [data, normalizedRows]);

  const tierCounts = useMemo<Record<EmployeeRoiFilterTier, number>>(() => {
    const counts: Record<EmployeeRoiFilterTier, number> = {
      all: normalizedRows.length,
      S: 0,
      A: 0,
      B: 0,
      needs_tuning: 0,
    };
    for (const row of normalizedRows) {
      counts[row.tier] += 1;
    }
    return counts;
  }, [normalizedRows]);

  const displayedRows = useMemo(() => {
    const filtered =
      selectedTier === 'all'
        ? normalizedRows
        : normalizedRows.filter((row) => row.tier === selectedTier);

    return [...filtered].sort((a, b) => {
      if (sortBy === 'hours_saved') {
        const diff = b.estimatedHoursSaved - a.estimatedHoursSaved;
        if (diff !== 0) return diff;
      } else if (sortBy === 'deliverables') {
        const diff = b.deliverablesCount - a.deliverablesCount;
        if (diff !== 0) return diff;
      } else if (sortBy === 'approval_rate') {
        const diff = b.approvalInterventionRatePct - a.approvalInterventionRatePct;
        if (diff !== 0) return diff;
      } else if (sortBy === 'ai_cost') {
        const diff = b.aiCostUsd - a.aiCostUsd;
        if (diff !== 0) return diff;
      } else {
        const tierDiff = TIER_WEIGHT[b.tier] - TIER_WEIGHT[a.tier];
        if (tierDiff !== 0) return tierDiff;
        const scoreA = a.roiScore ?? a.successRatePct - a.approvalInterventionRatePct * 0.5;
        const scoreB = b.roiScore ?? b.successRatePct - b.approvalInterventionRatePct * 0.5;
        if (scoreB !== scoreA) return scoreB - scoreA;
      }
      if (b.estimatedHoursSaved !== a.estimatedHoursSaved) {
        return b.estimatedHoursSaved - a.estimatedHoursSaved;
      }
      return a.employeeName.localeCompare(b.employeeName);
    });
  }, [normalizedRows, selectedTier, sortBy]);

  const degradedSections = useMemo(
    () => (Array.isArray(data?.degradedSections) ? data.degradedSections : []),
    [data],
  );

  const effectiveWindowDays = data?.windowDays ?? data?.days ?? windowDays;

  const handleOpenDetail = useCallback(
    (row: NormalizedEmployeeRoiRow) => {
      if (onSelectEmployee) {
        onSelectEmployee(row.employeeId);
        return;
      }
      navigate(row.detailRoute);
    },
    [navigate, onSelectEmployee],
  );

  // 主题适配色面（亮/暗双主题均保持高对比度）
  const hoursHighlightBg = isDark
    ? 'rgba(34, 197, 94, 0.12)'
    : 'rgba(22, 163, 74, 0.06)';
  const hoursHighlightBorder = isDark
    ? 'rgba(74, 222, 128, 0.34)'
    : 'rgba(22, 163, 74, 0.28)';
  const deliverablesTintBg = isDark
    ? 'rgba(59, 130, 246, 0.12)'
    : 'rgba(37, 99, 235, 0.05)';
  const deliverablesTintBorder = isDark
    ? 'rgba(96, 165, 250, 0.32)'
    : 'rgba(37, 99, 235, 0.24)';
  const tuningBoxBg = isDark
    ? 'rgba(249, 115, 22, 0.12)'
    : 'rgba(255, 247, 237, 0.9)';
  const tuningBoxBorder = isDark
    ? 'rgba(251, 146, 60, 0.36)'
    : 'rgba(251, 146, 60, 0.45)';
  const progressRailColor = isDark ? DARK_TOKENS.border : LIGHT_TOKENS.muted;
  const successTextColor = SEMANTIC_TEXT.success[themeKey];
  const infoTextColor = SEMANTIC_TEXT.info[themeKey];
  const warningTextColor = SEMANTIC_TEXT.warning[themeKey];
  const dangerTextColor = SEMANTIC_TEXT.danger[themeKey];

  const renderSkeleton = () => (
    <div data-testid="roi-loading-skeleton">
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        {[0, 1, 2].map((idx) => (
          <Col xs={24} md={8} key={idx}>
            <Card size="small">
              <Skeleton active paragraph={{ rows: 2 }} title={{ width: '52%' }} />
            </Card>
          </Col>
        ))}
      </Row>
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        {[0, 1, 2].map((idx) => (
          <Card size="small" key={idx}>
            <Skeleton active avatar paragraph={{ rows: 3 }} title={{ width: '40%' }} />
          </Card>
        ))}
      </Space>
    </div>
  );

  const renderErrorState = () => (
    <Card
      size="small"
      data-testid="roi-error-state"
      style={{
        borderColor: token.colorErrorBorder,
        background: token.colorErrorBg,
      }}
    >
      <Space orientation="vertical" size={10} style={{ width: '100%' }}>
        <Space size={8} align="center">
          <WarningOutlined style={{ color: token.colorError, fontSize: 18 }} />
          <Text strong style={{ color: token.colorError }}>
            {L(
              '加载数字员工 ROI 效能记分卡失败',
              'Failed to load Digital Employee ROI Scorecard',
            )}
          </Text>
        </Space>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          {error}
        </Text>
        <div>
          <Button
            type="primary"
            size="small"
            icon={<ReloadOutlined />}
            onClick={handleRetry}
            data-testid="roi-error-retry"
          >
            {L('重新加载', 'Retry')}
          </Button>
        </div>
      </Space>
    </Card>
  );

  const renderEmptyState = () => (
    <Card
      size="small"
      data-testid="roi-empty-state"
      style={{ textAlign: 'center', padding: '24px 16px' }}
    >
      <Space orientation="vertical" size={10} align="center">
        <TrophyOutlined
          style={{ fontSize: 32, color: token.colorTextQuaternary }}
          aria-hidden="true"
        />
        <Title level={5} style={{ margin: 0 }}>
          {L(
            `近 ${effectiveWindowDays} 天暂无数字员工 ROI 统计样本`,
            `No digital employee ROI samples in the last ${effectiveWindowDays} days`,
          )}
        </Title>
        <Text type="secondary" style={{ maxWidth: 520 }}>
          {L(
            '当数字员工完成会话任务、产出交付物或产生模型调用后，系统将自动计算节省工时与效能评级。',
            'Once digital employees complete sessions, deliver artifacts, or incur model calls, hours saved and ROI tiers will appear here automatically.',
          )}
        </Text>
        <Space wrap>
          {windowDays < 90 ? (
            <Button
              type="primary"
              size="small"
              onClick={() => setWindowDays(90)}
              data-testid="roi-empty-expand-window"
            >
              {L('切换至 90 天窗口查看', 'Expand to 90-day Window')}
            </Button>
          ) : null}
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={handleRetry}
          >
            {L('刷新统计', 'Refresh')}
          </Button>
        </Space>
      </Space>
    </Card>
  );

  const renderRankBadge = (rank: number) => {
    const isTop3 = rank <= 3;
    const palette =
      rank === 1
        ? isDark
          ? { bg: 'rgba(234, 179, 8, 0.22)', text: '#FACC15', border: 'rgba(250, 204, 21, 0.45)' }
          : { bg: '#FEF9C3', text: '#A16207', border: '#FDE047' }
        : rank === 2
          ? isDark
            ? { bg: 'rgba(148, 163, 184, 0.2)', text: '#E2E8F0', border: 'rgba(203, 213, 225, 0.4)' }
            : { bg: '#F1F5F9', text: '#334155', border: '#CBD5E1' }
          : rank === 3
            ? isDark
              ? { bg: 'rgba(249, 115, 22, 0.18)', text: '#FDBA74', border: 'rgba(251, 146, 60, 0.42)' }
              : { bg: '#FFEDD5', text: '#9A3412', border: '#FDBA74' }
            : {
                bg: token.colorFillSecondary,
                text: token.colorTextSecondary,
                border: token.colorBorderSecondary,
              };

    return (
      <span
        aria-label={L(`第 ${rank} 名`, `Rank ${rank}`)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          minWidth: 28,
          height: 28,
          padding: '0 6px',
          borderRadius: 8,
          fontSize: 12,
          fontWeight: isTop3 ? 700 : 600,
          fontFamily: FONT_STACKS.mono,
          fontVariantNumeric: 'tabular-nums',
          background: palette.bg,
          color: palette.text,
          border: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        #{rank}
      </span>
    );
  };

  const renderEmployeeCard = (row: NormalizedEmployeeRoiRow, index: number) => {
    const rank = index + 1;
    const tierVisual = getTierVisual(row.tier, isDark);
    const isNeedsTuning = row.tier === 'needs_tuning';
    const successColor = getSuccessStrokeColor(row.successRatePct);
    const approvalColor = getApprovalStrokeColor(row.approvalInterventionRatePct);

    const successTextTone =
      row.successRatePct >= 85
        ? successTextColor
        : row.successRatePct >= 65
          ? warningTextColor
          : dangerTextColor;

    const approvalTextTone =
      row.approvalInterventionRatePct <= 15
        ? infoTextColor
        : row.approvalInterventionRatePct <= 35
          ? warningTextColor
          : dangerTextColor;

    return (
      <Card
        key={row.employeeId}
        size="small"
        data-testid={`roi-employee-card-${row.employeeId}`}
        data-tier={row.tier}
        style={{
          borderInlineStart: `3px solid ${tierVisual.accent}`,
          borderColor: token.colorBorderSecondary,
          background: token.colorBgContainer,
        }}
        styles={{ body: { padding: '14px 16px' } }}
      >
        {/* 顶行：排名 + 头像/名称 + 评级徽章 + 跳转详情 */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 12,
          }}
        >
          <Space size={10} align="center" wrap style={{ minWidth: 0 }}>
            {renderRankBadge(rank)}
            <Avatar
              size={34}
              src={row.avatar || undefined}
              icon={!row.avatar ? <RobotOutlined /> : undefined}
              style={{
                backgroundColor: row.avatar ? undefined : token.colorPrimaryBg,
                color: row.avatar ? undefined : token.colorPrimary,
                flexShrink: 0,
              }}
            />
            <div style={{ minWidth: 0 }}>
              <Space size={6} align="center" wrap>
                <Button
                  type="link"
                  size="small"
                  onClick={() => handleOpenDetail(row)}
                  style={{
                    padding: 0,
                    height: 'auto',
                    fontWeight: 600,
                    fontSize: 15,
                    color: token.colorText,
                  }}
                >
                  {row.employeeName}
                </Button>
                {row.jobGrade ? (
                  <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                    {row.jobGrade}
                  </Tag>
                ) : null}
                {row.roiScore !== null ? (
                  <Tooltip
                    title={L(
                      '综合 ROI 效能评分（0–100）',
                      'Composite ROI efficiency score (0–100)',
                    )}
                  >
                    <Tag
                      style={{
                        marginInlineEnd: 0,
                        fontFamily: FONT_STACKS.mono,
                        fontVariantNumeric: 'tabular-nums',
                        fontSize: 11,
                      }}
                    >
                      {L(`评分 ${Math.round(row.roiScore)}`, `Score ${Math.round(row.roiScore)}`)}
                    </Tag>
                  </Tooltip>
                ) : null}
              </Space>
              <div style={{ fontSize: 12, color: token.colorTextSecondary }}>
                {[
                  row.title,
                  L(
                    `${groupDigits(row.totalRuns)} 次任务`,
                    `${groupDigits(row.totalRuns)} runs`,
                  ),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          </Space>

          <Space size={8} align="center" wrap>
            <span
              data-testid={`roi-tier-badge-${row.employeeId}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '3px 10px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                background: tierVisual.bg,
                color: tierVisual.text,
                border: `1px solid ${tierVisual.border}`,
              }}
            >
              {tierIcon(row.tier)}
              <span>{tierBadgeLabel(row.tier, L)}</span>
            </span>

            <Button
              type={isNeedsTuning ? 'primary' : 'default'}
              size="small"
              icon={<ArrowRightOutlined />}
              iconPlacement="end"
              data-testid={`roi-detail-btn-${row.employeeId}`}
              onClick={() => handleOpenDetail(row)}
            >
              {L('查看详情', 'View Details')}
            </Button>
          </Space>
        </div>

        {/* 中部：定量产出 3 指标 + 成功率与审批介入率双进度条 */}
        <Row gutter={[14, 12]} align="middle" style={{ marginBottom: row.tuningTips.length > 0 ? 12 : 0 }}>
          {/* 3 项定量产出指标 */}
          <Col xs={24} lg={11}>
            <Row gutter={[8, 8]}>
              <Col span={8}>
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: token.borderRadius,
                    background: token.colorFillAlter,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <div
                    style={{
                      fontSize: 11,
                      color: token.colorTextSecondary,
                      marginBottom: 2,
                    }}
                  >
                    {L('估算节省工时', 'Hours Saved')}
                  </div>
                  <div
                    style={{
                      fontSize: 15,
                      fontWeight: 700,
                      color: successTextColor,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {formatHoursDisplay(row.estimatedHoursSaved)}
                  </div>
                </div>
              </Col>

              <Col span={8}>
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: token.borderRadius,
                    background: token.colorFillAlter,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <div
                    style={{
                      fontSize: 11,
                      color: token.colorTextSecondary,
                      marginBottom: 2,
                    }}
                  >
                    {L('产出交付物', 'Deliverables')}
                  </div>
                  <div
                    style={{
                      fontSize: 15,
                      fontWeight: 700,
                      color: token.colorText,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {groupDigits(row.deliverablesCount)}
                  </div>
                </div>
              </Col>

              <Col span={8}>
                <Tooltip
                  title={
                    row.aiCostMicroUsdStr
                      ? L(
                          `精确 AI 消耗: ${formatMicroUsd(row.aiCostMicroUsdStr)}`,
                          `Exact AI cost: ${formatMicroUsd(row.aiCostMicroUsdStr)}`,
                        )
                      : undefined
                  }
                >
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: token.borderRadius,
                      background: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11,
                        color: token.colorTextSecondary,
                        marginBottom: 2,
                      }}
                    >
                      {L('AI 成本', 'AI Cost')}
                    </div>
                    <div
                      style={{
                        fontSize: 15,
                        fontWeight: 700,
                        color: token.colorText,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {formatUsdDisplay(row.aiCostUsd)}
                    </div>
                  </div>
                </Tooltip>
              </Col>
            </Row>
          </Col>

          {/* 成功率与审批介入率双进度条 */}
          <Col xs={24} lg={13}>
            <Row gutter={[16, 10]}>
              <Col xs={24} sm={12}>
                <div data-testid={`roi-success-progress-${row.employeeId}`}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      marginBottom: 4,
                    }}
                  >
                    <Space size={4} align="center">
                      <CheckCircleOutlined
                        style={{ fontSize: 12, color: successColor }}
                        aria-hidden="true"
                      />
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {L('执行成功率', 'Success Rate')}
                      </Text>
                    </Space>
                    <Tooltip
                      title={
                        row.succeededRuns !== null
                          ? L(
                              `成功 ${groupDigits(row.succeededRuns)} / 共 ${groupDigits(row.totalRuns)} 次`,
                              `${groupDigits(row.succeededRuns)} succeeded of ${groupDigits(row.totalRuns)} runs`,
                            )
                          : undefined
                      }
                    >
                      <Text
                        strong
                        style={{
                          fontSize: 13,
                          color: successTextTone,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {row.successRatePct.toFixed(1)}%
                      </Text>
                    </Tooltip>
                  </div>
                  <Progress
                    percent={Number(row.successRatePct.toFixed(1))}
                    showInfo={false}
                    size="small"
                    strokeColor={successColor}
                    railColor={progressRailColor}
                  />
                </div>
              </Col>

              <Col xs={24} sm={12}>
                <div data-testid={`roi-approval-progress-${row.employeeId}`}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      marginBottom: 4,
                    }}
                  >
                    <Space size={4} align="center">
                      <AuditOutlined
                        style={{ fontSize: 12, color: approvalColor }}
                        aria-hidden="true"
                      />
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {L('审批介入率', 'Approval Intervention')}
                      </Text>
                    </Space>
                    <Tooltip
                      title={
                        row.approvalCount !== null
                          ? L(
                              `触发人工审批 ${groupDigits(row.approvalCount)} 次（越低代表自主执行度越高）`,
                              `${groupDigits(row.approvalCount)} manual approvals triggered (lower indicates higher autonomy)`,
                            )
                          : L(
                              '审批介入率越低代表数字员工自主闭环能力越强',
                              'Lower intervention rate indicates stronger autonomous execution',
                            )
                      }
                    >
                      <Text
                        strong
                        style={{
                          fontSize: 13,
                          color: approvalTextTone,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {row.approvalInterventionRatePct.toFixed(1)}%
                      </Text>
                    </Tooltip>
                  </div>
                  <Progress
                    percent={Number(row.approvalInterventionRatePct.toFixed(1))}
                    showInfo={false}
                    size="small"
                    strokeColor={approvalColor}
                    railColor={progressRailColor}
                  />
                </div>
              </Col>
            </Row>
          </Col>
        </Row>

        {/* 调优建议条 */}
        {row.tuningTips.length > 0 ? (
          <div
            data-testid={`roi-tuning-advice-${row.employeeId}`}
            style={{
              padding: '8px 12px',
              borderRadius: token.borderRadius,
              background: isNeedsTuning ? tuningBoxBg : token.colorFillAlter,
              border: `1px solid ${isNeedsTuning ? tuningBoxBorder : token.colorBorderSecondary}`,
              fontSize: token.fontSizeSM,
              lineHeight: 1.55,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
            }}
          >
            <BulbOutlined
              aria-hidden="true"
              style={{
                color: isNeedsTuning ? warningTextColor : token.colorPrimary,
                marginTop: 3,
                flexShrink: 0,
              }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <Text
                strong
                style={{
                  marginInlineEnd: 6,
                  color: isNeedsTuning ? warningTextColor : token.colorPrimary,
                }}
              >
                {L('调优建议', 'Tuning Advice')}:
              </Text>
              <Text>{row.tuningTips.join(' · ')}</Text>
            </div>
          </div>
        ) : null}
      </Card>
    );
  };

  const filterPills: Array<{
    key: EmployeeRoiFilterTier;
    label: string;
    count: number;
    icon?: ReactNode;
  }> = [
    {
      key: 'all',
      label: L('全部员工', 'All'),
      count: tierCounts.all,
    },
    ...TIER_ORDER.map((tier) => ({
      key: tier,
      label: tierShortLabel(tier, L),
      count: tierCounts[tier],
      icon: tierIcon(tier),
    })),
  ];

  const equivalentPersonDays = summaryStats.totalHoursSaved / 8;

  return (
    <div data-testid="employee-roi-scorecard-panel">
      {/* 顶部标题、统计窗口切换与刷新 */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          marginBottom: 16,
        }}
      >
        <div>
          <Space size={8} align="center" wrap>
            <TrophyOutlined
              style={{ color: token.colorPrimary, fontSize: 18 }}
              aria-hidden="true"
            />
            <Title level={5} style={{ margin: 0 }}>
              {L('数字员工 ROI 效能记分卡', 'Digital Employee ROI Scorecard')}
            </Title>
            {data?.generatedAt ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {L(
                  `更新于 ${formatDateTime(data.generatedAt)}`,
                  `Updated ${formatDateTime(data.generatedAt)}`,
                )}
              </Text>
            ) : null}
          </Space>
          <div style={{ marginTop: 4 }}>
            <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
              {L(
                `基于近 ${effectiveWindowDays} 天任务成功率、审批介入率、交付物产出与 AI 消耗综合量化数字员工投入产出比`,
                `Quantify digital employee ROI across the last ${effectiveWindowDays} days by success rate, approval intervention, deliverables, and AI cost`,
              )}
            </Text>
          </div>
        </div>

        <Space wrap size={8}>
          <Segmented
            value={windowDays}
            onChange={handleWindowChange}
            data-testid="roi-window-segmented"
            options={EMPLOYEE_ROI_WINDOW_OPTIONS.map((days) => ({
              value: days,
              label: L(`${days} 天`, `${days}d`),
            }))}
          />
          <Button
            icon={<ReloadOutlined />}
            onClick={handleRetry}
            loading={loading}
            data-testid="roi-refresh-btn"
          >
            {L('刷新统计', 'Refresh')}
          </Button>
        </Space>
      </div>

      {/* 刷新失败但保留旧数据时的非阻塞错误提示 */}
      {error && data ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          title={L('刷新 ROI 效能记分卡失败', 'Failed to refresh ROI scorecard')}
          description={error}
          action={
            <Button
              size="small"
              onClick={handleRetry}
              data-testid="roi-error-retry"
            >
              {L('重试', 'Retry')}
            </Button>
          }
        />
      ) : null}

      {/* 部分统计维度降级时的温和提示 */}
      {degradedSections.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          data-testid="roi-degraded-alert"
          style={{ marginBottom: 16 }}
          title={L(
            '部分 ROI 统计维度已自动降级跳过',
            'Some ROI analytics sources degraded gracefully',
          )}
          description={L(
            `已跳过数据源: ${degradedSections.map((s) => degradedSectionLabel(s, L)).join(' · ')}`,
            `Skipped sources: ${degradedSections.map((s) => degradedSectionLabel(s, L)).join(' · ')}`,
          )}
        />
      ) : null}

      {/* 初次加载骨架 / 初次错误态 / 正常内容 */}
      {loading && !data ? (
        renderSkeleton()
      ) : error && !data ? (
        renderErrorState()
      ) : (
        <>
          {/* 顶部 3 张 KPI 卡（复用 AnimatedNumber 平滑数字动效） */}
          <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
            <Col xs={24} md={8}>
              <Card
                size="small"
                data-testid="roi-kpi-card-hours"
                style={{
                  height: '100%',
                  background:
                    summaryStats.totalHoursSaved > 0
                      ? hoursHighlightBg
                      : token.colorBgContainer,
                  borderColor:
                    summaryStats.totalHoursSaved > 0
                      ? hoursHighlightBorder
                      : token.colorBorderSecondary,
                }}
              >
                <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                  <Space size={6} align="center">
                    <ClockCircleOutlined
                      style={{ color: successTextColor }}
                      aria-hidden="true"
                    />
                    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                      {L('总节省估算工时', 'Est. Hours Saved')}
                    </Text>
                  </Space>
                  <Tooltip
                    title={L(
                      `按 8 小时/人天折合约 ${equivalentPersonDays.toFixed(1)} 人天`,
                      `Approx. ${equivalentPersonDays.toFixed(1)} person-days at 8h/day`,
                    )}
                  >
                    <div
                      style={{
                        fontSize: 28,
                        fontWeight: 700,
                        lineHeight: 1.2,
                        color:
                          summaryStats.totalHoursSaved > 0
                            ? successTextColor
                            : token.colorText,
                      }}
                    >
                      <AnimatedNumber
                        value={summaryStats.totalHoursSaved}
                        formatter={formatHoursDisplay}
                        testId="roi-kpi-hours-saved"
                      />
                    </div>
                  </Tooltip>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {L(
                      `折合约 ${equivalentPersonDays.toFixed(1)} 人天 · ${groupDigits(summaryStats.activeEmployees)} 名活跃员工`,
                      `~${equivalentPersonDays.toFixed(1)} person-days · ${groupDigits(summaryStats.activeEmployees)} active employees`,
                    )}
                  </Text>
                </Space>
              </Card>
            </Col>

            <Col xs={24} md={8}>
              <Card
                size="small"
                data-testid="roi-kpi-card-deliverables"
                style={{
                  height: '100%',
                  background:
                    summaryStats.totalDeliverables > 0
                      ? deliverablesTintBg
                      : token.colorBgContainer,
                  borderColor:
                    summaryStats.totalDeliverables > 0
                      ? deliverablesTintBorder
                      : token.colorBorderSecondary,
                }}
              >
                <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                  <Space size={6} align="center">
                    <FileDoneOutlined
                      style={{ color: infoTextColor }}
                      aria-hidden="true"
                    />
                    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                      {L('总产出交付物', 'Total Deliverables')}
                    </Text>
                  </Space>
                  <div
                    style={{
                      fontSize: 28,
                      fontWeight: 700,
                      lineHeight: 1.2,
                      color: token.colorText,
                    }}
                  >
                    <AnimatedNumber
                      value={summaryStats.totalDeliverables}
                      formatter={(v) => groupDigits(Math.round(v))}
                      testId="roi-kpi-deliverables"
                    />
                  </div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {L(
                      `${groupDigits(summaryStats.totalRuns)} 次任务 · 平均成功率 ${summaryStats.avgSuccessRatePct.toFixed(1)}%`,
                      `${groupDigits(summaryStats.totalRuns)} runs · Avg success ${summaryStats.avgSuccessRatePct.toFixed(1)}%`,
                    )}
                  </Text>
                </Space>
              </Card>
            </Col>

            <Col xs={24} md={8}>
              <Card
                size="small"
                data-testid="roi-kpi-card-cost"
                style={{ height: '100%' }}
              >
                <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                  <Space size={6} align="center">
                    <DollarOutlined
                      style={{ color: token.colorTextSecondary }}
                      aria-hidden="true"
                    />
                    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                      {L('总 AI 成本 (USD)', 'Total AI Cost (USD)')}
                    </Text>
                  </Space>
                  <Tooltip
                    title={
                      summaryStats.totalMicroUsdStr
                        ? L(
                            `精确消耗: ${formatMicroUsd(summaryStats.totalMicroUsdStr)}`,
                            `Exact cost: ${formatMicroUsd(summaryStats.totalMicroUsdStr)}`,
                          )
                        : undefined
                    }
                  >
                    <div
                      style={{
                        fontSize: 28,
                        fontWeight: 700,
                        lineHeight: 1.2,
                        color: token.colorText,
                      }}
                    >
                      <AnimatedNumber
                        value={summaryStats.totalAiCostUsd}
                        formatter={formatUsdDisplay}
                        testId="roi-kpi-ai-cost"
                      />
                    </div>
                  </Tooltip>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {summaryStats.costPerSavedHourUsd !== null
                      ? L(
                          `每节省 1 工时约 ${formatUsdDisplay(summaryStats.costPerSavedHourUsd)}`,
                          `${formatUsdDisplay(summaryStats.costPerSavedHourUsd)} per saved hour`,
                        )
                      : L(
                          `近 ${effectiveWindowDays} 天累计模型消耗`,
                          `Cumulative model spend in last ${effectiveWindowDays}d`,
                        )}
                  </Text>
                </Space>
              </Card>
            </Col>
          </Row>

          {/* 评级过滤胶囊 + 排序控件 */}
          {normalizedRows.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                marginBottom: 14,
              }}
            >
              <Space wrap size={[8, 8]}>
                {filterPills.map((pill) => {
                  const active = selectedTier === pill.key;
                  return (
                    <button
                      key={pill.key}
                      type="button"
                      aria-pressed={active}
                      data-testid={`roi-filter-${pill.key}`}
                      onClick={() => setSelectedTier(pill.key)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '5px 12px',
                        borderRadius: 999,
                        cursor: 'pointer',
                        fontSize: 13,
                        fontWeight: active ? 600 : 400,
                        lineHeight: 1.4,
                        background: active
                          ? token.colorPrimaryBg
                          : token.colorBgContainer,
                        color: active ? token.colorPrimary : token.colorText,
                        border: `1px solid ${active ? token.colorPrimary : token.colorBorder}`,
                        transition:
                          'background-color 150ms ease, border-color 150ms ease, color 150ms ease',
                      }}
                    >
                      {pill.icon ? (
                        <span aria-hidden="true">{pill.icon}</span>
                      ) : null}
                      <span>{pill.label}</span>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          minWidth: 18,
                          height: 18,
                          padding: '0 5px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontVariantNumeric: 'tabular-nums',
                          background: active
                            ? token.colorPrimary
                            : token.colorFillSecondary,
                          color: active
                            ? token.colorTextLightSolid
                            : token.colorTextSecondary,
                        }}
                      >
                        {pill.count}
                      </span>
                    </button>
                  );
                })}
              </Space>

              <Space size={6} align="center">
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {L('排序', 'Sort')}
                </Text>
                <Select<EmployeeRoiSortKey>
                  size="small"
                  value={sortBy}
                  onChange={setSortBy}
                  style={{ minWidth: 170 }}
                  data-testid="roi-sort-select"
                  aria-label={L('排序方式', 'Sort leaderboard')}
                  options={[
                    {
                      value: 'tier',
                      label: L('综合 ROI 评级', 'ROI Tier & Score'),
                    },
                    {
                      value: 'hours_saved',
                      label: L('节省工时（高→低）', 'Hours Saved (High→Low)'),
                    },
                    {
                      value: 'deliverables',
                      label: L('交付产出（高→低）', 'Deliverables (High→Low)'),
                    },
                    {
                      value: 'approval_rate',
                      label: L('审批介入率（高→低）', 'Approval Rate (High→Low)'),
                    },
                    {
                      value: 'ai_cost',
                      label: L('AI 成本（高→低）', 'AI Cost (High→Low)'),
                    },
                  ]}
                />
              </Space>
            </div>
          ) : null}

          {/* 员工 ROI 榜单 / 空状态 / 筛选为空态 */}
          {normalizedRows.length === 0 ? (
            renderEmptyState()
          ) : displayedRows.length === 0 ? (
            <Card
              size="small"
              data-testid="roi-filter-empty"
              style={{ textAlign: 'center', padding: '16px 12px' }}
            >
              <Space orientation="vertical" size={8} align="center">
                <Text type="secondary">
                  {L(
                    '当前评级筛选下暂无数字员工记录。',
                    'No digital employees match the selected ROI tier.',
                  )}
                </Text>
                <Button
                  size="small"
                  onClick={() => setSelectedTier('all')}
                  data-testid="roi-filter-reset"
                >
                  {L('查看全部员工', 'Show All Employees')}
                </Button>
              </Space>
            </Card>
          ) : (
            <Space
              orientation="vertical"
              size={12}
              style={{ width: '100%' }}
              data-testid="roi-leaderboard-list"
            >
              {displayedRows.map(renderEmployeeCard)}
            </Space>
          )}
        </>
      )}
    </div>
  );
}

export default EmployeeRoiScorecardPanel;
