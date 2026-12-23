/**
 * 文件树条目拖拽到 composer 的纯函数契约（R16 H10）。
 *
 * 只传相对路径：自定义 MIME 的载荷是最小 JSON `{path,name}`。
 * 这里不碰 DOM / IPC / 焦点，渲染组件只负责 setData / getData 与调用 onChange。
 */

export const WORKSPACE_FILE_DND_MIME = 'application/x-acf-workspace-file';
export const WORKSPACE_FILE_DND_MAX_PATH_CHARS = 1024;
export const WORKSPACE_FILE_DND_MAX_PAYLOAD_CHARS = 4096;

export interface WorkspaceFileDragPayload {
  path: string;
  name: string;
}

export interface WorkspaceFileDragSource {
  types: readonly string[];
  getData(type: string): string;
}

export interface WorkspaceFileMention {
  id: string;
  canonical: string;
  path: string;
  label: string;
}

export interface AppendWorkspaceFileMentionsResult {
  text: string;
  added: string[];
  changed: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 只接受无空白、无控制字符、无 `@` 的相对 POSIX 路径；目录尾斜杠也在此被拒。 */
export function normalizeWorkspaceFilePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > WORKSPACE_FILE_DND_MAX_PATH_CHARS) return null;
  if (/[\u0000-\u001f\u007f\s@\\]/.test(raw)) return null;
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return null;
  const segments = raw.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return raw;
}

function normalizeWorkspaceFileName(raw: unknown, path: string): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > 255) return null;
  if (/[\u0000-\u001f\u007f\s@/\\]/.test(raw)) return null;
  if (raw === '.' || raw === '..') return null;
  if (path.split('/').pop() !== raw) return null;
  return raw;
}

/** 目录不产生拖拽载荷；调用方应直接把目录行标记为不可拖。 */
export function buildWorkspaceFileDragPayload(
  path: unknown,
  name: unknown,
  kind: 'file' | 'dir' = 'file',
): string | null {
  if (kind !== 'file') return null;
  const cleanPath = normalizeWorkspaceFilePath(path);
  if (cleanPath === null) return null;
  const cleanName = normalizeWorkspaceFileName(name, cleanPath);
  if (cleanName === null) return null;
  return JSON.stringify({ path: cleanPath, name: cleanName });
}

export function readWorkspaceFileDragPayload(raw: unknown): WorkspaceFileDragPayload | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > WORKSPACE_FILE_DND_MAX_PAYLOAD_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const keys = Object.keys(parsed).sort();
  if (keys.length !== 2 || keys[0] !== 'name' || keys[1] !== 'path') return null;
  const path = normalizeWorkspaceFilePath(parsed.path);
  if (path === null) return null;
  const name = normalizeWorkspaceFileName(parsed.name, path);
  if (name === null) return null;
  return { path, name };
}

export function hasWorkspaceFileMime(types: readonly string[] | null | undefined): boolean {
  return Boolean(types && Array.from(types).includes(WORKSPACE_FILE_DND_MIME));
}

export function readWorkspaceFileDragData(
  source: WorkspaceFileDragSource | null | undefined,
): WorkspaceFileDragPayload | null {
  if (!source || !hasWorkspaceFileMime(source.types)) return null;
  return readWorkspaceFileDragPayload(source.getData(WORKSPACE_FILE_DND_MIME));
}

/** 与 composer/mention.ts 的 canonical 口径一致：@<完整相对路径>。 */
export function workspaceFileMention(path: string): WorkspaceFileMention | null {
  const cleanPath = normalizeWorkspaceFilePath(path);
  if (cleanPath === null) return null;
  return {
    id: `mention:${cleanPath}`,
    canonical: `@${cleanPath}`,
    path: cleanPath,
    label: cleanPath.split('/').pop() || cleanPath,
  };
}

export function mentionedWorkspaceFilePaths(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
    const candidate = match[1] ?? '';
    if (normalizeWorkspaceFilePath(candidate) !== null) found.add(candidate);
  }
  return [...found];
}

/**
 * 确定性追加：只补正文与 selectedPaths 中都还没有的路径，不发送、不聚焦、不动滚动。
 * 空白分隔符只在确有追加时补一次，重复拖入得到完全相同的 text。
 */
export function appendWorkspaceFileMentions(
  text: string,
  paths: readonly string[],
  selectedPaths: readonly string[] = [],
): AppendWorkspaceFileMentionsResult {
  const existing = new Set<string>(mentionedWorkspaceFilePaths(text));
  for (const path of selectedPaths) {
    const cleanPath = normalizeWorkspaceFilePath(path);
    if (cleanPath !== null) existing.add(cleanPath);
  }
  const additions: string[] = [];
  for (const path of paths) {
    const cleanPath = normalizeWorkspaceFilePath(path);
    if (cleanPath === null || existing.has(cleanPath)) continue;
    existing.add(cleanPath);
    additions.push(cleanPath);
  }
  if (additions.length === 0) return { text, added: [], changed: false };
  const separator = text.length === 0 || /\s$/.test(text) ? '' : ' ';
  const canonical = additions.map((path) => `@${path}`).join(' ');
  return { text: `${text}${separator}${canonical} `, added: additions, changed: true };
}
