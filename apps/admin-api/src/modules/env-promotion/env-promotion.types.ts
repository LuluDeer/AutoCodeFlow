/** 支持的晋升环境标识（Dev → Staging → Prod）。 */
export const PROMOTION_ENVIRONMENTS = ["dev", "staging", "prod"] as const;
export type PromotionEnvironment = (typeof PROMOTION_ENVIRONMENTS)[number];

/** 晋升包生命周期状态。 */
export const PROMOTION_BUNDLE_STATUSES = [
  "draft",
  "pending_approval",
  "approved",
  "applied",
  "rolled_back",
  "rejected",
] as const;
export type PromotionBundleStatus = (typeof PROMOTION_BUNDLE_STATUSES)[number];

/** 晋升包支持打包的四类配置资产。 */
export const PROMOTION_ASSET_TYPES = [
  "task",
  "sop",
  "employee_version",
  "orchestration_graph",
] as const;
export type PromotionAssetType = (typeof PROMOTION_ASSET_TYPES)[number];

/** 预检风险分级。 */
export const PROMOTION_RISK_LEVELS = ["low", "medium", "high"] as const;
export type PromotionRiskLevel = (typeof PROMOTION_RISK_LEVELS)[number];

/** 预检动作分类。 */
export type PromotionItemAction = "create" | "update" | "unchanged";

/** 资产引用的外部依赖类别。 */
export type PromotionDependencyKind =
  | "credential"
  | "task_secret"
  | "executor"
  | "executor_group"
  | "executor_tag"
  | "capability"
  | "employee"
  | "sop"
  | "task";

/** 晋升包清单 schema 版本。 */
export const PROMOTION_MANIFEST_SCHEMA_VERSION = "1.0" as const;

/** 单条依赖引用（声明式，供目标环境 preflight 校验）。 */
export interface PromotionDependencyRef {
  kind: PromotionDependencyKind;
  ref: string;
  requiredBy: string;
}

/** 员工环境变量绑定的脱敏快照条目（严禁含明文密钥，仅保留 credential_ref 名称）。 */
export interface SanitizedEmployeeEnvBinding {
  envKey: string;
  valueKind: "plain_config" | "credential_ref";
  plainValue: string | null;
  credentialRef: string | null;
  credentialKind: string | null;
  description: string | null;
  enabled: boolean;
}

/** 编排图节点的可移植脱敏快照。 */
export interface SanitizedOrchestrationNode {
  nodeKey: string;
  nodeType: string;
  joinPolicy: string | null;
  config: Record<string, unknown>;
  slaMs: number | null;
  maxAttempts: number;
}

/** 编排图边的可移植脱敏快照（使用 nodeKey 而非源环境 UUID）。 */
export interface SanitizedOrchestrationEdge {
  fromNodeKey: string;
  toNodeKey: string;
  branchKey: string | null;
  condition: Record<string, unknown>;
  inputMapping: Record<string, unknown>;
}

/** 晋升包内的单条资产脱敏快照。 */
export interface PromotionBundleItem {
  assetType: PromotionAssetType;
  /** 源环境记录 ID（可溯源；目标环境优先按 naturalKey 匹配）。 */
  sourceId: string;
  /** 跨环境稳定自然键：task=name, sop=slug, employee_version=employeeName, orchestration_graph=dedupeKey。 */
  naturalKey: string;
  displayName: string;
  /** 已剥离敏感凭据与加密列的可移植配置定义。 */
  definition: Record<string, unknown>;
  /** 仅导出凭据引用名（如 `jira:prod-bot` 或 `task_secret:API_KEY`），绝不导出明文或密文。 */
  credentialRefs: string[];
  /** 声明式外部依赖清单，用于目标环境预检。 */
  dependencyRefs: PromotionDependencyRef[];
  /** 本次快照自动剥离的敏感字段路径清单（供审计核对）。 */
  strippedSecretFields: string[];
}

export interface PromotionManifestSummary {
  totalItems: number;
  byType: Record<PromotionAssetType, number>;
  strippedSecretCount: number;
  credentialRefCount: number;
}

/** 参与 SHA-256 `contentHash` 规范化签名的完整晋升清单。 */
export interface PromotionManifest {
  schemaVersion: typeof PROMOTION_MANIFEST_SCHEMA_VERSION;
  title: string;
  sourceEnv: PromotionEnvironment;
  targetEnv: PromotionEnvironment;
  changeNotes: string | null;
  items: PromotionBundleItem[];
  summary: PromotionManifestSummary;
}

/** `GET /env-promotion/bundles/:id/export` 返回的可移植可验签导出信封。 */
export interface PromotionExportEnvelope {
  schemaVersion: typeof PROMOTION_MANIFEST_SCHEMA_VERSION;
  bundleId: string;
  exportedAt: string;
  contentHash: string;
  manifest: PromotionManifest;
}

/** 单字段结构化差异条目。 */
export interface FieldDiffEntry {
  path: string;
  kind: "added" | "removed" | "changed";
  before: unknown;
  after: unknown;
}

/** 缺失依赖告警 / 阻断项。 */
export interface MissingDependencyWarning {
  kind: PromotionDependencyKind;
  ref: string;
  severity: "warning" | "error";
  message: string;
  requiredBy: string;
}

/** 单条资产的预检差异报告。 */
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

/** 完整干跑预检报告（用于 `bundles/:id/preflight` 与 `import/preview`）。 */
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

/** 单条资产应用前捕获的回滚快照。 */
export interface RollbackItemSnapshot {
  assetType: PromotionAssetType;
  naturalKey: string;
  displayName: string;
  action: PromotionItemAction;
  targetId: string;
  /** `action === "update"` 时保存目标实体应用前的完整便携字段，用于精准恢复。 */
  before: Record<string, unknown> | null;
  /** 关联实体回滚元数据（如新建的 employeeId、原版本号、原节点/边、原 envBindings 等）。 */
  extra: Record<string, unknown>;
}

/** 落库到 `rollback_snapshot_json` 的完整回滚快照。 */
export interface RollbackSnapshot {
  capturedAt: string;
  bundleId: string;
  contentHash: string;
  items: RollbackItemSnapshot[];
}

/** 单条资产应用执行结果。 */
export interface ApplyItemOutcome {
  assetType: PromotionAssetType;
  naturalKey: string;
  displayName: string;
  action: PromotionItemAction;
  targetId: string;
  warnings: string[];
}

/** 落库到 `apply_result_json` 的应用结果。 */
export interface ApplyResult {
  appliedAt: string;
  contentHash: string;
  createdCount: number;
  updatedCount: number;
  unchangedCount: number;
  warnings: string[];
  items: ApplyItemOutcome[];
}

/** 单条资产回滚执行结果。 */
export interface RollbackItemOutcome {
  assetType: PromotionAssetType;
  naturalKey: string;
  displayName: string;
  rollbackAction:
    "restored" | "deleted" | "soft_deleted" | "deprecated" | "noop";
  targetId: string;
  warnings: string[];
}

/** 落库到 `rollback_result_json` 的回滚结果。 */
export interface RollbackResult {
  rolledBackAt: string;
  restoredCount: number;
  revertedCreateCount: number;
  noopCount: number;
  warnings: string[];
  items: RollbackItemOutcome[];
}

/** 本地目标匹配快照（preflight 与 apply 共用）。 */
export interface LocalTargetMatch {
  targetId: string;
  definition: Record<string, unknown>;
  /** 仅用于依赖检查：目标任务当前已配置哪些 secret 键名（绝不读值）。 */
  existingTaskSecretKeys?: string[];
}
