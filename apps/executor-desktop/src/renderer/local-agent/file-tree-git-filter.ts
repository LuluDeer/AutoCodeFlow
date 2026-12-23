/**
 * 文件树「仅看变更」纯过滤（无 React / DOM / Electron 依赖）。
 *
 * 输入 entries + gitEntries + changedPaths + onlyChanged（可选 query），输出过滤后的
 * 平铺文件条目。同一路径的 Git 状态与步骤改动统一归一；目录过滤由下游 buildFileTree
 * 按保留下来的文件重建，无匹配文件的子树自然消失。坏值安全跳过，不修改任何入参，
 * 也不把入参数组原样交回调用方。
 */
import { gitStatusByPathOf } from './file-tree-status';

export interface FilterableFileEntry {
  path: string;
  size?: number;
}

export interface FileTreeFilterInput {
  entries: unknown;
  gitEntries?: unknown;
  changedPaths?: unknown;
  onlyChanged?: unknown;
  /** 可选路径搜索词；与 onlyChanged 同时生效（大小写不敏感）。 */
  query?: unknown;
}

/** 路径归一：反斜杠、`./`、开头 `/` 与首尾空白统一；坏值返回空串。 */
export function normalizeFileTreePath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  try {
    return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim();
  } catch {
    return '';
  }
}

function normalizedPathSet(value: unknown): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(value)) return set;
  for (const item of value) {
    const path = normalizeFileTreePath(item);
    if (path) set.add(path);
  }
  return set;
}

/**
 * onlyChanged 严格认 `true`；其余值（含 truthy 字符串）视为关闭。
 * 关闭时仍返回新数组，保持「不改入参 / 不把入参引用泄漏给调用方」。
 */
export function filterFileTreeEntries(input: FileTreeFilterInput): FilterableFileEntry[] {
  if (!input || typeof input !== 'object') return [];
  const list = Array.isArray(input.entries) ? input.entries : [];
  const onlyChanged = input.onlyChanged === true;
  const changedPaths = normalizedPathSet(input.changedPaths);
  const gitStatusByPath = gitStatusByPathOf(input.gitEntries);
  const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
  const out: FilterableFileEntry[] = [];

  for (const entry of list) {
    try {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rawPath = (entry as { path?: unknown }).path;
      const path = normalizeFileTreePath(rawPath);
      if (!path) continue;

      if (onlyChanged && !changedPaths.has(path) && !gitStatusByPath.has(path)) continue;
      if (query) {
        const raw = typeof rawPath === 'string' ? rawPath.toLowerCase() : '';
        if (!raw.includes(query) && !path.toLowerCase().includes(query)) continue;
      }
      out.push(entry as FilterableFileEntry);
    } catch {
      continue;
    }
  }
  return out;
}
