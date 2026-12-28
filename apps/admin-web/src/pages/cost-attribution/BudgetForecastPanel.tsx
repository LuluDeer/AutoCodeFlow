// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2164 > 900、BudgetForecastPanel@L437 函数体 1828 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Badge,
  Button,
  Card,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Statistic,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  BellOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FireOutlined,
  FundProjectionScreenOutlined,
  PlusOutlined,
  ReloadOutlined,
  RiseOutlined,
  SearchOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as RechartTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useTranslation } from 'react-i18next';

import {
  deleteBudgetAlertRule,
  evaluateBudgetAlertRules,
  getBudgetForecast,
  listBudgetAlertRules,
  upsertBudgetAlertRule,
  type BudgetAlertRule,
  type BudgetAlertScope,
  type BudgetForecastOverview,
  type BudgetForecastPool,
  type BudgetPoolUnit,
  type BurnRateRiskLevel,
  type EvaluateBudgetAlertsResult,
  type TriggeredBudgetAlert,
} from '../../api/budgetForecast';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  CHART_COLORS,
  DARK_TOKENS,
  FONT_STACKS,
  LIGHT_TOKENS,
  SEMANTIC_COLORS,
  SEMANTIC_TEXT,
} from '../../theme/tokens';
import { getErrMsg, isFormValidationError, showApiError } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { formatDateTime, formatShortTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { formatMicroUsd } from './costAttributionFormat';

type Translator = (zh: string, en: string) => string;

interface ChartSeriesPoint {
  date: string;
  shortDate: string;
  actualUsd: number | null;
  actualMicroUsd: string | null;
  projectedUsd: number | null;
  projectedMicroUsd: string | null;
  isForecast: boolean;
  isBridge?: boolean;
}

interface RuleFormValues {
  scope: BudgetAlertScope;
  targetId?: string;
  thresholdsPct: string[];
  spikeMultiplier: number;
  minSpikeUsd: number;
  enabled: boolean;
}

const LOOKBACK_DAY_OPTIONS = [7, 14, 30, 60] as const;
const THRESHOLD_PRESETS: readonly number[][] = [
  [70, 90],
  [50, 75, 90],
  [80, 95, 100],
];

const SCOPE_TAG_COLORS: Record<BudgetAlertScope, string> = {
  global: 'geekblue',
  api_key: 'blue',
  employee: 'purple',
  project: 'cyan',
};

const RISK_TAG_COLORS: Record<BurnRateRiskLevel, string> = {
  over_pace: 'error',
  at_risk: 'warning',
  watch: 'gold',
  ok: 'success',
};

function scopeLabel(scope: BudgetAlertScope, L: Translator): string {
  switch (scope) {
    case 'global':
      return L('全局', 'Global');
    case 'api_key':
      return L('API Key', 'API Key');
    case 'employee':
      return L('员工', 'Employee');
    case 'project':
      return L('项目', 'Project');
  }
}

function periodTypeLabel(
  periodType: BudgetForecastPool['periodType'],
  L: Translator,
): string {
  switch (periodType) {
    case 'day':
      return L('日预算', 'Daily');
    case 'month':
      return L('月预算', 'Monthly');
    case 'cycle':
      return L('周期预算', 'Cycle');
    case 'total':
      return L('总上限', 'Total');
  }
}

function riskLabel(risk: BurnRateRiskLevel, L: Translator): string {
  switch (risk) {
    case 'over_pace':
      return L('超速预警', 'Over Pace');
    case 'at_risk':
      return L('高风险', 'At Risk');
    case 'watch':
      return L('需关注', 'Watch');
    case 'ok':
      return L('健康', 'Healthy');
  }
}

function riskStrokeColor(risk: BurnRateRiskLevel): string {
  switch (risk) {
    case 'over_pace':
      return 'var(--acf-color-danger)';
    case 'at_risk':
      return 'var(--acf-color-warning)';
    case 'watch':
      return 'var(--acf-color-warning-text)';
    case 'ok':
      return 'var(--acf-color-success)';
  }
}

function formatPoolAmount(value: number, unit: BudgetPoolUnit): string {
  if (!Number.isFinite(value)) return '—';
  if (unit === 'micro_usd') {
    return formatMicroUsd(String(Math.round(value)));
  }
  const abs = Math.abs(value);
  if (abs >= 100 || Number.isInteger(value)) {
    return `${groupDigits(Math.round(value))} RU`;
  }
  const trimmed = value.toFixed(2).replace(/\.?0+$/, '');
  return `${trimmed} RU`;
}

function formatUsdAxisTick(usd: number): string {
  if (!Number.isFinite(usd) || usd === 0) return '$0';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(2)}`;
  if (usd < 100) return `$${usd.toFixed(1)}`;
  if (usd >= 1000) return `$${(usd / 1000).toFixed(1)}k`;
  return `$${Math.round(usd)}`;
}

function sumMicroUsdStrings(values: Array<string | null | undefined>): string {
  let acc = 0n;
  for (const raw of values) {
    if (raw && /^-?\d+$/.test(raw)) {
      acc += BigInt(raw);
    }
  }
  return acc.toString();
}

type ThresholdParseResult =
  | { ok: true; values: number[] }
  | { ok: false; invalidToken: string };

function parseThresholdTokens(tokens: string[] | undefined): ThresholdParseResult {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return { ok: true, values: [] };
  }
  const nums = new Set<number>();
  for (const raw of tokens) {
    for (const part of String(raw).split(/[,，\s]+/)) {
      const cleaned = part.replace(/%$/, '').trim();
      if (!cleaned) continue;
      const n = Number(cleaned);
      if (!Number.isFinite(n) || n <= 0 || n > 1000) {
        return { ok: false, invalidToken: cleaned };
      }
      nums.add(Math.round(n * 100) / 100);
    }
  }
  return { ok: true, values: [...nums].sort((a, b) => a - b) };
}

function thresholdTagColor(pct: number): string {
  if (pct >= 100) return 'error';
  if (pct >= 90) return 'volcano';
  if (pct >= 75) return 'orange';
  return 'gold';
}

function formatExhaustionHint(
  iso: string | null,
  utilizationPct: number,
  L: Translator,
): { label: string; isUrgent: boolean } | null {
  if (utilizationPct >= 100) {
    return { label: L('已达上限', 'Exhausted'), isUrgent: true };
  }
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const diffMs = ts - Date.now();
  if (diffMs <= 0) {
    return { label: L('即将耗尽', 'Imminent'), isUrgent: true };
  }
  const hours = diffMs / 3_600_000;
  if (hours < 24) {
    const h = Math.max(1, Math.round(hours));
    return { label: L(`约 ${h} 小时后`, `in ~${h}h`), isUrgent: true };
  }
  const days = hours / 24;
  if (days < 3) {
    return { label: L(`约 ${days.toFixed(1)} 天后`, `in ~${days.toFixed(1)}d`), isUrgent: true };
  }
  return { label: L(`约 ${days.toFixed(1)} 天后`, `in ~${days.toFixed(1)}d`), isUrgent: false };
}

function formatAlertKind(alertKind: string, L: Translator): { label: string; color: string } {
  if (alertKind === 'spike') {
    return { label: L('小时突增异常', 'Spend Spike'), color: 'magenta' };
  }
  const match = /^threshold_(.+)$/.exec(alertKind);
  if (match) {
    const pct = Number(match[1]);
    return {
      label: L(`软阈值 ${match[1]}%`, `Threshold ${match[1]}%`),
      color: Number.isFinite(pct) ? thresholdTagColor(pct) : 'orange',
    };
  }
  return { label: alertKind, color: 'default' };
}

function formatAlertDetailSummary(alert: TriggeredBudgetAlert, L: Translator): string {
  const d = alert.detail ?? {};
  if (alert.alertKind === 'spike') {
    const lastHour = typeof d.lastHourMicroUsd === 'number' ? d.lastHourMicroUsd : null;
    const avg7d = typeof d.avgHourly7dMicroUsd === 'number' ? d.avgHourly7dMicroUsd : null;
    const ratio = typeof d.ratio === 'number' ? d.ratio : null;
    const mult = typeof d.multiplier === 'number' ? d.multiplier : null;
    const parts: string[] = [];
    if (lastHour !== null) {
      parts.push(`${L('近1h', 'Last 1h')}: ${formatMicroUsd(String(Math.round(lastHour)))}`);
    }
    if (avg7d !== null) {
      parts.push(`${L('7d均/h', '7d Avg/h')}: ${formatMicroUsd(String(Math.round(avg7d)))}`);
    }
    if (ratio !== null) {
      const multText = mult !== null ? ` (≥${mult.toFixed(1)}×)` : '';
      parts.push(`${ratio.toFixed(2)}×${multText}`);
    }
    return parts.length > 0 ? parts.join(' · ') : '—';
  }

  const util = typeof d.utilizationPct === 'number' ? d.utilizationPct : null;
  const threshold = typeof d.thresholdPct === 'number' ? d.thresholdPct : null;
  const spent = typeof d.spent === 'number' ? d.spent : null;
  const cap = typeof d.cap === 'number' ? d.cap : null;
  const unit: BudgetPoolUnit = d.unit === 'ru' ? 'ru' : 'micro_usd';

  const parts: string[] = [];
  if (util !== null && threshold !== null) {
    parts.push(`${util.toFixed(1)}% ≥ ${threshold}%`);
  }
  if (spent !== null && cap !== null) {
    parts.push(`${formatPoolAmount(spent, unit)} / ${formatPoolAmount(cap, unit)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : '—';
}

interface ForecastTooltipProps {
  active?: boolean;
  payload?: Array<{
    payload?: ChartSeriesPoint;
  }>;
  isDark: boolean;
  L: Translator;
}

function ForecastChartTooltip({ active, payload, isDark, L }: ForecastTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  const surface = CHART_COLORS.tooltip(isDark);
  const textPrimary = isDark ? DARK_TOKENS.text : LIGHT_TOKENS.text;
  const mutedBorder = isDark ? DARK_TOKENS.border : LIGHT_TOKENS.border;

  return (
    <div
      style={{
        backgroundColor: surface.backgroundColor,
        border: `1px solid ${mutedBorder}`,
        borderRadius: 8,
        padding: '10px 12px',
        boxShadow: 'var(--acf-shadow-2)',
        minWidth: 196,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 6,
          fontSize: 12,
          fontWeight: 600,
          color: textPrimary,
          fontFamily: FONT_STACKS.mono,
        }}
      >
        <span>{point.date}</span>
        <Tag
          color={point.isForecast ? 'orange' : 'blue'}
          style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
        >
          {point.isForecast ? L('预测', 'Forecast') : L('实花', 'Actual')}
        </Tag>
      </div>
      {!point.isForecast ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            fontSize: 12,
            color: surface.color,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                backgroundColor: SEMANTIC_COLORS.info,
                display: 'inline-block',
              }}
            />
            {L('当日实际消费', 'Actual Spend')}
          </span>
          <span style={{ fontFamily: FONT_STACKS.mono, fontWeight: 600, color: textPrimary }}>
            {formatMicroUsd(point.actualMicroUsd ?? '0')}
          </span>
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            fontSize: 12,
            color: surface.color,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                width: 10,
                height: 0,
                borderTop: `2px dashed ${SEMANTIC_COLORS.warning}`,
                display: 'inline-block',
              }}
            />
            {L('预测日消费', 'Projected Burn')}
          </span>
          <span style={{ fontFamily: FONT_STACKS.mono, fontWeight: 600, color: textPrimary }}>
            {formatMicroUsd(point.projectedMicroUsd ?? '0')}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * UI-34（对接 W46-3）：预算燃尽率预测、风险趋势图与多级软阈值/突增告警配置面板。
 */
export default function BudgetForecastPanel() {
  const { i18n } = useTranslation();
  const isZh = (i18n.language || 'zh').toLowerCase().startsWith('zh');
  const L = useCallback<Translator>((zh, en) => (isZh ? zh : en), [isZh]);

  const isDark = useThemeStore(selectResolvedTheme) === 'dark';
  const themeKey = isDark ? 'dark' : 'light';
  const isMobile = useIsMobile();

  // ── 燃尽预测总览状态 ──────────────────────────────────────────────────────
  const [scopeFilter, setScopeFilter] = useState<BudgetAlertScope>('global');
  const [lookbackDays, setLookbackDays] = useState<number>(14);
  const [forecast, setForecast] = useState<BudgetForecastOverview | null>(null);
  const [forecastLoading, setForecastLoading] = useState(false);
  const [forecastError, setForecastError] = useState<string | null>(null);

  // 预算池表客户端筛选
  const [riskFilter, setRiskFilter] = useState<'all' | BurnRateRiskLevel>('all');
  const [spikeOnly, setSpikeOnly] = useState(false);
  const [poolSearch, setPoolSearch] = useState('');

  // ── 预警规则与一键巡检状态 ────────────────────────────────────────────────
  const [ruleScopeFilter, setRuleScopeFilter] = useState<'all' | BudgetAlertScope>('all');
  const [rules, setRules] = useState<BudgetAlertRule[]>([]);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [togglingRuleId, setTogglingRuleId] = useState<string | null>(null);
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null);

  // 规则弹窗
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<BudgetAlertRule | null>(null);
  const [savingRule, setSavingRule] = useState(false);
  const [ruleForm] = Form.useForm<RuleFormValues>();
  const watchedRuleScope = Form.useWatch('scope', ruleForm) ?? 'global';

  // 一键巡检状态
  const [evaluatingMode, setEvaluatingMode] = useState<'dryRun' | 'live' | null>(null);
  const [evalResult, setEvalResult] = useState<EvaluateBudgetAlertsResult | null>(null);

  // ── 数据加载 ─────────────────────────────────────────────────────────────
  const reloadForecast = useCallback(
    async (signal?: AbortSignal) => {
      setForecastLoading(true);
      setForecastError(null);
      try {
        const res = await getBudgetForecast(
          { scope: scopeFilter, days: lookbackDays },
          signal,
        );
        if (!signal?.aborted) setForecast(res);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setForecastError(getErrMsg(err));
      } finally {
        if (!signal?.aborted) setForecastLoading(false);
      }
    },
    [scopeFilter, lookbackDays],
  );

  const reloadRules = useCallback(
    async (signal?: AbortSignal) => {
      setRulesLoading(true);
      setRulesError(null);
      try {
        const res = await listBudgetAlertRules(
          ruleScopeFilter === 'all' ? undefined : { scope: ruleScopeFilter },
          signal,
        );
        if (!signal?.aborted) setRules(res.items ?? []);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setRulesError(getErrMsg(err));
      } finally {
        if (!signal?.aborted) setRulesLoading(false);
      }
    },
    [ruleScopeFilter],
  );

  useEffect(() => {
    const controller = new AbortController();
    void reloadForecast(controller.signal);
    return () => controller.abort();
  }, [reloadForecast]);

  useEffect(() => {
    const controller = new AbortController();
    void reloadRules(controller.signal);
    return () => controller.abort();
  }, [reloadRules]);

  const handleRefreshAll = useCallback(() => {
    void reloadForecast();
    void reloadRules();
  }, [reloadForecast, reloadRules]);

  // ── 图表数据构造（历史实花 + 桥接锚点 + 未来 7 天虚线预测） ────────────────
  const { chartData, todayShortDate, actualTotalMicroUsd, forecastTotalMicroUsd } = useMemo(() => {
    const history = forecast?.dailySeries ?? [];
    const future = forecast?.forecastPoints ?? [];
    const merged: ChartSeriesPoint[] = [];

    history.forEach((pt, idx) => {
      const isLastHistory = idx === history.length - 1;
      const shouldBridge = isLastHistory && future.length > 0;
      merged.push({
        date: pt.date,
        shortDate: pt.date.slice(5),
        actualUsd: pt.actualUsd,
        actualMicroUsd: pt.actualMicroUsd,
        projectedUsd: shouldBridge ? pt.actualUsd : null,
        projectedMicroUsd: shouldBridge ? pt.actualMicroUsd : null,
        isForecast: false,
        isBridge: shouldBridge,
      });
    });

    future.forEach((pt) => {
      merged.push({
        date: pt.date,
        shortDate: pt.date.slice(5),
        actualUsd: null,
        actualMicroUsd: null,
        projectedUsd: pt.projectedUsd ?? 0,
        projectedMicroUsd: pt.projectedMicroUsd ?? '0',
        isForecast: true,
      });
    });

    return {
      chartData: merged,
      todayShortDate: history.length > 0 ? history[history.length - 1].date.slice(5) : null,
      actualTotalMicroUsd: sumMicroUsdStrings(history.map((p) => p.actualMicroUsd)),
      forecastTotalMicroUsd: sumMicroUsdStrings(future.map((p) => p.projectedMicroUsd)),
    };
  }, [forecast]);

  // ── 预算池明细过滤与标签查找映射 ─────────────────────────────────────────
  const poolLabelByScopeTarget = useMemo(() => {
    const map = new Map<string, string>();
    for (const pool of forecast?.pools ?? []) {
      map.set(`${pool.scope}:${pool.targetId}`, pool.label);
    }
    return map;
  }, [forecast?.pools]);

  const filteredPools = useMemo(() => {
    const list = forecast?.pools ?? [];
    const q = poolSearch.trim().toLowerCase();
    return list.filter((pool) => {
      if (riskFilter !== 'all' && pool.riskLevel !== riskFilter) return false;
      if (spikeOnly && !pool.isSpike) return false;
      if (q) {
        const hit =
          pool.label.toLowerCase().includes(q) ||
          pool.targetKey.toLowerCase().includes(q) ||
          pool.targetId.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [forecast?.pools, riskFilter, spikeOnly, poolSearch]);

  // 当前弹窗所选 scope 对应的可选对象自动补全候选
  const targetSuggestions = useMemo(() => {
    if (watchedRuleScope === 'global') return [];
    const seen = new Set<string>();
    const options: Array<{ value: string; label: string }> = [];
    for (const pool of forecast?.pools ?? []) {
      if (pool.scope !== watchedRuleScope || seen.has(pool.targetId)) continue;
      seen.add(pool.targetId);
      options.push({
        value: pool.targetId,
        label: `${pool.label} (${pool.targetId})`,
      });
    }
    return options;
  }, [forecast?.pools, watchedRuleScope]);

  // ── 告警规则 CRUD 动作 ────────────────────────────────────────────────────
  const openCreateRuleModal = useCallback(
    (prefill?: { scope: BudgetAlertScope; targetId?: string | null }) => {
      const targetScope = prefill?.scope ?? 'global';
      const targetId = targetScope === 'global' ? '' : (prefill?.targetId ?? '');
      // 若已存在同 (scope, targetId) 的精确规则，直接进入编辑态，避免用户困惑
      const existing = prefill
        ? rules.find(
            (r) =>
              r.scope === targetScope &&
              (r.targetId ?? '') === (targetId ?? ''),
          ) ?? null
        : null;

      setEditingRule(existing);
      if (existing) {
        ruleForm.setFieldsValue({
          scope: existing.scope,
          targetId: existing.targetId ?? '',
          thresholdsPct: existing.thresholdsPct.map(String),
          spikeMultiplier: existing.spikeMultiplier,
          minSpikeUsd: Number((existing.minSpikeMicroUsd / 1_000_000).toFixed(4)),
          enabled: existing.enabled,
        });
      } else {
        ruleForm.setFieldsValue({
          scope: targetScope,
          targetId,
          thresholdsPct: ['70', '90'],
          spikeMultiplier: 3,
          minSpikeUsd: 1,
          enabled: true,
        });
      }
      setRuleModalOpen(true);
    },
    [ruleForm, rules],
  );

  const openEditRuleModal = useCallback(
    (rule: BudgetAlertRule) => {
      setEditingRule(rule);
      ruleForm.setFieldsValue({
        scope: rule.scope,
        targetId: rule.targetId ?? '',
        thresholdsPct: rule.thresholdsPct.map(String),
        spikeMultiplier: rule.spikeMultiplier,
        minSpikeUsd: Number((rule.minSpikeMicroUsd / 1_000_000).toFixed(4)),
        enabled: rule.enabled,
      });
      setRuleModalOpen(true);
    },
    [ruleForm],
  );

  const handleSaveRule = useCallback(async () => {
    try {
      const values = await ruleForm.validateFields();
      const parsedThresholds = parseThresholdTokens(values.thresholdsPct);
      if (!parsedThresholds.ok) {
        message.error(
          L(
            `非法软阈值：${parsedThresholds.invalidToken}`,
            `Invalid threshold: ${parsedThresholds.invalidToken}`,
          ),
        );
        return;
      }
      const thresholdsPct = parsedThresholds.values;
      const cleanTarget =
        values.scope === 'global'
          ? null
          : values.targetId?.trim() || null;
      const minSpikeMicroUsd = Math.max(
        0,
        Math.round((Number(values.minSpikeUsd) || 0) * 1_000_000),
      );

      setSavingRule(true);
      await upsertBudgetAlertRule({
        ...(editingRule ? { id: editingRule.id } : {}),
        scope: values.scope,
        targetId: cleanTarget,
        thresholdsPct,
        spikeMultiplier: Number(values.spikeMultiplier),
        minSpikeMicroUsd,
        enabled: Boolean(values.enabled),
      });
      message.success(
        editingRule
          ? L('预算预警规则已更新', 'Budget alert rule updated')
          : L('预算预警规则已保存', 'Budget alert rule saved'),
      );
      setRuleModalOpen(false);
      setEditingRule(null);
      await Promise.all([reloadRules(), reloadForecast()]);
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, L('保存预警规则失败', 'Failed to save alert rule'));
    } finally {
      setSavingRule(false);
    }
  }, [editingRule, L, reloadForecast, reloadRules, ruleForm]);

  const handleToggleRule = useCallback(
    async (rule: BudgetAlertRule, nextEnabled: boolean) => {
      setTogglingRuleId(rule.id);
      try {
        await upsertBudgetAlertRule({
          id: rule.id,
          scope: rule.scope,
          targetId: rule.targetId,
          thresholdsPct: rule.thresholdsPct,
          spikeMultiplier: rule.spikeMultiplier,
          minSpikeMicroUsd: rule.minSpikeMicroUsd,
          enabled: nextEnabled,
        });
        message.success(
          nextEnabled
            ? L('已启用预警规则', 'Alert rule enabled')
            : L('已停用预警规则', 'Alert rule disabled'),
        );
        await Promise.all([reloadRules(), reloadForecast()]);
      } catch (err: unknown) {
        showApiError(err, L('切换规则状态失败', 'Failed to toggle rule status'));
      } finally {
        setTogglingRuleId(null);
      }
    },
    [L, reloadForecast, reloadRules],
  );

  const handleDeleteRule = useCallback(
    async (id: string) => {
      setDeletingRuleId(id);
      try {
        await deleteBudgetAlertRule(id);
        message.success(L('已删除预警规则', 'Alert rule deleted'));
        await Promise.all([reloadRules(), reloadForecast()]);
      } catch (err: unknown) {
        showApiError(err, L('删除预警规则失败', 'Failed to delete alert rule'));
      } finally {
        setDeletingRuleId(null);
      }
    },
    [L, reloadForecast, reloadRules],
  );

  // ── 一键巡检（Dry-Run / Live Push） ──────────────────────────────────────
  const handleEvaluate = useCallback(
    async (dryRun: boolean) => {
      setEvaluatingMode(dryRun ? 'dryRun' : 'live');
      try {
        const res = await evaluateBudgetAlertRules(dryRun);
        setEvalResult(res);
        if (dryRun) {
          message.info(
            L(
              `模拟巡检完成：检查 ${res.poolsChecked} 个预算池，命中 ${res.triggeredCount} 条预警（未落库）`,
              `Dry-run complete: checked ${res.poolsChecked} pools, ${res.triggeredCount} alert(s) matched (not persisted)`,
            ),
          );
        } else {
          message.success(
            L(
              `实时巡检完成：新推送 ${res.deliveredCount} 条，同周期去重 ${res.deduplicatedCount} 条`,
              `Evaluation complete: ${res.deliveredCount} delivered, ${res.deduplicatedCount} deduplicated`,
            ),
          );
          void reloadForecast();
        }
      } catch (err: unknown) {
        showApiError(err, L('执行预算预警巡检失败', 'Failed to evaluate budget alerts'));
      } finally {
        setEvaluatingMode(null);
      }
    },
    [L, reloadForecast],
  );

  // ── 表格列定义：预算池燃尽明细 ────────────────────────────────────────────
  const poolColumns = useMemo<ColumnsType<BudgetForecastPool>>(
    () => [
      {
        title: L('预算池 / 作用域', 'Budget Pool / Scope'),
        key: 'pool',
        width: 250,
        fixed: isMobile ? undefined : 'left',
        render: (_, row) => (
          <Space orientation="vertical" size={2} style={{ width: '100%' }}>
            <Space size={6} wrap>
              <Typography.Text strong>{row.label}</Typography.Text>
              <Tag color={SCOPE_TAG_COLORS[row.scope]} style={{ marginInlineEnd: 0 }}>
                {scopeLabel(row.scope, L)}
              </Tag>
              <Tag style={{ marginInlineEnd: 0 }}>{periodTypeLabel(row.periodType, L)}</Tag>
              {row.isSpike ? (
                <Tooltip
                  title={L(
                    `小时突增异常：近 1h 消费 ${formatMicroUsd(String(Math.round(row.lastHourSpend)))}，为 7 日小时均值 ${formatMicroUsd(String(Math.round(row.avgHourlySpend7d)))} 的 ${row.spikeRatio.toFixed(2)}×`,
                    `Hourly spike: last 1h ${formatMicroUsd(String(Math.round(row.lastHourSpend)))} vs 7d hourly avg ${formatMicroUsd(String(Math.round(row.avgHourlySpend7d)))} (${row.spikeRatio.toFixed(2)}×)`,
                  )}
                >
                  <Tag
                    icon={<ThunderboltOutlined />}
                    color="volcano"
                    style={{ marginInlineEnd: 0, fontWeight: 600 }}
                  >
                    {row.spikeRatio.toFixed(1)}×
                  </Tag>
                </Tooltip>
              ) : null}
            </Space>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 11, fontFamily: FONT_STACKS.mono }}
            >
              {row.targetKey}
            </Typography.Text>
          </Space>
        ),
      },
      {
        title: L('已用 / 上限', 'Spent / Cap'),
        key: 'utilization',
        width: 210,
        sorter: (a, b) => a.utilizationPct - b.utilizationPct,
        render: (_, row) => {
          const pctClamped = Math.min(100, Math.max(0, row.utilizationPct));
          return (
            <div style={{ minWidth: 168 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 12,
                  fontFamily: FONT_STACKS.mono,
                  marginBottom: 2,
                }}
              >
                <span>
                  {formatPoolAmount(row.spent, row.unit)}
                  <Typography.Text type="secondary">
                    {' / '}
                    {formatPoolAmount(row.cap, row.unit)}
                  </Typography.Text>
                </span>
                <Typography.Text
                  strong
                  style={{
                    color:
                      row.utilizationPct >= 100
                        ? SEMANTIC_TEXT.danger[themeKey]
                        : row.utilizationPct >= 80
                          ? SEMANTIC_TEXT.warning[themeKey]
                          : undefined,
                  }}
                >
                  {row.utilizationPct.toFixed(1)}%
                </Typography.Text>
              </div>
              <Progress
                percent={Number(pctClamped.toFixed(1))}
                showInfo={false}
                size="small"
                strokeColor={riskStrokeColor(row.riskLevel)}
                railColor={isDark ? DARK_TOKENS.border : LIGHT_TOKENS.muted}
              />
            </div>
          );
        },
      },
      {
        title: L('消耗进度 vs 时间进度', 'Burn vs Time Pace'),
        key: 'pace',
        width: 200,
        render: (_, row) => {
          if (row.periodType === 'total' || (!row.periodStart && !row.periodEnd)) {
            return (
              <Tooltip title={row.periodKey}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {L('累计总上限（无周期重置）', 'Cumulative cap (no reset)')}
                </Typography.Text>
              </Tooltip>
            );
          }
          const delta = row.utilizationPct - row.periodElapsedPct;
          const isAhead = delta > 5;
          const isBehind = delta < -5;
          const paceColor = isAhead
            ? delta >= 20
              ? SEMANTIC_TEXT.danger[themeKey]
              : SEMANTIC_TEXT.warning[themeKey]
            : isBehind
              ? SEMANTIC_TEXT.success[themeKey]
              : undefined;

          const tooltipText =
            row.periodStart && row.periodEnd
              ? `${formatDateTime(row.periodStart)} → ${formatDateTime(row.periodEnd)} (${row.periodKey})`
              : row.periodKey;

          return (
            <Tooltip title={tooltipText}>
              <div style={{ minWidth: 165 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 11,
                    fontFamily: FONT_STACKS.mono,
                    marginBottom: 4,
                  }}
                >
                  <span>
                    {L('耗', 'Burn')} {row.utilizationPct.toFixed(0)}% / {L('时', 'Time')}{' '}
                    {row.periodElapsedPct.toFixed(0)}%
                  </span>
                  <span style={{ fontWeight: 600, color: paceColor }}>
                    {delta >= 0 ? `+${delta.toFixed(1)}%` : `${delta.toFixed(1)}%`}
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div
                    style={{
                      height: 5,
                      borderRadius: 999,
                      backgroundColor: isDark ? DARK_TOKENS.border : LIGHT_TOKENS.muted,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.min(100, Math.max(0, row.utilizationPct))}%`,
                        height: '100%',
                        backgroundColor: riskStrokeColor(row.riskLevel),
                        borderRadius: 999,
                      }}
                    />
                  </div>
                  <div
                    style={{
                      height: 4,
                      borderRadius: 999,
                      backgroundColor: isDark ? DARK_TOKENS.border : LIGHT_TOKENS.muted,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.min(100, Math.max(0, row.periodElapsedPct))}%`,
                        height: '100%',
                        backgroundColor: SEMANTIC_COLORS.neutral,
                        borderRadius: 999,
                      }}
                    />
                  </div>
                </div>
              </div>
            </Tooltip>
          );
        },
      },
      {
        title: L('日均燃尽率', 'Daily Burn'),
        dataIndex: 'burnRatePerDay',
        key: 'burnRatePerDay',
        align: 'right',
        width: 130,
        sorter: (a, b) => a.burnRatePerDay - b.burnRatePerDay,
        render: (val: number, row) => (
          <Typography.Text style={{ fontFamily: FONT_STACKS.mono }}>
            {formatPoolAmount(val, row.unit)}
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              {L('/日', '/d')}
            </Typography.Text>
          </Typography.Text>
        ),
      },
      {
        title: L('预计周期末花费', 'Projected End'),
        dataIndex: 'projectedPeriodEndSpend',
        key: 'projectedPeriodEndSpend',
        align: 'right',
        width: 150,
        sorter: (a, b) => a.projectedPeriodEndSpend - b.projectedPeriodEndSpend,
        render: (val: number, row) => {
          const overCap = row.cap > 0 && val > row.cap;
          const overPct = row.cap > 0 ? ((val - row.cap) / row.cap) * 100 : 0;
          return (
            <Space orientation="vertical" size={0} style={{ alignItems: 'flex-end', width: '100%' }}>
              <Typography.Text
                strong={overCap}
                style={{
                  fontFamily: FONT_STACKS.mono,
                  color: overCap ? SEMANTIC_TEXT.danger[themeKey] : undefined,
                }}
              >
                {formatPoolAmount(val, row.unit)}
              </Typography.Text>
              {overCap ? (
                <Typography.Text
                  style={{
                    fontSize: 11,
                    fontFamily: FONT_STACKS.mono,
                    color: SEMANTIC_TEXT.danger[themeKey],
                  }}
                >
                  {L(`超支 +${overPct.toFixed(0)}%`, `+${overPct.toFixed(0)}% over`)}
                </Typography.Text>
              ) : null}
            </Space>
          );
        },
      },
      {
        title: L('预计耗尽日期', 'Est. Exhaustion'),
        dataIndex: 'projectedExhaustionAt',
        key: 'projectedExhaustionAt',
        width: 165,
        render: (iso: string | null, row) => {
          const hint = formatExhaustionHint(iso, row.utilizationPct, L);
          if (!iso && !hint) {
            return (
              <Tooltip
                title={L(
                  '按当前燃尽速率短期内不会耗尽预算',
                  'Not projected to exhaust at current burn rate',
                )}
              >
                <Typography.Text type="secondary">—</Typography.Text>
              </Tooltip>
            );
          }
          return (
            <Tooltip title={iso ? formatDateTime(iso) : undefined}>
              <Space orientation="vertical" size={0}>
                {iso ? (
                  <Typography.Text style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
                    {formatShortTime(iso)}
                  </Typography.Text>
                ) : null}
                {hint ? (
                  <Typography.Text
                    style={{
                      fontSize: 11,
                      color: hint.isUrgent
                        ? SEMANTIC_TEXT.danger[themeKey]
                        : SEMANTIC_TEXT.warning[themeKey],
                    }}
                  >
                    {hint.label}
                  </Typography.Text>
                ) : null}
              </Space>
            </Tooltip>
          );
        },
      },
      {
        title: L('风险等级', 'Risk'),
        dataIndex: 'riskLevel',
        key: 'riskLevel',
        width: 120,
        render: (risk: BurnRateRiskLevel, row) => (
          <Space orientation="vertical" size={4}>
            <Tag color={RISK_TAG_COLORS[risk]} style={{ marginInlineEnd: 0 }}>
              {riskLabel(risk, L)}
            </Tag>
            {row.isSpike ? (
              <Tag color="magenta" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {L('突增异常', 'Spike')}
              </Tag>
            ) : null}
          </Space>
        ),
      },
      {
        title: L('操作', 'Action'),
        key: 'action',
        width: 96,
        fixed: isMobile ? undefined : 'right',
        render: (_, row) => (
          <Button
            type="link"
            size="small"
            icon={<SettingOutlined />}
            onClick={() => openCreateRuleModal({ scope: row.scope, targetId: row.targetId })}
          >
            {L('配规则', 'Rule')}
          </Button>
        ),
      },
    ],
    [isDark, isMobile, L, openCreateRuleModal, themeKey],
  );

  // ── 表格列定义：预警规则列表 ──────────────────────────────────────────────
  const ruleColumns = useMemo<ColumnsType<BudgetAlertRule>>(
    () => [
      {
        title: L('作用范围', 'Scope'),
        dataIndex: 'scope',
        key: 'scope',
        width: 115,
        render: (scope: BudgetAlertScope) => (
          <Tag color={SCOPE_TAG_COLORS[scope]}>{scopeLabel(scope, L)}</Tag>
        ),
      },
      {
        title: L('目标对象', 'Target'),
        dataIndex: 'targetId',
        key: 'targetId',
        width: 240,
        render: (targetId: string | null, row) => {
          if (!targetId) {
            return (
              <Tag color="default">
                {row.scope === 'global'
                  ? L('全局兜底规则', 'Global Default')
                  : L('域级默认规则', 'Scope Default')}
              </Tag>
            );
          }
          const matchedLabel = poolLabelByScopeTarget.get(`${row.scope}:${targetId}`);
          return (
            <Space orientation="vertical" size={0}>
              {matchedLabel ? <Typography.Text strong>{matchedLabel}</Typography.Text> : null}
              <Typography.Text
                type={matchedLabel ? 'secondary' : undefined}
                style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}
              >
                {targetId}
              </Typography.Text>
            </Space>
          );
        },
      },
      {
        title: L('多级软阈值', 'Soft Thresholds'),
        dataIndex: 'thresholdsPct',
        key: 'thresholdsPct',
        width: 220,
        render: (list: number[]) =>
          list.length > 0 ? (
            <Space size={[4, 4]} wrap>
              {list.map((pct) => (
                <Tag key={pct} color={thresholdTagColor(pct)} style={{ marginInlineEnd: 0 }}>
                  {pct}%
                </Tag>
              ))}
            </Space>
          ) : (
            <Typography.Text type="secondary">
              {L('仅突增检测', 'Spike only')}
            </Typography.Text>
          ),
      },
      {
        title: L('小时突增检测', 'Hourly Spike Rule'),
        key: 'spike',
        width: 210,
        render: (_, row) => (
          <Space size={6} wrap>
            <Tag color="volcano" style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
              {row.spikeMultiplier.toFixed(1)}×
            </Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
              ≥ {formatMicroUsd(String(Math.round(row.minSpikeMicroUsd)))}
              {L('/小时', '/h')}
            </Typography.Text>
          </Space>
        ),
      },
      {
        title: L('启用状态', 'Enabled'),
        dataIndex: 'enabled',
        key: 'enabled',
        width: 96,
        render: (enabled: boolean, row) => (
          <Switch
            size="small"
            checked={enabled}
            loading={togglingRuleId === row.id}
            onChange={(checked) => void handleToggleRule(row, checked)}
          />
        ),
      },
      {
        title: L('更新时间', 'Updated'),
        dataIndex: 'updatedAt',
        key: 'updatedAt',
        width: 175,
        render: (v: string) => (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {formatDateTime(v)}
          </Typography.Text>
        ),
      },
      {
        title: L('操作', 'Actions'),
        key: 'actions',
        width: 135,
        render: (_, row) => (
          <Space size={4}>
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              onClick={() => openEditRuleModal(row)}
            >
              {L('编辑', 'Edit')}
            </Button>
            <Popconfirm
              title={L('确认删除此预警规则？', 'Delete this alert rule?')}
              description={L(
                '将同时清理该规则的历史去重投递台账。',
                'Historical delivery dedup logs for this rule will also be cleared.',
              )}
              okText={L('删除', 'Delete')}
              cancelText={L('取消', 'Cancel')}
              okButtonProps={{ danger: true }}
              onConfirm={() => void handleDeleteRule(row.id)}
            >
              <Button
                type="link"
                danger
                size="small"
                icon={<DeleteOutlined />}
                loading={deletingRuleId === row.id}
              >
                {L('删除', 'Delete')}
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    [
      deletingRuleId,
      handleDeleteRule,
      handleToggleRule,
      L,
      openEditRuleModal,
      poolLabelByScopeTarget,
      togglingRuleId,
    ],
  );

  // ── 表格列定义：巡检命中告警明细 ──────────────────────────────────────────
  const alertResultColumns = useMemo<ColumnsType<TriggeredBudgetAlert>>(
    () => [
      {
        title: L('级别', 'Severity'),
        dataIndex: 'severity',
        key: 'severity',
        width: 100,
        render: (severity: TriggeredBudgetAlert['severity']) => (
          <Tag color={severity === 'critical' ? 'error' : 'warning'}>
            {severity === 'critical' ? L('严重', 'Critical') : L('预警', 'Warning')}
          </Tag>
        ),
      },
      {
        title: L('告警类型', 'Alert Kind'),
        dataIndex: 'alertKind',
        key: 'alertKind',
        width: 135,
        render: (kind: string) => {
          const badge = formatAlertKind(kind, L);
          return <Tag color={badge.color}>{badge.label}</Tag>;
        },
      },
      {
        title: L('命中对象', 'Target'),
        key: 'target',
        width: 230,
        render: (_, row) => (
          <Space orientation="vertical" size={0}>
            <Space size={6} wrap>
              <Typography.Text strong>{row.targetLabel}</Typography.Text>
              <Tag color={SCOPE_TAG_COLORS[row.scope]} style={{ marginInlineEnd: 0 }}>
                {scopeLabel(row.scope, L)}
              </Tag>
            </Space>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 11, fontFamily: FONT_STACKS.mono }}
            >
              {row.targetKey}
            </Typography.Text>
          </Space>
        ),
      },
      {
        title: L('去重周期键', 'Period Key'),
        dataIndex: 'periodKey',
        key: 'periodKey',
        width: 185,
        render: (v: string) => (
          <Typography.Text style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
            {v}
          </Typography.Text>
        ),
      },
      {
        title: L('预警详情', 'Detail'),
        key: 'detail',
        render: (_, row) => (
          <Typography.Text style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
            {formatAlertDetailSummary(row, L)}
          </Typography.Text>
        ),
      },
      {
        title: L('投递状态', 'Status'),
        key: 'status',
        width: 150,
        render: (_, row) => {
          if (row.delivered) {
            return (
              <Tooltip title={row.deliveredAt ? formatDateTime(row.deliveredAt) : undefined}>
                <Tag icon={<CheckCircleOutlined />} color="success">
                  {L('已落库推送', 'Delivered')}
                </Tag>
              </Tooltip>
            );
          }
          if (row.deduplicated) {
            return (
              <Tooltip
                title={
                  row.deliveredAt
                    ? L(
                        `同周期已于 ${formatDateTime(row.deliveredAt)} 推送过`,
                        `Already delivered at ${formatDateTime(row.deliveredAt)}`,
                      )
                    : L('同周期同阈值已推送，本次去重跳过', 'Deduplicated in current period')
                }
              >
                <Tag color="default">{L('同周期已去重', 'Deduplicated')}</Tag>
              </Tooltip>
            );
          }
          return <Tag color="processing">{L('演练：将触发推送', 'Would Deliver')}</Tag>;
        },
      },
    ],
    [L],
  );

  const summary = forecast?.summary;
  const mutedSurfaceBg = isDark ? DARK_TOKENS.muted : LIGHT_TOKENS.background;
  const subtleBorderColor = isDark ? DARK_TOKENS.border : LIGHT_TOKENS.border;

  return (
    <div data-testid="budget-forecast-panel">
      {/* 顶部筛选与刷新栏 */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 16,
        }}
      >
        <Space wrap size={12}>
          <Segmented<BudgetAlertScope>
            value={scopeFilter}
            onChange={(next) => setScopeFilter(next)}
            options={[
              { value: 'global', label: L('全部预算池', 'All Pools') },
              { value: 'api_key', label: 'API Key' },
              { value: 'employee', label: L('员工', 'Employee') },
              { value: 'project', label: L('项目', 'Project') },
            ]}
          />
          <Segmented<number>
            value={lookbackDays}
            onChange={(next) => setLookbackDays(next)}
            options={LOOKBACK_DAY_OPTIONS.map((d) => ({
              value: d,
              label: L(`近 ${d} 天`, `${d}d`),
            }))}
          />
        </Space>

        <Space wrap size={12}>
          {forecast?.generatedAt ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {L('预测生成于', 'Updated')}: {formatDateTime(forecast.generatedAt)}
            </Typography.Text>
          ) : null}
          <Button
            icon={<ReloadOutlined />}
            loading={forecastLoading || rulesLoading}
            onClick={handleRefreshAll}
          >
            {L('刷新', 'Refresh')}
          </Button>
        </Space>
      </div>

      {forecastError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          title={L('加载预算燃尽预测失败', 'Failed to load budget burn-rate forecast')}
          description={forecastError}
          action={
            <Button size="small" onClick={() => void reloadForecast()}>
              {L('重试', 'Retry')}
            </Button>
          }
        />
      ) : null}

      {/* 1. 顶部风险态势 KPI 卡片 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
          gap: 12,
          marginBottom: 16,
        }}
      >
        <Card size="small">
          <Statistic
            title={
              <Space size={6}>
                <FundProjectionScreenOutlined style={{ color: SEMANTIC_TEXT.info[themeKey] }} />
                <span>{L('活跃预算池', 'Active Pools')}</span>
              </Space>
            }
            value={summary?.totalPools ?? 0}
            loading={forecastLoading && !forecast}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {L(
              `健康 ${summary?.okCount ?? 0} · 关注 ${summary?.watchCount ?? 0}`,
              `${summary?.okCount ?? 0} healthy · ${summary?.watchCount ?? 0} watch`,
            )}
          </Typography.Text>
        </Card>

        <Card
          size="small"
          style={
            (summary?.overPaceCount ?? 0) > 0
              ? { borderInlineStart: `3px solid ${SEMANTIC_COLORS.error}` }
              : undefined
          }
        >
          <Statistic
            title={
              <Space size={6}>
                <FireOutlined style={{ color: SEMANTIC_TEXT.danger[themeKey] }} />
                <span>{L('超速预警', 'Over Pace')}</span>
              </Space>
            }
            value={summary?.overPaceCount ?? 0}
            loading={forecastLoading && !forecast}
            styles={{
              content: {
                color:
                  (summary?.overPaceCount ?? 0) > 0
                    ? SEMANTIC_TEXT.danger[themeKey]
                    : undefined,
              },
            }}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {L('按当前速率预计超支或已耗尽', 'Projected to exceed cap')}
          </Typography.Text>
        </Card>

        <Card
          size="small"
          style={
            (summary?.atRiskCount ?? 0) > 0
              ? { borderInlineStart: `3px solid ${SEMANTIC_COLORS.warning}` }
              : undefined
          }
        >
          <Statistic
            title={
              <Space size={6}>
                <WarningOutlined style={{ color: SEMANTIC_TEXT.warning[themeKey] }} />
                <span>{L('高风险池', 'At Risk')}</span>
              </Space>
            }
            value={summary?.atRiskCount ?? 0}
            loading={forecastLoading && !forecast}
            styles={{
              content: {
                color:
                  (summary?.atRiskCount ?? 0) > 0
                    ? SEMANTIC_TEXT.warning[themeKey]
                    : undefined,
              },
            }}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {L('消耗偏快，建议提前干预', 'Approaching threshold pace')}
          </Typography.Text>
        </Card>

        <Card
          size="small"
          style={
            (summary?.spikeCount ?? 0) > 0
              ? { borderInlineStart: `3px solid ${SEMANTIC_COLORS.purple}` }
              : undefined
          }
        >
          <Statistic
            title={
              <Space size={6}>
                <ThunderboltOutlined style={{ color: SEMANTIC_COLORS.purple }} />
                <span>{L('突增异常', 'Spend Spikes')}</span>
              </Space>
            }
            value={summary?.spikeCount ?? 0}
            loading={forecastLoading && !forecast}
            styles={{
              content: {
                color:
                  (summary?.spikeCount ?? 0) > 0
                    ? SEMANTIC_TEXT.danger[themeKey]
                    : undefined,
              },
            }}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {L('近 1 小时相对 7 日均速突增', 'Last 1h vs 7d hourly avg')}
          </Typography.Text>
        </Card>

        <Card size="small">
          <Statistic
            title={
              <Tooltip
                title={L(
                  '基于近 7 天网关实际日消费均值计算，同时作为未来 7 天虚线燃尽预测斜率',
                  'Trailing 7-day average daily gateway spend, used to project the 7-day forecast line',
                )}
              >
                <Space size={6} style={{ cursor: 'help' }}>
                  <RiseOutlined style={{ color: SEMANTIC_TEXT.info[themeKey] }} />
                  <span>{L('日均燃尽速率', 'Avg Daily Burn')}</span>
                </Space>
              </Tooltip>
            }
            value={formatMicroUsd(summary?.avgDailyBurnMicroUsd ?? '0')}
            suffix={
              <span style={{ fontSize: 13, fontWeight: 400 }}>{L('/日', '/day')}</span>
            }
            loading={forecastLoading && !forecast}
            styles={{
              content: {
                fontFamily: FONT_STACKS.mono,
                color: SEMANTIC_TEXT.info[themeKey],
              },
            }}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {L('近 7 天网关均值（USD/日）', 'Trailing 7d gateway avg (USD/d)')}
          </Typography.Text>
        </Card>
      </div>

      {/* 2. 近 N 天实花 + 未来 7 天虚线燃尽预测趋势图 */}
      <Card
        size="small"
        style={{ marginBottom: 16 }}
        title={
          <Space size={8} wrap>
            <span>
              {L(
                `近 ${forecast?.days ?? lookbackDays} 天实花与未来 7 天燃尽预测`,
                `Last ${forecast?.days ?? lookbackDays}d Actual Spend & 7-Day Burn Forecast`,
              )}
            </span>
          </Space>
        }
        extra={
          <Space wrap size={16} style={{ fontSize: 12 }}>
            <Space size={6}>
              <span
                style={{
                  width: 14,
                  height: 3,
                  backgroundColor: SEMANTIC_COLORS.info,
                  borderRadius: 2,
                  display: 'inline-block',
                }}
              />
              <Typography.Text type="secondary">
                {L('历史实花', 'Actual')}:{' '}
                <Typography.Text strong style={{ fontFamily: FONT_STACKS.mono }}>
                  {formatMicroUsd(actualTotalMicroUsd)}
                </Typography.Text>
              </Typography.Text>
            </Space>
            <Space size={6}>
              <span
                style={{
                  width: 14,
                  height: 0,
                  borderTop: `2px dashed ${SEMANTIC_COLORS.warning}`,
                  display: 'inline-block',
                }}
              />
              <Typography.Text type="secondary">
                {L('未来 7 天预计', '7d Forecast')}:{' '}
                <Typography.Text strong style={{ fontFamily: FONT_STACKS.mono }}>
                  {formatMicroUsd(forecastTotalMicroUsd)}
                </Typography.Text>
              </Typography.Text>
            </Space>
          </Space>
        }
      >
        <Spin spinning={forecastLoading}>
          {chartData.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={L('暂无日消费趋势数据', 'No daily spend trend data available')}
            />
          ) : (
            <div data-testid="budget-forecast-chart" style={{ width: '100%', height: 280 }}>
              <ResponsiveContainer width="100%" height={280}>
                <ComposedChart
                  data={chartData}
                  margin={{ top: 14, right: 16, left: 6, bottom: 4 }}
                >
                  <defs>
                    <linearGradient id="budgetForecastActualFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={SEMANTIC_COLORS.info} stopOpacity={0.22} />
                      <stop offset="100%" stopColor={SEMANTIC_COLORS.info} stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke={CHART_COLORS.grid(isDark)}
                  />
                  <XAxis
                    dataKey="shortDate"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    minTickGap={16}
                    tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }}
                  />
                  <YAxis
                    width={54}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={formatUsdAxisTick}
                    tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }}
                  />
                  {todayShortDate ? (
                    <ReferenceLine
                      x={todayShortDate}
                      stroke={CHART_COLORS.axisText(isDark)}
                      strokeDasharray="4 4"
                      strokeOpacity={0.65}
                      label={{
                        value: L('今日', 'Today'),
                        position: 'insideTopRight',
                        fill: CHART_COLORS.axisText(isDark),
                        fontSize: 11,
                      }}
                    />
                  ) : null}
                  <RechartTooltip
                    content={<ForecastChartTooltip isDark={isDark} L={L} />}
                    cursor={{
                      stroke: CHART_COLORS.grid(isDark),
                      strokeDasharray: '3 3',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="actualUsd"
                    name={L('实际消费 (USD)', 'Actual Spend (USD)')}
                    stroke={SEMANTIC_COLORS.info}
                    strokeWidth={2.2}
                    fill="url(#budgetForecastActualFill)"
                    dot={{ r: 2.5, fill: SEMANTIC_COLORS.info, strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="projectedUsd"
                    name={L('燃尽预测 (USD)', 'Projected Burn (USD)')}
                    stroke={SEMANTIC_COLORS.warning}
                    strokeWidth={2.2}
                    strokeDasharray="6 4"
                    dot={(props: {
                      cx?: number;
                      cy?: number;
                      index?: number;
                      payload?: ChartSeriesPoint;
                    }) => {
                      if (
                        !props.payload?.isForecast ||
                        props.cx == null ||
                        props.cy == null
                      ) {
                        return <g key={`forecast-dot-skip-${props.index ?? 0}`} />;
                      }
                      return (
                        <circle
                          key={`forecast-dot-${props.payload.date}`}
                          cx={props.cx}
                          cy={props.cy}
                          r={3}
                          fill={isDark ? DARK_TOKENS.container : LIGHT_TOKENS.container}
                          stroke={SEMANTIC_COLORS.warning}
                          strokeWidth={2}
                        />
                      );
                    }}
                    activeDot={{ r: 5, fill: SEMANTIC_COLORS.warning }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </Spin>
      </Card>

      {/* 3. 预算池燃尽预测明细表 */}
      <Card
        size="small"
        style={{ marginBottom: 16 }}
        title={
          <Space size={8}>
            <span>{L('预算池燃尽预测明细', 'Budget Pool Burn-Rate Forecast')}</span>
            <Badge
              count={filteredPools.length}
              showZero
              color={SEMANTIC_COLORS.info}
              overflowCount={999}
            />
          </Space>
        }
        extra={
          <Space wrap size={8}>
            <Segmented<'all' | BurnRateRiskLevel>
              size="small"
              value={riskFilter}
              onChange={(v) => setRiskFilter(v)}
              options={[
                { value: 'all', label: L('全部', 'All') },
                { value: 'over_pace', label: L('超速', 'Over Pace') },
                { value: 'at_risk', label: L('高风险', 'At Risk') },
                { value: 'watch', label: L('关注', 'Watch') },
                { value: 'ok', label: L('健康', 'Healthy') },
              ]}
            />
            <Button
              size="small"
              type={spikeOnly ? 'primary' : 'default'}
              danger={spikeOnly}
              icon={<ThunderboltOutlined />}
              onClick={() => setSpikeOnly((prev) => !prev)}
            >
              {L('仅突增', 'Spikes')}
            </Button>
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined />}
              placeholder={L('搜索名称或对象键', 'Search label or key')}
              value={poolSearch}
              onChange={(e) => setPoolSearch(e.target.value)}
              style={{ width: 190 }}
            />
          </Space>
        }
      >
        <Table<BudgetForecastPool>
          rowKey={(row) => `${row.targetKey}:${row.periodKey}`}
          size="small"
          loading={forecastLoading}
          dataSource={filteredPools}
          columns={poolColumns}
          scroll={{ x: 1220 }}
          pagination={{
            pageSize: 10,
            showSizeChanger: true,
            hideOnSinglePage: filteredPools.length <= 10,
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={L(
                  '当前筛选条件下暂无活跃预算池',
                  'No active budget pools match the current filters',
                )}
              />
            ),
          }}
        />
      </Card>

      {/* 4. 预警规则与一键巡检 */}
      <Card
        size="small"
        title={
          <Space size={8}>
            <BellOutlined />
            <span>{L('预警规则与一键巡检', 'Alert Rules & On-Demand Evaluation')}</span>
            <Badge count={rules.length} showZero color={SEMANTIC_COLORS.neutral} />
          </Space>
        }
        extra={
          <Space wrap size={8}>
            <Select<'all' | BudgetAlertScope>
              size="small"
              value={ruleScopeFilter}
              onChange={(v) => setRuleScopeFilter(v)}
              style={{ width: 130 }}
              options={[
                { value: 'all', label: L('全部作用域', 'All Scopes') },
                { value: 'global', label: L('全局', 'Global') },
                { value: 'api_key', label: 'API Key' },
                { value: 'employee', label: L('员工', 'Employee') },
                { value: 'project', label: L('项目', 'Project') },
              ]}
            />
            <Button
              size="small"
              icon={<ExperimentOutlined />}
              loading={evaluatingMode === 'dryRun'}
              disabled={evaluatingMode !== null}
              onClick={() => void handleEvaluate(true)}
            >
              {L('Dry-Run 模拟巡检', 'Dry-Run Preview')}
            </Button>
            <Popconfirm
              title={L('立即执行全量巡检并推送告警？', 'Evaluate all rules & push alerts now?')}
              description={L(
                '新命中的软阈值/突增告警将按周期去重落库并触发通知与审计。',
                'Newly matched alerts will be deduplicated per period, persisted, and dispatched.',
              )}
              okText={L('立即评估并推送', 'Evaluate & Push')}
              cancelText={L('取消', 'Cancel')}
              onConfirm={() => void handleEvaluate(false)}
            >
              <Button
                size="small"
                type="primary"
                ghost
                icon={<ThunderboltOutlined />}
                loading={evaluatingMode === 'live'}
                disabled={evaluatingMode !== null}
              >
                {L('立即评估并推送', 'Evaluate & Push')}
              </Button>
            </Popconfirm>
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => openCreateRuleModal()}
            >
              {L('新建规则', 'New Rule')}
            </Button>
          </Space>
        }
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
          {L(
            '匹配优先级：精确对象规则（scope + targetId） > 同域默认规则（scope） > 全局兜底规则（global）。同周期同阈值告警自动原子去重，避免重复刷屏。',
            'Rule precedence: Exact Target (scope + targetId) > Scope Default (scope) > Global Fallback (global). Alerts are atomically deduplicated per period & threshold.',
          )}
        </Typography.Paragraph>

        {rulesError ? (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            title={L('加载预算预警规则失败', 'Failed to load budget alert rules')}
            description={rulesError}
            action={
              <Button size="small" onClick={() => void reloadRules()}>
                {L('重试', 'Retry')}
              </Button>
            }
          />
        ) : null}

        <Table<BudgetAlertRule>
          rowKey="id"
          size="small"
          loading={rulesLoading}
          dataSource={rules}
          columns={ruleColumns}
          scroll={{ x: 960 }}
          pagination={{
            pageSize: 8,
            hideOnSinglePage: rules.length <= 8,
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={L(
                  '尚未配置预算预警规则，点击右上角「新建规则」开始配置',
                  'No budget alert rules yet. Click "New Rule" to create one.',
                )}
              />
            ),
          }}
        />

        {/* 一键巡检实时结果面板 */}
        {evalResult ? (
          <div
            data-testid="budget-alert-evaluation-result"
            style={{
              marginTop: 16,
              padding: 14,
              borderRadius: 10,
              backgroundColor: mutedSurfaceBg,
              border: `1px solid ${subtleBorderColor}`,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                marginBottom: 12,
              }}
            >
              <Space size={8} wrap>
                {evalResult.dryRun ? (
                  <Tag icon={<ExperimentOutlined />} color="processing">
                    {L('Dry-Run 模拟结果（未落库/未通知）', 'Dry-Run Preview (Not Persisted)')}
                  </Tag>
                ) : (
                  <Tag
                    icon={
                      evalResult.deliveredCount > 0 ? (
                        <ExclamationCircleOutlined />
                      ) : (
                        <CheckCircleOutlined />
                      )
                    }
                    color={evalResult.deliveredCount > 0 ? 'warning' : 'success'}
                  >
                    {L('实时评估已执行', 'Live Evaluation Executed')}
                  </Tag>
                )}
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {formatDateTime(evalResult.evaluatedAt)}
                </Typography.Text>
              </Space>

              <Button type="text" size="small" onClick={() => setEvalResult(null)}>
                {L('收起结果', 'Dismiss')}
              </Button>
            </div>

            <Space wrap size={[16, 8]} style={{ marginBottom: 12, fontSize: 12 }}>
              <span>
                {L('参与规则', 'Rules')}:{' '}
                <Typography.Text strong style={{ fontFamily: FONT_STACKS.mono }}>
                  {evalResult.rulesEvaluated}
                </Typography.Text>
              </span>
              <span>
                {L('检查预算池', 'Pools Checked')}:{' '}
                <Typography.Text strong style={{ fontFamily: FONT_STACKS.mono }}>
                  {evalResult.poolsChecked}
                </Typography.Text>
              </span>
              <span>
                {L('命中告警', 'Triggered')}:{' '}
                <Typography.Text
                  strong
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    color:
                      evalResult.triggeredCount > 0
                        ? SEMANTIC_TEXT.danger[themeKey]
                        : SEMANTIC_TEXT.success[themeKey],
                  }}
                >
                  {evalResult.triggeredCount}
                </Typography.Text>
              </span>
              <span>
                {L('新落库推送', 'Delivered')}:{' '}
                <Typography.Text
                  strong
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    color:
                      evalResult.deliveredCount > 0
                        ? SEMANTIC_TEXT.warning[themeKey]
                        : undefined,
                  }}
                >
                  {evalResult.deliveredCount}
                </Typography.Text>
              </span>
              <span>
                {L('同周期去重', 'Deduplicated')}:{' '}
                <Typography.Text strong style={{ fontFamily: FONT_STACKS.mono }}>
                  {evalResult.deduplicatedCount}
                </Typography.Text>
              </span>
            </Space>

            {evalResult.alerts.length === 0 ? (
              <Alert
                type="success"
                showIcon
                title={L(
                  '本次巡检未命中任何软阈值或突增告警',
                  'No soft-threshold or spend-spike alerts triggered in this run',
                )}
              />
            ) : (
              <Table<TriggeredBudgetAlert>
                rowKey={(row, idx) =>
                  `${row.ruleId}:${row.targetKey}:${row.periodKey}:${row.alertKind}:${idx ?? 0}`
                }
                size="small"
                dataSource={evalResult.alerts}
                columns={alertResultColumns}
                scroll={{ x: 960 }}
                pagination={{
                  pageSize: 10,
                  hideOnSinglePage: evalResult.alerts.length <= 10,
                }}
              />
            )}
          </div>
        ) : null}
      </Card>

      {/* 新建 / 编辑预警规则弹窗 */}
      <Modal
        open={ruleModalOpen}
        title={
          editingRule
            ? L('编辑预算预警规则', 'Edit Budget Alert Rule')
            : L('新建预算预警规则', 'New Budget Alert Rule')
        }
        okText={L('保存规则', 'Save Rule')}
        cancelText={L('取消', 'Cancel')}
        confirmLoading={savingRule}
        destroyOnHidden
        onCancel={() => {
          setRuleModalOpen(false);
          setEditingRule(null);
        }}
        onOk={() => void handleSaveRule()}
      >
        <Form<RuleFormValues>
          form={ruleForm}
          layout="vertical"
          initialValues={{
            scope: 'global',
            targetId: '',
            thresholdsPct: ['70', '90'],
            spikeMultiplier: 3,
            minSpikeUsd: 1,
            enabled: true,
          }}
        >
          <Form.Item
            name="scope"
            label={L('作用范围', 'Scope')}
            rules={[{ required: true }]}
          >
            <Select<BudgetAlertScope>
              onChange={(nextScope) => {
                if (nextScope === 'global') {
                  ruleForm.setFieldValue('targetId', '');
                }
              }}
              options={[
                { value: 'global', label: L('全局兜底 (global)', 'Global Fallback (global)') },
                { value: 'api_key', label: L('网关 API Key (api_key)', 'Gateway API Key (api_key)') },
                { value: 'employee', label: L('员工预算池 (employee)', 'Employee Pool (employee)') },
                { value: 'project', label: L('项目预算池 (project)', 'Project Pool (project)') },
              ]}
            />
          </Form.Item>

          <Form.Item
            name="targetId"
            label={L('目标对象 ID（留空表示域级默认）', 'Target ID (leave blank for scope default)')}
            extra={
              watchedRuleScope === 'global'
                ? L('global 范围不可指定目标对象 ID', 'Global scope applies to all pools and cannot take a target ID')
                : L('可直接从当前活跃池中选择或手动输入 ID', 'Pick from active pools or enter an ID manually')
            }
          >
            <AutoComplete
              disabled={watchedRuleScope === 'global'}
              allowClear
              options={targetSuggestions}
              placeholder={
                watchedRuleScope === 'global'
                  ? L('全局规则无需填写', 'Not applicable for global scope')
                  : L('留空为域级默认，或输入目标 ID', 'Leave blank for scope default, or enter target ID')
              }
              filterOption={(input, option) =>
                (option?.label ?? '').toLowerCase().includes(input.toLowerCase()) ||
                (option?.value ?? '').toLowerCase().includes(input.toLowerCase())
              }
            />
          </Form.Item>

          <Form.Item
            name="thresholdsPct"
            label={
              <Space size={8} wrap>
                <span>{L('多级软阈值（%）', 'Soft Thresholds (%)')}</span>
                {THRESHOLD_PRESETS.map((preset) => (
                  <Tag
                    key={preset.join('-')}
                    style={{ cursor: 'pointer', marginInlineEnd: 0, fontSize: 11 }}
                    onClick={() =>
                      ruleForm.setFieldValue(
                        'thresholdsPct',
                        preset.map(String),
                      )
                    }
                  >
                    [{preset.join(', ')}]
                  </Tag>
                ))}
              </Space>
            }
            rules={[
              {
                validator: async (_, rawValue: string[] | undefined) => {
                  const parsed = parseThresholdTokens(rawValue);
                  if (!parsed.ok) {
                    throw new Error(
                      L(
                        `软阈值必须为 (0, 1000] 范围内的数字（非法值：${parsed.invalidToken}）`,
                        `Thresholds must be numbers in (0, 1000] (invalid: ${parsed.invalidToken})`,
                      ),
                    );
                  }
                  if (parsed.values.length > 10) {
                    throw new Error(
                      L('最多配置 10 级软阈值', 'At most 10 threshold levels allowed'),
                    );
                  }
                },
              },
            ]}
            extra={L(
              '输入百分比数字并回车添加（如 70、90），留空则仅启用突增检测。',
              'Type a percentage and press Enter (e.g. 70, 90). Leave empty for spike-only detection.',
            )}
          >
            <Select
              mode="tags"
              tokenSeparators={[',', '，', ' ']}
              placeholder={L('例如：70, 90', 'e.g. 70, 90')}
              options={[50, 70, 80, 90, 95, 100].map((v) => ({
                value: String(v),
                label: `${v}%`,
              }))}
            />
          </Form.Item>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item
              name="spikeMultiplier"
              label={L('小时突增倍数', 'Hourly Spike Multiplier')}
              rules={[
                {
                  required: true,
                  message: L('请输入突增倍数', 'Spike multiplier is required'),
                },
              ]}
              extra={L('近 1h 消费 ≥ N × 7 日小时均值', 'Last 1h spend ≥ N × 7d hourly avg')}
            >
              <InputNumber
                min={0.1}
                max={1000}
                step={0.5}
                precision={2}
                suffix="×"
                style={{ width: '100%' }}
              />
            </Form.Item>

            <Form.Item
              name="minSpikeUsd"
              label={L('突增最低金额门限（USD/h）', 'Min Hourly Spike (USD/h)')}
              rules={[
                {
                  required: true,
                  message: L('请输入最低金额门限', 'Minimum spike threshold is required'),
                },
              ]}
              extra={L('避免极小基数误报（默认 $1.00 = 1,000,000 µUSD）', 'Suppresses micro-spend noise ($1 = 1,000,000 µUSD)')}
            >
              <InputNumber
                min={0}
                step={0.5}
                precision={2}
                prefix="$"
                style={{ width: '100%' }}
              />
            </Form.Item>
          </div>

          <Form.Item
            name="enabled"
            label={L('启用规则', 'Enable Rule')}
            valuePropName="checked"
            style={{ marginBottom: 0 }}
          >
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
