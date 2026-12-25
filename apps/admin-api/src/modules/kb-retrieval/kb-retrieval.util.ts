/**
 * W16-8 检索问答纯函数：段落分块、关键词提取、命中评分与片段裁剪。
 *
 * 全部函数无 IO、无副作用，偏移口径为 JS 字符串 UTF-16 码元，保证
 * `content.slice(startOffset, endOffset) === text` 可直接校验。
 */

/** 单块最大字符数（UTF-16 码元口径，与 UI 展示上限一致）。 */
export const MAX_CHUNK_CHARS = 2000;

/** 检索问题字符上限（防止超长输入放大 2-gram 数量与 ILIKE 谓词）。 */
export const MAX_QUERY_CHARS = 500;

/** 单次检索最多展开的检索词数量（防止生成过大 SQL）。 */
export const MAX_QUERY_TERMS = 32;

/** 引用卡片展示片段上限。 */
export const MAX_SNIPPET_CHARS = 240;

export interface ChunkSpan {
  ordinal: number;
  text: string;
  startOffset: number;
  endOffset: number;
}

interface Span {
  start: number;
  end: number;
}

/** LIKE 元字符转义（先 `\` 再 `%`/`_`，顺序不能反；与 audit / kb-doc 同口径）。 */
export function escapeLikePattern(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&");
}

function trimSpan(content: string, start: number, end: number): Span | null {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(content[s])) s += 1;
  while (e > s && /\s/.test(content[e - 1])) e -= 1;
  return s < e ? { start: s, end: e } : null;
}

/** 长行硬切：优先在 UTF-16 代理对边界外断，避免拆散 emoji。 */
function pushHardWindows(content: string, span: Span, out: Span[]): void {
  let pos = span.start;
  while (pos < span.end) {
    let next = Math.min(pos + MAX_CHUNK_CHARS, span.end);
    if (next < span.end) {
      const lead = content.charCodeAt(next - 1);
      const trail = content.charCodeAt(next);
      if (
        lead >= 0xd800 &&
        lead <= 0xdbff &&
        trail >= 0xdc00 &&
        trail <= 0xdfff
      ) {
        next -= 1;
      }
    }
    const trimmed = trimSpan(content, pos, next);
    if (trimmed) out.push(trimmed);
    pos = Math.max(next, pos + 1);
  }
}

/** 段落超长：先按单换行拆行，仍超长再硬切。 */
function pushParagraph(content: string, span: Span, out: Span[]): void {
  const trimmed = trimSpan(content, span.start, span.end);
  if (!trimmed) return;
  if (trimmed.end - trimmed.start <= MAX_CHUNK_CHARS) {
    out.push(trimmed);
    return;
  }
  let cursor = trimmed.start;
  for (let i = trimmed.start; i < trimmed.end; i += 1) {
    if (content[i] === "\n") {
      const line = trimSpan(content, cursor, i);
      if (line) pushHardWindows(content, line, out);
      cursor = i + 1;
    }
  }
  const tail = trimSpan(content, cursor, trimmed.end);
  if (tail) pushHardWindows(content, tail, out);
}

/**
 * 按空行/段落切分文档，保留原文精确偏移；跳过纯空白，单块 ≤2000 字符。
 * `ordinal` 从 1 递增（供引用卡片显示 `p<ordinal>`）。
 */
export function chunkDocument(content: string): ChunkSpan[] {
  if (!content) return [];
  const spans: Span[] = [];
  const blankLine = /\r?\n[ \t]*\r?\n/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = blankLine.exec(content)) !== null) {
    pushParagraph(content, { start: cursor, end: match.index }, spans);
    cursor = match.index + match[0].length;
    blankLine.lastIndex = cursor;
  }
  pushParagraph(content, { start: cursor, end: content.length }, spans);
  return spans.map((span, index) => ({
    ordinal: index + 1,
    text: content.slice(span.start, span.end),
    startOffset: span.start,
    endOffset: span.end,
  }));
}

/**
 * 提取检索词：中文连续串按 2-gram，英文按空格分词（去标点并小写），去重保序。
 * 例：`报销 流程 policy` → `["报销", "销流", "流程", "policy"]`。
 */
export function extractQueryTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const raw of query.trim().split(/\s+/)) {
    const token = raw.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    if (!token) continue;
    const cjkRuns = token.match(/[\u3400-\u9fff]+/g);
    if (cjkRuns) {
      for (const run of cjkRuns) {
        if (run.length === 1) {
          terms.add(run);
        } else {
          for (let i = 0; i < run.length - 1; i += 1) {
            terms.add(run.slice(i, i + 2));
          }
        }
      }
    }
    const nonCjk = token.replace(/[\u3400-\u9fff]+/g, "").trim();
    if (nonCjk) terms.add(nonCjk);
  }
  return [...terms].slice(0, MAX_QUERY_TERMS);
}

/** 统计 needle 在 haystack 中的非重叠命中次数（大小写不敏感）。 */
function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

/**
 * 关键词命中数评分：正文每次命中 +1，标题命中额外 +0.5（同词不重复加标题权重）。
 * 与 SQL 的 ILIKE 预筛配合：只给真正命中的候选打分，分数恒 > 0。
 */
export function scoreChunk(
  text: string,
  title: string,
  terms: string[],
): number {
  const body = text.toLowerCase();
  const heading = title.toLowerCase();
  let score = 0;
  for (const term of terms) {
    const needle = term.toLowerCase();
    const hits = countOccurrences(body, needle);
    if (hits > 0) score += hits;
    if (heading.includes(needle)) score += 0.5;
  }
  return score;
}

/** 以首个命中词为中心裁剪展示片段，前后最多补 1/4 长度上下文。 */
export function makeSnippet(
  text: string,
  terms: string[],
  maxLen = MAX_SNIPPET_CHARS,
): string {
  if (text.length <= maxLen) return text;
  const lower = text.toLowerCase();
  let first = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx >= 0 && (first === -1 || idx < first)) first = idx;
  }
  const start = first < 0 ? 0 : Math.max(0, first - Math.floor(maxLen / 4));
  const end = Math.min(text.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end)}${suffix}`;
}
