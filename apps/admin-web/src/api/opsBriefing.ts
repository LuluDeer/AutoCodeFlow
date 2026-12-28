/**
 * 企业自动化运行简报大屏 API 客户端。
 *
 * 后端路由前缀 `/api/ops-briefing`（`client` 的 baseURL 已含 `/api`，
 * 此处仅传相对路径）。数据结构接口定义在页面模块并经 `export type` 重导出，
 * 保持与 `check-web-type-drift` 守卫口径一致。
 */
import { client } from './client';
import type {
  OpsBriefingActionItem,
  OpsBriefingApprovalsSummary,
  OpsBriefingExecutionsSummary,
  OpsBriefingIntegrationsSummary,
  OpsBriefingMarkdownQuery,
  OpsBriefingMarkdownResponse,
  OpsBriefingSessionsSummary,
  OpsBriefingSummary,
  OpsBriefingSummaryQuery,
  OpsBriefingTopFailingTask,
} from '../pages/ops-briefing/OpsBriefingPage';

export const OPS_BRIEFING_WINDOW_PRESETS = [24, 72, 168] as const;
export type OpsBriefingWindowHours = (typeof OPS_BRIEFING_WINDOW_PRESETS)[number];

export const OPS_BRIEFING_HEALTH_LEVELS = [
  'healthy',
  'attention',
  'critical',
] as const;
export type OpsBriefingHealthLevel = (typeof OPS_BRIEFING_HEALTH_LEVELS)[number];

export const OPS_BRIEFING_ACTION_SEVERITIES = [
  'critical',
  'high',
  'medium',
  'info',
] as const;
export type OpsBriefingActionSeverity =
  (typeof OPS_BRIEFING_ACTION_SEVERITIES)[number];

export const OPS_BRIEFING_ACTION_CATEGORIES = [
  'executions',
  'approvals',
  'sessions',
  'integrations',
  'credentials',
] as const;
export type OpsBriefingActionCategory =
  (typeof OPS_BRIEFING_ACTION_CATEGORIES)[number];

export const OPS_BRIEFING_LANGS = ['zh', 'en'] as const;
export type OpsBriefingLang = (typeof OPS_BRIEFING_LANGS)[number];

export type {
  OpsBriefingActionItem,
  OpsBriefingApprovalsSummary,
  OpsBriefingExecutionsSummary,
  OpsBriefingIntegrationsSummary,
  OpsBriefingMarkdownQuery,
  OpsBriefingMarkdownResponse,
  OpsBriefingSessionsSummary,
  OpsBriefingSummary,
  OpsBriefingSummaryQuery,
  OpsBriefingTopFailingTask,
};

/** 获取指定时间窗口内的企业自动化运行简报聚合摘要。 */
export function getOpsBriefingSummary(
  params: OpsBriefingSummaryQuery = {},
  signal?: AbortSignal,
): Promise<OpsBriefingSummary> {
  return client.get<OpsBriefingSummary>('/ops-briefing/summary', {
    params: {
      windowHours: params.windowHours ?? 24,
    },
    signal,
  });
}

/** 获取指定时间窗口与语言版本的 Markdown 交接简报。 */
export function getOpsBriefingMarkdown(
  params: OpsBriefingMarkdownQuery = {},
  signal?: AbortSignal,
): Promise<OpsBriefingMarkdownResponse> {
  return client.get<OpsBriefingMarkdownResponse>('/ops-briefing/markdown', {
    params: {
      windowHours: params.windowHours ?? 24,
      ...(params.lang ? { lang: params.lang } : {}),
    },
    signal,
  });
}
