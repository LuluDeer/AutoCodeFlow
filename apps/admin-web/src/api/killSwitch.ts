import { client } from './client';

/**
 * Agent 全局 / 项目级紧急停机闸（Kill-Switch）API 封装（对接 W45-1 `KillSwitchController`）。
 *
 * `client` 的 `baseURL` 已包含 `/api`，本模块统一使用 `/agent/kill-switch` 相对路径。
 */

export const KILL_SWITCH_SCOPES = ['global', 'project'] as const;
export type KillSwitchScope = (typeof KILL_SWITCH_SCOPES)[number];

/** 停机 / 恢复原因最大长度（与后端 `@MaxLength(500)` 一致）。 */
export const KILL_SWITCH_REASON_MAX_LENGTH = 500;

/** 项目作用域标识最大长度（与后端 `@MaxLength(128)` 一致）。 */
export const KILL_SWITCH_SCOPE_ID_MAX_LENGTH = 128;

/** 顶栏静默轮询默认间隔（15s）。 */
export const KILL_SWITCH_DEFAULT_POLL_INTERVAL_MS = 15_000;

/** 跨组件即时同步停机闸态势的自定义事件名。 */
export const KILL_SWITCH_REFRESH_EVENT = 'acf:kill-switch-refresh';

/** axios 请求配置透传类型（支持 `signal`、`skipGlobalToast`、`skipRetry` 等）。 */
export type KillSwitchRequestConfig = Parameters<typeof client.get>[1];

/** 单个闸状态的对外视图（对应后端 `KillSwitchStateEntryDto`）。 */
export interface KillSwitchStateEntry {
  paused: boolean;
  reason: string;
  by: string;
  at: string;
}

/** 项目级闸状态（对应后端 `KillSwitchProjectStateDto`）。 */
export interface KillSwitchProjectState extends KillSwitchStateEntry {
  scopeId: string;
}

/** `GET /api/agent/kill-switch` 全量状态响应（对应后端 `KillSwitchStateDto`）。 */
export interface KillSwitchStateDto {
  global: KillSwitchStateEntry | null;
  projects: KillSwitchProjectState[];
}

/** `GET /api/agent/kill-switch/active` 生效摘要响应（对应后端 `KillSwitchActiveSnapshotDto`）。 */
export interface KillSwitchActiveSnapshotDto {
  anyActive: boolean;
  globalPaused: boolean;
  global: KillSwitchStateEntry | null;
  activeProjects: KillSwitchProjectState[];
  activeProjectCount: number;
  checkedAt: string;
}

/** `POST /api/agent/kill-switch` 请求体（对应后端 `SetKillSwitchDto`）。 */
export interface SetKillSwitchPayload {
  scope?: KillSwitchScope;
  scopeId?: string;
  paused: boolean;
  reason: string;
}

/** `POST /api/agent/kill-switch/resume` 请求体（对应后端 `ResumeKillSwitchDto`）。 */
export interface ResumeKillSwitchPayload {
  scope?: KillSwitchScope;
  scopeId?: string;
  reason: string;
}

function normalizeEntry(raw: unknown): KillSwitchStateEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Partial<KillSwitchStateEntry>;
  return {
    paused: record.paused === true,
    reason: typeof record.reason === 'string' ? record.reason : '',
    by: typeof record.by === 'string' ? record.by : '',
    at: typeof record.at === 'string' ? record.at : '',
  };
}

function normalizeProjectEntry(raw: unknown): KillSwitchProjectState | null {
  const base = normalizeEntry(raw);
  if (!base || !raw || typeof raw !== 'object') return null;
  const record = raw as Partial<KillSwitchProjectState>;
  const scopeId = typeof record.scopeId === 'string' ? record.scopeId.trim() : '';
  if (!scopeId) return null;
  return {
    ...base,
    scopeId,
  };
}

/** 归一化全量停机闸状态，确保数组与字段形态稳定。 */
export function normalizeKillSwitchState(raw: unknown): KillSwitchStateDto {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Partial<KillSwitchStateDto>;
  const projects = Array.isArray(record.projects)
    ? record.projects
        .map((item) => normalizeProjectEntry(item))
        .filter((item): item is KillSwitchProjectState => item !== null)
    : [];
  projects.sort((a, b) => a.scopeId.localeCompare(b.scopeId));
  return {
    global: normalizeEntry(record.global),
    projects,
  };
}

/** 归一化生效拉闸快照，避免畸形响应影响顶栏稳定渲染。 */
export function normalizeActiveSnapshot(raw: unknown): KillSwitchActiveSnapshotDto {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Partial<KillSwitchActiveSnapshotDto>;
  const globalEntry = normalizeEntry(record.global);
  const globalPaused =
    typeof record.globalPaused === 'boolean'
      ? record.globalPaused
      : globalEntry?.paused === true;
  const activeProjects = Array.isArray(record.activeProjects)
    ? record.activeProjects
        .map((item) => normalizeProjectEntry(item))
        .filter((item): item is KillSwitchProjectState => item !== null && item.paused)
    : [];
  activeProjects.sort((a, b) => a.scopeId.localeCompare(b.scopeId));
  const activeProjectCount =
    typeof record.activeProjectCount === 'number' && Number.isFinite(record.activeProjectCount)
      ? Math.max(0, record.activeProjectCount)
      : activeProjects.length;
  const anyActive =
    typeof record.anyActive === 'boolean'
      ? record.anyActive
      : globalPaused || activeProjectCount > 0;
  return {
    anyActive,
    globalPaused,
    global: globalPaused ? globalEntry : null,
    activeProjects,
    activeProjectCount,
    checkedAt:
      typeof record.checkedAt === 'string' && record.checkedAt
        ? record.checkedAt
        : new Date().toISOString(),
  };
}

/**
 * 从写接口返回的 `KillSwitchStateDto` 直接派生顶栏快照，
 * 避免拉闸 / 恢复成功后还要等下一轮轮询或额外多打一次 `/active` 请求。
 */
export function deriveActiveSnapshotFromState(
  state: KillSwitchStateDto,
  checkedAt: string = new Date().toISOString(),
): KillSwitchActiveSnapshotDto {
  const globalPaused = state.global?.paused === true;
  const activeProjects = state.projects
    .filter((item) => item.paused)
    .sort((a, b) => a.scopeId.localeCompare(b.scopeId));
  const activeProjectCount = activeProjects.length;
  return {
    anyActive: globalPaused || activeProjectCount > 0,
    globalPaused,
    global: globalPaused ? state.global : null,
    activeProjects,
    activeProjectCount,
    checkedAt,
  };
}

/** 通知同页所有停机闸组件立即刷新态势。 */
export function dispatchKillSwitchRefresh(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(KILL_SWITCH_REFRESH_EVENT));
}

function buildScopePayload(
  scope?: KillSwitchScope,
  scopeId?: string,
): { scope: KillSwitchScope; scopeId?: string } {
  const trimmedId = typeof scopeId === 'string' ? scopeId.trim() : '';
  const resolvedScope: KillSwitchScope = scope ?? (trimmedId ? 'project' : 'global');
  if (resolvedScope === 'global') {
    // 后端 normalizeInput 约定：scope=global 不接受 scopeId，必须省略。
    return { scope: 'global' };
  }
  return {
    scope: 'project',
    ...(trimmedId ? { scopeId: trimmedId } : {}),
  };
}

/** `GET /api/agent/kill-switch/active`：读取当前生效的停机闸摘要（所有登录用户可读）。 */
export async function getKillSwitchActiveSnapshot(
  config?: KillSwitchRequestConfig,
): Promise<KillSwitchActiveSnapshotDto> {
  const res = await client.get<KillSwitchActiveSnapshotDto>('/agent/kill-switch/active', config);
  return normalizeActiveSnapshot(res);
}

/** `GET /api/agent/kill-switch`：读取全量停机闸状态（含已恢复记录，所有登录用户可读）。 */
export async function getKillSwitchState(
  config?: KillSwitchRequestConfig,
): Promise<KillSwitchStateDto> {
  const res = await client.get<KillSwitchStateDto>('/agent/kill-switch', config);
  return normalizeKillSwitchState(res);
}

/** `POST /api/agent/kill-switch`：设置停机闸（拉闸或恢复，仅管理员）。 */
export async function setKillSwitch(
  payload: SetKillSwitchPayload,
  config?: KillSwitchRequestConfig,
): Promise<KillSwitchStateDto> {
  const body = {
    ...buildScopePayload(payload.scope, payload.scopeId),
    paused: payload.paused,
    reason: payload.reason.trim(),
  };
  const res = await client.post<KillSwitchStateDto>('/agent/kill-switch', body, config);
  return normalizeKillSwitchState(res);
}

/** `POST /api/agent/kill-switch/resume`：恢复指定作用域运行（仅管理员）。 */
export async function resumeKillSwitch(
  payload: ResumeKillSwitchPayload,
  config?: KillSwitchRequestConfig,
): Promise<KillSwitchStateDto> {
  const body = {
    ...buildScopePayload(payload.scope, payload.scopeId),
    reason: payload.reason.trim(),
  };
  const res = await client.post<KillSwitchStateDto>('/agent/kill-switch/resume', body, config);
  return normalizeKillSwitchState(res);
}

export const killSwitchApi = {
  getActiveSnapshot: getKillSwitchActiveSnapshot,
  getState: getKillSwitchState,
  setSwitch: setKillSwitch,
  resume: resumeKillSwitch,
};
