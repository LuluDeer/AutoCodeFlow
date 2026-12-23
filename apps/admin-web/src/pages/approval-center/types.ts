/**
 * R40-W2 统一审批中心 · 前端本地类型契约。
 *
 * 后端 DTO 位于 admin-api/src/modules/approval-center/dto/approval-center.dto.ts；
 * 本切片不跑 OpenAPI 导出 / 类型生成（任务书禁项），故在页面侧维护本地镜像，
 * 字段名与后端 DTO 逐字对齐。lead 接入生成类型后可回退到 components 派生。
 */

/** 已聚合的待办来源。 */
export type ApprovalCenterSource = 'agent_approval' | 'employee_grant_request';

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
