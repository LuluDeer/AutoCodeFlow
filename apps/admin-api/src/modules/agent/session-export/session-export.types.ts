import type {
  AgentApproval,
  AgentApprovalCosignStatus,
  AgentApprovalScope,
  AgentApprovalStatus,
} from "../entities/agent-approval.entity";
import type {
  AgentSession,
  AgentSessionKind,
  AgentSessionStatus,
} from "../entities/agent-session.entity";
import type { AgentStep, AgentStepRole } from "../entities/agent-step.entity";
import type {
  AgentToolCall,
  AgentToolCallStatus,
  AgentToolTier,
} from "../entities/agent-tool-call.entity";
import {
  deriveSessionWaitingState,
  type SessionWaitingState,
} from "../runtime/agent-approval-waiting";

/** 单个工具输出在可读报告中的最大展示字符数（先脱敏后截断）。 */
export const REPORT_TOOL_OUTPUT_MAX_CHARS = 2_400;

/** 单个工具参数在可读报告中的最大展示字符数（先脱敏后截断）。 */
export const REPORT_TOOL_ARGS_MAX_CHARS = 1_200;

/** 单步消息正文在可读报告中的最大展示字符数（先脱敏后截断）。 */
export const REPORT_STEP_CONTENT_MAX_CHARS = 12_000;

/** 单步推理摘要在可读报告中的最大展示字符数（先脱敏后截断）。 */
export const REPORT_REASONING_MAX_CHARS = 2_000;

/** 单次报告导出拉取交付物明细的最大轮数上限（防止超大长会话扇出查询）。 */
export const REPORT_MAX_DELIVERABLE_TURNS = 20;

/** 单次报告导出展示的交付物条目上限。 */
export const REPORT_MAX_DELIVERABLES = 200;

export type SessionReportFormat = "markdown" | "html";

export const SESSION_REPORT_CONTENT_TYPES: Record<SessionReportFormat, string> =
  {
    markdown: "text/markdown; charset=utf-8",
    html: "text/html; charset=utf-8",
  };

/**
 * 脱敏会话读面视图：与 `AgentController` 的 `toSessionReadView` 同口径，
 * 显式剥离服务端去重键 `reviewKey` 并附加等待状态派生字段。
 */
export type SessionExportReadView = Omit<
  AgentSession & SessionWaitingState,
  "reviewKey"
>;

/**
 * 将会话实体投影为不含 `reviewKey` 的导出读面。
 * `reviewKey` 是服务端内部去重键，绝不可进入任何导出内容。
 */
export function toSessionExportReadView(
  session: AgentSession,
): SessionExportReadView {
  const { reviewKey: _reviewKey, ...view } = session;
  return { ...view, ...deriveSessionWaitingState(view) };
}

export interface SessionExportEmployeeMeta {
  employeeId: string | null;
  employeeName: string | null;
  versionId: string | null;
  versionLabel: string | null;
}

export interface SessionExportDeliverableItem {
  turnSeq: number;
  path: string;
  display: string | null;
  source: "declared" | "changed";
  added: number;
  deleted: number;
  binary: boolean;
  createdAt: string | null;
}

/** 渲染器可接收的会话输入形状（允许直接传入实体或投影读面，渲染前统一二次剥离 reviewKey）。 */
export type SessionExportSessionInput = Pick<
  AgentSession,
  | "id"
  | "kind"
  | "status"
  | "title"
  | "createdBy"
  | "triggerSource"
  | "totalSteps"
  | "totalTokensIn"
  | "totalTokensOut"
  | "totalToolCalls"
  | "createdAt"
  | "updatedAt"
> &
  Partial<
    Pick<
      AgentSession,
      | "assignedToUserId"
      | "parentSessionId"
      | "contextJson"
      | "scopeJson"
      | "resultJson"
      | "summary"
      | "errorMessage"
      | "waitingFor"
      | "startedAt"
      | "finishedAt"
      | "reviewKey"
    >
  > &
  Partial<SessionWaitingState>;

export type SessionExportStepInput = Pick<
  AgentStep,
  "id" | "seq" | "role" | "content" | "createdAt"
> &
  Partial<
    Pick<
      AgentStep,
      | "sessionId"
      | "reasoning"
      | "toolCallsJson"
      | "toolCallId"
      | "tokensIn"
      | "tokensOut"
      | "latencyMs"
      | "provider"
      | "model"
      | "costMicroUsd"
      | "promptVersion"
      | "summary"
    >
  >;

export type SessionExportToolCallInput = Pick<
  AgentToolCall,
  "id" | "toolName" | "status" | "durationMs" | "createdAt"
> &
  Partial<
    Pick<
      AgentToolCall,
      | "sessionId"
      | "stepId"
      | "toolCallId"
      | "tier"
      | "argsJson"
      | "resultJson"
      | "resultTruncated"
      | "errorMessage"
      | "approvalId"
      | "stateChangedAt"
    >
  >;

export type SessionExportApprovalInput = Pick<
  AgentApproval,
  "id" | "approvalKey" | "toolName" | "status" | "reason" | "createdAt"
> &
  Partial<
    Pick<
      AgentApproval,
      | "sessionId"
      | "scope"
      | "preview"
      | "decidedBy"
      | "decidedAt"
      | "consumedAt"
      | "revokedBy"
      | "revokedAt"
      | "requiredApprovers"
      | "cosignStatus"
    >
  >;

export interface SessionReportBundle {
  exportedAt: string;
  session: SessionExportSessionInput;
  employee?: SessionExportEmployeeMeta | null;
  steps: readonly SessionExportStepInput[];
  toolCalls: readonly SessionExportToolCallInput[];
  approvals: readonly SessionExportApprovalInput[];
  deliverables?: readonly SessionExportDeliverableItem[];
  deliverablesTruncated?: boolean;
  deliverablesUnavailable?: boolean;
}

export interface SessionExportCostSummary {
  totalTokensIn: number;
  totalTokensOut: number;
  totalTokens: number;
  /** 微美元合计；全部模型步均未记价时为 null（「未记录」，不伪造为 0）。 */
  totalCostMicroUsd: number | null;
  pricedStepCount: number;
  modelStepCount: number;
  models: string[];
}

export interface SessionReportStats {
  totalSteps: number;
  totalToolCalls: number;
  failedToolCalls: number;
  totalApprovals: number;
  pendingApprovals: number;
  totalDeliverables: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalCostMicroUsd: number | null;
  truncatedToolOutputs: number;
  truncatedSteps: number;
  deliverablesTruncated: boolean;
  contentChars: number;
  contentBytes: number;
}

export interface SessionReportExportPayload {
  filename: string;
  contentType: string;
  content: string;
  exportedAt: string;
  stats: SessionReportStats;
}

export interface PreparedToolCallView {
  id: string;
  stepId: string | null;
  toolCallId: string | null;
  toolName: string;
  tier: AgentToolTier | string | null;
  status: AgentToolCallStatus | string;
  durationMs: number;
  approvalId: string | null;
  createdAt: string;
  stateChangedAt: string | null;
  argsText: string | null;
  argsTruncated: boolean;
  argsOmittedChars: number;
  outputText: string | null;
  outputTruncated: boolean;
  outputTruncatedInStorage: boolean;
  outputOmittedChars: number;
  errorMessage: string | null;
}

export interface PreparedStepView {
  id: string;
  seq: number;
  role: AgentStepRole | string;
  createdAt: string;
  content: string | null;
  contentTruncated: boolean;
  contentOmittedChars: number;
  reasoning: string | null;
  reasoningTruncated: boolean;
  reasoningOmittedChars: number;
  summary: string | null;
  toolCallId: string | null;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  provider: string | null;
  model: string | null;
  costMicroUsd: number | null;
  toolCalls: PreparedToolCallView[];
}

export interface PreparedApprovalView {
  id: string;
  approvalKey: string;
  toolName: string;
  scope: AgentApprovalScope | string;
  status: AgentApprovalStatus | string;
  decidedBy: string | null;
  reason: string;
  note: string | null;
  createdAt: string;
  decidedAt: string | null;
  consumedAt: string | null;
  revokedBy: string | null;
  revokedAt: string | null;
  requiredApprovers: number;
  cosignStatus: AgentApprovalCosignStatus | string;
}

export interface PreparedDeliverableView {
  turnSeq: number;
  path: string;
  display: string | null;
  source: "declared" | "changed";
  added: number;
  deleted: number;
  binary: boolean;
  createdAt: string | null;
}

export interface PreparedSessionReport {
  exportedAt: string;
  session: {
    id: string;
    title: string;
    kind: AgentSessionKind | string;
    status: AgentSessionStatus | string;
    createdBy: string | null;
    triggerSource: string;
    parentSessionId: string | null;
    waitingFor: string | null;
    waitingKind: SessionWaitingState["waitingKind"];
    summary: string | null;
    errorMessage: string | null;
    resultSummaryText: string | null;
    resultTruncated: boolean;
    createdAt: string;
    updatedAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    durationMs: number | null;
    totalStepsReported: number;
    totalToolCallsReported: number;
  };
  employee: SessionExportEmployeeMeta | null;
  cost: SessionExportCostSummary;
  deliverables: PreparedDeliverableView[];
  deliverablesTruncated: boolean;
  deliverablesUnavailable: boolean;
  steps: PreparedStepView[];
  orphanToolCalls: PreparedToolCallView[];
  approvals: PreparedApprovalView[];
  stats: Omit<SessionReportStats, "contentChars" | "contentBytes">;
}
