// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 3775 > 900、AutomationRecipesAndRulesPage@L275 函数体 3690 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Operational Pipeline Recipes & Declarative Event-Rule Automations Page (`/automation-rules`).
 *
 * Pairs end-to-end with:
 * - BE-5 (`/api/sop-recipes/*`): Operational Pipeline Recipes gallery, custom recipe CRUD,
 *   typed-parameter zero-write dry-run preview with step graph, approval-gate risk badge,
 *   SHA-256 fingerprint, and 1-click "Instantiate SOP Draft".
 * - BE-6 (`/api/automation-rules/*`): Declarative event-rule automations with glob patterns,
 *   predicate pills, cooldown / hourly-cap / suppression guardrails, ADMIN-gated safe
 *   `enabled: false` CRUD, recent evaluations drawer, and a live zero-write Event &
 *   Alert-Storm Simulator displaying per-condition green/red traces and suppression verdicts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Col,
  Divider,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  AlertOutlined,
  AppstoreOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  FilterOutlined,
  HistoryOutlined,
  LockOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RocketOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  StopOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_CONDITION_OPS,
  AUTOMATION_EVENT_SOURCES,
  DEFAULT_ENV_OPTIONS,
  RECIPE_CATEGORY_PILL_KEYS,
  SAMPLE_CUSTOM_RECIPE_PARAMS,
  SAMPLE_CUSTOM_RECIPE_STEPS,
  SOP_RECIPE_CATEGORIES,
  SOP_RECIPE_FAILURE_POLICIES,
  SOP_RECIPE_PARAM_TYPES,
  SOP_RECIPE_RISK_LEVELS,
  SOP_RECIPE_STEP_KINDS,
  WAR_ROOM_SEVERITIES,
  automationRulesApi,
  sopRecipesApi,
  type AutomationActionKind,
  type AutomationCondition,
  type AutomationConditionOp,
  type AutomationEventRuleView,
  type AutomationEventSource,
  type AutomationRuleDetailView,
  type AutomationRuleEvaluationView,
  type AutomationRulesTabKey,
  type CreateAutomationRulePayload,
  type CreateSopRecipePayload,
  type DryRunSopRecipeResponse,
  type InstantiateSopRecipeDraftResponse,
  type ProjectOption,
  type RecipeCategoryFilterKey,
  type SimulateAutomationRuleResult,
  type SimulateAutomationRulesResponse,
  type SopRecipeCategory,
  type SopRecipeParamSchema,
  type SopRecipeParamType,
  type SopRecipeRiskLevel,
  type SopRecipeSource,
  type SopRecipeStepFailurePolicy,
  type SopRecipeStepKind,
  type SopRecipeStepSpec,
  type SopRecipeView,
} from '../../api/automationRules';
import { projectsApi } from '../../api/projects';
import { sopsApi } from '../../api/sops';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import {
  MetricTile,
  PageCanvas,
  SectionBlock,
} from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { isCanceledRequest, showApiError } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { useRaceGuard } from '../../utils/raceGuard';
import {
  formatDateTime,
  formatDuration,
  formatRelativeTime,
} from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  actionKindLabel,
  actionKindTagColor,
  buildDefaultActionConfig,
  buildDefaultRecipeParams,
  conditionOpLabel,
  evaluationOutcomeLabel,
  evaluationOutcomeTagColor,
  eventSourceLabel,
  eventSourceTagColor,
  failurePolicyLabel,
  formatConditionPill,
  formatConditionValueForInput,
  formatTraceValue,
  normalizeRecipeParams,
  parseConditionValueInput,
  parseJsonObjectInput,
  recipeCategoryLabel,
  recipeCategoryTagColor,
  riskLevelLabel,
  riskLevelTagColor,
  shortSha256,
  stepKindLabel,
  stepKindTagColor,
  summarizeActionConfig,
} from './automationRulesTypes';
import './automation-rules.css';

const { Text } = Typography;
const { TextArea } = Input;

export interface AutomationRecipesAndRulesPageProps {
  defaultTab?: AutomationRulesTabKey;
}

type RecipeSourceFilter = 'all' | SopRecipeSource;
type RuleEnabledFilter = 'all' | 'enabled' | 'disabled';

interface ParamDraftRow {
  uid: string;
  key: string;
  label: string;
  type: SopRecipeParamType;
  required: boolean;
  defaultValue: string;
  optionsText: string;
  placeholder: string;
  description: string;
}

interface StepDraftRow {
  uid: string;
  stepKey: string;
  kind: SopRecipeStepKind;
  title: string;
  instruction: string;
  targetRef: string;
  riskLevel: SopRecipeRiskLevel;
  requiresApproval: boolean;
  estimatedDurationSec: number;
  onFailure: SopRecipeStepFailurePolicy;
  dependsOnText: string;
}

interface ConditionDraftRow {
  uid: string;
  field: string;
  op: AutomationConditionOp;
  valueText: string;
}

let draftUidSeq = 1;
function nextDraftUid(prefix: string): string {
  draftUidSeq += 1;
  return `${prefix}-${draftUidSeq}`;
}

function serializeDryRunInputs(opts: {
  params: Record<string, string | number | boolean>;
  titleOverride: string;
  slugPrefix: string;
}): string {
  const sortedParams: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(opts.params).sort()) {
    sortedParams[key] = opts.params[key];
  }
  return JSON.stringify({
    params: sortedParams,
    titleOverride: opts.titleOverride.trim(),
    slugPrefix: opts.slugPrefix.trim(),
  });
}

function paramSchemaToDraft(param: SopRecipeParamSchema): ParamDraftRow {
  return {
    uid: nextDraftUid('param'),
    key: param.key,
    label: param.label,
    type: param.type,
    required: param.required,
    defaultValue:
      param.defaultValue !== undefined && param.defaultValue !== null
        ? String(param.defaultValue)
        : '',
    optionsText: (param.options ?? []).join(', '),
    placeholder: param.placeholder ?? '',
    description: param.description ?? '',
  };
}

function stepSpecToDraft(step: SopRecipeStepSpec): StepDraftRow {
  return {
    uid: nextDraftUid('step'),
    stepKey: step.stepKey,
    kind: step.kind,
    title: step.title,
    instruction: step.instruction,
    targetRef: step.targetRef ?? '',
    riskLevel: step.riskLevel,
    requiresApproval: step.requiresApproval,
    estimatedDurationSec: step.estimatedDurationSec,
    onFailure: step.onFailure,
    dependsOnText: (step.dependsOn ?? []).join(', '),
  };
}

function conditionToDraft(cond: AutomationCondition): ConditionDraftRow {
  return {
    uid: nextDraftUid('cond'),
    field: cond.field,
    op: cond.op,
    valueText: formatConditionValueForInput(cond.value),
  };
}

function parseLineOrCommaTokens(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function buildSampleEventKeyFromPattern(pattern: string): string {
  const cleaned = pattern.trim();
  if (!cleaned || cleaned === '*') return 'prod.checkout.error_spike';
  return cleaned.replace(/\*\*/g, 'prod.checkout').replace(/\*/g, 'checkout').replace(/\?/g, '1');
}

export function AutomationRecipesAndRulesPage({
  defaultTab = 'recipes',
}: AutomationRecipesAndRulesPageProps = {}) {
  const { i18n, t } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  const currentUserId = useMemo(() => {
    const num = Number(user?.id);
    return Number.isFinite(num) ? num : null;
  }, [user?.id]);

  const [activeTab, setActiveTab] = useState<AutomationRulesTabKey>(defaultTab);
  const [projects, setProjects] = useState<ProjectOption[]>([]);

  // ── Tab 1: Operational Pipeline Recipes state ────────────────────────────
  const [recipes, setRecipes] = useState<SopRecipeView[]>([]);
  const [allRecipesSnapshot, setAllRecipesSnapshot] = useState<SopRecipeView[]>([]);
  const [recipesLoading, setRecipesLoading] = useState(false);
  const [recipesError, setRecipesError] = useState<unknown>(null);

  const [recipeCategory, setRecipeCategory] =
    useState<RecipeCategoryFilterKey>('all');
  const [recipeSourceFilter, setRecipeSourceFilter] =
    useState<RecipeSourceFilter>('all');
  const [recipeSearchInput, setRecipeSearchInput] = useState('');
  const [recipeSearchQuery, setRecipeSearchQuery] = useState('');

  // Dry-Run & Instantiate Drawer state
  const [drawerRecipe, setDrawerRecipe] = useState<SopRecipeView | null>(null);
  const [dryRunParams, setDryRunParams] = useState<
    Record<string, string | number | boolean>
  >({});
  const [dryRunTitleOverride, setDryRunTitleOverride] = useState('');
  const [dryRunSlugPrefix, setDryRunSlugPrefix] = useState('');
  const [instantiateSlugOverride, setInstantiateSlugOverride] = useState('');
  const [dryRunResult, setDryRunResult] =
    useState<DryRunSopRecipeResponse | null>(null);
  const [dryRunFingerprint, setDryRunFingerprint] = useState<string | null>(null);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunError, setDryRunError] = useState<unknown>(null);
  const [instantiating, setInstantiating] = useState(false);
  const [instantiatedResult, setInstantiatedResult] =
    useState<InstantiateSopRecipeDraftResponse | null>(null);
  const [savingToSopLibrary, setSavingToSopLibrary] = useState(false);
  const [savedSopId, setSavedSopId] = useState<string | null>(null);

  // Create / Edit Custom Recipe Modal state
  const [recipeModalOpen, setRecipeModalOpen] = useState(false);
  const [editingRecipe, setEditingRecipe] = useState<SopRecipeView | null>(null);
  const [recipeSlug, setRecipeSlug] = useState('');
  const [recipeName, setRecipeName] = useState('');
  const [recipeFormCategory, setRecipeFormCategory] =
    useState<SopRecipeCategory>('custom');
  const [recipeFormRisk, setRecipeFormRisk] =
    useState<SopRecipeRiskLevel>('medium');
  const [recipeFormProjectId, setRecipeFormProjectId] = useState<string | null>(
    null,
  );
  const [recipeFormDesc, setRecipeFormDesc] = useState('');
  const [recipeParamRows, setRecipeParamRows] = useState<ParamDraftRow[]>([]);
  const [recipeStepRows, setRecipeStepRows] = useState<StepDraftRow[]>([]);
  const [recipeSubmitting, setRecipeSubmitting] = useState(false);

  // ── Tab 2: Declarative Event-Rule Automations state ──────────────────────
  const [rules, setRules] = useState<AutomationEventRuleView[]>([]);
  const [rulesTotal, setRulesTotal] = useState(0);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [rulesError, setRulesError] = useState<unknown>(null);
  const [togglingRuleId, setTogglingRuleId] = useState<string | null>(null);

  const [ruleSourceFilter, setRuleSourceFilter] = useState<
    AutomationEventSource | undefined
  >(undefined);
  const [ruleActionFilter, setRuleActionFilter] = useState<
    AutomationActionKind | undefined
  >(undefined);
  const [ruleEnabledFilter, setRuleEnabledFilter] =
    useState<RuleEnabledFilter>('all');
  const [ruleSearchInput, setRuleSearchInput] = useState('');
  const [ruleSearchQuery, setRuleSearchQuery] = useState('');

  // Create / Edit Event Rule Modal state (ADMIN-gated)
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRule, setEditingRule] =
    useState<AutomationEventRuleView | null>(null);
  const [ruleName, setRuleName] = useState('');
  const [ruleDescription, setRuleDescription] = useState('');
  const [ruleProjectId, setRuleProjectId] = useState<string | null>(null);
  const [ruleEnabled, setRuleEnabled] = useState(false);
  const [ruleEventSource, setRuleEventSource] =
    useState<AutomationEventSource>('task_failed');
  const [ruleEventPattern, setRuleEventPattern] = useState('prod.*');
  const [ruleConditions, setRuleConditions] = useState<ConditionDraftRow[]>([]);
  const [ruleActionKind, setRuleActionKind] =
    useState<AutomationActionKind>('open_war_room');
  const [ruleActionConfigJson, setRuleActionConfigJson] = useState(() =>
    JSON.stringify(buildDefaultActionConfig('open_war_room'), null, 2),
  );
  const [ruleDedupTemplate, setRuleDedupTemplate] = useState(
    '{{eventKey}}:{{payload.service}}',
  );
  const [ruleCooldownSec, setRuleCooldownSec] = useState<number>(300);
  const [ruleMaxFiresPerHour, setRuleMaxFiresPerHour] = useState<number>(12);
  const [ruleSubmitting, setRuleSubmitting] = useState(false);

  // Rule Detail & Recent Evaluations Drawer state
  const [detailRuleId, setDetailRuleId] = useState<string | null>(null);
  const [ruleDetail, setRuleDetail] = useState<AutomationRuleDetailView | null>(
    null,
  );
  const [ruleDetailLoading, setRuleDetailLoading] = useState(false);
  const [ruleDetailError, setRuleDetailError] = useState<unknown>(null);

  // Live Zero-Write Event Simulator state
  const [simRuleId, setSimRuleId] = useState<string | undefined>(undefined);
  const [simEventSource, setSimEventSource] =
    useState<AutomationEventSource>('task_failed');
  const [simEventKey, setSimEventKey] = useState('prod.checkout.error_spike');
  const [simPayloadJson, setSimPayloadJson] = useState(
    JSON.stringify(
      { service: 'checkout-api', severity: 'critical', errorRate: 12.5 },
      null,
      2,
    ),
  );
  const [simRecentFiresText, setSimRecentFiresText] = useState('');
  const [simRecentDedupText, setSimRecentDedupText] = useState('');
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);
  const [simResult, setSimResult] =
    useState<SimulateAutomationRulesResponse | null>(null);

  // ── Race guards & AbortControllers ───────────────────────────────────────
  const recipesGuard = useRaceGuard();
  const dryRunGuard = useRaceGuard();
  const rulesGuard = useRaceGuard();
  const ruleDetailGuard = useRaceGuard();
  const simGuard = useRaceGuard();

  const recipesAbortRef = useRef<AbortController | null>(null);
  const dryRunAbortRef = useRef<AbortController | null>(null);
  const rulesAbortRef = useRef<AbortController | null>(null);
  const ruleDetailAbortRef = useRef<AbortController | null>(null);
  const simAbortRef = useRef<AbortController | null>(null);
  const simSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActiveTab(defaultTab);
  }, [defaultTab]);

  // Abort all in-flight requests on unmount
  useEffect(() => {
    return () => {
      recipesAbortRef.current?.abort();
      dryRunAbortRef.current?.abort();
      rulesAbortRef.current?.abort();
      ruleDetailAbortRef.current?.abort();
      simAbortRef.current?.abort();
    };
  }, []);

  // Load projects list once (best-effort)
  useEffect(() => {
    let active = true;
    projectsApi
      .list()
      .then((list) => {
        if (!active || !Array.isArray(list)) return;
        setProjects(list.map((p) => ({ id: p.id, name: p.name })));
      })
      .catch(() => {
        // Project enrichment is optional
      });
    return () => {
      active = false;
    };
  }, []);

  const projectsMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [projects]);

  // ── Data loaders ─────────────────────────────────────────────────────────

  const loadRecipes = useCallback(async () => {
    recipesAbortRef.current?.abort();
    const controller = new AbortController();
    recipesAbortRef.current = controller;
    const seq = recipesGuard.next();

    setRecipesLoading(true);
    setRecipesError(null);
    try {
      const res = await sopRecipesApi.list(
        {
          category: recipeCategory === 'all' ? undefined : recipeCategory,
          source: recipeSourceFilter === 'all' ? undefined : recipeSourceFilter,
          q: recipeSearchQuery || undefined,
        },
        controller.signal,
      );
      if (!recipesGuard.isLatest(seq) || controller.signal.aborted) return;
      const items = res.items ?? [];
      setRecipes(items);
      if (
        recipeCategory === 'all' &&
        recipeSourceFilter === 'all' &&
        !recipeSearchQuery
      ) {
        setAllRecipesSnapshot(items);
      }
    } catch (err) {
      if (!recipesGuard.isLatest(seq) || isCanceledRequest(err)) return;
      setRecipesError(err);
    } finally {
      if (recipesGuard.isLatest(seq)) {
        setRecipesLoading(false);
      }
    }
  }, [recipeCategory, recipeSearchQuery, recipeSourceFilter, recipesGuard]);

  const loadRules = useCallback(async () => {
    rulesAbortRef.current?.abort();
    const controller = new AbortController();
    rulesAbortRef.current = controller;
    const seq = rulesGuard.next();

    setRulesLoading(true);
    setRulesError(null);
    try {
      const enabledParam =
        ruleEnabledFilter === 'all'
          ? undefined
          : ruleEnabledFilter === 'enabled';
      const res = await automationRulesApi.list(
        {
          eventSource: ruleSourceFilter,
          actionKind: ruleActionFilter,
          enabled: enabledParam,
          search: ruleSearchQuery || undefined,
          limit: 100,
        },
        controller.signal,
      );
      if (!rulesGuard.isLatest(seq) || controller.signal.aborted) return;
      setRules(res.items ?? []);
      setRulesTotal(res.total ?? (res.items ?? []).length);
    } catch (err) {
      if (!rulesGuard.isLatest(seq) || isCanceledRequest(err)) return;
      setRulesError(err);
    } finally {
      if (rulesGuard.isLatest(seq)) {
        setRulesLoading(false);
      }
    }
  }, [
    ruleActionFilter,
    ruleEnabledFilter,
    ruleSearchQuery,
    ruleSourceFilter,
    rulesGuard,
  ]);

  useEffect(() => {
    void loadRecipes();
  }, [loadRecipes]);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  // ── Derived KPIs & Category Counts ───────────────────────────────────────

  const categoryCounts = useMemo(() => {
    const source = allRecipesSnapshot.length > 0 ? allRecipesSnapshot : recipes;
    const map: Record<RecipeCategoryFilterKey, number> = {
      all: source.length,
      sre_incident: 0,
      release_ops: 0,
      security_audit: 0,
      data_pipeline: 0,
      cost_ops: 0,
      custom: 0,
    };
    for (const item of source) {
      map[item.category] = (map[item.category] ?? 0) + 1;
    }
    return map;
  }, [allRecipesSnapshot, recipes]);

  const kpiStats = useMemo(() => {
    const recipeSource =
      allRecipesSnapshot.length > 0 ? allRecipesSnapshot : recipes;
    const builtinRecipes = recipeSource.filter((r) => r.isBuiltin).length;
    const customRecipes = recipeSource.length - builtinRecipes;
    const approvalGated = recipeSource.filter(
      (r) =>
        r.hasApprovalGate ||
        r.defaultRiskLevel === 'high' ||
        r.defaultRiskLevel === 'critical',
    ).length;
    const enabledRules = rules.filter((r) => r.enabled).length;
    const suppressedTotal = rules.reduce(
      (acc, r) => acc + (r.suppressedCount ?? 0),
      0,
    );
    const firesLastHourTotal = rules.reduce(
      (acc, r) => acc + (r.firesLastHour ?? 0),
      0,
    );
    return {
      totalRecipes: recipeSource.length,
      builtinRecipes,
      customRecipes,
      approvalGated,
      totalRules: Math.max(rulesTotal, rules.length),
      enabledRules,
      suppressedTotal,
      firesLastHourTotal,
    };
  }, [allRecipesSnapshot, recipes, rules, rulesTotal]);

  // ── Clipboard helper ─────────────────────────────────────────────────────

  const handleCopy = useCallback(
    async (text: string, label: string) => {
      const ok = await copyText(text);
      if (ok) {
        message.success(bi(`已复制 ${label}`, `Copied ${label}`));
      } else {
        message.error(
          bi(`复制 ${label} 失败，请手动复制`, `Failed to copy ${label}`),
        );
      }
    },
    [bi],
  );

  // ── Tab 1: Dry-Run & Instantiate Drawer handlers ─────────────────────────

  const executeDryRun = useCallback(
    async (
      recipe: SopRecipeView,
      params: Record<string, string | number | boolean>,
      titleOverride: string,
      slugPrefix: string,
    ) => {
      dryRunAbortRef.current?.abort();
      const controller = new AbortController();
      dryRunAbortRef.current = controller;
      const seq = dryRunGuard.next();

      const normalized = normalizeRecipeParams(recipe, params);
      const fingerprint = serializeDryRunInputs({
        params: normalized,
        titleOverride,
        slugPrefix,
      });

      setDryRunLoading(true);
      setDryRunError(null);
      try {
        const res = await sopRecipesApi.dryRun(
          recipe.slug,
          {
            params: normalized,
            titleOverride: titleOverride.trim() || undefined,
            slugPrefix: slugPrefix.trim() || undefined,
          },
          controller.signal,
        );
        if (!dryRunGuard.isLatest(seq) || controller.signal.aborted) return;
        setDryRunResult(res);
        setDryRunFingerprint(fingerprint);
      } catch (err) {
        if (!dryRunGuard.isLatest(seq) || isCanceledRequest(err)) return;
        setDryRunError(err);
      } finally {
        if (dryRunGuard.isLatest(seq)) {
          setDryRunLoading(false);
        }
      }
    },
    [dryRunGuard],
  );

  const handleOpenDryRunDrawer = useCallback(
    (recipe: SopRecipeView) => {
      const defaults = buildDefaultRecipeParams(recipe);
      setDrawerRecipe(recipe);
      setDryRunParams(defaults);
      setDryRunTitleOverride('');
      setDryRunSlugPrefix('');
      setInstantiateSlugOverride('');
      setDryRunResult(null);
      setDryRunFingerprint(null);
      setDryRunError(null);
      setInstantiatedResult(null);
      setSavedSopId(null);
      void executeDryRun(recipe, defaults, '', '');
    },
    [executeDryRun],
  );

  const handleCloseDryRunDrawer = useCallback(() => {
    dryRunAbortRef.current?.abort();
    setDrawerRecipe(null);
  }, []);

  const currentDryRunFingerprint = useMemo(() => {
    if (!drawerRecipe) return null;
    return serializeDryRunInputs({
      params: normalizeRecipeParams(drawerRecipe, dryRunParams),
      titleOverride: dryRunTitleOverride,
      slugPrefix: dryRunSlugPrefix,
    });
  }, [drawerRecipe, dryRunParams, dryRunSlugPrefix, dryRunTitleOverride]);

  const isDryRunStale =
    Boolean(dryRunResult) &&
    dryRunFingerprint !== null &&
    currentDryRunFingerprint !== dryRunFingerprint;

  const handleInstantiateDraft = useCallback(async () => {
    if (!drawerRecipe) return;
    setInstantiating(true);
    setSavedSopId(null);
    try {
      const normalized = normalizeRecipeParams(drawerRecipe, dryRunParams);
      const res = await sopRecipesApi.instantiateDraft(drawerRecipe.slug, {
        params: normalized,
        titleOverride: dryRunTitleOverride.trim() || undefined,
        slugOverride:
          instantiateSlugOverride.trim() ||
          dryRunResult?.suggestedSlug ||
          undefined,
        trackUsage: true,
      });
      setInstantiatedResult(res);
      message.success(
        bi(
          `已生成 SOP 草稿「${res.sopDraft.title}」`,
          `Instantiated SOP draft "${res.sopDraft.title}"`,
        ),
      );
      if (res.usageCountIncremented) {
        void loadRecipes();
      }
    } catch (err) {
      showApiError(
        err,
        bi('生成 SOP 草稿失败', 'Failed to instantiate SOP draft'),
      );
    } finally {
      setInstantiating(false);
    }
  }, [
    bi,
    drawerRecipe,
    dryRunParams,
    dryRunResult?.suggestedSlug,
    dryRunTitleOverride,
    instantiateSlugOverride,
    loadRecipes,
  ]);

  const handleSaveToSopLibrary = useCallback(async () => {
    if (!instantiatedResult || !isAdmin) return;
    setSavingToSopLibrary(true);
    try {
      const draft = instantiatedResult.sopDraft;
      const created = await sopsApi.draft({
        slug: draft.slug,
        title: draft.title,
        frontMatterYaml: draft.frontMatterYaml,
        bodyMarkdown: draft.bodyMarkdown,
        applicationId: draft.applicationId ?? undefined,
      });
      setSavedSopId(created.id);
      message.success(
        bi(
          `已保存到 SOP 库（slug: ${created.slug}）`,
          `Saved to SOP library (slug: ${created.slug})`,
        ),
      );
    } catch (err) {
      showApiError(
        err,
        bi('保存到 SOP 库失败', 'Failed to save draft to SOP library'),
      );
    } finally {
      setSavingToSopLibrary(false);
    }
  }, [bi, instantiatedResult, isAdmin]);

  // ── Tab 1: Create / Edit / Delete Custom Recipe handlers ─────────────────

  const openCreateRecipeModal = useCallback(() => {
    setEditingRecipe(null);
    setRecipeSlug('');
    setRecipeName('');
    setRecipeFormCategory('custom');
    setRecipeFormRisk('medium');
    setRecipeFormProjectId(null);
    setRecipeFormDesc('');
    setRecipeParamRows([
      paramSchemaToDraft(SAMPLE_CUSTOM_RECIPE_PARAMS[0]),
    ]);
    setRecipeStepRows([
      stepSpecToDraft(SAMPLE_CUSTOM_RECIPE_STEPS[0]),
    ]);
    setRecipeModalOpen(true);
  }, []);

  const openEditRecipeModal = useCallback((recipe: SopRecipeView) => {
    setEditingRecipe(recipe);
    setRecipeSlug(recipe.slug);
    setRecipeName(recipe.name);
    setRecipeFormCategory(recipe.category);
    setRecipeFormRisk(recipe.defaultRiskLevel);
    setRecipeFormProjectId(recipe.projectId);
    setRecipeFormDesc(recipe.description);
    setRecipeParamRows((recipe.paramsSchema ?? []).map(paramSchemaToDraft));
    setRecipeStepRows((recipe.steps ?? []).map(stepSpecToDraft));
    setRecipeModalOpen(true);
  }, []);

  const handleLoadRecipeStarterTemplate = useCallback(() => {
    if (!editingRecipe) {
      setRecipeSlug('canary-rollback-guard');
    }
    setRecipeName(
      bi('灰度回滚安全演练配方', 'Canary Rollback Safety Recipe'),
    );
    setRecipeFormCategory('release_ops');
    setRecipeFormRisk('high');
    setRecipeFormDesc(
      bi(
        '带审批闸门的多步发布校验与灰度回滚流水线模板。',
        'Multi-step release verification and canary rollback pipeline with an explicit approval gate.',
      ),
    );
    setRecipeParamRows(SAMPLE_CUSTOM_RECIPE_PARAMS.map(paramSchemaToDraft));
    setRecipeStepRows(SAMPLE_CUSTOM_RECIPE_STEPS.map(stepSpecToDraft));
  }, [bi, editingRecipe]);

  const handleSubmitRecipeModal = useCallback(async () => {
    const trimmedSlug = recipeSlug.trim();
    const trimmedName = recipeName.trim();
    if (!editingRecipe && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(trimmedSlug)) {
      message.warning(
        bi(
          'Slug 需以小写字母或数字开头，仅允许小写字母、数字和连字符（1-80 字符）',
          'Slug must start with a lowercase letter or digit and use only lowercase letters, digits, or hyphens (1-80 chars)',
        ),
      );
      return;
    }
    if (!trimmedName) {
      message.warning(bi('请输入配方名称', 'Please enter a recipe name'));
      return;
    }
    const validSteps = recipeStepRows.filter(
      (s) => s.stepKey.trim() && s.title.trim() && s.instruction.trim(),
    );
    if (validSteps.length === 0) {
      message.warning(
        bi(
          '至少需要配置 1 个完整步骤（含 stepKey、标题和指令）',
          'Please configure at least 1 complete step (stepKey, title, and instruction)',
        ),
      );
      return;
    }

    const paramsSchema: SopRecipeParamSchema[] = recipeParamRows
      .filter((p) => p.key.trim() && p.label.trim())
      .map((p) => {
        const opts = p.optionsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        let defaultValue: string | number | boolean | undefined;
        if (p.defaultValue.trim() !== '') {
          if (p.type === 'boolean') {
            defaultValue = p.defaultValue.trim() === 'true';
          } else if (p.type === 'number') {
            const n = Number(p.defaultValue.trim());
            if (Number.isFinite(n)) defaultValue = n;
          } else {
            defaultValue = p.defaultValue.trim();
          }
        }
        return {
          key: p.key.trim(),
          label: p.label.trim(),
          type: p.type,
          required: p.required,
          defaultValue,
          options: opts.length > 0 ? opts : undefined,
          placeholder: p.placeholder.trim() || undefined,
          description: p.description.trim() || undefined,
        };
      });

    const steps: SopRecipeStepSpec[] = validSteps.map((s, idx) => ({
      stepKey: s.stepKey.trim(),
      order: idx + 1,
      kind: s.kind,
      title: s.title.trim(),
      instruction: s.instruction.trim(),
      targetRef: s.targetRef.trim() || null,
      riskLevel: s.riskLevel,
      requiresApproval: s.requiresApproval,
      estimatedDurationSec: Math.max(1, Number(s.estimatedDurationSec) || 60),
      onFailure: s.onFailure,
      dependsOn: s.dependsOnText
        .split(',')
        .map((d) => d.trim())
        .filter(Boolean),
    }));

    setRecipeSubmitting(true);
    try {
      if (editingRecipe) {
        await sopRecipesApi.update(editingRecipe.id, {
          name: trimmedName,
          category: recipeFormCategory,
          description: recipeFormDesc.trim(),
          projectId: recipeFormProjectId,
          paramsSchema,
          steps,
          defaultRiskLevel: recipeFormRisk,
        });
        message.success(
          bi('已更新自定义配方', 'Updated custom pipeline recipe'),
        );
      } else {
        const payload: CreateSopRecipePayload = {
          slug: trimmedSlug,
          name: trimmedName,
          category: recipeFormCategory,
          description: recipeFormDesc.trim(),
          projectId: recipeFormProjectId,
          paramsSchema,
          steps,
          defaultRiskLevel: recipeFormRisk,
        };
        await sopRecipesApi.create(payload);
        message.success(
          bi('已创建自定义配方', 'Created custom pipeline recipe'),
        );
      }
      setRecipeModalOpen(false);
      await loadRecipes();
    } catch (err) {
      showApiError(
        err,
        bi('保存自定义配方失败', 'Failed to save custom recipe'),
      );
    } finally {
      setRecipeSubmitting(false);
    }
  }, [
    bi,
    editingRecipe,
    loadRecipes,
    recipeFormCategory,
    recipeFormDesc,
    recipeFormProjectId,
    recipeFormRisk,
    recipeName,
    recipeParamRows,
    recipeSlug,
    recipeStepRows,
  ]);

  const handleDeleteRecipe = useCallback(
    async (recipe: SopRecipeView) => {
      try {
        await sopRecipesApi.remove(recipe.id);
        message.success(
          bi(`已删除配方「${recipe.name}」`, `Deleted recipe "${recipe.name}"`),
        );
        if (drawerRecipe?.id === recipe.id) {
          setDrawerRecipe(null);
        }
        await loadRecipes();
      } catch (err) {
        showApiError(err, bi('删除配方失败', 'Failed to delete recipe'));
      }
    },
    [bi, drawerRecipe?.id, loadRecipes],
  );

  // ── Tab 2: Event-Rule CRUD & Detail handlers ─────────────────────────────

  const openCreateRuleModal = useCallback(() => {
    if (!isAdmin) return;
    setEditingRule(null);
    setRuleName('');
    setRuleDescription('');
    setRuleProjectId(null);
    setRuleEnabled(false); // Safe draft default!
    setRuleEventSource('task_failed');
    setRuleEventPattern('prod.*');
    setRuleConditions([
      {
        uid: nextDraftUid('cond'),
        field: 'severity',
        op: 'eq',
        valueText: 'critical',
      },
    ]);
    setRuleActionKind('open_war_room');
    setRuleActionConfigJson(
      JSON.stringify(buildDefaultActionConfig('open_war_room'), null, 2),
    );
    setRuleDedupTemplate('{{eventKey}}:{{payload.service}}');
    setRuleCooldownSec(300);
    setRuleMaxFiresPerHour(12);
    setRuleModalOpen(true);
  }, [isAdmin]);

  const openEditRuleModal = useCallback(
    (rule: AutomationEventRuleView) => {
      if (!isAdmin) return;
      setEditingRule(rule);
      setRuleName(rule.name);
      setRuleDescription(rule.description ?? '');
      setRuleProjectId(rule.projectId);
      setRuleEnabled(rule.enabled);
      setRuleEventSource(rule.eventSource);
      setRuleEventPattern(rule.eventPattern);
      setRuleConditions((rule.conditions ?? []).map(conditionToDraft));
      setRuleActionKind(rule.actionKind);
      setRuleActionConfigJson(
        JSON.stringify(rule.actionConfig ?? {}, null, 2),
      );
      setRuleDedupTemplate(rule.dedupKeyTemplate ?? '');
      setRuleCooldownSec(rule.cooldownSeconds);
      setRuleMaxFiresPerHour(rule.maxFiresPerHour);
      setRuleModalOpen(true);
    },
    [isAdmin],
  );

  const handleRuleActionKindChange = useCallback((nextKind: AutomationActionKind) => {
    setRuleActionKind(nextKind);
    setRuleActionConfigJson(
      JSON.stringify(buildDefaultActionConfig(nextKind), null, 2),
    );
  }, []);

  const handleSubmitRuleModal = useCallback(async () => {
    if (!isAdmin) return;
    const trimmedName = ruleName.trim();
    const trimmedPattern = ruleEventPattern.trim();
    if (!trimmedName) {
      message.warning(bi('请输入规则名称', 'Please enter a rule name'));
      return;
    }
    if (!trimmedPattern) {
      message.warning(
        bi('请输入事件 Glob 匹配模式', 'Please enter an event glob pattern'),
      );
      return;
    }

    const parsedConfig = parseJsonObjectInput(ruleActionConfigJson);
    if (!parsedConfig.ok) {
      message.error(
        bi(
          `动作配置 JSON 无效: ${parsedConfig.error}`,
          `Invalid actionConfig JSON: ${parsedConfig.error}`,
        ),
      );
      return;
    }

    const conditions: AutomationCondition[] = ruleConditions
      .filter((c) => c.field.trim().length > 0)
      .map((c) => ({
        field: c.field.trim(),
        op: c.op,
        value: parseConditionValueInput(c.op, c.valueText),
      }));

    setRuleSubmitting(true);
    try {
      const basePayload: CreateAutomationRulePayload = {
        name: trimmedName,
        description: ruleDescription.trim() || null,
        projectId: ruleProjectId,
        enabled: ruleEnabled,
        eventSource: ruleEventSource,
        eventPattern: trimmedPattern,
        conditions,
        actionKind: ruleActionKind,
        actionConfig: parsedConfig.value,
        dedupKeyTemplate: ruleDedupTemplate.trim() || null,
        cooldownSeconds: Math.min(86400, Math.max(0, Number(ruleCooldownSec) || 0)),
        maxFiresPerHour: Math.min(3600, Math.max(1, Number(ruleMaxFiresPerHour) || 12)),
      };
      if (editingRule) {
        await automationRulesApi.update(editingRule.id, basePayload);
        message.success(bi('已更新事件规则', 'Updated automation rule'));
      } else {
        await automationRulesApi.create(basePayload);
        message.success(
          bi(
            ruleEnabled
              ? '已创建并启用事件规则'
              : '已创建事件规则（默认安全停用）',
            ruleEnabled
              ? 'Created and enabled automation rule'
              : 'Created automation rule (safe disabled draft)',
          ),
        );
      }
      setRuleModalOpen(false);
      await loadRules();
    } catch (err) {
      showApiError(err, bi('保存事件规则失败', 'Failed to save automation rule'));
    } finally {
      setRuleSubmitting(false);
    }
  }, [
    bi,
    editingRule,
    isAdmin,
    loadRules,
    ruleActionConfigJson,
    ruleActionKind,
    ruleConditions,
    ruleCooldownSec,
    ruleDedupTemplate,
    ruleDescription,
    ruleEnabled,
    ruleEventPattern,
    ruleEventSource,
    ruleMaxFiresPerHour,
    ruleName,
    ruleProjectId,
  ]);

  const handleToggleRuleEnabled = useCallback(
    async (rule: AutomationEventRuleView, nextEnabled: boolean) => {
      if (!isAdmin) return;
      setTogglingRuleId(rule.id);
      try {
        const updated = await automationRulesApi.update(rule.id, {
          enabled: nextEnabled,
        });
        setRules((prev) =>
          prev.map((item) => (item.id === rule.id ? updated : item)),
        );
        message.success(
          nextEnabled
            ? bi(`已启用规则「${rule.name}」`, `Enabled rule "${rule.name}"`)
            : bi(`已停用规则「${rule.name}」`, `Disabled rule "${rule.name}"`),
        );
      } catch (err) {
        showApiError(
          err,
          bi('切换规则启停状态失败', 'Failed to toggle rule status'),
        );
      } finally {
        setTogglingRuleId(null);
      }
    },
    [bi, isAdmin],
  );

  const handleDeleteRule = useCallback(
    async (rule: AutomationEventRuleView) => {
      if (!isAdmin) return;
      try {
        await automationRulesApi.remove(rule.id);
        message.success(
          bi(`已删除规则「${rule.name}」`, `Deleted rule "${rule.name}"`),
        );
        if (detailRuleId === rule.id) {
          setDetailRuleId(null);
          setRuleDetail(null);
        }
        if (simRuleId === rule.id) {
          setSimRuleId(undefined);
        }
        await loadRules();
      } catch (err) {
        showApiError(err, bi('删除规则失败', 'Failed to delete rule'));
      }
    },
    [bi, detailRuleId, isAdmin, loadRules, simRuleId],
  );

  const handleOpenRuleDetail = useCallback(
    async (ruleId: string) => {
      ruleDetailAbortRef.current?.abort();
      const controller = new AbortController();
      ruleDetailAbortRef.current = controller;
      const seq = ruleDetailGuard.next();

      setDetailRuleId(ruleId);
      setRuleDetail(null);
      setRuleDetailLoading(true);
      setRuleDetailError(null);
      try {
        const detail = await automationRulesApi.get(
          ruleId,
          30,
          controller.signal,
        );
        if (!ruleDetailGuard.isLatest(seq) || controller.signal.aborted) return;
        setRuleDetail(detail);
      } catch (err) {
        if (!ruleDetailGuard.isLatest(seq) || isCanceledRequest(err)) return;
        setRuleDetailError(err);
      } finally {
        if (ruleDetailGuard.isLatest(seq)) {
          setRuleDetailLoading(false);
        }
      }
    },
    [ruleDetailGuard],
  );

  const handleCloseRuleDetail = useCallback(() => {
    ruleDetailAbortRef.current?.abort();
    setDetailRuleId(null);
  }, []);

  // ── Tab 2: Live Zero-Write Event Simulator handlers ──────────────────────

  const handlePrefillSimulatorFromRule = useCallback(
    (rule: AutomationEventRuleView) => {
      setSimRuleId(rule.id);
      setSimEventSource(rule.eventSource);
      setSimEventKey(buildSampleEventKeyFromPattern(rule.eventPattern));
      const syntheticPayload: Record<string, unknown> = {
        service: 'checkout-api',
      };
      for (const cond of rule.conditions ?? []) {
        const key = cond.field.replace(/^payload\./, '');
        if (!key.includes('.')) {
          syntheticPayload[key] = Array.isArray(cond.value)
            ? (cond.value[0] ?? 'sample')
            : cond.value;
        }
      }
      setSimPayloadJson(JSON.stringify(syntheticPayload, null, 2));
      setSimRecentFiresText('');
      setSimRecentDedupText('');
      simSectionRef.current?.scrollIntoView?.({
        behavior: 'smooth',
        block: 'start',
      });
    },
    [],
  );

  const handleInjectStormHistory = useCallback(
    (mode: 'cooldown' | 'rate_cap' | 'dedup' | 'clear') => {
      const now = Date.now();
      if (mode === 'clear') {
        setSimRecentFiresText('');
        setSimRecentDedupText('');
        return;
      }
      if (mode === 'cooldown') {
        setSimRecentFiresText(new Date(now - 30_000).toISOString());
        return;
      }
      if (mode === 'rate_cap') {
        const stamps: string[] = [];
        for (let i = 1; i <= 15; i += 1) {
          stamps.push(new Date(now - i * 120_000).toISOString());
        }
        setSimRecentFiresText(stamps.join('\n'));
        return;
      }
      if (mode === 'dedup') {
        setSimRecentDedupText(`${simEventKey.trim() || 'prod.checkout.error_spike'}:checkout-api`);
      }
    },
    [simEventKey],
  );

  const handleRunSimulation = useCallback(async () => {
    const trimmedKey = simEventKey.trim();
    if (!trimmedKey) {
      message.warning(bi('请输入事件 Key', 'Please enter an event key'));
      return;
    }
    const parsedPayload = parseJsonObjectInput(simPayloadJson);
    if (!parsedPayload.ok) {
      message.error(
        bi(
          `事件载荷 JSON 无效: ${parsedPayload.error}`,
          `Invalid event payload JSON: ${parsedPayload.error}`,
        ),
      );
      return;
    }

    simAbortRef.current?.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;
    const seq = simGuard.next();

    const recentFiresRaw = parseLineOrCommaTokens(simRecentFiresText);
    const recentFireTimestamps: Array<string | number> = recentFiresRaw.map(
      (token) => (/^\d+$/.test(token) ? Number(token) : token),
    );
    const recentDedupKeys = parseLineOrCommaTokens(simRecentDedupText);

    setSimLoading(true);
    setSimError(null);
    try {
      const res = await automationRulesApi.simulate(
        {
          ruleId: simRuleId,
          eventSource: simEventSource,
          eventKey: trimmedKey,
          payload: parsedPayload.value,
          recentFireTimestamps:
            recentFireTimestamps.length > 0 ? recentFireTimestamps : undefined,
          recentDedupKeys:
            recentDedupKeys.length > 0 ? recentDedupKeys : undefined,
        },
        controller.signal,
      );
      if (!simGuard.isLatest(seq) || controller.signal.aborted) return;
      setSimResult(res);
    } catch (err) {
      if (!simGuard.isLatest(seq) || isCanceledRequest(err)) return;
      setSimError(err);
    } finally {
      if (simGuard.isLatest(seq)) {
        setSimLoading(false);
      }
    }
  }, [
    bi,
    simEventKey,
    simEventSource,
    simGuard,
    simPayloadJson,
    simRecentDedupText,
    simRecentFiresText,
    simRuleId,
  ]);

  // ── Table columns for Rule Detail Recent Evaluations Drawer ──────────────

  const evaluationColumns: TableProps<AutomationRuleEvaluationView>['columns'] =
    useMemo(
      () => [
        {
          title: bi('时间', 'Time'),
          dataIndex: 'createdAt',
          key: 'createdAt',
          width: 190,
          render: (val: string) => (
            <Space orientation="vertical" size={0}>
              <Text>{formatDateTime(val)}</Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {formatRelativeTime(val)}
              </Text>
            </Space>
          ),
        },
        {
          title: bi('事件 Key', 'Event Key'),
          dataIndex: 'eventKey',
          key: 'eventKey',
          render: (val: string, row) => (
            <Space orientation="vertical" size={2}>
              <span className="acf-ar-mono-chip">{val}</span>
              <Tag color={eventSourceTagColor(row.eventSource)}>
                {eventSourceLabel(row.eventSource, bi)}
              </Tag>
            </Space>
          ),
        },
        {
          title: bi('裁决结果', 'Verdict'),
          dataIndex: 'outcome',
          key: 'outcome',
          width: 170,
          render: (outcome: AutomationRuleEvaluationView['outcome']) => (
            <Tag color={evaluationOutcomeTagColor(outcome)}>
              {evaluationOutcomeLabel(outcome, bi)}
            </Tag>
          ),
        },
        {
          title: bi('去重指纹', 'Dedup Fingerprint'),
          dataIndex: 'dedupFingerprint',
          key: 'dedupFingerprint',
          width: 170,
          render: (fp: string) => (
            <Button
              size="small"
              type="text"
              icon={<CopyOutlined />}
              onClick={() => void handleCopy(fp, 'SHA-256')}
            >
              {shortSha256(fp)}
            </Button>
          ),
        },
        {
          title: bi('说明', 'Reason'),
          dataIndex: 'reason',
          key: 'reason',
          render: (reason: string | null) => (
            <Text type="secondary">{reason || '—'}</Text>
          ),
        },
      ],
      [bi, handleCopy],
    );

  // ── Render helpers ───────────────────────────────────────────────────────

  const renderApprovalGateBadge = (dryRun: DryRunSopRecipeResponse) => {
    if (dryRun.approvalGateMissing) {
      return (
        <Tag
          icon={<WarningOutlined />}
          color="error"
          data-testid="dry-run-approval-badge"
        >
          {bi('缺少显式审批闸门', 'Missing Explicit Approval Gate')}
        </Tag>
      );
    }
    if (dryRun.hasExplicitApprovalGate || dryRun.requiresApprovalGate) {
      return (
        <Tag
          icon={<SafetyCertificateOutlined />}
          color="success"
          data-testid="dry-run-approval-badge"
        >
          {bi('已配置审批闸门', 'Approval Gate Present')}
        </Tag>
      );
    }
    return (
      <Tag
        icon={<CheckCircleOutlined />}
        color="default"
        data-testid="dry-run-approval-badge"
      >
        {bi('标准低风险（无需审批闸门）', 'Standard Risk (No Gate Required)')}
      </Tag>
    );
  };

  const renderTypedParamInput = (param: SopRecipeParamSchema) => {
    const val = dryRunParams[param.key];
    const updateVal = (next: string | number | boolean) => {
      setDryRunParams((prev) => ({ ...prev, [param.key]: next }));
    };

    if (param.type === 'boolean') {
      return (
        <Switch
          checked={Boolean(val)}
          onChange={(checked) => updateVal(checked)}
          data-testid={`dry-run-param-${param.key}`}
        />
      );
    }
    if (param.type === 'number') {
      return (
        <InputNumber
          style={{ width: '100%' }}
          value={typeof val === 'number' ? val : undefined}
          min={param.min}
          max={param.max}
          placeholder={param.placeholder}
          onChange={(next) => {
            if (next !== null && next !== undefined) {
              updateVal(Number(next));
            }
          }}
          data-testid={`dry-run-param-${param.key}`}
        />
      );
    }
    if (param.type === 'enum' || param.type === 'env') {
      const options =
        param.options && param.options.length > 0
          ? param.options
          : param.type === 'env'
            ? [...DEFAULT_ENV_OPTIONS]
            : [];
      return (
        <Select
          style={{ width: '100%' }}
          value={val !== undefined ? String(val) : undefined}
          options={options.map((opt) => ({ value: opt, label: opt }))}
          onChange={(next) => updateVal(next)}
          data-testid={`dry-run-param-${param.key}`}
        />
      );
    }
    return (
      <Input
        value={val !== undefined ? String(val) : ''}
        maxLength={param.maxLength}
        placeholder={param.placeholder}
        onChange={(e) => updateVal(e.target.value)}
        data-testid={`dry-run-param-${param.key}`}
      />
    );
  };

  const renderSimResultCard = (res: SimulateAutomationRuleResult) => {
    const isFired = res.outcome === 'matched_fired';
    const isSuppressed = res.outcome.startsWith('suppressed_');
    const cardClass = isFired
      ? 'acf-ar-sim-card acf-ar-sim-card--fired'
      : isSuppressed
        ? 'acf-ar-sim-card acf-ar-sim-card--suppressed'
        : 'acf-ar-sim-card';

    return (
      <div
        key={res.ruleId}
        className={cardClass}
        data-testid={`sim-result-card-${res.ruleId}`}
      >
        <div className="acf-ar-card-head">
          <Space wrap size={6}>
            <Text strong>{res.ruleName}</Text>
            <Tag color={res.enabled ? 'success' : 'default'}>
              {res.enabled ? bi('已启用', 'Enabled') : bi('停用草稿', 'Disabled Draft')}
            </Tag>
            <Tag color={eventSourceTagColor(res.eventSource)}>
              {eventSourceLabel(res.eventSource, bi)}
            </Tag>
            <span className="acf-ar-mono-chip">{res.eventPattern}</span>
            <Tag color={actionKindTagColor(res.actionKind)}>
              {actionKindLabel(res.actionKind, bi)}
            </Tag>
          </Space>
          <Tag
            color={evaluationOutcomeTagColor(res.outcome)}
            data-testid={`sim-verdict-${res.ruleId}`}
          >
            {evaluationOutcomeLabel(res.outcome, bi)}
          </Tag>
        </div>

        {/* Suppression Verdict Banner */}
        <div
          className={`acf-ar-verdict-banner acf-ar-verdict-banner--${res.outcome}`}
          data-testid={`sim-verdict-banner-${res.ruleId}`}
        >
          <Space wrap size={8}>
            {isFired ? (
              <CheckCircleOutlined />
            ) : isSuppressed ? (
              <StopOutlined />
            ) : (
              <CloseCircleOutlined />
            )}
            <span>
              {res.outcome === 'matched_fired'
                ? res.wouldFire
                  ? bi('命中且将触发动作', 'Matched — would fire action')
                  : bi(
                      '规则命中（当前为停用草稿，不会实际触发）',
                      'Matched — rule is disabled draft so no live fire',
                    )
                : res.outcome === 'suppressed_cooldown'
                  ? bi(
                      `冷却期抑制：剩余 ${res.suppression.cooldownRemainingSeconds}s（冷却窗口 ${res.suppression.cooldownSeconds}s）`,
                      `Suppressed by cooldown: ${res.suppression.cooldownRemainingSeconds}s remaining (window ${res.suppression.cooldownSeconds}s)`,
                    )
                  : res.outcome === 'suppressed_rate_cap'
                    ? bi(
                        `小时上限抑制：近 1 小时已触发 ${res.suppression.firesInLastHour}/${res.suppression.maxFiresPerHour}`,
                        `Suppressed by hourly cap: ${res.suppression.firesInLastHour}/${res.suppression.maxFiresPerHour} fires in last hour`,
                      )
                    : res.outcome === 'suppressed_dedup'
                      ? bi(
                          '去重抑制：检测到相同的去重指纹',
                          'Suppressed by dedup: matching fingerprint already seen',
                        )
                      : bi('规则未命中', 'Rule did not match')}
            </span>
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {res.reason}
          </Text>
        </div>

        {/* Match stage pills */}
        <div className="acf-ar-chip-row">
          <span
            className={`acf-ar-mono-chip ${res.sourceMatched ? 'acf-ar-mono-chip--ok' : 'acf-ar-mono-chip--danger'}`}
          >
            {res.sourceMatched ? '✓' : '✗'} {t('automationRules.eventSource')}
          </span>
          <span
            className={`acf-ar-mono-chip ${res.patternMatched ? 'acf-ar-mono-chip--ok' : 'acf-ar-mono-chip--danger'}`}
          >
            {res.patternMatched ? '✓' : '✗'} {bi('模式', 'pattern')}
          </span>
          <span
            className={`acf-ar-mono-chip ${res.conditionsMatched ? 'acf-ar-mono-chip--ok' : 'acf-ar-mono-chip--danger'}`}
          >
            {res.conditionsMatched ? '✓' : '✗'} {bi('条件谓词', 'conditions')}
          </span>
          <Tooltip title={res.dedupFingerprint}>
            <Button
              size="small"
              type="text"
              icon={<CopyOutlined />}
              onClick={() => void handleCopy(res.dedupFingerprint, 'Dedup SHA-256')}
            >
              {bi('去重指纹', 'Dedup')}: {shortSha256(res.dedupFingerprint)}
            </Button>
          </Tooltip>
        </div>

        {/* Per-condition green/red trace */}
        {res.conditionTraces.length > 0 ? (
          <div
            className="acf-ar-trace-list"
            data-testid={`sim-traces-${res.ruleId}`}
          >
            {res.conditionTraces.map((trace, idx) => (
              <div
                key={`${trace.field}-${trace.op}-${idx}`}
                className={`acf-ar-trace-row ${trace.passed ? 'acf-ar-trace-row--pass' : 'acf-ar-trace-row--fail'}`}
                data-testid={`sim-trace-row-${res.ruleId}-${idx}`}
                data-passed={trace.passed ? 'true' : 'false'}
              >
                <span className="acf-ar-trace-expr">
                  {trace.passed ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
                  <strong>{trace.field}</strong>
                  <span>{trace.op}</span>
                  <span>{formatTraceValue(trace.expected)}</span>
                </span>
                <span className="acf-ar-trace-actual">
                  {bi('实际值', 'actual')}: {formatTraceValue(trace.actual)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {bi(
              '该规则未声明额外字段条件谓词（仅按事件源与 Glob 模式匹配）。',
              'No extra field predicates declared (matches on eventSource and glob pattern only).',
            )}
          </Text>
        )}
      </div>
    );
  };

  // ── Tab 1 Content ────────────────────────────────────────────────────────

  const recipesTabContent = (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="acf-ar-toolbar acf-ar-toolbar--stacked">
        <div className="acf-ar-toolbar-row">
          <div className="acf-ar-toolbar-controls">
            <Select<RecipeSourceFilter>
              aria-label={t('automationRules.recipeSource')}
              value={recipeSourceFilter}
              onChange={(val) => setRecipeSourceFilter(val)}
              style={{ width: 140 }}
              options={[
                { value: 'all', label: bi('全部来源', 'All Sources') },
                { value: 'builtin', label: bi('内置配方', 'Built-in') },
                { value: 'custom', label: bi('自定义配方', 'Custom') },
              ]}
              data-testid="recipe-source-select"
            />
            <div className="acf-ar-search-wrap">
              <Input
                allowClear
                prefix={<SearchOutlined />}
                aria-label={t('automationRules.recipeSearch')}
                enterKeyHint="search"
                placeholder={bi(
                  '搜索配方名称、slug 或描述',
                  'Name, slug, or description',
                )}
                value={recipeSearchInput}
                onChange={(e) => {
                  setRecipeSearchInput(e.target.value);
                  if (!e.target.value) setRecipeSearchQuery('');
                }}
                onPressEnter={() => setRecipeSearchQuery(recipeSearchInput.trim())}
                data-testid="recipe-search-input"
              />
            </div>
          </div>
          <div className="acf-ar-toolbar-cta">
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={openCreateRecipeModal}
              data-testid="create-custom-recipe-btn"
            >
              {t('automationRules.newRecipe')}
            </Button>
          </div>
        </div>

        <div
          className="acf-ar-pill-group acf-ar-pill-group--divided"
          role="group"
          aria-label={bi('配方类别筛选', 'Recipe category filter')}
        >
          {RECIPE_CATEGORY_PILL_KEYS.map((catKey) => {
            const active = recipeCategory === catKey;
            return (
              <button
                key={catKey}
                type="button"
                className={`acf-ar-pill${active ? ' acf-ar-pill--active' : ''}`}
                aria-pressed={active}
                onClick={() => setRecipeCategory(catKey)}
                data-testid={`recipe-category-pill-${catKey}`}
              >
                <span>{recipeCategoryLabel(catKey, bi)}</span>
                <span className="acf-ar-pill-count">
                  {categoryCounts[catKey] ?? 0}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {recipesError ? (
        <StateError error={recipesError} onRetry={() => void loadRecipes()} />
      ) : recipesLoading && recipes.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 48 }}>
          <Spin />
        </div>
      ) : recipes.length === 0 ? (
        <Empty
          description={bi(
            '当前筛选条件下暂无运维流水线配方',
            'No operational pipeline recipes match your filters',
          )}
        />
      ) : (
        <div className="acf-ar-recipe-grid" data-testid="recipes-gallery-grid">
          {recipes.map((recipe) => {
            const canEditCustom =
              !recipe.isBuiltin &&
              (isAdmin ||
                (currentUserId !== null && recipe.createdBy === currentUserId));
            const canDeleteCustom =
              !recipe.isBuiltin &&
              (isAdmin ||
                (currentUserId !== null && recipe.createdBy === currentUserId));

            return (
              <article
                key={recipe.id}
                className="acf-ar-card"
                data-testid={`recipe-card-${recipe.slug}`}
              >
                <div className="acf-ar-card-head">
                  <div className="acf-ar-card-title-group">
                    <h3 className="acf-ar-card-title">{recipe.name}</h3>
                    <span className="acf-ar-card-slug">{recipe.slug}</span>
                  </div>
                  <Space size={4} wrap>
                    <Tag color={recipe.isBuiltin ? 'blue' : 'geekblue'}>
                      {recipe.isBuiltin
                        ? bi('内置', 'Built-in')
                        : bi('自定义', 'Custom')}
                    </Tag>
                    <Tag>v{recipe.version}</Tag>
                  </Space>
                </div>

                <div className="acf-ar-chip-row">
                  <Tag color={recipeCategoryTagColor(recipe.category)}>
                    {recipeCategoryLabel(recipe.category, bi)}
                  </Tag>
                  <Tag color={riskLevelTagColor(recipe.defaultRiskLevel)}>
                    {riskLevelLabel(recipe.defaultRiskLevel, bi)}
                  </Tag>
                  {recipe.hasApprovalGate ? (
                    <Tag icon={<SafetyCertificateOutlined />} color="gold">
                      {bi('含审批闸门', 'Approval Gate')}
                    </Tag>
                  ) : null}
                  {recipe.projectId ? (
                    <Tag>
                      {projectsMap.get(recipe.projectId) ??
                        `${recipe.projectId.slice(0, 8)}…`}
                    </Tag>
                  ) : null}
                </div>

                <p className="acf-ar-card-desc">
                  {recipe.description ||
                    bi('暂无描述信息。', 'No description provided.')}
                </p>

                <div className="acf-ar-stats-strip">
                  <div className="acf-ar-stat-cell">
                    <span className="acf-ar-stat-value">{recipe.stepCount}</span>
                    <span className="acf-ar-stat-label">
                      {bi('步骤', 'Steps')}
                    </span>
                  </div>
                  <div className="acf-ar-stat-cell">
                    <span className="acf-ar-stat-value">{recipe.paramCount}</span>
                    <span className="acf-ar-stat-label">
                      {bi('参数', 'Params')}
                    </span>
                  </div>
                  <div className="acf-ar-stat-cell">
                    <span className="acf-ar-stat-value">
                      {formatDuration(recipe.estimatedDurationSec * 1000)}
                    </span>
                    <span className="acf-ar-stat-label">
                      {bi('预计耗时', 'Est. Time')}
                    </span>
                  </div>
                  <div className="acf-ar-stat-cell">
                    <span className="acf-ar-stat-value">{recipe.usageCount}</span>
                    <span className="acf-ar-stat-label">
                      {bi('实例化次数', 'Uses')}
                    </span>
                  </div>
                </div>

                <div className="acf-ar-chip-row">
                  {(recipe.steps ?? []).slice(0, 4).map((step) => (
                    <Tag
                      key={step.stepKey}
                      color={stepKindTagColor(step.kind)}
                    >
                      {step.order}. {stepKindLabel(step.kind, bi)}
                    </Tag>
                  ))}
                  {(recipe.steps ?? []).length > 4 ? (
                    <Tag>+{recipe.steps.length - 4}</Tag>
                  ) : null}
                </div>

                <div className="acf-ar-card-footer">
                  <Space size={6} wrap>
                    {canEditCustom ? (
                      <Button
                        size="small"
                        icon={<EditOutlined />}
                        onClick={() => openEditRecipeModal(recipe)}
                        data-testid={`edit-recipe-btn-${recipe.slug}`}
                      >
                        {bi('编辑', 'Edit')}
                      </Button>
                    ) : null}
                    {canDeleteCustom ? (
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        data-testid={`delete-recipe-btn-${recipe.slug}`}
                        onClick={(event) => {
                          void dangerPopconfirm({
                            title: bi(
                              '确认删除此自定义配方？',
                              'Delete this custom recipe?',
                            ),
                            event,
                          }).then((confirmed) => {
                            if (confirmed) void handleDeleteRecipe(recipe);
                          });
                        }}
                      >
                        {bi('删除', 'Delete')}
                      </Button>
                    ) : null}
                  </Space>
                  <Button
                    type="primary"
                    size="small"
                    icon={<RocketOutlined />}
                    onClick={() => handleOpenDryRunDrawer(recipe)}
                    data-testid={`open-dry-run-btn-${recipe.slug}`}
                  >
                    {bi('试运行与实例化', 'Dry-Run & Instantiate')}
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </Space>
  );

  // ── Tab 2 Content ────────────────────────────────────────────────────────

  const createRuleBtn = (
    <Tooltip
      title={
        isAdmin
          ? ''
          : bi(
              '仅管理员 (ADMIN) 可创建、修改或启停事件自动化规则；普通用户可查看规则并运行零写入模拟器。',
              'Administrator (ADMIN) role is required to create, edit, toggle, or delete event rules. Standard users can browse rules and run zero-write simulations.',
            )
      }
    >
      <span>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          disabled={!isAdmin}
          onClick={openCreateRuleModal}
          data-testid="create-automation-rule-btn"
        >
          {t('automationRules.newRule')}
        </Button>
      </span>
    </Tooltip>
  );

  const rulesTabContent = (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {!isAdmin ? (
        <Alert
          type="info"
          showIcon
          icon={<LockOutlined />}
          data-testid="rules-user-readonly-alert"
          title={bi(
            '当前账号为只读与模拟权限（USER）',
            'Read & Zero-Write Simulation Access (USER)',
          )}
          description={bi(
            '您可以查看可见项目下的事件自动化规则、审计评估记录，并自由运行下方零写入风暴模拟器；新增、编辑、启停和删除规则需要 ADMIN 权限。',
            'You can inspect visible automation rules, browse recent evaluations, and run the zero-write alert-storm simulator below. Creating, editing, toggling, or deleting rules requires the ADMIN role.',
          )}
        />
      ) : null}

      <div className="acf-ar-toolbar acf-ar-toolbar--stacked">
        <div className="acf-ar-toolbar-row">
          <div className="acf-ar-toolbar-controls">
            <Select<AutomationEventSource>
              allowClear
              style={{ width: 164 }}
              aria-label={bi('事件源', 'Event source')}
              placeholder={bi('事件源', 'Event Source')}
              value={ruleSourceFilter}
              onChange={(val) => setRuleSourceFilter(val)}
              options={AUTOMATION_EVENT_SOURCES.map((src) => ({
                value: src,
                label: eventSourceLabel(src, bi),
              }))}
              data-testid="rule-source-filter"
            />
            <Select<AutomationActionKind>
              allowClear
              style={{ width: 164 }}
              aria-label={t('automationRules.actionKind')}
              placeholder={bi('触发动作', 'Action Kind')}
              value={ruleActionFilter}
              onChange={(val) => setRuleActionFilter(val)}
              options={AUTOMATION_ACTION_KINDS.map((kind) => ({
                value: kind,
                label: actionKindLabel(kind, bi),
              }))}
              data-testid="rule-action-filter"
            />
            <Select<RuleEnabledFilter>
              aria-label={t('automationRules.status')}
              style={{ width: 136 }}
              value={ruleEnabledFilter}
              onChange={(val) => setRuleEnabledFilter(val)}
              options={[
                { value: 'all', label: bi('全部状态', 'All Statuses') },
                { value: 'enabled', label: bi('仅已启用', 'Enabled Only') },
                { value: 'disabled', label: bi('仅停用草稿', 'Disabled Drafts') },
              ]}
              data-testid="rule-enabled-filter"
            />
            <div className="acf-ar-search-wrap">
              <Input
                allowClear
                prefix={<SearchOutlined />}
                aria-label={t('automationRules.ruleSearch')}
                enterKeyHint="search"
                placeholder={bi(
                  '按规则名或 Glob 模式搜索',
                  'Search rule name or glob pattern',
                )}
                value={ruleSearchInput}
                onChange={(e) => {
                  setRuleSearchInput(e.target.value);
                  if (!e.target.value) setRuleSearchQuery('');
                }}
                onPressEnter={() => setRuleSearchQuery(ruleSearchInput.trim())}
                data-testid="rule-search-input"
              />
            </div>
          </div>
          <div className="acf-ar-toolbar-cta">{createRuleBtn}</div>
        </div>
      </div>

      {rulesError ? (
        <StateError error={rulesError} onRetry={() => void loadRules()} />
      ) : rulesLoading && rules.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 48 }}>
          <Spin />
        </div>
      ) : rules.length === 0 ? (
        <Empty
          description={bi(
            '暂无匹配的声明式事件规则',
            'No declarative event automation rules match your filters',
          )}
        />
      ) : (
        <div className="acf-ar-rule-list" data-testid="automation-rules-list">
          {rules.map((rule) => {
            const capRatio =
              rule.maxFiresPerHour > 0
                ? rule.firesLastHour / rule.maxFiresPerHour
                : 0;
            const capCellClass =
              capRatio >= 1
                ? 'acf-ar-stat-cell acf-ar-stat-cell--danger'
                : capRatio >= 0.75
                  ? 'acf-ar-stat-cell acf-ar-stat-cell--warn'
                  : 'acf-ar-stat-cell';
            const suppressedCellClass =
              rule.suppressedCount > 0
                ? 'acf-ar-stat-cell acf-ar-stat-cell--warn'
                : 'acf-ar-stat-cell';

            return (
              <article
                key={rule.id}
                className={`acf-ar-rule-card${rule.enabled ? '' : ' acf-ar-rule-card--disabled'}`}
                data-testid={`rule-card-${rule.id}`}
              >
                <div className="acf-ar-rule-head">
                  <div className="acf-ar-rule-identity">
                    <Space wrap size={8}>
                      <Badge
                        status={rule.enabled ? 'success' : 'default'}
                        text={
                          <Text strong style={{ fontSize: 15 }}>
                            {rule.name}
                          </Text>
                        }
                      />
                      <Tag color={eventSourceTagColor(rule.eventSource)}>
                        {eventSourceLabel(rule.eventSource, bi)}
                      </Tag>
                      <span
                        className="acf-ar-mono-chip acf-ar-mono-chip--info"
                        data-testid={`rule-pattern-${rule.id}`}
                      >
                        {rule.eventPattern}
                      </span>
                      <Tag color={actionKindTagColor(rule.actionKind)}>
                        {actionKindLabel(rule.actionKind, bi)}
                      </Tag>
                      {rule.projectId ? (
                        <Tag>
                          {projectsMap.get(rule.projectId) ??
                            `${rule.projectId.slice(0, 8)}…`}
                        </Tag>
                      ) : (
                        <Tag>{bi('全局', 'Global')}</Tag>
                      )}
                    </Space>
                    {rule.description ? (
                      <p className="acf-ar-card-desc">{rule.description}</p>
                    ) : null}
                  </div>

                  <div className="acf-ar-rule-actions">
                    <Tooltip
                      title={
                        isAdmin
                          ? bi('切换规则启用状态', 'Toggle rule enabled state')
                          : bi('仅 ADMIN 可启停规则', 'ADMIN role required to toggle')
                      }
                    >
                      <span>
                        <Switch
                          size="small"
                          checked={rule.enabled}
                          disabled={!isAdmin}
                          loading={togglingRuleId === rule.id}
                          onChange={(checked) =>
                            void handleToggleRuleEnabled(rule, checked)
                          }
                          data-testid={`toggle-rule-switch-${rule.id}`}
                        />
                      </span>
                    </Tooltip>
                    <Button
                      size="small"
                      icon={<ExperimentOutlined />}
                      onClick={() => handlePrefillSimulatorFromRule(rule)}
                      data-testid={`simulate-rule-btn-${rule.id}`}
                    >
                      {bi('模拟', 'Simulate')}
                    </Button>
                    <Button
                      size="small"
                      icon={<HistoryOutlined />}
                      onClick={() => void handleOpenRuleDetail(rule.id)}
                      data-testid={`rule-evals-btn-${rule.id}`}
                    >
                      {bi('评估记录', 'Evaluations')}
                    </Button>
                    <Tooltip
                      title={
                        isAdmin
                          ? ''
                          : bi('仅 ADMIN 可编辑规则', 'ADMIN role required to edit')
                      }
                    >
                      <span>
                        <Button
                          size="small"
                          icon={<EditOutlined />}
                          disabled={!isAdmin}
                          onClick={() => openEditRuleModal(rule)}
                          data-testid={`edit-rule-btn-${rule.id}`}
                        >
                          {bi('编辑', 'Edit')}
                        </Button>
                      </span>
                    </Tooltip>
                    <Tooltip
                      title={
                        isAdmin
                          ? ''
                          : bi('仅 ADMIN 可删除规则', 'ADMIN role required to delete')
                      }
                    >
                      <span>
                        <Button
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          disabled={!isAdmin}
                          data-testid={`delete-rule-btn-${rule.id}`}
                          onClick={(event) => {
                            if (!isAdmin) return;
                            void dangerPopconfirm({
                              title: bi(
                                '确认删除此事件规则及其历史评估记录？',
                                'Delete this event rule and its evaluation history?',
                              ),
                              event,
                            }).then((confirmed) => {
                              if (confirmed) void handleDeleteRule(rule);
                            });
                          }}
                        >
                          {bi('删除', 'Delete')}
                        </Button>
                      </span>
                    </Tooltip>
                  </div>
                </div>

                {/* Predicate pills & action/dedup chips */}
                <div className="acf-ar-predicate-strip">
                  <span className="acf-ar-predicate-label">
                    <FilterOutlined /> {bi('匹配谓词', 'Predicates')}
                  </span>
                  {(rule.conditions ?? []).length > 0 ? (
                    rule.conditions.map((cond, idx) => (
                      <span
                        key={`${cond.field}-${cond.op}-${idx}`}
                        className="acf-ar-mono-chip"
                        data-testid={`rule-predicate-pill-${rule.id}-${idx}`}
                      >
                        {formatConditionPill(cond)}
                      </span>
                    ))
                  ) : (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {bi(
                        '无附加条件（匹配事件源 + Glob 模式即生效）',
                        'No extra conditions (matches source + glob pattern)',
                      )}
                    </Text>
                  )}
                  <span className="acf-ar-mono-chip">
                    {summarizeActionConfig(rule.actionKind, rule.actionConfig, bi)}
                  </span>
                  {rule.dedupKeyTemplate ? (
                    <span className="acf-ar-mono-chip">
                      {bi('去重模板', 'dedup')}: {rule.dedupKeyTemplate}
                    </span>
                  ) : null}
                </div>

                {/* Storm-guard metrics strip */}
                <div className="acf-ar-stats-strip">
                  <div className="acf-ar-stat-cell">
                    <span className="acf-ar-stat-value">
                      {rule.cooldownSeconds > 0
                        ? formatDuration(rule.cooldownSeconds * 1000)
                        : '0s'}
                    </span>
                    <span className="acf-ar-stat-label">
                      {bi('冷却窗口', 'Cooldown')}
                    </span>
                  </div>
                  <div className={capCellClass}>
                    <span
                      className="acf-ar-stat-value"
                      data-testid={`rule-hourly-cap-${rule.id}`}
                    >
                      {rule.firesLastHour} / {rule.maxFiresPerHour}
                    </span>
                    <span className="acf-ar-stat-label">
                      {bi('近 1 小时 / 上限', 'Fires / Hourly Cap')}
                    </span>
                  </div>
                  <div className={suppressedCellClass}>
                    <span
                      className="acf-ar-stat-value"
                      data-testid={`rule-suppressed-${rule.id}`}
                    >
                      {rule.suppressedCount}
                    </span>
                    <span className="acf-ar-stat-label">
                      {bi('累计风暴抑制', 'Suppressed Count')}
                    </span>
                  </div>
                  <div className="acf-ar-stat-cell">
                    <Tooltip
                      title={
                        rule.lastFiredAt ? formatDateTime(rule.lastFiredAt) : ''
                      }
                    >
                      <span className="acf-ar-stat-value">
                        {rule.lastFiredAt
                          ? formatRelativeTime(rule.lastFiredAt)
                          : '—'}
                      </span>
                    </Tooltip>
                    <span className="acf-ar-stat-label">
                      {bi('最近触发', 'Last Fired')}
                    </span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Live Zero-Write Event & Alert-Storm Simulator */}
      <div ref={simSectionRef}>
        <SectionBlock
          plain
          testId="event-simulator-section"
          title={
            <Space size={8}>
              <ExperimentOutlined />
              <span>
                {bi(
                  '零写入事件与告警风暴模拟器',
                  'Live Zero-Write Event & Alert-Storm Simulator',
                )}
              </span>
              <Tag color="cyan">{bi('零写入 Dry-Run', 'Zero-Write Dry Run')}</Tag>
            </Space>
          }
          description={bi(
            '向单条规则或全部可见规则回放合成事件与风暴历史，逐条追踪绿色/红色条件谓词与冷却/小时上限/去重抑制裁决，绝不触发真实动作或写入数据库。',
            'Replay a synthetic event and storm history against one or all visible rules. Inspect per-condition pass/fail traces and cooldown, rate-cap, or dedup suppression verdicts without executing live actions or writing records.',
          )}
        >
          <div className="acf-ar-sim-layout">
            {/* Simulator Inputs */}
            <div className="acf-ar-sim-form">
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('模拟目标范围', 'Target Scope')}
                </span>
                <Select<string>
                  allowClear
                  placeholder={bi(
                    '全部可见规则',
                    'All Visible Rules',
                  )}
                  value={simRuleId}
                  onChange={(val) => setSimRuleId(val)}
                  options={rules.map((r) => ({
                    value: r.id,
                    label: `${r.name} (${r.eventPattern})`,
                  }))}
                  data-testid="sim-rule-select"
                />
              </div>

              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('事件源 (eventSource)', 'Event Source')}
                </span>
                <Select<AutomationEventSource>
                  value={simEventSource}
                  onChange={(val) => setSimEventSource(val)}
                  options={AUTOMATION_EVENT_SOURCES.map((src) => ({
                    value: src,
                    label: eventSourceLabel(src, bi),
                  }))}
                  data-testid="sim-event-source-select"
                />
              </div>

              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('事件键 (eventKey)', 'Event Key')}
                </span>
                <Input
                  value={simEventKey}
                  onChange={(e) => setSimEventKey(e.target.value)}
                  placeholder="prod.checkout.error_spike"
                  data-testid="sim-event-key-input"
                />
              </div>

              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('事件载荷 JSON (payload)', 'Event Payload JSON')}
                </span>
                <TextArea
                  rows={5}
                  value={simPayloadJson}
                  onChange={(e) => setSimPayloadJson(e.target.value)}
                  style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                  data-testid="sim-payload-textarea"
                />
              </div>

              <Divider style={{ margin: '4px 0' }} />

              <div className="acf-ar-field-stack">
                <div className="acf-ar-panel-head">
                  <span className="acf-ar-field-label">
                    {bi(
                      '风暴历史注入（测试冷却 / 小时上限）',
                      'Storm History Injection (Cooldown / Hourly Cap)',
                    )}
                  </span>
                  <Space size={4} wrap>
                    <Button
                      size="small"
                      onClick={() => handleInjectStormHistory('cooldown')}
                      data-testid="sim-inject-cooldown-btn"
                    >
                      {bi('+1 次（30s 前）', '+1 Fire (30s ago)')}
                    </Button>
                    <Button
                      size="small"
                      onClick={() => handleInjectStormHistory('rate_cap')}
                      data-testid="sim-inject-ratecap-btn"
                    >
                      {bi('+15 次/小时', '+15 Fires/hr')}
                    </Button>
                    <Button
                      size="small"
                      onClick={() => handleInjectStormHistory('dedup')}
                      data-testid="sim-inject-dedup-btn"
                    >
                      {bi('注入去重键', '+Dedup Key')}
                    </Button>
                    <Button
                      size="small"
                      type="text"
                      onClick={() => handleInjectStormHistory('clear')}
                    >
                      {bi('清空', 'Clear')}
                    </Button>
                  </Space>
                </div>
                <TextArea
                  rows={2}
                  value={simRecentFiresText}
                  onChange={(e) => setSimRecentFiresText(e.target.value)}
                  placeholder={bi(
                    '可选：ISO-8601 时间戳或毫秒时间戳，逗号或换行分隔',
                    'Optional: ISO-8601 timestamps or epoch ms, comma or newline separated',
                  )}
                  style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                  data-testid="sim-recent-fires-input"
                />
              </div>

              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi(
                    '已见去重键或 SHA-256 指纹 (recentDedupKeys)',
                    'Seen Dedup Keys or SHA-256 Fingerprints',
                  )}
                </span>
                <Input
                  value={simRecentDedupText}
                  onChange={(e) => setSimRecentDedupText(e.target.value)}
                  placeholder="prod.checkout.error_spike:checkout-api"
                  data-testid="sim-recent-dedup-input"
                />
              </div>

              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                loading={simLoading}
                onClick={() => void handleRunSimulation()}
                data-testid="run-simulation-btn"
              >
                {bi('执行零写入模拟', 'Run Zero-Write Simulation')}
              </Button>
            </div>

            {/* Simulator Results */}
            <div
              className="acf-ar-sim-results"
              data-testid="simulation-results-panel"
            >
              {simError ? (
                <StateError
                  error={simError}
                  onRetry={() => void handleRunSimulation()}
                />
              ) : simLoading ? (
                <div style={{ textAlign: 'center', padding: 40 }}>
                  <Spin />
                </div>
              ) : simResult ? (
                <>
                  <div className="acf-ar-panel-head">
                    <Space wrap size={6}>
                      <Tag color={eventSourceTagColor(simResult.eventSource)}>
                        {eventSourceLabel(simResult.eventSource, bi)}
                      </Tag>
                      <span className="acf-ar-mono-chip">
                        {simResult.eventKey}
                      </span>
                    </Space>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {bi('模拟时刻', 'Simulated at')}{' '}
                      {formatDateTime(simResult.simulatedAt)}
                    </Text>
                  </div>

                  <div className="acf-ar-sim-summary">
                    <div className="acf-ar-stat-cell">
                      <span
                        className="acf-ar-stat-value"
                        data-testid="sim-summary-evaluated"
                      >
                        {simResult.evaluatedCount}
                      </span>
                      <span className="acf-ar-stat-label">
                        {bi('已评估规则', 'Evaluated')}
                      </span>
                    </div>
                    <div className="acf-ar-stat-cell">
                      <span
                        className="acf-ar-stat-value"
                        data-testid="sim-summary-would-fire"
                      >
                        {simResult.wouldFireCount}
                      </span>
                      <span className="acf-ar-stat-label">
                        {bi('将实际触发', 'Would Fire')}
                      </span>
                    </div>
                    <div
                      className={`acf-ar-stat-cell${simResult.suppressedCount > 0 ? ' acf-ar-stat-cell--warn' : ''}`}
                    >
                      <span
                        className="acf-ar-stat-value"
                        data-testid="sim-summary-suppressed"
                      >
                        {simResult.suppressedCount}
                      </span>
                      <span className="acf-ar-stat-label">
                        {bi('风暴抑制', 'Suppressed')}
                      </span>
                    </div>
                    <div className="acf-ar-stat-cell">
                      <span
                        className="acf-ar-stat-value"
                        data-testid="sim-summary-not-matched"
                      >
                        {simResult.notMatchedCount}
                      </span>
                      <span className="acf-ar-stat-label">
                        {bi('未命中', 'Not Matched')}
                      </span>
                    </div>
                  </div>

                  {simResult.results.length === 0 ? (
                    <Empty
                      description={bi(
                        '没有可供评估的规则',
                        'No rules available to evaluate',
                      )}
                    />
                  ) : (
                    simResult.results.map(renderSimResultCard)
                  )}
                </>
              ) : (
                <div className="acf-ar-panel-box">
                  <Empty
                    description={bi(
                      '输入事件源、事件键与载荷 JSON，点击「执行零写入模拟」查看逐条谓词绿色/红色追踪和风暴抑制裁决。',
                      'Configure event source, key, and JSON payload, then click "Run Zero-Write Simulation" to inspect green/red predicate traces and storm-suppression verdicts.',
                    )}
                  />
                </div>
              )}
            </div>
          </div>
        </SectionBlock>
      </div>
    </Space>
  );

  // ── Main Page Layout ─────────────────────────────────────────────────────

  return (
    <PageCanvas testId="automation-rules-page">
      <div className="acf-ar-page">
        <PageHeader
          title={t('automationRules.title')}
          description={t('automationRules.description')}
          extra={
            <Button
              icon={<ReloadOutlined />}
              loading={recipesLoading || rulesLoading}
              onClick={() => {
                void loadRecipes();
                void loadRules();
              }}
              data-testid="refresh-automation-page-btn"
            >
              {bi('刷新', 'Refresh')}
            </Button>
          }
        />

        {/* KPI summary row */}
        <Row className="acf-ar-summary" gutter={[8, 8]}>
          <Col span={12} md={6}>
            <MetricTile
              testId="kpi-total-recipes"
              label={t('automationRules.recipes')}
              value={kpiStats.totalRecipes}
              icon={<AppstoreOutlined />}
              hint={bi(
                `内置 ${kpiStats.builtinRecipes} · 自定义 ${kpiStats.customRecipes}`,
                `${kpiStats.builtinRecipes} built-in · ${kpiStats.customRecipes} custom`,
              )}
            />
          </Col>
          <Col span={12} md={6}>
            <MetricTile
              testId="kpi-approval-gated"
              label={t('automationRules.gated')}
              value={kpiStats.approvalGated}
              icon={<SafetyCertificateOutlined />}
              hint={t('automationRules.dryRun')}
            />
          </Col>
          <Col span={12} md={6}>
            <MetricTile
              testId="kpi-event-rules"
              label={t('automationRules.rules')}
              value={kpiStats.totalRules}
              icon={<ThunderboltOutlined />}
              hint={t('automationRules.ruleCounts', {
                enabled: kpiStats.enabledRules,
                disabled: rules.length - kpiStats.enabledRules,
              }) + (rules.length < kpiStats.totalRules ? t('automationRules.loadedOnly') : '')}
            />
          </Col>
          <Col span={12} md={6}>
            <MetricTile
              testId="kpi-storm-suppressions"
              label={bi('风暴抑制次数', 'Suppressed')}
              value={kpiStats.suppressedTotal}
              icon={<AlertOutlined />}
              hint={t('automationRules.recentFires', { fires: kpiStats.firesLastHourTotal })}
            />
          </Col>
        </Row>

        <Tabs
          className="acf-ar-tabs"
          activeKey={activeTab}
          tabBarGutter={20}
          onChange={(k) => setActiveTab(k as AutomationRulesTabKey)}
          data-testid="automation-main-tabs"
          items={[
            {
              key: 'recipes',
              label: (
                <Space size={6}>
                  <FileTextOutlined />
                  <span>{t('automationRules.recipeTab')}</span>
                </Space>
              ),
              children: recipesTabContent,
            },
            {
              key: 'rules',
              label: (
                <Space size={6}>
                  <ThunderboltOutlined />
                  <span>{t('automationRules.ruleTab')}</span>
                </Space>
              ),
              children: rulesTabContent,
            },
          ]}
        />
      </div>

      {/* ── Interactive Parameterized Dry-Run & Instantiate Drawer (Tab 1) ── */}
      <Drawer
        open={Boolean(drawerRecipe)}
        onClose={handleCloseDryRunDrawer}
        size="large"
        destroyOnHidden
        data-testid="recipe-dry-run-drawer"
        title={
          drawerRecipe ? (
            <Space wrap size={8}>
              <RocketOutlined />
              <span>{drawerRecipe.name}</span>
              <Tag color={recipeCategoryTagColor(drawerRecipe.category)}>
                {recipeCategoryLabel(drawerRecipe.category, bi)}
              </Tag>
              <Tag>v{drawerRecipe.version}</Tag>
            </Space>
          ) : null
        }
        extra={
          drawerRecipe ? (
            <Space size={8}>
              <Button
                icon={<PlayCircleOutlined />}
                loading={dryRunLoading}
                onClick={() =>
                  void executeDryRun(
                    drawerRecipe,
                    dryRunParams,
                    dryRunTitleOverride,
                    dryRunSlugPrefix,
                  )
                }
                data-testid="rerun-dry-run-btn"
              >
                {bi('重新试运行', 'Re-Run Dry-Run')}
              </Button>
              <Button
                type="primary"
                icon={<RocketOutlined />}
                loading={instantiating}
                disabled={
                  dryRunLoading ||
                  isDryRunStale ||
                  (dryRunResult !== null && !dryRunResult.valid)
                }
                onClick={() => void handleInstantiateDraft()}
                data-testid="instantiate-sop-draft-btn"
              >
                {bi('一键生成 SOP 草稿', 'Instantiate SOP Draft')}
              </Button>
            </Space>
          ) : null
        }
      >
        {drawerRecipe ? (
          <div className="acf-ar-drawer-stack">
            {/* Typed parameter form */}
            <div className="acf-ar-panel-box">
              <div className="acf-ar-panel-head">
                <h4 className="acf-ar-panel-title">
                  {bi('参数配置（零写入试运行）', 'Typed Parameters (Zero-Write Dry-Run)')}
                </h4>
                <span className="acf-ar-mono-chip">{drawerRecipe.slug}</span>
              </div>

              {(drawerRecipe.paramsSchema ?? []).length > 0 ? (
                <div className="acf-ar-param-grid">
                  {drawerRecipe.paramsSchema.map((param) => (
                    <div key={param.key} className="acf-ar-param-field">
                      <div className="acf-ar-param-label-row">
                        <span className="acf-ar-param-label">
                          {param.label}
                          {param.required ? ' *' : ''}
                        </span>
                        <Tag>{param.type}</Tag>
                      </div>
                      {renderTypedParamInput(param)}
                      {param.description ? (
                        <span className="acf-ar-param-hint">
                          {param.description}
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <Text type="secondary">
                  {bi(
                    '该配方无需外部输入参数。',
                    'This recipe requires no external parameters.',
                  )}
                </Text>
              )}

              <Row gutter={[12, 12]}>
                <Col xs={24} md={8}>
                  <div className="acf-ar-field-stack">
                    <span className="acf-ar-field-label">
                      {bi('标题覆盖（可选）', 'Title Override (optional)')}
                    </span>
                    <Input
                      value={dryRunTitleOverride}
                      onChange={(e) => setDryRunTitleOverride(e.target.value)}
                      placeholder={drawerRecipe.name}
                      data-testid="dry-run-title-override"
                    />
                  </div>
                </Col>
                <Col xs={24} md={8}>
                  <div className="acf-ar-field-stack">
                    <span className="acf-ar-field-label">
                      {bi('Slug 前缀（试运行）', 'Slug Prefix (dry-run)')}
                    </span>
                    <Input
                      value={dryRunSlugPrefix}
                      onChange={(e) => setDryRunSlugPrefix(e.target.value)}
                      placeholder="ops"
                      data-testid="dry-run-slug-prefix"
                    />
                  </div>
                </Col>
                <Col xs={24} md={8}>
                  <div className="acf-ar-field-stack">
                    <span className="acf-ar-field-label">
                      {bi('实例 Slug 覆盖（可选）', 'Instantiate Slug Override')}
                    </span>
                    <Input
                      value={instantiateSlugOverride}
                      onChange={(e) =>
                        setInstantiateSlugOverride(e.target.value)
                      }
                      placeholder={dryRunResult?.suggestedSlug ?? drawerRecipe.slug}
                      data-testid="instantiate-slug-override"
                    />
                  </div>
                </Col>
              </Row>
            </div>

            {isDryRunStale ? (
              <Alert
                type="warning"
                showIcon
                data-testid="dry-run-stale-alert"
                title={bi(
                  '参数或覆盖选项已变更，请先点击「重新试运行」更新预览后再生成草稿。',
                  'Parameters or overrides changed since the last dry-run. Click "Re-Run Dry-Run" before instantiating.',
                )}
              />
            ) : null}

            {/* Live Dry-Run Result */}
            {dryRunError ? (
              <StateError
                error={dryRunError}
                onRetry={() =>
                  void executeDryRun(
                    drawerRecipe,
                    dryRunParams,
                    dryRunTitleOverride,
                    dryRunSlugPrefix,
                  )
                }
              />
            ) : dryRunLoading ? (
              <div style={{ textAlign: 'center', padding: 36 }}>
                <Spin />
              </div>
            ) : dryRunResult ? (
              <>
                {!dryRunResult.valid && dryRunResult.errors.length > 0 ? (
                  <Alert
                    type="error"
                    showIcon
                    data-testid="dry-run-errors-alert"
                    title={bi('参数或步骤校验未通过', 'Validation Errors Detected')}
                    description={
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {dryRunResult.errors.map((err, idx) => (
                          <li key={`${err.code}-${idx}`}>
                            {err.paramKey ? `[${err.paramKey}] ` : ''}
                            {err.message}
                          </li>
                        ))}
                      </ul>
                    }
                  />
                ) : null}

                {dryRunResult.approvalGateMissing ? (
                  <Alert
                    type="warning"
                    showIcon
                    data-testid="dry-run-approval-missing-alert"
                    title={bi(
                      '检测到高风险步骤但缺少显式审批闸门',
                      'High-Risk Steps Detected Without an Explicit Approval Gate',
                    )}
                    description={bi(
                      `受影响步骤: ${dryRunResult.highRiskStepKeys.join(', ') || '—'}`,
                      `High-risk steps: ${dryRunResult.highRiskStepKeys.join(', ') || 'none'}`,
                    )}
                  />
                ) : null}

                {dryRunResult.warnings.length > 0 ? (
                  <Alert
                    type="info"
                    showIcon
                    title={bi('试运行提示', 'Dry-Run Warnings')}
                    description={
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {dryRunResult.warnings.map((w, idx) => (
                          <li key={`${w.code}-${idx}`}>{w.message}</li>
                        ))}
                      </ul>
                    }
                  />
                ) : null}

                {/* Metadata summary */}
                <div className="acf-ar-meta-grid">
                  <div className="acf-ar-kv">
                    <span className="acf-ar-kv-label">
                      {bi('有效风险等级', 'Effective Risk')}
                    </span>
                    <span className="acf-ar-kv-value">
                      <Tag
                        color={riskLevelTagColor(dryRunResult.effectiveRiskLevel)}
                        data-testid="dry-run-risk-badge"
                      >
                        {riskLevelLabel(dryRunResult.effectiveRiskLevel, bi)}
                      </Tag>
                    </span>
                  </div>
                  <div className="acf-ar-kv">
                    <span className="acf-ar-kv-label">
                      {bi('审批闸门状态', 'Approval Gate')}
                    </span>
                    <span className="acf-ar-kv-value">
                      {renderApprovalGateBadge(dryRunResult)}
                    </span>
                  </div>
                  <div className="acf-ar-kv">
                    <span className="acf-ar-kv-label">
                      {bi('载荷 SHA-256', 'Payload SHA-256')}
                    </span>
                    <span className="acf-ar-kv-value">
                      <Tooltip title={dryRunResult.payloadSha256}>
                        <span
                          className="acf-ar-mono-chip acf-ar-mono-chip--ok"
                          data-testid="dry-run-sha256"
                        >
                          {shortSha256(dryRunResult.payloadSha256)}
                        </span>
                      </Tooltip>
                      <Button
                        size="small"
                        type="text"
                        icon={<CopyOutlined />}
                        aria-label={bi('复制 SHA-256', 'Copy SHA-256')}
                        onClick={() =>
                          void handleCopy(dryRunResult.payloadSha256, 'SHA-256')
                        }
                        data-testid="copy-dry-run-sha256-btn"
                      />
                    </span>
                  </div>
                  <div className="acf-ar-kv">
                    <span className="acf-ar-kv-label">
                      {bi('预计总耗时', 'Estimated Duration')}
                    </span>
                    <span className="acf-ar-kv-value">
                      {formatDuration(dryRunResult.estimatedDurationSec * 1000)}
                    </span>
                  </div>
                </div>

                {/* Instantiated SOP Draft Success Banner */}
                {instantiatedResult ? (
                  <div
                    className="acf-ar-panel-box"
                    data-testid="instantiated-draft-panel"
                  >
                    <Alert
                      type="success"
                      showIcon
                      title={bi(
                        `SOP 草稿已生成: ${instantiatedResult.sopDraft.title}`,
                        `SOP Draft Ready: ${instantiatedResult.sopDraft.title}`,
                      )}
                      description={bi(
                        `Slug: ${instantiatedResult.sopDraft.slug} · SHA-256: ${shortSha256(instantiatedResult.payloadSha256)} · 配方累计使用 ${instantiatedResult.usageCount} 次`,
                        `Slug: ${instantiatedResult.sopDraft.slug} · SHA-256: ${shortSha256(instantiatedResult.payloadSha256)} · Recipe uses: ${instantiatedResult.usageCount}`,
                      )}
                    />
                    <Space wrap size={8}>
                      <Button
                        size="small"
                        icon={<CopyOutlined />}
                        onClick={() =>
                          void handleCopy(
                            instantiatedResult.sopDraft.bodyMarkdown,
                            bi('SOP Markdown', 'SOP Markdown'),
                          )
                        }
                        data-testid="copy-instantiated-md-btn"
                      >
                        {bi('复制 Markdown', 'Copy Markdown')}
                      </Button>
                      <Button
                        size="small"
                        icon={<CopyOutlined />}
                        onClick={() =>
                          void handleCopy(
                            instantiatedResult.sopDraft.frontMatterYaml,
                            bi('Front-Matter YAML', 'Front-Matter YAML'),
                          )
                        }
                      >
                        {bi('复制 YAML', 'Copy YAML')}
                      </Button>
                      <Tooltip
                        title={
                          isAdmin
                            ? ''
                            : bi(
                                '直接写入全局 SOP 库需要 ADMIN 权限，您可先复制草稿内容。',
                                'Saving directly to the global SOP library requires ADMIN role; you can copy the draft content above.',
                              )
                        }
                      >
                        <span>
                          <Button
                            size="small"
                            type="primary"
                            disabled={!isAdmin || Boolean(savedSopId)}
                            loading={savingToSopLibrary}
                            onClick={() => void handleSaveToSopLibrary()}
                            data-testid="save-draft-to-sop-lib-btn"
                          >
                            {savedSopId
                              ? bi('已存入 SOP 库', 'Saved to SOP Library')
                              : bi('保存到 SOP 库', 'Save to SOP Library')}
                          </Button>
                        </span>
                      </Tooltip>
                      {savedSopId ? (
                        <Link to="/sops">
                          <Button size="small" type="link">
                            {bi('前往 SOP 管理 →', 'Open SOPs →')}
                          </Button>
                        </Link>
                      ) : null}
                    </Space>
                  </div>
                ) : null}

                {/* Rendered Multi-Step Pipeline Preview */}
                <div className="acf-ar-panel-box">
                  <div className="acf-ar-panel-head">
                    <h4 className="acf-ar-panel-title">
                      {bi(
                        `渲染后多步流水线预览 (${dryRunResult.renderedSteps.length} 步)`,
                        `Rendered Pipeline Steps (${dryRunResult.renderedSteps.length} steps)`,
                      )}
                    </h4>
                    <span className="acf-ar-mono-chip">
                      {dryRunResult.suggestedSlug}
                    </span>
                  </div>

                  <div
                    className="acf-ar-step-list"
                    data-testid="dry-run-rendered-steps"
                  >
                    {dryRunResult.renderedSteps.map((step) => {
                      const isApproval =
                        step.kind === 'approval_gate' || step.requiresApproval;
                      const isHighRisk =
                        step.riskLevel === 'high' ||
                        step.riskLevel === 'critical';
                      const stepClass = isApproval
                        ? 'acf-ar-step-item acf-ar-step-item--approval'
                        : isHighRisk
                          ? 'acf-ar-step-item acf-ar-step-item--high-risk'
                          : 'acf-ar-step-item';
                      const incomingDeps = dryRunResult.stepGraph.edges
                        .filter((e) => e.to === step.stepKey)
                        .map((e) => e.from);

                      return (
                        <div
                          key={step.stepKey}
                          className={stepClass}
                          data-testid={`rendered-step-${step.stepKey}`}
                        >
                          <div className="acf-ar-step-head">
                            <Space wrap size={8}>
                              <span className="acf-ar-step-order">
                                {step.order}
                              </span>
                              <Text strong>{step.title}</Text>
                              <Tag color={stepKindTagColor(step.kind)}>
                                {stepKindLabel(step.kind, bi)}
                              </Tag>
                              <Tag color={riskLevelTagColor(step.riskLevel)}>
                                {riskLevelLabel(step.riskLevel, bi)}
                              </Tag>
                              {step.requiresApproval ? (
                                <Tag color="gold" icon={<SafetyCertificateOutlined />}>
                                  {bi('需人工审批', 'Requires Approval')}
                                </Tag>
                              ) : null}
                            </Space>
                            <Space size={6}>
                              <Tag>{failurePolicyLabel(step.onFailure, bi)}</Tag>
                              <Text type="secondary" style={{ fontSize: 12 }}>
                                {formatDuration(step.estimatedDurationSec * 1000)}
                              </Text>
                            </Space>
                          </div>

                          <p className="acf-ar-step-instruction">
                            {step.instruction}
                          </p>

                          <div className="acf-ar-chip-row">
                            <span className="acf-ar-mono-chip">
                              {step.stepKey}
                            </span>
                            {step.targetRef ? (
                              <span className="acf-ar-mono-chip acf-ar-mono-chip--info">
                                {step.targetRef}
                              </span>
                            ) : null}
                            {incomingDeps.length > 0 ? (
                              <span className="acf-ar-mono-chip">
                                {bi('依赖', 'after')}: {incomingDeps.join(', ')}
                              </span>
                            ) : null}
                            {step.referencedParams.map((paramKey) => (
                              <span
                                key={paramKey}
                                className="acf-ar-mono-chip acf-ar-mono-chip--ok"
                              >
                                {`{{${paramKey}}}`}
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Draft Preview (YAML & Markdown) */}
                <div className="acf-ar-panel-box">
                  <Tabs
                    size="small"
                    items={[
                      {
                        key: 'markdown',
                        label: bi('SOP 正文 Markdown 预览', 'Body Markdown Preview'),
                        children: (
                          <pre
                            className="acf-ar-code-block"
                            data-testid="dry-run-markdown-preview"
                          >
                            {dryRunResult.draftPreview.bodyMarkdown}
                          </pre>
                        ),
                      },
                      {
                        key: 'yaml',
                        label: bi('Front-Matter YAML', 'Front-Matter YAML'),
                        children: (
                          <pre
                            className="acf-ar-code-block"
                            data-testid="dry-run-yaml-preview"
                          >
                            {dryRunResult.draftPreview.frontMatterYaml}
                          </pre>
                        ),
                      },
                    ]}
                  />
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </Drawer>

      {/* ── Create / Edit Custom Recipe Modal (Tab 1) ────────────────────── */}
      <Modal
        open={recipeModalOpen}
        onCancel={() => setRecipeModalOpen(false)}
        onOk={() => void handleSubmitRecipeModal()}
        confirmLoading={recipeSubmitting}
        destroyOnHidden
        width={780}
        data-testid="custom-recipe-modal"
        title={
          editingRecipe
            ? bi('编辑自定义运维配方', 'Edit Custom Pipeline Recipe')
            : bi('新建自定义运维配方', 'Create Custom Pipeline Recipe')
        }
        okText={editingRecipe ? bi('保存修改', 'Save Changes') : bi('创建配方', 'Create Recipe')}
        cancelText={bi('取消', 'Cancel')}
      >
        <div className="acf-ar-drawer-stack">
          <div className="acf-ar-panel-head">
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi(
                '支持使用 {{paramKey}} 占位符在步骤标题与指令中动态插值。',
                'Use {{paramKey}} placeholders in step titles and instructions for dynamic interpolation.',
              )}
            </Text>
            <Button
              size="small"
              onClick={handleLoadRecipeStarterTemplate}
              data-testid="load-recipe-starter-btn"
            >
              {bi('载入示例模板', 'Load Starter Template')}
            </Button>
          </div>

          <Row gutter={[12, 12]}>
            <Col xs={24} md={12}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">Slug *</span>
                <Input
                  value={recipeSlug}
                  disabled={Boolean(editingRecipe)}
                  onChange={(e) => setRecipeSlug(e.target.value)}
                  placeholder="canary-rollback-guard"
                  data-testid="recipe-form-slug"
                />
              </div>
            </Col>
            <Col xs={24} md={12}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('配方名称 *', 'Recipe Name *')}
                </span>
                <Input
                  value={recipeName}
                  onChange={(e) => setRecipeName(e.target.value)}
                  placeholder={bi('灰度回滚演练配方', 'Canary Rollback Recipe')}
                  data-testid="recipe-form-name"
                />
              </div>
            </Col>
            <Col xs={24} md={8}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('类别', 'Category')}
                </span>
                <Select<SopRecipeCategory>
                  value={recipeFormCategory}
                  onChange={(val) => setRecipeFormCategory(val)}
                  options={SOP_RECIPE_CATEGORIES.map((c) => ({
                    value: c,
                    label: recipeCategoryLabel(c, bi),
                  }))}
                  data-testid="recipe-form-category"
                />
              </div>
            </Col>
            <Col xs={24} md={8}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('默认风险等级', 'Default Risk Level')}
                </span>
                <Select<SopRecipeRiskLevel>
                  value={recipeFormRisk}
                  onChange={(val) => setRecipeFormRisk(val)}
                  options={SOP_RECIPE_RISK_LEVELS.map((r) => ({
                    value: r,
                    label: riskLevelLabel(r, bi),
                  }))}
                  data-testid="recipe-form-risk"
                />
              </div>
            </Col>
            <Col xs={24} md={8}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('所属项目（可选）', 'Project (optional)')}
                </span>
                <Select<string>
                  allowClear
                  value={recipeFormProjectId ?? undefined}
                  onChange={(val) => setRecipeFormProjectId(val ?? null)}
                  placeholder={bi('全局可见', 'Global')}
                  options={projects.map((p) => ({ value: p.id, label: p.name }))}
                />
              </div>
            </Col>
            <Col xs={24}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('描述', 'Description')}
                </span>
                <TextArea
                  rows={2}
                  value={recipeFormDesc}
                  onChange={(e) => setRecipeFormDesc(e.target.value)}
                  data-testid="recipe-form-desc"
                />
              </div>
            </Col>
          </Row>

          {/* Params Schema Builder */}
          <div className="acf-ar-panel-head">
            <Text strong>{bi('参数定义 (paramsSchema)', 'Parameter Schema')}</Text>
            <Button
              size="small"
              icon={<PlusOutlined />}
              onClick={() =>
                setRecipeParamRows((prev) => [
                  ...prev,
                  {
                    uid: nextDraftUid('param'),
                    key: '',
                    label: '',
                    type: 'string',
                    required: true,
                    defaultValue: '',
                    optionsText: '',
                    placeholder: '',
                    description: '',
                  },
                ])
              }
            >
              {bi('添加参数', 'Add Param')}
            </Button>
          </div>
          {recipeParamRows.map((row, idx) => (
            <div key={row.uid} className="acf-ar-builder-row">
              <div className="acf-ar-builder-grid">
                <Input
                  size="small"
                  placeholder="key"
                  value={row.key}
                  onChange={(e) =>
                    setRecipeParamRows((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, key: e.target.value } : item,
                      ),
                    )
                  }
                />
                <Input
                  size="small"
                  placeholder={bi('展示标签', 'Label')}
                  value={row.label}
                  onChange={(e) =>
                    setRecipeParamRows((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, label: e.target.value } : item,
                      ),
                    )
                  }
                />
                <Select<SopRecipeParamType>
                  size="small"
                  value={row.type}
                  onChange={(val) =>
                    setRecipeParamRows((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, type: val } : item,
                      ),
                    )
                  }
                  options={SOP_RECIPE_PARAM_TYPES.map((t) => ({
                    value: t,
                    label: t,
                  }))}
                />
                <Input
                  size="small"
                  placeholder={bi('默认值', 'Default value')}
                  value={row.defaultValue}
                  onChange={(e) =>
                    setRecipeParamRows((prev) =>
                      prev.map((item, i) =>
                        i === idx
                          ? { ...item, defaultValue: e.target.value }
                          : item,
                      ),
                    )
                  }
                />
              </div>
              <Space wrap size={8} style={{ justifyContent: 'space-between' }}>
                <Space size={8}>
                  <Switch
                    size="small"
                    checked={row.required}
                    onChange={(checked) =>
                      setRecipeParamRows((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, required: checked } : item,
                        ),
                      )
                    }
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi('必填', 'Required')}
                  </Text>
                  {row.type === 'enum' || row.type === 'env' ? (
                    <Input
                      size="small"
                      style={{ width: 220 }}
                      placeholder={bi('选项 (逗号分隔)', 'Options (comma-separated)')}
                      value={row.optionsText}
                      onChange={(e) =>
                        setRecipeParamRows((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, optionsText: e.target.value }
                              : item,
                          ),
                        )
                      }
                    />
                  ) : null}
                </Space>
                <Button
                  size="small"
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  onClick={() =>
                    setRecipeParamRows((prev) => prev.filter((_, i) => i !== idx))
                  }
                >
                  {bi('移除', 'Remove')}
                </Button>
              </Space>
            </div>
          ))}

          {/* Pipeline Steps Builder */}
          <div className="acf-ar-panel-head">
            <Text strong>{bi('流水线步骤 (steps) *', 'Pipeline Steps *')}</Text>
            <Button
              size="small"
              icon={<PlusOutlined />}
              onClick={() =>
                setRecipeStepRows((prev) => [
                  ...prev,
                  {
                    uid: nextDraftUid('step'),
                    stepKey: `step_${prev.length + 1}`,
                    kind: 'sop_step',
                    title: '',
                    instruction: '',
                    targetRef: '',
                    riskLevel: 'low',
                    requiresApproval: false,
                    estimatedDurationSec: 60,
                    onFailure: 'abort',
                    dependsOnText: '',
                  },
                ])
              }
            >
              {bi('添加步骤', 'Add Step')}
            </Button>
          </div>
          {recipeStepRows.map((row, idx) => (
            <div key={row.uid} className="acf-ar-builder-row">
              <div className="acf-ar-builder-grid">
                <Input
                  size="small"
                  placeholder="stepKey"
                  value={row.stepKey}
                  onChange={(e) =>
                    setRecipeStepRows((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, stepKey: e.target.value } : item,
                      ),
                    )
                  }
                />
                <Select<SopRecipeStepKind>
                  size="small"
                  value={row.kind}
                  onChange={(val) =>
                    setRecipeStepRows((prev) =>
                      prev.map((item, i) =>
                        i === idx
                          ? {
                              ...item,
                              kind: val,
                              requiresApproval:
                                val === 'approval_gate'
                                  ? true
                                  : item.requiresApproval,
                            }
                          : item,
                      ),
                    )
                  }
                  options={SOP_RECIPE_STEP_KINDS.map((k) => ({
                    value: k,
                    label: stepKindLabel(k, bi),
                  }))}
                />
                <Select<SopRecipeRiskLevel>
                  size="small"
                  value={row.riskLevel}
                  onChange={(val) =>
                    setRecipeStepRows((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, riskLevel: val } : item,
                      ),
                    )
                  }
                  options={SOP_RECIPE_RISK_LEVELS.map((r) => ({
                    value: r,
                    label: riskLevelLabel(r, bi),
                  }))}
                />
                <Select<SopRecipeStepFailurePolicy>
                  size="small"
                  value={row.onFailure}
                  onChange={(val) =>
                    setRecipeStepRows((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, onFailure: val } : item,
                      ),
                    )
                  }
                  options={SOP_RECIPE_FAILURE_POLICIES.map((p) => ({
                    value: p,
                    label: failurePolicyLabel(p, bi),
                  }))}
                />
              </div>
              <Input
                size="small"
                placeholder={bi('步骤标题', 'Step title')}
                value={row.title}
                onChange={(e) =>
                  setRecipeStepRows((prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, title: e.target.value } : item,
                    ),
                  )
                }
              />
              <TextArea
                rows={2}
                placeholder={bi('执行指令（支持 {{paramKey}}）', 'Instruction (supports {{paramKey}})')}
                value={row.instruction}
                onChange={(e) =>
                  setRecipeStepRows((prev) =>
                    prev.map((item, i) =>
                      i === idx
                        ? { ...item, instruction: e.target.value }
                        : item,
                    ),
                  )
                }
              />
              <Space wrap size={8} style={{ justifyContent: 'space-between' }}>
                <Space wrap size={8}>
                  <Switch
                    size="small"
                    checked={row.requiresApproval}
                    onChange={(checked) =>
                      setRecipeStepRows((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, requiresApproval: checked }
                            : item,
                        ),
                      )
                    }
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi('需审批', 'Approval')}
                  </Text>
                  <Input
                    size="small"
                    style={{ width: 160 }}
                    placeholder={bi('前置依赖 stepKey', 'dependsOn keys')}
                    value={row.dependsOnText}
                    onChange={(e) =>
                      setRecipeStepRows((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, dependsOnText: e.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                  <InputNumber
                    size="small"
                    min={1}
                    max={86400}
                    value={row.estimatedDurationSec}
                    onChange={(val) =>
                      setRecipeStepRows((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, estimatedDurationSec: Number(val) || 60 }
                            : item,
                        ),
                      )
                    }
                    suffix="s"
                  />
                </Space>
                <Button
                  size="small"
                  danger
                  type="text"
                  disabled={recipeStepRows.length <= 1}
                  icon={<DeleteOutlined />}
                  onClick={() =>
                    setRecipeStepRows((prev) => prev.filter((_, i) => i !== idx))
                  }
                >
                  {bi('移除', 'Remove')}
                </Button>
              </Space>
            </div>
          ))}
        </div>
      </Modal>

      {/* ── Create / Edit Event Rule Modal (Tab 2, ADMIN-gated) ──────────── */}
      <Modal
        open={ruleModalOpen}
        onCancel={() => setRuleModalOpen(false)}
        onOk={() => void handleSubmitRuleModal()}
        confirmLoading={ruleSubmitting}
        destroyOnHidden
        width={760}
        data-testid="automation-rule-modal"
        title={
          editingRule
            ? bi('编辑声明式事件规则', 'Edit Declarative Event Rule')
            : bi('新建声明式事件规则', 'Create Declarative Event Rule')
        }
        okText={editingRule ? bi('保存修改', 'Save Changes') : bi('创建规则', 'Create Rule')}
        cancelText={bi('取消', 'Cancel')}
      >
        <div className="acf-ar-drawer-stack">
          {!editingRule ? (
            <Alert
              type={ruleEnabled ? 'warning' : 'info'}
              showIcon
              data-testid="rule-safe-default-alert"
              title={
                ruleEnabled
                  ? bi(
                      '注意：您已开启立即启用，请确认冷却与小时上限参数合理。',
                      'Caution: Immediate activation enabled. Verify cooldown and hourly rate-cap settings.',
                    )
                  : bi(
                      '安全默认：新规则默认处于停用状态 (enabled: false)，建议先通过零写入模拟器验证后再启用。',
                      'Safe default: New rules start disabled (enabled: false). Verify with the zero-write simulator before enabling.',
                    )
              }
            />
          ) : null}

          <Row gutter={[12, 12]}>
            <Col xs={24} md={14}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('规则名称 *', 'Rule Name *')}
                </span>
                <Input
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder={bi(
                    '生产异常自动开启作战室',
                    'Open War Room on Prod Error Spike',
                  )}
                  data-testid="rule-form-name"
                />
              </div>
            </Col>
            <Col xs={24} md={10}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('启用状态 (默认停用)', 'Enabled State (default off)')}
                </span>
                <Space size={8} style={{ paddingTop: 4 }}>
                  <Switch
                    checked={ruleEnabled}
                    onChange={(checked) => setRuleEnabled(checked)}
                    data-testid="rule-form-enabled"
                  />
                  <Text type="secondary">
                    {ruleEnabled
                      ? bi('已启用', 'Enabled')
                      : bi('安全停用草稿', 'Disabled Draft')}
                  </Text>
                </Space>
              </div>
            </Col>
            <Col xs={24} md={10}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('事件源 *', 'Event Source *')}
                </span>
                <Select<AutomationEventSource>
                  value={ruleEventSource}
                  onChange={(val) => setRuleEventSource(val)}
                  options={AUTOMATION_EVENT_SOURCES.map((src) => ({
                    value: src,
                    label: eventSourceLabel(src, bi),
                  }))}
                  data-testid="rule-form-event-source"
                />
              </div>
            </Col>
            <Col xs={24} md={14}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('事件 Glob 匹配模式 *', 'Event Glob Pattern *')}
                </span>
                <Input
                  value={ruleEventPattern}
                  onChange={(e) => setRuleEventPattern(e.target.value)}
                  placeholder="prod.deploy.*"
                  data-testid="rule-form-event-pattern"
                />
              </div>
            </Col>
            <Col xs={24} md={12}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('所属项目（可选）', 'Project Scope (optional)')}
                </span>
                <Select<string>
                  allowClear
                  value={ruleProjectId ?? undefined}
                  onChange={(val) => setRuleProjectId(val ?? null)}
                  placeholder={bi('全局规则', 'Global Rule')}
                  options={projects.map((p) => ({ value: p.id, label: p.name }))}
                />
              </div>
            </Col>
            <Col xs={24} md={12}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('触发动作类型 *', 'Action Kind *')}
                </span>
                <Select<AutomationActionKind>
                  value={ruleActionKind}
                  onChange={handleRuleActionKindChange}
                  options={AUTOMATION_ACTION_KINDS.map((kind) => ({
                    value: kind,
                    label: actionKindLabel(kind, bi),
                  }))}
                  data-testid="rule-form-action-kind"
                />
              </div>
            </Col>
            <Col xs={24}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('规则说明', 'Description')}
                </span>
                <Input
                  value={ruleDescription}
                  onChange={(e) => setRuleDescription(e.target.value)}
                  data-testid="rule-form-description"
                />
              </div>
            </Col>
          </Row>

          {/* Condition Predicates Builder */}
          <div className="acf-ar-panel-head">
            <Text strong>
              {bi('字段条件谓词 (conditions, 最多 12 条)', 'Field Predicates (max 12)')}
            </Text>
            <Button
              size="small"
              icon={<PlusOutlined />}
              disabled={ruleConditions.length >= 12}
              onClick={() =>
                setRuleConditions((prev) => [
                  ...prev,
                  {
                    uid: nextDraftUid('cond'),
                    field: '',
                    op: 'eq',
                    valueText: '',
                  },
                ])
              }
              data-testid="rule-add-condition-btn"
            >
              {bi('添加条件', 'Add Predicate')}
            </Button>
          </div>
          {ruleConditions.map((cond, idx) => (
            <div key={cond.uid} className="acf-ar-builder-row">
              <Row gutter={[8, 8]} align="middle">
                <Col xs={24} md={8}>
                  <Input
                    size="small"
                    placeholder="payload.severity / errorRate"
                    value={cond.field}
                    onChange={(e) =>
                      setRuleConditions((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, field: e.target.value } : item,
                        ),
                      )
                    }
                    data-testid={`rule-cond-field-${idx}`}
                  />
                </Col>
                <Col xs={12} md={6}>
                  <Select<AutomationConditionOp>
                    size="small"
                    style={{ width: '100%' }}
                    value={cond.op}
                    onChange={(val) =>
                      setRuleConditions((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, op: val } : item,
                        ),
                      )
                    }
                    options={AUTOMATION_CONDITION_OPS.map((op) => ({
                      value: op,
                      label: conditionOpLabel(op, bi),
                    }))}
                    data-testid={`rule-cond-op-${idx}`}
                  />
                </Col>
                <Col xs={12} md={8}>
                  <Input
                    size="small"
                    placeholder={
                      cond.op === 'in'
                        ? bi('逗号分隔列表', 'comma-separated values')
                        : bi('期望值', 'expected value')
                    }
                    value={cond.valueText}
                    onChange={(e) =>
                      setRuleConditions((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, valueText: e.target.value }
                            : item,
                        ),
                      )
                    }
                    data-testid={`rule-cond-value-${idx}`}
                  />
                </Col>
                <Col xs={24} md={2} style={{ textAlign: 'right' }}>
                  <Button
                    size="small"
                    danger
                    type="text"
                    icon={<DeleteOutlined />}
                    onClick={() =>
                      setRuleConditions((prev) =>
                        prev.filter((_, i) => i !== idx),
                      )
                    }
                  />
                </Col>
              </Row>
            </div>
          ))}

          {/* Action Config JSON */}
          <div className="acf-ar-field-stack">
            <div className="acf-ar-panel-head">
              <span className="acf-ar-field-label">
                {bi('动作配置 JSON (actionConfig)', 'Action Config JSON')}
              </span>
              {ruleActionKind === 'open_war_room' ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  severity: {WAR_ROOM_SEVERITIES.join(' | ')}
                </Text>
              ) : null}
            </div>
            <TextArea
              rows={4}
              value={ruleActionConfigJson}
              onChange={(e) => setRuleActionConfigJson(e.target.value)}
              style={{ fontFamily: 'var(--acf-font-family-mono)' }}
              data-testid="rule-form-action-config"
            />
          </div>

          {/* Alert-storm safeguards */}
          <Row gutter={[12, 12]}>
            <Col xs={24} md={10}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('去重键模板 (dedupKeyTemplate)', 'Dedup Key Template')}
                </span>
                <Input
                  value={ruleDedupTemplate}
                  onChange={(e) => setRuleDedupTemplate(e.target.value)}
                  placeholder="{{eventKey}}:{{payload.service}}"
                  data-testid="rule-form-dedup-template"
                />
              </div>
            </Col>
            <Col xs={12} md={7}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('冷却秒数 (0-86400)', 'Cooldown Seconds (0-86400)')}
                </span>
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  max={86400}
                  value={ruleCooldownSec}
                  onChange={(val) => setRuleCooldownSec(Number(val) || 0)}
                  data-testid="rule-form-cooldown"
                />
              </div>
            </Col>
            <Col xs={12} md={7}>
              <div className="acf-ar-field-stack">
                <span className="acf-ar-field-label">
                  {bi('每小时触发上限 (1-3600)', 'Max Fires / Hour (1-3600)')}
                </span>
                <InputNumber
                  style={{ width: '100%' }}
                  min={1}
                  max={3600}
                  value={ruleMaxFiresPerHour}
                  onChange={(val) => setRuleMaxFiresPerHour(Number(val) || 1)}
                  data-testid="rule-form-max-fires"
                />
              </div>
            </Col>
          </Row>
        </div>
      </Modal>

      {/* ── Rule Detail & Recent Evaluations Drawer (Tab 2) ──────────────── */}
      <Drawer
        open={Boolean(detailRuleId)}
        onClose={handleCloseRuleDetail}
        size="large"
        destroyOnHidden
        data-testid="rule-evaluations-drawer"
        title={
          ruleDetail
            ? `${ruleDetail.name} — ${bi('近期评估审计', 'Recent Evaluations')}`
            : bi('规则评估详情', 'Rule Evaluation Details')
        }
      >
        {ruleDetailError ? (
          <StateError
            error={ruleDetailError}
            onRetry={() => {
              if (detailRuleId) void handleOpenRuleDetail(detailRuleId);
            }}
          />
        ) : ruleDetailLoading ? (
          <div style={{ textAlign: 'center', padding: 40 }}>
            <Spin />
          </div>
        ) : ruleDetail ? (
          <div className="acf-ar-drawer-stack">
            <div className="acf-ar-meta-grid">
              <div className="acf-ar-kv">
                <span className="acf-ar-kv-label">
                  {bi('事件源', 'Event Source')}
                </span>
                <span className="acf-ar-kv-value">
                  <Tag color={eventSourceTagColor(ruleDetail.eventSource)}>
                    {eventSourceLabel(ruleDetail.eventSource, bi)}
                  </Tag>
                </span>
              </div>
              <div className="acf-ar-kv">
                <span className="acf-ar-kv-label">
                  {bi('Glob 模式', 'Glob Pattern')}
                </span>
                <span className="acf-ar-kv-value">
                  <span className="acf-ar-mono-chip">
                    {ruleDetail.eventPattern}
                  </span>
                </span>
              </div>
              <div className="acf-ar-kv">
                <span className="acf-ar-kv-label">
                  {bi('冷却 / 小时上限', 'Cooldown / Hourly Cap')}
                </span>
                <span className="acf-ar-kv-value">
                  {ruleDetail.cooldownSeconds}s / {ruleDetail.maxFiresPerHour}
                </span>
              </div>
              <div className="acf-ar-kv">
                <span className="acf-ar-kv-label">
                  {bi('更新时间', 'Updated At')}
                </span>
                <span className="acf-ar-kv-value">
                  {formatDateTime(ruleDetail.updatedAt)}
                </span>
              </div>
            </div>

            <Table<AutomationRuleEvaluationView>
              rowKey="id"
              size="small"
              columns={evaluationColumns}
              dataSource={ruleDetail.recentEvaluations ?? []}
              pagination={{ pageSize: 10, hideOnSinglePage: true }}
              locale={{
                emptyText: bi('暂无历史评估记录', 'No evaluation records yet'),
              }}
            />
          </div>
        ) : null}
      </Drawer>
    </PageCanvas>
  );
}

export default AutomationRecipesAndRulesPage;
