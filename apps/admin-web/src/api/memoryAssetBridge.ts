/**
 * W45-5 子代理协作树 + W46-7 会话纠偏反馈与记忆资产升格 API 客户端。
 *
 * 与后端 DTO 一一对应：
 *  - `apps/admin-api/src/modules/agent/autonomy/dto/subagent.dto.ts`
 *  - `apps/admin-api/src/modules/memory-governance/dto/memory-asset-bridge.dto.ts`
 */
import { client } from './client';

// ───────────────────────────── 常量（与后端 DTO 校验一致） ─────────────────────────────

export const CORRECTION_TEXT_MAX_LENGTH = 4000;
export const PROMOTED_KB_TITLE_MAX_LENGTH = 200;
export const PROMOTED_KB_FOLDER_MAX_LENGTH = 500;
export const PROMOTED_KB_TAG_MAX_LENGTH = 64;
export const PROMOTED_KB_MAX_TAGS = 20;
export const SOP_AMENDMENT_NOTE_MAX_LENGTH = 1000;

// ───────────────────────────── W45-5：子代理协作树 ─────────────────────────────

export type SubagentAnnounceMode = 'each' | 'barrier';

export type SubagentAnnounceState =
  | 'none'
  | 'pending'
  | 'waiting_barrier'
  | 'announced'
  | 'unannounced';

export interface SubagentTreeNode {
  sessionId: string;
  parentSessionId: string | null;
  depth: number;
  status: string;
  kind: string;
  title: string | null;
  summary: string | null;
  errorMessage: string | null;
  totalSteps: number;
  totalToolCalls: number;
  totalTokensIn: number;
  totalTokensOut: number;
  waitingFor: string | null;
  announceMode: SubagentAnnounceMode | null;
  batchId: string | null;
  announcedAt: string | null;
  announceState: SubagentAnnounceState;
  durationMs: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  subagentTimeoutAt: string | null;
  children: SubagentTreeNode[];
}

export interface SubagentTreeSummary {
  totalNodes: number;
  maxDepth: number;
  running: number;
  pending: number;
  waitingInput: number;
  succeeded: number;
  failed: number;
  aborted: number;
  budgetExceeded: number;
  announced: number;
  waitingBarrier: number;
}

export interface SubagentTreeResponse {
  rootSessionId: string;
  root: SubagentTreeNode;
  summary: SubagentTreeSummary;
  truncated: boolean;
}

// ───────────────────────────── W46-7：会话纠偏反馈 ─────────────────────────────

export type SessionFeedbackRating = 'up' | 'down';

export type ExtractionSkippedReason =
  | 'no_correction_text'
  | 'session_ingest_excluded'
  | 'missing_employee_context'
  | (string & {});

export interface CreateSessionFeedbackPayload {
  sessionId: string;
  turnSeq?: number;
  rating: SessionFeedbackRating;
  correctionText?: string;
  employeeId?: string;
}

export interface ListSessionFeedbackQuery {
  sessionId?: string;
  limit?: number;
}

export interface SessionFeedbackItem {
  id: string;
  sessionId: string;
  turnSeq: number | null;
  userId: number;
  rating: SessionFeedbackRating;
  correctionText: string | null;
  extractedMemoryId: string | null;
  createdAt: string;
}

export interface SessionFeedbackReflectResult {
  feedback: SessionFeedbackItem;
  extractedMemoryId: string | null;
  extractedMemoryStatus: string | null;
  excludedByForgetGate: boolean;
  extractionSkippedReason: ExtractionSkippedReason | null;
}

export interface SessionFeedbackListResponse {
  items: SessionFeedbackItem[];
  total: number;
}

// ───────────────────────────── W46-7：记忆升格知识库 / SOP 修订建议 ─────────────────────────────

export type PromotedKbVisibility = 'private' | 'project' | 'authenticated';

export interface PromoteMemoryToKbPayload {
  title?: string;
  projectId?: string;
  visibility?: PromotedKbVisibility;
  tags?: string[];
  folder?: string;
}

export interface PromoteMemoryToKbResult {
  docId: string;
  title: string;
  visibility: PromotedKbVisibility;
  projectId: string | null;
  folder: string;
  tags: string[];
  sourceMemoryIds: string[];
  chunkSyncStatus: string;
  createdAt: string;
}

export interface ProposeSopAmendmentPayload {
  sopId: string;
  note?: string;
}

export interface SopAmendmentProposal {
  memoryId: string;
  sopId: string;
  sopSlug: string;
  sopTitle: string;
  sopStatus: string;
  sopCurrentVersion: string | null;
  currentExcerpt: string;
  proposedAddition: string;
  diffPreview: string;
  note: string | null;
  draftOnly: boolean;
}

// ───────────────────────────── 请求方法 ─────────────────────────────

/**
 * 获取指定会话（或其所在协作树）的父↔子代理拓扑树。
 * 对接 `GET /api/agent/sessions/:id/subagents/tree`。
 */
export function getSubagentTree(
  sessionId: string,
  options?: { signal?: AbortSignal; skipGlobalToast?: boolean },
): Promise<SubagentTreeResponse> {
  return client.get<SubagentTreeResponse>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/subagents/tree`,
    {
      ...(options?.signal ? { signal: options.signal } : {}),
      ...(options?.skipGlobalToast ? { skipGlobalToast: true } : {}),
    },
  );
}

/**
 * 提交会话纠偏反馈并在条件满足时自动提炼待审经验候选。
 * 对接 `POST /api/memory-governance/session-feedback`。
 */
export function submitSessionFeedback(
  payload: CreateSessionFeedbackPayload,
): Promise<SessionFeedbackReflectResult> {
  return client.post<SessionFeedbackReflectResult>(
    '/memory-governance/session-feedback',
    payload,
  );
}

/**
 * 查询会话纠偏反馈列表（管理员可查全局或指定会话，普通用户查本人反馈）。
 * 对接 `GET /api/memory-governance/session-feedback`。
 */
export function listSessionFeedback(
  query?: ListSessionFeedbackQuery,
  signal?: AbortSignal,
): Promise<SessionFeedbackListResponse> {
  return client.get<SessionFeedbackListResponse>(
    '/memory-governance/session-feedback',
    {
      params: query,
      ...(signal ? { signal } : {}),
    },
  );
}

/**
 * 将已审核活跃记忆升格为正式知识库文档。
 * 对接 `POST /api/memory-governance/:id/promote-to-kb`。
 */
export function promoteMemoryToKb(
  memoryId: string,
  payload: PromoteMemoryToKbPayload,
): Promise<PromoteMemoryToKbResult> {
  return client.post<PromoteMemoryToKbResult>(
    `/memory-governance/${encodeURIComponent(memoryId)}/promote-to-kb`,
    payload,
  );
}

/**
 * 基于已审核经验生成目标 SOP 的只读修订建议与 unified diff 预览（绝不自动发布）。
 * 对接 `POST /api/memory-governance/:id/propose-sop-amendment`。
 */
export function proposeSopAmendmentFromMemory(
  memoryId: string,
  payload: ProposeSopAmendmentPayload,
): Promise<SopAmendmentProposal> {
  return client.post<SopAmendmentProposal>(
    `/memory-governance/${encodeURIComponent(memoryId)}/propose-sop-amendment`,
    payload,
  );
}

export const memoryAssetBridgeApi = {
  getSubagentTree,
  submitSessionFeedback,
  listSessionFeedback,
  promoteMemoryToKb,
  proposeSopAmendmentFromMemory,
};
