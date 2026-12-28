/**
 * W7-4 数字员工评测集与回归运行 API 客户端（后端前缀 `/api/agent-evals`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/agent-evals/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  CreateEvalCasePayload,
  CreateEvalDatasetPayload,
  CreateEvalRunPayload,
  EvalCase,
  EvalCaseListResponse,
  EvalDataset,
  EvalDatasetListResponse,
  EvalDatasetStats,
  EvalRun,
  EvalRunDetail,
  EvalRunListResponse,
  ListEvalDatasetsQuery,
  ListEvalRunsQuery,
  SubmitEvalResultPayload,
  UpdateEvalCasePayload,
  UpdateEvalDatasetPayload,
} from '../pages/agent-evals/types';

/** 分页列出可见评测集（team 全员可见 + private 仅创建者/管理员）。 */
export function listEvalDatasets(
  params: ListEvalDatasetsQuery = {},
  signal?: AbortSignal,
): Promise<EvalDatasetListResponse> {
  return client.get<EvalDatasetListResponse>('/agent-evals/datasets', { params, signal });
}

/** 新建评测集（名称全局唯一，冲突返回 409）。 */
export function createEvalDataset(
  body: CreateEvalDatasetPayload,
): Promise<EvalDataset> {
  return client.post<EvalDataset>('/agent-evals/datasets', body);
}

/** 读取评测集详情（含用例数与最近运行摘要）。 */
export function getEvalDataset(
  id: string,
  signal?: AbortSignal,
): Promise<EvalDataset> {
  return client.get<EvalDataset>(`/agent-evals/datasets/${encodeURIComponent(id)}`, {
    signal,
  });
}

/** 更新评测集（创建者或管理员）。 */
export function updateEvalDataset(
  id: string,
  body: UpdateEvalDatasetPayload,
): Promise<EvalDataset> {
  return client.patch<EvalDataset>(
    `/agent-evals/datasets/${encodeURIComponent(id)}`,
    body,
  );
}

/** 删除评测集（创建者或管理员；级联删用例 / 运行 / 结果）。 */
export function deleteEvalDataset(id: string): Promise<void> {
  return client.delete<void>(`/agent-evals/datasets/${encodeURIComponent(id)}`);
}

/** 列出评测集下的全部用例（按 orderIndex 升序）。 */
export function listEvalCases(
  datasetId: string,
  signal?: AbortSignal,
): Promise<EvalCaseListResponse> {
  return client.get<EvalCaseListResponse>(
    `/agent-evals/datasets/${encodeURIComponent(datasetId)}/cases`,
    { signal },
  );
}

/** 新建评测用例（评测集创建者或管理员）。 */
export function createEvalCase(
  datasetId: string,
  body: CreateEvalCasePayload,
): Promise<EvalCase> {
  return client.post<EvalCase>(
    `/agent-evals/datasets/${encodeURIComponent(datasetId)}/cases`,
    body,
  );
}

/** 更新评测用例（所属评测集创建者或管理员）。 */
export function updateEvalCase(
  caseId: string,
  body: UpdateEvalCasePayload,
): Promise<EvalCase> {
  return client.patch<EvalCase>(
    `/agent-evals/cases/${encodeURIComponent(caseId)}`,
    body,
  );
}

/** 删除评测用例（所属评测集创建者或管理员）。 */
export function deleteEvalCase(caseId: string): Promise<void> {
  return client.delete<void>(`/agent-evals/cases/${encodeURIComponent(caseId)}`);
}

/** 发起评测运行（要求评测集有用例，否则 400）。 */
export function createEvalRun(
  datasetId: string,
  body: CreateEvalRunPayload = {},
): Promise<EvalRunDetail> {
  return client.post<EvalRunDetail>(
    `/agent-evals/datasets/${encodeURIComponent(datasetId)}/runs`,
    body,
  );
}

/** 分页列出运行（按数据集可见性过滤）。 */
export function listEvalRuns(
  params: ListEvalRunsQuery = {},
  signal?: AbortSignal,
): Promise<EvalRunListResponse> {
  return client.get<EvalRunListResponse>('/agent-evals/runs', { params, signal });
}

/** 读取运行详情（含逐条结果）。 */
export function getEvalRun(
  id: string,
  signal?: AbortSignal,
): Promise<EvalRunDetail> {
  return client.get<EvalRunDetail>(`/agent-evals/runs/${encodeURIComponent(id)}`, {
    signal,
  });
}

/** 提交单条评测结果（运行创建者或管理员；运行非 running 返回 409）。 */
export function submitEvalResult(
  runId: string,
  resultId: string,
  body: SubmitEvalResultPayload,
): Promise<EvalRunDetail> {
  return client.patch<EvalRunDetail>(
    `/agent-evals/runs/${encodeURIComponent(runId)}/results/${encodeURIComponent(resultId)}`,
    body,
  );
}

/** 取消运行（运行创建者或管理员）。 */
export function cancelEvalRun(runId: string): Promise<EvalRun> {
  return client.post<EvalRun>(
    `/agent-evals/runs/${encodeURIComponent(runId)}/cancel`,
  );
}

/** 最近 N 次已完成运行的通过率趋势（默认 20 条，时间升序）。 */
export function getEvalDatasetStats(
  datasetId: string,
  limit?: number,
  signal?: AbortSignal,
): Promise<EvalDatasetStats> {
  return client.get<EvalDatasetStats>(
    `/agent-evals/datasets/${encodeURIComponent(datasetId)}/stats`,
    { params: limit ? { limit } : undefined, signal },
  );
}
