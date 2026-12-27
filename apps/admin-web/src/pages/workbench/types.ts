/**
 * Workbench interactive-session transitional contracts.
 *
 * The interactive endpoints are not present in the on-disk generated OpenAPI
 * types yet. These aliases are intentionally confined to the feature folder so
 * the API layer stays independent and the orchestrator can swap them to
 * `components['schemas'][...]` names listed in GENERATED_SCHEMA_NAMES after
 * the next OpenAPI regeneration.
 */

export type WorkbenchSessionKind = 'chat' | 'sop_authoring' | 'plan';
export type WorkbenchMessageMode = 'followup' | 'steer';
export type WorkbenchApprovalDecision = 'grant' | 'deny' | 'withdraw';
export type ComposerCadence = 'once' | 'daily' | 'weekly' | 'monthly' | 'hourly';

export interface WorkbenchStepBranchSibling {
  id: string;
  label?: string | null;
  status?: string | null;
  preview?: string | null;
  branchKind?: 'root' | 'fork' | 'rewind' | string | null;
  stepCount?: number | null;
  updatedAt?: string | number | Date | null;
}

export interface WorkbenchStepGuardrailBlock {
  policyId: string;
  policyName?: string | null;
  reason: string;
  title?: string | null;
  blockedToolName?: string | null;
  blockedAt?: string | number | Date | null;
  alternatives?: readonly {
    id: string;
    label: string;
    prompt: string;
    description?: string | null;
  }[];
}

export interface WorkbenchStepContextBoundary {
  variant?: 'compacted' | 'shadowed';
  cutBeforeStepSeq?: number | null;
  foldedStepCount?: number | null;
  preservedConstraintCount: number;
  preservedConstraints?: readonly string[];
  savedTokens?: number | null;
  summaryText?: string | null;
  compactedAt?: string | number | Date | null;
}

export interface WorkbenchStep {
  seq: number;
  role: string;
  content?: string | null;
  contentPreview?: string | null;
  createdAt?: string | null;
  /** Optional turn timing telemetry & stop reason (Wave 55 FE-8). */
  ttftMs?: number | null;
  tokensPerSecond?: number | null;
  totalDurationMs?: number | null;
  tokenCount?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  modelName?: string | null;
  stopReason?: string | null;
  /** Optional diverging turn branch siblings (Wave 54). */
  branchSiblings?: readonly WorkbenchStepBranchSibling[];
  activeBranchId?: string | null;
  /** Optional inline guardrail pause/block notice (Wave 54). */
  guardrailBlock?: WorkbenchStepGuardrailBlock | null;
  /** Optional context compaction/shadow boundary before this step (Wave 54). */
  contextBoundary?: WorkbenchStepContextBoundary | null;
}

export interface WorkbenchToolCall {
  id?: string;
  /** 模型给出的工具调用 id（旧行可能为 null）。 */
  callId?: string | null;
  /** 关联的审批业务键。 */
  approvalId?: string | null;
  toolName: string;
  status: string;
  argsPreview?: string | null;
  outputPreview?: string | null;
  errorSummary?: string | null;
  createdAt?: string | null;
  stateChangedAt?: string | null;
}

export interface WorkbenchApprovalItem {
  approvalKey: string;
  toolName: string;
  status: string;
  reason?: string | null;
  argsDigest?: string | null;
  /** 人类可读的参数预览（写入侧已脱敏并截断）。 */
  preview?: string | null;
  /** 审批单关联的工具调用 id（唯一匹配时才给出）。 */
  callId?: string | null;
  decidedBy?: string | null;
  /** 审批处置时间（未处置为 null）。 */
  decidedAt?: string | null;
  createdAt?: string | null;
  canDecide?: boolean;
  canWithdraw?: boolean;
  reviewUrl?: string | null;
  /** R32：后端白名单投影。仅 true 才支持会话级免审；false/缺省（未投影）不展示入口。 */
  sessionGrantEligible?: boolean;
}

export interface WorkbenchArtifact {
  id: string;
  name: string;
  size: number;
  createdAt?: string | null;
  downloadUrl?: string | null;
  previewUrl?: string | null;
}

/**
 * R9 阶段 2：上下文用量可选旁路（provider total / context window）。
 * R31 起后端读回契约已声明 `usage`（WorkbenchSessionUsageDto；window 可为 null）；
 * 前端只保留有限非负数，缺失/非法值归一为 null。缺省时由 ContextUsage 显示
 * 「—」，不得补默认值或伪造百分比。
 */
export interface WorkbenchContextUsage {
  total?: number | null;
  window?: number | null;
  cache?: number | null;
  input?: number | null;
  output?: number | null;
  reasoning?: number | null;
}

export interface WorkbenchSessionDetail {
  sessionId: string;
  title?: string | null;
  kind: string;
  status: string;
  /** 发起人（user:<id>）。 */
  createdBy?: string | null;
  phase?: string;
  conclusion?: unknown;
  errorMessage?: string | null;
  waitingFor?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  stepCount?: number;
  steps: WorkbenchStep[];
  toolCallCount?: number;
  toolCalls: WorkbenchToolCall[];
  approvals?: Record<string, number>;
  approvalItems: WorkbenchApprovalItem[];
  artifacts: WorkbenchArtifact[];
  usage?: WorkbenchContextUsage | null;
}

export interface WorkbenchSessionListItem {
  sessionId: string;
  title: string | null;
  kind?: string | null;
  status: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  sopId?: string | null;
}

export interface WorkbenchCreateChatInput {
  prompt: string;
  title?: string;
  kind?: WorkbenchSessionKind;
  context?: Record<string, unknown>;
}

export interface WorkbenchSessionActionResult {
  ok: boolean;
  sessionId?: string;
  status?: string;
  resumed?: boolean;
}

export interface WorkbenchArtifactPreview {
  name: string;
  mimeType: string;
  size: number;
  truncated: boolean;
  kind: 'text' | 'image' | 'binary';
  content: string | null;
}

/** Exact schema names to switch to after `gen:api-types` picks up the new DTOs. */
export const GENERATED_SCHEMA_NAMES = [
  'CreateWorkbenchChatSessionDto',
  'WorkbenchChatSessionResponseDto',
  'PostWorkbenchMessageDto',
  'WorkbenchSessionActionResponseDto',
  'DecideWorkbenchApprovalDto',
  'ListWorkbenchInteractiveSessionsQueryDto',
  'WorkbenchSessionStepDto',
  'WorkbenchSessionToolCallDto',
  'WorkbenchSessionApprovalDto',
  'WorkbenchSessionArtifactDto',
  'WorkbenchSessionDetailResponseDto',
  'ArtifactPreviewResponseDto',
] as const;
