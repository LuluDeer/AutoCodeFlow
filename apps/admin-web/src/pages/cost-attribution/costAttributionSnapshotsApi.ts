import { client } from '../../api/client';
import type {
  CostAttributionGroupBy,
  CostAttributionSnapshotListResult,
  GenerateCostSnapshotRequest,
  GenerateCostSnapshotResult,
} from './types';

/** GET /cost-attribution/snapshots（ADMIN-only，冻结月度成本分摊快照列表）。 */
export function listCostAttributionSnapshots(
  params?: {
    periodMonth?: string;
    groupBy?: CostAttributionGroupBy;
    limit?: number;
  },
  signal?: AbortSignal,
): Promise<CostAttributionSnapshotListResult> {
  return client.get<CostAttributionSnapshotListResult>('/cost-attribution/snapshots', {
    params,
    ...(signal ? { signal } : {}),
  });
}

/** POST /cost-attribution/snapshots/generate（ADMIN-only，手工生成/刷新月度快照）。 */
export function generateCostAttributionSnapshots(
  body: GenerateCostSnapshotRequest,
): Promise<GenerateCostSnapshotResult> {
  return client.post<GenerateCostSnapshotResult>(
    '/cost-attribution/snapshots/generate',
    body,
  );
}
