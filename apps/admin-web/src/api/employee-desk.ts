import type { components } from '../types/generated/api-types';
import { client } from './client';

/**
 * 员工工位 v1（切片 B · 前端读面）契约。
 *
 * 后端来源：admin-api/src/modules/employee/employee-desk.controller.ts
 * （`@Controller("employee-desk")`，全局前缀 `/api`）。client 的 baseURL 已含 /api，
 * 这里只写相对路径。
 *
 * 类型口径：一律从生成的 OpenAPI 合同 `components['schemas']` 派生（ARCH-23 单事实源），
 * 不手写镜像；字段 camelCase，DB 列名不出现在本层。
 *
 * 注意：后端切片 A 完成 OpenAPI 导出后，`api-types.ts` 才会出现下列 DTO；
 * 在生成物到位前本层按契约保留派生引用，typecheck 标记为「等 A 生成物」。
 */

/** GET /api/employee-desk 列表行：我的可用员工（已发布 + 有效授权 + 有效能力交集非空）。 */
export type EmployeeDeskItem = components['schemas']['EmployeeDeskItemDto'];

/** GET /api/employee-desk 响应信封：`{ data, total, page, pageSize }`。 */
export type EmployeeDeskList = components['schemas']['EmployeeDeskListDto'];

/** POST /api/employee-desk/:employeeId/sessions 请求体（whitelist，`prompt` 必填）。 */
export type EmployeeDeskStartSessionRequest =
  components['schemas']['EmployeeDeskStartSessionRequestDto'];

/** POST /api/employee-desk/:employeeId/sessions 201 回执：会话 + 线程 + 员工轻量快照。 */
export type EmployeeDeskSessionStarted =
  components['schemas']['EmployeeDeskSessionStartedDto'];

/** GET /api/employee-desk/:employeeId/sessions 一行：我的该员工会话历史。 */
export type EmployeeDeskSessionItem =
  components['schemas']['EmployeeDeskSessionItemDto'];

/** GET /api/employee-desk/:employeeId/sessions 响应信封。 */
export type EmployeeDeskSessionList =
  components['schemas']['EmployeeDeskSessionListDto'];

/**
 * 我的可用员工列表（GET /api/employee-desk）。
 * 排序 / 过滤由服务端完成；交集为空、未发布、授权过期或已撤销的员工不出现在结果里。
 */
export function fetchEmployeeDesk(params?: {
  page?: number;
  pageSize?: number;
}): Promise<EmployeeDeskList> {
  return client.get('/employee-desk', { params });
}

/**
 * 以员工身份开一场会话（POST /api/employee-desk/:employeeId/sessions）。
 * 服务端闸门：发布状态 → 版本发布 → 有效授权 → 有效能力交集；失败按契约错误码返回。
 * 成功后调用方把回执 `sessionId` 设为当前会话，沿用既有时间线渲染。
 */
export function startEmployeeSession(
  employeeId: string,
  body: EmployeeDeskStartSessionRequest,
): Promise<EmployeeDeskSessionStarted> {
  return client.post(
    `/employee-desk/${encodeURIComponent(employeeId)}/sessions`,
    body,
  );
}

/**
 * 我的该员工会话历史（GET /api/employee-desk/:employeeId/sessions）。
 * 不要求当前仍有 grant：自己的历史仍可读；员工不存在 → 404 `EMPLOYEE_NOT_FOUND`。
 */
export function fetchEmployeeSessions(
  employeeId: string,
  params?: { page?: number; pageSize?: number },
): Promise<EmployeeDeskSessionList> {
  return client.get(
    `/employee-desk/${encodeURIComponent(employeeId)}/sessions`,
    { params },
  );
}

export const employeeDeskApi = {
  list: fetchEmployeeDesk,
  startSession: startEmployeeSession,
  listSessions: fetchEmployeeSessions,
};
