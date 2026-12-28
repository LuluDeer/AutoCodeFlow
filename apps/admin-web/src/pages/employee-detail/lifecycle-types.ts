/**
 * W43-A 员工人事生命周期前端契约类型（对齐后端 `modules/employee/lifecycle`）。
 *
 * 放在 pages 目录而非 `src/api`：`check-web-type-drift` 把 `api/*.ts` 顶层
 * interface / type 声明算作手写契约欠账（棘轮只减不增）。后端 openapi 重导后，
 * 这些视图模型再切换为 `components['schemas']` 合同派生。
 */

/** 任免/异动事件类型（对齐后端 `employee_appointments.kind` CHECK）。 */
export type EmployeeAppointmentKind =
  | "hire"
  | "regularize"
  | "transfer"
  | "offboard";

/** 任免/异动时间线一行（对齐后端 `EmployeeAppointmentDto`）。 */
export interface EmployeeAppointmentRow {
  id: string;
  employeeId: string;
  kind: EmployeeAppointmentKind;
  effectiveAt: string;
  payload: Record<string, unknown>;
  operatorId: string | null;
  createdAt: string;
}

/** 时间线响应信封（对齐后端 `EmployeeAppointmentListDto`）。 */
export interface EmployeeAppointmentList {
  data: EmployeeAppointmentRow[];
  total: number;
  limit: number;
}

/** 复职回执中「不自动恢复」类别键（对齐后端 `ReactivateNotRestoredItem.kind`）。 */
export type ReactivateNotRestoredKind =
  | "trigger"
  | "charter"
  | "grant"
  | "delegation";

/** 一项未自动恢复对象；`count` 为 null = 后端计数不可用，仅列类型。 */
export interface ReactivateNotRestoredItem {
  kind: ReactivateNotRestoredKind;
  count: number | null;
}

/** POST /:id/reactivate 响应（对齐后端 `EmployeeReactivateResultDto`）。 */
export interface EmployeeReactivateResult {
  employee: { id: string; status: string };
  notRestored: ReactivateNotRestoredItem[];
}
