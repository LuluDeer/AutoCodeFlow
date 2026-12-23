/**
 * 文件树键盘导航纯函数（无 React / DOM / IPC）。
 *
 * 输入是组件当前可见行（flattenVisibleTree 的结果投影）：只有可见行才能被
 * 方向键到达，折叠目录的子项、过滤掉的文件天然不进入列表。函数只读取入参，
 * 不修改行对象；坏值（非数组 / 非数字 depth / 缺 childrenCount）一律回退到
 * 安全值，不抛错、不越界。
 *
 * 行为按 WAI-ARIA tree 口径：
 *   · ArrowUp / ArrowDown：逐可见行移动，首尾钳制；
 *   · ArrowRight：折叠目录先展开；已展开目录进入第一个子行；
 *   · ArrowLeft：展开目录先折叠；否则回到父行（按 depth 回扫）；
 *   · Home / End：首行 / 末行；
 *   · Enter：文件预览；目录展开/折叠；
 *   · Space：文件选择；目录展开/折叠。
 */
export interface TreeKeyboardRow {
  /** 与 flattenVisibleTree 的 `<type>:<path>` key 一致。 */
  key: string;
  depth: number;
  type: string;
  /** 仅目录有意义：可见子节点数（0 表示没有可进入的子行）。 */
  childrenCount?: number;
  /** 仅目录有意义：当前是否展开。 */
  expanded?: boolean;
}

export type TreeKeyAction =
  | 'move'
  | 'expand'
  | 'collapse'
  | 'preview'
  | 'select'
  | 'toggleDir'
  | 'none';

export interface TreeKeyResolution {
  /** 是否为本模块识别的树导航键。false 时组件不应 preventDefault。 */
  handled: boolean;
  action: TreeKeyAction;
  /** move 时为目标行下标；其余为当前行下标（未找到当前行时为 -1）。 */
  index: number;
  /** move 时为目标行 key；其余为当前行 key。 */
  key: string | null;
}

const DEFAULT_ROW_HEIGHT = 28;

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nonNegativeInt(value: unknown): number {
  return Math.max(0, Math.floor(finiteOr(value, 0)));
}

function rowList(
  rows: readonly TreeKeyboardRow[] | null | undefined,
): readonly TreeKeyboardRow[] {
  return Array.isArray(rows) ? (rows as readonly TreeKeyboardRow[]) : [];
}

function indexOfKey(rows: readonly TreeKeyboardRow[], key: unknown): number {
  if (typeof key !== 'string' || key.length === 0) return -1;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row && typeof row === 'object' && row.key === key) return i;
  }
  return -1;
}

function depthOf(row: TreeKeyboardRow): number {
  return nonNegativeInt(row.depth);
}

function childCountOf(row: TreeKeyboardRow): number {
  return nonNegativeInt(row.childrenCount);
}

function isExpanded(row: TreeKeyboardRow): boolean {
  return row.expanded === true;
}

function noop(handled: boolean, index: number, key: string | null): TreeKeyResolution {
  return { handled, action: 'none', index, key };
}

/** 按 depth 回扫最近的父行；depth 相同或更深的兄弟不算父行。无父行返回 -1。 */
export function findTreeParentIndex(
  rows: readonly TreeKeyboardRow[] | null | undefined,
  index: number,
): number {
  const list = rowList(rows);
  if (!Number.isInteger(index) || index <= 0 || index >= list.length) return -1;
  const current = list[index];
  if (!current || typeof current !== 'object') return -1;
  const depth = depthOf(current);
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = list[i];
    if (candidate && typeof candidate === 'object' && depthOf(candidate) < depth) return i;
  }
  return -1;
}

/**
 * 把一次键盘事件解析成焦点/展开/预览/选择动作。只认识树导航键；Tab、字母键
 * 等返回 `handled: false`，由浏览器默认行为处理。
 */
export function resolveTreeKeyCommand(
  rows: readonly TreeKeyboardRow[] | null | undefined,
  currentKey: string,
  key: string,
): TreeKeyResolution {
  const list = rowList(rows);
  const total = list.length;
  const index = indexOfKey(list, currentKey);
  const isTreeKey = key === 'ArrowUp'
    || key === 'ArrowDown'
    || key === 'ArrowLeft'
    || key === 'ArrowRight'
    || key === 'Home'
    || key === 'End'
    || key === 'Enter'
    || key === ' ';
  if (index < 0) return noop(isTreeKey, -1, null);

  const row = list[index];
  if (!row || typeof row !== 'object') return noop(isTreeKey, -1, null);

  const moveTo = (target: number): TreeKeyResolution => {
    if (total === 0) return noop(true, -1, null);
    const next = Math.max(0, Math.min(total - 1, Math.floor(finiteOr(target, index))));
    return { handled: true, action: 'move', index: next, key: list[next]?.key ?? null };
  };

  switch (key) {
    case 'ArrowUp':
      return moveTo(index - 1);
    case 'ArrowDown':
      return moveTo(index + 1);
    case 'Home':
      return moveTo(0);
    case 'End':
      return moveTo(total - 1);
    case 'ArrowRight': {
      if (row.type !== 'dir') return noop(true, index, row.key);
      if (!isExpanded(row) && childCountOf(row) > 0) {
        return { handled: true, action: 'expand', index, key: row.key };
      }
      if (isExpanded(row)) {
        const child = list[index + 1];
        if (child && typeof child === 'object' && depthOf(child) > depthOf(row)) {
          return moveTo(index + 1);
        }
      }
      return noop(true, index, row.key);
    }
    case 'ArrowLeft': {
      if (row.type === 'dir' && isExpanded(row)) {
        return { handled: true, action: 'collapse', index, key: row.key };
      }
      const parentIndex = findTreeParentIndex(list, index);
      if (parentIndex >= 0) return moveTo(parentIndex);
      return noop(true, index, row.key);
    }
    case 'Enter':
    case ' ':
      if (row.type === 'dir') {
        return { handled: true, action: 'toggleDir', index, key: row.key };
      }
      return {
        handled: true,
        action: key === 'Enter' ? 'preview' : 'select',
        index,
        key: row.key,
      };
    default:
      return noop(isTreeKey, index, row.key);
  }
}

/**
 * 把目标行滚动进视口所需的最小 scrollTop。
 *
 * 行已完整可见时原样返回当前 scrollTop（不产生无意义滚动）；在视口上方贴齐
 * 行顶，在下方贴齐行底。视口未测量（<= 0）或行高坏值时不滚动，避免首帧用
 * 0 高度把列表滚飞。返回值为非负有限数。
 */
export function ensureRowVisible(
  rowIndex: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight = DEFAULT_ROW_HEIGHT,
): number {
  const safeScroll = Math.max(0, finiteOr(scrollTop, 0));
  if (!Number.isFinite(rowIndex) || rowIndex < 0) return safeScroll;
  const safeRowHeightRaw = finiteOr(rowHeight, DEFAULT_ROW_HEIGHT);
  const safeRowHeight = safeRowHeightRaw > 0 ? safeRowHeightRaw : DEFAULT_ROW_HEIGHT;
  const safeViewport = Math.max(0, finiteOr(viewportHeight, 0));
  if (safeViewport <= 0) return safeScroll;

  const top = Math.floor(rowIndex) * safeRowHeight;
  const bottom = top + safeRowHeight;
  if (top < safeScroll) return Math.max(0, top);
  if (bottom > safeScroll + safeViewport) return Math.max(0, bottom - safeViewport);
  return safeScroll;
}