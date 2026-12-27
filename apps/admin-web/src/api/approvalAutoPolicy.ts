import { client } from './client';
import type {
  ApprovalAutoPolicyRule,
  ApprovalAutoPolicyRuleListResponse,
  AtomicPermissionPresetListResponse,
  CreateApprovalAutoPolicyRulePayload,
  DeleteApprovalAutoPolicyRuleResponse,
  HistoricalReplayResult,
  ListApprovalAutoPolicyRulesParams,
  SimulateApprovalAutoPolicyPayload,
  UpdateApprovalAutoPolicyRulePayload,
} from '../pages/approval-center/approvalAutoPolicyTypes';

export type {
  ApprovalAutoApproveMaxRiskLevel,
  ApprovalAutoPolicyAction,
  ApprovalAutoPolicyGuardrails,
  ApprovalAutoPolicyMatchConditions,
  ApprovalAutoPolicyRiskLevel,
  ApprovalAutoPolicyRule,
  ApprovalAutoPolicyRuleListResponse,
  ApprovalAutoPolicyScopeType,
  ApprovalIntensity,
  AtomicPermissionPreset,
  AtomicPermissionPresetId,
  AtomicPermissionPresetListResponse,
  CreateApprovalAutoPolicyRulePayload,
  DeleteApprovalAutoPolicyRuleResponse,
  HistoricalReplayResult,
  HistoricalReplaySampleMatch,
  ListApprovalAutoPolicyRulesParams,
  ReviewerTimeSavedEstimate,
  SandboxMode,
  SandboxNetworkMode,
  SimulateApprovalAutoPolicyPayload,
  UpdateApprovalAutoPolicyRulePayload,
} from '../pages/approval-center/approvalAutoPolicyTypes';

/** GET /approval-auto-policy/presets */
export function listAutoPolicyPresets(
  signal?: AbortSignal,
): Promise<AtomicPermissionPresetListResponse> {
  return client.get<AtomicPermissionPresetListResponse>(
    '/approval-auto-policy/presets',
    {
      signal,
      skipGlobalToast: true,
    },
  );
}

/** GET /approval-auto-policy/rules */
export function listAutoPolicyRules(
  params?: ListApprovalAutoPolicyRulesParams,
  signal?: AbortSignal,
): Promise<ApprovalAutoPolicyRuleListResponse> {
  return client.get<ApprovalAutoPolicyRuleListResponse>(
    '/approval-auto-policy/rules',
    {
      params,
      signal,
      skipGlobalToast: true,
    },
  );
}

/** POST /approval-auto-policy/rules */
export function createAutoPolicyRule(
  body: CreateApprovalAutoPolicyRulePayload,
): Promise<ApprovalAutoPolicyRule> {
  return client.post<ApprovalAutoPolicyRule>(
    '/approval-auto-policy/rules',
    body,
  );
}

/** PATCH /approval-auto-policy/rules/:id */
export function updateAutoPolicyRule(
  id: string,
  body: UpdateApprovalAutoPolicyRulePayload,
): Promise<ApprovalAutoPolicyRule> {
  return client.patch<ApprovalAutoPolicyRule>(
    `/approval-auto-policy/rules/${encodeURIComponent(id)}`,
    body,
  );
}

/** DELETE /approval-auto-policy/rules/:id */
export function deleteAutoPolicyRule(
  id: string,
): Promise<DeleteApprovalAutoPolicyRuleResponse> {
  return client.delete<DeleteApprovalAutoPolicyRuleResponse>(
    `/approval-auto-policy/rules/${encodeURIComponent(id)}`,
  );
}

/** POST /approval-auto-policy/rules/:id/simulate */
export function simulateAutoPolicyRule(
  id: string,
  body?: SimulateApprovalAutoPolicyPayload,
  signal?: AbortSignal,
): Promise<HistoricalReplayResult> {
  return client.post<HistoricalReplayResult>(
    `/approval-auto-policy/rules/${encodeURIComponent(id)}/simulate`,
    body ?? {},
    signal ? { signal } : undefined,
  );
}

/** POST /approval-auto-policy/rules/:id/reset-breaker */
export function resetAutoPolicyBreaker(
  id: string,
): Promise<ApprovalAutoPolicyRule> {
  return client.post<ApprovalAutoPolicyRule>(
    `/approval-auto-policy/rules/${encodeURIComponent(id)}/reset-breaker`,
  );
}

export const approvalAutoPolicyApi = {
  listPresets: listAutoPolicyPresets,
  listRules: listAutoPolicyRules,
  createRule: createAutoPolicyRule,
  updateRule: updateAutoPolicyRule,
  deleteRule: deleteAutoPolicyRule,
  simulateRule: simulateAutoPolicyRule,
  resetBreaker: resetAutoPolicyBreaker,
};
