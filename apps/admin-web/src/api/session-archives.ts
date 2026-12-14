/**
 * P1.5 会话归档读面 · admin-web API 客户端。
 *
 * 后端：admin-api/src/modules/employee/session-archive。client 的 baseURL
 * 已含 `/api`，响应拦截器已拆信封；返回值为 DTO 本体。
 * 类型一律从生成 OpenAPI 合同派生，不维护手写字段镜像。
 */
import type { components } from '../types/generated/api-types';
import { client } from './client';

/** GET /api/employee-session-archives 列表行 / GET /:id 详情。 */
export type EmployeeSessionArchiveDto =
  components['schemas']['EmployeeSessionArchiveDto'];

/** GET /api/employee-session-archives 分页信封。 */
export type EmployeeSessionArchiveListDto =
  components['schemas']['EmployeeSessionArchiveListDto'];

/**
 * GET /api/employee-session-archives?employeeId=&page=&pageSize=
 *
 * 可见面由后端决定（本人归档 / ADMIN 全量）；无权限时 403，
 * 前端只渲染「无权查看」态，不按本地角色伪造列表。
 */
export function listSessionArchives(
  params?: { employeeId?: string; page?: number; pageSize?: number },
): Promise<EmployeeSessionArchiveListDto> {
  return client.get<EmployeeSessionArchiveListDto>(
    '/employee-session-archives',
    params ? { params } : undefined,
  );
}

/** GET /api/employee-session-archives/:id：归档详情（抽屉全文）。 */
export function getSessionArchive(id: string): Promise<EmployeeSessionArchiveDto> {
  return client.get<EmployeeSessionArchiveDto>(
    `/employee-session-archives/${encodeURIComponent(id)}`,
  );
}
