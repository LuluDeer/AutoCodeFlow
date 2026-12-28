/**
 * W6-4 AI 回答反馈与质量分析 API 客户端（后端前缀 `/api/agent-feedback`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/agent-quality/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  AgentFeedbackListResponse,
  AgentFeedbackRecentListResponse,
  AgentFeedbackRecentQuery,
  AgentFeedbackStats,
  AgentFeedbackStatsQuery,
  AgentFeedbackView,
  MyAgentFeedbackQuery,
  SubmitAgentFeedbackPayload,
} from '../pages/agent-quality/types';

/** 提交 / 更新自己的反馈；同一会话同一条消息重复提交由后端改为更新。 */
export function submitAgentFeedback(
  body: SubmitAgentFeedbackPayload,
): Promise<AgentFeedbackView> {
  return client.post<AgentFeedbackView>('/agent-feedback', body);
}

/** 自己的反馈（可按会话过滤，按时间倒序）。 */
export function listMyAgentFeedback(
  params: MyAgentFeedbackQuery = {},
  signal?: AbortSignal,
): Promise<AgentFeedbackListResponse> {
  return client.get<AgentFeedbackListResponse>('/agent-feedback/mine', {
    params,
    signal,
  });
}

/** 删除自己的反馈；非本人 / 不存在后端返回 404。 */
export function deleteAgentFeedback(id: string): Promise<void> {
  return client.delete<void>(`/agent-feedback/${encodeURIComponent(id)}`);
}

/** 管理面质量统计（仅 ADMIN）。 */
export function getAgentFeedbackStats(
  params: AgentFeedbackStatsQuery = {},
  signal?: AbortSignal,
): Promise<AgentFeedbackStats> {
  return client.get<AgentFeedbackStats>('/agent-feedback/stats', {
    params,
    signal,
  });
}

/** 管理面最近反馈（仅 ADMIN；评论已截断 + 脱敏）。 */
export function listRecentAgentFeedback(
  params: AgentFeedbackRecentQuery = {},
  signal?: AbortSignal,
): Promise<AgentFeedbackRecentListResponse> {
  return client.get<AgentFeedbackRecentListResponse>('/agent-feedback/recent', {
    params,
    signal,
  });
}

export const agentFeedbackApi = {
  submit: submitAgentFeedback,
  mine: listMyAgentFeedback,
  remove: deleteAgentFeedback,
  stats: getAgentFeedbackStats,
  recent: listRecentAgentFeedback,
};
