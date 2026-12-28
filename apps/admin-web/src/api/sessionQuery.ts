/**
 * Wave 57 跨会话消息全文检索与用户消息编辑分叉 API 客户端。
 *
 * 后端路由契约（`client` 的 baseURL 已含 `/api`，响应拦截器已拆 `{ code, data }` 信封）：
 * - `GET  /agent/session-query/search?q=...&role=...&tool=...&from=...&to=...&cursor=...&limit=...`
 * - `POST /agent/session-query/sessions/:id/sync`
 * - `POST /agent/plan-crew/sessions/:sessionId/edit-fork`
 *
 * 类型策略：本文件禁止任何顶层 `interface` / `type X = ...` 声明，所有类型定义均
 * 集中于 `src/components/workbench/sessionQueryTypes.ts` 并经由 `export type`
 * 重导出，确保 `check-web-type-drift` 零新增漂移。
 */
import { client } from './client';
import {
  EDIT_FORK_MAX_CONTENT_CHARS,
  EDIT_FORK_MAX_TITLE_CHARS,
  SESSION_QUERY_DEFAULT_LIMIT,
  SESSION_QUERY_MAX_LIMIT,
  SESSION_QUERY_MAX_QUERY_CHARS,
  SESSION_QUERY_MAX_TOOL_NAME_CHARS,
  SESSION_QUERY_ROLES,
  type CrossSessionSearchModalProps,
  type EditForkBranchOrigin,
  type EditForkSessionRequest,
  type EditForkSessionResponse,
  type InlineUserMessageEditorProps,
  type SessionQueryItem,
  type SessionQueryRequestOptions,
  type SessionQueryResult,
  type SessionQueryRoleFilter,
  type SessionQuerySearchParams,
  type SessionQueryStepRole,
  type SessionQuerySyncResult,
  type SnippetSegment,
} from '../components/workbench/sessionQueryTypes';

export type {
  CrossSessionSearchModalProps,
  EditForkBranchOrigin,
  EditForkSessionRequest,
  EditForkSessionResponse,
  InlineUserMessageEditorProps,
  SessionQueryItem,
  SessionQueryRequestOptions,
  SessionQueryResult,
  SessionQueryRoleFilter,
  SessionQuerySearchParams,
  SessionQueryStepRole,
  SessionQuerySyncResult,
  SnippetSegment,
};

const VALID_STEP_ROLES = new Set<string>(SESSION_QUERY_ROLES);

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function asNonNegativeInt(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (Number.isFinite(num)) {
    return Math.max(0, Math.trunc(num));
  }
  return fallback;
}

function normalizeIsoTimestamp(value: unknown): string {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : '';
  }
  if (typeof value === 'string') {
    return value;
  }
  return '';
}

function normalizeLimit(raw: number | null | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return SESSION_QUERY_DEFAULT_LIMIT;
  }
  const int = Math.floor(raw);
  if (int <= 0) return SESSION_QUERY_DEFAULT_LIMIT;
  return Math.min(int, SESSION_QUERY_MAX_LIMIT);
}

function normalizeSearchItem(raw: unknown): SessionQueryItem | null {
  const rec = asRecord(raw);
  const sessionId = asString(rec.sessionId).trim();
  if (!sessionId) return null;
  return {
    sessionId,
    seq: asNonNegativeInt(rec.seq, 0),
    role: asString(rec.role, 'assistant'),
    toolName: asNullableString(rec.toolName),
    snippet: asString(rec.snippet, ''),
    createdAt: normalizeIsoTimestamp(rec.createdAt),
  };
}

function normalizeSearchResult(raw: unknown): SessionQueryResult {
  const rec = asRecord(raw);
  const rawItems = Array.isArray(rec.items) ? rec.items : [];
  const items: SessionQueryItem[] = [];
  for (const entry of rawItems) {
    const normalized = normalizeSearchItem(entry);
    if (normalized) items.push(normalized);
  }
  const nextCursor = asNullableString(rec.nextCursor);
  const result: SessionQueryResult = { items, nextCursor };
  if (rec.total !== undefined && rec.total !== null) {
    const parsedTotal = Number(rec.total);
    if (Number.isFinite(parsedTotal) && parsedTotal >= 0) {
      result.total = Math.trunc(parsedTotal);
    }
  }
  return result;
}

function normalizeSyncResult(raw: unknown, fallbackSessionId: string): SessionQuerySyncResult {
  const rec = asRecord(raw);
  return {
    sessionId: asString(rec.sessionId, fallbackSessionId),
    indexed: asNonNegativeInt(rec.indexed, 0),
    skipped: asNonNegativeInt(rec.skipped, 0),
  };
}

function normalizeEditForkResponse(
  raw: unknown,
  fallbackParentId: string,
  fallbackStepSeq: number,
): EditForkSessionResponse {
  const rec = asRecord(raw);
  const forkedSessionId = asString(rec.forkedSessionId).trim();
  if (!forkedSessionId) {
    throw new Error('Edit-and-fork response is missing forkedSessionId');
  }
  const parentSessionId = asString(rec.parentSessionId, fallbackParentId).trim() || fallbackParentId;
  const forkedAtStepSeq = asNonNegativeInt(rec.forkedAtStepSeq, fallbackStepSeq) || fallbackStepSeq;
  const siblingIndex = Math.max(1, asNonNegativeInt(rec.siblingIndex, 1));
  const copiedStepsCount = asNonNegativeInt(rec.copiedStepsCount, 0);
  const appendedStepSeq = Math.max(
    1,
    asNonNegativeInt(rec.appendedStepSeq, copiedStepsCount + 1),
  );
  const title = asString(rec.title, '');

  const originRec = asRecord(rec.branchOrigin);
  const branchOrigin: EditForkBranchOrigin = {
    parentSessionId: asString(originRec.parentSessionId, parentSessionId).trim() || parentSessionId,
    forkedAtStepSeq: asNonNegativeInt(originRec.forkedAtStepSeq, forkedAtStepSeq) || forkedAtStepSeq,
    siblingIndex: Math.max(1, asNonNegativeInt(originRec.siblingIndex, siblingIndex)),
  };

  return {
    forkedSessionId,
    parentSessionId,
    forkedAtStepSeq,
    siblingIndex,
    copiedStepsCount,
    appendedStepSeq,
    title,
    branchOrigin,
  };
}

function buildRequestConfig(
  options?: SessionQueryRequestOptions,
): { signal?: AbortSignal; skipGlobalToast?: boolean } | undefined {
  if (!options) return undefined;
  const cfg: { signal?: AbortSignal; skipGlobalToast?: boolean } = {};
  if (options.signal) cfg.signal = options.signal;
  if (options.skipGlobalToast) cfg.skipGlobalToast = true;
  return Object.keys(cfg).length > 0 ? cfg : undefined;
}

/**
 * `GET /api/agent/session-query/search` — 跨会话消息全文检索。
 * 支持关键词、消息角色、工具名、时间范围与键集游标分页。
 */
export async function searchSessionMessages(
  params: SessionQuerySearchParams,
  options?: SessionQueryRequestOptions,
): Promise<SessionQueryResult> {
  const q = params.q.trim().slice(0, SESSION_QUERY_MAX_QUERY_CHARS);
  const queryParams: Record<string, string | number> = {
    q,
    limit: normalizeLimit(params.limit),
  };

  if (params.role && params.role !== 'all' && VALID_STEP_ROLES.has(params.role)) {
    queryParams.role = params.role;
  }

  const tool = typeof params.tool === 'string'
    ? params.tool.trim().slice(0, SESSION_QUERY_MAX_TOOL_NAME_CHARS)
    : '';
  if (tool) {
    queryParams.tool = tool;
  }

  const from = typeof params.from === 'string' ? params.from.trim() : '';
  if (from) {
    queryParams.from = from;
  }

  const to = typeof params.to === 'string' ? params.to.trim() : '';
  if (to) {
    queryParams.to = to;
  }

  const cursor = typeof params.cursor === 'string' ? params.cursor.trim() : '';
  if (cursor) {
    queryParams.cursor = cursor;
  }

  const requestConfig = {
    ...(buildRequestConfig(options) ?? {}),
    params: queryParams,
  };
  const raw = await client.get<SessionQueryResult>('/agent/session-query/search', requestConfig);
  return normalizeSearchResult(raw);
}

/**
 * `POST /api/agent/session-query/sessions/:id/sync` — 幂等重建单会话检索文档。
 */
export async function syncSessionSearchIndex(
  sessionId: string,
  options?: SessionQueryRequestOptions,
): Promise<SessionQuerySyncResult> {
  const trimmedId = sessionId.trim();
  const path = `/agent/session-query/sessions/${encodeURIComponent(trimmedId)}/sync`;
  const config = buildRequestConfig(options);
  const raw = config
    ? await client.post<SessionQuerySyncResult>(path, undefined, config)
    : await client.post<SessionQuerySyncResult>(path);
  return normalizeSyncResult(raw, trimmedId);
}

/**
 * `POST /api/agent/plan-crew/sessions/:sessionId/edit-fork` — 编辑历史用户消息并创建新分支会话。
 * 严格遵循后端白名单契约（`forbidNonWhitelisted: true`），绝不附带未声明字段。
 */
export async function editAndForkSession(
  sessionId: string,
  request: EditForkSessionRequest,
  options?: SessionQueryRequestOptions,
): Promise<EditForkSessionResponse> {
  const trimmedId = sessionId.trim();
  const editStepSeq = Math.trunc(request.editStepSeq);
  const editedContent = request.editedContent.trim();

  if (!trimmedId) {
    throw new Error('sessionId is required');
  }
  if (!Number.isInteger(editStepSeq) || editStepSeq < 1) {
    throw new Error('editStepSeq must be a positive integer');
  }
  if (!editedContent) {
    throw new Error('editedContent cannot be empty');
  }
  if (editedContent.length > EDIT_FORK_MAX_CONTENT_CHARS) {
    throw new Error(`editedContent exceeds ${EDIT_FORK_MAX_CONTENT_CHARS} characters`);
  }

  const payload: EditForkSessionRequest = {
    editStepSeq,
    editedContent,
  };
  const trimmedTitle = typeof request.title === 'string' ? request.title.trim() : '';
  if (trimmedTitle) {
    payload.title = trimmedTitle.slice(0, EDIT_FORK_MAX_TITLE_CHARS);
  }

  const path = `/agent/plan-crew/sessions/${encodeURIComponent(trimmedId)}/edit-fork`;
  const config = buildRequestConfig(options);
  const raw = config
    ? await client.post<EditForkSessionResponse>(path, payload, config)
    : await client.post<EditForkSessionResponse>(path, payload);
  return normalizeEditForkResponse(raw, trimmedId, editStepSeq);
}

export const sessionQueryApi = {
  searchSessionMessages,
  syncSessionSearchIndex,
  editAndForkSession,
} as const;
