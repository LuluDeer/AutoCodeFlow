/**
 * W14-3 个人自动化调度计划前端契约类型（对齐后端 `modules/personal-automations`）。
 *
 * 字段名与后端 DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 上次运行状态（对齐 `PersonalAutomationScheduleRunStatus`）。 */
export type PersonalAutomationScheduleRunStatus = 'ok' | 'failed' | 'skipped';

/** 调度计划视图（对齐 `PersonalAutomationScheduleViewDto`）。 */
export interface PersonalAutomationSchedule {
  id: string;
  automationId: string;
  ownerUserId: string;
  cron: string;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  lastStatus: PersonalAutomationScheduleRunStatus | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 调度计划分页信封（对齐 `PersonalAutomationScheduleListDto`）。 */
export interface PersonalAutomationScheduleListResponse {
  items: PersonalAutomationSchedule[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 立即运行返回信封（对齐 `RunPersonalAutomationScheduleResultDto`）。 */
export interface RunPersonalAutomationScheduleResult {
  schedule: PersonalAutomationSchedule;
  status: PersonalAutomationScheduleRunStatus;
  lastError: string | null;
  matched: number;
}

/** 列表查询参数（对齐 `QueryPersonalAutomationSchedulesDto`；不传用户 id）。 */
export interface ListPersonalAutomationSchedulesQuery {
  page?: number;
  pageSize?: number;
}
