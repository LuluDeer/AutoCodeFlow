/**
 * Operational Pipeline Recipes (BE-5 `/api/sop-recipes/*`) and
 * Declarative Event-Rule Automations (BE-6 `/api/automation-rules/*`)
 * types, constants, labels, and pure helpers.
 *
 * All interface and type declarations live here and are re-exported strictly
 * via `export type` from `apps/admin-web/src/api/automationRules.ts` so
 * `scripts/check-web-type-drift.mjs` stays at 0.
 */

export type BiFn = (zh: string, en: string) => string;

export type AutomationRulesTabKey = 'recipes' | 'rules';

export interface ProjectOption {
  id: string;
  name: string;
}

// ── BE-5: Operational Pipeline Recipes (`/api/sop-recipes`) ──────────────────

export const SOP_RECIPE_CATEGORIES = [
  'sre_incident',
  'release_ops',
  'security_audit',
  'data_pipeline',
  'cost_ops',
  'custom',
] as const;
export type SopRecipeCategory = (typeof SOP_RECIPE_CATEGORIES)[number];

export type RecipeCategoryFilterKey = 'all' | SopRecipeCategory;

export const RECIPE_CATEGORY_PILL_KEYS: readonly RecipeCategoryFilterKey[] = [
  'all',
  ...SOP_RECIPE_CATEGORIES,
] as const;

export const SOP_RECIPE_RISK_LEVELS = [
  'low',
  'medium',
  'high',
  'critical',
] as const;
export type SopRecipeRiskLevel = (typeof SOP_RECIPE_RISK_LEVELS)[number];

export const SOP_RECIPE_PARAM_TYPES = [
  'string',
  'number',
  'boolean',
  'enum',
  'env',
] as const;
export type SopRecipeParamType = (typeof SOP_RECIPE_PARAM_TYPES)[number];

export const DEFAULT_ENV_OPTIONS = [
  'dev',
  'staging',
  'prod',
  'production',
  'qa',
  'uat',
  'sandbox',
] as const;

export const SOP_RECIPE_STEP_KINDS = [
  'sop_step',
  'kb_query',
  'employee_consult',
  'webhook_notify',
  'approval_gate',
] as const;
export type SopRecipeStepKind = (typeof SOP_RECIPE_STEP_KINDS)[number];

export const SOP_RECIPE_FAILURE_POLICIES = [
  'abort',
  'continue',
  'escalate',
] as const;
export type SopRecipeStepFailurePolicy =
  (typeof SOP_RECIPE_FAILURE_POLICIES)[number];

export const SOP_RECIPE_SOURCES = ['builtin', 'custom'] as const;
export type SopRecipeSource = (typeof SOP_RECIPE_SOURCES)[number];

export interface SopRecipeParamSchema {
  key: string;
  label: string;
  type: SopRecipeParamType;
  required: boolean;
  defaultValue?: string | number | boolean | null;
  options?: string[];
  min?: number;
  max?: number;
  maxLength?: number;
  placeholder?: string;
  description?: string;
}

export interface SopRecipeStepSpec {
  stepKey: string;
  order: number;
  kind: SopRecipeStepKind;
  title: string;
  instruction: string;
  targetRef: string | null;
  riskLevel: SopRecipeRiskLevel;
  requiresApproval: boolean;
  estimatedDurationSec: number;
  onFailure: SopRecipeStepFailurePolicy;
  dependsOn: string[];
}

export interface SopRecipeView {
  id: string;
  slug: string;
  name: string;
  category: SopRecipeCategory;
  description: string;
  version: number;
  projectId: string | null;
  paramsSchema: SopRecipeParamSchema[];
  steps: SopRecipeStepSpec[];
  defaultRiskLevel: SopRecipeRiskLevel;
  isBuiltin: boolean;
  source: SopRecipeSource;
  usageCount: number;
  stepCount: number;
  paramCount: number;
  hasApprovalGate: boolean;
  estimatedDurationSec: number;
  createdBy: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ListSopRecipesQuery {
  category?: SopRecipeCategory;
  projectId?: string;
  q?: string;
  source?: SopRecipeSource;
}

export interface SopRecipeListResponse {
  items: SopRecipeView[];
  total: number;
  categories: SopRecipeCategory[];
  builtinCount: number;
  customCount: number;
}

export interface CreateSopRecipePayload {
  slug: string;
  name: string;
  category: SopRecipeCategory;
  description?: string;
  projectId?: string | null;
  paramsSchema?: SopRecipeParamSchema[];
  steps: SopRecipeStepSpec[];
  defaultRiskLevel?: SopRecipeRiskLevel;
}

export interface UpdateSopRecipePayload {
  name?: string;
  category?: SopRecipeCategory;
  description?: string;
  projectId?: string | null;
  paramsSchema?: SopRecipeParamSchema[];
  steps?: SopRecipeStepSpec[];
  defaultRiskLevel?: SopRecipeRiskLevel;
}

export interface DeleteSopRecipeResponse {
  deleted: true;
  id: string;
  slug: string;
}

export interface DryRunSopRecipePayload {
  params?: Record<string, string | number | boolean | null>;
  titleOverride?: string;
  slugPrefix?: string;
}

export interface SopRecipeRenderedStep extends SopRecipeStepSpec {
  referencedParams: string[];
}

export interface SopRecipeValidationIssue {
  code: string;
  paramKey?: string;
  stepKey?: string;
  message: string;
}

export interface SopRecipeStepGraphNode {
  stepKey: string;
  order: number;
  kind: SopRecipeStepKind;
  title: string;
  riskLevel: SopRecipeRiskLevel;
  requiresApproval: boolean;
  estimatedDurationSec: number;
}

export interface SopRecipeStepGraphEdge {
  from: string;
  to: string;
}

export interface SopRecipeStepGraph {
  nodes: SopRecipeStepGraphNode[];
  edges: SopRecipeStepGraphEdge[];
}

export interface SopRecipeDraftPreview {
  slug: string;
  title: string;
  frontMatterYaml: string;
  bodyMarkdown: string;
}

export interface DryRunSopRecipeResponse {
  valid: boolean;
  recipeId: string;
  recipeSlug: string;
  recipeName: string;
  recipeVersion: number;
  isBuiltin: boolean;
  effectiveRiskLevel: SopRecipeRiskLevel;
  requiresApprovalGate: boolean;
  hasExplicitApprovalGate: boolean;
  approvalGateMissing: boolean;
  highRiskStepKeys: string[];
  resolvedParams: Record<string, string | number | boolean>;
  errors: SopRecipeValidationIssue[];
  warnings: SopRecipeValidationIssue[];
  renderedTitle: string;
  suggestedSlug: string;
  renderedSteps: SopRecipeRenderedStep[];
  stepGraph: SopRecipeStepGraph;
  estimatedDurationSec: number;
  payloadSha256: string;
  draftPreview: SopRecipeDraftPreview;
}

export interface InstantiateSopRecipeDraftPayload {
  params?: Record<string, string | number | boolean | null>;
  titleOverride?: string;
  slugOverride?: string;
  applicationId?: string | null;
  trackUsage?: boolean;
}

export interface SopRecipeMaterializedDraft extends SopRecipeDraftPreview {
  applicationId: string | null;
}

export interface InstantiateSopRecipeDraftResponse {
  recipeId: string;
  recipeSlug: string;
  recipeName: string;
  recipeVersion: number;
  isBuiltin: boolean;
  usageCount: number;
  usageCountIncremented: boolean;
  effectiveRiskLevel: SopRecipeRiskLevel;
  requiresApprovalGate: boolean;
  hasExplicitApprovalGate: boolean;
  approvalGateMissing: boolean;
  highRiskStepKeys: string[];
  resolvedParams: Record<string, string | number | boolean>;
  warnings: SopRecipeValidationIssue[];
  renderedTitle: string;
  renderedSteps: SopRecipeRenderedStep[];
  estimatedDurationSec: number;
  payloadSha256: string;
  sopDraft: SopRecipeMaterializedDraft;
}

// ── BE-6: Declarative Event-Rule Automations (`/api/automation-rules`) ───────

export const AUTOMATION_EVENT_SOURCES = [
  'task_failed',
  'sop_failed',
  'topic_event',
  'webhook_inbound',
  'email_inbound',
  'quota_alert',
  'drift_detected',
] as const;
export type AutomationEventSource = (typeof AUTOMATION_EVENT_SOURCES)[number];

export const AUTOMATION_CONDITION_OPS = [
  'eq',
  'neq',
  'contains',
  'starts_with',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
] as const;
export type AutomationConditionOp = (typeof AUTOMATION_CONDITION_OPS)[number];

export const AUTOMATION_ACTION_KINDS = [
  'trigger_sop',
  'wake_employee',
  'open_war_room',
  'emit_topic',
  'send_briefing',
] as const;
export type AutomationActionKind = (typeof AUTOMATION_ACTION_KINDS)[number];

export const AUTOMATION_EVALUATION_OUTCOMES = [
  'matched_fired',
  'suppressed_cooldown',
  'suppressed_rate_cap',
  'suppressed_dedup',
  'not_matched',
] as const;
export type AutomationEvaluationOutcome =
  (typeof AUTOMATION_EVALUATION_OUTCOMES)[number];

export const WAR_ROOM_SEVERITIES = [
  'sev1',
  'sev2',
  'sev3',
  'sev4',
  'critical',
  'high',
  'medium',
  'low',
] as const;

export type ConditionScalar = string | number | boolean;

export interface AutomationCondition {
  field: string;
  op: AutomationConditionOp;
  value: ConditionScalar | ConditionScalar[];
}

export interface AutomationEventRuleView {
  id: string;
  name: string;
  description: string | null;
  projectId: string | null;
  enabled: boolean;
  eventSource: AutomationEventSource;
  eventPattern: string;
  conditions: AutomationCondition[];
  actionKind: AutomationActionKind;
  actionConfig: Record<string, unknown>;
  dedupKeyTemplate: string | null;
  cooldownSeconds: number;
  maxFiresPerHour: number;
  firesLastHour: number;
  suppressedCount: number;
  lastFiredAt: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListAutomationRulesQuery {
  projectId?: string;
  eventSource?: AutomationEventSource;
  actionKind?: AutomationActionKind;
  enabled?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface AutomationRuleListResponse {
  items: AutomationEventRuleView[];
  total: number;
}

export interface AutomationRuleEvaluationView {
  id: string;
  ruleId: string;
  eventSource: AutomationEventSource;
  eventKey: string;
  dedupFingerprint: string;
  outcome: AutomationEvaluationOutcome;
  reason: string | null;
  createdAt: string;
}

export interface AutomationRuleDetailView extends AutomationEventRuleView {
  recentEvaluations: AutomationRuleEvaluationView[];
}

export interface CreateAutomationRulePayload {
  name: string;
  description?: string | null;
  projectId?: string | null;
  enabled?: boolean;
  eventSource: AutomationEventSource;
  eventPattern: string;
  conditions?: AutomationCondition[];
  actionKind: AutomationActionKind;
  actionConfig?: Record<string, unknown>;
  dedupKeyTemplate?: string | null;
  cooldownSeconds?: number;
  maxFiresPerHour?: number;
}

export interface UpdateAutomationRulePayload {
  name?: string;
  description?: string | null;
  projectId?: string | null;
  enabled?: boolean;
  eventSource?: AutomationEventSource;
  eventPattern?: string;
  conditions?: AutomationCondition[];
  actionKind?: AutomationActionKind;
  actionConfig?: Record<string, unknown>;
  dedupKeyTemplate?: string | null;
  cooldownSeconds?: number;
  maxFiresPerHour?: number;
}

export interface DeleteAutomationRuleResponse {
  deleted: true;
  id: string;
}

export interface SimulateAutomationRulesPayload {
  ruleId?: string;
  projectId?: string;
  eventSource: AutomationEventSource;
  eventKey: string;
  payload?: Record<string, unknown>;
  recentFireTimestamps?: Array<string | number>;
  recentDedupKeys?: string[];
}

export interface AutomationConditionTrace {
  field: string;
  op: AutomationConditionOp;
  expected: ConditionScalar | ConditionScalar[];
  actual: ConditionScalar | null;
  passed: boolean;
}

export interface AutomationSuppressionSummary {
  dedupHit: boolean;
  cooldownActive: boolean;
  cooldownSeconds: number;
  cooldownRemainingSeconds: number;
  rateCapHit: boolean;
  firesInLastHour: number;
  maxFiresPerHour: number;
}

export interface SimulateAutomationRuleResult {
  ruleId: string;
  ruleName: string;
  enabled: boolean;
  eventSource: AutomationEventSource;
  eventPattern: string;
  actionKind: AutomationActionKind;
  sourceMatched: boolean;
  patternMatched: boolean;
  conditionsMatched: boolean;
  conditionTraces: AutomationConditionTrace[];
  outcome: AutomationEvaluationOutcome;
  wouldFire: boolean;
  reason: string;
  dedupKey: string;
  dedupFingerprint: string;
  suppression: AutomationSuppressionSummary;
}

export interface SimulateAutomationRulesResponse {
  eventSource: AutomationEventSource;
  eventKey: string;
  simulatedAt: string;
  evaluatedCount: number;
  matchedCount: number;
  wouldFireCount: number;
  firedCount: number;
  suppressedCount: number;
  notMatchedCount: number;
  results: SimulateAutomationRuleResult[];
}

// ── Labels & Visual Helpers ──────────────────────────────────────────────────

export function shortSha256(sha: string | null | undefined): string {
  if (!sha) return '—';
  const trimmed = sha.trim();
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 12)}…${trimmed.slice(-4)}`;
}

export function recipeCategoryLabel(
  category: RecipeCategoryFilterKey,
  bi: BiFn,
): string {
  switch (category) {
    case 'all':
      return bi('全部类别', 'All Categories');
    case 'sre_incident':
      return bi('SRE 故障应急', 'SRE Incident');
    case 'release_ops':
      return bi('发布运维', 'Release Ops');
    case 'security_audit':
      return bi('安全巡检', 'Security Audit');
    case 'data_pipeline':
      return bi('数据流水线', 'Data Pipeline');
    case 'cost_ops':
      return bi('成本治理', 'Cost Ops');
    case 'custom':
      return bi('自定义配方', 'Custom');
  }
}

export function recipeCategoryTagColor(category: SopRecipeCategory): string {
  switch (category) {
    case 'sre_incident':
      return 'volcano';
    case 'release_ops':
      return 'blue';
    case 'security_audit':
      return 'purple';
    case 'data_pipeline':
      return 'cyan';
    case 'cost_ops':
      return 'gold';
    case 'custom':
      return 'geekblue';
  }
}

export function riskLevelLabel(risk: SopRecipeRiskLevel, bi: BiFn): string {
  switch (risk) {
    case 'low':
      return bi('低风险', 'Low Risk');
    case 'medium':
      return bi('中风险', 'Medium Risk');
    case 'high':
      return bi('高风险', 'High Risk');
    case 'critical':
      return bi('严重风险', 'Critical Risk');
  }
}

export function riskLevelTagColor(risk: SopRecipeRiskLevel): string {
  switch (risk) {
    case 'low':
      return 'success';
    case 'medium':
      return 'warning';
    case 'high':
      return 'volcano';
    case 'critical':
      return 'error';
  }
}

export function stepKindLabel(kind: SopRecipeStepKind, bi: BiFn): string {
  switch (kind) {
    case 'sop_step':
      return bi('SOP 执行步', 'SOP Step');
    case 'kb_query':
      return bi('知识库检索', 'KB Query');
    case 'employee_consult':
      return bi('员工会诊', 'Employee Consult');
    case 'webhook_notify':
      return bi('Webhook 通知', 'Webhook Notify');
    case 'approval_gate':
      return bi('人工审批闸门', 'Approval Gate');
  }
}

export function stepKindTagColor(kind: SopRecipeStepKind): string {
  switch (kind) {
    case 'sop_step':
      return 'blue';
    case 'kb_query':
      return 'cyan';
    case 'employee_consult':
      return 'purple';
    case 'webhook_notify':
      return 'geekblue';
    case 'approval_gate':
      return 'gold';
  }
}

export function failurePolicyLabel(
  policy: SopRecipeStepFailurePolicy,
  bi: BiFn,
): string {
  switch (policy) {
    case 'abort':
      return bi('失败中止', 'Abort');
    case 'continue':
      return bi('继续下一步', 'Continue');
    case 'escalate':
      return bi('升级告警', 'Escalate');
  }
}

export function eventSourceLabel(
  source: AutomationEventSource,
  bi: BiFn,
): string {
  switch (source) {
    case 'task_failed':
      return bi('任务失败', 'Task Failed');
    case 'sop_failed':
      return bi('SOP 失败', 'SOP Failed');
    case 'topic_event':
      return bi('主题总线事件', 'Topic Event');
    case 'webhook_inbound':
      return bi('Webhook 入站', 'Inbound Webhook');
    case 'email_inbound':
      return bi('邮件入站', 'Inbound Email');
    case 'quota_alert':
      return bi('配额告警', 'Quota Alert');
    case 'drift_detected':
      return bi('配置漂移', 'Drift Detected');
  }
}

export function eventSourceTagColor(source: AutomationEventSource): string {
  switch (source) {
    case 'task_failed':
    case 'sop_failed':
      return 'error';
    case 'topic_event':
      return 'blue';
    case 'webhook_inbound':
      return 'cyan';
    case 'email_inbound':
      return 'geekblue';
    case 'quota_alert':
      return 'warning';
    case 'drift_detected':
      return 'purple';
  }
}

export function actionKindLabel(kind: AutomationActionKind, bi: BiFn): string {
  switch (kind) {
    case 'trigger_sop':
      return bi('触发 SOP', 'Trigger SOP');
    case 'wake_employee':
      return bi('唤醒数字员工', 'Wake Employee');
    case 'open_war_room':
      return bi('开启作战室', 'Open War Room');
    case 'emit_topic':
      return bi('发布主题事件', 'Emit Topic');
    case 'send_briefing':
      return bi('发送简报', 'Send Briefing');
  }
}

export function actionKindTagColor(kind: AutomationActionKind): string {
  switch (kind) {
    case 'trigger_sop':
      return 'blue';
    case 'wake_employee':
      return 'purple';
    case 'open_war_room':
      return 'volcano';
    case 'emit_topic':
      return 'cyan';
    case 'send_briefing':
      return 'green';
  }
}

export function conditionOpLabel(op: AutomationConditionOp, bi: BiFn): string {
  switch (op) {
    case 'eq':
      return bi('等于 (=)', 'eq (=)');
    case 'neq':
      return bi('不等于 (!=)', 'neq (!=)');
    case 'contains':
      return bi('包含', 'contains');
    case 'starts_with':
      return bi('前缀匹配', 'starts_with');
    case 'gt':
      return bi('大于 (>)', 'gt (>)');
    case 'gte':
      return bi('大于等于 (>=)', 'gte (>=)');
    case 'lt':
      return bi('小于 (<)', 'lt (<)');
    case 'lte':
      return bi('小于等于 (<=)', 'lte (<=)');
    case 'in':
      return bi('属于集合 (in)', 'in');
  }
}

export function evaluationOutcomeLabel(
  outcome: AutomationEvaluationOutcome,
  bi: BiFn,
): string {
  switch (outcome) {
    case 'matched_fired':
      return bi('命中并触发', 'Matched & Fired');
    case 'suppressed_cooldown':
      return bi('冷却期抑制', 'Suppressed (Cooldown)');
    case 'suppressed_rate_cap':
      return bi('小时上限抑制', 'Suppressed (Rate Cap)');
    case 'suppressed_dedup':
      return bi('去重指纹抑制', 'Suppressed (Dedup)');
    case 'not_matched':
      return bi('未命中规则', 'Not Matched');
  }
}

export function evaluationOutcomeTagColor(
  outcome: AutomationEvaluationOutcome,
): string {
  switch (outcome) {
    case 'matched_fired':
      return 'success';
    case 'suppressed_cooldown':
      return 'warning';
    case 'suppressed_rate_cap':
      return 'volcano';
    case 'suppressed_dedup':
      return 'purple';
    case 'not_matched':
      return 'default';
  }
}

export function formatTraceValue(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (Array.isArray(val)) {
    return `[${val.map((item) => String(item)).join(', ')}]`;
  }
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val);
}

export function formatConditionPill(cond: AutomationCondition): string {
  return `${cond.field} ${cond.op} ${formatTraceValue(cond.value)}`;
}

// ── Parameter & Form Pure Helpers ────────────────────────────────────────────

export function buildDefaultRecipeParams(
  recipe: SopRecipeView,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const param of recipe.paramsSchema ?? []) {
    if (param.defaultValue !== undefined && param.defaultValue !== null) {
      out[param.key] = param.defaultValue;
    } else if (param.type === 'boolean') {
      out[param.key] = false;
    } else if (param.type === 'env') {
      const opts =
        param.options && param.options.length > 0
          ? param.options
          : DEFAULT_ENV_OPTIONS;
      out[param.key] = opts[0] ?? 'prod';
    } else if (param.type === 'enum' && param.options && param.options.length > 0) {
      out[param.key] = param.options[0];
    }
  }
  return out;
}

export function normalizeRecipeParams(
  recipe: SopRecipeView,
  raw: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const param of recipe.paramsSchema ?? []) {
    const value = raw[param.key];
    if (value === undefined || value === null) continue;
    if (param.type === 'boolean') {
      out[param.key] = Boolean(value);
    } else if (param.type === 'number') {
      if (typeof value === 'number' && Number.isFinite(value)) {
        out[param.key] = value;
      } else if (String(value).trim() !== '') {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
          out[param.key] = parsed;
        }
      }
    } else {
      const trimmed = String(value).trim();
      if (trimmed.length > 0) {
        out[param.key] = trimmed;
      }
    }
  }
  return out;
}

export function parseJsonObjectInput(
  rawText: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: true, value: {} };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'JSON root must be an object ({ ... }).' };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid JSON syntax.',
    };
  }
}

export function parseConditionValueInput(
  op: AutomationConditionOp,
  raw: string,
): ConditionScalar | ConditionScalar[] {
  const trimmed = raw.trim();
  if (op === 'in') {
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map((token) => coerceScalar(token));
  }
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const n = Number(trimmed);
    if (trimmed !== '' && Number.isFinite(n)) return n;
  }
  return coerceScalar(trimmed);
}

function coerceScalar(token: string): ConditionScalar {
  if (token === 'true') return true;
  if (token === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(token)) {
    const n = Number(token);
    if (Number.isFinite(n)) return n;
  }
  return token;
}

export function formatConditionValueForInput(
  value: ConditionScalar | ConditionScalar[],
): string {
  if (Array.isArray(value)) {
    return value.map((v) => String(v)).join(', ');
  }
  return String(value);
}

export function buildDefaultActionConfig(
  kind: AutomationActionKind,
): Record<string, unknown> {
  switch (kind) {
    case 'trigger_sop':
      return { sopId: '' };
    case 'wake_employee':
      return {
        employeeId: '',
        sessionStrategy: 'reuse_or_steer',
        messageTemplate: 'Investigate {{eventKey}} on {{payload.service}}',
      };
    case 'open_war_room':
      return {
        titleTemplate: 'Incident {{eventKey}} ({{payload.service}})',
        severity: 'sev2',
      };
    case 'emit_topic':
      return {
        topic: 'ops.automation.escalated',
        maxCascadeDepth: 3,
      };
    case 'send_briefing':
      return {
        channel: 'ops-alerts',
        titleTemplate: 'Automation Alert: {{eventKey}}',
        messageTemplate: 'Triggered for {{payload.service}}',
      };
  }
}

export function summarizeActionConfig(
  kind: AutomationActionKind,
  config: Record<string, unknown> | null | undefined,
  bi: BiFn,
): string {
  const cfg = config ?? {};
  switch (kind) {
    case 'trigger_sop':
      return cfg.sopId
        ? `SOP ${String(cfg.sopId).slice(0, 8)}…`
        : bi('未配置 SOP', 'SOP not set');
    case 'wake_employee':
      return cfg.employeeId
        ? `${bi('员工', 'Employee')} ${String(cfg.employeeId).slice(0, 8)}…`
        : bi('未配置员工', 'Employee not set');
    case 'open_war_room':
      return `${String(cfg.severity ?? 'sev2').toUpperCase()} · ${String(cfg.titleTemplate ?? bi('作战室', 'War Room'))}`;
    case 'emit_topic':
      return `topic:${String(cfg.topic ?? '—')}`;
    case 'send_briefing':
      return `${String(cfg.channel ?? 'default')} · ${String(cfg.titleTemplate ?? bi('简报', 'Briefing'))}`;
  }
}

export const SAMPLE_CUSTOM_RECIPE_PARAMS: readonly SopRecipeParamSchema[] = [
  {
    key: 'serviceName',
    label: 'Service Name',
    type: 'string',
    required: true,
    defaultValue: 'checkout-api',
    placeholder: 'checkout-api',
    description: 'Target microservice slug',
  },
  {
    key: 'env',
    label: 'Environment',
    type: 'env',
    required: true,
    defaultValue: 'prod',
    options: ['dev', 'staging', 'prod'],
  },
];

export const SAMPLE_CUSTOM_RECIPE_STEPS: readonly SopRecipeStepSpec[] = [
  {
    stepKey: 'collect_signals',
    order: 1,
    kind: 'kb_query',
    title: 'Gather runbook context for {{serviceName}}',
    instruction:
      'Retrieve recent incident playbooks and SLO baselines for {{serviceName}} in {{env}}.',
    targetRef: 'kb:sre-playbooks',
    riskLevel: 'low',
    requiresApproval: false,
    estimatedDurationSec: 45,
    onFailure: 'continue',
    dependsOn: [],
  },
  {
    stepKey: 'approve_remediation',
    order: 2,
    kind: 'approval_gate',
    title: 'Approve remediation in {{env}}',
    instruction:
      'Obtain on-call lead sign-off before executing stateful remediation on {{serviceName}}.',
    targetRef: null,
    riskLevel: 'high',
    requiresApproval: true,
    estimatedDurationSec: 120,
    onFailure: 'escalate',
    dependsOn: ['collect_signals'],
  },
  {
    stepKey: 'execute_rollback',
    order: 3,
    kind: 'sop_step',
    title: 'Verify canary and rollback {{serviceName}}',
    instruction:
      'Validate error budget recovery and roll back canary deployment in {{env}} if threshold persists.',
    targetRef: null,
    riskLevel: 'high',
    requiresApproval: true,
    estimatedDurationSec: 180,
    onFailure: 'abort',
    dependsOn: ['approve_remediation'],
  },
];
