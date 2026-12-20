/**
 * 文件树虚拟化纯函数（无 React / DOM / IPC）。
 *
 * 扁平化只按当前展开态下探：折叠目录的子项不进入可见行列表；切片只返回
 * 滚动窗口内的行（含 overscan），坏值一律回退到安全值，不越界、不改入参。
 */
export interface VirtualTreeNodeLike {
  type: string;
  path: string;
  children?: readonly VirtualTreeNodeLike[];
}

export interface VisibleTreeRow<T extends VirtualTreeNodeLike = VirtualTreeNodeLike> {
  node: T;
  depth: number;
  key: string;
}

export interface VisibleTreeWindow<T> {
  start: number;
  end: number;
  rows: T[];
}

/** 可参与单子目录链合并的节点：`name` / `status` / `changedCount` 坏值时按真实 path 兜底。 */
export interface CompactDirectoryNode extends VirtualTreeNodeLike {
  name?: string;
  children?: readonly CompactDirectoryNode[];
  status?: string | null;
  changedCount?: number;
  hasChanged?: boolean;
}

/** 与 UI 固定行高一致：h-7 = 28px。 */
export const FILE_TREE_ROW_HEIGHT = 28;
export const FILE_TREE_OVERSCAN = 8;

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * 按展开状态把树压成可见行。返回的 `key` 沿用组件原有的 `<type>:<path>` 形态，
 * 便于 React 在虚拟窗口移动时复用同一行的状态。
 */
export function flattenVisibleTree<T extends VirtualTreeNodeLike>(
  nodes: readonly T[],
  isExpanded: (node: T, depth: number) => boolean,
  depth = 0,
): VisibleTreeRow<T>[] {
  if (!Array.isArray(nodes)) return [];
  const out: VisibleTreeRow<T>[] = [];
  const safeDepth = Math.max(0, Math.floor(finiteOr(depth, 0)));
  const shouldExpand = typeof isExpanded === 'function' ? isExpanded : () => false;

  const visit = (list: readonly T[], level: number): void => {
    for (const node of list) {
      if (!node || typeof node !== 'object') continue;
      out.push({ node, depth: level, key: `${node.type}:${node.path}` });
      if (node.type !== 'dir' || !Array.isArray(node.children)) continue;
      let expanded = false;
      try {
        expanded = shouldExpand(node, level) === true;
      } catch {
        expanded = false;
      }
      if (expanded) visit(node.children, level + 1);
    }
  };

  visit(nodes, safeDepth);
  return out;
}

const EMPTY_COMPACT_CHILDREN: readonly CompactDirectoryNode[] = [];

/** 显示名兜底：名字坏值时取 path 最后一段，避免合并行渲染成空名字。 */
function displayNameOf(name: unknown, path: unknown): string {
  if (typeof name === 'string' && name.length > 0) return name;
  const segments = typeof path === 'string' ? path.split('/').filter(Boolean) : [];
  return segments.length > 0 ? segments[segments.length - 1] : '';
}

function realPathOf(node: CompactDirectoryNode): string {
  return typeof node.path === 'string' ? node.path : '';
}

/** 单子目录链合并：父目录 + 唯一子目录压成一行（显示名累积，其余取最深目录真实值）。 */
function compactNode<T extends CompactDirectoryNode>(node: T): T {
  if (node.type !== 'dir') return node;

  const children = compactDirectoryChains(
    Array.isArray(node.children) ? node.children : EMPTY_COMPACT_CHILDREN,
  );
  const only = children.length === 1 ? children[0] : null;
  if (!only || only.type !== 'dir') return { ...node, children } as unknown as T;

  // 分叉（多子节点）与文件子节点在上面已经停止；这里只剩「父目录 → 唯一子目录」。
  const parentName = displayNameOf(node.name, node.path);
  const childName = displayNameOf(only.name, only.path);
  const name = parentName && childName ? `${parentName}/${childName}` : parentName || childName;
  const status = only.status ?? null;
  return {
    ...node,
    name,
    path: realPathOf(only) || realPathOf(node),
    children: Array.isArray(only.children) ? only.children : [],
    status,
    changedCount: Math.max(0, Math.floor(finiteOr(only.changedCount, 0))),
    hasChanged: typeof only.hasChanged === 'boolean' ? only.hasChanged : status !== null,
  } as unknown as T;
}

/**
 * 单子目录链合并（compact folders）：目录恰好一个子节点、且该子节点也是目录时，
 * 连续合并成一行。合并行 `name` 为 `父/子/...`，`path` / `children` / `status` /
 * `changedCount` 取最深目录的真实值——展开折叠、右键、data-path 都据此定位。
 * 多子节点或文件子节点处停止；不修改入参（目录一律返回新对象），坏节点安全跳过。
 */
export function compactDirectoryChains<T extends CompactDirectoryNode>(
  nodes: readonly T[],
): T[] {
  if (!Array.isArray(nodes)) return [];
  const out: T[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    out.push(compactNode(node));
  }
  return out;
}

/**
 * 取滚动窗口内的行。scrollTop / viewportHeight / rowHeight / overscan 的坏值
 * 均回退到安全值；窗口首尾钳制在 [0, rows.length]，返回新数组且不写入入参。
 */
export function sliceVisibleRows<T>(
  rows: readonly T[],
  scrollTop: number,
  viewportHeight: number,
  rowHeight = FILE_TREE_ROW_HEIGHT,
  overscan = FILE_TREE_OVERSCAN,
): VisibleTreeWindow<T> {
  const total = Array.isArray(rows) ? rows.length : 0;
  if (total === 0) return { start: 0, end: 0, rows: [] };

  const rawHeight = finiteOr(rowHeight, FILE_TREE_ROW_HEIGHT);
  const safeRowHeight = rawHeight > 0 ? rawHeight : FILE_TREE_ROW_HEIGHT;
  const rawOverscan = finiteOr(overscan, FILE_TREE_OVERSCAN);
  const safeOverscan = Math.max(0, Math.floor(rawOverscan));
  const safeScroll = Math.max(0, finiteOr(scrollTop, 0));
  const safeViewport = Math.max(0, finiteOr(viewportHeight, 0));

  // 列表缩短后浏览器会把 scrollTop 钳到末尾；helper 也按同一上限计算，
  // 避免外部传入的旧 scrollTop 让窗口落到列表之外。
  const maxScroll = Math.max(0, total * safeRowHeight - safeViewport);
  const clampedScroll = Math.min(safeScroll, maxScroll);
  const first = Math.floor(clampedScroll / safeRowHeight);
  const visibleCount = Math.ceil(safeViewport / safeRowHeight);
  const start = Math.max(0, Math.min(total, first - safeOverscan));
  const end = Math.max(start, Math.min(total, first + visibleCount + safeOverscan));

  return { start, end, rows: rows.slice(start, end) };
}
