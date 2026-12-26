import { client } from './client';

/**
 * Wave 45（W45-4 / UI-33）：Agent 生命周期 Hooks 与项目工作区指令管理面 API 客户端。
 *
 * 对接后端：
 * - `AgentHooksController`（`/api/agent/hooks`、`/api/agent/hooks/test`、`/api/agent/hooks/runs`）
 * - `WorkspaceInstructionController`（`/api/agent/workspace-instructions`）
 */

export const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'UserPromptSubmit',
  'SessionStart',
  'Stop',
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export const HOOK_HANDLER_TYPES = ['command', 'webhook'] as const;
export type HookHandlerType = (typeof HOOK_HANDLER_TYPES)[number];

export const HOOK_ON_ERROR_POLICIES = ['allow', 'deny'] as const;
export type HookOnError = (typeof HOOK_ON_ERROR_POLICIES)[number];

export const HOOK_DECISIONS = ['allow', 'ask', 'deny'] as const;
export type HookDecision = (typeof HOOK_DECISIONS)[number];

export const HOOK_RUN_STATUSES = ['ok', 'timeout', 'error'] as const;
export type HookRunStatus = (typeof HOOK_RUN_STATUSES)[number];

export const HOOK_NAME_MAX_LENGTH = 200;
export const HOOK_MATCHER_MAX_LENGTH = 200;
export const HOOK_HANDLER_MAX_LENGTH = 8192;
export const HOOK_TIMEOUT_MS_DEFAULT = 5000;
export const HOOK_TIMEOUT_MS_MIN = 1;
export const HOOK_TIMEOUT_MS_MAX = 600_000;
export const HOOK_PRIORITY_MIN = -1_000_000;
export const HOOK_PRIORITY_MAX = 1_000_000;
export const HOOK_RUNS_LIMIT_DEFAULT = 50;
export const HOOK_RUNS_LIMIT_MAX = 200;

export interface AgentLifecycleHook {
  id: string;
  name: string;
  event: HookEvent;
  matcher: string | null;
  handlerType: HookHandlerType;
  handler: string;
  timeoutMs: number;
  onError: HookOnError;
  enabled: boolean;
  priority: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAgentHookPayload {
  name: string;
  event: HookEvent;
  matcher?: string | null;
  handlerType: HookHandlerType;
  handler: string;
  timeoutMs?: number;
  onError?: HookOnError;
  enabled?: boolean;
  priority?: number;
}

export type UpdateAgentHookPayload = Partial<CreateAgentHookPayload>;

export interface TestAgentHooksPayload {
  event: HookEvent;
  sessionId?: string;
  toolName?: string;
  input?: Record<string, unknown>;
  ctx?: Record<string, unknown>;
  hookId?: string;
}

export interface HookRunResultItem {
  hookId: string;
  hookName: string;
  event: HookEvent;
  decision: HookDecision;
  status: HookRunStatus;
  durationMs: number;
  error: string | null;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
}

export interface TestAgentHooksResponse {
  decision: HookDecision;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
  results: HookRunResultItem[];
}

export interface ListAgentHookRunsQuery {
  limit?: number;
  session?: string;
  hookId?: string;
  event?: HookEvent;
}

export interface AgentHookRunRecord {
  id: string;
  hookId: string;
  event: HookEvent;
  decision: HookDecision | null;
  status: HookRunStatus;
  durationMs: number;
  error: string | null;
  sessionId: string | null;
  createdAt: string;
}

export const WORKSPACE_INSTRUCTION_SCOPE_TYPES = ['user', 'project'] as const;
export type WorkspaceInstructionScopeType =
  (typeof WORKSPACE_INSTRUCTION_SCOPE_TYPES)[number];

export const WORKSPACE_INSTRUCTION_SCOPE_ID_MAX_LENGTH = 128;
export const WORKSPACE_INSTRUCTION_PATH_MAX_LENGTH = 512;
/** 后端默认总注入预算：64 KB UTF-8 字节。 */
export const WORKSPACE_INSTRUCTION_BUDGET_BYTES = 64 * 1024;

export interface WorkspaceInstructionDoc {
  id: string;
  scopeType: WorkspaceInstructionScopeType;
  scopeId: string;
  path: string;
  content: string;
  contentHash: string;
  enabled: boolean;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListWorkspaceInstructionsQuery {
  scopeType?: WorkspaceInstructionScopeType;
  scopeId?: string;
}

export interface UpsertWorkspaceInstructionPayload {
  scopeType: WorkspaceInstructionScopeType;
  scopeId: string;
  path: string;
  content: string;
  enabled?: boolean;
}

export interface RemoveWorkspaceInstructionResponse {
  id: string;
  removed: boolean;
}

/** Command handler 禁止的 shell 元字符与控制字符（与后端 `hook-executor.ts` 一致）。 */
// eslint-disable-next-line no-control-regex
export const HOOK_COMMAND_FORBIDDEN_CHARS_RE = /[;|&$`><\\'"(){}[\]*?!~#%^\x00-\x1f\x7f]/;

/** 校验 Hook matcher 正则语法（空串有效，表示匹配全部）。 */
export function validateHookMatcherRegex(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  try {
    new RegExp(trimmed);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** 校验 Webhook URL 基础形状（深度 SSRF / DNS 校验由后端执行器强制保障）。 */
export function isValidHookWebhookUrl(raw: string | null | undefined): boolean {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.hostname.length > 0 && /[a-zA-Z0-9]/.test(parsed.hostname);
  } catch {
    return false;
  }
}

/** 计算字符串的 UTF-8 字节数（对齐后端 `Buffer.byteLength(text, 'utf8')` 预算口径）。 */
export function utf8ByteLength(text: string): number {
  if (!text) return 0;
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return unescape(encodeURIComponent(text)).length;
}

/** 将字节数格式化为易读体积标签（B / KB）。 */
export function formatUtf8Bytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export const agentHooksApi = {
  list: (signal?: AbortSignal) =>
    signal
      ? client.get<AgentLifecycleHook[]>('/agent/hooks', { signal })
      : client.get<AgentLifecycleHook[]>('/agent/hooks'),

  create: (data: CreateAgentHookPayload) =>
    client.post<AgentLifecycleHook>('/agent/hooks', data),

  update: (id: string, data: UpdateAgentHookPayload) =>
    client.patch<AgentLifecycleHook>(`/agent/hooks/${encodeURIComponent(id)}`, data),

  remove: (id: string) =>
    client.delete<AgentLifecycleHook>(`/agent/hooks/${encodeURIComponent(id)}`),

  test: (data: TestAgentHooksPayload) =>
    client.post<TestAgentHooksResponse>('/agent/hooks/test', data),

  listRuns: (query?: ListAgentHookRunsQuery, signal?: AbortSignal) => {
    const params: Record<string, string | number> = {};
    if (query?.limit !== undefined) params.limit = query.limit;
    if (query?.session?.trim()) params.session = query.session.trim();
    if (query?.hookId?.trim()) params.hookId = query.hookId.trim();
    if (query?.event) params.event = query.event;
    return client.get<AgentHookRunRecord[]>('/agent/hooks/runs', {
      params,
      ...(signal ? { signal } : {}),
    });
  },
};

export const workspaceInstructionsApi = {
  list: (query?: ListWorkspaceInstructionsQuery, signal?: AbortSignal) => {
    const params: Record<string, string> = {};
    if (query?.scopeType) params.scopeType = query.scopeType;
    if (query?.scopeId?.trim()) params.scopeId = query.scopeId.trim();
    return client.get<WorkspaceInstructionDoc[]>('/agent/workspace-instructions', {
      params,
      ...(signal ? { signal } : {}),
    });
  },

  upsert: (data: UpsertWorkspaceInstructionPayload) =>
    client.put<WorkspaceInstructionDoc>('/agent/workspace-instructions', data),

  remove: (id: string) =>
    client.delete<RemoveWorkspaceInstructionResponse>(
      `/agent/workspace-instructions/${encodeURIComponent(id)}`,
    ),
};
