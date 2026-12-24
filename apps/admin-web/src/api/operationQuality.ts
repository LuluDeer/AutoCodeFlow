/**
 * W9-6 客观运行质量汇总快照 API 客户端（后端前缀 `/api/operation-quality`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/operation-quality/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  GenerateSnapshotPayload,
  ListSnapshotsQuery,
  OperationQualitySnapshot,
  OperationQualitySnapshotListResponse,
  OperationQualitySummary,
  OperationQualitySummaryQuery,
} from '../pages/operation-quality/types';

/** 分页列出可见质量快照。 */
export function listOperationQualitySnapshots(
  params: ListSnapshotsQuery = {},
  signal?: AbortSignal,
): Promise<OperationQualitySnapshotListResponse> {
  return client.get<OperationQualitySnapshotListResponse>(
    '/operation-quality/snapshots',
    { params, signal },
  );
}

/** 读取快照详情。 */
export function getOperationQualitySnapshot(
  id: string,
  signal?: AbortSignal,
): Promise<OperationQualitySnapshot> {
  return client.get<OperationQualitySnapshot>(
    `/operation-quality/snapshots/${encodeURIComponent(id)}`,
    { signal },
  );
}

/** 生成周期质量快照（仅 ADMIN；时间窗 ≤ 90 天）。 */
export function generateOperationQualitySnapshot(
  body: GenerateSnapshotPayload,
): Promise<OperationQualitySnapshot> {
  return client.post<OperationQualitySnapshot>(
    '/operation-quality/snapshots/generate',
    body,
  );
}

/** 最近 30 天客观运行质量汇总。 */
export function getOperationQualitySummary(
  params: OperationQualitySummaryQuery = {},
  signal?: AbortSignal,
): Promise<OperationQualitySummary> {
  return client.get<OperationQualitySummary>('/operation-quality/summary', {
    params,
    signal,
  });
}
