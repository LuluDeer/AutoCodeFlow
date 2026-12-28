/**
 * 可审计跨环境配置晋升前端领域类型定义（与后端 `/api/env-promotion` 契约 1:1 对齐）。
 *
 * 放置于页面模块并由 `src/api/envPromotion.ts` 通过 `export type` 重导出，
 * 遵守 `scripts/check-web-type-drift.mjs` 守卫口径。
 */

export const PROMOTION_ENVIRONMENTS = ['dev', 'staging', 'prod'] as const;
export type PromotionEnvironment = (typeof PROMOTION_ENVIRONMENTS)[number];

export const PROMOTION_BUNDLE_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'applied',
  'rolled_back',
  'rejected',
] as const;
export type PromotionBundleStatus = (typeof PROMOTION_BUNDLE_STATUSES)[number];

export const PROMOTION_ASSET_TYPES = [
  'task',
  'sop',
  'employee_version',
  'orchestration_graph',
] as const;
export type PromotionAssetType = (typeof PROMOTION_ASSET_TYPES)[number];

export const PROMOTION_RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type PromotionRiskLevel = (typeof PROMOTION_RISK_LEVELS)[number];

export const PROMOTION_MANIFEST_SCHEMA_VERSION = '1.0' as const;

export type PromotionItemAction = 'create' | 'update' | 'unchanged';

export type PromotionDependencyKind =
  | 'credential'
  | 'task_secret'
  | 'executor'
  | 'executor_group'
  | 'executor_tag'
  | 'capability'
  | 'employee'
  | 'sop'
  | 'task';

export interface PromotionDependencyRef {
  kind: PromotionDependencyKind;
  ref: string;
  requiredBy: string;
}

export interface SanitizedEmployeeEnvBinding {
  envKey: string;
  valueKind: 'plain_config' | 'credential_ref';
  plainValue: string | null;
  credentialRef: string | null;
  credentialKind: string | null;
  description: string | null;
  enabled: boolean;
}

export interface SanitizedOrchestrationNode {
  nodeKey: string;
  nodeType: string;
  joinPolicy: string | null;
  config: Record<string, unknown>;
  slaMs: number | null;
  maxAttempts: number;
}

export interface SanitizedOrchestrationEdge {
  fromNodeKey: string;
  toNodeKey: string;
  branchKey: string | null;
  condition: Record<string, unknown>;
  inputMapping: Record<string, unknown>;
}

export interface PromotionBundleItem {
  assetType: PromotionAssetType;
  sourceId: string;
  naturalKey: string;
  displayName: string;
  definition: Record<string, unknown>;
  credentialRefs: string[];
  dependencyRefs: PromotionDependencyRef[];
  strippedSecretFields: string[];
}

export interface PromotionManifestSummary {
  totalItems: number;
  byType: Record<PromotionAssetType, number>;
  strippedSecretCount: number;
  credentialRefCount: number;
}

export interface PromotionManifest {
  schemaVersion: typeof PROMOTION_MANIFEST_SCHEMA_VERSION | string;
  title: string;
  sourceEnv: PromotionEnvironment;
  targetEnv: PromotionEnvironment;
  changeNotes: string | null;
  items: PromotionBundleItem[];
  summary: PromotionManifestSummary;
}

export interface PromotionExportEnvelope {
  schemaVersion: string;
  bundleId: string;
  exportedAt: string;
  contentHash: string;
  manifest: PromotionManifest;
}

export interface FieldDiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before: unknown;
  after: unknown;
}

export interface MissingDependencyWarning {
  kind: PromotionDependencyKind;
  ref: string;
  severity: 'warning' | 'error';
  message: string;
  requiredBy: string;
}

export interface ItemPreflightReport {
  assetType: PromotionAssetType;
  sourceId: string;
  naturalKey: string;
  displayName: string;
  matchedTargetId: string | null;
  action: PromotionItemAction;
  fieldDiffs: FieldDiffEntry[];
  changedFieldCount: number;
  missingDependencies: MissingDependencyWarning[];
  riskLevel: PromotionRiskLevel;
  riskReasons: string[];
}

export interface PreflightSummary {
  totalItems: number;
  toCreate: number;
  toUpdate: number;
  unchanged: number;
  totalFieldDiffs: number;
  missingDependencyCount: number;
  blockingErrorCount: number;
}

export interface PreflightReport {
  checkedAt: string;
  contentHash: string;
  integrityValid: boolean;
  sourceEnv: PromotionEnvironment;
  targetEnv: PromotionEnvironment;
  riskLevel: PromotionRiskLevel;
  riskReasons: string[];
  summary: PreflightSummary;
  items: ItemPreflightReport[];
  missingDependencies: MissingDependencyWarning[];
}

export interface RollbackItemSnapshot {
  assetType: PromotionAssetType;
  naturalKey: string;
  displayName: string;
  action: PromotionItemAction;
  targetId: string;
  before: Record<string, unknown> | null;
  extra: Record<string, unknown>;
}

export interface RollbackSnapshot {
  capturedAt: string;
  bundleId: string;
  contentHash: string;
  items: RollbackItemSnapshot[];
}

export interface ApplyItemOutcome {
  assetType: PromotionAssetType;
  naturalKey: string;
  displayName: string;
  action: PromotionItemAction;
  targetId: string;
  warnings: string[];
}

export interface ApplyResult {
  appliedAt: string;
  contentHash: string;
  createdCount: number;
  updatedCount: number;
  unchangedCount: number;
  warnings: string[];
  items: ApplyItemOutcome[];
}

export interface RollbackItemOutcome {
  assetType: PromotionAssetType;
  naturalKey: string;
  displayName: string;
  rollbackAction: 'restored' | 'deleted' | 'soft_deleted' | 'deprecated' | 'noop';
  targetId: string;
  warnings: string[];
}

export interface RollbackResult {
  rolledBackAt: string;
  restoredCount: number;
  revertedCreateCount: number;
  noopCount: number;
  warnings: string[];
  items: RollbackItemOutcome[];
}

// ─── Request / Response DTO Mirrors ──────────────────────────────────────────

export interface PromotionAssetSelection {
  assetType: PromotionAssetType;
  assetId: string;
}

export interface CreatePromotionBundlePayload {
  title: string;
  sourceEnv: PromotionEnvironment;
  targetEnv: PromotionEnvironment;
  assets?: PromotionAssetSelection[];
  taskIds?: string[];
  sopIds?: string[];
  employeeVersionIds?: string[];
  orchestrationGraphIds?: string[];
  changeNotes?: string;
  submitForApproval?: boolean;
  requireDualControl?: boolean;
}

export interface ListPromotionBundlesQuery {
  sourceEnv?: PromotionEnvironment;
  targetEnv?: PromotionEnvironment;
  status?: PromotionBundleStatus;
  keyword?: string;
  page?: number;
  pageSize?: number;
}

export interface PreflightPromotionBundlePayload {
  targetEnv?: PromotionEnvironment;
}

export interface ImportPreviewPayload {
  schemaVersion?: string;
  bundleId?: string;
  exportedAt?: string;
  contentHash: string;
  manifest: PromotionManifest;
  targetEnv?: PromotionEnvironment;
}

export interface ImportPromotionBundlePayload extends ImportPreviewPayload {
  submitForApproval?: boolean;
  requireDualControl?: boolean;
}

export interface ApprovePromotionBundlePayload {
  comment?: string;
  enforceSeparationOfDuties?: boolean;
}

export interface RejectPromotionBundlePayload {
  reason: string;
}

export interface ApplyPromotionBundlePayload {
  force?: boolean;
  comment?: string;
}

export interface RollbackPromotionBundlePayload {
  reason?: string;
}

export interface PromotionBundleListItem {
  id: string;
  title: string;
  sourceEnv: PromotionEnvironment;
  targetEnv: PromotionEnvironment;
  status: PromotionBundleStatus;
  schemaVersion: string;
  contentHash: string;
  sizeBytes: number;
  itemCount: number;
  changeNotes: string | null;
  requireDualControl: boolean;
  createdBy: string;
  createdByUsername: string | null;
  approvedBy: string | null;
  approvedByUsername: string | null;
  approvedAt: string | null;
  appliedBy: string | null;
  appliedByUsername: string | null;
  appliedAt: string | null;
  rolledBackBy: string | null;
  rolledBackAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PromotionBundleListResponse {
  items: PromotionBundleListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PromotionBundleDetail extends PromotionBundleListItem {
  integrityValid: boolean;
  bundleJson: PromotionManifest;
  preflightJson: PreflightReport | null;
  rollbackSnapshotJson: RollbackSnapshot | null;
  applyResultJson: ApplyResult | null;
  rollbackResultJson: RollbackResult | null;
  approvalComment: string | null;
  rejectedBy: string | null;
  rejectedByUsername: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  rolledBackByUsername: string | null;
  rollbackReason: string | null;
}

export interface ApplyPromotionResponse {
  bundle: PromotionBundleDetail;
  applyResult: ApplyResult;
  preflight: PreflightReport;
}

export interface RollbackPromotionResponse {
  bundle: PromotionBundleDetail;
  rollbackResult: RollbackResult;
}

// ─── UI-only View State Types ────────────────────────────────────────────────

export interface EnvPromotionFilterDraft {
  sourceEnv?: PromotionEnvironment;
  targetEnv?: PromotionEnvironment;
  status?: PromotionBundleStatus;
  keyword: string;
}

export interface PromotionPipelineOverviewStats {
  total: number;
  pendingApproval: number;
  approved: number;
  applied: number;
  prodTargets: number;
}
