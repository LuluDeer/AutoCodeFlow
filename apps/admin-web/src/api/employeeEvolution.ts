import { client } from './client';

/**
 * 数字员工受控自进化提案与反思显著性 API 客户端。
 *
 * 对接后端 `EmployeeEvolutionController`（`/api/employees/:employeeId/evolution-proposals*`）：
 * - `GET  /employees/:employeeId/evolution-proposals`                 列表 + 反思显著性状态
 * - `POST /employees/:employeeId/evolution-proposals/reflect`         触发证据聚类反思
 * - `POST /employees/:employeeId/evolution-proposals/salience`        记录异常显著性信号
 * - `POST /employees/:employeeId/evolution-proposals`                 人工创建提案草稿
 * - `GET  /employees/:employeeId/evolution-proposals/:proposalId`     单条提案详情
 * - `POST /employees/:employeeId/evolution-proposals/:proposalId/approve` 批准并暂存草稿资产
 * - `POST /employees/:employeeId/evolution-proposals/:proposalId/reject`  拒绝草稿提案
 */

export const EVOLUTION_PROPOSAL_STATUSES = [
  'draft',
  'approved',
  'rejected',
  'superseded',
] as const;
export type EvolutionProposalStatus =
  (typeof EVOLUTION_PROPOSAL_STATUSES)[number];

export const EVOLUTION_PROPOSAL_TYPES = [
  'append_lesson',
  'refine_constraint',
  'graduate_to_sop',
] as const;
export type EvolutionProposalType = (typeof EVOLUTION_PROPOSAL_TYPES)[number];

export const EVOLUTION_PROPOSAL_SOURCES = ['reflection', 'manual'] as const;
export type EvolutionProposalSource =
  (typeof EVOLUTION_PROPOSAL_SOURCES)[number];

export const EVOLUTION_EVIDENCE_KINDS = [
  'trigger_run_failure',
  'work_item_failure',
  'audit_rejection',
  'negative_feedback',
  'memory_episode',
  'memory_experience',
  'manual_note',
] as const;
export type EvolutionEvidenceKind = (typeof EVOLUTION_EVIDENCE_KINDS)[number];

export const SALIENCE_SIGNAL_TYPES = [
  'failure',
  'rejection',
  'negative_feedback',
] as const;
export type SalienceSignalType = (typeof SALIENCE_SIGNAL_TYPES)[number];

export const DEFAULT_SALIENCE_THRESHOLD = 10;

export interface EvolutionEvidenceItem {
  kind: EvolutionEvidenceKind;
  id: string;
  summary: string;
  occurredAt: string;
  /** 可选扩展引用：关联会话 ID（若证据携带）。 */
  sessionId?: string | null;
  /** 可选扩展引用：关联工作项 ID（若证据携带）。 */
  workItemId?: string | null;
}

export interface EvolutionPatchPayload {
  sectionHeading?: string;
  targetField?: 'personaPrompt';
  lessonMarkdown?: string;
  constraintRule?: string;
  capabilityKeys?: string[];
  approvalPolicyPatch?: Record<string, unknown>;
  slug?: string;
  title?: string;
  bodyMarkdown?: string;
  frontMatterYaml?: string;
  capabilities?: string[];
  acceptanceHints?: string[];
  clusterKey?: string;
  changelogSummary?: string;
  stagedDraftPayload?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ReflectionState {
  employeeId: string;
  salienceScore: number;
  threshold: number;
  thresholdCrossed: boolean;
  failureCount: number;
  rejectionCount: number;
  negativeFeedbackCount: number;
  lastReflectedAt: string | null;
  cooldownUntil: string | null;
  inCooldown: boolean;
  updatedAt: string | null;
}

export interface EvolutionProposal {
  id: string;
  employeeId: string;
  status: EvolutionProposalStatus;
  proposalType: EvolutionProposalType;
  title: string;
  rationale: string;
  patchJson: EvolutionPatchPayload;
  evidenceJson: EvolutionEvidenceItem[];
  source: EvolutionProposalSource;
  stagedAssetId: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListEvolutionProposalsQuery {
  status?: EvolutionProposalStatus;
  proposalType?: EvolutionProposalType;
  page?: number;
  pageSize?: number;
  threshold?: number;
}

export interface EvolutionProposalListResponse {
  items: EvolutionProposal[];
  total: number;
  page: number;
  pageSize: number;
  reflectionState: ReflectionState;
}

export interface RunReflectionBody {
  lookbackDays?: number;
  maxProposals?: number;
  cooldownMinutes?: number;
  force?: boolean;
  threshold?: number;
}

export interface RunReflectionResponse {
  employeeId: string;
  reflectedAt: string;
  scannedEvidenceCount: number;
  createdProposals: EvolutionProposal[];
  supersededProposalIds: string[];
  reflectionState: ReflectionState;
}

export interface CreateEvolutionProposalBody {
  proposalType: EvolutionProposalType;
  title: string;
  rationale: string;
  patchJson: EvolutionPatchPayload;
  evidenceJson?: EvolutionEvidenceItem[];
}

export interface ResolveEvolutionProposalBody {
  resolutionNote?: string;
}

export interface StagedAssetSummary {
  kind: 'employee_version_draft' | 'sop_draft' | 'staged_payload';
  id: string | null;
  status: 'draft';
  version?: number | null;
  slug?: string | null;
  title?: string | null;
}

export interface ApproveEvolutionProposalResponse {
  proposal: EvolutionProposal;
  stagedAsset: StagedAssetSummary;
}

export interface RecordSalienceSignalBody {
  signalType: SalienceSignalType;
  threshold?: number;
  note?: string;
}

export interface RecordSalienceResponse {
  employeeId: string;
  signalType: SalienceSignalType;
  weightApplied: number;
  threshold: number;
  thresholdCrossed: boolean;
  inCooldown: boolean;
  reflectionRecommended: boolean;
  reflectionState: ReflectionState;
}

function basePath(employeeId: string): string {
  return `/employees/${encodeURIComponent(employeeId)}/evolution-proposals`;
}

export const employeeEvolutionApi = {
  list(
    employeeId: string,
    params?: ListEvolutionProposalsQuery,
    signal?: AbortSignal,
  ): Promise<EvolutionProposalListResponse> {
    return client.get<EvolutionProposalListResponse>(basePath(employeeId), {
      params,
      signal,
      skipGlobalToast: true,
    });
  },

  get(
    employeeId: string,
    proposalId: string,
    signal?: AbortSignal,
  ): Promise<EvolutionProposal> {
    return client.get<EvolutionProposal>(
      `${basePath(employeeId)}/${encodeURIComponent(proposalId)}`,
      { signal, skipGlobalToast: true },
    );
  },

  reflect(
    employeeId: string,
    body?: RunReflectionBody,
  ): Promise<RunReflectionResponse> {
    return client.post<RunReflectionResponse>(
      `${basePath(employeeId)}/reflect`,
      body ?? {},
    );
  },

  recordSalience(
    employeeId: string,
    body: RecordSalienceSignalBody,
  ): Promise<RecordSalienceResponse> {
    return client.post<RecordSalienceResponse>(
      `${basePath(employeeId)}/salience`,
      body,
    );
  },

  createManual(
    employeeId: string,
    body: CreateEvolutionProposalBody,
  ): Promise<EvolutionProposal> {
    return client.post<EvolutionProposal>(basePath(employeeId), body);
  },

  approve(
    employeeId: string,
    proposalId: string,
    body?: ResolveEvolutionProposalBody,
  ): Promise<ApproveEvolutionProposalResponse> {
    return client.post<ApproveEvolutionProposalResponse>(
      `${basePath(employeeId)}/${encodeURIComponent(proposalId)}/approve`,
      body ?? {},
    );
  },

  reject(
    employeeId: string,
    proposalId: string,
    body?: ResolveEvolutionProposalBody,
  ): Promise<EvolutionProposal> {
    return client.post<EvolutionProposal>(
      `${basePath(employeeId)}/${encodeURIComponent(proposalId)}/reject`,
      body ?? {},
    );
  },
};
