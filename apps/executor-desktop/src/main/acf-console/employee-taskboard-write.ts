/**
 * C9（W26）员工任务板就地更新 —— 主进程写通道。
 *
 * 后端已交付 PUT `/api/employee-desk/:employeeId/task-board/:entityType/:entityId`
 * （`employee-desk.controller.ts` upsertTaskBoard）。请求体**只有两个字段**
 * （`EmployeeTaskBoardUpsertRequestDto`）：`state`（完整 JSON 快照，≤64 KiB）与
 * `expectedVersion`（≥1 时按 version 条件更新；省略/0 = 新建意图）。本通道
 * **只做更新**，不接受新建意图——界面上的行都来自既有列表，传 0 会把
 * 「行已存在」变成 409 `TASK_BOARD_ALREADY_EXISTS`，掩盖真实冲突。
 *
 * 纪律与 employee-desk.ts / employee-artifact-ipc.ts 一致：
 *  1. 入参白名单：`{employeeId, entityType, entityId, patch:{state, expectedVersion}}`，
 *     未知键一律拒绝且零请求，绝不做「任意对象透传」；
 *  2. 校验 UUID 形状、路径段长度/分隔符、state 必须是可序列化 JSON object
 *     且 ≤64 KiB（与后端 normalizeState 同口径），非法直接返回错误、零请求；
 *  3. 复用同一条 Bearer / 401 刷新单飞 / 错误脱敏通道（getActiveContext +
 *     acfFetch + getAcfFetchImpl），不新开登录态、不碰 token；
 *  4. **错误带 status**：`acfRequest` 会把 HTTP 状态码收敛掉，而本切片必须能
 *     区分 409 版本冲突（提示刷新、不静默覆盖）。故与 employee-artifact-ipc.ts
 *     的预览同款：直接走 acfFetch 拿 status，不新增请求实现、不改共享门面。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { getActiveContext, refreshAccessToken } from './auth';
import { acfFetch, sanitizeText } from './client';
import { getAcfFetchImpl } from './deps';
import type { AcfContext } from './types';

/** 字面量 channel（不提供通用 call 转发；与 preload 具名方法一一对应）。 */
export const EMPLOYEE_TASK_BOARD_UPSERT_CHANNEL = 'acfConsole:employeeTaskBoardUpsert';

/** 路由前缀（admin-api 全局前缀 `api` + controller `employee-desk`）。 */
const PATH_PREFIX = '/api/employee-desk';

/** 与后端 assertKey 同口径：entityType ≤64、entityId ≤128。 */
const MAX_ENTITY_TYPE = 64;
const MAX_ENTITY_ID = 128;
/** 与后端 normalizeState 同口径：序列化后 UTF-8 ≤64 KiB。 */
const MAX_STATE_BYTES = 64 * 1024;
/** expectedVersion 上界（后端 int 列）；下界 1（只更新，不新建）。 */
const MAX_VERSION = 2_147_483_647;

/** 与 ParseUuidShapePipe 的 isUuidShape 逐字一致：任意版本、8-4-4-4-12。 */
const UUID_SHAPE_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** patch 白名单（后端 DTO 实际字段；多一个都不收）。 */
const PATCH_KEYS = ['state', 'expectedVersion'] as const;

export interface EmployeeTaskBoardPatch {
  /** 完整 state 快照（调用侧已在既有 state 上合并，服务端整体覆盖 state）。 */
  state: Record<string, unknown>;
  /** 当前行版本（≥1）：条件更新，0 行即 409 版本冲突。 */
  expectedVersion: number;
}

export interface EmployeeTaskBoardUpsertValue {
  employeeId: string;
  entityType: string;
  entityId: string;
  patch: EmployeeTaskBoardPatch;
}

/**
 * 写通道回包：成功 `{ok:true,data}`；失败 `{ok:false,error,status?}`。
 * `status` 只在拿到真实 HTTP 码时出现（网络/超时为 undefined），preload 的
 * `AcfConsoleResult.status` 原样承接，渲染层据此判 409 冲突。
 */
export type EmployeeTaskBoardWriteResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string; status?: number };

export type EmployeeTaskBoardUpsertParse =
  | { ok: true; value: EmployeeTaskBoardUpsertValue }
  | { ok: false; error: string };

/** 所有副作用可注入：selftest 用假 fetch/假上下文，无 electron、无真网。 */
export interface EmployeeTaskBoardWriteDeps {
  getContext?: () => AcfContext | null;
  fetchImpl?: typeof fetch;
  refresh?: (ctx: AcfContext) => Promise<string | null>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function badParam(what: string): EmployeeTaskBoardUpsertParse {
  return { ok: false, error: `${what} 参数非法` };
}

/**
 * 路径段校验：非空、限长、不含 `..` / 分隔符 / 控制字符。
 *
 * 不做 trim——路径键是事实键，静默改写会让「同一条事实」变成两条。
 */
function pathKey(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  if (value === '' || value.length > max) return null;
  if (value.includes('..') || value.includes('/') || value.includes('\\')) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

/**
 * 入参白名单 + 形状校验（纯函数，零副作用、零请求）。
 *
 * 拒绝：非对象入参、非 UUID 形状 employeeId、entityType/entityId 超长或含
 * 分隔符、patch 含白名单外字段、state 非 JSON object / 不可序列化 / 超 64 KiB、
 * expectedVersion 缺失 / 非整数 / <1 / >int 上界。
 */
export function parseEmployeeTaskBoardUpsertInput(
  input: unknown,
): EmployeeTaskBoardUpsertParse {
  if (!isRecord(input)) return badParam('入参');

  const employeeId = typeof input.employeeId === 'string' ? input.employeeId.trim() : '';
  if (!UUID_SHAPE_RE.test(employeeId)) return badParam('employeeId');

  const entityType = pathKey(input.entityType, MAX_ENTITY_TYPE);
  if (!entityType) return badParam('entityType');

  const entityId = pathKey(input.entityId, MAX_ENTITY_ID);
  if (!entityId) return badParam('entityId');

  if (!isRecord(input.patch)) return badParam('patch');
  const patch = input.patch;
  const extraKey = Object.keys(patch).find(
    (key) => !(PATCH_KEYS as readonly string[]).includes(key),
  );
  if (extraKey !== undefined) return { ok: false, error: 'patch 含不支持的字段' };

  if (!isRecord(patch.state)) return badParam('patch.state');
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(patch.state);
  } catch {
    return badParam('patch.state');
  }
  if (serialized === undefined) return badParam('patch.state');
  if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) {
    return { ok: false, error: 'patch.state 超过 64 KiB 上限' };
  }

  const expectedVersion = patch.expectedVersion;
  if (
    typeof expectedVersion !== 'number' ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1 ||
    expectedVersion > MAX_VERSION
  ) {
    return badParam('patch.expectedVersion');
  }

  return {
    ok: true,
    value: { employeeId, entityType, entityId, patch: { state: patch.state, expectedVersion } },
  };
}

/** 已校验值 → 路由（动态段 encodeURIComponent，杜绝路径注入）。 */
export function employeeTaskBoardUpsertPath(value: EmployeeTaskBoardUpsertValue): string {
  return (
    `${PATH_PREFIX}/${value.employeeId}/task-board/` +
    `${encodeURIComponent(value.entityType)}/${encodeURIComponent(value.entityId)}`
  );
}

function errorDetail(err: unknown): string {
  return sanitizeText(err instanceof Error ? err.message : String(err));
}

/**
 * PUT 一条任务板事实（只更新既有行）。
 *
 * 失败语义：服务端错误文案原样透传（已脱敏），并带真实 HTTP status；
 * 401 走刷新单飞一次，仍失败按登录态失效返回（status 401）。不重试写请求、
 * 不降级成本地成功。
 */
export async function upsertEmployeeTaskBoard(
  input: unknown,
  deps: EmployeeTaskBoardWriteDeps = {},
): Promise<EmployeeTaskBoardWriteResult> {
  const parsed = parseEmployeeTaskBoardUpsertInput(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const ctx = (deps.getContext ?? getActiveContext)();
  if (!ctx) {
    return { ok: false, error: '尚未登录中台，请先到「连接中台」登录', status: 401 };
  }

  try {
    const res = await acfFetch<unknown>(ctx.baseUrl, employeeTaskBoardUpsertPath(parsed.value), {
      method: 'PUT',
      body: parsed.value.patch,
      token: ctx.accessToken,
      fetchImpl: deps.fetchImpl ?? getAcfFetchImpl(),
      onUnauthorized: () => (deps.refresh ?? refreshAccessToken)(ctx),
    });
    if (res.ok) return { ok: true, data: res.data ?? null };
    if (res.unauthorized) {
      return { ok: false, error: '登录态已失效，请重新登录后再试', status: 401 };
    }
    const status = res.status > 0 ? res.status : undefined;
    const detail =
      typeof res.error === 'string' && res.error.trim() !== ''
        ? res.error
        : `管理面请求失败（HTTP ${res.status}）`;
    return status === undefined
      ? { ok: false, error: detail }
      : { ok: false, error: detail, status };
  } catch (err: unknown) {
    return { ok: false, error: `任务板写入失败：${errorDetail(err) || '未知错误'}` };
  }
}

/**
 * 注册写通道（additive）。由 `ipc.ts` 在 `registerEmployeeIpcHandlers(...)`
 * 之后用**同一个** guarded ipcMain 调用；本函数不自建 ipcMain、不碰 token。
 */
export function registerEmployeeTaskBoardWriteIpcHandlers(acfIpc: GuardedIpcMain): void {
  acfIpc.handle(
    EMPLOYEE_TASK_BOARD_UPSERT_CHANNEL,
    async (_event: unknown, input: unknown) => upsertEmployeeTaskBoard(input),
  );
}
