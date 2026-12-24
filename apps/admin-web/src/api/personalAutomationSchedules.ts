/**
 * W14-3 个人自动化调度计划 API 客户端（后端前缀 `/api/personal-automation-schedules`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/personal-automation-schedules/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 *
 * 归属隔离由后端按 JWT 处理，前端不传任何用户标识。
 */
import { client } from './client';
import { parsePageResponse } from './pagination';
import type {
  ListPersonalAutomationSchedulesQuery,
  PersonalAutomationSchedule,
  PersonalAutomationScheduleListResponse,
  RunPersonalAutomationScheduleResult,
} from '../pages/personal-automation-schedules/types';

/** 分页列出当前用户的 cron 调度计划（创建时间倒序）。 */
export async function listPersonalAutomationSchedules(
  params: ListPersonalAutomationSchedulesQuery = {},
  signal?: AbortSignal,
): Promise<PersonalAutomationScheduleListResponse> {
  const body = await client.get<unknown>('/personal-automation-schedules', {
    params,
    signal,
  });
  const page = parsePageResponse<PersonalAutomationSchedule>(body, {
    module: 'personalAutomationSchedules.list',
    endpoint: '/personal-automation-schedules',
  });
  return {
    items: page.items,
    total: page.total,
    page: page.page ?? params.page ?? 1,
    pageSize: page.pageSize ?? params.pageSize ?? 20,
    totalPages: page.totalPages ?? 0,
  };
}

/** 立即运行一次指定调度计划（仅本人；执行失败也返回 HTTP 200，status='failed'）。 */
export function runPersonalAutomationSchedule(
  id: string,
): Promise<RunPersonalAutomationScheduleResult> {
  return client.post<RunPersonalAutomationScheduleResult>(
    `/personal-automation-schedules/${encodeURIComponent(id)}/run`,
  );
}
