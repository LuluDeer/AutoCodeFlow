/**
 * R40-W2 统一审批中心 · 前端本地类型契约。
 *
 * 后端 DTO 位于 admin-api/src/modules/approval-center/dto/approval-center.dto.ts；
 * 本切片不跑 OpenAPI 导出 / 类型生成（任务书禁项），故在页面侧维护本地镜像，
 * 字段名与后端 DTO 逐字对齐。lead 接入生成类型后可回退到 components 派生。
 */

/** 已聚合的待办来源。 */
export type ApprovalCenterSource =
  | 'agent_approval'
  | 'employee_grant_request'
  | 'employee_decision'
  | 'app_deployment';

export const KNOWN_APPROVAL_SOURCES: ReadonlySet<string> = new Set([
  'agent_approval',
  'employee_grant_request',
  'employee_decision',
  'app_deployment',
]);

/** 安全解析待办来源标签，缺省或未知来源不渲染原始 i18n key（如 approvalCenter.source.undefined）。 */
export function resolveApprovalSourceLabel(
  source: unknown,
  t: (key: string) => string,
  allowAll = false,
): string {
  if (typeof source !== 'string') return '—';
  const trimmed = source.trim();
  if (!trimmed) return '—';
  switch (trimmed) {
    case 'all':
      return allowAll ? t('approvalCenter.source.all') : trimmed;
    case 'agent_approval':
      return t('approvalCenter.source.agent_approval');
    case 'employee_grant_request':
      return t('approvalCenter.source.employee_grant_request');
    case 'employee_decision':
      return t('approvalCenter.source.employee_decision');
    case 'app_deployment':
      return t('approvalCenter.source.app_deployment');
    default:
      return trimmed;
  }
}

/** 服务层判定出的决策授权依据（W41 A-1/A-2）。 */
export type ApprovalDecisionBasis = 'admin' | 'owner' | 'delegation';

/** SLA 规则来源取值。 */
export type SlaRuleSource = 'all' | ApprovalCenterSource;

/** 批量决策动作。 */
export type ApprovalDecision = 'approve' | 'deny';

/** 统一待办列表单条。 */
export interface ApprovalItem {
  source: ApprovalCenterSource;
  /** 决策键：agent_approval = approvalKey；其余 = 行 id */
  id: string;
  entityId: string | null;
  title: string;
  summary: string | null;
  requesterId: string | null;
  employeeId: string | null;
  createdAt: string;
  expiresAt: string | null;
  escalationCount: number;
  ageSeconds: number;
  originPath?: string;
  /** W41 A-2：当前用户对该条目的决策授权依据（ADMIN / 本人 / 委托代办）。 */
  decisionBasis?: ApprovalDecisionBasis | null;
  /** 委托代办时的委托人 userId / username（仅 delegation 依据非空）。 */
  onBehalfOfUserId?: string | null;
  onBehalfOfUsername?: string | null;
}

/** GET /approval-center/items 响应信封。 */
export interface ApprovalItemList {
  items: ApprovalItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 批量处置条目。 */
export interface BatchDecisionItem {
  source: ApprovalCenterSource;
  id: string;
}

/** POST /approval-center/batch-decision 请求体。 */
export interface BatchDecisionBody {
  items: BatchDecisionItem[];
  decision: ApprovalDecision;
  reason?: string;
}

/** 批量处置单条结果。 */
export interface BatchDecisionResultItem {
  source: ApprovalCenterSource;
  id: string;
  ok: boolean;
  errorCode?: string;
  message?: string;
  basis?: ApprovalDecisionBasis | null;
  onBehalfOf?: string | null;
}

/** 批量处置响应。 */
export interface BatchDecisionResult {
  total: number;
  succeeded: number;
  failed: number;
  results: BatchDecisionResultItem[];
}

/** SLA 催办规则视图。 */
export interface SlaRule {
  id: string;
  name: string;
  source: SlaRuleSource;
  minAgeMinutes: number;
  remindAgainMinutes: number;
  enabled: boolean;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /approval-center/sla-rules 响应信封。 */
export interface SlaRuleList {
  items: SlaRule[];
}

/** POST /approval-center/sla-rules 请求体。 */
export interface CreateSlaRuleBody {
  name: string;
  source: SlaRuleSource;
  minAgeMinutes: number;
  remindAgainMinutes: number;
  enabled?: boolean;
}

/** PATCH /approval-center/sla-rules/:id 请求体。 */
export type UpdateSlaRuleBody = Partial<CreateSlaRuleBody>;

/** 审批策略指纹快照类型（与后端 CHECK 约束同口径）。 */
export type ApprovalPolicySnapshotKind = 'policy_snapshot' | 'drift_detected';

/** 审批策略指纹证据链单行视图。 */
export interface ApprovalPolicySnapshot {
  id: string;
  approvalKey: string;
  sessionId: string | null;
  policyFingerprint: string;
  snapshotKind: ApprovalPolicySnapshotKind;
  policyJson: Record<string, unknown>;
  actorUserId: string | null;
  createdAt: string;
}

/** GET /approval-policy-snapshots/:approvalKey 响应信封。 */
export interface ApprovalPolicySnapshotList {
  items: ApprovalPolicySnapshot[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** POST /approval-policy-snapshots/:approvalKey/record 响应。 */
export interface ApprovalPolicySnapshotRecordResult {
  fingerprint: string;
  driftDetected: boolean;
  snapshotId: string;
}

/** GET /approval-policy-snapshots/verify 响应。 */
export interface ApprovalPolicySnapshotVerifyResult {
  matched: boolean;
  currentFingerprint: string | null;
  expectedFingerprint: string;
  snapshotCount: number;
  driftCount: number;
}

/** POST /approval-policy-snapshots/:approvalKey/record 请求体（可选覆盖四元组）。 */
export interface RecordApprovalPolicySnapshotBody {
  policyFingerprint?: string | null;
  scope?: string | null;
  toolName?: string | null;
  argsDigest?: string | null;
}

/** GET /approval-policy-snapshots/:approvalKey 查询参数。 */
export interface ListApprovalPolicySnapshotsParams {
  page?: number;
  pageSize?: number;
  snapshotKind?: ApprovalPolicySnapshotKind;
}
