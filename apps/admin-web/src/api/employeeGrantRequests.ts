import type { components } from '../types/generated/api-types';
import { client } from './client';

/**
 * 员工授权申请 v1 · 管理端读面/写面契约（任务书 §2.2 B-2）。
 *
 * 后端来源：admin-api/src/modules/employee/employee-grant-request.controller.ts
 * （`@Controller("employee-grant-requests")`，全局前缀 `/api`；全部 ADMIN-only）。
 *
 * 类型口径：一律从生成 OpenAPI 合同 `components['schemas']` 派生（ARCH-23
 * 单事实源），不手写镜像。生成物由切片 A 的 `openapi:export → gen:api-types`
 * 产出；生成前本文件的类型引用会暂时报 TS2339（等待 A-GRANTREQ-READY）。
 */

/** 队列行：员工 + 申请人 + 申请/审批状态（后端 join employee.name / users）。 */
export type EmployeeGrantRequestItem =
  components['schemas']['EmployeeGrantRequestItemDto'];

/** GET /api/employee-grant-requests 响应信封：`{data,total,page,pageSize}`。 */
export type EmployeeGrantRequestList =
  components['schemas']['EmployeeGrantRequestListDto'];

/** GET /api/employee-grant-requests/summary 响应：员工列表页角标计数。 */
export type EmployeeGrantRequestSummary =
  components['schemas']['EmployeeGrantRequestSummaryDto'];

/** 审批/拒绝共用请求体：可选备注（≤500 字）。 */
export type EmployeeGrantRequestDecision =
  components['schemas']['EmployeeGrantRequestDecisionDto'];

/** 状态筛选值直接从生成 DTO 派生，避免与后端词表各写一份。 */
export type EmployeeGrantRequestStatus =
  components['schemas']['EmployeeGrantRequestItemDto']['status'];

/** POST /:id/approve 成功响应。 */
export type EmployeeGrantRequestApproveResult =
  components['schemas']['EmployeeGrantRequestApproveResponseDto'];

/** POST /:id/reject 成功响应。 */
export type EmployeeGrantRequestRejectResult =
  components['schemas']['EmployeeGrantRequestRejectResponseDto'];

/** 批量审批/拒绝请求体：1..50 个申请 ID（uuid）+ 可选备注（≤500 字）。 */
export type EmployeeGrantRequestBatchDecision =
  components['schemas']['EmployeeGrantRequestBatchDecisionDto'];

/** 批量结果单条成功项：批准带 grantId，拒绝不带。 */
export type EmployeeGrantRequestBatchSuccess =
  components['schemas']['EmployeeGrantRequestBatchSuccessDto'];

/** 批量结果单条失败项：`errorCode` 供调用方归因/重试。 */
export type EmployeeGrantRequestBatchFailure =
  components['schemas']['EmployeeGrantRequestBatchFailureDto'];

/** 批量审批/拒绝响应：逐条独立事务，可部分成功。 */
export type EmployeeGrantRequestBatchResult =
  components['schemas']['EmployeeGrantRequestBatchResultDto'];

/**
 * GET /api/employee-grant-requests?status&page&pageSize
 * 全量队列（仅 ADMIN）；排序由服务端固定 `requestedAt DESC, id DESC`。
 */
export function fetchGrantRequests(params?: {
  status?: EmployeeGrantRequestStatus;
  page?: number;
  pageSize?: number;
}): Promise<EmployeeGrantRequestList> {
  return client.get('/employee-grant-requests', { params });
}

/** GET /api/employee-grant-requests/summary：`{pending:number}`。 */
export function fetchGrantRequestSummary(): Promise<EmployeeGrantRequestSummary> {
  return client.get('/employee-grant-requests/summary');
}

/**
 * POST /api/employee-grant-requests/:id/approve
 * body `{note?}`；成功响应 `{id,status:'approved',grantId,decidedAt}`。
 */
export function approveGrantRequest(
  id: string,
  body?: EmployeeGrantRequestDecision,
): Promise<EmployeeGrantRequestApproveResult> {
  return client.post(
    `/employee-grant-requests/${encodeURIComponent(id)}/approve`,
    body ?? {},
  );
}

/** POST /api/employee-grant-requests/:id/reject，body `{note?}`。 */
export function rejectGrantRequest(
  id: string,
  body?: EmployeeGrantRequestDecision,
): Promise<EmployeeGrantRequestRejectResult> {
  return client.post(
    `/employee-grant-requests/${encodeURIComponent(id)}/reject`,
    body ?? {},
  );
}

/** 批量审批/拒绝共用请求体：空 note 整键省略，避免后端把空串当备注。 */
function batchDecisionBody(
  ids: string[],
  note?: string,
): EmployeeGrantRequestBatchDecision {
  return note ? { ids, note } : { ids };
}

/**
 * POST /api/employee-grant-requests/batch-approve
 * body `{ids,note?}`；响应 `{requested,succeeded,failed}`，可部分成功。
 */
export function batchApproveGrantRequests(
  ids: string[],
  note?: string,
): Promise<EmployeeGrantRequestBatchResult> {
  return client.post(
    '/employee-grant-requests/batch-approve',
    batchDecisionBody(ids, note),
  );
}

/** POST /api/employee-grant-requests/batch-reject，body/响应同批量批准。 */
export function batchRejectGrantRequests(
  ids: string[],
  note?: string,
): Promise<EmployeeGrantRequestBatchResult> {
  return client.post(
    '/employee-grant-requests/batch-reject',
    batchDecisionBody(ids, note),
  );
}
