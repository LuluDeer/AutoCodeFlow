import type { components, operations } from '../types/generated/api-types';
import { client } from './client';
import {
  parsePageResponse,
  type PageEnvelope,
} from './pagination';
import type {
  EmployeeAppointmentList,
  EmployeeReactivateResult,
} from '../pages/employee-detail/lifecycle-types';

/**
 * 数字员工（无人值守数字员工 MVP，Phase 0）前端契约。
 *
 * 后端来源：admin-api/src/modules/employee。client 的 baseURL 已含 /api，这里只写相对路径。
 *
 * 字段口径：读模型一律从生成的 OpenAPI 合同派生（ARCH-23 单事实源），不再手抄
 * 一份镜像——手写副本会在后端增字段时静默漏读（WEB-TYPE-FIELD-DRIFT 的历史
 * 欠账正是这种形态）。后端 DTO 走 camelCase；DB 列名（snake_case）不出现在本层。
 */

// ─── §6.1 类型：components['schemas'][…] 合同派生 ─────────────────────────────

/** 员工状态（EmployeeResponseDto.status；词表由服务端约束）。 */
export type EmployeeStatus = components['schemas']['EmployeeResponseDto']['status'];

/** 版本状态（EmployeeVersionResponseDto.status）。 */
export type EmployeeVersionStatus =
  components['schemas']['EmployeeVersionResponseDto']['status'];

/**
 * trigger_config 行：Phase 0 仅 cron 一种 kind（请求/响应同构，由 TriggerConfigDto 承载）。
 */
export type EmployeeTriggerConfig = components['schemas']['TriggerConfigDto'];

/** GET /api/employees/:id/versions 一行（版本化的人格与能力定义）。 */
export type EmployeeVersion =
  components['schemas']['EmployeeVersionResponseDto'];

/** GET /api/employees 列表行 / GET /api/employees/:id 详情（详情为列表行超集）。 */
export type Employee = components['schemas']['EmployeeDetailResponseDto'];

/** GET /api/employees/:id/reports 一行（员工基础响应，P3-A 直接下级）。 */
export type EmployeeSummary = components['schemas']['EmployeeResponseDto'];

/** GET /api/employees/org-tree 响应（扁平节点 + 根节点 id）。 */
export type EmployeeOrgTree = components['schemas']['EmployeeOrgTreeDto'];

/** GET /api/employees/org-tree 节点（含 directReportCount，P3-A）。 */
export type EmployeeOrgTreeNode = components['schemas']['EmployeeOrgTreeNodeDto'];

/** POST /api/employees 请求体。 */
export type CreateEmployeePayload = components['schemas']['CreateEmployeeDto'];

/** PATCH /api/employees/:id 请求体（改名 / 改岗位 / 换头像）。 */
export type UpdateEmployeePayload = components['schemas']['UpdateEmployeeDto'];

/** POST /api/employees/:id/versions 请求体（version 由后端自增 +1）。 */
export type CreateVersionPayload =
  components['schemas']['CreateEmployeeVersionDto'];

/** PATCH /api/employees/:id/versions/:vid 请求体（仅 draft 可改，后端守卫）。 */
export type UpdateVersionPayload =
  components['schemas']['UpdateEmployeeVersionDto'];

/** GET /api/employees/:id/grants 一行（员工 × 使用者授权，D-42 收窄模型）。 */
export type EmployeeGrant = components['schemas']['EmployeeGrantResponseDto'];

/** POST /api/employees/:id/grants 请求体。 */
export type CreateEmployeeGrantPayload =
  components['schemas']['CreateEmployeeGrantDto'];

/**
 * PATCH /api/employees/:id/grants/:grantId/quota 请求体。
 *
 * 语义（v2 §2.1 A-2）：省略 = 保持原值；`null` = 清除该规则；正整数 = 覆盖。
 * 类型直接派生自生成 schema，不写顶层手写镜像（web-type-drift 守卫）。
 */
export type UpdateEmployeeGrantQuotaPayload =
  components['schemas']['UpdateEmployeeGrantQuotaDto'];

/**
 * 批量发放员工授权（employee-grant-batch-v1 §2.2 B-1）：整批共同配额，或不传（不限）。
 * 请求/响应一律从生成 schema 派生，禁止顶层手写镜像（web-type-drift）。
 */
export type BatchCreateGrantsPayload =
  components['schemas']['BatchCreateEmployeeGrantDto'];
export type BatchCreateGrantsResponse =
  components['schemas']['BatchCreateEmployeeGrantResponseDto'];

/**
 * 批量撤销员工授权（employee-grant-lifecycle-v1 §2.2 B-1）。
 * `userIds` 1–200 去重；`reason` 只进审计、不落库（可选）。
 */
export type BatchRevokeGrantsPayload =
  components['schemas']['BatchRevokeEmployeeGrantDto'];
/** `revoked` / `skipped` + 两份 id 明细；无 active 行的用户进 skipped（幂等）。 */
export type BatchRevokeGrantsResponse =
  components['schemas']['BatchRevokeEmployeeGrantResponseDto'];

/**
 * 有效 active：DB status 仍为 active **且**未到期。
 *
 * 后端 `toEmployeeGrantDto` 已把「DB active 但 expiryAt 已过」算成 `expired`，
 * 这里再判一次是双保险：清扫/懒失效尚未跑到的窗口期、或旧响应缓存，都不能让
 * 行内「调整配额 / 撤销」入口重新露出来（契约 §2.2 B-3）。
 */
export function isGrantActive(
  grant: { status: string; expiryAt?: string | null },
  now: number = Date.now(),
): boolean {
  if (grant.status !== 'active') return false;
  if (!grant.expiryAt) return true;
  const expiry = Date.parse(grant.expiryAt);
  return Number.isNaN(expiry) ? true : expiry > now;
}

/**
 * 授权行的可读身份：username → email → `#userId`（契约 §2.2 B-2/B-3）。
 * 三处（桌面列、移动卡、批量撤销弹窗）共用同一回退，避免各写一份漂移。
 */
export function grantIdentity(grant: {
  username?: string | null;
  email?: string | null;
  userId?: number | null;
}): string {
  if (grant.username) return grant.username;
  if (grant.email) return grant.email;
  return grant.userId != null ? `#${grant.userId}` : '—';
}

/** GET /api/employees/:id/usage 响应（KPI + 决策分布 + 最近会话，切片 E）。 */
export type EmployeeUsage = components['schemas']['EmployeeUsageResponseDto'];

/** 最近会话行（使用情况列表）。 */
export type EmployeeUsageSession =
  components['schemas']['EmployeeUsageSessionItemDto'];

/** 决策分布（allow / ask / deny，缺项由后端补 0）。 */
export type EmployeeUsageDecisionCounts =
  components['schemas']['EmployeeUsageDecisionCountsDto'];

/** GET /api/employees/:id/triggers 一行（R351 定时计划只读视图）。 */
export type EmployeeTrigger = components['schemas']['EmployeeTriggerDto'];

/** GET /api/employees/:id/runs 一行（R351 员工运行会话）。 */
export type EmployeeRunItem = components['schemas']['EmployeeRunItemDto'];

/** GET /api/employees/:id/runs 分页响应（data / total / page / pageSize）。 */
export type EmployeeRunListResponse =
  components['schemas']['EmployeeRunListResponseDto'];

/**
 * POST /api/employees/:id/triggers/:triggerId/run-now 响应（R352）。
 * `ran` = 已建 `employee_run` 会话并入队；`skipped` = 员工/版本未发布，零副作用。
 */
export type EmployeeTriggerRunNowResponse =
  components['schemas']['EmployeeTriggerRunNowResponseDto'];

/**
 * GET /api/employees 查询参数视图模型。
 *
 * OpenAPI 把 query 参数内联在 operation.parameters（不生成 components schema）；
 * projectId / status 按 EmployeeResponseDto 同名字段口径派生，page/pageSize 为分页约定。
 */
export type EmployeeListParams = {
  projectId?: NonNullable<
    components['schemas']['EmployeeResponseDto']['projectId']
  >;
  status?: components['schemas']['EmployeeResponseDto']['status'];
  page?: number;
  pageSize?: number;
};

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

  /** GET /api/employees/:id/appointments：任免/异动时间线（effectiveAt 倒序）。 */
  listAppointments: (id: string, params?: { limit?: number }) =>
    client.get<EmployeeAppointmentList>(
      `/employees/${encodeURIComponent(id)}/appointments`,
      { params },
    ),

  /** POST /api/employees/:id/reactivate：归档员工条件复职（CAS archived→draft）。 */
  reactivate: (id: string) =>
    client.post<EmployeeReactivateResult>(
      `/employees/${encodeURIComponent(id)}/reactivate`,
    ),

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

  // ─── 员工定时运行可见性（R351，只读）───────────────────────────────────────

  /**
   * GET /api/employees/:id/triggers（ADMIN-only；无触发器返回空数组）。
   *
   * R351 默认只返回 enabled=true（默认行为不变）；R352 面板需显式传
   * `{ includeDisabled: true }` 才能看到已停用行并重新启用。
   */
  getEmployeeTriggers: (
    id: string,
    params: NonNullable<
      operations['EmployeeController_getTriggers']['parameters']['query']
    > = {},
  ) =>
    client.get<EmployeeTrigger[]>(
      `/employees/${encodeURIComponent(id)}/triggers`,
      { params },
    ),

  /**
   * POST /api/employees/:id/triggers/:triggerId/disable（ADMIN、200、幂等）。
   * 只置 `enabled=false`；`lastRunAt`/`nextRunAt` 保留展示，重新启用才重算。
   */
  disableEmployeeTrigger: (employeeId: string, triggerId: string) =>
    client.post<EmployeeTrigger>(
      `/employees/${encodeURIComponent(employeeId)}/triggers/${encodeURIComponent(triggerId)}/disable`,
    ),

  /**
   * POST /api/employees/:id/triggers/:triggerId/enable（ADMIN、200）。
   * 重新计算 `nextRunAt`；cron 无法解析 ⇒ 409 `EMPLOYEE_TRIGGER_INVALID_CRON`。
   */
  enableEmployeeTrigger: (employeeId: string, triggerId: string) =>
    client.post<EmployeeTrigger>(
      `/employees/${encodeURIComponent(employeeId)}/triggers/${encodeURIComponent(triggerId)}/enable`,
    ),

  /**
   * POST /api/employees/:id/triggers/:triggerId/run-now（ADMIN、201）。
   * 手动运行不是调度拍：不改 `nextRunAt`/`lastRunAt`；skipped 也写审计。
   */
  runEmployeeTriggerNow: (employeeId: string, triggerId: string) =>
    client.post<EmployeeTriggerRunNowResponse>(
      `/employees/${encodeURIComponent(employeeId)}/triggers/${encodeURIComponent(triggerId)}/run-now`,
    ),

  /** GET /api/employees/:id/runs?page&pageSize（ADMIN-only；默认 20 / 上限 100）。 */
  getEmployeeRuns: (
    id: string,
    params: NonNullable<
      operations['EmployeeController_getRuns']['parameters']['query']
    > = {},
  ) =>
    client.get<EmployeeRunListResponse>(
      `/employees/${encodeURIComponent(id)}/runs`,
      { params },
    ),

  // ─── 员工授权管理（Phase 1 切片 2，D-42 收窄模型）─────────────────────────
  // 后端 `employee-grant.controller` 三个端点全部 ADMIN-only；收窄校验由 DB 触发器
  // `employee_grant_narrowing_guard` 执行（越岗 → 400 EMPLOYEE_GRANT_INVALID）。

  /** GET /api/employees/:id/grants（新建在前）。 */
  listGrants: (employeeId: string) =>
    client.get<EmployeeGrant[]>(
      `/employees/${encodeURIComponent(employeeId)}/grants`,
    ),

  /** POST /api/employees/:id/grants。 */
  createGrant: (employeeId: string, data: CreateEmployeeGrantPayload) =>
    client.post<EmployeeGrant>(
      `/employees/${encodeURIComponent(employeeId)}/grants`,
      data,
    ),

  /**
   * POST /api/employees/:id/grants/batch（ADMIN-only，201）。
   * 返回 created / skipped / createdGrantIds / skippedUserIds；整批原子或全不成。
   */
  batchCreateGrants: (employeeId: string, data: BatchCreateGrantsPayload) =>
    client.post<BatchCreateGrantsResponse>(
      `/employees/${encodeURIComponent(employeeId)}/grants/batch`,
      data,
    ),

  /**
   * POST /api/employees/:id/grants/batch-revoke（ADMIN-only，201）。
   * 按 userIds 原子撤销同员工下指定用户的 active 行；无 active 行的用户进
   * skipped（幂等），任一 userId 不存在 ⇒ 400 VALIDATION_FAILED 零写入。
   */
  batchRevokeGrants: (employeeId: string, data: BatchRevokeGrantsPayload) =>
    client.post<BatchRevokeGrantsResponse>(
      `/employees/${encodeURIComponent(employeeId)}/grants/batch-revoke`,
      data,
    ),

  /** POST /api/employees/:id/grants/:grantId/revoke（条件写，仅 active 可撤销）。 */
  revokeGrant: (employeeId: string, grantId: string) =>
    client.post<EmployeeGrant>(
      `/employees/${encodeURIComponent(employeeId)}/grants/${encodeURIComponent(grantId)}/revoke`,
    ),

  /**
   * PATCH /api/employees/:id/grants/:grantId/quota（v2 调整配额）。
   * 请求体三键均可选：省略=不变 / null=清规则 / 正整数=覆盖；至少一键存在。
   * 成功后返回合并后的授权行（响应 quota 只带有值键）。
   */
  updateEmployeeGrantQuota: (
    employeeId: string,
    grantId: string,
    data: UpdateEmployeeGrantQuotaPayload,
  ) =>
    client.patch<EmployeeGrant>(
      `/employees/${encodeURIComponent(employeeId)}/grants/${encodeURIComponent(grantId)}/quota`,
      data,
    ),
};

/**
 * GET /api/employees/org-tree（P3-A 只读组织树）。
 *
 * 响应为扁平节点 + roots（服务端按 `grade DESC, name ASC, id ASC` 稳定排序），
 * 树形结构由消费方按 `managerId` 自行组装，不在 API 层再造一份投影。
 */
export function getEmployeeOrgTree(signal?: AbortSignal): Promise<EmployeeOrgTree> {
  return client.get<EmployeeOrgTree>(
    '/employees/org-tree',
    signal ? { signal } : undefined,
  );
}

/**
 * GET /api/employees/:id/reports（P3-A 直接下级列表）。
 * 按 `grade DESC, name ASC` 排序；员工不存在时后端 404 `EMPLOYEE_NOT_FOUND`。
 */
export function getEmployeeReports(
  employeeId: string,
  signal?: AbortSignal,
): Promise<EmployeeSummary[]> {
  return client.get<EmployeeSummary[]>(
    `/employees/${encodeURIComponent(employeeId)}/reports`,
    signal ? { signal } : undefined,
  );
}

/**
 * GET /api/employees/:id/usage：员工使用情况（会话数 / 使用人数 / 最近活跃时间 /
 * 决策分布 / 最近 N 条会话）。响应类型从生成 schema 派生，不手写镜像。
 * 切片 C：`from`/`to` 时间窗过滤（缺省近 30 天，服务端归一化后回显）。
 */
export async function fetchEmployeeUsage(
  employeeId: string,
  opts: { limit?: number; from?: string; to?: string } = {},
  signal?: AbortSignal,
): Promise<EmployeeUsage> {
  const params: Record<string, string | number> = {};
  if (opts.limit !== undefined) params.limit = opts.limit;
  if (opts.from) params.from = opts.from;
  if (opts.to) params.to = opts.to;
  return client.get<EmployeeUsage>(
    `/employees/${encodeURIComponent(employeeId)}/usage`,
    { params: Object.keys(params).length > 0 ? params : undefined, signal },
  );
}

/**
 * 读响应头。共享 `client` 的响应拦截器把 `AxiosResponse` 拆成 `data`，
 * 头只在 per-request `transformResponse` 里还能看到（与 agent 导出同源）。
 */
function readResponseHeader(
  headers: unknown,
  name: string,
): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const rec = headers as Record<string, unknown> & {
    get?: (n: string) => unknown;
  };
  const value = typeof rec.get === 'function' ? rec.get(name) : rec[name];
  return typeof value === 'string' && value ? value : undefined;
}

/**
 * GET /api/employees/:id/usage/export：导出当前时间窗下的会话 CSV（blob 下载，
 * 浏览器承接，不跳页不改 URL）。截断信号走 `X-Result-Truncated` / `X-Result-Limit`；
 * 旧后端 / 反代吞头时回落 `false`/`null`，不误报截断。
 */
export async function downloadEmployeeUsageCsv(
  employeeId: string,
  opts: { from?: string; to?: string } = {},
): Promise<{ truncated: boolean; limit: number | null }> {
  const query: Record<string, string> = {};
  if (opts.from) query.from = opts.from;
  if (opts.to) query.to = opts.to;
  const qs = new URLSearchParams(query).toString();
  let truncatedHeader: string | undefined;
  let limitHeader: string | undefined;
  return client
    .get<Blob>(
      `/employees/${encodeURIComponent(employeeId)}/usage/export${qs ? `?${qs}` : ''}`,
      {
        responseType: 'blob',
        transformResponse: [
          (data: unknown, headers: unknown) => {
            truncatedHeader = readResponseHeader(headers, 'x-result-truncated');
            limitHeader = readResponseHeader(headers, 'x-result-limit');
            return data;
          },
        ],
      },
    )
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `employee-usage-${employeeId}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      const parsed = limitHeader ? Number(limitHeader) : NaN;
      return {
        truncated: truncatedHeader === '1',
        limit: Number.isFinite(parsed) ? parsed : null,
      };
    });
}
