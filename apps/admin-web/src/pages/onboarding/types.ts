/**
 * W6-3 入职清单前端类型（与后端 `modules/onboarding/dto/*` 精确一致）。
 *
 * 放在 pages 目录而不是 api 目录：`scripts/check-web-type-drift.mjs` 只冻结
 * `src/api/*.ts` 顶格类型声明，业务视图类型按既有约定就近页面。
 */

/** 实例状态（与后端 CHECK 约束 / 常量同口径）。 */
export type OnboardingRunStatus = 'active' | 'completed' | 'cancelled';

/** 列表视角：我作为员工入职的 / 我作为主管管理的。 */
export type OnboardingRunScope = 'employee' | 'manager';

/** 模板清单项。 */
export interface OnboardingTemplateItem {
  key: string;
  title: string;
  description: string | null;
  ownerRole: string | null;
  dueOffsetDays: number | null;
}

/** 入职模板视图（对应后端 `OnboardingTemplateViewDto`）。 */
export interface OnboardingTemplateView {
  id: string;
  name: string;
  description: string | null;
  department: string | null;
  roleKey: string | null;
  items: OnboardingTemplateItem[];
  enabled: boolean;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 模板列表响应信封。 */
export interface OnboardingTemplateListResponse {
  items: OnboardingTemplateView[];
}

/** 模板清单项请求体（新建 / 更新模板时整体提交）。 */
export interface OnboardingTemplateItemInput {
  key: string;
  title: string;
  description?: string | null;
  ownerRole?: string | null;
  dueOffsetDays?: number | null;
}

/** 新建模板请求体（对应后端 `CreateOnboardingTemplateDto`）。 */
export interface CreateOnboardingTemplateRequest {
  name: string;
  description?: string | null;
  department?: string | null;
  roleKey?: string | null;
  items: OnboardingTemplateItemInput[];
  enabled?: boolean;
}

/** 更新模板请求体（字段级可选；传 items 即整组替换）。 */
export interface UpdateOnboardingTemplateRequest {
  name?: string;
  description?: string | null;
  department?: string | null;
  roleKey?: string | null;
  items?: OnboardingTemplateItemInput[];
  enabled?: boolean;
}

/** 实例清单项（模板项 + 进度字段）。 */
export interface OnboardingRunItem {
  key: string;
  title: string;
  description: string | null;
  ownerRole: string | null;
  dueOffsetDays: number | null;
  dueAt: string | null;
  done: boolean;
  doneAt: string | null;
  note: string | null;
}

/** 入职清单实例视图（对应后端 `OnboardingRunViewDto`）。 */
export interface OnboardingRunView {
  id: string;
  templateId: string;
  employeeUserId: string;
  managerUserId: string | null;
  status: OnboardingRunStatus;
  startedAt: string;
  dueAt: string | null;
  items: OnboardingRunItem[];
  completedAt: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 实例列表响应信封。 */
export interface OnboardingRunListResponse {
  items: OnboardingRunView[];
}

/** 实例进度（对应后端 `OnboardingRunProgressDto`）。 */
export interface OnboardingRunProgress {
  runId: string;
  status: OnboardingRunStatus;
  total: number;
  done: number;
  overdue: number;
  percent: number;
}

/** GET /onboarding/templates 查询参数。 */
export interface ListOnboardingTemplatesParams {
  department?: string;
  /** 仅 ADMIN 生效；非管理员后端恒返回启用模板。 */
  enabled?: 'true' | 'false';
}

/** GET /onboarding/runs 查询参数。 */
export interface ListOnboardingRunsParams {
  /** employee = 我作为员工入职的；manager = 我作为主管管理的；缺省 = 并集。 */
  mine?: OnboardingRunScope;
  status?: OnboardingRunStatus;
}

/** 新建实例请求体（对应后端 `CreateOnboardingRunDto`）。 */
export interface CreateOnboardingRunRequest {
  templateId: string;
  employeeUserId: string;
  managerUserId?: string | null;
}

/** 清单项勾选 / 备注请求体。 */
export interface PatchOnboardingRunItemRequest {
  done?: boolean;
  note?: string | null;
}
