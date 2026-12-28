import { client } from './client';
import type {
  ApprovalEscalationRule,
  ApprovalEscalationRuleListResponse,
  CreateApprovalEscalationRulePayload,
  DeleteApprovalEscalationRuleResponse,
  ListApprovalEscalationRulesParams,
  PendingApprovalSlaResponse,
  PendingSlaQueryParams,
  SimulateApprovalEscalationPayload,
  SimulateApprovalEscalationResult,
  UpdateApprovalEscalationRulePayload,
} from '../pages/approval-center/approvalEscalationTypes';

export type {
  ApprovalEscalationAction,
  ApprovalEscalationQuietHours,
  ApprovalEscalationRiskLevel,
  ApprovalEscalationRule,
  ApprovalEscalationRuleListResponse,
  ApprovalEscalationTargetType,
  ApprovalEscalationTier,
  ApprovalEscalationTierLevel,
  ApprovalEscalationTimelineEntry,
  ApprovalSlaState,
  CreateApprovalEscalationRulePayload,
  DeleteApprovalEscalationRuleResponse,
  ListApprovalEscalationRulesParams,
  LiveSlaTiming,
  PendingApprovalSlaItem,
  PendingApprovalSlaResponse,
  PendingSlaQueryParams,
  SimulateApprovalEscalationPayload,
  SimulateApprovalEscalationResult,
  UpdateApprovalEscalationRulePayload,
} from '../pages/approval-center/approvalEscalationTypes';

/** GET /approval-escalation/rules */
export function listEscalationRules(
  params?: ListApprovalEscalationRulesParams,
  signal?: AbortSignal,
): Promise<ApprovalEscalationRuleListResponse> {
  return client.get<ApprovalEscalationRuleListResponse>(
    '/approval-escalation/rules',
    {
      params,
      signal,
      skipGlobalToast: true,
    },
  );
}

/** POST /approval-escalation/rules */
export function createEscalationRule(
  body: CreateApprovalEscalationRulePayload,
): Promise<ApprovalEscalationRule> {
  return client.post<ApprovalEscalationRule>(
    '/approval-escalation/rules',
    body,
  );
}

/** PATCH /approval-escalation/rules/:id */
export function updateEscalationRule(
  id: string,
  body: UpdateApprovalEscalationRulePayload,
): Promise<ApprovalEscalationRule> {
  return client.patch<ApprovalEscalationRule>(
    `/approval-escalation/rules/${encodeURIComponent(id)}`,
    body,
  );
}

/** DELETE /approval-escalation/rules/:id */
export function deleteEscalationRule(
  id: string,
): Promise<DeleteApprovalEscalationRuleResponse> {
  return client.delete<DeleteApprovalEscalationRuleResponse>(
    `/approval-escalation/rules/${encodeURIComponent(id)}`,
  );
}

/** POST /approval-escalation/simulate */
export function simulateEscalation(
  body: SimulateApprovalEscalationPayload,
): Promise<SimulateApprovalEscalationResult> {
  return client.post<SimulateApprovalEscalationResult>(
    '/approval-escalation/simulate',
    body,
  );
}

/** GET /approval-escalation/pending-sla */
export function listPendingApprovalSla(
  params?: PendingSlaQueryParams,
  signal?: AbortSignal,
): Promise<PendingApprovalSlaResponse> {
  return client.get<PendingApprovalSlaResponse>(
    '/approval-escalation/pending-sla',
    {
      params,
      signal,
      skipGlobalToast: true,
    },
  );
}

export const approvalEscalationApi = {
  listRules: listEscalationRules,
  createRule: createEscalationRule,
  updateRule: updateEscalationRule,
  deleteRule: deleteEscalationRule,
  simulate: simulateEscalation,
  listPendingSla: listPendingApprovalSla,
};
