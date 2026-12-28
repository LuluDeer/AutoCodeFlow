/**
 * 产物格式嗅探工具：综合文件名扩展名、MIME 类型、后端 kind 分类与正文内容特征，
 * 判定应分发至哪类专业富文本预览器。
 */

export type ArtifactRichFormat =
  | 'csv'
  | 'tsv'
  | 'json'
  | 'markdown'
  | 'diff'
  | 'html'
  | 'svg'
  | 'image'
  | 'text'
  | 'binary';

export interface ArtifactFormatInput {
  name?: string | null;
  mimeType?: string | null;
  kind?: 'text' | 'image' | 'binary' | null;
  content?: string | null;
}

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'ico',
  'avif',
]);

const CODE_OR_PLAIN_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'sh',
  'bash',
  'zsh',
  'go',
  'rs',
  'java',
  'kt',
  'c',
  'cpp',
  'h',
  'hpp',
  'cs',
  'rb',
  'php',
  'sql',
  'yaml',
  'yml',
  'toml',
  'ini',
  'env',
  'css',
  'scss',
  'less',
  'xml',
]);

function extractExtension(name?: string | null): string {
  if (!name) return '';
  const base = name.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function normalizeMime(mimeType?: string | null): string {
  if (!mimeType) return '';
  return mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
}

function looksLikeBinaryText(content: string): boolean {
  const sample = content.slice(0, 4096);
  let suspicious = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code === 0) return true;
    if (code < 0x09 || (code > 0x0d && code < 0x20)) suspicious++;
  }
  return sample.length > 0 && suspicious / sample.length > 0.15;
}

function looksLikeSvg(trimmed: string): boolean {
  return /^(?:<\?xml[\s\S]{0,200}?\?>\s*)?(?:<!--[\s\S]{0,200}?-->\s*)*<svg[\s>]/i.test(trimmed);
}

function looksLikeHtml(trimmed: string): boolean {
  return /^(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>])/i.test(trimmed);
}

function looksLikeDiff(content: string): boolean {
  const lines = content.replace(/\r\n?/g, '\n').split('\n').slice(0, 40);
  if (lines.some((line) => line.startsWith('diff --git '))) return true;
  const hasOldHeader = lines.some((line) => line.startsWith('--- '));
  const hasNewHeader = lines.some((line) => line.startsWith('+++ '));
  const hasHunk = lines.some((line) => /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/.test(line));
  return hasHunk && (hasOldHeader || hasNewHeader);
}

function looksLikeJson(trimmed: string): boolean {
  if (trimmed.length === 0 || trimmed.length > 2_000_000) return false;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (!((first === '{' && last === '}') || (first === '[' && last === ']'))) {
    return false;
  }
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function countDelimitedFields(line: string, delimiter: ',' | '\t'): number {
  let count = 1;
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      count++;
    }
  }
  return count;
}

function looksLikeDelimited(content: string, delimiter: ',' | '\t'): boolean {
  const lines = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .slice(0, 10);
  if (lines.length < 2) return false;
  // 排除 GFM 表格与代码行
  if (lines[0].trim().startsWith('|')) return false;
  const expected = countDelimitedFields(lines[0], delimiter);
  if (expected < 2) return false;
  for (let i = 1; i < lines.length; i++) {
    if (countDelimitedFields(lines[i], delimiter) !== expected) return false;
  }
  return true;
}

function looksLikeMarkdown(content: string): boolean {
  const sample = content.slice(0, 8192).replace(/\r\n?/g, '\n');
  let signals = 0;
  if (/^#{1,6}\s+\S/m.test(sample)) signals++;
  if (/^\s*```/m.test(sample)) signals++;
  if (/^\|?.+\|.+\n\|?\s*:?-{1,}:?\s*\|/m.test(sample)) signals += 2;
  if (/\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/.test(sample)) signals++;
  if (/^\s*[-*]\s+\S/m.test(sample)) signals++;
  return signals >= 2;
}

/**
 * 嗅探产物富文本格式：
 * 优先级 = 显式二进制 → SVG / 图片 → 强扩展名 → 强 MIME → 文本内容特征嗅探 → 兜底 text/binary。
 */
export function detectArtifactFormat(input: ArtifactFormatInput): ArtifactRichFormat {
  const ext = extractExtension(input.name);
  const mime = normalizeMime(input.mimeType);
  const content = input.content ?? null;

  if (input.kind === 'binary') return 'binary';

  // SVG 优先于通用图片（兼顾文本源码和图像渲染）
  if (ext === 'svg' || mime === 'image/svg+xml') return 'svg';

  // 光栅图片
  if (IMAGE_EXTENSIONS.has(ext) || mime.startsWith('image/') || input.kind === 'image') {
    return 'image';
  }

  // 强扩展名映射
  if (ext === 'csv') return 'csv';
  if (ext === 'tsv' || ext === 'tab') return 'tsv';
  if (ext === 'json' || ext === 'jsonl' || ext === 'ndjson') return 'json';
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'markdown';
  if (ext === 'diff' || ext === 'patch') return 'diff';
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml') return 'html';

  // 强 MIME 映射
  if (mime === 'text/csv' || mime === 'application/csv') return 'csv';
  if (mime === 'text/tab-separated-values' || mime === 'text/tsv') return 'tsv';
  if (mime === 'application/json' || mime === 'text/json' || mime.endsWith('+json')) return 'json';
  if (mime === 'text/markdown' || mime === 'text/x-markdown') return 'markdown';
  if (mime === 'text/x-diff' || mime === 'text/x-patch') return 'diff';
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html';

  if (content === null) {
    return mime === 'application/octet-stream' ? 'binary' : 'text';
  }

  // 已知编程语言源码扩展名直接归入 text，避免把代码中的逗号或 # 注释误判成 CSV/Markdown
  if (CODE_OR_PLAIN_EXTENSIONS.has(ext)) {
    return 'text';
  }

  if (input.kind !== 'text' && looksLikeBinaryText(content)) {
    return 'binary';
  }

  const trimmed = content.trim();
  if (!trimmed) return 'text';

  if (looksLikeSvg(trimmed)) return 'svg';
  if (looksLikeHtml(trimmed)) return 'html';
  if (looksLikeDiff(content)) return 'diff';
  if (looksLikeJson(trimmed)) return 'json';
  if (looksLikeDelimited(content, '\t')) return 'tsv';
  if (looksLikeDelimited(content, ',')) return 'csv';
  if (looksLikeMarkdown(content)) return 'markdown';

  return 'text';
}

/**
 * 判断预览字节是否已截断（按 UTF-8 字节数口径，与 previewHelpers 保持一致，避免中文/emoji 误报）。
 */
export function isRichPreviewTruncated(input: {
  truncated?: boolean;
  size?: number;
  content?: string | null;
}): boolean {
  if (input.truncated) return true;
  if (typeof input.size !== 'number' || input.size <= 0) return false;
  if (input.content == null) return false;
  return input.size > new TextEncoder().encode(input.content).length;
}
