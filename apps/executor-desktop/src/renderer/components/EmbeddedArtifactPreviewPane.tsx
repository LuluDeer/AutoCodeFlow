// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1201 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Embedded Live Artifact Preview Pane
 *
 * Compact side-pane for inspecting local agent outputs directly inside the desktop
 * workbench without leaving the application:
 *  - `html`: strictly static sandboxed `<iframe sandbox="" srcDoc={...} />` + CSP defense-in-depth
 *  - `svg`: strictly static sandboxed `<iframe sandbox="" srcDoc={...} />` with backdrop toggle
 *  - `markdown`: pure React structured renderer (headings, lists, tables, blockquotes, fenced code)
 *  - `json`: interactive collapsible pretty tree + formatted code inspector
 *  - `diff`: colored `+/-` unified diff viewer with dual old/new line numbers and change stats
 *
 * Includes Preview/Source toggle, Copy, Export file (native IPC + Blob fallback), and Close (`Esc`).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Eye,
  FileCode,
  FileDiff,
  FileText,
  Image as ImageIcon,
  ShieldCheck,
  X,
} from 'lucide-react';
import { getRendererLocale } from '../i18n';
import {
  Badge,
  Button,
  Kbd,
  cn,
  shouldDismissOnEscape,
  type StatusTone,
} from '../ui';
import './local-workspace-tools.css';

/* ============================================================================
 * 1. Types & Security Constants
 * ========================================================================== */

/** Strict empty sandbox attribute — disables scripts, forms, popups, and same-origin access. */
export const STRICT_IFRAME_SANDBOX = '';

const STATIC_PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

export type ArtifactPreviewKind = 'html' | 'svg' | 'markdown' | 'json' | 'diff';
export type ArtifactPreviewViewMode = 'preview' | 'source';
export type SvgBackdropMode = 'checker' | 'surface' | 'dark';

export interface PreviewArtifact {
  id?: string;
  title?: string;
  filename?: string;
  kind?: ArtifactPreviewKind | 'auto';
  content: string;
  sourceLabel?: string;
  updatedAt?: string;
}

export interface EmbeddedArtifactPreviewPaneProps {
  /** Controls visibility; defaults to true when rendered with a non-null artifact */
  open?: boolean;
  /** Artifact payload to preview */
  artifact: PreviewArtifact | null;
  /** Close handler (triggered by Close button and Escape key) */
  onClose: () => void;
  /** Optional custom copy hook (component also writes to clipboard automatically) */
  onCopy?: (content: string, artifact: PreviewArtifact) => Promise<void> | void;
  /** Optional custom export hook (defaults to Electron exportTextFile + Blob download) */
  onExport?: (
    content: string,
    suggestedFilename: string,
    artifact: PreviewArtifact,
  ) => Promise<void> | void;
  defaultMode?: ArtifactPreviewViewMode;
  locale?: 'zh' | 'en';
  className?: string;
  width?: number | string;
}

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'code'; language: string; code: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

export type UnifiedDiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'context';

export interface UnifiedDiffLine {
  kind: UnifiedDiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  sigil: string;
  text: string;
}

export interface ParsedUnifiedDiff {
  lines: UnifiedDiffLine[];
  added: number;
  removed: number;
  hunks: number;
}

export type JsonParseResult =
  | { ok: true; value: unknown; formatted: string }
  | { ok: false; error: string };

/* ============================================================================
 * 2. Pure Detection, Sandboxing & Parsing Helpers
 * ========================================================================== */

const VALID_KINDS = new Set<ArtifactPreviewKind>(['html', 'svg', 'markdown', 'json', 'diff']);

/** Detects artifact preview kind from explicit override, filename extension, or content heuristics. */
export function detectArtifactKind(
  content: string,
  filename?: string | null,
  explicitKind?: ArtifactPreviewKind | 'auto',
): ArtifactPreviewKind {
  if (explicitKind && explicitKind !== 'auto' && VALID_KINDS.has(explicitKind)) {
    return explicitKind;
  }

  const lowerName = typeof filename === 'string' ? filename.trim().toLowerCase() : '';
  if (lowerName.endsWith('.html') || lowerName.endsWith('.htm')) return 'html';
  if (lowerName.endsWith('.svg')) return 'svg';
  if (lowerName.endsWith('.json') || lowerName.endsWith('.jsonc')) return 'json';
  if (lowerName.endsWith('.diff') || lowerName.endsWith('.patch')) return 'diff';
  if (lowerName.endsWith('.md') || lowerName.endsWith('.markdown')) return 'markdown';

  const trimmed = String(content ?? '').trim();
  if (!trimmed) return 'markdown';

  if (
    /^diff --git\s/m.test(trimmed) ||
    (/^---\s+\S+/m.test(trimmed) && /^\+\+\+\s+\S+/m.test(trimmed)) ||
    /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/m.test(trimmed)
  ) {
    return 'diff';
  }

  if (/^<\?xml[\s\S]*?<svg[\s>]/i.test(trimmed) || /^<svg[\s>]/i.test(trimmed)) {
    return 'svg';
  }

  if (
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed) ||
    /<(body|head|style|div|section|article|main|table)\b[\s\S]*<\/\1>/i.test(trimmed)
  ) {
    return 'html';
  }

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      /* not valid JSON; treat as markdown */
    }
  }

  return 'markdown';
}

/**
 * Wraps raw HTML with a strict static Content-Security-Policy meta tag for use inside
 * `<iframe sandbox="" srcDoc={...} />`. Scripts and external network requests are doubly blocked.
 */
export function buildSandboxedHtmlSrcDoc(rawHtml: string): string {
  const sanitized = String(rawHtml ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!--[\s\S]*$/g, '')
    .replace(/<meta\b[^>]*\bhttp-equiv\s*=\s*(?:"\s*refresh\s*"|'\s*refresh\s*'|refresh\b)[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '');
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${STATIC_PREVIEW_CSP}">`;
  const baseStyle =
    '<style>html,body{margin:0;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.5;box-sizing:border-box;}*,*::before,*::after{box-sizing:inherit;}img,svg,video,table{max-width:100%;}</style>';

  if (/<head(?:\s[^>]*)?>/i.test(sanitized)) {
    return sanitized.replace(/<head(?:\s[^>]*)?>/i, (match) => `${match}${cspMeta}`);
  }
  if (/<html(?:\s[^>]*)?>/i.test(sanitized)) {
    return sanitized.replace(
      /<html(?:\s[^>]*)?>/i,
      (match) => `${match}<head><meta charset="utf-8">${cspMeta}</head>`,
    );
  }
  return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}${baseStyle}</head><body>${sanitized}</body></html>`;
}

/**
 * Strips script/foreignObject/inline event vectors as defense-in-depth and wraps an SVG
 * inside a strictly static HTML document for `<iframe sandbox="" srcDoc={...} />`.
 */
export function buildSandboxedSvgSrcDoc(rawSvg: string): string {
  const sanitizedSvg = String(rawSvg ?? '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*(['"])\s*javascript:[^'"]*\1/gi, '');

  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${STATIC_PREVIEW_CSP}">`;
  const layoutStyle =
    '<style>html,body{margin:0;padding:16px;min-height:100%;width:100%;display:flex;align-items:center;justify-content:center;background:transparent;box-sizing:border-box;}svg{max-width:100%;max-height:100%;height:auto;display:block;}</style>';

  return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}${layoutStyle}</head><body>${sanitizedSvg}</body></html>`;
}

/** Safely parses and pretty-prints JSON text. */
export function safeParseJson(raw: string): JsonParseResult {
  try {
    const value: unknown = JSON.parse(raw);
    return {
      ok: true,
      value,
      formatted: JSON.stringify(value, null, 2),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Parses unified diff text into structured rows with exact old/new line numbers and change stats. */
export function parseUnifiedDiff(raw: string): ParsedUnifiedDiff {
  const rawLines = String(raw ?? '').replace(/\r\n/g, '\n').split('\n');
  const lines: UnifiedDiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  let added = 0;
  let removed = 0;
  let hunks = 0;

  for (const line of rawLines) {
    const hunkMatch = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/);
    if (hunkMatch) {
      oldLine = Number.parseInt(hunkMatch[1], 10);
      newLine = Number.parseInt(hunkMatch[2], 10);
      inHunk = true;
      hunks += 1;
      lines.push({
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        sigil: '@@',
        text: line,
      });
      continue;
    }

    if (
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode ') ||
      line.startsWith('deleted file mode ') ||
      line.startsWith('rename from ') ||
      line.startsWith('rename to ')
    ) {
      inHunk = false;
      lines.push({
        kind: 'meta',
        oldLine: null,
        newLine: null,
        sigil: '·',
        text: line,
      });
      continue;
    }

    if (line.startsWith('+') && !line.startsWith('+++')) {
      added += 1;
      lines.push({
        kind: 'add',
        oldLine: null,
        newLine: inHunk ? newLine : null,
        sigil: '+',
        text: line.slice(1),
      });
      if (inHunk) newLine += 1;
      continue;
    }

    if (line.startsWith('-') && !line.startsWith('---')) {
      removed += 1;
      lines.push({
        kind: 'del',
        oldLine: inHunk ? oldLine : null,
        newLine: null,
        sigil: '-',
        text: line.slice(1),
      });
      if (inHunk) oldLine += 1;
      continue;
    }

    if (line.startsWith('\\ No newline at end of file')) {
      lines.push({
        kind: 'meta',
        oldLine: null,
        newLine: null,
        sigil: '\\',
        text: line,
      });
      continue;
    }

    const stripped = line.startsWith(' ') ? line.slice(1) : line;
    lines.push({
      kind: 'context',
      oldLine: inHunk ? oldLine : null,
      newLine: inHunk ? newLine : null,
      sigil: ' ',
      text: stripped,
    });
    if (inHunk) {
      oldLine += 1;
      newLine += 1;
    }
  }

  return { lines, added, removed, hunks };
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

/** Parses Markdown into safe structured blocks for pure React rendering (no HTML injection). */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const srcLines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < srcLines.length) {
    const line = srcLines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = trimmed.match(/^(```|~~~)\s*([A-Za-z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const language = fenceMatch[2] || 'text';
      const codeLines: string[] = [];
      i += 1;
      while (i < srcLines.length && !srcLines[i].trim().startsWith(fence)) {
        codeLines.push(srcLines[i]);
        i += 1;
      }
      if (i < srcLines.length) i += 1;
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    // Pipe table (header + separator row)
    if (
      trimmed.includes('|') &&
      i + 1 < srcLines.length &&
      /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(srcLines[i + 1])
    ) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < srcLines.length && srcLines[i].trim().includes('|')) {
        rows.push(splitTableRow(srcLines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < srcLines.length && srcLines[i].trim().startsWith('>')) {
        quoteLines.push(srcLines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < srcLines.length && /^[-*+]\s+/.test(srcLines[i].trim())) {
        items.push(srcLines[i].trim().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < srcLines.length && /^\d+[.)]\s+/.test(srcLines[i].trim())) {
        items.push(srcLines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const paraLines: string[] = [];
    while (i < srcLines.length) {
      const cur = srcLines[i].trim();
      if (
        !cur ||
        /^(```|~~~)/.test(cur) ||
        /^#{1,4}\s+/.test(cur) ||
        cur.startsWith('>') ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+[.)]\s+/.test(cur) ||
        /^(?:[-*_]\s*){3,}$/.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
    }
  }

  return blocks;
}

/** Produces a clean suggested filename for exporting an artifact to disk. */
export function suggestArtifactFilename(
  artifact: PreviewArtifact,
  resolvedKind: ArtifactPreviewKind,
): string {
  const extByKind: Record<ArtifactPreviewKind, string> = {
    html: '.html',
    svg: '.svg',
    markdown: '.md',
    json: '.json',
    diff: '.diff',
  };
  const candidate = (artifact.filename || artifact.title || 'artifact').trim();
  const baseName = candidate.split(/[\\/]/).pop() || 'artifact';
  const safeName = baseName.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+/, '') || 'artifact';
  if (/\.[A-Za-z0-9]{1,8}$/.test(safeName)) return safeName;
  return `${safeName}${extByKind[resolvedKind]}`;
}

function formatBytesCompact(text: string): string {
  const bytes =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(text).length
      : text.length;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/* ============================================================================
 * 3. Bilingual Copy & Clipboard / Export Bridges
 * ========================================================================== */

interface PreviewPaneCopy {
  paneAria: string;
  previewTab: string;
  sourceTab: string;
  copyBtn: string;
  copiedBtn: string;
  exportBtn: string;
  exportedBtn: string;
  closeAria: string;
  sandboxBadge: string;
  sandboxTooltip: string;
  linesLabel: (count: number) => string;
  jsonTreeTab: string;
  jsonCodeTab: string;
  jsonExpandAll: string;
  jsonCollapseAll: string;
  jsonInvalidTitle: string;
  svgBgChecker: string;
  svgBgLight: string;
  svgBgDark: string;
  kindLabels: Record<ArtifactPreviewKind, string>;
  untitled: string;
}

const PREVIEW_PANE_COPY: Record<'zh' | 'en', PreviewPaneCopy> = {
  zh: {
    paneAria: '内嵌产物实时预览侧栏',
    previewTab: '预览',
    sourceTab: '源码',
    copyBtn: '复制',
    copiedBtn: '已复制',
    exportBtn: '导出',
    exportedBtn: '已导出',
    closeAria: '关闭产物预览（Esc）',
    sandboxBadge: '静态沙箱',
    sandboxTooltip: '严格使用 iframe sandbox="" 且禁用脚本与外连请求',
    linesLabel: (count) => `${count} 行`,
    jsonTreeTab: '结构树',
    jsonCodeTab: '格式化',
    jsonExpandAll: '全部展开',
    jsonCollapseAll: '全部折叠',
    jsonInvalidTitle: 'JSON 语法解析失败，已展示原始内容',
    svgBgChecker: '棋盘格',
    svgBgLight: '浅底',
    svgBgDark: '深底',
    kindLabels: {
      html: 'HTML',
      svg: 'SVG',
      markdown: 'Markdown',
      json: 'JSON',
      diff: 'Diff',
    },
    untitled: '未命名产物',
  },
  en: {
    paneAria: 'Embedded Live Artifact Preview Pane',
    previewTab: 'Preview',
    sourceTab: 'Source',
    copyBtn: 'Copy',
    copiedBtn: 'Copied',
    exportBtn: 'Export',
    exportedBtn: 'Exported',
    closeAria: 'Close artifact preview (Esc)',
    sandboxBadge: 'Sandboxed',
    sandboxTooltip: 'Rendered inside strict iframe sandbox="" with scripts and external requests disabled',
    linesLabel: (count) => `${count} ${count === 1 ? 'line' : 'lines'}`,
    jsonTreeTab: 'Tree',
    jsonCodeTab: 'Formatted',
    jsonExpandAll: 'Expand all',
    jsonCollapseAll: 'Collapse all',
    jsonInvalidTitle: 'Invalid JSON syntax — showing raw content',
    svgBgChecker: 'Checker',
    svgBgLight: 'Light',
    svgBgDark: 'Dark',
    kindLabels: {
      html: 'HTML',
      svg: 'SVG',
      markdown: 'Markdown',
      json: 'JSON',
      diff: 'Diff',
    },
    untitled: 'Untitled Artifact',
  },
};

function kindBadgeTone(kind: ArtifactPreviewKind): StatusTone {
  switch (kind) {
    case 'html':
      return 'warning';
    case 'svg':
      return 'info';
    case 'json':
      return 'success';
    case 'diff':
      return 'danger';
    default:
      return 'neutral';
  }
}

async function copyRawContent(content: string): Promise<boolean> {
  try {
    const bridge = typeof window !== 'undefined' ? window.electronAPI?.writeClipboardText : undefined;
    if (typeof bridge === 'function') {
      await bridge(content);
      return true;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(content);
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

async function exportArtifactContent(content: string, suggestedFilename: string): Promise<boolean> {
  try {
    const bridge = typeof window !== 'undefined' ? window.electronAPI?.exportTextFile : undefined;
    if (typeof bridge === 'function') {
      const res = await bridge({ content, suggestedFilename });
      return Boolean(res?.ok);
    }
  } catch {
    /* fallback to Blob */
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  try {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = suggestedFilename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

/* ============================================================================
 * 4. Sub-Renderers (Markdown Inline/Block, JSON Tree, Diff, Source)
 * ========================================================================== */

function renderMarkdownInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      parts.push(<code key={`c-${keyIdx}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**')) {
      parts.push(<strong key={`b-${keyIdx}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      parts.push(<em key={`i-${keyIdx}`}>{token.slice(1, -1)}</em>);
    } else if (match[2] && match[3]) {
      parts.push(
        <span
          key={`l-${keyIdx}`}
          className="underline decoration-border-strong underline-offset-2 text-info"
          title={match[3]}
        >
          {match[2]}
        </span>,
      );
    }
    keyIdx += 1;
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function MarkdownPreviewView({ content }: { content: string }): React.JSX.Element {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  return (
    <div className="acf-eap-markdown" data-testid="eap-markdown-preview">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading': {
            const inner = renderMarkdownInline(block.text);
            if (block.level === 1) return <h1 key={idx}>{inner}</h1>;
            if (block.level === 2) return <h2 key={idx}>{inner}</h2>;
            if (block.level === 3) return <h3 key={idx}>{inner}</h3>;
            return <h4 key={idx}>{inner}</h4>;
          }
          case 'code':
            return (
              <div key={idx} className="acf-eap-md-codeblock">
                <div className="acf-eap-md-codeblock-head">
                  <span>{block.language}</span>
                </div>
                <pre>
                  <code>{block.code}</code>
                </pre>
              </div>
            );
          case 'list':
            return block.ordered ? (
              <ol key={idx}>
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderMarkdownInline(item)}</li>
                ))}
              </ol>
            ) : (
              <ul key={idx}>
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderMarkdownInline(item)}</li>
                ))}
              </ul>
            );
          case 'blockquote':
            return (
              <blockquote key={idx}>
                {block.lines.map((line, lineIdx) => (
                  <p key={lineIdx}>{renderMarkdownInline(line)}</p>
                ))}
              </blockquote>
            );
          case 'table':
            return (
              <div key={idx} className="acf-eap-md-table-wrap">
                <table className="acf-eap-md-table">
                  <thead>
                    <tr>
                      {block.headers.map((header, hIdx) => (
                        <th key={hIdx}>{renderMarkdownInline(header)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx}>{renderMarkdownInline(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'hr':
            return <hr key={idx} />;
          default:
            return <p key={idx}>{renderMarkdownInline(block.text)}</p>;
        }
      })}
    </div>
  );
}

interface JsonTreeNodeProps {
  name?: string;
  value: unknown;
  path: string;
  depth: number;
  collapsed: ReadonlySet<string>;
  onToggle: (path: string) => void;
}

function JsonTreeNode({
  name,
  value,
  path,
  depth,
  collapsed,
  onToggle,
}: JsonTreeNodeProps): React.JSX.Element {
  const indentStyle = { paddingLeft: depth > 0 ? 14 : 0 };
  const label =
    name !== undefined ? (
      <>
        <span className="acf-eap-json-key">&quot;{name}&quot;</span>
        <span className="acf-eap-json-punct">: </span>
      </>
    ) : null;

  if (value === null) {
    return (
      <div style={indentStyle}>
        {label}
        <span className="acf-eap-json-null">null</span>
      </div>
    );
  }
  if (typeof value === 'string') {
    return (
      <div style={indentStyle}>
        {label}
        <span className="acf-eap-json-string">{JSON.stringify(value)}</span>
      </div>
    );
  }
  if (typeof value === 'number') {
    return (
      <div style={indentStyle}>
        {label}
        <span className="acf-eap-json-number tabular-nums">{String(value)}</span>
      </div>
    );
  }
  if (typeof value === 'boolean') {
    return (
      <div style={indentStyle}>
        {label}
        <span className="acf-eap-json-boolean">{String(value)}</span>
      </div>
    );
  }

  const isArray = Array.isArray(value);
  const entries: Array<[string, unknown]> = isArray
    ? value.map((item, idx) => [String(idx), item])
    : Object.entries(value as Record<string, unknown>);
  const openBracket = isArray ? '[' : '{';
  const closeBracket = isArray ? ']' : '}';

  if (entries.length === 0) {
    return (
      <div style={indentStyle}>
        {label}
        <span className="acf-eap-json-punct">
          {openBracket}
          {closeBracket}
        </span>
      </div>
    );
  }

  const isCollapsed = collapsed.has(path);

  return (
    <div style={indentStyle}>
      <button
        type="button"
        className="acf-eap-json-toggle"
        aria-expanded={!isCollapsed}
        onClick={() => onToggle(path)}
      >
        {isCollapsed ? (
          <ChevronRight className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
        ) : (
          <ChevronDown className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
        )}
        {label}
        <span className="acf-eap-json-punct">
          {openBracket}
          {isCollapsed ? ` … ${entries.length} ${closeBracket}` : ''}
        </span>
      </button>
      {!isCollapsed ? (
        <div>
          {entries.map(([childKey, childVal]) => (
            <JsonTreeNode
              key={`${path}.${childKey}`}
              name={isArray ? undefined : childKey}
              value={childVal}
              path={`${path}.${childKey}`}
              depth={depth + 1}
              collapsed={collapsed}
              onToggle={onToggle}
            />
          ))}
          <div className="acf-eap-json-punct">{closeBracket}</div>
        </div>
      ) : null}
    </div>
  );
}

function collectCollapsibleJsonPaths(value: unknown, path: string, out: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  const entries = Array.isArray(value)
    ? value.map((v, idx) => [String(idx), v] as const)
    : Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return;
  out.add(path);
  for (const [k, v] of entries) {
    collectCollapsibleJsonPaths(v, `${path}.${k}`, out);
  }
}

function JsonPreviewView({
  content,
  copy,
}: {
  content: string;
  copy: PreviewPaneCopy;
}): React.JSX.Element {
  const parsed = useMemo(() => safeParseJson(content), [content]);
  const [subMode, setSubMode] = useState<'tree' | 'code'>('tree');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const handleToggle = useCallback((path: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  if (!parsed.ok) {
    return (
      <div className="space-y-2.5" data-testid="eap-json-invalid">
        <div
          role="alert"
          className="flex items-start gap-2 rounded-control border border-danger/30 bg-danger-soft px-3 py-2 text-ui-xs text-danger"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <div className="font-medium">{copy.jsonInvalidTitle}</div>
            <div className="font-mono opacity-90">{parsed.error}</div>
          </div>
        </div>
        <RawSourceView content={content} />
      </div>
    );
  }

  return (
    <div className="space-y-2.5" data-testid="eap-json-preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="acf-eap-segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'tree'}
            data-active={subMode === 'tree' ? 'true' : 'false'}
            className="acf-eap-segmented-btn"
            onClick={() => setSubMode('tree')}
          >
            {copy.jsonTreeTab}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'code'}
            data-active={subMode === 'code' ? 'true' : 'false'}
            className="acf-eap-segmented-btn"
            onClick={() => setSubMode('code')}
          >
            {copy.jsonCodeTab}
          </button>
        </div>

        {subMode === 'tree' ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setCollapsed(new Set())}
            >
              {copy.jsonExpandAll}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                const all = new Set<string>();
                collectCollapsibleJsonPaths(parsed.value, '$', all);
                all.delete('$');
                setCollapsed(all);
              }}
            >
              {copy.jsonCollapseAll}
            </Button>
          </div>
        ) : null}
      </div>

      {subMode === 'tree' ? (
        <div className="acf-eap-json-tree" data-testid="eap-json-tree">
          <JsonTreeNode
            value={parsed.value}
            path="$"
            depth={0}
            collapsed={collapsed}
            onToggle={handleToggle}
          />
        </div>
      ) : (
        <RawSourceView content={parsed.formatted} />
      )}
    </div>
  );
}

function DiffPreviewView({ diff }: { diff: ParsedUnifiedDiff }): React.JSX.Element {
  return (
    <div className="acf-eap-diff-container" data-testid="eap-diff-preview">
      {diff.lines.map((row, idx) => (
        <div key={idx} className="acf-eap-diff-row" data-kind={row.kind}>
          <span className="acf-eap-diff-ln">{row.oldLine ?? ''}</span>
          <span className="acf-eap-diff-ln">{row.newLine ?? ''}</span>
          <span className="acf-eap-diff-sigil">{row.sigil}</span>
          <span className="acf-eap-diff-code">{row.text || ' '}</span>
        </div>
      ))}
    </div>
  );
}

function RawSourceView({ content }: { content: string }): React.JSX.Element {
  const lines = useMemo(() => String(content ?? '').replace(/\r\n/g, '\n').split('\n'), [content]);
  return (
    <pre className="acf-eap-source-block" data-testid="eap-source-view">
      {lines.map((line, idx) => (
        <div key={idx} className="acf-eap-source-line">
          <span className="acf-eap-source-ln">{idx + 1}</span>
          <span className="acf-eap-source-code">{line || ' '}</span>
        </div>
      ))}
    </pre>
  );
}

function KindIcon({ kind }: { kind: ArtifactPreviewKind }): React.JSX.Element {
  switch (kind) {
    case 'html':
      return <FileCode className="size-3.5 shrink-0 text-warning" aria-hidden="true" />;
    case 'svg':
      return <ImageIcon className="size-3.5 shrink-0 text-info" aria-hidden="true" />;
    case 'json':
      return <Braces className="size-3.5 shrink-0 text-success" aria-hidden="true" />;
    case 'diff':
      return <FileDiff className="size-3.5 shrink-0 text-danger" aria-hidden="true" />;
    default:
      return <FileText className="size-3.5 shrink-0 text-fg-secondary" aria-hidden="true" />;
  }
}

/* ============================================================================
 * 5. Main Embedded Artifact Preview Pane Component
 * ========================================================================== */

export function EmbeddedArtifactPreviewPane({
  open = true,
  artifact,
  onClose,
  onCopy,
  onExport,
  defaultMode = 'preview',
  locale,
  className,
  width,
}: EmbeddedArtifactPreviewPaneProps): React.JSX.Element | null {
  const effectiveLocale: 'zh' | 'en' = locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = PREVIEW_PANE_COPY[effectiveLocale];

  const [viewMode, setViewMode] = useState<ArtifactPreviewViewMode>(defaultMode);
  const [svgBackdrop, setSvgBackdrop] = useState<SvgBackdropMode>('checker');
  const [copied, setCopied] = useState(false);
  const [exported, setExported] = useState(false);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Reset feedback badges cleanly when switching artifact
  useEffect(() => {
    setCopied(false);
    setExported(false);
  }, [artifact?.id, artifact?.filename, artifact?.content]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      if (exportTimerRef.current !== null) clearTimeout(exportTimerRef.current);
    },
    [],
  );

  // Escape key closes the side pane cleanly while honoring IME composition
  useEffect(() => {
    if (!open || !artifact || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!shouldDismissOnEscape(event, true)) return;
      event.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, artifact]);

  const resolvedKind = useMemo<ArtifactPreviewKind>(
    () =>
      artifact
        ? detectArtifactKind(artifact.content, artifact.filename, artifact.kind)
        : 'markdown',
    [artifact],
  );

  const parsedDiff = useMemo<ParsedUnifiedDiff | null>(
    () => (artifact && resolvedKind === 'diff' ? parseUnifiedDiff(artifact.content) : null),
    [artifact, resolvedKind],
  );

  const sandboxedSrcDoc = useMemo<string>(() => {
    if (!artifact) return '';
    if (resolvedKind === 'html') return buildSandboxedHtmlSrcDoc(artifact.content);
    if (resolvedKind === 'svg') return buildSandboxedSvgSrcDoc(artifact.content);
    return '';
  }, [artifact, resolvedKind]);

  const lineCount = useMemo(() => {
    if (!artifact || !artifact.content) return 0;
    return artifact.content.replace(/\r\n/g, '\n').split('\n').length;
  }, [artifact]);

  const handleCopy = useCallback(async (): Promise<void> => {
    if (!artifact) return;
    const ok = await copyRawContent(artifact.content);
    await onCopy?.(artifact.content, artifact);
    if (ok || onCopy) {
      setCopied(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    }
  }, [artifact, onCopy]);

  const handleExport = useCallback(async (): Promise<void> => {
    if (!artifact) return;
    const filename = suggestArtifactFilename(artifact, resolvedKind);
    let ok = false;
    if (onExport) {
      await onExport(artifact.content, filename, artifact);
      ok = true;
    } else {
      ok = await exportArtifactContent(artifact.content, filename);
    }
    if (ok) {
      setExported(true);
      if (exportTimerRef.current !== null) clearTimeout(exportTimerRef.current);
      exportTimerRef.current = setTimeout(() => {
        setExported(false);
        exportTimerRef.current = null;
      }, 2200);
    }
  }, [artifact, onExport, resolvedKind]);

  if (!open || !artifact) return null;

  const displayTitle = artifact.title || artifact.filename || copy.untitled;
  const isSandboxedKind = resolvedKind === 'html' || resolvedKind === 'svg';

  return (
    <aside
      aria-label={copy.paneAria}
      data-testid="embedded-artifact-preview-pane"
      data-artifact-kind={resolvedKind}
      data-view-mode={viewMode}
      style={width !== undefined ? { width } : undefined}
      className={cn('acf-eap-pane h-full w-full max-w-xl', className)}
    >
      {/* ── Top Header ── */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-header px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <KindIcon kind={resolvedKind} />
          <div className="min-w-0">
            <div
              className="truncate text-ui-sm font-semibold text-fg-primary"
              title={displayTitle}
              data-testid="eap-title"
            >
              {displayTitle}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-ui-xs tabular-nums text-fg-muted">
              <Badge tone={kindBadgeTone(resolvedKind)} size="sm" data-testid="eap-kind-badge">
                {copy.kindLabels[resolvedKind]}
              </Badge>
              <span>{copy.linesLabel(lineCount)}</span>
              <span>·</span>
              <span>{formatBytesCompact(artifact.content)}</span>
              {parsedDiff ? (
                <>
                  <span className="text-success font-mono">+{parsedDiff.added}</span>
                  <span className="text-danger font-mono">-{parsedDiff.removed}</span>
                </>
              ) : null}
              {isSandboxedKind ? (
                <Badge
                  tone="success"
                  size="sm"
                  title={copy.sandboxTooltip}
                  data-testid="eap-sandbox-badge"
                >
                  <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                  <span>{copy.sandboxBadge}</span>
                </Badge>
              ) : null}
            </div>
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={copy.closeAria}
          title={copy.closeAria}
          data-testid="eap-close-btn"
          className="shrink-0 gap-1.5"
          onClick={onClose}
        >
          <Kbd>Esc</Kbd>
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      {/* ── Action Toolbar ── */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface px-3.5 py-2">
        <div className="acf-eap-segmented" role="tablist" aria-label={copy.paneAria}>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'preview'}
            data-active={viewMode === 'preview' ? 'true' : 'false'}
            data-testid="eap-mode-preview"
            className="acf-eap-segmented-btn"
            onClick={() => setViewMode('preview')}
          >
            <Eye className="size-3" aria-hidden="true" />
            <span>{copy.previewTab}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'source'}
            data-active={viewMode === 'source' ? 'true' : 'false'}
            data-testid="eap-mode-source"
            className="acf-eap-segmented-btn"
            onClick={() => setViewMode('source')}
          >
            <Code2 className="size-3" aria-hidden="true" />
            <span>{copy.sourceTab}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {viewMode === 'preview' && resolvedKind === 'svg' ? (
            <div className="acf-eap-segmented" data-testid="eap-svg-backdrop-switch">
              {(
                [
                  ['checker', copy.svgBgChecker],
                  ['surface', copy.svgBgLight],
                  ['dark', copy.svgBgDark],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  data-active={svgBackdrop === mode ? 'true' : 'false'}
                  className="acf-eap-segmented-btn"
                  onClick={() => setSvgBackdrop(mode)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}

          <Button
            type="button"
            variant={copied ? 'success' : 'secondary'}
            size="xs"
            data-testid="eap-copy-btn"
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <Check className="size-3" aria-hidden="true" />
            ) : (
              <Copy className="size-3" aria-hidden="true" />
            )}
            <span>{copied ? copy.copiedBtn : copy.copyBtn}</span>
          </Button>

          <Button
            type="button"
            variant={exported ? 'success' : 'secondary'}
            size="xs"
            data-testid="eap-export-btn"
            onClick={() => void handleExport()}
          >
            {exported ? (
              <Check className="size-3" aria-hidden="true" />
            ) : (
              <Download className="size-3" aria-hidden="true" />
            )}
            <span>{exported ? copy.exportedBtn : copy.exportBtn}</span>
          </Button>
        </div>
      </div>

      {/* ── Body ── */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3.5">
        {viewMode === 'source' ? (
          <RawSourceView content={artifact.content} />
        ) : resolvedKind === 'html' ? (
          <div className="acf-eap-iframe-wrap" data-testid="eap-html-preview">
            <iframe
              title={displayTitle}
              sandbox={STRICT_IFRAME_SANDBOX}
              referrerPolicy="no-referrer"
              srcDoc={sandboxedSrcDoc}
              className="acf-eap-iframe"
              data-testid="eap-sandboxed-iframe"
            />
          </div>
        ) : resolvedKind === 'svg' ? (
          <div
            className="acf-eap-iframe-wrap"
            data-canvas={svgBackdrop}
            data-testid="eap-svg-preview"
          >
            <iframe
              title={displayTitle}
              sandbox={STRICT_IFRAME_SANDBOX}
              referrerPolicy="no-referrer"
              srcDoc={sandboxedSrcDoc}
              className="acf-eap-iframe"
              data-testid="eap-sandboxed-iframe"
            />
          </div>
        ) : resolvedKind === 'json' ? (
          <JsonPreviewView content={artifact.content} copy={copy} />
        ) : resolvedKind === 'diff' && parsedDiff ? (
          <DiffPreviewView diff={parsedDiff} />
        ) : (
          <MarkdownPreviewView content={artifact.content} />
        )}
      </div>
    </aside>
  );
}

export default EmbeddedArtifactPreviewPane;
