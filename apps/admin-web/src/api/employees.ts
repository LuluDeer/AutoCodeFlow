import { client } from './client';
import {
  parsePageResponse,
  type PageEnvelope,
} from './pagination';

/**
 * 数字员工（无人值守数字员工 MVP，Phase 0）前端契约。
 *
 * 后端来源：admin-api/src/modules/employee（契约见 docs/plan/digital-employee-phase0-tasks.md
 * §2.4 API 契约 / §6.1 TypeScript 类型）。client 的 baseURL 已含 /api，这里只写相对路径。
 *
 * 字段口径：后端 DTO 走 camelCase（与 application-response.dto.ts 同先例），前端读模型
 * 与之一致；DB 列名（snake_case）不出现在本层。
 */

// ─── §6.1 类型（与后端切片 A 保持一致，不得改动枚举字面量）─────────────────────

export type EmployeeStatus = 'draft' | 'published' | 'archived';
export type EmployeeVersionStatus = 'draft' | 'published' | 'deprecated';

/** trigger_config 行：Phase 0 仅 cron 一种 kind。 */
export interface EmployeeTriggerConfig {
  kind: 'cron';
  expression: string;
  timezone: string;
  params?: Record<string, unknown>;
}

/** GET /api/employees/:id/versions 一行（版本化的人格与能力定义）。 */
export interface EmployeeVersion {
  id: string;
  employeeId: string;
  version: number;
  personaPrompt?: string | null;
  /** capability_set：元素为 Capability.key（稳定可读、跨环境可移植），不是 uuid。 */
  capabilitySet: string[];
  memoryPolicy: Record<string, unknown>;
  triggerConfig: EmployeeTriggerConfig[];
  approvalPolicy: Record<string, unknown>;
  changelog?: string | null;
  status: EmployeeVersionStatus;
  publishedBy?: string | null;
  publishedAt?: string | null;
  createdAt: string;
}

/** GET /api/employees 列表行 / GET /api/employees/:id 详情。 */
export interface Employee {
  id: string;
  projectId?: string | null;
  name: string;
  title?: string | null;
  avatar?: string | null;
  currentVersionId?: string | null;
  /** 详情响应内嵌的当前版本（列表行可为空）。 */
  currentVersion?: EmployeeVersion | null;
  status: EmployeeStatus;
  publishedBy?: string | null;
  publishedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** POST /api/employees 请求体。 */
export interface CreateEmployeePayload {
  name: string;
  title?: string;
  avatar?: string;
  projectId?: string;
}

/** PATCH /api/employees/:id 请求体（改名 / 改岗位 / 换头像）。 */
export interface UpdateEmployeePayload {
  name?: string;
  title?: string;
  avatar?: string;
}

/** POST /api/employees/:id/versions 请求体（version 由后端自增 +1）。 */
export interface CreateVersionPayload {
  changelog?: string;
}

/** PATCH /api/employees/:id/versions/:vid 请求体（仅 draft 可改，后端守卫）。 */
export interface UpdateVersionPayload {
  personaPrompt?: string;
  capabilitySet?: string[];
  triggerConfig?: EmployeeTriggerConfig[];
  changelog?: string;
}

export interface EmployeeListParams {
  projectId?: string;
  status?: EmployeeStatus;
  page?: number;
  pageSize?: number;
}

/**
 * 列表响应形状兼容：后端 `EmployeePageDto` 契约为 `{data,total,page,pageSize}`
 * （与 /applications/:id/releases 同形态）；`items`/`list` 仅作旧形态兜底。
 * 裸数组（applications.list 先例）也容忍解析；畸形响应仍由 parsePageResponse
 * 抛 PaginationResponseError，不静默假空。
 */
async function listEmployees(
  params: EmployeeListParams | undefined,
  signal?: AbortSignal,
): Promise<PageEnvelope<Employee>> {
  const body: unknown = await (signal
    ? client.get('/employees', { params, signal })
    : client.get('/employees', { params }));
  if (Array.isArray(body)) {
    return { items: body, total: body.length };
  }
  return parsePageResponse<Employee>(body, {
    module: 'employees.list',
    endpoint: '/employees',
  }, { itemsKeys: ['data', 'items', 'list'] });
}

export const employeesApi = {
  list: (params?: EmployeeListParams, signal?: AbortSignal) =>
    listEmployees(params, signal),

  get: (id: string) => client.get<Employee>(`/employees/${encodeURIComponent(id)}`),

  create: (data: CreateEmployeePayload) =>
    client.post<Employee>('/employees', data),

  update: (id: string, data: UpdateEmployeePayload) =>
    client.patch<Employee>(`/employees/${encodeURIComponent(id)}`, data),

  /** 归档（POST /:id/archive）；归档后不可再创建版本，后端守卫。 */
  archive: (id: string) =>
    client.post<Employee>(`/employees/${encodeURIComponent(id)}/archive`),

  listVersions: (id: string) =>
    client.get<EmployeeVersion[]>(`/employees/${encodeURIComponent(id)}/versions`),

  createVersion: (id: string, data?: CreateVersionPayload) =>
    client.post<EmployeeVersion>(`/employees/${encodeURIComponent(id)}/versions`, data ?? {}),

  getVersion: (id: string, vid: string) =>
    client.get<EmployeeVersion>(
      `/employees/${encodeURIComponent(id)}/versions/${encodeURIComponent(vid)}`,
    ),

  /** 仅 draft 可改（PATCH 返回业务错误，前端在非 draft 行禁用编辑入口）。 */
  updateVersion: (id: string, vid: string, data: UpdateVersionPayload) =>
    client.patch<EmployeeVersion>(
      `/employees/${encodeURIComponent(id)}/versions/${encodeURIComponent(vid)}`,
      data,
    ),

  /**
   * 发布（POST /:id/versions/:vid/publish）。发布语义：
   * ① 仅 draft 可发布；② 同 employee 旧 published 版本置 deprecated；
   * ③ current_version_id 指向新版本、employee.status='published'。
   */
  publishVersion: (id: string, vid: string) =>
    client.post<EmployeeVersion>(
      `/employees/${encodeURIComponent(id)}/versions/${encodeURIComponent(vid)}/publish`,
    ),
};
