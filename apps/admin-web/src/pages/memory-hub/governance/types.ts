/**
 * W4-8 · 记忆治理前端契约（对齐后端 `/memory-governance`）。
 * 与后端 `memory-governance.service.ts` 的投影字段一一对应。
 */

/** 治理状态（与后端 CHECK 约束同口径）。 */
export type GovMemoryStatus = 'active' | 'superseded' | 'archived' | 'pending_review';

/** 合并策略。 */
export type MergeStrategy = 'keep_target' | 'keep_source' | 'concat';

/** 治理视角记忆摘要。 */
export interface GovernanceMemory {
  id: string;
  employeeId: string;
  scope: string;
  content: string;
  sensitivity: string;
  importance: number;
  status: GovMemoryStatus;
  supersededById: string | null;
  createdAt: string;
}

/** 治理概览统计。 */
export interface GovernanceStats {
  active: number;
  superseded: number;
  archived: number;
  lowImportance: number;
  avgImportance: number;
  candidateGroups: number;
}

/** 潜在冲突对。 */
export interface ConflictPair {
  memoryA: GovernanceMemory;
  memoryB: GovernanceMemory;
  similarity: number;
  reason: string;
}

/** 单条打分建议。 */
export interface ScoredMemory {
  id: string;
  employeeId: string;
  current: number;
  proposed: number;
}

/** 打分返回。 */
export interface AutoScoreResult {
  dryRun: boolean;
  total: number;
  updated: number;
  results: ScoredMemory[];
}

/** 治理分页列表。 */
export interface GovernanceMemoriesPage {
  items: GovernanceMemory[];
  total: number;
  page: number;
  pageSize: number;
}

/** 治理列表查询参数。 */
export interface GovernanceMemoriesQuery {
  status?: string;
  employeeId?: string;
  minImportance?: number;
  maxImportance?: number;
  page?: number;
  pageSize?: number;
}

/** 记忆整合触发来源（对齐后端 MemoryConsolidationTriggerMode）。 */
export type MemoryConsolidationTriggerMode = 'cron' | 'manual';

/** 记忆整合操作类型（对齐后端 diff 四类分组键）。 */
export type MemoryConsolidationOperationAction = 'merged' | 'decayed' | 'archived' | 'gc';

/** 单条记忆变更前/后紧凑快照。 */
export interface MemoryConsolidationSnapshot {
  status: GovMemoryStatus;
  vitality: number;
  supersededById: string | null;
  contentPreview: string;
}

/** 单次整合写操作明细（用于 Diff 展示与原子回滚）。 */
export interface MemoryConsolidationOperation {
  memoryId: string;
  action: MemoryConsolidationOperationAction;
  before: MemoryConsolidationSnapshot;
  after: MemoryConsolidationSnapshot;
  meta?: {
    similarity?: number;
    confidence?: number;
    idleDays?: number;
    keepId?: string;
    keepContentPreview?: string;
  };
}

/** 单次整合统计计数。 */
export interface MemoryConsolidateCounts {
  scanned: number;
  decayed: number;
  archivedLowVitality: number;
  merged: number;
  archivedGc: number;
  archived: number;
  activeBefore: number;
  activeAfter: number;
}

/** 整合阈值配置。 */
export interface MemoryConsolidateConfig {
  idleMinutes: number;
  similarityMerge: number;
  decayFactor: number;
  archiveVitality: number;
  maxActiveAtoms: number;
  gcMinConfidence: number;
  gcIdleDays: number;
}

/** 修订摘要。 */
export interface MemoryConsolidationRevisionSummary {
  counts: MemoryConsolidateCounts;
  config: MemoryConsolidateConfig;
  startedAt: string;
  finishedAt: string;
  operationCount: number;
}

/** 分页查询记忆整合修订列表单行。 */
export interface MemoryConsolidationRevisionListItem {
  id: string;
  revisionSeq: number;
  triggerMode: MemoryConsolidationTriggerMode;
  actorUserId: number | null;
  summary: MemoryConsolidationRevisionSummary;
  affectedCount: number;
  rolledBackAt: string | null;
  rolledBackByUserId: number | null;
  createdAt: string;
}

/** 修订历史分页信封。 */
export interface MemoryConsolidationRevisionsPage {
  items: MemoryConsolidationRevisionListItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 修订历史查询参数。 */
export interface MemoryConsolidationRevisionsQuery {
  page?: number;
  pageSize?: number;
  triggerMode?: MemoryConsolidationTriggerMode;
  rolledBack?: 'true' | 'false';
}

/** 按操作类型分组的 Diff 容器。 */
export interface MemoryConsolidationDiffGroups {
  merged: MemoryConsolidationOperation[];
  decayed: MemoryConsolidationOperation[];
  archived: MemoryConsolidationOperation[];
  gc: MemoryConsolidationOperation[];
}

/** GET /memory-governance/consolidate/revisions/:id/diff 响应体。 */
export interface MemoryConsolidationRevisionDiff {
  id: string;
  revisionSeq: number;
  triggerMode: MemoryConsolidationTriggerMode;
  actorUserId: number | null;
  affectedCount: number;
  operationCount: number;
  rolledBackAt: string | null;
  rolledBackByUserId: number | null;
  createdAt: string;
  summary: MemoryConsolidationRevisionSummary;
  groupCounts: Record<MemoryConsolidationOperationAction, number>;
  groups: MemoryConsolidationDiffGroups;
}

/** POST /memory-governance/consolidate/revisions/:id/rollback 响应体。 */
export interface MemoryConsolidationRollbackResult {
  id: string;
  revisionSeq: number;
  affectedCount: number;
  restoredCount: number;
  skippedCount: number;
  missingMemoryIds: string[];
  rolledBackAt: string;
  rolledBackByUserId: number | null;
}

/** POST /memory-governance/consolidate/run 响应体。 */
export interface MemoryConsolidateRunResult {
  dryRun: boolean;
  counts: MemoryConsolidateCounts;
  config: MemoryConsolidateConfig;
  startedAt: string;
  finishedAt: string;
  revisionId?: string;
  revisionSeq?: number;
}

/** GET /memory-governance/consolidate/status 响应体。 */
export interface MemoryConsolidateStatus {
  config: MemoryConsolidateConfig;
  lastResult: MemoryConsolidateRunResult | null;
}
