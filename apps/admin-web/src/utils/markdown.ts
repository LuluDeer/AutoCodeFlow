/**
 * 轻量安全 Markdown 解析（GFM 实用子集）。
 *
 * 背景：任务详情 Runbook 与工作台时间线需要把数字员工输出的标题、列表、
 * 代码块、Diff 补丁、GFM 表格和安全外链解析成**结构化 AST**，由
 * `components/MarkdownView` 渲染成 React 元素——全程不使用
 * `dangerouslySetInnerHTML`，原始 HTML 串交给 React 默认转义，外链经协议
 * 白名单过滤（仅放行 http/https/mailto，彻底阻断 javascript:/data: XSS），
 * 不引入外部 npm 依赖。
 *
 * 支持子集（超出子集原样保留为段落文本，不丢内容）：
 *  - 围栏代码块 ```lang ... ``` / ~~~lang ... ~~~
 *  - GFM 表格（列对齐、转义 `\|`、行内代码中的 `|`）
 *  - 标题 # ~ ######
 *  - 引用块 `> ...`、分割线 `---` / `***` / `___`
 *  - 无序列表 `- ` / `* ` / `+ `；有序列表 `1. ` / `1) `
 *  - 行内：`行内代码`、**加粗**、*斜体*、~~删除线~~、[安全链接](url)、裸 http(s) 链接
 *  - 其余按段落合并换行
 */

export type TableAlign = 'left' | 'center' | 'right' | null;

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; children: InlineNode[] }
  | { type: 'italic'; children: InlineNode[] }
  | { type: 'strike'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] };

export type MarkdownBlock =
  | { type: 'code'; lang: string; text: string }
  | { type: 'heading'; level: number; children: InlineNode[] }
  | { type: 'ul'; items: InlineNode[][] }
  | { type: 'ol'; items: InlineNode[][] }
  | {
      type: 'table';
      headers: InlineNode[][];
      aligns: TableAlign[];
      rows: InlineNode[][][];
      rawHeaders: string[];
      rawRows: string[][];
    }
  | { type: 'blockquote'; children: MarkdownBlock[] }
  | { type: 'hr' }
  | { type: 'para'; children: InlineNode[] };

const MAX_INLINE_DEPTH = 6;
const ESCAPABLE_CHARS = new Set(['\\', '`', '*', '_', '[', ']', '(', ')', '~', '|']);

/**
 * 安全外链白名单过滤：
 *  - 剥除首尾空白与 ASCII 控制字符（防止 `java\tscript:` / `\u0000javascript:` 绕过）；
 *  - 仅允许 `http://`、`https://`、`mailto:`；
 *  - 其余协议（`javascript:`、`vbscript:`、`data:`、`file:`、`//` 等）一律拦截返回 null。
 */
export function sanitizeUrl(raw: string): string | null {
  if (!raw) return null;
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) continue;
    cleaned += raw[i];
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    const afterScheme = trimmed.slice(trimmed.indexOf('://') + 3);
    if (!afterScheme || afterScheme.startsWith('/')) return null;
    return trimmed;
  }
  if (lower.startsWith('mailto:')) {
    const target = trimmed.slice('mailto:'.length).trim();
    if (!target) return null;
    return trimmed;
  }
  return null;
}

function pushText(nodes: InlineNode[], text: string): void {
  if (!text) return;
  const prev = nodes[nodes.length - 1];
  if (prev && prev.type === 'text') {
    prev.text += text;
  } else {
    nodes.push({ type: 'text', text });
  }
}

/** 扫描 `[label](url)` 链接语法；未闭合时返回 null。 */
function matchMarkdownLink(
  text: string,
  start: number,
): { label: string; rawHref: string; end: number } | null {
  if (text[start] !== '[') return null;

  // 1) 找到配对的 `]`（跳过转义与行内代码段）
  let i = start + 1;
  let bracketDepth = 1;
  while (i < text.length && bracketDepth > 0) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1) {
        i = closeTick + 1;
        continue;
      }
    }
    if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth--;
    i++;
  }
  if (bracketDepth !== 0) return null;
  const labelEnd = i - 1;
  if (text[i] !== '(') return null;

  // 2) 找到配对的 `)`（允许 URL 中包含配对括号如 Wikipedia 路径）
  let j = i + 1;
  let parenDepth = 1;
  while (j < text.length && parenDepth > 0) {
    const ch = text[j];
    if (ch === '\n' || ch === '\r') return null;
    if (ch === '\\' && j + 1 < text.length) {
      j += 2;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth--;
    j++;
  }
  if (parenDepth !== 0) return null;

  const label = text.slice(start + 1, labelEnd);
  let rawHref = text.slice(i + 1, j - 1).trim();
  // 允许 `[text](<https://example.com>)` 尖括号包裹
  if (rawHref.startsWith('<') && rawHref.endsWith('>')) {
    rawHref = rawHref.slice(1, -1).trim();
  } else {
    // 兼容可选 title：`url "title"`
    const spaceIdx = rawHref.search(/\s/);
    if (spaceIdx > 0) {
      rawHref = rawHref.slice(0, spaceIdx);
    }
  }
  if (!label) return null;
  return { label, rawHref, end: j };
}

/** 扫描裸 `http://` 或 `https://` 自动链接。 */
function matchAutoLink(text: string, start: number): { href: string; end: number } | null {
  const rest = text.slice(start);
  if (!/^https?:\/\//i.test(rest)) return null;
  // 前一字符若是字母数字，不触发误匹配（避免把 foohttps:// 拆成链接）
  if (start > 0 && /[A-Za-z0-9]/.test(text[start - 1])) return null;

  let end = start;
  while (end < text.length && !/[\s<>"'`\u3000-\u303f\uff00-\uffef]/.test(text[end])) {
    end++;
  }
  let candidate = text.slice(start, end);
  // 剥离句末常见标点与不成对的右括号
  while (candidate.length > 0) {
    const last = candidate[candidate.length - 1];
    if (/[.,;:!?]/.test(last)) {
      candidate = candidate.slice(0, -1);
      end--;
      continue;
    }
    if (last === ')') {
      const opens = (candidate.match(/\(/g) ?? []).length;
      const closes = (candidate.match(/\)/g) ?? []).length;
      if (closes > opens) {
        candidate = candidate.slice(0, -1);
        end--;
        continue;
      }
    }
    break;
  }

  const safe = sanitizeUrl(candidate);
  if (!safe) return null;
  return { href: safe, end };
}

function parseInlineInternal(text: string, depth: number): InlineNode[] {
  const nodes: InlineNode[] = [];
  if (!text) return nodes;
  if (depth >= MAX_INLINE_DEPTH) {
    nodes.push({ type: 'text', text });
    return nodes;
  }

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    // 转义符
    if (ch === '\\' && i + 1 < text.length && ESCAPABLE_CHARS.has(text[i + 1])) {
      pushText(nodes, text[i + 1]);
      i += 2;
      continue;
    }

    // 行内代码 `code`
    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      if (close > i + 1 && !text.slice(i + 1, close).includes('\n')) {
        nodes.push({ type: 'code', text: text.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
    }

    // Markdown 链接 [label](url)
    if (ch === '[') {
      const link = matchMarkdownLink(text, i);
      if (link) {
        const safeHref = sanitizeUrl(link.rawHref);
        const children = parseInlineInternal(link.label, depth + 1);
        if (safeHref) {
          nodes.push({ type: 'link', href: safeHref, children });
        } else {
          // 拦截不安全协议：降级为纯文本节点，不丢可读内容且绝不渲染 <a>
          for (const child of children) nodes.push(child);
        }
        i = link.end;
        continue;
      }
    }

    // 加粗 **bold**
    if (ch === '*' && text[i + 1] === '*') {
      const close = text.indexOf('**', i + 2);
      if (close > i + 2) {
        nodes.push({
          type: 'bold',
          children: parseInlineInternal(text.slice(i + 2, close), depth + 1),
        });
        i = close + 2;
        continue;
      }
    }

    // 删除线 ~~strike~~
    if (ch === '~' && text[i + 1] === '~') {
      const close = text.indexOf('~~', i + 2);
      if (close > i + 2) {
        nodes.push({
          type: 'strike',
          children: parseInlineInternal(text.slice(i + 2, close), depth + 1),
        });
        i = close + 2;
        continue;
      }
    }

    // 斜体 *italic*
    if (ch === '*' && text[i + 1] !== '*') {
      const close = text.indexOf('*', i + 1);
      if (close > i + 1 && !text.slice(i + 1, close).includes('\n')) {
        nodes.push({
          type: 'italic',
          children: parseInlineInternal(text.slice(i + 1, close), depth + 1),
        });
        i = close + 1;
        continue;
      }
    }

    // 裸 http(s) 自动链接
    if (ch === 'h' || ch === 'H') {
      const auto = matchAutoLink(text, i);
      if (auto) {
        nodes.push({
          type: 'link',
          href: auto.href,
          children: [{ type: 'text', text: auto.href }],
        });
        i = auto.end;
        continue;
      }
    }

    pushText(nodes, ch);
    i++;
  }

  return nodes;
}

/** 行内解析：按代码/链接/加粗/删除线/斜体切分，未命中的片段作为纯文本（React 转义）。 */
export function parseInline(text: string): InlineNode[] {
  return parseInlineInternal(text, 0);
}

/** 将行内 AST 扁平化为纯文本（供 GFM 表格复制到 Excel/CSV 时剥离 Markdown 标记）。 */
export function inlineNodesToText(nodes: InlineNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text' || node.type === 'code') return node.text;
      return inlineNodesToText(node.children);
    })
    .join('');
}

/** 将表格数据序列化为 TSV（可直接粘贴进 Excel / Google Sheets / WPS）。 */
export function tableToTsv(headers: string[], rows: string[][]): string {
  const cleanCell = (cell: string) => cell.replace(/[\t\r\n]+/g, ' ');
  const lines = [headers.map(cleanCell).join('\t')];
  for (const row of rows) {
    lines.push(row.map(cleanCell).join('\t'));
  }
  return lines.join('\n');
}

/** 将表格数据序列化为 RFC 4180 CSV。 */
export function tableToCsv(headers: string[], rows: string[][]): string {
  const escapeCell = (cell: string) => {
    if (/[",\r\n]/.test(cell)) {
      return `"${cell.replace(/"/g, '""')}"`;
    }
    return cell;
  };
  const lines = [headers.map(escapeCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCell).join(','));
  }
  return lines.join('\n');
}

const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const HR_RE = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const BLOCKQUOTE_RE = /^\s*>\s?/;
const UL_RE = /^\s*[-*+]\s+/;
const OL_RE = /^\s*\d+[.)]\s+/;

/** 拆分单行 GFM 表格单元格，尊重 `\|` 转义与行内代码段中的 `|`。 */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** 校验并解析 GFM 表格分隔行（例如 `| :--- | :---: | ---: |`）。 */
function parseTableDelimiter(line: string): TableAlign[] | null {
  if (!line.includes('|')) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;

  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) aligns.push('center');
    else if (right) aligns.push('right');
    else if (left) aligns.push('left');
    else aligns.push(null);
  }
  return aligns;
}

function isTableStart(lines: string[], idx: number): {
  headerCells: string[];
  aligns: TableAlign[];
} | null {
  if (idx + 1 >= lines.length) return null;
  const headerLine = lines[idx];
  const delimLine = lines[idx + 1];
  if (!headerLine.includes('|')) return null;
  const aligns = parseTableDelimiter(delimLine);
  if (!aligns) return null;
  const headerCells = splitTableRow(headerLine);
  if (headerCells.length !== aligns.length) return null;
  return { headerCells, aligns };
}

function isBlockBoundary(lines: string[], idx: number): boolean {
  const line = lines[idx];
  return (
    /^\s*$/.test(line) ||
    FENCE_OPEN_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line) ||
    isTableStart(lines, idx) !== null
  );
}

/** 块级解析：围栏代码块 / GFM 表格 / 标题 / 引用 / 分割线 / 列表 / 段落。 */
export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    const fenceOpen = FENCE_OPEN_RE.exec(line);
    if (fenceOpen) {
      const markerChar = fenceOpen[1][0];
      const markerLen = fenceOpen[1].length;
      const lang = fenceOpen[2].trim().split(/\s+/)[0] ?? '';
      const closeRe = new RegExp(`^\\s*${markerChar}{${markerLen},}\\s*$`);
      const buf: string[] = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // 跳过收尾围栏（缺失也不回退死循环）
      blocks.push({ type: 'code', lang, text: buf.join('\n') });
      continue;
    }

    const tableStart = isTableStart(lines, i);
    if (tableStart) {
      const { headerCells, aligns } = tableStart;
      const colCount = aligns.length;
      i += 2;
      const bodyRawRows: string[][] = [];
      while (
        i < lines.length &&
        !/^\s*$/.test(lines[i]) &&
        lines[i].includes('|') &&
        !FENCE_OPEN_RE.test(lines[i]) &&
        !HEADING_RE.test(lines[i]) &&
        !BLOCKQUOTE_RE.test(lines[i])
      ) {
        const parsedCells = splitTableRow(lines[i]);
        const normalized: string[] = [];
        for (let c = 0; c < colCount; c++) {
          normalized.push(parsedCells[c] ?? '');
        }
        bodyRawRows.push(normalized);
        i++;
      }
      const headers = headerCells.map((cell) => parseInline(cell));
      const rows = bodyRawRows.map((row) => row.map((cell) => parseInline(cell)));
      blocks.push({
        type: 'table',
        headers,
        aligns,
        rows,
        rawHeaders: headers.map(inlineNodesToText),
        rawRows: rows.map((row) => row.map(inlineNodesToText)),
      });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        children: parseInline(heading[2].trim()),
      });
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(BLOCKQUOTE_RE, ''));
        i++;
      }
      blocks.push({
        type: 'blockquote',
        children: parseMarkdown(quoteLines.join('\n')),
      });
      continue;
    }

    if (UL_RE.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length && UL_RE.test(lines[i])) {
        items.push(parseInline(lines[i].replace(UL_RE, '').trim()));
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (OL_RE.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length && OL_RE.test(lines[i])) {
        items.push(parseInline(lines[i].replace(OL_RE, '').trim()));
        i++;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 段落：聚合到空行 / 标题 / 列表 / 围栏 / 表格 / 引用 / 分割线为止
    const para: string[] = [];
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      para.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'para', children: parseInline(para.join('\n')) });
  }

  return blocks;
}
