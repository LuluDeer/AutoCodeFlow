/**
 * 评测失败根因 Pareto 分类与脱敏会话用例采集 API 客户端（`/api/agent-evals`）。
 *
 * `client` 的 baseURL 已含 `/api`，此处统一使用相对路径。
 * 所有对象契约类型单源定义在 `pages/agent-evals/EvalFailureTaxonomyCard.tsx` 与
 * `pages/agent-evals/HarvestSessionToEvalModal.tsx`，本文件仅保留 `as const` 元组镜像与
 * `export type` 重导出，以遵守 `check-web-type-drift` 守卫。
 */
import { client } from './client';
import type {
  EvalFailureTaxonomyCatalog,
  EvalRunFailureTaxonomy,
} from '../pages/agent-evals/EvalFailureTaxonomyCard';
import type {
  HarvestFromSessionResult,
  ImportEvalCaseFromSessionPayload,
} from '../pages/agent-evals/HarvestSessionToEvalModal';

export type {
  EvalFailureCategoryDescriptor,
  EvalFailureOwnerLayer,
  EvalFailureTaxonomyBucket,
  EvalFailureTaxonomyCardProps,
  EvalFailureTaxonomyCaseBreakdown,
  EvalFailureTaxonomyCatalog,
  EvalRunFailureTaxonomy,
} from '../pages/agent-evals/EvalFailureTaxonomyCard';

export type {
  HarvestFromSessionResult,
  HarvestSessionToEvalModalProps,
  HarvestedEvalCasePreview,
  ImportEvalCaseFromSessionPayload,
} from '../pages/agent-evals/HarvestSessionToEvalModal';

/** 8 个标准失败根因桶 + `other` 兜底（与后端 `EVAL_FAILURE_CATEGORIES` 逐字对齐）。 */
export const EVAL_FAILURE_CATEGORIES = [
  'planner_decomposition',
  'subtask_ambiguity',
  'tool_selection',
  'tool_capability',
  'context_overflow',
  'format_violation',
  'reasoning_coding',
  'policy_blocked',
  'other',
] as const;
export type EvalFailureCategory = (typeof EVAL_FAILURE_CATEGORIES)[number];

/** 会话采集用例极性枚举（与后端 `EVAL_HARVEST_POLARITIES` 逐字对齐）。 */
export const EVAL_HARVEST_POLARITIES = [
  'positive',
  'negative_anti_pattern',
] as const;
export type EvalHarvestPolarity = (typeof EVAL_HARVEST_POLARITIES)[number];

/** 获取 8 类标准失败根因分类目录与修复建议。 */
export function getFailureTaxonomyCategories(
  signal?: AbortSignal,
): Promise<EvalFailureTaxonomyCatalog> {
  return client.get<EvalFailureTaxonomyCatalog>(
    '/agent-evals/taxonomy/categories',
    signal ? { signal } : undefined,
  );
}

/** 获取单次评测运行的失败根因 Pareto 分析报告（纯确定性、零 LLM 成本）。 */
export function getRunFailureTaxonomy(
  runId: string,
  signal?: AbortSignal,
): Promise<EvalRunFailureTaxonomy> {
  return client.get<EvalRunFailureTaxonomy>(
    `/agent-evals/runs/${encodeURIComponent(runId)}/failure-taxonomy`,
    signal ? { signal } : undefined,
  );
}

/** 从脱敏生产会话预览（dryRun=true）或导入回归评测用例。 */
export function importEvalCaseFromSession(
  datasetId: string,
  payload: ImportEvalCaseFromSessionPayload,
): Promise<HarvestFromSessionResult> {
  return client.post<HarvestFromSessionResult>(
    `/agent-evals/datasets/${encodeURIComponent(datasetId)}/import-from-session`,
    payload,
  );
}

export const evalTaxonomyApi = {
  getCategories: getFailureTaxonomyCategories,
  getRunFailureTaxonomy,
  importCaseFromSession: importEvalCaseFromSession,
};
