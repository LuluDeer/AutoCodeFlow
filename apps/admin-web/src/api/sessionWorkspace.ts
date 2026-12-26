/**
 * 工作台实时会话画布与置顶产物 API 客户端（对接 `SessionWorkspaceController`）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 *  - `GET    /api/agent/sessions/:sessionId/workspace-items`
 *  - `POST   /api/agent/sessions/:sessionId/workspace-items`
 *  - `PATCH  /api/agent/sessions/:sessionId/workspace-items/reorder`
 *  - `GET    /api/agent/sessions/:sessionId/workspace-items/:itemId`
 *  - `PATCH  /api/agent/sessions/:sessionId/workspace-items/:itemId`
 *  - `DELETE /api/agent/sessions/:sessionId/workspace-items/:itemId`
 *  - `PATCH  /api/agent/sessions/:sessionId/workspace-items/:itemId/pin`
 *  - `POST   /api/agent/sessions/:sessionId/workspace-items/:itemId/restore/:version`
 *  - `GET    /api/agent/sessions/:sessionId/workspace-items/:itemId/diff`
 *  - `POST   /api/agent/sessions/:sessionId/workspace-items/:itemId/promote`
 *
 * 类型策略：契约类型单源定义在 `components/workbench/SessionWorkspaceCanvasDrawer.tsx`
 * 并经 `export type` 重导出，遵循 `check-web-type-drift` 守卫约束。
 */
import { client } from './client';
import type {
  ChecklistDocumentLine,
  ChecklistDocumentSummary,
  CreateSessionWorkspaceItemPayload,
  DeleteSessionWorkspaceItemResponse,
  DiffSessionWorkspaceItemOptions,
  ListSessionWorkspaceItemsParams,
  PinSessionWorkspaceItemOptions,
  PromoteSessionWorkspaceItemOptions,
  PromoteSessionWorkspaceItemPayload,
  RestoreSessionWorkspaceVersionOptions,
  SessionWorkspaceArtifactMetadata,
  SessionWorkspaceArtifactRevision,
  SessionWorkspaceArtifactType,
  SessionWorkspaceDiffHunk,
  SessionWorkspaceDiffLine,
  SessionWorkspaceDiffResponse,
  SessionWorkspaceDiffStats,
  SessionWorkspaceItemDetail,
  SessionWorkspaceItemListResponse,
  SessionWorkspaceItemView,
  SessionWorkspaceKbSensitivity,
  SessionWorkspaceKbVisibility,
  SessionWorkspacePromoteProvenance,
  SessionWorkspacePromoteResponse,
  SessionWorkspacePromoteTarget,
  SessionWorkspacePromotedAssetRecord,
  SessionWorkspaceRequestConfig,
  SessionWorkspaceVersionConflict,
  UpdateSessionWorkspaceItemPayload,
} from '../components/workbench/SessionWorkspaceCanvasDrawer';

export type {
  ChecklistDocumentLine,
  ChecklistDocumentSummary,
  CreateSessionWorkspaceItemPayload,
  DeleteSessionWorkspaceItemResponse,
  DiffSessionWorkspaceItemOptions,
  ListSessionWorkspaceItemsParams,
  PinSessionWorkspaceItemOptions,
  PromoteSessionWorkspaceItemOptions,
  PromoteSessionWorkspaceItemPayload,
  RestoreSessionWorkspaceVersionOptions,
  SessionWorkspaceArtifactMetadata,
  SessionWorkspaceArtifactRevision,
  SessionWorkspaceArtifactType,
  SessionWorkspaceDiffHunk,
  SessionWorkspaceDiffLine,
  SessionWorkspaceDiffResponse,
  SessionWorkspaceDiffStats,
  SessionWorkspaceItemDetail,
  SessionWorkspaceItemListResponse,
  SessionWorkspaceItemView,
  SessionWorkspaceKbSensitivity,
  SessionWorkspaceKbVisibility,
  SessionWorkspacePromoteProvenance,
  SessionWorkspacePromoteResponse,
  SessionWorkspacePromoteTarget,
  SessionWorkspacePromotedAssetRecord,
  SessionWorkspaceRequestConfig,
  SessionWorkspaceVersionConflict,
  UpdateSessionWorkspaceItemPayload,
};

/** 画布支持的产物类型元组（与后端 `SESSION_WORKSPACE_ARTIFACT_TYPES` 严格一致）。 */
export const SESSION_WORKSPACE_ARTIFACT_TYPES = [
  'markdown',
  'code',
  'json',
  'csv',
  'mermaid',
  'checklist',
  'html_preview',
] as const;

/** 支持的企业资产沉淀目标元组（与后端 `SESSION_WORKSPACE_PROMOTE_TARGETS` 严格一致）。 */
export const SESSION_WORKSPACE_PROMOTE_TARGETS = [
  'kb_doc',
  'sop_draft',
  'task_draft',
] as const;

/** 知识库文档可见范围（与后端 `KB_DOC_VISIBILITIES` 严格一致）。 */
export const SESSION_WORKSPACE_KB_VISIBILITIES = [
  'private',
  'project',
  'authenticated',
] as const;

/** 知识库文档敏感级（与后端 `KB_DOC_SENSITIVITIES` 严格一致）。 */
export const SESSION_WORKSPACE_KB_SENSITIVITIES = [
  'public',
  'internal',
  'confidential',
] as const;

/** 与后端 DTO 限额保持一致的约束常量。 */
export const SESSION_WORKSPACE_MAX_REVISIONS = 20;
export const SESSION_WORKSPACE_MAX_ITEMS_PER_SESSION = 100;
export const SESSION_WORKSPACE_MAX_CONTENT_LENGTH = 200_000;
export const SESSION_WORKSPACE_MAX_TITLE_LENGTH = 200;
export const SESSION_WORKSPACE_MAX_SUMMARY_LENGTH = 500;
export const SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH = 48;
export const SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH = 240;
export const SESSION_WORKSPACE_MAX_TAGS = 12;
export const SESSION_WORKSPACE_MAX_TAG_LENGTH = 32;

const CHECKLIST_LINE_RE = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s*)(.*)$/;
const HEADING_LINE_RE = /^\s{0,3}#{1,6}\s+(.+)$/;

function basePath(sessionId: string): string {
  return `/agent/sessions/${encodeURIComponent(sessionId)}/workspace-items`;
}

function itemPath(sessionId: string, itemId: string): string {
  return `${basePath(sessionId)}/${encodeURIComponent(itemId)}`;
}

function timestampOf(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** 与后端 `compareWorkspaceItems` 保持一致：置顶优先 → pinOrder 升序 → pinnedAt 倒序 → updatedAt 倒序。 */
export function compareSessionWorkspaceItems(
  a: SessionWorkspaceItemView,
  b: SessionWorkspaceItemView,
): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.pinOrder !== b.pinOrder) return a.pinOrder - b.pinOrder;
  if (a.pinned && b.pinned) {
    const pinDiff = timestampOf(b.pinnedAt) - timestampOf(a.pinnedAt);
    if (pinDiff !== 0) return pinDiff;
  }
  const updDiff = timestampOf(b.updatedAt) - timestampOf(a.updatedAt);
  if (updDiff !== 0) return updDiff;
  return a.id.localeCompare(b.id);
}

/** 识别乐观锁版本冲突错误（HTTP 409 / `SESSION_WORKSPACE_VERSION_CONFLICT`）。 */
export function parseWorkspaceVersionConflict(
  err: unknown,
): SessionWorkspaceVersionConflict | null {
  if (!err || typeof err !== 'object') return null;
  const root = err as {
    __status?: unknown;
    errorCode?: unknown;
    params?: Record<string, unknown>;
    response?: {
      status?: unknown;
      data?: {
        errorCode?: unknown;
        params?: Record<string, unknown>;
      };
    };
  };
  const data = root.response?.data ?? root;
  const status = root.__status ?? root.response?.status;
  const code = data?.errorCode;
  if (code !== 'SESSION_WORKSPACE_VERSION_CONFLICT' && status !== 409) {
    return null;
  }
  if (status === 409 && code && code !== 'SESSION_WORKSPACE_VERSION_CONFLICT') {
    return null;
  }
  const params = data?.params ?? {};
  const currentVersion =
    typeof params.currentVersion === 'number' && Number.isFinite(params.currentVersion)
      ? params.currentVersion
      : null;
  const expectedVersion =
    typeof params.expectedVersion === 'number' && Number.isFinite(params.expectedVersion)
      ? params.expectedVersion
      : null;
  return { currentVersion, expectedVersion };
}

/** 解析清单文档为逐行结构（与后端 `CHECKLIST_ITEM_RE` 语法完全对齐）。 */
export function parseChecklistDocument(content: string): ChecklistDocumentSummary {
  const rawLines = content ? content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n') : [];
  const lines: ChecklistDocumentLine[] = [];
  let totalItems = 0;
  let checkedItems = 0;

  rawLines.forEach((raw, lineIndex) => {
    const match = raw.match(CHECKLIST_LINE_RE);
    if (match) {
      const checked = match[2].toLowerCase() === 'x';
      const leadingSpaces = raw.match(/^\s*/)?.[0].replace(/\t/g, '  ').length ?? 0;
      const indent = Math.min(4, Math.floor(leadingSpaces / 2));
      totalItems += 1;
      if (checked) checkedItems += 1;
      lines.push({
        kind: 'item',
        lineIndex,
        checked,
        text: match[4].trim(),
        indent,
      });
      return;
    }

    const headingMatch = raw.match(HEADING_LINE_RE);
    if (headingMatch) {
      lines.push({
        kind: 'heading',
        lineIndex,
        checked: false,
        text: headingMatch[1].trim(),
        indent: 0,
      });
      return;
    }

    if (!raw.trim()) {
      lines.push({
        kind: 'blank',
        lineIndex,
        checked: false,
        text: '',
        indent: 0,
      });
      return;
    }

    lines.push({
      kind: 'text',
      lineIndex,
      checked: false,
      text: raw,
      indent: 0,
    });
  });

  return {
    lines,
    totalItems,
    checkedItems,
    uncheckedItems: totalItems - checkedItems,
  };
}

/** 切换清单指定行的 `[ ]` ↔ `[x]` 状态并保留原始换行风格与缩进。 */
export function toggleChecklistLine(content: string, lineIndex: number): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return content;
  const target = lines[lineIndex];
  const match = target.match(CHECKLIST_LINE_RE);
  if (!match) return content;
  const nextMark = match[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[lineIndex] = `${match[1]}${nextMark}${match[3]}${match[4]}`;
  return lines.join(eol);
}

/** 在清单末尾追加一条新的待办项。 */
export function appendChecklistLine(content: string, text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return content;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const newItem = `- [ ] ${trimmed}`;
  if (!content.trim()) return newItem;
  return content.endsWith('\n') || content.endsWith('\r')
    ? `${content}${newItem}`
    : `${content}${eol}${newItem}`;
}

function buildListQueryParams(
  params?: ListSessionWorkspaceItemsParams,
): Record<string, string | boolean> | undefined {
  if (!params) return undefined;
  const query: Record<string, string | boolean> = {};
  if (params.artifactType) query.artifactType = params.artifactType;
  if (typeof params.pinned === 'boolean') query.pinned = params.pinned;
  const tag = params.tag?.trim();
  if (tag) query.tag = tag;
  const search = params.search?.trim();
  if (search) query.search = search;
  if (typeof params.includeRevisions === 'boolean') {
    query.includeRevisions = params.includeRevisions;
  }
  return Object.keys(query).length > 0 ? query : undefined;
}

/** 1. 列出会话画布产物列表（置顶优先，支持按类型/置顶/标签/关键词过滤）。 */
export async function listSessionWorkspaceItems(
  sessionId: string,
  params?: ListSessionWorkspaceItemsParams,
  config?: SessionWorkspaceRequestConfig,
): Promise<SessionWorkspaceItemListResponse> {
  const res = await client.get<SessionWorkspaceItemListResponse>(basePath(sessionId), {
    ...config,
    params: buildListQueryParams(params),
  });
  const items = Array.isArray(res?.items) ? [...res.items].sort(compareSessionWorkspaceItems) : [];
  return {
    sessionId: typeof res?.sessionId === 'string' ? res.sessionId : sessionId,
    total: typeof res?.total === 'number' ? res.total : items.length,
    pinnedCount:
      typeof res?.pinnedCount === 'number'
        ? res.pinnedCount
        : items.filter((item) => item.pinned).length,
    items,
  };
}

/** 2. 在会话画布中创建新产物（初始 v1，并落首条不可变修订快照）。 */
export async function createSessionWorkspaceItem(
  sessionId: string,
  dto: CreateSessionWorkspaceItemPayload,
  config?: SessionWorkspaceRequestConfig,
): Promise<SessionWorkspaceItemDetail> {
  return client.post<SessionWorkspaceItemDetail>(basePath(sessionId), dto, config);
}

/** 3. 获取单个会话画布产物详情（包含完整不可变修订历史与沉淀血缘）。 */
export async function getSessionWorkspaceItem(
  sessionId: string,
  itemId: string,
  config?: SessionWorkspaceRequestConfig,
): Promise<SessionWorkspaceItemDetail> {
  return client.get<SessionWorkspaceItemDetail>(itemPath(sessionId, itemId), config);
}

/** 4. 更新会话画布产物（支持 `expectedVersion` 乐观锁；正文变更递增版本号）。 */
export async function updateSessionWorkspaceItem(
  sessionId: string,
  itemId: string,
  dto: UpdateSessionWorkspaceItemPayload,
  config?: SessionWorkspaceRequestConfig,
): Promise<SessionWorkspaceItemDetail> {
  return client.patch<SessionWorkspaceItemDetail>(itemPath(sessionId, itemId), dto, config);
}

/** 5. 删除单个会话画布产物。 */
export async function deleteSessionWorkspaceItem(
  sessionId: string,
  itemId: string,
  config?: SessionWorkspaceRequestConfig,
): Promise<DeleteSessionWorkspaceItemResponse> {
  return client.delete<DeleteSessionWorkspaceItemResponse>(itemPath(sessionId, itemId), config);
}

/** 6. 置顶 / 取消置顶单个画布产物（可选调整 pinOrder，不递增正文版本号）。 */
export async function pinSessionWorkspaceItem(
  sessionId: string,
  itemId: string,
  pinned: boolean,
  options?: PinSessionWorkspaceItemOptions,
): Promise<SessionWorkspaceItemDetail> {
  const { pinOrder, ...config } = options ?? {};
  const body: { pinned: boolean; pinOrder?: number } = { pinned };
  if (typeof pinOrder === 'number') {
    body.pinOrder = pinOrder;
  }
  return client.patch<SessionWorkspaceItemDetail>(
    `${itemPath(sessionId, itemId)}/pin`,
    body,
    config,
  );
}

/** 6b. 批量重排会话画布产物顺序（`PATCH /reorder`，不递增正文版本号）。 */
export async function reorderSessionWorkspaceItems(
  sessionId: string,
  itemIds: string[],
  config?: SessionWorkspaceRequestConfig,
): Promise<SessionWorkspaceItemListResponse> {
  return client.patch<SessionWorkspaceItemListResponse>(
    `${basePath(sessionId)}/reorder`,
    { itemIds },
    config,
  );
}

/** 7. 恢复画布产物至指定历史修订版本（生成新版本快照，不覆写既有历史）。 */
export async function restoreSessionWorkspaceVersion(
  sessionId: string,
  itemId: string,
  version: number,
  options?: RestoreSessionWorkspaceVersionOptions,
): Promise<SessionWorkspaceItemDetail> {
  const { changeNote, ...config } = options ?? {};
  const body = changeNote?.trim() ? { changeNote: changeNote.trim() } : {};
  return client.post<SessionWorkspaceItemDetail>(
    `${itemPath(sessionId, itemId)}/restore/${encodeURIComponent(String(version))}`,
    body,
    config,
  );
}

/** 8. 计算产物任意两个历史修订版本之间的行级 Unified Diff 与统计信息。 */
export async function diffSessionWorkspaceItem(
  sessionId: string,
  itemId: string,
  from?: number,
  to?: number,
  options?: DiffSessionWorkspaceItemOptions,
): Promise<SessionWorkspaceDiffResponse> {
  const { contextLines, ...config } = options ?? {};
  const params: Record<string, number> = {};
  if (typeof from === 'number' && Number.isInteger(from) && from >= 1) {
    params.from = from;
  }
  if (typeof to === 'number' && Number.isInteger(to) && to >= 1) {
    params.to = to;
  }
  if (typeof contextLines === 'number' && Number.isInteger(contextLines) && contextLines >= 0) {
    params.contextLines = contextLines;
  }
  return client.get<SessionWorkspaceDiffResponse>(`${itemPath(sessionId, itemId)}/diff`, {
    ...config,
    params: Object.keys(params).length > 0 ? params : undefined,
  });
}

/** 9. 一键沉淀画布产物为企业资产（`kb_doc` | `sop_draft` | `task_draft`）。 */
export async function promoteSessionWorkspaceItem(
  sessionId: string,
  itemId: string,
  target: SessionWorkspacePromoteTarget,
  dryRun = false,
  options?: PromoteSessionWorkspaceItemOptions,
  config?: SessionWorkspaceRequestConfig,
): Promise<SessionWorkspacePromoteResponse> {
  const body: PromoteSessionWorkspaceItemPayload = {
    ...options,
    target,
    dryRun,
  };
  return client.post<SessionWorkspacePromoteResponse>(
    `${itemPath(sessionId, itemId)}/promote`,
    body,
    config,
  );
}

export const sessionWorkspaceApi = {
  list: listSessionWorkspaceItems,
  create: createSessionWorkspaceItem,
  get: getSessionWorkspaceItem,
  update: updateSessionWorkspaceItem,
  delete: deleteSessionWorkspaceItem,
  pin: pinSessionWorkspaceItem,
  reorder: reorderSessionWorkspaceItems,
  restore: restoreSessionWorkspaceVersion,
  diff: diffSessionWorkspaceItem,
  promote: promoteSessionWorkspaceItem,
};
