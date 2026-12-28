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
import type {
  CreateExperienceBody,
  DeskMemoryList,
  ExperienceItem,
  ExperiencePage,
  UpdatePrivateMemoryBody,
} from '../components/workbench/memory-hub/types';
import { client } from './client';

/** GET /api/employees/:id/memories 一行：当前用户的私人记忆。 */
export type MemoryResponseDto = components['schemas']['MemoryResponseDto'];

/** GET /api/employees/:id/memories 分页信封：`{ data, total, page, pageSize }`。 */
export type MemoryPageDto = components['schemas']['MemoryPageDto'];

/** POST /api/employees/:id/memories 请求体（ownerUserId 只能来自 JWT，绝不入 body）。 */
export type CreateMemoryDto = components['schemas']['CreateMemoryDto'];

/** POST /api/employees/:id/memories/:memoryId/promote 请求体（reason ≤500）。 */
export type PromoteMemoryDto = components['schemas']['PromoteMemoryDto'];

/** 升格申请行（申请成功后返回，字段与后端 MemoryPromotionRequestResponseDto 同源）。 */
export type MemoryPromotionRequestDto =
  components['schemas']['MemoryPromotionRequestResponseDto'];

/** GET /api/employees/:id/memories/team 一行：`scope='team'` 的共享记忆。 */
export type TeamMemoryResponseDto =
  components['schemas']['TeamMemoryResponseDto'];

/** GET /api/employees/:id/memories/team 分页信封。 */
export type TeamMemoryPageDto = components['schemas']['TeamMemoryPageDto'];

/** GET /api/employees/:id/memory-promotions 一行：申请 + 申请人 + 记忆正文/敏感级。 */
export type MemoryPromotionItemDto =
  components['schemas']['MemoryPromotionItemDto'];

/** GET /api/employees/:id/memory-promotions 分页信封。 */
export type MemoryPromotionListDto =
  components['schemas']['MemoryPromotionListDto'];

/** 批准 / 拒绝共用请求体（decisionNote ≤500，可选）。 */
export type MemoryPromotionDecisionDto =
  components['schemas']['MemoryPromotionDecisionDto'];

/** POST /api/employees/:id/memory-promotions/:requestId/approve 响应。 */
export type MemoryPromotionApproveResponseDto =
  components['schemas']['MemoryPromotionApproveResponseDto'];

/** POST /api/employees/:id/memory-promotions/:requestId/reject 响应。 */
export type MemoryPromotionRejectResponseDto =
  components['schemas']['MemoryPromotionRejectResponseDto'];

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

/**
 * GET /api/employees/:id/memories/team：团队记忆只读列表。
 *
 * 可读面 = ADMIN 或拥有该员工 active 未过期 grant 的用户；无 grant 时后端
 * 403 `EMPLOYEE_GRANT_MISSING`，由调用方渲染「暂无权查看」空态。
 */
export function listTeamMemories(
  employeeId: string,
  params?: { page?: number; pageSize?: number },
): Promise<TeamMemoryPageDto> {
  return client.get<TeamMemoryPageDto>(
    `/employees/${encodeURIComponent(employeeId)}/memories/team`,
    params ? { params } : undefined,
  );
}

/**
 * GET /api/employees/:id/memories/role：岗位共享记忆只读列表。
 *
 * 可见面完全由后端决定（ADMIN 或拥有该员工 active 未过期 grant 的用户）；
 * 无权限时 403，前端据此渲染「无权查看」态，不按本地角色伪造数据。
 */
export function listRoleMemories(
  employeeId: string,
  params?: { q?: string; page?: number; pageSize?: number },
): Promise<MemoryPageDto> {
  return client.get<MemoryPageDto>(
    `/employees/${encodeURIComponent(employeeId)}/memories/role`,
    params ? { params } : undefined,
  );
}

/* ── R40-S3 · 四域聚合 / 私人记忆编辑 / 经验条目 ──────────────────────────── */

/**
 * GET /api/employee-desk/:employeeId/memories：当前用户视角的四域记忆聚合。
 * 后端按 scope 分组可见性（private=仅本人 / task=本人线程 / team+role=授权可见）；
 * 部分域对 USER 403 时由调用方兜底展示，不在本地伪造数据。
 */
export function listDeskMemories(
  employeeId: string,
  params?: { scope?: string; page?: number; pageSize?: number },
): Promise<DeskMemoryList> {
  return client.get<DeskMemoryList>(
    `/employee-desk/${encodeURIComponent(employeeId)}/memories`,
    params ? { params } : undefined,
  );
}

/** PATCH /api/memories/:id：修改本人私人记忆（非本人 / 非 private 后端统一 404）。 */
export function updatePrivateMemory(
  memoryId: string,
  body: UpdatePrivateMemoryBody,
): Promise<MemoryResponseDto> {
  return client.patch<MemoryResponseDto>(
    `/memories/${encodeURIComponent(memoryId)}`,
    body,
  );
}

/** GET /api/memory/experiences：经验条目分页检索（ADMIN 或 active grant）。 */
export function listExperiences(
  employeeId: string,
  params?: {
    q?: string;
    outcome?: string;
    tags?: string;
    page?: number;
    pageSize?: number;
  },
): Promise<ExperiencePage> {
  return client.get<ExperiencePage>(`/memory/experiences`, {
    params: { employeeId, ...params },
  });
}

/** POST /api/memory/experiences：手动沉淀一条经验条目（ADMIN 或 active grant）。 */
export function createExperience(
  employeeId: string,
  body: CreateExperienceBody,
): Promise<ExperienceItem> {
  return client.post<ExperienceItem>(`/memory/experiences`, {
    ...body,
    employeeId,
  });
}

/** POST /api/employees/:id/memories/:memoryId/promote：提交私人记忆升格申请。 */
export function requestMemoryPromotion(
  employeeId: string,
  memoryId: string,
  body: PromoteMemoryDto,
): Promise<MemoryPromotionRequestDto> {
  return client.post<MemoryPromotionRequestDto>(
    `/employees/${encodeURIComponent(employeeId)}/memories/${encodeURIComponent(memoryId)}/promote`,
    body,
  );
}

/** GET /api/employees/:id/memory-promotions：ADMIN 审批队列（可按状态过滤）。 */
export function listMemoryPromotions(
  employeeId: string,
  params?: {
    status?: 'pending' | 'approved' | 'rejected';
    page?: number;
    pageSize?: number;
  },
): Promise<MemoryPromotionListDto> {
  return client.get<MemoryPromotionListDto>(
    `/employees/${encodeURIComponent(employeeId)}/memory-promotions`,
    params ? { params } : undefined,
  );
}

/** POST /api/employees/:id/memory-promotions/:requestId/approve：批准并生成团队记忆。 */
export function approveMemoryPromotion(
  employeeId: string,
  requestId: string,
  body?: MemoryPromotionDecisionDto,
): Promise<MemoryPromotionApproveResponseDto> {
  return client.post<MemoryPromotionApproveResponseDto>(
    `/employees/${encodeURIComponent(employeeId)}/memory-promotions/${encodeURIComponent(requestId)}/approve`,
    body ?? {},
  );
}

/** POST /api/employees/:id/memory-promotions/:requestId/reject：拒绝申请（不生成团队记忆）。 */
export function rejectMemoryPromotion(
  employeeId: string,
  requestId: string,
  body?: MemoryPromotionDecisionDto,
): Promise<MemoryPromotionRejectResponseDto> {
  return client.post<MemoryPromotionRejectResponseDto>(
    `/employees/${encodeURIComponent(employeeId)}/memory-promotions/${encodeURIComponent(requestId)}/reject`,
    body ?? {},
  );
}
