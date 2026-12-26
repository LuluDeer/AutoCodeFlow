import { client } from './client';

/**
 * 工作台会话分组 / 项目文件夹 API 封装（对接 W44-7 `AgentSessionFoldersController`）。
 *
 * `client` 的 `baseURL` 已含 `/api`，本模块统一使用 `/agent/session-folders` 相对路径。
 */

export const AGENT_SESSION_FOLDER_SCOPES = ['private', 'team'] as const;
export type AgentSessionFolderScope = (typeof AGENT_SESSION_FOLDER_SCOPES)[number];
export type SessionFolderScopeFilter = 'all' | AgentSessionFolderScope;

/** 单用户个人私有文件夹上限（与后端 `MAX_PRIVATE_FOLDERS_PER_USER` 一致）。 */
export const MAX_PRIVATE_SESSION_FOLDERS = 50;

/** 文件夹名称最大长度（与后端 `@MaxLength(80)` 一致）。 */
export const SESSION_FOLDER_NAME_MAX_LENGTH = 80;

/** 会话行拖拽到文件夹时的自定义 DataTransfer MIME 类型。 */
export const SESSION_FOLDER_DRAG_MIME = 'application/x-autoflow-session-id';

/** 文件夹预设色板（合法十六进制色值，对齐后端色标白名单校验）。 */
export const SESSION_FOLDER_COLOR_PRESETS = [
  '#1677ff',
  '#13c2c2',
  '#52c41a',
  '#faad14',
  '#fa541c',
  '#eb2f96',
  '#722ed1',
  '#64748b',
] as const;

/** 文件夹预设图标标识（对齐后端 `icon` 字段，最长 40 字符）。 */
export const SESSION_FOLDER_ICON_KEYS = [
  'folder',
  'project',
  'code',
  'bug',
  'rocket',
  'star',
  'team',
  'book',
] as const;
export type SessionFolderIconKey = (typeof SESSION_FOLDER_ICON_KEYS)[number];

/** axios 请求配置透传类型（支持 `signal`、`skipGlobalToast` 等）。 */
export type SessionFolderRequestConfig = Parameters<typeof client.get>[1];

/** 单个会话文件夹视图（对应后端 `AgentSessionFolderViewDto`）。 */
export interface AgentSessionFolderViewDto {
  id: string;
  ownerUserId: number;
  projectId: string | null;
  scope: AgentSessionFolderScope;
  name: string;
  color: string | null;
  icon: string | null;
  sortOrder: number;
  sessionCount: number;
  sessionIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** 文件夹列表响应信封（对应后端 `AgentSessionFolderListDto`）。 */
export interface AgentSessionFolderListDto {
  items: AgentSessionFolderViewDto[];
  sessionFolderMap: Record<string, string[]>;
}

/** GET /api/agent/session-folders 查询参数。 */
export interface ListAgentSessionFoldersParams {
  scope?: AgentSessionFolderScope;
  projectId?: string;
}

/** POST /api/agent/session-folders 请求体。 */
export interface CreateAgentSessionFolderPayload {
  name: string;
  scope?: AgentSessionFolderScope;
  projectId?: string | null;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number;
}

/** PATCH /api/agent/session-folders/:id 请求体。 */
export interface UpdateAgentSessionFolderPayload {
  name?: string;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number;
  projectId?: string | null;
}

/** POST /api/agent/session-folders/:id/sessions 请求体。 */
export interface AddFolderSessionsPayload {
  sessionIds: string[];
  moveFromFolderId?: string | null;
}

/** 批量放入 / 拖拽移动会话响应（对应后端 `FolderSessionsMutationResultDto`）。 */
export interface FolderSessionsMutationResultDto {
  folderId: string;
  addedCount: number;
  movedFromFolderId: string | null;
  removedFromSourceCount: number;
  sessionCount: number;
  sessionIds: string[];
}

export interface SessionDragPayload {
  sessionId: string;
  fromFolderId?: string | null;
}

function buildListQueryParams(
  params?: ListAgentSessionFoldersParams,
): Record<string, string> | undefined {
  if (!params) return undefined;
  const query: Record<string, string> = {};
  if (params.scope) {
    query.scope = params.scope;
  }
  const projectId = params.projectId?.trim();
  if (projectId) {
    query.projectId = projectId;
  }
  return Object.keys(query).length > 0 ? query : undefined;
}

function normalizeFolderView(raw: AgentSessionFolderViewDto): AgentSessionFolderViewDto {
  const sessionIds = Array.isArray(raw.sessionIds) ? raw.sessionIds : [];
  return {
    ...raw,
    sessionIds,
    sessionCount: typeof raw.sessionCount === 'number' ? raw.sessionCount : sessionIds.length,
  };
}

/** 从文件夹视图列表重建 `sessionId -> folderIds` 反向映射。 */
export function rebuildSessionFolderMap(
  items: readonly AgentSessionFolderViewDto[],
): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const folder of items) {
    for (const sessionId of folder.sessionIds) {
      const existing = map[sessionId];
      if (!existing) {
        map[sessionId] = [folder.id];
      } else if (!existing.includes(folder.id)) {
        existing.push(folder.id);
      }
    }
  }
  return map;
}

/** 写入会话行拖拽数据，供 `SessionFoldersPanel` 的文件夹节点接住归类或移动。 */
export function setSessionDragData(
  dataTransfer: DataTransfer,
  payload: SessionDragPayload,
): void {
  const serialized = JSON.stringify({
    sessionId: payload.sessionId,
    fromFolderId: payload.fromFolderId ?? null,
  });
  dataTransfer.setData(SESSION_FOLDER_DRAG_MIME, serialized);
  dataTransfer.setData('text/plain', payload.sessionId);
  dataTransfer.effectAllowed = payload.fromFolderId ? 'move' : 'copyMove';
}

/** 解析拖拽到文件夹上的会话负载（兼容 JSON 结构与纯 sessionId 文本）。 */
export function readSessionDragData(
  dataTransfer: DataTransfer,
): { sessionId: string; fromFolderId: string | null } | null {
  const rawCustom = dataTransfer.getData(SESSION_FOLDER_DRAG_MIME)?.trim();
  if (rawCustom) {
    if (rawCustom.startsWith('{')) {
      try {
        const parsed = JSON.parse(rawCustom) as {
          sessionId?: unknown;
          fromFolderId?: unknown;
        };
        if (typeof parsed.sessionId === 'string' && parsed.sessionId.trim()) {
          return {
            sessionId: parsed.sessionId.trim(),
            fromFolderId:
              typeof parsed.fromFolderId === 'string' && parsed.fromFolderId.trim()
                ? parsed.fromFolderId.trim()
                : null,
          };
        }
      } catch {
        // 非 JSON 时按裸 sessionId 兜底
      }
    }
    return { sessionId: rawCustom, fromFolderId: null };
  }

  const rawText = dataTransfer.getData('text/plain')?.trim();
  if (rawText) {
    return { sessionId: rawText, fromFolderId: null };
  }
  return null;
}

/** 1. GET /api/agent/session-folders?scope=&projectId= */
export async function listSessionFolders(
  params?: ListAgentSessionFoldersParams,
  config?: SessionFolderRequestConfig,
): Promise<AgentSessionFolderListDto> {
  const query = buildListQueryParams(params);
  const res = await client.get<AgentSessionFolderListDto>('/agent/session-folders', {
    ...config,
    params: query,
  });
  const items = Array.isArray(res?.items) ? res.items.map(normalizeFolderView) : [];
  const sessionFolderMap =
    res?.sessionFolderMap && typeof res.sessionFolderMap === 'object'
      ? res.sessionFolderMap
      : rebuildSessionFolderMap(items);
  return { items, sessionFolderMap };
}

/** 2. POST /api/agent/session-folders */
export async function createSessionFolder(
  payload: CreateAgentSessionFolderPayload,
  config?: SessionFolderRequestConfig,
): Promise<AgentSessionFolderViewDto> {
  const res = await client.post<AgentSessionFolderViewDto>(
    '/agent/session-folders',
    payload,
    config,
  );
  return normalizeFolderView(res);
}

/** 3. PATCH /api/agent/session-folders/:id */
export async function updateSessionFolder(
  id: string,
  payload: UpdateAgentSessionFolderPayload,
  config?: SessionFolderRequestConfig,
): Promise<AgentSessionFolderViewDto> {
  const res = await client.patch<AgentSessionFolderViewDto>(
    `/agent/session-folders/${encodeURIComponent(id)}`,
    payload,
    config,
  );
  return normalizeFolderView(res);
}

/** 4. DELETE /api/agent/session-folders/:id（仅解除关联，绝不删除会话本身）。 */
export async function deleteSessionFolder(
  id: string,
  config?: SessionFolderRequestConfig,
): Promise<void> {
  await client.delete<void>(
    `/agent/session-folders/${encodeURIComponent(id)}`,
    config,
  );
}

/** 5. POST /api/agent/session-folders/:id/sessions */
export async function addSessionsToFolder(
  id: string,
  payload: AddFolderSessionsPayload,
  config?: SessionFolderRequestConfig,
): Promise<FolderSessionsMutationResultDto> {
  return client.post<FolderSessionsMutationResultDto>(
    `/agent/session-folders/${encodeURIComponent(id)}/sessions`,
    payload,
    config,
  );
}

/** 6. DELETE /api/agent/session-folders/:id/sessions/:sessionId */
export async function removeSessionFromFolder(
  id: string,
  sessionId: string,
  config?: SessionFolderRequestConfig,
): Promise<void> {
  await client.delete<void>(
    `/agent/session-folders/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}`,
    config,
  );
}

export const sessionFoldersApi = {
  list: listSessionFolders,
  create: createSessionFolder,
  update: updateSessionFolder,
  remove: deleteSessionFolder,
  addSessions: addSessionsToFolder,
  removeSession: removeSessionFromFolder,
};

/* ── 跨组件轻量共享快照（供 SessionFoldersPanel 与各行 SessionMoveToFolderMenu 实时同步） ── */

export interface SessionFoldersSnapshot {
  items: AgentSessionFolderViewDto[];
  sessionFolderMap: Record<string, string[]>;
  loaded: boolean;
}

type SnapshotListener = (snapshot: SessionFoldersSnapshot) => void;

const storeState: SessionFoldersSnapshot = {
  items: [],
  sessionFolderMap: {},
  loaded: false,
};
const storeListeners = new Set<SnapshotListener>();

function sortFolderItems(items: readonly AgentSessionFolderViewDto[]): AgentSessionFolderViewDto[] {
  return [...items].sort((a, b) =>
    a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.createdAt.localeCompare(b.createdAt),
  );
}

function publishSnapshot(
  items: readonly AgentSessionFolderViewDto[],
  sessionFolderMap?: Record<string, string[]>,
): SessionFoldersSnapshot {
  const sorted = sortFolderItems(items);
  storeState.items = sorted;
  storeState.sessionFolderMap = sessionFolderMap ?? rebuildSessionFolderMap(sorted);
  storeState.loaded = true;
  const snapshot: SessionFoldersSnapshot = { ...storeState };
  storeListeners.forEach((fn) => fn(snapshot));
  return snapshot;
}

/** 面板与每行归类菜单共享的文件夹状态同步器（零重复拉取、变更即时联动）。 */
export const sessionFolderStore = {
  getSnapshot: (): SessionFoldersSnapshot => ({ ...storeState }),
  subscribe: (listener: SnapshotListener): (() => void) => {
    storeListeners.add(listener);
    return () => { storeListeners.delete(listener); };
  },
  publish: publishSnapshot,
  upsert: (folder: AgentSessionFolderViewDto): SessionFoldersSnapshot => {
    const next = storeState.items.some((f) => f.id === folder.id)
      ? storeState.items.map((f) => (f.id === folder.id ? folder : f))
      : [...storeState.items, folder];
    return publishSnapshot(next);
  },
  removeFolder: (folderId: string): SessionFoldersSnapshot =>
    publishSnapshot(storeState.items.filter((f) => f.id !== folderId)),
  applyAddOrMove: (
    result: FolderSessionsMutationResultDto,
    movedSessionIds: readonly string[],
    baseItems: readonly AgentSessionFolderViewDto[] = storeState.items,
  ): SessionFoldersSnapshot => {
    const movedSet = new Set(movedSessionIds);
    const next = baseItems.map((folder) => {
      if (folder.id === result.folderId) {
        return { ...folder, sessionIds: result.sessionIds, sessionCount: result.sessionCount };
      }
      if (result.movedFromFolderId && folder.id === result.movedFromFolderId) {
        const remaining = folder.sessionIds.filter((id) => !movedSet.has(id));
        return { ...folder, sessionIds: remaining, sessionCount: remaining.length };
      }
      return folder;
    });
    return publishSnapshot(next);
  },
  removeSession: (
    folderId: string,
    sessionId: string,
    baseItems: readonly AgentSessionFolderViewDto[] = storeState.items,
  ): SessionFoldersSnapshot => {
    const next = baseItems.map((folder) => {
      if (folder.id !== folderId) return folder;
      const remaining = folder.sessionIds.filter((id) => id !== sessionId);
      return { ...folder, sessionIds: remaining, sessionCount: remaining.length };
    });
    return publishSnapshot(next);
  },
};
