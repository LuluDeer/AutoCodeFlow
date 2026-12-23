/**
 * 零依赖 Markdown 渲染器（桌面工作台编辑排版）：
 * 支持标题、段落、有序/无序列表、引用块、表格、分隔线、行内加粗/斜体/代码/安全链接，
 * 以及带语言标签与一键复制按钮的围栏代码块。
 * 渲染层严格禁止 innerHTML 与 <a> 导航（R102-A1/D）。
 */
import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '../../ui';
import { messageRenderT } from '../message-render-texts';

/** D12 对话内查找的可选高亮入参（旧调用不传，行为不变）。 */
export interface MarkdownProseFindOptions {
  query: string;
  /** 当前命中在本段文本 matches 里的序号；-1 表示本段无当前项。 */
  activeIndex?: number;
}

interface MarkdownFindState {
  query: string;
  activeIndex: number;
  cursor: number;
}

const MarkdownProseFindContext = typeof React.createContext === 'function'
  ? React.createContext<MarkdownProseFindOptions | null>(null)
  : null;

/** 可选 context 壳：ConversationPane 用它把 find 状态限制在 pane 子树，不传也完全兼容。 */
export function MarkdownProseFindScope({
  find,
  children,
}: {
  find?: MarkdownProseFindOptions | null;
  children?: React.ReactNode;
}): React.JSX.Element {
  if (!MarkdownProseFindContext || !find) return <>{children}</>;
  return <MarkdownProseFindContext.Provider value={find}>{children}</MarkdownProseFindContext.Provider>;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof text !== 'string') return false;
  try {
    const win = typeof window !== 'undefined'
      ? (window as unknown as {
        electronAPI?: { writeClipboardText?: (value: string) => Promise<unknown> };
      })
      : null;
    if (typeof win?.electronAPI?.writeClipboardText === 'function') {
      const res = await win.electronAPI.writeClipboardText(text);
      if (res && typeof res === 'object' && 'ok' in res && (res as { ok?: boolean }).ok === false) {
        return false;
      }
      return true;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'url'; text: string; href: string };

type TableAlign = 'left' | 'center' | 'right';

type MarkdownBlock =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'table'; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

const FENCE_OPEN = /^\s*```([A-Za-z0-9_+.#-]*)\s*$/;
const FENCE_CLOSE = /^\s*```\s*$/;
const HEADING_RE = /^\s*(#{1,4})\s+(.+?)\s*$/;
const UL_ITEM_RE = /^\s*[-*+]\s+(.+)$/;
const OL_ITEM_RE = /^\s*\d+\.\s+(.+)$/;
const BLOCKQUOTE_RE = /^\s*>\s?(.*)$/;
const HR_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;
const URL_PATTERN = /https?:\/\/[^\s<>"'`\u4e00-\u9fff，。；：！？（）【】《》]+/g;
const URL_TRAILING_PUNCT = /[.,;:!?，。；：！？]+$/u;
const MD_LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/;

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = stripped.split('|').map((cell) => cell.trim());
  return cells.length >= 2 ? cells : null;
}

function parseTableAlignments(line: string, expectedCols: number): TableAlign[] | null {
  const cells = splitTableRow(line);
  if (!cells || cells.length !== expectedCols) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!TABLE_SEP_CELL_RE.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) aligns.push('center');
    else if (cell.endsWith(':')) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const headerCells = splitTableRow(lines[index]);
  if (!headerCells) return false;
  return parseTableAlignments(lines[index + 1], headerCells.length) !== null;
}

function parseBlocks(raw: string): MarkdownBlock[] {
  const text = typeof raw === 'string' ? raw : '';
  if (text === '') return [];
  const lines = text.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines between blocks
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const codeLines: string[] = [];
      let cursor = i + 1;
      let closed = false;
      while (cursor < lines.length) {
        if (FENCE_CLOSE.test(lines[cursor])) {
          closed = true;
          break;
        }
        codeLines.push(lines[cursor]);
        cursor += 1;
      }
      blocks.push({ type: 'code', lang: fence[1] ?? '', code: codeLines.join('\n') });
      i = closed ? cursor + 1 : lines.length;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(4, Math.max(1, heading[1].length)) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, text: heading[2] });
      i += 1;
      continue;
    }

    // Unordered list
    if (UL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const match = UL_ITEM_RE.exec(lines[i]);
        if (!match) break;
        items.push(match[1]);
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (OL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const match = OL_ITEM_RE.exec(lines[i]);
        if (!match) break;
        items.push(match[1]);
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const match = BLOCKQUOTE_RE.exec(lines[i]);
        if (!match) break;
        quoteLines.push(match[1]);
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // GFM Table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i])!;
      const alignments = parseTableAlignments(lines[i + 1], headers.length)!;
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i];
        if (rowLine.trim() === '') break;
        const cells = splitTableRow(rowLine);
        if (!cells) break;
        const normalized = headers.map((_, colIdx) => cells[colIdx] ?? '');
        rows.push(normalized);
        i += 1;
      }
      blocks.push({ type: 'table', headers, alignments, rows });
      continue;
    }

    // Paragraph (collect consecutive plain lines until next block boundary)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const curr = lines[i];
      if (
        curr.trim() === ''
        || FENCE_OPEN.test(curr)
        || HR_RE.test(curr)
        || HEADING_RE.test(curr)
        || UL_ITEM_RE.test(curr)
        || OL_ITEM_RE.test(curr)
        || BLOCKQUOTE_RE.test(curr)
        || isTableStart(lines, i)
      ) {
        break;
      }
      paraLines.push(curr);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
    }
  }

  return blocks;
}

/**
 * R33：解析结果按正文文本缓存。旧实现每次渲染（对话区每键入都会重渲染）都重新
 * 走一遍正则分割 + 行扫描；正文未变时直接复用上次的 blocks（LRU，超长文本不入缓存）。
 */
const MARKDOWN_CACHE_LIMIT = 32;
const MAX_CACHED_MARKDOWN_TEXT = 200_000;

interface MarkdownCacheStats {
  parseCount: number;
  parseHits: number;
  tokenizeCount: number;
  tokenizeHits: number;
}
const markdownCacheStats: MarkdownCacheStats = {
  parseCount: 0, parseHits: 0, tokenizeCount: 0, tokenizeHits: 0,
};

function createLruCache<Key, Value>(limit: number) {
  const entries = new Map<Key, Value>();
  return {
    get(key: Key): Value | undefined {
      if (!entries.has(key)) return undefined;
      const value = entries.get(key) as Value;
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key: Key, value: Value): void {
      if (entries.has(key)) entries.delete(key);
      entries.set(key, value);
      while (entries.size > limit) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    clear(): void { entries.clear(); },
  };
}

const blockCache = createLruCache<string, MarkdownBlock[]>(MARKDOWN_CACHE_LIMIT);
const inlineCache = createLruCache<string, InlineToken[]>(MARKDOWN_CACHE_LIMIT * 4);

function parseBlocksCached(raw: string): MarkdownBlock[] {
  const text = typeof raw === 'string' ? raw : '';
  if (text === '') return [];
  const cached = blockCache.get(text);
  if (cached !== undefined) {
    markdownCacheStats.parseHits += 1;
    return cached;
  }
  markdownCacheStats.parseCount += 1;
  const blocks = parseBlocks(text);
  if (text.length <= MAX_CACHED_MARKDOWN_TEXT) blockCache.set(text, blocks);
  return blocks;
}

function tokenizeInlineCached(text: string): InlineToken[] {
  const cached = inlineCache.get(text);
  if (cached !== undefined) {
    markdownCacheStats.tokenizeHits += 1;
    return cached;
  }
  markdownCacheStats.tokenizeCount += 1;
  const tokens = tokenizeInlineMarkdown(text);
  if (text.length <= MAX_CACHED_MARKDOWN_TEXT) inlineCache.set(text, tokens);
  return tokens;
}

/** selftest/诊断用：解析与行内分词次数（缓存命中不计入 count）。 */
export function markdownProseCacheStats(): MarkdownCacheStats {
  return { ...markdownCacheStats };
}

/** 清空解析缓存（LRU 之外的手动出口；selftest 用它把计数从零开始）。 */
export function clearMarkdownProseCaches(): void {
  blockCache.clear();
  inlineCache.clear();
  markdownCacheStats.parseCount = 0;
  markdownCacheStats.parseHits = 0;
  markdownCacheStats.tokenizeCount = 0;
  markdownCacheStats.tokenizeHits = 0;
}

function tokenizeInlineMarkdown(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pushText = (value: string): void => {
    if (value !== '') tokens.push({ type: 'text', text: value });
  };

  let index = 0;
  while (index < text.length) {
    const remaining = text.slice(index);

    const codeIdx = remaining.indexOf('`');
    const boldIdx = remaining.indexOf('**');
    const mdLinkMatch = MD_LINK_RE.exec(remaining);
    const mdLinkIdx = mdLinkMatch ? mdLinkMatch.index : -1;
    URL_PATTERN.lastIndex = 0;
    const urlMatch = URL_PATTERN.exec(remaining);
    const urlIdx = urlMatch ? urlMatch.index : -1;

    // Pick earliest candidate
    let bestType: 'code' | 'bold' | 'mdLink' | 'url' | null = null;
    let bestIdx = Number.POSITIVE_INFINITY;
    const consider = (type: 'code' | 'bold' | 'mdLink' | 'url', idx: number): void => {
      if (idx !== -1 && idx < bestIdx) {
        bestIdx = idx;
        bestType = type;
      }
    };
    consider('code', codeIdx);
    consider('bold', boldIdx);
    consider('mdLink', mdLinkIdx);
    consider('url', urlIdx);

    if (!bestType) {
      pushText(remaining);
      break;
    }

    if (bestType === 'code') {
      pushText(remaining.slice(0, bestIdx));
      const close = remaining.indexOf('`', bestIdx + 1);
      if (close === -1) {
        pushText(remaining.slice(bestIdx));
        break;
      }
      const content = remaining.slice(bestIdx + 1, close);
      if (content !== '') tokens.push({ type: 'code', text: content });
      else pushText(remaining.slice(bestIdx, close + 1));
      index += close + 1;
      continue;
    }

    if (bestType === 'bold') {
      pushText(remaining.slice(0, bestIdx));
      const close = remaining.indexOf('**', bestIdx + 2);
      if (close === -1) {
        pushText(remaining.slice(bestIdx, bestIdx + 2));
        index += bestIdx + 2;
        continue;
      }
      const content = remaining.slice(bestIdx + 2, close);
      if (content !== '') tokens.push({ type: 'bold', text: content });
      else pushText('****');
      index += close + 2;
      continue;
    }

    if (bestType === 'mdLink' && mdLinkMatch) {
      pushText(remaining.slice(0, bestIdx));
      tokens.push({ type: 'url', text: mdLinkMatch[1], href: mdLinkMatch[2] });
      index += bestIdx + mdLinkMatch[0].length;
      continue;
    }

    if (bestType === 'url' && urlMatch) {
      pushText(remaining.slice(0, bestIdx));
      const rawUrl = urlMatch[0];
      const cleanUrl = rawUrl.replace(URL_TRAILING_PUNCT, '');
      const trailing = rawUrl.slice(cleanUrl.length);
      if (cleanUrl !== '') tokens.push({ type: 'url', text: cleanUrl, href: cleanUrl });
      if (trailing !== '') pushText(trailing);
      index += bestIdx + rawUrl.length;
      continue;
    }

    pushText(remaining);
    break;
  }

  return tokens;
}

function renderHighlightedText(
  text: string,
  keyPrefix: string,
  findState: MarkdownFindState | null,
): React.ReactNode {
  if (!findState || findState.query === '') return text;
  const hay = text.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  while (cursor < hay.length) {
    const at = hay.indexOf(findState.query, cursor);
    if (at < 0) break;
    if (at > cursor) parts.push(text.slice(cursor, at));
    const isCurrent = findState.cursor === findState.activeIndex;
    parts.push(
      <mark
        key={`${keyPrefix}-find-${findState.cursor}`}
        data-testid="wb-conversation-find-hit"
        data-current={isCurrent ? 'true' : undefined}
        className="rounded-sm bg-warning/30 text-fg-primary data-[current=true]:bg-warning/60 data-[current=true]:outline data-[current=true]:outline-2 data-[current=true]:outline-focus-ring"
      >
        {text.slice(at, at + findState.query.length)}
      </mark>,
    );
    findState.cursor += 1;
    cursor = at + findState.query.length;
  }
  if (parts.length === 0) return text;
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

function renderInline(text: string, keyPrefix: string, findState: MarkdownFindState | null = null): React.ReactNode[] {
  const tokens = tokenizeInlineCached(text);
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (token.type === 'code') {
      return (
        <code
          key={key}
          className="rounded border border-border-subtle/80 bg-subtle/85 px-1.5 py-px font-mono text-[0.875em] text-fg-primary"
        >
          {renderHighlightedText(token.text, key, findState)}
        </code>
      );
    }
    if (token.type === 'bold') {
      return (
        <strong key={key} className="font-semibold text-fg-primary">
          {renderHighlightedText(token.text, key, findState)}
        </strong>
      );
    }
    if (token.type === 'italic') {
      return (
        <em key={key} className="italic">
          {renderHighlightedText(token.text, key, findState)}
        </em>
      );
    }
    if (token.type === 'url') {
      return (
        <span
          key={key}
          className="underline decoration-border-strong underline-offset-2 text-accent select-all"
          title={token.href}
          data-url={token.href}
        >
          {renderHighlightedText(token.text, key, findState)}
        </span>
      );
    }
    return <React.Fragment key={key}>{renderHighlightedText(token.text, key, findState)}</React.Fragment>;
  });
}

export function MarkdownProse({
  text,
  className,
  testId,
  find,
}: {
  text: string;
  className?: string;
  testId?: string;
  find?: MarkdownProseFindOptions | null;
}): React.JSX.Element {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const blocks = parseBlocksCached(text);
  const contextFind = MarkdownProseFindContext ? React.useContext(MarkdownProseFindContext) : null;
  const effectiveFind = find ?? contextFind;
  const findState: MarkdownFindState | null = effectiveFind && typeof effectiveFind.query === 'string' && effectiveFind.query.trim() !== ''
    ? {
      query: effectiveFind.query.trim().toLowerCase(),
      activeIndex: typeof effectiveFind.activeIndex === 'number' ? effectiveFind.activeIndex : -1,
      cursor: 0,
    }
    : null;
  const inline = (value: string, prefix: string): React.ReactNode[] => renderInline(value, prefix, findState);

  function handleCopyCode(blockKey: string, code: string): void {
    void copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      setCopiedKey(blockKey);
      if (typeof setTimeout === 'function') {
        setTimeout(() => {
          setCopiedKey((curr) => (curr === blockKey ? null : curr));
        }, 1500);
      }
    });
  }

  return (
    <div
      className={cn('acf-prose space-y-2 break-words text-ui-base leading-[1.65] text-fg-primary', className)}
      data-testid={testId}
    >
      {blocks.map((block, idx) => {
        const key = `${block.type}-${idx}`;
        if (block.type === 'code') {
          const isCopied = copiedKey === key;
          return (
            <div
              key={key}
              className="my-2 overflow-hidden rounded-lg border border-border-subtle bg-card"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-subtle/50 px-3 py-1">
                <span className="font-mono text-ui-xs font-medium tracking-wide text-fg-muted select-none">
                  {block.lang || 'text'}
                </span>
                <button
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-xs font-medium transition-colors cursor-pointer',
                    isCopied
                      ? 'text-success'
                      : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
                  )}
                  aria-label={isCopied ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copyCode')}
                  onClick={() => handleCopyCode(key, block.code)}
                >
                  {isCopied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
                  <span>{isCopied ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copy')}</span>
                </button>
              </div>
              <pre
                className="overflow-x-auto scroll-smooth px-3.5 py-2.5 font-mono text-ui-sm leading-[1.6] text-fg-primary"
                style={{ margin: 0, border: 0, borderRadius: 0, background: 'transparent', color: 'inherit' }}
              >
                <code data-lang={block.lang || undefined}>{block.code}</code>
              </pre>
            </div>
          );
        }

        if (block.type === 'heading') {
          const headingClass = block.level === 1
            ? 'pt-2 text-ui-lg font-semibold tracking-[-0.015em] text-fg-primary'
            : block.level === 2
              ? 'pt-1.5 text-ui-base font-semibold tracking-[-0.01em] text-fg-primary'
              : block.level === 3
                ? 'pt-1 text-ui-base font-semibold text-fg-primary'
                : 'pt-0.5 text-ui-caption font-semibold text-fg-secondary';
          if (block.level === 1) return <h1 key={key} className={headingClass}>{inline(block.text, key)}</h1>;
          if (block.level === 2) return <h2 key={key} className={headingClass}>{inline(block.text, key)}</h2>;
          if (block.level === 3) return <h3 key={key} className={headingClass}>{inline(block.text, key)}</h3>;
          return <h4 key={key} className={headingClass}>{inline(block.text, key)}</h4>;
        }

        if (block.type === 'ul') {
          return (
            <ul key={key} className="my-1.5 list-disc space-y-1 pl-5 text-ui-base leading-[1.65] text-fg-primary marker:text-fg-subtle">
              {block.items.map((item, itemIdx) => (
                <li key={`${key}-${itemIdx}`} className="pl-0.5">
                  {inline(item, `${key}-${itemIdx}`)}
                </li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol key={key} className="my-1.5 list-decimal space-y-1 pl-5 text-ui-base leading-[1.65] text-fg-primary marker:text-fg-subtle">
              {block.items.map((item, itemIdx) => (
                <li key={`${key}-${itemIdx}`} className="pl-0.5">
                  {inline(item, `${key}-${itemIdx}`)}
                </li>
              ))}
            </ol>
          );
        }

        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={key}
              className="my-2 rounded-r-md border-l-2 border-border-strong/70 bg-subtle/30 py-1.5 pl-3.5 pr-2.5 text-ui-caption leading-relaxed text-fg-muted whitespace-pre-wrap"
            >
              {inline(block.lines.join('\n'), key)}
            </blockquote>
          );
        }

        if (block.type === 'table') {
          const alignClass = (align: TableAlign): string =>
            align === 'center' ? 'text-center' : align === 'right' ? 'text-right' : 'text-left';
          return (
            <div key={key} className="my-2 overflow-x-auto rounded-lg border border-border-subtle bg-card">
              <table className="w-full border-collapse text-ui-sm">
                <thead className="border-b border-border-subtle bg-subtle/50">
                  <tr>
                    {block.headers.map((header, colIdx) => (
                      <th
                        key={`${key}-h-${colIdx}`}
                        className={cn(
                          'px-2.5 py-1.5 text-ui-xs font-semibold text-fg-secondary whitespace-nowrap',
                          alignClass(block.alignments[colIdx] ?? 'left'),
                        )}
                      >
                        {inline(header, `${key}-h-${colIdx}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle/70">
                  {block.rows.map((row, rowIdx) => (
                    <tr key={`${key}-r-${rowIdx}`} className="hover:bg-subtle/30 transition-colors">
                      {row.map((cell, colIdx) => (
                        <td
                          key={`${key}-r-${rowIdx}-c-${colIdx}`}
                          className={cn(
                            'px-2.5 py-1.5 align-top leading-snug text-fg-primary',
                            alignClass(block.alignments[colIdx] ?? 'left'),
                          )}
                        >
                          {inline(cell, `${key}-r-${rowIdx}-c-${colIdx}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.type === 'hr') {
          return <hr key={key} className="my-2.5 border-border-subtle" />;
        }

        return (
          <p key={key} className="whitespace-pre-wrap break-words text-ui-base leading-[1.65] text-fg-primary">
            {inline(block.text, key)}
          </p>
        );
      })}
    </div>
  );
}
