/**
 * 文件树层级引导线 / sticky 祖先条纯函数（无 React / DOM / IPC）。
 *
 * · 引导线：每行按 depth 返回祖先层级的竖向线 x 坐标（与行 paddingLeft 同一
 *   缩进几何），组件据此画 `w-px` 的 token 色竖线；depth=0 返回空数组。
 * · 祖先条：按 scrollTop 找出当前可视首行，回扫出 root→parent 的祖先链。
 *   祖先条渲染在滚动容器之外（列表视口上方），因此既不遮挡行内容，也不改变
 *   虚拟列表的行定位（presentation 容器高度仍是 rows × rowHeight）。
 *
 * 所有入参做坏值兜底：非数组 / NaN / 负 depth / 负 rowHeight 一律回退安全值，
 * 不修改入参、不越界。
 */
export const FILE_TREE_INDENT = 14;
export const FILE_TREE_BASE_PADDING = 8;
/** 引导线最多画到第 64 层，避免病态深树生成上千个 DOM 节点。 */
export const FILE_TREE_MAX_GUIDE_DEPTH = 64;
export const FILE_TREE_GUIDE_ROW_HEIGHT = 28;

export interface StickyAncestorRowLike {
  key: string;
  depth: number;
  path: string;
  name?: string;
  type?: string;
}

export interface StickyAncestor {
  key: string;
  path: string;
  name: string;
  depth: number;
  type: string;
}

export interface StickyAncestorBar {
  /** 当前可视首行下标；空树为 -1。 */
  rowIndex: number;
  rowKey: string | null;
  /** root → parent 顺序（不含首行自身）。 */
  ancestors: StickyAncestor[];
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nonNegativeInt(value: unknown): number {
  return Math.max(0, Math.floor(finiteOr(value, 0)));
}

function pathOf(row: StickyAncestorRowLike): string {
  return typeof row.path === 'string' ? row.path : '';
}

/** 显示名兜底：名字坏值时取 path 最后一段。 */
function displayNameOf(row: StickyAncestorRowLike): string {
  if (typeof row.name === 'string' && row.name.length > 0) return row.name;
  const segments = pathOf(row).split('/').filter(Boolean);
  if (segments.length > 0) return segments[segments.length - 1];
  return typeof row.key === 'string' ? row.key : '';
}

function toAncestor(row: StickyAncestorRowLike): StickyAncestor {
  return {
    key: typeof row.key === 'string' ? row.key : '',
    path: pathOf(row),
    name: displayNameOf(row),
    depth: nonNegativeInt(row.depth),
    type: typeof row.type === 'string' ? row.type : '',
  };
}

/**
 * 每行要画的竖向引导线 x 坐标（祖先层级 0..depth-1）。
 *
 * 行 paddingLeft = depth × indent + base；第 i 层占 [base+i×indent,
 * base+(i+1)×indent]，线画在该格中线，即 base+i×indent+indent/2。
 */
export function guideLineOffsets(
  depth: number,
  indent = FILE_TREE_INDENT,
  base = FILE_TREE_BASE_PADDING,
): number[] {
  const safeDepth = Math.min(FILE_TREE_MAX_GUIDE_DEPTH, nonNegativeInt(depth));
  const rawIndent = finiteOr(indent, FILE_TREE_INDENT);
  const safeIndent = rawIndent > 0 ? rawIndent : FILE_TREE_INDENT;
  const safeBase = Math.max(0, finiteOr(base, FILE_TREE_BASE_PADDING));
  const offsets: number[] = [];
  for (let level = 0; level < safeDepth; level += 1) {
    offsets.push(safeBase + level * safeIndent + safeIndent / 2);
  }
  return offsets;
}

/**
 * 计算当前可视首行的祖先链（root → parent）。
 *
 * scrollTop 先钳到 [0, (rows.length-1)×rowHeight]，再取 floor(scroll/rowHeight)
 * 作为首行；随后从首行向前回扫 depth-1、depth-2 …… 0 的最近行。过滤 / 仅变更
 * / compact 链下的 depth 仍由 flattenVisibleTree 保证逐层递增；病态 depth 跳层
 * 时只收集真实存在的祖先，不伪造中间层。
 */
export function stickyAncestors<T extends StickyAncestorRowLike>(
  rows: readonly T[] | null | undefined,
  scrollTop: number,
  rowHeight = FILE_TREE_GUIDE_ROW_HEIGHT,
): StickyAncestorBar {
  const list = Array.isArray(rows) ? (rows as readonly T[]) : [];
  if (list.length === 0) return { rowIndex: -1, rowKey: null, ancestors: [] };

  const rawRowHeight = finiteOr(rowHeight, FILE_TREE_GUIDE_ROW_HEIGHT);
  const safeRowHeight = rawRowHeight > 0 ? rawRowHeight : FILE_TREE_GUIDE_ROW_HEIGHT;
  const safeScroll = Math.max(0, finiteOr(scrollTop, 0));
  const maxIndex = list.length - 1;
  const rowIndex = Math.max(0, Math.min(maxIndex, Math.floor(safeScroll / safeRowHeight)));

  const top = list[rowIndex];
  if (!top || typeof top !== 'object') {
    return { rowIndex, rowKey: null, ancestors: [] };
  }

  const ancestors: StickyAncestor[] = [];
  let needed = nonNegativeInt(top.depth) - 1;
  for (let i = rowIndex - 1; i >= 0 && needed >= 0; i -= 1) {
    const row = list[i];
    if (!row || typeof row !== 'object') continue;
    if (nonNegativeInt(row.depth) === needed) {
      ancestors.unshift(toAncestor(row));
      needed -= 1;
    }
  }

  return {
    rowIndex,
    rowKey: typeof top.key === 'string' ? top.key : null,
    ancestors,
  };
}