/**
 * Unified Diff / Patch 解析器：提取文件分段、增删统计（+N / -M）、
 * 旧/新行号，并生成 Unified 与 Split 双视图数据结构。
 */

export interface DiffLine {
  type: 'meta' | 'hunk' | 'context' | 'add' | 'del';
  prefix: string;
  content: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffSplitCell {
  lineNumber: number | null;
  content: string;
  kind: 'context' | 'add' | 'del' | 'empty';
}

export interface DiffSplitRow {
  type: 'meta' | 'hunk' | 'pair';
  metaText?: string;
  left: DiffSplitCell | null;
  right: DiffSplitCell | null;
}

export interface DiffFileSection {
  id: string;
  oldPath: string;
  newPath: string;
  displayPath: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  splitRows: DiffSplitRow[];
}

export interface ParsedDiff {
  files: DiffFileSection[];
  totalAdditions: number;
  totalDeletions: number;
}

const HUNK_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/;
const DIFF_GIT_RE = /^diff --git a\/(.+?)\s+b\/(.+)$/;

function cleanHeaderPath(raw: string): string {
  const firstToken = raw.trim().split('\t')[0]?.trim() ?? '';
  if (firstToken === '/dev/null') return firstToken;
  return firstToken.replace(/^[ab]\//, '');
}

function buildSplitRows(lines: DiffLine[]): DiffSplitRow[] {
  const rows: DiffSplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.type === 'meta' || line.type === 'hunk') {
      rows.push({
        type: line.type,
        metaText: line.content,
        left: null,
        right: null,
      });
      i++;
      continue;
    }

    if (line.type === 'context') {
      rows.push({
        type: 'pair',
        left: { lineNumber: line.oldLine, content: line.content, kind: 'context' },
        right: { lineNumber: line.newLine, content: line.content, kind: 'context' },
      });
      i++;
      continue;
    }

    // 连续的 del 与随后的 add 配对展示在左右两侧
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'del') {
      dels.push(lines[i]);
      i++;
    }
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i]);
      i++;
    }
    const maxLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      const del = dels[k];
      const add = adds[k];
      rows.push({
        type: 'pair',
        left: del
          ? { lineNumber: del.oldLine, content: del.content, kind: 'del' }
          : { lineNumber: null, content: '', kind: 'empty' },
        right: add
          ? { lineNumber: add.newLine, content: add.content, kind: 'add' }
          : { lineNumber: null, content: '', kind: 'empty' },
      });
    }
  }
  return rows;
}

/**
 * 解析 Unified Diff（支持多文件 `diff --git`、标准 `--- / +++ / @@`、以及无 hunk 头的简化 `+ / -` 片段）。
 */
export function parseUnifiedDiff(source: string, fallbackFileName = ''): ParsedDiff {
  const normalized = source.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return { files: [], totalAdditions: 0, totalDeletions: 0 };
  }

  const rawLines = normalized.split('\n');
  // 去掉末尾由最后换行造成的单个空元素
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  interface MutableFile {
    oldPath: string;
    newPath: string;
    additions: number;
    deletions: number;
    lines: DiffLine[];
  }

  const sections: MutableFile[] = [];
  let current: MutableFile | null = null;
  let oldLineNum: number | null = null;
  let newLineNum: number | null = null;
  let inHunk = false;

  const ensureSection = () => {
    if (!current) {
      current = {
        oldPath: fallbackFileName,
        newPath: fallbackFileName,
        additions: 0,
        deletions: 0,
        lines: [],
      };
      sections.push(current);
    }
    return current;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];

    const gitMatch = DIFF_GIT_RE.exec(line);
    if (gitMatch) {
      current = {
        oldPath: gitMatch[1],
        newPath: gitMatch[2],
        additions: 0,
        deletions: 0,
        lines: [{ type: 'meta', prefix: '', content: line, oldLine: null, newLine: null }],
      };
      sections.push(current);
      oldLineNum = null;
      newLineNum = null;
      inHunk = false;
      continue;
    }

    if (line.startsWith('--- ') && !inHunk) {
      // 如果已有内容且前面没有 diff --git，开启新文件段
      if (current && current.lines.some((l) => l.type === 'hunk' || l.type === 'add' || l.type === 'del')) {
        current = null;
      }
      const sec = ensureSection();
      sec.oldPath = cleanHeaderPath(line.slice(4));
      sec.lines.push({ type: 'meta', prefix: '', content: line, oldLine: null, newLine: null });
      continue;
    }

    if (line.startsWith('+++ ') && !inHunk) {
      const sec = ensureSection();
      sec.newPath = cleanHeaderPath(line.slice(4));
      sec.lines.push({ type: 'meta', prefix: '', content: line, oldLine: null, newLine: null });
      continue;
    }

    const hunkMatch = HUNK_RE.exec(line);
    if (hunkMatch) {
      const sec = ensureSection();
      oldLineNum = Number(hunkMatch[1]);
      newLineNum = Number(hunkMatch[2]);
      inHunk = true;
      sec.lines.push({ type: 'hunk', prefix: '', content: line, oldLine: null, newLine: null });
      continue;
    }

    if (
      !inHunk &&
      (line.startsWith('index ') ||
        line.startsWith('new file mode') ||
        line.startsWith('deleted file mode') ||
        line.startsWith('old mode') ||
        line.startsWith('new mode') ||
        line.startsWith('similarity index') ||
        line.startsWith('rename from ') ||
        line.startsWith('rename to ') ||
        line.startsWith('Binary files '))
    ) {
      const sec = ensureSection();
      sec.lines.push({ type: 'meta', prefix: '', content: line, oldLine: null, newLine: null });
      continue;
    }

    if (line.startsWith('\\ No newline at end of file')) {
      const sec = ensureSection();
      sec.lines.push({ type: 'meta', prefix: '', content: line, oldLine: null, newLine: null });
      continue;
    }

    const sec = ensureSection();
    // 兼容无 @@ 头的裸 diff（如 Markdown 代码块中直接写 + / - 补丁）
    if (line.startsWith('+') && !line.startsWith('+++')) {
      if (newLineNum === null) newLineNum = 1;
      sec.additions++;
      sec.lines.push({
        type: 'add',
        prefix: '+',
        content: line.slice(1),
        oldLine: null,
        newLine: newLineNum++,
      });
      continue;
    }

    if (line.startsWith('-') && !line.startsWith('---')) {
      if (oldLineNum === null) oldLineNum = 1;
      sec.deletions++;
      sec.lines.push({
        type: 'del',
        prefix: '-',
        content: line.slice(1),
        oldLine: oldLineNum++,
        newLine: null,
      });
      continue;
    }

    // 上下文行
    if (oldLineNum === null && newLineNum === null) {
      oldLineNum = 1;
      newLineNum = 1;
    }
    const content = line.startsWith(' ') ? line.slice(1) : line;
    sec.lines.push({
      type: 'context',
      prefix: ' ',
      content,
      oldLine: oldLineNum !== null ? oldLineNum++ : null,
      newLine: newLineNum !== null ? newLineNum++ : null,
    });
  }

  let totalAdditions = 0;
  let totalDeletions = 0;

  const files: DiffFileSection[] = sections.map((sec, idx) => {
    totalAdditions += sec.additions;
    totalDeletions += sec.deletions;
    const displayPath =
      sec.newPath && sec.newPath !== '/dev/null'
        ? sec.newPath
        : sec.oldPath && sec.oldPath !== '/dev/null'
          ? sec.oldPath
          : fallbackFileName;
    return {
      id: `diff-file-${idx}`,
      oldPath: sec.oldPath,
      newPath: sec.newPath,
      displayPath,
      additions: sec.additions,
      deletions: sec.deletions,
      lines: sec.lines,
      splitRows: buildSplitRows(sec.lines),
    };
  });

  return { files, totalAdditions, totalDeletions };
}
