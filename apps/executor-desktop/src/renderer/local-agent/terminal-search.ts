/**
 * 底部终端 pane 的本地搜索 / 输出折叠 / 滚动锚点纯函数。
 *
 * 这里不碰 DOM、React 或 Electron：只做文本、行序与几何判据，组件负责 ref 和事件接线。
 */

export interface TerminalSearchLine {
  text: string;
}

export type TerminalSearchLineLike = string | TerminalSearchLine;

export interface TerminalMatchResult {
  /** 按行号升序的命中行下标；同一行只计一次。 */
  indices: number[];
  /** 命中行数（等于 indices.length）。 */
  count: number;
  /** 当前命中在 indices 中的 0-based 游标；无命中为 -1。 */
  current: number;
  /** 当前命中对应的原行下标；无命中为 -1。 */
  currentIndex: number;
  /** 游标的上一条 / 下一条（首尾回环）；无命中为 -1。 */
  prev: number;
  next: number;
}

function emptyTerminalMatchResult(): TerminalMatchResult {
  return { indices: [], count: 0, current: -1, currentIndex: -1, prev: -1, next: -1 };
}

/**
 * 搜索统一口径：
 * - 空串或纯空白 query 没有命中（返回空结果，而不是匹配所有行）；
 * - ASCII 大小写不敏感（toLowerCase 后比较）；
 * - 两边都 trim 并把连续空白折叠为一个空格，因此 `"foo   bar"` 等价于 `"foo bar"`；
 * - 使用字面子串匹配（includes），query 里的正则元字符没有特殊含义。
 */
export function normalizeTerminalSearchText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * 逐行查找 query，返回升序的命中行下标、count 与当前游标的合法边界。
 * current 可传 0-based 游标；越界会被夹到 [0, count-1]（负值夹到 0，过大夹到末位）。
 */
export function findTerminalMatches(
  lines: readonly TerminalSearchLineLike[],
  query: string,
  current = 0,
): TerminalMatchResult {
  const needle = normalizeTerminalSearchText(query);
  if (!needle) return emptyTerminalMatchResult();

  const indices: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const text = typeof line === 'string' ? line : line.text;
    if (normalizeTerminalSearchText(text).includes(needle)) indices.push(index);
  }

  const count = indices.length;
  if (count === 0) return emptyTerminalMatchResult();
  const bounded = Number.isFinite(current)
    ? Math.min(Math.max(Math.trunc(current), 0), count - 1)
    : 0;
  return {
    indices,
    count,
    current: bounded,
    currentIndex: indices[bounded],
    prev: prevTerminalMatch(bounded, count),
    next: nextTerminalMatch(bounded, count),
  };
}

/** 下一条命中的 0-based 游标；末尾回到 0，无命中返回 -1。 */
export function nextTerminalMatch(current: number, count: number): number {
  if (count <= 0) return -1;
  const bounded = Math.min(Math.max(Math.trunc(current), 0), count - 1);
  return (bounded + 1) % count;
}

/** 上一条命中的 0-based 游标；首位回到 count-1，无命中返回 -1。 */
export function prevTerminalMatch(current: number, count: number): number {
  if (count <= 0) return -1;
  const bounded = Math.min(Math.max(Math.trunc(current), 0), count - 1);
  return (bounded - 1 + count) % count;
}

export const TERMINAL_AUTO_SCROLL_THRESHOLD = 24;

/**
 * 「是否仍贴底、应继续自动跟随」的唯一判据。
 * 剩余距离 = scrollHeight - clientHeight - scrollTop；<= threshold（含等号）为 true。
 * 内容不足一屏时自然为 true；任何非有限数值保守返回 true，避免卡在无法跟随的状态。
 */
export function shouldAutoScroll(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  threshold: number = TERMINAL_AUTO_SCROLL_THRESHOLD,
): boolean {
  if (!Number.isFinite(scrollTop) || !Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight)) {
    return true;
  }
  const safeThreshold = Number.isFinite(threshold) ? Math.max(0, threshold) : TERMINAL_AUTO_SCROLL_THRESHOLD;
  if (scrollHeight <= clientHeight) return true;
  return scrollHeight - clientHeight - scrollTop <= safeThreshold;
}

export interface TerminalFoldableLine {
  id?: string;
  text: string;
}

export interface TerminalFoldOptions {
  /** 是否真正收起长块；默认 true（传 false 即展开为逐行）。 */
  collapsed?: boolean;
  /** 至少多少行才形成折叠组；默认 20。 */
  threshold?: number;
  /** 折叠组首尾各保留多少行上下文；默认 3。 */
  context?: number;
}

export interface TerminalFoldGroup<T extends string | TerminalFoldableLine = TerminalFoldableLine> {
  /** 稳定、可作 React key 的组 id（按原数组起止派生）。 */
  id: string;
  /** 被折叠区间的首行下标（含）。 */
  start: number;
  /** 被折叠区间的结束下标（不含）。 */
  end: number;
  /** 被折叠的原始行数（= end - start）。 */
  count: number;
  /** 被折叠的原始行；展开时按此完整还原，不丢行。 */
  lines: T[];
}

export type TerminalFoldRow<T extends string | TerminalFoldableLine = TerminalFoldableLine> =
  | { kind: 'line'; lineIndex: number; line: T }
  | { kind: 'group'; group: TerminalFoldGroup<T> };

export interface TerminalFoldResult<T extends string | TerminalFoldableLine = TerminalFoldableLine> {
  /** 可直接渲染的行 / 折叠组（collapsed=false 时全是逐行）。 */
  rows: TerminalFoldRow<T>[];
  /** 候选折叠组的完整统计；即使当前 collapsed=false 也返回，便于 UI 判是否可折叠。 */
  groups: TerminalFoldGroup<T>[];
  totalCount: number;
  /** rows 中直接可见的原行数。 */
  visibleCount: number;
  /** 被折叠组隐藏的原行数（collapsed=false 时为 0）。 */
  hiddenCount: number;
}

export const TERMINAL_FOLD_DEFAULT_THRESHOLD = 20;
export const TERMINAL_FOLD_DEFAULT_CONTEXT = 3;

/**
 * 把长输出中段折成一个可展开的组：保留首尾 context 行，中间 count 行进入 group.lines。
 * collapsed=false 时返回全部原始行（identity order），可用 group 数据还原检验「不丢行」。
 */
export function foldTerminalOutput<T extends string | TerminalFoldableLine>(
  lines: readonly T[],
  opts: TerminalFoldOptions = {},
): TerminalFoldResult<T> {
  const totalCount = lines.length;
  const threshold = Number.isFinite(opts.threshold)
    ? Math.max(1, Math.trunc(opts.threshold ?? TERMINAL_FOLD_DEFAULT_THRESHOLD))
    : TERMINAL_FOLD_DEFAULT_THRESHOLD;
  const context = Number.isFinite(opts.context)
    ? Math.max(0, Math.trunc(opts.context ?? TERMINAL_FOLD_DEFAULT_CONTEXT))
    : TERMINAL_FOLD_DEFAULT_CONTEXT;
  const collapsed = opts.collapsed ?? true;
  const groups: TerminalFoldGroup<T>[] = [];

  if (totalCount >= threshold) {
    const keep = Math.min(context, Math.floor((totalCount - 1) / 2));
    const start = keep;
    const end = totalCount - keep;
    if (end > start) {
      groups.push({
        id: `terminal-fold-${start}-${end}`,
        start,
        end,
        count: end - start,
        lines: lines.slice(start, end),
      });
    }
  }

  if (!collapsed || groups.length === 0) {
    return {
      rows: lines.map((line, lineIndex) => ({ kind: 'line', lineIndex, line })),
      groups,
      totalCount,
      visibleCount: totalCount,
      hiddenCount: 0,
    };
  }

  const rows: TerminalFoldRow<T>[] = [];
  let cursor = 0;
  for (const group of groups) {
    for (let index = cursor; index < group.start; index += 1) {
      rows.push({ kind: 'line', lineIndex: index, line: lines[index] });
    }
    rows.push({ kind: 'group', group });
    cursor = group.end;
  }
  for (let index = cursor; index < totalCount; index += 1) {
    rows.push({ kind: 'line', lineIndex: index, line: lines[index] });
  }
  const visibleCount = rows.reduce((sum, row) => sum + (row.kind === 'line' ? 1 : 0), 0);
  return {
    rows,
    groups,
    totalCount,
    visibleCount,
    hiddenCount: totalCount - visibleCount,
  };
}
