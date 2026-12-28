/**
 * 可审计跨环境配置晋升 API 客户端（后端前缀 `/api/env-promotion`，仅 ADMIN）。
 *
 * `client` 的 baseURL 已含 `/api`，此处仅写相对路径；所有 DTO 类型定义在
 * `pages/env-promotion/types` 并经 `export type` 重导出，遵守 `check-web-type-drift` 守卫。
 */
import { client } from './client';
import type {
  ApplyItemOutcome,
  ApplyPromotionBundlePayload,
  ApplyPromotionResponse,
  ApplyResult,
  ApprovePromotionBundlePayload,
  CreatePromotionBundlePayload,
  FieldDiffEntry,
  ImportPreviewPayload,
  ImportPromotionBundlePayload,
  ItemPreflightReport,
  ListPromotionBundlesQuery,
  MissingDependencyWarning,
  PreflightPromotionBundlePayload,
  PreflightReport,
  PreflightSummary,
  PromotionAssetSelection,
  PromotionAssetType,
  PromotionBundleDetail,
  PromotionBundleItem,
  PromotionBundleListItem,
  PromotionBundleListResponse,
  PromotionBundleStatus,
  PromotionDependencyKind,
  PromotionDependencyRef,
  PromotionEnvironment,
  PromotionExportEnvelope,
  PromotionItemAction,
  PromotionManifest,
  PromotionManifestSummary,
  PromotionRiskLevel,
  RejectPromotionBundlePayload,
  RollbackItemOutcome,
  RollbackItemSnapshot,
  RollbackPromotionBundlePayload,
  RollbackPromotionResponse,
  RollbackResult,
  RollbackSnapshot,
} from '../pages/env-promotion/types';

export {
  PROMOTION_ASSET_TYPES,
  PROMOTION_BUNDLE_STATUSES,
  PROMOTION_ENVIRONMENTS,
  PROMOTION_MANIFEST_SCHEMA_VERSION,
  PROMOTION_RISK_LEVELS,
} from '../pages/env-promotion/types';

export type {
  ApplyItemOutcome,
  ApplyPromotionBundlePayload,
  ApplyPromotionResponse,
  ApplyResult,
  ApprovePromotionBundlePayload,
  CreatePromotionBundlePayload,
  FieldDiffEntry,
  ImportPreviewPayload,
  ImportPromotionBundlePayload,
  ItemPreflightReport,
  ListPromotionBundlesQuery,
  MissingDependencyWarning,
  PreflightPromotionBundlePayload,
  PreflightReport,
  PreflightSummary,
  PromotionAssetSelection,
  PromotionAssetType,
  PromotionBundleDetail,
  PromotionBundleItem,
  PromotionBundleListItem,
  PromotionBundleListResponse,
  PromotionBundleStatus,
  PromotionDependencyKind,
  PromotionDependencyRef,
  PromotionEnvironment,
  PromotionExportEnvelope,
  PromotionItemAction,
  PromotionManifest,
  PromotionManifestSummary,
  PromotionRiskLevel,
  RejectPromotionBundlePayload,
  RollbackItemOutcome,
  RollbackItemSnapshot,
  RollbackPromotionBundlePayload,
  RollbackPromotionResponse,
  RollbackResult,
  RollbackSnapshot,
};

function buildListParams(
  query: ListPromotionBundlesQuery = {},
): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  if (query.sourceEnv) params.sourceEnv = query.sourceEnv;
  if (query.targetEnv) params.targetEnv = query.targetEnv;
  if (query.status) params.status = query.status;
  const keyword = query.keyword?.trim();
  if (keyword) params.keyword = keyword;
  if (typeof query.page === 'number' && Number.isFinite(query.page)) {
    params.page = Math.max(1, Math.trunc(query.page));
  }
  if (typeof query.pageSize === 'number' && Number.isFinite(query.pageSize)) {
    params.pageSize = Math.max(1, Math.min(100, Math.trunc(query.pageSize)));
  }
  return params;
}

/** 1. 分页查询跨环境配置晋升包列表（GET /api/env-promotion/bundles）。 */
export function listPromotionBundles(
  query: ListPromotionBundlesQuery = {},
  signal?: AbortSignal,
): Promise<PromotionBundleListResponse> {
  return client.get<PromotionBundleListResponse>('/env-promotion/bundles', {
    params: buildListParams(query),
    ...(signal ? { signal } : {}),
  });
}

/** 2. 创建跨环境配置晋升包（POST /api/env-promotion/bundles）。 */
export function createPromotionBundle(
  body: CreatePromotionBundlePayload,
): Promise<PromotionBundleDetail> {
  return client.post<PromotionBundleDetail>('/env-promotion/bundles', body);
}

/** 3. 获取单份晋升包完整详情（含实时 SHA-256 完整性状态，GET /api/env-promotion/bundles/:id）。 */
export function getPromotionBundle(
  id: string,
  signal?: AbortSignal,
): Promise<PromotionBundleDetail> {
  return client.get<PromotionBundleDetail>(
    `/env-promotion/bundles/${encodeURIComponent(id)}`,
    signal ? { signal } : undefined,
  );
}

/** 4. 导出可移植可验签 JSON 晋升清单（GET /api/env-promotion/bundles/:id/export）。 */
export function exportPromotionBundle(
  id: string,
  signal?: AbortSignal,
): Promise<PromotionExportEnvelope> {
  return client.get<PromotionExportEnvelope>(
    `/env-promotion/bundles/${encodeURIComponent(id)}/export`,
    signal ? { signal } : undefined,
  );
}

/** 5. 提交晋升包进入待审批状态：draft -> pending_approval（POST /api/env-promotion/bundles/:id/submit）。 */
export function submitPromotionBundle(id: string): Promise<PromotionBundleDetail> {
  return client.post<PromotionBundleDetail>(
    `/env-promotion/bundles/${encodeURIComponent(id)}/submit`,
    {},
  );
}

/** 6. 干跑预检与字段级结构化 Diff（POST /api/env-promotion/bundles/:id/preflight）。 */
export function preflightPromotionBundle(
  id: string,
  body: PreflightPromotionBundlePayload = {},
  signal?: AbortSignal,
): Promise<PreflightReport> {
  return client.post<PreflightReport>(
    `/env-promotion/bundles/${encodeURIComponent(id)}/preflight`,
    body,
    signal ? { signal } : undefined,
  );
}

/** 7. 审批通过晋升包（含职责分离自批防护，POST /api/env-promotion/bundles/:id/approve）。 */
export function approvePromotionBundle(
  id: string,
  body: ApprovePromotionBundlePayload = {},
): Promise<PromotionBundleDetail> {
  return client.post<PromotionBundleDetail>(
    `/env-promotion/bundles/${encodeURIComponent(id)}/approve`,
    body,
  );
}

/** 8. 拒绝晋升包（必填 reason，POST /api/env-promotion/bundles/:id/reject）。 */
export function rejectPromotionBundle(
  id: string,
  body: RejectPromotionBundlePayload,
): Promise<PromotionBundleDetail> {
  return client.post<PromotionBundleDetail>(
    `/env-promotion/bundles/${encodeURIComponent(id)}/reject`,
    body,
  );
}

/** 9. 原子应用已审批晋升包并保存回滚快照（POST /api/env-promotion/bundles/:id/apply）。 */
export function applyPromotionBundle(
  id: string,
  body: ApplyPromotionBundlePayload = {},
): Promise<ApplyPromotionResponse> {
  return client.post<ApplyPromotionResponse>(
    `/env-promotion/bundles/${encodeURIComponent(id)}/apply`,
    body,
  );
}

/** 10. 基于应用前快照事务级回滚已应用的晋升包（POST /api/env-promotion/bundles/:id/rollback）。 */
export function rollbackPromotionBundle(
  id: string,
  body: RollbackPromotionBundlePayload = {},
): Promise<RollbackPromotionResponse> {
  return client.post<RollbackPromotionResponse>(
    `/env-promotion/bundles/${encodeURIComponent(id)}/rollback`,
    body,
  );
}

/** 11. 导入干跑预览（不落库，校验 SHA-256 与结构化 Diff，POST /api/env-promotion/import/preview）。 */
export function previewImportBundle(
  body: ImportPreviewPayload,
  signal?: AbortSignal,
): Promise<PreflightReport> {
  return client.post<PreflightReport>(
    '/env-promotion/import/preview',
    body,
    signal ? { signal } : undefined,
  );
}

/** 12. 导入已验签可移植晋升清单并落库（POST /api/env-promotion/import）。 */
export function importPromotionBundle(
  body: ImportPromotionBundlePayload,
): Promise<PromotionBundleDetail> {
  return client.post<PromotionBundleDetail>('/env-promotion/import', body);
}
