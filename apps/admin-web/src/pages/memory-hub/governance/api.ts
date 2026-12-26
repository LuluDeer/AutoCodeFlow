/**
 * W4-8 · 记忆治理 API 调用。
 *
 * baseURL 由 `client.ts` axios 实例统一注入（`/api`），这里路径不带 `/api` 前缀。
 */
import { client } from '../../../api/client';
import type {
  AutoScoreResult,
  ConflictPair,
  GovernanceMemoriesPage,
  GovernanceMemoriesQuery,
  GovernanceMemory,
  GovernanceStats,
  MemoryConsolidateRunResult,
  MemoryConsolidateStatus,
  MemoryConsolidationRevisionDiff,
  MemoryConsolidationRevisionsPage,
  MemoryConsolidationRevisionsQuery,
  MemoryConsolidationRollbackResult,
  MergeStrategy,
} from './types';

/** 获取记忆整合配置与上次结果（GET /memory-governance/consolidate/status）。 */
export function getMemoryConsolidationStatus(): Promise<MemoryConsolidateStatus> {
  return client.get<MemoryConsolidateStatus>('/memory-governance/consolidate/status');
}

/** 执行或模拟一次记忆整合（POST /memory-governance/consolidate/run）。 */
export function runMemoryConsolidation(
  payload: { dryRun?: boolean } = {},
): Promise<MemoryConsolidateRunResult> {
  return client.post<MemoryConsolidateRunResult>('/memory-governance/consolidate/run', payload);
}

/** 分页查询记忆整合修订历史（GET /memory-governance/consolidate/revisions）。 */
export function listMemoryConsolidationRevisions(
  query: MemoryConsolidationRevisionsQuery = {},
): Promise<MemoryConsolidationRevisionsPage> {
  return client.get<MemoryConsolidationRevisionsPage>(
    '/memory-governance/consolidate/revisions',
    { params: query },
  );
}

/** 查看单次记忆整合修订的分组 Diff（GET /memory-governance/consolidate/revisions/:id/diff）。 */
export function getMemoryConsolidationRevisionDiff(
  id: string,
): Promise<MemoryConsolidationRevisionDiff> {
  return client.get<MemoryConsolidationRevisionDiff>(
    `/memory-governance/consolidate/revisions/${encodeURIComponent(id)}/diff`,
  );
}

/** 事务内原子回滚单次记忆整合修订（POST /memory-governance/consolidate/revisions/:id/rollback）。 */
export function rollbackMemoryConsolidationRevision(
  id: string,
): Promise<MemoryConsolidationRollbackResult> {
  return client.post<MemoryConsolidationRollbackResult>(
    `/memory-governance/consolidate/revisions/${encodeURIComponent(id)}/rollback`,
  );
}

export const memoryGovApi = {
  /** 治理概览统计。 */
  stats: (employeeId?: string) =>
    client.get<GovernanceStats>('/memory-governance/stats', {
      params: { employeeId },
    }),

  /** 批量打分（dryRun 只预览不落库）。 */
  autoScore: (payload: { dryRun?: boolean; employeeId?: string; limit?: number }) =>
    client.post<AutoScoreResult>('/memory-governance/auto-score', payload),

  /** 潜在冲突对。 */
  conflicts: (params: { employeeId?: string; limit?: number }) =>
    client.get<{ items: ConflictPair[] }>('/memory-governance/conflicts', { params }),

  /** 合并两条记忆。 */
  merge: (payload: { sourceId: string; targetId: string; strategy: MergeStrategy }) =>
    client.post<{ winner: GovernanceMemory; loser: GovernanceMemory }>(
      '/memory-governance/merge',
      payload,
    ),

  /** 归档记忆。 */
  archive: (id: string) =>
    client.post<GovernanceMemory>(`/memory-governance/${encodeURIComponent(id)}/archive`),

  /** 恢复归档记忆。 */
  restore: (id: string) =>
    client.post<GovernanceMemory>(`/memory-governance/${encodeURIComponent(id)}/restore`),

  /** 待审记忆分页列表（pending_review）。 */
  pending: (query: GovernanceMemoriesQuery) =>
    client.get<GovernanceMemoriesPage>('/memory-governance/pending', { params: query }),

  /** 提交审阅：active → pending_review。 */
  submitReview: (id: string) =>
    client.post<GovernanceMemory>(`/memory-governance/${encodeURIComponent(id)}/submit-review`),

  /** 审阅通过：pending_review → active。 */
  approveReview: (id: string) =>
    client.post<GovernanceMemory>(`/memory-governance/${encodeURIComponent(id)}/approve-review`),

  /** 审阅驳回：pending_review → archived。 */
  rejectReview: (id: string) =>
    client.post<GovernanceMemory>(`/memory-governance/${encodeURIComponent(id)}/reject-review`),

  /** 治理视角分页列表。 */
  memories: (query: GovernanceMemoriesQuery) =>
    client.get<GovernanceMemoriesPage>('/memory-governance/memories', { params: query }),

  /** 记忆整合配置与上次结果。 */
  consolidateStatus: getMemoryConsolidationStatus,

  /** 执行或模拟一次记忆整合。 */
  runConsolidate: runMemoryConsolidation,

  /** 分页查询记忆整合修订历史。 */
  listConsolidateRevisions: listMemoryConsolidationRevisions,

  /** 查看单次整合修订 Diff。 */
  getConsolidateRevisionDiff: getMemoryConsolidationRevisionDiff,

  /** 事务内原子回滚单次整合修订。 */
  rollbackConsolidateRevision: rollbackMemoryConsolidationRevision,
};
