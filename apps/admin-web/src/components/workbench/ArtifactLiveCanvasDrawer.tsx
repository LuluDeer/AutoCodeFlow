// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1464 > 900、ArtifactLiveCanvasDrawer@L907 函数体 697 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 交互式产物实时预览与源码/分屏/版本对比画布抽屉（Workbench Artifact Live Canvas）。
 *
 * 核心能力：
 * 1. 三段式视图切换：预览（Preview）/ 源码（Source）/ 分屏（Split，宽屏 50/50 左右对照）；
 * 2. 版本对比（Diff）开关：传入 `previousContent` 时提供内联统一行级差异（含增删计数与 +/- 槽位）；
 * 3. 智能安全渲染器：
 *    - `html` / `svg`：严格复用 `SandboxedHtmlPreview`（`sandbox="allow-scripts"`，零 `dangerouslySetInnerHTML`）；
 *    - `mermaid`：复用 `MermaidDiagramCard` 离线 SVG 渲染与缩放导出；
 *    - `markdown`：复用 `MarkdownView` 安全 GFM 渲染；
 *    - `json`：带语法校验徽标的可折叠结构化树与格式化视图（复用 `JsonTreePreview`）；
 *    - `csv`：可搜索排序的交互数据表（上限前 200 行）+ 列数/行数徽标（复用 `CsvTablePreview`）；
 *    - `code` / `text`：带行号与软换行开关的等宽源码视图；
 * 4. 快捷操作栏：复制、按类型自动补全后缀下载、沉淀至知识库回调、字节/行数统计徽标、Escape 快捷关闭。
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Drawer, Empty, Segmented, Space, Spin, Tooltip } from 'antd';
import {
  AlignLeftOutlined,
  BookOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CodeOutlined,
  ColumnWidthOutlined,
  CopyOutlined,
  DiffOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  EyeOutlined,
  FileMarkdownOutlined,
  FileTextOutlined,
  Html5Outlined,
  PartitionOutlined,
  SafetyCertificateOutlined,
  TableOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { formatDateTime } from '../../utils/timeFormat';
import type { CanvasVersionSnapshot } from './CanvasVersionScrubber';

const CanvasVersionScrubber = lazy(() => import('./CanvasVersionScrubber'));
import { message } from '../../utils/toast';
import MarkdownView from '../MarkdownView';
import MermaidDiagramCard from '../markdown/MermaidDiagramCard';
import CsvTablePreview from '../rich-preview/CsvTablePreview';
import JsonTreePreview from '../rich-preview/JsonTreePreview';
import SandboxedHtmlPreview from '../rich-preview/SandboxedHtmlPreview';
import {
  detectDelimiter,
  downloadTextFile,
  parseDelimitedTable,
} from '../rich-preview/csv-table.util';
import './artifact-live-canvas.css';

export type ArtifactLiveCanvasKind =
  | 'markdown'
  | 'html'
  | 'svg'
  | 'mermaid'
  | 'json'
  | 'csv'
  | 'code'
  | 'text';

export type ArtifactLiveViewMode = 'preview' | 'source' | 'split';

export interface ArtifactLiveCanvasItem {
  id: string;
  title: string;
  content: string;
  language?: string;
  kind?: ArtifactLiveCanvasKind;
  version?: number;
  updatedAt?: string;
}

export interface ArtifactLiveCanvasDrawerProps {
  open: boolean;
  onClose: () => void;
  artifact: ArtifactLiveCanvasItem | null;
  previousContent?: string | null;
  /** Optional chronological artifact version snapshots (`v1`..`vN`) for version scrubbing. */
  versions?: readonly CanvasVersionSnapshot[];
  /** Optional controlled active version ID when `versions` is provided. */
  activeVersionId?: string;
  /** Optional callback invoked when operator scrubs/selects a snapshot version. */
  onSelectVersion?: (version: CanvasVersionSnapshot) => void;
  /** Optional callback invoked when operator clicks "Restore This Version". */
  onRestoreVersion?: (versionId: string, version: CanvasVersionSnapshot) => void | Promise<void>;
  /** Loading state for version restore action. */
  restoringVersion?: boolean;
  /** Optional loading state while artifact preview content is being fetched. */
  loading?: boolean;
  /** Optional blob/object image URL for image or SVG previews when text content is absent. */
  imageUrl?: string | null;
  onCopy?: (text: string) => void;
  onDownload?: (artifact: ArtifactLiveCanvasItem) => void;
  onPromoteToKb?: (artifact: ArtifactLiveCanvasItem) => void;
  defaultViewMode?: ArtifactLiveViewMode;
  width?: number | string;
}

export interface UnifiedDiffEntry {
  type: 'context' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface UnifiedDiffResult {
  entries: UnifiedDiffEntry[];
  added: number;
  removed: number;
  unchanged: number;
  identical: boolean;
}

export const CSV_LIVE_PREVIEW_MAX_ROWS = 200;

const DIFF_DP_CELL_LIMIT = 240_000;
const DIFF_CONTEXT_RADIUS = 2;

const CODE_LANG_EXTENSIONS: Record<string, string> = {
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  js: 'js',
  javascript: 'js',
  jsx: 'jsx',
  py: 'py',
  python: 'py',
  go: 'go',
  golang: 'go',
  rs: 'rs',
  rust: 'rs',
  java: 'java',
  kt: 'kt',
  kotlin: 'kt',
  swift: 'swift',
  rb: 'rb',
  ruby: 'rb',
  php: 'php',
  c: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  h: 'h',
  hpp: 'hpp',
  cs: 'cs',
  csharp: 'cs',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  shell: 'sh',
  sql: 'sql',
  yaml: 'yaml',
  yml: 'yml',
  toml: 'toml',
  xml: 'xml',
  css: 'css',
  scss: 'scss',
  less: 'less',
  graphql: 'graphql',
  gql: 'graphql',
  dockerfile: 'dockerfile',
  ini: 'ini',
  conf: 'conf',
  diff: 'diff',
  patch: 'patch',
};

interface CanvasCopy {
  drawerFallbackTitle: string;
  emptyArtifact: string;
  emptyContent: string;
  loadingLabel: string;
  viewPreview: string;
  viewSource: string;
  viewSplit: string;
  viewDiff: string;
  panePreviewLabel: string;
  paneSourceLabel: string;
  copyBtn: string;
  copiedBtn: string;
  copiedToast: string;
  copyFailedToast: string;
  downloadBtn: string;
  downloadStartedToast: string;
  downloadTip: (fileName: string) => string;
  promoteToKbBtn: string;
  softWrapOn: string;
  softWrapOff: string;
  sandboxedLabel: string;
  jsonValidBadge: string;
  jsonInvalidBadge: string;
  jsonKeysCount: (count: number) => string;
  jsonItemsCount: (count: number) => string;
  jsonPrimitiveLabel: (kind: string) => string;
  csvColumnsBadge: (count: number) => string;
  csvRowsBadge: (shown: number, total: number, capped: boolean) => string;
  csvCapLimitHint: string;
  linesCount: (count: number) => string;
  statsLabel: (bytes: string, lines: number) => string;
  diffAddedLabel: (count: number) => string;
  diffRemovedLabel: (count: number) => string;
  diffUnchangedLabel: (count: number) => string;
  diffChangesOnly: string;
  diffFullContext: string;
  diffIdenticalNotice: string;
  diffSkippedLines: (count: number) => string;
  escCloseTip: string;
  updatedAtLabel: (formatted: string) => string;
  kindLabels: Record<ArtifactLiveCanvasKind, string>;
}

const ZH_COPY: CanvasCopy = {
  drawerFallbackTitle: '产物实时画布',
  emptyArtifact: '当前未选择可预览的产物',
  emptyContent: '产物内容为空',
  loadingLabel: '正在加载产物内容…',
  viewPreview: '预览',
  viewSource: '源码',
  viewSplit: '分屏',
  viewDiff: '版本对比',
  panePreviewLabel: '实时预览',
  paneSourceLabel: '源码视图',
  copyBtn: '复制',
  copiedBtn: '已复制',
  copiedToast: '已复制产物内容',
  copyFailedToast: '复制失败，请手动选中复制',
  downloadBtn: '下载',
  downloadStartedToast: '已开始下载产物文件',
  downloadTip: (fileName) => `下载 ${fileName}`,
  promoteToKbBtn: '沉淀至知识库',
  softWrapOn: '已开启换行',
  softWrapOff: '自动换行',
  sandboxedLabel: '严格沙箱隔离',
  jsonValidBadge: '有效 JSON',
  jsonInvalidBadge: 'JSON 语法异常',
  jsonKeysCount: (count) => `${count} 个顶层键`,
  jsonItemsCount: (count) => `${count} 条数组项`,
  jsonPrimitiveLabel: (kind) => `标量值 (${kind})`,
  csvColumnsBadge: (count) => `${count} 列`,
  csvRowsBadge: (shown, total, capped) =>
    capped ? `前 ${shown} / 共 ${total} 行` : `${total} 行`,
  csvCapLimitHint: '交互表仅渲染前 200 行，完整数据请下载文件',
  linesCount: (count) => `${count} 行`,
  statsLabel: (bytes, lines) => `${bytes} · ${lines} 行`,
  diffAddedLabel: (count) => `+${count} 新增`,
  diffRemovedLabel: (count) => `-${count} 删除`,
  diffUnchangedLabel: (count) => `${count} 行未变`,
  diffChangesOnly: '仅看变更',
  diffFullContext: '完整对比',
  diffIdenticalNotice: '当前版本与上一版本内容完全一致，无行级差异。',
  diffSkippedLines: (count) => `··· 省略 ${count} 行未变更内容 ···`,
  escCloseTip: '按 Esc 关闭抽屉',
  updatedAtLabel: (formatted) => `更新于 ${formatted}`,
  kindLabels: {
    markdown: 'Markdown',
    html: 'HTML',
    svg: 'SVG',
    mermaid: 'Mermaid',
    json: 'JSON',
    csv: 'CSV',
    code: '代码',
    text: '文本',
  },
};

const EN_COPY: CanvasCopy = {
  drawerFallbackTitle: 'Artifact Live Canvas',
  emptyArtifact: 'No artifact selected for preview',
  emptyContent: 'Artifact content is empty',
  loadingLabel: 'Loading artifact content…',
  viewPreview: 'Preview',
  viewSource: 'Source',
  viewSplit: 'Split',
  viewDiff: 'Diff',
  panePreviewLabel: 'Live Preview',
  paneSourceLabel: 'Source',
  copyBtn: 'Copy',
  copiedBtn: 'Copied',
  copiedToast: 'Artifact content copied',
  copyFailedToast: 'Copy failed; please select and copy manually',
  downloadBtn: 'Download',
  downloadStartedToast: 'Download started',
  downloadTip: (fileName) => `Download ${fileName}`,
  promoteToKbBtn: 'Promote to KB',
  softWrapOn: 'Wrap on',
  softWrapOff: 'Soft wrap',
  sandboxedLabel: 'Strict sandbox',
  jsonValidBadge: 'Valid JSON',
  jsonInvalidBadge: 'Invalid JSON',
  jsonKeysCount: (count) => `${count} top-level keys`,
  jsonItemsCount: (count) => `${count} array items`,
  jsonPrimitiveLabel: (kind) => `Primitive (${kind})`,
  csvColumnsBadge: (count) => `${count} columns`,
  csvRowsBadge: (shown, total, capped) =>
    capped ? `First ${shown} / ${total} rows` : `${total} rows`,
  csvCapLimitHint: 'Interactive preview caps at 200 rows; download for full data',
  linesCount: (count) => `${count} lines`,
  statsLabel: (bytes, lines) => `${bytes} · ${lines} lines`,
  diffAddedLabel: (count) => `+${count} added`,
  diffRemovedLabel: (count) => `-${count} removed`,
  diffUnchangedLabel: (count) => `${count} unchanged`,
  diffChangesOnly: 'Changes only',
  diffFullContext: 'Full diff',
  diffIdenticalNotice: 'Current content is identical to the previous version.',
  diffSkippedLines: (count) => `··· ${count} unchanged lines hidden ···`,
  escCloseTip: 'Press Esc to close',
  updatedAtLabel: (formatted) => `Updated ${formatted}`,
  kindLabels: {
    markdown: 'Markdown',
    html: 'HTML',
    svg: 'SVG',
    mermaid: 'Mermaid',
    json: 'JSON',
    csv: 'CSV',
    code: 'Code',
    text: 'Text',
  },
};

function splitLines(raw: string): string[] {
  if (!raw) return [];
  return raw.replace(/\r\n?/g, '\n').split('\n');
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper exported for unit tests within file boundary
export function measureUtf8Bytes(text: string): number {
  if (!text) return 0;
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper exported for unit tests within file boundary
export function formatArtifactBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper exported for unit tests within file boundary
export function resolveArtifactKind(artifact: ArtifactLiveCanvasItem): ArtifactLiveCanvasKind {
  if (artifact.kind) return artifact.kind;

  const lang = (artifact.language ?? '').trim().toLowerCase();
  const titleLower = artifact.title.trim().toLowerCase();
  const extMatch = /\.([a-z0-9]+)$/.exec(titleLower);
  const ext = extMatch?.[1] ?? '';

  if (lang === 'html' || lang === 'htm' || lang === 'xhtml' || ext === 'html' || ext === 'htm') {
    return 'html';
  }
  if (lang === 'svg' || ext === 'svg') return 'svg';
  if (lang === 'mermaid' || lang === 'mmd' || ext === 'mmd' || ext === 'mermaid') {
    return 'mermaid';
  }
  if (lang === 'markdown' || lang === 'md' || lang === 'mdx' || ext === 'md' || ext === 'mdx') {
    return 'markdown';
  }
  if (lang === 'json' || lang === 'jsonc' || lang === 'jsonl' || ext === 'json' || ext === 'jsonl') {
    return 'json';
  }
  if (lang === 'csv' || lang === 'tsv' || ext === 'csv' || ext === 'tsv') {
    return 'csv';
  }
  if ((lang && CODE_LANG_EXTENSIONS[lang]) || (ext && CODE_LANG_EXTENSIONS[ext])) {
    return 'code';
  }

  const trimmed = artifact.content.trim();
  if (/^<svg[\s>]/i.test(trimmed)) return 'svg';
  if (/^(?:<!doctype\s+html|<html[\s>])/i.test(trimmed)) return 'html';
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      // fall through to text
    }
  }
  return 'text';
}

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 31 || code === 127) continue;
    out += input[i];
  }
  return out;
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper exported for unit tests within file boundary
export function buildArtifactDownloadInfo(
  artifact: ArtifactLiveCanvasItem,
  resolvedKind: ArtifactLiveCanvasKind,
): { fileName: string; mimeType: string } {
  const lang = (artifact.language ?? '').trim().toLowerCase();
  let ext: string;
  let mimeType: string;

  switch (resolvedKind) {
    case 'markdown':
      ext = 'md';
      mimeType = 'text/markdown;charset=utf-8';
      break;
    case 'html':
      ext = 'html';
      mimeType = 'text/html;charset=utf-8';
      break;
    case 'svg':
      ext = 'svg';
      mimeType = 'image/svg+xml;charset=utf-8';
      break;
    case 'mermaid':
      ext = 'mmd';
      mimeType = 'text/plain;charset=utf-8';
      break;
    case 'json':
      ext = 'json';
      mimeType = 'application/json;charset=utf-8';
      break;
    case 'csv':
      ext = lang === 'tsv' ? 'tsv' : 'csv';
      mimeType =
        ext === 'tsv' ? 'text/tab-separated-values;charset=utf-8' : 'text/csv;charset=utf-8';
      break;
    case 'code':
      ext = CODE_LANG_EXTENSIONS[lang] ?? 'txt';
      mimeType = 'text/plain;charset=utf-8';
      break;
    default:
      ext = 'txt';
      mimeType = 'text/plain;charset=utf-8';
      break;
  }

  const rawTitle = stripControlChars(artifact.title || artifact.id || 'artifact')
    .replace(/[/\\:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 120);

  const safeBase = rawTitle || 'artifact';
  const expectedSuffix = `.${ext}`;
  const fileName = safeBase.toLowerCase().endsWith(expectedSuffix)
    ? safeBase
    : `${safeBase}${expectedSuffix}`;

  return { fileName, mimeType };
}

/**
 * 纯函数统一行级 Diff（首尾公共段裁剪 + 有界 LCS 动态规划，超大文本自动退化为线性比对防主线程卡顿）。
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper exported for unit tests within file boundary
export function computeUnifiedLineDiff(
  previousContent: string,
  currentContent: string,
): UnifiedDiffResult {
  const prevLines = splitLines(previousContent);
  const nextLines = splitLines(currentContent);

  if (previousContent === currentContent) {
    return {
      entries: nextLines.map((text, idx) => ({
        type: 'context',
        oldLine: idx + 1,
        newLine: idx + 1,
        text,
      })),
      added: 0,
      removed: 0,
      unchanged: nextLines.length,
      identical: true,
    };
  }

  let prefixLen = 0;
  const minLen = Math.min(prevLines.length, nextLines.length);
  while (prefixLen < minLen && prevLines[prefixLen] === nextLines[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    prevLines[prevLines.length - 1 - suffixLen] ===
      nextLines[nextLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const midPrev = prevLines.slice(prefixLen, prevLines.length - suffixLen);
  const midNext = nextLines.slice(prefixLen, nextLines.length - suffixLen);

  const entries: UnifiedDiffEntry[] = [];
  let added = 0;
  let removed = 0;
  let unchanged = 0;

  for (let i = 0; i < prefixLen; i += 1) {
    entries.push({
      type: 'context',
      oldLine: i + 1,
      newLine: i + 1,
      text: prevLines[i],
    });
    unchanged += 1;
  }

  const m = midPrev.length;
  const n = midNext.length;

  if (m === 0) {
    for (let j = 0; j < n; j += 1) {
      entries.push({
        type: 'add',
        oldLine: null,
        newLine: prefixLen + j + 1,
        text: midNext[j],
      });
      added += 1;
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i += 1) {
      entries.push({
        type: 'del',
        oldLine: prefixLen + i + 1,
        newLine: null,
        text: midPrev[i],
      });
      removed += 1;
    }
  } else if (m * n <= DIFF_DP_CELL_LIMIT) {
    const cols = n + 1;
    const dp = new Uint32Array((m + 1) * cols);

    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midPrev[i] === midNext[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midPrev[i] === midNext[j]) {
        entries.push({
          type: 'context',
          oldLine: prefixLen + i + 1,
          newLine: prefixLen + j + 1,
          text: midPrev[i],
        });
        unchanged += 1;
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        entries.push({
          type: 'del',
          oldLine: prefixLen + i + 1,
          newLine: null,
          text: midPrev[i],
        });
        removed += 1;
        i += 1;
      } else {
        entries.push({
          type: 'add',
          oldLine: null,
          newLine: prefixLen + j + 1,
          text: midNext[j],
        });
        added += 1;
        j += 1;
      }
    }

    while (i < m) {
      entries.push({
        type: 'del',
        oldLine: prefixLen + i + 1,
        newLine: null,
        text: midPrev[i],
      });
      removed += 1;
      i += 1;
    }

    while (j < n) {
      entries.push({
        type: 'add',
        oldLine: null,
        newLine: prefixLen + j + 1,
        text: midNext[j],
      });
      added += 1;
      j += 1;
    }
  } else {
    // 极大文件降级：线性展示删除块 + 新增块，保障 UI 响应不卡顿
    for (let i = 0; i < m; i += 1) {
      entries.push({
        type: 'del',
        oldLine: prefixLen + i + 1,
        newLine: null,
        text: midPrev[i],
      });
      removed += 1;
    }
    for (let j = 0; j < n; j += 1) {
      entries.push({
        type: 'add',
        oldLine: null,
        newLine: prefixLen + j + 1,
        text: midNext[j],
      });
      added += 1;
    }
  }

  for (let s = 0; s < suffixLen; s += 1) {
    const prevIdx = prevLines.length - suffixLen + s;
    const nextIdx = nextLines.length - suffixLen + s;
    entries.push({
      type: 'context',
      oldLine: prevIdx + 1,
      newLine: nextIdx + 1,
      text: prevLines[prevIdx],
    });
    unchanged += 1;
  }

  return {
    entries,
    added,
    removed,
    unchanged,
    identical: added === 0 && removed === 0,
  };
}

function renderKindIcon(kind: ArtifactLiveCanvasKind) {
  switch (kind) {
    case 'markdown':
      return <FileMarkdownOutlined />;
    case 'html':
    case 'svg':
      return <Html5Outlined />;
    case 'mermaid':
      return <PartitionOutlined />;
    case 'json':
    case 'code':
      return <CodeOutlined />;
    case 'csv':
      return <TableOutlined />;
    default:
      return <FileTextOutlined />;
  }
}

interface LineNumberedSourceViewProps {
  content: string;
  languageLabel: string;
  wrapped: boolean;
  onToggleWrap: () => void;
  copy: CanvasCopy;
  testId?: string;
}

function LineNumberedSourceView({
  content,
  languageLabel,
  wrapped,
  onToggleWrap,
  copy,
  testId = 'alc-source-viewer',
}: LineNumberedSourceViewProps) {
  const lines = useMemo(() => splitLines(content), [content]);

  if (!content) {
    return (
      <div className="acf-alc-code-shell" data-testid={testId}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyContent} />
      </div>
    );
  }

  return (
    <div
      className="acf-alc-code-shell"
      data-testid={testId}
      data-soft-wrap={wrapped ? 'true' : 'false'}
    >
      <div className="acf-alc-code-bar">
        <div className="acf-alc-code-meta">
          <span className="acf-alc-lang-tag">{languageLabel}</span>
          <span>{copy.linesCount(lines.length)}</span>
        </div>
        <button
          type="button"
          className={`acf-alc-wrap-btn${wrapped ? ' acf-alc-wrap-btn--active' : ''}`}
          aria-pressed={wrapped}
          data-testid="alc-wrap-toggle"
          onClick={onToggleWrap}
        >
          <AlignLeftOutlined />
          <span>{wrapped ? copy.softWrapOn : copy.softWrapOff}</span>
        </button>
      </div>
      <div className="acf-alc-code-scroller">
        <table className="acf-alc-code-table">
          <tbody>
            {lines.map((line, index) => (
              <tr key={index} className="acf-alc-code-row">
                <td className="acf-alc-line-num" aria-hidden="true">
                  {index + 1}
                </td>
                <td
                  className={`acf-alc-line-code${wrapped ? ' acf-alc-line-code--wrap' : ''}`}
                >
                  {line || ' '}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface UnifiedDiffViewProps {
  diff: UnifiedDiffResult;
  copy: CanvasCopy;
}

type DiffRenderRow =
  | { kind: 'entry'; entry: UnifiedDiffEntry; key: string }
  | { kind: 'skip'; hiddenCount: number; key: string };

function UnifiedDiffView({ diff, copy }: UnifiedDiffViewProps) {
  const [changesOnly, setChangesOnly] = useState(false);

  const rows = useMemo<DiffRenderRow[]>(() => {
    if (!changesOnly || diff.identical) {
      return diff.entries.map((entry, idx) => ({
        kind: 'entry',
        entry,
        key: `e-${idx}`,
      }));
    }

    const visible = new Array<boolean>(diff.entries.length).fill(false);
    for (let i = 0; i < diff.entries.length; i += 1) {
      if (diff.entries[i].type !== 'context') {
        const start = Math.max(0, i - DIFF_CONTEXT_RADIUS);
        const end = Math.min(diff.entries.length - 1, i + DIFF_CONTEXT_RADIUS);
        for (let k = start; k <= end; k += 1) visible[k] = true;
      }
    }

    const result: DiffRenderRow[] = [];
    let hiddenRun = 0;
    for (let i = 0; i < diff.entries.length; i += 1) {
      if (visible[i]) {
        if (hiddenRun > 0) {
          result.push({ kind: 'skip', hiddenCount: hiddenRun, key: `skip-${i}` });
          hiddenRun = 0;
        }
        result.push({ kind: 'entry', entry: diff.entries[i], key: `e-${i}` });
      } else {
        hiddenRun += 1;
      }
    }
    if (hiddenRun > 0) {
      result.push({ kind: 'skip', hiddenCount: hiddenRun, key: 'skip-end' });
    }
    return result;
  }, [changesOnly, diff]);

  return (
    <div className="acf-alc-diff-shell" data-testid="alc-diff-view">
      <div className="acf-alc-diff-summary">
        <Space size={8} wrap>
          <span
            className="acf-alc-status-chip acf-alc-status-chip--valid"
            data-testid="alc-diff-added-badge"
          >
            {copy.diffAddedLabel(diff.added)}
          </span>
          <span
            className="acf-alc-status-chip acf-alc-status-chip--invalid"
            data-testid="alc-diff-removed-badge"
          >
            {copy.diffRemovedLabel(diff.removed)}
          </span>
          <span className="acf-alc-status-chip">
            {copy.diffUnchangedLabel(diff.unchanged)}
          </span>
        </Space>

        {!diff.identical && diff.unchanged > DIFF_CONTEXT_RADIUS * 2 ? (
          <button
            type="button"
            className={`acf-alc-wrap-btn${changesOnly ? ' acf-alc-wrap-btn--active' : ''}`}
            aria-pressed={changesOnly}
            data-testid="alc-diff-changes-only-btn"
            onClick={() => setChangesOnly((prev) => !prev)}
          >
            {changesOnly ? copy.diffFullContext : copy.diffChangesOnly}
          </button>
        ) : null}
      </div>

      {diff.identical ? (
        <Alert
          type="info"
          showIcon
          data-testid="alc-diff-identical-alert"
          title={copy.diffIdenticalNotice}
        />
      ) : null}

      {rows.length > 0 ? (
        <div className="acf-alc-diff-table-wrap">
          <table className="acf-alc-diff-table">
            <tbody>
              {rows.map((row) => {
                if (row.kind === 'skip') {
                  return (
                    <tr key={row.key} className="acf-alc-diff-row--skip">
                      <td colSpan={4} className="acf-alc-diff-skip-cell">
                        {copy.diffSkippedLines(row.hiddenCount)}
                      </td>
                    </tr>
                  );
                }
                const { entry } = row;
                const sign = entry.type === 'add' ? '+' : entry.type === 'del' ? '-' : ' ';
                return (
                  <tr
                    key={row.key}
                    className={`acf-alc-diff-row--${entry.type}`}
                    data-diff-type={entry.type}
                  >
                    <td
                      className="acf-alc-diff-gutter acf-alc-diff-gutter--old"
                      aria-hidden="true"
                    >
                      {entry.oldLine ?? ''}
                    </td>
                    <td className="acf-alc-diff-gutter" aria-hidden="true">
                      {entry.newLine ?? ''}
                    </td>
                    <td className={`acf-alc-diff-sign acf-alc-diff-sign--${entry.type}`}>
                      {sign}
                    </td>
                    <td className="acf-alc-diff-text">{entry.text || ' '}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyContent} />
      )}
    </div>
  );
}

export default function ArtifactLiveCanvasDrawer({
  open,
  onClose,
  artifact: rawArtifact,
  previousContent: rawPreviousContent = null,
  versions,
  activeVersionId,
  onSelectVersion,
  onRestoreVersion,
  restoringVersion = false,
  loading = false,
  imageUrl = null,
  onCopy,
  onDownload,
  onPromoteToKb,
  defaultViewMode = 'preview',
  width,
}: ArtifactLiveCanvasDrawerProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const isMobile = useIsMobile();

  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ArtifactLiveViewMode>(defaultViewMode);
  const [diffActive, setDiffActive] = useState(false);
  const [softWrap, setSoftWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const hasVersions = Boolean(versions && versions.length > 0);
  const resolvedVersionId = activeVersionId ?? selectedSnapshotId ?? undefined;
  const activeVersionIndex = useMemo(() => {
    if (!versions || versions.length === 0) return -1;
    if (resolvedVersionId) {
      const idx = versions.findIndex((v) => v.id === resolvedVersionId);
      if (idx >= 0) return idx;
    }
    return versions.length - 1;
  }, [resolvedVersionId, versions]);

  const artifact = useMemo<ArtifactLiveCanvasItem | null>(() => {
    if (!rawArtifact) return null;
    if (!versions || activeVersionIndex < 0) return rawArtifact;
    const snap = versions[activeVersionIndex];
    if (!snap) return rawArtifact;
    return {
      ...rawArtifact,
      content: snap.content,
      version: snap.version ?? activeVersionIndex + 1,
      updatedAt:
        typeof snap.createdAt === 'string' ? snap.createdAt : rawArtifact.updatedAt,
    };
  }, [activeVersionIndex, rawArtifact, versions]);

  const previousContent = useMemo<string | null>(() => {
    if (versions && activeVersionIndex > 0) {
      return versions[activeVersionIndex - 1]?.content ?? rawPreviousContent;
    }
    return rawPreviousContent;
  }, [activeVersionIndex, rawPreviousContent, versions]);

  useEffect(() => {
    setSelectedSnapshotId(null);
  }, [rawArtifact?.id]);

  const handleScrubVersion = useCallback(
    (snap: CanvasVersionSnapshot) => {
      if (activeVersionId === undefined) {
        setSelectedSnapshotId(snap.id);
      }
      onSelectVersion?.(snap);
    },
    [activeVersionId, onSelectVersion],
  );

  const hasDiffBaseline = typeof previousContent === 'string';

  const resolvedKind = useMemo<ArtifactLiveCanvasKind>(
    () => (artifact ? resolveArtifactKind(artifact) : 'text'),
    [artifact],
  );

  // 切换产物或关闭时重置瞬态状态；文本类默认软换行，代码类默认不换行
  useEffect(() => {
    setCopied(false);
    if (!hasDiffBaseline) {
      setDiffActive(false);
    }
    setSoftWrap(resolvedKind === 'text' || resolvedKind === 'markdown');
  }, [artifact?.id, artifact?.version, hasDiffBaseline, resolvedKind]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Escape 快捷关闭（若内部打开了 Mermaid 全屏弹窗等顶层 Modal，优先让内层 Modal 消费）
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const openNestedModal = document.querySelector(
        '.ant-modal-root .ant-modal-wrap:not([style*="display: none"])',
      );
      if (openNestedModal) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const stats = useMemo(() => {
    if (!artifact) return { bytesLabel: '0 B', lineCount: 0 };
    const bytes = measureUtf8Bytes(artifact.content);
    const lines = splitLines(artifact.content).length;
    return {
      bytesLabel: formatArtifactBytes(bytes),
      lineCount: lines,
    };
  }, [artifact]);

  const downloadInfo = useMemo(
    () => (artifact ? buildArtifactDownloadInfo(artifact, resolvedKind) : null),
    [artifact, resolvedKind],
  );

  const jsonValidation = useMemo(() => {
    if (!artifact || resolvedKind !== 'json') return null;
    const trimmed = artifact.content.replace(/^\uFEFF/, '').trim();
    if (!trimmed) {
      return {
        valid: false,
        summary: copy.emptyContent,
        error: null as string | null,
      };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return {
          valid: true,
          summary: copy.jsonItemsCount(parsed.length),
          error: null as string | null,
        };
      }
      if (parsed !== null && typeof parsed === 'object') {
        return {
          valid: true,
          summary: copy.jsonKeysCount(Object.keys(parsed as Record<string, unknown>).length),
          error: null as string | null,
        };
      }
      return {
        valid: true,
        summary: copy.jsonPrimitiveLabel(parsed === null ? 'null' : typeof parsed),
        error: null as string | null,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        valid: false,
        summary: copy.jsonInvalidBadge,
        error: errMsg,
      };
    }
  }, [artifact, copy, resolvedKind]);

  const csvMeta = useMemo(() => {
    if (!artifact || resolvedKind !== 'csv') return null;
    const lang = (artifact.language ?? '').trim().toLowerCase();
    const delimiter: ',' | '\t' =
      lang === 'tsv' ? '\t' : detectDelimiter(artifact.content);
    const parsed = parseDelimitedTable(
      artifact.content,
      delimiter,
      CSV_LIVE_PREVIEW_MAX_ROWS,
    );
    return {
      delimiter,
      columnCount: parsed.columns.length,
      shownRows: parsed.shownRows,
      totalRows: parsed.totalRows,
      isRowCapped: parsed.isRowCapped,
    };
  }, [artifact, resolvedKind]);

  const diffResult = useMemo<UnifiedDiffResult | null>(() => {
    if (!artifact || !hasDiffBaseline || typeof previousContent !== 'string') return null;
    return computeUnifiedLineDiff(previousContent, artifact.content);
  }, [artifact, hasDiffBaseline, previousContent]);

  const handleCopy = useCallback(async () => {
    if (!artifact) return;
    const ok = await copyText(artifact.content);
    if (ok) {
      onCopy?.(artifact.content);
      setCopied(true);
      message.success(copy.copiedToast);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else if (onCopy) {
      onCopy(artifact.content);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      message.error(copy.copyFailedToast);
    }
  }, [artifact, copy.copiedToast, copy.copyFailedToast, onCopy]);

  const handleDownload = useCallback(() => {
    if (!artifact || !downloadInfo) return;
    if (onDownload) {
      onDownload(artifact);
      return;
    }
    downloadTextFile(artifact.content, downloadInfo.fileName, downloadInfo.mimeType);
    message.success(copy.downloadStartedToast);
  }, [artifact, copy.downloadStartedToast, downloadInfo, onDownload]);

  const handlePromoteToKb = useCallback(() => {
    if (!artifact || !onPromoteToKb) return;
    onPromoteToKb(artifact);
  }, [artifact, onPromoteToKb]);

  const handleSelectViewMode = useCallback((next: ArtifactLiveViewMode) => {
    setDiffActive(false);
    setViewMode(next);
  }, []);

  const toggleSoftWrap = useCallback(() => {
    setSoftWrap((prev) => !prev);
  }, []);

  const languageBadgeLabel = useMemo(() => {
    if (!artifact) return 'text';
    if (artifact.language?.trim()) return artifact.language.trim();
    return resolvedKind;
  }, [artifact, resolvedKind]);

  const renderPreviewSurface = useCallback(() => {
    if (loading) {
      return (
        <div
          data-testid="alc-loading"
          role="status"
          aria-live="polite"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            minHeight: 220,
            color: 'var(--acf-color-text-secondary)',
          }}
        >
          <Spin />
          <span>{copy.loadingLabel}</span>
        </div>
      );
    }

    if (!artifact) {
      return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyArtifact} />;
    }

    if (!artifact.content.trim()) {
      if (imageUrl) {
        return (
          <div className="acf-alc-renderer-card" data-testid="alc-preview-image">
            <div
              style={{
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                padding: 'var(--acf-space-4, 16px)',
              }}
            >
              <img
                src={imageUrl}
                alt={artifact.title}
                style={{
                  maxWidth: '100%',
                  maxHeight: viewMode === 'split' ? 500 : 580,
                  objectFit: 'contain',
                  borderRadius: 'var(--acf-radius-sm, 6px)',
                }}
              />
            </div>
          </div>
        );
      }
      return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyContent} />;
    }

    switch (resolvedKind) {
      case 'html':
      case 'svg':
        return (
          <div
            className="acf-alc-renderer-card"
            data-testid="alc-preview-html"
            data-artifact-kind={resolvedKind}
          >
            <div className="acf-alc-meta-strip">
              <span className="acf-alc-status-chip acf-alc-status-chip--info">
                <SafetyCertificateOutlined />
                <span>{copy.sandboxedLabel}</span>
              </span>
              <span className="acf-alc-lang-tag">{resolvedKind.toUpperCase()}</span>
            </div>
            <SandboxedHtmlPreview
              content={artifact.content}
              title={artifact.title}
              isSvg={resolvedKind === 'svg'}
              defaultMode="preview"
              height={viewMode === 'split' ? 500 : 560}
            />
          </div>
        );

      case 'mermaid':
        return (
          <div className="acf-alc-renderer-card" data-testid="alc-preview-mermaid">
            <MermaidDiagramCard lang="mermaid" text={artifact.content} />
          </div>
        );

      case 'markdown':
        return (
          <div className="acf-alc-markdown-surface" data-testid="alc-preview-markdown">
            <MarkdownView source={artifact.content} disableCollapse />
          </div>
        );

      case 'json':
        return (
          <div className="acf-alc-renderer-card" data-testid="alc-preview-json">
            {jsonValidation ? (
              <div className="acf-alc-meta-strip">
                <Space size={8} wrap>
                  <span
                    className={`acf-alc-status-chip ${
                      jsonValidation.valid
                        ? 'acf-alc-status-chip--valid'
                        : 'acf-alc-status-chip--invalid'
                    }`}
                    data-testid="alc-json-validation-badge"
                  >
                    {jsonValidation.valid ? (
                      <CheckCircleOutlined />
                    ) : (
                      <ExclamationCircleOutlined />
                    )}
                    <span>
                      {jsonValidation.valid
                        ? copy.jsonValidBadge
                        : copy.jsonInvalidBadge}
                    </span>
                  </span>
                  {jsonValidation.valid ? (
                    <span className="acf-alc-status-chip">{jsonValidation.summary}</span>
                  ) : null}
                </Space>
                {jsonValidation.error ? (
                  <Tooltip title={jsonValidation.error}>
                    <span className="acf-alc-error-note">{jsonValidation.error}</span>
                  </Tooltip>
                ) : null}
              </div>
            ) : null}
            <JsonTreePreview
              content={artifact.content}
              fileName={downloadInfo?.fileName}
              maxHeight={viewMode === 'split' ? 480 : 540}
            />
          </div>
        );

      case 'csv':
        return (
          <div className="acf-alc-renderer-card" data-testid="alc-preview-csv">
            {csvMeta ? (
              <div className="acf-alc-meta-strip">
                <Space size={8} wrap>
                  <span
                    className="acf-alc-status-chip acf-alc-status-chip--info"
                    data-testid="alc-csv-column-badge"
                  >
                    <TableOutlined />
                    <span>{copy.csvColumnsBadge(csvMeta.columnCount)}</span>
                  </span>
                  <span
                    className={`acf-alc-status-chip${
                      csvMeta.isRowCapped ? ' acf-alc-status-chip--warning' : ''
                    }`}
                    data-testid="alc-csv-row-badge"
                  >
                    {copy.csvRowsBadge(
                      csvMeta.shownRows,
                      csvMeta.totalRows,
                      csvMeta.isRowCapped,
                    )}
                  </span>
                </Space>
                {csvMeta.isRowCapped ? (
                  <span className="acf-alc-updated-at">{copy.csvCapLimitHint}</span>
                ) : null}
              </div>
            ) : null}
            <CsvTablePreview
              content={artifact.content}
              format={csvMeta?.delimiter === '\t' ? 'tsv' : 'csv'}
              delimiter={csvMeta?.delimiter ?? ','}
              fileName={downloadInfo?.fileName}
              maxRows={CSV_LIVE_PREVIEW_MAX_ROWS}
              scrollY={viewMode === 'split' ? 380 : 440}
              onDownloadFull={handleDownload}
            />
          </div>
        );

      case 'code':
      case 'text':
      default:
        return (
          <div className="acf-alc-renderer-card" data-testid="alc-preview-code">
            <LineNumberedSourceView
              content={artifact.content}
              languageLabel={languageBadgeLabel}
              wrapped={softWrap}
              onToggleWrap={toggleSoftWrap}
              copy={copy}
              testId="alc-code-viewer"
            />
          </div>
        );
    }
  }, [
    artifact,
    copy,
    csvMeta,
    downloadInfo?.fileName,
    handleDownload,
    imageUrl,
    jsonValidation,
    languageBadgeLabel,
    loading,
    resolvedKind,
    softWrap,
    toggleSoftWrap,
    viewMode,
  ]);

  const resolvedDrawerWidth = useMemo<number | string>(() => {
    if (isMobile) return '100%';
    if (width !== undefined) return width;
    return !diffActive && viewMode === 'split' ? 1140 : 860;
  }, [diffActive, isMobile, viewMode, width]);

  const activeStageKey = diffActive ? 'diff' : viewMode;
  const formattedUpdatedAt = artifact?.updatedAt
    ? formatDateTime(artifact.updatedAt)
    : null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={resolvedDrawerWidth}
      keyboard={false}
      destroyOnHidden
      rootClassName="acf-alc-drawer"
      data-testid="artifact-live-canvas-drawer"
      title={
        <div className="acf-alc-header">
          <div className="acf-alc-header-main">
            {artifact ? (
              <span
                className={`acf-alc-kind-badge acf-alc-kind-badge--${resolvedKind}`}
                data-testid="alc-kind-badge"
              >
                {renderKindIcon(resolvedKind)}
                <span>{copy.kindLabels[resolvedKind]}</span>
              </span>
            ) : null}
            <Tooltip title={artifact?.title ?? copy.drawerFallbackTitle}>
              <span className="acf-alc-title" data-testid="alc-drawer-title">
                {artifact?.title || copy.drawerFallbackTitle}
              </span>
            </Tooltip>
            {artifact?.version !== undefined ? (
              <span className="acf-alc-version-pill" data-testid="alc-version-badge">
                v{artifact.version}
              </span>
            ) : null}
          </div>
          {formattedUpdatedAt ? (
            <span className="acf-alc-updated-at" data-testid="alc-updated-at">
              <ClockCircleOutlined />
              <span>{copy.updatedAtLabel(formattedUpdatedAt)}</span>
            </span>
          ) : null}
        </div>
      }
    >
      {!artifact ? (
        <div className="acf-alc-single-pane">
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyArtifact} />
        </div>
      ) : (
        <>
          <div className="acf-alc-toolbar" data-testid="alc-toolbar">
            <div className="acf-alc-toolbar-left">
              <Segmented<string>
                size="small"
                data-testid="alc-view-mode-segmented"
                value={diffActive ? '__diff__' : viewMode}
                onChange={(val) => {
                  if (val === 'preview' || val === 'source' || val === 'split') {
                    handleSelectViewMode(val);
                  }
                }}
                options={[
                  {
                    value: 'preview',
                    label: (
                      <Space size={4}>
                        <EyeOutlined />
                        <span>{copy.viewPreview}</span>
                      </Space>
                    ),
                  },
                  {
                    value: 'source',
                    label: (
                      <Space size={4}>
                        <CodeOutlined />
                        <span>{copy.viewSource}</span>
                      </Space>
                    ),
                  },
                  {
                    value: 'split',
                    label: (
                      <Space size={4}>
                        <ColumnWidthOutlined />
                        <span>{copy.viewSplit}</span>
                      </Space>
                    ),
                  },
                ]}
              />

              {hasDiffBaseline && diffResult ? (
                <button
                  type="button"
                  className={`acf-alc-diff-toggle${
                    diffActive ? ' acf-alc-diff-toggle--active' : ''
                  }`}
                  aria-pressed={diffActive}
                  data-testid="alc-diff-toggle"
                  onClick={() => setDiffActive((prev) => !prev)}
                >
                  <DiffOutlined />
                  <span>{copy.viewDiff}</span>
                  <span className="acf-alc-delta-add">+{diffResult.added}</span>
                  <span className="acf-alc-delta-del">-{diffResult.removed}</span>
                </button>
              ) : null}
            </div>

            <div className="acf-alc-toolbar-right">
              <span className="acf-alc-stats-pill" data-testid="alc-stats-badge">
                {copy.statsLabel(stats.bytesLabel, stats.lineCount)}
              </span>

              <Button
                size="small"
                data-testid="alc-copy-btn"
                icon={copied ? <CheckOutlined /> : <CopyOutlined />}
                onClick={() => void handleCopy()}
              >
                {copied ? copy.copiedBtn : copy.copyBtn}
              </Button>

              <Tooltip
                title={downloadInfo ? copy.downloadTip(downloadInfo.fileName) : copy.downloadBtn}
              >
                <Button
                  size="small"
                  data-testid="alc-download-btn"
                  icon={<DownloadOutlined />}
                  onClick={handleDownload}
                >
                  {copy.downloadBtn}
                </Button>
              </Tooltip>

              {onPromoteToKb ? (
                <Button
                  size="small"
                  type="primary"
                  ghost
                  data-testid="alc-promote-kb-btn"
                  icon={<BookOutlined />}
                  onClick={handlePromoteToKb}
                >
                  {copy.promoteToKbBtn}
                </Button>
              ) : null}

              <Tooltip title={copy.escCloseTip}>
                <span className="acf-alc-kbd" aria-hidden="true">
                  Esc
                </span>
              </Tooltip>
            </div>
          </div>

          {hasVersions && versions ? (
            <Suspense fallback={null}>
              <CanvasVersionScrubber
                versions={versions}
                activeVersionId={activeVersionId ?? versions[activeVersionIndex]?.id}
                onSelectVersion={handleScrubVersion}
                onRestore={onRestoreVersion}
                restoring={restoringVersion}
              />
            </Suspense>
          ) : null}

          <div
            className="acf-alc-stage"
            data-testid="alc-stage"
            data-active-mode={activeStageKey}
          >
            <div key={activeStageKey} className="acf-alc-pane-enter">
              {loading ? (
                <div className="acf-alc-single-pane">{renderPreviewSurface()}</div>
              ) : diffActive && diffResult ? (
                <div className="acf-alc-single-pane">
                  <UnifiedDiffView diff={diffResult} copy={copy} />
                </div>
              ) : viewMode === 'source' ? (
                <div className="acf-alc-single-pane">
                  <LineNumberedSourceView
                    content={artifact.content}
                    languageLabel={languageBadgeLabel}
                    wrapped={softWrap}
                    onToggleWrap={toggleSoftWrap}
                    copy={copy}
                    testId="alc-source-viewer"
                  />
                </div>
              ) : viewMode === 'split' ? (
                <div className="acf-alc-split-grid" data-testid="alc-split-grid">
                  <section
                    className="acf-alc-split-col"
                    data-testid="alc-split-preview-pane"
                    aria-label={copy.panePreviewLabel}
                  >
                    <div className="acf-alc-pane-subhead">
                      <Space size={6}>
                        <EyeOutlined />
                        <span>{copy.panePreviewLabel}</span>
                      </Space>
                      <span className="acf-alc-lang-tag">
                        {copy.kindLabels[resolvedKind]}
                      </span>
                    </div>
                    <div className="acf-alc-pane-scroll">{renderPreviewSurface()}</div>
                  </section>

                  <section
                    className="acf-alc-split-col"
                    data-testid="alc-split-source-pane"
                    aria-label={copy.paneSourceLabel}
                  >
                    <div className="acf-alc-pane-subhead">
                      <Space size={6}>
                        <CodeOutlined />
                        <span>{copy.paneSourceLabel}</span>
                      </Space>
                      <span className="acf-alc-lang-tag">{languageBadgeLabel}</span>
                    </div>
                    <div className="acf-alc-pane-scroll">
                      <LineNumberedSourceView
                        content={artifact.content}
                        languageLabel={languageBadgeLabel}
                        wrapped={softWrap}
                        onToggleWrap={toggleSoftWrap}
                        copy={copy}
                        testId="alc-split-source-viewer"
                      />
                    </div>
                  </section>
                </div>
              ) : (
                <div className="acf-alc-single-pane">{renderPreviewSurface()}</div>
              )}
            </div>
          </div>
        </>
      )}
    </Drawer>
  );
}
