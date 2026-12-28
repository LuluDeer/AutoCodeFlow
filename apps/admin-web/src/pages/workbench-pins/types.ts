/** 置顶快捷入口可指向的对象类型（与后端 DTO / CHECK 约束同口径）。 */
export type WorkbenchPinTargetType = 'task' | 'task_template' | 'page';

/** 置顶快捷入口视图对象（字段与后端 `WorkbenchPinViewDto` 精确一致）。 */
export interface WorkbenchPinView {
  id: string;
  userId: number;
  targetType: WorkbenchPinTargetType;
  targetRef: string;
  title: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

/** 置顶列表响应信封（对应后端 `WorkbenchPinListDto`）。 */
export interface WorkbenchPinListResponse {
  items: WorkbenchPinView[];
}

/** 新增置顶请求体（对应后端 `CreateWorkbenchPinDto`）。 */
export interface CreateWorkbenchPinRequest {
  targetType: WorkbenchPinTargetType;
  targetRef: string;
  title?: string;
}

/** 批量重排请求体（对应后端 `ReorderWorkbenchPinsDto`）。 */
export interface ReorderWorkbenchPinsRequest {
  ids: string[];
}
