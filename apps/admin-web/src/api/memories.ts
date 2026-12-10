/**
 * 数字员工私人记忆中心 v1 · 前端 API 客户端（切片 B）。
 *
 * 后端来源：admin-api/src/modules/memory。
 * client 的 baseURL 已含 `/api`，这里只写相对路径；响应拦截器已拆信封，
 * 返回值就是 data 本体（`MemoryPageDto` / `MemoryResponseDto`）。
 *
 * 类型一律从生成 OpenAPI 合同派生（ARCH-23 单事实源）：后端增字段时 tsc
 * 能直接看见，不维护手写镜像。
 */
import type { components } from '../types/generated/api-types';
import { client } from './client';

/** GET /api/employees/:id/memories 一行：当前用户的私人记忆。 */
export type MemoryResponseDto = components['schemas']['MemoryResponseDto'];

/** GET /api/employees/:id/memories 分页信封：`{ data, total, page, pageSize }`。 */
export type MemoryPageDto = components['schemas']['MemoryPageDto'];

/** POST /api/employees/:id/memories 请求体（ownerUserId 只能来自 JWT，绝不入 body）。 */
export type CreateMemoryDto = components['schemas']['CreateMemoryDto'];

/**
 * GET /api/employees/:id/memories 查询参数视图模型。
 *
 * OpenAPI 把 query 参数内联在 operation.parameters（不生成 components schema）；
 * page/pageSize 为分页约定，q 由后端 trim 后按字面量 ILIKE 搜索。
 * 参数类型内联在函数签名里，避免在 `api/*.ts` 新增手写顶层类型触发 type-drift 棘轮。
 */
export function listMemories(
  employeeId: string,
  params?: { q?: string; page?: number; pageSize?: number },
): Promise<MemoryPageDto> {
  return client.get<MemoryPageDto>(
    `/employees/${encodeURIComponent(employeeId)}/memories`,
    params ? { params } : undefined,
  );
}

/** POST /api/employees/:id/memories：写一条仅当前用户可见的私人记忆。 */
export function createMemory(
  employeeId: string,
  body: CreateMemoryDto,
): Promise<MemoryResponseDto> {
  return client.post<MemoryResponseDto>(
    `/employees/${encodeURIComponent(employeeId)}/memories`,
    body,
  );
}

/** DELETE /api/memories/:id：删除自己的私人记忆（非本人统一 404）。 */
export function deleteMemory(
  memoryId: string,
): Promise<{ id: string; deleted: boolean }> {
  return client.delete<{ id: string; deleted: boolean }>(
    `/memories/${encodeURIComponent(memoryId)}`,
  );
}
