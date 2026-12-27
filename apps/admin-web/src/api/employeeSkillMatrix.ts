/**
 * API client for Digital Employee Skill Matrix & Safe Handover Planner
 * (`GET /employees/skill-matrix` and
 * `POST /employees/skill-matrix/:employeeId/handover-plan`).
 *
 * All interfaces and type aliases live in
 * `components/employee/employeeSkillMatrixTypes.ts` and are re-exported
 * strictly via `export type` so `check-web-type-drift` stays at 0.
 */
import { client } from './client';
import {
  DEFAULT_OVERLAP_THRESHOLD_PCT,
  HANDOVER_ACTIONS,
  HANDOVER_ITEM_CATEGORIES,
  HANDOVER_READINESS_VALUES,
  SKILL_MATRIX_EMPLOYEE_STATUSES,
  SKILL_MATRIX_ENVIRONMENTS,
  SKILL_MATRIX_SEVERITIES,
  SKILL_MATRIX_SPOF_KINDS,
  clampPercent,
  type HandoverAction,
  type HandoverBlockerDto,
  type HandoverCandidateDto,
  type HandoverChecklistItemDto,
  type HandoverItemCategory,
  type HandoverPlanRequestDto,
  type HandoverPlanResponseDto,
  type HandoverPlanSummaryDto,
  type HandoverReadiness,
  type HandoverTargetEmployeeDto,
  type SkillMatrixCapabilityColumnDto,
  type SkillMatrixCellDto,
  type SkillMatrixCoverageGapDto,
  type SkillMatrixCoverageStatus,
  type SkillMatrixEmployeeGrade,
  type SkillMatrixEmployeeRowDto,
  type SkillMatrixEmployeeStatus,
  type SkillMatrixEnvironment,
  type SkillMatrixGapSeverity,
  type SkillMatrixOverlapPairDto,
  type SkillMatrixQueryParams,
  type SkillMatrixResponseDto,
  type SkillMatrixSeverity,
  type SkillMatrixSpofDto,
  type SkillMatrixSpofKind,
  type SkillMatrixSpofSeverity,
  type SkillMatrixSummaryDto,
} from '../components/employee/employeeSkillMatrixTypes';

export type {
  EmployeeSkillMatrixDrawerProps,
  FilteredMatrixView,
  HandoverAction,
  HandoverBlockerDto,
  HandoverCandidateDto,
  HandoverChecklistItemDto,
  HandoverItemCategory,
  HandoverPlanRequestDto,
  HandoverPlanResponseDto,
  HandoverPlanSummaryDto,
  HandoverReadiness,
  HandoverTargetEmployeeDto,
  SkillMatrixCapabilityColumnDto,
  SkillMatrixCellDto,
  SkillMatrixCellTone,
  SkillMatrixCoverageGapDto,
  SkillMatrixCoverageStatus,
  SkillMatrixEmployeeGrade,
  SkillMatrixEmployeeRowDto,
  SkillMatrixEmployeeStatus,
  SkillMatrixEmployeeStatusFilter,
  SkillMatrixEnvironment,
  SkillMatrixGapSeverity,
  SkillMatrixOverlapPairDto,
  SkillMatrixQueryParams,
  SkillMatrixResponseDto,
  SkillMatrixSeverity,
  SkillMatrixSpofDto,
  SkillMatrixSpofKind,
  SkillMatrixSpofSeverity,
  SkillMatrixSummaryDto,
} from '../components/employee/employeeSkillMatrixTypes';

const ENV_SET = new Set<string>(SKILL_MATRIX_ENVIRONMENTS);
const STATUS_SET = new Set<string>(SKILL_MATRIX_EMPLOYEE_STATUSES);
const SPOF_KIND_SET = new Set<string>(SKILL_MATRIX_SPOF_KINDS);
const SEVERITY_SET = new Set<string>(SKILL_MATRIX_SEVERITIES);
const HANDOVER_CATEGORY_SET = new Set<string>(HANDOVER_ITEM_CATEGORIES);
const HANDOVER_ACTION_SET = new Set<string>(HANDOVER_ACTIONS);
const HANDOVER_READINESS_SET = new Set<string>(HANDOVER_READINESS_VALUES);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asNonNegInt(value: unknown, fallback = 0): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.trunc(n));
}

function asNullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    }
  }
  return out;
}

function asEnvArray(value: unknown): SkillMatrixEnvironment[] {
  if (!Array.isArray(value)) return [];
  const out: SkillMatrixEnvironment[] = [];
  const seen = new Set<SkillMatrixEnvironment>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const lower = item.trim().toLowerCase();
    if (!ENV_SET.has(lower)) continue;
    const env = lower as SkillMatrixEnvironment;
    if (seen.has(env)) continue;
    seen.add(env);
    out.push(env);
  }
  return out;
}

function normalizeEnv(raw: unknown): SkillMatrixEnvironment {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (ENV_SET.has(lower)) return lower as SkillMatrixEnvironment;
  }
  return 'prod';
}

function normalizeNullableEnv(raw: unknown): SkillMatrixEnvironment | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  return ENV_SET.has(lower) ? (lower as SkillMatrixEnvironment) : null;
}

function normalizeStatus(raw: unknown): SkillMatrixEmployeeStatus {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (STATUS_SET.has(lower)) return lower as SkillMatrixEmployeeStatus;
  }
  return 'published';
}

function normalizeGrade(raw: unknown): SkillMatrixEmployeeGrade {
  return raw === 'L2' ? 'L2' : 'L1';
}

function normalizeCoverageStatus(
  raw: unknown,
  activeEmployeeCount: number,
): SkillMatrixCoverageStatus {
  if (raw === 'gap' || raw === 'single_point' || raw === 'redundant') {
    return raw;
  }
  if (activeEmployeeCount <= 0) return 'gap';
  if (activeEmployeeCount === 1) return 'single_point';
  return 'redundant';
}

function normalizeSpofKind(raw: unknown): SkillMatrixSpofKind {
  if (typeof raw === 'string' && SPOF_KIND_SET.has(raw)) {
    return raw as SkillMatrixSpofKind;
  }
  return 'cron_trigger';
}

function normalizeSpofSeverity(raw: unknown): SkillMatrixSpofSeverity {
  if (raw === 'critical' || raw === 'high' || raw === 'medium') {
    return raw;
  }
  return 'high';
}

function normalizeGapSeverity(raw: unknown): SkillMatrixGapSeverity {
  if (raw === 'high' || raw === 'medium' || raw === 'low') {
    return raw;
  }
  return 'medium';
}

function normalizeSeverity(raw: unknown): SkillMatrixSeverity {
  if (typeof raw === 'string' && SEVERITY_SET.has(raw)) {
    return raw as SkillMatrixSeverity;
  }
  return 'medium';
}

function normalizeHandoverCategory(raw: unknown): HandoverItemCategory {
  if (typeof raw === 'string' && HANDOVER_CATEGORY_SET.has(raw)) {
    return raw as HandoverItemCategory;
  }
  return 'cron_trigger';
}

function normalizeHandoverAction(raw: unknown): HandoverAction {
  if (typeof raw === 'string' && HANDOVER_ACTION_SET.has(raw)) {
    return raw as HandoverAction;
  }
  return 'pause';
}

function normalizeHandoverReadiness(
  raw: unknown,
  safeToPause: boolean,
  blockerCount: number,
): HandoverReadiness {
  if (typeof raw === 'string' && HANDOVER_READINESS_SET.has(raw)) {
    return raw as HandoverReadiness;
  }
  if (blockerCount > 0) return 'blocked';
  return safeToPause ? 'safe' : 'needs_handover';
}

function normalizeEmployeeRow(
  raw: unknown,
  index: number,
): SkillMatrixEmployeeRowDto {
  const rec = asRecord(raw);
  const spofCount = asNonNegInt(rec.spofCount, 0);
  return {
    employeeId: asNullableString(rec.employeeId) ?? `emp-${index + 1}`,
    name: asNullableString(rec.name) ?? `Employee ${index + 1}`,
    title: asNullableString(rec.title),
    grade: normalizeGrade(rec.grade),
    status: normalizeStatus(rec.status),
    projectId: asNullableString(rec.projectId),
    currentVersionId: asNullableString(rec.currentVersionId),
    currentVersion: asNullableInt(rec.currentVersion),
    capabilities: asStringArray(rec.capabilities),
    boundEnvironments: asEnvArray(rec.boundEnvironments),
    envBindingCount: asNonNegInt(rec.envBindingCount, 0),
    activeTriggerCount: asNonNegInt(rec.activeTriggerCount, 0),
    activeTopicSubscriptionCount: asNonNegInt(rec.activeTopicSubscriptionCount, 0),
    activeOrchestrationSlotCount: asNonNegInt(rec.activeOrchestrationSlotCount, 0),
    activeGrantCount: asNonNegInt(rec.activeGrantCount, 0),
    spofCount,
    isSpofOwner: typeof rec.isSpofOwner === 'boolean' ? rec.isSpofOwner : spofCount > 0,
  };
}

function normalizeCapabilityColumn(
  raw: unknown,
  index: number,
): SkillMatrixCapabilityColumnDto {
  const rec = asRecord(raw);
  const key = asNullableString(rec.key) ?? `cap-${index + 1}`;
  const activeEmployeeCount = asNonNegInt(rec.activeEmployeeCount, 0);
  return {
    key,
    label: asNullableString(rec.label) ?? key,
    kind: asNullableString(rec.kind) ?? 'skill',
    visibility: asNullableString(rec.visibility) ?? 'global',
    enabled: rec.enabled !== false,
    declared: rec.declared !== false,
    activeEmployeeCount,
    environmentsCovered: asEnvArray(rec.environmentsCovered),
    coverageStatus: normalizeCoverageStatus(rec.coverageStatus, activeEmployeeCount),
  };
}

function normalizeCell(raw: unknown): SkillMatrixCellDto | null {
  const rec = asRecord(raw);
  const employeeId = asNullableString(rec.employeeId);
  const capabilityKey = asNullableString(rec.capabilityKey);
  if (!employeeId || !capabilityKey) return null;
  const environments = asEnvArray(rec.environments);
  return {
    employeeId,
    capabilityKey,
    environments,
    hasProd:
      typeof rec.hasProd === 'boolean'
        ? rec.hasProd
        : environments.includes('prod'),
    isSoleCapabilityCarrier: Boolean(rec.isSoleCapabilityCarrier),
  };
}

function normalizeSpof(raw: unknown, index: number): SkillMatrixSpofDto {
  const rec = asRecord(raw);
  return {
    id: asNullableString(rec.id) ?? `spof-${index + 1}`,
    kind: normalizeSpofKind(rec.kind),
    resourceId: asNullableString(rec.resourceId) ?? `res-${index + 1}`,
    resourceName: asNullableString(rec.resourceName) ?? `Resource ${index + 1}`,
    environment: normalizeEnv(rec.environment),
    ownerEmployeeId: asNullableString(rec.ownerEmployeeId) ?? '',
    ownerEmployeeName: asNullableString(rec.ownerEmployeeName) ?? 'Unknown',
    busFactor: Math.max(1, asNonNegInt(rec.busFactor, 1)),
    severity: normalizeSpofSeverity(rec.severity),
    requiredCapabilities: asStringArray(rec.requiredCapabilities),
    qualifiedBackupCount: asNonNegInt(rec.qualifiedBackupCount, 0),
    recommendedBackupEmployeeIds: asStringArray(rec.recommendedBackupEmployeeIds),
    detail: asNullableString(rec.detail) ?? '',
  };
}

function normalizeOverlapPair(raw: unknown): SkillMatrixOverlapPairDto | null {
  const rec = asRecord(raw);
  const employeeAId = asNullableString(rec.employeeAId);
  const employeeBId = asNullableString(rec.employeeBId);
  if (!employeeAId || !employeeBId) return null;
  return {
    employeeAId,
    employeeAName: asNullableString(rec.employeeAName) ?? employeeAId,
    employeeBId,
    employeeBName: asNullableString(rec.employeeBName) ?? employeeBId,
    jaccardPct: clampPercent(Number(rec.jaccardPct ?? 0)),
    capabilityOverlapPct: clampPercent(Number(rec.capabilityOverlapPct ?? 0)),
    environmentOverlapPct: clampPercent(Number(rec.environmentOverlapPct ?? 0)),
    sharedCapabilities: asStringArray(rec.sharedCapabilities),
    sharedEnvironments: asEnvArray(rec.sharedEnvironments),
    uniqueToA: asStringArray(rec.uniqueToA),
    uniqueToB: asStringArray(rec.uniqueToB),
    consolidationCandidate: Boolean(rec.consolidationCandidate),
    recommendation: asNullableString(rec.recommendation) ?? '',
  };
}

function normalizeCoverageGap(
  raw: unknown,
  index: number,
): SkillMatrixCoverageGapDto {
  const rec = asRecord(raw);
  const capabilityKey = asNullableString(rec.capabilityKey) ?? `gap-${index + 1}`;
  return {
    capabilityKey,
    label: asNullableString(rec.label) ?? capabilityKey,
    kind: asNullableString(rec.kind) ?? 'skill',
    visibility: asNullableString(rec.visibility) ?? 'global',
    severity: normalizeGapSeverity(rec.severity),
    owner: asNullableString(rec.owner),
    backer: asNullableString(rec.backer),
    draftEmployeeCount: asNonNegInt(rec.draftEmployeeCount, 0),
    reason: asNullableString(rec.reason) ?? '',
  };
}

function normalizeSummary(
  raw: unknown,
  employees: ReadonlyArray<SkillMatrixEmployeeRowDto>,
  columns: ReadonlyArray<SkillMatrixCapabilityColumnDto>,
  spofs: ReadonlyArray<SkillMatrixSpofDto>,
  overlapPairs: ReadonlyArray<SkillMatrixOverlapPairDto>,
  coverageGaps: ReadonlyArray<SkillMatrixCoverageGapDto>,
): SkillMatrixSummaryDto {
  const rec = asRecord(raw);
  const activeEmployeesFallback = employees.filter(
    (emp) => emp.status === 'published',
  ).length;
  const declaredFallback = columns.filter((col) => col.declared).length;
  const coveredFallback = columns.filter(
    (col) => col.activeEmployeeCount > 0,
  ).length;
  const coverageRateFallback =
    declaredFallback > 0
      ? clampPercent((coveredFallback / declaredFallback) * 100)
      : 100;

  return {
    totalEmployees: asNonNegInt(rec.totalEmployees, employees.length),
    activeEmployees: asNonNegInt(rec.activeEmployees, activeEmployeesFallback),
    declaredCapabilities: asNonNegInt(rec.declaredCapabilities, declaredFallback),
    coveredCapabilities: asNonNegInt(rec.coveredCapabilities, coveredFallback),
    coverageRatePct:
      typeof rec.coverageRatePct === 'number' && Number.isFinite(rec.coverageRatePct)
        ? clampPercent(rec.coverageRatePct)
        : coverageRateFallback,
    spofCount: asNonNegInt(rec.spofCount, spofs.length),
    criticalSpofCount: asNonNegInt(
      rec.criticalSpofCount,
      spofs.filter((s) => s.severity === 'critical').length,
    ),
    overlapPairCount: asNonNegInt(rec.overlapPairCount, overlapPairs.length),
    coverageGapCount: asNonNegInt(rec.coverageGapCount, coverageGaps.length),
    prodEmployeesCount: asNonNegInt(
      rec.prodEmployeesCount,
      employees.filter((emp) => emp.boundEnvironments.includes('prod')).length,
    ),
    scopedToGrants: Boolean(rec.scopedToGrants),
  };
}

function normalizeSkillMatrixResponse(raw: unknown): SkillMatrixResponseDto {
  const rec = asRecord(raw);
  const employees = Array.isArray(rec.employees)
    ? rec.employees.map((item, idx) => normalizeEmployeeRow(item, idx))
    : [];
  const capabilityColumns = Array.isArray(rec.capabilityColumns)
    ? rec.capabilityColumns.map((item, idx) => normalizeCapabilityColumn(item, idx))
    : [];
  const cells = Array.isArray(rec.cells)
    ? rec.cells
        .map((item) => normalizeCell(item))
        .filter((cell): cell is SkillMatrixCellDto => cell !== null)
    : [];
  const spofs = Array.isArray(rec.spofs)
    ? rec.spofs.map((item, idx) => normalizeSpof(item, idx))
    : [];
  const overlapPairs = Array.isArray(rec.overlapPairs)
    ? rec.overlapPairs
        .map((item) => normalizeOverlapPair(item))
        .filter((pair): pair is SkillMatrixOverlapPairDto => pair !== null)
    : [];
  const coverageGaps = Array.isArray(rec.coverageGaps)
    ? rec.coverageGaps.map((item, idx) => normalizeCoverageGap(item, idx))
    : [];

  return {
    employees,
    capabilityColumns,
    cells,
    spofs,
    overlapPairs,
    coverageGaps,
    summary: normalizeSummary(
      rec.summary,
      employees,
      capabilityColumns,
      spofs,
      overlapPairs,
      coverageGaps,
    ),
    degradedSources: asStringArray(rec.degradedSources),
    generatedAt: asNullableString(rec.generatedAt) ?? new Date().toISOString(),
  };
}

function normalizeBlocker(raw: unknown, index: number): HandoverBlockerDto {
  const rec = asRecord(raw);
  return {
    code: asNullableString(rec.code) ?? `BLOCKER_${index + 1}`,
    itemId: asNullableString(rec.itemId) ?? `item-${index + 1}`,
    category: normalizeHandoverCategory(rec.category),
    resourceName: asNullableString(rec.resourceName) ?? `Resource ${index + 1}`,
    environment: normalizeNullableEnv(rec.environment),
    severity: rec.severity === 'high' ? 'high' : 'critical',
    message: asNullableString(rec.message) ?? '',
    missingCapabilities: asStringArray(rec.missingCapabilities),
  };
}

function normalizeChecklistItem(
  raw: unknown,
  index: number,
): HandoverChecklistItemDto {
  const rec = asRecord(raw);
  const overlapPct =
    typeof rec.recommendedOverlapPct === 'number' &&
    Number.isFinite(rec.recommendedOverlapPct)
      ? clampPercent(rec.recommendedOverlapPct)
      : null;
  return {
    id: asNullableString(rec.id) ?? `chk-${index + 1}`,
    category: normalizeHandoverCategory(rec.category),
    resourceId: asNullableString(rec.resourceId) ?? `res-${index + 1}`,
    resourceName: asNullableString(rec.resourceName) ?? `Resource ${index + 1}`,
    environment: normalizeNullableEnv(rec.environment),
    priority: normalizeSeverity(rec.priority),
    hasQualifiedReplacement: Boolean(rec.hasQualifiedReplacement),
    isBlocker: Boolean(rec.isBlocker),
    requiredCapabilities: asStringArray(rec.requiredCapabilities),
    recommendedReplacementId: asNullableString(rec.recommendedReplacementId),
    recommendedReplacementName: asNullableString(rec.recommendedReplacementName),
    recommendedOverlapPct: overlapPct,
    actionRequired: asNullableString(rec.actionRequired) ?? '',
    metadata: asRecord(rec.metadata),
  };
}

function normalizeCandidate(raw: unknown, index: number): HandoverCandidateDto {
  const rec = asRecord(raw);
  return {
    employeeId: asNullableString(rec.employeeId) ?? `cand-${index + 1}`,
    name: asNullableString(rec.name) ?? `Candidate ${index + 1}`,
    title: asNullableString(rec.title),
    grade: normalizeGrade(rec.grade),
    status: normalizeStatus(rec.status),
    capabilityOverlapPct: clampPercent(Number(rec.capabilityOverlapPct ?? 0)),
    environmentMatchPct: clampPercent(Number(rec.environmentMatchPct ?? 0)),
    compositeScore: clampPercent(Number(rec.compositeScore ?? 0)),
    qualified: Boolean(rec.qualified),
    sharedCapabilities: asStringArray(rec.sharedCapabilities),
    missingCapabilities: asStringArray(rec.missingCapabilities),
    boundEnvironments: asEnvArray(rec.boundEnvironments),
    missingEnvironments: asEnvArray(rec.missingEnvironments),
    currentLoadCount: asNonNegInt(rec.currentLoadCount, 0),
  };
}

function normalizeTargetEmployee(
  raw: unknown,
  fallbackEmployeeId: string,
): HandoverTargetEmployeeDto {
  const rec = asRecord(raw);
  return {
    employeeId: asNullableString(rec.employeeId) ?? fallbackEmployeeId,
    name: asNullableString(rec.name) ?? fallbackEmployeeId,
    title: asNullableString(rec.title),
    grade: normalizeGrade(rec.grade),
    status: normalizeStatus(rec.status),
    projectId: asNullableString(rec.projectId),
    currentVersion: asNullableInt(rec.currentVersion),
    capabilities: asStringArray(rec.capabilities),
    boundEnvironments: asEnvArray(rec.boundEnvironments),
  };
}

function normalizeHandoverSummary(
  raw: unknown,
  blockers: ReadonlyArray<HandoverBlockerDto>,
  checklist: ReadonlyArray<HandoverChecklistItemDto>,
  candidates: ReadonlyArray<HandoverCandidateDto>,
): HandoverPlanSummaryDto {
  const rec = asRecord(raw);
  return {
    totalChecklistItems: asNonNegInt(rec.totalChecklistItems, checklist.length),
    blockerCount: asNonNegInt(rec.blockerCount, blockers.length),
    warningCount: asNonNegInt(
      rec.warningCount,
      checklist.filter((item) => !item.isBlocker).length,
    ),
    activeTriggerCount: asNonNegInt(rec.activeTriggerCount, 0),
    activeTopicSubscriptionCount: asNonNegInt(rec.activeTopicSubscriptionCount, 0),
    activeOrchestrationSlotCount: asNonNegInt(rec.activeOrchestrationSlotCount, 0),
    activeEnvBindingCount: asNonNegInt(rec.activeEnvBindingCount, 0),
    activeGrantCount: asNonNegInt(rec.activeGrantCount, 0),
    qualifiedCandidateCount: asNonNegInt(
      rec.qualifiedCandidateCount,
      candidates.filter((c) => c.qualified).length,
    ),
  };
}

function normalizeHandoverPlanResponse(
  raw: unknown,
  fallbackEmployeeId: string,
  fallbackAction: HandoverAction,
): HandoverPlanResponseDto {
  const rec = asRecord(raw);
  const blockers = Array.isArray(rec.blockers)
    ? rec.blockers.map((item, idx) => normalizeBlocker(item, idx))
    : [];
  const checklist = Array.isArray(rec.checklist)
    ? rec.checklist.map((item, idx) => normalizeChecklistItem(item, idx))
    : [];
  const candidates = Array.isArray(rec.candidates)
    ? rec.candidates.map((item, idx) => normalizeCandidate(item, idx))
    : [];
  const safeToPause =
    typeof rec.safeToPause === 'boolean'
      ? rec.safeToPause
      : blockers.length === 0 && checklist.length === 0;

  return {
    dryRun: true,
    action: normalizeHandoverAction(rec.action ?? fallbackAction),
    reason: asNullableString(rec.reason),
    targetEmployee: normalizeTargetEmployee(rec.targetEmployee, fallbackEmployeeId),
    safeToPause,
    readiness: normalizeHandoverReadiness(
      rec.readiness,
      safeToPause,
      blockers.length,
    ),
    summary: normalizeHandoverSummary(rec.summary, blockers, checklist, candidates),
    blockers,
    checklist,
    candidates,
    degradedSources: asStringArray(rec.degradedSources),
    generatedAt: asNullableString(rec.generatedAt) ?? new Date().toISOString(),
  };
}

function buildSkillMatrixParams(
  query?: SkillMatrixQueryParams,
): Record<string, string | number | boolean> | undefined {
  if (!query) return undefined;
  const params: Record<string, string | number | boolean> = {};
  if (query.environment && ENV_SET.has(query.environment)) {
    params.environment = query.environment;
  }
  if (query.status) {
    params.status = query.status;
  }
  const trimmedCap = query.capability?.trim();
  if (trimmedCap) {
    params.capability = trimmedCap;
  }
  const trimmedProj = query.projectId?.trim();
  if (trimmedProj) {
    params.projectId = trimmedProj;
  }
  if (typeof query.spofOnly === 'boolean') {
    params.spofOnly = query.spofOnly;
  }
  if (
    typeof query.overlapThresholdPct === 'number' &&
    Number.isFinite(query.overlapThresholdPct)
  ) {
    params.overlapThresholdPct = Math.max(
      50,
      Math.min(100, Math.round(query.overlapThresholdPct)),
    );
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/**
 * Fetches the fleet-wide digital employee skill coverage matrix, SPOF diagnostics,
 * high-overlap pairs, and uncovered capability gaps.
 */
export async function fetchEmployeeSkillMatrix(
  query?: SkillMatrixQueryParams,
  signal?: AbortSignal,
): Promise<SkillMatrixResponseDto> {
  const params = buildSkillMatrixParams(query);
  const raw = await client.get<unknown>('/employees/skill-matrix', {
    ...(params ? { params } : {}),
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizeSkillMatrixResponse(raw);
}

/**
 * Generates a read-only dry-run safe handover / offboarding plan for the target
 * digital employee (ADMIN-only on backend).
 */
export async function generateEmployeeHandoverPlan(
  employeeId: string,
  payload?: HandoverPlanRequestDto,
  signal?: AbortSignal,
): Promise<HandoverPlanResponseDto> {
  const safeEmpId = employeeId.trim();
  const action: HandoverAction = payload?.action ?? 'pause';
  const body: HandoverPlanRequestDto = {};
  if (payload?.targetEnvironment && ENV_SET.has(payload.targetEnvironment)) {
    body.targetEnvironment = payload.targetEnvironment;
  }
  if (payload?.action) {
    body.action = payload.action;
  }
  const trimmedReason = payload?.reason?.trim();
  if (trimmedReason) {
    body.reason = trimmedReason.slice(0, 500);
  }
  if (typeof payload?.includeDraftCandidates === 'boolean') {
    body.includeDraftCandidates = payload.includeDraftCandidates;
  }
  if (
    typeof payload?.minOverlapPct === 'number' &&
    Number.isFinite(payload.minOverlapPct)
  ) {
    body.minOverlapPct = Math.max(
      0,
      Math.min(100, Math.round(payload.minOverlapPct)),
    );
  }

  const raw = await client.post<unknown>(
    `/employees/skill-matrix/${encodeURIComponent(safeEmpId)}/handover-plan`,
    body,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeHandoverPlanResponse(raw, safeEmpId, action);
}

export const employeeSkillMatrixApi = {
  getMatrix: fetchEmployeeSkillMatrix,
  generateHandoverPlan: generateEmployeeHandoverPlan,
  defaultOverlapThresholdPct: DEFAULT_OVERLAP_THRESHOLD_PCT,
};
