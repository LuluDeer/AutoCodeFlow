// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1595 > 900、buildSkillMatrix@L483 函数体 649 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  type CapabilityCoverageStatus,
  type HandoverAction,
  type HandoverBlockerDto,
  type HandoverCandidateDto,
  type HandoverChecklistItemDto,
  type HandoverPlanResponseDto,
  type HandoverReadiness,
  type SkillMatrixCapabilityColumnDto,
  type SkillMatrixCellDto,
  type SkillMatrixCoverageGapDto,
  type SkillMatrixEmployeeRowDto,
  type SkillMatrixEmployeeStatus,
  type SkillMatrixEnvironment,
  type SkillMatrixOverlapPairDto,
  type SkillMatrixResponseDto,
  type SkillMatrixSeverity,
  type SkillMatrixSpofDto,
  type SkillMatrixStatusFilter,
  SKILL_MATRIX_ENVIRONMENTS,
} from "./dto/skill-matrix.dto";

/**
 * Pure Fleet Capability Matrix, SPOF Overlap Analyzer & Safe Handover Engine.
 *
 * Strictly side-effect-free and DB-agnostic (zero NestJS / TypeORM imports) so all
 * fleet governance computations are deterministic and directly unit-testable.
 */

export const DEFAULT_OVERLAP_THRESHOLD_PCT = 80;
export const DEFAULT_MIN_HANDOVER_OVERLAP_PCT = 50;
const SPOF_BACKUP_MIN_COVERAGE_PCT = 80;

const ENV_RANK: Record<SkillMatrixEnvironment, number> = {
  dev: 0,
  staging: 1,
  prod: 2,
};

const SEVERITY_RANK: Record<SkillMatrixSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const PROD_TOKEN_RE = /(?:^|[_\-\s:/.])(prod|production|prd)(?:$|[_\-\s:/.])/i;
const STAGING_TOKEN_RE =
  /(?:^|[_\-\s:/.])(staging|stage|stg|uat|preprod|pre_prod)(?:$|[_\-\s:/.])/i;
const DEV_TOKEN_RE =
  /(?:^|[_\-\s:/.])(dev|development|local|sandbox|test|qa)(?:$|[_\-\s:/.])/i;

// ── Pure Input Contracts ────────────────────────────────────────────────────

export interface SkillMatrixEmployeeInput {
  id: string;
  name: string;
  title?: string | null;
  grade?: string | null;
  status: SkillMatrixEmployeeStatus;
  projectId?: string | null;
  currentVersionId?: string | null;
  currentVersion?: number | null;
  capabilities: readonly string[];
  /** Optional pre-resolved or explicit environment tags. */
  environments?: readonly SkillMatrixEnvironment[];
  /** Active, non-expired grant count (used for matrix row telemetry). */
  activeGrantCount?: number;
}

export interface SkillMatrixEnvBindingInput {
  id: string;
  employeeId: string;
  envKey: string;
  valueKind: string;
  credentialId?: string | null;
  description?: string | null;
  enabled: boolean;
  /** Optional explicit environment tag (when omitted, inferred from envKey/description/status). */
  environment?: SkillMatrixEnvironment | null;
}

export interface SkillMatrixCapabilityInput {
  key: string;
  label?: string | null;
  kind?: string | null;
  visibility?: string | null;
  enabled?: boolean;
  owner?: string | null;
  backer?: string | null;
}

export interface SkillMatrixTriggerInput {
  id: string;
  kind: "cron_trigger" | "topic_subscription";
  employeeId: string;
  name?: string | null;
  cronExpression?: string | null;
  timezone?: string | null;
  topicPattern?: string | null;
  /** Optional slot/group identifier; multiple active employees in the same slot raise bus factor > 1. */
  slotKey?: string | null;
  environment?: SkillMatrixEnvironment | null;
  requiredCapabilities?: readonly string[];
  enabled: boolean;
  recentRunCount?: number;
  consecutiveFailures?: number;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
  matchCount?: number;
}

export interface SkillMatrixGraphNodeInput {
  id: string;
  graphId: string;
  graphName: string;
  graphVersion?: number | null;
  graphStatus: string;
  graphOwnerEmployeeId?: string | null;
  nodeKey: string;
  nodeType: string;
  employeeId: string | null;
  fallbackEmployeeIds?: readonly string[];
  slotRole?: string | null;
  environment?: SkillMatrixEnvironment | null;
  requiredCapabilities?: readonly string[];
  slaMs?: number | null;
}

export interface HandoverGrantInput {
  id: string;
  employeeId: string;
  principalKind: string;
  userId?: number | null;
  principalRef?: string | null;
  capabilitySubset?: readonly string[];
  expiryAt?: string | null;
  grantedBy?: string | null;
  grantedAt?: string | null;
}

export interface HandoverOwnedGraphInput {
  graphId: string;
  graphName: string;
  graphVersion?: number | null;
  environment?: SkillMatrixEnvironment | null;
}

export interface HandoverDependenciesInput {
  triggers: readonly SkillMatrixTriggerInput[];
  graphNodes: readonly SkillMatrixGraphNodeInput[];
  envBindings: readonly SkillMatrixEnvBindingInput[];
  grants: readonly HandoverGrantInput[];
  ownedGraphs?: readonly HandoverOwnedGraphInput[];
}

export interface BuildSkillMatrixOptions {
  environment?: SkillMatrixEnvironment;
  status?: SkillMatrixStatusFilter;
  capability?: string;
  spofOnly?: boolean;
  overlapThresholdPct?: number;
  scopedToGrants?: boolean;
  degradedSources?: readonly string[];
  generatedAt?: string;
}

export interface BuildHandoverPlanOptions {
  targetEnvironment?: SkillMatrixEnvironment;
  action?: HandoverAction;
  reason?: string | null;
  includeDraftCandidates?: boolean;
  minOverlapPct?: number;
  /** Operational load (active triggers + topic subscriptions + orchestration slots) per candidate employee ID. */
  candidateLoadByEmployeeId?: ReadonlyMap<string, number>;
  /** All fleet env bindings keyed by employeeId, used to derive candidate bound environments accurately. */
  candidateBindingsByEmployeeId?: ReadonlyMap<
    string,
    readonly SkillMatrixEnvBindingInput[]
  >;
  degradedSources?: readonly string[];
  generatedAt?: string;
}

// ── Pure Normalization & Environment Helpers ────────────────────────────────

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function isSkillMatrixEnvironment(
  value: unknown,
): value is SkillMatrixEnvironment {
  return value === "dev" || value === "staging" || value === "prod";
}

export function normalizeCapabilityList(
  raw: readonly string[] | null | undefined,
): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed) seen.add(trimmed);
  }
  return Array.from(seen).sort((a, b) => a.localeCompare(b));
}

export function normalizeEnvironments(
  envs: Iterable<SkillMatrixEnvironment>,
): SkillMatrixEnvironment[] {
  const seen = new Set<SkillMatrixEnvironment>();
  for (const env of envs) {
    if (isSkillMatrixEnvironment(env)) {
      seen.add(env);
    }
  }
  return Array.from(seen).sort((a, b) => ENV_RANK[a] - ENV_RANK[b]);
}

function normalizeGrade(grade: string | null | undefined): "L1" | "L2" {
  return grade === "L2" ? "L2" : "L1";
}

/**
 * Infers a target environment (`dev` | `staging` | `prod`) from an env key,
 * description, topic pattern, or label. Returns `null` when no explicit token is found.
 */
export function inferEnvironmentFromText(
  ...texts: Array<string | null | undefined>
): SkillMatrixEnvironment | null {
  for (const raw of texts) {
    if (typeof raw !== "string") continue;
    const text = raw.trim();
    if (!text) continue;
    if (PROD_TOKEN_RE.test(text)) return "prod";
    if (STAGING_TOKEN_RE.test(text)) return "staging";
    if (DEV_TOKEN_RE.test(text)) return "dev";
  }
  return null;
}

export function defaultEnvironmentForStatus(
  status: SkillMatrixEmployeeStatus,
): SkillMatrixEnvironment {
  return status === "published" ? "prod" : "dev";
}

export function resolveBindingEnvironment(
  binding: SkillMatrixEnvBindingInput,
  employeeStatus: SkillMatrixEmployeeStatus,
): SkillMatrixEnvironment {
  if (isSkillMatrixEnvironment(binding.environment)) {
    return binding.environment;
  }
  const inferred = inferEnvironmentFromText(
    binding.envKey,
    binding.description,
  );
  return inferred ?? defaultEnvironmentForStatus(employeeStatus);
}

export function resolveTriggerEnvironment(
  trigger: SkillMatrixTriggerInput,
  ownerEnvs: readonly SkillMatrixEnvironment[],
  ownerStatus: SkillMatrixEmployeeStatus,
): SkillMatrixEnvironment {
  if (isSkillMatrixEnvironment(trigger.environment)) {
    return trigger.environment;
  }
  const inferred = inferEnvironmentFromText(
    trigger.slotKey,
    trigger.topicPattern,
    trigger.name,
  );
  if (inferred) return inferred;
  if (ownerEnvs.includes("prod")) return "prod";
  if (ownerEnvs.includes("staging")) return "staging";
  if (ownerEnvs.includes("dev")) return "dev";
  return defaultEnvironmentForStatus(ownerStatus);
}

export function resolveGraphNodeEnvironment(
  node: SkillMatrixGraphNodeInput,
  ownerEnvs: readonly SkillMatrixEnvironment[],
  ownerStatus: SkillMatrixEmployeeStatus,
): SkillMatrixEnvironment {
  if (isSkillMatrixEnvironment(node.environment)) {
    return node.environment;
  }
  const inferred = inferEnvironmentFromText(
    node.graphName,
    node.nodeKey,
    node.slotRole,
  );
  if (inferred) return inferred;
  if (ownerEnvs.includes("prod")) return "prod";
  if (ownerEnvs.includes("staging")) return "staging";
  if (ownerEnvs.includes("dev")) return "dev";
  return defaultEnvironmentForStatus(ownerStatus);
}

export function resolveEmployeeEnvironments(
  employee: SkillMatrixEmployeeInput,
  bindings: readonly SkillMatrixEnvBindingInput[],
  triggers: readonly SkillMatrixTriggerInput[] = [],
  graphNodes: readonly SkillMatrixGraphNodeInput[] = [],
): SkillMatrixEnvironment[] {
  const envs = new Set<SkillMatrixEnvironment>();

  if (Array.isArray(employee.environments)) {
    for (const env of employee.environments) {
      if (isSkillMatrixEnvironment(env)) envs.add(env);
    }
  }

  for (const binding of bindings) {
    if (!binding.enabled) continue;
    envs.add(resolveBindingEnvironment(binding, employee.status));
  }

  for (const trigger of triggers) {
    if (!trigger.enabled) continue;
    if (isSkillMatrixEnvironment(trigger.environment)) {
      envs.add(trigger.environment);
    } else {
      const inferred = inferEnvironmentFromText(
        trigger.slotKey,
        trigger.topicPattern,
        trigger.name,
      );
      if (inferred) {
        envs.add(inferred);
      } else if (employee.status === "published") {
        envs.add("prod");
      }
    }
  }

  for (const node of graphNodes) {
    if (node.graphStatus !== "active") continue;
    if (isSkillMatrixEnvironment(node.environment)) {
      envs.add(node.environment);
    } else {
      const inferred = inferEnvironmentFromText(
        node.graphName,
        node.nodeKey,
        node.slotRole,
      );
      if (inferred) {
        envs.add(inferred);
      } else if (employee.status === "published") {
        envs.add("prod");
      }
    }
  }

  if (envs.size === 0) {
    if (employee.status === "published") {
      envs.add("prod");
    } else if (employee.status === "draft") {
      envs.add("dev");
    }
  }

  return normalizeEnvironments(envs);
}

/** Computes Jaccard similarity (`0..100`, 1 decimal) between two string sets. */
export function computeJaccardPct(
  setA: ReadonlySet<string>,
  setB: ReadonlySet<string>,
): number {
  const unionSize = new Set([...setA, ...setB]).size;
  if (unionSize === 0) return 0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  return round1((intersection / unionSize) * 100);
}

/**
 * Computes directional coverage (`0..100`, 1 decimal): what fraction of
 * `required` items are covered by `candidate`.
 */
export function computeDirectionalCoveragePct(
  required: ReadonlySet<string>,
  candidate: ReadonlySet<string>,
): number {
  if (required.size === 0) return 100;
  let covered = 0;
  for (const item of required) {
    if (candidate.has(item)) covered += 1;
  }
  return round1((covered / required.size) * 100);
}

// ── Internal Enriched Employee Representation ───────────────────────────────

interface ResolvedEmployeeRecord {
  id: string;
  name: string;
  title: string | null;
  grade: "L1" | "L2";
  status: SkillMatrixEmployeeStatus;
  projectId: string | null;
  currentVersionId: string | null;
  currentVersion: number | null;
  capabilities: string[];
  capabilitySet: Set<string>;
  boundEnvironments: SkillMatrixEnvironment[];
  environmentSet: Set<SkillMatrixEnvironment>;
  envBindingCount: number;
  activeTriggerCount: number;
  activeTopicSubscriptionCount: number;
  activeOrchestrationSlotCount: number;
  activeGrantCount: number;
}

function findQualifiedSpofBackups(
  owner: ResolvedEmployeeRecord,
  activeEmployees: readonly ResolvedEmployeeRecord[],
  environment: SkillMatrixEnvironment,
  explicitRequiredCapabilities: readonly string[],
): string[] {
  const explicitSet = new Set(
    normalizeCapabilityList(explicitRequiredCapabilities),
  );
  const useExplicit = explicitSet.size > 0;
  const requiredSet = useExplicit ? explicitSet : owner.capabilitySet;

  const matched: Array<{ id: string; coveragePct: number; name: string }> = [];

  for (const candidate of activeEmployees) {
    if (candidate.id === owner.id) continue;
    if (!candidate.environmentSet.has(environment)) continue;

    if (useExplicit) {
      let coversAll = true;
      for (const req of requiredSet) {
        if (!candidate.capabilitySet.has(req)) {
          coversAll = false;
          break;
        }
      }
      if (!coversAll) continue;
      matched.push({
        id: candidate.id,
        coveragePct: 100,
        name: candidate.name,
      });
    } else {
      const coveragePct = computeDirectionalCoveragePct(
        requiredSet,
        candidate.capabilitySet,
      );
      if (requiredSet.size > 0 && coveragePct < SPOF_BACKUP_MIN_COVERAGE_PCT) {
        continue;
      }
      matched.push({ id: candidate.id, coveragePct, name: candidate.name });
    }
  }

  matched.sort((a, b) => {
    if (b.coveragePct !== a.coveragePct) return b.coveragePct - a.coveragePct;
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });

  return matched.map((m) => m.id);
}

// ── Engine 1: Fleet Skill Matrix, SPOF, Overlap & Coverage Gap Analyzer ─────

export function buildSkillMatrix(
  employees: readonly SkillMatrixEmployeeInput[],
  bindings: readonly SkillMatrixEnvBindingInput[],
  capabilities: readonly SkillMatrixCapabilityInput[],
  triggers: readonly SkillMatrixTriggerInput[],
  graphNodes: readonly SkillMatrixGraphNodeInput[],
  options: BuildSkillMatrixOptions = {},
): SkillMatrixResponseDto {
  const statusFilter: SkillMatrixStatusFilter = options.status ?? "published";
  const envFilter = options.environment;
  const capabilityFilter = options.capability?.trim().toLowerCase() ?? "";
  const spofOnly = Boolean(options.spofOnly);
  const overlapThresholdPct =
    typeof options.overlapThresholdPct === "number" &&
    Number.isFinite(options.overlapThresholdPct)
      ? Math.min(100, Math.max(50, options.overlapThresholdPct))
      : DEFAULT_OVERLAP_THRESHOLD_PCT;

  // Group auxiliary records by employeeId
  const bindingsByEmp = new Map<string, SkillMatrixEnvBindingInput[]>();
  for (const b of bindings) {
    if (!b?.employeeId) continue;
    const list = bindingsByEmp.get(b.employeeId) ?? [];
    list.push(b);
    bindingsByEmp.set(b.employeeId, list);
  }

  const triggersByEmp = new Map<string, SkillMatrixTriggerInput[]>();
  for (const t of triggers) {
    if (!t?.employeeId) continue;
    const list = triggersByEmp.get(t.employeeId) ?? [];
    list.push(t);
    triggersByEmp.set(t.employeeId, list);
  }

  const nodesByEmp = new Map<string, SkillMatrixGraphNodeInput[]>();
  for (const n of graphNodes) {
    if (!n?.employeeId || n.nodeType !== "employee_node") continue;
    const list = nodesByEmp.get(n.employeeId) ?? [];
    list.push(n);
    nodesByEmp.set(n.employeeId, list);
  }

  // Resolve full employee metadata
  const resolvedAll: ResolvedEmployeeRecord[] = employees
    .map((emp) => {
      const empBindings = bindingsByEmp.get(emp.id) ?? [];
      const empTriggers = triggersByEmp.get(emp.id) ?? [];
      const empNodes = nodesByEmp.get(emp.id) ?? [];
      const caps = normalizeCapabilityList(emp.capabilities);
      const envs = resolveEmployeeEnvironments(
        emp,
        empBindings,
        empTriggers,
        empNodes,
      );

      const enabledBindings = empBindings.filter((b) => b.enabled);
      const activeCrons = empTriggers.filter(
        (t) => t.enabled && t.kind === "cron_trigger",
      );
      const activeTopics = empTriggers.filter(
        (t) => t.enabled && t.kind === "topic_subscription",
      );
      const activeNodes = empNodes.filter((n) => n.graphStatus === "active");

      return {
        id: emp.id,
        name: emp.name,
        title: emp.title ?? null,
        grade: normalizeGrade(emp.grade),
        status: emp.status,
        projectId: emp.projectId ?? null,
        currentVersionId: emp.currentVersionId ?? null,
        currentVersion: emp.currentVersion ?? null,
        capabilities: caps,
        capabilitySet: new Set(caps),
        boundEnvironments: envs,
        environmentSet: new Set(envs),
        envBindingCount: enabledBindings.length,
        activeTriggerCount: activeCrons.length,
        activeTopicSubscriptionCount: activeTopics.length,
        activeOrchestrationSlotCount: activeNodes.length,
        activeGrantCount: Math.max(0, emp.activeGrantCount ?? 0),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const resolvedById = new Map<string, ResolvedEmployeeRecord>(
    resolvedAll.map((e) => [e.id, e]),
  );

  // Operational governance signals (SPOFs, Overlaps, Coverage) evaluate the active ("published") fleet
  const activeFleetAll = resolvedAll.filter((e) => e.status === "published");
  const activeFleetScoped = envFilter
    ? activeFleetAll.filter((e) => e.environmentSet.has(envFilter))
    : activeFleetAll;
  const draftFleetScoped = resolvedAll.filter(
    (e) =>
      e.status === "draft" && (!envFilter || e.environmentSet.has(envFilter)),
  );

  // ── 1. SPOF Detection (bus factor = 1) ──────────────────────────────────
  const spofs: SkillMatrixSpofDto[] = [];

  // 1a. Prod Cron Schedules
  interface CronSlotGroup {
    slotKey: string;
    ownerIds: Set<string>;
    sample: SkillMatrixTriggerInput;
    environment: SkillMatrixEnvironment;
  }
  const cronGroups = new Map<string, CronSlotGroup>();
  for (const trigger of triggers) {
    if (!trigger.enabled || trigger.kind !== "cron_trigger") continue;
    const owner = resolvedById.get(trigger.employeeId);
    if (!owner || owner.status !== "published") continue;
    const env = resolveTriggerEnvironment(
      trigger,
      owner.boundEnvironments,
      owner.status,
    );
    if (env !== "prod") continue; // Only prod cron schedules are prod SPOFs
    if (envFilter && env !== envFilter) continue;

    const groupKey = trigger.slotKey?.trim()
      ? `cron:${trigger.slotKey.trim()}`
      : `cron:id:${trigger.id}`;
    const existing = cronGroups.get(groupKey);
    if (existing) {
      existing.ownerIds.add(owner.id);
    } else {
      cronGroups.set(groupKey, {
        slotKey: groupKey,
        ownerIds: new Set([owner.id]),
        sample: trigger,
        environment: env,
      });
    }
  }

  for (const group of cronGroups.values()) {
    if (group.ownerIds.size !== 1) continue;
    const ownerId = Array.from(group.ownerIds)[0];
    const owner = resolvedById.get(ownerId)!;
    const explicitReqs = normalizeCapabilityList(
      group.sample.requiredCapabilities,
    );
    const reqCaps =
      explicitReqs.length > 0 ? explicitReqs : [...owner.capabilities];
    const backups = findQualifiedSpofBackups(
      owner,
      activeFleetAll,
      group.environment,
      explicitReqs,
    );
    const scheduleLabel =
      group.sample.name?.trim() ||
      (group.sample.cronExpression
        ? `Cron (${group.sample.cronExpression})`
        : `Trigger ${group.sample.id.slice(0, 8)}`);

    spofs.push({
      id: `spof:cron_trigger:${group.sample.id}`,
      kind: "cron_trigger",
      resourceId: group.sample.id,
      resourceName: scheduleLabel,
      environment: group.environment,
      ownerEmployeeId: owner.id,
      ownerEmployeeName: owner.name,
      busFactor: 1,
      severity: backups.length === 0 ? "critical" : "high",
      requiredCapabilities: reqCaps,
      qualifiedBackupCount: backups.length,
      recommendedBackupEmployeeIds: backups.slice(0, 3),
      detail:
        backups.length === 0
          ? `Prod schedule "${scheduleLabel}" is backed solely by ${owner.name} with zero qualified prod backup employees.`
          : `Prod schedule "${scheduleLabel}" is pinned solely to ${owner.name} (bus factor = 1); ${backups.length} qualified backup candidate(s) available.`,
    });
  }

  // 1b. Event / Topic Subscriptions
  interface TopicSlotGroup {
    groupKey: string;
    topicPattern: string;
    ownerIds: Set<string>;
    sample: SkillMatrixTriggerInput;
    environment: SkillMatrixEnvironment;
  }
  const topicGroups = new Map<string, TopicSlotGroup>();
  for (const trigger of triggers) {
    if (!trigger.enabled || trigger.kind !== "topic_subscription") continue;
    const owner = resolvedById.get(trigger.employeeId);
    if (!owner || owner.status !== "published") continue;
    const env = resolveTriggerEnvironment(
      trigger,
      owner.boundEnvironments,
      owner.status,
    );
    if (envFilter && env !== envFilter) continue;

    const pattern =
      trigger.topicPattern?.trim() || trigger.name?.trim() || trigger.id;
    const groupKey = trigger.slotKey?.trim()
      ? `topic:${env}:${trigger.slotKey.trim()}`
      : `topic:${env}:${pattern}`;
    const existing = topicGroups.get(groupKey);
    if (existing) {
      existing.ownerIds.add(owner.id);
    } else {
      topicGroups.set(groupKey, {
        groupKey,
        topicPattern: pattern,
        ownerIds: new Set([owner.id]),
        sample: trigger,
        environment: env,
      });
    }
  }

  for (const group of topicGroups.values()) {
    if (group.ownerIds.size !== 1) continue;
    const ownerId = Array.from(group.ownerIds)[0];
    const owner = resolvedById.get(ownerId)!;
    const explicitReqs = normalizeCapabilityList(
      group.sample.requiredCapabilities,
    );
    const reqCaps =
      explicitReqs.length > 0 ? explicitReqs : [...owner.capabilities];
    const backups = findQualifiedSpofBackups(
      owner,
      activeFleetAll,
      group.environment,
      explicitReqs,
    );
    const subLabel = group.sample.name?.trim()
      ? `${group.sample.name.trim()} (${group.topicPattern})`
      : group.topicPattern;
    const severity: "critical" | "high" | "medium" =
      group.environment === "prod"
        ? backups.length === 0
          ? "critical"
          : "high"
        : "medium";

    spofs.push({
      id: `spof:topic_subscription:${group.sample.id}`,
      kind: "topic_subscription",
      resourceId: group.sample.id,
      resourceName: subLabel,
      environment: group.environment,
      ownerEmployeeId: owner.id,
      ownerEmployeeName: owner.name,
      busFactor: 1,
      severity,
      requiredCapabilities: reqCaps,
      qualifiedBackupCount: backups.length,
      recommendedBackupEmployeeIds: backups.slice(0, 3),
      detail:
        backups.length === 0
          ? `Topic subscription "${subLabel}" (${group.environment}) has only ${owner.name} subscribed and no qualified backup employee.`
          : `Topic subscription "${subLabel}" (${group.environment}) has only 1 active subscriber (${owner.name}); ${backups.length} qualified backup candidate(s) available.`,
    });
  }

  // 1c. Active Orchestration Node Slots
  interface GraphSlotGroup {
    groupKey: string;
    backingEmployeeIds: Set<string>;
    primaryOwnerId: string;
    sample: SkillMatrixGraphNodeInput;
    environment: SkillMatrixEnvironment;
  }
  const graphSlotGroups = new Map<string, GraphSlotGroup>();
  for (const node of graphNodes) {
    if (node.graphStatus !== "active" || node.nodeType !== "employee_node") {
      continue;
    }
    if (!node.employeeId) continue;
    const owner = resolvedById.get(node.employeeId);
    if (!owner || owner.status !== "published") continue;

    const env = resolveGraphNodeEnvironment(
      node,
      owner.boundEnvironments,
      owner.status,
    );
    if (envFilter && env !== envFilter) continue;

    const slotDiscriminator = node.slotRole?.trim() || node.nodeKey;
    const groupKey = `orch:${node.graphId}:${slotDiscriminator}`;
    const activeFallbacks = (node.fallbackEmployeeIds ?? []).filter((fid) => {
      const fb = resolvedById.get(fid);
      return Boolean(fb && fb.status === "published");
    });

    const existing = graphSlotGroups.get(groupKey);
    if (existing) {
      existing.backingEmployeeIds.add(owner.id);
      for (const fid of activeFallbacks) existing.backingEmployeeIds.add(fid);
    } else {
      const backing = new Set<string>([owner.id, ...activeFallbacks]);
      graphSlotGroups.set(groupKey, {
        groupKey,
        backingEmployeeIds: backing,
        primaryOwnerId: owner.id,
        sample: node,
        environment: env,
      });
    }
  }

  for (const group of graphSlotGroups.values()) {
    if (group.backingEmployeeIds.size !== 1) continue;
    const owner = resolvedById.get(group.primaryOwnerId)!;
    const explicitReqs = normalizeCapabilityList(
      group.sample.requiredCapabilities,
    );
    const reqCaps =
      explicitReqs.length > 0 ? explicitReqs : [...owner.capabilities];
    const backups = findQualifiedSpofBackups(
      owner,
      activeFleetAll,
      group.environment,
      explicitReqs,
    );
    const slotLabel = `${group.sample.graphName} / ${group.sample.nodeKey}`;
    const severity: "critical" | "high" | "medium" =
      group.environment === "prod"
        ? backups.length === 0
          ? "critical"
          : "high"
        : "medium";

    spofs.push({
      id: `spof:orchestration_slot:${group.sample.id}`,
      kind: "orchestration_slot",
      resourceId: group.sample.id,
      resourceName: slotLabel,
      environment: group.environment,
      ownerEmployeeId: owner.id,
      ownerEmployeeName: owner.name,
      busFactor: 1,
      severity,
      requiredCapabilities: reqCaps,
      qualifiedBackupCount: backups.length,
      recommendedBackupEmployeeIds: backups.slice(0, 3),
      detail:
        backups.length === 0
          ? `Active orchestration slot "${slotLabel}" depends exclusively on ${owner.name} with no fallback or qualified replacement.`
          : `Active orchestration slot "${slotLabel}" is bound exclusively to ${owner.name} (bus factor = 1); ${backups.length} qualified backup candidate(s) available.`,
    });
  }

  spofs.sort((a, b) => {
    if (SEVERITY_RANK[a.severity] !== SEVERITY_RANK[b.severity]) {
      return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    }
    if (ENV_RANK[b.environment] !== ENV_RANK[a.environment]) {
      return ENV_RANK[b.environment] - ENV_RANK[a.environment];
    }
    return (
      a.kind.localeCompare(b.kind) ||
      a.resourceName.localeCompare(b.resourceName) ||
      a.id.localeCompare(b.id)
    );
  });

  const spofCountByEmp = new Map<string, number>();
  for (const spof of spofs) {
    spofCountByEmp.set(
      spof.ownerEmployeeId,
      (spofCountByEmp.get(spof.ownerEmployeeId) ?? 0) + 1,
    );
  }

  // ── 2. Role Overlap Pairs (Jaccard >= threshold on capabilities + envs) ─
  const overlapPairs: SkillMatrixOverlapPairDto[] = [];
  for (let i = 0; i < activeFleetScoped.length; i += 1) {
    const empA = activeFleetScoped[i];
    for (let j = i + 1; j < activeFleetScoped.length; j += 1) {
      const empB = activeFleetScoped[j];

      const sharedCapabilities = empA.capabilities.filter((c) =>
        empB.capabilitySet.has(c),
      );
      if (sharedCapabilities.length === 0) continue;

      const sharedEnvironments = empA.boundEnvironments.filter((env) =>
        empB.environmentSet.has(env),
      );

      const featuresA = new Set<string>([
        ...empA.capabilities.map((c) => `cap:${c}`),
        ...empA.boundEnvironments.map((e) => `env:${e}`),
      ]);
      const featuresB = new Set<string>([
        ...empB.capabilities.map((c) => `cap:${c}`),
        ...empB.boundEnvironments.map((e) => `env:${e}`),
      ]);

      const jaccardPct = computeJaccardPct(featuresA, featuresB);
      if (jaccardPct < overlapThresholdPct) continue;

      const capabilityOverlapPct = computeJaccardPct(
        empA.capabilitySet,
        empB.capabilitySet,
      );
      const environmentOverlapPct = computeJaccardPct(
        empA.environmentSet,
        empB.environmentSet,
      );
      const uniqueToA = empA.capabilities.filter(
        (c) => !empB.capabilitySet.has(c),
      );
      const uniqueToB = empB.capabilities.filter(
        (c) => !empA.capabilitySet.has(c),
      );

      overlapPairs.push({
        employeeAId: empA.id,
        employeeAName: empA.name,
        employeeBId: empB.id,
        employeeBName: empB.name,
        jaccardPct,
        capabilityOverlapPct,
        environmentOverlapPct,
        sharedCapabilities,
        sharedEnvironments,
        uniqueToA,
        uniqueToB,
        consolidationCandidate: true,
        recommendation: `Consolidation candidate (${jaccardPct}% combined overlap across ${sharedCapabilities.length} shared capability key(s) in ${sharedEnvironments.join("/") || "shared"} env): evaluate merging or designating one as primary and the other as standby backup.`,
      });
    }
  }

  overlapPairs.sort((a, b) => {
    if (b.jaccardPct !== a.jaccardPct) return b.jaccardPct - a.jaccardPct;
    if (b.sharedCapabilities.length !== a.sharedCapabilities.length) {
      return b.sharedCapabilities.length - a.sharedCapabilities.length;
    }
    return (
      a.employeeAName.localeCompare(b.employeeAName) ||
      a.employeeBName.localeCompare(b.employeeBName)
    );
  });

  // ── 3. Capability Columns & Coverage Gaps ───────────────────────────────
  const declaredCapMap = new Map<string, SkillMatrixCapabilityInput>();
  for (const cap of capabilities) {
    if (!cap?.key) continue;
    const key = cap.key.trim();
    if (!key) continue;
    if (cap.enabled === false) continue;
    declaredCapMap.set(key, cap);
  }

  const allCapabilityKeys = new Set<string>(declaredCapMap.keys());
  for (const emp of resolvedAll) {
    for (const key of emp.capabilities) {
      allCapabilityKeys.add(key);
    }
  }

  const activeCountByCap = new Map<string, number>();
  const activeEnvsByCap = new Map<string, Set<SkillMatrixEnvironment>>();
  for (const emp of activeFleetScoped) {
    for (const key of emp.capabilities) {
      activeCountByCap.set(key, (activeCountByCap.get(key) ?? 0) + 1);
      const envSet =
        activeEnvsByCap.get(key) ?? new Set<SkillMatrixEnvironment>();
      for (const env of emp.boundEnvironments) {
        if (!envFilter || env === envFilter) envSet.add(env);
      }
      activeEnvsByCap.set(key, envSet);
    }
  }

  const draftCountByCap = new Map<string, number>();
  for (const emp of draftFleetScoped) {
    for (const key of emp.capabilities) {
      draftCountByCap.set(key, (draftCountByCap.get(key) ?? 0) + 1);
    }
  }

  const allColumns: SkillMatrixCapabilityColumnDto[] = Array.from(
    allCapabilityKeys,
  )
    .sort((a, b) => a.localeCompare(b))
    .map((key) => {
      const declared = declaredCapMap.get(key);
      const activeCount = activeCountByCap.get(key) ?? 0;
      const coverageStatus: CapabilityCoverageStatus =
        activeCount === 0
          ? "gap"
          : activeCount === 1
            ? "single_point"
            : "redundant";
      const envsCovered = normalizeEnvironments(activeEnvsByCap.get(key) ?? []);
      return {
        key,
        label: declared?.label?.trim() || key,
        kind: declared?.kind?.trim() || "undeclared",
        visibility: declared?.visibility?.trim() || "unknown",
        enabled: declared ? declared.enabled !== false : true,
        declared: Boolean(declared),
        activeEmployeeCount: activeCount,
        environmentsCovered: envsCovered,
        coverageStatus,
      };
    });

  const filteredColumns = capabilityFilter
    ? allColumns.filter(
        (col) =>
          col.key.toLowerCase().includes(capabilityFilter) ||
          col.label.toLowerCase().includes(capabilityFilter),
      )
    : allColumns;
  const visibleColumnKeys = new Set(filteredColumns.map((c) => c.key));

  // Coverage Gaps: declared enterprise capabilities with 0 active employees
  const coverageGaps: SkillMatrixCoverageGapDto[] = [];
  for (const [key, cap] of declaredCapMap.entries()) {
    if (capabilityFilter && !visibleColumnKeys.has(key)) continue;
    const activeCount = activeCountByCap.get(key) ?? 0;
    if (activeCount > 0) continue;

    const draftCount = draftCountByCap.get(key) ?? 0;
    const visibility = cap.visibility?.trim() || "private";
    const severity: "high" | "medium" | "low" =
      visibility === "global"
        ? "high"
        : visibility === "project"
          ? "medium"
          : "low";

    coverageGaps.push({
      capabilityKey: key,
      label: cap.label?.trim() || key,
      kind: cap.kind?.trim() || "skill",
      visibility,
      severity,
      owner: cap.owner ?? null,
      backer: cap.backer ?? null,
      draftEmployeeCount: draftCount,
      reason:
        draftCount > 0
          ? `Declared capability "${key}" has 0 published digital employees (${draftCount} draft employee(s) not yet published).`
          : `Declared capability "${key}" has 0 active digital employees assigned.`,
    });
  }

  coverageGaps.sort((a, b) => {
    if (SEVERITY_RANK[a.severity] !== SEVERITY_RANK[b.severity]) {
      return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    }
    return a.capabilityKey.localeCompare(b.capabilityKey);
  });

  // ── 4. Visible Matrix Rows & Cells ──────────────────────────────────────
  const visibleEmployees = resolvedAll.filter((emp) => {
    if (statusFilter !== "all" && emp.status !== statusFilter) return false;
    if (envFilter && !emp.environmentSet.has(envFilter)) return false;
    if (
      capabilityFilter &&
      !emp.capabilities.some((key) => visibleColumnKeys.has(key))
    ) {
      return false;
    }
    if (spofOnly && (spofCountByEmp.get(emp.id) ?? 0) === 0) return false;
    return true;
  });

  const employeeRows: SkillMatrixEmployeeRowDto[] = visibleEmployees.map(
    (emp) => {
      const empSpofCount = spofCountByEmp.get(emp.id) ?? 0;
      return {
        employeeId: emp.id,
        name: emp.name,
        title: emp.title,
        grade: emp.grade,
        status: emp.status,
        projectId: emp.projectId,
        currentVersionId: emp.currentVersionId,
        currentVersion: emp.currentVersion,
        capabilities: emp.capabilities,
        boundEnvironments: emp.boundEnvironments,
        envBindingCount: emp.envBindingCount,
        activeTriggerCount: emp.activeTriggerCount,
        activeTopicSubscriptionCount: emp.activeTopicSubscriptionCount,
        activeOrchestrationSlotCount: emp.activeOrchestrationSlotCount,
        activeGrantCount: emp.activeGrantCount,
        spofCount: empSpofCount,
        isSpofOwner: empSpofCount > 0,
      };
    },
  );

  const cells: SkillMatrixCellDto[] = [];
  for (const emp of visibleEmployees) {
    const scopedEnvs = envFilter
      ? emp.boundEnvironments.filter((e) => e === envFilter)
      : emp.boundEnvironments;
    for (const capKey of emp.capabilities) {
      if (!visibleColumnKeys.has(capKey)) continue;
      const activeCount = activeCountByCap.get(capKey) ?? 0;
      cells.push({
        employeeId: emp.id,
        capabilityKey: capKey,
        environments: scopedEnvs,
        hasProd: scopedEnvs.includes("prod"),
        isSoleCapabilityCarrier:
          emp.status === "published" && activeCount === 1,
      });
    }
  }

  // ── 5. Summary KPIs ─────────────────────────────────────────────────────
  const declaredCount = Array.from(declaredCapMap.keys()).filter(
    (k) => !capabilityFilter || visibleColumnKeys.has(k),
  ).length;
  const coveredDeclaredCount = declaredCount - coverageGaps.length;
  const coverageRatePct =
    declaredCount > 0
      ? round1((coveredDeclaredCount / declaredCount) * 100)
      : 100;

  return {
    employees: employeeRows,
    capabilityColumns: filteredColumns,
    cells,
    spofs,
    overlapPairs,
    coverageGaps,
    summary: {
      totalEmployees: resolvedAll.length,
      activeEmployees: activeFleetScoped.length,
      declaredCapabilities: declaredCount,
      coveredCapabilities: Math.max(0, coveredDeclaredCount),
      coverageRatePct,
      spofCount: spofs.length,
      criticalSpofCount: spofs.filter((s) => s.severity === "critical").length,
      overlapPairCount: overlapPairs.length,
      coverageGapCount: coverageGaps.length,
      prodEmployeesCount: activeFleetScoped.filter((e) =>
        e.environmentSet.has("prod"),
      ).length,
      scopedToGrants: Boolean(options.scopedToGrants),
    },
    degradedSources: Array.from(new Set(options.degradedSources ?? [])),
    generatedAt: options.generatedAt ?? new Date().toISOString(),
  };
}

// ── Engine 2: Safe Offboarding / Pause Handover Planner ─────────────────────

interface ScoredCandidateInternal {
  dto: HandoverCandidateDto;
  capabilitySet: Set<string>;
  environmentSet: Set<SkillMatrixEnvironment>;
}

function findBestCandidateForItem(
  candidates: readonly ScoredCandidateInternal[],
  requiredCapabilities: readonly string[],
  strictExplicitCapabilities: boolean,
  requiredEnv: SkillMatrixEnvironment | null,
  minOverlapPct: number,
  preferredIds: readonly string[] = [],
): {
  candidate: ScoredCandidateInternal | null;
  overlapPct: number | null;
} {
  const reqSet = new Set(normalizeCapabilityList(requiredCapabilities));
  const preferredSet = new Set(preferredIds);

  const eligible: Array<{
    cand: ScoredCandidateInternal;
    overlapPct: number;
    isPreferred: boolean;
  }> = [];

  for (const cand of candidates) {
    // Only live (published) employees can clear an operational handover blocker
    if (cand.dto.status !== "published") continue;
    if (requiredEnv && !cand.environmentSet.has(requiredEnv)) continue;

    const overlapPct = computeDirectionalCoveragePct(
      reqSet,
      cand.capabilitySet,
    );

    if (strictExplicitCapabilities && reqSet.size > 0) {
      if (overlapPct < 100) continue;
    } else if (reqSet.size > 0 && overlapPct < minOverlapPct) {
      continue;
    }

    eligible.push({
      cand,
      overlapPct,
      isPreferred: preferredSet.has(cand.dto.employeeId),
    });
  }

  if (eligible.length === 0) {
    return { candidate: null, overlapPct: null };
  }

  eligible.sort((a, b) => {
    if (a.isPreferred !== b.isPreferred) return a.isPreferred ? -1 : 1;
    if (b.overlapPct !== a.overlapPct) return b.overlapPct - a.overlapPct;
    if (b.cand.dto.compositeScore !== a.cand.dto.compositeScore) {
      return b.cand.dto.compositeScore - a.cand.dto.compositeScore;
    }
    if (a.cand.dto.currentLoadCount !== b.cand.dto.currentLoadCount) {
      return a.cand.dto.currentLoadCount - b.cand.dto.currentLoadCount;
    }
    return a.cand.dto.name.localeCompare(b.cand.dto.name);
  });

  return {
    candidate: eligible[0].cand,
    overlapPct: eligible[0].overlapPct,
  };
}

export function buildHandoverPlan(
  employee: SkillMatrixEmployeeInput,
  dependencies: HandoverDependenciesInput,
  candidateEmployees: readonly SkillMatrixEmployeeInput[],
  options: BuildHandoverPlanOptions = {},
): HandoverPlanResponseDto {
  const action: HandoverAction = options.action ?? "pause";
  const reason = options.reason?.trim() || null;
  const targetEnv = options.targetEnvironment;
  const includeDraftCandidates = Boolean(options.includeDraftCandidates);
  const minOverlapPct =
    typeof options.minOverlapPct === "number" &&
    Number.isFinite(options.minOverlapPct)
      ? Math.min(100, Math.max(0, options.minOverlapPct))
      : DEFAULT_MIN_HANDOVER_OVERLAP_PCT;

  const targetCaps = normalizeCapabilityList(employee.capabilities);
  const targetCapSet = new Set(targetCaps);
  const targetEnvs = resolveEmployeeEnvironments(
    employee,
    dependencies.envBindings,
    dependencies.triggers,
    dependencies.graphNodes,
  );
  const requiredEnvsForScore: SkillMatrixEnvironment[] = targetEnv
    ? [targetEnv]
    : targetEnvs;
  const requiredEnvSet = new Set(requiredEnvsForScore);

  // ── 1. Score & Rank Replacement Candidates ──────────────────────────────
  const scoredCandidates: ScoredCandidateInternal[] = [];
  for (const cand of candidateEmployees) {
    if (!cand || cand.id === employee.id) continue;
    if (cand.status === "archived") continue;
    if (cand.status === "draft" && !includeDraftCandidates) continue;

    const candCaps = normalizeCapabilityList(cand.capabilities);
    const candCapSet = new Set(candCaps);
    const candBindings =
      options.candidateBindingsByEmployeeId?.get(cand.id) ?? [];
    const candEnvs = resolveEmployeeEnvironments(cand, candBindings);
    const candEnvSet = new Set(candEnvs);

    const sharedCapabilities = targetCaps.filter((c) => candCapSet.has(c));
    const missingCapabilities = targetCaps.filter((c) => !candCapSet.has(c));
    const missingEnvironments = requiredEnvsForScore.filter(
      (e) => !candEnvSet.has(e),
    );

    const capabilityOverlapPct = computeDirectionalCoveragePct(
      targetCapSet,
      candCapSet,
    );
    const environmentMatchPct =
      requiredEnvSet.size === 0
        ? 100
        : round1(
            ((requiredEnvSet.size - missingEnvironments.length) /
              requiredEnvSet.size) *
              100,
          );
    const compositeScore = round1(
      capabilityOverlapPct * 0.75 + environmentMatchPct * 0.25,
    );

    const meetsEnv = targetEnv
      ? candEnvSet.has(targetEnv)
      : requiredEnvSet.size === 0 || environmentMatchPct > 0;
    const qualified =
      cand.status === "published" &&
      capabilityOverlapPct >= minOverlapPct &&
      meetsEnv;

    const currentLoadCount =
      options.candidateLoadByEmployeeId?.get(cand.id) ?? 0;

    scoredCandidates.push({
      dto: {
        employeeId: cand.id,
        name: cand.name,
        title: cand.title ?? null,
        grade: normalizeGrade(cand.grade),
        status: cand.status,
        capabilityOverlapPct,
        environmentMatchPct,
        compositeScore,
        qualified,
        sharedCapabilities,
        missingCapabilities,
        boundEnvironments: candEnvs,
        missingEnvironments,
        currentLoadCount,
      },
      capabilitySet: candCapSet,
      environmentSet: candEnvSet,
    });
  }

  scoredCandidates.sort((a, b) => {
    if (a.dto.qualified !== b.dto.qualified) {
      return a.dto.qualified ? -1 : 1;
    }
    if (b.dto.capabilityOverlapPct !== a.dto.capabilityOverlapPct) {
      return b.dto.capabilityOverlapPct - a.dto.capabilityOverlapPct;
    }
    if (b.dto.environmentMatchPct !== a.dto.environmentMatchPct) {
      return b.dto.environmentMatchPct - a.dto.environmentMatchPct;
    }
    if (b.dto.compositeScore !== a.dto.compositeScore) {
      return b.dto.compositeScore - a.dto.compositeScore;
    }
    if (a.dto.currentLoadCount !== b.dto.currentLoadCount) {
      return a.dto.currentLoadCount - b.dto.currentLoadCount;
    }
    return (
      a.dto.name.localeCompare(b.dto.name) ||
      a.dto.employeeId.localeCompare(b.dto.employeeId)
    );
  });

  // ── 2. Build Deterministic Handover Checklist & Hard Blockers ───────────
  const checklist: HandoverChecklistItemDto[] = [];
  const blockers: HandoverBlockerDto[] = [];

  let activeTriggerCount = 0;
  let activeTopicSubscriptionCount = 0;
  let activeOrchestrationSlotCount = 0;
  let activeEnvBindingCount = 0;
  let activeGrantCount = 0;

  // 2a. Active Cron Triggers & Topic Subscriptions
  const sortedTriggers = [...dependencies.triggers]
    .filter((t) => t.enabled && t.employeeId === employee.id)
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));

  for (const trigger of sortedTriggers) {
    const env = resolveTriggerEnvironment(trigger, targetEnvs, employee.status);
    if (targetEnv && env !== targetEnv) continue;

    const explicitReqs = normalizeCapabilityList(trigger.requiredCapabilities);
    const reqCaps = explicitReqs.length > 0 ? explicitReqs : targetCaps;
    const match = findBestCandidateForItem(
      scoredCandidates,
      reqCaps,
      explicitReqs.length > 0,
      env,
      minOverlapPct,
    );
    const hasReplacement = match.candidate !== null;
    const isBlocker = !hasReplacement;
    const itemId = `handover:${trigger.kind}:${trigger.id}`;

    if (trigger.kind === "cron_trigger") {
      activeTriggerCount += 1;
      const resourceName =
        trigger.name?.trim() ||
        (trigger.cronExpression
          ? `Cron (${trigger.cronExpression})`
          : `Trigger ${trigger.id.slice(0, 8)}`);

      checklist.push({
        id: itemId,
        category: "cron_trigger",
        resourceId: trigger.id,
        resourceName,
        environment: env,
        priority: env === "prod" ? "critical" : "high",
        hasQualifiedReplacement: hasReplacement,
        isBlocker,
        requiredCapabilities: reqCaps,
        recommendedReplacementId: match.candidate?.dto.employeeId ?? null,
        recommendedReplacementName: match.candidate?.dto.name ?? null,
        recommendedOverlapPct: match.overlapPct,
        actionRequired: hasReplacement
          ? `Reassign cron trigger "${resourceName}" (${env}) to ${match.candidate!.dto.name} (${match.overlapPct}% match) before ${action}.`
          : `HARD BLOCKER: No qualified published replacement found for cron trigger "${resourceName}" (${env}); provision a backup employee with required capabilities before ${action}.`,
        metadata: {
          cronExpression: trigger.cronExpression ?? null,
          timezone: trigger.timezone ?? null,
          recentRunCount: trigger.recentRunCount ?? 0,
          consecutiveFailures: trigger.consecutiveFailures ?? 0,
          nextRunAt: trigger.nextRunAt ?? null,
        },
      });

      if (isBlocker) {
        blockers.push({
          code: "NO_QUALIFIED_REPLACEMENT_TRIGGER",
          itemId,
          category: "cron_trigger",
          resourceName,
          environment: env,
          severity: env === "prod" ? "critical" : "high",
          message: `Active cron schedule "${resourceName}" (${env}) has no qualified replacement employee.`,
          missingCapabilities: reqCaps,
        });
      }
    } else {
      activeTopicSubscriptionCount += 1;
      const pattern = trigger.topicPattern?.trim() || trigger.id;
      const resourceName = trigger.name?.trim()
        ? `${trigger.name.trim()} (${pattern})`
        : pattern;

      checklist.push({
        id: itemId,
        category: "topic_subscription",
        resourceId: trigger.id,
        resourceName,
        environment: env,
        priority: env === "prod" ? "critical" : "high",
        hasQualifiedReplacement: hasReplacement,
        isBlocker,
        requiredCapabilities: reqCaps,
        recommendedReplacementId: match.candidate?.dto.employeeId ?? null,
        recommendedReplacementName: match.candidate?.dto.name ?? null,
        recommendedOverlapPct: match.overlapPct,
        actionRequired: hasReplacement
          ? `Retarget topic subscription "${resourceName}" (${env}) to ${match.candidate!.dto.name} (${match.overlapPct}% match) before ${action}.`
          : `HARD BLOCKER: No qualified published replacement found for topic subscription "${resourceName}" (${env}); assign another subscriber before ${action}.`,
        metadata: {
          topicPattern: pattern,
          matchCount: trigger.matchCount ?? 0,
          lastRunAt: trigger.lastRunAt ?? null,
        },
      });

      if (isBlocker) {
        blockers.push({
          code: "NO_QUALIFIED_REPLACEMENT_TOPIC",
          itemId,
          category: "topic_subscription",
          resourceName,
          environment: env,
          severity: env === "prod" ? "critical" : "high",
          message: `Active topic subscription "${resourceName}" (${env}) has no qualified replacement subscriber.`,
          missingCapabilities: reqCaps,
        });
      }
    }
  }

  // 2b. Active Orchestration Node Slots (+ owned active graphs)
  const sortedNodes = [...dependencies.graphNodes]
    .filter(
      (n) =>
        n.graphStatus === "active" &&
        n.nodeType === "employee_node" &&
        n.employeeId === employee.id,
    )
    .sort(
      (a, b) =>
        a.graphName.localeCompare(b.graphName) ||
        a.nodeKey.localeCompare(b.nodeKey) ||
        a.id.localeCompare(b.id),
    );

  const coveredOwnedGraphIds = new Set<string>();
  for (const node of sortedNodes) {
    const env = resolveGraphNodeEnvironment(node, targetEnvs, employee.status);
    if (targetEnv && env !== targetEnv) continue;

    activeOrchestrationSlotCount += 1;
    if (node.graphOwnerEmployeeId === employee.id) {
      coveredOwnedGraphIds.add(node.graphId);
    }

    const explicitReqs = normalizeCapabilityList(node.requiredCapabilities);
    const reqCaps = explicitReqs.length > 0 ? explicitReqs : targetCaps;
    const match = findBestCandidateForItem(
      scoredCandidates,
      reqCaps,
      explicitReqs.length > 0,
      env,
      minOverlapPct,
      node.fallbackEmployeeIds ?? [],
    );
    const hasReplacement = match.candidate !== null;
    const isBlocker = !hasReplacement;
    const itemId = `handover:orchestration_slot:${node.id}`;
    const resourceName = `${node.graphName} / ${node.nodeKey}`;

    checklist.push({
      id: itemId,
      category: "orchestration_slot",
      resourceId: node.id,
      resourceName,
      environment: env,
      priority: env === "prod" ? "critical" : "high",
      hasQualifiedReplacement: hasReplacement,
      isBlocker,
      requiredCapabilities: reqCaps,
      recommendedReplacementId: match.candidate?.dto.employeeId ?? null,
      recommendedReplacementName: match.candidate?.dto.name ?? null,
      recommendedOverlapPct: match.overlapPct,
      actionRequired: hasReplacement
        ? `Rebind orchestration node "${resourceName}" to ${match.candidate!.dto.name} (${match.overlapPct}% match) before ${action}.`
        : `HARD BLOCKER: Active orchestration node "${resourceName}" has no qualified replacement employee; update graph topology before ${action}.`,
      metadata: {
        graphId: node.graphId,
        graphName: node.graphName,
        graphVersion: node.graphVersion ?? null,
        nodeKey: node.nodeKey,
        slotRole: node.slotRole ?? null,
        slaMs: node.slaMs ?? null,
      },
    });

    if (isBlocker) {
      blockers.push({
        code: "NO_QUALIFIED_REPLACEMENT_ORCHESTRATION",
        itemId,
        category: "orchestration_slot",
        resourceName,
        environment: env,
        severity: "critical",
        message: `Active orchestration node slot "${resourceName}" has no qualified replacement employee.`,
        missingCapabilities: reqCaps,
      });
    }
  }

  for (const ownedGraph of dependencies.ownedGraphs ?? []) {
    if (coveredOwnedGraphIds.has(ownedGraph.graphId)) continue;
    const env =
      ownedGraph.environment ??
      inferEnvironmentFromText(ownedGraph.graphName) ??
      (targetEnvs.includes("prod") ? "prod" : (targetEnvs[0] ?? "prod"));
    if (targetEnv && env !== targetEnv) continue;

    activeOrchestrationSlotCount += 1;
    const match = findBestCandidateForItem(
      scoredCandidates,
      targetCaps,
      false,
      env,
      minOverlapPct,
    );
    const hasReplacement = match.candidate !== null;
    const isBlocker = !hasReplacement;
    const itemId = `handover:orchestration_owner:${ownedGraph.graphId}`;
    const resourceName = `${ownedGraph.graphName} (graph owner)`;

    checklist.push({
      id: itemId,
      category: "orchestration_slot",
      resourceId: ownedGraph.graphId,
      resourceName,
      environment: env,
      priority: env === "prod" ? "critical" : "high",
      hasQualifiedReplacement: hasReplacement,
      isBlocker,
      requiredCapabilities: targetCaps,
      recommendedReplacementId: match.candidate?.dto.employeeId ?? null,
      recommendedReplacementName: match.candidate?.dto.name ?? null,
      recommendedOverlapPct: match.overlapPct,
      actionRequired: hasReplacement
        ? `Transfer orchestration graph ownership for "${ownedGraph.graphName}" to ${match.candidate!.dto.name} (${match.overlapPct}% match) before ${action}.`
        : `HARD BLOCKER: Active orchestration graph "${ownedGraph.graphName}" is owned by ${employee.name} with no qualified replacement owner.`,
      metadata: {
        graphId: ownedGraph.graphId,
        graphName: ownedGraph.graphName,
        graphVersion: ownedGraph.graphVersion ?? null,
        ownershipTransfer: true,
      },
    });

    if (isBlocker) {
      blockers.push({
        code: "GRAPH_OWNER_NO_REPLACEMENT",
        itemId,
        category: "orchestration_slot",
        resourceName,
        environment: env,
        severity: "critical",
        message: `Active orchestration graph "${ownedGraph.graphName}" owner has no qualified replacement.`,
        missingCapabilities: targetCaps,
      });
    }
  }

  // 2c. Enabled Environment Bindings (zero-secret metadata only)
  const sortedBindings = [...dependencies.envBindings]
    .filter((b) => b.enabled && b.employeeId === employee.id)
    .sort(
      (a, b) => a.envKey.localeCompare(b.envKey) || a.id.localeCompare(b.id),
    );

  for (const binding of sortedBindings) {
    const env = resolveBindingEnvironment(binding, employee.status);
    if (targetEnv && env !== targetEnv) continue;

    activeEnvBindingCount += 1;
    const match = findBestCandidateForItem(
      scoredCandidates,
      targetCaps,
      false,
      env,
      minOverlapPct,
    );
    const hasReplacement = match.candidate !== null;
    const isBlocker = !hasReplacement;
    const itemId = `handover:env_binding:${binding.id}`;
    const resourceName = `${binding.envKey} (${env})`;

    checklist.push({
      id: itemId,
      category: "env_binding",
      resourceId: binding.id,
      resourceName,
      environment: env,
      priority:
        env === "prod" || binding.valueKind === "credential_ref"
          ? "high"
          : "medium",
      hasQualifiedReplacement: hasReplacement,
      isBlocker,
      requiredCapabilities: targetCaps,
      recommendedReplacementId: match.candidate?.dto.employeeId ?? null,
      recommendedReplacementName: match.candidate?.dto.name ?? null,
      recommendedOverlapPct: match.overlapPct,
      actionRequired: hasReplacement
        ? `Mirror or rebind "${binding.envKey}" (${binding.valueKind}) onto ${match.candidate!.dto.name} (${match.overlapPct}% match) before ${action}.`
        : `HARD BLOCKER: Active environment binding "${binding.envKey}" (${env}) has no qualified replacement employee to inherit it.`,
      metadata: {
        envKey: binding.envKey,
        valueKind: binding.valueKind,
        hasCredentialRef: Boolean(binding.credentialId),
        description: binding.description ?? null,
      },
    });

    if (isBlocker) {
      blockers.push({
        code: "NO_QUALIFIED_REPLACEMENT_ENV_BINDING",
        itemId,
        category: "env_binding",
        resourceName,
        environment: env,
        severity: env === "prod" ? "critical" : "high",
        message: `Enabled environment binding "${binding.envKey}" (${env}) has no qualified replacement employee.`,
        missingCapabilities: targetCaps,
      });
    }
  }

  // 2d. Active User / System Grants
  const sortedGrants = [...dependencies.grants]
    .filter((g) => g.employeeId === employee.id)
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const grant of sortedGrants) {
    activeGrantCount += 1;
    const grantCaps = normalizeCapabilityList(grant.capabilitySubset);
    const reqCaps = grantCaps.length > 0 ? grantCaps : targetCaps;
    const grantEnv: SkillMatrixEnvironment | null =
      targetEnv ??
      (targetEnvs.includes("prod") ? "prod" : (targetEnvs[0] ?? null));
    const match = findBestCandidateForItem(
      scoredCandidates,
      reqCaps,
      grantCaps.length > 0,
      grantEnv,
      minOverlapPct,
    );
    const hasReplacement = match.candidate !== null;
    const isBlocker = !hasReplacement;
    const principalLabel =
      grant.principalKind === "system"
        ? grant.principalRef?.trim() || "system"
        : `user:${grant.userId ?? "unknown"}`;
    const itemId = `handover:user_grant:${grant.id}`;
    const resourceName = `Grant (${principalLabel})`;

    checklist.push({
      id: itemId,
      category: "user_grant",
      resourceId: grant.id,
      resourceName,
      environment: grantEnv,
      priority: grant.principalKind === "system" ? "high" : "medium",
      hasQualifiedReplacement: hasReplacement,
      isBlocker,
      requiredCapabilities: reqCaps,
      recommendedReplacementId: match.candidate?.dto.employeeId ?? null,
      recommendedReplacementName: match.candidate?.dto.name ?? null,
      recommendedOverlapPct: match.overlapPct,
      actionRequired: hasReplacement
        ? `Issue replacement grant for ${principalLabel} on ${match.candidate!.dto.name} (${match.overlapPct}% match) and revoke old grant on ${action}.`
        : `HARD BLOCKER: Active grant for ${principalLabel} cannot be seamlessly transitioned — no qualified replacement covers required capabilities.`,
      metadata: {
        principalKind: grant.principalKind,
        userId: grant.userId ?? null,
        principalRef: grant.principalRef ?? null,
        capabilitySubset: grantCaps,
        expiryAt: grant.expiryAt ?? null,
        grantedBy: grant.grantedBy ?? null,
      },
    });

    if (isBlocker) {
      blockers.push({
        code: "NO_QUALIFIED_REPLACEMENT_GRANT",
        itemId,
        category: "user_grant",
        resourceName,
        environment: grantEnv,
        severity: grant.principalKind === "system" ? "critical" : "high",
        message: `Active grant for ${principalLabel} has no qualified replacement employee.`,
        missingCapabilities: reqCaps,
      });
    }
  }

  // Sort checklist: blockers first, then priority (critical -> low), then category, then name
  checklist.sort((a, b) => {
    if (a.isBlocker !== b.isBlocker) return a.isBlocker ? -1 : 1;
    if (SEVERITY_RANK[a.priority] !== SEVERITY_RANK[b.priority]) {
      return SEVERITY_RANK[a.priority] - SEVERITY_RANK[b.priority];
    }
    return (
      a.category.localeCompare(b.category) ||
      a.resourceName.localeCompare(b.resourceName)
    );
  });

  blockers.sort((a, b) => {
    if (SEVERITY_RANK[a.severity] !== SEVERITY_RANK[b.severity]) {
      return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    }
    return (
      a.category.localeCompare(b.category) ||
      a.resourceName.localeCompare(b.resourceName)
    );
  });

  const safeToPause = blockers.length === 0;
  const readiness: HandoverReadiness =
    blockers.length > 0
      ? "blocked"
      : checklist.length > 0
        ? "needs_handover"
        : "safe";
  const warningCount = checklist.filter((item) => !item.isBlocker).length;
  const qualifiedCandidateCount = scoredCandidates.filter(
    (c) => c.dto.qualified,
  ).length;

  return {
    dryRun: true,
    action,
    reason,
    targetEmployee: {
      employeeId: employee.id,
      name: employee.name,
      title: employee.title ?? null,
      grade: normalizeGrade(employee.grade),
      status: employee.status,
      projectId: employee.projectId ?? null,
      currentVersion: employee.currentVersion ?? null,
      capabilities: targetCaps,
      boundEnvironments: targetEnvs,
    },
    safeToPause,
    readiness,
    summary: {
      totalChecklistItems: checklist.length,
      blockerCount: blockers.length,
      warningCount,
      activeTriggerCount,
      activeTopicSubscriptionCount,
      activeOrchestrationSlotCount,
      activeEnvBindingCount,
      activeGrantCount,
      qualifiedCandidateCount,
    },
    blockers,
    checklist,
    candidates: scoredCandidates.map((c) => c.dto),
    degradedSources: Array.from(new Set(options.degradedSources ?? [])),
    generatedAt: options.generatedAt ?? new Date().toISOString(),
  };
}

export { SKILL_MATRIX_ENVIRONMENTS };
