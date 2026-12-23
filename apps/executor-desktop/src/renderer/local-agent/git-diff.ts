/**
 * Git diff 纯解析/阈值/降级函数（renderer，无副作用）。
 * 只消费只读 IPC 的有界 payload；不触碰 DOM、Electron 或公共 i18n。
 */
export interface GitDiffPayload {
  path: string;
  diff: string;
  truncated?: boolean;
  totalLines?: number;
}

export interface GitDiffLine {
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'context';
  text: string;
}

export interface ParsedGitDiff {
  lines: GitDiffLine[];
  added: number;
  removed: number;
  omitted: number;
  truncated: boolean;
  totalLines: number;
  empty: boolean;
}

export const GIT_DIFF_RENDER_LINE_LIMIT = 1600;

function lineKind(text: string): GitDiffLine['kind'] {
  if (text.startsWith('@@')) return 'hunk';
  if (
    text.startsWith('diff --git ')
    || text.startsWith('index ')
    || text.startsWith('--- ')
    || text.startsWith('+++ ')
    || text.startsWith('new file mode ')
    || text.startsWith('deleted file mode ')
    || text.startsWith('rename from ')
    || text.startsWith('rename to ')
    || text.startsWith('\\ No newline')
  ) return 'meta';
  if (text.startsWith('+')) return 'add';
  if (text.startsWith('-')) return 'del';
  return 'context';
}

/** 归一 CRLF/CR、丢弃末尾换行产生的伪空行，保留 diff 正文的每一行。 */
export function splitDiffLines(diff: string): string[] {
  if (!diff) return [];
  const normalized = diff.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** 纯解析：统计增删行、渲染上限与省略行数；不会改写输入。 */
export function parseGitDiff(payload: GitDiffPayload | null | undefined): ParsedGitDiff {
  if (!payload || typeof payload.diff !== 'string') {
    return { lines: [], added: 0, removed: 0, omitted: 0, truncated: false, totalLines: 0, empty: true };
  }
  const all = splitDiffLines(payload.diff);
  const limited = all.slice(0, GIT_DIFF_RENDER_LINE_LIMIT);
  const lines = limited.map((text) => ({ kind: lineKind(text), text }));
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === 'add') added += 1;
    else if (line.kind === 'del') removed += 1;
  }
  const backendTruncated = payload.truncated === true;
  const totalLines = typeof payload.totalLines === 'number' && Number.isFinite(payload.totalLines)
    ? Math.max(all.length, Math.trunc(payload.totalLines))
    : all.length;
  const truncated = backendTruncated || all.length > GIT_DIFF_RENDER_LINE_LIMIT;
  const omitted = truncated ? Math.max(0, totalLines - lines.length) : 0;
  const empty = !backendTruncated && all.length === 0;
  return { lines, added, removed, omitted, truncated, totalLines, empty };
}

/** 规范化 payload；非对象/坏字段一律返回 null，交给调用方显示降级文案。 */
export function isGitDiffPayload(value: unknown): GitDiffPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.path !== 'string' || typeof record.diff !== 'string') return null;
  return {
    path: record.path,
    diff: record.diff,
    ...(record.truncated === true ? { truncated: true } : {}),
    ...(typeof record.totalLines === 'number' && Number.isFinite(record.totalLines)
      ? { totalLines: Math.max(0, Math.trunc(record.totalLines)) }
      : {}),
  };
}
