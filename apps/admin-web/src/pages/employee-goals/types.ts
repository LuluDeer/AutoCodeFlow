/**
 * R40-S1：员工目标与里程碑页面局部窄契约（与后端 `employee-goal` 模块逐字段对齐）。
 *
 * 时间字段后端返回 ISO 字符串，前端按 string | null 处理；进度由后端按里程碑重算，
 * 前端不自行推算。后端端点基址 `/api/employee-goals`：
 * - `GET    /employee-goals`                       分页列表（employeeId/status/page/pageSize）
 * - `GET    /employee-goals/accessible-employees`   当前用户可访问员工
 * - `POST   /employee-goals`                        新建目标
 * - `GET    /employee-goals/:id`                    目标详情（含里程碑）
 * - `PATCH  /employee-goals/:id`                   更新基本信息
 * - `POST   /employee-goals/:id/transition`        状态流转（CAS）
 * - `POST   /employee-goals/:id/milestones`        新增里程碑
 * - `PATCH  /employee-goals/milestones/:id`       更新里程碑
 * - `DELETE /employee-goals/milestones/:id`        删除里程碑
 * - `POST   /employee-goals/milestones/:id/toggle` 勾选 / 取消勾选
 */

/** 目标状态（后端 `GoalStatus` 封闭枚举）。 */
export type GoalStatus =
  'active' | 'waiting_user' | 'paused' | 'completed' | 'cancelled';

/** 目标优先级（后端 `GoalPriority`）。 */
export type GoalPriority = 'low' | 'normal' | 'high' | 'urgent';

/** 里程碑状态（后端 `MilestoneStatus`）。 */
export type MilestoneStatus = 'pending' | 'in_progress' | 'done' | 'skipped';

/** 状态流转动作（后端 `GoalTransitionAction`）。 */
export type GoalTransitionAction =
  'pause' | 'resume' | 'markWaitingUser' | 'complete' | 'cancel';

/** 里程碑视图。 */
export interface GoalMilestone {
  id: string;
  goalId: string;
  title: string;
  status: MilestoneStatus;
  position: number;
  dueAt: string | null;
  note: string | null;
  completedAt: string | null;
}

/** 目标视图（列表行，不含里程碑明细）。 */
export interface Goal {
  id: string;
  employeeId: string;
  title: string;
  objective: string;
  status: GoalStatus;
  priority: GoalPriority;
  /** 0..100，后端按里程碑重算。 */
  progress: number;
  dueAt: string | null;
  latestSummary: string | null;
  creatorName: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** 乐观锁版本号（后端视图尚未稳定暴露时为 undefined，提交则不带 CAS）。 */
  version?: number;
}

/** 目标详情（含里程碑 + 收口建议提示）。 */
export interface GoalDetail extends Goal {
  milestones: GoalMilestone[];
  /** 里程碑已全部 done/skipped 且目标仍在非终态时为 true，建议显式收口。 */
  suggestComplete: boolean;
}

/** 目标分页信封。 */
export interface GoalPage {
  data: Goal[];
  total: number;
  page: number;
  pageSize: number;
}

/** 当前用户可访问的员工（选择器用）。 */
export interface AccessibleEmployee {
  id: string;
  name: string;
}

/** POST /employee-goals 请求体。 */
export interface CreateGoalBody {
  employeeId: string;
  title: string;
  objective: string;
  priority?: GoalPriority;
  dueAt?: string;
  latestSummary?: string;
}

/** PATCH /employee-goals/:id 请求体。 */
export interface UpdateGoalBody {
  title?: string;
  objective?: string;
  priority?: GoalPriority;
  dueAt?: string;
  latestSummary?: string;
  /** 期望版本号（乐观锁 CAS；不传则不校验版本）。 */
  expectedVersion?: number;
}

/** POST /employee-goals/:id/transition 请求体。 */
export interface TransitionGoalBody {
  action: GoalTransitionAction;
  /** 期望版本号（乐观锁 CAS；不传则不校验版本）。 */
  expectedVersion?: number;
}

/** POST /employee-goals/:id/milestones 请求体。 */
export interface AddMilestoneBody {
  title: string;
  dueAt?: string;
  note?: string;
  position?: number;
}

/** PATCH /employee-goals/milestones/:id 请求体。 */
export interface UpdateMilestoneBody {
  title?: string;
  status?: MilestoneStatus;
  note?: string;
  dueAt?: string;
  position?: number;
}

/** 列表查询参数。 */
export interface GoalListParams {
  employeeId?: string;
  status?: GoalStatus;
  page: number;
  pageSize: number;
}
