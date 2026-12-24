/**
 * W6-2 班次交接前端契约类型（对齐后端 `modules/shift-handoff`）。
 *
 * 放在 pages 目录而非 `src/api`：`check-web-type-drift` 对 `api/*.ts` 的顶层
 * interface / type 声明按「手写契约」计数（棘轮只减不增），页面级视图模型放在这里
 * 与 meeting-notes / prompt-library 同口径。
 */

/** 与后端 `SHIFT_HANDOFF_STATUSES` 同口径。 */
export type ShiftHandoffStatus = 'draft' | 'published' | 'acknowledged' | 'cancelled';

/** 快照里的未结任务明细（最小字段集）。 */
export interface ShiftHandoffOpenTaskRef {
  id: string;
  name: string;
  status: string;
}

/** 当前值班人（与 oncall 的解析口径一致）。 */
export interface ShiftHandoffOncallDuty {
  scheduleId: string;
  name: string;
  userId: number | null;
  via: 'override' | 'rotation' | 'none';
}

/**
 * 自动采集的交接快照。
 * `degraded` 非空表示对应分区采集失败（已降级为 0 / 空列表），页面必须显式提示。
 */
export interface ShiftHandoffContext {
  openTasks: { count: number; items: ShiftHandoffOpenTaskRef[] };
  pendingApprovals: { count: number };
  activeSessions: { count: number };
  oncall: ShiftHandoffOncallDuty[];
  collectedAt: string;
  degraded: string[];
}

/** 交接单视图（字段与后端 `ShiftHandoffViewDto` 精确一致）。 */
export interface ShiftHandoffView {
  id: string;
  teamKey: string | null;
  shiftLabel: string;
  fromUserId: string;
  toUserId: string | null;
  status: ShiftHandoffStatus;
  summary: string;
  context: ShiftHandoffContext;
  handoffAt: string;
  publishedAt: string | null;
  acknowledgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 列表信封（后端 paginate 双键同源，页面只读 items）。 */
export interface ShiftHandoffListResponse {
  list: ShiftHandoffView[];
  items: ShiftHandoffView[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** GET /shift-handoffs/current 响应信封。 */
export interface ShiftHandoffCurrentResponse {
  items: ShiftHandoffView[];
}

/** POST /shift-handoffs 请求体。 */
export interface CreateShiftHandoffRequest {
  shiftLabel: string;
  teamKey?: string;
  toUserId?: string;
  summary?: string;
  handoffAt?: string;
}

/** PATCH /shift-handoffs/:id 请求体（仅 draft 阶段生效）。 */
export interface UpdateShiftHandoffRequest {
  summary?: string;
  teamKey?: string;
  toUserId?: string;
}

/** GET /shift-handoffs 查询参数。 */
export interface ListShiftHandoffsParams {
  status?: ShiftHandoffStatus;
  teamKey?: string;
  mine?: boolean;
  page?: number;
  pageSize?: number;
}
