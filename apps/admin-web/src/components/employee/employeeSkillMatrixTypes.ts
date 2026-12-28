/**
 * Types, constants, and pure domain helpers for the Digital Employee Skill Matrix
 * & Safe Handover Planner Drawer.
 *
 * Mirrors `apps/admin-api/src/modules/employee/skill-matrix/` DTO contracts.
 * Kept outside `src/api/` so `src/api/employeeSkillMatrix.ts` only uses
 * `export type` re-exports and introduces zero `check-web-type-drift` entries.
 */

export const SKILL_MATRIX_ENVIRONMENTS = ['dev', 'staging', 'prod'] as const;
export type SkillMatrixEnvironment = (typeof SKILL_MATRIX_ENVIRONMENTS)[number];

export const SKILL_MATRIX_EMPLOYEE_STATUSES = [
  'draft',
  'published',
  'archived',
] as const;
export type SkillMatrixEmployeeStatus =
  (typeof SKILL_MATRIX_EMPLOYEE_STATUSES)[number];

export type SkillMatrixEmployeeStatusFilter =
  | SkillMatrixEmployeeStatus
  | 'all';

export const SKILL_MATRIX_SPOF_KINDS = [
  'cron_trigger',
  'topic_subscription',
  'orchestration_slot',
] as const;
export type SkillMatrixSpofKind = (typeof SKILL_MATRIX_SPOF_KINDS)[number];

export const SKILL_MATRIX_SEVERITIES = [
  'critical',
  'high',
  'medium',
  'low',
] as const;
export type SkillMatrixSeverity = (typeof SKILL_MATRIX_SEVERITIES)[number];

export type SkillMatrixSpofSeverity = 'critical' | 'high' | 'medium';
export type SkillMatrixGapSeverity = 'high' | 'medium' | 'low';
export type SkillMatrixCoverageStatus = 'gap' | 'single_point' | 'redundant';
export type SkillMatrixEmployeeGrade = 'L1' | 'L2';

export const HANDOVER_ITEM_CATEGORIES = [
  'cron_trigger',
  'topic_subscription',
  'orchestration_slot',
  'env_binding',
  'user_grant',
] as const;
export type HandoverItemCategory = (typeof HANDOVER_ITEM_CATEGORIES)[number];

export const HANDOVER_ACTIONS = ['pause', 'archive'] as const;
export type HandoverAction = (typeof HANDOVER_ACTIONS)[number];

export const HANDOVER_READINESS_VALUES = [
  'safe',
  'needs_handover',
  'blocked',
] as const;
export type HandoverReadiness = (typeof HANDOVER_READINESS_VALUES)[number];

export const DEFAULT_OVERLAP_THRESHOLD_PCT = 80;
export const DEFAULT_MIN_CANDIDATE_OVERLAP_PCT = 50;

export interface SkillMatrixQueryParams {
  environment?: SkillMatrixEnvironment;
  status?: SkillMatrixEmployeeStatusFilter;
  capability?: string;
  projectId?: string;
  spofOnly?: boolean;
  overlapThresholdPct?: number;
}

export interface SkillMatrixEmployeeRowDto {
  employeeId: string;
  name: string;
  title: string | null;
  grade: SkillMatrixEmployeeGrade;
  status: SkillMatrixEmployeeStatus;
  projectId: string | null;
  currentVersionId: string | null;
  currentVersion: number | null;
  capabilities: string[];
  boundEnvironments: SkillMatrixEnvironment[];
  envBindingCount: number;
  activeTriggerCount: number;
  activeTopicSubscriptionCount: number;
  activeOrchestrationSlotCount: number;
  activeGrantCount: number;
  spofCount: number;
  isSpofOwner: boolean;
}

export interface SkillMatrixCapabilityColumnDto {
  key: string;
  label: string;
  kind: string;
  visibility: string;
  enabled: boolean;
  declared: boolean;
  activeEmployeeCount: number;
  environmentsCovered: SkillMatrixEnvironment[];
  coverageStatus: SkillMatrixCoverageStatus;
}

export interface SkillMatrixCellDto {
  employeeId: string;
  capabilityKey: string;
  environments: SkillMatrixEnvironment[];
  hasProd: boolean;
  isSoleCapabilityCarrier: boolean;
}

export interface SkillMatrixSpofDto {
  id: string;
  kind: SkillMatrixSpofKind;
  resourceId: string;
  resourceName: string;
  environment: SkillMatrixEnvironment;
  ownerEmployeeId: string;
  ownerEmployeeName: string;
  busFactor: number;
  severity: SkillMatrixSpofSeverity;
  requiredCapabilities: string[];
  qualifiedBackupCount: number;
  recommendedBackupEmployeeIds: string[];
  detail: string;
}

export interface SkillMatrixOverlapPairDto {
  employeeAId: string;
  employeeAName: string;
  employeeBId: string;
  employeeBName: string;
  jaccardPct: number;
  capabilityOverlapPct: number;
  environmentOverlapPct: number;
  sharedCapabilities: string[];
  sharedEnvironments: SkillMatrixEnvironment[];
  uniqueToA: string[];
  uniqueToB: string[];
  consolidationCandidate: boolean;
  recommendation: string;
}

export interface SkillMatrixCoverageGapDto {
  capabilityKey: string;
  label: string;
  kind: string;
  visibility: string;
  severity: SkillMatrixGapSeverity;
  owner: string | null;
  backer: string | null;
  draftEmployeeCount: number;
  reason: string;
}

export interface SkillMatrixSummaryDto {
  totalEmployees: number;
  activeEmployees: number;
  declaredCapabilities: number;
  coveredCapabilities: number;
  coverageRatePct: number;
  spofCount: number;
  criticalSpofCount: number;
  overlapPairCount: number;
  coverageGapCount: number;
  prodEmployeesCount: number;
  scopedToGrants: boolean;
}

export interface SkillMatrixResponseDto {
  employees: SkillMatrixEmployeeRowDto[];
  capabilityColumns: SkillMatrixCapabilityColumnDto[];
  cells: SkillMatrixCellDto[];
  spofs: SkillMatrixSpofDto[];
  overlapPairs: SkillMatrixOverlapPairDto[];
  coverageGaps: SkillMatrixCoverageGapDto[];
  summary: SkillMatrixSummaryDto;
  degradedSources: string[];
  generatedAt: string;
}

export interface HandoverPlanRequestDto {
  targetEnvironment?: SkillMatrixEnvironment;
  action?: HandoverAction;
  reason?: string;
  includeDraftCandidates?: boolean;
  minOverlapPct?: number;
}

export interface HandoverTargetEmployeeDto {
  employeeId: string;
  name: string;
  title: string | null;
  grade: SkillMatrixEmployeeGrade;
  status: SkillMatrixEmployeeStatus;
  projectId: string | null;
  currentVersion: number | null;
  capabilities: string[];
  boundEnvironments: SkillMatrixEnvironment[];
}

export interface HandoverPlanSummaryDto {
  totalChecklistItems: number;
  blockerCount: number;
  warningCount: number;
  activeTriggerCount: number;
  activeTopicSubscriptionCount: number;
  activeOrchestrationSlotCount: number;
  activeEnvBindingCount: number;
  activeGrantCount: number;
  qualifiedCandidateCount: number;
}

export interface HandoverBlockerDto {
  code: string;
  itemId: string;
  category: HandoverItemCategory;
  resourceName: string;
  environment: SkillMatrixEnvironment | null;
  severity: 'critical' | 'high';
  message: string;
  missingCapabilities: string[];
}

export interface HandoverChecklistItemDto {
  id: string;
  category: HandoverItemCategory;
  resourceId: string;
  resourceName: string;
  environment: SkillMatrixEnvironment | null;
  priority: SkillMatrixSeverity;
  hasQualifiedReplacement: boolean;
  isBlocker: boolean;
  requiredCapabilities: string[];
  recommendedReplacementId: string | null;
  recommendedReplacementName: string | null;
  recommendedOverlapPct: number | null;
  actionRequired: string;
  metadata: Record<string, unknown>;
}

export interface HandoverCandidateDto {
  employeeId: string;
  name: string;
  title: string | null;
  grade: SkillMatrixEmployeeGrade;
  status: SkillMatrixEmployeeStatus;
  capabilityOverlapPct: number;
  environmentMatchPct: number;
  compositeScore: number;
  qualified: boolean;
  sharedCapabilities: string[];
  missingCapabilities: string[];
  boundEnvironments: SkillMatrixEnvironment[];
  missingEnvironments: SkillMatrixEnvironment[];
  currentLoadCount: number;
}

export interface HandoverPlanResponseDto {
  dryRun: true;
  action: HandoverAction;
  reason: string | null;
  targetEmployee: HandoverTargetEmployeeDto;
  safeToPause: boolean;
  readiness: HandoverReadiness;
  summary: HandoverPlanSummaryDto;
  blockers: HandoverBlockerDto[];
  checklist: HandoverChecklistItemDto[];
  candidates: HandoverCandidateDto[];
  degradedSources: string[];
  generatedAt: string;
}

export interface EmployeeSkillMatrixDrawerProps {
  open: boolean;
  canManage?: boolean;
  initialEmployeeId?: string;
  onClose: () => void;
}

export type SkillMatrixCellTone =
  | 'empty'
  | 'spof-prod'
  | 'spof-nonprod'
  | 'prod'
  | 'nonprod';

export interface FilteredMatrixView {
  employees: SkillMatrixEmployeeRowDto[];
  capabilityColumns: SkillMatrixCapabilityColumnDto[];
}

export function buildCellLookupKey(
  employeeId: string,
  capabilityKey: string,
): string {
  return `${employeeId}::${capabilityKey}`;
}

export function indexMatrixCells(
  cells: ReadonlyArray<SkillMatrixCellDto>,
): Map<string, SkillMatrixCellDto> {
  const map = new Map<string, SkillMatrixCellDto>();
  for (const cell of cells) {
    map.set(buildCellLookupKey(cell.employeeId, cell.capabilityKey), cell);
  }
  return map;
}

export function resolveCellTone(
  cell: SkillMatrixCellDto | undefined,
): SkillMatrixCellTone {
  if (!cell) return 'empty';
  if (cell.isSoleCapabilityCarrier) {
    return cell.hasProd ? 'spof-prod' : 'spof-nonprod';
  }
  return cell.hasProd ? 'prod' : 'nonprod';
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function formatPercent(value: number): string {
  return `${clampPercent(value)}%`;
}

/**
 * Pure client-side search & SPOF refinement over a loaded SkillMatrixResponseDto.
 * Matches capability key/label/kind as well as employee name/title/id so operators
 * can quickly isolate either a capability bottleneck or a specific digital employee.
 */
export function filterMatrixView(
  matrix: SkillMatrixResponseDto | null,
  rawQuery: string,
  spofOnly: boolean,
): FilteredMatrixView {
  if (!matrix) {
    return { employees: [], capabilityColumns: [] };
  }

  const baseEmployees = spofOnly
    ? matrix.employees.filter((emp) => emp.isSpofOwner || emp.spofCount > 0)
    : matrix.employees;

  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return {
      employees: baseEmployees,
      capabilityColumns: matrix.capabilityColumns,
    };
  }

  const matchedColumns = matrix.capabilityColumns.filter(
    (col) =>
      col.key.toLowerCase().includes(query) ||
      col.label.toLowerCase().includes(query) ||
      col.kind.toLowerCase().includes(query),
  );
  const matchedColKeys = new Set(matchedColumns.map((col) => col.key));

  const matchedEmployeesByIdentity = baseEmployees.filter(
    (emp) =>
      emp.name.toLowerCase().includes(query) ||
      (emp.title ?? '').toLowerCase().includes(query) ||
      emp.employeeId.toLowerCase().includes(query),
  );

  // If the query matches capabilities, narrow columns to matching capabilities and
  // retain employees who either match by identity or hold at least one matched capability.
  if (matchedColumns.length > 0) {
    const identityIds = new Set(matchedEmployeesByIdentity.map((e) => e.employeeId));
    const relevantEmployees = baseEmployees.filter(
      (emp) =>
        identityIds.has(emp.employeeId) ||
        emp.capabilities.some((cap) => matchedColKeys.has(cap)),
    );
    return {
      employees: relevantEmployees.length > 0 ? relevantEmployees : baseEmployees,
      capabilityColumns: matchedColumns,
    };
  }

  // Otherwise filter rows by employee identity and keep all columns for context.
  return {
    employees: matchedEmployeesByIdentity,
    capabilityColumns: matrix.capabilityColumns,
  };
}

/**
 * Builds a deterministic, copy-ready Markdown handover checklist for operators
 * and change-management tickets. Strictly contains non-secret operational metadata.
 */
export function buildHandoverChecklistMarkdown(
  plan: HandoverPlanResponseDto,
  locale: 'zh' | 'en',
): string {
  const isEn = locale === 'en';
  const emp = plan.targetEmployee;
  const actionLabel =
    plan.action === 'archive'
      ? isEn
        ? 'Archive / Offboard'
        : '归档下线'
      : isEn
        ? 'Pause Duty'
        : '暂停值守';
  const verdictLabel = plan.safeToPause
    ? isEn
      ? 'SAFE TO PAUSE'
      : '可安全暂停'
    : plan.readiness === 'blocked'
      ? isEn
        ? 'BLOCKED - DO NOT PAUSE'
        : '已阻断 - 请勿直接暂停'
      : isEn
        ? 'NEEDS HANDOVER BEFORE PAUSE'
        : '需完成交接后再暂停';

  const lines: string[] = [];
  lines.push(
    isEn
      ? `# Safe Handover Checklist: ${emp.name}`
      : `# 数字员工安全交接清单：${emp.name}`,
  );
  lines.push('');
  lines.push(
    isEn
      ? `- **Employee ID**: \`${emp.employeeId}\``
      : `- **员工 ID**：\`${emp.employeeId}\``,
  );
  lines.push(
    isEn
      ? `- **Planned Action**: ${actionLabel} (Dry-Run)`
      : `- **计划动作**：${actionLabel}（只读预演）`,
  );
  lines.push(
    isEn
      ? `- **Verdict**: ${verdictLabel} (\`safeToPause=${String(plan.safeToPause)}\`, \`readiness=${plan.readiness}\`)`
      : `- **安全结论**：${verdictLabel}（\`safeToPause=${String(plan.safeToPause)}\`，\`readiness=${plan.readiness}\`）`,
  );
  if (plan.reason) {
    lines.push(
      isEn ? `- **Reason**: ${plan.reason}` : `- **变更说明**：${plan.reason}`,
    );
  }
  lines.push(
    isEn
      ? `- **Generated At**: ${plan.generatedAt}`
      : `- **生成时间**：${plan.generatedAt}`,
  );
  lines.push('');

  lines.push(
    isEn
      ? `## Hard Blockers (${plan.blockers.length})`
      : `## 硬性阻断项（${plan.blockers.length}）`,
  );
  if (plan.blockers.length === 0) {
    lines.push(isEn ? '- None' : '- 无硬性阻断项');
  } else {
    for (const blocker of plan.blockers) {
      const envPart = blocker.environment ? ` [${blocker.environment}]` : '';
      const missingPart =
        blocker.missingCapabilities.length > 0
          ? isEn
            ? ` | Missing capabilities: ${blocker.missingCapabilities.join(', ')}`
            : ` | 缺失能力：${blocker.missingCapabilities.join(', ')}`
          : '';
      lines.push(
        `- **[${blocker.severity.toUpperCase()}]** \`${blocker.code}\` ${blocker.resourceName}${envPart} - ${blocker.message}${missingPart}`,
      );
    }
  }
  lines.push('');

  lines.push(
    isEn
      ? `## Ranked Replacement Candidates (${plan.candidates.length})`
      : `## 候选接替员工排序（${plan.candidates.length}）`,
  );
  if (plan.candidates.length === 0) {
    lines.push(
      isEn
        ? '- No eligible replacement candidates found.'
        : '- 未找到符合条件的接替候选员工。',
    );
  } else {
    plan.candidates.forEach((cand, idx) => {
      const qualifiedTag = cand.qualified
        ? isEn
          ? 'Qualified'
          : '满足接替条件'
        : isEn
          ? 'Partial'
          : '部分匹配';
      lines.push(
        `${idx + 1}. **${cand.name}** (\`${cand.employeeId}\`, ${cand.grade}, ${qualifiedTag}) - Capability Match: ${formatPercent(cand.capabilityOverlapPct)}, Env Match: ${formatPercent(cand.environmentMatchPct)}, Composite: ${formatPercent(cand.compositeScore)}`,
      );
    });
  }
  lines.push('');

  lines.push(
    isEn
      ? `## Handover Action Checklist (${plan.checklist.length})`
      : `## 交接执行清单（${plan.checklist.length}）`,
  );
  if (plan.checklist.length === 0) {
    lines.push(
      isEn
        ? '- [x] No active operational surfaces require handover.'
        : '- [x] 无活跃运行面需要移交。',
    );
  } else {
    for (const item of plan.checklist) {
      const envPart = item.environment ? `[${item.environment}] ` : '';
      const blockerFlag = item.isBlocker ? '[BLOCKER] ' : '';
      const replacementPart = item.recommendedReplacementName
        ? isEn
          ? ` -> Transfer to ${item.recommendedReplacementName}${item.recommendedOverlapPct !== null ? ` (${formatPercent(item.recommendedOverlapPct)} match)` : ''}`
          : ` -> 建议移交至 ${item.recommendedReplacementName}${item.recommendedOverlapPct !== null ? `（匹配度 ${formatPercent(item.recommendedOverlapPct)}）` : ''}`
        : isEn
          ? ' -> No qualified replacement assigned'
          : ' -> 暂无合格接替员工';
      lines.push(
        `- [ ] ${blockerFlag}[${item.priority.toUpperCase()}] (${item.category}) ${envPart}${item.resourceName}${replacementPart}: ${item.actionRequired}`,
      );
    }
  }

  return lines.join('\n');
}
