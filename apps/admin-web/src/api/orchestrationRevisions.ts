/**
 * 编排图修订历史、语义图差异对比与一键安全回滚 API 客户端（对接 W49-5-ORCH-BE）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 * - `GET  /api/orchestration-graphs/:id/revisions`
 * - `POST /api/orchestration-graphs/:id/revisions/snapshot`
 * - `GET  /api/orchestration-graphs/:id/revisions/diff?from=<v1>&to=<v2>`
 * - `POST /api/orchestration-graphs/:id/revisions/:version/rollback`
 *
 * 类型单一事实源位于 `pages/orchestration/components/OrchestrationRevisionDiffDrawer.tsx`，
 * 本文件仅做 `export type` 重导出，遵循 `check-web-type-drift` 守卫。
 */
import { client } from './client';
import type {
  CreateOrchestrationRevisionSnapshotPayload,
  OrchestrationGraphRevisionDiffResponse,
  OrchestrationGraphRevisionItem,
  OrchestrationGraphRevisionListRawResponse,
  OrchestrationGraphRevisionListResponse,
  OrchestrationGraphRevisionRollbackResponse,
  OrchestrationRevisionDiffParams,
  OrchestrationRevisionRequestOptions,
  RollbackOrchestrationRevisionPayload,
} from '../pages/orchestration/components/OrchestrationRevisionDiffDrawer';

export type {
  CreateOrchestrationRevisionSnapshotPayload,
  OrchestrationDiffEdgeSnapshot,
  OrchestrationDiffFieldChange,
  OrchestrationDiffFilterScope,
  OrchestrationDiffModifiedEdge,
  OrchestrationDiffModifiedNode,
  OrchestrationDiffNodeSnapshot,
  OrchestrationDiffRiskAlert,
  OrchestrationDiffRiskSeverity,
  OrchestrationGraphRevisionDiffResponse,
  OrchestrationGraphRevisionItem,
  OrchestrationGraphRevisionListRawResponse,
  OrchestrationGraphRevisionListResponse,
  OrchestrationGraphRevisionRollbackResponse,
  OrchestrationRevisionDiffDrawerProps,
  OrchestrationRevisionDiffParams,
  OrchestrationRevisionRequestOptions,
  RollbackOrchestrationRevisionPayload,
} from '../pages/orchestration/components/OrchestrationRevisionDiffDrawer';

function buildRequestConfig(options?: OrchestrationRevisionRequestOptions) {
  return {
    ...(options?.signal ? { signal: options.signal } : {}),
    ...(options?.skipGlobalToast ? { skipGlobalToast: true } : {}),
  };
}

function revisionsBasePath(graphId: string): string {
  return `/orchestration-graphs/${encodeURIComponent(graphId)}/revisions`;
}

/** 获取编排图修订快照列表（兼容 `items` 与 `revisions` 包装字段）。 */
export async function listOrchestrationRevisions(
  graphId: string,
  options?: OrchestrationRevisionRequestOptions,
): Promise<OrchestrationGraphRevisionListResponse> {
  const raw = await client.get<OrchestrationGraphRevisionListRawResponse>(
    revisionsBasePath(graphId),
    buildRequestConfig(options),
  );
  const items = Array.isArray(raw?.items)
    ? raw.items
    : Array.isArray(raw?.revisions)
      ? raw.revisions
      : [];
  const inferredVersion = items.reduce((max, item) => Math.max(max, item.version), 0);

  return {
    graphId: raw?.graphId ?? graphId,
    currentVersion:
      typeof raw?.currentVersion === 'number' ? raw.currentVersion : inferredVersion,
    items,
  };
}

/** 为编排图当前拓扑与配置保存一条不可变修订快照。 */
export function createOrchestrationRevisionSnapshot(
  graphId: string,
  payload?: CreateOrchestrationRevisionSnapshotPayload,
  options?: OrchestrationRevisionRequestOptions,
): Promise<OrchestrationGraphRevisionItem> {
  const changeNote = payload?.changeNote?.trim();
  return client.post<OrchestrationGraphRevisionItem>(
    `${revisionsBasePath(graphId)}/snapshot`,
    changeNote ? { changeNote } : {},
    buildRequestConfig(options),
  );
}

/** 获取指定编排图两个版本之间的语义图差异（节点、边、字段变更与安全风险提示）。 */
export function getOrchestrationRevisionDiff(
  graphId: string,
  params: OrchestrationRevisionDiffParams,
  options?: OrchestrationRevisionRequestOptions,
): Promise<OrchestrationGraphRevisionDiffResponse> {
  return client.get<OrchestrationGraphRevisionDiffResponse>(
    `${revisionsBasePath(graphId)}/diff`,
    {
      params: { from: params.from, to: params.to },
      ...buildRequestConfig(options),
    },
  );
}

/** 基于目标历史版本快照生成新版本号执行安全回滚（不影响在途历史运行实例）。 */
export function rollbackOrchestrationRevision(
  graphId: string,
  version: number,
  payload?: RollbackOrchestrationRevisionPayload,
  options?: OrchestrationRevisionRequestOptions,
): Promise<OrchestrationGraphRevisionRollbackResponse> {
  const changeNote = payload?.changeNote?.trim();
  return client.post<OrchestrationGraphRevisionRollbackResponse>(
    `${revisionsBasePath(graphId)}/${encodeURIComponent(String(version))}/rollback`,
    changeNote ? { changeNote } : {},
    buildRequestConfig(options),
  );
}

export const orchestrationRevisionsApi = {
  listRevisions: listOrchestrationRevisions,
  createSnapshot: createOrchestrationRevisionSnapshot,
  getDiff: getOrchestrationRevisionDiff,
  rollback: rollbackOrchestrationRevision,
};
