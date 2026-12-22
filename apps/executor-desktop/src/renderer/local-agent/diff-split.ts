/**
 * R22 Diff 并排（split）视图纯 helper：无 React / DOM / IPC 依赖。
 *
 * 契约（与 DiffPreviewPane 的 ParsedDiffLine 结构兼容）：
 *   - buildDiffSplitRows(lines)：把「按 parseDiffLines 逐行」的 kind/text 序列排成并排行。
 *       · 连续 del 块 + 紧随其后的 add 块逐行配对：左 = 旧（del），右 = 新（add）；
 *       · 长度不等时短的一侧补 null（渲染为空单元格）；
 *       · context 两侧同行（同一个 lineIndex，findMarks 取同一份高亮）；
 *       · hunk / meta 是跨两列的标题行；
 *       · hunk / meta / context 都会截断配对，绝不跨 hunk 配对；
 *       · 只有 add（或只有 del）时只占右侧（或左侧），另一侧补空；
 *       · 不修改入参；空 / 非数组输入安全返回 []。
 *   - sliceDiffSplitText(kind, text, marks)：去掉 1 字符 diff 前缀（del '-' / add '+' /
 *     context ' '）得到展示文本，并把 findMarks 的偏移同步左移 1。命中跨到前缀时保留
 *     原文与原 marks（否则高亮会丢），所以「高亮语义」对任意 query 都成立。
 *   - normalizeDiffViewMode / readStoredDiffViewMode / writeStoredDiffViewMode：
 *     localStorage 持久化（键 localwb.diff.view.v1，坏值 / 读写异常一律回落 unified）。
 */

export type DiffViewMode = 'unified' | 'split';

export const DIFF_VIEW_STORAGE_KEY = 'localwb.diff.view.v1';
export const DEFAULT_DIFF_VIEW_MODE: DiffViewMode = 'unified';

export type DiffSplitLineKind = 'hunk' | 'meta' | 'add' | 'del' | 'context';

export interface DiffSplitLine {
  kind: DiffSplitLineKind;
  text: string;
}

export type DiffSplitCellKind = 'add' | 'del' | 'context';

export interface DiffSplitCell {
  /** 原 lines 数组中的 0-based 下标（findMarks 以它为 key） */
  lineIndex: number;
  kind: DiffSplitCellKind;
  text: string;
}

export interface DiffSplitHeaderRow {
  kind: 'hunk' | 'meta';
  /** 原 lines 数组中的 0-based 下标 */
  lineIndex: number;
  text: string;
}

export interface DiffSplitPairRow {
  kind: 'pair';
  left: DiffSplitCell | null;
  right: DiffSplitCell | null;
}

export type DiffSplitRow = DiffSplitHeaderRow | DiffSplitPairRow;

export interface DiffSplitMark {
  start: number;
  end: number;
  /** 全局命中序号（与 DiffPreviewPane 的 DiffLineMark 同形） */
  index: number;
}

export interface DiffSplitTextSlice {
  /** 展示文本（去掉 1 字符 diff 前缀；空串 / 无前缀原样） */
  text: string;
  /** 相对展示文本的 marks（偏移已按前缀长度校正；越界已裁剪） */
  marks: DiffSplitMark[];
}

function headerRow(kind: 'hunk' | 'meta', lineIndex: number, text: string): DiffSplitHeaderRow {
  return { kind, lineIndex, text };
}

function pairRow(
  left: DiffSplitCell | null,
  right: DiffSplitCell | null,
): DiffSplitPairRow {
  return { kind: 'pair', left, right };
}

/**
 * 把 diff 行序列排成并排行。纯函数：只读入参，返回全新对象（不与入参共享引用）。
 */
export function buildDiffSplitRows(
  lines: readonly DiffSplitLine[] | null | undefined,
): DiffSplitRow[] {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const rows: DiffSplitRow[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line || typeof line.text !== 'string') {
      index += 1;
      continue;
    }

    if (line.kind === 'hunk' || line.kind === 'meta') {
      rows.push(headerRow(line.kind, index, line.text));
      index += 1;
      continue;
    }

    if (line.kind === 'context') {
      const cell: DiffSplitCell = { lineIndex: index, kind: 'context', text: line.text };
      rows.push(pairRow({ ...cell }, { ...cell }));
      index += 1;
      continue;
    }

    if (line.kind === 'del') {
      const delStart = index;
      while (index < lines.length && lines[index]?.kind === 'del') index += 1;
      const addStart = index;
      while (index < lines.length && lines[index]?.kind === 'add') index += 1;
      const delCount = addStart - delStart;
      const addCount = index - addStart;
      const height = Math.max(delCount, addCount);
      for (let offset = 0; offset < height; offset += 1) {
        const left = offset < delCount
          ? { lineIndex: delStart + offset, kind: 'del' as const, text: lines[delStart + offset].text }
          : null;
        const right = offset < addCount
          ? { lineIndex: addStart + offset, kind: 'add' as const, text: lines[addStart + offset].text }
          : null;
        rows.push(pairRow(left, right));
      }
      continue;
    }

    if (line.kind === 'add') {
      rows.push(pairRow(null, { lineIndex: index, kind: 'add', text: line.text }));
      index += 1;
      continue;
    }

    // 未知 kind 的防御：当成跨列 meta 标题，不丢文本、不参与配对。
    rows.push(headerRow('meta', index, line.text));
    index += 1;
  }

  return rows;
}

function splitPrefix(kind: DiffSplitCellKind): string {
  if (kind === 'add') return '+';
  if (kind === 'del') return '-';
  return ' ';
}

/**
 * 取 split 单侧的展示文本与高亮切片：
 *   - 仅当行首确实是该 kind 的 diff 前缀时才去掉 1 个字符；
 *   - marks 偏移整体 -1，并按展示文本长度裁剪（start/end 夹在 [0, length]）；
 *   - 若某条命中跨到前缀（start < 1 < end），该侧保留原文与原 marks，保证高亮不丢；
 *   - 不修改传入的 marks。
 */
export function sliceDiffSplitText(
  kind: DiffSplitCellKind,
  text: string,
  marks?: readonly DiffSplitMark[] | null,
): DiffSplitTextSlice {
  const sourceText = typeof text === 'string' ? text : '';
  const sourceMarks = Array.isArray(marks) ? marks : [];
  const prefix = splitPrefix(kind);
  const strip = sourceText.startsWith(prefix) ? 1 : 0;
  const copyMarks = (): DiffSplitMark[] => sourceMarks.map((mark) => ({ ...mark }));

  if (strip === 0) return { text: sourceText, marks: copyMarks() };

  const sliced = sourceText.slice(strip);
  if (sourceMarks.length === 0) return { text: sliced, marks: [] };

  const touchesPrefix = sourceMarks.some((mark) => mark.start < strip && mark.end > 0);
  if (touchesPrefix) return { text: sourceText, marks: copyMarks() };

  const shifted: DiffSplitMark[] = [];
  for (const mark of sourceMarks) {
    const start = Math.max(0, mark.start - strip);
    const end = Math.min(sliced.length, mark.end - strip);
    if (end > start) shifted.push({ start, end, index: mark.index });
  }
  return { text: sliced, marks: shifted };
}

export interface DiffViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 只认 'split'；'unified' 及其他任何值（坏值 / null / 非字符串）一律 unified。 */
export function normalizeDiffViewMode(value: unknown): DiffViewMode {
  return value === 'split' ? 'split' : 'unified';
}

/** 读取持久化视图模式；storage 缺失、抛错、坏值都安全回落 unified。 */
export function readStoredDiffViewMode(
  storage: DiffViewStorage | null | undefined,
): DiffViewMode {
  if (!storage || typeof storage.getItem !== 'function') return DEFAULT_DIFF_VIEW_MODE;
  try {
    return normalizeDiffViewMode(storage.getItem(DIFF_VIEW_STORAGE_KEY));
  } catch {
    return DEFAULT_DIFF_VIEW_MODE;
  }
}

/** 写入视图模式；storage 缺失或写异常（隐私模式 / 配额）静默忽略，不阻断本次切换。 */
export function writeStoredDiffViewMode(
  storage: DiffViewStorage | null | undefined,
  mode: unknown,
): void {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(DIFF_VIEW_STORAGE_KEY, normalizeDiffViewMode(mode));
  } catch {
    // 写失败不影响内存 state 的本次生效
  }
}
