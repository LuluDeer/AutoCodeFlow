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
