import { client } from '../../api/client';
import type {
  ApprovalItemList,
  ApprovalPolicySnapshotList,
  ApprovalPolicySnapshotRecordResult,
  ApprovalPolicySnapshotVerifyResult,
  BatchDecisionBody,
  BatchDecisionResult,
  CreateSlaRuleBody,
  ListApprovalPolicySnapshotsParams,
  RecordApprovalPolicySnapshotBody,
  SlaRule,
  SlaRuleList,
  UpdateSlaRuleBody,
} from './types';

/**
 * R40-W2 统一审批中心 · API 客户端。
 *
 * 后端来源：admin-api/src/modules/approval-center/approval-center.controller.ts
 * （`@Controller("approval-center")`，全局前缀 `/api`；全部 ADMIN-only）。
 */

/** GET /approval-center/items 跨源待办统一列表。 */
export function fetchApprovalItems(params?: {
  source?: string;
  keyword?: string;
  minAgeMinutes?: number;
  page?: number;
  pageSize?: number;
}): Promise<ApprovalItemList> {
  return client.get('/approval-center/items', { params });
}

/** POST /approval-center/batch-decision 批量批准 / 拒绝（可部分成功）。 */
export function batchDecide(
  body: BatchDecisionBody,
): Promise<BatchDecisionResult> {
  return client.post('/approval-center/batch-decision', body);
}

/** GET /approval-center/sla-rules 规则列表。 */
export function fetchSlaRules(): Promise<SlaRuleList> {
  return client.get('/approval-center/sla-rules');
}

/** POST /approval-center/sla-rules 新建规则。 */
export function createSlaRule(body: CreateSlaRuleBody): Promise<SlaRule> {
  return client.post('/approval-center/sla-rules', body);
}

/** PATCH /approval-center/sla-rules/:id 更新规则。 */
export function updateSlaRule(
  id: string,
  body: UpdateSlaRuleBody,
): Promise<SlaRule> {
  return client.patch(
    `/approval-center/sla-rules/${encodeURIComponent(id)}`,
    body,
  );
}

/** DELETE /approval-center/sla-rules/:id 删除规则。 */
export function deleteSlaRule(id: string): Promise<void> {
  return client.delete(`/approval-center/sla-rules/${encodeURIComponent(id)}`);
}

/** POST /approval-policy-snapshots/:approvalKey/record 记录策略指纹。 */
export function recordApprovalPolicySnapshot(
  approvalKey: string,
  body?: RecordApprovalPolicySnapshotBody,
  signal?: AbortSignal,
): Promise<ApprovalPolicySnapshotRecordResult> {
  return client.post<ApprovalPolicySnapshotRecordResult>(
    `/approval-policy-snapshots/${encodeURIComponent(approvalKey)}/record`,
    body ?? {},
    { signal },
  );
}

/** GET /approval-policy-snapshots/:approvalKey 分页读取证据链（时间正序）。 */
export function listApprovalPolicySnapshots(
  approvalKey: string,
  params?: ListApprovalPolicySnapshotsParams,
  signal?: AbortSignal,
): Promise<ApprovalPolicySnapshotList> {
  return client.get<ApprovalPolicySnapshotList>(
    `/approval-policy-snapshots/${encodeURIComponent(approvalKey)}`,
    { params, signal },
  );
}

/** GET /approval-policy-snapshots/verify 校验当前落库策略指纹（ADMIN）。 */
export function verifyApprovalPolicySnapshot(
  approvalKey: string,
  expectedFingerprint: string,
  signal?: AbortSignal,
): Promise<ApprovalPolicySnapshotVerifyResult> {
  return client.get<ApprovalPolicySnapshotVerifyResult>(
    '/approval-policy-snapshots/verify',
    { params: { approvalKey, expectedFingerprint }, signal },
  );
}
