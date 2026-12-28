/**
 * R40-S1：员工目标页面局部 api 模块。
 *
 * 为什么放页面目录、不复用 `src/api/*`：后端契约仍在冻结期，窄接口留在页面目录，
 * 契约一变只影响本切片，也不在共享 api 图里引入对未启用端点的依赖（与
 * app-authorizations / my-credentials 同口径）。
 *
 * reject 形态：client 响应拦截器把 reject 值统一成响应体本身（带可选 `errorCode` /
 * `message`），页面 catch 用 `showApiError` / `getErrMsg` 归一，见 utils/error.ts。
 */
import { client } from '../../api/client';
import type {
  AccessibleEmployee,
  AddMilestoneBody,
  CreateGoalBody,
  Goal,
  GoalDetail,
  GoalListParams,
  GoalMilestone,
  GoalPage,
  GoalTransitionAction,
  UpdateGoalBody,
  UpdateMilestoneBody,
} from './types';

export const employeeGoalsApi = {
  /** 当前用户可访问的员工（目标选择器）；失败由页面渲染错误块。 */
  listAccessibleEmployees(signal?: AbortSignal): Promise<AccessibleEmployee[]> {
    return client
      .get<{ data: AccessibleEmployee[] }>(
        '/employee-goals/accessible-employees',
        { signal, skipGlobalToast: true },
      )
      .then((res) => res.data);
  },

  /** 分页目标列表（SQL 分页；后端 page ≤ 10000、pageSize ≤ 100）。 */
  list(params: GoalListParams, signal?: AbortSignal): Promise<GoalPage> {
    return client.get<GoalPage>('/employee-goals', {
      params,
      signal,
      skipGlobalToast: true,
    });
  },

  /** 目标详情（含里程碑 + 收口建议）。 */
  get(id: string): Promise<GoalDetail> {
    return client.get<GoalDetail>(`/employee-goals/${encodeURIComponent(id)}`);
  },

  /** 新建目标。 */
  create(body: CreateGoalBody): Promise<Goal> {
    return client.post<Goal>('/employee-goals', body);
  },

  /** 更新目标基本信息。 */
  update(id: string, body: UpdateGoalBody): Promise<GoalDetail> {
    return client.patch<GoalDetail>(
      `/employee-goals/${encodeURIComponent(id)}`,
      body,
    );
  },

  /** 状态流转（pause / resume / markWaitingUser / complete / cancel）。 */
  transition(
    id: string,
    action: GoalTransitionAction,
    expectedVersion?: number,
  ): Promise<GoalDetail> {
    return client.post<GoalDetail>(
      `/employee-goals/${encodeURIComponent(id)}/transition`,
      { action, ...(expectedVersion !== undefined ? { expectedVersion } : {}) },
    );
  },

  /** 新增里程碑。 */
  addMilestone(goalId: string, body: AddMilestoneBody): Promise<GoalMilestone> {
    return client.post<GoalMilestone>(
      `/employee-goals/${encodeURIComponent(goalId)}/milestones`,
      body,
    );
  },

  /** 更新里程碑。 */
  updateMilestone(
    milestoneId: string,
    body: UpdateMilestoneBody,
  ): Promise<GoalMilestone> {
    return client.patch<GoalMilestone>(
      `/employee-goals/milestones/${encodeURIComponent(milestoneId)}`,
      body,
    );
  },

  /** 删除里程碑（204）。 */
  removeMilestone(milestoneId: string): Promise<void> {
    return client.delete<void>(
      `/employee-goals/milestones/${encodeURIComponent(milestoneId)}`,
    );
  },

  /** 勾选 / 取消勾选里程碑。 */
  toggleMilestone(milestoneId: string, done: boolean): Promise<GoalMilestone> {
    return client.post<GoalMilestone>(
      `/employee-goals/milestones/${encodeURIComponent(milestoneId)}/toggle`,
      { done },
    );
  },
};
