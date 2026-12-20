/**
 * R14 Diff 内查找纯 helper：无 React / DOM / IPC 依赖。
 * 大小写不敏感、只做字面匹配（indexOf，不经正则）、空/坏输入安全。
 * 只用于当前 DiffPreviewPane 的显示层，不修改 parseDiffLines 的原始数据。
 */

export interface DiffFindMatch {
  /** 命中所在行在传入 lines 数组中的 0-based 下标 */
  lineIndex: number;
  /** 行内起始字符下标（含） */
  start: number;
  /** 行内结束字符下标（不含） */
  end: number;
}

/** 一行 diff 文本：纯字符串，或带 `text` 字段的已解析行（ParsedDiffLine 等）。 */
export type DiffFindLineLike = string | { text?: unknown } | null | undefined;

/** 查询归一化：只接受字符串，trim 后转小写；其他一律视为空查询。 */
export function normalizeDiffFindQuery(query: unknown): string {
  return typeof query === 'string' ? query.trim().toLowerCase() : '';
}

/**
 * 在 diff 行文本里收集所有字面命中（按行序、行内从左到右，不重叠）。
 * - 空/纯空白/非字符串 query 返回空数组；
 * - 坏 lines（非数组、null 元素、非字符串 text）安全跳过；
 * - 大小写不敏感：比较用小写副本，返回的 start/end 是原行文本的下标；
 * - query 中的正则元字符没有特殊含义。
 */
export function collectDiffFindMatches(
  lines: readonly DiffFindLineLike[] | null | undefined,
  query: unknown,
): DiffFindMatch[] {
  const needle = normalizeDiffFindQuery(query);
  if (needle === '' || !Array.isArray(lines)) return [];
  const out: DiffFindMatch[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const raw = lines[lineIndex];
    const text = typeof raw === 'string'
      ? raw
      : raw && typeof raw === 'object' && typeof raw.text === 'string'
        ? raw.text
        : '';
    if (text === '') continue;
    const hay = text.toLowerCase();
    let from = 0;
    while (from <= hay.length - needle.length) {
      const start = hay.indexOf(needle, from);
      if (start < 0) break;
      const end = Math.min(start + needle.length, text.length);
      if (end <= start) break;
      out.push({ lineIndex, start, end });
      from = start + needle.length;
    }
  }
  return out;
}

/**
 * 回环游标：current + delta 对 total 取模（负数也落回合法区间）。
 * total 非有限或 <= 0 返回 -1；current/delta 非有限按 0 处理。
 */
export function nextDiffFindIndex(current: number, delta: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return -1;
  const count = Math.trunc(total);
  const base = Number.isFinite(current) ? Math.trunc(current) : 0;
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return ((base + step) % count + count) % count;
}
