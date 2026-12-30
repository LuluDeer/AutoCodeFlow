// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2729 > 900、QuotaGuardrailsAndCachePanel@L424 函数体 2463 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 56 FinOps Panel:
 * 1. Multi-Scope Budget Guardrails & Auto-Throttle (`/quota-guardrails`)
 *    - Daily/monthly budgets across `org | project | employee | user` scopes
 *    - Live spend vs limit progress bar (micro-USD -> USD), projected breach badge,
 *      `hardAction` tag, and ADMIN-gated Create / Edit / Toggle / Delete controls
 *    - Interactive Pre-Flight Quota Evaluator (`POST /quota-guardrails/evaluate`)
 * 2. Prompt-Cache Prefix Stability Advisor (`/admin/llm-gateway/prompt-cache-advisor`)
 *    - Real 14d (configurable 7/14/30/90d) cache hit-rate KPI cards + per-model/provider table
 *    - Interactive Analyze Prompt Prefix lab (`POST /admin/llm-gateway/prompt-cache-advisor/analyze-prefix`)
 *      rendering stabilityScore (0..100), concrete anti-pattern finding cards,
 *      reordered prefix layout plan, and projected monthly USD savings.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  InputNumber,
  Modal,
  Progress,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  FireOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  DEFAULT_BUDGET_LIMIT_USD,
  DEFAULT_MONTHLY_REQUESTS,
  DEFAULT_PROMPT_CACHE_WINDOW_DAYS,
  DEFAULT_SOFT_WARN_PCT,
  DEFAULT_TURN_INTERVAL_SEC,
  PROMPT_CACHE_WINDOW_PRESETS,
  QUOTA_HARD_ACTIONS,
  QUOTA_PERIODS,
  QUOTA_SCOPE_TYPES,
  SAMPLE_UNSORTED_TOOLS_CSV,
  SAMPLE_UNSTABLE_SYSTEM_PROMPT,
  analyzePromptPrefix,
  createQuotaBudget,
  deleteQuotaBudget,
  evaluateQuotaGuardrails,
  getPromptCacheReport,
  listQuotaBudgets,
  updateQuotaBudget,
  type AnalyzePromptPrefixGrade,
  type AnalyzePromptPrefixResponse,
  type EvaluateQuotaResponse,
  type PromptCacheAntiPatternCode,
  type PromptCacheFindingSeverity,
  type PromptCacheHealthGrade,
  type PromptCacheModelBreakdown,
  type PromptCacheProviderBreakdown,
  type PromptCacheReportResponse,
  type PromptCacheWindowDays,
  type QuotaAndCacheBiFn,
  type QuotaAndCacheSectionKey,
  type QuotaBudgetEnrichedView,
  type QuotaBudgetListResponse,
  type QuotaBudgetStatus,
  type QuotaDecision,
  type QuotaGuardrailsAndCachePanelProps,
  type QuotaHardAction,
  type QuotaMatchedBudgetView,
  type QuotaPeriod,
  type QuotaScopeType,
} from '../../api/quotaAndCache';
import StateError from '../../components/StateError';
import { LiveStatusPulse, type LiveStatusTone } from '../../components/ux';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  computeBudgetProgressPct,
  formatCompactTokens,
  formatMicroUsdAmount,
  formatPercent,
  formatRatioAsPercent,
  formatUsdAmount,
  getBudgetBarStrokeToken,
  getStabilityScoreStrokeToken,
  microUsdToUsd,
  parseToolNamesInput,
  usdToMicroUsd,
} from './quotaAndCacheTypes';
import './quota-and-cache.css';

const { Text } = Typography;

// ── Label & Tag Visual Mapping Helpers ───────────────────────────────────────

function scopeLabel(scopeType: QuotaScopeType, bi: QuotaAndCacheBiFn): string {
  switch (scopeType) {
    case 'org':
      return bi('组织全局', 'Org');
    case 'project':
      return bi('项目', 'Project');
    case 'employee':
      return bi('员工', 'Employee');
    case 'user':
      return bi('用户', 'User');
  }
}

function scopeTagColor(scopeType: QuotaScopeType): string {
  switch (scopeType) {
    case 'org':
      return 'purple';
    case 'project':
      return 'blue';
    case 'employee':
      return 'cyan';
    case 'user':
      return 'geekblue';
  }
}

function periodLabel(period: QuotaPeriod, bi: QuotaAndCacheBiFn): string {
  return period === 'daily' ? bi('每日', 'Daily') : bi('每月', 'Monthly');
}

function hardActionLabel(
  action: QuotaHardAction,
  bi: QuotaAndCacheBiFn,
): string {
  switch (action) {
    case 'warn_only':
      return bi('仅告警', 'Warn Only');
    case 'downgrade_model':
      return bi('自动降级模型', 'Downgrade Model');
    case 'require_approval':
      return bi('需人工审批', 'Require Approval');
    case 'block':
      return bi('硬阻断', 'Block');
  }
}

function hardActionTagColor(action: QuotaHardAction): string {
  switch (action) {
    case 'warn_only':
      return 'gold';
    case 'downgrade_model':
      return 'blue';
    case 'require_approval':
      return 'orange';
    case 'block':
      return 'red';
  }
}

function decisionLabel(decision: QuotaDecision, bi: QuotaAndCacheBiFn): string {
  switch (decision) {
    case 'allow':
      return bi('放行 (allow)', 'Allow');
    case 'warn_only':
      return bi('软告警放行 (warn_only)', 'Warn Only');
    case 'downgrade_model':
      return bi('自动降级模型 (downgrade_model)', 'Downgrade Model');
    case 'require_approval':
      return bi('拦截并需审批 (require_approval)', 'Require Approval');
    case 'block':
      return bi('硬阻断拒绝 (block)', 'Block');
  }
}

function decisionBannerClass(decision: QuotaDecision): string {
  switch (decision) {
    case 'allow':
      return 'acf-qc-decision-banner acf-qc-decision-banner--allow';
    case 'warn_only':
      return 'acf-qc-decision-banner acf-qc-decision-banner--warn';
    case 'downgrade_model':
      return 'acf-qc-decision-banner acf-qc-decision-banner--downgrade';
    case 'require_approval':
    case 'block':
      return 'acf-qc-decision-banner acf-qc-decision-banner--block';
  }
}

function decisionTagColor(decision: QuotaDecision): string {
  switch (decision) {
    case 'allow':
      return 'green';
    case 'warn_only':
      return 'gold';
    case 'downgrade_model':
      return 'blue';
    case 'require_approval':
      return 'orange';
    case 'block':
      return 'red';
  }
}

function budgetStatusLabel(
  status: QuotaBudgetStatus,
  bi: QuotaAndCacheBiFn,
): string {
  switch (status) {
    case 'ok':
      return bi('正常', 'OK');
    case 'soft_warn':
      return bi('软告警', 'Soft Warn');
    case 'hard_breach':
      return bi('已超限', 'Hard Breach');
  }
}

function budgetStatusTagColor(status: QuotaBudgetStatus): string {
  switch (status) {
    case 'ok':
      return 'green';
    case 'soft_warn':
      return 'orange';
    case 'hard_breach':
      return 'red';
  }
}

function cacheHealthLabel(
  grade: PromptCacheHealthGrade,
  bi: QuotaAndCacheBiFn,
): string {
  switch (grade) {
    case 'optimal':
      return bi('优秀', 'Optimal');
    case 'moderate':
      return bi('中等', 'Moderate');
    case 'low':
      return bi('偏低', 'Low');
    case 'cold':
      return bi('冷启动/未命中', 'Cold');
    case 'unsupported':
      return bi('模型不支持', 'Unsupported');
  }
}

function cacheHealthTagColor(grade: PromptCacheHealthGrade): string {
  switch (grade) {
    case 'optimal':
      return 'green';
    case 'moderate':
      return 'blue';
    case 'low':
      return 'orange';
    case 'cold':
      return 'red';
    case 'unsupported':
      return 'default';
  }
}

function cacheHealthPulseTone(grade: PromptCacheHealthGrade): LiveStatusTone {
  switch (grade) {
    case 'optimal':
      return 'online';
    case 'moderate':
      return 'running';
    case 'low':
      return 'warning';
    case 'cold':
      return 'error';
    case 'unsupported':
      return 'idle';
  }
}

function stabilityGradeLabel(
  grade: AnalyzePromptPrefixGrade,
  bi: QuotaAndCacheBiFn,
): string {
  switch (grade) {
    case 'excellent':
      return bi('极稳定', 'Excellent');
    case 'good':
      return bi('良好', 'Good');
    case 'fair':
      return bi('一般', 'Fair');
    case 'poor':
      return bi('不稳定', 'Poor');
  }
}

function stabilityGradeTagColor(grade: AnalyzePromptPrefixGrade): string {
  switch (grade) {
    case 'excellent':
      return 'green';
    case 'good':
      return 'blue';
    case 'fair':
      return 'orange';
    case 'poor':
      return 'red';
  }
}

function findingSeverityLabel(
  severity: PromptCacheFindingSeverity,
  bi: QuotaAndCacheBiFn,
): string {
  switch (severity) {
    case 'high':
      return bi('高危', 'High');
    case 'medium':
      return bi('中危', 'Medium');
    case 'low':
      return bi('低危', 'Low');
  }
}

function findingSeverityColor(severity: PromptCacheFindingSeverity): string {
  switch (severity) {
    case 'high':
      return 'red';
    case 'medium':
      return 'orange';
    case 'low':
      return 'blue';
  }
}

function antiPatternShortLabel(
  code: PromptCacheAntiPatternCode,
  bi: QuotaAndCacheBiFn,
): string {
  switch (code) {
    case 'volatile_timestamp_in_prefix':
      return bi('前缀含易变时间戳', 'Volatile Timestamp in Prefix');
    case 'volatile_id_in_prefix':
      return bi('前缀含易变随机 ID', 'Volatile ID in Prefix');
    case 'unsorted_or_unstable_tools':
      return bi('工具清单未排序/不稳定', 'Unsorted or Unstable Tools');
    case 'dynamic_rag_before_static_rules':
      return bi('动态 RAG 位于静态规则之前', 'Dynamic RAG Before Static Rules');
    case 'ttl_gap_exceeded':
      return bi('轮次间隔超过缓存 TTL', 'Turn Interval Exceeds Cache TTL');
    case 'below_cache_min_tokens':
      return bi('前缀低于最小缓存阈值', 'Below Minimum Cache Tokens');
  }
}

// ── Budget Editor Form State ─────────────────────────────────────────────────

interface BudgetFormState {
  name: string;
  scopeType: QuotaScopeType;
  scopeId: string;
  period: QuotaPeriod;
  limitUsd: number;
  limitTokens: number | null;
  softWarnPct: number;
  hardAction: QuotaHardAction;
  downgradeTargetModel: string;
  enabled: boolean;
}

function createInitialBudgetForm(): BudgetFormState {
  return {
    name: '',
    scopeType: 'org',
    scopeId: '',
    period: 'monthly',
    limitUsd: DEFAULT_BUDGET_LIMIT_USD,
    limitTokens: null,
    softWarnPct: DEFAULT_SOFT_WARN_PCT,
    hardAction: 'warn_only',
    downgradeTargetModel: '',
    enabled: true,
  };
}

function budgetToFormState(row: QuotaBudgetEnrichedView): BudgetFormState {
  return {
    name: row.name,
    scopeType: row.scopeType,
    scopeId: row.scopeId ?? '',
    period: row.period,
    limitUsd: microUsdToUsd(row.limitMicroUsd),
    limitTokens: row.limitTokens,
    softWarnPct: row.softWarnPct,
    hardAction: row.hardAction,
    downgradeTargetModel: row.downgradeTargetModel ?? '',
    enabled: row.enabled,
  };
}

// ── Main Panel Component ─────────────────────────────────────────────────────

export function QuotaGuardrailsAndCachePanel({
  canManage,
  defaultSection = 'guardrails',
  compact = false,
}: QuotaGuardrailsAndCachePanelProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback<QuotaAndCacheBiFn>(
    (zh, en) => (isZh ? zh : en),
    [isZh],
  );

  const authUser = useAuthStore((s) => s.user);
  const effectiveCanManage =
    typeof canManage === 'boolean' ? canManage : isAdminUser(authUser);

  const [activeTab, setActiveTab] =
    useState<QuotaAndCacheSectionKey>(defaultSection);

  // ── BE-5: Quota Guardrails State ───────────────────────────────────────────
  const [scopeFilter, setScopeFilter] = useState<'all' | QuotaScopeType>('all');
  const [periodFilter, setPeriodFilter] = useState<'all' | QuotaPeriod>('all');
  const [budgetData, setBudgetData] = useState<QuotaBudgetListResponse | null>(
    null,
  );
  const [budgetsLoading, setBudgetsLoading] = useState(false);
  const [budgetsError, setBudgetsError] = useState<unknown>(null);
  const [mutatingBudgetId, setMutatingBudgetId] = useState<string | null>(null);

  const budgetsRace = useRaceGuard();
  const budgetsAbortRef = useRef<AbortController | null>(null);

  // Budget Modal State
  const [modalOpen, setModalOpen] = useState(false);
  const [editingBudget, setEditingBudget] =
    useState<QuotaBudgetEnrichedView | null>(null);
  const [budgetForm, setBudgetForm] = useState<BudgetFormState>(
    createInitialBudgetForm,
  );
  const [budgetFormError, setBudgetFormError] = useState<string | null>(null);
  const [savingBudget, setSavingBudget] = useState(false);

  // Pre-Flight Evaluator State
  const [evalProjectId, setEvalProjectId] = useState('');
  const [evalEmployeeId, setEvalEmployeeId] = useState('');
  const [evalUserId, setEvalUserId] = useState('');
  const [evalEstUsd, setEvalEstUsd] = useState<number>(0.5);
  const [evalEstTokens, setEvalEstTokens] = useState<number>(8000);
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [evalResult, setEvalResult] = useState<EvaluateQuotaResponse | null>(
    null,
  );
  const evalRace = useRaceGuard();
  const evalAbortRef = useRef<AbortController | null>(null);

  // ── BE-6: Prompt-Cache Advisor State ───────────────────────────────────────
  const [cacheWindowDays, setCacheWindowDays] = useState<PromptCacheWindowDays>(
    DEFAULT_PROMPT_CACHE_WINDOW_DAYS,
  );
  const [breakdownView, setBreakdownView] = useState<'model' | 'provider'>(
    'model',
  );
  const [cacheReport, setCacheReport] =
    useState<PromptCacheReportResponse | null>(null);
  const [cacheLoading, setCacheLoading] = useState(false);
  const [cacheError, setCacheError] = useState<unknown>(null);

  const cacheRace = useRaceGuard();
  const cacheAbortRef = useRef<AbortController | null>(null);

  // Prompt Prefix Lab State
  const [labSystemPrompt, setLabSystemPrompt] = useState('');
  const [labToolsCsv, setLabToolsCsv] = useState('');
  const [labTurnIntervalSec, setLabTurnIntervalSec] = useState<number>(
    DEFAULT_TURN_INTERVAL_SEC,
  );
  const [labModel, setLabModel] = useState('');
  const [labMonthlyRequests, setLabMonthlyRequests] = useState<number>(
    DEFAULT_MONTHLY_REQUESTS,
  );
  const [labLoading, setLabLoading] = useState(false);
  const [labError, setLabError] = useState<string | null>(null);
  const [labResult, setLabResult] =
    useState<AnalyzePromptPrefixResponse | null>(null);
  const labRace = useRaceGuard();
  const labAbortRef = useRef<AbortController | null>(null);

  // ── Data Loaders ───────────────────────────────────────────────────────────

  const loadBudgets = useCallback(async () => {
    budgetsAbortRef.current?.abort();
    const controller = new AbortController();
    budgetsAbortRef.current = controller;
    const seq = budgetsRace.next();
    setBudgetsLoading(true);
    setBudgetsError(null);
    try {
      const res = await listQuotaBudgets(
        {
          ...(scopeFilter !== 'all' ? { scopeType: scopeFilter } : {}),
          ...(periodFilter !== 'all' ? { period: periodFilter } : {}),
        },
        controller.signal,
      );
      if (!budgetsRace.isLatest(seq) || controller.signal.aborted) return;
      setBudgetData(res);
    } catch (err: unknown) {
      if (!budgetsRace.isLatest(seq) || controller.signal.aborted) return;
      setBudgetsError(err);
    } finally {
      if (budgetsRace.isLatest(seq) && !controller.signal.aborted) {
        setBudgetsLoading(false);
      }
    }
  }, [budgetsRace, periodFilter, scopeFilter]);

  const loadCacheReport = useCallback(async () => {
    cacheAbortRef.current?.abort();
    const controller = new AbortController();
    cacheAbortRef.current = controller;
    const seq = cacheRace.next();
    setCacheLoading(true);
    setCacheError(null);
    try {
      const res = await getPromptCacheReport(
        { windowDays: cacheWindowDays },
        controller.signal,
      );
      if (!cacheRace.isLatest(seq) || controller.signal.aborted) return;
      setCacheReport(res);
    } catch (err: unknown) {
      if (!cacheRace.isLatest(seq) || controller.signal.aborted) return;
      setCacheError(err);
    } finally {
      if (cacheRace.isLatest(seq) && !controller.signal.aborted) {
        setCacheLoading(false);
      }
    }
  }, [cacheRace, cacheWindowDays]);

  useEffect(() => {
    if (activeTab !== 'guardrails') return;
    void loadBudgets();
    return () => {
      budgetsAbortRef.current?.abort();
    };
  }, [activeTab, loadBudgets]);

  useEffect(() => {
    if (activeTab !== 'prompt-cache') return;
    if (!effectiveCanManage) {
      cacheAbortRef.current?.abort();
      setCacheReport(null);
      setCacheError(null);
      setCacheLoading(false);
      return;
    }
    void loadCacheReport();
    return () => {
      cacheAbortRef.current?.abort();
    };
  }, [activeTab, effectiveCanManage, loadCacheReport]);

  useEffect(() => {
    return () => {
      evalAbortRef.current?.abort();
      labAbortRef.current?.abort();
    };
  }, []);

  // ── Budget CRUD Handlers (BE-5) ────────────────────────────────────────────

  const handleOpenCreateModal = useCallback(() => {
    if (!effectiveCanManage) return;
    setEditingBudget(null);
    setBudgetForm(createInitialBudgetForm());
    setBudgetFormError(null);
    setModalOpen(true);
  }, [effectiveCanManage]);

  const handleOpenEditModal = useCallback(
    (row: QuotaBudgetEnrichedView) => {
      if (!effectiveCanManage) return;
      setEditingBudget(row);
      setBudgetForm(budgetToFormState(row));
      setBudgetFormError(null);
      setModalOpen(true);
    },
    [effectiveCanManage],
  );

  const handleSaveBudget = useCallback(async () => {
    if (!effectiveCanManage) return;
    const trimmedName = budgetForm.name.trim();
    if (!trimmedName) {
      setBudgetFormError(
        bi('请输入预算名称。', 'Please enter a budget name.'),
      );
      return;
    }
    if (budgetForm.scopeType !== 'org' && !budgetForm.scopeId.trim()) {
      setBudgetFormError(
        bi(
          '非组织级作用域必须填写 Scope ID。',
          'Scope ID is required for non-org scopes.',
        ),
      );
      return;
    }
    const limitMicroUsd = usdToMicroUsd(budgetForm.limitUsd);
    if (limitMicroUsd < 1) {
      setBudgetFormError(
        bi(
          '预算限额必须大于 $0（至少 1 micro-USD）。',
          'Budget limit must be greater than $0 (at least 1 micro-USD).',
        ),
      );
      return;
    }
    if (
      budgetForm.hardAction === 'downgrade_model' &&
      !budgetForm.downgradeTargetModel.trim()
    ) {
      setBudgetFormError(
        bi(
          '选择「自动降级模型」时必须填写目标降级模型。',
          'Downgrade target model is required when Hard Action is downgrade_model.',
        ),
      );
      return;
    }

    setBudgetFormError(null);
    setSavingBudget(true);
    try {
      const payload = {
        name: trimmedName,
        scopeType: budgetForm.scopeType,
        scopeId:
          budgetForm.scopeType === 'org' ? null : budgetForm.scopeId.trim(),
        period: budgetForm.period,
        limitMicroUsd,
        limitTokens:
          budgetForm.limitTokens && budgetForm.limitTokens > 0
            ? Math.round(budgetForm.limitTokens)
            : null,
        softWarnPct: Math.min(99, Math.max(1, Math.round(budgetForm.softWarnPct))),
        hardAction: budgetForm.hardAction,
        downgradeTargetModel:
          budgetForm.hardAction === 'downgrade_model'
            ? budgetForm.downgradeTargetModel.trim()
            : null,
        enabled: budgetForm.enabled,
      };
      if (editingBudget) {
        await updateQuotaBudget(editingBudget.id, payload);
        message.success(bi('预算护栏已更新', 'Quota budget updated'));
      } else {
        await createQuotaBudget(payload);
        message.success(bi('预算护栏已创建', 'Quota budget created'));
      }
      setModalOpen(false);
      await loadBudgets();
    } catch (err: unknown) {
      setBudgetFormError(
        getErrMsg(err, bi('保存预算护栏失败', 'Failed to save quota budget')),
      );
    } finally {
      setSavingBudget(false);
    }
  }, [bi, budgetForm, editingBudget, effectiveCanManage, loadBudgets]);

  const handleToggleBudget = useCallback(
    async (row: QuotaBudgetEnrichedView, nextEnabled: boolean) => {
      if (!effectiveCanManage) return;
      setMutatingBudgetId(row.id);
      try {
        const updated = await updateQuotaBudget(row.id, {
          enabled: nextEnabled,
        });
        setBudgetData((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((item) =>
                  item.id === row.id ? updated : item,
                ),
              }
            : prev,
        );
        message.success(
          nextEnabled
            ? bi('已启用预算护栏', 'Budget guardrail enabled')
            : bi('已停用预算护栏', 'Budget guardrail disabled'),
        );
      } catch (err: unknown) {
        message.error(
          getErrMsg(err, bi('切换状态失败', 'Failed to toggle budget state')),
        );
      } finally {
        setMutatingBudgetId(null);
      }
    },
    [bi, effectiveCanManage],
  );

  const handleDeleteBudget = useCallback(
    async (row: QuotaBudgetEnrichedView) => {
      if (!effectiveCanManage) return;
      setMutatingBudgetId(row.id);
      try {
        await deleteQuotaBudget(row.id);
        message.success(bi('已删除预算护栏', 'Budget guardrail deleted'));
        await loadBudgets();
      } catch (err: unknown) {
        message.error(
          getErrMsg(err, bi('删除预算护栏失败', 'Failed to delete budget')),
        );
      } finally {
        setMutatingBudgetId(null);
      }
    },
    [bi, effectiveCanManage, loadBudgets],
  );

  // ── Pre-Flight Evaluator Handler (BE-5) ────────────────────────────────────

  const handleEvaluateQuota = useCallback(async () => {
    evalAbortRef.current?.abort();
    const controller = new AbortController();
    evalAbortRef.current = controller;
    const seq = evalRace.next();
    setEvalLoading(true);
    setEvalError(null);
    try {
      const res = await evaluateQuotaGuardrails(
        {
          ...(evalProjectId.trim() ? { projectId: evalProjectId.trim() } : {}),
          ...(evalEmployeeId.trim() ? { employeeId: evalEmployeeId.trim() } : {}),
          ...(evalUserId.trim() ? { userId: evalUserId.trim() } : {}),
          estimatedRequestMicroUsd: usdToMicroUsd(evalEstUsd),
          estimatedRequestTokens: Math.max(0, Math.round(evalEstTokens || 0)),
        },
        controller.signal,
      );
      if (!evalRace.isLatest(seq) || controller.signal.aborted) return;
      setEvalResult(res);
    } catch (err: unknown) {
      if (!evalRace.isLatest(seq) || controller.signal.aborted) return;
      setEvalError(
        getErrMsg(err, bi('预检评估失败', 'Pre-flight evaluation failed')),
      );
    } finally {
      if (evalAbortRef.current === controller) {
        evalAbortRef.current = null;
      }
      if (evalRace.isLatest(seq) && !controller.signal.aborted) {
        setEvalLoading(false);
      }
    }
  }, [
    bi,
    evalEmployeeId,
    evalEstTokens,
    evalEstUsd,
    evalProjectId,
    evalRace,
    evalUserId,
  ]);

  // ── Prompt Prefix Lab Handler (BE-6) ───────────────────────────────────────

  const handleLoadSamplePrompt = useCallback(() => {
    setLabSystemPrompt(SAMPLE_UNSTABLE_SYSTEM_PROMPT);
    setLabToolsCsv(SAMPLE_UNSORTED_TOOLS_CSV);
    setLabTurnIntervalSec(420);
    setLabError(null);
  }, []);

  const handleAnalyzePrefix = useCallback(async () => {
    if (!labSystemPrompt.trim()) {
      labAbortRef.current?.abort();
      labAbortRef.current = null;
      labRace.next();
      setLabLoading(false);
      setLabError(
        bi(
          '请先粘贴待检测的 System Prompt。',
          'Please paste a System Prompt to analyze.',
        ),
      );
      return;
    }
    labAbortRef.current?.abort();
    const controller = new AbortController();
    labAbortRef.current = controller;
    const seq = labRace.next();
    setLabLoading(true);
    setLabError(null);
    try {
      const parsedTools = parseToolNamesInput(labToolsCsv);
      const res = await analyzePromptPrefix(
        {
          systemPrompt: labSystemPrompt,
          ...(parsedTools.length > 0 ? { toolNames: parsedTools } : {}),
          requestIntervalSec: Math.max(0, Math.round(labTurnIntervalSec || 0)),
          ...(labModel.trim() ? { model: labModel.trim() } : {}),
          monthlyRequests: Math.max(
            1,
            Math.round(labMonthlyRequests || DEFAULT_MONTHLY_REQUESTS),
          ),
        },
        controller.signal,
      );
      if (!labRace.isLatest(seq) || controller.signal.aborted) return;
      setLabResult(res);
    } catch (err: unknown) {
      if (!labRace.isLatest(seq) || controller.signal.aborted) return;
      setLabError(
        getErrMsg(err, bi('前缀稳定性分析失败', 'Prompt prefix analysis failed')),
      );
    } finally {
      if (labAbortRef.current === controller) {
        labAbortRef.current = null;
      }
      if (labRace.isLatest(seq) && !controller.signal.aborted) {
        setLabLoading(false);
      }
    }
  }, [
    bi,
    labModel,
    labMonthlyRequests,
    labRace,
    labSystemPrompt,
    labToolsCsv,
    labTurnIntervalSec,
  ]);

  const handleCopyOutline = useCallback(
    async (outline: string) => {
      const ok = await copyText(outline);
      if (ok) {
        message.success(
          bi('已复制建议重排大纲', 'Recommended prefix outline copied'),
        );
      } else {
        message.error(bi('复制失败，请手动选中复制', 'Failed to copy text'));
      }
    },
    [bi],
  );

  // ── Derived Summaries ──────────────────────────────────────────────────────

  const budgetStats = useMemo(() => {
    const items = budgetData?.items ?? [];
    let enabledCount = 0;
    let hardBreachCount = 0;
    let projectedBreachCount = 0;
    let totalSpentMicroUsd = 0;
    let totalLimitMicroUsd = 0;

    for (const item of items) {
      if (item.enabled) enabledCount += 1;
      if (item.status === 'hard_breach') hardBreachCount += 1;
      if (item.projectedBreach) projectedBreachCount += 1;
      totalSpentMicroUsd += item.spentMicroUsd;
      totalLimitMicroUsd += item.limitMicroUsd;
    }

    const postureTone: LiveStatusTone =
      hardBreachCount > 0
        ? 'error'
        : projectedBreachCount > 0
          ? 'warning'
          : enabledCount > 0
            ? 'online'
            : 'idle';

    return {
      total: items.length,
      enabledCount,
      hardBreachCount,
      projectedBreachCount,
      totalSpentMicroUsd,
      totalLimitMicroUsd,
      postureTone,
    };
  }, [budgetData?.items]);

  // ── Table Column Definitions ───────────────────────────────────────────────

  const budgetColumns: TableProps<QuotaBudgetEnrichedView>['columns'] = useMemo(
    () => [
      {
        title: bi('预算名称与作用域', 'Budget & Scope'),
        key: 'name',
        width: 240,
        render: (_v, row) => (
          <Space orientation="vertical" size={4}>
            <Text strong>{row.name}</Text>
            <Space size={4} wrap>
              <Tag color={scopeTagColor(row.scopeType)}>
                {scopeLabel(row.scopeType, bi)}
              </Tag>
              {row.scopeId ? (
                <Tag className="acf-qc-mono">{row.scopeId}</Tag>
              ) : null}
              <Tag>{periodLabel(row.period, bi)}</Tag>
            </Space>
          </Space>
        ),
      },
      {
        title: bi('实时消费 / 限额', 'Live Spend vs Limit'),
        key: 'spend',
        width: 260,
        render: (_v, row) => {
          const barPct = computeBudgetProgressPct(
            row.spentMicroUsd,
            row.limitMicroUsd,
          );
          const stroke = getBudgetBarStrokeToken(
            row.status,
            row.projectedBreach,
          );
          return (
            <div className="acf-qc-spend-cell">
              <div className="acf-qc-spend-header">
                <span className="acf-qc-mono">
                  <strong>{formatMicroUsdAmount(row.spentMicroUsd)}</strong> /{' '}
                  {formatMicroUsdAmount(row.limitMicroUsd)}
                </span>
                <span className="acf-qc-mono">
                  {formatPercent(row.utilizationPct, 1)}
                </span>
              </div>
              <Progress
                percent={barPct}
                showInfo={false}
                size="small"
                strokeColor={stroke}
              />
              <div className="acf-qc-spend-meta">
                <span>
                  {bi('软告警', 'Soft warn')}: {row.softWarnPct}%
                </span>
                {row.limitTokens !== null ? (
                  <span className="acf-qc-mono">
                    {formatCompactTokens(row.spentTokens)} /{' '}
                    {formatCompactTokens(row.limitTokens)} tok (
                    {formatPercent(row.tokenUtilizationPct, 1)})
                  </span>
                ) : null}
                {row.unpricedCalls > 0 ? (
                  <Tooltip
                    title={bi(
                      '存在未计价调用，当前金额为下界估计',
                      'Some calls are unpriced; spend shown is a lower bound',
                    )}
                  >
                    <Tag color="default">
                      {bi(
                        `${row.unpricedCalls} 次未计价`,
                        `${row.unpricedCalls} unpriced`,
                      )}
                    </Tag>
                  </Tooltip>
                ) : null}
              </div>
            </div>
          );
        },
      },
      {
        title: bi('周期预测与状态', 'Forecast & Status'),
        key: 'forecast',
        width: 220,
        render: (_v, row) => (
          <Space orientation="vertical" size={4}>
            <Space size={4} wrap>
              <Tag color={budgetStatusTagColor(row.status)}>
                {budgetStatusLabel(row.status, bi)}
              </Tag>
              {row.projectedBreach ? (
                <Tag
                  color="volcano"
                  icon={<FireOutlined />}
                  data-testid={`projected-breach-badge-${row.id}`}
                >
                  {bi('预计期末超限', 'Projected Breach')}
                </Tag>
              ) : null}
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('预计期末', 'Projected EOP')}:{' '}
              <span className="acf-qc-mono">
                {formatMicroUsdAmount(row.projectedEndOfPeriodMicroUsd)}
              </span>
            </Text>
            <Tooltip
              title={`${formatDateTime(row.periodStart)} — ${formatDateTime(row.periodEnd)}`}
            >
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi('周期进度', 'Period elapsed')}:{' '}
                <span className="acf-qc-mono">
                  {formatRatioAsPercent(row.elapsedFractionOfPeriod, 0)}
                </span>
              </Text>
            </Tooltip>
          </Space>
        ),
      },
      {
        title: bi('超限动作', 'Hard Action'),
        key: 'hardAction',
        width: 190,
        render: (_v, row) => (
          <Space orientation="vertical" size={4}>
            <Tag
              color={hardActionTagColor(row.hardAction)}
              data-testid={`hard-action-tag-${row.id}`}
            >
              {hardActionLabel(row.hardAction, bi)}
            </Tag>
            {row.downgradeTargetModel ? (
              <Text code style={{ fontSize: 12 }}>
                {row.downgradeTargetModel}
              </Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: bi('启用', 'Enabled'),
        key: 'enabled',
        width: 90,
        align: 'center',
        render: (_v, row) => (
          <Tooltip
            title={
              !effectiveCanManage
                ? bi('仅管理员可启停预算护栏', 'Admin role required to toggle')
                : undefined
            }
          >
            <Switch
              size="small"
              checked={row.enabled}
              disabled={!effectiveCanManage}
              loading={mutatingBudgetId === row.id}
              data-testid={`budget-toggle-${row.id}`}
              aria-label={bi(
                `切换预算 ${row.name} 状态`,
                `Toggle budget ${row.name}`,
              )}
              onChange={(checked) => void handleToggleBudget(row, checked)}
            />
          </Tooltip>
        ),
      },
      {
        title: bi('操作', 'Actions'),
        key: 'actions',
        width: 120,
        align: 'right',
        render: (_v, row) => (
          <Space size={4}>
            <Tooltip
              title={
                !effectiveCanManage
                  ? bi('仅管理员可编辑', 'Admin role required to edit')
                  : bi('编辑预算', 'Edit budget')
              }
            >
              <Button
                size="small"
                icon={<EditOutlined />}
                disabled={!effectiveCanManage}
                data-testid={`budget-edit-${row.id}`}
                aria-label={bi(`编辑 ${row.name}`, `Edit ${row.name}`)}
                onClick={() => handleOpenEditModal(row)}
              />
            </Tooltip>
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              disabled={!effectiveCanManage}
              loading={mutatingBudgetId === row.id}
              data-testid={`budget-delete-${row.id}`}
              aria-label={bi(`删除 ${row.name}`, `Delete ${row.name}`)}
              onClick={(event) => {
                if (!effectiveCanManage) return;
                void dangerPopconfirm({
                  title: bi('确认删除该预算护栏？', 'Delete this quota budget?'),
                  okText: bi('删除', 'Delete'),
                  cancelText: bi('取消', 'Cancel'),
                  event,
                }).then((confirmed) => {
                  if (confirmed) void handleDeleteBudget(row);
                });
              }}
            />
          </Space>
        ),
      },
    ],
    [
      bi,
      effectiveCanManage,
      handleDeleteBudget,
      handleOpenEditModal,
      handleToggleBudget,
      mutatingBudgetId,
    ],
  );

  const matchedBudgetColumns: TableProps<QuotaMatchedBudgetView>['columns'] =
    useMemo(
      () => [
        {
          title: bi('命中预算', 'Matched Budget'),
          key: 'name',
          render: (_v, row) => (
            <Space size={6} wrap>
              <Text strong>{row.name}</Text>
              <Tag color={scopeTagColor(row.scopeType)}>
                {scopeLabel(row.scopeType, bi)}
              </Tag>
              {row.scopeId ? (
                <Tag className="acf-qc-mono">{row.scopeId}</Tag>
              ) : null}
              <Tag>{periodLabel(row.period, bi)}</Tag>
            </Space>
          ),
        },
        {
          title: bi('模拟后总消耗 / 限额', 'Effective Spend / Limit'),
          key: 'effective',
          render: (_v, row) => (
            <span className="acf-qc-mono">
              {formatMicroUsdAmount(row.effectiveMicroUsd)} /{' '}
              {formatMicroUsdAmount(row.limitMicroUsd)} (
              {formatPercent(row.utilizationPct, 1)})
            </span>
          ),
        },
        {
          title: bi('状态与预测', 'Status & Forecast'),
          key: 'status',
          render: (_v, row) => (
            <Space size={4} wrap>
              <Tag color={budgetStatusTagColor(row.status)}>
                {budgetStatusLabel(row.status, bi)}
              </Tag>
              {row.projectedBreach ? (
                <Tag color="volcano">{bi('预计超限', 'Projected Breach')}</Tag>
              ) : null}
            </Space>
          ),
        },
        {
          title: bi('规则裁决', 'Rule Decision'),
          key: 'recommendedAction',
          align: 'right',
          render: (_v, row) => (
            <Space size={4}>
              <Tag color={decisionTagColor(row.recommendedAction)}>
                {decisionLabel(row.recommendedAction, bi)}
              </Tag>
              {row.downgradeTargetModel ? (
                <Text code style={{ fontSize: 12 }}>
                  {row.downgradeTargetModel}
                </Text>
              ) : null}
            </Space>
          ),
        },
      ],
      [bi],
    );

  const modelBreakdownColumns: TableProps<PromptCacheModelBreakdown>['columns'] =
    useMemo(
      () => [
        {
          title: bi('提供商 / 模型', 'Provider / Model'),
          key: 'model',
          render: (_v, row) => (
            <Space orientation="vertical" size={2}>
              <Space size={6} wrap>
                <Tag>{row.providerId}</Tag>
                <Text strong className="acf-qc-mono">
                  {row.model}
                </Text>
              </Space>
              <Space size={4} wrap>
                <Tag color={row.promptCacheSupported ? 'green' : 'default'}>
                  {row.promptCacheSupported
                    ? bi('支持前缀缓存', 'Cache Supported')
                    : bi('不支持缓存', 'Unsupported')}
                </Tag>
                <Tag>{row.pricingSource}</Tag>
              </Space>
            </Space>
          ),
        },
        {
          title: bi('调用量', 'Calls'),
          dataIndex: 'totalCalls',
          key: 'totalCalls',
          align: 'right',
          render: (val: number) => (
            <span className="acf-qc-mono">{groupDigits(val)}</span>
          ),
        },
        {
          title: bi('缓存命中 Token / 总输入', 'Cache Read / Total Input'),
          key: 'tokens',
          align: 'right',
          render: (_v, row) => (
            <span className="acf-qc-mono">
              {formatCompactTokens(row.cacheReadTokens)} /{' '}
              {formatCompactTokens(row.totalInputTokens)}
            </span>
          ),
        },
        {
          title: bi('命中率', 'Hit Rate'),
          key: 'hitRate',
          width: 160,
          render: (_v, row) => (
            <Space orientation="vertical" size={2} style={{ width: '100%' }}>
              <span className="acf-qc-mono">
                {formatPercent(row.cacheHitRatePct, 1)}
              </span>
              <Progress
                percent={Math.min(100, Math.max(0, row.cacheHitRatePct))}
                showInfo={false}
                size="small"
                strokeColor={getStabilityScoreStrokeToken(row.cacheHitRatePct)}
              />
            </Space>
          ),
        },
        {
          title: bi('已节省 USD', 'USD Saved'),
          key: 'saved',
          align: 'right',
          render: (_v, row) => (
            <span className="acf-qc-mono">
              {formatMicroUsdAmount(row.cacheSavingsMicroUsd)}
            </span>
          ),
        },
        {
          title: bi('错失可省 USD', 'Missed Savings'),
          key: 'missed',
          align: 'right',
          render: (_v, row) => (
            <span className="acf-qc-mono">
              {formatMicroUsdAmount(row.missedSavingsMicroUsd)}
            </span>
          ),
        },
        {
          title: bi('健康等级', 'Health'),
          dataIndex: 'healthGrade',
          key: 'healthGrade',
          align: 'right',
          render: (grade: PromptCacheHealthGrade) => (
            <Tag color={cacheHealthTagColor(grade)}>
              {cacheHealthLabel(grade, bi)}
            </Tag>
          ),
        },
      ],
      [bi],
    );

  const providerBreakdownColumns: TableProps<PromptCacheProviderBreakdown>['columns'] =
    useMemo(
      () => [
        {
          title: bi('提供商', 'Provider'),
          key: 'providerId',
          render: (_v, row) => (
            <Space size={6}>
              <Text strong className="acf-qc-mono">
                {row.providerId}
              </Text>
              <Tag>
                {bi(`${row.modelsCount} 个模型`, `${row.modelsCount} models`)}
              </Tag>
            </Space>
          ),
        },
        {
          title: bi('调用量', 'Calls'),
          dataIndex: 'totalCalls',
          key: 'totalCalls',
          align: 'right',
          render: (val: number) => (
            <span className="acf-qc-mono">{groupDigits(val)}</span>
          ),
        },
        {
          title: bi('缓存命中 Token / 总输入', 'Cache Read / Total Input'),
          key: 'tokens',
          align: 'right',
          render: (_v, row) => (
            <span className="acf-qc-mono">
              {formatCompactTokens(row.cacheReadTokens)} /{' '}
              {formatCompactTokens(row.totalInputTokens)}
            </span>
          ),
        },
        {
          title: bi('命中率', 'Hit Rate'),
          key: 'hitRate',
          width: 160,
          render: (_v, row) => (
            <Space orientation="vertical" size={2} style={{ width: '100%' }}>
              <span className="acf-qc-mono">
                {formatPercent(row.cacheHitRatePct, 1)}
              </span>
              <Progress
                percent={Math.min(100, Math.max(0, row.cacheHitRatePct))}
                showInfo={false}
                size="small"
                strokeColor={getStabilityScoreStrokeToken(row.cacheHitRatePct)}
              />
            </Space>
          ),
        },
        {
          title: bi('已节省 USD', 'USD Saved'),
          key: 'saved',
          align: 'right',
          render: (_v, row) => (
            <span className="acf-qc-mono">
              {formatMicroUsdAmount(row.cacheSavingsMicroUsd)}
            </span>
          ),
        },
        {
          title: bi('错失可省 USD', 'Missed Savings'),
          key: 'missed',
          align: 'right',
          render: (_v, row) => (
            <span className="acf-qc-mono">
              {formatMicroUsdAmount(row.missedSavingsMicroUsd)}
            </span>
          ),
        },
        {
          title: bi('健康等级', 'Health'),
          dataIndex: 'healthGrade',
          key: 'healthGrade',
          align: 'right',
          render: (grade: PromptCacheHealthGrade) => (
            <Tag color={cacheHealthTagColor(grade)}>
              {cacheHealthLabel(grade, bi)}
            </Tag>
          ),
        },
      ],
      [bi],
    );

  // ── Tab 1: Budget Guardrails & Auto-Throttle Render ────────────────────────

  const renderGuardrailsTab = () => (
    <Space
      orientation="vertical"
      size={compact ? 12 : 16}
      style={{ width: '100%' }}
      data-testid="quota-guardrails-section"
    >
      {/* Toolbar */}
      <div className="acf-qc-toolbar">
        <div className="acf-qc-toolbar-left">
          <LiveStatusPulse
            status={budgetStats.postureTone}
            variant="pill"
            size="sm"
            label={
              budgetStats.hardBreachCount > 0
                ? bi(
                    `${budgetStats.hardBreachCount} 条预算已超限`,
                    `${budgetStats.hardBreachCount} Hard Breach`,
                  )
                : budgetStats.projectedBreachCount > 0
                  ? bi(
                      `${budgetStats.projectedBreachCount} 条预计超限`,
                      `${budgetStats.projectedBreachCount} Projected Breach`,
                    )
                  : bi(
                      `${budgetStats.enabledCount} 条护栏生效中`,
                      `${budgetStats.enabledCount} Guardrails Active`,
                    )
            }
          />
          <Select<'all' | QuotaScopeType>
            size="small"
            style={{ minWidth: 130 }}
            value={scopeFilter}
            onChange={(val) => setScopeFilter(val)}
            aria-label={bi('按作用域筛选', 'Filter by scope')}
            data-testid="quota-scope-filter"
            options={[
              { value: 'all', label: bi('全部作用域', 'All Scopes') },
              ...QUOTA_SCOPE_TYPES.map((s) => ({
                value: s,
                label: scopeLabel(s, bi),
              })),
            ]}
          />
          <Select<'all' | QuotaPeriod>
            size="small"
            style={{ minWidth: 120 }}
            value={periodFilter}
            onChange={(val) => setPeriodFilter(val)}
            aria-label={bi('按周期筛选', 'Filter by period')}
            data-testid="quota-period-filter"
            options={[
              { value: 'all', label: bi('全部周期', 'All Periods') },
              ...QUOTA_PERIODS.map((p) => ({
                value: p,
                label: periodLabel(p, bi),
              })),
            ]}
          />
        </div>
        <div className="acf-qc-toolbar-right">
          {budgetData?.evaluatedAt ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
              {formatDateTime(budgetData.evaluatedAt)}
            </Text>
          ) : null}
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={budgetsLoading}
            onClick={() => void loadBudgets()}
            data-testid="quota-refresh-btn"
          >
            {bi('刷新', 'Refresh')}
          </Button>
          <Tooltip
            title={
              !effectiveCanManage
                ? bi(
                    '仅管理员可新增或修改预算护栏',
                    'Admin role required to create or modify budgets',
                  )
                : undefined
            }
          >
            <Button
              type="primary"
              size="small"
              icon={<PlusOutlined />}
              disabled={!effectiveCanManage}
              onClick={handleOpenCreateModal}
              data-testid="quota-create-btn"
            >
              {bi('新建预算护栏', 'Create Budget')}
            </Button>
          </Tooltip>
        </div>
      </div>

      {!effectiveCanManage ? (
        <div className="acf-qc-readonly-note" data-testid="quota-readonly-note">
          <LockOutlined />
          <span>
            {bi(
              '当前为只读视图：仅管理员可创建、编辑、启停或删除预算护栏；您仍可使用下方的「预检配额评估器」进行模拟评估。',
              'Read-only mode: Admin permissions are required to create, edit, toggle, or delete budgets. You can still run Pre-Flight Quota Evaluator simulations below.',
            )}
          </span>
        </div>
      ) : null}

      {budgetData?.ledgerDegraded ? (
        <Alert
          type="warning"
          showIcon
          title={bi(
            '用量账本处于降级状态，当前实时消费统计可能滞后。',
            'Usage ledger is degraded; live spend figures may be incomplete.',
          )}
        />
      ) : null}

      {budgetsError ? (
        <StateError error={budgetsError} onRetry={() => void loadBudgets()} />
      ) : null}

      {/* KPI Strip */}
      <div className="acf-qc-kpi-grid" data-testid="quota-kpi-grid">
        <div className="acf-qc-kpi-card">
          <span className="acf-qc-kpi-label">
            {bi('生效护栏 / 总数', 'Active / Total Budgets')}
          </span>
          <span className="acf-qc-kpi-value">
            {budgetStats.enabledCount} / {budgetStats.total}
          </span>
          <span className="acf-qc-kpi-sub">
            {bi(
              '覆盖组织、项目、员工与用户',
              'Org, project, employee & user scopes',
            )}
          </span>
        </div>

        <div className="acf-qc-kpi-card">
          <span className="acf-qc-kpi-label">
            {bi('已触发硬超限', 'Hard Breaches')}
          </span>
          <span
            className={
              budgetStats.hardBreachCount > 0
                ? 'acf-qc-kpi-value acf-qc-kpi-value--danger'
                : 'acf-qc-kpi-value acf-qc-kpi-value--success'
            }
          >
            {budgetStats.hardBreachCount}
          </span>
          <span className="acf-qc-kpi-sub">
            {bi('按最严策略 fail-closed 生效', 'Enforced fail-closed by strictest rule')}
          </span>
        </div>

        <div className="acf-qc-kpi-card">
          <span className="acf-qc-kpi-label">
            {bi('预计期末超限', 'Projected Breaches')}
          </span>
          <span
            className={
              budgetStats.projectedBreachCount > 0
                ? 'acf-qc-kpi-value acf-qc-kpi-value--warning'
                : 'acf-qc-kpi-value'
            }
          >
            {budgetStats.projectedBreachCount}
          </span>
          <span className="acf-qc-kpi-sub">
            {bi('基于当前周期消耗速率线性外推', 'Linear run-rate forecast to period end')}
          </span>
        </div>

        <div className="acf-qc-kpi-card">
          <span className="acf-qc-kpi-label">
            {bi('跟踪总消费 / 总限额', 'Tracked Spend / Limit')}
          </span>
          <span className="acf-qc-kpi-value">
            {formatMicroUsdAmount(budgetStats.totalSpentMicroUsd)}
          </span>
          <span className="acf-qc-kpi-sub acf-qc-mono">
            {bi('汇总上限', 'Combined limit')}:{' '}
            {formatMicroUsdAmount(budgetStats.totalLimitMicroUsd)}
          </span>
        </div>
      </div>

      {/* Budgets Table */}
      <Card
        size="small"
        title={
          <Space size={8}>
            <SafetyCertificateOutlined />
            <span>
              {bi('多作用域预算护栏清单', 'Multi-Scope Budget Guardrails')}
            </span>
          </Space>
        }
      >
        {budgetsLoading && !budgetData ? (
          <Skeleton active paragraph={{ rows: 4 }} />
        ) : (
          <Table<QuotaBudgetEnrichedView>
            data-testid="quota-budgets-table"
            rowKey={(row) => row.id}
            columns={budgetColumns}
            dataSource={budgetData?.items ?? []}
            loading={budgetsLoading}
            size="small"
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: 1040 }}
            locale={{
              emptyText: (
                <Empty
                  description={bi(
                    '暂未配置预算护栏，点击右上角创建第一条护栏规则。',
                    'No quota budgets configured yet. Click Create Budget to add your first guardrail.',
                  )}
                />
              ),
            }}
          />
        )}
      </Card>

      {/* Pre-Flight Quota Evaluator Mini-Card */}
      <Card
        size="small"
        data-testid="preflight-evaluator-card"
        title={
          <Space size={8}>
            <ThunderboltOutlined />
            <span>
              {bi(
                '预检配额评估器 (Pre-Flight Quota Evaluator)',
                'Pre-Flight Quota Evaluator',
              )}
            </span>
          </Space>
        }
        extra={
          <Text type="secondary" style={{ fontSize: 12 }}>
            {bi(
              '多规则冲突按 block > require_approval > downgrade_model > warn_only > allow 裁决',
              'Strictest rule wins: block > require_approval > downgrade_model > warn_only > allow',
            )}
          </Text>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <div className="acf-qc-evaluator-grid">
            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-eval-project">
                {bi('项目 ID (可选)', 'Project ID (optional)')}
              </label>
              <Input
                id="acf-eval-project"
                size="small"
                placeholder="proj-checkout"
                value={evalProjectId}
                onChange={(e) => setEvalProjectId(e.target.value)}
                data-testid="eval-project-input"
              />
            </div>

            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-eval-employee">
                {bi('员工 ID (可选)', 'Employee ID (optional)')}
              </label>
              <Input
                id="acf-eval-employee"
                size="small"
                placeholder="emp-finops-01"
                value={evalEmployeeId}
                onChange={(e) => setEvalEmployeeId(e.target.value)}
                data-testid="eval-employee-input"
              />
            </div>

            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-eval-user">
                {bi('用户 ID (可选)', 'User ID (optional)')}
              </label>
              <Input
                id="acf-eval-user"
                size="small"
                placeholder="42"
                value={evalUserId}
                onChange={(e) => setEvalUserId(e.target.value)}
                data-testid="eval-user-input"
              />
            </div>

            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-eval-usd">
                {bi('预估单次花费 (USD)', 'Estimated Cost (USD)')}
              </label>
              <InputNumber
                id="acf-eval-usd"
                size="small"
                min={0}
                step={0.1}
                precision={4}
                style={{ width: '100%' }}
                value={evalEstUsd}
                onChange={(val) => setEvalEstUsd(typeof val === 'number' ? val : 0)}
                data-testid="eval-usd-input"
              />
            </div>

            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-eval-tokens">
                {bi('预估 Token 数', 'Estimated Tokens')}
              </label>
              <Space.Compact style={{ width: '100%' }}>
                <InputNumber
                  id="acf-eval-tokens"
                  size="small"
                  min={0}
                  step={1000}
                  style={{ width: '100%' }}
                  value={evalEstTokens}
                  onChange={(val) =>
                    setEvalEstTokens(typeof val === 'number' ? val : 0)
                  }
                  data-testid="eval-tokens-input"
                />
                <Button
                  type="primary"
                  size="small"
                  loading={evalLoading}
                  onClick={() => void handleEvaluateQuota()}
                  data-testid="eval-submit-btn"
                >
                  {bi('模拟预检', 'Evaluate')}
                </Button>
              </Space.Compact>
            </div>
          </div>

          {evalError ? (
            <Alert type="error" showIcon title={evalError} />
          ) : null}

          {evalResult ? (
            <Space
              orientation="vertical"
              size={12}
              style={{ width: '100%' }}
              data-testid="eval-result-box"
            >
              <div className={decisionBannerClass(evalResult.decision)}>
                <Space orientation="vertical" size={2}>
                  <Space size={8} wrap>
                    <span className="acf-qc-decision-title">
                      {bi('最严胜出裁决', 'Strictest Winning Decision')}:
                    </span>
                    <Tag
                      color={decisionTagColor(evalResult.decision)}
                      data-testid="eval-winning-decision"
                    >
                      {decisionLabel(evalResult.decision, bi)}
                    </Tag>
                    {evalResult.downgradeTargetModel ? (
                      <Tag
                        color="blue"
                        className="acf-qc-mono"
                        data-testid="eval-downgrade-target"
                      >
                        {bi('降级目标', 'Target')}:{' '}
                        {evalResult.downgradeTargetModel}
                      </Tag>
                    ) : null}
                  </Space>
                  <span className="acf-qc-decision-sub">
                    {bi(
                      `共命中 ${evalResult.matchedBudgets.length} 条启用中的预算规则 · 评估时间 ${formatDateTime(evalResult.evaluatedAt)}`,
                      `Matched ${evalResult.matchedBudgets.length} active budget rule(s) at ${formatDateTime(evalResult.evaluatedAt)}`,
                    )}
                  </span>
                </Space>
                {evalResult.ledgerDegraded ? (
                  <Tag color="orange" icon={<WarningOutlined />}>
                    {bi('账本降级模式', 'Ledger Degraded')}
                  </Tag>
                ) : null}
              </div>

              {evalResult.matchedBudgets.length > 0 ? (
                <Table<QuotaMatchedBudgetView>
                  data-testid="eval-matched-table"
                  rowKey={(row) => row.budgetId}
                  columns={matchedBudgetColumns}
                  dataSource={evalResult.matchedBudgets}
                  size="small"
                  pagination={false}
                  scroll={{ x: 820 }}
                />
              ) : (
                <Alert
                  type="info"
                  showIcon
                  title={bi(
                    '当前上下文未命中任何启用的预算护栏，将直接放行。',
                    'No active budget guardrails matched this request context; request is allowed.',
                  )}
                />
              )}
            </Space>
          ) : null}
        </Space>
      </Card>
    </Space>
  );

  // ── Tab 2: Prompt-Cache Prefix Stability Advisor Render ────────────────────

  const renderPromptCacheTab = () => {
    const summary = cacheReport?.summary;
    const hitPct = summary?.cacheHitRatePct ?? 0;
    const hitValueClass =
      hitPct >= 65
        ? 'acf-qc-kpi-value acf-qc-kpi-value--success'
        : hitPct >= 35
          ? 'acf-qc-kpi-value acf-qc-kpi-value--warning'
          : 'acf-qc-kpi-value acf-qc-kpi-value--danger';

    return (
      <Space
        orientation="vertical"
        size={compact ? 12 : 16}
        style={{ width: '100%' }}
        data-testid="prompt-cache-advisor-section"
      >
        {!effectiveCanManage ? (
          <Alert
            type="info"
            showIcon
            data-testid="cache-report-admin-notice"
            title={bi(
              '全租户缓存命中报表仅管理员可查看',
              'Tenant-wide prompt-cache telemetry requires Administrator permissions',
            )}
            description={bi(
              '当前账号为只读成员，已跳过管理员缓存报表查询；下方的 Prompt 前缀稳定性诊断实验室仍可直接使用。',
              'Read-only users cannot query the admin prompt-cache report. You can still use the Prompt Prefix Analyzer Lab below.',
            )}
          />
        ) : (
          <>
        {/* Toolbar */}
        <div className="acf-qc-toolbar">
          <div className="acf-qc-toolbar-left">
            <LiveStatusPulse
              status={
                summary
                  ? cacheHealthPulseTone(summary.healthGrade)
                  : 'idle'
              }
              variant="pill"
              size="sm"
              label={
                summary
                  ? bi(
                      `缓存健康度：${cacheHealthLabel(summary.healthGrade, bi)}`,
                      `Cache Health: ${cacheHealthLabel(summary.healthGrade, bi)}`,
                    )
                  : bi('等待拉取缓存报告', 'Loading Cache Report')
              }
            />
            <Segmented<PromptCacheWindowDays>
              size="small"
              value={cacheWindowDays}
              onChange={(val) => setCacheWindowDays(val)}
              data-testid="cache-window-segmented"
              options={PROMPT_CACHE_WINDOW_PRESETS.map((days) => ({
                value: days,
                label: bi(`近 ${days} 天`, `${days}d`),
              }))}
            />
          </div>
          <div className="acf-qc-toolbar-right">
            {cacheReport?.generatedAt ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
                {formatDateTime(cacheReport.generatedAt)}
              </Text>
            ) : null}
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={cacheLoading}
              onClick={() => void loadCacheReport()}
              data-testid="cache-refresh-btn"
            >
              {bi('刷新', 'Refresh')}
            </Button>
          </div>
        </div>

        {cacheReport?.degraded ? (
          <Alert
            type="warning"
            showIcon
            title={bi(
              '缓存用量查询处于降级状态',
              'Prompt-cache telemetry query is degraded',
            )}
            description={
              cacheReport.degradedReason ??
              bi(
                '当前返回空降级报表，前缀稳定性实验室仍可正常使用。',
                'Showing empty degraded report; the Prompt Prefix Lab below remains fully available.',
              )
            }
          />
        ) : null}

        {cacheError ? (
          <StateError
            error={cacheError}
            onRetry={() => void loadCacheReport()}
          />
        ) : null}

        {/* Real 14d KPI Cards */}
        {cacheLoading && !cacheReport ? (
          <Skeleton active paragraph={{ rows: 3 }} />
        ) : (
          <div className="acf-qc-kpi-grid" data-testid="cache-kpi-grid">
            <div className="acf-qc-kpi-card">
              <div className="acf-qc-kpi-label">
                <span>
                  {bi(
                    `近 ${cacheReport?.windowDays ?? cacheWindowDays} 天缓存命中率`,
                    `${cacheReport?.windowDays ?? cacheWindowDays}d Cache Hit Rate`,
                  )}
                </span>
                {summary ? (
                  <Tag color={cacheHealthTagColor(summary.healthGrade)}>
                    {cacheHealthLabel(summary.healthGrade, bi)}
                  </Tag>
                ) : null}
              </div>
              <span
                className={hitValueClass}
                data-testid="cache-kpi-hit-rate"
              >
                {formatPercent(summary?.cacheHitRatePct ?? 0, 1)}
              </span>
              <span className="acf-qc-kpi-sub acf-qc-mono">
                {formatCompactTokens(summary?.cacheReadTokens ?? 0)} /{' '}
                {formatCompactTokens(summary?.totalInputTokens ?? 0)}{' '}
                {bi('输入 Token', 'input tok')} · {bi('目标', 'Target')}{' '}
                {formatPercent(summary?.targetCacheHitRatePct ?? 75, 0)}
              </span>
            </div>

            <div className="acf-qc-kpi-card">
              <span className="acf-qc-kpi-label">
                {bi('已实现缓存节省 (USD)', 'Realized USD Saved')}
              </span>
              <span
                className="acf-qc-kpi-value acf-qc-kpi-value--success"
                data-testid="cache-kpi-usd-saved"
              >
                {formatMicroUsdAmount(summary?.cacheSavingsMicroUsd ?? 0)}
              </span>
              <span className="acf-qc-kpi-sub acf-qc-mono">
                {bi('覆盖调用', 'Across')}{' '}
                {groupDigits(summary?.totalCalls ?? 0)}{' '}
                {bi('次请求', 'calls')}
              </span>
            </div>

            <div className="acf-qc-kpi-card">
              <span className="acf-qc-kpi-label">
                {bi('估算错失可省 (USD)', 'Estimated Missed Savings')}
              </span>
              <span
                className={
                  (summary?.missedSavingsMicroUsd ?? 0) > 0
                    ? 'acf-qc-kpi-value acf-qc-kpi-value--warning'
                    : 'acf-qc-kpi-value'
                }
                data-testid="cache-kpi-missed-savings"
              >
                {formatMicroUsdAmount(summary?.missedSavingsMicroUsd ?? 0)}
              </span>
              <span className="acf-qc-kpi-sub acf-qc-mono">
                {bi('折合月度错失', 'Est. monthly missed')}:{' '}
                {formatMicroUsdAmount(
                  summary?.estimatedMonthlyMissedSavingsMicroUsd ?? 0,
                )}
                /mo
              </span>
            </div>

            <div className="acf-qc-kpi-card">
              <span className="acf-qc-kpi-label">
                {bi('未命中输入 Token 量', 'Uncached Input Tokens')}
              </span>
              <span className="acf-qc-kpi-value">
                {formatCompactTokens(summary?.uncachedInputTokens ?? 0)}
              </span>
              <span className="acf-qc-kpi-sub">
                {(summary?.unpricedModelCount ?? 0) > 0
                  ? bi(
                      `含 ${summary?.unpricedModelCount} 个未定价模型`,
                      `${summary?.unpricedModelCount} unpriced model(s)`,
                    )
                  : bi(
                      `已命中 ${formatCompactTokens(summary?.cacheReadTokens ?? 0)} Token`,
                      `${formatCompactTokens(summary?.cacheReadTokens ?? 0)} cached tokens`,
                    )}
              </span>
            </div>
          </div>
        )}

        {cacheReport && cacheReport.recommendations.length > 0 ? (
          <Alert
            type="info"
            showIcon
            title={bi('缓存优化建议', 'Cache Optimization Recommendations')}
            description={
              <ul className="acf-qc-recommendations">
                {cacheReport.recommendations.map((rec, idx) => (
                  <li key={idx}>{rec}</li>
                ))}
              </ul>
            }
          />
        ) : null}

        {/* Per-Provider / Per-Model Breakdown Table */}
        <Card
          size="small"
          title={bi(
            '按模型 / 提供商缓存命中明细',
            'Cache Hit-Rate Breakdown by Model & Provider',
          )}
          extra={
            <Segmented<'model' | 'provider'>
              size="small"
              value={breakdownView}
              onChange={(val) => setBreakdownView(val)}
              data-testid="cache-breakdown-toggle"
              options={[
                { value: 'model', label: bi('按模型', 'By Model') },
                { value: 'provider', label: bi('按提供商', 'By Provider') },
              ]}
            />
          }
        >
          {breakdownView === 'model' ? (
            <Table<PromptCacheModelBreakdown>
              data-testid="cache-model-table"
              rowKey={(row) => `${row.providerId}::${row.model}`}
              columns={modelBreakdownColumns}
              dataSource={cacheReport?.byModel ?? []}
              loading={cacheLoading}
              size="small"
              pagination={{ pageSize: 8, hideOnSinglePage: true }}
              scroll={{ x: 920 }}
              locale={{
                emptyText: (
                  <Empty
                    description={bi(
                      '统计窗口内暂无 LLM 调用缓存明细。',
                      'No prompt-cache usage records in this window yet.',
                    )}
                  />
                ),
              }}
            />
          ) : (
            <Table<PromptCacheProviderBreakdown>
              data-testid="cache-provider-table"
              rowKey={(row) => row.providerId}
              columns={providerBreakdownColumns}
              dataSource={cacheReport?.byProvider ?? []}
              loading={cacheLoading}
              size="small"
              pagination={{ pageSize: 8, hideOnSinglePage: true }}
              scroll={{ x: 860 }}
              locale={{
                emptyText: (
                  <Empty
                    description={bi(
                      '统计窗口内暂无提供商缓存统计。',
                      'No provider cache metrics in this window yet.',
                    )}
                  />
                ),
              }}
            />
          )}
        </Card>
          </>
        )}

        {/* Interactive Analyze Prompt Prefix Lab */}
        <Card
          size="small"
          data-testid="prompt-prefix-lab-card"
          title={
            <Space size={8}>
              <ExperimentOutlined />
              <span>
                {bi(
                  'Prompt 前缀稳定性诊断实验室 (Analyze Prompt Prefix)',
                  'Analyze Prompt Prefix Lab',
                )}
              </span>
            </Space>
          }
          extra={
            <Button
              size="small"
              onClick={handleLoadSamplePrompt}
              data-testid="lab-load-sample-btn"
            >
              {bi('填充反模式示例', 'Load Unstable Sample')}
            </Button>
          }
        >
          <div className="acf-qc-lab-grid">
            {/* Left Input Pane */}
            <div className="acf-qc-lab-pane">
              <div className="acf-qc-field">
                <label className="acf-qc-field-label" htmlFor="acf-lab-prompt">
                  {bi('System Prompt 原文', 'System Prompt')}
                </label>
                <Input.TextArea
                  id="acf-lab-prompt"
                  rows={8}
                  value={labSystemPrompt}
                  onChange={(e) => setLabSystemPrompt(e.target.value)}
                  placeholder={bi(
                    '粘贴完整 System Prompt（支持检测头部时间戳、随机 UUID、前置动态 RAG、最小 Token 阈值等反模式）...',
                    'Paste full System Prompt to inspect timestamps, random IDs, dynamic RAG placement, and min-token thresholds...',
                  )}
                  data-testid="lab-system-prompt-input"
                />
              </div>

              <div className="acf-qc-field">
                <label className="acf-qc-field-label" htmlFor="acf-lab-tools">
                  {bi(
                    '工具名称列表（逗号分隔，保留当前顺序）',
                    'Tool Names (comma-separated, original order preserved)',
                  )}
                </label>
                <Input
                  id="acf-lab-tools"
                  value={labToolsCsv}
                  onChange={(e) => setLabToolsCsv(e.target.value)}
                  placeholder="search_web, read_file, run_sql"
                  data-testid="lab-tools-input"
                />
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                  gap: 12,
                }}
              >
                <div className="acf-qc-field">
                  <label
                    className="acf-qc-field-label"
                    htmlFor="acf-lab-interval"
                  >
                    {bi(
                      '中位轮次间隔 (秒)',
                      'Median Turn Interval (sec)',
                    )}
                  </label>
                  <InputNumber
                    id="acf-lab-interval"
                    min={0}
                    step={30}
                    style={{ width: '100%' }}
                    value={labTurnIntervalSec}
                    onChange={(val) =>
                      setLabTurnIntervalSec(typeof val === 'number' ? val : 0)
                    }
                    data-testid="lab-interval-input"
                  />
                </div>

                <div className="acf-qc-field">
                  <label
                    className="acf-qc-field-label"
                    htmlFor="acf-lab-requests"
                  >
                    {bi('月请求量估算', 'Monthly Requests')}
                  </label>
                  <InputNumber
                    id="acf-lab-requests"
                    min={1}
                    max={100_000_000}
                    step={1000}
                    style={{ width: '100%' }}
                    value={labMonthlyRequests}
                    onChange={(val) =>
                      setLabMonthlyRequests(
                        typeof val === 'number'
                          ? val
                          : DEFAULT_MONTHLY_REQUESTS,
                      )
                    }
                    data-testid="lab-monthly-requests-input"
                  />
                </div>

                <div className="acf-qc-field">
                  <label className="acf-qc-field-label" htmlFor="acf-lab-model">
                    {bi('目标模型 (可选)', 'Target Model (optional)')}
                  </label>
                  <Input
                    id="acf-lab-model"
                    value={labModel}
                    onChange={(e) => setLabModel(e.target.value)}
                    placeholder="claude-sonnet-4-6"
                    data-testid="lab-model-input"
                  />
                </div>
              </div>

              {labError ? (
                <Alert type="error" showIcon title={labError} />
              ) : null}

              <div>
                <Button
                  type="primary"
                  icon={<ExperimentOutlined />}
                  loading={labLoading}
                  onClick={() => void handleAnalyzePrefix()}
                  data-testid="lab-analyze-btn"
                >
                  {bi('分析前缀稳定性', 'Analyze Prompt Prefix')}
                </Button>
              </div>
            </div>

            {/* Right Analysis Results Pane */}
            <div className="acf-qc-lab-pane" data-testid="lab-result-pane">
              {!labResult ? (
                <Empty
                  description={bi(
                    '输入 System Prompt 并点击「分析前缀稳定性」，获取稳定性评分、反模式诊断与推荐重排方案。',
                    'Enter a System Prompt and click Analyze Prompt Prefix to inspect stability score, anti-pattern findings, and reordered layout plan.',
                  )}
                />
              ) : (
                <>
                  {/* Stability Score & Projected Monthly Savings Hero */}
                  <div className="acf-qc-score-hero">
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <Progress
                        type="circle"
                        size={96}
                        percent={Math.min(
                          100,
                          Math.max(0, labResult.stabilityScore),
                        )}
                        strokeColor={getStabilityScoreStrokeToken(
                          labResult.stabilityScore,
                        )}
                        format={(pct) => (
                          <span
                            className="acf-qc-mono"
                            data-testid="lab-stability-score"
                          >
                            {pct}
                          </span>
                        )}
                      />
                      <Tag
                        color={stabilityGradeTagColor(labResult.grade)}
                        data-testid="lab-stability-grade"
                      >
                        {stabilityGradeLabel(labResult.grade, bi)}
                      </Tag>
                    </div>

                    <div className="acf-qc-score-metrics">
                      <div className="acf-qc-metric-box acf-qc-metric-box--highlight">
                        <span className="acf-qc-metric-box-label">
                          {bi(
                            '预计月度可省 (USD)',
                            'Projected Monthly Savings',
                          )}
                        </span>
                        <span
                          className="acf-qc-metric-box-value"
                          data-testid="lab-projected-monthly-savings"
                        >
                          {formatMicroUsdAmount(
                            labResult.projectedMonthlySavingsMicroUsd,
                          )}
                        </span>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {groupDigits(
                            labResult.savingsAssumptions.monthlyRequests,
                          )}{' '}
                          {bi('次/月', 'req/mo')} ·{' '}
                          {labResult.savingsAssumptions.model ??
                            labResult.savingsAssumptions.pricingSource}
                        </Text>
                      </div>

                      <div className="acf-qc-metric-box">
                        <span className="acf-qc-metric-box-label">
                          {bi('预计缓存命中率提升', 'Projected Hit-Rate Lift')}
                        </span>
                        <span className="acf-qc-metric-box-value">
                          {formatPercent(labResult.baselineHitRatePct, 1)} →{' '}
                          {formatPercent(labResult.projectedHitRatePct, 1)}
                        </span>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          +{formatPercent(labResult.projectedHitRateLiftPct, 1)}{' '}
                          {bi('潜在增益', 'expected lift')}
                        </Text>
                      </div>

                      <div className="acf-qc-metric-box">
                        <span className="acf-qc-metric-box-label">
                          {bi('估算前缀 Token', 'Estimated Prefix Tokens')}
                        </span>
                        <span className="acf-qc-metric-box-value">
                          {formatCompactTokens(labResult.estimatedPrefixTokens)}
                        </span>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {bi('缓存最小阈值', 'Min cache threshold')}:{' '}
                          {groupDigits(labResult.cacheMinTokensThreshold)} tok
                        </Text>
                      </div>

                      <div className="acf-qc-metric-box">
                        <span className="acf-qc-metric-box-label">
                          {bi('可缓存前缀占比', 'Cacheable Prefix Share')}
                        </span>
                        <span className="acf-qc-metric-box-value">
                          {formatRatioAsPercent(
                            labResult.reorderedPrefixPlan.cacheablePrefixRatio,
                            1,
                          )}
                        </span>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {formatCompactTokens(
                            labResult.reorderedPrefixPlan.cacheablePrefixTokens,
                          )}{' '}
                          tok · TTL {labResult.ephemeralTtlThresholdSec}s
                        </Text>
                      </div>
                    </div>
                  </div>

                  {/* Anti-Pattern Findings */}
                  <div data-testid="lab-findings-section">
                    <Text strong style={{ display: 'block', marginBottom: 8 }}>
                      {bi(
                        `检出的前缀反模式 (${labResult.findings.length})`,
                        `Detected Anti-Patterns (${labResult.findings.length})`,
                      )}
                    </Text>
                    {labResult.findings.length === 0 ? (
                      <Alert
                        type="success"
                        showIcon
                        icon={<CheckCircleOutlined />}
                        title={bi(
                          '未检出缓存失效反模式，当前前缀布局具有良好的缓存稳定性。',
                          'No cache-busting anti-patterns detected; prefix layout is stable.',
                        )}
                      />
                    ) : (
                      <div className="acf-qc-finding-list">
                        {labResult.findings.map((finding, idx) => (
                          <div
                            key={`${finding.code}-${idx}`}
                            className={`acf-qc-finding-card acf-qc-finding-card--${finding.severity}`}
                            data-testid={`lab-finding-${finding.code}`}
                          >
                            <div className="acf-qc-finding-head">
                              <Space size={6} wrap>
                                <Tag color={findingSeverityColor(finding.severity)}>
                                  {findingSeverityLabel(finding.severity, bi)}
                                </Tag>
                                <Tag className="acf-qc-mono">{finding.code}</Tag>
                                <span className="acf-qc-finding-title">
                                  {finding.title ||
                                    antiPatternShortLabel(finding.code, bi)}
                                </span>
                              </Space>
                              <Space size={6}>
                                <span className="acf-qc-pill acf-qc-pill--danger acf-qc-mono">
                                  -{finding.scorePenalty} pts
                                </span>
                                <span className="acf-qc-pill acf-qc-pill--warning acf-qc-mono">
                                  -{formatPercent(finding.estimatedHitRateImpactPct, 1)}{' '}
                                  {bi('命中', 'hit')}
                                </span>
                              </Space>
                            </div>
                            <p className="acf-qc-finding-detail">
                              {finding.detail}
                            </p>
                            {finding.evidenceSnippet ? (
                              <pre className="acf-qc-code-snippet">
                                {finding.evidenceSnippet}
                              </pre>
                            ) : null}
                            <div className="acf-qc-remediation">
                              <strong>{bi('修复建议', 'Remediation')}:</strong>{' '}
                              {finding.remediation}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Reordered Prefix Layout Plan */}
                  <div data-testid="lab-reordered-plan">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginBottom: 8,
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <Text strong>
                        {bi(
                          '推荐前缀重排布局计划',
                          'Reordered Prefix Layout Plan',
                        )}
                      </Text>
                      <Space size={8}>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {bi('分析于', 'Analyzed')}{' '}
                          {formatDateTime(labResult.analyzedAt)}
                        </Text>
                        {labResult.reorderedPrefixPlan.recommendedOutline ? (
                          <Button
                            size="small"
                            icon={<CopyOutlined />}
                            onClick={() =>
                              void handleCopyOutline(
                                labResult.reorderedPrefixPlan
                                  .recommendedOutline,
                              )
                            }
                            data-testid="lab-copy-outline-btn"
                          >
                            {bi('复制建议大纲', 'Copy Outline')}
                          </Button>
                        ) : null}
                      </Space>
                    </div>

                    <div className="acf-qc-layout-list">
                      {labResult.reorderedPrefixPlan.segments.map((seg, idx) => {
                        const diff = labResult.reorderedPrefixPlan.layoutDiff.find(
                          (d) => d.segmentKind === seg.kind,
                        );
                        return (
                          <div
                            key={`${seg.kind}-${idx}`}
                            className={`acf-qc-layout-segment ${
                              seg.cacheable
                                ? 'acf-qc-layout-segment--cacheable'
                                : 'acf-qc-layout-segment--volatile'
                            }`}
                            data-testid={`lab-layout-segment-${seg.kind}`}
                          >
                            <div className="acf-qc-layout-segment-head">
                              <Space size={6} wrap>
                                <span className="acf-qc-mono">#{idx + 1}</span>
                                <span>{seg.label}</span>
                                <Tag color={seg.cacheable ? 'green' : 'orange'}>
                                  {seg.cacheable
                                    ? bi('可缓存前缀', 'Cacheable Prefix')
                                    : bi('动态尾部', 'Dynamic Tail')}
                                </Tag>
                                {diff?.moved ? (
                                  <Tag color="blue" className="acf-qc-mono">
                                    {bi('重排', 'Moved')}: #{diff.currentPosition} → #
                                    {diff.recommendedPosition}
                                  </Tag>
                                ) : null}
                              </Space>
                              <span className="acf-qc-mono">
                                ~{formatCompactTokens(seg.estimatedTokens)} tok
                              </span>
                            </div>
                            {seg.preview ? (
                              <span className="acf-qc-layout-segment-preview">
                                {seg.preview}
                              </span>
                            ) : null}
                            {diff?.moved && diff.reason ? (
                              <Text type="secondary" style={{ fontSize: 11 }}>
                                {diff.reason}
                              </Text>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>

                    {labResult.reorderedPrefixPlan.sortedToolNames.length > 0 ? (
                      <div style={{ marginTop: 10 }}>
                        <Text
                          type="secondary"
                          style={{
                            fontSize: 12,
                            display: 'block',
                            marginBottom: 4,
                          }}
                        >
                          {bi(
                            '确定性排序后的工具清单：',
                            'Deterministic Sorted Tool Names:',
                          )}
                        </Text>
                        <Space size={4} wrap>
                          {labResult.reorderedPrefixPlan.sortedToolNames.map(
                            (tool) => (
                              <Tag key={tool} className="acf-qc-mono">
                                {tool}
                              </Tag>
                            ),
                          )}
                        </Space>
                      </div>
                    ) : null}

                    {labResult.reorderedPrefixPlan.recommendedOutline ? (
                      <pre
                        className="acf-qc-code-snippet"
                        style={{ marginTop: 10 }}
                        data-testid="lab-recommended-outline"
                      >
                        {labResult.reorderedPrefixPlan.recommendedOutline}
                      </pre>
                    ) : null}

                    <Text
                      type="secondary"
                      style={{ fontSize: 11, display: 'block', marginTop: 8 }}
                    >
                      {bi(
                        `计价假设：标准输入 ${formatUsdAmount(microUsdToUsd(labResult.savingsAssumptions.inputMicroUsdPer1k))}/1K tok，缓存命中读取 ${formatUsdAmount(microUsdToUsd(labResult.savingsAssumptions.cacheReadMicroUsdPer1k))}/1K tok`,
                        `Pricing assumptions: standard input ${formatUsdAmount(microUsdToUsd(labResult.savingsAssumptions.inputMicroUsdPer1k))}/1K tok, cache read ${formatUsdAmount(microUsdToUsd(labResult.savingsAssumptions.cacheReadMicroUsdPer1k))}/1K tok`,
                      )}
                    </Text>
                  </div>
                </>
              )}
            </div>
          </div>
        </Card>
      </Space>
    );
  };

  // ── Budget Create / Edit Modal ─────────────────────────────────────────────

  const renderBudgetModal = () => {
    const previewMicroUsd = usdToMicroUsd(budgetForm.limitUsd);
    return (
      <Modal
        open={modalOpen}
        destroyOnHidden
        title={
          editingBudget
            ? bi('编辑预算护栏', 'Edit Quota Budget')
            : bi('新建预算护栏', 'Create Quota Budget')
        }
        okText={bi('保存', 'Save')}
        cancelText={bi('取消', 'Cancel')}
        confirmLoading={savingBudget}
        onOk={() => void handleSaveBudget()}
        onCancel={() => setModalOpen(false)}
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {budgetFormError ? (
            <Alert
              type="error"
              showIcon
              title={budgetFormError}
              data-testid="budget-form-error"
            />
          ) : null}

          <div className="acf-qc-field">
            <label className="acf-qc-field-label" htmlFor="acf-bf-name">
              {bi('预算名称 *', 'Budget Name *')}
            </label>
            <Input
              id="acf-bf-name"
              maxLength={160}
              value={budgetForm.name}
              onChange={(e) =>
                setBudgetForm((prev) => ({ ...prev, name: e.target.value }))
              }
              placeholder={bi(
                '例如：核心项目每日费用护栏',
                'e.g. Core Project Daily Spend Guardrail',
              )}
              data-testid="budget-form-name"
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 12,
            }}
          >
            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-bf-scope">
                {bi('作用域 *', 'Scope Type *')}
              </label>
              <Select<QuotaScopeType>
                id="acf-bf-scope"
                value={budgetForm.scopeType}
                onChange={(val) =>
                  setBudgetForm((prev) => ({
                    ...prev,
                    scopeType: val,
                    scopeId: val === 'org' ? '' : prev.scopeId,
                  }))
                }
                data-testid="budget-form-scope-type"
                options={QUOTA_SCOPE_TYPES.map((s) => ({
                  value: s,
                  label: scopeLabel(s, bi),
                }))}
              />
            </div>

            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-bf-period">
                {bi('统计周期 *', 'Period *')}
              </label>
              <Select<QuotaPeriod>
                id="acf-bf-period"
                value={budgetForm.period}
                onChange={(val) =>
                  setBudgetForm((prev) => ({ ...prev, period: val }))
                }
                data-testid="budget-form-period"
                options={QUOTA_PERIODS.map((p) => ({
                  value: p,
                  label: periodLabel(p, bi),
                }))}
              />
            </div>
          </div>

          {budgetForm.scopeType !== 'org' ? (
            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-bf-scope-id">
                {bi('目标 Scope ID *', 'Target Scope ID *')}
              </label>
              <Input
                id="acf-bf-scope-id"
                maxLength={120}
                value={budgetForm.scopeId}
                onChange={(e) =>
                  setBudgetForm((prev) => ({ ...prev, scopeId: e.target.value }))
                }
                placeholder={
                  budgetForm.scopeType === 'project'
                    ? 'proj-alpha'
                    : budgetForm.scopeType === 'employee'
                      ? 'emp-01'
                      : '42'
                }
                data-testid="budget-form-scope-id"
              />
            </div>
          ) : null}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 12,
            }}
          >
            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-bf-limit-usd">
                {bi('预算上限 (USD) *', 'Budget Limit (USD) *')}
              </label>
              <InputNumber
                id="acf-bf-limit-usd"
                min={0.000001}
                step={5}
                precision={4}
                style={{ width: '100%' }}
                value={budgetForm.limitUsd}
                onChange={(val) =>
                  setBudgetForm((prev) => ({
                    ...prev,
                    limitUsd: typeof val === 'number' ? val : 0,
                  }))
                }
                data-testid="budget-form-limit-usd"
              />
              <Text type="secondary" style={{ fontSize: 11 }}>
                = <span className="acf-qc-mono">{groupDigits(previewMicroUsd)}</span>{' '}
                micro-USD
              </Text>
            </div>

            <div className="acf-qc-field">
              <label className="acf-qc-field-label" htmlFor="acf-bf-soft-warn">
                {bi('软告警阈值 (%)', 'Soft Warning Threshold (%)')}
              </label>
              <InputNumber
                id="acf-bf-soft-warn"
                min={1}
                max={99}
                style={{ width: '100%' }}
                value={budgetForm.softWarnPct}
                onChange={(val) =>
                  setBudgetForm((prev) => ({
                    ...prev,
                    softWarnPct:
                      typeof val === 'number' ? val : DEFAULT_SOFT_WARN_PCT,
                  }))
                }
                data-testid="budget-form-soft-warn"
              />
            </div>
          </div>

          <div className="acf-qc-field">
            <label className="acf-qc-field-label" htmlFor="acf-bf-limit-tokens">
              {bi('Token 上限 (可选)', 'Token Limit (optional)')}
            </label>
            <InputNumber
              id="acf-bf-limit-tokens"
              min={1}
              step={100_000}
              style={{ width: '100%' }}
              value={budgetForm.limitTokens}
              onChange={(val) =>
                setBudgetForm((prev) => ({
                  ...prev,
                  limitTokens: typeof val === 'number' ? val : null,
                }))
              }
              placeholder={bi('留空表示不限制 Token', 'Leave empty for no token cap')}
              data-testid="budget-form-limit-tokens"
            />
          </div>

          <div className="acf-qc-field">
            <label className="acf-qc-field-label" htmlFor="acf-bf-hard-action">
              {bi('超限硬动作 *', 'Hard Action *')}
            </label>
            <Select<QuotaHardAction>
              id="acf-bf-hard-action"
              value={budgetForm.hardAction}
              onChange={(val) =>
                setBudgetForm((prev) => ({
                  ...prev,
                  hardAction: val,
                  downgradeTargetModel:
                    val === 'downgrade_model' ? prev.downgradeTargetModel : '',
                }))
              }
              data-testid="budget-form-hard-action"
              options={QUOTA_HARD_ACTIONS.map((a) => ({
                value: a,
                label: hardActionLabel(a, bi),
              }))}
            />
          </div>

          {budgetForm.hardAction === 'downgrade_model' ? (
            <div className="acf-qc-field">
              <label
                className="acf-qc-field-label"
                htmlFor="acf-bf-downgrade-model"
              >
                {bi('降级目标模型 *', 'Downgrade Target Model *')}
              </label>
              <Input
                id="acf-bf-downgrade-model"
                maxLength={160}
                value={budgetForm.downgradeTargetModel}
                onChange={(e) =>
                  setBudgetForm((prev) => ({
                    ...prev,
                    downgradeTargetModel: e.target.value,
                  }))
                }
                placeholder="gpt-4o-mini / deepseek-chat"
                data-testid="budget-form-downgrade-model"
              />
            </div>
          ) : null}

          <Space align="center" size={8}>
            <Switch
              checked={budgetForm.enabled}
              onChange={(checked) =>
                setBudgetForm((prev) => ({ ...prev, enabled: checked }))
              }
              data-testid="budget-form-enabled"
            />
            <span>{bi('保存后立即启用', 'Enable immediately')}</span>
          </Space>
        </Space>
      </Modal>
    );
  };

  return (
    <div
      className={compact ? 'acf-qc-root acf-qc-root--compact' : 'acf-qc-root'}
      data-testid="quota-guardrails-and-cache-panel"
    >
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as QuotaAndCacheSectionKey)}
        items={[
          {
            key: 'guardrails',
            label: (
              <Space size={6}>
                <SafetyCertificateOutlined />
                <span>
                  {bi(
                    '预算护栏与自动限流',
                    'Budget Guardrails & Auto-Throttle',
                  )}
                </span>
              </Space>
            ),
            children: renderGuardrailsTab(),
          },
          {
            key: 'prompt-cache',
            label: (
              <Space size={6}>
                <ExperimentOutlined />
                <span>
                  {bi(
                    'Prompt 缓存前缀稳定性顾问',
                    'Prompt-Cache Prefix Stability Advisor',
                  )}
                </span>
              </Space>
            ),
            children: renderPromptCacheTab(),
          },
        ]}
      />
      {renderBudgetModal()}
    </div>
  );
}

export default QuotaGuardrailsAndCachePanel;
