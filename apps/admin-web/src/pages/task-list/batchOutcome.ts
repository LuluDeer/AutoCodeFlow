import { summarizeBatch, type BatchItemResult, type BatchOutcome } from '../../api/tasks';

/**
 * `summarizeBatch` 的选中集增强版。
 *
 * api/tasks.ts 属主控独占写域，故不直接改它的 `summarizeBatch`；本模块沿用其
 * 逐项 `{id, error?}` 口径，额外产出**全量失败 id 集合**（不是只截前 3 条的
 * 提示用 failures）。批量操作后把选中集收敛为这个集合，才能避免重试时把
 * 已成功项再次触发/暂停/恢复；delete 的失败项仍留在列表里，同样要保留选中。
 */
export type BatchSelectionOutcome = BatchOutcome & { failedIds: string[] };

export function summarizeBatchSelection(
  results: BatchItemResult[] | undefined | null,
): BatchSelectionOutcome {
  const list = Array.isArray(results) ? results : [];
  const failedIds = list.filter((r) => r && r.error).map((r) => r.id);
  return { ...summarizeBatch(list), failedIds };
}
