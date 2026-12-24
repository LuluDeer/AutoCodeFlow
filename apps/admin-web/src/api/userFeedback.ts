/**
 * W7-6 员工建议与问题反馈箱 API 客户端（后端前缀 `/api/user-feedback`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/user-feedback/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  CreateUserFeedbackPayload,
  ListUserFeedbackQuery,
  TriageUserFeedbackPayload,
  UpdateUserFeedbackPayload,
  UserFeedback,
  UserFeedbackListResponse,
  UserFeedbackStats,
  UserFeedbackVoteResult,
} from '../pages/user-feedback/types';

/** 分页列出反馈箱（所有登录用户可见）。 */
export function listUserFeedback(
  params: ListUserFeedbackQuery = {},
  signal?: AbortSignal,
): Promise<UserFeedbackListResponse> {
  return client.get<UserFeedbackListResponse>('/user-feedback', { params, signal });
}

/** 反馈箱看板统计（按状态 / 类别计数）。 */
export function getUserFeedbackStats(signal?: AbortSignal): Promise<UserFeedbackStats> {
  return client.get<UserFeedbackStats>('/user-feedback/stats', { signal });
}

/** 读取反馈详情。 */
export function getUserFeedback(id: string, signal?: AbortSignal): Promise<UserFeedback> {
  return client.get<UserFeedback>(`/user-feedback/${encodeURIComponent(id)}`, { signal });
}

/** 提交反馈。 */
export function createUserFeedback(body: CreateUserFeedbackPayload): Promise<UserFeedback> {
  return client.post<UserFeedback>('/user-feedback', body);
}

/** 编辑反馈基础字段（创建者仅 open，ADMIN 任意状态）。 */
export function updateUserFeedback(
  id: string,
  body: UpdateUserFeedbackPayload,
): Promise<UserFeedback> {
  return client.patch<UserFeedback>(`/user-feedback/${encodeURIComponent(id)}`, body);
}

/** 删除反馈（创建者仅 open，ADMIN 任意；事务连同投票删除）。 */
export function deleteUserFeedback(id: string): Promise<void> {
  return client.delete<void>(`/user-feedback/${encodeURIComponent(id)}`);
}

/** 投票 toggle（已投取消 / 未投新增）。 */
export function voteUserFeedback(id: string): Promise<UserFeedbackVoteResult> {
  return client.post<UserFeedbackVoteResult>(
    `/user-feedback/${encodeURIComponent(id)}/vote`,
  );
}

/** 管理员分诊（仅 ADMIN）。 */
export function triageUserFeedback(
  id: string,
  body: TriageUserFeedbackPayload,
): Promise<UserFeedback> {
  return client.post<UserFeedback>(
    `/user-feedback/${encodeURIComponent(id)}/triage`,
    body,
  );
}
