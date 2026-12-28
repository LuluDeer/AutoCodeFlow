import type {
  MemoryGovernanceStatus,
  MemoryKind,
  MemoryOutcome,
  MemoryScope,
  MemorySensitivity,
} from "../../memory/entities/memory.entity";

/**
 * Core domain types & bounded invariants for the Memory Decay Radar,
 * Contradiction Auto-Triage & Episodic-to-Procedural Skill Crystallizer
 * (zero DB migration; inspired by R1, R11, and R5).
 */

export const DEFAULT_HALF_LIFE_DAYS = 45;
export const MIN_HALF_LIFE_DAYS = 1;
export const MAX_HALF_LIFE_DAYS = 3650;

export const DEFAULT_STALE_THRESHOLD = 0.25;
export const MIN_STALE_THRESHOLD = 0.05;
export const MAX_STALE_THRESHOLD = 0.9;
export const DEFAULT_FRESH_THRESHOLD = 0.6;

export const DEFAULT_RADAR_LIMIT = 100;
export const MAX_RADAR_LIMIT = 150;

export const MAX_CONTRADICTION_SCAN_ITEMS = 150;
export const MAX_CONTRADICTIONS = 30;
export const MAX_EPISODIC_CLUSTERS = 20;
export const MAX_CLUSTER_MEMBERS = 20;
export const MAX_PREVIEW_MEMORY_IDS = 30;
export const MAX_ARCHIVE_BATCH_SIZE = 50;
export const MAX_SOP_STEPS = 12;

export const AUDIT_ACTION_ARCHIVE_STALE = "memory_crystallizer.archive_stale";

export const MEMORY_DECAY_TIERS = [
  "fresh",
  "aging",
  "stale_candidate",
] as const;
export type MemoryDecayTier = (typeof MEMORY_DECAY_TIERS)[number];

export const MEMORY_CONTRADICTION_TYPES = [
  "polarity_conflict",
  "value_conflict",
] as const;
export type MemoryContradictionType =
  (typeof MEMORY_CONTRADICTION_TYPES)[number];

export const MEMORY_CONTRADICTION_SEVERITIES = ["high", "medium"] as const;
export type MemoryContradictionSeverity =
  (typeof MEMORY_CONTRADICTION_SEVERITIES)[number];

export const CRYSTALLIZED_SOP_STEP_PHASES = [
  "diagnose",
  "mitigate",
  "verify",
  "prevent",
] as const;
export type CrystallizedSopStepPhase =
  (typeof CRYSTALLIZED_SOP_STEP_PHASES)[number];

export const ARCHIVE_STALE_SKIP_REASONS = [
  "not_found",
  "not_active",
  "not_stale",
  "race_conflict",
] as const;
export type ArchiveStaleSkipReason =
  (typeof ARCHIVE_STALE_SKIP_REASONS)[number];

/** Normalized active/candidate memory row passed into pure intelligence utilities. */
export interface MemoryIntelligenceItem {
  id: string;
  employeeId: string;
  employeeName?: string | null;
  scope: MemoryScope;
  ownerUserId?: number | null;
  kind: MemoryKind;
  content: string;
  outcome?: MemoryOutcome | null;
  tags?: string | null;
  sensitivity?: MemorySensitivity;
  /** 0..1 importance score (serves as confidence/importance weight in `memory`). */
  importance: number;
  /** 0..1 vitality score (defaults to 1 when omitted). */
  vitality?: number;
  /** Cumulative recall access count (>= 0). */
  accessCount: number;
  lastAccessedAt: Date | string | null;
  ttlAt?: Date | string | null;
  status?: MemoryGovernanceStatus;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface ScoreMemoryDecayOptions {
  now?: Date | string | number;
  halfLifeDays?: number;
  staleThreshold?: number;
  freshThreshold?: number;
}

export interface MemoryDecayDistribution {
  total: number;
  fresh: number;
  aging: number;
  staleCandidate: number;
  freshPct: number;
  agingPct: number;
  staleCandidatePct: number;
  avgRetentionScore: number;
  halfLifeDays: number;
  staleThreshold: number;
  freshThreshold: number;
}

export interface MemoryDecayScoredItem {
  memoryId: string;
  employeeId: string;
  employeeName: string | null;
  scope: MemoryScope;
  kind: MemoryKind;
  contentPreview: string;
  tags: string[];
  importance: number;
  vitality: number;
  accessCount: number;
  lastActiveAt: string;
  idleDays: number;
  retentionScore: number;
  tier: MemoryDecayTier;
  decayReasons: string[];
}

export interface ScoreMemoryDecayResult {
  distribution: MemoryDecayDistribution;
  items: MemoryDecayScoredItem[];
  staleCandidates: MemoryDecayScoredItem[];
}

export interface DetectContradictionsOptions {
  maxScanItems?: number;
  maxContradictions?: number;
  /** Default false: compare memories belonging to the same employee. */
  crossEmployee?: boolean;
}

export interface MemoryContradictionMemoryRef {
  memoryId: string;
  employeeId: string;
  employeeName: string | null;
  scope: MemoryScope;
  kind: MemoryKind;
  contentPreview: string;
  importance: number;
  updatedAt: string;
}

export interface MemoryContradictionEvidence {
  detail: string;
  positiveCue?: string;
  negativeCue?: string;
  slot?: string;
  valueA?: string;
  valueB?: string;
}

export interface MemoryContradictionPair {
  contradictionId: string;
  employeeId: string;
  employeeName: string | null;
  conflictType: MemoryContradictionType;
  severity: MemoryContradictionSeverity;
  confidence: number;
  subjectOverlap: number;
  sharedTopics: string[];
  memoryA: MemoryContradictionMemoryRef;
  memoryB: MemoryContradictionMemoryRef;
  evidence: MemoryContradictionEvidence;
}

export interface ClusterEpisodesOptions {
  maxScanItems?: number;
  maxClusters?: number;
  minClusterSize?: number;
}

export interface EpisodicClusterCandidate {
  clusterId: string;
  employeeId: string;
  employeeName: string | null;
  topicLabel: string;
  sharedTopics: string[];
  memoryIds: string[];
  memoryCount: number;
  succeededCount: number;
  failedCount: number;
  avgImportance: number;
  latestAt: string;
  suggestedTitle: string;
  suggestedSlug: string;
  readinessPct: number;
  samplePreviews: string[];
}

export interface CrystallizeSopOptions {
  titleHint?: string;
  employeeName?: string | null;
  now?: Date | string | number;
}

export interface CrystallizedSopStep {
  order: number;
  phase: CrystallizedSopStepPhase;
  action: string;
  rationale: string;
  sourceMemoryIds: string[];
}

export interface CrystallizedSourceMemoryRef {
  memoryId: string;
  employeeId: string;
  kind: MemoryKind;
  outcome: MemoryOutcome | null;
  contentPreview: string;
  createdAt: string;
}

export interface CrystallizedSopDraft {
  suggestedSlug: string;
  title: string;
  triggerCondition: string;
  steps: CrystallizedSopStep[];
  sourceMemoryIds: string[];
  sourceMemories: CrystallizedSourceMemoryRef[];
  employeeId: string | null;
  employeeName: string | null;
  confidencePct: number;
  contentSha256: string;
  markdown: string;
  dryRunOnly: true;
  generatedAt: string;
}
