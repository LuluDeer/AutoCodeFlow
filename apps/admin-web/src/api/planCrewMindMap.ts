// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 938 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * API client for Wave 57 FE-4:
 * - Wave 55 StepDecisions:
 *     `GET   /agent-plan/cards/:cardId/checklist`
 *     `POST  /agent-plan/cards/:cardId/step-decisions`
 *     `PATCH /agent-plan/cards/:cardId/steps/:stepId/progress`
 * - Wave 57 BE-12 Plan-to-Crew & Investigation Mind-Map:
 *     `POST  /agent/plan-crew/cards/:cardId/dispatch-crew`
 *     `GET   /agent/plan-crew/sessions/:sessionId/mind-map-footer`
 *     `POST  /agent/plan-crew/sessions/:sessionId/mind-map/ops`
 * - Wave 57 BE-4 Autonomous Goal Controller:
 *     `GET   /agent/goal-controller/:sessionId/status`
 *     `POST  /agent/goal-controller/:sessionId/start`
 *     `POST  /agent/goal-controller/:sessionId/nudge`
 *     `POST  /agent/goal-controller/:sessionId/stop`
 *     `POST  /agent/goal-controller/:sessionId/evaluate-turn`
 *
 * All interfaces and type aliases are defined in
 * `components/workbench/planCrewMindMapTypes.ts` and re-exported here strictly
 * via `export type { ... }` to maintain zero `check-web-type-drift` entries.
 */
import { client } from './client';
import {
  GOAL_NUDGE_MAX_LEN,
  GOAL_ROUNDS_DEFAULT,
  GOAL_ROUNDS_MAX,
  GOAL_ROUNDS_MIN,
  GOAL_TURN_VERDICT_KINDS,
  GOAL_VERDICT_REASONS,
  GOAL_WALL_CLOCK_DEFAULT,
  GOAL_WALL_CLOCK_MAX,
  GOAL_WALL_CLOCK_MIN,
  INVESTIGATION_MIND_MAP_STATUSES,
  MIND_MAP_DEFAULT_MAX_TOKENS,
  MIND_MAP_MAX_MAX_TOKENS,
  MIND_MAP_MIN_MAX_TOKENS,
  PLAN_CHECKLIST_CARD_STATUSES,
  PLAN_STEP_RISK_TIERS,
  PLAN_STEP_STATUSES,
  SESSION_GOAL_PHASES,
  type ApplyMindMapOpsPayload,
  type ApplyStepDecisionsPayload,
  type ApplyStepDecisionsResponse,
  type CrewDispatchStepPlan,
  type CrewDispatchWave,
  type CrewMaterializedTask,
  type CrewMaterializedTaskStatus,
  type CrewStepAssignmentInput,
  type CrewWriteScopeCollision,
  type CrewWriteScopeCollisionErrorPayload,
  type DispatchCrewPayload,
  type DispatchCrewResponse,
  type EvaluateGoalTurnPayload,
  type EvaluateGoalTurnResponse,
  type GoalControllerStatusResponse,
  type GoalTurnVerdictKind,
  type GoalTurnVerdictRecord,
  type GoalVerdictReason,
  type InvestigationGraphLayout,
  type InvestigationGraphTabProps,
  type InvestigationMindMapCounts,
  type InvestigationMindMapEdge,
  type InvestigationMindMapFilter,
  type InvestigationMindMapNode,
  type InvestigationMindMapOp,
  type InvestigationMindMapOpName,
  type InvestigationMindMapStatus,
  type LiveTightenedToolsDiff,
  type MindMapFooterResponse,
  type NudgeGoalControllerPayload,
  type PlanChecklistCardStatus,
  type PlanChecklistResponse,
  type PlanChecklistStep,
  type PlanChecklistStepStatus,
  type PlanCrewChecklistDockProps,
  type PlanCrewRequestOptions,
  type PlanStepDecisionAction,
  type PlanStepProgressStatus,
  type PlanStepRiskTier,
  type SessionGoalPhase,
  type StartGoalControllerPayload,
  type StepCrewDraft,
  type StepDecisionItemInput,
  type StopGoalControllerPayload,
  type SvgInvestigationEdgeLayout,
  type SvgInvestigationNodeLayout,
  type UpdateStepProgressPayload,
  type UpdateStepProgressResponse,
} from '../components/workbench/planCrewMindMapTypes';

export type {
  ApplyMindMapOpsPayload,
  ApplyStepDecisionsPayload,
  ApplyStepDecisionsResponse,
  CrewDispatchStepPlan,
  CrewDispatchWave,
  CrewMaterializedTask,
  CrewMaterializedTaskStatus,
  CrewStepAssignmentInput,
  CrewWriteScopeCollision,
  CrewWriteScopeCollisionErrorPayload,
  DispatchCrewPayload,
  DispatchCrewResponse,
  EvaluateGoalTurnPayload,
  EvaluateGoalTurnResponse,
  GoalControllerStatusResponse,
  GoalTurnVerdictKind,
  GoalTurnVerdictRecord,
  GoalVerdictReason,
  InvestigationGraphLayout,
  InvestigationGraphTabProps,
  InvestigationMindMapCounts,
  InvestigationMindMapEdge,
  InvestigationMindMapFilter,
  InvestigationMindMapNode,
  InvestigationMindMapOp,
  InvestigationMindMapOpName,
  InvestigationMindMapStatus,
  LiveTightenedToolsDiff,
  MindMapFooterResponse,
  NudgeGoalControllerPayload,
  PlanChecklistCardStatus,
  PlanChecklistResponse,
  PlanChecklistStep,
  PlanChecklistStepStatus,
  PlanCrewChecklistDockProps,
  PlanCrewRequestOptions,
  PlanStepDecisionAction,
  PlanStepProgressStatus,
  PlanStepRiskTier,
  SessionGoalPhase,
  StartGoalControllerPayload,
  StepCrewDraft,
  StepDecisionItemInput,
  StopGoalControllerPayload,
  SvgInvestigationEdgeLayout,
  SvgInvestigationNodeLayout,
  UpdateStepProgressPayload,
  UpdateStepProgressResponse,
};

// ── Normalizer Helpers ───────────────────────────────────────────────────────

const CARD_STATUS_SET = new Set<string>(PLAN_CHECKLIST_CARD_STATUSES);
const STEP_STATUS_SET = new Set<string>(PLAN_STEP_STATUSES);
const RISK_TIER_SET = new Set<string>(PLAN_STEP_RISK_TIERS);
const MIND_MAP_STATUS_SET = new Set<string>(INVESTIGATION_MIND_MAP_STATUSES);
const VERDICT_KIND_SET = new Set<string>(GOAL_TURN_VERDICT_KINDS);
const VERDICT_REASON_SET = new Set<string>(GOAL_VERDICT_REASONS);
const GOAL_PHASE_SET = new Set<string>(SESSION_GOAL_PHASES);
const TASK_STATUS_SET = new Set<string>([
  'pending',
  'in_progress',
  'completed',
  'deleted',
]);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asNonNegInt(value: unknown, fallback = 0): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.trunc(n));
}

function asNullableNonNegInt(value: unknown): number | null {
  if (value == null) return null;
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.trunc(n));
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return out;
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function buildConfig(
  options?: PlanCrewRequestOptions,
  params?: Record<string, unknown>,
) {
  const cfg: {
    params?: Record<string, unknown>;
    signal?: AbortSignal;
    skipGlobalToast?: boolean;
  } = {
    skipGlobalToast: options?.skipGlobalToast ?? true,
  };
  if (options?.signal) cfg.signal = options.signal;
  if (params && Object.keys(params).length > 0) cfg.params = params;
  return cfg;
}

// ── Wave 55 StepDecisions Normalizers & Calls ────────────────────────────────

function normalizeChecklistStep(raw: unknown, idx: number): PlanChecklistStep {
  const rec = asRecord(raw);
  const rawStatus = asString(rec.status, 'proposed');
  const status: PlanChecklistStepStatus = STEP_STATUS_SET.has(rawStatus)
    ? (rawStatus as PlanChecklistStepStatus)
    : 'proposed';
  const rawRisk = asString(rec.riskTier);
  const riskTier: PlanStepRiskTier | undefined = RISK_TIER_SET.has(rawRisk)
    ? (rawRisk as PlanStepRiskTier)
    : undefined;
  const requiredTools = asStringArray(rec.requiredTools);

  const step: PlanChecklistStep = {
    id: asNullableString(rec.id) ?? `step-${idx + 1}`,
    title: asString(rec.title, `Step ${idx + 1}`),
    detail: asString(rec.detail, ''),
    status,
  };
  if (requiredTools.length > 0) step.requiredTools = requiredTools;
  if (riskTier) step.riskTier = riskTier;
  if (typeof rec.editedByUser === 'boolean') step.editedByUser = rec.editedByUser;
  if (typeof rec.note === 'string' && rec.note.trim()) step.note = rec.note.trim();
  if (typeof rec.updatedAt === 'string' && rec.updatedAt.trim()) {
    step.updatedAt = rec.updatedAt.trim();
  }
  return step;
}

function normalizeChecklistResponse(
  raw: unknown,
  fallbackCardId: string,
): PlanChecklistResponse {
  const rec = asRecord(raw);
  const rawSteps = Array.isArray(rec.steps) ? rec.steps : [];
  const steps = rawSteps.map((s, idx) => normalizeChecklistStep(s, idx));
  const rawCardStatus = asString(rec.cardStatus, 'proposed');
  const cardStatus: PlanChecklistCardStatus = CARD_STATUS_SET.has(rawCardStatus)
    ? (rawCardStatus as PlanChecklistCardStatus)
    : 'proposed';

  return {
    cardId: asNullableString(rec.cardId) ?? fallbackCardId,
    sessionId: asString(rec.sessionId, ''),
    cardStatus,
    totalSteps: asNonNegInt(rec.totalSteps, steps.length),
    approvedCount: asNonNegInt(
      rec.approvedCount,
      steps.filter((s) => s.status !== 'proposed' && s.status !== 'skipped').length,
    ),
    skippedCount: asNonNegInt(
      rec.skippedCount,
      steps.filter((s) => s.status === 'skipped').length,
    ),
    completedCount: asNonNegInt(
      rec.completedCount,
      steps.filter((s) => s.status === 'completed').length,
    ),
    failedCount: asNonNegInt(
      rec.failedCount,
      steps.filter((s) => s.status === 'failed').length,
    ),
    steps,
    approvedStepsDigest: asString(rec.approvedStepsDigest, ''),
    tightenedAllowedTools: asStringArray(rec.tightenedAllowedTools),
  };
}

/** `GET /api/agent-plan/cards/:cardId/checklist` */
export async function fetchPlanChecklist(
  cardId: string,
  options?: PlanCrewRequestOptions,
): Promise<PlanChecklistResponse> {
  const safeId = cardId.trim();
  const raw = await client.get<unknown>(
    `/agent-plan/cards/${encodeURIComponent(safeId)}/checklist`,
    buildConfig(options),
  );
  return normalizeChecklistResponse(raw, safeId);
}

/** `POST /api/agent-plan/cards/:cardId/step-decisions` */
export async function applyPlanStepDecisions(
  cardId: string,
  payload: ApplyStepDecisionsPayload,
  options?: PlanCrewRequestOptions,
): Promise<ApplyStepDecisionsResponse> {
  const safeId = cardId.trim();
  const body: ApplyStepDecisionsPayload = {
    stepDecisions: payload.stepDecisions.map((item) => ({
      stepId: item.stepId.trim().slice(0, 128),
      decision: item.decision,
      ...(typeof item.editedDetail === 'string'
        ? { editedDetail: item.editedDetail.slice(0, 2000) }
        : {}),
    })),
  };
  const raw = await client.post<unknown>(
    `/agent-plan/cards/${encodeURIComponent(safeId)}/step-decisions`,
    body,
    buildConfig(options),
  );
  const rec = asRecord(raw);
  return {
    ...normalizeChecklistResponse(raw, safeId),
    checklistDirective: asString(rec.checklistDirective, ''),
  };
}

/** `PATCH /api/agent-plan/cards/:cardId/steps/:stepId/progress` */
export async function updatePlanStepProgress(
  cardId: string,
  stepId: string,
  payload: UpdateStepProgressPayload,
  options?: PlanCrewRequestOptions,
): Promise<UpdateStepProgressResponse> {
  const safeCardId = cardId.trim();
  const safeStepId = stepId.trim();
  const body: UpdateStepProgressPayload = {
    status: payload.status,
    ...(typeof payload.note === 'string' && payload.note.trim().length > 0
      ? { note: payload.note.trim().slice(0, 1000) }
      : {}),
  };
  const raw = await client.patch<unknown>(
    `/agent-plan/cards/${encodeURIComponent(safeCardId)}/steps/${encodeURIComponent(safeStepId)}/progress`,
    body,
    buildConfig(options),
  );
  const rec = asRecord(raw);
  const checklist = normalizeChecklistResponse(raw, safeCardId);
  const updatedStep =
    rec.updatedStep && typeof rec.updatedStep === 'object'
      ? normalizeChecklistStep(rec.updatedStep, 0)
      : checklist.steps.find((s) => s.id === safeStepId) ?? {
          id: safeStepId,
          title: safeStepId,
          detail: '',
          status: payload.status,
        };
  return {
    ...checklist,
    updatedStep,
  };
}

// ── Wave 57 BE-12 Plan-to-Crew Normalizers & Calls ───────────────────────────

function normalizeCrewStepPlan(raw: unknown, idx: number): CrewDispatchStepPlan {
  const rec = asRecord(raw);
  const rawRisk = asString(rec.riskTier);
  return {
    stepId: asNullableString(rec.stepId) ?? `step-${idx + 1}`,
    title: asString(rec.title, `Step ${idx + 1}`),
    detail: asString(rec.detail, ''),
    riskTier: RISK_TIER_SET.has(rawRisk) ? (rawRisk as PlanStepRiskTier) : null,
    waveIndex: asNonNegInt(rec.waveIndex, 0),
    dependsOnStepIds: asStringArray(rec.dependsOnStepIds),
    assigneeEmployeeId: asNullableString(rec.assigneeEmployeeId),
    verifierEmployeeId: asNullableString(rec.verifierEmployeeId),
    writeScopes: asStringArray(rec.writeScopes),
    allowedTools: asStringArray(rec.allowedTools),
  };
}

function normalizeCrewWave(raw: unknown, idx: number): CrewDispatchWave {
  const rec = asRecord(raw);
  const rawSteps = Array.isArray(rec.steps) ? rec.steps : [];
  const steps = rawSteps.map((s, sIdx) => normalizeCrewStepPlan(s, sIdx));
  const stepIds = asStringArray(rec.stepIds);
  return {
    waveIndex: asNonNegInt(rec.waveIndex, idx),
    stepIds: stepIds.length > 0 ? stepIds : steps.map((s) => s.stepId),
    steps,
  };
}

function normalizeCrewCollision(raw: unknown): CrewWriteScopeCollision {
  const rec = asRecord(raw);
  return {
    leftStepId: asString(rec.leftStepId, ''),
    rightStepId: asString(rec.rightStepId, ''),
    leftScope: asString(rec.leftScope, ''),
    rightScope: asString(rec.rightScope, ''),
    leftWaveIndex: asNonNegInt(rec.leftWaveIndex, 0),
    rightWaveIndex: asNonNegInt(rec.rightWaveIndex, 0),
    reason: asString(rec.reason, ''),
  };
}

function normalizeCrewTask(raw: unknown, idx: number): CrewMaterializedTask {
  const rec = asRecord(raw);
  const rawStatus = asString(rec.status, 'pending');
  const status: CrewMaterializedTaskStatus = TASK_STATUS_SET.has(rawStatus)
    ? (rawStatus as CrewMaterializedTaskStatus)
    : 'pending';
  return {
    stepId: asNullableString(rec.stepId) ?? `step-${idx + 1}`,
    taskId: asString(rec.taskId, ''),
    subject: asString(rec.subject, ''),
    status,
    waveIndex: asNonNegInt(rec.waveIndex, 0),
    blockedBy: asStringArray(rec.blockedBy),
    writeScopes: asStringArray(rec.writeScopes),
    assigneeEmployeeId: asNullableString(rec.assigneeEmployeeId),
    verifierEmployeeId: asNullableString(rec.verifierEmployeeId),
    allowedTools: asStringArray(rec.allowedTools),
    ready: Boolean(rec.ready),
  };
}

function sanitizeCrewAssignments(
  assignments?: CrewStepAssignmentInput[],
): CrewStepAssignmentInput[] | undefined {
  if (!Array.isArray(assignments) || assignments.length === 0) return undefined;
  const sanitized: CrewStepAssignmentInput[] = [];
  for (const item of assignments) {
    const stepId = item.stepId.trim().slice(0, 128);
    if (!stepId) continue;
    const entry: CrewStepAssignmentInput = { stepId };
    if (typeof item.assigneeEmployeeId === 'string' && item.assigneeEmployeeId.trim()) {
      entry.assigneeEmployeeId = item.assigneeEmployeeId.trim().slice(0, 128);
    }
    if (typeof item.verifierEmployeeId === 'string' && item.verifierEmployeeId.trim()) {
      entry.verifierEmployeeId = item.verifierEmployeeId.trim().slice(0, 128);
    }
    if (Array.isArray(item.dependsOnStepIds) && item.dependsOnStepIds.length > 0) {
      entry.dependsOnStepIds = item.dependsOnStepIds
        .map((id) => id.trim())
        .filter(Boolean)
        .slice(0, 100);
    }
    if (Array.isArray(item.writeScopes) && item.writeScopes.length > 0) {
      entry.writeScopes = item.writeScopes
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 64);
    }
    if (Array.isArray(item.allowedTools) && item.allowedTools.length > 0) {
      entry.allowedTools = item.allowedTools
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 64);
    }
    sanitized.push(entry);
  }
  return sanitized.length > 0 ? sanitized : undefined;
}

/** `POST /api/agent/plan-crew/cards/:cardId/dispatch-crew` */
export async function dispatchPlanCrew(
  cardId: string,
  payload: DispatchCrewPayload,
  options?: PlanCrewRequestOptions,
): Promise<DispatchCrewResponse> {
  const safeId = cardId.trim();
  const assignments = sanitizeCrewAssignments(payload.assignments);
  const body: DispatchCrewPayload = {
    confirmed: Boolean(payload.confirmed),
    ...(payload.dryRun !== undefined ? { dryRun: Boolean(payload.dryRun) } : {}),
    ...(assignments ? { assignments } : {}),
  };
  const raw = await client.post<unknown>(
    `/agent/plan-crew/cards/${encodeURIComponent(safeId)}/dispatch-crew`,
    body,
    buildConfig(options),
  );
  const rec = asRecord(raw);
  const rawCardStatus = asString(rec.cardStatus, 'approved');
  const cardStatus: PlanChecklistCardStatus = CARD_STATUS_SET.has(rawCardStatus)
    ? (rawCardStatus as PlanChecklistCardStatus)
    : 'approved';
  const waves = Array.isArray(rec.waves)
    ? rec.waves.map((w, idx) => normalizeCrewWave(w, idx))
    : [];
  const steps = Array.isArray(rec.steps)
    ? rec.steps.map((s, idx) => normalizeCrewStepPlan(s, idx))
    : [];
  const collisions = Array.isArray(rec.collisions)
    ? rec.collisions.map(normalizeCrewCollision)
    : [];
  const materializedTasks = Array.isArray(rec.materializedTasks)
    ? rec.materializedTasks.map((t, idx) => normalizeCrewTask(t, idx))
    : [];

  return {
    cardId: asNullableString(rec.cardId) ?? safeId,
    sessionId: asString(rec.sessionId, ''),
    cardStatus,
    dryRun: Boolean(rec.dryRun),
    dispatched: Boolean(rec.dispatched),
    waves,
    steps,
    collisions,
    hasCollisions:
      typeof rec.hasCollisions === 'boolean'
        ? rec.hasCollisions
        : collisions.length > 0,
    tightenedAllowedTools: asStringArray(rec.tightenedAllowedTools),
    skippedStepIds: asStringArray(rec.skippedStepIds),
    materializedTasks,
    materializedCount: asNonNegInt(rec.materializedCount, materializedTasks.length),
    degradedReason: asNullableString(rec.degradedReason),
  };
}

/**
 * Extracts structured 409 `CREW_WRITE_SCOPE_COLLISION` details from either a
 * raw axios error or an interceptor-unwrapped rejection payload.
 */
export function extractCrewCollisionPayload(
  error: unknown,
): CrewWriteScopeCollisionErrorPayload | null {
  const candidates: Array<Record<string, unknown>> = [];
  const top = asRecord(error);
  candidates.push(top);
  const topParams = asRecord(top.params);
  if (Object.keys(topParams).length > 0) {
    candidates.push(topParams);
  }
  const response = asRecord(top.response);
  if (Object.keys(response).length > 0) {
    const respData = asRecord(response.data);
    candidates.push(respData);
    const respParams = asRecord(respData.params);
    if (Object.keys(respParams).length > 0) {
      candidates.push(respParams);
    }
    if (respData.data && typeof respData.data === 'object') {
      const nestedData = asRecord(respData.data);
      candidates.push(nestedData);
      const nestedParams = asRecord(nestedData.params);
      if (Object.keys(nestedParams).length > 0) {
        candidates.push(nestedParams);
      }
    }
    if (respData.details && typeof respData.details === 'object') {
      candidates.push(asRecord(respData.details));
    }
  }
  if (top.details && typeof top.details === 'object') {
    candidates.push(asRecord(top.details));
  }

  let matchedErrorCode = '';
  let matchedMessage = '';
  let fallbackMatch: CrewWriteScopeCollisionErrorPayload | null = null;

  for (const cand of candidates) {
    const candErrorCode = asString(cand.errorCode);
    const candMessage = asString(cand.message);
    if (!matchedErrorCode && candErrorCode) {
      matchedErrorCode = candErrorCode;
    }
    if (!matchedMessage && candMessage) {
      matchedMessage = candMessage;
    }

    const rawCollisions = Array.isArray(cand.collisions) ? cand.collisions : null;
    if (rawCollisions && rawCollisions.length > 0) {
      const collisions = rawCollisions.map(normalizeCrewCollision);
      const waves = Array.isArray(cand.waves)
        ? cand.waves.map((w, idx) => normalizeCrewWave(w, idx))
        : [];
      return {
        errorCode: candErrorCode || matchedErrorCode || 'CREW_WRITE_SCOPE_COLLISION',
        message: candMessage || matchedMessage,
        collisions,
        waves,
      };
    }

    if (fallbackMatch === null) {
      if (candErrorCode === 'CREW_WRITE_SCOPE_COLLISION') {
        const waves = Array.isArray(cand.waves)
          ? cand.waves.map((w, idx) => normalizeCrewWave(w, idx))
          : [];
        fallbackMatch = {
          errorCode: candErrorCode,
          message: candMessage || matchedMessage,
          collisions: [],
          waves,
        };
      }
    } else if (
      fallbackMatch.waves.length === 0 &&
      Array.isArray(cand.waves) &&
      cand.waves.length > 0
    ) {
      const currentFallback: CrewWriteScopeCollisionErrorPayload = fallbackMatch;
      fallbackMatch = {
        ...currentFallback,
        waves: cand.waves.map((w, idx) => normalizeCrewWave(w, idx)),
      };
    }
  }
  return fallbackMatch;
}

// ── Wave 57 BE-12 Investigation Mind-Map Normalizers & Calls ─────────────────

function normalizeMindMapNode(raw: unknown, idx: number): InvestigationMindMapNode {
  const rec = asRecord(raw);
  const rawStatus = asString(rec.status, 'open');
  const status: InvestigationMindMapStatus = MIND_MAP_STATUS_SET.has(rawStatus)
    ? (rawStatus as InvestigationMindMapStatus)
    : 'open';
  const stepSeq = asNullableNonNegInt(rec.stepSeq);
  const sourceStepSeq = asNullableNonNegInt(rec.sourceStepSeq);

  return {
    nodeKey: asNullableString(rec.nodeKey) ?? `node-${idx + 1}`,
    title: asString(rec.title, `Node ${idx + 1}`),
    body: asNullableString(rec.body),
    kind: asNullableString(rec.kind),
    status,
    parentKey: asNullableString(rec.parentKey),
    ...(stepSeq != null && stepSeq >= 1 ? { stepSeq } : {}),
    ...(sourceStepSeq != null && sourceStepSeq >= 1 ? { sourceStepSeq } : {}),
  };
}

function normalizeMindMapEdge(raw: unknown): InvestigationMindMapEdge | null {
  const rec = asRecord(raw);
  const fromKey = asNullableString(rec.fromKey);
  const toKey = asNullableString(rec.toKey);
  if (!fromKey || !toKey) return null;
  return {
    fromKey,
    toKey,
    rel: asNullableString(rec.rel) ?? 'relates',
  };
}

function normalizeMindMapFooter(
  raw: unknown,
  fallbackSessionId: string,
  requestedMaxTokens: number,
): MindMapFooterResponse {
  const rec = asRecord(raw);
  const rawNodes = Array.isArray(rec.nodes) ? rec.nodes : [];
  const nodes = rawNodes.map((n, idx) => normalizeMindMapNode(n, idx));
  const rawEdges = Array.isArray(rec.edges) ? rec.edges : [];
  const edges: InvestigationMindMapEdge[] = [];
  for (const edge of rawEdges) {
    const normalized = normalizeMindMapEdge(edge);
    if (normalized) edges.push(normalized);
  }

  const countsRec = asRecord(rec.counts);
  const derivedCounts: InvestigationMindMapCounts = {
    total: nodes.length,
    open: nodes.filter((n) => n.status === 'open').length,
    verified: nodes.filter((n) => n.status === 'verified').length,
    solved: nodes.filter((n) => n.status === 'solved').length,
    refuted: nodes.filter((n) => n.status === 'refuted').length,
  };
  const counts: InvestigationMindMapCounts = {
    total: asNonNegInt(countsRec.total, derivedCounts.total),
    open: asNonNegInt(countsRec.open, derivedCounts.open),
    verified: asNonNegInt(countsRec.verified, derivedCounts.verified),
    solved: asNonNegInt(countsRec.solved, derivedCounts.solved),
    refuted: asNonNegInt(countsRec.refuted, derivedCounts.refuted),
  };

  return {
    sessionId: asNullableString(rec.sessionId) ?? fallbackSessionId,
    goal: asNullableString(rec.goal),
    nodes,
    edges,
    counts,
    liveFooterText: asString(rec.liveFooterText, ''),
    estimatedTokens: asNonNegInt(rec.estimatedTokens, 0),
    maxTokens: asNonNegInt(rec.maxTokens, requestedMaxTokens),
    ...(typeof rec.degraded === 'boolean' ? { degraded: rec.degraded } : {}),
  };
}

function sanitizeMindMapOp(op: InvestigationMindMapOp): InvestigationMindMapOp {
  if (op.op === 'set_goal') {
    return {
      op: 'set_goal',
      text: asString(op.text).trim().slice(0, 2000),
    };
  }
  if (op.op === 'update_status') {
    return {
      op: 'update_status',
      nodeKey: asString(op.nodeKey).trim().slice(0, 64),
      status: op.status ?? 'open',
    };
  }
  if (op.op === 'link') {
    return {
      op: 'link',
      fromKey: asString(op.fromKey).trim().slice(0, 64),
      toKey: asString(op.toKey).trim().slice(0, 64),
      ...(op.rel?.trim() ? { rel: op.rel.trim().slice(0, 32) } : {}),
    };
  }
  // add_node
  const addOp: InvestigationMindMapOp = {
    op: 'add_node',
    title: asString(op.title).trim().slice(0, 200),
  };
  if (op.nodeKey?.trim()) addOp.nodeKey = op.nodeKey.trim().slice(0, 64);
  if (op.body?.trim()) addOp.body = op.body.trim().slice(0, 2000);
  if (op.kind?.trim()) addOp.kind = op.kind.trim().slice(0, 32);
  if (op.parentKey?.trim()) addOp.parentKey = op.parentKey.trim().slice(0, 64);
  if (op.status) addOp.status = op.status;
  return addOp;
}

/** `GET /api/agent/plan-crew/sessions/:sessionId/mind-map-footer?maxTokens=300` */
export async function fetchMindMapFooter(
  sessionId: string,
  maxTokens?: number,
  options?: PlanCrewRequestOptions,
): Promise<MindMapFooterResponse> {
  const safeId = sessionId.trim();
  const clamped = clampInt(
    maxTokens,
    MIND_MAP_MIN_MAX_TOKENS,
    MIND_MAP_MAX_MAX_TOKENS,
    MIND_MAP_DEFAULT_MAX_TOKENS,
  );
  const raw = await client.get<unknown>(
    `/agent/plan-crew/sessions/${encodeURIComponent(safeId)}/mind-map-footer`,
    buildConfig(options, { maxTokens: clamped }),
  );
  return normalizeMindMapFooter(raw, safeId, clamped);
}

/** `POST /api/agent/plan-crew/sessions/:sessionId/mind-map/ops` */
export async function applyMindMapOps(
  sessionId: string,
  payload: ApplyMindMapOpsPayload,
  options?: PlanCrewRequestOptions,
): Promise<MindMapFooterResponse> {
  const safeId = sessionId.trim();
  const clamped = clampInt(
    payload.maxTokens,
    MIND_MAP_MIN_MAX_TOKENS,
    MIND_MAP_MAX_MAX_TOKENS,
    MIND_MAP_DEFAULT_MAX_TOKENS,
  );
  const body: ApplyMindMapOpsPayload = {
    ops: payload.ops.map(sanitizeMindMapOp),
    ...(payload.maxTokens !== undefined ? { maxTokens: clamped } : {}),
  };
  const raw = await client.post<unknown>(
    `/agent/plan-crew/sessions/${encodeURIComponent(safeId)}/mind-map/ops`,
    body,
    buildConfig(options),
  );
  return normalizeMindMapFooter(raw, safeId, clamped);
}

// ── Wave 57 BE-4 Autonomous Goal Controller Normalizers & Calls ──────────────

function normalizeGoalVerdict(raw: unknown): GoalTurnVerdictRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = asRecord(raw);
  const rawVerdict = asString(rec.verdict, 'continue');
  const verdict: GoalTurnVerdictKind = VERDICT_KIND_SET.has(rawVerdict)
    ? (rawVerdict as GoalTurnVerdictKind)
    : 'continue';
  const rawReason = asString(rec.reason, 'progress_in_flight');
  const reason: GoalVerdictReason = VERDICT_REASON_SET.has(rawReason)
    ? (rawReason as GoalVerdictReason)
    : 'progress_in_flight';

  return {
    verdict,
    reason,
    summary: asString(rec.summary, ''),
    evaluatedAt: asString(rec.evaluatedAt, ''),
    roundsStarted: asNonNegInt(rec.roundsStarted, 0),
    maxGoalRounds: asNonNegInt(rec.maxGoalRounds, GOAL_ROUNDS_DEFAULT),
    remainingRounds: asNonNegInt(rec.remainingRounds, 0),
    remainingMinutes: asNullableNonNegInt(rec.remainingMinutes),
    toolCallCount: asNonNegInt(rec.toolCallCount, 0),
    failedToolCount: asNonNegInt(rec.failedToolCount, 0),
    nudgeConsumed: Boolean(rec.nudgeConsumed),
    shouldEnqueueNextTurn: Boolean(rec.shouldEnqueueNextTurn),
    evidenceSignals: asStringArray(rec.evidenceSignals),
  };
}

function normalizeGoalControllerStatus(
  raw: unknown,
  fallbackSessionId: string,
): GoalControllerStatusResponse {
  const rec = asRecord(raw);
  const rawPhase = asString(rec.phase);
  const phase: SessionGoalPhase | null = GOAL_PHASE_SET.has(rawPhase)
    ? (rawPhase as SessionGoalPhase)
    : null;
  const maxGoalRounds = asNonNegInt(rec.maxGoalRounds, GOAL_ROUNDS_DEFAULT);
  const roundsStarted = asNonNegInt(rec.roundsStarted, 0);
  const remainingRounds = asNonNegInt(
    rec.remainingRounds,
    Math.max(0, maxGoalRounds - roundsStarted),
  );
  const exists = Boolean(rec.exists);
  const autoContinue = Boolean(rec.autoContinue);
  const wallClockExceeded = Boolean(rec.wallClockExceeded);

  return {
    sessionId: asNullableString(rec.sessionId) ?? fallbackSessionId,
    exists,
    goalId: asNullableString(rec.goalId),
    objective: asNullableString(rec.objective),
    phase,
    blockedReason: asNullableString(rec.blockedReason),
    autoContinue,
    isAutonomousRunning:
      typeof rec.isAutonomousRunning === 'boolean'
        ? rec.isAutonomousRunning
        : exists &&
          autoContinue &&
          phase === 'active' &&
          remainingRounds > 0 &&
          !wallClockExceeded,
    roundsStarted,
    maxGoalRounds,
    remainingRounds,
    wallClockDeadlineAt: asNullableString(rec.wallClockDeadlineAt),
    remainingMinutes: asNullableNonNegInt(rec.remainingMinutes),
    remainingMs: asNullableNonNegInt(rec.remainingMs),
    wallClockExceeded,
    pendingNudge: asNullableString(rec.pendingNudge),
    linkedEmployeeGoalId: asNullableString(rec.linkedEmployeeGoalId),
    lastVerdict: normalizeGoalVerdict(rec.lastVerdict),
    revision: asNullableNonNegInt(rec.revision),
    updatedAt: asNullableString(rec.updatedAt),
    degraded: Boolean(rec.degraded),
  };
}

/** `GET /api/agent/goal-controller/:sessionId/status` */
export async function fetchGoalControllerStatus(
  sessionId: string,
  options?: PlanCrewRequestOptions,
): Promise<GoalControllerStatusResponse> {
  const safeId = sessionId.trim();
  const raw = await client.get<unknown>(
    `/agent/goal-controller/${encodeURIComponent(safeId)}/status`,
    buildConfig(options),
  );
  return normalizeGoalControllerStatus(raw, safeId);
}

/** `POST /api/agent/goal-controller/:sessionId/start` */
export async function startGoalController(
  sessionId: string,
  payload: StartGoalControllerPayload,
  options?: PlanCrewRequestOptions,
): Promise<GoalControllerStatusResponse> {
  const safeId = sessionId.trim();
  const body: StartGoalControllerPayload = {
    confirmed: true,
    objective: payload.objective.trim().slice(0, 20000),
    maxGoalRounds: clampInt(
      payload.maxGoalRounds,
      GOAL_ROUNDS_MIN,
      GOAL_ROUNDS_MAX,
      GOAL_ROUNDS_DEFAULT,
    ),
    maxWallClockMinutes: clampInt(
      payload.maxWallClockMinutes,
      GOAL_WALL_CLOCK_MIN,
      GOAL_WALL_CLOCK_MAX,
      GOAL_WALL_CLOCK_DEFAULT,
    ),
    ...(payload.linkedEmployeeGoalId
      ? { linkedEmployeeGoalId: payload.linkedEmployeeGoalId.trim() }
      : {}),
    ...(payload.resetRounds !== undefined
      ? { resetRounds: Boolean(payload.resetRounds) }
      : {}),
  };
  const raw = await client.post<unknown>(
    `/agent/goal-controller/${encodeURIComponent(safeId)}/start`,
    body,
    buildConfig(options),
  );
  return normalizeGoalControllerStatus(raw, safeId);
}

/** `POST /api/agent/goal-controller/:sessionId/nudge` */
export async function nudgeGoalController(
  sessionId: string,
  payload: NudgeGoalControllerPayload,
  options?: PlanCrewRequestOptions,
): Promise<GoalControllerStatusResponse> {
  const safeId = sessionId.trim();
  const body: NudgeGoalControllerPayload = {
    nudge: payload.nudge.trim().slice(0, GOAL_NUDGE_MAX_LEN),
  };
  const raw = await client.post<unknown>(
    `/agent/goal-controller/${encodeURIComponent(safeId)}/nudge`,
    body,
    buildConfig(options),
  );
  return normalizeGoalControllerStatus(raw, safeId);
}

/** `POST /api/agent/goal-controller/:sessionId/stop` */
export async function stopGoalController(
  sessionId: string,
  payload?: StopGoalControllerPayload,
  options?: PlanCrewRequestOptions,
): Promise<GoalControllerStatusResponse> {
  const safeId = sessionId.trim();
  const body: StopGoalControllerPayload = {
    ...(payload?.reason?.trim()
      ? { reason: payload.reason.trim().slice(0, 500) }
      : {}),
    ...(payload?.clearPendingNudge !== undefined
      ? { clearPendingNudge: Boolean(payload.clearPendingNudge) }
      : {}),
  };
  const raw = await client.post<unknown>(
    `/agent/goal-controller/${encodeURIComponent(safeId)}/stop`,
    body,
    buildConfig(options),
  );
  return normalizeGoalControllerStatus(raw, safeId);
}

/** `POST /api/agent/goal-controller/:sessionId/evaluate-turn` */
export async function evaluateGoalTurn(
  sessionId: string,
  payload?: EvaluateGoalTurnPayload,
  options?: PlanCrewRequestOptions,
): Promise<EvaluateGoalTurnResponse> {
  const safeId = sessionId.trim();
  const body: EvaluateGoalTurnPayload = {};
  if (payload?.assistantReply !== undefined) {
    body.assistantReply = payload.assistantReply;
  }
  if (typeof payload?.toolCallCount === 'number' && Number.isFinite(payload.toolCallCount)) {
    body.toolCallCount = Math.max(0, Math.trunc(payload.toolCallCount));
  }
  if (typeof payload?.failedToolCount === 'number' && Number.isFinite(payload.failedToolCount)) {
    body.failedToolCount = Math.max(0, Math.trunc(payload.failedToolCount));
  }
  if (typeof payload?.roundsStarted === 'number' && Number.isFinite(payload.roundsStarted)) {
    body.roundsStarted = Math.max(0, Math.trunc(payload.roundsStarted));
  }
  const raw = await client.post<unknown>(
    `/agent/goal-controller/${encodeURIComponent(safeId)}/evaluate-turn`,
    body,
    buildConfig(options),
  );
  const rec = asRecord(raw);
  const status = normalizeGoalControllerStatus(rec.status, safeId);
  const lastVerdict = normalizeGoalVerdict(rec.lastVerdict) ?? {
    verdict: 'continue',
    reason: 'progress_in_flight',
    summary: asString(rec.summary, ''),
    evaluatedAt: new Date().toISOString(),
    roundsStarted: status.roundsStarted,
    maxGoalRounds: status.maxGoalRounds,
    remainingRounds: status.remainingRounds,
    remainingMinutes: status.remainingMinutes,
    toolCallCount: 0,
    failedToolCount: 0,
    nudgeConsumed: Boolean(rec.nudgeConsumed),
    shouldEnqueueNextTurn: Boolean(rec.shouldEnqueueNextTurn),
    evidenceSignals: asStringArray(rec.evidenceSignals),
  };

  return {
    sessionId: asNullableString(rec.sessionId) ?? safeId,
    verdict: lastVerdict.verdict,
    reason: lastVerdict.reason,
    summary: asString(rec.summary, lastVerdict.summary),
    shouldEnqueueNextTurn: Boolean(rec.shouldEnqueueNextTurn),
    ...(typeof rec.nextContinuationPrompt === 'string'
      ? { nextContinuationPrompt: rec.nextContinuationPrompt }
      : {}),
    nudgeConsumed: Boolean(rec.nudgeConsumed),
    remainingRounds: asNonNegInt(rec.remainingRounds, status.remainingRounds),
    remainingMinutes: asNullableNonNegInt(rec.remainingMinutes),
    evidenceSignals: asStringArray(rec.evidenceSignals),
    lastVerdict,
    status,
  };
}

export const planCrewMindMapApi = {
  getChecklist: fetchPlanChecklist,
  applyStepDecisions: applyPlanStepDecisions,
  updateStepProgress: updatePlanStepProgress,
  dispatchCrew: dispatchPlanCrew,
  getMindMapFooter: fetchMindMapFooter,
  applyMindMapOps,
  getGoalStatus: fetchGoalControllerStatus,
  startGoal: startGoalController,
  nudgeGoal: nudgeGoalController,
  stopGoal: stopGoalController,
  evaluateGoalTurn,
};
