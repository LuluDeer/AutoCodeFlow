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

/**
 * GET /api/employee-desk 列表行：我的可用员工（已发布 + 有效授权 + 有效能力交集非空）。
 * R353：行 DTO 增加必填 `favorite`（个人收藏偏好，不是授权）。
 */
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
 * GET /api/employee-desk/directory 一行：已发布员工 + 当前用户视角的授权状态。
 * `grantState` 只会是 granted（已开通）/ pending（待审批）/ none（可申请）；
 * `pendingRequestId` 仅 pending 时有值。目录不返回任何他人的 grant/申请信息。
 */
export type EmployeeDirectoryItemDto =
  components['schemas']['EmployeeDirectoryItemDto'];

/** GET /api/employee-desk/directory 响应信封：`{ data, total, page, pageSize }`。 */
export type EmployeeDirectoryListDto =
  components['schemas']['EmployeeDirectoryListDto'];

/** PUT/DELETE /api/employee-desk/:employeeId/favorite 回执：`{ employeeId, favorite }`。 */
export type EmployeeFavoriteResponseDto =
  components['schemas']['EmployeeFavoriteResponseDto'];

/** POST /api/employee-desk/:employeeId/access-requests 请求体（reason 可选，≤500）。 */
export type EmployeeGrantRequestCreateDto =
  components['schemas']['EmployeeGrantRequestCreateDto'];

/** POST /api/employee-desk/:employeeId/access-requests 201 回执。 */
export type EmployeeGrantRequestResponseDto =
  components['schemas']['EmployeeGrantRequestResponseDto'];

/** GET /api/employee-desk/access-requests 一行：当前用户本人的申请（含决定备注）。 */
export type EmployeeGrantRequestMineItemDto =
  components['schemas']['EmployeeGrantRequestMineItemDto'];

/** GET /api/employee-desk/access-requests 响应信封。 */
export type EmployeeGrantRequestMineListDto =
  components['schemas']['EmployeeGrantRequestMineListDto'];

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

/**
 * 已发布员工目录（GET /api/employee-desk/directory）：默认 20/页、上限 100。
 * 与工位同一发布口径（员工已发布 + 当前版本 published）；只读，不泄露他人申请。
 * q 为员工姓名/岗位子串（服务端 trim；空串等价不过滤），分页与 total 按过滤后计算。
 */
export function fetchEmployeeDirectory(params?: {
  page?: number;
  pageSize?: number;
  q?: string;
}): Promise<EmployeeDirectoryListDto> {
  return client.get<EmployeeDirectoryListDto>('/employee-desk/directory', {
    params,
  });
}

/**
 * 申请开通员工（POST /api/employee-desk/:employeeId/access-requests）。
 * 服务端闸门：未发布 → EMPLOYEE_NOT_PUBLISHED；已有 active grant →
 * EMPLOYEE_GRANT_ALREADY_ACTIVE；已有 pending → EMPLOYEE_GRANT_REQUEST_PENDING。
 */
export function requestEmployeeGrant(
  employeeId: string,
  body: EmployeeGrantRequestCreateDto,
): Promise<EmployeeGrantRequestResponseDto> {
  return client.post<EmployeeGrantRequestResponseDto>(
    `/employee-desk/${encodeURIComponent(employeeId)}/access-requests`,
    body,
  );
}

/** 我的员工开通申请（GET /api/employee-desk/access-requests）：只含本人申请。 */
export function fetchMyGrantRequests(params?: {
  page?: number;
  pageSize?: number;
}): Promise<EmployeeGrantRequestMineListDto> {
  return client.get<EmployeeGrantRequestMineListDto>(
    '/employee-desk/access-requests',
    { params },
  );
}

/**
 * 撤回本人 pending 员工开通申请
 * （POST /api/employee-desk/access-requests/:requestId/cancel）。
 * body.reason 可选（≤200，trim 后为空不传）；服务端只允许 pending：
 * 不存在/非本人 404 `EMPLOYEE_GRANT_REQUEST_NOT_FOUND`，
 * 本人但非 pending 409 `EMPLOYEE_GRANT_REQUEST_NOT_PENDING`。
 */
export function cancelMyGrantRequest(
  requestId: string,
  body?: components['schemas']['EmployeeGrantRequestCancelDto'],
): Promise<components['schemas']['EmployeeGrantRequestCancelResponseDto']> {
  return client.post<components['schemas']['EmployeeGrantRequestCancelResponseDto']>(
    `/employee-desk/access-requests/${encodeURIComponent(requestId)}/cancel`,
    body,
  );
}

/**
 * 收藏员工（PUT /api/employee-desk/:employeeId/favorite，JWT）。
 * 幂等：已收藏时重复调用仍返回 `{ favorite: true }`；员工不存在 404
 * `EMPLOYEE_NOT_FOUND`、未发布 409 `EMPLOYEE_NOT_PUBLISHED`。
 * 收藏是个人偏好，不改变 grant / 申请语义（未授权员工也可在目录收藏）。
 */
export function favoriteEmployee(
  employeeId: string,
): Promise<EmployeeFavoriteResponseDto> {
  return client.put<EmployeeFavoriteResponseDto>(
    `/employee-desk/${encodeURIComponent(employeeId)}/favorite`,
  );
}

/** 取消收藏员工（DELETE 同路径）：幂等删除，返回 `{ favorite: false }`。 */
export function unfavoriteEmployee(
  employeeId: string,
): Promise<EmployeeFavoriteResponseDto> {
  return client.delete<EmployeeFavoriteResponseDto>(
    `/employee-desk/${encodeURIComponent(employeeId)}/favorite`,
  );
}

/* ── R358 工作事实看板 v1（契约 docs/plan/employee-task-board-v1.md §2.2）─────
 *
 * 工作事实 = 结构化实体快照（entity_type + entity_id + state JSON），**不是记忆**：
 * 走独立 `/task-board` 子资源，不读写 memory 域。读面要求该员工 active grant 或
 * ADMIN（无 grant 403 `EMPLOYEE_GRANT_MISSING`）。写面用 version 乐观锁防覆盖：
 * 省略 expectedVersion = 新建（已存在 ⇒ 409 `TASK_BOARD_ALREADY_EXISTS`）；
 * ≥1 = 条件更新（版本不符 ⇒ 409 `TASK_BOARD_VERSION_CONFLICT`，错误体顶层
 * `params.currentVersion` / `params.currentState` 供展示与刷新）。
 */

/** GET /api/employee-desk/:employeeId/task-board 一行工作事实。 */
export type EmployeeTaskBoardItemDto =
  components['schemas']['EmployeeTaskBoardItemDto'];

/** GET .../task-board 分页信封：`{ data, total, page, pageSize }`。 */
export type EmployeeTaskBoardListDto =
  components['schemas']['EmployeeTaskBoardListDto'];

/** PUT .../task-board/:entityType/:entityId 请求体（state 必填，expectedVersion 可选）。 */
export type EmployeeTaskBoardUpsertRequestDto =
  components['schemas']['EmployeeTaskBoardUpsertRequestDto'];

/**
 * 员工工作事实列表（GET /api/employee-desk/:employeeId/task-board）。
 * 排序由服务端固定 `updated_at DESC, id DESC`；默认 20/页、上限 100。
 */
export function listTaskBoard(
  employeeId: string,
  params?: { page?: number; pageSize?: number },
): Promise<EmployeeTaskBoardListDto> {
  return client.get<EmployeeTaskBoardListDto>(
    `/employee-desk/${encodeURIComponent(employeeId)}/task-board`,
    params ? { params } : undefined,
  );
}

/**
 * 单条工作事实（GET .../task-board/:entityType/:entityId）。
 * 不存在 404 `TASK_BOARD_NOT_FOUND`；无 grant 403 `EMPLOYEE_GRANT_MISSING`。
 */
export function getTaskBoardEntity(
  employeeId: string,
  entityType: string,
  entityId: string,
): Promise<EmployeeTaskBoardItemDto> {
  return client.get<EmployeeTaskBoardItemDto>(
    `/employee-desk/${encodeURIComponent(employeeId)}/task-board/`
      + `${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
  );
}

/**
 * 新建或更新一条工作事实（PUT .../task-board/:entityType/:entityId）。
 * body.expectedVersion 省略 = 新建（201，version=1）；带 ≥1 = 条件更新（200，
 * version+1），0 行命中 ⇒ 409 `TASK_BOARD_VERSION_CONFLICT`。
 */
export function upsertTaskBoard(
  employeeId: string,
  entityType: string,
  entityId: string,
  body: EmployeeTaskBoardUpsertRequestDto,
): Promise<EmployeeTaskBoardItemDto> {
  return client.put<EmployeeTaskBoardItemDto>(
    `/employee-desk/${encodeURIComponent(employeeId)}/task-board/`
      + `${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
    body,
  );
}

/* ── Phase 3 最小主动闭环（R38）：员工主动汇报 ─────────────────────────────
 *
 * 后端来源：admin-api/src/modules/employee/proactive/employee-proactive.controller.ts
 * （`@Controller("employee-proactive")`，全局前缀 /api）。
 *
 * 三个端点都是**当前登录用户视角**：静音开关按「员工 × 用户」一格，汇报记录只
 * 返回本人的行（抑制行也在内，便于回答「我为什么没收到」）。
 *
 * 类型口径：本切片的新 DTO 还没进 `components['schemas']`（openapi 导出由集成
 * 阶段统一重生成）。故此处用**函数内的匿名结构**承接返回体，不新增顶层手写类型
 * ——避免给「手写 API 类型只减不增」棘轮再加一条。生成物到位后应改成合同派生。
 */

/** 我的该员工静音开关（默认未表态 = 不静音）。 */
export function fetchProactiveMute(employeeId: string) {
  return client.get<{
    employeeId: string;
    muted: boolean;
    updatedAt: string | null;
  }>(`/employee-proactive/${encodeURIComponent(employeeId)}/mute`);
}

/** 设置静音开关（幂等）：true = 只落记录不推送。 */
export function setProactiveMute(employeeId: string, muted: boolean) {
  return client.put<{
    employeeId: string;
    muted: boolean;
    updatedAt: string | null;
  }>(`/employee-proactive/${encodeURIComponent(employeeId)}/mute`, { muted });
}

/** 我的该员工主动汇报记录（含被抑制的行；默认 20/页，上限 100）。 */
export function fetchProactiveReports(
  employeeId: string,
  params?: { page?: number; pageSize?: number },
) {
  return client.get<{
    data: Array<{
      id: string;
      signal: string;
      reportClass: string;
      subjectId: string | null;
      title: string;
      body: string;
      status: string;
      suppressReason: string | null;
      createdAt: string;
    }>;
    total: number;
    page: number;
    pageSize: number;
  }>(
    `/employee-proactive/${encodeURIComponent(employeeId)}/reports`,
    params ? { params } : undefined,
  );
}

export const employeeDeskApi = {
  list: fetchEmployeeDesk,
  startSession: startEmployeeSession,
  listSessions: fetchEmployeeSessions,
  directory: fetchEmployeeDirectory,
  requestGrant: requestEmployeeGrant,
  myGrantRequests: fetchMyGrantRequests,
  favorite: favoriteEmployee,
  unfavorite: unfavoriteEmployee,
  listTaskBoard,
  getTaskBoardEntity,
  upsertTaskBoard,
  fetchProactiveMute,
  setProactiveMute,
  fetchProactiveReports,
};
