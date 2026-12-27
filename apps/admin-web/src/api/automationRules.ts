/**
 * Operational Pipeline Recipes (`/api/sop-recipes`) and
 * Declarative Event-Rule Automations (`/api/automation-rules`) API clients.
 *
 * `client` baseURL already includes `/api` and unwraps the standard API envelope.
 * All interface/type declarations live in
 * `pages/automation-rules/automationRulesTypes.ts` and are re-exported strictly
 * via `export type` so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_CONDITION_OPS,
  AUTOMATION_EVALUATION_OUTCOMES,
  AUTOMATION_EVENT_SOURCES,
  DEFAULT_ENV_OPTIONS,
  RECIPE_CATEGORY_PILL_KEYS,
  SAMPLE_CUSTOM_RECIPE_PARAMS,
  SAMPLE_CUSTOM_RECIPE_STEPS,
  SOP_RECIPE_CATEGORIES,
  SOP_RECIPE_FAILURE_POLICIES,
  SOP_RECIPE_PARAM_TYPES,
  SOP_RECIPE_RISK_LEVELS,
  SOP_RECIPE_SOURCES,
  SOP_RECIPE_STEP_KINDS,
  WAR_ROOM_SEVERITIES,
  type AutomationActionKind,
  type AutomationCondition,
  type AutomationConditionOp,
  type AutomationConditionTrace,
  type AutomationEvaluationOutcome,
  type AutomationEventRuleView,
  type AutomationEventSource,
  type AutomationRuleDetailView,
  type AutomationRuleEvaluationView,
  type AutomationRuleListResponse,
  type AutomationRulesTabKey,
  type AutomationSuppressionSummary,
  type BiFn,
  type ConditionScalar,
  type CreateAutomationRulePayload,
  type CreateSopRecipePayload,
  type DeleteAutomationRuleResponse,
  type DeleteSopRecipeResponse,
  type DryRunSopRecipePayload,
  type DryRunSopRecipeResponse,
  type InstantiateSopRecipeDraftPayload,
  type InstantiateSopRecipeDraftResponse,
  type ListAutomationRulesQuery,
  type ListSopRecipesQuery,
  type ProjectOption,
  type RecipeCategoryFilterKey,
  type SimulateAutomationRuleResult,
  type SimulateAutomationRulesPayload,
  type SimulateAutomationRulesResponse,
  type SopRecipeCategory,
  type SopRecipeDraftPreview,
  type SopRecipeListResponse,
  type SopRecipeMaterializedDraft,
  type SopRecipeParamSchema,
  type SopRecipeParamType,
  type SopRecipeRenderedStep,
  type SopRecipeRiskLevel,
  type SopRecipeSource,
  type SopRecipeStepFailurePolicy,
  type SopRecipeStepGraph,
  type SopRecipeStepGraphEdge,
  type SopRecipeStepGraphNode,
  type SopRecipeStepKind,
  type SopRecipeStepSpec,
  type SopRecipeValidationIssue,
  type SopRecipeView,
  type UpdateAutomationRulePayload,
  type UpdateSopRecipePayload,
} from '../pages/automation-rules/automationRulesTypes';

export {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_CONDITION_OPS,
  AUTOMATION_EVALUATION_OUTCOMES,
  AUTOMATION_EVENT_SOURCES,
  DEFAULT_ENV_OPTIONS,
  RECIPE_CATEGORY_PILL_KEYS,
  SAMPLE_CUSTOM_RECIPE_PARAMS,
  SAMPLE_CUSTOM_RECIPE_STEPS,
  SOP_RECIPE_CATEGORIES,
  SOP_RECIPE_FAILURE_POLICIES,
  SOP_RECIPE_PARAM_TYPES,
  SOP_RECIPE_RISK_LEVELS,
  SOP_RECIPE_SOURCES,
  SOP_RECIPE_STEP_KINDS,
  WAR_ROOM_SEVERITIES,
};

export type {
  AutomationActionKind,
  AutomationCondition,
  AutomationConditionOp,
  AutomationConditionTrace,
  AutomationEvaluationOutcome,
  AutomationEventRuleView,
  AutomationEventSource,
  AutomationRuleDetailView,
  AutomationRuleEvaluationView,
  AutomationRuleListResponse,
  AutomationRulesTabKey,
  AutomationSuppressionSummary,
  BiFn,
  ConditionScalar,
  CreateAutomationRulePayload,
  CreateSopRecipePayload,
  DeleteAutomationRuleResponse,
  DeleteSopRecipeResponse,
  DryRunSopRecipePayload,
  DryRunSopRecipeResponse,
  InstantiateSopRecipeDraftPayload,
  InstantiateSopRecipeDraftResponse,
  ListAutomationRulesQuery,
  ListSopRecipesQuery,
  ProjectOption,
  RecipeCategoryFilterKey,
  SimulateAutomationRuleResult,
  SimulateAutomationRulesPayload,
  SimulateAutomationRulesResponse,
  SopRecipeCategory,
  SopRecipeDraftPreview,
  SopRecipeListResponse,
  SopRecipeMaterializedDraft,
  SopRecipeParamSchema,
  SopRecipeParamType,
  SopRecipeRenderedStep,
  SopRecipeRiskLevel,
  SopRecipeSource,
  SopRecipeStepFailurePolicy,
  SopRecipeStepGraph,
  SopRecipeStepGraphEdge,
  SopRecipeStepGraphNode,
  SopRecipeStepKind,
  SopRecipeStepSpec,
  SopRecipeValidationIssue,
  SopRecipeView,
  UpdateAutomationRulePayload,
  UpdateSopRecipePayload,
};

function pruneQueryParams(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = value;
  }
  return out;
}

// ── BE-5: `/api/sop-recipes/*` ───────────────────────────────────────────────

/** `GET /sop-recipes` — list built-in and visible custom pipeline recipes. */
export function listSopRecipes(
  query: ListSopRecipesQuery = {},
  signal?: AbortSignal,
): Promise<SopRecipeListResponse> {
  const params = pruneQueryParams({
    category: query.category,
    projectId: query.projectId,
    q: query.q?.trim() || undefined,
    source: query.source,
  });
  return client.get<SopRecipeListResponse>('/sop-recipes', { params, signal });
}

/** `GET /sop-recipes/:idOrSlug` — fetch a single recipe by UUID or slug. */
export function getSopRecipe(
  idOrSlug: string,
  signal?: AbortSignal,
): Promise<SopRecipeView> {
  return client.get<SopRecipeView>(
    `/sop-recipes/${encodeURIComponent(idOrSlug)}`,
    { signal },
  );
}

/** `POST /sop-recipes` — create a custom operational pipeline recipe. */
export function createSopRecipe(
  payload: CreateSopRecipePayload,
): Promise<SopRecipeView> {
  return client.post<SopRecipeView>('/sop-recipes', payload);
}

/** `PATCH /sop-recipes/:id` — update a custom recipe (increments version). */
export function updateSopRecipe(
  id: string,
  payload: UpdateSopRecipePayload,
): Promise<SopRecipeView> {
  return client.patch<SopRecipeView>(
    `/sop-recipes/${encodeURIComponent(id)}`,
    payload,
  );
}

/** `DELETE /sop-recipes/:id` — delete a custom recipe (built-ins rejected 403). */
export function deleteSopRecipe(id: string): Promise<DeleteSopRecipeResponse> {
  return client.delete<DeleteSopRecipeResponse>(
    `/sop-recipes/${encodeURIComponent(id)}`,
  );
}

/** `POST /sop-recipes/:idOrSlug/dry-run` — zero-write validation & preview. */
export function dryRunSopRecipe(
  idOrSlug: string,
  payload: DryRunSopRecipePayload = {},
  signal?: AbortSignal,
): Promise<DryRunSopRecipeResponse> {
  const body: Record<string, unknown> = {};
  if (payload.params && Object.keys(payload.params).length > 0) {
    body.params = payload.params;
  }
  const titleOverride = payload.titleOverride?.trim();
  if (titleOverride) {
    body.titleOverride = titleOverride;
  }
  const slugPrefix = payload.slugPrefix?.trim();
  if (slugPrefix) {
    body.slugPrefix = slugPrefix;
  }
  return client.post<DryRunSopRecipeResponse>(
    `/sop-recipes/${encodeURIComponent(idOrSlug)}/dry-run`,
    body,
    { signal },
  );
}

/** `POST /sop-recipes/:idOrSlug/instantiate-draft` — materialize SOP draft. */
export function instantiateSopRecipeDraft(
  idOrSlug: string,
  payload: InstantiateSopRecipeDraftPayload = {},
): Promise<InstantiateSopRecipeDraftResponse> {
  const body: Record<string, unknown> = {};
  if (payload.params && Object.keys(payload.params).length > 0) {
    body.params = payload.params;
  }
  const titleOverride = payload.titleOverride?.trim();
  if (titleOverride) {
    body.titleOverride = titleOverride;
  }
  const slugOverride = payload.slugOverride?.trim();
  if (slugOverride) {
    body.slugOverride = slugOverride;
  }
  if (payload.applicationId !== undefined) {
    body.applicationId = payload.applicationId;
  }
  if (payload.trackUsage !== undefined) {
    body.trackUsage = payload.trackUsage;
  }
  return client.post<InstantiateSopRecipeDraftResponse>(
    `/sop-recipes/${encodeURIComponent(idOrSlug)}/instantiate-draft`,
    body,
  );
}

export const sopRecipesApi = {
  list: listSopRecipes,
  get: getSopRecipe,
  create: createSopRecipe,
  update: updateSopRecipe,
  remove: deleteSopRecipe,
  dryRun: dryRunSopRecipe,
  instantiateDraft: instantiateSopRecipeDraft,
};

// ── BE-6: `/api/automation-rules/*` ──────────────────────────────────────────

/** `GET /automation-rules` — list visible declarative event rules. */
export function listAutomationRules(
  query: ListAutomationRulesQuery = {},
  signal?: AbortSignal,
): Promise<AutomationRuleListResponse> {
  const params = pruneQueryParams({
    projectId: query.projectId,
    eventSource: query.eventSource,
    actionKind: query.actionKind,
    enabled: query.enabled,
    search: query.search?.trim() || undefined,
    limit: query.limit,
    offset: query.offset,
  });
  return client.get<AutomationRuleListResponse>('/automation-rules', {
    params,
    signal,
  });
}

/** `GET /automation-rules/:id` — get rule details with recent evaluations. */
export function getAutomationRule(
  id: string,
  evaluationsLimit?: number,
  signal?: AbortSignal,
): Promise<AutomationRuleDetailView> {
  const params = pruneQueryParams({ evaluationsLimit });
  return client.get<AutomationRuleDetailView>(
    `/automation-rules/${encodeURIComponent(id)}`,
    { params, signal },
  );
}

/** `POST /automation-rules` — create a declarative event rule (ADMIN, defaults enabled: false). */
export function createAutomationRule(
  payload: CreateAutomationRulePayload,
): Promise<AutomationEventRuleView> {
  return client.post<AutomationEventRuleView>('/automation-rules', payload);
}

/** `PATCH /automation-rules/:id` — partial update or toggle rule (ADMIN). */
export function updateAutomationRule(
  id: string,
  payload: UpdateAutomationRulePayload,
): Promise<AutomationEventRuleView> {
  return client.patch<AutomationEventRuleView>(
    `/automation-rules/${encodeURIComponent(id)}`,
    payload,
  );
}

/** `DELETE /automation-rules/:id` — delete rule and cascade evaluations (ADMIN). */
export function deleteAutomationRule(
  id: string,
): Promise<DeleteAutomationRuleResponse> {
  return client.delete<DeleteAutomationRuleResponse>(
    `/automation-rules/${encodeURIComponent(id)}`,
  );
}

/** `POST /automation-rules/simulate` — zero-write event & storm simulation. */
export function simulateAutomationRules(
  payload: SimulateAutomationRulesPayload,
  signal?: AbortSignal,
): Promise<SimulateAutomationRulesResponse> {
  const body: Record<string, unknown> = {
    eventSource: payload.eventSource,
    eventKey: payload.eventKey.trim(),
    payload: payload.payload ?? {},
  };
  if (payload.ruleId) {
    body.ruleId = payload.ruleId;
  }
  if (payload.projectId) {
    body.projectId = payload.projectId;
  }
  if (
    payload.recentFireTimestamps &&
    payload.recentFireTimestamps.length > 0
  ) {
    body.recentFireTimestamps = payload.recentFireTimestamps;
  }
  if (payload.recentDedupKeys && payload.recentDedupKeys.length > 0) {
    body.recentDedupKeys = payload.recentDedupKeys;
  }
  return client.post<SimulateAutomationRulesResponse>(
    '/automation-rules/simulate',
    body,
    { signal },
  );
}

export const automationRulesApi = {
  list: listAutomationRules,
  get: getAutomationRule,
  create: createAutomationRule,
  update: updateAutomationRule,
  remove: deleteAutomationRule,
  simulate: simulateAutomationRules,
};
