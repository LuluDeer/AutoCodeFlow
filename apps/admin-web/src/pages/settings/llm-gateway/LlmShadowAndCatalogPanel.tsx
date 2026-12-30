// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2891 > 900、LlmShadowAndCatalogPanel@L188 函数体 2869 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * LLM Gateway Shadow-Traffic Canary & Model Catalog Auto-Sync / Off-Peak Tariff Panel.
 *
 * Two tabbed sections embedded inside LLM Gateway Settings:
 * 1. Shadow-Traffic Canary Rules (`/api/admin/llm-gateway/shadow`):
 *    - Rule CRUD + live enable/disable toggle + daily budget cap progress
 *    - Primary vs Shadow side-by-side comparison report (sample count, P50/P95
 *      latency delta, error rate, finish-reason parity, schema pass rate, token
 *      cost delta & projected 30-day savings/overhead, recent scrubbed samples)
 * 2. Model Catalog Auto-Sync & Off-Peak Tariff (`/api/admin/llm-gateway/catalog`):
 *    - One-click Dry-Run Catalog Sync diff preview & Apply Sync with admin lock preservation
 *    - Live Off-Peak Tariff status banner, schedule table, and interactive
 *      Standard vs Off-Peak token cost estimator (default 1M input / 200K output)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Checkbox,
  Col,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Row,
  Segmented,
  Select,
  Skeleton,
  Slider,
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
  CloudSyncOutlined,
  DeleteOutlined,
  DollarOutlined,
  EditOutlined,
  ExperimentOutlined,
  EyeOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  DEFAULT_ESTIMATOR_CACHED_TOKENS,
  DEFAULT_ESTIMATOR_INPUT_TOKENS,
  DEFAULT_ESTIMATOR_OUTPUT_TOKENS,
  DEFAULT_SHADOW_DAILY_CAP_MICRO_USD,
  DEFAULT_SHADOW_SAMPLE_RATE_PCT,
  MAX_SHADOW_ALIAS_LENGTH,
  MAX_SHADOW_MODEL_LENGTH,
  MAX_SHADOW_NAME_LENGTH,
  MAX_SHADOW_SAMPLE_RATE_PCT,
  MIN_SHADOW_SAMPLE_RATE_PCT,
  SHADOW_SOURCE_ALIAS_PRESETS,
  SHADOW_WINDOW_PRESETS,
  createShadowRule,
  deleteShadowRule,
  getBundledCatalog,
  getShadowReports,
  listShadowRules,
  previewTariff,
  runCatalogSync,
  updateShadowRule,
  type BundledCatalogModel,
  type BundledCatalogResponse,
  type CatalogDiffFilterKind,
  type CatalogSyncProbeResult,
  type CatalogSyncResponse,
  type LlmShadowAndCatalogPanelProps,
  type LlmShadowCatalogSectionKey,
  type LlmShadowReportResponse,
  type LlmShadowReportRuleSummary,
  type LlmShadowRuleView,
  type LlmShadowSampleView,
  type NormalizedCatalogDiffRow,
  type OffPeakTariffWindow,
  type ShadowReportWindowHours,
  type TariffPreviewResponse,
} from '../../../api/llmShadowCatalog';
import StateError from '../../../components/StateError';
import {
  LiveStatusPulse,
  type LiveStatusTone,
} from '../../../components/ux/LiveStatusPulse';
import { isAdminUser, useAuthStore } from '../../../store/auth';
import { dangerPopconfirm } from '../../../utils/dangerPopconfirm';
import { showApiError } from '../../../utils/error';
import { useRaceGuard } from '../../../utils/raceGuard';
import { formatDateTime, formatLatencyMs } from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';
import {
  computeDailyBudgetUsagePct,
  computeLatencyDelta,
  computeProjectedMonthlyCostDeltaMicroUsd,
  computeSampleIsoForOffPeakWindow,
  formatCapabilityFieldLabel,
  formatCompactTokens,
  formatDaysOfWeek,
  formatMicroUsd,
  formatPercent,
  formatPricePer1M,
  formatSignedMicroUsd,
  isDailyBudgetExhausted,
  isOvernightWindow,
  microUsdToUsd,
  normalizeSyncDiffRows,
  patternToSampleModelId,
  usdToMicroUsd,
} from './llmShadowCatalogTypes';
import './llm-shadow-catalog.css';

const { Text, Title } = Typography;

interface ShadowRuleModalDraft {
  mode: 'create' | 'edit';
  ruleId?: string;
  name: string;
  sourceAlias: string;
  shadowTargetModel: string;
  sampleRatePct: number;
  maxDailyCostUsd: number;
  enabled: boolean;
  /** Local datetime string (`YYYY-MM-DDTHH:mm`) or empty string when unset. */
  expiresAtLocal: string;
}

type TariffEvalMode = 'live' | 'simulate';

function isoToLocalInputValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localInputValueToIso(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function budgetStrokeColor(pct: number): string {
  if (pct >= 90) return 'var(--acf-color-danger)';
  if (pct >= 75) return 'var(--acf-color-warning)';
  return 'var(--acf-color-primary)';
}

function formatCapabilityTags(
  snap: {
    visionSupported: boolean;
    toolCallingSupported: boolean;
    reasoningSupported: boolean;
    promptCacheSupported: boolean;
  } | null,
): string[] {
  if (!snap) return [];
  const tags: string[] = [];
  if (snap.visionSupported) tags.push('Vision');
  if (snap.toolCallingSupported) tags.push('Tools');
  if (snap.reasoningSupported) tags.push('Reasoning');
  if (snap.promptCacheSupported) tags.push('Cache');
  return tags;
}

export function LlmShadowAndCatalogPanel({
  compact = false,
  defaultSection = 'shadow',
}: LlmShadowAndCatalogPanelProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [activeSection, setActiveSection] =
    useState<LlmShadowCatalogSectionKey>(defaultSection);

  // ── Shadow Canary State (BE-3) ────────────────────────────────────────────
  const [shadowWindowHours, setShadowWindowHours] =
    useState<ShadowReportWindowHours>(24);
  const [aliasFilter, setAliasFilter] = useState('');
  const [rules, setRules] = useState<LlmShadowRuleView[]>([]);
  const [rulesTotal, setRulesTotal] = useState(0);
  const [report, setReport] = useState<LlmShadowReportResponse | null>(null);
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(null);
  const [shadowLoading, setShadowLoading] = useState(false);
  const [shadowError, setShadowError] = useState<unknown>(null);
  const [togglingRuleId, setTogglingRuleId] = useState<string | null>(null);
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null);
  const [ruleModalDraft, setRuleModalDraft] =
    useState<ShadowRuleModalDraft | null>(null);
  const [savingRule, setSavingRule] = useState(false);

  const shadowGuard = useRaceGuard();
  const shadowAbortRef = useRef<AbortController | null>(null);

  // ── Catalog Auto-Sync & Off-Peak Tariff State (BE-2) ──────────────────────
  const [bundledCatalog, setBundledCatalog] =
    useState<BundledCatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<unknown>(null);

  const [overwriteUnlockedOnly, setOverwriteUnlockedOnly] = useState(true);
  const [seedMissingPrices, setSeedMissingPrices] = useState(false);
  const [includeProviderProbe, setIncludeProviderProbe] = useState(false);
  const [syncRunning, setSyncRunning] = useState<'dry' | 'apply' | null>(null);
  const [syncResult, setSyncResult] = useState<CatalogSyncResponse | null>(null);
  const [diffFilter, setDiffFilter] = useState<CatalogDiffFilterKind>('all');
  const [showBundledModels, setShowBundledModels] = useState(false);

  const [estimatorModelId, setEstimatorModelId] = useState('deepseek-reasoner');
  const [estimatorInputTokens, setEstimatorInputTokens] = useState<number>(
    DEFAULT_ESTIMATOR_INPUT_TOKENS,
  );
  const [estimatorOutputTokens, setEstimatorOutputTokens] = useState<number>(
    DEFAULT_ESTIMATOR_OUTPUT_TOKENS,
  );
  const [estimatorCachedTokens, setEstimatorCachedTokens] = useState<number>(
    DEFAULT_ESTIMATOR_CACHED_TOKENS,
  );
  const [tariffEvalMode, setTariffEvalMode] =
    useState<TariffEvalMode>('live');
  const [selectedTemplateIndex, setSelectedTemplateIndex] = useState<number>(0);
  const [tariffEstimate, setTariffEstimate] =
    useState<TariffPreviewResponse | null>(null);
  const [tariffEstimating, setTariffEstimating] = useState(false);
  const [tariffError, setTariffError] = useState<unknown>(null);

  const catalogGuard = useRaceGuard();
  const catalogAbortRef = useRef<AbortController | null>(null);
  const tariffGuard = useRaceGuard();
  const tariffAbortRef = useRef<AbortController | null>(null);
  const initialEstimateDoneRef = useRef(false);

  // ── Loaders ───────────────────────────────────────────────────────────────

  const loadShadowData = useCallback(
    async (windowHours: ShadowReportWindowHours, sourceAlias?: string) => {
      shadowAbortRef.current?.abort();
      const controller = new AbortController();
      shadowAbortRef.current = controller;
      const seq = shadowGuard.next();

      setShadowLoading(true);
      setShadowError(null);
      try {
        const trimmedAlias = sourceAlias?.trim() || undefined;
        const [rulesRes, reportRes] = await Promise.all([
          listShadowRules(
            { sourceAlias: trimmedAlias, page: 1, pageSize: 100 },
            controller.signal,
          ),
          getShadowReports(
            { sourceAlias: trimmedAlias, windowHours },
            controller.signal,
          ),
        ]);
        if (!shadowGuard.isLatest(seq)) return;
        setRules(rulesRes.items);
        setRulesTotal(rulesRes.total);
        setReport(reportRes);
        setSelectedRuleId((prev) => {
          if (
            prev &&
            reportRes.rulesSummary.some((item) => item.ruleId === prev)
          ) {
            return prev;
          }
          const withSamples = reportRes.rulesSummary.find(
            (item) => item.sampleCount > 0,
          );
          return (
            withSamples?.ruleId ?? reportRes.rulesSummary[0]?.ruleId ?? null
          );
        });
      } catch (err) {
        if (controller.signal.aborted || !shadowGuard.isLatest(seq)) return;
        setShadowError(err);
      } finally {
        if (shadowGuard.isLatest(seq)) {
          setShadowLoading(false);
        }
      }
    },
    [shadowGuard],
  );

  const runTariffEstimate = useCallback(
    async (opts: {
      modelId: string;
      inputTokens: number;
      outputTokens: number;
      cachedInputTokens: number;
      mode: TariffEvalMode;
      template: OffPeakTariffWindow | null;
    }) => {
      const trimmedModel = opts.modelId.trim();
      if (!trimmedModel) {
        message.warning(
          bi('请输入或选择一个模型 ID', 'Please enter or select a model ID'),
        );
        return;
      }

      tariffAbortRef.current?.abort();
      const controller = new AbortController();
      tariffAbortRef.current = controller;
      const seq = tariffGuard.next();

      setTariffEstimating(true);
      setTariffError(null);
      try {
        const payload: Parameters<typeof previewTariff>[0] = {
          modelId: trimmedModel,
          inputTokens: Math.max(0, Math.round(opts.inputTokens)),
          outputTokens: Math.max(0, Math.round(opts.outputTokens)),
          cachedInputTokens: Math.max(
            0,
            Math.min(
              Math.round(opts.inputTokens),
              Math.round(opts.cachedInputTokens),
            ),
          ),
        };
        if (opts.mode === 'simulate' && opts.template) {
          payload.at = computeSampleIsoForOffPeakWindow(opts.template);
          payload.offPeakWindows = [
            {
              ...opts.template,
              // Ensure the simulated window matches the chosen model cleanly
              modelPattern: '*',
            },
          ];
        }
        const res = await previewTariff(payload, controller.signal);
        if (!tariffGuard.isLatest(seq)) return;
        setTariffEstimate(res);
      } catch (err) {
        if (controller.signal.aborted || !tariffGuard.isLatest(seq)) return;
        setTariffError(err);
      } finally {
        if (tariffGuard.isLatest(seq)) {
          setTariffEstimating(false);
        }
      }
    },
    [bi, tariffGuard],
  );

  const loadCatalogData = useCallback(async () => {
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;
    const seq = catalogGuard.next();

    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const catalogRes = await getBundledCatalog(controller.signal);
      if (!catalogGuard.isLatest(seq)) return;
      setBundledCatalog(catalogRes);

      if (!initialEstimateDoneRef.current) {
        initialEstimateDoneRef.current = true;
        const defaultModel =
          catalogRes.models.find((m) =>
            m.modelPattern.toLowerCase().includes('deepseek'),
          )?.modelPattern ??
          catalogRes.models[0]?.modelPattern ??
          'deepseek-reasoner';
        const sampleModel = patternToSampleModelId(defaultModel);
        setEstimatorModelId(sampleModel);
        void runTariffEstimate({
          modelId: sampleModel,
          inputTokens: DEFAULT_ESTIMATOR_INPUT_TOKENS,
          outputTokens: DEFAULT_ESTIMATOR_OUTPUT_TOKENS,
          cachedInputTokens: DEFAULT_ESTIMATOR_CACHED_TOKENS,
          mode: 'live',
          template: catalogRes.offPeakTemplates[0] ?? null,
        });
      }
    } catch (err) {
      if (controller.signal.aborted || !catalogGuard.isLatest(seq)) return;
      setCatalogError(err);
    } finally {
      if (catalogGuard.isLatest(seq)) {
        setCatalogLoading(false);
      }
    }
  }, [catalogGuard, runTariffEstimate]);

  useEffect(() => {
    void loadShadowData(shadowWindowHours, aliasFilter);
    return () => {
      shadowAbortRef.current?.abort();
    };
  }, [aliasFilter, loadShadowData, shadowWindowHours]);

  useEffect(() => {
    void loadCatalogData();
    return () => {
      catalogAbortRef.current?.abort();
      tariffAbortRef.current?.abort();
    };
  }, [loadCatalogData]);

  // ── Shadow Rule Actions ───────────────────────────────────────────────────

  const handleOpenCreateModal = useCallback(() => {
    setRuleModalDraft({
      mode: 'create',
      name: '',
      sourceAlias: 'balanced',
      shadowTargetModel: '',
      sampleRatePct: DEFAULT_SHADOW_SAMPLE_RATE_PCT,
      maxDailyCostUsd: microUsdToUsd(DEFAULT_SHADOW_DAILY_CAP_MICRO_USD),
      enabled: true,
      expiresAtLocal: '',
    });
  }, []);

  const handleOpenEditModal = useCallback((rule: LlmShadowRuleView) => {
    setRuleModalDraft({
      mode: 'edit',
      ruleId: rule.id,
      name: rule.name,
      sourceAlias: rule.sourceAlias,
      shadowTargetModel: rule.shadowTargetModel,
      sampleRatePct: rule.sampleRatePct,
      maxDailyCostUsd: microUsdToUsd(rule.maxDailyCostMicroUsd),
      enabled: rule.enabled,
      expiresAtLocal: isoToLocalInputValue(rule.expiresAt),
    });
  }, []);

  const handleSaveRule = useCallback(async () => {
    if (!ruleModalDraft) return;
    const name = ruleModalDraft.name.trim();
    const sourceAlias = ruleModalDraft.sourceAlias.trim();
    const shadowTargetModel = ruleModalDraft.shadowTargetModel.trim();
    if (!name || !sourceAlias || !shadowTargetModel) {
      message.warning(
        bi(
          '请填写规则名称、主路由别名和影子候选模型',
          'Please enter rule name, source alias, and shadow target model',
        ),
      );
      return;
    }

    const expiresAt = localInputValueToIso(ruleModalDraft.expiresAtLocal);
    if (ruleModalDraft.expiresAtLocal.trim() && !expiresAt) {
      message.warning(
        bi('过期时间格式无效', 'Invalid expiry timestamp format'),
      );
      return;
    }

    setSavingRule(true);
    try {
      const payload = {
        name,
        sourceAlias,
        shadowTargetModel,
        sampleRatePct: Math.min(
          MAX_SHADOW_SAMPLE_RATE_PCT,
          Math.max(
            MIN_SHADOW_SAMPLE_RATE_PCT,
            Math.round(ruleModalDraft.sampleRatePct),
          ),
        ),
        maxDailyCostMicroUsd: usdToMicroUsd(ruleModalDraft.maxDailyCostUsd),
        enabled: ruleModalDraft.enabled,
        expiresAt,
      };

      if (ruleModalDraft.mode === 'create') {
        await createShadowRule(payload);
        message.success(
          bi('已创建影子流量灰度规则', 'Shadow canary rule created'),
        );
      } else if (ruleModalDraft.ruleId) {
        await updateShadowRule(ruleModalDraft.ruleId, payload);
        message.success(
          bi('已更新影子流量灰度规则', 'Shadow canary rule updated'),
        );
      }
      setRuleModalDraft(null);
      await loadShadowData(shadowWindowHours, aliasFilter);
    } catch (err) {
      showApiError(err);
    } finally {
      setSavingRule(false);
    }
  }, [aliasFilter, bi, loadShadowData, ruleModalDraft, shadowWindowHours]);

  const handleToggleRule = useCallback(
    async (rule: LlmShadowRuleView, nextEnabled: boolean) => {
      setTogglingRuleId(rule.id);
      try {
        await updateShadowRule(rule.id, { enabled: nextEnabled });
        message.success(
          nextEnabled
            ? bi(`已启用规则「${rule.name}」`, `Enabled rule "${rule.name}"`)
            : bi(`已暂停规则「${rule.name}」`, `Paused rule "${rule.name}"`),
        );
        await loadShadowData(shadowWindowHours, aliasFilter);
      } catch (err) {
        showApiError(err);
      } finally {
        setTogglingRuleId(null);
      }
    },
    [aliasFilter, bi, loadShadowData, shadowWindowHours],
  );

  const handleDeleteRule = useCallback(
    async (rule: LlmShadowRuleView) => {
      setDeletingRuleId(rule.id);
      try {
        await deleteShadowRule(rule.id);
        message.success(
          bi(`已删除规则「${rule.name}」`, `Deleted rule "${rule.name}"`),
        );
        await loadShadowData(shadowWindowHours, aliasFilter);
      } catch (err) {
        showApiError(err);
      } finally {
        setDeletingRuleId(null);
      }
    },
    [aliasFilter, bi, loadShadowData, shadowWindowHours],
  );

  // ── Catalog Sync Actions ──────────────────────────────────────────────────

  const handleRunCatalogSync = useCallback(
    async (dryRun: boolean) => {
      setSyncRunning(dryRun ? 'dry' : 'apply');
      try {
        const res = await runCatalogSync({
          dryRun,
          overwriteUnlockedOnly,
          includeProviderProbe,
          seedMissingPrices,
        });
        setSyncResult(res);
        setDiffFilter('all');
        if (dryRun) {
          message.info(
            bi(
              `演练完成：新增 ${res.added.length} 项，更新 ${res.updated.length} 项，保留锁定 ${res.skippedLocked.length} 项`,
              `Dry-run ready: ${res.added.length} added, ${res.updated.length} updated, ${res.skippedLocked.length} locked skipped`,
            ),
          );
        } else {
          message.success(
            bi(
              `目录同步已应用：新增 ${res.added.length} 项，更新 ${res.updated.length} 项（已记录审计日志）`,
              `Catalog sync applied: ${res.added.length} added, ${res.updated.length} updated (audit logged)`,
            ),
          );
        }
      } catch (err) {
        showApiError(err);
      } finally {
        setSyncRunning(null);
      }
    },
    [bi, includeProviderProbe, overwriteUnlockedOnly, seedMissingPrices],
  );

  // ── Derived Shadow Metrics ────────────────────────────────────────────────

  const activeRulesCount = useMemo(
    () => rules.filter((r) => r.enabled && !isDailyBudgetExhausted(r)).length,
    [rules],
  );

  const shadowRollup = useMemo(() => {
    const summaries = report?.rulesSummary ?? [];
    let totalSamples = 0;
    let totalPrimaryCost = 0;
    let totalShadowCost = 0;
    let weightedParitySum = 0;
    let weightedErrorSum = 0;

    for (const s of summaries) {
      totalSamples += s.sampleCount;
      totalPrimaryCost += s.primaryTotalCostMicroUsd;
      totalShadowCost += s.shadowTotalCostMicroUsd;
      weightedParitySum += s.finishParityPct * s.sampleCount;
      weightedErrorSum += s.errorRatePct * s.sampleCount;
    }

    const monthlyDeltaMicroUsd = computeProjectedMonthlyCostDeltaMicroUsd(
      totalPrimaryCost,
      totalShadowCost,
      report?.windowHours ?? shadowWindowHours,
    );
    const avgParityPct =
      totalSamples > 0 ? weightedParitySum / totalSamples : null;
    const avgErrorRatePct =
      totalSamples > 0 ? weightedErrorSum / totalSamples : null;

    return {
      totalSamples,
      totalPrimaryCost,
      totalShadowCost,
      monthlyDeltaMicroUsd,
      avgParityPct,
      avgErrorRatePct,
    };
  }, [report, shadowWindowHours]);

  const selectedSummary: LlmShadowReportRuleSummary | null = useMemo(() => {
    const list = report?.rulesSummary ?? [];
    if (list.length === 0) return null;
    if (selectedRuleId) {
      const found = list.find((item) => item.ruleId === selectedRuleId);
      if (found) return found;
    }
    return list[0];
  }, [report, selectedRuleId]);

  const shadowPostureTone: LiveStatusTone = useMemo(() => {
    if (rules.length === 0) return 'idle';
    if (
      shadowRollup.avgErrorRatePct != null &&
      shadowRollup.avgErrorRatePct >= 10
    ) {
      return 'warning';
    }
    if (activeRulesCount > 0) return 'online';
    return 'idle';
  }, [activeRulesCount, rules.length, shadowRollup.avgErrorRatePct]);

  const shadowWindowOptions = useMemo(
    () =>
      SHADOW_WINDOW_PRESETS.map((hrs) => ({
        value: hrs,
        label: hrs === 168 ? '7d' : `${hrs}h`,
      })),
    [],
  );

  // ── Derived Catalog & Tariff Data ─────────────────────────────────────────

  const normalizedDiffRows = useMemo(
    () => normalizeSyncDiffRows(syncResult),
    [syncResult],
  );

  const filteredDiffRows = useMemo(() => {
    if (diffFilter === 'all') return normalizedDiffRows;
    return normalizedDiffRows.filter((row) => row.kind === diffFilter);
  }, [diffFilter, normalizedDiffRows]);

  const activeTemplatesNow = useMemo(
    () => bundledCatalog?.activeOffPeakNow.activeTemplates ?? [],
    [bundledCatalog],
  );
  const isOffPeakActiveNow = activeTemplatesNow.length > 0;

  const modelAutoCompleteOptions = useMemo(() => {
    const models = bundledCatalog?.models ?? [];
    const seen = new Set<string>();
    const options: Array<{ value: string; label: string }> = [];
    for (const model of models) {
      const sample = patternToSampleModelId(model.modelPattern);
      if (seen.has(sample)) continue;
      seen.add(sample);
      options.push({
        value: sample,
        label: `${sample} (${model.vendor} · ${formatPricePer1M(model.defaultInputMicroUsdPer1M)} / ${formatPricePer1M(model.defaultOutputMicroUsdPer1M)})`,
      });
    }
    return options;
  }, [bundledCatalog]);

  const selectedOffPeakTemplate: OffPeakTariffWindow | null = useMemo(() => {
    const templates = bundledCatalog?.offPeakTemplates ?? [];
    return templates[selectedTemplateIndex] ?? templates[0] ?? null;
  }, [bundledCatalog, selectedTemplateIndex]);

  // ── Table Columns ─────────────────────────────────────────────────────────

  const shadowRuleColumns: TableProps<LlmShadowRuleView>['columns'] = useMemo(
    () => [
      {
        title: bi('规则与流量映射', 'Rule & Route Mapping'),
        key: 'name',
        width: 280,
        render: (_: unknown, record) => (
          <Space orientation="vertical" size={2}>
            <Space size={6} wrap>
              <Text strong>{record.name}</Text>
              {isDailyBudgetExhausted(record) && (
                <Tag color="warning" style={{ margin: 0 }}>
                  {bi('预算耗尽自动暂停', 'Auto-paused (Cap)')}
                </Tag>
              )}
            </Space>
            <Space size={4} wrap>
              <Tag color="blue" style={{ margin: 0 }}>
                {record.sourceAlias}
              </Tag>
              <Text type="secondary">→</Text>
              <Tag
                className="acf-shadow-cat-mono"
                style={{ margin: 0, fontSize: 12 }}
              >
                {record.shadowTargetModel}
              </Tag>
            </Space>
            {record.expiresAt && (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {bi('到期：', 'Expires: ')}
                {formatDateTime(record.expiresAt)}
              </Text>
            )}
          </Space>
        ),
      },
      {
        title: bi('采样率', 'Sample Rate'),
        dataIndex: 'sampleRatePct',
        key: 'sampleRatePct',
        width: 110,
        render: (pct: number) => (
          <Tag
            color="geekblue"
            className="acf-shadow-cat-mono"
            style={{ margin: 0, fontWeight: 600 }}
          >
            {pct}%
          </Tag>
        ),
      },
      {
        title: bi('每日预算上限 (UTC)', 'Daily Budget Cap (UTC)'),
        key: 'budget',
        width: 210,
        render: (_: unknown, record) => {
          const pct = computeDailyBudgetUsagePct(
            record.spentTodayMicroUsd,
            record.maxDailyCostMicroUsd,
          );
          return (
            <Space orientation="vertical" size={2} style={{ width: '100%' }}>
              <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
                {formatMicroUsd(record.spentTodayMicroUsd)} /{' '}
                {record.maxDailyCostMicroUsd > 0
                  ? formatMicroUsd(record.maxDailyCostMicroUsd)
                  : bi('无上限', 'Uncapped')}
              </Text>
              {record.maxDailyCostMicroUsd > 0 && (
                <Progress
                  percent={pct}
                  size="small"
                  showInfo={false}
                  strokeColor={budgetStrokeColor(pct)}
                />
              )}
            </Space>
          );
        },
      },
      {
        title: bi('启用', 'Active'),
        dataIndex: 'enabled',
        key: 'enabled',
        width: 88,
        render: (enabled: boolean, record) => (
          <Tooltip
            title={
              isAdmin
                ? enabled
                  ? bi('点击暂停镜像', 'Click to pause mirroring')
                  : bi('点击启用镜像', 'Click to enable mirroring')
                : bi('仅管理员可变更规则状态', 'Admin role required')
            }
          >
            <Switch
              size="small"
              checked={enabled}
              disabled={!isAdmin}
              loading={togglingRuleId === record.id}
              data-testid={`shadow-rule-toggle-${record.id}`}
              aria-label={bi(
                `切换规则 ${record.name}`,
                `Toggle rule ${record.name}`,
              )}
              onChange={(checked) => void handleToggleRule(record, checked)}
            />
          </Tooltip>
        ),
      },
      {
        title: bi('操作', 'Actions'),
        key: 'actions',
        width: 190,
        render: (_: unknown, record) => (
          <Space size={4}>
            <Button
              size="small"
              type={selectedRuleId === record.id ? 'primary' : 'default'}
              icon={<EyeOutlined />}
              data-testid={`shadow-rule-inspect-${record.id}`}
              onClick={() => setSelectedRuleId(record.id)}
            >
              {bi('报告', 'Report')}
            </Button>
            <Tooltip
              title={
                isAdmin
                  ? bi('编辑规则', 'Edit rule')
                  : bi('仅管理员可编辑', 'Admin role required')
              }
            >
              <Button
                size="small"
                icon={<EditOutlined />}
                disabled={!isAdmin}
                data-testid={`shadow-rule-edit-${record.id}`}
                aria-label={bi(
                  `编辑规则 ${record.name}`,
                  `Edit rule ${record.name}`,
                )}
                onClick={() => handleOpenEditModal(record)}
              />
            </Tooltip>
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              disabled={!isAdmin}
              loading={deletingRuleId === record.id}
              data-testid={`shadow-rule-delete-${record.id}`}
              aria-label={bi(
                `删除规则 ${record.name}`,
                `Delete rule ${record.name}`,
              )}
              onClick={(event) => {
                void dangerPopconfirm({
                  title: bi('确认删除此影子规则？', 'Delete this shadow rule?'),
                  description: bi(
                    '删除后将停止镜像并清理关联采样记录。',
                    'Mirroring will stop and linked samples will be removed.',
                  ),
                  okText: bi('删除', 'Delete'),
                  cancelText: bi('取消', 'Cancel'),
                  event,
                }).then((confirmed) => {
                  if (confirmed) void handleDeleteRule(record);
                });
              }}
            />
          </Space>
        ),
      },
    ],
    [
      bi,
      deletingRuleId,
      handleDeleteRule,
      handleOpenEditModal,
      handleToggleRule,
      isAdmin,
      selectedRuleId,
      togglingRuleId,
    ],
  );

  const sampleColumns: TableProps<LlmShadowSampleView>['columns'] = useMemo(
    () => [
      {
        title: bi('时间', 'Time'),
        dataIndex: 'createdAt',
        key: 'createdAt',
        width: 155,
        render: (ts: string) => (
          <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
            {formatDateTime(ts)}
          </Text>
        ),
      },
      {
        title: bi('主模型 → 影子模型', 'Primary -> Shadow'),
        key: 'models',
        width: 220,
        render: (_: unknown, s) => (
          <Space orientation="vertical" size={0}>
            <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
              {s.primaryModel}
            </Text>
            <Text
              type="secondary"
              className="acf-shadow-cat-mono"
              style={{ fontSize: 11 }}
            >
              → {s.shadowModel}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('延迟 (主 / 影)', 'Latency (P / S)'),
        key: 'latency',
        width: 150,
        render: (_: unknown, s) => {
          const delta = computeLatencyDelta(
            s.primaryLatencyMs,
            s.shadowLatencyMs,
          );
          return (
            <Space orientation="vertical" size={0}>
              <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
                {formatLatencyMs(s.primaryLatencyMs)} /{' '}
                {formatLatencyMs(s.shadowLatencyMs)}
              </Text>
              <Text
                style={{
                  fontSize: 11,
                  color:
                    delta.direction === 'faster'
                      ? 'var(--acf-color-success-text)'
                      : delta.direction === 'slower'
                        ? 'var(--acf-color-warning-text)'
                        : 'var(--acf-color-text-secondary)',
                }}
              >
                {delta.label}
              </Text>
            </Space>
          );
        },
      },
      {
        title: bi('费用 (主 / 影)', 'Cost (P / S)'),
        key: 'cost',
        width: 140,
        render: (_: unknown, s) => (
          <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
            {formatMicroUsd(s.primaryCostMicroUsd)} /{' '}
            {formatMicroUsd(s.shadowCostMicroUsd)}
          </Text>
        ),
      },
      {
        title: bi('一致性与状态', 'Parity & Status'),
        key: 'status',
        width: 195,
        render: (_: unknown, s) => (
          <Space size={4} wrap>
            <Tag
              color={
                s.status === 'ok'
                  ? 'success'
                  : s.status === 'timeout'
                    ? 'warning'
                    : 'error'
              }
              style={{ margin: 0 }}
            >
              {s.status.toUpperCase()}
            </Tag>
            <Tag
              color={s.finishReasonMatch ? 'green' : 'volcano'}
              style={{ margin: 0 }}
            >
              {s.finishReasonMatch
                ? bi('Finish一致', 'Finish OK')
                : bi('Finish偏移', 'Finish Diff')}
            </Tag>
            <Tag color={s.schemaValid ? 'blue' : 'error'} style={{ margin: 0 }}>
              {s.schemaValid ? 'Schema OK' : 'Schema Err'}
            </Tag>
          </Space>
        ),
      },
      {
        title: bi('脱敏差异预览', 'Scrubbed Diff Preview'),
        dataIndex: 'maskedDiffPreview',
        key: 'diff',
        render: (preview: string | null) =>
          preview ? (
            <pre className="acf-shadow-cat-diff-snippet">{preview}</pre>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
    ],
    [bi],
  );

  const catalogDiffColumns: TableProps<NormalizedCatalogDiffRow>['columns'] =
    useMemo(
      () => [
        {
          title: bi('变更类型', 'Change'),
          dataIndex: 'kind',
          key: 'kind',
          width: 120,
          render: (kind: NormalizedCatalogDiffRow['kind']) => {
            switch (kind) {
              case 'added':
                return (
                  <Tag color="success" style={{ margin: 0 }}>
                    {bi('新增', 'Added')}
                  </Tag>
                );
              case 'updated':
                return (
                  <Tag color="processing" style={{ margin: 0 }}>
                    {bi('更新', 'Updated')}
                  </Tag>
                );
              case 'skipped_locked':
                return (
                  <Tag
                    color="warning"
                    icon={<LockOutlined />}
                    style={{ margin: 0 }}
                  >
                    {bi('锁定跳过', 'Locked')}
                  </Tag>
                );
              case 'unmatched':
                return (
                  <Tag color="default" style={{ margin: 0 }}>
                    {bi('未匹配', 'Unmatched')}
                  </Tag>
                );
            }
          },
        },
        {
          title: bi('Provider / 模型', 'Provider / Model'),
          key: 'model',
          width: 240,
          render: (_: unknown, row) => (
            <Space orientation="vertical" size={2}>
              <Text
                strong
                className="acf-shadow-cat-mono"
                style={{ fontSize: 12 }}
              >
                {row.capabilityKey}
              </Text>
              {row.matchedPattern && (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {bi('匹配模板：', 'Pattern: ')}
                  <span className="acf-shadow-cat-mono">
                    {row.matchedPattern}
                  </span>
                  {row.vendor ? ` · ${row.vendor}` : ''}
                </Text>
              )}
              {row.reason === 'no_bundled_pattern_match' && (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {bi(
                    '无内置目录匹配（可能为私有或已弃用模型）',
                    'No bundled pattern match (custom or deprecated model)',
                  )}
                </Text>
              )}
            </Space>
          ),
        },
        {
          title: bi('上下文窗口 / 最大输出', 'Context Window / Max Output'),
          key: 'window',
          width: 205,
          render: (_: unknown, row) => {
            if (!row.after && !row.before) {
              return <Text type="secondary">—</Text>;
            }
            const beforeCtx = row.before?.contextWindow;
            const afterCtx = row.after?.contextWindow;
            const beforeOut = row.before?.maxOutputTokens;
            const afterOut = row.after?.maxOutputTokens;
            const ctxChanged =
              beforeCtx != null && afterCtx != null && beforeCtx !== afterCtx;
            return (
              <Space orientation="vertical" size={2}>
                <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
                  {bi('上下文：', 'Ctx: ')}
                  {ctxChanged
                    ? `${formatCompactTokens(beforeCtx)} → ${formatCompactTokens(afterCtx)}`
                    : formatCompactTokens(afterCtx ?? beforeCtx)}
                </Text>
                <Text
                  type="secondary"
                  className="acf-shadow-cat-mono"
                  style={{ fontSize: 11 }}
                >
                  {bi('输出：', 'Out: ')}
                  {beforeOut != null &&
                  afterOut != null &&
                  beforeOut !== afterOut
                    ? `${formatCompactTokens(beforeOut)} → ${formatCompactTokens(afterOut)}`
                    : formatCompactTokens(afterOut ?? beforeOut)}
                </Text>
              </Space>
            );
          },
        },
        {
          title: bi('能力与变更字段', 'Capabilities & Changed Fields'),
          key: 'caps',
          width: 230,
          render: (_: unknown, row) => {
            const caps = formatCapabilityTags(row.after ?? row.before);
            return (
              <Space orientation="vertical" size={4}>
                {caps.length > 0 && (
                  <Space size={4} wrap>
                    {caps.map((cap) => (
                      <Tag key={cap} style={{ margin: 0, fontSize: 11 }}>
                        {cap}
                      </Tag>
                    ))}
                  </Space>
                )}
                {row.changedFields.length > 0 && (
                  <Space size={4} wrap>
                    {row.changedFields.map((field) => (
                      <Tag
                        key={field}
                        color="blue"
                        style={{ margin: 0, fontSize: 11 }}
                      >
                        {formatCapabilityFieldLabel(field, bi)}
                      </Tag>
                    ))}
                  </Space>
                )}
              </Space>
            );
          },
        },
        {
          title: bi('参考单价 (每 1M Tokens)', 'Default Pricing (per 1M)'),
          key: 'pricing',
          width: 210,
          render: (_: unknown, row) => {
            if (row.defaultInputMicroUsdPer1M == null) {
              return <Text type="secondary">—</Text>;
            }
            return (
              <Space orientation="vertical" size={2}>
                <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
                  In {formatPricePer1M(row.defaultInputMicroUsdPer1M)} · Out{' '}
                  {formatPricePer1M(row.defaultOutputMicroUsdPer1M)}
                </Text>
                {row.priceSeeded ? (
                  <Tag color="success" style={{ margin: 0, fontSize: 11 }}>
                    {bi('已补齐默认单价', 'Default Price Seeded')}
                  </Tag>
                ) : row.hasConfiguredPrice ? (
                  <Tag color="default" style={{ margin: 0, fontSize: 11 }}>
                    {bi('保留已配置价格', 'Custom Price Preserved')}
                  </Tag>
                ) : (
                  <Tag color="warning" style={{ margin: 0, fontSize: 11 }}>
                    {bi('待补齐单价', 'Unpriced (Default Available)')}
                  </Tag>
                )}
              </Space>
            );
          },
        },
      ],
      [bi],
    );

  const bundledModelColumns: TableProps<BundledCatalogModel>['columns'] =
    useMemo(
      () => [
        {
          title: bi('模型匹配模式', 'Model Pattern'),
          dataIndex: 'modelPattern',
          key: 'pattern',
          width: 190,
          render: (p: string, m) => (
            <Space orientation="vertical" size={0}>
              <Text
                strong
                className="acf-shadow-cat-mono"
                style={{ fontSize: 12 }}
              >
                {p}
              </Text>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {m.vendor} · {m.family}
              </Text>
            </Space>
          ),
        },
        {
          title: bi('上下文 / 输出', 'Context / Output'),
          key: 'limits',
          width: 140,
          render: (_: unknown, m) => (
            <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
              {formatCompactTokens(m.contextWindow)} /{' '}
              {formatCompactTokens(m.maxOutputTokens)}
            </Text>
          ),
        },
        {
          title: bi('能力', 'Capabilities'),
          key: 'caps',
          width: 210,
          render: (_: unknown, m) => (
            <Space size={4} wrap>
              {formatCapabilityTags(m).map((cap) => (
                <Tag key={cap} style={{ margin: 0, fontSize: 11 }}>
                  {cap}
                </Tag>
              ))}
            </Space>
          ),
        },
        {
          title: bi('默认单价 (In / Out / Cache / 1M)', 'Rates (In / Out / Cache)'),
          key: 'rates',
          render: (_: unknown, m) => (
            <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
              {formatPricePer1M(m.defaultInputMicroUsdPer1M)} /{' '}
              {formatPricePer1M(m.defaultOutputMicroUsdPer1M)} /{' '}
              {m.defaultCacheReadMicroUsdPer1M != null
                ? formatPricePer1M(m.defaultCacheReadMicroUsdPer1M)
                : '—'}
            </Text>
          ),
        },
      ],
      [bi],
    );

  const probeColumns: TableProps<CatalogSyncProbeResult>['columns'] = useMemo(
    () => [
      {
        title: bi('Provider', 'Provider'),
        dataIndex: 'providerId',
        key: 'providerId',
        width: 180,
        render: (id: string) => (
          <Text className="acf-shadow-cat-mono">{id}</Text>
        ),
      },
      {
        title: bi('状态', 'Status'),
        dataIndex: 'ok',
        key: 'ok',
        width: 100,
        render: (ok: boolean) => (
          <Tag color={ok ? 'success' : 'error'} style={{ margin: 0 }}>
            {ok ? bi('通过', 'OK') : bi('失败', 'Failed')}
          </Tag>
        ),
      },
      {
        title: bi('探测模型', 'Discovered Model'),
        dataIndex: 'discoveredModel',
        key: 'discoveredModel',
        width: 180,
        render: (m: string | null) => (
          <Text className="acf-shadow-cat-mono">{m ?? '—'}</Text>
        ),
      },
      {
        title: bi('耗时', 'Latency'),
        dataIndex: 'latencyMs',
        key: 'latencyMs',
        width: 100,
        render: (ms: number) => (
          <Text className="acf-shadow-cat-mono">{formatLatencyMs(ms)}</Text>
        ),
      },
      {
        title: bi('说明', 'Message'),
        dataIndex: 'message',
        key: 'message',
        render: (msg: string) => <Text style={{ fontSize: 12 }}>{msg}</Text>,
      },
    ],
    [bi],
  );

  const offPeakTemplateColumns: TableProps<OffPeakTariffWindow>['columns'] =
    useMemo(
      () => [
        {
          title: bi('时段名称', 'Schedule Name'),
          key: 'name',
          width: 190,
          render: (_: unknown, tpl, idx) => (
            <Space orientation="vertical" size={0}>
              <Text strong>
                {tpl.name ?? bi(`错峰窗口 #${idx + 1}`, `Off-Peak #${idx + 1}`)}
              </Text>
              <Text
                type="secondary"
                className="acf-shadow-cat-mono"
                style={{ fontSize: 11 }}
              >
                {tpl.modelPattern ?? '*'}
              </Text>
            </Space>
          ),
        },
        {
          title: bi('时间窗口与时区', 'Window & Timezone'),
          key: 'window',
          width: 230,
          render: (_: unknown, tpl) => (
            <Space orientation="vertical" size={2}>
              <Space size={4} wrap>
                <Text className="acf-shadow-cat-mono" style={{ fontSize: 12 }}>
                  {tpl.startTime} - {tpl.endTime}
                </Text>
                {isOvernightWindow(tpl.startTime, tpl.endTime) && (
                  <Tag color="purple" style={{ margin: 0, fontSize: 11 }}>
                    {bi('跨日', 'Overnight')}
                  </Tag>
                )}
              </Space>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {tpl.timezone} · {formatDaysOfWeek(tpl.daysOfWeek, bi)}
              </Text>
            </Space>
          ),
        },
        {
          title: bi('费率倍率 / 折扣', 'Multiplier / Discount'),
          dataIndex: 'multiplier',
          key: 'multiplier',
          width: 160,
          render: (mult: number) => {
            const discountPct = Math.round((1 - mult) * 100);
            return (
              <Space size={6}>
                <Tag
                  color="success"
                  className="acf-shadow-cat-mono"
                  style={{ margin: 0, fontWeight: 600 }}
                >
                  {mult.toFixed(2)}x
                </Tag>
                <Text
                  style={{
                    fontSize: 12,
                    color: 'var(--acf-color-success-text)',
                    fontWeight: 600,
                  }}
                >
                  -{discountPct}%
                </Text>
              </Space>
            );
          },
        },
        {
          title: bi('当前状态', 'Status'),
          key: 'activeNow',
          width: 120,
          render: (_: unknown, tpl) => {
            const isMatched = activeTemplatesNow.some(
              (a) =>
                a.timezone === tpl.timezone &&
                a.startTime === tpl.startTime &&
                a.endTime === tpl.endTime &&
                a.multiplier === tpl.multiplier,
            );
            return isMatched ? (
              <Tag color="success" style={{ margin: 0 }}>
                {bi('生效中', 'Active Now')}
              </Tag>
            ) : (
              <Tag color="default" style={{ margin: 0 }}>
                {bi('待触发', 'Scheduled')}
              </Tag>
            );
          },
        },
        {
          title: bi('试算', 'Simulate'),
          key: 'simulate',
          width: 115,
          render: (_: unknown, tpl, idx) => (
            <Button
              size="small"
              icon={<DollarOutlined />}
              data-testid={`offpeak-simulate-${idx}`}
              onClick={() => {
                setSelectedTemplateIndex(idx);
                setTariffEvalMode('simulate');
                void runTariffEstimate({
                  modelId: estimatorModelId,
                  inputTokens: estimatorInputTokens,
                  outputTokens: estimatorOutputTokens,
                  cachedInputTokens: estimatorCachedTokens,
                  mode: 'simulate',
                  template: tpl,
                });
              }}
            >
              {bi('试算', 'Simulate')}
            </Button>
          ),
        },
      ],
      [
        activeTemplatesNow,
        bi,
        estimatorCachedTokens,
        estimatorInputTokens,
        estimatorModelId,
        estimatorOutputTokens,
        runTariffEstimate,
      ],
    );

  // ── Render: Tab 1 (Shadow-Traffic Canary) ─────────────────────────────────

  const renderShadowSection = () => {
    const selectedP50Delta = selectedSummary
      ? computeLatencyDelta(
          selectedSummary.primaryP50Ms,
          selectedSummary.shadowP50Ms,
        )
      : { deltaMs: null, label: '—', direction: 'none' as const };
    const selectedP95Delta = selectedSummary
      ? computeLatencyDelta(
          selectedSummary.primaryP95Ms,
          selectedSummary.shadowP95Ms,
        )
      : { deltaMs: null, label: '—', direction: 'none' as const };
    const selectedMonthlyDelta = selectedSummary
      ? computeProjectedMonthlyCostDeltaMicroUsd(
          selectedSummary.primaryTotalCostMicroUsd,
          selectedSummary.shadowTotalCostMicroUsd,
          report?.windowHours ?? shadowWindowHours,
        )
      : null;

    return (
      <Space
        orientation="vertical"
        size={compact ? 12 : 16}
        style={{ width: '100%' }}
        data-testid="shadow-canary-section"
      >
        {/* Toolbar */}
        <div className="acf-shadow-cat-toolbar">
          <div className="acf-shadow-cat-toolbar-left">
            <LiveStatusPulse
              status={shadowPostureTone}
              variant="pill"
              size="sm"
              label={
                activeRulesCount > 0
                  ? bi(
                      `${activeRulesCount} 条影子灰度运行中`,
                      `${activeRulesCount} Canary Active`,
                    )
                  : bi('暂无运行中灰度', 'Canary Idle')
              }
              testId="shadow-live-pulse"
            />
            <Tooltip
              title={bi(
                '服务端在持久化影子差异预览前自动执行 PII 与凭据脱敏',
                'Server-side secret and PII scrubbing is enforced before persisting diff previews',
              )}
            >
              <Tag
                color="blue"
                icon={<SafetyCertificateOutlined />}
                style={{ margin: 0 }}
              >
                {bi('Diff 自动脱敏已开启', 'PII Diff Scrubbing Active')}
              </Tag>
            </Tooltip>
          </div>

          <div className="acf-shadow-cat-toolbar-right">
            <Input
              allowClear
              size="small"
              style={{ width: 170 }}
              placeholder={bi('按主路由别名筛选', 'Filter source alias')}
              value={aliasFilter}
              onChange={(e) => setAliasFilter(e.target.value)}
              data-testid="shadow-alias-filter"
            />
            <Segmented
              size="small"
              options={shadowWindowOptions}
              value={shadowWindowHours}
              onChange={(val) =>
                setShadowWindowHours(val as ShadowReportWindowHours)
              }
              data-testid="shadow-window-segmented"
            />
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={shadowLoading}
              onClick={() => void loadShadowData(shadowWindowHours, aliasFilter)}
              data-testid="shadow-refresh-btn"
            >
              {bi('刷新', 'Refresh')}
            </Button>
            <Tooltip
              title={
                isAdmin
                  ? undefined
                  : bi('仅管理员可创建影子灰度规则', 'Admin role required')
              }
            >
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                disabled={!isAdmin}
                onClick={handleOpenCreateModal}
                data-testid="shadow-create-rule-btn"
              >
                {bi('新建影子规则', 'New Shadow Rule')}
              </Button>
            </Tooltip>
          </div>
        </div>

        {shadowError ? (
          <StateError
            error={shadowError}
            title={bi(
              '加载影子灰度数据失败',
              'Failed to load shadow canary data',
            )}
            onRetry={() => void loadShadowData(shadowWindowHours, aliasFilter)}
          />
        ) : null}

        {/* KPI Strip */}
        <div className="acf-shadow-cat-kpi-grid">
          <div className="acf-shadow-cat-kpi-card" data-testid="shadow-kpi-rules">
            <span className="acf-shadow-cat-kpi-label">
              <ExperimentOutlined />
              {bi('生效 / 全部规则', 'Active / Total Rules')}
            </span>
            <span className="acf-shadow-cat-kpi-value">
              {activeRulesCount} / {rulesTotal}
            </span>
            <span className="acf-shadow-cat-kpi-sub">
              {bi('异步镜像不影响主请求返回', 'Async mirror, zero user latency impact')}
            </span>
          </div>

          <div
            className="acf-shadow-cat-kpi-card"
            data-testid="shadow-kpi-samples"
          >
            <span className="acf-shadow-cat-kpi-label">
              <ThunderboltOutlined />
              {bi(
                `近 ${shadowWindowHours === 168 ? '7 天' : `${shadowWindowHours}h`} 采样数`,
                `Samples (${shadowWindowHours === 168 ? '7d' : `${shadowWindowHours}h`})`,
              )}
            </span>
            <span className="acf-shadow-cat-kpi-value">
              {formatCompactTokens(shadowRollup.totalSamples)}
            </span>
            <span className="acf-shadow-cat-kpi-sub">
              {report?.generatedAt
                ? bi(
                    `统计于 ${formatDateTime(report.generatedAt)}`,
                    `Updated ${formatDateTime(report.generatedAt)}`,
                  )
                : bi('等待首个采样样本', 'Awaiting first sample')}
            </span>
          </div>

          <div className="acf-shadow-cat-kpi-card" data-testid="shadow-kpi-cost">
            <span className="acf-shadow-cat-kpi-label">
              <DollarOutlined />
              {bi('预估 30 天成本差额', 'Projected 30d Cost Delta')}
            </span>
            <span
              className={`acf-shadow-cat-kpi-value ${
                shadowRollup.monthlyDeltaMicroUsd != null &&
                shadowRollup.monthlyDeltaMicroUsd < 0
                  ? 'acf-shadow-cat-kpi-value--success'
                  : shadowRollup.monthlyDeltaMicroUsd != null &&
                      shadowRollup.monthlyDeltaMicroUsd > 0
                    ? 'acf-shadow-cat-kpi-value--warning'
                    : ''
              }`}
            >
              {formatSignedMicroUsd(shadowRollup.monthlyDeltaMicroUsd)}
            </span>
            <span className="acf-shadow-cat-kpi-sub">
              {shadowRollup.monthlyDeltaMicroUsd != null &&
              shadowRollup.monthlyDeltaMicroUsd < 0
                ? bi('负值表示切换影子模型预计节省', 'Negative = projected monthly savings')
                : bi('正值表示候选模型预计增支', 'Positive = projected monthly overhead')}
            </span>
          </div>

          <div
            className="acf-shadow-cat-kpi-card"
            data-testid="shadow-kpi-parity"
          >
            <span className="acf-shadow-cat-kpi-label">
              <CheckCircleOutlined />
              {bi('Finish 一致率 / 错误率', 'Finish Parity / Error Rate')}
            </span>
            <span className="acf-shadow-cat-kpi-value">
              {formatPercent(shadowRollup.avgParityPct)} /{' '}
              {formatPercent(shadowRollup.avgErrorRatePct)}
            </span>
            <span className="acf-shadow-cat-kpi-sub">
              {bi('按采样量加权汇总', 'Sample-weighted across active rules')}
            </span>
          </div>
        </div>

        {/* Rules Table */}
        <Card
          size="small"
          title={bi('影子流量灰度规则', 'Shadow-Traffic Canary Rules')}
          extra={
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi(`共 ${rulesTotal} 条`, `${rulesTotal} rules`)}
            </Text>
          }
        >
          {shadowLoading && rules.length === 0 ? (
            <Skeleton active paragraph={{ rows: 3 }} />
          ) : rules.length === 0 ? (
            <Empty
              description={bi(
                '暂无影子灰度规则。创建规则后可将主别名流量按比例异步镜像至候选模型进行零风险对比。',
                'No shadow canary rules yet. Mirror a percentage of production traffic to evaluate candidate models safely.',
              )}
            >
              {isAdmin && (
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={handleOpenCreateModal}
                >
                  {bi('创建首条规则', 'Create First Rule')}
                </Button>
              )}
            </Empty>
          ) : (
            <Table<LlmShadowRuleView>
              rowKey="id"
              size="small"
              columns={shadowRuleColumns}
              dataSource={rules}
              pagination={rules.length > 10 ? { pageSize: 10 } : false}
              scroll={{ x: 860 }}
              data-testid="shadow-rules-table"
            />
          )}
        </Card>

        {/* Primary vs Shadow Comparison Report */}
        <Card
          size="small"
          title={bi(
            '主模型 vs 影子候选模型对比报告',
            'Primary vs Shadow Comparison Report',
          )}
          data-testid="shadow-comparison-card"
          extra={
            (report?.rulesSummary.length ?? 0) > 0 ? (
              <Select
                size="small"
                style={{ minWidth: 240 }}
                value={selectedSummary?.ruleId}
                onChange={(val) => setSelectedRuleId(val)}
                data-testid="shadow-report-rule-select"
                options={(report?.rulesSummary ?? []).map((s) => ({
                  value: s.ruleId,
                  label: `${s.name} (${s.sourceAlias} -> ${s.shadowTargetModel})`,
                }))}
              />
            ) : null
          }
        >
          {!selectedSummary ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi(
                '暂无对比报告数据',
                'No comparison metrics available yet',
              )}
            />
          ) : (
            <Space orientation="vertical" size={14} style={{ width: '100%' }}>
              <Space
                style={{
                  width: '100%',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                }}
              >
                <Space size={8} wrap>
                  <Text strong>{selectedSummary.name}</Text>
                  <Tag color="blue" style={{ margin: 0 }}>
                    {selectedSummary.sourceAlias}
                  </Tag>
                  <Text type="secondary">→</Text>
                  <Tag className="acf-shadow-cat-mono" style={{ margin: 0 }}>
                    {selectedSummary.shadowTargetModel}
                  </Tag>
                  <Tag color="geekblue" style={{ margin: 0 }}>
                    {selectedSummary.sampleRatePct}%
                  </Tag>
                </Space>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {bi(
                    `窗口：近 ${report?.windowHours ?? shadowWindowHours}h · 样本数 ${selectedSummary.sampleCount}`,
                    `Window: ${report?.windowHours ?? shadowWindowHours}h · ${selectedSummary.sampleCount} samples`,
                  )}
                </Text>
              </Space>

              <div className="acf-shadow-cat-compare-grid">
                {/* Latency Delta Box */}
                <div
                  className="acf-shadow-cat-compare-box"
                  data-testid="shadow-compare-latency"
                >
                  <div className="acf-shadow-cat-compare-title">
                    <span>{bi('延迟对比 (P50 / P95)', 'Latency (P50 / P95)')}</span>
                    <span
                      className={`acf-shadow-cat-delta-pill ${
                        selectedP50Delta.direction === 'faster'
                          ? 'acf-shadow-cat-delta-pill--good'
                          : selectedP50Delta.direction === 'slower'
                            ? 'acf-shadow-cat-delta-pill--warn'
                            : ''
                      }`}
                    >
                      P50 {selectedP50Delta.label}
                    </span>
                  </div>
                  <div className="acf-shadow-cat-metric-pair">
                    <div className="acf-shadow-cat-metric-cell">
                      <span className="acf-shadow-cat-metric-cell-label">
                        {bi('主模型 P50 / P95', 'Primary P50 / P95')}
                      </span>
                      <span className="acf-shadow-cat-metric-cell-value">
                        {formatLatencyMs(selectedSummary.primaryP50Ms)} /{' '}
                        {formatLatencyMs(selectedSummary.primaryP95Ms)}
                      </span>
                    </div>
                    <div className="acf-shadow-cat-metric-cell">
                      <span className="acf-shadow-cat-metric-cell-label">
                        {bi('影子模型 P50 / P95', 'Shadow P50 / P95')}
                      </span>
                      <span className="acf-shadow-cat-metric-cell-value">
                        {formatLatencyMs(selectedSummary.shadowP50Ms)} /{' '}
                        {formatLatencyMs(selectedSummary.shadowP95Ms)}
                      </span>
                    </div>
                  </div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi('P95 延迟变化：', 'P95 Latency Delta: ')}
                    <strong className="acf-shadow-cat-mono">
                      {selectedP95Delta.label}
                    </strong>
                  </Text>
                </div>

                {/* Cost Delta Box */}
                <div
                  className="acf-shadow-cat-compare-box"
                  data-testid="shadow-compare-cost"
                >
                  <div className="acf-shadow-cat-compare-title">
                    <span>{bi('Token 成本与月度预测', 'Cost & 30d Projection')}</span>
                    <span
                      className={`acf-shadow-cat-delta-pill ${
                        selectedSummary.estimatedSavingsPct > 0
                          ? 'acf-shadow-cat-delta-pill--good'
                          : selectedSummary.estimatedSavingsPct < 0
                            ? 'acf-shadow-cat-delta-pill--bad'
                            : ''
                      }`}
                    >
                      {selectedSummary.estimatedSavingsPct > 0
                        ? bi(
                            `节省 ${selectedSummary.estimatedSavingsPct.toFixed(1)}%`,
                            `-${selectedSummary.estimatedSavingsPct.toFixed(1)}% cheaper`,
                          )
                        : selectedSummary.estimatedSavingsPct < 0
                          ? bi(
                              `增支 ${Math.abs(selectedSummary.estimatedSavingsPct).toFixed(1)}%`,
                              `+${Math.abs(selectedSummary.estimatedSavingsPct).toFixed(1)}% costlier`,
                            )
                          : bi('持平 0%', '0% delta')}
                    </span>
                  </div>
                  <div className="acf-shadow-cat-metric-pair">
                    <div className="acf-shadow-cat-metric-cell">
                      <span className="acf-shadow-cat-metric-cell-label">
                        {bi('主模型窗口费用', 'Primary Window Cost')}
                      </span>
                      <span className="acf-shadow-cat-metric-cell-value">
                        {formatMicroUsd(
                          selectedSummary.primaryTotalCostMicroUsd,
                        )}
                      </span>
                    </div>
                    <div className="acf-shadow-cat-metric-cell">
                      <span className="acf-shadow-cat-metric-cell-label">
                        {bi('影子窗口费用', 'Shadow Window Cost')}
                      </span>
                      <span className="acf-shadow-cat-metric-cell-value">
                        {formatMicroUsd(
                          selectedSummary.shadowTotalCostMicroUsd,
                        )}
                      </span>
                    </div>
                  </div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi('折算 30 天差额：', 'Projected 30d Delta: ')}
                    <strong className="acf-shadow-cat-mono">
                      {formatSignedMicroUsd(selectedMonthlyDelta)}
                    </strong>
                  </Text>
                </div>

                {/* Quality & Parity Box */}
                <div
                  className="acf-shadow-cat-compare-box"
                  data-testid="shadow-compare-quality"
                >
                  <div className="acf-shadow-cat-compare-title">
                    <span>{bi('一致性与可靠性', 'Parity & Reliability')}</span>
                    <span
                      className={`acf-shadow-cat-delta-pill ${
                        selectedSummary.errorRatePct === 0
                          ? 'acf-shadow-cat-delta-pill--good'
                          : selectedSummary.errorRatePct >= 10
                            ? 'acf-shadow-cat-delta-pill--bad'
                            : 'acf-shadow-cat-delta-pill--warn'
                      }`}
                    >
                      {bi('错误率 ', 'Errors ')}
                      {formatPercent(selectedSummary.errorRatePct)}
                    </span>
                  </div>
                  <div className="acf-shadow-cat-metric-pair">
                    <div className="acf-shadow-cat-metric-cell">
                      <span className="acf-shadow-cat-metric-cell-label">
                        {bi('Finish-Reason 一致率', 'Finish-Reason Parity')}
                      </span>
                      <span className="acf-shadow-cat-metric-cell-value">
                        {formatPercent(selectedSummary.finishParityPct)}
                      </span>
                    </div>
                    <div className="acf-shadow-cat-metric-cell">
                      <span className="acf-shadow-cat-metric-cell-label">
                        {bi('Schema 合规率', 'Schema Pass Rate')}
                      </span>
                      <span className="acf-shadow-cat-metric-cell-value">
                        {formatPercent(selectedSummary.schemaPassRatePct)}
                      </span>
                    </div>
                  </div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi('总对比样本数：', 'Total Samples Evaluated: ')}
                    <strong className="acf-shadow-cat-mono">
                      {selectedSummary.sampleCount}
                    </strong>
                  </Text>
                </div>
              </div>

              {/* Recent Samples */}
              {selectedSummary.recentSamples.length > 0 && (
                <div>
                  <Text
                    strong
                    style={{ display: 'block', marginBottom: 8, fontSize: 13 }}
                  >
                    {bi(
                      `近期对比样本（最多 20 条）`,
                      `Recent Mirrored Samples (up to 20)`,
                    )}
                  </Text>
                  <Table<LlmShadowSampleView>
                    rowKey="id"
                    size="small"
                    columns={sampleColumns}
                    dataSource={selectedSummary.recentSamples}
                    pagination={
                      selectedSummary.recentSamples.length > 5
                        ? { pageSize: 5 }
                        : false
                    }
                    scroll={{ x: 960 }}
                    data-testid="shadow-samples-table"
                  />
                </div>
              )}
            </Space>
          )}
        </Card>
      </Space>
    );
  };

  // ── Render: Tab 2 (Catalog Auto-Sync & Off-Peak Tariff) ───────────────────

  const renderCatalogSection = () => {
    const syncTotalChanges =
      (syncResult?.added.length ?? 0) + (syncResult?.updated.length ?? 0);

    return (
      <Space
        orientation="vertical"
        size={compact ? 12 : 16}
        style={{ width: '100%' }}
        data-testid="catalog-tariff-section"
      >
        {catalogError ? (
          <StateError
            error={catalogError}
            title={bi(
              '加载内置模型目录与错峰费率失败',
              'Failed to load model catalog and off-peak tariffs',
            )}
            onRetry={() => void loadCatalogData()}
          />
        ) : null}

        {/* Card 1: Model Catalog Auto-Sync */}
        <Card
          size="small"
          data-testid="catalog-sync-card"
          title={
            <Space size={8} wrap>
              <CloudSyncOutlined />
              <span>
                {bi(
                  '模型能力目录自动发现与同步',
                  'Model Catalog Auto-Discovery Sync',
                )}
              </span>
              {bundledCatalog?.catalogVersion && (
                <Tag
                  color="blue"
                  className="acf-shadow-cat-mono"
                  style={{ margin: 0 }}
                >
                  v{bundledCatalog.catalogVersion}
                </Tag>
              )}
            </Space>
          }
          extra={
            <Space size={8} wrap>
              <Button
                size="small"
                onClick={() => setShowBundledModels((v) => !v)}
                data-testid="catalog-toggle-bundled-btn"
              >
                {showBundledModels
                  ? bi('隐藏内置模板', 'Hide Bundled Templates')
                  : bi(
                      `查看内置模板 (${bundledCatalog?.models.length ?? 0})`,
                      `Bundled Templates (${bundledCatalog?.models.length ?? 0})`,
                    )}
              </Button>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={catalogLoading}
                onClick={() => void loadCatalogData()}
              >
                {bi('刷新', 'Refresh')}
              </Button>
            </Space>
          }
        >
          {catalogLoading && !bundledCatalog ? (
            <Skeleton active paragraph={{ rows: 3 }} />
          ) : (
            <Space orientation="vertical" size={14} style={{ width: '100%' }}>
              {/* Sync Controls & Options */}
              <div className="acf-shadow-cat-toolbar">
                <Space size={14} wrap>
                  <Checkbox
                    checked={overwriteUnlockedOnly}
                    onChange={(e) => setOverwriteUnlockedOnly(e.target.checked)}
                    data-testid="catalog-opt-unlocked"
                  >
                    {bi(
                      '仅更新未锁定条目（保留管理员锁定）',
                      'Overwrite unlocked only (preserve admin locks)',
                    )}
                  </Checkbox>
                  <Checkbox
                    checked={seedMissingPrices}
                    onChange={(e) => setSeedMissingPrices(e.target.checked)}
                    data-testid="catalog-opt-seed-prices"
                  >
                    {bi(
                      '补齐缺失模型默认价格',
                      'Seed missing default model prices',
                    )}
                  </Checkbox>
                  <Checkbox
                    checked={includeProviderProbe}
                    onChange={(e) => setIncludeProviderProbe(e.target.checked)}
                    data-testid="catalog-opt-probe"
                  >
                    {bi(
                      '附带上游实时探测（默认关闭以兼容离线环境）',
                      'Include live provider probe (off = air-gap safe)',
                    )}
                  </Checkbox>
                </Space>

                <Space size={8} wrap>
                  <Tooltip
                    title={
                      isAdmin
                        ? undefined
                        : bi('仅管理员可执行目录同步', 'Admin role required')
                    }
                  >
                    <Button
                      icon={<SyncOutlined />}
                      disabled={!isAdmin || syncRunning !== null}
                      loading={syncRunning === 'dry'}
                      onClick={() => void handleRunCatalogSync(true)}
                      data-testid="catalog-dry-run-btn"
                    >
                      {bi('演练目录同步 (Dry-Run)', 'Dry-Run Catalog Sync')}
                    </Button>
                  </Tooltip>

                  <Popconfirm
                    title={bi(
                      '确认应用模型目录同步？',
                      'Apply catalog sync changes?',
                    )}
                    description={bi(
                      '将写入最新模型能力元数据（管理员锁定项始终保留），并记录审计日志。',
                      'Updates unlocked model capabilities and writes an audit log entry. Admin-locked entries are preserved.',
                    )}
                    okText={bi('确认应用', 'Apply Sync')}
                    cancelText={bi('取消', 'Cancel')}
                    disabled={!isAdmin || syncRunning !== null}
                    onConfirm={() => void handleRunCatalogSync(false)}
                  >
                    <Button
                      type="primary"
                      icon={<CheckCircleOutlined />}
                      disabled={!isAdmin || syncRunning !== null}
                      loading={syncRunning === 'apply'}
                      data-testid="catalog-apply-sync-btn"
                    >
                      {bi('应用同步', 'Apply Sync')}
                    </Button>
                  </Popconfirm>
                </Space>
              </div>

              {/* Diff Preview Result */}
              {syncResult ? (
                <Space
                  orientation="vertical"
                  size={12}
                  style={{ width: '100%' }}
                  data-testid="catalog-sync-result"
                >
                  <Alert
                    showIcon
                    type={syncResult.dryRun ? 'info' : 'success'}
                    title={
                      syncResult.dryRun
                        ? bi(
                            `演练预览（未写入）：预计新增 ${syncResult.added.length} 项、更新 ${syncResult.updated.length} 项、锁定跳过 ${syncResult.skippedLocked.length} 项、未匹配 ${syncResult.unmatchedModels.length} 项、无变更 ${syncResult.unchangedCount} 项`,
                            `Dry-Run Preview (no changes written): ${syncResult.added.length} added, ${syncResult.updated.length} updated, ${syncResult.skippedLocked.length} locked skipped, ${syncResult.unmatchedModels.length} unmatched, ${syncResult.unchangedCount} unchanged`,
                          )
                        : bi(
                            `同步已应用（目录 v${syncResult.catalogVersion}）：新增 ${syncResult.added.length} 项、更新 ${syncResult.updated.length} 项、锁定跳过 ${syncResult.skippedLocked.length} 项`,
                            `Sync Applied (catalog v${syncResult.catalogVersion}): ${syncResult.added.length} added, ${syncResult.updated.length} updated, ${syncResult.skippedLocked.length} locked skipped`,
                          )
                    }
                    description={bi(
                      `执行时间：${formatDateTime(syncResult.syncedAt)}${syncResult.dryRun && syncTotalChanges > 0 ? ' · 确认无误后点击「应用同步」提交变更。' : ''}`,
                      `Evaluated at ${formatDateTime(syncResult.syncedAt)}${syncResult.dryRun && syncTotalChanges > 0 ? ' - click Apply Sync to commit changes.' : ''}`,
                    )}
                  />

                  <Space
                    style={{
                      width: '100%',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                    }}
                  >
                    <Segmented
                      size="small"
                      value={diffFilter}
                      onChange={(val) =>
                        setDiffFilter(val as CatalogDiffFilterKind)
                      }
                      data-testid="catalog-diff-filter"
                      options={[
                        {
                          value: 'all',
                          label: bi(
                            `全部 (${normalizedDiffRows.length})`,
                            `All (${normalizedDiffRows.length})`,
                          ),
                        },
                        {
                          value: 'added',
                          label: bi(
                            `新增 (${syncResult.added.length})`,
                            `Added (${syncResult.added.length})`,
                          ),
                        },
                        {
                          value: 'updated',
                          label: bi(
                            `更新 (${syncResult.updated.length})`,
                            `Updated (${syncResult.updated.length})`,
                          ),
                        },
                        {
                          value: 'skipped_locked',
                          label: bi(
                            `锁定跳过 (${syncResult.skippedLocked.length})`,
                            `Locked (${syncResult.skippedLocked.length})`,
                          ),
                        },
                        {
                          value: 'unmatched',
                          label: bi(
                            `未匹配 (${syncResult.unmatchedModels.length})`,
                            `Unmatched (${syncResult.unmatchedModels.length})`,
                          ),
                        },
                      ]}
                    />
                  </Space>

                  {filteredDiffRows.length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={bi(
                        '当前筛选下没有差异条目（所有模型元数据均已是最新状态）',
                        'No diff items in this category (catalog is up to date)',
                      )}
                    />
                  ) : (
                    <Table<NormalizedCatalogDiffRow>
                      rowKey="key"
                      size="small"
                      columns={catalogDiffColumns}
                      dataSource={filteredDiffRows}
                      pagination={
                        filteredDiffRows.length > 8 ? { pageSize: 8 } : false
                      }
                      scroll={{ x: 960 }}
                      data-testid="catalog-diff-table"
                    />
                  )}

                  {syncResult.probeResults &&
                    syncResult.probeResults.length > 0 && (
                      <div>
                        <Text
                          strong
                          style={{
                            display: 'block',
                            marginBottom: 8,
                            fontSize: 13,
                          }}
                        >
                          {bi('上游 Provider 实时探测结果', 'Provider Probe Results')}
                        </Text>
                        <Table<CatalogSyncProbeResult>
                          rowKey="providerId"
                          size="small"
                          columns={probeColumns}
                          dataSource={syncResult.probeResults}
                          pagination={false}
                        />
                      </div>
                    )}
                </Space>
              ) : (
                <Text type="secondary" style={{ fontSize: 13 }}>
                  {bi(
                    '点击「演练目录同步 (Dry-Run)」可安全预览新增模型、上下文窗口变更、能力补齐及价格差异，不会修改任何配置。',
                    'Click Dry-Run Catalog Sync to preview added models, context-window changes, capability updates, and pricing diffs without mutating stored config.',
                  )}
                </Text>
              )}

              {/* Optional Bundled Templates Reference Table */}
              {showBundledModels && bundledCatalog && (
                <div>
                  <Text
                    strong
                    style={{ display: 'block', marginBottom: 8, fontSize: 13 }}
                  >
                    {bi(
                      `内置模型能力目录模板 (${bundledCatalog.models.length})`,
                      `Bundled Model Catalog Templates (${bundledCatalog.models.length})`,
                    )}
                  </Text>
                  <Table<BundledCatalogModel>
                    rowKey="modelPattern"
                    size="small"
                    columns={bundledModelColumns}
                    dataSource={bundledCatalog.models}
                    pagination={{ pageSize: 6 }}
                    scroll={{ x: 760 }}
                    data-testid="catalog-bundled-models-table"
                  />
                </div>
              )}
            </Space>
          )}
        </Card>

        {/* Card 2: Off-Peak Tariff Schedule Preview & Interactive Cost Estimator */}
        <Card
          size="small"
          data-testid="offpeak-tariff-card"
          title={
            <Space size={8}>
              <ClockCircleOutlined />
              <span>
                {bi(
                  '错峰费率计划与成本试算器',
                  'Off-Peak Tariff Schedule & Cost Estimator',
                )}
              </span>
            </Space>
          }
        >
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            {/* Active vs Standard Tariff Live Status Banner */}
            <div
              className={`acf-shadow-cat-tariff-banner ${
                isOffPeakActiveNow ? 'acf-shadow-cat-tariff-banner--active' : ''
              }`}
              data-testid="offpeak-status-banner"
            >
              <Space orientation="vertical" size={2}>
                <Space size={10} wrap>
                  <LiveStatusPulse
                    status={isOffPeakActiveNow ? 'online' : 'idle'}
                    variant="inline"
                    size="sm"
                    testId="offpeak-live-pulse"
                  />
                  <span className="acf-shadow-cat-tariff-title">
                    {isOffPeakActiveNow
                      ? bi(
                          `当前处于错峰优惠时段 (${activeTemplatesNow[0].discountPercent}% OFF · ${activeTemplatesNow[0].multiplier.toFixed(2)}x)`,
                          `Off-Peak Tariff Active Now (${activeTemplatesNow[0].discountPercent}% OFF · ${activeTemplatesNow[0].multiplier.toFixed(2)}x)`,
                        )
                      : bi(
                          '当前处于标准费率时段 (1.00x)',
                          'Standard Tariff Active Now (1.00x)',
                        )}
                  </span>
                </Space>
                <span className="acf-shadow-cat-tariff-sub">
                  {isOffPeakActiveNow
                    ? bi(
                        `生效窗口：${activeTemplatesNow[0].name} (${activeTemplatesNow[0].startTime}-${activeTemplatesNow[0].endTime}, ${activeTemplatesNow[0].timezone}) · 本地时刻 ${activeTemplatesNow[0].evaluatedLocalTime}`,
                        `Active window: ${activeTemplatesNow[0].name} (${activeTemplatesNow[0].startTime}-${activeTemplatesNow[0].endTime}, ${activeTemplatesNow[0].timezone}) · Local ${activeTemplatesNow[0].evaluatedLocalTime}`,
                      )
                    : bundledCatalog?.activeOffPeakNow.evaluatedAt
                      ? bi(
                          `评估时间：${formatDateTime(bundledCatalog.activeOffPeakNow.evaluatedAt)} · 点击下方时段「试算」可随时模拟错峰折扣`,
                          `Evaluated at ${formatDateTime(bundledCatalog.activeOffPeakNow.evaluatedAt)} - click Simulate on any schedule below to preview off-peak savings`,
                        )
                      : bi(
                          '加载错峰时段状态中...',
                          'Loading off-peak schedule status...',
                        )}
                </span>
              </Space>

              {isOffPeakActiveNow && (
                <Space size={6} wrap>
                  {activeTemplatesNow.map((active) => (
                    <Tag
                      key={`${active.name}-${active.timezone}-${active.startTime}`}
                      color="success"
                      className="acf-shadow-cat-mono"
                      style={{ margin: 0, fontWeight: 600 }}
                    >
                      {active.modelPattern} · -{active.discountPercent}%
                    </Tag>
                  ))}
                </Space>
              )}
            </div>

            {/* Schedule Preview Table */}
            {(bundledCatalog?.offPeakTemplates.length ?? 0) > 0 && (
              <Table<OffPeakTariffWindow>
                rowKey={(tpl) =>
                  `${tpl.name ?? ''}-${tpl.modelPattern ?? '*'}-${tpl.timezone}-${tpl.startTime}-${tpl.endTime}-${tpl.multiplier}`
                }
                size="small"
                columns={offPeakTemplateColumns}
                dataSource={bundledCatalog?.offPeakTemplates ?? []}
                pagination={false}
                scroll={{ x: 760 }}
                data-testid="offpeak-templates-table"
              />
            )}

            {/* Interactive Standard vs Off-Peak Cost Estimator */}
            <Card
              size="small"
              type="inner"
              data-testid="tariff-estimator"
              title={bi(
                '标准 vs 错峰费率交互试算器（默认 1M 输入 / 200K 输出 Tokens）',
                'Interactive Cost Estimator (1M Input / 200K Output Tokens at Standard vs Off-Peak Rate)',
              )}
              extra={
                <Segmented
                  size="small"
                  value={tariffEvalMode}
                  onChange={(val) => setTariffEvalMode(val as TariffEvalMode)}
                  data-testid="tariff-eval-mode"
                  options={[
                    {
                      value: 'live',
                      label: bi('当前时刻', 'Current Time'),
                    },
                    {
                      value: 'simulate',
                      label: bi('模拟错峰时段', 'Simulate Off-Peak'),
                    },
                  ]}
                />
              }
            >
              <Space orientation="vertical" size={14} style={{ width: '100%' }}>
                <Row gutter={[12, 12]} align="bottom">
                  <Col xs={24} sm={12} md={7}>
                    <Text
                      type="secondary"
                      style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                    >
                      {bi('模型 ID', 'Model ID')}
                    </Text>
                    <AutoComplete
                      style={{ width: '100%' }}
                      value={estimatorModelId}
                      options={modelAutoCompleteOptions}
                      onChange={(val) => setEstimatorModelId(val)}
                      placeholder="deepseek-reasoner"
                      filterOption={(input, option) =>
                        String(option?.value ?? '')
                          .toLowerCase()
                          .includes(input.toLowerCase()) ||
                        String(option?.label ?? '')
                          .toLowerCase()
                          .includes(input.toLowerCase())
                      }
                    >
                      <Input
                        aria-label={bi('模型 ID', 'Model ID')}
                        data-testid="tariff-model-input"
                      />
                    </AutoComplete>
                  </Col>

                  <Col xs={24} sm={12} md={5}>
                    <Space
                      style={{
                        width: '100%',
                        justifyContent: 'space-between',
                        marginBottom: 4,
                      }}
                    >
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {bi('输入 Tokens', 'Input Tokens')}
                      </Text>
                      <Space size={4}>
                        {[100_000, 1_000_000, 10_000_000].map((preset) => (
                          <Button
                            key={preset}
                            size="small"
                            type="link"
                            style={{ padding: 0, height: 'auto', fontSize: 11 }}
                            onClick={() => setEstimatorInputTokens(preset)}
                          >
                            {formatCompactTokens(preset)}
                          </Button>
                        ))}
                      </Space>
                    </Space>
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      step={100_000}
                      value={estimatorInputTokens}
                      onChange={(v) => setEstimatorInputTokens(Number(v ?? 0))}
                      data-testid="tariff-input-tokens"
                    />
                  </Col>

                  <Col xs={24} sm={12} md={5}>
                    <Space
                      style={{
                        width: '100%',
                        justifyContent: 'space-between',
                        marginBottom: 4,
                      }}
                    >
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {bi('输出 Tokens', 'Output Tokens')}
                      </Text>
                      <Space size={4}>
                        {[50_000, 200_000, 1_000_000].map((preset) => (
                          <Button
                            key={preset}
                            size="small"
                            type="link"
                            style={{ padding: 0, height: 'auto', fontSize: 11 }}
                            onClick={() => setEstimatorOutputTokens(preset)}
                          >
                            {formatCompactTokens(preset)}
                          </Button>
                        ))}
                      </Space>
                    </Space>
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      step={50_000}
                      value={estimatorOutputTokens}
                      onChange={(v) => setEstimatorOutputTokens(Number(v ?? 0))}
                      data-testid="tariff-output-tokens"
                    />
                  </Col>

                  <Col xs={24} sm={12} md={4}>
                    <Text
                      type="secondary"
                      style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                    >
                      {bi('命中缓存 Tokens', 'Cached Input')}
                    </Text>
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      max={estimatorInputTokens}
                      step={50_000}
                      value={estimatorCachedTokens}
                      onChange={(v) => setEstimatorCachedTokens(Number(v ?? 0))}
                      data-testid="tariff-cached-tokens"
                    />
                  </Col>

                  <Col xs={24} md={3}>
                    <Button
                      block
                      type="primary"
                      icon={<DollarOutlined />}
                      loading={tariffEstimating}
                      data-testid="tariff-estimate-btn"
                      onClick={() =>
                        void runTariffEstimate({
                          modelId: estimatorModelId,
                          inputTokens: estimatorInputTokens,
                          outputTokens: estimatorOutputTokens,
                          cachedInputTokens: estimatorCachedTokens,
                          mode: tariffEvalMode,
                          template: selectedOffPeakTemplate,
                        })
                      }
                    >
                      {bi('计算', 'Estimate')}
                    </Button>
                  </Col>
                </Row>

                {tariffEvalMode === 'simulate' &&
                  (bundledCatalog?.offPeakTemplates.length ?? 0) > 0 && (
                    <Space size={8} wrap align="center">
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {bi('模拟错峰窗口：', 'Simulated Off-Peak Window:')}
                      </Text>
                      <Select
                        size="small"
                        style={{ minWidth: 280 }}
                        value={selectedTemplateIndex}
                        onChange={(idx) => setSelectedTemplateIndex(idx)}
                        data-testid="tariff-template-select"
                        options={(bundledCatalog?.offPeakTemplates ?? []).map(
                          (tpl, idx) => ({
                            value: idx,
                            label: `${tpl.name ?? `Window #${idx + 1}`} (${tpl.startTime}-${tpl.endTime} ${tpl.timezone} · ${tpl.multiplier.toFixed(2)}x)`,
                          }),
                        )}
                      />
                    </Space>
                  )}

                {tariffError ? (
                  <StateError
                    error={tariffError}
                    title={bi('费率试算失败', 'Tariff estimation failed')}
                    onRetry={() =>
                      void runTariffEstimate({
                        modelId: estimatorModelId,
                        inputTokens: estimatorInputTokens,
                        outputTokens: estimatorOutputTokens,
                        cachedInputTokens: estimatorCachedTokens,
                        mode: tariffEvalMode,
                        template: selectedOffPeakTemplate,
                      })
                    }
                  />
                ) : null}

                {tariffEstimate && (
                  <div
                    className="acf-shadow-cat-estimator-results"
                    data-testid="tariff-estimate-results"
                  >
                    {/* Standard Rate Card */}
                    <div
                      className="acf-shadow-cat-rate-card"
                      data-testid="tariff-standard-card"
                    >
                      <Space
                        style={{
                          width: '100%',
                          justifyContent: 'space-between',
                        }}
                      >
                        <Text strong>
                          {bi('标准费率 (1.00x)', 'Standard Rate (1.00x)')}
                        </Text>
                        <Tag style={{ margin: 0 }}>
                          {tariffEstimate.pricingSource === 'model_price_table'
                            ? bi('价格表配置', 'Model Price Table')
                            : bi('内置目录默认价', 'Bundled Catalog Rate')}
                        </Tag>
                      </Space>

                      <div className="acf-shadow-cat-rate-card-price">
                        {formatMicroUsd(tariffEstimate.baseCost.totalMicroUsd)}
                      </div>

                      <div className="acf-shadow-cat-rate-breakdown">
                        <span>
                          {bi('输入：', 'Input: ')}
                          <strong className="acf-shadow-cat-mono">
                            {formatMicroUsd(
                              tariffEstimate.baseCost.inputMicroUsd,
                            )}
                          </strong>{' '}
                          ({formatPricePer1M(tariffEstimate.pricingRates.inputMicroUsdPer1M)}
                          /1M)
                        </span>
                        <span>
                          {bi('输出：', 'Output: ')}
                          <strong className="acf-shadow-cat-mono">
                            {formatMicroUsd(
                              tariffEstimate.baseCost.outputMicroUsd,
                            )}
                          </strong>{' '}
                          ({formatPricePer1M(tariffEstimate.pricingRates.outputMicroUsdPer1M)}
                          /1M)
                        </span>
                        {tariffEstimate.baseCost.cacheSavingsMicroUsd > 0 && (
                          <span>
                            {bi('缓存节省：', 'Cache Savings: ')}
                            <strong className="acf-shadow-cat-mono">
                              {formatMicroUsd(
                                tariffEstimate.baseCost.cacheSavingsMicroUsd,
                              )}
                            </strong>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Off-Peak / Evaluated Rate Card */}
                    <div
                      className={`acf-shadow-cat-rate-card ${
                        tariffEstimate.offPeak.isOffPeak
                          ? 'acf-shadow-cat-rate-card--offpeak'
                          : ''
                      }`}
                      data-testid="tariff-offpeak-card"
                    >
                      <Space
                        style={{
                          width: '100%',
                          justifyContent: 'space-between',
                        }}
                      >
                        <Text strong>
                          {tariffEstimate.offPeak.isOffPeak
                            ? bi(
                                `错峰折后费率 (${tariffEstimate.offPeak.multiplier.toFixed(2)}x)`,
                                `Off-Peak Rate (${tariffEstimate.offPeak.multiplier.toFixed(2)}x)`,
                              )
                            : bi(
                                '评估时段费率 (标准 1.00x)',
                                'Evaluated Rate (Standard 1.00x)',
                              )}
                        </Text>
                        <Tag
                          color={
                            tariffEstimate.offPeak.isOffPeak
                              ? 'success'
                              : 'default'
                          }
                          className="acf-shadow-cat-mono"
                          style={{ margin: 0, fontWeight: 600 }}
                        >
                          {tariffEstimate.offPeak.isOffPeak
                            ? `-${tariffEstimate.offPeak.discountPercent}% OFF`
                            : '0% OFF'}
                        </Tag>
                      </Space>

                      <div className="acf-shadow-cat-rate-card-price">
                        {formatMicroUsd(
                          tariffEstimate.discountedCost.totalMicroUsd,
                        )}
                      </div>

                      <div className="acf-shadow-cat-rate-breakdown">
                        <span>
                          {bi('错峰节省：', 'Off-Peak Savings: ')}
                          <strong className="acf-shadow-cat-mono">
                            {formatMicroUsd(
                              tariffEstimate.discountedCost
                                .offPeakSavingsMicroUsd,
                            )}
                          </strong>
                        </span>
                        <span>
                          {bi('评估本地时间：', 'Local Time: ')}
                          <strong className="acf-shadow-cat-mono">
                            {tariffEstimate.offPeak.evaluatedLocalTime}
                          </strong>
                        </span>
                        {tariffEstimate.offPeak.matchedWindow && (
                          <span>
                            {bi('命中窗口：', 'Window: ')}
                            <strong>
                              {tariffEstimate.offPeak.matchedWindow.name ??
                                `${tariffEstimate.offPeak.matchedWindow.startTime}-${tariffEstimate.offPeak.matchedWindow.endTime}`}
                            </strong>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </Space>
            </Card>
          </Space>
        </Card>
      </Space>
    );
  };

  // ── Main Render ───────────────────────────────────────────────────────────

  return (
    <div
      className={`acf-shadow-cat-root${compact ? ' acf-shadow-cat-root--compact' : ''}`}
      data-testid="llm-shadow-and-catalog-panel"
    >
      <Tabs
        activeKey={activeSection}
        onChange={(key) => setActiveSection(key as LlmShadowCatalogSectionKey)}
        data-testid="llm-shadow-catalog-tabs"
        items={[
          {
            key: 'shadow',
            label: (
              <Space size={6}>
                <ExperimentOutlined />
                <span>
                  {bi('影子流量灰度 (Canary)', 'Shadow-Traffic Canary')}
                </span>
                {activeRulesCount > 0 && (
                  <Tag color="success" style={{ margin: 0 }}>
                    {activeRulesCount}
                  </Tag>
                )}
              </Space>
            ),
            children: renderShadowSection(),
          },
          {
            key: 'catalog',
            label: (
              <Space size={6}>
                <CloudSyncOutlined />
                <span>
                  {bi(
                    '模型目录同步与错峰费率',
                    'Catalog Auto-Sync & Off-Peak Tariff',
                  )}
                </span>
                {isOffPeakActiveNow && (
                  <Tag color="success" style={{ margin: 0 }}>
                    -{activeTemplatesNow[0].discountPercent}%
                  </Tag>
                )}
              </Space>
            ),
            children: renderCatalogSection(),
          },
        ]}
      />

      {/* Create / Edit Shadow Rule Modal */}
      <Modal
        open={ruleModalDraft !== null}
        title={
          ruleModalDraft?.mode === 'edit'
            ? bi('编辑影子流量灰度规则', 'Edit Shadow Canary Rule')
            : bi('新建影子流量灰度规则', 'Create Shadow Canary Rule')
        }
        okText={
          ruleModalDraft?.mode === 'edit'
            ? bi('保存修改', 'Save Changes')
            : bi('创建规则', 'Create Rule')
        }
        cancelText={bi('取消', 'Cancel')}
        confirmLoading={savingRule}
        onCancel={() => setRuleModalDraft(null)}
        onOk={() => void handleSaveRule()}
        destroyOnHidden
        width={560}
        data-testid="shadow-rule-modal"
      >
        {ruleModalDraft && (
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <div className="acf-shadow-cat-safety-note">
              <SafetyCertificateOutlined />
              <span>
                {bi(
                  '影子流量以异步只读方式镜像，不阻塞主链路；服务端默认对 Diff 预览执行 PII/密钥脱敏，并在超出每日预算上限时自动暂停规则。',
                  'Shadow mirroring runs asynchronously without affecting primary latency. Server-side PII/secret scrubbing is always active on diff previews, and rules auto-pause when the daily UTC cap is reached.',
                )}
              </span>
            </div>

            <div>
              <Text strong style={{ display: 'block', marginBottom: 4 }}>
                {bi('规则名称', 'Rule Name')}
              </Text>
              <Input
                maxLength={MAX_SHADOW_NAME_LENGTH}
                placeholder={bi(
                  '例如：DeepSeek V3 替换 balanced 灰度',
                  'e.g. Evaluate DeepSeek V3 on balanced alias',
                )}
                value={ruleModalDraft.name}
                onChange={(e) =>
                  setRuleModalDraft((prev) =>
                    prev ? { ...prev, name: e.target.value } : prev,
                  )
                }
                data-testid="shadow-modal-name"
              />
            </div>

            <Row gutter={12}>
              <Col span={12}>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  {bi('主路由别名 / 模式', 'Primary Source Alias')}
                </Text>
                <Input
                  maxLength={MAX_SHADOW_ALIAS_LENGTH}
                  placeholder="balanced"
                  value={ruleModalDraft.sourceAlias}
                  onChange={(e) =>
                    setRuleModalDraft((prev) =>
                      prev ? { ...prev, sourceAlias: e.target.value } : prev,
                    )
                  }
                  data-testid="shadow-modal-alias"
                />
                <Space size={4} wrap style={{ marginTop: 6 }}>
                  {SHADOW_SOURCE_ALIAS_PRESETS.map((preset) => (
                    <Tag
                      key={preset}
                      style={{ cursor: 'pointer', margin: 0 }}
                      onClick={() =>
                        setRuleModalDraft((prev) =>
                          prev ? { ...prev, sourceAlias: preset } : prev,
                        )
                      }
                    >
                      {preset}
                    </Tag>
                  ))}
                </Space>
              </Col>

              <Col span={12}>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  {bi('影子候选模型', 'Shadow Candidate Model')}
                </Text>
                <AutoComplete
                  style={{ width: '100%' }}
                  value={ruleModalDraft.shadowTargetModel}
                  options={modelAutoCompleteOptions}
                  onChange={(val) =>
                    setRuleModalDraft((prev) =>
                      prev ? { ...prev, shadowTargetModel: val } : prev,
                    )
                  }
                >
                  <Input
                    maxLength={MAX_SHADOW_MODEL_LENGTH}
                    placeholder="claude-sonnet-4-6"
                    data-testid="shadow-modal-target"
                  />
                </AutoComplete>
              </Col>
            </Row>

            <div>
              <Space
                style={{ width: '100%', justifyContent: 'space-between' }}
                align="center"
              >
                <Text strong>{bi('镜像采样比例 (%)', 'Sample Rate (%)')}</Text>
                <InputNumber
                  min={MIN_SHADOW_SAMPLE_RATE_PCT}
                  max={MAX_SHADOW_SAMPLE_RATE_PCT}
                  size="small"
                  suffix="%"
                  value={ruleModalDraft.sampleRatePct}
                  onChange={(v) =>
                    setRuleModalDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            sampleRatePct: Number(
                              v ?? DEFAULT_SHADOW_SAMPLE_RATE_PCT,
                            ),
                          }
                        : prev,
                    )
                  }
                  data-testid="shadow-modal-rate-input"
                />
              </Space>
              <Slider
                min={MIN_SHADOW_SAMPLE_RATE_PCT}
                max={MAX_SHADOW_SAMPLE_RATE_PCT}
                marks={{ 1: '1%', 10: '10%', 25: '25%', 50: '50%', 100: '100%' }}
                value={ruleModalDraft.sampleRatePct}
                onChange={(v) =>
                  setRuleModalDraft((prev) =>
                    prev ? { ...prev, sampleRatePct: v } : prev,
                  )
                }
                data-testid="shadow-modal-rate-slider"
              />
            </div>

            <Row gutter={12}>
              <Col span={12}>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  {bi('每日预算熔断上限 (USD)', 'Daily Budget Cap (USD)')}
                </Text>
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  step={1}
                  precision={2}
                  prefix="$"
                  value={ruleModalDraft.maxDailyCostUsd}
                  onChange={(v) =>
                    setRuleModalDraft((prev) =>
                      prev
                        ? { ...prev, maxDailyCostUsd: Number(v ?? 0) }
                        : prev,
                    )
                  }
                  data-testid="shadow-modal-budget-usd"
                />
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {bi(
                    '按 UTC 自然日统计，超额自动暂停规则',
                    'UTC daily spend cap; auto-pauses when exceeded',
                  )}
                </Text>
              </Col>

              <Col span={12}>
                <Space
                  style={{
                    width: '100%',
                    justifyContent: 'space-between',
                    marginBottom: 4,
                  }}
                >
                  <Text strong>{bi('自动到期 (可选)', 'Expires At (Optional)')}</Text>
                  <Space size={4}>
                    <Button
                      size="small"
                      type="link"
                      style={{ padding: 0, height: 'auto', fontSize: 11 }}
                      onClick={() =>
                        setRuleModalDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                expiresAtLocal: isoToLocalInputValue(
                                  new Date(
                                    Date.now() + 24 * 3_600_000,
                                  ).toISOString(),
                                ),
                              }
                            : prev,
                        )
                      }
                    >
                      +24h
                    </Button>
                    <Button
                      size="small"
                      type="link"
                      style={{ padding: 0, height: 'auto', fontSize: 11 }}
                      onClick={() =>
                        setRuleModalDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                expiresAtLocal: isoToLocalInputValue(
                                  new Date(
                                    Date.now() + 7 * 24 * 3_600_000,
                                  ).toISOString(),
                                ),
                              }
                            : prev,
                        )
                      }
                    >
                      +7d
                    </Button>
                    {ruleModalDraft.expiresAtLocal && (
                      <Button
                        size="small"
                        type="link"
                        danger
                        style={{ padding: 0, height: 'auto', fontSize: 11 }}
                        onClick={() =>
                          setRuleModalDraft((prev) =>
                            prev ? { ...prev, expiresAtLocal: '' } : prev,
                          )
                        }
                      >
                        {bi('清除', 'Clear')}
                      </Button>
                    )}
                  </Space>
                </Space>
                <input
                  type="datetime-local"
                  className="acf-shadow-cat-date-input"
                  value={ruleModalDraft.expiresAtLocal}
                  aria-label={bi('自动到期时间', 'Rule expiry timestamp')}
                  onChange={(e) =>
                    setRuleModalDraft((prev) =>
                      prev
                        ? { ...prev, expiresAtLocal: e.target.value }
                        : prev,
                    )
                  }
                  data-testid="shadow-modal-expires"
                />
              </Col>
            </Row>

            <Space align="center" size={10}>
              <Switch
                checked={ruleModalDraft.enabled}
                onChange={(checked) =>
                  setRuleModalDraft((prev) =>
                    prev ? { ...prev, enabled: checked } : prev,
                  )
                }
                data-testid="shadow-modal-enabled"
              />
              <Title level={5} style={{ margin: 0, fontSize: 13 }}>
                {ruleModalDraft.enabled
                  ? bi('保存后立即启用镜像', 'Enable mirroring immediately')
                  : bi('以暂停状态保存', 'Save as paused')}
              </Title>
            </Space>
          </Space>
        )}
      </Modal>
    </div>
  );
}

export default LlmShadowAndCatalogPanel;
