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
  MergeStrategy,
} from './types';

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
    client.post<GovernanceMemory>(`/memory-governance/${id}/archive`),

  /** 恢复归档记忆。 */
  restore: (id: string) =>
    client.post<GovernanceMemory>(`/memory-governance/${id}/restore`),

  /** 待审记忆分页列表（pending_review）。 */
  pending: (query: GovernanceMemoriesQuery) =>
    client.get<GovernanceMemoriesPage>('/memory-governance/pending', { params: query }),

  /** 提交审阅：active → pending_review。 */
  submitReview: (id: string) =>
    client.post<GovernanceMemory>(`/memory-governance/${id}/submit-review`),

  /** 审阅通过：pending_review → active。 */
  approveReview: (id: string) =>
    client.post<GovernanceMemory>(`/memory-governance/${id}/approve-review`),

  /** 审阅驳回：pending_review → archived。 */
  rejectReview: (id: string) =>
    client.post<GovernanceMemory>(`/memory-governance/${id}/reject-review`),

  /** 治理视角分页列表。 */
  memories: (query: GovernanceMemoriesQuery) =>
    client.get<GovernanceMemoriesPage>('/memory-governance/memories', { params: query }),
};
